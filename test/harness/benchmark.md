# Run the habitat benchmark

1. From the Weave worktree at the commit you want to measure, run:

   ```sh
   bun install --frozen-lockfile
   bun run dev --host 127.0.0.1 --port 4175 --strictPort
   ```

2. Open [the 100-creature quick run](http://127.0.0.1:4175/test/harness/benchmark.html?count=100&warmupMs=1000&sampleMs=2000) in a WebGPU browser. Use a content viewport of 1280 × 900 CSS pixels, device pixel ratio 1, and 100% zoom for a 960 × 640 drawing buffer. Keep the tab in front and the full canvas in view. Closing the browser's developer tools during the sample helps keep the viewport stable.
3. Open [the full sweep](http://127.0.0.1:4175/test/harness/benchmark.html). The page runs 10, 50, 100, 250, 500, and 1000 creatures in order. Each case initializes a fresh `HabitatScene`, warms up for 3000 ms, and measures for at least 5000 ms. For one count, pass `count` with any of those values. `warmupMs` and `sampleMs` override the durations.
4. Wait for **Benchmark complete** and save the JSON below the canvas. For automated readout, wait for `#results[data-state="complete"]` or `#results[data-state="error"]`, then parse the element's `textContent`. An error state retains any successful results from the sweep.
5. To inspect a species, follow **Inspect moon**, **Inspect fried egg**, or **Inspect white spotted**. Each page starts one full-size animal and opens the real specimen view in the top-right of the canvas. Wait for `#aperture[data-visible="true"]` before inspecting it. Inspection does not collect timing samples.

## Measure inspection in a crowded tank

Set the viewport to 1920 × 1200 CSS pixels at DPR 2 and 100% zoom. Open the [1000-creature inspection run](http://127.0.0.1:4175/test/harness/benchmark.html?count=1000&case=inspect&fullscreen=1). The renderer caps the pixel ratio at 1.5, so expect a 2880 × 1800 drawing buffer.

`fullscreen=1` fills the viewport without scrolling. The 320 × 280 CSS pixel aperture sits 80 pixels from the top and 20 pixels from the right. The page hides the controls and results. Wait for the terminal `data-state` in step 4, then read `JSON.parse(document.querySelector("#results").textContent)`.

`case=inspect` works with any count or the full sweep. The first warmup callback measures the tank alone. The page then selects the first fried egg and opens its specimen view. Every sampled frame must show the aperture and exceed `inspection.tankRenderCalls`. `inspection.missingFrames` counts failures.

The timed callback calls `pickAt` along a moving path on the first sampled frame and at least 90 ms apart after that. `cpuMs` includes this work. `inspection` reports `picks`, `hits`, and the `pickMs` distribution. Omit `case=inspect` for the tank alone. The separate `inspect=species` mode in step 5 remains untimed.

## Read the results

- `intervalMs` is the unclamped interval between consecutive renderer animation callbacks. The page calculates `fps` from those intervals. Display refresh and browser scheduling affect both.
- `cpuMs` brackets the synchronous `HabitatScene` callback, including simulation, instance updates, and render submission. It excludes callback bookkeeping and does not wait for the GPU. The page reports minimum, mean, nearest-rank p50, p95, p99, and maximum for each distribution.
- `renderCalls`, `drawCalls`, and `triangles` come from the actual Three.js renderer for each sampled frame. `noWorkFrames` must be zero. `activeBodies` counts bodies in render buckets at the end of the sample. `submittedSlots` can be higher because a moon phase bucket with one body uses an invisible padding slot. The counters do not measure how many animals contributed visible pixels.
- `backend`, `adapterInfo`, `samples`, and `environment` describe the renderer and browser. The page rejects a hidden tab, a clipped canvas, a viewport resize, and WebGPU errors reported by Three.js during the sample. Adapter details depend on what the browser exposes. Record the browser version, GPU, driver, and hardware or software backend separately, for example from `chrome://gpu`.
- `school`, `cycle`, and `memory` are end-of-run scene snapshots. `cycle` describes the last completed simulation window. The memory counts cover Three.js resources and estimates, not driver memory.

The page uses a stable mix of three sources with running sessions, idle sessions, attention, and parent links. It uses the production feed projection for seeds and density scaling. Timed runs exclude feed updates, RPC, and React. Vite serves the page in development and the normal production build excludes it.

For comparisons, keep the browser, adapter, viewport, pixel ratio, motion preference, display refresh, and durations fixed. Alternate the two commits across at least five runs per side. Report the median and range across runs. Keep profiling separate from the samples you report.
