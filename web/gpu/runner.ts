import { claimGpuEffect, getGpuContext, onDeviceLost, releaseGpuEffect } from "./device";
import {
  BufferUsage,
  getWebGPUContext,
  type EffectStartOptions,
  type ThemeEffect,
  type WGPUBindGroup,
  type WGPUBuffer,
  type WGPUCanvasContext,
  type WGPUDevice,
  type WGPURenderPipeline,
  type WGPUTextureFormat,
} from "./types";

const MAX_PIXELS_ANIMATED = 1920 * 1080;
const MAX_PIXELS_STATIC = 2560 * 1440;

export interface ShaderEffectSpec {
  id: string;
  label: string;
  mode: "animated" | "static" | "scroll";
  bgShader?: string;
  overlayShader?: string;
  overlayBlendMode?: string;
  maxDpr?: number;
  getParams?: () => [number, number, number, number];
}

// Shared WGSL preamble: Uniforms struct, fullscreen triangle vertex shader, and common procedural math helpers.
export const COMMON_WGSL = /* wgsl */ `
struct Uniforms {
  resolution: vec2f,
  time: f32,
  pulse: f32,
  extra: vec4f,
};

@group(0) @binding(0) var<uniform> u: Uniforms;

struct VsOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
};

@vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  var positions = array<vec2f, 3>(
    vec2f(-1.0, -1.0),
    vec2f(3.0, -1.0),
    vec2f(-1.0, 3.0),
  );
  let p = positions[i];
  var out: VsOut;
  out.pos = vec4f(p, 0.0, 1.0);
  // Top-left (0,0), bottom-right (1,1) to match DOM coordinates.
  out.uv = vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

fn hash21(p: vec2f) -> f32 {
  var q = fract(p * vec2f(123.34, 456.21));
  q += vec2f(dot(q, q + vec2f(45.32)));
  return fract(q.x * q.y);
}

fn hash22(p: vec2f) -> vec2f {
  var q = vec3f(p.xyx) * vec3f(0.1031, 0.1030, 0.0973);
  q += vec3f(dot(q, q.yzx + vec3f(33.33)));
  return fract((q.xx + q.yz) * q.zy);
}

fn vnoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u2 = f * f * (3.0 - 2.0 * f);
  let a = hash21(i);
  let b = hash21(i + vec2f(1.0, 0.0));
  let c = hash21(i + vec2f(0.0, 1.0));
  let d = hash21(i + vec2f(1.0, 1.0));
  return mix(mix(a, b, u2.x), mix(c, d, u2.x), u2.y);
}

fn fbm4(p_in: vec2f) -> f32 {
  var p = p_in;
  var sum = 0.0;
  var amp = 0.5;
  let rot = mat2x2f(0.8, 0.6, -0.6, 0.8);
  for (var i = 0; i < 4; i++) {
    sum += amp * vnoise(p);
    p = rot * p * 2.03 + vec2f(17.1, 31.7);
    amp *= 0.5;
  }
  return sum;
}

fn smin(a: f32, b: f32, k: f32) -> f32 {
  let h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * k * 0.25;
}
`;

interface LayerState {
  canvas: HTMLCanvasElement;
  ctx: WGPUCanvasContext;
  pipeline: WGPURenderPipeline;
  bindGroup: WGPUBindGroup;
  alphaMode: "opaque" | "premultiplied";
}

function createCanvas(layer: "bg" | "overlay", id: string, blendMode?: string): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.className = layer === "bg" ? `gpu-bg gpu-effect-${id}` : `gpu-overlay gpu-effect-${id}`;
  const z = layer === "bg" ? "0" : "9998";
  const blend = layer === "overlay" && blendMode ? `mix-blend-mode:${blendMode};` : "";
  canvas.style.cssText = `position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:${z};${blend}`;
  canvas.setAttribute("aria-hidden", "true");
  return canvas;
}

function sizeCanvas(canvas: HTMLCanvasElement, maxDpr: number, maxPixels: number): boolean {
  const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
  const cssW = Math.max(1, canvas.clientWidth || window.innerWidth || 1);
  const cssH = Math.max(1, canvas.clientHeight || window.innerHeight || 1);
  const rawW = cssW * dpr;
  const rawH = cssH * dpr;
  const scale = Math.min(1, Math.sqrt(maxPixels / Math.max(1, rawW * rawH)));
  const w = Math.max(1, Math.floor(rawW * scale));
  const h = Math.max(1, Math.floor(rawH * scale));
  if (canvas.width === w && canvas.height === h) return false;
  canvas.width = w;
  canvas.height = h;
  return true;
}

async function buildLayer(
  device: WGPUDevice,
  format: WGPUTextureFormat,
  ubo: WGPUBuffer,
  layer: "bg" | "overlay",
  spec: ShaderEffectSpec,
  shaderBody: string,
  track: (canvas: HTMLCanvasElement, ctx: WGPUCanvasContext | null) => void,
  isStopped: () => boolean,
): Promise<LayerState | null> {
  const canvas = createCanvas(layer, spec.id, spec.overlayBlendMode);
  if (layer === "bg") document.body.prepend(canvas);
  else document.body.append(canvas);

  const ctx = getWebGPUContext(canvas);
  track(canvas, ctx);
  if (!ctx) {
    canvas.remove();
    return null;
  }

  const alphaMode = layer === "overlay" ? "premultiplied" : "opaque";
  const maxDpr = spec.maxDpr ?? (spec.mode === "static" ? 2 : 1.5);
  const maxPixels = spec.mode === "static" ? MAX_PIXELS_STATIC : MAX_PIXELS_ANIMATED;
  sizeCanvas(canvas, maxDpr, maxPixels);

  device.pushErrorScope("validation");
  const module = device.createShaderModule({
    label: `windline-${spec.id}-${layer}`,
    code: `${COMMON_WGSL}\n${shaderBody}`,
  });
  const pipeline = device.createRenderPipeline({
    label: `windline-${spec.id}-${layer}-pipe`,
    layout: "auto",
    vertex: { module, entryPoint: "vs" },
    fragment: {
      module,
      entryPoint: "fs",
      targets: [{ format }],
    },
    primitive: { topology: "triangle-list" },
  });
  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: ubo } }],
  });
  ctx.configure({ device, format, alphaMode });
  const err = await device.popErrorScope();
  if (isStopped() || err) {
    try {
      ctx.unconfigure();
    } catch {}
    canvas.remove();
    if (err && typeof console !== "undefined") console.warn(`[windline-gpu] ${spec.id}/${layer}:`, err.message);
    return null;
  }

  return { canvas, ctx, pipeline, bindGroup, alphaMode };
}

/** Starts a procedural WGSL theme effect (background, overlay, or both) with automatic CSS fallback. */
export function startShaderEffect(spec: ShaderEffectSpec, opts: EffectStartOptions = {}): ThemeEffect {
  const owner = Symbol(spec.id);
  const reduced = Boolean(opts.reduced);
  const isStatic = spec.mode === "static" || (reduced && spec.mode !== "scroll");
  const maxDpr = spec.maxDpr ?? (spec.mode === "static" ? 2 : 1.5);
  const maxPixels = spec.mode === "static" ? MAX_PIXELS_STATIC : MAX_PIXELS_ANIMATED;

  let stopped = false;
  let frame = 0;
  let pulseEnergy = 0;
  let elapsed = 0;
  let lastNow = 0;
  let observer: ResizeObserver | null = null;
  let unsubLost: (() => void) | null = null;
  let ubo: WGPUBuffer | null = null;
  let deviceRef: WGPUDevice | null = null;
  let layers: LayerState[] = [];
  const trackedCanvases: Array<{ canvas: HTMLCanvasElement; ctx: WGPUCanvasContext | null }> = [];
  let scrollTarget: HTMLElement | null = null;
  let scrollObserver: MutationObserver | null = null;
  let renderQueued = false;

  const uniformData = new Float32Array(8);

  const trackCanvas = (canvas: HTMLCanvasElement, ctx: WGPUCanvasContext | null): void => {
    trackedCanvases.push({ canvas, ctx });
  };

  const cleanup = (): void => {
    stopped = true;
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    observer?.disconnect();
    observer = null;
    scrollObserver?.disconnect();
    scrollObserver = null;
    if (scrollTarget) {
      scrollTarget.removeEventListener("scroll", onScroll);
      scrollTarget = null;
    }
    window.removeEventListener("resize", onWindowResize);
    document.removeEventListener("visibilitychange", onVisibility);
    unsubLost?.();
    unsubLost = null;
    for (const l of layers) {
      try {
        l.ctx.unconfigure();
      } catch {}
      l.canvas.remove();
    }
    layers = [];
    for (const t of trackedCanvases) {
      try {
        t.ctx?.unconfigure();
      } catch {}
      t.canvas.remove();
    }
    trackedCanvases.length = 0;
    try {
      ubo?.destroy();
    } catch {}
    ubo = null;
    deviceRef = null;
    releaseGpuEffect(owner);
  };

  const renderOnce = (): boolean => {
    if (stopped || !deviceRef || !ubo || layers.length === 0) return false;
    const params = spec.getParams ? spec.getParams() : [0, window.devicePixelRatio || 1, 0, 0];
    let width = 0;
    let height = 0;
    for (const l of layers) {
      sizeCanvas(l.canvas, maxDpr, maxPixels);
      if (width === 0) {
        width = l.canvas.width;
        height = l.canvas.height;
      }
    }
    if (width < 1 || height < 1) return false;

    uniformData[0] = width;
    uniformData[1] = height;
    uniformData[2] = elapsed;
    uniformData[3] = pulseEnergy;
    uniformData[4] = params[0];
    uniformData[5] = params[1];
    uniformData[6] = params[2];
    uniformData[7] = params[3];
    deviceRef.queue.writeBuffer(ubo, 0, uniformData);

    const encoder = deviceRef.createCommandEncoder();
    for (const l of layers) {
      if (l.canvas.width < 1 || l.canvas.height < 1) continue;
      const view = l.ctx.getCurrentTexture().createView();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view,
            clearValue: { r: 0, g: 0, b: 0, a: l.alphaMode === "opaque" ? 1 : 0 },
            loadOp: "clear",
            storeOp: "store",
          },
        ],
      });
      pass.setPipeline(l.pipeline);
      pass.setBindGroup(0, l.bindGroup);
      pass.draw(3);
      pass.end();
    }

    deviceRef.queue.submit([encoder.finish()]);
    return true;
  };

  const scheduleSingleRender = (): void => {
    if (stopped || renderQueued) return;
    renderQueued = true;
    frame = requestAnimationFrame(() => {
      frame = 0;
      renderQueued = false;
      renderOnce();
    });
  };

  const onWindowResize = (): void => {
    if (isStatic || (spec.mode === "scroll" && reduced)) scheduleSingleRender();
  };

  const onScroll = (): void => {
    if (spec.mode === "scroll" && reduced) scheduleSingleRender();
  };

  const bindScrollContainer = (): void => {
    const next = document.querySelector<HTMLElement>("#scroll, .scroll");
    if (next === scrollTarget) return;
    scrollTarget?.removeEventListener("scroll", onScroll);
    scrollTarget = next;
    scrollTarget?.addEventListener("scroll", onScroll, { passive: true });
    if (spec.mode === "scroll" && reduced) scheduleSingleRender();
  };

  const tick = (now: number): void => {
    frame = 0;
    if (stopped) return;
    if (document.hidden) return;
    const dt = lastNow ? Math.min((now - lastNow) / 1000, 0.05) : 0.016;
    lastNow = now;
    elapsed += dt;
    if (pulseEnergy > 0) pulseEnergy = Math.max(0, pulseEnergy - dt * 1.4);
    try {
      renderOnce();
    } catch {
      cleanup();
      return;
    }
    frame = requestAnimationFrame(tick);
  };

  const onVisibility = (): void => {
    if (stopped || isStatic || (spec.mode === "scroll" && reduced)) return;
    if (document.hidden) {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    } else if (!frame) {
      lastNow = performance.now();
      frame = requestAnimationFrame(tick);
    }
  };

  (async () => {
    const gpu = await getGpuContext();
    if (stopped || !gpu) return;
    const { device, format } = gpu;
    deviceRef = device;
    ubo = device.createBuffer({
      label: `windline-${spec.id}-ubo`,
      size: 32,
      usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST,
    });

    const built: LayerState[] = [];
    if (spec.bgShader) {
      const bg = await buildLayer(device, format, ubo, "bg", spec, spec.bgShader, trackCanvas, () => stopped);
      if (stopped || !bg) {
        cleanup();
        return;
      }
      built.push(bg);
    }
    if (spec.overlayShader) {
      const ov = await buildLayer(device, format, ubo, "overlay", spec, spec.overlayShader, trackCanvas, () => stopped);
      if (stopped || !ov) {
        cleanup();
        return;
      }
      built.push(ov);
    }
    if (stopped || built.length === 0) {
      cleanup();
      return;
    }

    layers = built;
    unsubLost = onDeviceLost(() => cleanup());

    observer = new ResizeObserver(() => {
      if (isStatic || (spec.mode === "scroll" && reduced)) scheduleSingleRender();
    });
    observer.observe(layers[0].canvas);
    window.addEventListener("resize", onWindowResize, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);

    if (spec.mode === "scroll") {
      bindScrollContainer();
      scrollObserver = new MutationObserver(bindScrollContainer);
      const appEl = document.getElementById("app");
      if (appEl) scrollObserver.observe(appEl, { childList: true, subtree: true });
    }

    // Submit the first frame before claiming data-gpu-effect so CSS fallback never flashes off early.
    try {
      if (!renderOnce()) {
        cleanup();
        return;
      }
    } catch {
      cleanup();
      return;
    }

    if (stopped) {
      cleanup();
      return;
    }

    claimGpuEffect(spec.id, owner);

    if (!isStatic && !(spec.mode === "scroll" && reduced) && !document.hidden) {
      lastNow = performance.now();
      frame = requestAnimationFrame(tick);
    }
  })();

  return {
    pulse() {
      if (stopped || isStatic) return;
      pulseEnergy = Math.min(1, pulseEnergy + 0.42);
    },
    stop() {
      cleanup();
    },
  };
}
