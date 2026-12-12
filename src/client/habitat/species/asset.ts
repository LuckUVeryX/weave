import * as THREE from "three/webgpu";

import type { Extent } from "../geometry.ts";

export interface SpeciesPart {
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.Material;
}

export interface SpeciesAsset {
  readonly bucket: number;
  readonly parts: ReadonlyArray<SpeciesPart>;
  readonly extent: Extent;
  /** Local matrix for each part: normalize and centre the study pose for this instant. */
  readonly pose: (seconds: number, out: ReadonlyArray<THREE.Matrix4>) => void;
  dispose(): void;
}

export interface StudySpecies {
  readonly bucket: number;
  readonly parts: ReadonlyArray<SpeciesPart>;
  readonly textures: ReadonlyArray<THREE.Texture>;
  readonly period: number;
  /** The bell geometry that sets the normalized size, in `parts` order. */
  readonly bellPart: number;
  /** Study part transforms at rest, before the pulse. */
  readonly restPose: (out: ReadonlyArray<THREE.Matrix4>) => void;
  /** Study part transforms at `seconds`, including the pulse. */
  readonly pose: (seconds: number, out: ReadonlyArray<THREE.Matrix4>) => void;
}

const TARGET_BELL_RADIUS = 0.6;
const POSE_SAMPLES = 32;
const ENVELOPE_CLEARANCE = { radial: 0.006, vertical: 0.009 };

const point = new THREE.Vector3();

const visitVertices = (
  parts: ReadonlyArray<SpeciesPart>,
  matrices: ReadonlyArray<THREE.Matrix4>,
  visit: (x: number, y: number, z: number) => void,
): void => {
  for (let part = 0; part < parts.length; part += 1) {
    const positions = parts[part]!.geometry.getAttribute("position");
    const matrix = matrices[part]!;
    for (let vertex = 0; vertex < positions.count; vertex += 1) {
      point
        .set(positions.getX(vertex), positions.getY(vertex), positions.getZ(vertex))
        .applyMatrix4(matrix);
      visit(point.x, point.y, point.z);
    }
  }
};

const measureBounds = (
  parts: ReadonlyArray<SpeciesPart>,
  matrices: ReadonlyArray<THREE.Matrix4>,
): { readonly up: number; readonly down: number } => {
  let up = Number.NEGATIVE_INFINITY;
  let down = Number.NEGATIVE_INFINITY;
  visitVertices(parts, matrices, (_x, y) => {
    up = Math.max(up, y);
    down = Math.max(down, -y);
  });
  return { up, down };
};

export const createSpeciesAsset = (species: StudySpecies): SpeciesAsset => {
  const { bellPart, parts, period, pose, restPose, textures } = species;
  const matrices = Array.from({ length: parts.length }, () => new THREE.Matrix4());
  const rest = Array.from({ length: parts.length }, () => new THREE.Matrix4());

  restPose(rest);
  const restBounds = measureBounds(parts, rest);
  const centre = (restBounds.up - restBounds.down) / 2;
  const bellPositions = parts[bellPart]!.geometry.getAttribute("position");
  let bellRadius = 0;
  for (let vertex = 0; vertex < bellPositions.count; vertex += 1) {
    point
      .set(bellPositions.getX(vertex), bellPositions.getY(vertex), bellPositions.getZ(vertex))
      .applyMatrix4(rest[bellPart]!);
    bellRadius = Math.max(bellRadius, Math.hypot(point.x, point.z));
  }
  const scale = TARGET_BELL_RADIUS / bellRadius;
  const normalize = new THREE.Matrix4()
    .makeScale(scale, scale, scale)
    .multiply(new THREE.Matrix4().makeTranslation(0, -centre, 0));

  const wrap = (out: ReadonlyArray<THREE.Matrix4>): void => {
    for (let part = 0; part < parts.length; part += 1) {
      out[part]!.premultiply(normalize);
    }
  };

  let radius = 0;
  let up = Number.NEGATIVE_INFINITY;
  let down = Number.NEGATIVE_INFINITY;
  for (let sample = 0; sample <= POSE_SAMPLES; sample += 1) {
    pose((sample / POSE_SAMPLES) * period, matrices);
    wrap(matrices);
    visitVertices(parts, matrices, (x, y, z) => {
      radius = Math.max(radius, Math.hypot(x, z));
      up = Math.max(up, y);
      down = Math.max(down, -y);
    });
  }

  return {
    bucket: species.bucket,
    parts,
    extent: {
      radius: radius + ENVELOPE_CLEARANCE.radial,
      up: up + ENVELOPE_CLEARANCE.vertical,
      down: down + ENVELOPE_CLEARANCE.vertical,
    },
    pose: (seconds, out) => {
      pose(seconds, out);
      wrap(out);
    },
    dispose: () => {
      for (const geometry of new Set(parts.map((part) => part.geometry))) geometry.dispose();
      for (const material of new Set(parts.map((part) => part.material))) material.dispose();
      for (const texture of textures) texture.dispose();
    },
  };
};

export type Profile = ReadonlyArray<readonly [radius: number, height: number]>;

export const arcProfile = (profile: Profile): ReadonlyArray<number> => {
  const cumulative = [0];
  let total = 0;
  for (let index = 1; index < profile.length; index += 1) {
    const [x0, y0] = profile[index - 1]!;
    const [x1, y1] = profile[index]!;
    total += Math.hypot(x1 - x0, y1 - y0);
    cumulative.push(total);
  }
  return cumulative.map((value) => value / (total === 0 ? 1 : total));
};

export const profileGeometry = ({
  profile,
  sides,
  arc,
  shape,
}: {
  readonly profile: Profile;
  readonly sides: number;
  readonly arc?: ReadonlyArray<number>;
  readonly shape?: (point: THREE.Vector3, angle: number, row: number) => void;
}): THREE.BufferGeometry => {
  const positions: Array<number> = [];
  const uvs: Array<number> = [];
  const indices: Array<number> = [];
  const starts: Array<number> = [];
  const normal = new THREE.Vector3();
  for (const [row, [radius, y]] of profile.entries()) {
    const start = positions.length / 3;
    starts.push(start);
    const columns = radius === 0 && arc === undefined ? 1 : sides + Number(arc !== undefined);
    for (let side = 0; side < columns; side += 1) {
      const angle = ((side % sides) / sides) * Math.PI * 2;
      point.set(radius * Math.sin(angle), y, radius * Math.cos(angle));
      shape?.(point, angle, row);
      positions.push(point.x, point.y, point.z);
      if (arc !== undefined) uvs.push(side / sides, arc[row]!);
    }

    if (row === 0) continue;
    const previous = starts[row - 1]!;
    const upperPole = profile[row - 1]![0] === 0;
    const lowerPole = radius === 0;
    for (let side = 0; side < sides; side += 1) {
      const next = arc === undefined ? (side + 1) % sides : side + 1;
      const a = previous + (upperPole && arc === undefined ? 0 : side);
      const b = previous + next;
      const c = start + (lowerPole && arc === undefined ? 0 : side);
      const d = start + (lowerPole && arc === undefined ? 0 : next);
      if (!lowerPole) indices.push(a, c, d);
      if (!upperPole) indices.push(a, d, b);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  if (arc !== undefined) {
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    const normals = geometry.getAttribute("normal");
    for (const [row, start] of starts.entries()) {
      if (profile[row]![0] === 0) {
        for (let side = 0; side <= sides; side += 1) {
          normals.setXYZ(start + side, 0, row === 0 ? 1 : -1, 0);
        }
      } else {
        normal
          .fromBufferAttribute(normals, start)
          .add(point.fromBufferAttribute(normals, start + sides))
          .normalize();
        normals.setXYZ(start, normal.x, normal.y, normal.z);
        normals.setXYZ(start + sides, normal.x, normal.y, normal.z);
      }
    }
  }
  return geometry;
};

export const applyVertexColors = (
  geometry: THREE.BufferGeometry,
  colorAt: (position: THREE.Vector3, target: THREE.Color) => void,
): void => {
  const positions = geometry.getAttribute("position");
  const colors = new Float32Array(positions.count * 3);
  const color = new THREE.Color();
  for (let index = 0; index < positions.count; index += 1) {
    point.fromBufferAttribute(positions, index);
    colorAt(point, color);
    colors[index * 3] = color.r;
    colors[index * 3 + 1] = color.g;
    colors[index * 3 + 2] = color.b;
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
};
