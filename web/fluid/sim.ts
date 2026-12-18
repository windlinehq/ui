// Port of Pavel Dobryakov's WebGL Fluid Simulation (MIT, see LICENSE), trimmed to run as a page background.
export interface ThemeEffect {
  stop(): void;
  pulse?(): void;
}
import { context, createDoubleFbo, createFbo, type DoubleFbo, type Fbo, type Format, Program } from "./gl";
import * as S from "./shaders";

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

interface Color {
  r: number;
  g: number;
  b: number;
}

interface Buffers {
  dye: DoubleFbo;
  velocity: DoubleFbo;
  divergence: Fbo;
  curl: Fbo;
  pressure: DoubleFbo;
  bloom: Fbo;
  bloomChain: Fbo[];
  rays: Fbo;
  raysTemp: Fbo;
}

/** Fully saturated hue `h` (0..1). */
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

/** Starts the simulation on a fixed canvas behind the page, or returns null without WebGL2. */
export function startFluid(): ThemeEffect | null {
  const canvas = document.createElement("canvas");
  canvas.className = "fluid-bg";
  canvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:0;";
  canvas.setAttribute("aria-hidden", "true");
  document.body.prepend(canvas);
  const ctx = context(canvas);
  const lose = (): void => {
    ctx?.gl.getExtension("WEBGL_lose_context")?.loseContext();
    canvas.remove();
  };
  if (ctx === null) {
    lose();
    return null;
  }
  const { gl, formats } = ctx;
  const { rgba, rg, r } = formats;

  const program = (fragment: string, vertex = S.baseVertex): Program => new Program(gl, vertex, fragment);
  const blurP = program(S.blur, S.blurVertex);
  const copyP = program(S.copy);
  const clearP = program(S.clear);
  const displayP = program(S.display);
  const prefilterP = program(S.bloomPrefilter);
  const bloomBlurP = program(S.bloomBlur);
  const bloomFinalP = program(S.bloomFinal);
  const raysMaskP = program(S.sunraysMask);
  const raysP = program(S.sunrays);
  const splatP = program(S.splat);
  const advectionP = program(S.advection);
  const divergenceP = program(S.divergence);
  const curlP = program(S.curl);
  const vorticityP = program(S.vorticity);
  const pressureP = program(S.pressure);
  const gradientP = program(S.gradientSubtract);
  const programs = [
    blurP,
    copyP,
    clearP,
    displayP,
    prefilterP,
    bloomBlurP,
    bloomFinalP,
    raysMaskP,
    raysP,
    splatP,
  ];
  if (
    ![...programs, advectionP, divergenceP, curlP, vorticityP, pressureP, gradientP].every((p) => p.linked)
  ) {
    lose();
    return null;
  }

  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, -1, 1, 1, 1, 1, -1]), gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.enableVertexAttribArray(0);

  const blit = (target: Fbo | null): void => {
    gl.viewport(0, 0, target?.width ?? gl.drawingBufferWidth, target?.height ?? gl.drawingBufferHeight);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target?.fbo ?? null);
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
  };

  const aspect = (): number => canvas.width / canvas.height;
  const resolution = (res: number): { w: number; h: number } => {
    const a = Math.max(aspect(), 1 / aspect());
    const min = Math.round(res);
    const max = Math.round(res * a);
    return canvas.width > canvas.height ? { w: max, h: min } : { w: min, h: max };
  };
  const dispose = (f: Fbo): void => {
    gl.deleteFramebuffer(f.fbo);
    gl.deleteTexture(f.texture);
  };
  const resizeDouble = (target: DoubleFbo, w: number, h: number, f: Format): DoubleFbo => {
    if (target.width === w && target.height === h) return target;
    const next = createFbo(gl, w, h, f, gl.LINEAR);
    copyP.bind();
    gl.uniform1i(copyP.u("uTexture"), target.read.attach(0));
    blit(next);
    dispose(target.read);
    dispose(target.write);
    target.read = next;
    target.write = createFbo(gl, w, h, f, gl.LINEAR);
    target.width = w;
    target.height = h;
    target.texelSizeX = 1 / w;
    target.texelSizeY = 1 / h;
    return target;
  };

  const buffers = (prev?: Buffers): Buffers => {
    const sim = resolution(config.SIM_RESOLUTION);
    const dye = resolution(config.DYE_RESOLUTION);
    const bloom = resolution(config.BLOOM_RESOLUTION);
    const rays = resolution(config.SUNRAYS_RESOLUTION);
    gl.disable(gl.BLEND);
    if (prev !== undefined)
      for (const f of [
        prev.divergence,
        prev.curl,
        prev.pressure.read,
        prev.pressure.write,
        prev.bloom,
        prev.rays,
        prev.raysTemp,
        ...prev.bloomChain,
      ])
        dispose(f);
    const bloomChain: Fbo[] = [];
    for (let i = 0; i < config.BLOOM_ITERATIONS; i++) {
      const w = bloom.w >> (i + 1);
      const h = bloom.h >> (i + 1);
      if (w < 2 || h < 2) break;
      bloomChain.push(createFbo(gl, w, h, rgba, gl.LINEAR));
    }
    return {
      dye: prev
        ? resizeDouble(prev.dye, dye.w, dye.h, rgba)
        : createDoubleFbo(gl, dye.w, dye.h, rgba, gl.LINEAR),
      velocity: prev
        ? resizeDouble(prev.velocity, sim.w, sim.h, rg)
        : createDoubleFbo(gl, sim.w, sim.h, rg, gl.LINEAR),
      divergence: createFbo(gl, sim.w, sim.h, r, gl.NEAREST),
      curl: createFbo(gl, sim.w, sim.h, r, gl.NEAREST),
      pressure: createDoubleFbo(gl, sim.w, sim.h, r, gl.NEAREST),
      bloom: createFbo(gl, bloom.w, bloom.h, rgba, gl.LINEAR),
      bloomChain,
      rays: createFbo(gl, rays.w, rays.h, r, gl.LINEAR),
      raysTemp: createFbo(gl, rays.w, rays.h, r, gl.LINEAR),
    };
  };

  const resize = (): boolean => {
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    // The CSS canvas still fills the viewport. Only its backing buffer gets smaller.
    const ratio = Math.min(1, Math.sqrt(MAX_DRAWING_PIXELS / (width * height)));
    const w = Math.max(1, Math.floor(width * ratio));
    const h = Math.max(1, Math.floor(height * ratio));
    if (canvas.width === w && canvas.height === h) return false;
    canvas.width = w;
    canvas.height = h;
    return true;
  };
  resize();
  let fb = buffers();
  let sizeChanged = false;
  const observer = new ResizeObserver(() => {
    sizeChanged = true;
  });
  observer.observe(canvas);

  const splat = (x: number, y: number, dx: number, dy: number, color: Color): void => {
    splatP.bind();
    gl.uniform1i(splatP.u("uTarget"), fb.velocity.read.attach(0));
    gl.uniform1f(splatP.u("aspectRatio"), aspect());
    gl.uniform2f(splatP.u("point"), x, y);
    gl.uniform3f(splatP.u("color"), dx, dy, 0);
    gl.uniform1f(splatP.u("radius"), (config.SPLAT_RADIUS / 100) * Math.max(aspect(), 1));
    blit(fb.velocity.write);
    fb.velocity.swap();
    gl.uniform1i(splatP.u("uTarget"), fb.dye.read.attach(0));
    gl.uniform3f(splatP.u("color"), color.r, color.g, color.b);
    blit(fb.dye.write);
    fb.dye.swap();
  };
  const randomSplats = (n: number): void => {
    for (let i = 0; i < n; i++)
      splat(
        Math.random(),
        Math.random(),
        1000 * (Math.random() - 0.5),
        1000 * (Math.random() - 0.5),
        scale(randomColor(), 10),
      );
  };

  const step = (dt: number): void => {
    const { velocity, pressure, dye } = fb;
    gl.disable(gl.BLEND);
    const texel = (p: Program): void =>
      gl.uniform2f(p.u("texelSize"), velocity.texelSizeX, velocity.texelSizeY);

    curlP.bind();
    texel(curlP);
    gl.uniform1i(curlP.u("uVelocity"), velocity.read.attach(0));
    blit(fb.curl);

    vorticityP.bind();
    texel(vorticityP);
    gl.uniform1i(vorticityP.u("uVelocity"), velocity.read.attach(0));
    gl.uniform1i(vorticityP.u("uCurl"), fb.curl.attach(1));
    gl.uniform1f(vorticityP.u("curl"), config.CURL);
    gl.uniform1f(vorticityP.u("dt"), dt);
    blit(velocity.write);
    velocity.swap();

    divergenceP.bind();
    texel(divergenceP);
    gl.uniform1i(divergenceP.u("uVelocity"), velocity.read.attach(0));
    blit(fb.divergence);

    clearP.bind();
    gl.uniform1i(clearP.u("uTexture"), pressure.read.attach(0));
    gl.uniform1f(clearP.u("value"), config.PRESSURE);
    blit(pressure.write);
    pressure.swap();

    pressureP.bind();
    texel(pressureP);
    gl.uniform1i(pressureP.u("uDivergence"), fb.divergence.attach(0));
    for (let i = 0; i < config.PRESSURE_ITERATIONS; i++) {
      gl.uniform1i(pressureP.u("uPressure"), pressure.read.attach(1));
      blit(pressure.write);
      pressure.swap();
    }

    gradientP.bind();
    texel(gradientP);
    gl.uniform1i(gradientP.u("uPressure"), pressure.read.attach(0));
    gl.uniform1i(gradientP.u("uVelocity"), velocity.read.attach(1));
    blit(velocity.write);
    velocity.swap();

    advectionP.bind();
    texel(advectionP);
    const id = velocity.read.attach(0);
    gl.uniform1i(advectionP.u("uVelocity"), id);
    gl.uniform1i(advectionP.u("uSource"), id);
    gl.uniform1f(advectionP.u("dt"), dt);
    gl.uniform1f(advectionP.u("dissipation"), config.VELOCITY_DISSIPATION);
    blit(velocity.write);
    velocity.swap();

    gl.uniform1i(advectionP.u("uVelocity"), velocity.read.attach(0));
    gl.uniform1i(advectionP.u("uSource"), dye.read.attach(1));
    gl.uniform1f(advectionP.u("dissipation"), config.DENSITY_DISSIPATION);
    blit(dye.write);
    dye.swap();
  };

  const applyBloom = (source: Fbo, destination: Fbo): void => {
    if (fb.bloomChain.length < 2) return;
    gl.disable(gl.BLEND);
    prefilterP.bind();
    const knee = config.BLOOM_THRESHOLD * config.BLOOM_SOFT_KNEE + 0.0001;
    gl.uniform3f(prefilterP.u("curve"), config.BLOOM_THRESHOLD - knee, knee * 2, 0.25 / knee);
    gl.uniform1f(prefilterP.u("threshold"), config.BLOOM_THRESHOLD);
    gl.uniform1i(prefilterP.u("uTexture"), source.attach(0));
    blit(destination);

    let last = destination;
    bloomBlurP.bind();
    for (const dest of fb.bloomChain) {
      gl.uniform2f(bloomBlurP.u("texelSize"), last.texelSizeX, last.texelSizeY);
      gl.uniform1i(bloomBlurP.u("uTexture"), last.attach(0));
      blit(dest);
      last = dest;
    }
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.enable(gl.BLEND);
    for (let i = fb.bloomChain.length - 2; i >= 0; i--) {
      const base = fb.bloomChain[i] as Fbo;
      gl.uniform2f(bloomBlurP.u("texelSize"), last.texelSizeX, last.texelSizeY);
      gl.uniform1i(bloomBlurP.u("uTexture"), last.attach(0));
      blit(base);
      last = base;
    }
    gl.disable(gl.BLEND);
    bloomFinalP.bind();
    gl.uniform2f(bloomFinalP.u("texelSize"), last.texelSizeX, last.texelSizeY);
    gl.uniform1i(bloomFinalP.u("uTexture"), last.attach(0));
    gl.uniform1f(bloomFinalP.u("intensity"), config.BLOOM_INTENSITY);
    blit(destination);
  };

  const applyRays = (source: Fbo, mask: Fbo, destination: Fbo, temp: Fbo): void => {
    gl.disable(gl.BLEND);
    raysMaskP.bind();
    gl.uniform1i(raysMaskP.u("uTexture"), source.attach(0));
    blit(mask);
    raysP.bind();
    gl.uniform1f(raysP.u("weight"), config.SUNRAYS_WEIGHT);
    gl.uniform1i(raysP.u("uTexture"), mask.attach(0));
    blit(destination);
    blurP.bind();
    gl.uniform2f(blurP.u("texelSize"), destination.texelSizeX, 0);
    gl.uniform1i(blurP.u("uTexture"), destination.attach(0));
    blit(temp);
    gl.uniform2f(blurP.u("texelSize"), 0, destination.texelSizeY);
    gl.uniform1i(blurP.u("uTexture"), temp.attach(0));
    blit(destination);
  };

  const render = (): void => {
    applyBloom(fb.dye.read, fb.bloom);
    applyRays(fb.dye.read, fb.dye.write, fb.rays, fb.raysTemp);
    gl.disable(gl.BLEND);
    displayP.bind();
    gl.uniform2f(displayP.u("texelSize"), 1 / gl.drawingBufferWidth, 1 / gl.drawingBufferHeight);
    gl.uniform1i(displayP.u("uTexture"), fb.dye.read.attach(0));
    gl.uniform1i(displayP.u("uBloom"), fb.bloom.attach(1));
    gl.uniform1i(displayP.u("uSunrays"), fb.rays.attach(3));
    blit(null);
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
    const y = 1 - e.clientY / innerHeight;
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
  let streamSplash = false;
  let nextStreamSplashAt = 0;
  let frame = 0;
  const update = (now: number): void => {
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
        )
          fb = buffers(fb);
      }
    }
    colorTimer += dt * config.COLOR_UPDATE_SPEED;
    if (colorTimer >= 1) {
      colorTimer %= 1;
      pointer.color = randomColor();
    }
    ambient -= dt;
    if (ambient <= 0) {
      randomSplats(1 + Math.floor(Math.random() * 3));
      ambient = 3 + Math.random() * 4;
    }
    if (streamSplash) {
      streamSplash = false;
      if (now >= nextStreamSplashAt) {
        nextStreamSplashAt = now + STREAM_SPLASH_INTERVAL_MS;
        splat(
          0.35 + Math.random() * 0.55,
          0.28 + Math.random() * 0.36,
          280 * (Math.random() - 0.5),
          200 + Math.random() * 120,
          scale(randomColor(), 4.5),
        );
      }
    }
    if (pointer.moved) {
      pointer.moved = false;
      splat(
        pointer.x,
        pointer.y,
        pointer.dx * config.SPLAT_FORCE,
        pointer.dy * config.SPLAT_FORCE,
        pointer.color,
      );
    }
    step(dt);
    render();
    frame = requestAnimationFrame(update);
  };

  randomSplats(5 + Math.floor(Math.random() * 20));
  window.addEventListener("pointermove", onMove, { passive: true });
  frame = requestAnimationFrame(update);
  return {
    pulse() {
      streamSplash = true;
    },
    stop() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("pointermove", onMove);
      lose();
    },
  };
}

(globalThis as unknown as { WindlineFluid?: { startFluid: typeof startFluid } }).WindlineFluid = { startFluid };
