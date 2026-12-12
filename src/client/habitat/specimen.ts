import * as THREE from "three/webgpu";
import { renderOutput, texture, uniform, uv, vec4 } from "three/tsl";

import { SPECIMEN_LAYER } from "./constants.ts";
import { attachInstances, createInstanceAttributes } from "./geometry.ts";
import type { InstanceAttributes } from "./geometry.ts";
import { HabitatRender } from "./render.ts";
import type { School } from "./school.ts";

export interface SpecimenWindow {
  readonly key: string;
  readonly aperture: HTMLDivElement;
  readonly tether: SVGPathElement;
  readonly marker: SVGCircleElement;
}

const STATE_ATTRIBUTES = ["fade", "energy", "warm", "emphasis"] as const;

interface BoardBatch {
  readonly meshes: ReadonlyArray<THREE.InstancedMesh>;
  readonly instances: InstanceAttributes;
  readonly morph: Float32Array | undefined;
}

export class SpecimenBatch {
  private readonly board: BoardBatch;
  private readonly geometries = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  private readonly instances: InstanceAttributes;
  private readonly meshes: Array<THREE.InstancedMesh>;
  private readonly matrix = new THREE.Matrix4();
  private readonly morph:
    | { board: Float32Array; data: Float32Array; texture: THREE.DataTexture }
    | undefined;

  constructor(scene: THREE.Scene, board: BoardBatch) {
    this.board = board;
    // Three's morph node reads the instance texture only when mesh.count > 1.
    const count = board.morph === undefined ? 1 : 2;
    this.instances = createInstanceAttributes(count);
    if (board.morph !== undefined) {
      const data = new Float32Array([1, 0, 1, 0]);
      const texture = new THREE.DataTexture(data, 2, count, THREE.RedFormat, THREE.FloatType);
      this.morph = { board: board.morph, data, texture };
    }
    const sentinel = this.matrix.makeScale(0, 0, 0);
    this.meshes = board.meshes.map((part) => {
      const source = part.geometry;
      let geometry = this.geometries.get(source);
      if (geometry === undefined) {
        geometry = attachInstances(new THREE.BufferGeometry(), this.instances);
        geometry.setIndex(source.getIndex());
        for (const [name, attribute] of Object.entries(source.attributes)) {
          if (!(attribute instanceof THREE.InstancedBufferAttribute)) {
            geometry.setAttribute(name, attribute);
          }
        }
        geometry.groups = source.groups;
        geometry.setDrawRange(source.drawRange.start, source.drawRange.count);
        geometry.morphAttributes = source.morphAttributes;
        geometry.morphTargetsRelative = source.morphTargetsRelative;
        this.geometries.set(source, geometry);
      }
      const mesh = new THREE.InstancedMesh(geometry, part.material, count);
      mesh.layers.set(SPECIMEN_LAYER);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = part.renderOrder;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.morphTexture = this.morph?.texture ?? null;
      if (count === 2) mesh.setMatrixAt(1, sentinel);
      scene.add(mesh);
      return mesh;
    });
  }

  render(slot: number, draw: () => void): void {
    for (const name of STATE_ATTRIBUTES) {
      this.instances[name][0] = this.board.instances[name][slot]!;
      for (const geometry of this.geometries.values()) {
        geometry.getAttribute(name).needsUpdate = true;
      }
    }
    const morph = this.morph;
    if (morph !== undefined) {
      morph.data[1] = morph.board[slot * 2 + 1]!;
      morph.texture.needsUpdate = true;
    }
    for (const [part, mesh] of this.meshes.entries()) {
      this.board.meshes[part]!.getMatrixAt(slot, this.matrix);
      mesh.setMatrixAt(0, this.matrix);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.visible = true;
    }
    try {
      draw();
    } finally {
      for (const mesh of this.meshes) mesh.visible = false;
    }
  }

  dispose(): void {
    for (const mesh of this.meshes) {
      mesh.removeFromParent();
      mesh.morphTexture = null;
      mesh.dispose();
    }
    this.morph?.texture.dispose();
    for (const geometry of this.geometries.values()) {
      // Three frees attached vertex buffers on dispose. The board owns these.
      geometry.setIndex(null);
      for (const [name, attribute] of Object.entries(geometry.attributes)) {
        if (!(attribute instanceof THREE.InstancedBufferAttribute)) geometry.deleteAttribute(name);
      }
      geometry.dispose();
    }
  }
}

const placeholder = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
placeholder.minFilter = THREE.LinearFilter;
placeholder.magFilter = THREE.LinearFilter;
placeholder.generateMipmaps = false;
placeholder.needsUpdate = true;

export class SpecimenView {
  readonly destination = uniform(new THREE.Vector4(0, 0, 1, 1));
  readonly crop = uniform(new THREE.Vector4(0, 0, 1, 1));
  readonly camera = new THREE.PerspectiveCamera(40, 1, 0.1, 120);
  private readonly renderer: THREE.Renderer;
  private readonly view: HabitatRender;
  private readonly image = texture(placeholder);
  private readonly viewport = new THREE.Vector4();
  private readonly previousViewport = new THREE.Vector4();
  private readonly quad: THREE.QuadMesh;
  private readonly material: THREE.MeshBasicNodeMaterial;
  private target: THREE.RenderTarget | undefined;
  private width = 0;
  private height = 0;

  constructor(renderer: THREE.Renderer, scene: THREE.Scene) {
    this.renderer = renderer;
    this.view = new HabitatRender(renderer, scene, this.camera);
    this.camera.layers.set(SPECIMEN_LAYER);
    this.material = new THREE.MeshBasicNodeMaterial({
      depthTest: false,
      depthWrite: false,
    });
    this.material.fragmentNode = renderOutput(
      vec4(this.image.sample(uv()).rgb, 1),
      renderer.toneMapping,
      renderer.outputColorSpace,
    );
    this.quad = new THREE.QuadMesh(this.material);
  }

  targetSize(): readonly [number, number] {
    return [this.width, this.height];
  }

  frame(
    main: THREE.PerspectiveCamera,
    fullWidth: number,
    fullHeight: number,
    targetWidth: number,
    targetHeight: number,
  ): void {
    const crop = this.crop.value;
    this.camera.fov = main.fov;
    this.camera.near = main.near;
    this.camera.far = main.far;
    this.camera.aspect = main.aspect;
    this.camera.position.copy(main.position);
    this.camera.quaternion.copy(main.quaternion);
    this.camera.setViewOffset(
      fullWidth,
      fullHeight,
      crop.x * fullWidth,
      crop.y * fullHeight,
      crop.z * fullWidth,
      crop.w * fullHeight,
    );
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld(true);
    this.ensureTarget(targetWidth, targetHeight);
    const destination = this.destination.value;
    const pixelRatio = this.renderer.getPixelRatio();
    this.viewport.set(
      (destination.x * fullWidth) / pixelRatio,
      (destination.y * fullHeight) / pixelRatio,
      (destination.z * fullWidth) / pixelRatio,
      (destination.w * fullHeight) / pixelRatio,
    );
  }

  private ensureTarget(width: number, height: number): void {
    const targetWidth = Math.max(1, Math.round(width));
    const targetHeight = Math.max(1, Math.round(height));
    if (this.target !== undefined && targetWidth === this.width && targetHeight === this.height) {
      return;
    }
    this.releaseTarget();
    const target = new THREE.RenderTarget(targetWidth, targetHeight, {
      type: THREE.HalfFloatType,
      depthBuffer: true,
      samples: this.renderer.samples,
    });
    target.texture.minFilter = THREE.LinearFilter;
    target.texture.magFilter = THREE.LinearFilter;
    target.texture.generateMipmaps = false;
    this.target = target;
    this.width = targetWidth;
    this.height = targetHeight;
    this.image.value = target.texture;
  }

  render(school: School, key: string): void {
    const target = this.target;
    if (target === undefined) return;
    const renderer = this.renderer;
    const previousTarget = renderer.getRenderTarget();
    const autoClear = renderer.autoClear;
    const toneMapping = renderer.toneMapping;
    const outputColorSpace = renderer.outputColorSpace;
    renderer.getViewport(this.previousViewport);
    try {
      if (!school.isolate(key, () => this.view.render(target))) return;
      renderer.autoClear = false;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
      renderer.setViewport(this.viewport);
      this.quad.render(renderer);
    } finally {
      renderer.setRenderTarget(previousTarget);
      renderer.autoClear = autoClear;
      renderer.toneMapping = toneMapping;
      renderer.outputColorSpace = outputColorSpace;
      renderer.setViewport(this.previousViewport);
    }
  }

  async prepare(main: THREE.PerspectiveCamera): Promise<void> {
    await this.renderer.compileAsync(this.quad, this.quad.camera);
    const warm = new THREE.RenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      depthBuffer: true,
      samples: this.renderer.samples,
    });
    this.camera.copy(main);
    this.camera.layers.enable(0);
    try {
      this.view.render(warm);
    } finally {
      this.camera.layers.set(SPECIMEN_LAYER);
      this.view.releaseTarget();
      warm.dispose();
    }
  }

  releaseTarget(): void {
    this.target?.dispose();
    this.view.releaseTarget();
    this.target = undefined;
    this.width = 0;
    this.height = 0;
    this.image.value = placeholder;
  }

  dispose(): void {
    this.releaseTarget();
    this.view.dispose();
    this.material.dispose();
  }
}
