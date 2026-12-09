// Wall-clock sustainability probe for the narration pipeline.
//
// The deterministic scenario establishes the timing budget; this probe feeds
// the same caption generation rate through the real (unfaked) clock and
// measures how much single-core time the pipeline actually needs. If the
// measured utilisation stays well under 100%, the 10-minute rate is
// sustainable on one core and the first-sound latency is bounded by the
// scheduler poll alone.
import { performance } from 'node:perf_hooks';
import { CaptionRegistry } from './narration.mjs';
import { NarratorHub } from './listener-hub.mjs';
import { STRESS_LISTENERS, STRESS_DURATION_MS, alternatePackets, stressCaptionText } from './listener-stress.mjs';

export function benchmarkNarrationSustainability({
  listeners = STRESS_LISTENERS,
  durationMs = STRESS_DURATION_MS,
  perListenerPeriodMs = 1000,
} = {}) {
  const registry = new CaptionRegistry();
  const hub = new NarratorHub({ registry, now: () => performance.now() });
  const seats = [];
  for (let i = 0; i < listeners; i += 1) {
    const suffix = String(i + 1).padStart(2, '0');
    const seatId = `seat-${suffix}`;
    hub.defineSeat(seatId, seatId);
    hub.selectSeat(`listener-${suffix}`, seatId);
    seats.push(seatId);
  }

  const rounds = Math.ceil(durationMs / perListenerPeriodMs);
  const totalCaptions = rounds * listeners;
  const text = stressCaptionText(true);
  const plans = alternatePackets(text);

  // Measure the CPU time to build/deliver all captions (the work that the
  // 10-minute run really does), then compare it against the wall-clock budget.
  const t0 = performance.now();
  let deliveries = 0;
  for (let r = 0; r < rounds; r += 1) {
    const plan = plans[r % plans.length];
    for (let i = 0; i < listeners; i += 1) {
      const boardId = seats[i];
      const captionId = `${boardId}-${r}`;
      for (const packet of plan.packets) registry.pushChunk(boardId, captionId, packet, r);
      registry.finishCaption(boardId, captionId, r);
      hub.deliver(boardId, captionId);
      deliveries += 1;
    }
    hub.pollAll(r);
  }
  const elapsedMs = performance.now() - t0;
  const budgetMs = rounds * perListenerPeriodMs; // real time the 10-minute run spans
  const utilisation = elapsedMs / budgetMs;

  return {
    listeners,
    simulatedDurationMs: durationMs,
    deliveries,
    elapsedMs,
    simulatedBudgetMs: durationMs,
    utilisation,
    sustainable: utilisation < 0.5,
    captionsPerSecond: deliveries / (durationMs / 1000),
  };
}
