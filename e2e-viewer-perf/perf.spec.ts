import { test, expect } from '@playwright/test';
import { BUDGETS } from './budgets';
import {
  closeViewer,
  enterDemo,
  environment,
  expectReferenceConditions,
  mean,
  median,
  mib,
  openViewer,
  parentMarkCount,
  percentile,
  readHeap,
  renderedIndices,
  selectedImageCheck,
  settleAfterClose,
  slope,
  step,
  trackNetwork,
  writeResult,
  type HeapReading,
} from './harness';

// M07D-1 benchmark (RI-M07D1). Each test runs in a fresh browser context (fresh profile).
// Results are written to test-results/viewer-perf-results/ and judged against BUDGETS with soft
// assertions, so every measurement is recorded even when a budget is missed (a finding).
const channelOf = (name: string) => name.replace('viewer-perf-', '');

test('first image: one cold run, then 10 warm runs', async ({ page, browser }, info) => {
  const channel = channelOf(info.project.name);
  const network = trackNetwork(page.context());
  await enterDemo(page);
  const env = await environment(page, browser.version(), channel);
  expectReferenceConditions(env);
  // Lazy initialization: before Open, neither the viewer module nor the viewer host is loaded.
  const beforeOpen = {
    viewerHostRequests: network.viewerHostRequests,
    viewerModuleRequests: network.viewerModuleRequests,
  };
  // Cold: fresh profile and HTTP cache, first open since the servers started. Reported only.
  network.reset();
  const cold = await openViewer(page);
  const coldFrames = network.frameRequests;
  await closeViewer(page);
  const warm: {
    firstImageMs: number;
    frameRequests: number;
    peakFrameInFlight: number;
    selectedImages: ReturnType<typeof selectedImageCheck>;
  }[] = [];
  for (let run = 0; run < BUDGETS.warmRuns; run++) {
    network.reset();
    const opened = await openViewer(page);
    // Let the open settle (thumbnail included) before matching requests to rendered images; the
    // first-image time is already taken from the marks.
    await page.waitForTimeout(1000);
    warm.push({
      firstImageMs: Math.round(opened.firstImageMs),
      frameRequests: network.frameRequests,
      peakFrameInFlight: network.peakFrameInFlight,
      selectedImages: selectedImageCheck(network.frameOrder, await renderedIndices(opened.frame)),
    });
    await closeViewer(page);
  }
  const values = warm.map((run) => run.firstImageMs);
  const exceeding = values.filter((value) => value > BUDGETS.warmFirstImageMs).length;
  const result = {
    test: 'first-image',
    environment: env,
    lazyInitialization: beforeOpen,
    cold: {
      firstImageMs: Math.round(cold.firstImageMs),
      frameRequests: coldFrames,
      threshold: 'none',
    },
    warm: {
      runs: warm,
      medianMs: median(values),
      maxMs: Math.max(...values),
      exceeding5s: exceeding,
      targetMs: BUDGETS.warmFirstImageMs,
      note: 'No p95 is claimed from 10 runs (owner decision U2).',
    },
  };
  console.log(writeResult('first-image', channel, result), JSON.stringify(result.warm));
  expect.soft(exceeding, 'warm runs over 5 s').toBe(0);
  expect(beforeOpen, 'nothing viewer-related loads before Open').toEqual({
    viewerHostRequests: 0,
    viewerModuleRequests: 0,
  });
  for (const run of warm) {
    expect
      .soft(run.peakFrameInFlight, 'image requests in flight')
      .toBeLessThanOrEqual(BUDGETS.maxFrameRequestsInFlight);
    expect
      .soft(run.selectedImages.pass, 'only rendered images plus one thumbnail per series')
      .toBe(true);
  }
});

test('slice switching (uncached and cached) and incremental memory', async ({
  page,
  browser,
}, info) => {
  const channel = channelOf(info.project.name);
  const network = trackNetwork(page.context());
  await enterDemo(page);
  const env = await environment(page, browser.version(), channel);
  expectReferenceConditions(env);
  const cdp = await page.context().newCDPSession(page);
  const before = await readHeap(page, cdp);
  network.reset();
  const { frame } = await openViewer(page);
  await page.waitForTimeout(1000);
  // Rendered planned indices, read after every step (the frame's marks are capped at 256).
  const rendered = new Set(await renderedIndices(frame));
  const atOpen = selectedImageCheck(network.frameOrder, rendered);
  const framesAtOpen = network.frameRequests;
  const imagesAtOpen = [...network.framesBySop.keys()].map((sop) => sop.split('.').pop());
  // Uncached pass: slices 2..100, each requested for the first time (99 switches).
  const uncached: number[] = [];
  // Selected-image loading: requests never run ahead of the displayed slice (the initial OHIF
  // image and the series thumbnail account for at most 2 extra requests).
  let maxAhead = 0;
  for (let index = 1; index < 100; index++) {
    uncached.push(await step(page, frame, 'Next', index));
    for (const shown of await renderedIndices(frame)) rendered.add(shown);
    maxAhead = Math.max(maxAhead, network.frameRequests - (index + 1));
  }
  const framesAfterUncached = network.frameRequests;
  // Cached pass: back to slice 1 and forward again (99 + 1 = 100 switches) over loaded slices.
  const cached: number[] = [];
  for (let index = 98; index >= 0; index--) {
    cached.push(await step(page, frame, 'Previous', index));
    for (const shown of await renderedIndices(frame)) rendered.add(shown);
  }
  cached.push(await step(page, frame, 'Next', 1));
  for (const shown of await renderedIndices(frame)) rendered.add(shown);
  const whole = selectedImageCheck(network.frameOrder, rendered);
  const framesAfterCached = network.frameRequests;
  const after = await readHeap(page, cdp);
  const duplicates = [...network.framesBySop.values()].filter((count) => count > 1).length;
  const incremental = before && after ? after.jsHeapUsedBytes - before.jsHeapUsedBytes : null;
  const queueFull = await page.getByText('The image request queue is full.').count();
  const summary = (values: number[]) => ({
    switches: values.length,
    p50Ms: Math.round(median(values)),
    p95Ms: Math.round(percentile(values, 95)),
    maxMs: Math.round(Math.max(...values)),
  });
  const result = {
    test: 'slice-switch-and-memory',
    environment: env,
    uncached: { ...summary(uncached), samplesMs: uncached.map(Math.round) },
    cached: { ...summary(cached), samplesMs: cached.map(Math.round) },
    network: {
      frameRequestsAtOpen: framesAtOpen,
      instanceNumbersRequestedAtOpen: imagesAtOpen,
      selectedImagesAtOpen: atOpen,
      selectedImagesWholeSession: whole,
      frameRequestsAfterUncachedPass: framesAfterUncached,
      frameRequestsAfterCachedPass: framesAfterCached,
      imagesRequestedMoreThanOnce: duplicates,
      maxRequestsAheadOfDisplayedSlices: maxAhead,
      peakFrameRequestsInFlight: network.peakFrameInFlight,
      queueFullErrors: queueFull,
      queuedNote:
        'The parent transport rejects a 33rd queued request (unit-tested); the queue is not externally observable.',
    },
    memory: {
      before,
      after,
      incrementalJsHeapMiB: incremental === null ? 'not measurable' : mib(incremental),
      notMeasurable: [
        'native memory',
        'decoded-image memory',
        'GPU memory',
        'process memory',
        'worker heaps',
      ],
    },
  };
  console.log(
    writeResult('slice-switch', channel, result),
    JSON.stringify({
      u: result.uncached.p95Ms,
      c: result.cached.p95Ms,
      mem: result.memory.incrementalJsHeapMiB,
    }),
  );
  expect
    .soft(percentile(uncached, 95), 'uncached p95')
    .toBeLessThanOrEqual(BUDGETS.sliceSwitchP95Ms);
  expect.soft(percentile(cached, 95), 'cached p95').toBeLessThanOrEqual(BUDGETS.sliceSwitchP95Ms);
  expect.soft(incremental, 'incremental heap measurable').not.toBeNull();
  if (incremental !== null)
    expect.soft(incremental, 'incremental heap').toBeLessThanOrEqual(BUDGETS.incrementalHeapBytes);
  expect
    .soft(network.peakFrameInFlight, 'image requests in flight')
    .toBeLessThanOrEqual(BUDGETS.maxFrameRequestsInFlight);
  expect.soft(queueFull, 'queue-full errors').toBe(0);
  expect.soft(maxAhead, 'requests ahead of the displayed slices').toBeLessThanOrEqual(2);
  expect.soft(duplicates, 'images requested twice').toBe(0);
  expect.soft(atOpen.pass, 'at open: only rendered images plus one thumbnail').toBe(true);
  expect.soft(whole.pass, 'whole session: only rendered images plus one thumbnail').toBe(true);
});

for (let sequence = 1; sequence <= BUDGETS.trend.sequences; sequence++)
  test(`open/close memory trend, sequence ${sequence}`, async ({ page, browser }, info) => {
    const channel = channelOf(info.project.name);
    const network = trackNetwork(page.context());
    await enterDemo(page);
    const env = await environment(page, browser.version(), channel);
    expectReferenceConditions(env);
    const cdp = await page.context().newCDPSession(page);
    const cycle = async () => {
      const { frame } = await openViewer(page);
      for (let index = 1; index <= 10; index++) await step(page, frame, 'Next', index);
      for (let index = 9; index >= 0; index--) await step(page, frame, 'Previous', index);
      const disposed = await parentMarkCount(page, 'radintel:viewer-disposed');
      await closeViewer(page);
      const clean = await settleAfterClose(page, network, disposed);
      return clean ? await readHeap(page, cdp) : null;
    };
    // Warm-up cycle, excluded from the trend; its post-cleanup reading is the baseline B.
    const baseline = await cycle();
    const readings: (HeapReading | null)[] = [];
    for (let index = 0; index < BUDGETS.trend.cycles; index++) readings.push(await cycle());
    const measurable = baseline !== null && readings.every((reading) => reading !== null);
    let verdict: Record<string, unknown> = { measurable };
    if (measurable) {
      const heap = readings.map((reading) => reading!.jsHeapUsedBytes);
      const growth = slope(heap);
      const plateau = mean(heap.slice(15)) - mean(heap.slice(0, 5));
      const ceiling = Math.max(...heap) - baseline!.jsHeapUsedBytes;
      const last = readings[readings.length - 1]!;
      verdict = {
        measurable,
        slopeMiBPerCycle: mib(growth),
        plateauMiB: mib(plateau),
        ceilingMiB: mib(ceiling),
        documentsBaselineVsCycle20: [baseline!.documents, last.documents],
        framesBaselineVsCycle20: [baseline!.frames, last.frames],
        pass: {
          a_slope: growth <= BUDGETS.trend.slopeBytesPerCycle,
          b_plateau: plateau <= BUDGETS.trend.plateauBytes,
          c_ceiling: ceiling <= BUDGETS.trend.ceilingBytes,
          d_documentsAndFrames:
            last.documents === baseline!.documents && last.frames === baseline!.frames,
        },
      };
    }
    const result = {
      test: 'open-close-trend',
      sequence,
      environment: env,
      baseline,
      readings,
      verdict,
      notMeasurable: [
        'native memory',
        'decoded-image memory',
        'GPU memory',
        'process memory',
        'worker heaps',
      ],
    };
    console.log(writeResult('trend-' + sequence, channel, result), JSON.stringify(verdict));
    expect.soft(measurable, 'all readings measurable').toBe(true);
    if (measurable) {
      const pass = verdict.pass as Record<string, boolean>;
      for (const [rule, ok] of Object.entries(pass)) expect.soft(ok, rule).toBe(true);
    }
  });
