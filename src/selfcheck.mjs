// Shared acceptance checks used by `scripts/verify.mjs` and the node:test suite.

import { performance } from 'node:perf_hooks';
import { WhiteboardEditor } from './editor.mjs';
import { QuoteStreamScanner } from './quote-stream.mjs';
import { createManualClock } from './clock.mjs';
import { runQuoteMatrix, splitAtIndices } from './quote-matrix.mjs';
import { generateQuoteGroups } from './quote-groups.mjs';
import {
  CANONICAL_NOTE,
  CANONICAL_SENTENCE,
  HALF_QUOTE_PREFIX,
  HALF_QUOTE_REST,
} from './demo-content.mjs';

export { CANONICAL_NOTE, CANONICAL_SENTENCE, HALF_QUOTE_PREFIX, HALF_QUOTE_REST };

import { CaptionRegistry, analyzeCaption } from './narration.mjs';
import { NarratorHub, SEAT_CLOSED } from './listener-hub.mjs';
import { runStressScenario, STRESS_INTERNAL_PARAMS } from './listener-stress.mjs';
import { benchmarkNarrationSustainability } from './narration-bench.mjs';

export const MiB = 1024 * 1024;
export const THROUGHPUT_MIN_MIB_PER_S = 6;
export const STALL_DELAY_MS = 2000;

// Caption narration: prose and tool names verbatim, internal operation
// parameters stripped, quoted speech intact from first to last character.
export function narrationCaption(params = STRESS_INTERNAL_PARAMS) {
  return `图注：调用工具 playDemo 播报正文，写着"把圆移到左边"，${params} 结束。`;
}

export function checkCaptionNarration() {
  const raw = narrationCaption();
  const expected = raw.replace(STRESS_INTERNAL_PARAMS, '');
  const analysis = analyzeCaption(raw);
  if (!analysis.balanced) throw new Error('caption should compile as balanced');
  if (analysis.spoken !== expected) {
    throw new Error(`narration mismatch:\n got ${JSON.stringify(analysis.spoken)}\n want ${JSON.stringify(expected)}`);
  }
  for (const leak of ['"action"', '"dx"', 'pendingId', '"target"', '"dy"']) {
    if (analysis.spoken.includes(leak)) throw new Error(`internal parameter ${leak} leaked into narration`);
  }
  if (!analysis.spoken.includes('playDemo')) throw new Error('tool name must be spoken verbatim');
  if (!analysis.spoken.includes('"把圆移到左边"')) throw new Error('quoted sentence must be spoken with its delimiters');

  // An unfinished quote is never spoken, even its already-closed prefix.
  const half = analyzeCaption('图注写着"把圆移到左边');
  if (half.balanced || half.withheld !== true || half.spoken !== '') {
    throw new Error('half-open quote must be withheld entirely');
  }

  // Narrated characters replay one by one; the flattened frames equal the
  // script exactly, so an examiner can verify every character of a quote.
  const registry = new CaptionRegistry();
  const hub = new NarratorHub({ registry, now: () => 0 });
  hub.defineSeat('narr-seat', 'narr-board');
  const session = hub.selectSeat('narr-listener', 'narr-seat');
  registry.pushChunk('narr-board', 'narr-cap', raw, 1);
  registry.finishCaption('narr-board', 'narr-cap', 2);
  hub.deliver('narr-board', 'narr-cap');
  session.poll(3);
  const audit = session.auditVerbatim('narr-cap');
  if (!audit.matchesScript) throw new Error('verbatim replay does not reconstruct the script');
  if (!audit.quotedIntact) throw new Error('an elided span contained quote marks');
  if (audit.charCount !== [...expected].length) throw new Error('verbatim replay lost characters');

  return {
    scriptChars: [...expected].length,
    elidedOps: analysis.elidedOps,
    toolNameKept: true,
    quoteIntact: true,
    halfQuoteWithheld: true,
    replayChars: audit.charCount,
  };
}

// Listener seats: only finished, balanced captions on the selected board, and
// a hard disconnect across a seat switch with no draft leak-through.
export function checkListenerSeats() {
  const registry = new CaptionRegistry();
  let now = 0;
  const hub = new NarratorHub({ registry, now: () => now });
  hub.defineSeat('seat-A', 'board-A');
  hub.defineSeat('seat-B', 'board-B');

  registry.pushChunk('board-A', 'cap-A', 'A 板图注："把圆移到左边"', 1);
  registry.finishCaption('board-A', 'cap-A', 2);
  registry.pushChunk('board-A', 'draft-A', '私稿：写着"还没写完', 3); // never finished
  registry.pushChunk('board-B', 'cap-B', 'B 板图注：只属于 B 板。', 4);
  registry.finishCaption('board-B', 'cap-B', 5);

  const alice = hub.selectSeat('alice', 'seat-A');
  hub.deliverVisible('board-A');
  now += 1;
  alice.poll(now);
  if (alice.received.length !== 1 || alice.received[0].captionId !== 'cap-A') {
    throw new Error("seat A listener must receive exactly its board's finished caption");
  }
  if (alice.received.some((r) => r.captionId === 'draft-A')) throw new Error('unfinished draft was announced');

  // Switch seats: the old session must be closed and its id invalid.
  const oldSummary = alice.summary();
  const bobOld = hub.selectSeat('bob', 'seat-B');
  hub.deliverVisible('board-B');
  now += 1;
  bobOld.poll(now);
  const bobNew = hub.selectSeat('bob', 'seat-A');
  if (bobOld.alive) throw new Error('old seat session stayed alive after switch');
  let refused = false;
  try { bobOld.replayVerbatim('cap-B'); } catch (err) { refused = err.code === SEAT_CLOSED; }
  if (!refused) throw new Error('closed session did not refuse replay');
  hub.deliverVisible('board-A');
  if (bobNew.received.some((r) => r.captionId === 'cap-B')) throw new Error('seat switch leaked the previous board');
  if (!bobNew.received.some((r) => r.captionId === 'cap-A')) throw new Error('new seat did not receive its own board caption');

  // Hard disconnect: queue dropped, session invalid.
  hub.disconnect('alice');
  if (alice.alive || alice.poll() !== null) throw new Error('disconnected session still active');

  return {
    seatACaptions: oldSummary.received,
    switchedCleanly: true,
    draftWithheld: true,
    crossBoardLeak: false,
    disqualificationHonoured: refused,
  };
}

// 24 listeners, 10 simulated minutes, alternating byte/burst packet plans;
// P95 last-character-to-first-sound must stay under 180ms.
export function checkNarrationStress(options = {}) {
  const report = runStressScenario(options);
  if (!report.p95Pass) {
    throw new Error(`narration P95 ${report.latencyP95}ms exceeds ${report.latencyLimitMs}ms`);
  }
  if (report.listeners !== 24) throw new Error(`expected 24 listeners, got ${report.listeners}`);
  if (report.deliveries < 1) throw new Error('stress scenario delivered no captions');
  const sustainability = benchmarkNarrationSustainability();
  if (!sustainability.sustainable) {
    throw new Error(`narration pipeline is not sustainable: utilisation ${sustainability.utilisation}`);
  }
  return { ...report, sustainability };
}

export function checkQuoteMatrix() {
  const groups = generateQuoteGroups();
  if (groups.length !== 400) throw new Error(`quote group count is ${groups.length}, expected 400`);
  const result = runQuoteMatrix(groups);
  if (!result.allPassed) {
    throw new Error(
      `quote matrix mismatches: ${result.failureCount}; first=${JSON.stringify(result.failures[0] ?? null)}`,
    );
  }
  return {
    groups: result.groupCount,
    streamingRuns: result.streamingRuns,
    byteRuns: result.byteRuns,
    allPassed: true,
  };
}

// Deterministic virtual-clock version of the half-quote 2-second stall.
export function checkHalfQuoteStallWithManualClock() {
  const clock = createManualClock(0);
  const editor = new WhiteboardEditor({ timers: clock, idleDelayMs: STALL_DELAY_MS });
  const idleEvents = [];
  editor.on('note:idle', (p) => idleEvents.push(p));

  const initialX = editor.shapes.circle.x;
  editor.ingestNoteChunk('stall', HALF_QUOTE_PREFIX);
  if (editor.history.length !== 0) throw new Error('history grew while feeding partial quote');
  if (editor.shapes.circle.x !== initialX) throw new Error('circle moved while feeding partial quote');

  clock.advance(1999);
  if (idleEvents.length !== 0) throw new Error('idle fired before 2000ms');
  clock.advance(1); // exactly 2000ms
  if (idleEvents.length !== 1) throw new Error('idle did not fire at 2000ms');
  if (editor.history.length !== 0) throw new Error('history increased at half-quote stall');
  if (editor.shapes.circle.x !== initialX) throw new Error('circle moved at half-quote stall');
  if (idleEvents[0].parser.quoteDepth !== 1) throw new Error('half-quote state not reported');

  // Stream resumes: the rest of the sentence completes the quote and the full
  // reference sentence is preserved.
  editor.ingestNoteChunk('stall', HALF_QUOTE_REST);
  const finished = editor.finishNote('stall');
  const full = HALF_QUOTE_PREFIX + HALF_QUOTE_REST;
  if (finished.text !== full) throw new Error('resumed note text does not match whole sentence');
  if (finished.canonical.quoteDepth !== 0) throw new Error('quote did not close after resume');
  if (editor.history.length !== 0) throw new Error('history grew after completing note');

  editor.stop();
  return { idleAtMs: STALL_DELAY_MS, idleEvents: idleEvents.length, historyAfterStall: editor.history.length };
}

// Real wall-clock version: pause at the half quote for just over two seconds.
export async function checkHalfQuoteStallRealTimers(waitMs = 2150) {
  const editor = new WhiteboardEditor({ idleDelayMs: STALL_DELAY_MS });
  const initialX = editor.shapes.circle.x;
  let idleFired = false;
  editor.on('note:idle', () => { idleFired = true; });

  editor.ingestNoteChunk('real-stall', HALF_QUOTE_PREFIX);
  await new Promise((resolve) => globalThis.setTimeout(resolve, waitMs));

  const result = {
    waitedMs: waitMs,
    idleFired,
    historyLength: editor.history.length,
    circleX: editor.shapes.circle.x,
    initialX,
  };
  if (editor.history.length !== 0) throw new Error('real-timer stall added a history action');
  if (editor.shapes.circle.x !== initialX) throw new Error('real-timer stall moved the circle');

  editor.ingestNoteChunk('real-stall', HALF_QUOTE_REST);
  editor.finishNote('real-stall');
  editor.stop();
  return result;
}

// The headline semantic scenario plus replay semantics.
export function checkCanonicalScenario() {
  const clock = createManualClock(0);
  const editor = new WhiteboardEditor({ timers: clock, idleDelayMs: STALL_DELAY_MS });
  const initialX = editor.shapes.circle.x;

  // Feed the canonical note in one coherent packetization whose cut points
  // include every boundary around each backslash plus fixed 11-char cuts, so
  // the escaping path is exercised end to end without duplicating the text.
  const cuts = new Set();
  for (let i = 0; i < CANONICAL_NOTE.length; i += 1) {
    if (CANONICAL_NOTE[i] === '\\') {
      cuts.add(i); // before the backslash
      cuts.add(i + 1); // after the backslash
    }
  }
  for (let i = 11; i < CANONICAL_NOTE.length; i += 11) cuts.add(i);
  const packets = splitAtIndices(CANONICAL_NOTE, [...cuts]);
  for (const chunk of packets) editor.ingestNoteChunk('scenario', chunk);
  const finished = editor.finishNote('scenario');

  if (finished.text !== CANONICAL_NOTE) {
    throw new Error('note text was not preserved verbatim after chunked delivery');
  }
  const occurrences = CANONICAL_NOTE.split(CANONICAL_SENTENCE).length - 1;
  if (occurrences !== 2) throw new Error(`expected 2 occurrences of the sentence, got ${occurrences}`);
  if (!finished.text.includes(CANONICAL_SENTENCE)) throw new Error('canonical sentence missing from note');
  if (editor.history.length !== 0) throw new Error('note ingestion created history actions');
  if (editor.shapes.circle.x !== initialX) throw new Error('note example moved the circle');

  // An idle stall after the note was finished is cleared; advance the clock
  // anyway and confirm nothing is committed.
  clock.advance(5000);
  if (editor.history.length !== 0) throw new Error('idle timer created history');

  // A real, separately submitted move call starts as pending: no movement.
  const pending = editor.submitMoveCall({ op: 'move', target: 'circle', direction: 'left', distance: 160 });
  if (pending.status !== 'pending') throw new Error('new call should be pending');
  if (editor.shapes.circle.x !== initialX) throw new Error('pending call moved the circle');
  if (editor.history.length !== 0) throw new Error('pending call entered history');

  // Only confirmation changes the board and appends history.
  const entry = editor.confirmMove(pending.id);
  if (editor.shapes.circle.x !== initialX - 160) throw new Error('confirmed left move did not apply');
  if (editor.history.length !== 1 || editor.history[0].seq !== 1) throw new Error('history should contain exactly one move');
  if (entry.to.x !== initialX - 160) throw new Error('history entry target mismatch');

  // Replay reproduces every confirmed move from the initial board.
  const frames = editor.replayFrames();
  if (frames.length !== 2) throw new Error(`expected 2 replay frames, got ${frames.length}`);
  if (frames[0].circle.x !== initialX) throw new Error('replay frame 0 must be initial');
  if (frames[1].circle.x !== initialX - 160) throw new Error('replay frame 1 must match confirmed move');

  // A second confirmed move and a cancelled call round out the model.
  const pending2 = editor.submitMoveCall({ target: 'circle', dx: 40, dy: 0 });
  editor.confirmMove(pending2.id);
  if (editor.shapes.circle.x !== initialX - 120) throw new Error('second move did not apply');
  const cancelled = editor.submitMoveCall({ target: 'circle', direction: 'right', distance: 50 });
  editor.cancelMove(cancelled.id);
  if (editor.shapes.circle.x !== initialX - 120) throw new Error('cancelled call moved circle');
  if (editor.history.length !== 2) throw new Error('cancelled call must not add history');

  const frames2 = editor.replayFrames();
  if (frames2.length !== 3) throw new Error('replay should include two confirmed moves');
  if (frames2[2].circle.x !== initialX - 120) throw new Error('final replay frame mismatch');

  editor.stop();
  return {
    noteChars: CANONICAL_NOTE.length,
    sentenceOccurrences: occurrences,
    confirmedMoves: editor.history.length,
    circleXAfter: editor.shapes.circle.x,
    replayFrames: frames2.length,
  };
}

// Single-core throughput of the real ingestion path (editor note chunks plus
// the quote state machine). Returns MiB/s using UTF-8 byte counts.
export function benchmarkThroughput({ targetBytes = 32 * MiB, chunkChars = 4096 } = {}) {
  const groups = generateQuoteGroups();
  const base = groups.map((g) => g.sentence).join('\n') + '\n';
  const baseBytes = Buffer.byteLength(base, 'utf8');
  const repeats = Math.max(1, Math.ceil(targetBytes / baseBytes));
  const corpus = base.repeat(repeats);
  const bytes = Buffer.byteLength(corpus, 'utf8');

  const chunks = [];
  for (let i = 0; i < corpus.length; i += chunkChars) chunks.push(corpus.slice(i, i + chunkChars));

  // Warmup (JIT + allocations).
  const warm = new WhiteboardEditor();
  for (const c of chunks.slice(0, 64)) warm.ingestNoteChunk('warm', c);
  warm.stop();

  const editor = new WhiteboardEditor();
  const t0 = performance.now();
  for (const chunk of chunks) editor.ingestNoteChunk('bench', chunk);
  const t1 = performance.now();
  editor.finishNote('bench');
  editor.stop();

  const seconds = (t1 - t0) / 1000;
  const mibPerSecond = bytes / MiB / seconds;

  // Worst-case structural path: the token-collecting reference scanner.
  const scanner = new QuoteStreamScanner();
  const s0 = performance.now();
  for (const chunk of chunks) scanner.push(chunk);
  scanner.finish();
  const s1 = performance.now();
  const scannerSeconds = (s1 - s0) / 1000;
  const scannerMibPerSecond = bytes / MiB / scannerSeconds;

  return {
    bytes,
    seconds,
    mibPerSecond,
    scannerMibPerSecond,
    chunkChars,
    meetsRequirement: mibPerSecond >= THROUGHPUT_MIN_MIB_PER_S,
    scannerMeetsRequirement: scannerMibPerSecond >= THROUGHPUT_MIN_MIB_PER_S,
  };
}

export async function runAllChecks({ includeRealTimerStall = true } = {}) {
  const report = {};
  report.quoteMatrix = checkQuoteMatrix();
  report.scenario = checkCanonicalScenario();
  report.manualStall = checkHalfQuoteStallWithManualClock();
  if (includeRealTimerStall) report.realStall = await checkHalfQuoteStallRealTimers();
  report.captionNarration = checkCaptionNarration();
  report.listenerSeats = checkListenerSeats();
  report.narrationStress = checkNarrationStress();
  report.throughput = benchmarkThroughput();
  if (!report.throughput.meetsRequirement || !report.throughput.scannerMeetsRequirement) {
    throw new Error(
      `throughput below ${THROUGHPUT_MIN_MIB_PER_S} MiB/s: editor=${report.throughput.mibPerSecond.toFixed(2)}, ` +
        `scanner=${report.throughput.scannerMibPerSecond.toFixed(2)}`,
    );
  }
  return report;
}
