import type { ShaderEffectSpec } from "./runner";

const AURORA_BG = /* wgsl */ `
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let uv = in.uv;
  let aspect = u.resolution.x / max(u.resolution.y, 1.0);
  let p = vec2f((uv.x - 0.5) * aspect, uv.y - 0.5);
  let t = u.time * 0.18;
  let pulse = u.pulse;

  // Deep arctic night base (#070912)
  var col = vec3f(0.027, 0.035, 0.071);

  // Subtle ambient aurora glow orbs matching the theme's emerald / violet / sky palette
  let d1 = length((uv - vec2f(0.30 + sin(t * 0.7) * 0.06, 0.34 + cos(t * 0.5) * 0.05)) * vec2f(1.0, 1.35));
  let d2 = length((uv - vec2f(0.76 + cos(t * 0.6) * 0.06, 0.24 + sin(t * 0.8) * 0.05)) * vec2f(1.15, 1.2));
  let d3 = length((uv - vec2f(0.58 + sin(t * 0.5 + 1.4) * 0.07, 0.72 + cos(t * 0.6) * 0.05)) * vec2f(0.9, 1.45));

  let emerald = vec3f(0.204, 0.827, 0.600);
  let violet = vec3f(0.545, 0.361, 0.965);
  let sky = vec3f(0.220, 0.741, 0.973);

  col += emerald * exp(-d1 * d1 * 6.5) * 0.34;
  col += violet * exp(-d2 * d2 * 6.0) * 0.38;
  col += sky * exp(-d3 * d3 * 5.8) * 0.26;

  // Flowing northern-lights ribbons
  let warp = fbm4(vec2f(p.x * 1.4 + t * 0.6, p.y * 0.8 - t * 0.25));
  let rayX = p.x * 2.4 + warp * 1.85;
  let curtain1 = sin(rayX * 2.3 + t * 1.5) * 0.5 + 0.5;
  let curtain2 = sin(rayX * 3.7 - t * 1.1 + 1.7) * 0.5 + 0.5;
  let b1 = (p.y + 0.14 - (warp - 0.5) * 0.35) * 4.2;
  let b2 = (p.y - 0.05 - (curtain1 - 0.5) * 0.22) * 3.6;
  let band1 = exp(-(b1 * b1));
  let band2 = exp(-(b2 * b2));

  // Fine vertical aurora striations
  let rays = 0.55 + 0.45 * vnoise(vec2f(rayX * 7.0, uv.y * 2.5 - t * 1.4));
  let ribbonCol1 = mix(emerald, sky, smoothstep(0.15, 0.85, uv.x));
  let ribbonCol2 = mix(violet, emerald, curtain2);

  let boost = 1.0 + pulse * 0.35;
  col += ribbonCol1 * band1 * (0.28 + 0.45 * curtain1) * rays * 0.42 * boost;
  col += ribbonCol2 * band2 * (0.22 + 0.48 * curtain2) * rays * 0.30 * boost;

  // Faint upper-sky starfield
  let starCoord = uv * vec2f(aspect * 70.0, 70.0);
  let starGrid = floor(starCoord);
  let starLocal = fract(starCoord) - vec2f(0.5);
  let sr = hash21(starGrid);
  if (sr > 0.985) {
    let twinkle = 0.5 + 0.5 * sin(u.time * (1.5 + sr * 4.0) + sr * 50.0);
    let starMask = (1.0 - smoothstep(0.0, 0.16, length(starLocal))) * (1.0 - smoothstep(0.1, 0.75, uv.y));
    col += vec3f(0.85, 0.94, 1.0) * starMask * twinkle * 0.45;
  }

  // Gentle saturation lift matching saturate(1.2)
  let lum = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  col = mix(vec3f(lum), col, 1.18);
  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

const LAVA_LAMP_BG = /* wgsl */ `
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let uv = in.uv;
  let aspect = u.resolution.x / max(u.resolution.y, 1.0);
  let p = vec2f((uv.x - 0.5) * aspect, uv.y);
  let t = u.time * 0.22;
  let pulse = u.pulse;

  // Deep plum glass interior (#1d0b2b)
  var col = vec3f(0.114, 0.043, 0.169);

  // Heated bottom bulb glow
  let heatDist = length(vec2f((uv.x - 0.5) * 1.1, (uv.y - 1.08) * 1.9));
  col += vec3f(1.0, 0.62, 0.24) * exp(-heatDist * heatDist * 3.8) * (0.42 + pulse * 0.14);
  // Cooler magenta top glow
  let topDist = length(vec2f((uv.x - 0.5) * 1.15, (uv.y + 0.08) * 2.1));
  col += vec3f(0.761, 0.094, 0.357) * exp(-topDist * topDist * 4.5) * 0.28;

  // 7 rising & merging viscous wax metaballs
  var d = 10.0;
  var heatSum = 0.0;
  var weightSum = 0.0001;

  for (var i: i32 = 0; i < 7; i++) {
    let fi = f32(i);
    let speed = 0.45 + 0.12 * sin(fi * 2.1 + 0.5);
    let phase = fi * 1.37;
    let cx = sin(t * speed * 0.85 + phase) * 0.36 * aspect + cos(t * 0.31 + fi * 2.7) * 0.12 * aspect;
    let cy = 0.52 + sin(t * speed + fi * 1.9) * 0.38;
    let r = 0.13 + 0.055 * sin(t * 0.7 + fi * 2.3);

    // Subtle vertical teardrop stretch
    let q = vec2f((p.x - cx) * 1.05, (p.y - cy) * 0.92);
    let di = length(q) - r;
    d = smin(d, di, 0.22);

    let w = exp(-max(di + r, 0.0) * 5.0);
    heatSum += w * cy;
    weightSum += w;
  }

  // Bottom wax pool
  let pool = (1.0 - uv.y) - 0.07 - 0.025 * sin(p.x * 4.0 + t * 1.2);
  d = smin(d, pool, 0.18);

  let heat = clamp(heatSum / weightSum, 0.0, 1.0);
  // Warm lava wax palette from cool magenta top to molten amber bottom
  let magenta = vec3f(0.761, 0.094, 0.357);
  let coral = vec3f(1.000, 0.369, 0.384);
  let orange = vec3f(0.847, 0.263, 0.082);
  let amber = vec3f(0.910, 0.565, 0.110);
  let gold = vec3f(1.000, 0.702, 0.278);

  var wax = mix(magenta, coral, smoothstep(0.1, 0.55, heat));
  wax = mix(wax, orange, smoothstep(0.35, 0.75, heat));
  wax = mix(wax, amber, smoothstep(0.55, 0.92, heat));

  // Soft outer backlit halo
  let halo = exp(-max(d, 0.0) * 7.5);
  col += mix(magenta, amber, uv.y) * halo * (0.48 + pulse * 0.14);

  // Smooth wax interior with subsurface illumination
  let inside = 1.0 - smoothstep(-0.02, 0.04, d);
  let core = 1.0 - smoothstep(-0.18, -0.01, d);
  let rim = smoothstep(-0.06, 0.01, d) * inside;
  let waxLit = wax * (0.78 + 0.35 * core) + gold * (rim * 0.38 + core * uv.y * 0.35);

  col = mix(col, waxLit, inside * 0.88);
  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

const SYNTHWAVE_BG = /* wgsl */ `
fn mountainHeight(x: f32) -> f32 {
  var h = 0.0;
  h += abs(vnoise(vec2f(x * 3.2, 1.5)) - 0.5) * 0.13;
  h += abs(vnoise(vec2f(x * 7.5 + 4.2, 3.1)) - 0.5) * 0.055;
  h += abs(vnoise(vec2f(x * 16.0 + 9.0, 6.3)) - 0.5) * 0.02;
  // Clear a valley around the center sun
  let valley = smoothstep(0.08, 0.45, abs(x));
  return h * (0.28 + 0.72 * valley);
}

@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let uv = in.uv;
  let aspect = u.resolution.x / max(u.resolution.y, 1.0);
  let t = u.time;
  let pulse = u.pulse;
  let horizon = 0.68;

  // Twilight synthwave sky (#1a0b2e -> #28104a -> magenta horizon haze)
  var col = mix(vec3f(0.055, 0.016, 0.118), vec3f(0.145, 0.051, 0.245), smoothstep(0.0, horizon, uv.y));
  let hy = (uv.y - horizon) * 8.0;
  let haze = exp(-(hy * hy));
  col += vec3f(0.69, 0.15, 0.88) * haze * (0.26 + pulse * 0.12);

  // Precompute perspective grid derivatives outside non-uniform control flow (WGSL requirement for fwidth)
  let gridY = max(uv.y - horizon, 0.002);
  let gridZ = 0.22 / gridY;
  let grid = vec2f((uv.x - 0.5) * aspect * gridZ * 2.2, gridZ * 2.2 - t * 1.15);
  let fw = max(fwidth(grid), vec2f(0.002));

  if (uv.y < horizon) {
    // Twinkling retro stars
    let sc = uv * vec2f(aspect * 65.0, 65.0);
    let sg = floor(sc);
    let sl = fract(sc) - vec2f(0.5);
    let r = hash21(sg);
    if (r > 0.982) {
      let tw = 0.55 + 0.45 * sin(t * (2.0 + r * 3.0) + r * 40.0);
      let st = (1.0 - smoothstep(0.0, 0.18, length(sl))) * (1.0 - smoothstep(0.35, horizon, uv.y));
      col += mix(vec3f(0.62, 0.97, 1.0), vec3f(1.0, 0.82, 0.98), fract(r * 13.7)) * st * tw * 0.55;
    }

    // Sliced retrowave sun positioned behind horizon
    let sunCenter = vec2f(0.5, horizon - 0.08);
    let sp = vec2f((uv.x - sunCenter.x) * aspect, uv.y - sunCenter.y);
    let sd = length(sp);
    let sunR = 0.21;

    // Atmospheric magenta drop-shadow bloom behind sun
    col += vec3f(1.0, 0.169, 0.839) * exp(-sd * 5.2) * (0.34 + pulse * 0.12);

    let sunMask = 1.0 - smoothstep(sunR - 0.004, sunR + 0.004, sd);
    if (sunMask > 0.0) {
      let sy = clamp((uv.y - (sunCenter.y - sunR)) / (2.0 * sunR), 0.0, 1.0);
      var sunCol = mix(vec3f(1.0, 0.894, 0.420), vec3f(1.0, 0.478, 0.349), smoothstep(0.10, 0.48, sy));
      sunCol = mix(sunCol, vec3f(1.0, 0.169, 0.839), smoothstep(0.45, 0.88, sy));

      // Horizontal retro slices in the lower half of the sun
      var slice = 1.0;
      if (sy > 0.48) {
        let local = (sy - 0.48) / 0.52;
        let stripe = fract(local * 5.5);
        let gap = 0.16 + local * 0.38;
        slice = smoothstep(gap - 0.04, gap + 0.04, stripe);
      }
      col = mix(col, sunCol, sunMask * slice * 0.58);
    }

    // Distant silhouette mountains
    let mx = (uv.x - 0.5) * aspect;
    let mh = mountainHeight(mx);
    let mDist = (horizon - uv.y) - mh;
    if (mDist < 0.008) {
      let mFill = 1.0 - smoothstep(-0.003, 0.003, mDist);
      let mRim = exp(-abs(mDist) * 260.0);
      col = mix(col, vec3f(0.08, 0.025, 0.165), mFill * 0.92);
      col += vec3f(0.0, 0.94, 1.0) * mRim * 0.25;
    }
  } else {
    // Infinite anti-aliased perspective neon grid
    let distToLine = abs(fract(grid - vec2f(0.5)) - vec2f(0.5)) / fw;
    let line = 1.0 - min(min(distToLine.x, distToLine.y), 1.0);

    // Distance fade near horizon
    let depthFade = smoothstep(0.0, 0.11, gridY) * (1.0 - smoothstep(0.18, 0.38, gridY) * 0.15);
    let floorBase = mix(vec3f(0.15, 0.04, 0.27), vec3f(0.075, 0.024, 0.155), smoothstep(0.0, 0.32, gridY));
    let neon = mix(vec3f(1.0, 0.31, 0.847), vec3f(0.69, 0.15, 1.0), 0.25);
    col = floorBase + neon * line * depthFade * (0.72 + pulse * 0.22);
    // Horizon reflection glow
    col += vec3f(1.0, 0.25, 0.82) * exp(-gridY * 16.0) * 0.35;
  }

  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

const NEON_ANIME_RICE_BG = /* wgsl */ `
fn rainbowPalette(a_in: f32) -> vec3f {
  let a = fract(a_in);
  let c0 = vec3f(1.000, 0.000, 0.784); // #ff00c8
  let c1 = vec3f(0.478, 0.000, 1.000); // #7a00ff
  let c2 = vec3f(0.000, 0.898, 1.000); // #00e5ff
  let c3 = vec3f(0.000, 1.000, 0.616); // #00ff9d
  let c4 = vec3f(1.000, 0.949, 0.000); // #fff200
  let c5 = vec3f(1.000, 0.369, 0.000); // #ff5e00

  let s = a * 6.0;
  let f = fract(s);
  let sm = f * f * (3.0 - 2.0 * f);
  if (s < 1.0) { return mix(c0, c1, sm); }
  if (s < 2.0) { return mix(c1, c2, sm); }
  if (s < 3.0) { return mix(c2, c3, sm); }
  if (s < 4.0) { return mix(c3, c4, sm); }
  if (s < 5.0) { return mix(c4, c5, sm); }
  return mix(c5, c0, sm);
}

@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let uv = in.uv;
  let aspect = u.resolution.x / max(u.resolution.y, 1.0);
  let p = vec2f((uv.x - 0.5) * aspect, uv.y - 0.5);
  let t = u.time;
  let pulse = u.pulse;

  let spin = t / 6.0;
  let angle = atan2(p.y, p.x) / 6.2831853 + 0.5 + spin;
  let r = length(p);

  // Analytic soft angular + radial diffusion replacing blur(70px) conic-gradient
  let blurSpread = 0.065 + 0.14 * exp(-r * 3.5);
  var conic = rainbowPalette(angle) * 0.44;
  conic += rainbowPalette(angle + blurSpread) * 0.28;
  conic += rainbowPalette(angle - blurSpread) * 0.28;

  // Soft swirling plasma modulation
  let swirl = fbm4(p * 2.2 + vec2f(cos(t * 0.4), sin(t * 0.4)) * 0.6);
  conic = mix(conic, rainbowPalette(angle + (swirl - 0.5) * 0.25), 0.35);

  // Saturate boost matching saturate(2.2) without clipping harshly
  let lum = dot(conic, vec3f(0.2126, 0.7152, 0.0722));
  conic = clamp(mix(vec3f(lum), conic, 1.65), vec3f(0.0), vec3f(1.0));

  let base = vec3f(0.165, 0.000, 0.278); // #2a0047
  let col = mix(base, conic, 0.52 + pulse * 0.12);
  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

const NEON_ANIME_RICE_OVERLAY = /* wgsl */ `
fn fourPointStar(p: vec2f, size: f32) -> f32 {
  let q = abs(p) / max(size, 0.001);
  let cross = exp(-q.x * 10.0) * exp(-q.y * 1.9) + exp(-q.y * 10.0) * exp(-q.x * 1.9);
  let core = exp(-dot(q, q) * 8.0);
  return clamp(cross * 0.75 + core, 0.0, 1.0);
}

@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let px = in.uv * u.resolution;
  let t = u.time;
  let pulse = u.pulse;

  // Gently drifting 150px sparkle tile matching the original anime sparkle SVG
  let drift = vec2f(sin(t * 0.9) * 10.0, -cos(t * 0.9) * 14.0);
  let cellSize = 150.0;
  let tileCoord = (px + drift) / cellSize;
  let cell = floor(tileCoord);
  let local = fract(tileCoord);

  var alpha = 0.0;
  var tint = vec3f(1.0, 1.0, 1.0);

  for (var i: i32 = 0; i < 3; i++) {
    let fi = f32(i);
    let seed = hash22(cell + vec2f(fi * 17.3, fi * 9.7));
    let pos = vec2f(0.15) + seed * 0.70;
    let d = (local - pos) * cellSize;
    let size = 6.0 + fract(seed.x * 7.1) * 8.0;
    let phase = seed.y * 6.2831853;
    let twinkle = 0.25 + 0.75 * (0.5 + 0.5 * sin(t * (2.6 + fi * 0.7) + phase));
    let star = fourPointStar(d, size) * twinkle;
    alpha = max(alpha, star);
    let c = select(vec3f(1.0, 0.98, 0.85), vec3f(0.75, 1.0, 1.0), i == 1);
    tint = mix(tint, c, star * 0.45);
  }

  let a = clamp(alpha * (0.58 + pulse * 0.3), 0.0, 0.88);
  return vec4f(tint * a, a);
}
`;

const GOLDEN_HOUR_BG = /* wgsl */ `
fn skyStage(y: f32, top: vec3f, mid: vec3f, bot: vec3f) -> vec3f {
  let lo = mix(top, mid, smoothstep(0.0, 0.52, y));
  return mix(lo, bot, smoothstep(0.45, 1.0, y));
}

@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let uv = in.uv;
  let aspect = u.resolution.x / max(u.resolution.y, 1.0);
  let s = clamp(u.extra.x, 0.0, 1.0); // scroll progress: 0=dawn, 0.35=day, 0.70=golden, 1.0=dusk
  let t = u.time;
  let pulse = u.pulse;

  // 4-stage palette matching golden-hour/theme.css
  let dawn = skyStage(uv.y, vec3f(0.114, 0.157, 0.282), vec3f(0.275, 0.337, 0.541), vec3f(0.878, 0.584, 0.416));
  let day = skyStage(uv.y, vec3f(0.110, 0.290, 0.518), vec3f(0.227, 0.435, 0.671), vec3f(0.525, 0.702, 0.847));
  let golden = skyStage(uv.y, vec3f(0.212, 0.224, 0.478), vec3f(0.659, 0.353, 0.471), vec3f(0.961, 0.659, 0.384));
  let dusk = skyStage(uv.y, vec3f(0.043, 0.043, 0.141), vec3f(0.165, 0.114, 0.290), vec3f(0.706, 0.275, 0.353));

  var col = dawn;
  if (s < 0.35) {
    col = mix(dawn, day, smoothstep(0.0, 0.35, s));
  } else if (s < 0.70) {
    col = mix(day, golden, smoothstep(0.35, 0.70, s));
  } else {
    col = mix(golden, dusk, smoothstep(0.70, 1.0, s));
  }

  // Sun arc across the sky matching gh-sun keyframes
  var sunPos = vec2f(0.12, 0.82);
  var sunOp = 0.95;
  if (s < 0.35) {
    let k = s / 0.35;
    sunPos = mix(vec2f(0.12, 0.82), vec2f(0.42, 0.07), k);
    sunOp = mix(0.95, 1.0, k);
  } else if (s < 0.70) {
    let k = (s - 0.35) / 0.35;
    sunPos = mix(vec2f(0.42, 0.07), vec2f(0.66, 0.48), k);
    sunOp = mix(1.0, 0.95, k);
  } else {
    let k = (s - 0.70) / 0.30;
    sunPos = mix(vec2f(0.66, 0.48), vec2f(0.84, 0.98), k);
    sunOp = mix(0.95, 0.65, k);
  }

  let sd = length(vec2f((uv.x - sunPos.x) * aspect, uv.y - sunPos.y));
  let sunCore = 1.0 - smoothstep(0.025, 0.045, sd);
  let sunHalo = exp(-sd * 6.5);
  let sunMie = exp(-sd * 2.2);
  let warmFactor = smoothstep(0.35, 0.85, s) + (1.0 - smoothstep(0.0, 0.25, s));
  let haloCol = mix(vec3f(1.0, 0.94, 0.82), vec3f(1.0, 0.58, 0.32), clamp(warmFactor, 0.0, 1.0));
  col += haloCol * sunMie * (0.28 + pulse * 0.08) * sunOp;
  col += vec3f(1.0, 0.81, 0.44) * sunHalo * 0.55 * sunOp;
  col = mix(col, vec3f(1.0, 0.96, 0.78), sunCore * sunOp);

  // Subtle wispy high-altitude clouds lit by the current sky stage
  let cloudNoise = fbm4(vec2f(uv.x * 3.8 * aspect + t * 0.015, uv.y * 5.2));
  let cloudBand = smoothstep(0.48, 0.78, cloudNoise) * smoothstep(0.05, 0.35, uv.y) * (1.0 - smoothstep(0.65, 0.95, uv.y));
  let cloudTint = mix(vec3f(1.0, 0.95, 0.92), vec3f(1.0, 0.72, 0.55), clamp(warmFactor, 0.0, 1.0));
  col = mix(col, cloudTint, cloudBand * 0.16);

  // Moon + twinkling starfield fade in at dusk (s: 0.68..1.0)
  let night = smoothstep(0.68, 1.0, s);
  if (night > 0.001) {
    let md = length(vec2f((uv.x - 0.80) * aspect, uv.y - 0.15));
    let moonDisk = 1.0 - smoothstep(0.013, 0.016, md);
    let moonGlow = exp(-md * 22.0);
    col += vec3f(1.0, 0.985, 0.91) * (moonGlow * 0.32 + moonDisk * 0.95) * night;

    let sc = uv * vec2f(aspect * 55.0, 55.0);
    let sg = floor(sc);
    let sl = fract(sc) - vec2f(0.5);
    let r = hash21(sg);
    if (r > 0.978) {
      let tw = 0.6 + 0.4 * sin(t * (1.4 + r * 3.0) + r * 40.0);
      let st = (1.0 - smoothstep(0.0, 0.16, length(sl))) * (1.0 - smoothstep(0.35, 0.82, uv.y));
      col += vec3f(1.0, 0.98, 0.94) * st * tw * night * 0.85;
    }
  }

  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

const FRUTIGER_AERO_BG = /* wgsl */ `
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let uv = in.uv;
  let aspect = u.resolution.x / max(u.resolution.y, 1.0);
  let t = u.time;
  let pulse = u.pulse;

  // Radiant Frutiger Aero sky (#0874d6 -> #38b9ef -> #c9f4ff)
  var col = mix(vec3f(0.031, 0.455, 0.839), vec3f(0.220, 0.725, 0.937), smoothstep(0.0, 0.46, uv.y));
  col = mix(col, vec3f(0.788, 0.957, 1.000), smoothstep(0.42, 0.72, uv.y));

  // Blazing upper-right sun + glossy diagonal lens flare rays
  let sunPos = vec2f(0.84, 0.15);
  let sp = vec2f((uv.x - sunPos.x) * aspect, uv.y - sunPos.y);
  let sd = length(sp);
  col += vec3f(0.75, 1.0, 0.97) * exp(-sd * 3.6) * 0.62;
  col += vec3f(1.0, 1.0, 1.0) * exp(-sd * 11.0) * 0.92;
  let rayAngle = atan2(sp.y, sp.x);
  let rayBase = max(0.5 + 0.5 * cos(rayAngle * 6.0 + 0.4), 0.0);
  let rays = pow(rayBase, 6.0) * exp(-sd * 2.4);
  col += vec3f(0.85, 1.0, 1.0) * rays * (0.22 + pulse * 0.12);

  // Soft volumetric FBM clouds drifting across the sky
  let cUv = vec2f(uv.x * aspect * 1.65 - t * 0.012, uv.y * 3.1);
  let cn = fbm4(cUv);
  let cMask = smoothstep(0.50, 0.78, cn) * smoothstep(0.02, 0.16, uv.y) * (1.0 - smoothstep(0.44, 0.60, uv.y));
  let cShade = mix(vec3f(0.82, 0.96, 1.0), vec3f(1.0, 1.0, 1.0), smoothstep(0.52, 0.76, cn));
  col = mix(col, cShade, cMask * 0.82);

  // Shimmering aqua water horizon band
  let waterTop = 0.61 + 0.012 * sin(uv.x * 5.0);
  if (uv.y > waterTop) {
    let wy = clamp((uv.y - waterTop) / 0.16, 0.0, 1.0);
    var water = mix(vec3f(0.545, 0.910, 1.0), vec3f(0.039, 0.455, 0.722), wy);
    let ripple = sin(uv.x * 48.0 + t * 1.4 + vnoise(vec2f(uv.x * 10.0, wy * 16.0)) * 5.0);
    let glint = smoothstep(0.72, 0.98, ripple) * (1.0 - wy * 0.6);
    water += vec3f(0.85, 1.0, 1.0) * glint * 0.25;
    col = mix(col, water, smoothstep(waterTop, waterTop + 0.01, uv.y));
  }

  // Rolling sunlit emerald grass hills (back + front layers)
  let hill1 = 0.69 - 0.045 * sin(uv.x * 4.2 + 0.4) - 0.022 * cos(uv.x * 8.5);
  let hill2 = 0.77 - 0.055 * sin(uv.x * 3.1 - 0.9) - 0.018 * sin(uv.x * 6.8 + 1.2);
  let hill3 = 0.88 - 0.035 * sin(uv.x * 3.7 + 1.8);

  if (uv.y > hill1 - 0.004) {
    let m1 = smoothstep(hill1 - 0.003, hill1 + 0.003, uv.y);
    let g1 = mix(vec3f(0.608, 0.918, 0.380), vec3f(0.263, 0.741, 0.247), clamp((uv.y - hill1) * 4.5, 0.0, 1.0));
    col = mix(col, g1, m1);
  }
  if (uv.y > hill2 - 0.004) {
    let m2 = smoothstep(hill2 - 0.003, hill2 + 0.003, uv.y);
    let g2 = mix(vec3f(0.45, 0.84, 0.32), vec3f(0.086, 0.518, 0.208), clamp((uv.y - hill2) * 4.2, 0.0, 1.0));
    col = mix(col, g2, m2);
  }
  if (uv.y > hill3 - 0.004) {
    let m3 = smoothstep(hill3 - 0.003, hill3 + 0.003, uv.y);
    col = mix(col, vec3f(0.045, 0.44, 0.195), m3 * 0.7);
  }

  // Rising glossy translucent Frutiger Aero bubbles with Fresnel rim & specular crescent
  for (var i: i32 = 0; i < 9; i++) {
    let fi = f32(i);
    let bx = fract(0.11 + fi * 0.197) + 0.035 * sin(t * (0.35 + fi * 0.05) + fi * 2.1);
    let by = 1.15 - fract(fi * 0.173 + t * (0.022 + fract(fi * 0.37) * 0.018)) * 1.3;
    let br = 0.026 + fract(fi * 0.618) * 0.052;
    let bp = vec2f((uv.x - bx) * aspect, uv.y - by);
    let bd = length(bp);

    if (bd < br * 1.15) {
      let nr = bd / br;
      let inside = 1.0 - smoothstep(0.95, 1.02, nr);
      let rim = smoothstep(0.68, 0.97, nr) * inside;
      let spec = exp(-length(bp / br - vec2f(-0.34, -0.36)) * 5.5) * inside;
      let irid = vec3f(0.5) + 0.5 * cos(vec3f(0.0, 2.1, 4.2) + vec3f(nr * 4.5 + fi));
      let bubbleCol = mix(vec3f(0.75, 0.98, 1.0), irid, 0.25);
      col = mix(col, col * 0.92 + bubbleCol * 0.32, inside * 0.45);
      col += vec3f(0.92, 1.0, 1.0) * rim * 0.52;
      col += vec3f(1.0, 1.0, 1.0) * spec * 0.78;
    }
  }

  // Subtle 4-point white sparkles
  for (var j: i32 = 0; j < 5; j++) {
    let fj = f32(j);
    let sx = fract(0.28 + fj * 0.183);
    let sy = fract(0.14 + fj * 0.191);
    let q = abs(vec2f((uv.x - sx) * aspect, uv.y - sy)) * 42.0;
    let tw = 0.4 + 0.6 * (0.5 + 0.5 * sin(t * 2.1 + fj * 2.4));
    let spk = (exp(-q.x * 12.0) * exp(-q.y * 2.0) + exp(-q.y * 12.0) * exp(-q.x * 2.0)) * tw;
    col += vec3f(1.0, 1.0, 1.0) * spk * (0.55 + pulse * 0.35);
  }

  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

const PHOSPHOR_OVERLAY = /* wgsl */ `
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let uv = in.uv;
  let px = uv * u.resolution;
  let dpr = max(u.extra.y, 1.0);
  let t = u.time;
  let pulse = u.pulse;

  // Crisp 3px CSS-equivalent CRT scanlines
  let lineCoord = fract((px.y / dpr) / 3.0);
  let scanline = select(0.0, 0.20, lineCoord < 0.34);

  // Smooth CRT curved edge vignette
  let centered = (uv - vec2f(0.5)) * 2.0;
  let r2 = dot(centered, centered);
  let vig = smoothstep(0.32, 1.48, r2) * 0.54;

  // Subtle dark pass alpha (scanlines + vignette)
  let darkA = clamp(scanline + vig * (1.0 - scanline), 0.0, 0.68);

  // Rolling warm amber CRT refresh bar (9s cycle; stationary/hidden when t == 0 in reduced motion)
  var amber = 0.0;
  if (t > 0.0001) {
    let rollY = fract(t / 9.0) * 1.18 - 0.09;
    let dy = abs(uv.y - rollY);
    amber = exp(-dy * dy * 170.0) * 0.055;
    // Ultra-subtle phosphor flicker
    amber += (0.5 + 0.5 * sin(t * 17.0)) * 0.006;
  }
  amber += pulse * 0.035;

  // Faint amber phosphor grain
  let grain = (hash21(floor(px * 0.5) + vec2f(floor(t * 12.0), 0.0)) - 0.5) * 0.015;
  let warmGlow = max(amber + grain, 0.0);

  // Premultiplied composite of black darkening (scanlines/vignette) + warm amber beam
  let outRgb = vec3f(1.0, 0.702, 0.278) * warmGlow;
  let outA = clamp(darkA + warmGlow, 0.0, 0.75);
  return vec4f(outRgb, outA);
}
`;

const UNDER_CONSTRUCTION_BG = /* wgsl */ `
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let px = in.uv * u.resolution;
  let dpr = max(u.extra.y, 1.0);
  let t = u.time;

  // Classic 90s #000033 tiled starfield
  var col = vec3f(0.0, 0.0, 0.200);
  let cellPx = 120.0 * dpr;
  let cell = floor(px / cellPx);
  let local = fract(px / cellPx);

  var starPos = array<vec2f, 5>(
    vec2f(10.0 / 120.0, 14.0 / 120.0),
    vec2f(70.0 / 120.0, 30.0 / 120.0),
    vec2f(40.0 / 120.0, 80.0 / 120.0),
    vec2f(100.0 / 120.0, 96.0 / 120.0),
    vec2f(96.0 / 120.0, 60.0 / 120.0),
  );
  var starRad = array<f32, 5>(1.0, 1.5, 1.0, 1.2, 0.8);
  var starDur = array<f32, 5>(1.3, 0.9, 0.0, 1.7, 0.0);

  for (var i: i32 = 0; i < 5; i++) {
    let jitter = (hash22(cell + vec2f(f32(i) * 3.1, 7.7)) - vec2f(0.5)) * 0.04;
    let d = length((local - (starPos[i] + jitter)) * 120.0);
    let mask = 1.0 - smoothstep(starRad[i] * 0.6, starRad[i] + 0.5, d);
    var tw = 1.0;
    if (starDur[i] > 0.0) {
      let phase = hash21(cell + vec2f(f32(i), 1.0)) * 6.2831853;
      tw = 0.15 + 0.85 * (0.5 + 0.5 * sin(t * (6.2831853 / starDur[i]) + phase));
    }
    col = mix(col, vec3f(1.0, 1.0, 1.0), mask * tw);
  }

  return vec4f(col, 1.0);
}
`;

const UNDER_CONSTRUCTION_OVERLAY = /* wgsl */ `
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let px = in.uv * u.resolution;
  let dpr = max(u.extra.y, 1.0);
  let t = u.time;
  let pulse = u.pulse;

  let bandH = 60.0 * dpr;
  let fromBottom = u.resolution.y - px.y;
  if (fromBottom > bandH || fromBottom < 0.0) {
    return vec4f(0.0, 0.0, 0.0, 0.0);
  }

  // Classic 60px tiled flickering fire strip along the bottom edge
  let tileW = 60.0 * dpr;
  let tileIdx = floor(px.x / tileW);
  let uTile = fract(px.x / tileW);
  let vTile = fromBottom / bandH; // 0 at bottom edge, 1 at top of 60px strip

  let sway = sin(t * 10.5 + tileIdx * 1.9 + vTile * 4.5) * 0.08 * vTile;
  let flicker = 0.92 + 0.10 * sin(t * 12.0 + tileIdx * 2.7) + pulse * 0.12;
  let x = (uTile - 0.5 + sway) * 2.0;

  // Outer orange flame silhouette
  let noise = vnoise(vec2f(uTile * 4.0 + tileIdx * 3.1, vTile * 4.5 - t * 6.5));
  let outerWidth = (1.0 - pow(clamp(vTile / flicker, 0.0, 1.0), 1.35)) * (0.72 + 0.25 * noise);
  let outerMask = 1.0 - smoothstep(outerWidth - 0.08, outerWidth + 0.04, abs(x));

  // Inner bright yellow flame core
  let innerWidth = (1.0 - pow(clamp(vTile / (0.64 * flicker), 0.0, 1.0), 1.25)) * 0.52;
  let innerMask = 1.0 - smoothstep(innerWidth - 0.08, innerWidth + 0.04, abs(x));

  let fireCol = mix(vec3f(1.0, 0.416, 0.0), vec3f(1.0, 0.902, 0.0), innerMask);
  let a = clamp(outerMask * (0.45 + pulse * 0.15), 0.0, 0.72);
  return vec4f(fireCol * a, a);
}
`;

const GLASSHOUSE_BG = /* wgsl */ `
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let uv = in.uv;
  let t = u.time * 0.14;
  let pulse = u.pulse;

  // Airy pastel base (#f6f3fc)
  var col = vec3f(0.965, 0.953, 0.988);

  // 4 soft pastel blooms matching glasshouse/theme.css with gentle conservatory breathing
  let p1 = vec2f(0.08 + sin(t * 0.8) * 0.03, 0.12 + cos(t * 0.6) * 0.03);
  let p2 = vec2f(0.92 + cos(t * 0.7) * 0.03, 0.08 + sin(t * 0.9) * 0.03);
  let p3 = vec2f(0.80 + sin(t * 0.6 + 1.2) * 0.03, 0.95 + cos(t * 0.7) * 0.03);
  let p4 = vec2f(0.15 + cos(t * 0.8 + 2.1) * 0.03, 0.90 + sin(t * 0.6) * 0.03);

  let d1 = (uv - p1) * vec2f(1.75, 2.0);
  let d2 = (uv - p2) * vec2f(1.85, 1.85);
  let d3 = (uv - p3) * vec2f(1.7, 1.7);
  let d4 = (uv - p4) * vec2f(2.0, 2.0);

  let w1 = exp(-dot(d1, d1));
  let w2 = exp(-dot(d2, d2));
  let w3 = exp(-dot(d3, d3));
  let w4 = exp(-dot(d4, d4));

  col = mix(col, vec3f(1.000, 0.851, 0.780), w1 * 0.85); // #ffd9c7
  col = mix(col, vec3f(0.863, 0.796, 1.000), w2 * 0.85); // #dccbff
  col = mix(col, vec3f(0.769, 0.902, 1.000), w3 * 0.85); // #c4e6ff
  col = mix(col, vec3f(0.804, 0.961, 0.894), w4 * 0.85); // #cdf5e4

  // Subtle sunlit glasshouse prism caustic shimmer
  let c1 = fbm4(uv * 3.4 + vec2f(t * 0.35, -t * 0.25));
  let c2 = fbm4(uv * 4.1 - vec2f(t * 0.22, t * 0.31) + vec2f(c1 * 0.6));
  let cs = smoothstep(0.45, 0.82, c2);
  let caustic = cs * cs;
  col += vec3f(1.0, 0.99, 1.0) * caustic * (0.10 + pulse * 0.08);

  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

const XP_BLUE_BG = /* wgsl */ `
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let uv = in.uv;
  let aspect = u.resolution.x / max(u.resolution.y, 1.0);
  let t = u.time;

  // Classic Bliss-inspired cobalt-to-sky gradient (#1450c8 -> #3f86e6 -> #a9cdf5)
  var col = mix(vec3f(0.078, 0.314, 0.784), vec3f(0.247, 0.525, 0.902), smoothstep(0.0, 0.45, uv.y));
  col = mix(col, vec3f(0.663, 0.804, 0.961), smoothstep(0.42, 0.74, uv.y));

  // Softly drifting fluffy cumulus clouds (replacing dual feGaussianBlur SVGs)
  let cUv = vec2f(uv.x * aspect * 1.45 - t * 0.008, uv.y * 2.8);
  let n1 = fbm4(cUv);
  let n2 = fbm4(cUv * 2.1 + vec2f(3.7, 1.2));
  let cloud = smoothstep(0.48, 0.76, n1 * 0.72 + n2 * 0.28);
  let skyBand = smoothstep(0.03, 0.14, uv.y) * (1.0 - smoothstep(0.42, 0.64, uv.y));
  let cloudCol = mix(vec3f(0.88, 0.93, 0.99), vec3f(1.0, 1.0, 1.0), smoothstep(0.5, 0.78, n1));
  col = mix(col, cloudCol, cloud * skyBand * 0.88);

  // Back rolling green hill
  let hBack = 0.65 - 0.075 * sin(uv.x * 3.1 - 0.3) - 0.025 * cos(uv.x * 5.2);
  if (uv.y > hBack - 0.004) {
    let mb = smoothstep(hBack - 0.003, hBack + 0.003, uv.y);
    let gb = mix(vec3f(0.424, 0.722, 0.196), vec3f(0.141, 0.369, 0.047), clamp((uv.y - hBack) * 3.2, 0.0, 1.0));
    col = mix(col, gb, mb);
  }

  // Front sunlit Bliss meadow hill
  let hFront = 0.72 - 0.115 * sin(uv.x * 2.95 - 0.45) + 0.04 * (uv.x - 0.5);
  if (uv.y > hFront - 0.004) {
    let mf = smoothstep(hFront - 0.003, hFront + 0.003, uv.y);
    let ty = clamp((uv.y - hFront) * 3.5, 0.0, 1.0);
    var gf = mix(vec3f(0.561, 0.820, 0.290), vec3f(0.353, 0.663, 0.145), smoothstep(0.0, 0.45, ty));
    gf = mix(gf, vec3f(0.173, 0.435, 0.063), smoothstep(0.4, 1.0, ty));
    // Warm sunlight patch on upper-left crest
    let sunPatch = exp(-length((uv - vec2f(0.42, 0.62)) * vec2f(1.6, 2.8)) * 2.6);
    gf += vec3f(0.847, 0.961, 0.604) * sunPatch * 0.35;
    // Subtle sunlit grass blade micro-texture
    let blade = (vnoise(vec2f(uv.x * aspect * 90.0, uv.y * 45.0)) - 0.5) * 0.04;
    col = mix(col, gf + vec3f(blade), mf);
  }

  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

const PINSTRIPE_BG = /* wgsl */ `
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let uv = in.uv;
  let px = uv * u.resolution;
  let dpr = max(u.extra.y, 1.0);
  let cssPx = px / dpr;

  // Radial pool-table felt lighting (#4b9a5b -> #327a45 -> #1d5530 -> #123a1e)
  let p = (uv - vec2f(0.5, 0.42)) * vec2f(1.25, 1.43);
  let r = length(p);
  var col = mix(vec3f(0.294, 0.604, 0.357), vec3f(0.196, 0.478, 0.271), smoothstep(0.0, 0.45, r));
  col = mix(col, vec3f(0.114, 0.333, 0.188), smoothstep(0.45, 0.82, r));
  col = mix(col, vec3f(0.071, 0.227, 0.118), smoothstep(0.80, 1.15, r));

  // Procedural woven felt micro-fiber grain (replaces 3 stacked CPU feTurbulence SVG filters)
  let fine = vnoise(cssPx * 0.85) * 0.55 + vnoise(cssPx * 1.9 + vec2f(11.3, 11.3)) * 0.45;
  let hNap = vnoise(vec2f(cssPx.x * 0.06, cssPx.y * 0.48) + vec2f(3.1, 7.2));
  let vNap = vnoise(vec2f(cssPx.x * 0.48, cssPx.y * 0.06) + vec2f(19.4, 2.8));

  col += vec3f((hNap - 0.5) * 0.065);
  col -= vec3f((vNap - 0.5) * 0.065);
  col *= 0.84 + fine * 0.26;

  // Deep inset desk shadow vignette
  let edgeX = min(uv.x, 1.0 - uv.x);
  let edgeY = min(uv.y, 1.0 - uv.y);
  let insetVig = smoothstep(0.0, 0.12, min(edgeX, edgeY));
  col *= mix(0.58, 1.0, insetVig);
  col *= mix(0.68, 1.0, smoothstep(0.0, 0.03, uv.y));

  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

const CORKBOARD_BG = /* wgsl */ `
fn corkCells(p: vec2f) -> vec2f {
  let i = floor(p);
  let f = fract(p);
  var minD = 8.0;
  var bestId = 0.0;
  for (var y: i32 = -1; y <= 1; y++) {
    for (var x: i32 = -1; x <= 1; x++) {
      let n = vec2f(f32(x), f32(y));
      let rnd = hash22(i + n);
      let d = length(n + rnd - f);
      if (d < minD) {
        minD = d;
        bestId = rnd.x;
      }
    }
  }
  return vec2f(minD, bestId);
}

@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let uv = in.uv;
  let dpr = max(u.extra.y, 1.0);
  let cssPx = (uv * u.resolution) / dpr;

  // Warm studio radial lighting (#c99a66 -> #b07f4e)
  let r = length((uv - vec2f(0.30, 0.20)) * vec2f(1.1, 1.1));
  var col = mix(vec3f(0.788, 0.604, 0.400), vec3f(0.690, 0.498, 0.306), clamp(r, 0.0, 1.0));

  // Multi-scale cork granules (Voronoi bark cells + fine pore noise)
  let cBig = corkCells(cssPx * 0.065);
  let cSmall = corkCells(cssPx * 0.19 + vec2f(13.7, 5.3));
  let fine = vnoise(cssPx * 0.65);

  // Darker cork pits along cell borders & low-value pores
  let pit = smoothstep(0.55, 0.92, cBig.x) * 0.35 + smoothstep(0.58, 0.92, cSmall.x) * 0.25;
  let fleck = (cBig.y - 0.5) * 0.16 + (cSmall.y - 0.5) * 0.10 + (fine - 0.5) * 0.14;

  col = col * (1.0 + fleck) - vec3f(0.32, 0.22, 0.12) * pit;
  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

const PAPER_GRAIN_OVERLAY = /* wgsl */ `
@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let dpr = max(u.extra.y, 1.0);
  let cssPx = (in.uv * u.resolution) / dpr;
  let warm = u.extra.z; // 1.0 = letterpress sepia rag-stock, 0.0 = newspaper cool newsprint

  // Multi-octave procedural paper grain & subtle fiber streaks (replaces CPU feTurbulence SVG)
  let n1 = vnoise(cssPx * 0.85);
  let n2 = vnoise(cssPx * 1.9 + vec2f(17.2, 9.4));
  let fiber = vnoise(vec2f(cssPx.x * 0.14, cssPx.y * 0.95) + vec2f(4.1, 21.7));
  let grain = n1 * 0.5 + n2 * 0.35 + fiber * 0.15;

  // Straight color tint & alpha for multiply blend overlay (newspaper vs warm letterpress)
  let tint = mix(vec3f(0.20, 0.20, 0.18), vec3f(0.30, 0.22, 0.14), warm);
  let strength = mix(0.14, 0.20, warm);
  let a = clamp(grain * strength, 0.0, 0.28);
  return vec4f(tint * a, a);
}
`;

function readScrollProgress(): [number, number, number, number] {
  const sc = document.querySelector<HTMLElement>("#scroll, .scroll");
  let progress = 0.85; // Dusk/golden hour default when chat isn't scrollable yet
  if (sc && sc.scrollHeight > sc.clientHeight + 2) {
    progress = Math.max(0, Math.min(1, sc.scrollTop / (sc.scrollHeight - sc.clientHeight)));
  }
  return [progress, window.devicePixelRatio || 1, 0, 0];
}

function readPaperVariant(): [number, number, number, number] {
  const theme = document.documentElement.dataset.theme || "";
  const warm = theme === "letterpress" ? 1 : 0;
  return [0, window.devicePixelRatio || 1, warm, 0];
}

export const SHADER_EFFECTS: Record<string, ShaderEffectSpec> = {
  aurora: {
    id: "aurora",
    label: "Aurora (WebGPU)",
    mode: "animated",
    bgShader: AURORA_BG,
    maxDpr: 1.5,
  },
  "lava-lamp": {
    id: "lava-lamp",
    label: "Lava Lamp (WebGPU)",
    mode: "animated",
    bgShader: LAVA_LAMP_BG,
    maxDpr: 1.5,
  },
  synthwave: {
    id: "synthwave",
    label: "Synthwave (WebGPU)",
    mode: "animated",
    bgShader: SYNTHWAVE_BG,
    maxDpr: 1.75,
  },
  "neon-anime-rice": {
    id: "neon-anime-rice",
    label: "Neon Anime Rice (WebGPU)",
    mode: "animated",
    bgShader: NEON_ANIME_RICE_BG,
    overlayShader: NEON_ANIME_RICE_OVERLAY,
    maxDpr: 1.5,
  },
  "golden-hour": {
    id: "golden-hour",
    label: "Golden Hour (WebGPU)",
    mode: "scroll",
    bgShader: GOLDEN_HOUR_BG,
    maxDpr: 1.5,
    getParams: readScrollProgress,
  },
  "frutiger-aero": {
    id: "frutiger-aero",
    label: "Frutiger Aero (WebGPU)",
    mode: "animated",
    bgShader: FRUTIGER_AERO_BG,
    maxDpr: 1.5,
  },
  phosphor: {
    id: "phosphor",
    label: "Phosphor CRT (WebGPU)",
    mode: "animated",
    overlayShader: PHOSPHOR_OVERLAY,
    maxDpr: 2,
  },
  "under-construction": {
    id: "under-construction",
    label: "Under Construction (WebGPU)",
    mode: "animated",
    bgShader: UNDER_CONSTRUCTION_BG,
    overlayShader: UNDER_CONSTRUCTION_OVERLAY,
    maxDpr: 1.5,
  },
  glasshouse: {
    id: "glasshouse",
    label: "Glasshouse (WebGPU)",
    mode: "animated",
    bgShader: GLASSHOUSE_BG,
    maxDpr: 1.5,
  },
  "xp-blue": {
    id: "xp-blue",
    label: "Bliss Sky (WebGPU)",
    mode: "animated",
    bgShader: XP_BLUE_BG,
    maxDpr: 1.5,
  },
  pinstripe: {
    id: "pinstripe",
    label: "Felt Desk (WebGPU)",
    mode: "static",
    bgShader: PINSTRIPE_BG,
    maxDpr: 2,
  },
  corkboard: {
    id: "corkboard",
    label: "Corkboard (WebGPU)",
    mode: "static",
    bgShader: CORKBOARD_BG,
    maxDpr: 2,
  },
  "paper-grain": {
    id: "paper-grain",
    label: "Paper Grain (WebGPU)",
    mode: "static",
    overlayShader: PAPER_GRAIN_OVERLAY,
    overlayBlendMode: "multiply",
    maxDpr: 2,
    getParams: readPaperVariant,
  },
};
