// 24-listener narration stress scenario.
//
// Each of the 24 listeners occupies its own seat/board and holds a caption
// with the same words. Over ten simulated minutes, captions keep completing
// while their packet layout alternates between single-byte micro packets and
// large bursts. A caption is announced only after its final character has
// arrived AND it is quote-balanced. For every spoken caption we record the
// latency from "last character received" to "first sound".
//
// The scenario is deterministic (injected clock + PRNG), so it proves the
// pipeline semantics and timing budget; a separate wall-clock benchmark
// measures real single-core throughput to show the rate is sustainable.

import { CaptionRegistry } from './narration.mjs';
import { NarratorHub } from './listener-hub.mjs';

export const STRESS_LISTENERS = 24;
export const STRESS_DURATION_MS = 10 * 60 * 1000;
export const STRESS_P95_LIMIT_MS = 180;

// Three packet plans per caption: one strict single-byte plan and two burst
// plans of increasing size. Alternating them exercises both extremes.
export function alternatePackets(text) {
  const layouts = [
    { layout: 'bytes-1', packets: [...text] },
    { layout: 'burst-16', packets: chunkBy(text, 16) },
    { layout: 'burst-large', packets: [text] },
  ];
  return layouts;
}

function chunkBy(text, size) {
  const out = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Deterministic operation payload that must never reach the audio track.
export const STRESS_INTERNAL_PARAMS = '{"action":"move","target":"circle","dx":-160,"dy":0,"pendingId":"pending-1"}';

// Shared caption words. `withParams` embeds the internal operation object,
// which the reading script must strip while keeping the prose around it.
export function stressCaptionText(withParams = false) {
  const tail = '结构参数不外播。';
  const body = '图注：调用工具 playDemo 播报，正文写着"把圆移到左边"，';
  return withParams ? `${body}${STRESS_INTERNAL_PARAMS}${tail}` : `${body}${tail}`;
}

export function buildStressCaption({ withParams, pad }) {
  return `${' '.repeat(pad)}${stressCaptionText(withParams)}`;
}

// Event-driven deterministic run. Times are virtual milliseconds.
export function runStressScenario({
  listeners = STRESS_LISTENERS,
  durationMs = STRESS_DURATION_MS,
  pollIntervalMs = 150,
  perListenerPeriodMs = 1000,
  latencyLimitMs = STRESS_P95_LIMIT_MS,
  seed = 31337,
} = {}) {
  const rand = mulberry32(seed);
  const registry = new CaptionRegistry();
  let clockNow = 0;
  const hub = new NarratorHub({ registry, now: () => clockNow });

  const seats = [];
  for (let i = 0; i < listeners; i += 1) {
    const suffix = String(i + 1).padStart(2, '0');
    const listenerId = `listener-${suffix}`;
    const seatId = `seat-${suffix}`;
    hub.defineSeat(seatId, seatId);
    hub.selectSeat(listenerId, seatId);
    seats.push({ listenerId, seatId });
  }
  const sessions = seats.map((s) => hub.sessionOf(s.listenerId));

  const latencyValues = [];
  let spokenCaptions = 0;
  let deliveries = 0;

  // Per-listener delivery schedule, offset so 24 listeners spread evenly
  // across the period and every seat drains before its next caption.
  const nextDeliveryAt = seats.map((_, i) => i * (perListenerPeriodMs / listeners));
  const roundForSeat = seats.map(() => 0);
  let globalRound = 0;
  let nextPollAt = 0;

  const step = () => {
    // Next event: earliest poll or delivery.
    let next = nextPollAt;
    for (const t of nextDeliveryAt) if (t < next) next = t;
    clockNow = Math.max(clockNow, next);
  };

  while (clockNow <= durationMs) {
    if (clockNow >= nextPollAt) {
      for (const started of hub.pollAll(clockNow)) {
        latencyValues.push(started.latencyMs);
        spokenCaptions += 1;
      }
      nextPollAt = clockNow + pollIntervalMs;
    }
    for (let i = 0; i < listeners; i += 1) {
      if (clockNow < nextDeliveryAt[i]) continue;
      const seat = seats[i];
      const round = roundForSeat[i];
      const captionId = `L${i}-R${round}`;
      // Same words for everyone this round; internal params present every 4th
      // round so the strip path is exercised but not on every caption.
      const withParams = globalRound % 4 === 0;
      const pad = Math.floor(rand() * 3);
      const raw = buildStressCaption({ withParams, pad });
      const plan = alternatePackets(raw)[round % 3];
      for (const packet of plan.packets) {
        registry.pushChunk(seat.seatId, captionId, packet, clockNow);
        const caption = registry.getCaption(seat.seatId, captionId);
        if (caption.visible) throw new Error(`caption ${captionId} became visible mid-stream`);
      }
      registry.finishCaption(seat.seatId, captionId, clockNow);
      const receipt = hub.deliver(seat.seatId, captionId);
      if (receipt.delivered.length !== 1) throw new Error(`caption ${captionId} not delivered to its single seat`);
      if (receipt.delivered[0].listenerId !== seat.listenerId) throw new Error(`caption ${captionId} delivered to the wrong listener`);
      deliveries += 1;
      roundForSeat[i] += 1;
      globalRound += 1;
      nextDeliveryAt[i] = clockNow + perListenerPeriodMs;
    }
    step();
  }

  // Final drain.
  for (const started of hub.pollAll(clockNow)) {
    latencyValues.push(started.latencyMs);
    spokenCaptions += 1;
  }

  // Invariants.
  invariant(sessions, registry);
  const sorted = [...latencyValues].sort((a, b) => a - b);
  const pick = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] : 0);
  const p95 = pick(0.95);
  return {
    listeners,
    durationMs,
    deliveries,
    spokenCaptions,
    latencyCount: latencyValues.length,
    latencyP50: pick(0.5),
    latencyP95: p95,
    latencyMax: sorted.length ? sorted[sorted.length - 1] : 0,
    latencyLimitMs,
    p95Pass: p95 < latencyLimitMs,
    layouts: ['bytes-1', 'burst-16', 'burst-large'],
  };
}

function invariant(sessions, registry) {
  for (const s of sessions) {
    for (const item of s.received) {
      for (const bad of ['"action"', '"dx"', 'pendingId', '"target"', '"dy"']) {
        if (item.script.includes(bad)) throw new Error(`internal parameter ${bad} leaked into narration for ${s.listenerId}`);
      }
      if (!item.script.includes('playDemo')) throw new Error('tool name dropped from narration');
      if (!item.script.includes('"把圆移到左边"')) throw new Error('quoted sentence dropped from narration');
      const audit = s.auditVerbatim(item.captionId);
      if (!audit.matchesScript) throw new Error(`verbatim replay mismatch for ${s.listenerId}/${item.captionId}`);
      if (!audit.quotedIntact) throw new Error(`an elided span contained quote marks for ${s.listenerId}/${item.captionId}`);
    }
    if (s.boardId !== s.seatId) throw new Error('seat bound to the wrong board');
    // No audio before the last character arrived.
    for (const item of s.received) {
      if (item.firstAudioAt < item.completedAt) throw new Error('audio started before the last character arrived');
    }
  }
  // The unfinished registration in the "in-stream" check would already have
  // thrown; assert nothing unbalanced was ever visible on any board.
  for (const boardId of registry.boards.keys()) {
    for (const caption of registry.visibleCaptions(boardId)) {
      if (!caption.script.balanced) throw new Error(`unbalanced caption ${caption.id} became visible`);
    }
  }
}
