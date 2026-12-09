// WhiteboardEditor: keeps note text streams strictly separate from graphic
// actions. Note chunks only append text (and feed the quote scanner for
// structural state). A move call becomes a pending request; the circle (or any
// shape) changes position ONLY when that call is explicitly confirmed, and
// each confirmed move is appended to the append-only history that replay uses.

import { QuoteStreamScanner, analyzeWhole } from './quote-stream.mjs';
import { realTimers } from './clock.mjs';

export const IDLE_DELAY_MS = 2000;

export function initialShapes() {
  return {
    circle: {
      id: 'circle',
      kind: 'circle',
      label: '圆',
      x: 320,
      y: 250,
      r: 56,
      fill: '#3b82f6',
      stroke: '#1d4ed8',
    },
    rect: {
      id: 'rect',
      kind: 'rect',
      label: '方块',
      x: 580,
      y: 190,
      w: 180,
      h: 120,
      fill: '#f59e0b',
      stroke: '#b45309',
    },
  };
}

export const DIRECTION_DELTA = {
  left: { dx: -1, dy: 0 },
  right: { dx: 1, dy: 0 },
  up: { dx: 0, dy: -1 },
  down: { dx: 0, dy: 1 },
};

function cloneShapes(shapes) {
  return JSON.parse(JSON.stringify(shapes));
}

function finiteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

// Resolve a move call to a concrete relative delta. Throws on malformed calls.
export function resolveMoveDelta(call) {
  if (!call || typeof call !== 'object') throw new Error('move call must be an object');
  if (call.op && call.op !== 'move') throw new Error(`unsupported action op: ${call.op}`);

  let dx = 0;
  let dy = 0;
  if (finiteNumber(call.dx) || finiteNumber(call.dy)) {
    dx = finiteNumber(call.dx) ? call.dx : 0;
    dy = finiteNumber(call.dy) ? call.dy : 0;
  } else if (call.direction) {
    const dir = DIRECTION_DELTA[call.direction];
    if (!dir) throw new Error(`unknown direction: ${call.direction}`);
    const distance = finiteNumber(call.distance) ? call.distance : 120;
    dx = dir.dx * distance;
    dy = dir.dy * distance;
  } else if (call.to && typeof call.to === 'object') {
    // Absolute anchor target (shape anchor coordinates).
    throw new Error('absolute "to" is resolved against current position by the editor');
  } else {
    throw new Error('move call requires dx/dy or direction');
  }
  return { dx, dy };
}

export function applyMoveEntry(shapes, entry) {
  const shape = shapes[entry.target];
  if (!shape) throw new Error(`unknown target shape: ${entry.target}`);
  shape.x = entry.to.x;
  shape.y = entry.to.y;
  return shapes;
}

export function replayFrames(initial, history) {
  const shapes = cloneShapes(initial);
  const frames = [cloneShapes(shapes)];
  for (const entry of history) {
    applyMoveEntry(shapes, entry);
    frames.push(cloneShapes(shapes));
  }
  return frames;
}

export class WhiteboardEditor {
  constructor(options = {}) {
    this.timers = options.timers || realTimers;
    this.idleDelayMs = options.idleDelayMs ?? IDLE_DELAY_MS;
    this._listeners = new Map();
    this.reset();
  }

  reset() {
    this.initial = initialShapes();
    this.shapes = cloneShapes(this.initial);
    /** @type {Array<object>} confirmed move history, append-only */
    this.history = [];
    /** @type {Map<string, object>} unconfirmed move calls */
    this.pending = new Map();
    /** @type {Map<string, {id:string,text:string,scanner:QuoteStreamScanner,updatedAt:number}>} */
    this.notes = new Map();
    this._idleTimer = null;
    this._seq = 0;
    this._pendingSeq = 0;
    this.emit('reset', { at: this.timers.now() });
    return this.snapshot();
  }

  on(event, fn) {
    if (!this._listeners.has(event)) this._listeners.set(event, new Set());
    this._listeners.get(event).add(fn);
    return () => this._listeners.get(event)?.delete(fn);
  }

  emit(event, payload) {
    const set = this._listeners.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(payload);
      } catch {
        // Listener failures must never break the editor pipeline.
      }
    }
  }

  // ---- Note channel -------------------------------------------------------

  ensureNote(noteId = 'note-1') {
    let note = this.notes.get(noteId);
    if (!note) {
      note = {
        id: noteId,
        text: '',
        scanner: new QuoteStreamScanner({ collect: false }),
        createdAt: this.timers.now(),
        updatedAt: this.timers.now(),
      };
      this.notes.set(noteId, note);
    }
    return note;
  }

  // Feed one incremental note chunk. This path NEVER creates history entries
  // and NEVER mutates shapes, regardless of action-like text or quotes.
  ingestNoteChunk(noteIdOrChunk, maybeChunk) {
    const noteId = typeof noteIdOrChunk === 'string' && maybeChunk !== undefined ? noteIdOrChunk : 'note-1';
    const chunk = maybeChunk !== undefined ? maybeChunk : noteIdOrChunk;
    if (typeof chunk !== 'string') throw new TypeError('note chunk must be a string');
    const note = this.ensureNote(noteId);
    note.text += chunk;
    note.scanner.push(chunk);
    note.updatedAt = this.timers.now();

    this._armIdle(noteId);

    const payload = {
      noteId,
      delta: chunk,
      length: note.text.length,
      parser: {
        state: note.scanner.state,
        quoteDepth: note.scanner.quoteDepth,
        escapePending: note.scanner.escapePending,
      },
      historyLength: this.history.length,
    };
    this.emit('note:delta', payload);
    return payload;
  }

  finishNote(noteId = 'note-1') {
    const note = this.notes.get(noteId) || this.ensureNote(noteId);
    this._clearIdle();
    note.scanner.finish();
    // Structural canonical output is computed once from the complete raw text
    // using the same reference state machine as the 400-group matrix.
    const canonical = analyzeWhole(note.text);
    this.emit('note:finished', { noteId, canonical });
    return { noteId, text: note.text, canonical };
  }

  clearNote(noteId = 'note-1') {
    this._clearIdle();
    this.notes.delete(noteId);
    this.emit('note:cleared', { noteId });
    return { noteId, cleared: true };
  }

  _armIdle(noteId) {
    this._clearIdle();
    this._idleTimer = this.timers.setTimeout(() => {
      this._idleTimer = null;
      const note = this.notes.get(noteId);
      this.emit('note:idle', {
        noteId,
        at: this.timers.now(),
        parser: note
          ? { state: note.scanner.state, quoteDepth: note.scanner.quoteDepth, escapePending: note.scanner.escapePending }
          : null,
        // The critical invariant: an idle stall (even mid-quote) adds no
        // history action and moves nothing.
        historyLength: this.history.length,
      });
    }, this.idleDelayMs);
  }

  _clearIdle() {
    if (this._idleTimer !== null && this._idleTimer !== undefined) {
      this.timers.clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
  }

  // ---- Action channel -----------------------------------------------------

  // Accept a move call. It is recorded as pending only; the board is unchanged
  // until confirmMove() is called with the returned pending id.
  submitMoveCall(call, meta = {}) {
    const target = call.target || 'circle';
    if (!this.shapes[target]) throw new Error(`unknown target shape: ${target}`);
    const { dx, dy } = resolveMoveDelta(call);
    this._pendingSeq += 1;
    const pendingId = meta.pendingId || `pending-${this._pendingSeq}`;
    if (this.pending.has(pendingId)) throw new Error(`pending id already exists: ${pendingId}`);
    const pending = {
      id: pendingId,
      kind: 'move',
      target,
      call: { ...call, op: 'move', target },
      delta: { dx, dy },
      status: 'pending',
      submittedAt: this.timers.now(),
    };
    this.pending.set(pendingId, pending);
    this.emit('action:pending', pending);
    return pending;
  }

  confirmMove(pendingId) {
    const pending = this.pending.get(pendingId);
    if (!pending) throw new Error(`unknown or already-resolved pending call: ${pendingId}`);
    if (pending.kind !== 'move') throw new Error(`unsupported pending kind: ${pending.kind}`);

    const shape = this.shapes[pending.target];
    const from = { x: shape.x, y: shape.y };
    const to = { x: shape.x + pending.delta.dx, y: shape.y + pending.delta.dy };

    this._seq += 1;
    const entry = {
      seq: this._seq,
      id: `move-${this._seq}`,
      kind: 'move',
      target: pending.target,
      call: pending.call,
      from,
      to,
      confirmedAt: this.timers.now(),
      pendingId,
    };

    applyMoveEntry(this.shapes, entry);
    this.history.push(entry);
    this.pending.delete(pendingId);
    this.emit('action:confirmed', entry);
    return entry;
  }

  cancelMove(pendingId) {
    const pending = this.pending.get(pendingId);
    if (!pending) throw new Error(`unknown pending call: ${pendingId}`);
    this.pending.delete(pendingId);
    this.emit('action:cancelled', pending);
    return pending;
  }

  confirmAllPending() {
    return [...this.pending.keys()].map((id) => this.confirmMove(id));
  }

  // ---- Replay -------------------------------------------------------------

  // Pure frame sequence: frame 0 is the initial board, frame i is after the
  // first i confirmed moves. Does not mutate live state.
  replayFrames() {
    return replayFrames(this.initial, this.history);
  }

  // Fold history onto a fresh copy of the initial board (same as live state).
  currentFrames() {
    return this.replayFrames();
  }

  stop() {
    this._clearIdle();
  }

  snapshot() {
    return {
      shapes: cloneShapes(this.shapes),
      initialShapes: cloneShapes(this.initial),
      history: this.history.map((e) => ({ ...e, from: { ...e.from }, to: { ...e.to } })),
      pending: [...this.pending.values()].map((p) => ({ ...p, call: { ...p.call }, delta: { ...p.delta } })),
      notes: [...this.notes.values()].map((n) => ({ id: n.id, text: n.text, length: n.text.length })),
      historyLength: this.history.length,
      pendingLength: this.pending.size,
    };
  }
}
