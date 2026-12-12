import * as THREE from "three/webgpu";
import { uniform } from "three/tsl";

export const habitatSource = {
  tint: uniform(new THREE.Color(0x00cfff)),
  surround: uniform(new THREE.Color(0x655cf0)),
  position: uniform(new THREE.Vector3(0.12, 5.3, -1.7)),
};
