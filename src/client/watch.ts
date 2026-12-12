import { Cause, Effect, Layer, Schema, Stream, SubscriptionRef } from "effect";
import { FetchHttpClient } from "effect/http";
import { Atom } from "effect/reactivity";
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

const connecting: WatchState = { _tag: "Connecting" };

const protocol = Layer.suspend(() =>
  RpcClient.layerProtocolHttp({ url: new URL("/rpc", window.location.origin).href }),
).pipe(Layer.provide(RpcSerialization.layerNdjson), Layer.provide(FetchHttpClient.layer));

export const watchSessions = Atom.subscriptionRef(
  Effect.gen(function* () {
    const state = yield* SubscriptionRef.make<WatchState>(connecting);
    const watch = Effect.gen(function* () {
      const client = yield* RpcClient.make(Group);
      yield* client
        .watchSessions()
        .pipe(Stream.runForEach((feed) => SubscriptionRef.set(state, { _tag: "Live", feed })));
    }).pipe(Effect.provide(protocol));

    const disconnected = SubscriptionRef.update(state, (current): WatchState => ({
      _tag: "Failed",
      feed: current._tag === "Connecting" ? [] : current.feed,
    }));

    yield* watch.pipe(
      Effect.andThen(disconnected),
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        () => disconnected,
      ),
      Effect.forkScoped,
    );
    return state;
  }),
).pipe(
  Atom.keepAlive,
  Atom.map((result) => (result._tag === "Success" ? result.value : connecting)),
);

export const SessionWatch = UiAtom.share(watchSessions, {
  name: "SessionWatch",
  schema: WatchState,
});
