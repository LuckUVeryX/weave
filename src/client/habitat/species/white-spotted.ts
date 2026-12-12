import * as THREE from "three/webgpu";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

import { beat } from "../bell.ts";
import { TAU } from "../constants.ts";
import { createSpeciesMaterial } from "../materials.ts";
import { arcProfile, profileGeometry, type Profile, type StudySpecies } from "./asset.ts";
import { floret } from "./floret.ts";

const PERIOD = 5;
const BELL_PROFILE: Profile = [
  [0, 0.91],
  [0.35, 0.859],
  [0.63, 0.708],
  [0.845, 0.485],
  [0.964, 0.203],
  [1, -0.082],
  [0.98, -0.24],
  [0.914, -0.291],
];
const BELL_ARC = arcProfile(BELL_PROFILE);

const STIPPLE_ROWS = [
  { v: 0.113, count: 6 },
  { v: 0.222, count: 10 },
  { v: 0.337, count: 14 },
  { v: 0.452, count: 18 },
  { v: 0.572, count: 20 },
  { v: 0.69, count: 21 },
  { v: 0.805, count: 24 },
  { v: 0.908, count: 23 },
] as const;

export const createSpottedTexture = (): THREE.CanvasTexture => {
  const canvas = document.createElement("canvas");
  const width = (canvas.width = 1024);
  const height = (canvas.height = 512);
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("2D canvas is unavailable.");
  context.fillStyle = "#000";
  context.fillRect(0, 0, width, height);

  const arcLength = BELL_PROFILE.slice(1).reduce((length, [radius, y], index) => {
    const [lastRadius, lastY] = BELL_PROFILE[index]!;
    return length + Math.hypot(radius - lastRadius, y - lastY);
  }, 0);
  for (const [row, { v, count }] of STIPPLE_ROWS.entries()) {
    const section = BELL_ARC.findIndex((t) => v < t);
    const t = (v - BELL_ARC[section - 1]!) / (BELL_ARC[section]! - BELL_ARC[section - 1]!);
    const radius = THREE.MathUtils.lerp(
      BELL_PROFILE[section - 1]![0],
      BELL_PROFILE[section]![0],
      t,
    );
    for (let index = 0; index < count; index += 1) {
      const seed = index * 2.399963 + row * 1.827;
      const size = 0.022 + 0.025 * (0.5 + 0.5 * Math.sin(seed * 3.1));
      const x = ((index + (row % 2) * 0.5 + 0.24 * Math.sin(seed * 2.3)) / count) * width;
      const y = (1 - v + 0.022 * Math.cos(seed * 1.5)) * height;
      const rx = (size / (TAU * radius)) * width;
      const ry = (size / arcLength) * height * (0.9 + 0.15 * Math.cos(seed));
      for (const shift of [-width, 0, width]) {
        context.beginPath();
        context.fillStyle = "#888";
        context.ellipse(x + shift, y, rx * 1.4, ry * 1.35, 0, 0, TAU);
        context.fill();
        context.beginPath();
        context.fillStyle = "#fff";
        context.ellipse(x + shift, y, rx, ry, 0, 0, TAU);
        context.fill();
      }
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
};

const armsGeometry = (group: number): THREE.BufferGeometry => {
  const shadow = new THREE.Color(0x966f87);
  const cream = new THREE.Color(0xffecd3);
  const arms = Array.from({ length: 4 }, (_, index) => {
    const angle = (index / 4 + group / 8) * TAU + 0.15;
    const reach = 0.44 + 0.08 * Math.sin(index * 2.4 + group);
    const length = 1 + 0.13 * Math.cos(index * 2.4 + group * 2);
    const at = (distance: number, depth: number, turn: number) =>
      new THREE.Vector3().setFromCylindricalCoords(distance, angle + turn, -depth * length);
    const branch = at(reach * 0.88, 0.36, 0.08);
    const tissue = { shadow, cream, sides: 7 };
    return [
      floret({
        ...tissue,
        root: at(0.08, 0, 0),
        tip: at(reach, 0.7, 0.14),
        radius: 0.16,
        phase: angle,
      }),
      floret({
        ...tissue,
        root: branch,
        tip: at(reach + 0.17, 0.78, -0.05),
        radius: 0.122,
        phase: angle * 3,
      }),
      floret({
        ...tissue,
        root: branch,
        tip: at(reach - 0.06, 0.92, 0.32),
        radius: 0.13,
        phase: angle * 5,
      }),
    ];
  }).flat();
  const geometry = mergeGeometries(arms);
  for (const arm of arms) arm.dispose();
  return geometry;
};

export const createWhiteSpotted = (bucket: number, spotMap: THREE.Texture): StudySpecies => {
  const ruffles = createSpeciesMaterial({ kind: "ruffles" });
  const parts = [
    { geometry: armsGeometry(0), material: ruffles },
    { geometry: armsGeometry(1), material: ruffles },
    {
      geometry: profileGeometry({
        profile: BELL_PROFILE,
        sides: 28,
        arc: BELL_ARC,
        shape: (point, angle, row) => {
          const edge = BELL_ARC[row]! ** 3;
          const ripple = Math.sin(angle * 8 + 0.5);
          point.multiplyScalar(1 + ripple * edge * 0.011);
          point.y += ripple * edge * 0.02;
        },
      }),
      material: createSpeciesMaterial({ kind: "spotted", map: spotMap }),
    },
  ];
  const swing = new THREE.Matrix4();

  return {
    bucket,
    parts,
    textures: [spotMap],
    period: PERIOD,
    bellPart: 2,
    restPose: (out) => {
      for (let part = 0; part < parts.length; part += 1) out[part]!.identity();
    },
    pose: (seconds, out) => {
      const turn = seconds / PERIOD;
      const contraction = beat(turn);
      const width = 1 - 0.046 * contraction;
      out[2]!.makeScale(width, 1 + contraction * 0.12, width);
      for (let group = 0; group < 2; group += 1) {
        const lag = turn - 0.11 - group * 0.09;
        const gather = beat(lag);
        const spread = 1 - gather * 0.11;
        out[group]!.makeScale(spread, 1 + gather * 0.075, spread)
          .setPosition(0, gather * 0.046, 0)
          .multiply(swing.makeRotationZ(Math.sin(lag * TAU) * (group === 0 ? -0.053 : 0.067)));
      }
    },
  };
};
