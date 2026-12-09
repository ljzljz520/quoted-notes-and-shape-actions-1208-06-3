// Minimal controllable timer used by the idle watchdog so the "stall at half
// a quote for two seconds" behaviour is deterministic in tests while the real
// runtime uses the global timer.

export function createManualClock(start = 0) {
  let now = start;
  let nextId = 1;
  /** @type {Map<number, {fn:Function, due:number}>} */
  const timers = new Map();

  return {
    now: () => now,
    setTimeout(fn, ms = 0) {
      const id = nextId += 1;
      timers.set(id, { fn, due: now + ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    // Advance virtual time and run every timer whose deadline is reached.
    advance(ms) {
      now += ms;
      const due = [...timers.entries()].filter(([, t]) => t.due <= now).sort((a, b) => a[1].due - b[1].due);
      for (const [id, timer] of due) {
        if (!timers.has(id)) continue;
        timers.delete(id);
        timer.fn();
      }
      return now;
    },
    pendingCount: () => timers.size,
  };
}

export const realTimers = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id),
};
