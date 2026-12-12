import { Effect, Queue, Schema, Stream } from "effect";
import { Mount } from "effect/ui";
import { SessionFeed } from "../../shared/session.ts";
import { projectFeed } from "./model.ts";
import { HabitatScene } from "./scene.ts";

declare global {
  interface Window {
    __weaveHabitat?: HabitatScene;
  }
}

const DEBUG_REFRESH_MS = 500;
const POINTER_PICK_INTERVAL_MS = 90;
const CAPTION_MARGIN_PX = 8;
const CAPTION_OFFSET_PX = 18;

type SceneEvent =
  | { readonly kind: "hover" | "toggle"; readonly key: string | undefined }
  | { readonly kind: "unavailable" };

const positionCaption = (
  card: HTMLElement,
  point: { readonly x: number; readonly y: number } | undefined,
): void => {
  if (point === undefined) {
    card.style.visibility = "hidden";
    return;
  }

  const pad = CAPTION_MARGIN_PX;
  const width = card.offsetWidth;
  const height = card.offsetHeight;
  let left = point.x + CAPTION_OFFSET_PX;
  let top = point.y - height * 0.5;
  if (left + width > window.innerWidth - pad) left = point.x - width - CAPTION_OFFSET_PX;
  left = Math.min(Math.max(pad, left), Math.max(pad, window.innerWidth - width - pad));
  top = Math.min(Math.max(pad, top), Math.max(pad, window.innerHeight - height - pad));
  card.style.transform = `translate3d(${left}px, ${top}px, 0)`;
  card.style.visibility = "visible";
};

const paintDebug = (node: HTMLElement, scene: HabitatScene): void => {
  const sample = scene.cycleStats();
  const fps = sample.seconds === 0 ? "FPS --" : `FPS ${Math.round(sample.fps)}`;
  const text =
    node.dataset.debug !== "sps"
      ? fps
      : sample.seconds === 0
        ? "SPS -- · FPS --"
        : `SPS ${Math.round(sample.sps)} · ${fps} · ${sample.frameMilliseconds.toFixed(1)} ms`;
  if (node.textContent !== text) node.textContent = text;
};

export const HabitatMount = Mount.makeStream(
  "HabitatScene",
  {
    args: {
      feed: SessionFeed,
      ready: Schema.Boolean,
      openedKey: Schema.UndefinedOr(Schema.String),
      previewKey: Schema.UndefinedOr(Schema.String),
    },
  },
  (root: HTMLDivElement, initial, changes) =>
    Stream.callback<SceneEvent>(
      Effect.fnUntraced(function* (events) {
        const canvas = root.querySelector("canvas");
        const caption = root.querySelector(".habitat-caption");
        const debug = root.querySelector(".habitat-debug");
        if (
          !(canvas instanceof HTMLCanvasElement) ||
          !(caption instanceof HTMLElement) ||
          !(debug instanceof HTMLElement)
        ) {
          return yield* Effect.die("Habitat mount requires a canvas, caption and debug readout");
        }

        let scene: HabitatScene | undefined;
        let lastPickAt = 0;
        const hover = (key: string | undefined) =>
          Queue.offerUnsafe(events, { kind: "hover", key });

        const { signal } = yield* Effect.acquireRelease(
          Effect.sync(() => new AbortController()),
          (controller) =>
            Effect.promise(async () => {
              controller.abort();
              const current = scene;
              scene = undefined;
              if (current === undefined) return;
              if (import.meta.env.DEV && window.__weaveHabitat === current) {
                delete window.__weaveHabitat;
              }
              current.setAnchorListener(undefined, () => {});
              await current.dispose();
            }),
        );
        canvas.addEventListener(
          "pointermove",
          (event) => {
            if (event.pointerType !== "mouse") return;
            const now = performance.now();
            if (now - lastPickAt < POINTER_PICK_INTERVAL_MS) return;
            lastPickAt = now;
            hover(scene?.pickAt(event.clientX, event.clientY));
          },
          { signal },
        );
        canvas.addEventListener("pointerleave", () => hover(undefined), { signal });
        canvas.addEventListener(
          "click",
          (event) => {
            Queue.offerUnsafe(events, {
              kind: "toggle",
              key: scene?.pickAt(event.clientX, event.clientY),
            });
          },
          { signal },
        );

        let latest = initial;
        let model = projectFeed(initial.feed);
        let openedKey: string | undefined;
        let previewKey: string | undefined;
        const updateSelection = (current: HabitatScene): void => {
          if (openedKey !== latest.openedKey) {
            openedKey = latest.openedKey;
            current.setSelection(openedKey);
            const aperture = root.querySelector(".specimen-window");
            const tether = root.querySelector(".specimen-tether path");
            const marker = root.querySelector(".specimen-tether circle");
            current.setSpecimenWindow(
              openedKey !== undefined &&
                aperture instanceof HTMLDivElement &&
                tether instanceof SVGPathElement &&
                marker instanceof SVGCircleElement
                ? { key: openedKey, aperture, tether, marker }
                : undefined,
            );
          }
          if (previewKey !== latest.previewKey) {
            previewKey = latest.previewKey;
            positionCaption(caption, undefined);
            current.setAnchorListener(previewKey, (point) => positionCaption(caption, point));
          }
        };

        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            if (next.feed !== latest.feed) {
              model = projectFeed(next.feed);
              scene?.setModel(model);
            }
            latest = next;
            if (scene !== undefined) updateSelection(scene);
          }),
        ).pipe(Effect.forkScoped);
        yield* changes.pipe(
          Stream.filter((args) => args.ready),
          Stream.take(1),
          Stream.runDrain,
        );

        const acquired = yield* Effect.tryPromise(async () => {
          const current = await HabitatScene.create(canvas, () => model);
          if (signal.aborted) {
            await current.dispose();
            return undefined;
          }
          scene = current;
          return current;
        }).pipe(Effect.result);
        if (acquired._tag === "Failure") {
          yield* Queue.offer(events, { kind: "unavailable" });
          return;
        }

        const current = acquired.success;
        if (current === undefined) return;
        current.setModel(model);
        updateSelection(current);
        current.start();
        if (import.meta.env.DEV) window.__weaveHabitat = current;

        paintDebug(debug, current);
        yield* Effect.acquireRelease(
          Effect.sync(() => window.setInterval(() => paintDebug(debug, current), DEBUG_REFRESH_MS)),
          (timer) => Effect.sync(() => window.clearInterval(timer)),
        );
      }),
    ),
);
