import * as THREE from "three/webgpu";

import { FRINGE_UV_END, FRINGE_UV_START } from "./bell.ts";
import { TAU } from "./constants.ts";

const TEXTURE_SIZE = 1024;
const CENTRE = TEXTURE_SIZE / 2;
const ORBIT = 131;
const LOOP_RADIUS = 67;
const STROKE_WIDTH = 31;
const OPENING = Math.PI * 0.4;

export interface CloverMark {
  readonly angle: number;
  readonly centreX: number;
  readonly centreY: number;
  readonly radius: number;
  readonly start: number;
  readonly end: number;
}

export const CLOVER_MARKS: ReadonlyArray<CloverMark> = Array.from({ length: 4 }, (_, index) => {
  const angle = Math.PI / 4 + (index * Math.PI) / 2;
  const half = OPENING / 2;
  return {
    angle,
    centreX: CENTRE + Math.cos(angle) * ORBIT,
    centreY: CENTRE + Math.sin(angle) * ORBIT,
    radius: LOOP_RADIUS,
    start: angle + Math.PI + half,
    end: angle + Math.PI * 3 - half,
  };
});

export const createCloverTexture = (): THREE.CanvasTexture => {
  const canvas = document.createElement("canvas");
  canvas.width = TEXTURE_SIZE;
  canvas.height = TEXTURE_SIZE;
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("2D canvas is unavailable.");
  context.lineCap = "round";

  const polar = (angle: number, radius: number): [number, number] => [
    CENTRE + Math.cos(angle) * radius * TEXTURE_SIZE,
    CENTRE + Math.sin(angle) * radius * TEXTURE_SIZE,
  ];
  context.strokeStyle = "rgba(187, 220, 251, 0.52)";
  context.lineWidth = 2.4;
  const margin = FRINGE_UV_START * TEXTURE_SIZE;
  context.beginPath();
  context.arc(CENTRE, CENTRE, margin - 2.5, 0, TAU);
  context.stroke();
  for (let canal = 0; canal < 16; canal += 1) {
    const angle = (canal / 16) * TAU;
    const bend = Math.sin(canal * 2.4) * 0.047;
    const inner = canal % 2 === 0 ? 0.075 : 0.23;
    const root = polar(angle - bend, inner);
    const fork = polar(angle + bend, 0.332);
    context.beginPath();
    context.moveTo(...root);
    context.quadraticCurveTo(...polar(angle - bend * 0.5, 0.25), ...fork);
    for (const side of [-1, 1]) {
      context.moveTo(...fork);
      context.quadraticCurveTo(
        ...polar(angle + side * 0.054 + bend, 0.382),
        ...polar(angle + side * 0.087, FRINGE_UV_START),
      );
    }
    context.stroke();
  }

  context.strokeStyle = "rgba(216, 241, 255, 0.88)";
  context.lineWidth = 2.8;
  for (let hair = 0; hair < 144; hair += 1) {
    const angle = (hair / 144) * TAU;
    const drift = Math.sin(hair * 2.4);
    const tip = FRINGE_UV_END - 0.009 * (1 + Math.cos(hair * 1.45));
    context.beginPath();
    context.moveTo(...polar(angle, FRINGE_UV_START - 0.004));
    context.quadraticCurveTo(
      ...polar(angle + drift * 0.005, (FRINGE_UV_START + tip) * 0.5),
      ...polar(angle + drift * 0.012, tip),
    );
    context.stroke();
  }

  for (const mark of CLOVER_MARKS) {
    context.beginPath();
    context.arc(mark.centreX, mark.centreY, mark.radius, mark.start, mark.end);
    context.lineWidth = STROKE_WIDTH + 13;
    context.strokeStyle = "rgba(186, 122, 188, 0.43)";
    context.stroke();
    context.lineWidth = STROKE_WIDTH;
    context.strokeStyle = "rgba(252, 193, 218, 0.92)";
    context.stroke();
    context.lineWidth = 7;
    context.strokeStyle = "rgba(255, 241, 246, 0.68)";
    context.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  return texture;
};
