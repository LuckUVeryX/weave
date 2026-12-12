import { Effect } from "effect";
import * as THREE from "three/webgpu";

import { createCloverTexture } from "./clover.ts";
import { createSpottedTexture } from "./species/index.ts";
import { TANK } from "./constants.ts";
import { CycleMeter } from "./cycle.ts";
import type { CycleStats } from "./cycle.ts";
import { Kreisel } from "./kreisel.ts";
import type { HabitatModel } from "./model.ts";
import { HabitatRender } from "./render.ts";
import { School } from "./school.ts";
import type { SchoolStats } from "./school.ts";
import { SpecimenView, type SpecimenWindow } from "./specimen.ts";
import { Water } from "./water.ts";

const FIXED_STEP = 1 / 60;
const MAX_FRAME_SECONDS = 0.1;
const MAX_ACCUMULATED_SECONDS = 0.25;
const MAX_STEPS_PER_FRAME = 8;
const MAX_PIXEL_RATIO = 1.5;
const SPECIMEN_FRAME_SCALE = 1.5;
const CAMERA = {
  fieldOfViewDegrees: 40,
  near: 0.1,
  far: 120,
  viewportFraction: 0.96,
};

export interface HabitatStats {
  readonly backend: "webgpu";
  /** Cumulative renderer.render calls since mount. */
  readonly calls: number;
  /** Draw calls in the last completed frame. */
  readonly drawCalls: number;
  readonly triangles: number;
  readonly school: SchoolStats;
  readonly cycle: CycleStats;
  readonly memory: THREE.Renderer["info"]["memory"];
}

export class HabitatScene {
  private readonly renderer: THREE.Renderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(
    CAMERA.fieldOfViewDegrees,
    1,
    CAMERA.near,
    CAMERA.far,
  );
  private readonly kreisel = new Kreisel(this.scene);
  private readonly water = new Water(this.kreisel);
  private readonly school: School;
  private readonly view: HabitatRender;
  private readonly cycle = new CycleMeter();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly canvas: HTMLCanvasElement;
  private readonly observer = new ResizeObserver(() => this.resize());
  private accumulator = 0;
  private last = 0;
  private anchor: ((point: { x: number; y: number } | undefined) => void) | undefined;
  private anchorKey: string | undefined;
  private stopped = true;
  private readonly projected = new THREE.Vector3();
  private specimenWindow: SpecimenWindow | undefined;
  private readonly specimenView: SpecimenView;
  private aperture = new DOMRect();
  private canvasBounds = new DOMRect();
  private apertureObserver: ResizeObserver | undefined;
  private readonly onResize = (): void => this.resize();

  private constructor(renderer: THREE.Renderer, model: HabitatModel) {
    this.renderer = renderer;
    this.canvas = renderer.domElement;
    this.school = new School({
      scene: this.scene,
      water: this.water,
      count: model.creatures.length,
      reduced: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      clover: createCloverTexture(),
      spotted: createSpottedTexture(),
    });

    this.view = new HabitatRender(renderer, this.scene, this.camera);
    this.specimenView = new SpecimenView(renderer, this.scene);
  }

  static createRenderer(canvas: HTMLCanvasElement): THREE.Renderer {
    const parameters: THREE.RendererParameters & { canvas: HTMLCanvasElement } = {
      canvas,
      antialias: true,
      alpha: true,
      getFallback: null,
    };
    const renderer = new THREE.Renderer(new THREE.WebGPUBackend(parameters), parameters);
    renderer.library = new THREE.StandardNodeLibrary();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = THREE.NeutralToneMapping;
    return renderer;
  }

  static acquire(renderer: THREE.Renderer, model: HabitatModel) {
    return Effect.acquireRelease(
      Effect.tryPromise(async (signal) => {
        const scene = await HabitatScene.create(renderer, model);
        // WebGPU initialization can finish after the scope closes.
        if (signal.aborted) await scene.dispose();
        return scene;
      }),
      (scene) => Effect.promise(() => scene.dispose()),
      { interruptible: true },
    );
  }

  static async create(renderer: THREE.Renderer, model: HabitatModel): Promise<HabitatScene> {
    await renderer.init();
    const habitat = new HabitatScene(renderer, model);
    try {
      habitat.resize();
      habitat.setModel(model);
      habitat.school.syncInstances();
      await habitat.specimenView.prepare(habitat.camera);
      habitat.view.render();
    } catch (error) {
      await habitat.dispose();
      throw error;
    }
    habitat.observer.observe(habitat.canvas);
    window.addEventListener("resize", habitat.onResize);
    return habitat;
  }

  setModel(model: HabitatModel): void {
    this.school.applyModel(model);
  }

  setSelection(key: string | undefined): void {
    this.school.setSelection(key);
  }

  setSpecimenWindow(binding: SpecimenWindow | undefined): void {
    this.apertureObserver?.disconnect();
    this.specimenWindow = binding;
    if (binding === undefined) {
      this.specimenView.releaseTarget();
      return;
    }
    this.apertureObserver = new ResizeObserver(() => this.measureAperture());
    this.apertureObserver.observe(binding.aperture);
    this.measureAperture();
  }

  private measureAperture(): void {
    const aperture = this.specimenWindow?.aperture;
    if (aperture !== undefined) this.aperture = aperture.getBoundingClientRect();
  }

  setAnchorListener(
    key: string | undefined,
    listener: (point: { x: number; y: number } | undefined) => void,
  ): void {
    this.anchorKey = key;
    this.anchor = listener;
  }

  pickAt(clientX: number, clientY: number): string | undefined {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return undefined;
    this.pointer.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointer, this.camera);
    return this.school.pick(this.raycaster);
  }

  bodies() {
    return this.school.snapshotBodies();
  }

  cycleStats(): CycleStats {
    return this.cycle.stats();
  }

  stats(): HabitatStats {
    return {
      backend: "webgpu",
      calls: this.renderer.info.render.calls,
      drawCalls: this.renderer.info.render.drawCalls,
      triangles: this.renderer.info.render.triangles,
      school: this.school.stats(),
      cycle: this.cycle.stats(),
      memory: { ...this.renderer.info.memory },
    };
  }

  private resize(): void {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (width === 0 || height === 0) return;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
    this.renderer.setSize(width, height, false);
    this.canvasBounds = this.canvas.getBoundingClientRect();
    this.camera.aspect = width / height;
    this.fitCamera();
    this.measureAperture();
  }

  private fitCamera(): void {
    const aspect = this.camera.aspect;
    const tan = Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5));
    const fraction = CAMERA.viewportFraction;
    const outer = TANK.aperture;
    this.camera.position.z = TANK.halfDepth + outer / (fraction * tan * Math.min(1, aspect));
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld(true);
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.last = performance.now();
    void this.renderer.setAnimationLoop((time) => this.frame(time));
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    void this.renderer.setAnimationLoop(null);
  }

  frame(now: number): void {
    const dt = Math.min(MAX_FRAME_SECONDS, (now - this.last) / 1000);
    this.last = now;

    this.accumulator = Math.min(this.accumulator + dt, MAX_ACCUMULATED_SECONDS);
    let steps = 0;
    while (this.accumulator >= FIXED_STEP && steps < MAX_STEPS_PER_FRAME) {
      this.kreisel.advance(FIXED_STEP);
      this.water.advance(FIXED_STEP);
      this.school.advance(FIXED_STEP);
      this.accumulator -= FIXED_STEP;
      steps += 1;
    }
    this.school.syncInstances();
    this.cycle.record(now, steps);
    this.renderer.info.reset();
    this.view.render();
    const specimenKey = this.updateSpecimen();
    if (specimenKey !== undefined) this.specimenView.render(this.school, specimenKey);
    this.publishAnchor();
  }

  private updateSpecimen(): string | undefined {
    const binding = this.specimenWindow;
    const view = this.specimenView;
    if (binding === undefined) return undefined;
    const body = this.school.specimenOf(binding.key);
    const rect = this.canvasBounds;
    const aperture = this.aperture;
    let visible = false;
    if (
      body !== undefined &&
      rect.width > 0 &&
      rect.height > 0 &&
      aperture.width > 0 &&
      aperture.height > 0
    ) {
      const point = this.projected.copy(body.position).project(this.camera);
      visible = point.z >= -1 && point.z <= 1 && Math.abs(point.x) <= 1 && Math.abs(point.y) <= 1;
      if (visible) {
        const x = point.x * 0.5 + 0.5;
        const y = 0.5 - point.y * 0.5;
        const depth = -this.projected
          .copy(body.position)
          .applyMatrix4(this.camera.matrixWorldInverse).z;
        const frameSize =
          (body.size * SPECIMEN_FRAME_SCALE) /
          (2 * depth * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)));
        const cropHeight = frameSize * Math.max(1, aperture.height / aperture.width);
        const cropWidth = (cropHeight * aperture.width) / aperture.height / this.camera.aspect;
        view.destination.value.set(
          (aperture.left - rect.left) / rect.width,
          (aperture.top - rect.top) / rect.height,
          aperture.width / rect.width,
          aperture.height / rect.height,
        );
        view.crop.value.set(x - cropWidth / 2, y - cropHeight / 2, cropWidth, cropHeight);
        const pixelRatio = this.renderer.getPixelRatio();
        view.frame(
          this.camera,
          rect.width * pixelRatio,
          rect.height * pixelRatio,
          aperture.width * pixelRatio,
          aperture.height * pixelRatio,
        );
        const anchorX = x * rect.width + rect.left;
        const anchorY = y * rect.height + rect.top;
        const endX = Math.min(Math.max(anchorX, aperture.left), aperture.right);
        const endY = Math.min(Math.max(anchorY, aperture.top), aperture.bottom);
        binding.tether.setAttribute("d", `M${anchorX} ${anchorY}L${endX} ${endY}`);
        binding.marker.setAttribute("cx", String(anchorX));
        binding.marker.setAttribute("cy", String(anchorY));
      }
    }
    binding.aperture.dataset.visible = String(visible);
    binding.tether.style.visibility = visible ? "visible" : "hidden";
    binding.marker.style.visibility = visible ? "visible" : "hidden";
    return visible ? binding.key : undefined;
  }

  private publishAnchor(): void {
    const key = this.anchorKey;
    const listener = this.anchor;
    if (key === undefined || listener === undefined) return;
    const body = this.school.specimenOf(key);
    if (body === undefined) {
      listener(undefined);
      return;
    }
    const projected = this.projected.copy(body.position).project(this.camera);
    if (
      projected.z < -1 ||
      projected.z > 1 ||
      Math.abs(projected.x) > 1 ||
      Math.abs(projected.y) > 1
    ) {
      listener(undefined);
      return;
    }
    const rect = this.canvasBounds;
    listener({
      x: (projected.x * 0.5 + 0.5) * rect.width + rect.left,
      y: (0.5 - projected.y * 0.5) * rect.height + rect.top,
    });
  }

  async dispose(): Promise<void> {
    this.stop();
    this.observer.disconnect();
    window.removeEventListener("resize", this.onResize);
    this.setSpecimenWindow(undefined);
    this.specimenView.dispose();
    this.school.dispose();
    this.kreisel.dispose();
    this.view.dispose();
    await this.renderer.dispose();
  }
}
