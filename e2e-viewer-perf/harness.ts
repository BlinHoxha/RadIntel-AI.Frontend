import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import {
  expect,
  type BrowserContext,
  type CDPSession,
  type Frame,
  type Page,
} from '@playwright/test';
import { demoContext } from '../viewer/synthetic.mjs';

// Shared helpers for the M07D-1 benchmark. Timing comes from performance marks: the parent marks
// 'radintel:viewer-open' and 'radintel:viewer-navigate', the viewer frame marks
// 'radintel:image-rendered' when its main viewport renders a planned image. Both sides are
// converted to epoch milliseconds (timeOrigin + startTime) on the same machine clock.

export const STUDY_LABEL = 'Chest Demo Alex Morgan';
const FRAME_URL = '/viewer-frames';
const MiB = 1024 * 1024;

export interface NetworkLog {
  frameRequests: number;
  frameInFlight: number;
  peakFrameInFlight: number;
  outstanding: number;
  viewerHostRequests: number;
  viewerModuleRequests: number;
  lastRequestAt: number;
  framesBySop: Map<string, number>;
  // SOP instance UIDs of image requests in the order they were sent.
  frameOrder: string[];
  reset(): void;
}

// Counts image (viewer-frames) requests and every request in the context, for in-flight peaks,
// selected-image loading evidence and the U3 quiet-network condition.
export function trackNetwork(context: BrowserContext): NetworkLog {
  const log: NetworkLog = {
    frameRequests: 0,
    frameInFlight: 0,
    peakFrameInFlight: 0,
    outstanding: 0,
    viewerHostRequests: 0,
    viewerModuleRequests: 0,
    lastRequestAt: Date.now(),
    framesBySop: new Map(),
    frameOrder: [],
    reset() {
      this.frameRequests = 0;
      this.peakFrameInFlight = this.frameInFlight;
      this.framesBySop = new Map();
      this.frameOrder = [];
    },
  };
  const open = new Set<unknown>();
  context.on('request', (request) => {
    log.lastRequestAt = Date.now();
    if (new URL(request.url()).port === '5186') log.viewerHostRequests++;
    if (request.url().includes('/ViewerProof')) log.viewerModuleRequests++;
    open.add(request);
    log.outstanding = open.size;
    if (request.url().endsWith(FRAME_URL) && request.method() === 'POST') {
      log.frameRequests++;
      log.frameInFlight++;
      log.peakFrameInFlight = Math.max(log.peakFrameInFlight, log.frameInFlight);
      const sop = (request.postDataJSON() as { sopInstanceUid?: string } | null)?.sopInstanceUid;
      if (sop) {
        log.framesBySop.set(sop, (log.framesBySop.get(sop) ?? 0) + 1);
        log.frameOrder.push(sop);
      }
    }
  });
  const done = (request: { url(): string; method(): string }) => {
    if (!open.delete(request)) return;
    log.outstanding = open.size;
    log.lastRequestAt = Date.now();
    if (request.url().endsWith(FRAME_URL) && request.method() === 'POST') log.frameInFlight--;
  };
  context.on('requestfinished', done);
  context.on('requestfailed', done);
  return log;
}

export async function enterDemo(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Explore demo workspace' }).click();
  await expect(page.getByRole('heading', { name: 'A clearer view of your day.' })).toBeVisible();
  await page.getByRole('link', { name: 'Study worklist', exact: true }).click();
  await page.getByRole('button', { name: 'Open study: ' + STUDY_LABEL }).click();
  await page.locator('.study-link').first().click();
  await expect(page.getByRole('button', { name: 'Open synthetic viewer proof' })).toBeVisible();
}

const iframe = (page: Page) => page.locator('iframe[title="Synthetic OHIF viewer"]');

export async function viewerFrame(page: Page): Promise<Frame> {
  const handle = await iframe(page).elementHandle({ timeout: 60000 });
  const frame = await handle?.contentFrame();
  // Release the element handle at once: an undisposed handle keeps the closed viewer's iframe
  // and panel alive (seen as rising DOM node and listener counts across open/close cycles).
  await handle?.dispose();
  if (!frame) throw new Error('Viewer frame unavailable.');
  return frame;
}

// Epoch time of the newest parent mark with this name.
export async function lastParentMark(page: Page, name: string): Promise<number> {
  return page.evaluate((markName) => {
    const marks = performance.getEntriesByName(markName, 'mark');
    const last = marks[marks.length - 1];
    if (!last) throw new Error('Mark missing: ' + markName);
    return performance.timeOrigin + last.startTime;
  }, name);
}

export async function parentMarkCount(page: Page, name: string) {
  return page.evaluate((markName) => performance.getEntriesByName(markName, 'mark').length, name);
}

// Waits inside the viewer frame for the first render of planned image `index` after `after`
// (epoch ms) and returns its epoch time. Accuracy does not depend on this polling interval.
export async function renderedAfter(frame: Frame, index: number, after: number) {
  return frame.evaluate(
    ({ index, after }) =>
      new Promise<number>((resolve, reject) => {
        const deadline = Date.now() + 30000;
        const check = () => {
          const hit = performance
            .getEntriesByName('radintel:image-rendered', 'mark')
            .map((entry) => ({
              at: performance.timeOrigin + entry.startTime,
              index: (entry as PerformanceMark).detail?.index,
            }))
            .find((entry) => entry.index === index && entry.at >= after);
          if (hit) resolve(hit.at);
          else if (Date.now() > deadline)
            reject(new Error('Render of image ' + index + ' not seen.'));
          else setTimeout(check, 10);
        };
        check();
      }),
    { index, after },
  );
}

// Planned image indices the viewer frame's main viewport has rendered (from its marks).
export async function renderedIndices(frame: Frame): Promise<number[]> {
  return frame.evaluate(() =>
    performance
      .getEntriesByName('radintel:image-rendered', 'mark')
      .map((entry) => (entry as PerformanceMark).detail?.index as number),
  );
}

// PERF100 is one series ordered by position, so the planned display index equals the fixture
// index; checked here rather than assumed.
const perf = demoContext('PERF100', '00000000-0000-4000-8000-000000000000').instances;
const positionsAscend = perf.every(
  (entry, index) =>
    index === 0 || entry.imagePositionPatient![2] > perf[index - 1].imagePositionPatient![2],
);
const indexOfSop = new Map(perf.map((entry, index) => [entry.sopInstanceUid, index]));
const seriesOfSop = new Map(perf.map((entry) => [entry.sopInstanceUid, entry.seriesInstanceUid]));

// Selected-image rule (scope item 2): every requested image is one the main viewport rendered,
// except at most one image per series (OHIF's series thumbnail). Identity is matched by SOP
// instance UID against the rendered planned indices.
export function selectedImageCheck(requestOrder: string[], rendered: Iterable<number>) {
  const shown = new Set(rendered);
  const requested = requestOrder.map((sop) => indexOfSop.get(sop) ?? -1);
  const notDisplayed = requestOrder.filter((sop) => !shown.has(indexOfSop.get(sop) ?? -1));
  const perSeries = new Map<string, Set<string>>();
  for (const sop of notDisplayed) {
    const series = seriesOfSop.get(sop) ?? 'unknown';
    perSeries.set(series, (perSeries.get(series) ?? new Set()).add(sop));
  }
  const unknown = requested.filter((index) => index < 0).length;
  const pass =
    positionsAscend && unknown === 0 && [...perSeries.values()].every((set) => set.size <= 1);
  return {
    requestedIndicesInOrder: requested,
    renderedIndices: [...shown].sort((a, b) => a - b),
    notDisplayedIndices: [...new Set(notDisplayed.map((sop) => indexOfSop.get(sop)))],
    allowedNotDisplayedPerSeries: 1,
    unknownRequests: unknown,
    pass,
  };
}

export async function openViewer(page: Page) {
  await page.getByRole('button', { name: 'Open synthetic viewer proof' }).click();
  const opened = await lastParentMark(page, 'radintel:viewer-open');
  const frame = await viewerFrame(page);
  const firstImage = await renderedAfter(frame, 0, opened);
  await expect(page.getByTestId('viewer-slice')).toHaveText('1 of 100', { timeout: 30000 });
  return { frame, firstImageMs: firstImage - opened };
}

export async function closeViewer(page: Page) {
  await page.getByRole('button', { name: 'Close viewer proof' }).click();
  await expect(iframe(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open synthetic viewer proof' })).toBeVisible();
}

// One slice step through the parent's own control; latency is navigate mark to frame render.
export async function step(
  page: Page,
  frame: Frame,
  direction: 'Next' | 'Previous',
  target: number,
) {
  await page.getByRole('button', { name: direction + ' slice' }).click();
  const requested = await lastParentMark(page, 'radintel:viewer-navigate');
  const rendered = await renderedAfter(frame, target, requested);
  await expect(page.getByTestId('viewer-slice')).toHaveText(target + 1 + ' of 100', {
    timeout: 30000,
  });
  return rendered - requested;
}

export interface HeapReading {
  jsHeapUsedBytes: number;
  documents: number;
  frames: number;
  nodes: number;
  jsEventListeners: number;
  viewerFrameSeparateProcess: boolean;
}

// Post-GC JS heap and leak indicators via the Chrome DevTools Protocol. If the viewer frame runs
// in its own process its target is measured too and summed. Returns null when forced GC or a
// required metric is unavailable: the caller reports "not measurable", never a pass.
export async function readHeap(page: Page, cdp: CDPSession): Promise<HeapReading | null> {
  const sessions: CDPSession[] = [cdp];
  let separate = false;
  const child = page.frames().find((frame) => frame.url().includes(':5186/'));
  if (child) {
    try {
      sessions.push(await page.context().newCDPSession(child));
      separate = true;
    } catch {
      // Same process as the page: the page target's metrics already include the frame.
    }
  }
  try {
    for (let pass = 0; pass < 3; pass++) {
      for (const session of sessions) await session.send('HeapProfiler.collectGarbage');
      await page.waitForTimeout(250);
    }
    const totals = { JSHeapUsedSize: 0, Documents: 0, Frames: 0, Nodes: 0, JSEventListeners: 0 };
    for (const session of sessions) {
      await session.send('Performance.enable');
      const { metrics } = await session.send('Performance.getMetrics');
      for (const key of Object.keys(totals) as (keyof typeof totals)[]) {
        const metric = metrics.find((item) => item.name === key);
        if (!metric || !Number.isFinite(metric.value)) return null;
        totals[key] += metric.value;
      }
    }
    return {
      jsHeapUsedBytes: totals.JSHeapUsedSize,
      documents: totals.Documents,
      frames: totals.Frames,
      nodes: totals.Nodes,
      jsEventListeners: totals.JSEventListeners,
      viewerFrameSeparateProcess: separate,
    };
  } catch {
    return null;
  } finally {
    for (const session of sessions.slice(1)) await session.detach().catch(() => undefined);
  }
}

// U3 cleanup: frame removed and disposed, no image request in flight, 2 s without any request.
export async function settleAfterClose(page: Page, network: NetworkLog, disposedBefore: number) {
  await expect(iframe(page)).toHaveCount(0);
  await expect
    .poll(() => parentMarkCount(page, 'radintel:viewer-disposed'), { timeout: 10000 })
    .toBeGreaterThan(disposedBefore);
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (
      network.frameInFlight === 0 &&
      network.outstanding === 0 &&
      Date.now() - network.lastRequestAt >= 2000
    )
      return true;
    await page.waitForTimeout(100);
  }
  return false;
}

export const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
// Nearest-rank percentile.
export const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
};
export const slope = (values: number[]) => {
  const n = values.length;
  const meanX = (n + 1) / 2;
  const meanY = values.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  values.forEach((y, i) => {
    num += (i + 1 - meanX) * (y - meanY);
    den += (i + 1 - meanX) ** 2;
  });
  return num / den;
};
export const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
export const mib = (bytes: number) => Math.round((bytes / MiB) * 100) / 100;

function command(text: string) {
  try {
    return execSync(text, { encoding: 'utf8', timeout: 20000, windowsHide: true }).trim();
  } catch {
    return 'unavailable';
  }
}

// Reference-machine conditions recorded with every result (U4).
export async function environment(page: Page, browserVersion: string, channel: string) {
  const gpu = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    return info && gl ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : 'unavailable';
  });
  const windows = process.platform === 'win32';
  return {
    recordedAt: new Date().toISOString(),
    mode: 'synthetic demo mode (MSW in-browser API, parent on Vite dev server, pinned OHIF production bundle); not backend/API performance',
    fixture: 'PERF100',
    browser: channel,
    browserVersion,
    os: os.version() + ' ' + os.release(),
    cpu: os.cpus()[0]?.model.trim() ?? 'unavailable',
    logicalCpus: os.cpus().length,
    totalMemoryGiB: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    gpu,
    powerScheme: windows ? command('powercfg /getactivescheme') : 'unavailable',
    onAcPower: windows
      ? command(
          'powershell -NoProfile -Command "(Get-CimInstance -ClassName BatteryStatus -Namespace root/wmi -ErrorAction SilentlyContinue | Select-Object -First 1).PowerOnline"',
        )
      : 'unavailable',
    viewport: '1800x2600',
  };
}

// U4 reference conditions: on AC power and in the Balanced power scheme. A run outside them is
// recorded but flagged, so it can never count as reference evidence.
export function expectReferenceConditions(env: Awaited<ReturnType<typeof environment>>) {
  expect.soft(env.onAcPower, 'reference run on AC power (owner decision U4)').toBe('True');
  expect
    .soft(env.powerScheme, 'reference run in Balanced power mode (owner decision U4)')
    .toContain('(Balanced)');
}

export function writeResult(name: string, channel: string, result: unknown) {
  const folder = join('test-results', 'viewer-perf-results');
  mkdirSync(folder, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = join(folder, `${stamp}-${channel}-${name}.json`);
  writeFileSync(file, JSON.stringify(result, null, 2) + '\n');
  return file;
}
