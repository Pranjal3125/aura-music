import type { AudioPulseState, SculptureForm, VibePalette } from '../types';
import { getSculptureMesh } from './sculptureMesh';

const vertexSource = `
attribute vec3 aPosition;
attribute vec3 aNormal;
attribute vec3 aTangent;
attribute vec2 aUv;
uniform mat3 uRotation;
uniform vec2 uFit;
uniform mediump vec4 uAudio;
uniform vec4 uLowBands;
uniform vec4 uHighBands;
uniform float uTime;
varying mediump vec3 vNormal;
varying mediump vec3 vTangent;
varying mediump vec3 vPosition;
varying mediump vec2 vUv;

void main() {
  float phase = aUv.x * 6.2831853;
  float band = (1.0 - cos(phase)) * 3.5;
  vec4 taps = vec4(0.0, 1.0, 2.0, 3.0);
  float frequency = dot(uLowBands, max(vec4(0.0), 1.0 - abs(band - taps)));
  frequency += dot(uHighBands, max(vec4(0.0), 1.0 - abs(band - 4.0 - taps)));
  float ripple = uAudio.y * 0.046 * sin(phase * 4.0 - uTime * 2.7);
  vec3 p = aPosition * (1.0 + uAudio.x * 0.035 + uAudio.z * 0.018);
  p += aNormal * (ripple + uAudio.x * 0.025 + frequency * 0.068);
  vPosition = uRotation * p;
  vNormal = uRotation * aNormal;
  vTangent = uRotation * aTangent;
  vUv = aUv;
  gl_Position = vec4(vPosition.xy * uFit, -vPosition.z * 0.42, 1.0 - vPosition.z * 0.121);
}`;

const fragmentSource = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec3 uPrimary;
uniform vec3 uSecondary;
uniform mediump vec4 uAudio;
uniform float uDetail;
varying mediump vec3 vNormal;
varying mediump vec3 vTangent;
varying mediump vec3 vPosition;
varying mediump vec2 vUv;

float strip(float value, float left, float right, float blur) {
  return smoothstep(left - blur, left + blur, value) * (1.0 - smoothstep(right - blur, right + blur, value));
}

void main() {
  vec3 v = normalize(vec3(0.0, 0.0, 8.26) - vPosition);
  vec3 n = normalize(vNormal);
  vec3 t = normalize(vTangent - n * dot(vTangent, n));
  float facing = max(0.0, dot(n, v));
  float groove = sin(6.2831853 * (vUv.x * 74.0 + 0.38 * sin(6.2831853 * vUv.y)));
  float finish = uDetail * smoothstep(0.08, 0.64, facing);
  n = normalize(n + t * (groove * 0.051 * finish));
  vec3 r = reflect(-v, n);

  // A matte sweep, two broad softboxes and a narrow strip reflect across the polished metal.
  float elevation = r.y - r.x * 0.19 + r.z * 0.12;
  float ceiling = smoothstep(-0.43, 0.75, elevation);
  float panel = strip(elevation, 0.26, 0.80, 0.115);
  float stripLight = strip(elevation, 0.87, 0.93, 0.035);
  float leftBox = exp(-4.5 * dot(r.xy - vec2(-0.76, 0.12), r.xy - vec2(-0.76, 0.12)));
  float blueBox = strip(r.y + r.z * 0.28 - r.x * 0.2, -0.87, -0.41, 0.12);
  float foil = strip(r.x + 0.36 * r.y, 0.45, 0.62, 0.07) * smoothstep(-0.45, 0.52, r.z);
  float warmStrip = strip(r.x + 0.32 * r.z, 0.60, 0.78, 0.08) * smoothstep(-0.8, 0.40, -r.y);

  vec3 cool = mix(vec3(0.41, 0.55, 0.96), uPrimary, 0.27);
  vec3 violet = mix(vec3(0.59, 0.49, 0.88), uSecondary, 0.23);
  vec3 color = mix(vec3(0.12, 0.132, 0.20), vec3(0.40, 0.40, 0.52), ceiling);
  color += panel * vec3(0.61, 0.61, 0.58);
  color += stripLight * vec3(0.52, 0.53, 0.49);
  color += leftBox * violet * 0.48;
  color += blueBox * cool * 0.85;
  color += foil * vec3(0.47, 0.50, 0.55);
  color += warmStrip * vec3(0.51, 0.35, 0.20);
  float interior = dot(n, normalize(vPosition + vec3(0.001)));
  color *= 0.80 + 0.20 * smoothstep(-0.65, 0.9, interior);
  float rim = 1.0 - smoothstep(0.02, 0.48, facing);
  color += rim * mix(violet, vec3(0.83, 0.86, 1.0), 0.55) * (0.21 + 0.07 * uAudio.w);
  color *= 1.0 + groove * finish * 0.025;
  gl_FragColor = vec4(min(color, vec3(1.0)), 1.0);
}`;

export interface SculptureFrame {
  form: SculptureForm;
  palette: VibePalette;
  elapsed: number;
  yaw: number;
  pitch: number;
  roll: number;
  pulse?: AudioPulseState;
}

function rotation(out: Float32Array, yaw: number, pitch: number, roll: number) {
  const a = Math.cos(pitch), b = Math.sin(pitch), c = Math.cos(yaw), d = Math.sin(yaw);
  const e = Math.cos(roll), f = Math.sin(roll);
  out[0] = e * c; out[1] = f * c; out[2] = -d;
  out[3] = e * d * b - f * a; out[4] = f * d * b + e * a; out[5] = c * b;
  out[6] = e * d * a + f * b; out[7] = f * d * a - e * b; out[8] = c * a;
}

function readColor(value: string, fallback: number): [number, number, number] {
  const hex = /^#[0-9a-f]{6}$/i.test(value) ? parseInt(value.slice(1), 16) : fallback;
  return [(hex >> 16) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
}

export function createSculptureRenderer(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl', {
    alpha: true, antialias: true, depth: true, stencil: false, powerPreference: 'low-power',
    // The reel exporter also samples this canvas after the compositor has presented the frame.
    preserveDrawingBuffer: true,
  });
  if (!gl) return null;
  const program = gl.createProgram();
  const geometry = gl.createBuffer();
  const elements = gl.createBuffer();
  const shaders: WebGLShader[] = [];

  function dispose() {
    gl!.useProgram(null);
    gl!.bindBuffer(gl!.ARRAY_BUFFER, null);
    gl!.bindBuffer(gl!.ELEMENT_ARRAY_BUFFER, null);
    for (const shader of shaders) gl!.deleteShader(shader);
    gl!.deleteProgram(program);
    gl!.deleteBuffer(geometry);
    gl!.deleteBuffer(elements);
    // React may immediately reuse a connected canvas during Strict Mode's effect check.
    queueMicrotask(() => {
      if (!canvas.isConnected && !gl!.isContextLost()) gl!.getExtension('WEBGL_lose_context')?.loseContext();
    });
  }
  if (!program || !geometry || !elements) {
    dispose();
    return null;
  }
  for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]] as const) {
    const shader = gl.createShader(type);
    if (!shader) { dispose(); return null; }
    shaders.push(shader);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    dispose();
    return null;
  }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, geometry);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, elements);
  let offset = 0;
  for (const [name, size] of [['aPosition', 3], ['aNormal', 3], ['aTangent', 3], ['aUv', 2]] as const) {
    const loc = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 44, offset);
    offset += size * 4;
  }
  const u = (name: string) => gl.getUniformLocation(program, name);
  const fit = u('uFit'), rot = u('uRotation'), clock = u('uTime'), audio = u('uAudio');
  const primary = u('uPrimary'), secondary = u('uSecondary'), detail = u('uDetail');
  const low = u('uLowBands'), high = u('uHighBands');
  const matrix = new Float32Array(9);
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.CULL_FACE);
  gl.clearColor(0, 0, 0, 0);
  let lastForm: SculptureForm | undefined;
  let lastPrimary = '', lastSecondary = '', faces = 0;

  return {
    resize(width: number, height: number) {
      const edge = Math.min(width, height);
      gl.viewport(0, 0, width, height);
      gl.uniform2f(fit, 0.58 * edge / width, 0.58 * edge / height);
      gl.uniform1f(detail, Math.min(1, edge / 420));
    },
    draw(frame: SculptureFrame) {
      if (lastForm !== frame.form) {
        const mesh = getSculptureMesh(frame.form);
        gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
        lastForm = frame.form;
        faces = mesh.indices.length;
      }
      if (lastPrimary !== frame.palette.primary || lastSecondary !== frame.palette.secondary) {
        lastPrimary = frame.palette.primary;
        lastSecondary = frame.palette.secondary;
        gl.uniform3f(primary, ...readColor(lastPrimary, 0xb8a3ff));
        gl.uniform3f(secondary, ...readColor(lastSecondary, 0x738df6));
      }
      rotation(matrix, frame.yaw, frame.pitch, frame.roll);
      gl.uniformMatrix3fv(rot, false, matrix);
      gl.uniform1f(clock, frame.elapsed);
      const p = frame.pulse;
      gl.uniform4f(audio, p?.bass ?? 0, p?.mid ?? 0, p?.beat ?? 0, p?.treble ?? 0);
      const bands = p?.spectrum;
      gl.uniform4f(low, bands?.[1] ?? 0, bands?.[4] ?? 0, bands?.[8] ?? 0, bands?.[12] ?? 0);
      gl.uniform4f(high, bands?.[16] ?? 0, bands?.[20] ?? 0, bands?.[24] ?? 0, bands?.[29] ?? 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.drawElements(gl.TRIANGLES, faces, gl.UNSIGNED_SHORT, 0);
    },
    dispose,
  };
}
