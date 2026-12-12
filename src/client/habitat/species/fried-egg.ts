import * as THREE from "three/webgpu";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

import { beat } from "../bell.ts";
import { TAU } from "../constants.ts";
import { createSpeciesMaterial } from "../materials.ts";
import { applyVertexColors, profileGeometry, type Profile, type StudySpecies } from "./asset.ts";
import { floret } from "./floret.ts";

const PERIOD = 5.4;

const BELL_PROFILE: Profile = [
  [0, 0.53],
  [0.13, 0.52],
  [0.27, 0.474],
  [0.37, 0.382],
  [0.43, 0.255],
  [0.46, 0.15],
  [0.52, 0.099],
  [0.66, 0.076],
  [0.8, 0.047],
  [0.94, 0.008],
  [1.01, -0.038],
  [0.975, -0.092],
];

const CLUB_PROFILE: Profile = [
  [0, -0.12],
  [0.054, -0.235],
  [0.031, -0.349],
  [0.078, -0.385],
  [0.094, -0.438],
  [0.068, -0.5],
  [0, -0.523],
];

const bellGeometry = (): THREE.BufferGeometry => {
  const bell = profileGeometry({
    profile: BELL_PROFILE,
    sides: 48,
    shape: (point, angle) => {
      const rim = THREE.MathUtils.smoothstep(Math.hypot(point.x, point.z), 0.53, 1.01);
      const ripple = Math.sin(angle * 12 + 0.5) * 0.026 + Math.sin(angle * 5 + 1.2) * 0.026;
      point.multiplyScalar(1 + ripple * rim);
      point.y += (Math.sin(angle * 12) * 0.029 + Math.sin(angle * 5 + 0.3) * 0.046) * rim;
    },
  });

  const skirt = new THREE.Color(0xf9e4bf);
  const margin = new THREE.Color(0xffcc83);
  const amber = new THREE.Color(0xed7204);
  const yolk = new THREE.Color(0xffbc12);
  const pigment = new THREE.Color();
  applyVertexColors(bell, (point, color) => {
    const radius = Math.hypot(point.x, point.z);
    const upper = THREE.MathUtils.smoothstep(point.y, 0.08, 0.16);
    const warmEdge = THREE.MathUtils.smoothstep(radius, 0.85, 1.02);
    color.copy(skirt).lerp(margin, warmEdge);
    color.lerp(
      pigment.copy(amber).lerp(yolk, THREE.MathUtils.smoothstep(point.y, 0.21, 0.52)),
      upper,
    );
  });
  return bell;
};

const clubsGeometry = (): THREE.BufferGeometry => {
  const shadow = new THREE.Color(0xb57862);
  const cream = new THREE.Color(0xffe6b2);
  const frills = Array.from({ length: 8 }, (_, index) => {
    const angle = (index / 8) * TAU;
    return floret({
      root: new THREE.Vector3().setFromCylindricalCoords(0.16, angle, 0.12),
      tip: new THREE.Vector3().setFromCylindricalCoords(
        0.4 + 0.06 * Math.cos(3 * angle),
        angle + 0.18,
        -0.42 + 0.062 * Math.sin(3 * angle),
      ),
      radius: 0.202,
      sides: 12,
      phase: angle * 3,
      shadow,
      cream,
    });
  });
  const violet = new THREE.Color(0x6926a7);
  const lilac = new THREE.Color(0xb16ade);
  const highlight = new THREE.Color(0xdba8ef);
  const clubs = Array.from({ length: 12 }, (_, index) => {
    const angle = (index / 12) * TAU + 0.09 * Math.sin(index * 3.6);
    const reach = 0.32 + (index % 3) * 0.18;
    const drop = 0.025 + 0.1 * Math.cos(index * 2.7);
    const size = 0.93 + 0.21 * Math.sin(index * 4);
    const tip = violet.clone().lerp(lilac, 0.38 + 0.35 * Math.sin(index * 2));
    const club = profileGeometry({
      profile: CLUB_PROFILE,
      sides: 10,
      shape: (point) => {
        const t = THREE.MathUtils.smoothstep(-point.y, 0.12, 0.39);
        const spread = THREE.MathUtils.lerp(0.33, reach, t);
        const bend = angle + 0.19 * (1 - t);
        point.x = point.x * size + Math.sin(bend) * spread;
        point.z = point.z * size + Math.cos(bend) * spread;
        point.y -= drop * t;
      },
    });
    applyVertexColors(club, (point, color) => {
      const y = -point.y - drop;
      color.copy(cream).lerp(tip, THREE.MathUtils.smoothstep(y, 0.33, 0.39));
      color.lerp(highlight, THREE.MathUtils.smoothstep(y, 0.46, 0.53) * 0.55);
    });
    return club;
  });
  const tissue = [...frills, ...clubs];
  const geometry = mergeGeometries(tissue);
  for (const part of tissue) part.dispose();
  return geometry;
};

export const createFriedEgg = (bucket: number): StudySpecies => {
  const parts = [
    { geometry: clubsGeometry(), material: createSpeciesMaterial({ kind: "oral" }) },
    { geometry: bellGeometry(), material: createSpeciesMaterial({ kind: "yolk" }) },
  ];
  const swing = new THREE.Matrix4();
  const restPose = (out: ReadonlyArray<THREE.Matrix4>): void => {
    out[0]!.identity();
    out[1]!.identity();
  };

  return {
    bucket,
    parts,
    textures: [],
    period: PERIOD,
    bellPart: 1,
    restPose,
    pose: (seconds, out) => {
      const turn = seconds / PERIOD;
      const contraction = beat(turn);
      const lag = beat(turn - 0.11);
      const wave = Math.sin((turn - 0.11) * TAU);
      const width = 1 - 0.065 * contraction;
      out[1]!.makeScale(width, 1 + 0.15 * contraction, width);
      out[0]!
        .makeScale(1 - 0.045 * lag, 1 + 0.08 * lag, 1 - 0.045 * lag)
        .setPosition(0, 0.039 * lag, 0)
        .multiply(swing.makeRotationX(wave * 0.053));
    },
  };
};
