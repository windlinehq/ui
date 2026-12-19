import { getNavigatorGpu, type WGPUDevice, type WGPUTextureFormat } from "./types";

export interface GpuContext {
  device: WGPUDevice;
  format: WGPUTextureFormat;
}

let pending: Promise<GpuContext | null> | null = null;
const lostListeners = new Set<() => void>();

// Track which active effect instance owns document.documentElement.dataset.gpuEffect.
let activeOwner: symbol | null = null;

export function isWebGpuSupported(): boolean {
  return getNavigatorGpu() !== null;
}

export function onDeviceLost(listener: () => void): () => void {
  lostListeners.add(listener);
  return () => {
    lostListeners.delete(listener);
  };
}

/** Acquires and caches a shared WebGPU device across theme switches. */
export function getGpuContext(): Promise<GpuContext | null> {
  if (pending !== null) return pending;
  const gpu = getNavigatorGpu();
  if (gpu === null) return Promise.resolve(null);

  pending = (async () => {
    try {
      const adapter =
        (await gpu.requestAdapter({ powerPreference: "low-power" })) ?? (await gpu.requestAdapter());
      if (!adapter) {
        pending = null;
        return null;
      }
      const device = await adapter.requestDevice();
      const format = gpu.getPreferredCanvasFormat();
      device.addEventListener("uncapturederror", (ev) => {
        if (typeof console !== "undefined") console.warn("[windline-gpu]", ev.error?.message ?? ev);
      });
      device.lost.then(() => {
        pending = null;
        for (const fn of [...lostListeners]) {
          try {
            fn();
          } catch {}
        }
      });
      return { device, format };
    } catch {
      pending = null;
      return null;
    }
  })();

  return pending;
}

export function claimGpuEffect(effectId: string, owner: symbol): void {
  activeOwner = owner;
  document.documentElement.dataset.gpuEffect = effectId;
}

export function releaseGpuEffect(owner: symbol): void {
  if (activeOwner !== owner) return;
  activeOwner = null;
  delete document.documentElement.dataset.gpuEffect;
}
