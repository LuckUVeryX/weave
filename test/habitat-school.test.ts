import * as THREE from "three/webgpu";
import { describe, expect, test } from "vitest";

import { SPECIMEN_LAYER, TANK } from "../src/client/habitat/constants.ts";
import {
  createInstanceAttributes,
  createPhaseGeometry,
  detailFor,
  linkPhaseMorph,
} from "../src/client/habitat/geometry.ts";
import { projectFeed } from "../src/client/habitat/model.ts";
import { School } from "../src/client/habitat/school.ts";
import { Water } from "../src/client/habitat/water.ts";
import type { WallAt } from "../src/client/habitat/water.ts";
import type { SessionFeed, SessionView } from "../src/shared/session.ts";

const session = (id: string, overrides: Partial<SessionView> = {}): SessionView => ({
  id,
  title: `Session ${id}`,
  time: { created: 1_700_000_000_000, updated: 1_700_000_100_000 },
  location: { directory: `/tmp/${id}` },
  status: "idle",
  attention: { permissions: 0, questions: 0 },
  ...overrides,
});

const feed = (sessions: ReadonlyArray<SessionView>): SessionFeed => [
  { id: "local", health: { kind: "connected" }, sessions },
];

const wallAt: WallAt = (x, y, z, radialReach, depthReach, out) => {
  const radius = Math.hypot(x, y);
  const radial = TANK.aperture - radius - radialReach;
  const depth = TANK.halfDepth - Math.abs(z) - depthReach;
  if (radial <= depth) {
    out.signed = radial;
    out.nx = radius > 1e-6 ? x / radius : 1;
    out.ny = radius > 1e-6 ? y / radius : 0;
    out.nz = 0;
  } else {
    out.signed = depth;
    out.nx = 0;
    out.ny = 0;
    out.nz = z >= 0 ? 1 : -1;
  }
  return out;
};

const parts = (scene: THREE.Scene): Array<THREE.InstancedMesh> =>
  scene.children.filter(
    (child): child is THREE.InstancedMesh => child instanceof THREE.InstancedMesh,
  );

const BUCKET_PARTS = [2, 2, 2, 2, 2, 2, 2, 2, 2, 3] as const;

const bucketStart = (bucket: number): number =>
  BUCKET_PARTS.slice(0, bucket).reduce((total, count) => total + count, 0);

const bucketParts = (scene: THREE.Scene, bucket: number): Array<THREE.InstancedMesh> =>
  parts(scene).slice(bucketStart(bucket), bucketStart(bucket) + BUCKET_PARTS[bucket]!);

const schoolWith = (spotted: THREE.Texture = new THREE.Texture()) => {
  const scene = new THREE.Scene();
  const water = new Water({ radius: TANK.aperture, halfDepth: TANK.halfDepth, wallAt });
  return {
    scene,
    spotted,
    school: new School({
      scene,
      water,
      capacity: 64,
      detail: detailFor(0),
      reduced: true,
      clover: new THREE.Texture(),
      spotted,
    }),
  };
};

type MatrixArray = THREE.InstancedMesh["instanceMatrix"]["array"];

const rowIsZeroScale = (array: MatrixArray, row: number): boolean => {
  for (let index = row * 16; index < row * 16 + 16; index += 1) {
    const expected = index === row * 16 + 15 ? 1 : 0;
    if (array[index] !== expected) return false;
  }
  return true;
};

const rowOf = (array: MatrixArray, row: number): Array<number> =>
  Array.from(array.slice(row * 16, row * 16 + 16));

const attribute = (mesh: THREE.InstancedMesh, name: string): THREE.InstancedBufferAttribute =>
  mesh.geometry.getAttribute(name) as THREE.InstancedBufferAttribute;

const isSpecimen = (mesh: THREE.InstancedMesh): boolean => mesh.layers.isEnabled(SPECIMEN_LAYER);

const specimenParts = (scene: THREE.Scene): Array<THREE.InstancedMesh> =>
  parts(scene).filter((mesh) => isSpecimen(mesh) && mesh.visible);

describe("school phase morph", () => {
  test("a full influence lands exactly on the next bucket geometry", () => {
    const detail = detailFor(121);
    const instances = createInstanceAttributes(1);
    const first = createPhaseGeometry(detail, 0, instances);
    const second = createPhaseGeometry(detail, 1 / 8, instances);
    linkPhaseMorph(first, second);

    for (const name of ["bell", "arms"] as const) {
      const geometry = first[name];
      expect(geometry.morphTargetsRelative).toBe(true);
      for (const attribute of ["position", "normal"] as const) {
        const from = geometry.getAttribute(attribute).array;
        const to = second[name].getAttribute(attribute).array;
        const delta = geometry.morphAttributes[attribute]?.[0];
        expect(delta).toBeDefined();
        const morph = delta!.array;
        for (let index = 0; index < from.length; index += 1) {
          expect(from[index]! + morph[index]!).toBeCloseTo(to[index]!, 5);
        }
      }
    }

    const wrap = createPhaseGeometry(detail, 7 / 8, instances);
    linkPhaseMorph(wrap, first);
    const base = wrap.arms.getAttribute("position");
    const target = first.arms.getAttribute("position");
    const delta = wrap.arms.morphAttributes.position![0]!.array;
    const from = base.array;
    const to = target.array;
    expect(from.some((value, index) => Math.abs(value - to[index]!) > 1e-4)).toBe(true);
    for (let index = 0; index < from.length; index += 1) {
      expect(from[index]! + delta[index]!).toBeCloseTo(to[index]!, 5);
    }
  });

  test("influence closes on the next bucket before the bucket advances", () => {
    const { school, scene } = schoolWith();
    school.applyModel(projectFeed(feed([session("one")])));
    school.syncInstances();

    const phaseBucket = (): number => school.stats().buckets.findIndex((count) => count === 1);
    const influence = (): number => {
      const texture = bucketParts(scene, phaseBucket())[0]!.morphTexture;
      if (texture === null) throw new Error("Expected a morph texture.");
      return (texture.source.data.data as Float32Array)[1]!;
    };

    let bucket = phaseBucket();
    let last = influence();
    let transitions = 0;
    for (let step = 0; step < 200 && transitions < 2; step += 1) {
      school.advance(1 / 60);
      school.syncInstances();
      const next = phaseBucket();
      const value = influence();
      if (next === bucket) {
        expect(value).toBeGreaterThanOrEqual(last);
      } else {
        expect(last).toBeGreaterThan(0.9);
        expect(value).toBeLessThan(0.1);
        transitions += 1;
      }
      bucket = next;
      last = value;
    }
    expect(transitions).toBe(2);

    school.dispose();
  });
});

describe("school instance lifecycle", () => {
  test("empty, single, and multiple buckets keep render counts and ownership exact", () => {
    const { school, scene } = schoolWith();

    school.applyModel(projectFeed(feed([])));
    school.syncInstances();
    expect(school.stats().buckets).toEqual(Array.from({ length: 10 }, () => 0));
    expect(school.stats().renderCounts).toEqual(Array.from({ length: 10 }, () => 0));
    expect(parts(scene)).toHaveLength(21);

    school.applyModel(projectFeed(feed([session("one")])));
    school.syncInstances();
    const single = school.stats();
    const singleBucket = single.buckets.findIndex((count) => count === 1);
    expect(singleBucket).toBeGreaterThanOrEqual(0);
    expect(single.renderCounts[singleBucket]).toBe(2);
    for (const [bucket, count] of single.buckets.entries()) {
      if (bucket === singleBucket) continue;
      expect(count).toBe(0);
      expect(single.renderCounts[bucket]).toBe(0);
    }
    const singleParts = bucketParts(scene, singleBucket);
    for (const mesh of singleParts) {
      expect(mesh.count).toBe(2);
      expect(mesh.visible).toBe(true);
      expect(rowIsZeroScale(mesh.instanceMatrix.array, 1)).toBe(true);
      const fade = mesh.geometry.getAttribute("fade") as THREE.InstancedBufferAttribute;
      expect(fade.array[1]).toBe(0);
      const morph = mesh.morphTexture?.source.data.data as Float32Array;
      expect([morph[2], morph[3]]).toEqual([1, 0]);
    }

    const many = Array.from({ length: 50 }, (_, index) => session(`many-${index}`));
    school.applyModel(projectFeed(feed(many)));
    school.advance(0.3);
    school.advance(0.3);
    school.syncInstances();
    const crowded = school.stats();
    expect(crowded.buckets.reduce((total, count) => total + count, 0)).toBe(50);
    for (const [bucket, count] of crowded.buckets.entries()) {
      const renderCount = bucket < 8 && count === 1 ? 2 : count;
      expect(crowded.renderCounts[bucket]).toBe(renderCount);
      for (const mesh of bucketParts(scene, bucket)) expect(mesh.count).toBe(renderCount);
    }

    const meshes = parts(scene);
    const textures = new Set<THREE.Texture>();
    for (const mesh of meshes) {
      if (mesh.morphTexture !== null) textures.add(mesh.morphTexture);
    }
    expect(textures.size).toBe(8);
    const disposed = new Map<THREE.Texture, number>();
    for (const texture of textures) {
      disposed.set(texture, 0);
      texture.addEventListener("dispose", () => {
        disposed.set(texture, (disposed.get(texture) ?? 0) + 1);
      });
    }
    school.dispose();
    expect(parts(scene)).toHaveLength(0);
    for (const count of disposed.values()) expect(count).toBe(1);
  });
});

describe("school placement", () => {
  const populations = (counts: ReadonlyArray<number>): SessionFeed =>
    ["local", "east", "west"].map((id, source) => ({
      id,
      health: { kind: "connected" },
      sessions: Array.from({ length: counts[source] ?? 0 }, (_, index) =>
        session(`radial-${String(index).padStart(3, "0")}`),
      ),
    }));

  test.each([
    { counts: [48, 48, 48], refill: false },
    { counts: [48, 48, 48], refill: true },
    { counts: [96, 32, 16], refill: false },
    { counts: [96, 32, 16], refill: true },
  ])("sources span the tank with $counts sessions, refill $refill", ({ counts, refill }) => {
    const { school } = schoolWith();
    try {
      if (refill) {
        school.applyModel(projectFeed(feed([session("departing")])));
        school.advance(0.3);
        school.applyModel(projectFeed(feed([])));
        school.advance(0.3);
        school.advance(0);
        expect(school.snapshotBodies()).toHaveLength(0);
      }
      const sources = populations(counts);
      school.applyModel(projectFeed(sources));
      const bodies = school.snapshotBodies();
      expect(bodies).toHaveLength(counts.reduce((total, count) => total + count, 0));
      const outerRadiusSquared = Math.max(
        ...bodies.map(({ position }) => position.x ** 2 + position.y ** 2),
      );
      const sourceByKey = new Map(
        projectFeed(sources).creatures.map((creature) => [creature.key, creature.sourceID]),
      );
      for (const source of sources) {
        const sourceBodies = bodies.filter((body) => sourceByKey.get(body.key) === source.id);
        const areas = sourceBodies.map(
          ({ position }) => (position.x ** 2 + position.y ** 2) / outerRadiusSquared,
        );
        const occupiedThirds = new Set(areas.map((area) => Math.min(2, Math.floor(area * 3))));
        expect(occupiedThirds, source.id).toEqual(new Set([0, 1, 2]));
        const quadrants = new Set(
          sourceBodies.map(({ position }) => (position.x >= 0 ? 1 : 0) + (position.y >= 0 ? 2 : 0)),
        );
        expect(quadrants, source.id).toEqual(new Set([0, 1, 2, 3]));
      }
    } finally {
      school.dispose();
    }
  });

  test("source reorder keeps body positions and publishes keys in their new species buckets", () => {
    const { school, scene } = schoolWith();
    try {
      const sources = populations([48, 48, 48]);
      school.applyModel(projectFeed(sources));
      school.advance(0.4);
      const before = new Map(school.snapshotBodies().map((body) => [body.key, body.position]));

      const reordered = projectFeed([...sources].reverse());
      school.applyModel(reordered);
      school.syncInstances();

      const after = new Map(school.snapshotBodies().map((body) => [body.key, body.position]));
      expect(after).toEqual(before);
      const keys = school.stats().buckets.flatMap((count, bucket) => {
        for (const mesh of bucketParts(scene, bucket)) {
          expect(mesh.count).toBe(bucket < 8 && count === 1 ? 2 : count);
        }
        expect(school.keyAt(bucket, count)).toBeUndefined();
        return Array.from({ length: count }, (_, slot) => {
          const key = school.keyAt(bucket, slot);
          const source = bucket < 8 ? "west" : bucket === 8 ? "east" : "local";
          expect(key?.split(":")[0]).toBe(source);
          return key;
        });
      });
      expect(keys).toHaveLength(reordered.creatures.length);
      expect(new Set(keys)).toEqual(new Set(reordered.creatures.map(({ key }) => key)));
    } finally {
      school.dispose();
    }
  });

  test("initial creature order does not change placement", () => {
    const first = schoolWith();
    const second = schoolWith();
    try {
      const model = projectFeed(populations([48, 48, 48]));
      first.school.applyModel(model);
      second.school.applyModel({ ...model, creatures: [...model.creatures].reverse() });
      const positions = (school: School) =>
        new Map(school.snapshotBodies().map((body) => [body.key, body.position]));
      expect(positions(second.school)).toEqual(positions(first.school));
    } finally {
      first.school.dispose();
      second.school.dispose();
    }
  });

  test("a later source spans the tank without relocating retained bodies", () => {
    const { school } = schoolWith();
    try {
      school.applyModel(projectFeed(populations([48, 48, 0])));
      const before = new Map(school.snapshotBodies().map((body) => [body.key, body.position]));

      const sources = populations([48, 48, 48]);
      const model = projectFeed(sources);
      school.applyModel(model);

      const bodies = school.snapshotBodies();
      const retained = new Map(
        bodies.filter((body) => before.has(body.key)).map((body) => [body.key, body.position]),
      );
      expect(retained).toEqual(before);
      const sourceByKey = new Map(
        model.creatures.map((creature) => [creature.key, creature.sourceID]),
      );
      const arrivals = bodies.filter((body) => sourceByKey.get(body.key) === "west");
      expect(arrivals).toHaveLength(48);
      const outerRadiusSquared = Math.max(
        ...bodies.map(({ position }) => position.x ** 2 + position.y ** 2),
      );
      const occupiedQuarters = new Set(
        arrivals.map(({ position }) =>
          Math.min(3, Math.floor(((position.x ** 2 + position.y ** 2) / outerRadiusSquared) * 4)),
        ),
      );
      const quadrants = new Set(
        arrivals.map(({ position }) => (position.x >= 0 ? 1 : 0) + (position.y >= 0 ? 2 : 0)),
      );
      expect(quadrants).toEqual(new Set([0, 1, 2, 3]));
      expect(occupiedQuarters).toEqual(new Set([0, 1, 2, 3]));
    } finally {
      school.dispose();
    }
  });
});

describe("school species buckets", () => {
  const speciesFeed = (): SessionFeed => [
    { id: "local", health: { kind: "connected" }, sessions: [session("a"), session("b")] },
    {
      id: "east",
      health: { kind: "connected" },
      sessions: [
        session("a", { status: "running", attention: { permissions: 1, questions: 0 } }),
        session("b"),
      ],
    },
    { id: "west", health: { kind: "connected" }, sessions: [session("a"), session("b")] },
  ];

  test("sources land in their species bucket with state", () => {
    const { school, scene } = schoolWith();
    school.applyModel(projectFeed(speciesFeed()));
    school.advance(0.4);
    school.syncInstances();

    const stats = school.stats();
    expect(stats.meshes).toBe(21);
    expect(stats.buckets.reduce((total, count) => total + count, 0)).toBe(6);
    expect(stats.buckets[8]).toBe(2);
    expect(stats.buckets[9]).toBe(2);
    expect(parts(scene)).toHaveLength(21);

    const friedKeys = Array.from({ length: 2 }, (_, slot) => school.keyAt(8, slot));
    const whiteKeys = Array.from({ length: 2 }, (_, slot) => school.keyAt(9, slot));
    expect(new Set(friedKeys)).toEqual(new Set(["east:a", "east:b"]));
    expect(new Set(whiteKeys)).toEqual(new Set(["west:a", "west:b"]));
    const fried = "east:a";
    const friedSlot = friedKeys.indexOf(fried);
    const whiteSlot = whiteKeys.indexOf("west:a");

    const friedMeshes = bucketParts(scene, 8);
    const friedState = attribute(friedMeshes[0]!, "fade");
    expect(friedState.array[friedSlot]).toBeGreaterThan(0);
    expect(attribute(friedMeshes[0]!, "energy").array[friedSlot]).toBeGreaterThan(0);
    expect(attribute(friedMeshes[0]!, "warm").array[friedSlot]).toBeGreaterThan(0);
    expect(attribute(friedMeshes[0]!, "emphasis").array[friedSlot]).toBe(0);
    expect(attribute(bucketParts(scene, 9)[0]!, "fade").array[whiteSlot]).toBeGreaterThan(0);

    school.setSelection(fried);
    school.syncInstances();
    expect(attribute(friedMeshes[0]!, "emphasis").array[friedSlot]).toBe(1);
    school.setSelection(undefined);
    school.syncInstances();
    expect(attribute(friedMeshes[0]!, "emphasis").array[friedSlot]).toBe(0);

    school.dispose();
  });

  test("specimen submits only the selected rows for all three species", () => {
    const { school, scene } = schoolWith();
    const sources = speciesFeed().map((source) => ({
      ...source,
      sessions: [
        ...source.sessions,
        ...Array.from({ length: 20 }, (_, index) =>
          session(`other-${index}`, {
            status: "running",
            attention: { permissions: 0, questions: 1 },
          }),
        ),
      ],
    }));
    school.applyModel(projectFeed(sources));
    school.advance(0.1);
    school.syncInstances();

    const moonBucket = school
      .stats()
      .buckets.findIndex((count, bucket) => bucket < 8 && count >= 3);
    expect(moonBucket).toBeGreaterThanOrEqual(0);
    for (const bucket of [moonBucket, 8, 9, moonBucket]) {
      const slot = 1;
      const key = school.keyAt(bucket, slot)!;
      school.setSelection(key);
      school.syncInstances();
      const board = bucketParts(scene, bucket);
      const before = board.map((mesh) => ({
        count: mesh.count,
        layers: mesh.layers.mask,
        matrix: mesh.instanceMatrix.array.slice(),
        version: mesh.instanceMatrix.version,
      }));
      const moon = bucket < 8;
      const expectBoardUnchanged = () => {
        for (const [part, mesh] of board.entries()) {
          expect(mesh.count).toBe(before[part]!.count);
          expect(mesh.layers.mask).toBe(before[part]!.layers);
          expect(mesh.instanceMatrix.array).toEqual(before[part]!.matrix);
          expect(mesh.instanceMatrix.version).toBe(before[part]!.version);
        }
      };
      expect(specimenParts(scene)).toHaveLength(0);
      const draw = () => {
        const meshes = specimenParts(scene);
        expect(meshes).toHaveLength(BUCKET_PARTS[bucket]!);
        expectBoardUnchanged();
        for (const [part, mesh] of meshes.entries()) {
          const original = board[part]!;
          expect(mesh.count).toBe(moon ? 2 : 1);
          expect(mesh.layers.isEnabled(0)).toBe(false);
          expect(mesh.material).toBe(original.material);
          expect(mesh.geometry.getIndex()).toBe(original.geometry.getIndex());
          expect(mesh.geometry.getAttribute("position")).toBe(
            original.geometry.getAttribute("position"),
          );
          const matrix = mesh.instanceMatrix.array;
          expect(rowOf(matrix, 0)).toEqual(rowOf(original.instanceMatrix.array, slot));
          for (const name of ["fade", "energy", "warm", "emphasis"]) {
            const copy = attribute(mesh, name);
            const source = attribute(original, name);
            expect(copy.array).not.toBe(source.array);
            expect(copy.array[0]).toBe(source.array[slot]);
            if (moon) expect(copy.array[1]).toBe(0);
          }
          if (moon) {
            expect(rowIsZeroScale(matrix, 1)).toBe(true);
            expect(mesh.geometry.morphAttributes.position).toBe(
              original.geometry.morphAttributes.position,
            );
            expect(mesh.morphTexture).not.toBe(original.morphTexture);
            const data = mesh.morphTexture?.source.data.data as Float32Array;
            const originalData = original.morphTexture?.source.data.data as Float32Array;
            expect(Array.from(data)).toEqual([1, originalData[slot * 2 + 1], 1, 0]);
          } else {
            expect(mesh.morphTexture).toBeNull();
          }
        }
      };
      expect(school.isolate(key, draw)).toBe(true);
      expectBoardUnchanged();
      expect(specimenParts(scene)).toHaveLength(0);
      expect(() =>
        school.isolate(key, () => {
          throw new Error("draw failed");
        }),
      ).toThrow("draw failed");
      expectBoardUnchanged();
      expect(specimenParts(scene)).toHaveLength(0);
    }
    expect(school.isolate("missing", () => expect.unreachable())).toBe(false);

    school.dispose();
    expect(parts(scene)).toHaveLength(0);
  });

  test("a lone static body keeps one slot without a moon morph sentinel", () => {
    const { school, scene } = schoolWith();
    school.applyModel(
      projectFeed([
        { id: "empty", health: { kind: "connected" }, sessions: [] },
        { id: "empty-two", health: { kind: "connected" }, sessions: [] },
        { id: "west", health: { kind: "connected" }, sessions: [session("only")] },
      ]),
    );
    school.advance(0.4);
    school.syncInstances();

    expect(school.stats().buckets[9]).toBe(1);
    expect(school.stats().renderCounts[9]).toBe(1);
    for (const mesh of bucketParts(scene, 9)) {
      expect(mesh.count).toBe(1);
      expect(mesh.morphTexture).toBeNull();
    }
    expect(attribute(bucketParts(scene, 9)[0]!, "fade").array[0]).toBeGreaterThan(0);

    school.dispose();
  });

  test("a settled body stays fully visible and can return mid-departure", () => {
    const { school } = schoolWith();
    const model = projectFeed(feed([session("returning")]));
    const presence = () => school.snapshotBodies()[0]?.presence;
    school.applyModel(model);
    school.advance(1);
    expect(presence()).toBe(1);
    school.advance(1 / 60);
    expect(presence()).toBe(1);

    school.applyModel(projectFeed(feed([])));
    school.advance(1 / 60);
    const fading = presence();
    expect(fading).toBeGreaterThan(0);
    expect(fading).toBeLessThan(1);
    school.applyModel(model);
    expect(presence()).toBe(fading);
    school.advance(1 / 60);
    expect(presence()).toBe(1);
    school.dispose();
  });

  test("replacement submits arrivals and fading departures in the same species bucket", () => {
    const { school, scene } = schoolWith();
    const cohort = (prefix: string): SessionFeed => [
      { id: "local", health: { kind: "connected" }, sessions: [] },
      {
        id: "east",
        health: { kind: "connected" },
        sessions: Array.from({ length: 40 }, (_, index) => session(`${prefix}-${index}`)),
      },
    ];
    const first = projectFeed(cohort("old"));
    const next = projectFeed(cohort("new"));
    const expectSubmitted = (keys: ReadonlyArray<string>) => {
      for (const mesh of bucketParts(scene, 8)) expect(mesh.count).toBe(keys.length);
      const submitted = Array.from({ length: keys.length }, (_, slot) => school.keyAt(8, slot));
      expect(new Set(submitted)).toEqual(new Set(keys));
      expect(school.keyAt(8, keys.length)).toBeUndefined();
    };

    try {
      school.applyModel(first);
      school.advance(0.3);
      school.syncInstances();
      expectSubmitted(first.creatures.map(({ key }) => key));

      school.applyModel(next);
      school.advance(0.1);
      school.syncInstances();
      expectSubmitted([...first.creatures, ...next.creatures].map(({ key }) => key));

      school.advance(0.3);
      school.advance(0);
      school.syncInstances();
      expectSubmitted(next.creatures.map(({ key }) => key));
    } finally {
      school.dispose();
    }
  });

  test("species assets and attributes survive resize, retiring attributes once", () => {
    const spotted = new THREE.Texture();
    const counts = new Map<object, number>();
    const track = (
      resource: THREE.BufferGeometry | THREE.Material | THREE.Texture | THREE.BufferAttribute,
    ): void => {
      if (counts.has(resource)) return;
      counts.set(resource, 0);
      resource.addEventListener("dispose", () => {
        counts.set(resource, (counts.get(resource) ?? 0) + 1);
      });
    };
    const { school, scene } = schoolWith(spotted);
    school.applyModel(projectFeed(speciesFeed()));
    school.advance(0.4);
    school.syncInstances();

    const fried = bucketParts(scene, 8)[0]!;
    const geometry = fried.geometry;
    const material = Array.isArray(fried.material) ? fried.material[0]! : fried.material;
    const firstAttribute = attribute(fried, "fade");
    track(geometry);
    track(material);
    track(firstAttribute);
    track(spotted);
    const moonBucket = school.stats().buckets.findIndex((count) => count > 0);
    const specimenResources = new Set<
      THREE.BufferGeometry | THREE.Texture | THREE.BufferAttribute
    >();
    for (const key of [school.keyAt(moonBucket, 0)!, "east:a", "west:a"]) {
      expect(
        school.isolate(key, () => {
          for (const mesh of specimenParts(scene)) {
            specimenResources.add(mesh.geometry);
            specimenResources.add(mesh.instanceMatrix);
            if (mesh.morphTexture !== null) specimenResources.add(mesh.morphTexture);
          }
        }),
      ).toBe(true);
    }
    for (const resource of specimenResources) track(resource);

    const many = Array.from({ length: 200 }, (_, index) => session(`many-${index}`));
    school.applyModel(projectFeed(feed(many)));
    school.syncInstances();
    expect(school.stats().meshes).toBe(21);
    expect(counts.get(firstAttribute)).toBe(1);
    expect(counts.get(geometry)).toBe(0);
    expect(counts.get(material)).toBe(0);
    expect(counts.get(spotted)).toBe(0);
    expect(parts(scene).some(isSpecimen)).toBe(false);
    for (const resource of specimenResources) expect(counts.get(resource)).toBe(1);

    const secondAttribute = attribute(bucketParts(scene, 8)[0]!, "fade");
    expect(secondAttribute).not.toBe(firstAttribute);
    track(secondAttribute);
    const crowded = Array.from({ length: 600 }, (_, index) => session(`crowded-${index}`));
    school.applyModel(projectFeed(feed(crowded)));
    school.syncInstances();
    expect(counts.get(secondAttribute)).toBe(1);
    expect(counts.get(geometry)).toBe(0);
    expect(counts.get(material)).toBe(0);

    school.dispose();
    expect(counts.get(geometry)).toBe(1);
    expect(counts.get(material)).toBe(1);
    expect(counts.get(spotted)).toBe(1);
    for (const count of counts.values()) expect(count).toBe(1);
  });
});
