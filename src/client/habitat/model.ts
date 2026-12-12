import type { SessionFeed, SessionView } from "../../shared/session.ts";

const FULL_SIZE_SESSION_COUNT = 48;
const MIN_DENSITY_SCALE = 0.34;
export const species = ["moon", "fried-egg", "white-spotted"] as const;
const SIZE = {
  rootScaleMin: 1.15,
  rootScaleVariation: 0.04,
  childDivisorMin: 1.15,
  childDivisorVariation: 0.05,
};

export type JellySpecies = (typeof species)[number];

export interface CreatureModel {
  readonly key: string;
  readonly sourceID: string;
  readonly species: JellySpecies;
  readonly session: SessionView;
  readonly parentKey: string | undefined;
  readonly seed: number;
}

export interface HabitatModel {
  readonly creatures: ReadonlyArray<CreatureModel>;
  readonly densityScale: number;
  readonly creaturesByKey: ReadonlyMap<string, CreatureModel>;
}

const projections = new WeakMap<SessionFeed, HabitatModel>();

const creatureKey = (sourceID: string, sessionID: string): string => `${sourceID}:${sessionID}`;

export const fnv1a = (value: string): number => {
  let state = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    state ^= value.charCodeAt(index);
    state = Math.imul(state, 16777619);
  }
  return state >>> 0;
};

const seedOf = (key: string): number => fnv1a(key) / 0xffffffff;

export const scaleFactor = (creature: Pick<CreatureModel, "key" | "parentKey">): number => {
  const root = SIZE.rootScaleMin + seedOf(`${creature.key}:root`) * SIZE.rootScaleVariation;
  return creature.parentKey === undefined
    ? root
    : root / (SIZE.childDivisorMin + seedOf(`${creature.key}:child`) * SIZE.childDivisorVariation);
};

const densityScaleFor = (count: number): number =>
  count <= FULL_SIZE_SESSION_COUNT
    ? 1
    : Math.max(MIN_DENSITY_SCALE, Math.sqrt(FULL_SIZE_SESSION_COUNT / count));

const compare = (left: CreatureModel, right: CreatureModel): number =>
  left.key < right.key ? -1 : left.key > right.key ? 1 : 0;

export const projectFeed = (feed: SessionFeed): HabitatModel => {
  const cached = projections.get(feed);
  if (cached !== undefined) return cached;

  const creatures: Array<CreatureModel> = [];

  for (const [sourceIndex, source] of feed.entries()) {
    const present = new Set(source.sessions.map((session) => session.id));

    for (const session of source.sessions) {
      const key = creatureKey(source.id, session.id);
      const parentPresent = session.parentID !== undefined && present.has(session.parentID);

      creatures.push({
        key,
        sourceID: source.id,
        species: species[sourceIndex % species.length] ?? species[0],
        session,
        parentKey: parentPresent ? creatureKey(source.id, session.parentID) : undefined,
        seed: seedOf(key),
      });
    }
  }

  creatures.sort(compare);

  const projection = {
    creatures,
    creaturesByKey: new Map(creatures.map((creature) => [creature.key, creature])),
    densityScale: densityScaleFor(creatures.length),
  };
  projections.set(feed, projection);
  return projection;
};
