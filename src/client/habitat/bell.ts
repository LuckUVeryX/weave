import { TAU } from "./constants.ts";

export interface BellDetail {
  readonly rows: number;
  readonly cols: number;
}

export interface Bell {
  readonly detail: BellDetail;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly uvs: Float32Array;
  readonly profileRadius: Float64Array;
  readonly profileHeight: Float64Array;
}

const MOON_PROFILE = [
  [0, 0.36],
  [0.18, 0.356],
  [0.38, 0.34],
  [0.58, 0.304],
  [0.74, 0.253],
  [0.88, 0.185],
  [0.98, 0.104],
  [1.023, 0.045],
  [1.028, -0.006],
  [1.017, -0.065],
  [0.989, -0.144],
] as const;

const MOON_RADIUS = Math.max(...MOON_PROFILE.map(([radius]) => radius));
export const BELL_SCALE = 0.6 / MOON_RADIUS;
const RIM_HEIGHT = -0.006 * BELL_SCALE;
const FRINGE_END = MOON_PROFILE[MOON_PROFILE.length - 1]![1] * BELL_SCALE;
export const FRINGE_UV_START = 0.444;
export const FRINGE_UV_END = 0.49;

const WARP = {
  waves: 5,
  radial: 0.012,
  vertical: 0.026 * BELL_SCALE,
  phase: 0.4,
  from: 0.52,
};

const profileLength = (() => {
  let length = 0;
  for (let index = 1; index < MOON_PROFILE.length; index += 1) {
    length += Math.hypot(
      (MOON_PROFILE[index]![0] - MOON_PROFILE[index - 1]![0]) * BELL_SCALE,
      (MOON_PROFILE[index]![1] - MOON_PROFILE[index - 1]![1]) * BELL_SCALE,
    );
  }
  return length;
})();

const smoothstep = (edge0: number, edge1: number, value: number): number => {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

export const beat = (u: number): number => {
  const t = u - Math.floor(u);
  if (t < 0.34) return smoothstep(0, 1, t / 0.34);
  return 1 - smoothstep(0, 1, (t - 0.34) / 0.66);
};

const fillProfile = (bell: Bell): void => {
  const { rows } = bell.detail;
  const segmentAt = (index: number): number =>
    Math.hypot(
      (MOON_PROFILE[index]![0] - MOON_PROFILE[index - 1]![0]) * BELL_SCALE,
      (MOON_PROFILE[index]![1] - MOON_PROFILE[index - 1]![1]) * BELL_SCALE,
    );
  let segment = 1;
  let travelled = 0;
  let segmentLength = segmentAt(1);
  for (let index = 0; index < rows; index += 1) {
    const target = (index / (rows - 1)) * profileLength;
    while (segment < MOON_PROFILE.length - 1 && travelled + segmentLength < target) {
      travelled += segmentLength;
      segment += 1;
      segmentLength = segmentAt(segment);
    }
    const fraction = segmentLength === 0 ? 0 : (target - travelled) / segmentLength;
    bell.profileRadius[index] =
      (MOON_PROFILE[segment - 1]![0] +
        (MOON_PROFILE[segment]![0] - MOON_PROFILE[segment - 1]![0]) * fraction) *
      BELL_SCALE;
    bell.profileHeight[index] =
      (MOON_PROFILE[segment - 1]![1] +
        (MOON_PROFILE[segment]![1] - MOON_PROFILE[segment - 1]![1]) * fraction) *
      BELL_SCALE;
  }
};

export const createBell = (detail: BellDetail): Bell => {
  const bell: Bell = {
    detail,
    positions: new Float32Array(detail.rows * detail.cols * 3),
    normals: new Float32Array(detail.rows * detail.cols * 3),
    uvs: new Float32Array(detail.rows * detail.cols * 2),
    profileRadius: new Float64Array(detail.rows),
    profileHeight: new Float64Array(detail.rows),
  };
  fillProfile(bell);
  return bell;
};

const updateNormals = (bell: Bell): void => {
  const { rows, cols } = bell.detail;
  const positions = bell.positions;
  const normals = bell.normals;
  for (let row = 0; row < rows; row += 1) {
    const previousRow = Math.max(0, row - 1);
    const nextRow = Math.min(rows - 1, row + 1);
    for (let column = 0; column < cols; column += 1) {
      const previousColumn = (column - 1 + cols) % cols;
      const nextColumn = (column + 1) % cols;
      const a = (nextRow * cols + column) * 3;
      const b = (previousRow * cols + column) * 3;
      const c = (row * cols + nextColumn) * 3;
      const d = (row * cols + previousColumn) * 3;
      const ax = positions[a]! - positions[b]!;
      const ay = positions[a + 1]! - positions[b + 1]!;
      const az = positions[a + 2]! - positions[b + 2]!;
      const bx = positions[c]! - positions[d]!;
      const by = positions[c + 1]! - positions[d + 1]!;
      const bz = positions[c + 2]! - positions[d + 2]!;
      let nx = ay * bz - az * by;
      let ny = az * bx - ax * bz;
      let nz = ax * by - ay * bx;
      const length = Math.hypot(nx, ny, nz);
      if (length < 1e-9) {
        nx = 0;
        ny = 1;
        nz = 0;
      } else {
        nx /= length;
        ny /= length;
        nz /= length;
      }
      const at = (row * cols + column) * 3;
      normals[at] = nx;
      normals[at + 1] = ny;
      normals[at + 2] = nz;
    }
  }
};

export const updateBell = (bell: Bell, turns: number): void => {
  const { rows, cols } = bell.detail;
  const { positions, uvs } = bell;
  const contraction = beat(turns);
  const wave = Math.sin(turns * TAU);
  for (let row = 0; row < rows; row += 1) {
    const v = row / (rows - 1);
    const strength = smoothstep(WARP.from, 1, v);
    const radius = bell.profileRadius[row]!;
    const y = bell.profileHeight[row]!;
    const texRadius =
      y < RIM_HEIGHT
        ? FRINGE_UV_START +
          ((RIM_HEIGHT - y) / (RIM_HEIGHT - FRINGE_END)) * (FRINGE_UV_END - FRINGE_UV_START)
        : (radius / 0.6) * FRINGE_UV_START;
    const width = 1 - contraction * (0.028 + 0.062 * strength);
    const lift = contraction * (0.027 - strength * 0.073);
    for (let column = 0; column < cols; column += 1) {
      const angle = (column / cols) * TAU;
      const phase = angle * WARP.waves + WARP.phase + wave * 0.25;
      const waveOffset = Math.cos(phase);
      const scale = 1 + waveOffset * WARP.radial * strength;
      const x = Math.sin(angle);
      const z = Math.cos(angle);
      const at = (row * cols + column) * 3;
      positions[at] = x * radius * scale * width;
      positions[at + 1] = y + lift + Math.cos(phase + 0.8) * WARP.vertical * strength;
      positions[at + 2] = z * radius * scale * width;
      const uvAt = (row * cols + column) * 2;
      uvs[uvAt] = 0.5 + x * texRadius;
      uvs[uvAt + 1] = 0.5 - z * texRadius;
    }
  }
  updateNormals(bell);
};
