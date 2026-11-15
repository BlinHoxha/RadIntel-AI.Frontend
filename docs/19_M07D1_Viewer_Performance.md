# M07D-1 viewer performance record

Task RI-M07D1, November 2026. Engineering evidence for the synthetic viewer proof only. Every number below is **synthetic demo-mode viewer performance** on one reference laptop: images come from the in-browser MSW synthetic API, so no backend, network or archive latency is included. Nothing here is backend/API performance, clinical acceptance, diagnostic approval or production readiness. Clinical acceptance is M07D-2.

## Owner decisions applied (14 November 2026)

- Budgets (provisional engineering targets): warm first image ≤ 5 s; slice switch p95 ≤ 500 ms over 100 switches, cached and uncached separately; image cache ≤ 64 MiB; incremental JS heap ≤ 250 MiB after a 100-slice study; no sustained upward memory trend over 20 open/close cycles; at most 2 image requests in flight and 32 queued. Cold start is reported without a threshold.
- U1: benchmark in synthetic demo mode; the API rate limit (120 clinical requests per minute per user) is not changed. U2: all 10 warm runs, median, maximum and runs over 5 s are reported; no p95 is claimed from 10 runs. U3: memory-trend rule below. U4: owner laptop on AC power in Balanced mode; conditions recorded in every result. U5: the owner re-runs the benchmark before approving the commit. U6: Claude implements, Codex reviews.
- A budget miss is a finding; budgets, definitions and assertions are not changed to make a run pass ([budgets](../e2e-viewer-perf/budgets.ts)).

## What changed

- **Selected-image loading.** OHIF 3.11.1 enables Cornerstone's `stackContextPrefetch` on every stack viewport. After its first two neighbours it keeps loading until a quarter of the image cache is full (the whole 100-slice series) and adds 10 images ahead on each step; `maxImagesToPrefetch` does not bound it. The [adapter](../viewer/bootstrap.js) sets its context window to zero before OHIF enables it (so it never queues a request and never reaches its cache-fill step), then disables it and drops queued prefetch requests. Now only images the main viewport shows are requested, plus OHIF's first image and the series thumbnail.
- **Prefetch limit setting.** `maxNumRequests.prefetch: 0` in [config](../viewer/config.js) was silently treated as unset by OHIF, which used 5; it is now 1, the effective minimum. The parent transport's limit of 2 in flight, which always applied, is unchanged.
- **Lazy initialization** was already in place and is now asserted: the `ViewerProof` module is a React `lazy` import and the viewer iframe exists only after Open. The benchmark checks that no request reaches the viewer host and the module is not fetched before Open.
- **Bounds.** The parent [transport](../src/features/imaging/viewerTransport.ts) already allowed 2 frame reads in flight and rejected a 33rd queued read; a unit test now covers the queue limit as well as the in-flight limit.
- **Instrumentation.** Performance marks only, kept in each page's own timeline and capped at 256 entries: `radintel:viewer-open`, `radintel:viewer-navigate`, `radintel:viewer-disposed` in the parent; `radintel:image-rendered` (with the planned image index) in the viewer frame when its main viewport renders. No analytics, reporting, storage or network use.
- **Fixture.** `PERF100`: one CT series of 100 slices, 64×64, 2 mm apart, each slice's pixels distinct. Shown for CT chest only in builds with `VITE_VIEWER_BENCHMARK_FIXTURE=PERF100` (the benchmark); ordinary demo builds are unchanged. Existing fixture bytes and hashes are unchanged ([manifest](../viewer/fixtures.lock.json)).

## Evaluated and not adopted

Measured on Chrome 157 with the same harness, 14–15 November, on battery power (outside U4, so indicative only; the decision does not rest on these numbers alone, see the reference runs):

| Option                              | Warm first image, median | Image requests per open | Slice switch p95, uncached / cached |
| ----------------------------------- | ------------------------ | ----------------------- | ----------------------------------- |
| Displayed images only (adopted)     | 957 ms                   | 2–3                     | 31 / 31 ms                          |
| Bounded neighbour prefetch ±1       | 940 ms                   | 3–5                     | 31 / 30 ms                          |
| Bounded neighbour prefetch ±2       | 1364 ms                  | 3–7                     | 30 / 29 ms                          |
| `enableStudyLazyLoad: true`         | 1263 ms (cold 4301 ms)   | 2–3                     | 36 / 33 ms                          |
| `enableStudyLazyLoad: false` (kept) | 924 ms (cold 2469 ms)    | 2–3                     | 34 / 32 ms                          |

Neighbour prefetch gave no slice-switch benefit in demo mode and ±2 slowed the first image; study lazy loading slowed first image and cold start. Neither is adopted. Prefetch may matter once real backend latency is measured; that needs a separate backend-capable benchmark task (U1).

## Benchmark definitions

Run with `npm run test:perf:viewer` ([config](../playwright.viewer-perf.config.ts), [suite](../e2e-viewer-perf/perf.spec.ts), [harness](../e2e-viewer-perf/harness.ts)). The viewer proof is enabled only in development builds, so the parent app runs on the Vite dev server; the OHIF viewer is the pinned production bundle. Each test uses a fresh browser profile. Times are epoch differences between the parent's mark and the viewer frame's render mark (same machine clock).

- **Cold:** first open in a fresh profile after server start. Reported only.
- **Warm first image:** 10 further opens in the same profile, from Open to the main viewport rendering slice 1.
- **Slice switch:** from the parent's navigate request to the main viewport rendering that slice. Uncached pass: slices 2–100, each shown for the first time (99 switches, all a 100-slice study allows). Cached pass: back to slice 1 and forward once (100 switches over loaded slices). p95 is nearest-rank.
- **Incremental memory:** post-GC JS heap of page plus viewer frame (Chrome DevTools Protocol `Performance.getMetrics` after 3 `HeapProfiler.collectGarbage` passes) after the uncached and cached passes, minus before Open. The viewer frame runs in the page's process in these browsers, so the page target covers both; a separate frame process would be measured and summed.
- **Open/close trend (U3):** warm-up cycle, then 20 cycles of open, first image, 10 slices forward, 10 back, close. Before every reading: frame removed, dispose mark seen, no request outstanding and none for 2 s, then 3 forced GCs 250 ms apart. Pass only if (a) least-squares slope ≤ 0.5 MiB per cycle, (b) mean of cycles 16–20 minus mean of cycles 1–5 ≤ 8 MiB, (c) highest reading minus baseline ≤ 32 MiB, (d) document and frame counts after cycle 20 equal baseline. Two sequences per browser; both must pass.
- **Network:** image requests in flight never above 2; no image requested twice; requests never more than 2 ahead of the slices displayed; no queue-full error. **Selected images by identity (RI-M07D1 review finding):** every image request is matched by SOP instance UID to the planned images the main viewport rendered (its `radintel:image-rendered` marks); at most one requested image per series may be one the main viewport did not render (OHIF's series thumbnail). Checked after each of the 10 warm opens, at open in the slice-switch test and over the whole navigation session; the requested order, rendered images and any not-displayed image are written to the result files.
- **Not measurable:** native memory, decoded-image memory, GPU memory, process memory and Web Worker heaps. Only JS heap is measured. A browser without forced GC or the required metrics reports "not measurable", never a pass.
- **Leak indicators:** document, frame, DOM node and event-listener counts are recorded with every trend reading. Only documents and frames are a pass rule (U3 rule d); nodes and listeners are reported for interpretation.
- **Reference conditions (U4):** each result records browser and version, OS, CPU, RAM, GPU, power scheme and AC state; a run not on AC power in Balanced mode is flagged as a failed condition.

## Review finding: rising node and listener counts (harness, fixed)

The first reference runs recorded DOM `Nodes` rising from 387 to 1967 and `JSEventListeners` from 210 to 410 over the 20 trend cycles, in baseline and final alike, while the JS heap stayed flat. Diagnosis (Chrome 157, 15 November): attached elements stayed at 185 per reading, so the extra nodes were detached; a heap snapshot after four cycles showed 149 detached nodes (the closed viewer's iframe and its parent panel: buttons, identity list) whose only retainer was a DevTools-protocol handle. The harness took an element handle on the viewer iframe on every open (to reach its frame) and never released it, which kept each closed viewer's subtree alive. Silencing OHIF's console logging did not change the counts; releasing the handle did: nodes and listeners then stayed constant across cycles (308 and 200 in a six-cycle check). The harness now disposes the handle immediately. This was a measurement artefact of the test tool, not viewer behaviour; the U3 thresholds are unchanged. A leak inside the viewer that does not detach DOM, or that lives outside the JS heap, would still not be visible to these indicators.

## Results

### Reference runs, 15 November 2026 (corrected harness)

Owner laptop on AC power, Windows Balanced scheme (both recorded as met in every result file): AMD Ryzen 7 5825U, 13.9 GB usable RAM, AMD Radeon integrated graphics (ANGLE Direct3D 11), Windows 11 Pro 10.0.26200, Chrome 157.0.8103.51, Edge 157.0.4341.60, viewport 1800×2600. **Baseline** = the original prefetch behaviour with only the timing marks added; **final** = this change. Both were measured with the harness as corrected after review (identity checks, released iframe handle). Raw results: [docs/perf](perf/) (`M07D1-2026-11-15-*.json`).

| Measure                                                            | Budget                      | Baseline Chrome                 | Baseline Edge                   | Final Chrome                | Final Edge                  |
| ------------------------------------------------------------------ | --------------------------- | ------------------------------- | ------------------------------- | --------------------------- | --------------------------- |
| Cold first image                                                   | none                        | 2552 ms                         | 2363 ms                         | 2807 ms                     | 2357 ms                     |
| Warm first image: median / max                                     | ≤ 5 s                       | 924 / 1710 ms                   | 1454 / 2781 ms                  | 1086 / 1634 ms              | 933 / 1065 ms               |
| Warm runs over 5 s                                                 | reported                    | 0 of 10                         | 0 of 10                         | 0 of 10                     | 0 of 10                     |
| Image requests per warm open (1 s after first image)               | —                           | 90–100                          | 90–100                          | 3 every run                 | 3 every run                 |
| Requested images the main viewport never rendered, per open        | ≤ 1 per series              | **98 every run (finding)**      | **90–98 (finding)**             | 1 (thumbnail, image 49)     | 1 (thumbnail, image 49)     |
| Requests at open (planned indices, in order)                       | —                           | 99, 98, 97, 49, 0, 1, … all 100 | 99, 98, 97, 0, 49, 1, … all 100 | 99, 0, 49 (rendered: 99, 0) | 99, 0, 49 (rendered: 99, 0) |
| Whole navigation session: every requested image rendered           | ≤ 1 per series not rendered | yes (all 100 shown eventually)  | yes                             | yes                         | yes                         |
| Images requested ahead of the displayed slices (max)               | ≤ 2                         | **98 (finding)**                | **98 (finding)**                | 2                           | 2                           |
| Slice switch, uncached: p50 / p95 / max                            | p95 ≤ 500 ms                | 31 / 38 / 46 ms ¹               | 30 / 31 / 32 ms ¹               | 30 / 32 / 45 ms             | 31 / 32 / 32 ms             |
| Slice switch, cached: p50 / p95 / max                              | p95 ≤ 500 ms                | 31 / 39 / 44 ms                 | 31 / 32 / 33 ms                 | 31 / 43 / 46 ms             | 31 / 32 / 57 ms             |
| Peak image requests in flight                                      | ≤ 2                         | 2                               | 2                               | 1                           | 1                           |
| Queue-full errors / images requested twice                         | 0 / 0                       | 0 / 0                           | 0 / 0                           | 0 / 0                       | 0 / 0                       |
| Incremental JS heap (100-slice study)                              | ≤ 250 MiB                   | 27.3 MiB                        | 27.3 MiB                        | 27.2 MiB                    | 27.2 MiB                    |
| Image cache setting                                                | ≤ 64 MiB                    | 64 MiB                          | 64 MiB                          | 64 MiB                      | 64 MiB                      |
| Trend seq. 1: slope / plateau / ceiling (MiB)                      | 0.5 / 8 / 32                | 0.04 / 0.55 / 0.96              | 0.04 / 0.53 / 0.93              | 0.03 / 0.49 / 0.83          | 0.03 / 0.48 / 0.80          |
| Trend seq. 2: slope / plateau / ceiling (MiB)                      | 0.5 / 8 / 32                | 0.04 / 0.56 / 0.93              | 0.04 / 0.57 / 0.94              | 0.03 / 0.47 / 0.80          | 0.03 / 0.52 / 0.86          |
| Trend (d): documents and frames after cycle 20 = baseline          | equal                       | 2 = 2                           | 2 = 2                           | 2 = 2                       | 2 = 2                       |
| Leak indicators, baseline B / cycle 1 / cycle 20: nodes, listeners | reported                    | 308/308/308, 200/200/200        | same                            | same                        | same                        |
| Viewer before Open (host / module requests)                        | 0 / 0                       | 0 / 0                           | 0 / 0                           | 0 / 0                       | 0 / 0                       |

¹ In the baseline most "uncached" slices had already been fetched by the background prefetch, so these are not true first fetches. In the final runs every slice is fetched only when shown.

Verdicts for the final runs on both browsers: every budget passes, the selected-image rule holds by identity on every open and over the whole session, and all four U3 trend rules pass in both sequences. Native, decoded-image, GPU, process and worker memory: not measurable. The baseline fails only the selected-image checks, which is the behaviour this task fixes. Cold first image and warm maxima vary between runs (the baseline Edge warm series rose to 2.8 s while background prefetch filled the cache); none approaches 5 s.

Earlier runs (14 November on battery, outside U4; 15 November with the uncorrected harness) gave the same picture and are not counted.

## Reproducing the benchmark (owner re-run, U5)

1. Plug in the laptop; set Windows power mode to Balanced; close other heavy applications.
2. In `C:\Users\blinh\source\repos\RadIntel-AI.Frontend` on branch `task/RI-M07D1-viewer-performance`, with the reviewed working tree unchanged:
   - `npm.cmd ci`
   - `npm.cmd run viewer:prepare` (only if `.tools/ohif/3.11.1` is missing)
   - `npm.cmd run test:perf:viewer` (Chrome and Edge, about 13 minutes; ports 5186 and 5194 must be free)
3. Results are written to `test-results\viewer-perf-results\` (one JSON per test and browser) and a summary line per test is printed. A missed budget fails the run as a finding; do not change budgets.
4. Report the printed lines, or the JSON files, to the task record.

## Limits

Demo mode measures the viewer and the in-browser synthetic API only. The 64×64 slices are far smaller than real CT (512×512), so memory and decode times here understate real studies. Results depend on the browser versions recorded. The pinned OHIF 3.11.1 internals used by the adapter (`stackContextPrefetch`, `imageLoadPoolManager`, the `CORNERSTONE_VIEWPORT_NEW_IMAGE_SET` and `CORNERSTONE_IMAGE_RENDERED` events) must be re-verified on any upgrade.
