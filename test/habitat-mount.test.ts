import { Effect, Fiber } from "effect";
import { Mount } from "effect/ui";
import { afterEach, expect, test, vi } from "vitest";
import { HabitatMount } from "../src/client/habitat/habitat-mount.ts";
import { HabitatScene } from "../src/client/habitat/scene.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("unmount finishes before scene creation and disposes the late scene once", async () => {
  class Canvas extends EventTarget {}
  class Element {
    querySelector(selector: string) {
      return selector === "canvas" ? new Canvas() : new Element();
    }
  }
  vi.stubGlobal("HTMLCanvasElement", Canvas);
  vi.stubGlobal("HTMLElement", Element);
  vi.stubGlobal("HTMLDivElement", Element);
  vi.stubGlobal("window", {});

  const root: unknown = new Element();
  if (!(root instanceof HTMLDivElement)) throw new Error("Expected a mount element");

  const scene: unknown = Object.create(HabitatScene.prototype);
  if (!(scene instanceof HabitatScene)) throw new Error("Expected a habitat scene");
  const start = vi.spyOn(scene, "start").mockImplementation(() => {});
  const dispose = vi.spyOn(scene, "dispose").mockResolvedValue(undefined);
  const creating = Promise.withResolvers<void>();
  const created = Promise.withResolvers<HabitatScene>();
  vi.spyOn(HabitatScene, "create").mockImplementation(() => {
    creating.resolve();
    return created.promise;
  });

  const fiber = Effect.runFork(
    Mount.run(HabitatMount, {
      node: root,
      args: { feed: [], ready: true, openedKey: undefined, previewKey: undefined },
      send: () => Effect.void,
    }).pipe(Effect.scoped),
  );
  await creating.promise;

  let ended = false;
  const unmounted = Effect.runPromise(Fiber.interrupt(fiber)).then(() => {
    ended = true;
  });
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(ended).toBe(true);
    expect(dispose).not.toHaveBeenCalled();
  } finally {
    created.resolve(scene);
    await unmounted;
  }

  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(start).not.toHaveBeenCalled();
  expect(dispose).toHaveBeenCalledTimes(1);
});
