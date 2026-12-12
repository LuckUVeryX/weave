import * as THREE from "three/webgpu";

import type { HabitatModel } from "../../src/client/habitat/model.ts";
import { HabitatScene } from "../../src/client/habitat/scene.ts";
import { counts, fixture, species } from "./benchmark-fixture.ts";

const stage = document.querySelector<HTMLDivElement>("#stage")!;
const aperture = document.querySelector<HTMLDivElement>("#aperture")!;
const status = document.querySelector<HTMLParagraphElement>("#status")!;
const output = document.querySelector<HTMLPreElement>("#results")!;

function publish(state: string, report: object): void {
  output.textContent = JSON.stringify(report, null, 2);
  output.dataset.state = state;
}

function milliseconds(query: URLSearchParams, key: string, fallback: number, minimum: number) {
  const value = Number(query.get(key) ?? fallback);
  if (!Number.isInteger(value) || value < minimum || value > 60_000) {
    throw new Error(`${key} must be an integer between ${minimum} and 60000.`);
  }
  return value;
}

function errorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error) {
    return String(error.message);
  }
  return String(error);
}

async function createScene(canvas: HTMLCanvasElement, model: HabitatModel, run: AbortController) {
  const prototype = THREE.Renderer.prototype;
  const { init: descriptor } = Object.getOwnPropertyDescriptors(prototype);
  const init = descriptor?.value;
  if (init === undefined) throw new Error("Three.js renderer init is not a prototype method.");
  const capture: { renderer?: THREE.Renderer } = {};
  prototype.init = function (this: THREE.Renderer) {
    if (this.domElement === canvas) {
      capture.renderer = this;
      const fail = (error: unknown) => run.abort(new Error(`WebGPU: ${errorMessage(error)}`));
      const onError = this.onError.bind(this);
      const onDeviceLost = this.onDeviceLost.bind(this);
      this.onError = (error) => {
        fail(error);
        onError(error);
      };
      this.onDeviceLost = (info) => {
        fail(info);
        onDeviceLost(info);
      };
    }
    return init.call(this);
  };
  try {
    const scene = await HabitatScene.create(canvas, () => model);
    if (capture.renderer === undefined) {
      await scene.dispose();
      throw new Error("HabitatScene did not initialize a Three.js renderer.");
    }
    return { scene, renderer: capture.renderer };
  } finally {
    Object.defineProperty(prototype, "init", descriptor);
  }
}

function adapterInfo(backend: THREE.Renderer["backend"]) {
  if (!("device" in backend)) return null;
  const { device } = backend;
  if (typeof device !== "object" || device === null || !("adapterInfo" in device)) return null;
  const info = device.adapterInfo;
  if (typeof info !== "object" || info === null) return null;
  return {
    vendor: "vendor" in info ? info.vendor : null,
    architecture: "architecture" in info ? info.architecture : null,
    device: "device" in info ? info.device : null,
    description: "description" in info ? info.description : null,
    isFallbackAdapter: "isFallbackAdapter" in info ? info.isFallbackAdapter : null,
  };
}

function environment(canvas: HTMLCanvasElement) {
  const { top, left, bottom, right } = canvas.getBoundingClientRect();
  return {
    visibility: document.visibilityState,
    canvasInViewport: top >= 0 && left >= 0 && bottom <= innerHeight && right <= innerWidth,
    viewport: { width: innerWidth, height: innerHeight },
    canvasCss: { width: canvas.clientWidth, height: canvas.clientHeight },
    drawingBuffer: { width: canvas.width, height: canvas.height },
    devicePixelRatio,
    reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
  };
}

function showSpecimen(scene: HabitatScene, key: string) {
  const svg = "http://www.w3.org/2000/svg";
  aperture.hidden = false;
  scene.setSelection(key);
  scene.setSpecimenWindow({
    key,
    aperture,
    tether: document.createElementNS(svg, "path"),
    marker: document.createElementNS(svg, "circle"),
  });
}

function inspectionRun(model: HabitatModel, canvas: HTMLCanvasElement) {
  const creature = model.creatures.find(({ species }) => species === "fried-egg");
  if (!creature) throw new Error("The tank has no fried egg specimen.");
  const { left, top, width, height } = canvas.getBoundingClientRect();
  const pickMs: number[] = [];
  return {
    key: creature.key,
    tankRenderCalls: 0,
    missingFrames: 0,
    hits: 0,
    pickMs,
    pick(scene: HabitatScene, elapsedMs: number) {
      const phase = elapsedMs / 1000;
      const x = left + width * (0.5 + 0.3 * Math.sin(phase * 2));
      const y = top + height * (0.5 + 0.3 * Math.sin(phase * 3));
      const start = performance.now();
      const hit = scene.pickAt(x, y);
      pickMs.push(performance.now() - start);
      if (hit !== undefined) this.hits++;
    },
  };
}

interface FrameSample {
  readonly intervalMs: number;
  readonly cpuMs: number;
  readonly renderCalls: number;
  readonly drawCalls: number;
  readonly triangles: number;
}

function sampleFrames({
  scene,
  renderer,
  run,
  warmupMs,
  sampleMs,
  inspection,
}: {
  scene: HabitatScene;
  renderer: THREE.Renderer;
  run: AbortController;
  warmupMs: number;
  sampleMs: number;
  inspection: ReturnType<typeof inspectionRun> | undefined;
}): Promise<Array<FrameSample>> {
  const { signal } = run;
  signal.throwIfAborted();
  const watching = new AbortController();
  const watch = { signal: watching.signal };
  return new Promise<Array<FrameSample>>((resolve, reject) => {
    const fail = (message: string) => run.abort(new Error(message));
    const onVisibility = () => {
      if (document.visibilityState !== "visible") fail("The tab became hidden.");
    };
    const checkBounds = () => {
      const current = environment(renderer.domElement);
      if (!current.canvasInViewport) fail("The canvas is outside the viewport.");
    };
    signal.addEventListener("abort", () => reject(signal.reason), watch);
    document.addEventListener("visibilitychange", onVisibility, watch);
    window.addEventListener("resize", () => fail("The viewport changed during the run."), watch);
    window.addEventListener("scroll", checkBounds, watch);
    const timeout = window.setTimeout(
      () => fail("The scene did not complete the sample in time."),
      warmupMs + sampleMs + 30_000,
    );
    watching.signal.addEventListener("abort", () => window.clearTimeout(timeout));
    onVisibility();
    checkBounds();
    if (signal.aborted) return;

    const frames: Array<FrameSample> = [];
    let firstFrame: number | undefined;
    let sampleStart: number | undefined;
    let previousFrame = 0;
    let nextPick = 0;
    const descriptor = Object.getOwnPropertyDescriptor(renderer, "setAnimationLoop");
    const setAnimationLoop = renderer.setAnimationLoop.bind(renderer);
    renderer.setAnimationLoop = (callback) =>
      setAnimationLoop(
        callback === null
          ? null
          : (time, xrFrame) => {
              try {
                const render = renderer.info.render;
                const before = render.calls;
                if (sampleStart === undefined) {
                  callback(time, xrFrame);
                  if (firstFrame === undefined && inspection) {
                    inspection.tankRenderCalls = render.calls - before;
                    showSpecimen(scene, inspection.key);
                  }
                  firstFrame ??= time;
                  if (time - firstFrame >= warmupMs) {
                    sampleStart = time;
                    previousFrame = time;
                  }
                  return;
                }
                const start = performance.now();
                if (inspection && time >= nextPick) {
                  inspection.pick(scene, time - sampleStart);
                  nextPick = time + 90;
                }
                callback(time, xrFrame);
                const cpuMs = performance.now() - start;
                if (
                  inspection &&
                  (aperture.dataset.visible !== "true" ||
                    render.calls - before <= inspection.tankRenderCalls)
                ) {
                  inspection.missingFrames++;
                }
                frames.push({
                  intervalMs: time - previousFrame,
                  cpuMs,
                  renderCalls: render.calls - before,
                  drawCalls: render.drawCalls,
                  triangles: render.triangles,
                });
                previousFrame = time;
                if (time - sampleStart >= sampleMs) {
                  checkBounds();
                  onVisibility();
                  if (!signal.aborted) resolve(frames);
                }
              } catch (error) {
                run.abort(error);
              }
            },
      );
    try {
      scene.start();
    } finally {
      if (descriptor === undefined) Reflect.deleteProperty(renderer, "setAnimationLoop");
      else Object.defineProperty(renderer, "setAnimationLoop", descriptor);
    }
  }).finally(() => watching.abort());
}

function distribution(values: Array<number>) {
  values.sort((a, b) => a - b);
  const percentile = (fraction: number) => values[Math.ceil(values.length * fraction) - 1];
  return {
    min: values[0],
    mean: values.reduce((sum, value) => sum + value, 0) / values.length,
    p50: percentile(0.5),
    p95: percentile(0.95),
    p99: percentile(0.99),
    max: values.at(-1),
  };
}

function addCanvas(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  stage.prepend(canvas);
  return canvas;
}

async function measure(count: number, warmupMs: number, sampleMs: number, inspect: boolean) {
  const model = fixture(count);
  const run = new AbortController();
  const canvas = addCanvas();
  try {
    const { scene, renderer } = await createScene(canvas, model, run);
    try {
      const start = environment(canvas);
      const inspection = inspect ? inspectionRun(model, canvas) : undefined;
      const frames = await sampleFrames({ scene, renderer, run, warmupMs, sampleMs, inspection });
      const end = environment(canvas);
      if (JSON.stringify(start) !== JSON.stringify(end)) {
        throw new Error("The rendering environment changed during the run.");
      }
      const stats = scene.stats();
      const activeBodies = stats.school.buckets.reduce((sum, size) => sum + size, 0);
      const submittedSlots = stats.school.renderCounts.reduce((sum, size) => sum + size, 0);
      const noWorkFrames = frames.filter(
        ({ renderCalls, drawCalls, triangles }) =>
          renderCalls <= 0 || drawCalls <= 0 || triangles <= 0,
      ).length;
      const elapsedMs = frames.reduce((sum, frame) => sum + frame.intervalMs, 0);
      const backend = renderer.backend instanceof THREE.WebGPUBackend ? "webgpu" : "unknown";
      const errors = [];
      if (backend !== "webgpu") errors.push(`Unexpected backend: ${backend}`);
      if (stats.school.present !== count || activeBodies !== count) {
        errors.push(
          `Expected ${count} bodies, got ${stats.school.present} present and ${activeBodies} active.`,
        );
      }
      if (noWorkFrames > 0) errors.push(`${noWorkFrames} measured frames lacked render work.`);
      if (inspection?.missingFrames) {
        errors.push(
          `${inspection.missingFrames} frames lacked a visible aperture or extra render calls.`,
        );
      }
      return {
        count,
        inspection: inspection && {
          key: inspection.key,
          tankRenderCalls: inspection.tankRenderCalls,
          missingFrames: inspection.missingFrames,
          picks: inspection.pickMs.length,
          hits: inspection.hits,
          pickMs: distribution(inspection.pickMs),
        },
        error: errors.join(" ") || null,
        species: Object.fromEntries(
          species.map((name) => [
            name,
            model.creatures.filter((creature) => creature.species === name).length,
          ]),
        ),
        densityScale: model.densityScale,
        backend,
        adapterInfo: adapterInfo(renderer.backend),
        samples: renderer.samples,
        environment: start,
        frames: frames.length,
        noWorkFrames,
        elapsedMs,
        fps: (frames.length * 1000) / elapsedMs,
        intervalMs: distribution(frames.map((frame) => frame.intervalMs)),
        cpuMs: distribution(frames.map((frame) => frame.cpuMs)),
        renderCalls: distribution(frames.map((frame) => frame.renderCalls)),
        drawCalls: distribution(frames.map((frame) => frame.drawCalls)),
        triangles: distribution(frames.map((frame) => frame.triangles)),
        activeBodies,
        submittedSlots,
        school: stats.school,
        cycle: stats.cycle,
        memory: stats.memory,
      };
    } finally {
      await scene.dispose();
    }
  } finally {
    aperture.hidden = true;
    canvas.remove();
  }
}

async function main() {
  const query = new URLSearchParams(location.search);
  document.body.classList.toggle("fullscreen", query.get("fullscreen") === "1");
  const inspection = query.get("inspect");
  if (inspection !== null) {
    const name = species.find((name) => name === inspection);
    if (name === undefined) throw new Error(`inspect must be one of: ${species.join(", ")}.`);
    const model = fixture(name);
    const creature = model.creatures[0];
    if (creature === undefined) throw new Error("The inspection fixture has no creature.");
    const canvas = addCanvas();
    const run = new AbortController();
    run.signal.addEventListener("abort", () => {
      status.textContent = errorMessage(run.signal.reason);
      publish("error", { error: status.textContent });
    });
    const { scene } = await createScene(canvas, model, run);
    run.signal.throwIfAborted();
    showSpecimen(scene, creature.key);
    scene.start();
    window.addEventListener("pagehide", () => void scene.dispose(), { once: true });
    status.textContent = `Inspecting ${name}.`;
    publish("inspect", { species: name, key: creature.key });
    return;
  }

  const scenario = query.get("case") ?? "tank";
  if (scenario !== "tank" && scenario !== "inspect")
    throw new Error("case must be tank or inspect.");
  const requested = query.get("count");
  const count = Number(requested);
  if (requested !== null && !counts.includes(count)) {
    throw new Error(`count must be one of: ${counts.join(", ")}.`);
  }
  const cases = requested === null ? counts : [count];
  const warmupMs = milliseconds(query, "warmupMs", 3000, 0);
  const sampleMs = milliseconds(query, "sampleMs", 5000, 100);
  const results = new Array<
    Awaited<ReturnType<typeof measure>> | { count: number; error: string }
  >();
  const report = { userAgent: navigator.userAgent, warmupMs, sampleMs, results };
  for (const size of cases) {
    status.textContent = `Measuring ${size} creatures. Keep this tab and canvas visible.`;
    const result = await measure(size, warmupMs, sampleMs, scenario === "inspect").catch(
      (error: unknown) => ({
        count: size,
        error: errorMessage(error),
      }),
    );
    results.push(result);
    publish("running", report);
  }
  const errors = results.filter((result) => result.error !== null).length;
  status.textContent = errors === 0 ? "Benchmark complete." : `${errors} benchmark run(s) failed.`;
  publish(errors === 0 ? "complete" : "error", report);
}

void main().catch((error: unknown) => {
  status.textContent = errorMessage(error);
  publish("error", { error: status.textContent });
});
