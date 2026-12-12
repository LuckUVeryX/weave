import { Effect, Layer, Schema } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import type { SessionFeed } from "../shared/session.ts";
import { connectionNotice, connectionNoticeText } from "./habitat/connection.ts";
import { directoryName } from "./habitat/directory-name.ts";
import { HabitatMount } from "./habitat/habitat-mount.ts";
import {
  initialInteraction,
  Interaction,
  presentation,
  reduceInteraction,
} from "./habitat/interaction.ts";
import { projectFeed, type CreatureModel } from "./habitat/model.ts";
import { sessionPayload, sessionPlacard } from "./habitat/SessionPlacard.ts";
import { sourceControls } from "./habitat/SourceControls.ts";
import { SessionWatch, type WatchState } from "./watch.ts";

const emptyFeed: SessionFeed = [];
const feedOf = (watch: WatchState): SessionFeed =>
  watch._tag === "Connecting" ? emptyFeed : watch.feed;

const Message = UiSchema.TaggedEnum({
  UpdatedFeed: {},
  FocusedSession: { key: Schema.String },
  BlurredSession: { key: Schema.String },
  HoveredSession: { key: Schema.UndefinedOr(Schema.String) },
  SelectedSession: { key: Schema.UndefinedOr(Schema.String) },
  ClosedPlacard: {},
  PressedEscape: {},
  UnavailableRenderer: {},
  RequestedCopy: { key: Schema.String },
  FinishedCopy: { toast: Schema.String },
  DismissedToast: {},
});
type Message = typeof Message.Type;

class CopyContext extends Command.Service<CopyContext>()("CopyContext", {
  args: { text: Schema.String },
  success: Message,
}) {
  static readonly layer = this.toLayer(({ text }) =>
    Effect.tryPromise(() => navigator.clipboard.writeText(text)).pipe(
      Effect.match({
        onSuccess: () => Message.FinishedCopy({ toast: "Session context copied" }),
        onFailure: () => Message.FinishedCopy({ toast: "Could not copy session context" }),
      }),
    ),
  );
}

class DismissToast extends Command.Service<DismissToast>()("DismissToast", {
  success: Message,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(() =>
    Effect.sleep("2400 millis").pipe(Effect.as(Message.DismissedToast())),
  );
}

const sessionLabel = ({ session }: CreatureModel): string =>
  `${session.title || "Untitled session"}, ${directoryName(session.location.directory)}`;

const sessionNavigation = (h: Html.H<Message>, creatures: ReadonlyMap<string, CreatureModel>) =>
  h.ul.attr("aria-label", "Sessions").children(
    Array.from(creatures.values(), (item) =>
      h.li.key(item.key).children(
        h.button
          .attr("type", "button")
          .on("focus", Message.FocusedSession({ key: item.key }))
          .on("blur", Message.BlurredSession({ key: item.key }))
          .on("click", Message.SelectedSession({ key: item.key }))
          .children(sessionLabel(item)),
      ),
    ),
  );

export const App = Html.component({
  name: "App",
  props: Schema.Struct({ detailedDebug: Schema.optionalKey(Schema.Boolean) }),
  model: Schema.Struct({
    interaction: Interaction,
    rendererUnavailable: Schema.Boolean,
    toast: Schema.String,
  }),
  message: Message,
  reads: { watch: { provider: SessionWatch, onChange: () => Message.UpdatedFeed() } },
})
  .make({
    init: () => ({ interaction: initialInteraction, rendererUnavailable: false, toast: "" }),
    update: {
      UpdatedFeed: ($) =>
        $.evolve({
          interaction: (state) =>
            reduceInteraction(state, {
              kind: "reconcile",
              creatures: projectFeed(feedOf($.reads.watch)).creaturesByKey,
            }),
        }),
      FocusedSession: ($, { key }) =>
        $.evolve({
          interaction: (state) => reduceInteraction(state, { kind: "focus", key }),
        }),
      BlurredSession: ($, { key }) =>
        $.evolve({
          interaction: (state) => reduceInteraction(state, { kind: "blur", key }),
        }),
      HoveredSession: ($, { key }) =>
        $.evolve({
          interaction: (state) => reduceInteraction(state, { kind: "hover", key }),
        }),
      SelectedSession: ($, { key }) =>
        $.evolve({
          interaction: (state) => reduceInteraction(state, { kind: "toggle", key }),
        }),
      ClosedPlacard: ($) =>
        $.evolve({
          interaction: (state) => reduceInteraction(state, { kind: "close" }),
        }),
      PressedEscape: ($) =>
        $.evolve({
          interaction: (state) =>
            reduceInteraction(state, {
              kind: state.openedKey === undefined ? "escape" : "close",
            }),
        }),
      UnavailableRenderer: ($) => $.evolve({ rendererUnavailable: true }),
      RequestedCopy: ($, { key }) => {
        const creature = projectFeed(feedOf($.reads.watch)).creaturesByKey.get(key);
        return creature === undefined
          ? $.model
          : $.run(CopyContext.make({ text: sessionPayload(creature) }));
      },
      FinishedCopy: ($, { toast }) => $.evolve({ toast }).run(DismissToast.make()),
      DismissedToast: ($) => $.evolve({ toast: "" }),
    },
    subscriptions: () => [
      HtmlSubscription.onDocument("keydown", ({ key }) =>
        key === "Escape" ? Message.PressedEscape() : undefined,
      ),
    ],
    view: (h, { interaction, rendererUnavailable, toast }) => {
      const watch = h.reads.watch;
      const feed = feedOf(watch);
      const { creaturesByKey: creatures } = projectFeed(feed);
      const view = presentation(interaction, creatures);
      const inspected = view.kind === "inspecting" ? view.creature : undefined;
      const preview = view.kind === "preview" ? view.creature : undefined;
      const parent =
        inspected?.parentKey === undefined ? undefined : creatures.get(inspected.parentKey);
      const notice = connectionNotice(watch);
      const noticeText = connectionNoticeText(notice);
      const detailedDebug = h.props.detailedDebug ?? false;

      return h.div
        .class("habitat")
        .onMount(
          HabitatMount({
            feed,
            ready: watch._tag !== "Connecting",
            openedKey: inspected?.key,
            previewKey: preview?.key,
          }).pipe(
            Mount.map((event) => {
              switch (event.kind) {
                case "hover":
                  return Message.HoveredSession({ key: event.key });
                case "toggle":
                  return Message.SelectedSession({ key: event.key });
                case "unavailable":
                  return Message.UnavailableRenderer();
              }
            }),
          ),
        )
        .children(
          h.canvas
            .key("canvas")
            .class("habitat-canvas")
            .style({
              cursor:
                interaction.hoveredKey !== undefined && creatures.has(interaction.hoveredKey)
                  ? "pointer"
                  : undefined,
            }),
          inspected !== undefined &&
            h.svg
              .key("tether")
              .class("specimen-tether")
              .attr("aria-hidden", "true")
              .children(h.path, h.circle.attr("r", "3")),
          h.div
            .key("caption")
            .class("habitat-caption")
            .attrs({
              hidden: preview === undefined ? "" : undefined,
              "data-focused":
                view.kind === "preview" && view.source === "keyboard" ? "true" : undefined,
            })
            .children(
              preview === undefined ? undefined : preview.session.title || "Untitled session",
            ),
          inspected !== undefined &&
            sessionPlacard(h, {
              item: inspected,
              parent,
              toast,
              copy: Message.RequestedCopy({ key: inspected.key }),
              close: Message.ClosedPlacard(),
              select: (key) => Message.SelectedSession({ key }),
            }),
          h.div
            .key("session-navigation")
            .class("sr-only")
            .children(
              h.p
                .attrs({ role: "status", "aria-live": "polite" })
                .children(view.kind === "idle" ? "" : sessionLabel(view.creature)),
              h.lazy(sessionNavigation, creatures),
            ),
          h.div
            .key("hud")
            .class("habitat-hud")
            .children(
              h.div
                .class("habitat-debug")
                .attrs({
                  "data-debug": detailedDebug ? "sps" : "fps",
                  "aria-hidden": "true",
                  title: detailedDebug
                    ? "SPS: completed fixed simulation steps per wall-clock second. FPS: rendered frames per second. ms: mean frame interval."
                    : "FPS: rendered frames per second.",
                })
                .children(detailedDebug ? "SPS -- · FPS --" : "FPS --"),
              watch._tag !== "Failed" && sourceControls(h, feed),
              rendererUnavailable &&
                h.p
                  .class("connection-notice")
                  .attrs({ "data-renderer": "unavailable", role: "status" })
                  .children("Unable to start rendering. Check WebGPU support in your browser."),
              noticeText !== undefined &&
                h.p
                  .class("connection-notice")
                  .attrs({ "data-kind": notice.kind, role: "status" })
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
                      .children(
                        h.circle.attrs({ cx: "8", cy: "8", r: "6.2" }),
                        h.path.attr("d", "M8 4.8v4.2M8 11.4v.1"),
                      ),
                    h.span(noticeText),
                  ),
            ),
        );
    },
  })
  .pipe(Component.provide(Layer.merge(CopyContext.layer, DismissToast.layer)));
