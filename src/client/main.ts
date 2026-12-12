import { Effect, Fiber, Layer } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { BrowserHost } from "effect/ui/html";
import { App } from "./App.ts";
import "./styles.css";

const root = document.getElementById("root");
if (root === null) throw new Error("Missing #root element.");

const debug = new URLSearchParams(window.location.search).get("debug");
const app = BrowserHost.mount(App, { detailedDebug: debug === "1" || debug === "sps" }, root).pipe(
  Layer.provide(AtomRegistry.layer),
  Layer.launch,
  Effect.runFork,
);

import.meta.hot?.dispose(() => {
  Effect.runFork(Fiber.interrupt(app));
});
