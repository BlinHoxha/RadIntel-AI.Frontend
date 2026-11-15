// M07D-1 provisional engineering budgets, exactly as approved by the owner on 14 November 2026
// (task RI-M07D1, decisions 1, U2 and U3). Synthetic demo-mode viewer performance only; not
// backend/API performance and not clinical acceptance. Never change a value here to make a run
// pass: a miss is a finding for the owner.
export const BUDGETS = {
  // U2: provisional target; all 10 warm runs, median, maximum and exceedances are reported.
  warmFirstImageMs: 5000,
  warmRuns: 10,
  // p95 over the switches of one pass, uncached and cached passes judged separately.
  sliceSwitchP95Ms: 500,
  imageCacheBytes: 64 * 1024 * 1024,
  // Post-GC JS heap (page plus viewer frame) after the 100-slice pass minus before opening.
  incrementalHeapBytes: 250 * 1024 * 1024,
  maxFrameRequestsInFlight: 2,
  maxQueuedRequests: 32,
  // U3 open/close memory trend, two independent 20-cycle sequences per browser.
  trend: {
    cycles: 20,
    sequences: 2,
    slopeBytesPerCycle: 0.5 * 1024 * 1024,
    plateauBytes: 8 * 1024 * 1024,
    ceilingBytes: 32 * 1024 * 1024,
    quietMs: 2000,
    gcPasses: 3,
    gcIntervalMs: 250,
  },
} as const;
