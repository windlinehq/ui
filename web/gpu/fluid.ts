// Native WebGPU port of Pavel Dobryakov's Navier-Stokes fluid simulation (MIT, see ../fluid/LICENSE),
// with automatic fallback to the WebGL2 implementation when WebGPU is unavailable.
import { startFluid as startFluidGL } from "../fluid/sim";
import { claimGpuEffect, getGpuContext, onDeviceLost, releaseGpuEffect } from "./device";
import {
  BufferUsage,
  getWebGPUContext,
  ShaderStage,
  TextureUsage,
  type EffectStartOptions,
  type ThemeEffect,
  type WGPUBindGroup,
  type WGPUBindGroupLayout,
  type WGPUBuffer,
  type WGPUCommandEncoder,
  type WGPUDevice,
  type WGPUPipelineLayout,
  type WGPURenderPipeline,
  type WGPUSampler,
  type WGPUTexture,
  type WGPUTextureFormat,
  type WGPUTextureView,
} from "./types";

const config = {
  SIM_RESOLUTION: 128,
  DYE_RESOLUTION: 512,
  DENSITY_DISSIPATION: 1,
  VELOCITY_DISSIPATION: 0.2,
  PRESSURE: 0.8,
  PRESSURE_ITERATIONS: 20,
  CURL: 30,
  SPLAT_RADIUS: 0.25,
  SPLAT_FORCE: 6000,
  COLOR_UPDATE_SPEED: 10,
  BLOOM_ITERATIONS: 8,
  BLOOM_RESOLUTION: 256,
  BLOOM_INTENSITY: 0.8,
  BLOOM_THRESHOLD: 0.6,
  BLOOM_SOFT_KNEE: 0.7,
  SUNRAYS_RESOLUTION: 196,
  SUNRAYS_WEIGHT: 1,
};

const STREAM_SPLASH_INTERVAL_MS = 180;
const MAX_DRAWING_PIXELS = 1920 * 1080;
const SLOT_STRIDE = 256;
const MAX_SLOTS = 256;

interface Color {
  r: number;
  g: number;
  b: number;
}

interface Target {
  texture: WGPUTexture;
  view: WGPUTextureView;
  width: number;
  height: number;
  texelSizeX: number;
  texelSizeY: number;
  format: WGPUTextureFormat;
  bgLinear: WGPUBindGroup;
  bgNearest: WGPUBindGroup;
}

interface DoubleTarget {
  width: number;
  height: number;
  texelSizeX: number;
  texelSizeY: number;
  read: Target;
  write: Target;
  swap(): void;
}

interface FluidBuffers {
  dye: DoubleTarget;
  velocity: DoubleTarget;
  divergence: Target;
  curl: Target;
  pressure: DoubleTarget;
  bloom: Target;
  bloomChain: Target[];
  rays: Target;
  raysTemp: Target;
}

const FLUID_WGSL = /* wgsl */ `
struct FluidParams {
  p0: vec4f,
  p1: vec4f,
  p2: vec4f,
  p3: vec4f,
};

@group(0) @binding(0) var<uniform> u: FluidParams;

struct VsOut {
  @builtin(position) pos: vec4f,
  @location(0) vUv: vec2f,
  @location(1) vL: vec2f,
  @location(2) vR: vec2f,
  @location(3) vT: vec2f,
  @location(4) vB: vec2f,
};

@vertex fn baseVs(@builtin(vertex_index) i: u32) -> VsOut {
  var positions = array<vec2f, 3>(
    vec2f(-1.0, -1.0),
    vec2f(3.0, -1.0),
    vec2f(-1.0, 3.0),
  );
  let p = positions[i];
  let uv = vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  let ts = u.p0.xy;
  var out: VsOut;
  out.pos = vec4f(p, 0.0, 1.0);
  out.vUv = uv;
  out.vL = uv - vec2f(ts.x, 0.0);
  out.vR = uv + vec2f(ts.x, 0.0);
  out.vT = uv + vec2f(0.0, ts.y);
  out.vB = uv - vec2f(0.0, ts.y);
  return out;
}

@vertex fn blurVs(@builtin(vertex_index) i: u32) -> VsOut {
  var positions = array<vec2f, 3>(
    vec2f(-1.0, -1.0),
    vec2f(3.0, -1.0),
    vec2f(-1.0, 3.0),
  );
  let p = positions[i];
  let uv = vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  let ts = u.p0.xy * 1.33333333;
  var out: VsOut;
  out.pos = vec4f(p, 0.0, 1.0);
  out.vUv = uv;
  out.vL = uv - ts;
  out.vR = uv + ts;
  out.vT = uv;
  out.vB = uv;
  return out;
}
`;

const ONE_TEX_WGSL = /* wgsl */ `
${FLUID_WGSL}
@group(1) @binding(0) var s: sampler;
@group(1) @binding(1) var tex0: texture_2d<f32>;

@fragment fn copyFs(in: VsOut) -> @location(0) vec4f {
  return textureSample(tex0, s, in.vUv);
}

@fragment fn clearFs(in: VsOut) -> @location(0) vec4f {
  return u.p0.z * textureSample(tex0, s, in.vUv);
}

@fragment fn blurFs(in: VsOut) -> @location(0) vec4f {
  var sum = textureSample(tex0, s, in.vUv) * 0.29411764;
  sum += textureSample(tex0, s, in.vL) * 0.35294117;
  sum += textureSample(tex0, s, in.vR) * 0.35294117;
  return sum;
}

@fragment fn splatFs(in: VsOut) -> @location(0) vec4f {
  var pt = in.vUv - u.p0.xy;
  pt.x *= u.p0.z;
  let splat = exp(-dot(pt, pt) / max(u.p0.w, 1e-6)) * u.p1.xyz;
  let base = textureSample(tex0, s, in.vUv).xyz;
  return vec4f(base + splat, 1.0);
}

@fragment fn divergenceFs(in: VsOut) -> @location(0) vec4f {
  var L = textureSample(tex0, s, in.vL).x;
  var R = textureSample(tex0, s, in.vR).x;
  var T = textureSample(tex0, s, in.vT).y;
  var B = textureSample(tex0, s, in.vB).y;
  let C = textureSample(tex0, s, in.vUv).xy;
  if (in.vL.x < 0.0) { L = -C.x; }
  if (in.vR.x > 1.0) { R = -C.x; }
  if (in.vT.y > 1.0) { T = -C.y; }
  if (in.vB.y < 0.0) { B = -C.y; }
  let div = 0.5 * (R - L + T - B);
  return vec4f(div, 0.0, 0.0, 1.0);
}

@fragment fn curlFs(in: VsOut) -> @location(0) vec4f {
  let L = textureSample(tex0, s, in.vL).y;
  let R = textureSample(tex0, s, in.vR).y;
  let T = textureSample(tex0, s, in.vT).x;
  let B = textureSample(tex0, s, in.vB).x;
  let vorticity = R - L - T + B;
  return vec4f(0.5 * vorticity, 0.0, 0.0, 1.0);
}

@fragment fn bloomPrefilterFs(in: VsOut) -> @location(0) vec4f {
  var c = textureSample(tex0, s, in.vUv).rgb;
  let br = max(c.r, max(c.g, c.b));
  let curve = u.p1.xyz;
  let threshold = u.p1.w;
  var rq = clamp(br - curve.x, 0.0, curve.y);
  rq = curve.z * rq * rq;
  c *= max(rq, br - threshold) / max(br, 0.0001);
  return vec4f(c, 0.0);
}

@fragment fn bloomBlurFs(in: VsOut) -> @location(0) vec4f {
  var sum = vec4f(0.0);
  sum += textureSample(tex0, s, in.vL);
  sum += textureSample(tex0, s, in.vR);
  sum += textureSample(tex0, s, in.vT);
  sum += textureSample(tex0, s, in.vB);
  return sum * 0.25;
}

@fragment fn bloomFinalFs(in: VsOut) -> @location(0) vec4f {
  var sum = vec4f(0.0);
  sum += textureSample(tex0, s, in.vL);
  sum += textureSample(tex0, s, in.vR);
  sum += textureSample(tex0, s, in.vT);
  sum += textureSample(tex0, s, in.vB);
  return sum * 0.25 * u.p0.z;
}

@fragment fn sunraysMaskFs(in: VsOut) -> @location(0) vec4f {
  var c = textureSample(tex0, s, in.vUv);
  let br = max(c.r, max(c.g, c.b));
  c.a = 1.0 - min(max(br * 20.0, 0.0), 0.8);
  return c;
}

@fragment fn sunraysFs(in: VsOut) -> @location(0) vec4f {
  let weight = u.p0.z;
  let density = 0.3;
  let decay = 0.95;
  let exposure = 0.7;
  var coord = in.vUv;
  let dir = (in.vUv - vec2f(0.5)) * (density / 16.0);
  var illuminationDecay = 1.0;
  var color = textureSample(tex0, s, in.vUv).a;
  for (var i = 0; i < 16; i++) {
    coord -= dir;
    let col = textureSample(tex0, s, coord).a;
    color += col * illuminationDecay * weight;
    illuminationDecay *= decay;
  }
  return vec4f(color * exposure, 0.0, 0.0, 1.0);
}
`;

const TWO_TEX_WGSL = /* wgsl */ `
${FLUID_WGSL}
@group(1) @binding(0) var s: sampler;
@group(1) @binding(1) var tex0: texture_2d<f32>;
@group(1) @binding(2) var tex1: texture_2d<f32>;

@fragment fn advectionFs(in: VsOut) -> @location(0) vec4f {
  let ts = u.p0.xy;
  let dt = u.p0.z;
  let dissipation = u.p0.w;
  let coord = in.vUv - dt * textureSample(tex0, s, in.vUv).xy * ts;
  let result = textureSample(tex1, s, coord);
  let decay = 1.0 + dissipation * dt;
  return result / decay;
}

@fragment fn vorticityFs(in: VsOut) -> @location(0) vec4f {
  let L = textureSample(tex1, s, in.vL).x;
  let R = textureSample(tex1, s, in.vR).x;
  let T = textureSample(tex1, s, in.vT).x;
  let B = textureSample(tex1, s, in.vB).x;
  let C = textureSample(tex1, s, in.vUv).x;
  var force = 0.5 * vec2f(abs(T) - abs(B), abs(R) - abs(L));
  force /= length(force) + 0.0001;
  force *= u.p0.z * C;
  force.y *= -1.0;
  var velocity = textureSample(tex0, s, in.vUv).xy;
  velocity += force * u.p0.w;
  velocity = clamp(velocity, vec2f(-1000.0), vec2f(1000.0));
  return vec4f(velocity, 0.0, 1.0);
}

@fragment fn pressureFs(in: VsOut) -> @location(0) vec4f {
  let L = textureSample(tex0, s, in.vL).x;
  let R = textureSample(tex0, s, in.vR).x;
  let T = textureSample(tex0, s, in.vT).x;
  let B = textureSample(tex0, s, in.vB).x;
  let div = textureSample(tex1, s, in.vUv).x;
  let p = (L + R + B + T - div) * 0.25;
  return vec4f(p, 0.0, 0.0, 1.0);
}

@fragment fn gradientSubtractFs(in: VsOut) -> @location(0) vec4f {
  let L = textureSample(tex0, s, in.vL).x;
  let R = textureSample(tex0, s, in.vR).x;
  let T = textureSample(tex0, s, in.vT).x;
  let B = textureSample(tex0, s, in.vB).x;
  var velocity = textureSample(tex1, s, in.vUv).xy;
  velocity -= vec2f(R - L, T - B);
  return vec4f(velocity, 0.0, 1.0);
}
`;

const THREE_TEX_WGSL = /* wgsl */ `
${FLUID_WGSL}
@group(1) @binding(0) var s: sampler;
@group(1) @binding(1) var tex0: texture_2d<f32>;
@group(1) @binding(2) var tex1: texture_2d<f32>;
@group(1) @binding(3) var tex2: texture_2d<f32>;

fn linearToGamma(color: vec3f) -> vec3f {
  let c = max(color, vec3f(0.0));
  return max(1.055 * pow(c, vec3f(0.416666667)) - 0.055, vec3f(0.0));
}

@fragment fn displayFs(in: VsOut) -> @location(0) vec4f {
  var c = textureSample(tex0, s, in.vUv).rgb;
  let lc = textureSample(tex0, s, in.vL).rgb;
  let rc = textureSample(tex0, s, in.vR).rgb;
  let tc = textureSample(tex0, s, in.vT).rgb;
  let bc = textureSample(tex0, s, in.vB).rgb;
  let dx = length(rc) - length(lc);
  let dy = length(tc) - length(bc);
  let n = normalize(vec3f(dx, dy, length(u.p0.xy)));
  let diffuse = clamp(n.z + 0.7, 0.7, 1.0);
  c *= diffuse;
  var bloom = textureSample(tex1, s, in.vUv).rgb;
  let rays = textureSample(tex2, s, in.vUv).r;
  c *= rays;
  bloom *= rays;
  c += linearToGamma(bloom);
  let a = clamp(max(c.r, max(c.g, c.b)), 0.0, 1.0);
  let premul = clamp(c, vec3f(0.0), vec3f(a));
  return vec4f(premul, a);
}
`;

function hue(h: number): Color {
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  return [
    { r: 1, g: f, b: 0 },
    { r: 1 - f, g: 1, b: 0 },
    { r: 0, g: 1, b: f },
    { r: 0, g: 1 - f, b: 1 },
    { r: f, g: 0, b: 1 },
    { r: 1, g: 0, b: 1 - f },
  ][i % 6] as Color;
}

const scale = (c: Color, k: number): Color => ({ r: c.r * k, g: c.g * k, b: c.b * k });
const randomColor = (): Color => scale(hue(Math.random()), 0.15);

/** Starts the Fluid simulation on WebGPU, falling back automatically to WebGL2 if unavailable. */
export function startFluidWebGPU(opts: EffectStartOptions = {}): ThemeEffect | null {
  if (opts.reduced) return null;

  const owner = Symbol("fluid");
  let stopped = false;
  let fallback: ThemeEffect | null = null;
  let frame = 0;
  let observer: ResizeObserver | null = null;
  let unsubLost: (() => void) | null = null;
  let streamSplash = false;
  let cleanupGpu: (() => void) | null = null;

  const activateFallback = (): void => {
    if (stopped || fallback !== null) return;
    fallback = startFluidGL();
  };

  (async () => {
    const gpu = await getGpuContext();
    if (stopped) return;
    if (!gpu) {
      activateFallback();
      return;
    }

    const { device, format } = gpu;
    const canvas = document.createElement("canvas");
    canvas.className = "fluid-bg";
    canvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:0;";
    canvas.setAttribute("aria-hidden", "true");
    document.body.prepend(canvas);

    const ctx = getWebGPUContext(canvas);
    if (!ctx) {
      canvas.remove();
      activateFallback();
      return;
    }

    const linearSampler = device.createSampler({
      magFilter: "linear",
      minFilter: "linear",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge",
    });
    const nearestSampler = device.createSampler({
      magFilter: "nearest",
      minFilter: "nearest",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge",
    });

    const ubo = device.createBuffer({
      label: "fluid-ubo",
      size: SLOT_STRIDE * MAX_SLOTS,
      usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST,
    });
    const uboStage = new Float32Array((SLOT_STRIDE / 4) * MAX_SLOTS);
    let slot = 0;

    const allocUniform = (
      p0x = 0, p0y = 0, p0z = 0, p0w = 0,
      p1x = 0, p1y = 0, p1z = 0, p1w = 0,
    ): number => {
      const idx = slot++;
      const base = idx * (SLOT_STRIDE / 4);
      uboStage[base] = p0x;
      uboStage[base + 1] = p0y;
      uboStage[base + 2] = p0z;
      uboStage[base + 3] = p0w;
      uboStage[base + 4] = p1x;
      uboStage[base + 5] = p1y;
      uboStage[base + 6] = p1z;
      uboStage[base + 7] = p1w;
      return idx * SLOT_STRIDE;
    };

    device.pushErrorScope("validation");

    const uboLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: ShaderStage.VERTEX | ShaderStage.FRAGMENT,
          buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: 64 },
        },
      ],
    });
    const tex1Layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: ShaderStage.FRAGMENT, sampler: { type: "filtering" } },
        { binding: 1, visibility: ShaderStage.FRAGMENT, texture: { sampleType: "float" } },
      ],
    });
    const tex2Layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: ShaderStage.FRAGMENT, sampler: { type: "filtering" } },
        { binding: 1, visibility: ShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 2, visibility: ShaderStage.FRAGMENT, texture: { sampleType: "float" } },
      ],
    });
    const tex3Layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: ShaderStage.FRAGMENT, sampler: { type: "filtering" } },
        { binding: 1, visibility: ShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 2, visibility: ShaderStage.FRAGMENT, texture: { sampleType: "float" } },
        { binding: 3, visibility: ShaderStage.FRAGMENT, texture: { sampleType: "float" } },
      ],
    });

    const pipeLayout1 = device.createPipelineLayout({ bindGroupLayouts: [uboLayout, tex1Layout] });
    const pipeLayout2 = device.createPipelineLayout({ bindGroupLayouts: [uboLayout, tex2Layout] });
    const pipeLayout3 = device.createPipelineLayout({ bindGroupLayouts: [uboLayout, tex3Layout] });

    const uboBindGroup = device.createBindGroup({
      layout: uboLayout,
      entries: [{ binding: 0, resource: { buffer: ubo, offset: 0, size: 64 } }],
    });

    const mod1 = device.createShaderModule({ label: "fluid-1tex", code: ONE_TEX_WGSL });
    const mod2 = device.createShaderModule({ label: "fluid-2tex", code: TWO_TEX_WGSL });
    const mod3 = device.createShaderModule({ label: "fluid-3tex", code: THREE_TEX_WGSL });

    const makePipe = (
      layout: WGPUPipelineLayout,
      module: ReturnType<WGPUDevice["createShaderModule"]>,
      fs: string,
      targetFormat: WGPUTextureFormat,
      vs = "baseVs",
      additive = false,
    ): WGPURenderPipeline =>
      device.createRenderPipeline({
        label: `fluid-${fs}-${targetFormat}`,
        layout,
        vertex: { module, entryPoint: vs },
        fragment: {
          module,
          entryPoint: fs,
          targets: [
            {
              format: targetFormat,
              ...(additive
                ? {
                    blend: {
                      color: { srcFactor: "one", dstFactor: "one", operation: "add" },
                      alpha: { srcFactor: "one", dstFactor: "one", operation: "add" },
                    },
                  }
                : {}),
            },
          ],
        },
        primitive: { topology: "triangle-list" },
      });

    const pipes = {
      copyRgba: makePipe(pipeLayout1, mod1, "copyFs", "rgba16float"),
      copyRg: makePipe(pipeLayout1, mod1, "copyFs", "rg16float"),
      clearR: makePipe(pipeLayout1, mod1, "clearFs", "r16float"),
      splatRgba: makePipe(pipeLayout1, mod1, "splatFs", "rgba16float"),
      splatRg: makePipe(pipeLayout1, mod1, "splatFs", "rg16float"),
      divergence: makePipe(pipeLayout1, mod1, "divergenceFs", "r16float"),
      curl: makePipe(pipeLayout1, mod1, "curlFs", "r16float"),
      bloomPrefilter: makePipe(pipeLayout1, mod1, "bloomPrefilterFs", "rgba16float"),
      bloomBlur: makePipe(pipeLayout1, mod1, "bloomBlurFs", "rgba16float"),
      bloomBlurAdd: makePipe(pipeLayout1, mod1, "bloomBlurFs", "rgba16float", "baseVs", true),
      bloomFinal: makePipe(pipeLayout1, mod1, "bloomFinalFs", "rgba16float"),
      sunraysMask: makePipe(pipeLayout1, mod1, "sunraysMaskFs", "rgba16float"),
      sunrays: makePipe(pipeLayout1, mod1, "sunraysFs", "r16float"),
      blurR: makePipe(pipeLayout1, mod1, "blurFs", "r16float", "blurVs"),
      advectionRg: makePipe(pipeLayout2, mod2, "advectionFs", "rg16float"),
      advectionRgba: makePipe(pipeLayout2, mod2, "advectionFs", "rgba16float"),
      vorticity: makePipe(pipeLayout2, mod2, "vorticityFs", "rg16float"),
      pressure: makePipe(pipeLayout2, mod2, "pressureFs", "r16float"),
      gradient: makePipe(pipeLayout2, mod2, "gradientSubtractFs", "rg16float"),
      display: makePipe(pipeLayout3, mod3, "displayFs", format),
    };

    const resize = (): boolean => {
      const width = Math.max(1, canvas.clientWidth || window.innerWidth || 1);
      const height = Math.max(1, canvas.clientHeight || window.innerHeight || 1);
      const ratio = Math.min(1, Math.sqrt(MAX_DRAWING_PIXELS / (width * height)));
      const w = Math.max(1, Math.floor(width * ratio));
      const h = Math.max(1, Math.floor(height * ratio));
      if (canvas.width === w && canvas.height === h) return false;
      canvas.width = w;
      canvas.height = h;
      return true;
    };
    resize();
    ctx.configure({ device, format, alphaMode: "premultiplied" });

    const validationErr = await device.popErrorScope();
    if (stopped || validationErr) {
      try {
        ctx.unconfigure();
      } catch {}
      ubo.destroy();
      canvas.remove();
      if (validationErr && typeof console !== "undefined") {
        console.warn("[windline-gpu] fluid validation failed, falling back to WebGL2:", validationErr.message);
      }
      if (!stopped) activateFallback();
      return;
    }

    const createTarget = (w: number, h: number, fmt: WGPUTextureFormat): Target => {
      const texture = device.createTexture({
        size: [w, h],
        format: fmt,
        usage: TextureUsage.RENDER_ATTACHMENT | TextureUsage.TEXTURE_BINDING,
      });
      const view = texture.createView();
      const bgLinear = device.createBindGroup({
        layout: tex1Layout,
        entries: [
          { binding: 0, resource: linearSampler },
          { binding: 1, resource: view },
        ],
      });
      const bgNearest = device.createBindGroup({
        layout: tex1Layout,
        entries: [
          { binding: 0, resource: nearestSampler },
          { binding: 1, resource: view },
        ],
      });
      return { texture, view, width: w, height: h, texelSizeX: 1 / w, texelSizeY: 1 / h, format: fmt, bgLinear, bgNearest };
    };

    const createDouble = (w: number, h: number, fmt: WGPUTextureFormat): DoubleTarget => {
      let read = createTarget(w, h, fmt);
      let write = createTarget(w, h, fmt);
      return {
        width: w,
        height: h,
        texelSizeX: 1 / w,
        texelSizeY: 1 / h,
        get read() { return read; },
        set read(v) { read = v; },
        get write() { return write; },
        set write(v) { write = v; },
        swap() { [read, write] = [write, read]; },
      };
    };

    let bind2Cache = new WeakMap<Target, WeakMap<Target, { linear?: WGPUBindGroup; nearest?: WGPUBindGroup }>>();
    const getBind2 = (a: Target, b: Target, sampler: WGPUSampler, kind: "linear" | "nearest"): WGPUBindGroup => {
      let inner = bind2Cache.get(a);
      if (!inner) {
        inner = new WeakMap();
        bind2Cache.set(a, inner);
      }
      let entry = inner.get(b);
      if (!entry) {
        entry = {};
        inner.set(b, entry);
      }
      if (!entry[kind]) {
        entry[kind] = device.createBindGroup({
          layout: tex2Layout,
          entries: [
            { binding: 0, resource: sampler },
            { binding: 1, resource: a.view },
            { binding: 2, resource: b.view },
          ],
        });
      }
      return entry[kind] as WGPUBindGroup;
    };

    let displayBgCache = new WeakMap<Target, WGPUBindGroup>();
    const getDisplayBg = (dye: Target, bloom: Target, rays: Target): WGPUBindGroup => {
      let bg = displayBgCache.get(dye);
      if (!bg) {
        bg = device.createBindGroup({
          layout: tex3Layout,
          entries: [
            { binding: 0, resource: linearSampler },
            { binding: 1, resource: dye.view },
            { binding: 2, resource: bloom.view },
            { binding: 3, resource: rays.view },
          ],
        });
        displayBgCache.set(dye, bg);
      }
      return bg;
    };

    const runPass = (
      enc: WGPUCommandEncoder,
      view: WGPUTextureView,
      pipe: WGPURenderPipeline,
      texBg: WGPUBindGroup,
      offset: number,
      loadOp: "clear" | "load" = "clear",
    ): void => {
      const pass = enc.beginRenderPass({
        colorAttachments: [
          {
            view,
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp,
            storeOp: "store",
          },
        ],
      });
      pass.setPipeline(pipe);
      pass.setBindGroup(0, uboBindGroup, [offset]);
      pass.setBindGroup(1, texBg);
      pass.draw(3);
      pass.end();
    };

    const aspect = (): number => canvas.width / canvas.height;
    const resolution = (res: number): { w: number; h: number } => {
      const a = Math.max(aspect(), 1 / aspect());
      const min = Math.round(res);
      const max = Math.round(res * a);
      return canvas.width > canvas.height ? { w: max, h: min } : { w: min, h: max };
    };

    const destroyBuffers = (b: FluidBuffers): void => {
      for (const t of [
        b.dye.read,
        b.dye.write,
        b.velocity.read,
        b.velocity.write,
        b.divergence,
        b.curl,
        b.pressure.read,
        b.pressure.write,
        b.bloom,
        b.rays,
        b.raysTemp,
        ...b.bloomChain,
      ]) {
        t.texture.destroy();
      }
    };

    const clearTargets = (targets: Target[]): void => {
      const enc = device.createCommandEncoder();
      for (const t of targets) {
        const pass = enc.beginRenderPass({
          colorAttachments: [{ view: t.view, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: "clear", storeOp: "store" }],
        });
        pass.end();
      }
      device.queue.submit([enc.finish()]);
    };

    const resizeDouble = (target: DoubleTarget, w: number, h: number, fmt: WGPUTextureFormat, copyPipe: WGPURenderPipeline): DoubleTarget => {
      if (target.width === w && target.height === h) return target;
      const next = createTarget(w, h, fmt);
      const nextWrite = createTarget(w, h, fmt);
      slot = 0;
      const off = allocUniform();
      device.queue.writeBuffer(ubo, 0, uboStage, 0, SLOT_STRIDE / 4);
      const enc = device.createCommandEncoder();
      runPass(enc, next.view, copyPipe, target.read.bgLinear, off);
      const clearPass = enc.beginRenderPass({
        colorAttachments: [{ view: nextWrite.view, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: "clear", storeOp: "store" }],
      });
      clearPass.end();
      device.queue.submit([enc.finish()]);
      target.read.texture.destroy();
      target.write.texture.destroy();
      target.read = next;
      target.write = nextWrite;
      target.width = w;
      target.height = h;
      target.texelSizeX = 1 / w;
      target.texelSizeY = 1 / h;
      return target;
    };

    const buildBuffers = (prev?: FluidBuffers): FluidBuffers => {
      bind2Cache = new WeakMap();
      displayBgCache = new WeakMap();
      const sim = resolution(config.SIM_RESOLUTION);
      const dye = resolution(config.DYE_RESOLUTION);
      const bloom = resolution(config.BLOOM_RESOLUTION);
      const rays = resolution(config.SUNRAYS_RESOLUTION);
      if (prev) {
        for (const t of [
          prev.divergence,
          prev.curl,
          prev.pressure.read,
          prev.pressure.write,
          prev.bloom,
          prev.rays,
          prev.raysTemp,
          ...prev.bloomChain,
        ]) {
          t.texture.destroy();
        }
      }
      const bloomChain: Target[] = [];
      for (let i = 0; i < config.BLOOM_ITERATIONS; i++) {
        const w = bloom.w >> (i + 1);
        const h = bloom.h >> (i + 1);
        if (w < 2 || h < 2) break;
        bloomChain.push(createTarget(w, h, "rgba16float"));
      }
      const next: FluidBuffers = {
        dye: prev ? resizeDouble(prev.dye, dye.w, dye.h, "rgba16float", pipes.copyRgba) : createDouble(dye.w, dye.h, "rgba16float"),
        velocity: prev ? resizeDouble(prev.velocity, sim.w, sim.h, "rg16float", pipes.copyRg) : createDouble(sim.w, sim.h, "rg16float"),
        divergence: createTarget(sim.w, sim.h, "r16float"),
        curl: createTarget(sim.w, sim.h, "r16float"),
        pressure: createDouble(sim.w, sim.h, "r16float"),
        bloom: createTarget(bloom.w, bloom.h, "rgba16float"),
        bloomChain,
        rays: createTarget(rays.w, rays.h, "r16float"),
        raysTemp: createTarget(rays.w, rays.h, "r16float"),
      };
      const toClear: Target[] = [
        next.divergence,
        next.curl,
        next.pressure.read,
        next.pressure.write,
        next.bloom,
        next.rays,
        next.raysTemp,
        ...next.bloomChain,
      ];
      if (!prev) toClear.push(next.dye.read, next.dye.write, next.velocity.read, next.velocity.write);
      clearTargets(toClear);
      return next;
    };

    let fb = buildBuffers();
    let sizeChanged = false;
    observer = new ResizeObserver(() => {
      sizeChanged = true;
    });
    observer.observe(canvas);

    const recordSplat = (enc: WGPUCommandEncoder, x: number, y: number, dx: number, dy: number, color: Color): void => {
      const a = aspect();
      const rad = (config.SPLAT_RADIUS / 100) * Math.max(a, 1);
      const offV = allocUniform(x, y, a, rad, dx, dy, 0, 0);
      runPass(enc, fb.velocity.write.view, pipes.splatRg, fb.velocity.read.bgLinear, offV);
      fb.velocity.swap();

      const offD = allocUniform(x, y, a, rad, color.r, color.g, color.b, 0);
      runPass(enc, fb.dye.write.view, pipes.splatRgba, fb.dye.read.bgLinear, offD);
      fb.dye.swap();
    };

    const recordRandomSplats = (enc: WGPUCommandEncoder, n: number): void => {
      for (let i = 0; i < n; i++) {
        recordSplat(
          enc,
          Math.random(),
          Math.random(),
          1000 * (Math.random() - 0.5),
          1000 * (Math.random() - 0.5),
          scale(randomColor(), 10),
        );
      }
    };

    const recordStep = (enc: WGPUCommandEncoder, dt: number): void => {
      const { velocity, pressure, dye } = fb;
      const vx = velocity.texelSizeX;
      const vy = velocity.texelSizeY;

      runPass(enc, fb.curl.view, pipes.curl, velocity.read.bgNearest, allocUniform(vx, vy));

      runPass(
        enc,
        velocity.write.view,
        pipes.vorticity,
        getBind2(velocity.read, fb.curl, linearSampler, "linear"),
        allocUniform(vx, vy, config.CURL, dt),
      );
      velocity.swap();

      runPass(enc, fb.divergence.view, pipes.divergence, velocity.read.bgNearest, allocUniform(vx, vy));

      runPass(enc, pressure.write.view, pipes.clearR, pressure.read.bgNearest, allocUniform(0, 0, config.PRESSURE));
      pressure.swap();

      const pOff = allocUniform(vx, vy);
      for (let i = 0; i < config.PRESSURE_ITERATIONS; i++) {
        runPass(
          enc,
          pressure.write.view,
          pipes.pressure,
          getBind2(pressure.read, fb.divergence, nearestSampler, "nearest"),
          pOff,
        );
        pressure.swap();
      }

      runPass(
        enc,
        velocity.write.view,
        pipes.gradient,
        getBind2(pressure.read, velocity.read, linearSampler, "linear"),
        allocUniform(vx, vy),
      );
      velocity.swap();

      runPass(
        enc,
        velocity.write.view,
        pipes.advectionRg,
        getBind2(velocity.read, velocity.read, linearSampler, "linear"),
        allocUniform(vx, vy, dt, config.VELOCITY_DISSIPATION),
      );
      velocity.swap();

      runPass(
        enc,
        dye.write.view,
        pipes.advectionRgba,
        getBind2(velocity.read, dye.read, linearSampler, "linear"),
        allocUniform(vx, vy, dt, config.DENSITY_DISSIPATION),
      );
      dye.swap();
    };

    const recordBloom = (enc: WGPUCommandEncoder, source: Target, destination: Target): void => {
      if (fb.bloomChain.length < 2) return;
      const knee = config.BLOOM_THRESHOLD * config.BLOOM_SOFT_KNEE + 0.0001;
      runPass(
        enc,
        destination.view,
        pipes.bloomPrefilter,
        source.bgLinear,
        allocUniform(0, 0, 0, 0, config.BLOOM_THRESHOLD - knee, knee * 2, 0.25 / knee, config.BLOOM_THRESHOLD),
      );

      let last = destination;
      for (const dest of fb.bloomChain) {
        runPass(enc, dest.view, pipes.bloomBlur, last.bgLinear, allocUniform(last.texelSizeX, last.texelSizeY));
        last = dest;
      }
      for (let i = fb.bloomChain.length - 2; i >= 0; i--) {
        const base = fb.bloomChain[i] as Target;
        runPass(enc, base.view, pipes.bloomBlurAdd, last.bgLinear, allocUniform(last.texelSizeX, last.texelSizeY), "load");
        last = base;
      }
      runPass(
        enc,
        destination.view,
        pipes.bloomFinal,
        last.bgLinear,
        allocUniform(last.texelSizeX, last.texelSizeY, config.BLOOM_INTENSITY),
      );
    };

    const recordRays = (enc: WGPUCommandEncoder, source: Target, mask: Target, destination: Target, temp: Target): void => {
      runPass(enc, mask.view, pipes.sunraysMask, source.bgLinear, allocUniform());
      runPass(enc, destination.view, pipes.sunrays, mask.bgLinear, allocUniform(0, 0, config.SUNRAYS_WEIGHT));
      runPass(enc, temp.view, pipes.blurR, destination.bgLinear, allocUniform(destination.texelSizeX, 0));
      runPass(enc, destination.view, pipes.blurR, temp.bgLinear, allocUniform(0, destination.texelSizeY));
    };

    const pointer = {
      x: 0,
      y: 0,
      dx: 0,
      dy: 0,
      moved: false,
      at: Number.NEGATIVE_INFINITY,
      color: randomColor(),
    };

    const onMove = (e: PointerEvent): void => {
      const x = e.clientX / innerWidth;
      const y = e.clientY / innerHeight;
      const fresh = e.timeStamp - pointer.at > 120;
      pointer.at = e.timeStamp;
      if (!fresh) {
        pointer.dx = (x - pointer.x) * Math.min(aspect(), 1);
        pointer.dy = (y - pointer.y) / Math.max(aspect(), 1);
        pointer.moved = pointer.dx !== 0 || pointer.dy !== 0;
      }
      pointer.x = x;
      pointer.y = y;
    };

    let last = performance.now();
    let colorTimer = 0;
    let ambient = 3;
    let nextStreamSplashAt = 0;
    let pendingInitSplats = 5 + Math.floor(Math.random() * 20);
    let claimed = false;

    const cleanup = (): void => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      observer?.disconnect();
      observer = null;
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("visibilitychange", onVisibility);
      unsubLost?.();
      unsubLost = null;
      try {
        destroyBuffers(fb);
      } catch {}
      try {
        ubo.destroy();
      } catch {}
      try {
        ctx.unconfigure();
      } catch {}
      canvas.remove();
      releaseGpuEffect(owner);
    };
    cleanupGpu = cleanup;

    const renderFrame = (now: number): void => {
      frame = 0;
      if (stopped) return;
      if (document.hidden) return;
      const dt = Math.min((now - last) / 1000, 0.016666);
      last = now;

      if (sizeChanged) {
        sizeChanged = false;
        if (resize()) {
          const sim = resolution(config.SIM_RESOLUTION);
          const dye = resolution(config.DYE_RESOLUTION);
          const bloom = resolution(config.BLOOM_RESOLUTION);
          const rays = resolution(config.SUNRAYS_RESOLUTION);
          if (
            sim.w !== fb.velocity.width ||
            sim.h !== fb.velocity.height ||
            dye.w !== fb.dye.width ||
            dye.h !== fb.dye.height ||
            bloom.w !== fb.bloom.width ||
            bloom.h !== fb.bloom.height ||
            rays.w !== fb.rays.width ||
            rays.h !== fb.rays.height
          ) {
            fb = buildBuffers(fb);
          }
        }
      }

      colorTimer += dt * config.COLOR_UPDATE_SPEED;
      if (colorTimer >= 1) {
        colorTimer %= 1;
        pointer.color = randomColor();
      }

      slot = 0;
      const enc = device.createCommandEncoder();

      if (pendingInitSplats > 0) {
        recordRandomSplats(enc, pendingInitSplats);
        pendingInitSplats = 0;
      }

      ambient -= dt;
      if (ambient <= 0) {
        recordRandomSplats(enc, 1 + Math.floor(Math.random() * 3));
        ambient = 3 + Math.random() * 4;
      }

      if (streamSplash) {
        streamSplash = false;
        if (now >= nextStreamSplashAt) {
          nextStreamSplashAt = now + STREAM_SPLASH_INTERVAL_MS;
          recordSplat(
            enc,
            0.35 + Math.random() * 0.55,
            0.36 + Math.random() * 0.36,
            280 * (Math.random() - 0.5),
            -(200 + Math.random() * 120),
            scale(randomColor(), 4.5),
          );
        }
      }

      if (pointer.moved) {
        pointer.moved = false;
        recordSplat(
          enc,
          pointer.x,
          pointer.y,
          pointer.dx * config.SPLAT_FORCE,
          pointer.dy * config.SPLAT_FORCE,
          pointer.color,
        );
      }

      recordStep(enc, dt);
      recordBloom(enc, fb.dye.read, fb.bloom);
      recordRays(enc, fb.dye.read, fb.dye.write, fb.rays, fb.raysTemp);

      const screenView = ctx.getCurrentTexture().createView();
      runPass(
        enc,
        screenView,
        pipes.display,
        getDisplayBg(fb.dye.read, fb.bloom, fb.rays),
        allocUniform(1 / canvas.width, 1 / canvas.height),
      );

      device.queue.writeBuffer(ubo, 0, uboStage, 0, slot * (SLOT_STRIDE / 4));
      device.queue.submit([enc.finish()]);

      if (!claimed) {
        claimed = true;
        claimGpuEffect("fluid", owner);
      }

      frame = requestAnimationFrame(renderFrame);
    };

    const onVisibility = (): void => {
      if (stopped) return;
      if (document.hidden) {
        if (frame) {
          cancelAnimationFrame(frame);
          frame = 0;
        }
      } else if (!frame) {
        last = performance.now();
        frame = requestAnimationFrame(renderFrame);
      }
    };

    unsubLost = onDeviceLost(() => {
      cleanup();
      if (!stopped) activateFallback();
    });

    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);

    if (!document.hidden) {
      last = performance.now();
      frame = requestAnimationFrame(renderFrame);
    }
  })();

  return {
    pulse() {
      if (stopped) return;
      if (fallback?.pulse) fallback.pulse();
      else streamSplash = true;
    },
    stop() {
      stopped = true;
      fallback?.stop();
      fallback = null;
      cleanupGpu?.();
      cleanupGpu = null;
    },
  };
}
