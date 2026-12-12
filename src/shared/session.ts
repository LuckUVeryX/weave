import { Schema } from "effect";

const sessionID = Schema.String.check(Schema.isStartingWith("ses"));

const SessionSummaryFields = {
  id: sessionID,
  parentID: Schema.optionalKey(sessionID),
  title: Schema.optionalKey(Schema.String),
  outcome: Schema.optionalKey(Schema.Literals(["succeeded", "failed", "interrupted"])),
  time: Schema.Struct({
    created: Schema.Finite,
    updated: Schema.Finite,
    busy: Schema.optionalKey(Schema.Finite),
    idle: Schema.optionalKey(Schema.Finite),
    viewed: Schema.optionalKey(Schema.Finite),
    archived: Schema.optionalKey(Schema.Finite),
  }),
  location: Schema.Struct({
    directory: Schema.String,
  }),
};

const SessionSummary = Schema.Struct(SessionSummaryFields).annotate({
  identifier: "SessionSummary",
});

export interface SessionSummary extends Schema.Schema.Type<typeof SessionSummary> {}

export const SessionAttention = Schema.Struct({
  permissions: Schema.Int,
  questions: Schema.Int,
}).annotate({ identifier: "SessionAttention" });

export interface SessionAttention extends Schema.Schema.Type<typeof SessionAttention> {}

export const SessionView = Schema.Struct({
  ...SessionSummaryFields,
  status: Schema.Literals(["idle", "running"]),
  attention: SessionAttention,
}).annotate({ identifier: "SessionView" });

export interface SessionView extends Schema.Schema.Type<typeof SessionView> {}

export const SourceHealth = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("connecting") }),
  Schema.Struct({ kind: Schema.Literal("connected") }),
  Schema.Struct({
    kind: Schema.Literal("reconnecting"),
    retry: Schema.Int,
    retryDelayMs: Schema.Int,
  }),
  Schema.Struct({ kind: Schema.Literal("unavailable") }),
]).annotate({ identifier: "SourceHealth" });

export type SourceHealth = typeof SourceHealth.Type;

export const SourceSessions = Schema.Struct({
  id: Schema.String,
  health: SourceHealth,
  sessions: Schema.Array(SessionView),
}).annotate({ identifier: "SourceSessions" });

export interface SourceSessions extends Schema.Schema.Type<typeof SourceSessions> {}

export const SessionFeed = Schema.Array(SourceSessions).annotate({
  identifier: "SessionFeed",
});

export interface SessionFeed extends Schema.Schema.Type<typeof SessionFeed> {}
