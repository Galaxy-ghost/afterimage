// Draws every name as live outlines: fans into the stencil buffer (non-zero winding), then one quad of ink per name.
import type { Rect } from "./camera.ts";
import type { Join, Mover } from "./join.ts";
import { GlyphMeshes } from "./mesh.ts";
import { paint } from "./painted.ts";
import { advance, glyph, measure } from "./type.ts";

export interface Mark {
  /** Stays in colour while the wall is dimmed. */
  readonly lit: boolean;
  /** Share of it that is already on the person's own disk. */
  readonly saved: number;
  /** Share of its bytes that cannot be read. */
  readonly lost: number;
  /** "tail": its last edit may be missing. "hair": only the name is left. */
  readonly look: "whole" | "tail" | "hair";
}
export interface View {
  readonly camera: Rect;
  /** Position between the two walls of the join. */
  readonly f: number;
  readonly dim: number;
  /** Index of the first mover of the name under the pointer, or -1. */
  readonly hover: number;
  readonly calm: boolean;
}

type Colour = readonly [number, number, number];
const rgb = (hex: number): Colour => [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
const INKS = [rgb(0x0050d8), rgb(0xd3125e), rgb(0x00804a), rgb(0x8f8f99)].flat();
/** Each name first shows the colour that would leave its own ink in the eye. */
const SPARKS = [rgb(0xffb000), rgb(0x00c9d6), rgb(0xff8fd0), rgb(0xdedee2)].flat();
const HOVER = rgb(0x4a1fe0);

const COLUMNS = 512;
const ROWS = 8;
const LOOKS = { whole: 0, tail: 1, hair: 2 };

const SHARED = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D uNames, uMarks;
uniform vec4 uCamera; uniform float uF, uDim, uCalm; uniform int uHover, uFirst;
uniform vec3 uInks[4], uSparks[4], uHoverInk;
vec4 texel(int id, int row) { return texelFetch(uNames, ivec2(id % ${COLUMNS}, (id / ${COLUMNS}) * ${ROWS} + row), 0); }
vec4 marks(int id) { return texelFetch(uMarks, ivec2(id % ${COLUMNS}, id / ${COLUMNS}), 0); }
vec4 setting(int id, int row) { return mix(texel(id, row), texel(id, row + 4), smoothstep(0.0, 1.0, uF)); }
float develop(vec4 when) {
  if (when.x < 0.5) return 1.0;
  float here = when.x < 1.5 ? 1.0 - uF : uF;
  float a = clamp((here - when.y) / when.z, 0.0, 1.0);
  return uCalm > 0.5 ? step(0.5, a) : a * a * (3.0 - 2.0 * a);
}
vec4 place(vec2 p) { vec2 q = (p - uCamera.xy) / uCamera.zw; return vec4(q.x * 2.0 - 1.0, 1.0 - q.y * 2.0, 0.0, 1.0); }
vec4 inkOf(int id, vec4 when, float a, vec4 mark) {
  int ink = int(when.w);
  vec3 color = mix(uSparks[ink], uInks[ink], smoothstep(0.45, 1.0, a));
  if (int(texel(id, 7).x) == uHover) color = uHoverInk;
  color = mix(color, vec3(1.0), 0.86 * uDim * (1.0 - mark.r));
  return vec4(color, smoothstep(0.0, 0.25, a) * (mark.a > 0.6 ? 0.62 : 1.0));
}
`;
const LETTERS_VS = `${SHARED}
layout(location=0) in vec4 aNarrow; layout(location=1) in vec4 aWide;
layout(location=2) in float aName; layout(location=3) in vec4 aOffset; // hairline and full, in each setting
void main() {
  int id = int(aName);
  float a = develop(texel(id, 3));
  vec4 pos = setting(id, 0), fit = setting(id, 1);
  float ink = marks(id).a > 0.6 ? 0.12 * a : a;
  float width = mix(fit.z, fit.x, ink), weight = mix(0.0, fit.y, ink), stretch = mix(fit.w, pos.w, ink);
  vec2 p = mix(mix(aNarrow.xy, aNarrow.zw, weight), mix(aWide.xy, aWide.zw, weight), width);
  vec2 offset = mix(aOffset.xy, aOffset.zw, smoothstep(0.0, 1.0, uF));
  vec2 world = vec2(pos.x + (mix(offset.x, offset.y, ink) + p.x) * pos.z * stretch, pos.y - p.y * pos.z);
  gl_Position = a <= 0.0 ? vec4(2.0, 2.0, 0.0, 1.0) : place(world);
}`;
const NOTHING_FS = `#version 300 es
precision mediump float; out vec4 c; void main() { c = vec4(0.0); }`;
const INK_FS_HEAD = `#version 300 es
precision highp float; in vec4 vInk; in float vAlong; flat in vec4 vMark; out vec4 c;
vec4 ink() {
  vec3 color = vAlong < vMark.g ? vec3(0.0) : vInk.rgb;
  float a = vInk.a;
  if (vAlong > 1.0 - vMark.b) a *= 0.26;
  else if (vMark.a > 0.2 && vMark.a < 0.6) a *= 1.0 - 0.6 * smoothstep(0.7, 1.0, vAlong);
  return vec4(color * a, a);
}
`;
const COVER_VS = `${SHARED}
out vec4 vInk; out float vAlong; flat out vec4 vMark;
void main() {
  int id = uFirst + gl_InstanceID; vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec4 when = texel(id, 3), box = setting(id, 2);
  float a = develop(when);
  vMark = marks(id); vInk = inkOf(id, when, a, vMark); vAlong = corner.x;
  gl_Position = place(box.xy + corner * box.zw);
}`;
const COVER_FS = `${INK_FS_HEAD}
void main() { c = ink(); }`;
const PAINTED_VS = `${SHARED}
layout(location=0) in float aName; layout(location=1) in vec4 aPlace;
out vec4 vInk; out float vAlong; flat out vec4 vMark; out vec2 vAt;
void main() {
  int id = int(aName); vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec4 when = texel(id, 3), box = setting(id, 2);
  float a = develop(when);
  vMark = marks(id); vInk = inkOf(id, when, a, vMark); vAlong = corner.x;
  vAt = mix(aPlace.xy, aPlace.zw, corner);
  gl_Position = a <= 0.0 ? vec4(2.0, 2.0, 0.0, 1.0) : place(box.xy + corner * box.zw);
}`;
const PAINTED_FS = `${INK_FS_HEAD}
uniform sampler2D uAtlas; in vec2 vAt;
void main() { c = ink() * texture(uAtlas, vAt).r; }`;

interface Program {
  readonly program: WebGLProgram;
  readonly at: Record<string, WebGLUniformLocation>;
}
/** Names that may overlap others while they move. Each layer gets the stencil buffer to itself. */
interface Layer {
  readonly first: number;
  readonly count: number;
  draws: Draw[];
}
interface Draw {
  readonly offset: number;
  readonly count: number;
  readonly first: number;
  readonly instances: number;
}

export class Renderer {
  private readonly gl: WebGL2RenderingContext;
  private letters!: Program;
  private cover!: Program;
  private painted!: Program;
  private names!: WebGLTexture;
  private marks!: WebGLTexture;
  private atlas!: WebGLTexture;
  private lettersVao!: WebGLVertexArrayObject;
  private paintedVao!: WebGLVertexArrayObject;
  private emptyVao!: WebGLVertexArrayObject;
  private vertexBuffer!: WebGLBuffer;
  private indexBuffer!: WebGLBuffer;
  private instanceBuffer!: WebGLBuffer;
  private paintedBuffer!: WebGLBuffer;
  private readonly meshes = new GlyphMeshes();
  private uploaded = 0;
  private layers: Layer[] = [];
  private paintedCount = 0;
  private join: Join | null = null;
  private fence: WebGLSync | null = null;
  private readonly canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      antialias: true,
      stencil: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    if (!gl) throw new Error("WebGL 2 is not available");
    this.gl = gl;
    this.canvas = canvas;
    this.prepare();
  }

  /** Call again after the browser has restored a lost context. */
  prepare() {
    const { gl } = this;
    this.fence = null;
    this.letters = this.compile(LETTERS_VS, NOTHING_FS);
    this.cover = this.compile(COVER_VS, COVER_FS);
    this.painted = this.compile(PAINTED_VS, PAINTED_FS);
    [this.names, this.marks, this.atlas] = [gl.createTexture(), gl.createTexture(), gl.createTexture()];
    [this.vertexBuffer, this.indexBuffer] = [gl.createBuffer(), gl.createBuffer()];
    [this.instanceBuffer, this.paintedBuffer] = [gl.createBuffer(), gl.createBuffer()];
    [this.lettersVao, this.paintedVao, this.emptyVao] = [
      gl.createVertexArray(),
      gl.createVertexArray(),
      gl.createVertexArray(),
    ];
    this.uploaded = 0;

    gl.bindVertexArray(this.lettersVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
    for (const slot of [0, 1]) {
      gl.enableVertexAttribArray(slot);
      gl.vertexAttribPointer(slot, 4, gl.FLOAT, false, 32, slot * 16);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
    for (const slot of [2, 3]) {
      gl.enableVertexAttribArray(slot);
      gl.vertexAttribDivisor(slot, 1);
    }
    gl.bindVertexArray(this.paintedVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.paintedBuffer);
    for (const [slot, size] of [
      [0, 1],
      [1, 4],
    ] as const) {
      gl.enableVertexAttribArray(slot);
      gl.vertexAttribPointer(slot, size, gl.FLOAT, false, 20, slot * 4);
      gl.vertexAttribDivisor(slot, 1);
    }
    gl.bindVertexArray(null);
  }

  private compile(vertex: string, fragment: string): Program {
    const { gl } = this;
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost())
        throw new Error(gl.getShaderInfoLog(shader) ?? "Shader");
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost())
      throw new Error(gl.getProgramInfoLog(program) ?? "Program");
    const at: Program["at"] = {};
    for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
      const { name } = gl.getActiveUniform(program, i)!;
      at[name.replace("[0]", "")] = gl.getUniformLocation(program, name)!;
    }
    return { program, at };
  }

  resize(width: number, height: number) {
    this.canvas.width = Math.round(width);
    this.canvas.height = Math.round(height);
  }

  /** `density` is device pixels per wall unit. Painted names are made at that size. */
  load(join: Join, density: number) {
    this.join = join;
    const { gl } = this;
    const { movers } = join;
    const rows = Math.max(1, Math.ceil(movers.length / COLUMNS));
    const data = new Float32Array(COLUMNS * rows * ROWS * 4);
    const put = (id: number, row: number, a: number, b: number, c: number, d: number) => {
      const p = ((Math.floor(id / COLUMNS) * ROWS + row) * COLUMNS + (id % COLUMNS)) * 4;
      data[p] = a;
      data[p + 1] = b;
      data[p + 2] = c;
      data[p + 3] = d;
    };
    const layers: { first: number; count: number; fine: Map<string, number[]>; coarse: Map<string, number[]> }[] = [];
    const paintings: { id: number; mover: Mover }[] = [];
    // A name broken over several lines is still one name to point at.
    const first = new Map<unknown, number>();
    for (const [id, mover] of movers.entries()) {
      if (movers[id - 1]?.fate !== mover.fate) layers.push({ first: id, count: 0, fine: new Map(), coarse: new Map() });
      const layer = layers.at(-1)!;
      layer.count++;
      const { node, kind } = mover.placed.name;
      if (kind === "file" && !first.has(node)) first.set(node, id);
      put(id, 7, (kind === "file" && first.get(node)) || id, 0, 0, 0);
      for (const [row, s] of [
        [0, mover.a],
        [4, mover.b],
      ] as const) {
        put(id, row, s.x, s.baseline, s.size, s.stretch);
        put(id, row + 1, s.width, s.weight, s.thin.width, s.thin.stretch);
        put(id, row + 2, s.x, s.y, s.w, s.h);
      }
      put(id, 3, mover.fate, mover.at, mover.lasts, mover.placed.name.ink);
      if (measure(mover.placed.text).painted) paintings.push({ id, mover });
      else this.collect(id, mover, Math.max(mover.a.size, mover.placed.size) > 40 ? layer.fine : layer.coarse);
    }
    this.texture(this.names, COLUMNS, rows * ROWS, gl.RGBA32F, gl.FLOAT, data);
    this.instances(layers);
    this.paintNames(paintings, density);
    this.mark(() => ({ lit: true, saved: 0, lost: 0, look: "whole" }));
  }

  private collect(id: number, { a, b, placed }: Mover, bucket: Map<string, number[]>) {
    let [thinA, fullA, thinB, fullB] = [0, 0, 0, 0];
    for (const char of placed.text) {
      const list = bucket.get(char) ?? [];
      bucket.set(char, list);
      list.push(id, thinA, fullA, thinB, fullB);
      const g = glyph(char);
      thinA += advance(g, a.thin.width, 0);
      fullA += advance(g, a.width, a.weight);
      thinB += advance(g, b.thin.width, 0);
      fullB += advance(g, b.width, b.weight);
    }
  }

  private instances(
    layers: readonly { first: number; count: number; fine: Map<string, number[]>; coarse: Map<string, number[]> }[],
  ) {
    const { gl, meshes } = this;
    const data: number[] = [];
    this.layers = layers.map(({ first, count, fine, coarse }) => {
      const draws: Draw[] = [];
      for (const [bucket, steps] of [
        [fine, 10],
        [coarse, 3],
      ] as const)
        for (const [char, list] of bucket) {
          const range = meshes.range(char, steps);
          if (!range.count) continue;
          draws.push({ ...range, first: data.length * 4, instances: list.length / 5 });
          for (const v of list) data.push(v);
        }
      return { first, count, draws };
    });
    gl.bindVertexArray(this.lettersVao);
    if (this.uploaded !== meshes.indices.length) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(meshes.vertices), gl.STATIC_DRAW);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(meshes.indices), gl.STATIC_DRAW);
      this.uploaded = meshes.indices.length;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.DYNAMIC_DRAW);
    gl.bindVertexArray(null);
  }

  private paintNames(paintings: readonly { id: number; mover: Mover }[], density: number) {
    this.paintedCount = paintings.length;
    if (!paintings.length) return;
    const { gl } = this;
    const biggest = ({ a, placed }: Mover) => Math.max(a.h, placed.h) * density;
    const { canvas, places } = paint(
      paintings.map(({ mover }) => ({ text: mover.placed.text, w: 0, h: biggest(mover) })),
    );
    gl.bindTexture(gl.TEXTURE_2D, this.atlas);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, canvas);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.paintedBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array(paintings.flatMap(({ id }, i) => [id, ...places[i]!])),
      gl.STATIC_DRAW,
    );
  }

  mark(markOf: (mover: Mover) => Mark) {
    const { gl } = this;
    const movers = this.join?.movers ?? [];
    const rows = Math.max(1, Math.ceil(movers.length / COLUMNS));
    const data = new Uint8Array(COLUMNS * rows * 4);
    for (const [i, mover] of movers.entries()) {
      const { lit, saved, lost, look } = markOf(mover);
      data[i * 4] = lit ? 255 : 0;
      data[i * 4 + 1] = Math.round(saved * 255);
      data[i * 4 + 2] = Math.round(lost * 255);
      data[i * 4 + 3] = LOOKS[look] * 100;
    }
    this.texture(this.marks, COLUMNS, rows, gl.RGBA8, gl.UNSIGNED_BYTE, data);
  }

  private texture(
    texture: WebGLTexture,
    width: number,
    height: number,
    format: number,
    type: number,
    data: ArrayBufferView,
  ) {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, format, width, height, 0, gl.RGBA, type, data);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
  }

  private use({ program, at }: Program, view: View) {
    const { gl } = this;
    const { x, y, w, h } = view.camera;
    gl.useProgram(program);
    for (const [unit, name, texture] of [
      [0, "uNames", this.names],
      [1, "uMarks", this.marks],
      [2, "uAtlas", this.atlas],
    ] as const) {
      if (!at[name]) continue;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(at[name], unit);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform4f(at.uCamera!, x, y, w, h);
    gl.uniform1f(at.uF!, view.f);
    gl.uniform1f(at.uCalm!, view.calm ? 1 : 0);
    if (!at.uInks) return;
    gl.uniform3fv(at.uInks, INKS);
    gl.uniform3fv(at.uSparks!, SPARKS);
    gl.uniform3fv(at.uHoverInk!, HOVER);
    gl.uniform1f(at.uDim!, view.dim);
    gl.uniform1i(at.uHover!, view.hover);
  }

  draw(view: View) {
    const { gl } = this;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(1, 1, 1, 1);
    gl.clearStencil(0);
    gl.stencilMask(255);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    if (!this.join?.movers.length) return;

    for (const layer of this.layers) this.drawLayer(layer, view);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (this.paintedCount) {
      this.use(this.painted, view);
      gl.bindVertexArray(this.paintedVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.paintedCount);
    }
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.deleteSync(this.fence);
    this.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
  }
  /** Whether the last picture is done. `draw` returns long before that. */
  finished() {
    const { gl, fence } = this;
    return !fence || gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.UNSIGNALED;
  }

  private drawLayer({ first, count, draws }: Layer, view: View) {
    const { gl } = this;
    gl.enable(gl.STENCIL_TEST);
    this.use(this.letters, view);
    gl.colorMask(false, false, false, false);
    gl.stencilFunc(gl.ALWAYS, 0, 255);
    gl.stencilOpSeparate(gl.FRONT, gl.KEEP, gl.KEEP, gl.INCR_WRAP);
    gl.stencilOpSeparate(gl.BACK, gl.KEEP, gl.KEEP, gl.DECR_WRAP);
    gl.bindVertexArray(this.lettersVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
    for (const draw of draws) {
      gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 20, draw.first);
      gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 20, draw.first + 4);
      gl.drawElementsInstanced(gl.TRIANGLES, draw.count, gl.UNSIGNED_INT, draw.offset, draw.instances);
    }

    this.use(this.cover, view);
    gl.uniform1i(this.cover.at.uFirst!, first);
    gl.colorMask(true, true, true, true);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.stencilFunc(gl.NOTEQUAL, 0, 255);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.ZERO);
    gl.bindVertexArray(this.emptyVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.BLEND);
  }
}
