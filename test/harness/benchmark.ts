import { Cause, Deferred, Effect, Schema, Stream } from "effect";
import * as THREE from "three/webgpu";

import { species, type HabitatModel } from "../../src/client/habitat/model.ts";
import { HabitatScene } from "../../src/client/habitat/scene.ts";
import { counts, fixture } from "./benchmark-fixture.ts";

const stage = document.querySelector<HTMLDivElement>("#stage")!;
const aperture = document.querySelector<HTMLDivElement>("#aperture")!;
const status = document.querySelector<HTMLParagraphElement>("#status")!;
const output = document.querySelector<HTMLPreElement>("#results")!;

class BenchmarkError extends Schema.TaggedError<
  BenchmarkError,
  { readonly brand: unique symbol }
>()("BenchmarkError", {
  message: Schema.String,
}) {}

const failure = (message: string) => Effect.fail(new BenchmarkError({ message }));

function publish(state: string, report: object): void {
  output.textContent = JSON.stringify(report, null, 2);
  output.dataset.state = state;
}

function milliseconds(query: URLSearchParams, key: string, fallback: number, minimum: number) {
  const value = Number(query.get(key) ?? fallback);
  if (!Number.isInteger(value) || value < minimum || value > 60_000) {
    return failure(`${key} must be an integer between ${minimum} and 60000.`);
  }
  return Effect.succeed(value);
}

function errorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error) {
    return String(error.message);
  }
  return String(error);
}

const createScene = Effect.fn("Benchmark.createScene")(function* (model: HabitatModel) {
  const canvas = yield* Effect.acquireRelease(Effect.sync(addCanvas), (canvas) =>
    Effect.sync(() => {
      aperture.hidden = true;
      canvas.remove();
    }),
  );
  const result = yield* Deferred.make<Array<FrameSample>, BenchmarkError>();
  const fail = (message: string) => Deferred.doneUnsafe(result, failure(message));
  const renderer = HabitatScene.createRenderer(canvas);

  const onError = renderer.onError.bind(renderer);
  const onDeviceLost = renderer.onDeviceLost.bind(renderer);
  renderer.onError = (error) => {
    fail(`WebGPU: ${errorMessage(error)}`);
    onError(error);
  };
  renderer.onDeviceLost = (info) => {
    fail(`WebGPU: ${errorMessage(info)}`);
    onDeviceLost(info);
  };
  const scene = yield* HabitatScene.acquire(renderer, model);
  return { canvas, scene, renderer, result, fail };
});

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

const sampleFrames = Effect.fn("Benchmark.sampleFrames")(function* (
  { scene, renderer, result, fail }: Effect.Success<ReturnType<typeof createScene>>,
  warmupMs: number,
  sampleMs: number,
  inspection: ReturnType<typeof inspectionRun> | undefined,
) {
  const watch = { signal: yield* Effect.abortSignal };
  const onVisibility = () => {
    if (document.visibilityState !== "visible") fail("The tab became hidden.");
  };
  const checkBounds = () => {
    const current = environment(renderer.domElement);
    if (!current.canvasInViewport) fail("The canvas is outside the viewport.");
  };
  document.addEventListener("visibilitychange", onVisibility, watch);
  window.addEventListener("resize", () => fail("The viewport changed during the run."), watch);
  window.addEventListener("scroll", checkBounds, watch);
  onVisibility();
  checkBounds();
  if (yield* Deferred.isDone(result)) return yield* Deferred.await(result);

  const frames: Array<FrameSample> = [];
  let firstFrame: number | undefined;
  let sampleStart: number | undefined;
  let previousFrame = 0;
  let nextPick = 0;
  yield* Effect.tryPromise(() =>
    renderer.setAnimationLoop((time) => {
      try {
        const render = renderer.info.render;
        const before = render.calls;
        if (sampleStart === undefined) {
          scene.frame(time);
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
        scene.frame(time);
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
          Deferred.doneUnsafe(result, Effect.succeed(frames));
        }
      } catch (error) {
        fail(errorMessage(error));
      }
    }),
  );
  return yield* Deferred.await(result).pipe(
    Effect.timeout(warmupMs + sampleMs + 30_000),
    Effect.ensuring(Effect.promise(() => renderer.setAnimationLoop(null))),
  );
});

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

const measure = Effect.fn("Benchmark.measure")(function* (
  count: number,
  warmupMs: number,
  sampleMs: number,
  inspect: boolean,
) {
  const model = fixture(count);
  const run = yield* createScene(model);
  const { canvas, scene, renderer } = run;
  const start = environment(canvas);
  const inspection = inspect ? inspectionRun(model, canvas) : undefined;
  const frames = yield* sampleFrames(run, warmupMs, sampleMs, inspection);
  const end = environment(canvas);
  if (JSON.stringify(start) !== JSON.stringify(end)) {
    return yield* failure("The rendering environment changed during the run.");
  }
  const stats = scene.stats();
  const activeBodies = stats.school.buckets.reduce((sum, size) => sum + size, 0);
  const submittedSlots = stats.school.renderCounts.reduce((sum, size) => sum + size, 0);
  const noWorkFrames = frames.filter(
    ({ renderCalls, drawCalls, triangles }) => renderCalls <= 0 || drawCalls <= 0 || triangles <= 0,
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
}, Effect.scoped);

const main = Effect.gen(function* () {
  const query = new URLSearchParams(location.search);
  document.body.classList.toggle("fullscreen", query.get("fullscreen") === "1");
  const inspection = query.get("inspect");
  if (inspection !== null) {
    const name = species.find((name) => name === inspection);
    if (name === undefined) return yield* failure(`inspect must be one of: ${species.join(", ")}.`);
    const model = fixture(name);
    const creature = model.creatures[0];
    if (creature === undefined) return yield* failure("The inspection fixture has no creature.");
    const { scene, result } = yield* createScene(model);
    showSpecimen(scene, creature.key);
    scene.start();
    status.textContent = `Inspecting ${name}.`;
    publish("inspect", { species: name, key: creature.key });
    yield* Effect.raceFirst(
      Stream.runHead(Stream.fromEventListener(window, "pagehide")),
      Deferred.await(result),
    );
    return;
  }

  const scenario = query.get("case") ?? "tank";
  if (scenario !== "tank" && scenario !== "inspect")
    return yield* failure("case must be tank or inspect.");
  const requested = query.get("count");
  const count = Number(requested);
  if (requested !== null && !counts.includes(count)) {
    return yield* failure(`count must be one of: ${counts.join(", ")}.`);
  }
  const cases = requested === null ? counts : [count];
  const warmupMs = yield* milliseconds(query, "warmupMs", 3000, 0);
  const sampleMs = yield* milliseconds(query, "sampleMs", 5000, 100);
  const results = new Array<
    Effect.Success<ReturnType<typeof measure>> | { count: number; error: string }
  >();
  const report = { userAgent: navigator.userAgent, warmupMs, sampleMs, results };
  for (const size of cases) {
    status.textContent = `Measuring ${size} creatures. Keep this tab and canvas visible.`;
    const result = yield* measure(size, warmupMs, sampleMs, scenario === "inspect").pipe(
      Effect.catchCause((cause) => Effect.succeed({ count: size, error: Cause.pretty(cause) })),
    );
    results.push(result);
    publish("running", report);
  }
  const errors = results.filter((result) => result.error !== null).length;
  status.textContent = errors === 0 ? "Benchmark complete." : `${errors} benchmark run(s) failed.`;
  publish(errors === 0 ? "complete" : "error", report);
});

void Effect.runPromise(Effect.scoped(main)).catch((error: unknown) => {
  status.textContent = errorMessage(error);
  publish("error", { error: status.textContent });
});
