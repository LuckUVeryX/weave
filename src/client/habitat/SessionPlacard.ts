import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { CreatureModel } from "./model.ts";
import { directoryName } from "./directory-name.ts";

const RELATIVE_TIME_REFRESH_MS = 30_000;

const attentionText = (item: CreatureModel): string => {
  const { permissions, questions } = item.session.attention;
  return [
    permissions > 0
      ? `${permissions} permission ${permissions === 1 ? "request" : "requests"}`
      : "",
    questions > 0 ? `${questions} ${questions === 1 ? "question" : "questions"} pending` : "",
  ]
    .filter(Boolean)
    .join(", ");
};

export function sessionPayload(item: CreatureModel): string {
  const { session } = item;
  const lines = [
    `Title: ${session.title || "Untitled session"}`,
    `Session ID: ${session.id}`,
    `Source ID: ${item.sourceID}`,
    `Directory: ${session.location.directory}`,
  ];
  if (session.parentID !== undefined) lines.push(`Parent ID: ${session.parentID}`);
  lines.push(`Status: ${session.status === "running" ? "Running" : "Idle"}`);
  const attention = attentionText(item);
  if (attention !== "") lines.push(`Attention: ${attention}`);
  lines.push(`Updated: ${new Date(session.time.updated).toISOString()}`);
  const lastRun = session.status === "running" ? session.time.busy : session.time.idle;
  if (lastRun !== undefined) {
    lines.push(
      `Last run: ${session.status === "running" ? "Running since" : "Ended"} ${new Date(lastRun).toISOString()}`,
    );
  }
  if (session.outcome !== undefined) lines.push(`Outcome: ${session.outcome}`);
  return lines.join("\n");
}

const relativeTime = (updated: number, now: number): string => {
  const minutes = Math.max(0, Math.round((now - updated) / 60_000));
  return minutes < 1
    ? "now"
    : minutes < 60
      ? `${minutes}m`
      : minutes < 1440
        ? `${Math.round(minutes / 60)}h`
        : `${Math.round(minutes / 1440)}d`;
};

const OpenPlacard = Mount.make(
  "OpenPlacard",
  { args: { key: Schema.String } },
  (dialog: HTMLDialogElement, initial, changes) =>
    Effect.gen(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const previous = dialog.ownerDocument.activeElement;
          dialog.show();
          dialog.focus({ preventScroll: true });
          return previous;
        }),
        (previous) =>
          Effect.sync(() => {
            dialog.close();
            if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
          }),
      );
      let key = initial.key;
      return yield* Stream.runForEach(changes, (next) =>
        Effect.sync(() => {
          if (next.key === key) return;
          key = next.key;
          dialog.focus({ preventScroll: true });
        }),
      );
    }).pipe(Effect.scoped),
);

const RelativeTime = Mount.make(
  "RelativeTime",
  { args: { updated: Schema.Finite } },
  (node: HTMLTimeElement, initial, changes) =>
    Effect.gen(function* () {
      let { updated } = initial;
      const paint = () => {
        const text = relativeTime(updated, Date.now());
        if (node.textContent !== text) node.textContent = text;
      };
      yield* Effect.acquireRelease(
        Effect.sync(() => window.setInterval(paint, RELATIVE_TIME_REFRESH_MS)),
        (timer) => Effect.sync(() => window.clearInterval(timer)),
      );
      return yield* Stream.runForEach(changes, (next) =>
        Effect.sync(() => {
          updated = next.updated;
          paint();
        }),
      );
    }).pipe(Effect.scoped),
);

export function sessionPlacard<Message>(
  h: Html.H<Message>,
  {
    item,
    parent,
    toast,
    copy,
    close,
    select,
  }: {
    readonly item: CreatureModel;
    readonly parent: CreatureModel | undefined;
    readonly toast: string;
    readonly copy: Message;
    readonly close: Message;
    readonly select: (key: string) => Message;
  },
) {
  const attention = attentionText(item);
  const updated = new Date(item.session.time.updated);
  const title = item.session.title || "Untitled session";
  const folder = directoryName(item.session.location.directory);
  const status = item.session.status === "running" ? "Running" : "Idle";
  const parentTitle = parent?.session.title || "Untitled session";
  const updatedLabel = `Updated ${updated.toLocaleString()}`;
  const titleId = h.id("session-title");
  const folderId = h.id("folder-path");

  return h.dialog
    .key("placard")
    .class("session-placard")
    .attrs({ tabindex: "-1", "aria-labelledby": titleId })
    .onMount(OpenPlacard({ key: item.key }).pipe(Mount.map(() => Component.noop)))
    .children(
      h.div
        .class("specimen-frame")
        .children(
          h.div
            .class("specimen-window")
            .attrs({ role: "img", "aria-label": `Live close-up of ${title}` }),
        ),
      h.header.class("sheet-header").children(
        h.div.class("sheet-heading").children(
          h.h2.id(titleId).children(
            h.button
              .class("sheet-title-button")
              .attrs({ type: "button", title: "Copy session context" })
              .on("click", () => copy)
              .children(title),
          ),
          h.div.class("sheet-context").children(
            h.span
              .class("context-folder")
              .attrs({
                tabindex: "0",
                role: "group",
                "aria-label": folder,
                "aria-describedby": folderId,
              })
              .children(
                h.span.class("folder-name").children(folder),
                h.span
                  .class("folder-tooltip")
                  .attrs({ id: folderId, role: "tooltip" })
                  .children(item.session.location.directory),
              ),
            h.span.class("context-status").children(
              attention === ""
                ? h.span.class("status-dot").attrs({
                    role: "img",
                    "aria-label": status,
                    title: status,
                    "data-status": item.session.status,
                  })
                : h.span
                    .class("attention-icon")
                    .attrs({ role: "img", "aria-label": attention, title: attention })
                    .children(
                      h.svg
                        .attrs({
                          "aria-hidden": "true",
                          viewBox: "0 0 24 24",
                          fill: "none",
                          stroke: "currentColor",
                          "stroke-width": "1.5",
                          "stroke-linecap": "round",
                        })
                        .children(
                          h.circle.attrs({ cx: "12", cy: "12", r: "8" }),
                          h.path.attr("d", "M12 7.6v5.1M12 16.3v.1"),
                        ),
                    ),
            ),
          ),
          parent !== undefined &&
            h.button
              .class("sheet-parent-button")
              .attrs({ type: "button", "aria-label": `Go to parent session: ${parentTitle}` })
              .on("click", () => select(parent.key))
              .children(parentTitle),
          h.div.class("sheet-provenance").children(
            h.span
              .class("context-source")
              .attr("title", `Source ${item.sourceID}`)
              .children(item.sourceID),
            h.span
              .class("context-time")
              .attrs({ "aria-label": updatedLabel, title: updatedLabel })
              .children(
                h.time
                  .attr("datetime", updated.toISOString())
                  .onMount(
                    RelativeTime({ updated: item.session.time.updated }).pipe(
                      Mount.map(() => Component.noop),
                    ),
                  ),
              ),
          ),
        ),
      ),
      h.div
        .class(toast === "" ? "sr-only" : "copy-toast")
        .attrs({ role: "status", "aria-live": "polite" })
        .children(toast),
      h.button
        .class("sheet-close")
        .attrs({ type: "button", "aria-label": "Close session" })
        .on("click", () => close)
        .children(
          h.svg
            .attrs({
              "aria-hidden": "true",
              viewBox: "0 0 16 16",
              fill: "none",
              stroke: "currentColor",
              "stroke-width": "1.4",
              "stroke-linecap": "round",
            })
            .children(h.path.attr("d", "m4 4 8 8m0-8-8 8")),
        ),
    );
}
