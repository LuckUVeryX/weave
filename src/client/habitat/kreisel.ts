import * as THREE from "three/webgpu";
import {
  Fn,
  color,
  exp2,
  length,
  oneMinus,
  positionWorld,
  smoothstep,
  uniform,
  varying,
} from "three/tsl";

import { SPECIMEN_LAYER, TANK } from "./constants.ts";
import { waterFog } from "./materials.ts";
import type { WallAt } from "./water.ts";
import { habitatSource } from "./source.ts";

const WATER_COLORS = [0x18aef6, 0x3598fa, 0x537fee, 0x2caecc].map((hex) => new THREE.Color(hex));
const BLUE = new THREE.Color(0x16478c);
const PALETTE_STOP_SECONDS = 40;
const PALETTE_SECONDS = WATER_COLORS.length * PALETTE_STOP_SECONDS;
const PALETTE = {
  luminance: 0.18,
  surroundTintMix: 0.16,
  fogStrength: 0.32,
};
const TANK_SEGMENTS = 128;
const RIM_INNER_RADIUS = 0.982;
const DRIFT_RADIANS_PER_SECOND = 0.18;

export class Kreisel {
  readonly radius = TANK.aperture;
  readonly halfDepth = TANK.halfDepth;
  readonly fill: THREE.Mesh;
  readonly haze: THREE.Mesh;
  private lightSeconds = 0;
  private readonly drift = uniform(0);
  private readonly reduced =
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  constructor(scene: THREE.Scene) {
    this.setPalette();

    const fillMaterial = new THREE.MeshBasicNodeMaterial({
      depthWrite: false,
      side: THREE.BackSide,
    });
    fillMaterial.colorNode = Fn(() => {
      const front = positionWorld.z.div(this.halfDepth).mul(0.5).add(0.5);
      const water = varying(positionWorld.xy.div(this.radius).mul(front.mul(0.22).add(0.78)));
      const depth = oneMinus(water.y);
      const overhead = exp2(depth.mul(-3.2));
      const left = water.x.add(0.24).sub(this.drift).add(depth.mul(0.16));
      const right = water.x.sub(0.38).add(this.drift).sub(depth.mul(0.08));
      const pools = exp2(left.mul(left).mul(-6))
        .mul(0.48)
        .add(exp2(right.mul(right).mul(-9)).mul(0.32));
      const scattered = habitatSource.tint.mul(overhead).mul(pools.add(0.23));
      const surround = habitatSource.surround.mul(water.y.add(1).mul(0.14));
      const transmission = oneMinus(smoothstep(0.68, 1, length(water)).mul(0.78));
      return surround.add(scattered).mul(transmission).add(color(0x061932));
    })();
    this.fill = new THREE.Mesh(
      new THREE.CylinderGeometry(
        this.radius,
        this.radius,
        2 * this.halfDepth,
        TANK_SEGMENTS,
      ).rotateX(Math.PI / 2),
      fillMaterial,
    );
    this.fill.renderOrder = 1;
    this.fill.layers.enable(SPECIMEN_LAYER);
    scene.add(this.fill);

    const rimMaterial = new THREE.MeshBasicNodeMaterial({ depthWrite: false });
    rimMaterial.colorNode = Fn(() => {
      const p = varying(positionWorld.xy.div(this.radius));
      const bevel = oneMinus(smoothstep(RIM_INNER_RADIUS, 1, length(p)));
      const overhead = p.y.sub(p.x.mul(0.16));
      const reflection = bevel
        .mul(0.75)
        .add(0.25)
        .mul(smoothstep(-0.85, 1, overhead));
      return habitatSource.surround.mul(reflection).add(color(0x050e1b));
    })();
    this.haze = new THREE.Mesh(
      new THREE.RingGeometry(this.radius * RIM_INNER_RADIUS, this.radius, TANK_SEGMENTS),
      rimMaterial,
    );
    this.haze.position.z = this.halfDepth;
    this.haze.renderOrder = 2;
    this.haze.layers.enable(SPECIMEN_LAYER);
    scene.add(this.haze);
  }

  private setPalette(): void {
    const phase =
      (((this.lightSeconds % PALETTE_SECONDS) + PALETTE_SECONDS) % PALETTE_SECONDS) /
      PALETTE_STOP_SECONDS;
    const index = Math.floor(phase);
    const blend = phase - index;
    const eased = blend * blend * (3 - 2 * blend);
    habitatSource.tint.value
      .copy(WATER_COLORS[index]!)
      .lerp(WATER_COLORS[(index + 1) % WATER_COLORS.length]!, eased);
    const tint = habitatSource.tint.value;
    const luminance = tint.r * 0.2126 + tint.g * 0.7152 + tint.b * 0.0722;
    tint.multiplyScalar(PALETTE.luminance / luminance);
    habitatSource.surround.value.copy(BLUE).lerp(tint, PALETTE.surroundTintMix);
    waterFog.tint.value.copy(habitatSource.surround.value).multiplyScalar(PALETTE.fogStrength);
  }

  readonly wallAt: WallAt = (x, y, z, radialReach, depthReach, out) => {
    const r = Math.hypot(x, y);
    const radialSigned = this.radius - r - radialReach;
    const depthSigned = this.halfDepth - Math.abs(z) - depthReach;
    if (radialSigned <= depthSigned) {
      out.signed = radialSigned;
      out.nx = r > 1e-6 ? x / r : 1;
      out.ny = r > 1e-6 ? y / r : 0;
      out.nz = 0;
    } else {
      out.signed = depthSigned;
      out.nx = 0;
      out.ny = 0;
      out.nz = z >= 0 ? 1 : -1;
    }
    return out;
  };

  advance(dt: number): void {
    if (this.reduced) return;
    this.lightSeconds += dt;
    this.drift.value = Math.sin(this.lightSeconds * DRIFT_RADIANS_PER_SECOND) * 0.035;
    this.setPalette();
  }

  dispose(): void {
    for (const object of [this.fill, this.haze]) {
      object.geometry.dispose();
      const material = object.material;
      if (Array.isArray(material)) for (const item of material) item.dispose();
      else material.dispose();
      object.dispose();
    }
  }
}
