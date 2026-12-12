import { Effect } from "effect";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { SessionFeed } from "../../shared/session.ts";
import { sourceHealth } from "./connection.ts";

const statusNames = {
  connecting: "Connecting",
  connected: "Connected",
  reconnecting: "Reconnecting",
  unavailable: "Unavailable",
};

const SourcePopover = Mount.make("SourcePopover", {}, (root: HTMLDivElement) =>
  Effect.gen(function* () {
    const button = root.querySelector("button");
    const details = root.querySelector(".source-details");
    if (!(button instanceof HTMLButtonElement) || !(details instanceof HTMLDivElement)) {
      return yield* Effect.die("Source controls require a trigger and a popover");
    }
    const { signal } = yield* Effect.acquireRelease(
      Effect.sync(() => new AbortController()),
      (controller) =>
        Effect.sync(() => {
          controller.abort();
          details.hidePopover();
        }),
    );
    let pinned = false;
    root.addEventListener(
      "pointerleave",
      (event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && root.contains(next)) return;
        if (!pinned && !button.matches(":focus-visible")) details.hidePopover();
      },
      { signal },
    );
    button.addEventListener(
      "pointerenter",
      (event) => {
        if (event.pointerType === "mouse") details.showPopover();
      },
      { signal },
    );
    button.addEventListener("focus", () => details.showPopover(), { signal });
    button.addEventListener(
      "blur",
      () => {
        if (!pinned) details.hidePopover();
      },
      { signal },
    );
    button.addEventListener(
      "click",
      (event) => {
        event.preventDefault();
        if (pinned) {
          details.hidePopover();
        } else {
          pinned = true;
          details.showPopover();
        }
      },
      { signal },
    );
    details.addEventListener(
      "beforetoggle",
      (event) => {
        if (!(event instanceof ToggleEvent)) return;
        const visible = event.newState === "open";
        button.setAttribute("aria-expanded", String(visible));
        if (!visible) pinned = false;
      },
      { signal },
    );
    return yield* Effect.never;
  }).pipe(Effect.scoped),
);

export function sourceControls<Message>(h: Html.H<Message>, feed: SessionFeed) {
  if (feed.length === 0) return null;
  const id = h.id("source-details");
  const health = sourceHealth(feed);
  const icon = h.svg.attrs({
    "aria-hidden": "true",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.6",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  });
  return h.div
    .key("source-controls")
    .class("source-controls")
    .onMount(SourcePopover().pipe(Mount.map(() => Component.noop)))
    .children(
      h.button
        .class("source-control")
        .attrs({
          type: "button",
          "data-health": health,
          "aria-label": `Servers: ${statusNames[health]}`,
          "aria-expanded": "false",
          "aria-controls": id,
          popovertarget: id,
        })
        .children(
          icon
            .attr("viewBox", "0 0 24 24")
            .children(
              h.rect.attrs({ x: "3", y: "4", width: "18", height: "6", rx: "1.5" }),
              h.path.attr("d", "M12 14H4.5A1.5 1.5 0 0 1 3 12.5V10M7 7h.01M7 13h.01"),
              health === "connected" && h.path.attr("d", "m15 17 2 2 4-5"),
              health === "reconnecting" && h.path.attr("d", "M21 17a3 3 0 1 1-1-2.2M21 13v3h-3"),
              health === "unavailable" && h.path.attr("d", "m16 15 4 4m0-4-4 4"),
            ),
        ),
      h.div
        .id(id)
        .class("source-details")
        .attrs({ popover: "auto", role: "list", "aria-label": "Servers" })
        .children(
          feed.map((source) => {
            const kind = source.health.kind;
            return h.div
              .key(source.id)
              .class("source-row")
              .attrs({
                role: "listitem",
                "data-health": kind,
                "aria-label": `${source.id}: ${statusNames[kind]}`,
              })
              .children(
                icon
                  .attr("viewBox", "0 0 16 16")
                  .children(
                    kind === "connected" && h.path.attr("d", "m3 8 3 3 7-7"),
                    kind === "connecting" && h.circle.attrs({ cx: "8", cy: "8", r: "5" }),
                    kind === "reconnecting" && h.path.attr("d", "M13 8a5 5 0 1 1-1.5-3.5M13 2v4H9"),
                    kind === "unavailable" && h.path.attr("d", "m4 4 8 8m0-8-8 8"),
                  ),
                h.span(source.id),
              );
          }),
        ),
    );
}
