import * as THREE from "three/webgpu";
import {
  Fn,
  abs,
  attribute,
  cameraPosition,
  color,
  dot,
  float,
  fwidth,
  length,
  mix,
  normalWorld,
  normalize,
  oneMinus,
  positionGeometry,
  positionWorld,
  pow,
  sin,
  smoothstep,
  texture,
  uniform,
  uv,
} from "three/tsl";

import { FRINGE_UV_END, FRINGE_UV_START } from "./bell.ts";
import { TANK } from "./constants.ts";
import { habitatSource } from "./source.ts";

export const waterFog = {
  tint: uniform(new THREE.Color(0x131451)),
  strength: 0.52,
};

const FADE = attribute("fade", "float");
const ENERGY = attribute("energy", "float");
const WARM = attribute("warm", "float");
const EMPHASIS = attribute("emphasis", "float");
const STATE_GLOW = { warmthBlendMin: -0.2, warmthBlendMax: 0.2, running: 0.65, attention: 0.95 };
const DEPTH_FOG_EXPONENT = 1.35;
const ATTENTION_TINT_STRENGTH = 0.16;
const ATTENTION = mix(
  color(0xffbc55),
  color(0xff756f),
  smoothstep(STATE_GLOW.warmthBlendMin, STATE_GLOW.warmthBlendMax, WARM),
);

function stateGlow() {
  return mix(
    color(0xbcecff).mul(ENERGY.mul(STATE_GLOW.running)),
    ATTENTION.mul(STATE_GLOW.attention),
    abs(WARM),
  );
}

function depthFog() {
  const near = smoothstep(-TANK.halfDepth, TANK.halfDepth, positionWorld.z);
  return pow(oneMinus(near), DEPTH_FOG_EXPONENT).mul(waterFog.strength);
}

const view = normalize(cameraPosition.sub(positionWorld));
const edge = pow(oneMinus(abs(dot(normalWorld, view))), 2.5);
const light = dot(normalWorld, normalize(habitatSource.position)).max(0).mul(0.71).add(0.53);

function shadeTissue(
  tissue: THREE.Node<"vec3"> | THREE.Node<"color">,
  sheen: number,
  absorption = 0,
) {
  const fog = depthFog();
  const glow = ATTENTION.mul(abs(WARM).mul(ATTENTION_TINT_STRENGTH))
    .add(stateGlow().mul(0.55))
    .add(color(0xc9f7ff).mul(edge.mul(1.96).add(0.042)).mul(EMPHASIS));
  return tissue
    .mul(light)
    .add(
      mix(tissue, color(0xc2eaff), 0.55 * (1 - absorption))
        .mul(edge)
        .mul(sheen),
    )
    .mul(oneMinus(fog))
    .add(waterFog.tint.mul(fog))
    .add(absorption === 0 ? glow : glow.mul(tissue.mul(absorption * 0.46).add(1 - absorption)));
}

function jellyMaterial(shell: boolean) {
  return new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: shell ? THREE.DoubleSide : THREE.FrontSide,
    forceSinglePass: true,
  });
}

function fadeInWater(opacity: THREE.Node<"float">) {
  return opacity.mul(oneMinus(depthFog().mul(0.28))).mul(FADE);
}

function createBellMaterial(map: THREE.Texture) {
  const material = jellyMaterial(true);
  const clover = texture(map);
  const radius = length(uv().sub(0.5));
  const fringe = smoothstep(FRINGE_UV_START, FRINGE_UV_END - 0.012, radius);
  const margin = smoothstep(0.36, FRINGE_UV_START, radius).mul(oneMinus(fringe));
  material.colorNode = Fn(() => {
    const gel = mix(color(0x9faed8), color(0xd8edff), margin);
    return shadeTissue(mix(gel, clover.rgb, clover.a), 0.37);
  })();

  material.opacityNode = Fn(() =>
    fadeInWater(
      float(0.19)
        .add(margin.mul(0.23))
        .add(edge.mul(0.29))
        .mul(oneMinus(fringe))
        .add(clover.a.mul(0.59))
        .min(0.89),
    ),
  )();

  return material;
}

function createArmMaterial() {
  const material = jellyMaterial(false);
  const along = attribute("along", "float");

  material.colorNode = Fn(() =>
    shadeTissue(mix(color(0xe4dcef), color(0xbf9dcc), smoothstep(0.18, 1, along)), 0.23),
  )();
  material.opacityNode = Fn(() =>
    fadeInWater(float(0.64).sub(smoothstep(0.62, 1, along).mul(0.22))),
  )();
  return material;
}

type SpeciesMaterialOptions =
  | { readonly kind: "spotted"; readonly map: THREE.Texture }
  | { readonly kind: "yolk" | "oral" | "ruffles" };

export function createSpeciesMaterial(
  options: SpeciesMaterialOptions,
): THREE.MeshBasicNodeMaterial {
  const material = jellyMaterial(options.kind === "yolk" || options.kind === "spotted");
  const pigment = attribute("color", "vec3");
  if (options.kind === "spotted") {
    const stipple = texture(options.map).r;
    const band = smoothstep(0.84, 1, uv().y);
    material.colorNode = Fn(() => {
      const bell = mix(color(0x91b7c3), color(0xd8e1ce), band);
      return shadeTissue(mix(bell, color(0xfffcdf), stipple), 0.3, 0.58);
    })();
    material.opacityNode = Fn(() =>
      fadeInWater(
        float(0.31).add(stipple.mul(0.49)).add(edge.mul(0.21)).add(band.mul(0.12)).min(0.9),
      ),
    )();
  } else if (options.kind === "yolk") {
    const core = smoothstep(0.105, 0.26, positionGeometry.y);
    material.colorNode = Fn(() => shadeTissue(pigment, 0.23, 0.97))();
    material.opacityNode = Fn(() =>
      fadeInWater(float(0.64).add(core.mul(0.34)).add(edge.mul(0.12)).min(0.98)),
    )();
  } else {
    material.colorNode = Fn(() => {
      if (options.kind === "oral") return shadeTissue(pigment, 0.2, 0.97);
      const fold = positionGeometry.y.mul(80).add(sin(positionGeometry.x.mul(43)).mul(3));
      const grain = smoothstep(0.33, 0.91, sin(fold)).mul(
        oneMinus(smoothstep(0.65, 2.7, fwidth(fold))),
      );
      return shadeTissue(pigment.mul(oneMinus(grain.mul(0.22))), 0.18, 0.78);
    })();
    material.opacityNode = Fn(() => fadeInWater(float(0.87)))();
  }
  return material;
}

export interface JellyMaterials {
  readonly bell: THREE.MeshBasicNodeMaterial;
  readonly arm: THREE.MeshBasicNodeMaterial;
  readonly clover: THREE.Texture;
}

export function createJellyMaterials(clover: THREE.Texture): JellyMaterials {
  return {
    bell: createBellMaterial(clover),
    arm: createArmMaterial(),
    clover,
  };
}

export const disposeMaterials = (materials: JellyMaterials): void => {
  materials.bell.dispose();
  materials.arm.dispose();
  materials.clover.dispose();
};
