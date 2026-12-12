import { Session } from "@opencode/client/effect";
import type { OpenCodeEvent } from "@opencode/client/effect";
import { Context, Duration, Effect, Layer, Schedule, Sink, Stream, SubscriptionRef } from "effect";
import { RequestFailed } from "../shared/errors.ts";
import { SessionAttention } from "../shared/session.ts";
import type {
  SessionFeed,
  SourceSessions,
  SessionSummary,
  SessionView,
} from "../shared/session.ts";
import * as OpenCodeSessions from "./opencode.ts";
import { toSessionView } from "./session-view.ts";

type Status = SessionView["status"];
type Kind = "permissions" | "questions";

interface Tracked {
  readonly summary: SessionSummary;
  readonly status: Status;
}

interface Pending {
  readonly kind: Kind;
  readonly sessionID: string;
}

interface WatchState {
  readonly records: Map<string, Tracked>;
  readonly pending: Map<string, Pending>;
}

const makeState = (): WatchState => ({
  records: new Map(),
  pending: new Map(),
});

const remember = (state: WatchState, summary: SessionSummary, status?: Status): void => {
  const existing = state.records.get(summary.id);
  state.records.set(summary.id, {
    summary,
    status: status ?? existing?.status ?? "idle",
  });
};

const reachesRoot = (state: WatchState, sessionID: string): boolean => {
  let current = state.records.get(sessionID);

  while (current !== undefined) {
    if (current.summary.time.archived !== undefined) return false;

    const parentID = current.summary.parentID;
    if (parentID === undefined) return true;

    current = state.records.get(parentID);
  }

  return false;
};

const prune = (state: WatchState): void => {
  for (const id of state.records.keys()) {
    if (!reachesRoot(state, id)) state.records.delete(id);
  }
};

const attentionFor = (state: WatchState, sessionID: string): SessionAttention => {
  let permissions = 0;
  let questions = 0;

  for (const pending of state.pending.values()) {
    if (pending.sessionID !== sessionID) continue;

    if (pending.kind === "permissions") permissions += 1;
    else questions += 1;
  }

  return SessionAttention.make({ permissions, questions });
};

const sourceFor = (id: string, state: WatchState): SourceSessions => {
  const sessions: Array<SessionView> = [];

  for (const [id, tracked] of state.records) {
    if (!reachesRoot(state, id)) continue;

    sessions.push(toSessionView(tracked.summary, tracked.status, attentionFor(state, id)));
  }

  return { id, health: { kind: "connected" }, sessions };
};

const getSummary = (
  opencode: OpenCodeSessions.Interface,
  id: string,
): Effect.Effect<SessionSummary | undefined, RequestFailed> =>
  opencode
    .get(Session.ID.make(id))
    .pipe(Effect.catchTag("SessionNotFoundError", () => Effect.undefined));

const ensureRoute = Effect.fn("SessionWatch.ensureRoute")(function* (
  opencode: OpenCodeSessions.Interface,
  state: WatchState,
  session: string | SessionSummary,
) {
  const additions: Array<SessionSummary> = [];
  let current = session;

  while (true) {
    if (typeof current === "string") {
      const summary = yield* getSummary(opencode, current);
      if (summary === undefined) return false;
      if (!state.records.has(current)) additions.push(summary);
      current = summary;
    }

    if (current.time.archived !== undefined) return false;
    if (current.parentID === undefined) break;
    current = state.records.get(current.parentID)?.summary ?? current.parentID;
  }

  for (const addition of additions) remember(state, addition);
  return true;
});

const refresh = Effect.fn("SessionWatch.refresh")(function* (
  opencode: OpenCodeSessions.Interface,
  state: WatchState,
  id: string,
  status?: Status,
) {
  const summary = yield* getSummary(opencode, id);
  if (summary === undefined) return false;

  if (!(yield* ensureRoute(opencode, state, summary))) return false;
  remember(state, summary, status);
  return true;
});

const forgetFamily = (state: WatchState, rootID: string): boolean => {
  const root = state.records.get(rootID);
  if (root === undefined || root.summary.parentID !== undefined) return false;

  const family = new Set<string>();

  for (const [id, tracked] of state.records) {
    let current = tracked.summary;

    while (true) {
      if (current.id === rootID) {
        family.add(id);
        break;
      }

      const parentID = current.parentID;
      if (parentID === undefined) break;

      const parent = state.records.get(parentID);
      if (parent === undefined) break;

      current = parent.summary;
    }
  }

  for (const id of family) state.records.delete(id);

  for (const [key, pending] of state.pending) {
    if (family.has(pending.sessionID)) state.pending.delete(key);
  }

  return true;
};

const forgetSession = (state: WatchState, id: string): boolean => {
  const removed = state.records.delete(id);

  for (const [key, pending] of state.pending) {
    if (pending.sessionID === id) state.pending.delete(key);
  }

  return removed;
};

const asked = Effect.fn("SessionWatch.asked")(function* (
  opencode: OpenCodeSessions.Interface,
  state: WatchState,
  kind: Kind,
  requestID: string,
  sessionID: string,
) {
  if (!(yield* ensureRoute(opencode, state, sessionID))) return false;
  state.pending.set(`${kind}:${requestID}`, { kind, sessionID });
  return true;
});

const apply = Effect.fn("SessionWatch.apply")(function* (
  opencode: OpenCodeSessions.Interface,
  state: WatchState,
  event: OpenCodeEvent,
) {
  switch (event.type) {
    case "session.created":
    case "session.renamed":
    case "session.moved":
    case "session.metadata.updated":
    case "session.viewed":
      return yield* refresh(opencode, state, event.data.sessionID);
    case "session.unarchived":
      yield* seed(opencode, state);
      return true;
    case "session.archived":
      return forgetFamily(state, event.data.sessionID);
    case "session.deleted":
      return forgetSession(state, event.data.sessionID);
    case "session.execution.started":
      return yield* refresh(opencode, state, event.data.sessionID, "running");
    case "session.execution.succeeded":
    case "session.execution.failed":
    case "session.execution.interrupted":
    case "session.idle":
      return yield* refresh(opencode, state, event.data.sessionID, "idle");
    case "session.status":
      return yield* refresh(
        opencode,
        state,
        event.data.sessionID,
        event.data.status.type === "idle" ? "idle" : "running",
      );
    case "permission.asked":
      return yield* asked(opencode, state, "permissions", event.data.id, event.data.sessionID);
    case "permission.replied":
      return state.pending.delete(`permissions:${event.data.requestID}`);
    case "form.created":
      if (event.data.form.metadata?.kind !== "question") return false;
      return yield* asked(
        opencode,
        state,
        "questions",
        event.data.form.id,
        event.data.form.sessionID,
      );
    case "form.replied":
    case "form.cancelled":
      return state.pending.delete(`questions:${event.data.id}`);
    default:
      return false;
  }
});

const seed = Effect.fn("SessionWatch.seed")(function* (
  opencode: OpenCodeSessions.Interface,
  state: WatchState,
) {
  const [summaries, activeIDs] = yield* Effect.all(
    [opencode.readSessions, opencode.readActiveIDs],
    { concurrency: "unbounded" },
  );
  const active = new Set<string>(activeIDs);

  for (const summary of summaries) {
    if (summary.time.archived !== undefined) continue;
    remember(state, summary, active.has(summary.id) ? "running" : "idle");
  }

  prune(state);
});

export interface Interface {
  readonly watchSessions: Stream.Stream<SessionFeed, RequestFailed>;
}

export class Service extends Context.Service<Service, Interface>()("@weave/SessionWatch") {}

const projection = (
  id: string,
  opencode: OpenCodeSessions.Interface,
): Stream.Stream<SourceSessions, RequestFailed> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const [head, rest] = yield* Stream.peel(
        opencode.events.pipe(Stream.buffer({ capacity: 4096 })),
        Sink.take(1),
      );
      const connected = head[0];

      if (connected === undefined || connected.type !== "server.connected") {
        return yield* new RequestFailed();
      }

      const state = makeState();
      yield* seed(opencode, state);
      return rest.pipe(
        Stream.mapEffect((event) =>
          apply(opencode, state, event).pipe(
            Effect.map((changed) => (changed ? sourceFor(id, state) : undefined)),
          ),
        ),
        Stream.filter((feed) => feed !== undefined),
        Stream.prepend([sourceFor(id, state)]),
      );
    }),
  );

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const sources = yield* OpenCodeSessions.Service;
    const view = yield* SubscriptionRef.make<SessionFeed>(
      sources.map(({ id }) => ({ id, health: { kind: "connecting" }, sessions: [] })),
    );

    for (const { id, client } of sources) {
      const update = (f: (source: SourceSessions) => SourceSessions) =>
        SubscriptionRef.update(view, (feed) =>
          feed.map((source) => (source.id === id ? f(source) : source)),
        );
      const retry = Schedule.exponential("1 second").pipe(
        Schedule.modifyDelay(({ duration }) =>
          Effect.succeed(Duration.min(duration, Duration.seconds(30))),
        ),
        Schedule.upTo({ times: 10 }),
        Schedule.tap(({ attempt, duration }) =>
          update((source) => ({
            id: source.id,
            sessions: source.sessions,
            health: {
              kind: "reconnecting",
              retry: attempt,
              retryDelayMs: Duration.toMillis(duration),
            },
          })),
        ),
      );

      yield* projection(id, client).pipe(
        Stream.retry(retry),
        Stream.runForEach((source) => update(() => source)),
        Effect.catchTag("OpenCodeSessions.RequestFailed", () =>
          update((source) => ({
            id: source.id,
            sessions: source.sessions,
            health: { kind: "unavailable" },
          })),
        ),
        Effect.forkScoped,
      );
    }

    return Service.of({ watchSessions: SubscriptionRef.changes(view) });
  }),
);
