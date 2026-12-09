// Listener seats over the caption registry.
//
// A seat is bound to exactly one board. Selecting a seat tears down the
// previous session synchronously: its queue is dropped, its id becomes
// invalid, and every later call against it throws. A listener therefore only
// ever receives captions that are (a) on its currently selected board and
// (b) finished and quote-balanced, and never anything from a previous seat's
// private drafts.
//
// The speech queue is a plain, clock-injected scheduler: when a caption is
// enqueued while the seat is silent, the first sound starts on the next
// poll (bounded by the poll interval), and the "last character received ->
// first sound" latency is recorded per spoken caption for the stress check.

const DEFAULT_NOW = () => (globalThis.performance?.now?.() ?? Date.now());

export const SEAT_CLOSED = 'seat-closed';

export class SeatSession {
  constructor({ hub, listenerId, seatId, boardId, now }) {
    this.hub = hub;
    this.listenerId = listenerId;
    this.seatId = seatId;
    this.boardId = boardId;
    this.alive = true;
    this.closedAt = null;
    this.queue = [];
    this.playingUntil = 0;
    this.current = null;
    this.received = [];
    this.deliveredIds = new Set();
    this.latencies = [];
    this._now = now;
  }

  _assertAlive() {
    if (!this.alive) {
      const err = new Error(`listener seat ${this.listenerId} is closed`);
      err.code = SEAT_CLOSED;
      throw err;
    }
  }

  // Only invoked by the hub after board/caption visibility checks. Each
  // caption is delivered at most once per session, so re-running visible
  // delivery never duplicates speech.
  _enqueue(item) {
    if (!this.alive) return false;
    if (this.deliveredIds.has(item.captionId)) return false;
    this.deliveredIds.add(item.captionId);
    this.queue.push(item);
    this.received.push(item);
    return true;
  }

  // Poll the scheduler. Starts the head of the queue if the seat is silent.
  // Returns the started item (with firstAudioAt / latencyMs) or null. A closed
  // session is a silent no-op, so schedulers can keep polling every listener.
  poll(now = this._now()) {
    if (!this.alive) return null;
    if (now < this.playingUntil) return null;
    const item = this.queue.shift();
    if (!item) return null;
    const firstAudioAt = now;
    const latencyMs = Math.max(0, firstAudioAt - item.backlogAt);
    item.firstAudioAt = firstAudioAt;
    item.latencyMs = latencyMs;
    this.latencies.push(latencyMs);
    this.playingUntil = now + estimateSpeechMs(item.script);
    this.current = item;
    return item;
  }

  // Character-by-character replay ("逐字回听") of a caption this seat has
  // actually received. Returns one frame per spoken character plus elided
  // gaps, so an examiner can verify every character of a quote was audible.
  replayVerbatim(captionId) {
    this._assertAlive();
    const item = this.received.find((r) => r.captionId === captionId);
    if (!item) throw new Error(`caption ${captionId} was never delivered to seat ${this.seatId}`);
    const frames = [];
    let index = 0;
    for (const span of item.narration) {
      if (span.elided) {
        frames.push({ index, kind: 'elided', text: '' });
        continue;
      }
      for (const ch of span.text) {
        frames.push({ index, kind: 'char', text: ch });
        index += 1;
      }
    }
    return {
      captionId,
      seatId: this.seatId,
      boardId: item.boardId,
      script: item.script,
      frames,
      charCount: index,
      spokenLen: item.script.length,
    };
  }

  // Flattened audibility check: every character of the verbatim script must
  // appear as a frame, every quote delimiter in the script must be audible,
  // and no elided span may carry narrative text.
  auditVerbatim(captionId) {
    const replay = this.replayVerbatim(captionId);
    const audible = replay.frames.filter((f) => f.kind === 'char').map((f) => f.text).join('');
    const elidedFrames = replay.frames.filter((f) => f.kind === 'elided');
    const quoteMarks = ['"', "'", '“', '”', '‘', '’'];
    const scriptQuotes = quoteMarks.reduce((n, q) => n + countOccurrences(replay.script, q), 0);
    const audibleQuotes = quoteMarks.reduce((n, q) => n + countOccurrences(audible, q), 0);
    return {
      ...replay,
      audible,
      matchesScript: audible === replay.script,
      quotedIntact: audibleQuotes === scriptQuotes && elidedFrames.every((f) => f.text === ''),
      quoteMarks: { script: scriptQuotes, audible: audibleQuotes },
    };
  }

  close(at = null) {
    if (!this.alive) return this.summary();
    this.alive = false;
    this.closedAt = at;
    this.queue.length = 0;
    this.current = null;
    this.playingUntil = 0;
    this._closedSummary = {
      listenerId: this.listenerId,
      seatId: this.seatId,
      boardId: this.boardId,
      received: this.received.length,
      played: this.latencies.length,
      dropped: 0,
      latencies: [...this.latencies],
    };
    return this._closedSummary;
  }

  latencySummary() {
    return percentileSummary(this.latencies);
  }

  summary() {
    if (!this.alive && this._closedSummary) return this._closedSummary;
    return {
      listenerId: this.listenerId,
      seatId: this.seatId,
      boardId: this.boardId,
      received: this.received.length,
      played: this.latencies.length,
      dropped: this.queue.length,
      alive: this.alive,
      latencies: [...this.latencies],
    };
  }
}

export function estimateSpeechMs(script) {
  return Math.max(20, script.length * 12);
}

function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  let n = 0;
  let i = haystack.indexOf(needle);
  while (i !== -1) {
    n += 1;
    i = haystack.indexOf(needle, i + needle.length);
  }
  return n;
}

export function percentileSummary(values, percentiles = [50, 95, 99]) {
  if (values.length === 0) return { count: 0, p50: 0, p95: 0, p99: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p) => {
    const rank = Math.ceil((p / 100) * sorted.length) - 1;
    return sorted[Math.min(Math.max(rank, 0), sorted.length - 1)];
  };
  const out = { count: sorted.length, max: sorted[sorted.length - 1] };
  for (const p of percentiles) out[`p${p}`] = at(p);
  return out;
}

export class NarratorHub {
  constructor({ registry, now = DEFAULT_NOW } = {}) {
    this.registry = registry;
    this._now = now;
    this.seats = new Map();
    this.listeners = new Map();
    this.events = [];
    this._seq = 0;
  }

  defineSeat(seatId, boardId) {
    this.seats.set(seatId, { seatId, boardId });
    return this.seats.get(seatId);
  }

  seatOf(seatId) {
    return this.seats.get(seatId) || null;
  }

  sessionOf(listenerId) {
    return this.listeners.get(listenerId) || null;
  }

  // Bind a listener to a seat. Any existing session is closed first, dropping
  // its queue and invalidating its id before the new session exists.
  selectSeat(listenerId, seatId) {
    const seat = this.seats.get(seatId);
    if (!seat) throw new Error(`unknown seat: ${seatId}`);
    const previous = this.listeners.get(listenerId) || null;
    if (previous) previous.close(this._now());
    const session = new SeatSession({
      hub: this, listenerId, seatId, boardId: seat.boardId, now: this._now,
    });
    this.listeners.set(listenerId, session);
    this._emit('seat:selected', { listenerId, seatId, boardId: seat.boardId });
    return session;
  }

  disconnect(listenerId) {
    const session = this.listeners.get(listenerId);
    if (!session) return null;
    session.close(this._now());
    this.listeners.delete(listenerId);
    this._emit('seat:left', { listenerId });
    return session.summary();
  }

  // Deliver a finished caption to every listener currently seated on its board.
  // Returns per-listener delivery receipts; a closed session is refused.
  deliver(boardId, captionId) {
    const caption = this.registry.getCaption(boardId, captionId);
    if (!caption || !caption.visible) {
      return { delivered: [], refused: 'caption is not visible' };
    }
    const item = {
      boardId,
      captionId,
      script: caption.script.spoken,
      narration: caption.script.narration,
      backlogAt: caption.completedAt,
      completedAt: caption.completedAt,
    };
    const delivered = [];
    for (const session of this.listeners.values()) {
      if (session.boardId !== boardId) continue;
      if (!session.alive) continue;
      if (!session._enqueue(item)) continue;
      delivered.push({ listenerId: session.listenerId, seatId: session.seatId });
      this._emit('caption:queued', { listenerId: session.listenerId, captionId });
    }
    return { delivered };
  }

  // Deliver every currently visible caption on a board (used when a listener
  // joins a seat after captions already completed).
  deliverVisible(boardId) {
    const receipts = [];
    for (const caption of this.registry.visibleCaptions(boardId)) {
      receipts.push({ captionId: caption.id, ...this.deliver(boardId, caption.id) });
    }
    return receipts;
  }

  // Advance every live session's scheduler.
  pollAll(now = this._now()) {
    const started = [];
    for (const session of this.listeners.values()) {
      const item = session.poll(now);
      if (item) started.push({ listenerId: session.listenerId, seatId: session.seatId, captionId: item.captionId, latencyMs: item.latencyMs });
    }
    return started;
  }

  _emit(type, detail) {
    this._seq += 1;
    this.events.push({ seq: this._seq, type, at: this._now(), ...detail });
  }

  aggregateLatencies() {
    const values = [];
    for (const session of this.listeners.values()) values.push(...session.latencies);
    return values;
  }

  snapshot() {
    return {
      seats: [...this.seats.values()],
      listeners: [...this.listeners.values()].map((s) => s.summary()),
      latency: percentileSummary(this.aggregateLatencies()),
      events: this.events.slice(-40),
    };
  }
}
