import type { SculptureForm } from '../types';

const TAU = Math.PI * 2;
const SLICES = 192;
const SIDES = 36;
const STRIDE = 11;

type Vec3 = [number, number, number];
export type SculptureMesh = { vertices: Float32Array; indices: Uint16Array };
const meshes = new Map<SculptureForm, SculptureMesh>();

function curve(t: number, form: SculptureForm): Vec3 {
  if (form === 'Knot') {
    const r = 0.88 + 0.38 * Math.cos(3 * t);
    return [r * Math.cos(2 * t), r * Math.sin(2 * t), 0.59 * Math.sin(3 * t)];
  }
  if (form === 'Ribbon') {
    const r = 1.03 + 0.13 * Math.cos(3 * t - 0.55);
    return [r * Math.cos(t), r * Math.sin(t) * 0.89, 0.43 * Math.sin(2 * t + 0.34)];
  }
  const r = 0.90 + 0.21 * Math.cos(5 * t);
  return [r * Math.cos(t), r * Math.sin(t), 0.19 * Math.sin(5 * t + 0.7) + 0.14 * Math.cos(2 * t)];
}

function unit(x: number, y: number, z: number): Vec3 {
  const inv = 1 / (Math.hypot(x, y, z) || 1);
  return [x * inv, y * inv, z * inv];
}

/** Closed swept surfaces. The parameter seams share normal samples for continuous reflections. */
export function getSculptureMesh(form: SculptureForm): SculptureMesh {
  const cached = meshes.get(form);
  if (cached) return cached;
  const row = SIDES + 1;
  const vertices = new Float32Array((SLICES + 1) * row * STRIDE);
  const indices = new Uint16Array(SLICES * SIDES * 6);

  for (let i = 0; i <= SLICES; i++) {
    const t = i / SLICES * TAU;
    const c = curve(t, form);
    const a = curve(t - 0.001, form);
    const b = curve(t + 0.001, form);
    const tangent = unit(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const n = unit(-tangent[1], tangent[0], 0);
    const binormal: Vec3 = [-tangent[2] * n[1], tangent[2] * n[0], tangent[0] * n[1] - tangent[1] * n[0]];
    let width = 0.245 + 0.042 * Math.cos(3 * t - 0.55);
    let height = 0.215;
    let twist = t + 0.25 * Math.sin(3 * t);
    if (form === 'Ribbon') {
      width = 0.41 + 0.085 * Math.cos(3 * t + 0.85);
      height = 0.115;
      twist = t + 0.63 * Math.sin(2 * t) - 0.6;
    } else if (form === 'Bloom') {
      width = 0.22 + 0.065 * Math.cos(5 * t - 0.4);
      height = 0.17 - 0.035 * Math.cos(5 * t);
      twist = 0.50 + 0.64 * Math.sin(5 * t - 0.6);
    }
    const ct = Math.cos(twist), st = Math.sin(twist);
    for (let j = 0; j <= SIDES; j++) {
      const angle = j / SIDES * TAU;
      const x = width * Math.cos(angle), y = height * Math.sin(angle);
      const u = x * ct - y * st, v = x * st + y * ct;
      const k = (i * row + j) * STRIDE;
      for (let axis = 0; axis < 3; axis++) {
        vertices[k + axis] = c[axis] + n[axis] * u + binormal[axis] * v;
      }
      vertices[k + 9] = i / SLICES;
      vertices[k + 10] = j / SIDES;
    }
  }

  let face = 0;
  for (let i = 0; i <= SLICES; i++) {
    for (let j = 0; j <= SIDES; j++) {
      const idx = i * row + j;
      const k = STRIDE * idx;
      const u0 = STRIDE * (((i + SLICES - 1) % SLICES) * row + j);
      const u1 = STRIDE * (((i + 1) % SLICES) * row + j);
      const v0 = STRIDE * (i * row + (j + SIDES - 1) % SIDES);
      const v1 = STRIDE * (i * row + (j + 1) % SIDES);
      const tx = vertices[u1] - vertices[u0], ty = vertices[u1 + 1] - vertices[u0 + 1], tz = vertices[u1 + 2] - vertices[u0 + 2];
      const vx = vertices[v1] - vertices[v0], vy = vertices[v1 + 1] - vertices[v0 + 1], vz = vertices[v1 + 2] - vertices[v0 + 2];
      vertices.set(unit(vy * tz - vz * ty, vz * tx - vx * tz, vx * ty - vy * tx), k + 3);
      vertices.set(unit(tx, ty, tz), k + 6);
      if (i < SLICES && j < SIDES) {
        indices[face++] = idx;
        indices[face++] = idx + 1;
        indices[face++] = idx + row;
        indices[face++] = idx + 1;
        indices[face++] = idx + row + 1;
        indices[face++] = idx + row;
      }
    }
  }
  const mesh = { vertices, indices };
  meshes.set(form, mesh);
  return mesh;
}
