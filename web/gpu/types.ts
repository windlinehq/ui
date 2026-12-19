// Minimal WebGPU type definitions so strict TypeScript compiles without adding external packages.

export interface ThemeEffect {
  stop(): void;
  pulse?(): void;
}

export interface EffectStartOptions {
  reduced?: boolean;
}

export interface WGPU {
  requestAdapter(options?: { powerPreference?: "low-power" | "high-performance" }): Promise<WGPUAdapter | null>;
  getPreferredCanvasFormat(): WGPUTextureFormat;
}

export interface WGPUAdapter {
  requestDevice(descriptor?: Record<string, unknown>): Promise<WGPUDevice>;
}

export interface WGPUDeviceLostInfo {
  reason: string;
  message: string;
}

export interface WGPUError {
  message: string;
}

export interface WGPUDevice {
  readonly queue: WGPUQueue;
  readonly lost: Promise<WGPUDeviceLostInfo>;
  addEventListener(type: "uncapturederror", listener: (ev: { error: WGPUError }) => void): void;
  createShaderModule(descriptor: { code: string; label?: string }): WGPUShaderModule;
  createBindGroupLayout(descriptor: {
    label?: string;
    entries: WGPUBindGroupLayoutEntry[];
  }): WGPUBindGroupLayout;
  createPipelineLayout(descriptor: {
    label?: string;
    bindGroupLayouts: WGPUBindGroupLayout[];
  }): WGPUPipelineLayout;
  createRenderPipeline(descriptor: WGPURenderPipelineDescriptor): WGPURenderPipeline;
  createBuffer(descriptor: { size: number; usage: number; label?: string }): WGPUBuffer;
  createTexture(descriptor: {
    size: [number, number] | { width: number; height: number };
    format: WGPUTextureFormat;
    usage: number;
    label?: string;
  }): WGPUTexture;
  createSampler(descriptor?: {
    magFilter?: "nearest" | "linear";
    minFilter?: "nearest" | "linear";
    addressModeU?: "clamp-to-edge" | "repeat" | "mirror-repeat";
    addressModeV?: "clamp-to-edge" | "repeat" | "mirror-repeat";
  }): WGPUSampler;
  createBindGroup(descriptor: {
    layout: WGPUBindGroupLayout;
    entries: WGPUBindGroupEntry[];
    label?: string;
  }): WGPUBindGroup;
  createCommandEncoder(descriptor?: { label?: string }): WGPUCommandEncoder;
  pushErrorScope(filter: "validation" | "out-of-memory" | "internal"): void;
  popErrorScope(): Promise<WGPUError | null>;
}

export interface WGPUQueue {
  writeBuffer(buffer: WGPUBuffer, bufferOffset: number, data: ArrayBufferView, dataOffset?: number, size?: number): void;
  submit(commandBuffers: WGPUCommandBuffer[]): void;
}

export type WGPUTextureFormat =
  | "bgra8unorm"
  | "rgba8unorm"
  | "rgba16float"
  | "rg16float"
  | "r16float";

export interface WGPUCanvasContext {
  configure(config: {
    device: WGPUDevice;
    format: WGPUTextureFormat;
    alphaMode?: "opaque" | "premultiplied";
    usage?: number;
  }): void;
  unconfigure(): void;
  getCurrentTexture(): WGPUTexture;
}

export interface WGPUShaderModule {
  getCompilationInfo?(): Promise<{ messages: Array<{ type: string; message: string; lineNum?: number }> }>;
}

export interface WGPUBindGroupLayout {}
export interface WGPUPipelineLayout {}
export interface WGPURenderPipeline {
  getBindGroupLayout(index: number): WGPUBindGroupLayout;
}

export interface WGPUBindGroupLayoutEntry {
  binding: number;
  visibility: number;
  buffer?: { type?: "uniform" | "storage" | "read-only-storage"; hasDynamicOffset?: boolean; minBindingSize?: number };
  sampler?: { type?: "filtering" | "non-filtering" | "comparison" };
  texture?: { sampleType?: "float" | "unfilterable-float"; viewDimension?: "2d" };
}

export interface WGPUBindGroupEntry {
  binding: number;
  resource:
    | WGPUSampler
    | WGPUTextureView
    | { buffer: WGPUBuffer; offset?: number; size?: number };
}

export interface WGPUBindGroup {}
export interface WGPUSampler {}

export interface WGPUBuffer {
  destroy(): void;
}

export interface WGPUTexture {
  createView(): WGPUTextureView;
  destroy(): void;
}

export interface WGPUTextureView {}
export interface WGPUCommandBuffer {}

export interface WGPUBlendComponent {
  srcFactor?: string;
  dstFactor?: string;
  operation?: string;
}

export interface WGPURenderPipelineDescriptor {
  label?: string;
  layout: "auto" | WGPUPipelineLayout;
  vertex: {
    module: WGPUShaderModule;
    entryPoint: string;
  };
  fragment: {
    module: WGPUShaderModule;
    entryPoint: string;
    targets: Array<{
      format: WGPUTextureFormat;
      blend?: {
        color: WGPUBlendComponent;
        alpha: WGPUBlendComponent;
      };
    }>;
  };
  primitive?: {
    topology?: "triangle-list";
  };
}

export interface WGPURenderPassColorAttachment {
  view: WGPUTextureView;
  clearValue?: { r: number; g: number; b: number; a: number };
  loadOp: "clear" | "load";
  storeOp: "store" | "discard";
}

export interface WGPURenderPassEncoder {
  setPipeline(pipeline: WGPURenderPipeline): void;
  setBindGroup(index: number, bindGroup: WGPUBindGroup, dynamicOffsets?: number[]): void;
  draw(vertexCount: number, instanceCount?: number, firstVertex?: number, firstInstance?: number): void;
  end(): void;
}

export interface WGPUCommandEncoder {
  beginRenderPass(descriptor: { colorAttachments: WGPURenderPassColorAttachment[] }): WGPURenderPassEncoder;
  finish(): WGPUCommandBuffer;
}

// Standard WebGPU bitmask constants (matches W3C WebGPU spec).
export const BufferUsage = {
  UNIFORM: 0x0040,
  COPY_DST: 0x0008,
} as const;

export const TextureUsage = {
  TEXTURE_BINDING: 0x0004,
  RENDER_ATTACHMENT: 0x0010,
} as const;

export const ShaderStage = {
  VERTEX: 0x1,
  FRAGMENT: 0x2,
} as const;

export function getNavigatorGpu(): WGPU | null {
  if (typeof navigator === "undefined") return null;
  const gpu = (navigator as unknown as { gpu?: WGPU }).gpu;
  return gpu && typeof gpu.requestAdapter === "function" ? gpu : null;
}

export function getWebGPUContext(canvas: HTMLCanvasElement): WGPUCanvasContext | null {
  try {
    return (canvas.getContext("webgpu") as unknown as WGPUCanvasContext | null) ?? null;
  } catch {
    return null;
  }
}
