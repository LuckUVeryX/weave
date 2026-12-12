import * as THREE from "three/webgpu";

import { applyVertexColors, profileGeometry, type Profile } from "./asset.ts";

const PROFILE: Profile = [
  [0, 0],
  [0.58, -0.27],
  [0.96, -0.51],
  [1, -0.76],
  [0.72, -0.93],
  [0, -1],
];

export const floret = ({
  root,
  tip,
  radius,
  sides,
  phase,
  shadow,
  cream,
}: {
  root: THREE.Vector3;
  tip: THREE.Vector3;
  radius: number;
  sides: number;
  phase: number;
  shadow: THREE.Color;
  cream: THREE.Color;
}): THREE.BufferGeometry => {
  const centre = new THREE.Vector3();
  const geometry = profileGeometry({
    profile: PROFILE,
    sides,
    shape: (point, angle, row) => {
      const t = -point.y;
      centre.lerpVectors(root, tip, Math.sin(t * 1.57));
      const fold = Math.cos(angle * 3 + phase + row * 1.2);
      const width = radius * (1 + 0.29 * fold);
      point.x = centre.x + point.x * width;
      point.z = centre.z + point.z * width;
      point.y = THREE.MathUtils.lerp(root.y, tip.y, t) - PROFILE[row]![0] * radius * fold * 0.28;
    },
  });
  applyVertexColors(geometry, (point, color) => {
    const t = (point.y - root.y) / (tip.y - root.y);
    centre.lerpVectors(root, tip, Math.sin(t * 1.57));
    const ridge = Math.hypot(point.x - centre.x, point.z - centre.z) / radius;
    color.copy(shadow).lerp(cream, Math.min(1, ridge * 0.67 + t * 0.42));
  });
  return geometry;
};
