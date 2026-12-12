import { projectFeed, type JellySpecies } from "../../src/client/habitat/model.ts";
import type { SessionFeed, SessionView } from "../../src/shared/session.ts";

export const counts = [10, 50, 100, 250, 500, 1000];

export const species: ReadonlyArray<JellySpecies> = ["moon", "fried-egg", "white-spotted"];

const sessionID = (index: number): string => `ses_bench_${String(index).padStart(4, "0")}`;

function session(index: number): SessionView {
  return {
    id: sessionID(index),
    title: `Benchmark session ${index}`,
    ...(index % 4 === 3 ? { parentID: sessionID(index - 1) } : {}),
    time: { created: 1_700_000_000_000, updated: 1_700_000_100_000 },
    location: { directory: "/bench/weave" },
    status: index % 3 === 0 ? "running" : "idle",
    attention: { permissions: Number(index % 11 === 1), questions: Number(index % 13 === 2) },
  };
}

export function fixture(mode: number | JellySpecies) {
  const feed: SessionFeed = species.map((name, index) => ({
    id: name,
    health: { kind: "connected" },
    sessions:
      typeof mode === "number"
        ? Array.from(
            { length: Math.floor((mode + species.length - 1 - index) / species.length) },
            (_, sessionIndex) => session(sessionIndex),
          )
        : mode === name
          ? [session(0)]
          : [],
  }));
  return projectFeed(feed);
}
