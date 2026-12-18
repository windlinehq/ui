export type GL = WebGL2RenderingContext;

export interface Format {
  internalFormat: number;
  format: number;
}

export interface Fbo {
  texture: WebGLTexture;
  fbo: WebGLFramebuffer;
  width: number;
  height: number;
  texelSizeX: number;
  texelSizeY: number;
  attach(id: number): number;
}

export interface DoubleFbo {
  width: number;
  height: number;
  texelSizeX: number;
  texelSizeY: number;
  read: Fbo;
  write: Fbo;
  swap(): void;
}

export interface Formats {
  rgba: Format;
  rg: Format;
  r: Format;
}

/** A WebGL2 context that can render to half-float textures, or null. */
export function context(canvas: HTMLCanvasElement): { gl: GL; formats: Formats } | null {
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    depth: false,
    stencil: false,
    antialias: false,
    preserveDrawingBuffer: false,
  });
  if (gl === null) return null;
  gl.getExtension("EXT_color_buffer_float");
  const rgba = supported(gl, gl.RGBA16F, gl.RGBA);
  const rg = supported(gl, gl.RG16F, gl.RG);
  const r = supported(gl, gl.R16F, gl.RED);
  return rgba && rg && r ? { gl, formats: { rgba, rg, r } } : null;
}

function supported(gl: GL, internalFormat: number, format: number): Format | null {
  if (renderable(gl, internalFormat, format)) return { internalFormat, format };
  if (internalFormat === gl.R16F) return supported(gl, gl.RG16F, gl.RG);
  if (internalFormat === gl.RG16F) return supported(gl, gl.RGBA16F, gl.RGBA);
  return null;
}

function renderable(gl: GL, internalFormat: number, format: number): boolean {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, 4, 4, 0, format, gl.HALF_FLOAT, null);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.deleteFramebuffer(fbo);
  gl.deleteTexture(texture);
  return ok;
}

export function createFbo(gl: GL, w: number, h: number, f: Format, filter: number): Fbo {
  gl.activeTexture(gl.TEXTURE0);
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, f.internalFormat, w, h, 0, f.format, gl.HALF_FLOAT, null);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  gl.viewport(0, 0, w, h);
  gl.clear(gl.COLOR_BUFFER_BIT);
  return {
    texture,
    fbo,
    width: w,
    height: h,
    texelSizeX: 1 / w,
    texelSizeY: 1 / h,
    attach(id) {
      gl.activeTexture(gl.TEXTURE0 + id);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      return id;
    },
  };
}

export function createDoubleFbo(gl: GL, w: number, h: number, f: Format, filter: number): DoubleFbo {
  let read = createFbo(gl, w, h, f, filter);
  let write = createFbo(gl, w, h, f, filter);
  return {
    width: w,
    height: h,
    texelSizeX: 1 / w,
    texelSizeY: 1 / h,
    get read() {
      return read;
    },
    set read(v) {
      read = v;
    },
    get write() {
      return write;
    },
    set write(v) {
      write = v;
    },
    swap() {
      [read, write] = [write, read];
    },
  };
}

function compile(gl: GL, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type) as WebGLShader;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  return shader;
}

export class Program {
  readonly program: WebGLProgram;
  private readonly uniforms = new Map<string, WebGLUniformLocation | null>();

  constructor(
    private readonly gl: GL,
    vertex: string,
    fragment: string,
  ) {
    this.program = gl.createProgram();
    gl.attachShader(this.program, compile(gl, gl.VERTEX_SHADER, vertex));
    gl.attachShader(this.program, compile(gl, gl.FRAGMENT_SHADER, fragment));
    gl.bindAttribLocation(this.program, 0, "aPosition");
    gl.linkProgram(this.program);
  }

  get linked(): boolean {
    return this.gl.getProgramParameter(this.program, this.gl.LINK_STATUS) === true;
  }

  u(name: string): WebGLUniformLocation | null {
    if (!this.uniforms.has(name)) this.uniforms.set(name, this.gl.getUniformLocation(this.program, name));
    return this.uniforms.get(name) ?? null;
  }

  bind(): void {
    this.gl.useProgram(this.program);
  }
}
