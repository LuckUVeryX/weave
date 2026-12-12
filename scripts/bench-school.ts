import assert from "node:assert/strict";
import * as THREE from "three/webgpu";

import { Kreisel } from "../src/client/habitat/kreisel.ts";
import type { JellySpecies } from "../src/client/habitat/model.ts";
import { fixture } from "../test/harness/benchmark-fixture.ts";
import { School } from "../src/client/habitat/school.ts";
import { Water } from "../src/client/habitat/water.ts";

const SIZES = [100, 500, 1000];
const WARM_STEPS = 120;
const MEASURED_STEPS = 300;
const STEP_SECONDS = 1 / 60;

const timing = (samples: Array<number>) => {
  const sorted = samples.toSorted((a, b) => a - b);
  return {
    mean: samples.reduce((sum, ms) => sum + ms, 0) / samples.length,
    p50: sorted[Math.ceil(samples.length * 0.5) - 1],
    p95: sorted[Math.ceil(samples.length * 0.95) - 1],
  };
};

const benchmark = (size: number) => {
  const scene = new THREE.Scene();
  const kreisel = new Kreisel(scene);
  const water = new Water(kreisel);
  const school = new School({
    scene,
    water,
    count: size,
    reduced: false,
    clover: new THREE.Texture(),
    spotted: new THREE.Texture(),
  });

  try {
    const model = fixture(size);
    assert.equal(model.creatures.length, size);
    school.applyModel(model);

    const submissions = {
      moon: { creatures: 0, meshes: 0, triangles: 0 },
      "fried-egg": { creatures: 0, meshes: 0, triangles: 0 },
      "white-spotted": { creatures: 0, meshes: 0, triangles: 0 },
    };
    for (const { species } of model.creatures) submissions[species].creatures += 1;

    const meshes = scene.children.filter((object) => object instanceof THREE.InstancedMesh);
    const speciesLookupKey = (mesh: THREE.InstancedMesh) =>
      mesh.morphTexture === null ? mesh : "moon";
    const speciesByKey = new Map<ReturnType<typeof speciesLookupKey>, JellySpecies>();
    for (const species of ["moon", "fried-egg", "white-spotted"] as const) {
      const creature = model.creatures.find((creature) => creature.species === species);
      assert(creature, `Missing ${species} in roster`);
      school.setSelection(creature.key);
      school.syncInstances();
      for (const mesh of meshes) {
        const emphasis = mesh.geometry.getAttribute("emphasis");
        if (!emphasis.array.subarray(0, mesh.count).includes(1)) continue;
        const key = speciesLookupKey(mesh);
        const previous = speciesByKey.get(key);
        assert(
          previous === undefined || previous === species,
          `Mesh shared by species: ${species}`,
        );
        speciesByKey.set(key, species);
      }
    }
    school.setSelection(undefined);

    const advanceMs = [];
    const publishMs = [];
    for (let step = 0; step < WARM_STEPS; step += 1) {
      kreisel.advance(STEP_SECONDS);
      water.advance(STEP_SECONDS);
      school.advance(STEP_SECONDS);
      school.syncInstances();
    }

    const before = school.snapshotBodies();
    const matrixBefore = new Map(
      meshes.map(({ instanceMatrix }) => [
        instanceMatrix,
        { version: instanceMatrix.version, first: instanceMatrix.array.slice(0, 16) },
      ]),
    );
    for (let step = 0; step < MEASURED_STEPS; step += 1) {
      kreisel.advance(STEP_SECONDS);
      water.advance(STEP_SECONDS);
      const start = performance.now();
      school.advance(STEP_SECONDS);
      const advanced = performance.now();
      school.syncInstances();
      const published = performance.now();
      advanceMs.push(advanced - start);
      publishMs.push(published - advanced);
    }

    const stats = school.stats();
    const after = new Map(school.snapshotBodies().map((body) => [body.key, body]));
    const instanceKeys = new Set<string>();
    for (const [bucket, count] of stats.buckets.entries()) {
      for (let slot = 0; slot < count; slot += 1) {
        const key = school.keyAt(bucket, slot);
        assert(key !== undefined && !instanceKeys.has(key), `Invalid slot ${bucket}:${slot}`);
        instanceKeys.add(key);
      }
    }
    assert.equal(before.length, size);
    assert.equal(after.size, size);
    assert.equal(instanceKeys.size, size);
    for (const { key, position } of before) {
      const body = after.get(key);
      assert(body?.present && instanceKeys.has(key), `Missing ${key}`);
      assert.equal(body.presence, 1, `Incomplete arrival for ${key}`);
      const { x, y, z } = body.position;
      assert([x, y, z].every(Number.isFinite), `Non-finite position for ${key}`);
      assert(x !== position.x || y !== position.y || z !== position.z, `No motion for ${key}`);
    }

    for (const [index, mesh] of meshes.entries()) {
      assert.equal(mesh.visible, mesh.count > 0, `Mesh ${index} visibility disagrees with count`);
      if (!mesh.visible) continue;
      const species = speciesByKey.get(speciesLookupKey(mesh));
      assert(species, `No species for mesh ${index}`);
      const submission = submissions[species];
      if (species !== "moon") assert.equal(mesh.count, submission.creatures, species);
      const { geometry, instanceMatrix, material } = mesh;
      const previous = matrixBefore.get(instanceMatrix);
      assert(previous && instanceMatrix.version > previous.version, `Stale mesh ${index}`);
      assert(
        previous.first.some((value, offset) => value !== instanceMatrix.array[offset]),
        `Unchanged transform in mesh ${index}`,
      );
      assert(mesh.count <= instanceMatrix.count, `Mesh ${index} exceeds its instance capacity`);
      assert(
        instanceMatrix.array.subarray(0, mesh.count * 16).every(Number.isFinite),
        `Non-finite matrix in mesh ${index}`,
      );
      assert(!Array.isArray(material) && material.visible, `Unexpected material in mesh ${index}`);
      const elements = geometry.index?.count ?? geometry.getAttribute("position").count;
      const { start, count } = geometry.drawRange;
      const trianglesPerInstance = (Math.min(elements, start + count) - start) / 3;
      assert(
        Number.isInteger(trianglesPerInstance) && trianglesPerInstance > 0,
        `Invalid triangle draw range in mesh ${index}`,
      );
      submission.meshes += 1;
      submission.triangles += trianglesPerInstance * mesh.count;
    }
    for (const [species, submission] of Object.entries(submissions)) {
      assert(submission.triangles > 0, `No submitted triangles for ${species}`);
    }

    return {
      size,
      stepSeconds: STEP_SECONDS,
      warmSteps: WARM_STEPS,
      measuredSteps: MEASURED_STEPS,
      advanceMs: timing(advanceMs),
      publishMs: timing(publishMs),
      submissions,
    };
  } finally {
    school.dispose();
    kreisel.dispose();
  }
};

const args = Bun.argv.slice(2);
const size = SIZES.find((size) => String(size) === args[0]);
assert(
  args.length === 0 || (args.length === 1 && size !== undefined),
  "Usage: bun scripts/bench-school.ts [100|500|1000]",
);
for (const population of size === undefined ? SIZES : [size]) {
  console.log(JSON.stringify(benchmark(population)));
}
