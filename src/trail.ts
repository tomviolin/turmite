/**
 * Transparent WebGL overlay that marks the ant's current cell in a bright,
 * fully opaque colour and fades older marks to completely transparent over
 * one second.
 */

/** Marker/trail colour (hex). Change this to recolour the overlay. */
export const TRAIL_COLOR = "#ffff00";

/** Time in milliseconds for a trail mark to fade to fully transparent. */
export const TRAIL_FADE_MS = 1000;

export interface TrailOverlayOptions {
  color?: string;
  fadeMs?: number;
  exponential?: boolean;
}

function parseHexColor(hex: string): [number, number, number] {
  const cleaned = hex.trim().replace(/^#/, "");
  if (cleaned.length === 3) {
    const r = parseInt(cleaned[0] + cleaned[0], 16);
    const g = parseInt(cleaned[1] + cleaned[1], 16);
    const b = parseInt(cleaned[2] + cleaned[2], 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r / 255, g / 255, b / 255];
    }
  } else if (cleaned.length === 6) {
    const r = parseInt(cleaned.slice(0, 2), 16);
    const g = parseInt(cleaned.slice(2, 4), 16);
    const b = parseInt(cleaned.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r / 255, g / 255, b / 255];
    }
  }
  return [1, 1, 0];
}

const VERTEX_SHADER_SOURCE = `
attribute vec2 a_position;
varying vec2 v_uv;
void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

const MARK_VERTEX_SHADER_SOURCE = `
attribute vec2 a_cell;
uniform vec2 u_size;
void main() {
  vec2 uv = (a_cell + 0.5) / u_size;
  gl_Position = vec4(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
  gl_PointSize = 1.0;
}
`;

const MARK_FRAGMENT_SHADER_SOURCE = `
precision mediump float;
void main() {
  gl_FragColor = vec4(1.0, 1.0, 1.0, 1.0);
}
`;

const UPDATE_FRAGMENT_SHADER_SOURCE = `
precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_prev;
uniform float u_decay;
uniform float u_exponential;
void main() {
  float previous = texture2D(u_prev, v_uv).a;
  float alpha = u_exponential > 0.5
    ? previous * exp(-6.0 * u_decay)
    : max(0.0, previous - u_decay);
  if (alpha < 1.0 / 255.0) {
    alpha = 0.0;
  }
  gl_FragColor = vec4(1.0, 1.0, 1.0, alpha);
}
`;

const DISPLAY_FRAGMENT_SHADER_SOURCE = `
precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_trail;
uniform vec3 u_color;
void main() {
  float alpha = texture2D(u_trail, v_uv).a;
  gl_FragColor = vec4(u_color, alpha);
}
`;

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (shader === null) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createProgram(
  gl: WebGLRenderingContext,
  vertexSource: string,
  fragmentSource: string,
  attributeName: string,
): WebGLProgram | null {
  const vertexShader = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  if (vertexShader === null || fragmentShader === null) {
    if (vertexShader !== null) gl.deleteShader(vertexShader);
    if (fragmentShader !== null) gl.deleteShader(fragmentShader);
    return null;
  }

  const program = gl.createProgram();
  if (program === null) {
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    return null;
  }

  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.bindAttribLocation(program, 0, attributeName);
  gl.linkProgram(program);
  gl.deleteShader(vertexShader);
  gl.deleteShader(fragmentShader);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

export class TrailOverlay {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGLRenderingContext | null;
  private color: [number, number, number];
  private fadeMs: number;
  private exponential = false;

  private readonly updateProgram: WebGLProgram | null = null;
  private readonly displayProgram: WebGLProgram | null = null;
  private readonly markProgram: WebGLProgram | null = null;
  private readonly quadBuffer: WebGLBuffer | null = null;
  private readonly markBuffer: WebGLBuffer | null = null;
  private readonly updatePrevLocation: WebGLUniformLocation | null = null;
  private readonly updateDecayLocation: WebGLUniformLocation | null = null;
  private readonly updateExponentialLocation: WebGLUniformLocation | null = null;
  private readonly displayTrailLocation: WebGLUniformLocation | null = null;
  private readonly displayColorLocation: WebGLUniformLocation | null = null;
  private readonly markSizeLocation: WebGLUniformLocation | null = null;

  private textures: [WebGLTexture, WebGLTexture] | null = null;
  private framebuffers: [WebGLFramebuffer, WebGLFramebuffer] | null = null;
  private width = 0;
  private height = 0;
  private current = 0;
  private lastTimestamp: number | null = null;
  private ready = false;

  constructor(canvas: HTMLCanvasElement, options: TrailOverlayOptions = {}) {
    this.canvas = canvas;
    this.color = parseHexColor(options.color ?? TRAIL_COLOR);
    const initialFade = options.fadeMs ?? TRAIL_FADE_MS;
    this.fadeMs = Number.isFinite(initialFade) ? Math.max(0, initialFade) : 0;
    this.exponential = options.exponential === true;

    const gl = canvas.getContext("webgl", {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    }) as WebGLRenderingContext | null;
    this.gl = gl;
    if (gl === null) return;

    const updateProgram = createProgram(
      gl,
      VERTEX_SHADER_SOURCE,
      UPDATE_FRAGMENT_SHADER_SOURCE,
      "a_position",
    );
    const displayProgram = createProgram(
      gl,
      VERTEX_SHADER_SOURCE,
      DISPLAY_FRAGMENT_SHADER_SOURCE,
      "a_position",
    );
    const markProgram = createProgram(
      gl,
      MARK_VERTEX_SHADER_SOURCE,
      MARK_FRAGMENT_SHADER_SOURCE,
      "a_cell",
    );
    const quadBuffer = gl.createBuffer();
    const markBuffer = gl.createBuffer();
    if (
      updateProgram === null ||
      displayProgram === null ||
      markProgram === null ||
      quadBuffer === null ||
      markBuffer === null
    ) {
      if (updateProgram !== null) gl.deleteProgram(updateProgram);
      if (displayProgram !== null) gl.deleteProgram(displayProgram);
      if (markProgram !== null) gl.deleteProgram(markProgram);
      if (quadBuffer !== null) gl.deleteBuffer(quadBuffer);
      if (markBuffer !== null) gl.deleteBuffer(markBuffer);
      return;
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW,
    );

    this.updateProgram = updateProgram;
    this.displayProgram = displayProgram;
    this.markProgram = markProgram;
    this.quadBuffer = quadBuffer;
    this.markBuffer = markBuffer;
    this.updatePrevLocation = gl.getUniformLocation(updateProgram, "u_prev");
    this.updateDecayLocation = gl.getUniformLocation(updateProgram, "u_decay");
    this.updateExponentialLocation = gl.getUniformLocation(
      updateProgram,
      "u_exponential",
    );
    this.displayTrailLocation = gl.getUniformLocation(displayProgram, "u_trail");
    this.displayColorLocation = gl.getUniformLocation(displayProgram, "u_color");
    this.markSizeLocation = gl.getUniformLocation(markProgram, "u_size");
    this.ready = true;
  }

  /** Update the trail colour from a hex string (for example "#ffff00"). */
  setColor(hex: string): void {
    this.color = parseHexColor(hex);
  }

  /**
   * Update the fade duration in milliseconds. A duration of zero means old
   * marks disappear immediately, leaving only the ant's current cell.
   */
  setFadeMs(ms: number): void {
    this.fadeMs = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  }

  /** Switch between linear (false) and exponential (true) fade curves. */
  setExponential(enabled: boolean): void {
    this.exponential = enabled;
  }

  /** Allocate ping-pong textures matching the simulation resolution. */
  resize(width: number, height: number): void {
    const gl = this.gl;
    if (gl === null || !this.ready) return;
    if (width === this.width && height === this.height) return;

    this.deleteBuffers();
    this.width = width;
    this.height = height;
    this.canvas.width = width;
    this.canvas.height = height;

    const textures: WebGLTexture[] = [];
    const framebuffers: WebGLFramebuffer[] = [];
    for (let i = 0; i < 2; i++) {
      const texture = gl.createTexture();
      const framebuffer = gl.createFramebuffer();
      if (texture === null || framebuffer === null) {
        if (texture !== null) gl.deleteTexture(texture);
        if (framebuffer !== null) gl.deleteFramebuffer(framebuffer);
        this.ready = false;
        return;
      }

      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        width,
        height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      );

      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        texture,
        0,
      );
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(framebuffer);
        gl.deleteTexture(texture);
        for (const t of textures) gl.deleteTexture(t);
        for (const f of framebuffers) gl.deleteFramebuffer(f);
        this.ready = false;
        return;
      }
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      textures.push(texture);
      framebuffers.push(framebuffer);
    }

    this.textures = [textures[0], textures[1]];
    this.framebuffers = [framebuffers[0], framebuffers[1]];
    this.current = 0;
    this.lastTimestamp = null;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** Erase every trail mark and reset the fade clock. */
  clear(): void {
    const gl = this.gl;
    if (gl === null || !this.ready || this.framebuffers === null) return;

    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.viewport(0, 0, this.width, this.height);
    for (const framebuffer of this.framebuffers) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.current = 0;
    this.lastTimestamp = null;
  }

  /**
   * Fade the previous trail by the elapsed time, stamp recently visited cells
   * and the ant's current cell at full alpha, and present the result on the
   * overlay canvas.
   */
  render(
    timestampMs: number,
    antX: number,
    antY: number,
    markPositions?: Float32Array,
    markCount = 0,
  ): void {
    const gl = this.gl;
    if (
      gl === null ||
      !this.ready ||
      this.textures === null ||
      this.framebuffers === null ||
      this.updateProgram === null ||
      this.displayProgram === null ||
      this.markProgram === null ||
      this.quadBuffer === null ||
      this.markBuffer === null
    ) {
      return;
    }
    if (this.width <= 0 || this.height <= 0) return;

    const previousTimestamp = this.lastTimestamp;
    this.lastTimestamp = timestampMs;
    const elapsed =
      previousTimestamp === null ? 0 : Math.max(0, timestampMs - previousTimestamp);
    const fadeMs = this.fadeMs;
    const decay = fadeMs <= 0 ? 1 : Math.min(1, elapsed / fadeMs);
    const exponential = fadeMs > 0 && this.exponential;

    const readIndex = this.current;
    const writeIndex = 1 - readIndex;
    const width = this.width;
    const height = this.height;

    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // Pass 1: decay the previous trail into the other ping-pong texture.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffers[writeIndex]);
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.updateProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.textures[readIndex]);
    gl.uniform1i(this.updatePrevLocation, 0);
    gl.uniform1f(this.updateDecayLocation, decay);
    gl.uniform1f(this.updateExponentialLocation, exponential ? 1 : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // Stamp every cell visited during this frame at full opacity. With a zero
    // fade duration there is no persistent trail, only the ant's current cell.
    if (fadeMs > 0 && markPositions !== undefined && markCount > 0) {
      const points = Math.min(
        Math.max(0, Math.trunc(markCount)),
        Math.floor(markPositions.length / 2),
      );
      if (points > 0) {
        gl.useProgram(this.markProgram);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.markBuffer);
        gl.bufferData(
          gl.ARRAY_BUFFER,
          markPositions.subarray(0, points * 2),
          gl.DYNAMIC_DRAW,
        );
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.uniform2f(this.markSizeLocation, width, height);
        gl.drawArrays(gl.POINTS, 0, points);
      }
    }

    // Stamp the ant's current cell at full opacity (framebuffer Y grows up).
    const cellX = Math.min(width - 1, Math.max(0, Math.trunc(antX)));
    const cellY = Math.min(height - 1, Math.max(0, Math.trunc(antY)));
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(cellX, height - 1 - cellY, 1, 1);
    gl.clearColor(1, 1, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.SCISSOR_TEST);

    // Pass 2: draw the updated trail to the visible transparent canvas.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.displayProgram);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.textures[writeIndex]);
    gl.uniform1i(this.displayTrailLocation, 0);
    gl.uniform3f(
      this.displayColorLocation,
      this.color[0],
      this.color[1],
      this.color[2],
    );
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    this.current = writeIndex;
  }

  private deleteBuffers(): void {
    const gl = this.gl;
    if (gl === null) return;
    if (this.textures !== null) {
      for (const texture of this.textures) gl.deleteTexture(texture);
      this.textures = null;
    }
    if (this.framebuffers !== null) {
      for (const framebuffer of this.framebuffers) gl.deleteFramebuffer(framebuffer);
      this.framebuffers = null;
    }
  }
}
