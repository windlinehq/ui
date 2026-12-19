import { isWebGpuSupported } from "./device";
import { startFluidWebGPU } from "./fluid";
import { startShaderEffect } from "./runner";
import { SHADER_EFFECTS } from "./shaders";
import type { EffectStartOptions, ThemeEffect } from "./types";

export interface EffectDescriptor {
  id: string;
  label: string;
  animated: boolean;
}

export const EFFECT_LIST: EffectDescriptor[] = [
  { id: "fluid", label: "Fluid simulation (WebGPU)", animated: true },
  ...Object.values(SHADER_EFFECTS).map((s) => ({
    id: s.id,
    label: s.label,
    animated: s.mode !== "static",
  })),
];

export function startEffect(name: string, opts: EffectStartOptions = {}): ThemeEffect | null {
  if (name === "fluid") return startFluidWebGPU(opts);
  const spec = SHADER_EFFECTS[name];
  if (!spec) return null;
  if (!isWebGpuSupported()) return null;
  return startShaderEffect(spec, opts);
}

const g = globalThis as unknown as {
  WindlineGpu?: {
    EFFECT_LIST: EffectDescriptor[];
    isSupported: typeof isWebGpuSupported;
    startEffect: typeof startEffect;
  };
  WindlineFluid?: {
    startFluid: (opts?: EffectStartOptions) => ThemeEffect | null;
  };
};

g.WindlineGpu = {
  EFFECT_LIST,
  isSupported: isWebGpuSupported,
  startEffect,
};

// Backwards-compatible alias for any callers referencing WindlineFluid directly.
g.WindlineFluid = {
  startFluid: (opts?: EffectStartOptions) => startFluidWebGPU(opts),
};
