import { Cause, Effect, Layer, Option, Schema, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { AsyncResult, Atom } from "effect/reactivity";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { UiAtom } from "effect/ui";
import { Group } from "../shared/rpc.ts";
import { SessionFeed } from "../shared/session.ts";

const WatchState = Schema.TaggedUnion({
  Connecting: {},
  Live: { feed: SessionFeed },
  Failed: { feed: SessionFeed },
});

export type WatchState = typeof WatchState.Type;

const protocol = Layer.suspend(() =>
  RpcClient.layerProtocolHttp({ url: new URL("/rpc", window.location.origin).href }),
).pipe(Layer.provide(RpcSerialization.layerNdjson), Layer.provide(FetchHttpClient.layer));

const watchSessions = Atom.make(
  RpcClient.make(Group).pipe(
    Effect.map((client) => client.watchSessions()),
    Stream.unwrap,
    Stream.provide(protocol),
    Stream.rechunk(1),
    Stream.catchCauseIf(Cause.hasInterruptsOnly, () => Stream.never),
  ),
).pipe(
  Atom.keepAlive,
  Atom.map((result): WatchState => {
    if (result._tag === "Initial") return { _tag: "Connecting" };
    if (result._tag === "Success" && result.waiting) return { _tag: "Live", feed: result.value };
    return { _tag: "Failed", feed: Option.getOrElse(AsyncResult.value(result), () => []) };
  }),
);

export const SessionWatch = UiAtom.share(watchSessions, {
  name: "SessionWatch",
  schema: WatchState,
});
