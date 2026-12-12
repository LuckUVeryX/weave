import { Effect, Fiber, Layer, Schema } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { BrowserHost, Html } from "effect/ui/html";

import { App } from "../../src/client/App.ts";
import { sourceControls } from "../../src/client/habitat/SourceControls.ts";
import "../../src/client/styles.css";
import { SessionWatch } from "../../src/client/watch.ts";
import { SessionFeed, type SourceHealth } from "../../src/shared/session.ts";

const SceneProbe = Html.component({
  name: "SceneProbe",
  model: Schema.Boolean,
  message: Schema.Literal("ToggleApp"),
  reads: { watch: SessionWatch },
}).make({
  init: () => true,
  update: ($) => !$.model,
  view: (h, mounted) =>
    h.main.class("probe").children(
      h.button
        .attrs({ type: "button", "data-toggle-app": "" })
        .on("click", "ToggleApp")
        .children(mounted ? "Unmount App" : "Mount App"),
      h.p.attr("data-feed-state", "").children(h.reads.watch._tag),
      h.div.class("stage").children(mounted && App(h, {})),
    ),
});

export function mountSceneProbe(root: HTMLElement): void {
  const scene = BrowserHost.mount(SceneProbe, {}, root, { head: false }).pipe(
    Layer.provide(AtomRegistry.layer),
    Layer.launch,
    Effect.runFork,
  );
  import.meta.hot?.dispose(() => {
    Effect.runFork(Fiber.interrupt(scene));
  });
}

const aggregateKinds = ["connected", "connecting", "unavailable"] satisfies SourceHealth["kind"][];

const SourceControlsProbe = Html.component({
  name: "SourceControlsProbe",
  props: Schema.Struct({ feed: SessionFeed }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) => h.div.children(sourceControls(h, h.props.feed)),
});

export function readSourceAggregates() {
  return Effect.runPromise(
    Effect.gen(function* () {
      const host = yield* Effect.acquireRelease(
        Effect.sync(() => document.body.appendChild(document.createElement("div"))),
        (node) => Effect.sync(() => node.remove()),
      );
      const states = yield* Effect.forEach(aggregateKinds, (kind) =>
        Effect.gen(function* () {
          const feed: SessionFeed = ["alpha", "beta"].map((id) => ({
            id,
            health: { kind },
            sessions: [],
          }));
          yield* BrowserHost.mountEffect(SourceControlsProbe, { feed }, host, { head: false });
          const buttons = host.querySelectorAll("button");
          const button = buttons[0];
          return {
            kind,
            count: buttons.length,
            health: button?.dataset.health,
            color: button === undefined ? undefined : getComputedStyle(button).color,
            mark: button?.querySelector("svg")?.innerHTML,
          };
        }).pipe(Effect.scoped),
      );
      yield* BrowserHost.mountEffect(SourceControlsProbe, { feed: [] }, host, { head: false });
      return { states, empty: host.firstElementChild?.childElementCount === 0 };
    }).pipe(Effect.scoped),
  );
}
