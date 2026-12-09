import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { WhiteboardEditor, replayFrames, resolveMoveDelta } from '../src/editor.mjs';
import { createManualClock } from '../src/clock.mjs';
import {
  checkCanonicalScenario,
  checkHalfQuoteStallWithManualClock,
  CANONICAL_NOTE,
  CANONICAL_SENTENCE,
  HALF_QUOTE_PREFIX,
  HALF_QUOTE_REST,
} from '../src/selfcheck.mjs';

describe('canonical task scenario', () => {
  test('note with action-field example and the quoted sentence is preserved; only confirmed moves change the circle', () => {
    const report = checkCanonicalScenario();
    assert.equal(report.sentenceOccurrences, 2);
    assert.equal(report.confirmedMoves, 2);
    assert.equal(report.replayFrames, 3);
    assert.equal(report.circleXAfter, 200); // 320 - 160 + 40
  });

  test('the exact original sentence is present byte-for-byte in the note', () => {
    assert.ok(CANONICAL_NOTE.includes(CANONICAL_SENTENCE));
    const count = CANONICAL_NOTE.split(CANONICAL_SENTENCE).length - 1;
    assert.equal(count, 2);
    assert.ok(CANONICAL_NOTE.includes('{"action":"move","target":"circle","say":"把圆移到左边"}'));
  });

  test('feeding the note one character at a time still yields the identical document and no history', () => {
    const editor = new WhiteboardEditor({ timers: createManualClock(0) });
    for (const ch of CANONICAL_NOTE) editor.ingestNoteChunk('chars', ch);
    const finished = editor.finishNote('chars');
    assert.equal(finished.text, CANONICAL_NOTE);
    assert.equal(editor.history.length, 0);
    assert.equal(editor.shapes.circle.x, 320);
    editor.stop();
  });
});

describe('half-quote two-second stall (virtual clock)', () => {
  test('no history action is added at exactly 2000ms and the stream can resume', () => {
    const report = checkHalfQuoteStallWithManualClock();
    assert.equal(report.idleAtMs, 2000);
    assert.equal(report.idleEvents, 1);
    assert.equal(report.historyAfterStall, 0);

    const clock = createManualClock(0);
    const editor = new WhiteboardEditor({ timers: clock });
    const events = [];
    editor.on('note:idle', (p) => events.push(p));
    editor.ingestNoteChunk('n', HALF_QUOTE_PREFIX);
    clock.advance(2000);
    assert.equal(events.length, 1);
    assert.equal(editor.history.length, 0);
    assert.equal(editor.shapes.circle.x, 320);
    editor.ingestNoteChunk('n', HALF_QUOTE_REST);
    const out = editor.finishNote('n');
    assert.equal(out.text, HALF_QUOTE_PREFIX + HALF_QUOTE_REST);
    assert.equal(out.canonical.quoteDepth, 0);
    editor.stop();
  });

  test('a stall ending on a lone backslash also creates no history', () => {
    const clock = createManualClock(0);
    const editor = new WhiteboardEditor({ timers: clock });
    editor.ingestNoteChunk('n', '路径 C:\\');
    assert.equal(editor.notes.get('n').scanner.escapePending, true);
    clock.advance(2000);
    assert.equal(editor.history.length, 0);
    assert.equal(editor.shapes.circle.x, 320);
    editor.stop();
  });
});

describe('action channel', () => {
  test('move call is pending until confirmed; confirm applies exactly once and records history', () => {
    const editor = new WhiteboardEditor({ timers: createManualClock(0) });
    const before = editor.shapes.circle.x;
    const pending = editor.submitMoveCall({ target: 'circle', direction: 'left', distance: 100 });
    assert.equal(pending.status, 'pending');
    assert.equal(editor.shapes.circle.x, before);
    assert.equal(editor.history.length, 0);

    const entry = editor.confirmMove(pending.id);
    assert.equal(editor.shapes.circle.x, before - 100);
    assert.equal(editor.history.length, 1);
    assert.equal(entry.seq, 1);
    assert.deepEqual(entry.from, { x: before, y: 250 });
    assert.deepEqual(entry.to, { x: before - 100, y: 250 });
    assert.throws(() => editor.confirmMove(pending.id), /already-resolved/);
    editor.stop();
  });

  test('cancelled calls never move shapes or add history', () => {
    const editor = new WhiteboardEditor({ timers: createManualClock(0) });
    const p = editor.submitMoveCall({ target: 'rect', dx: 30, dy: -20 });
    editor.cancelMove(p.id);
    assert.equal(editor.history.length, 0);
    assert.equal(editor.shapes.rect.x, 580);
    assert.equal(editor.shapes.rect.y, 190);
    assert.throws(() => editor.cancelMove(p.id), /unknown pending/);
    editor.stop();
  });

  test('malformed calls are rejected', () => {
    const editor = new WhiteboardEditor();
    assert.throws(() => editor.submitMoveCall({ target: 'circle' }), /dx\/dy or direction/);
    assert.throws(() => editor.submitMoveCall({ target: 'ghost', dx: 1 }), /unknown target/);
    assert.throws(() => resolveMoveDelta({ direction: 'sideways' }), /unknown direction/);
    editor.stop();
  });

  test('replay frames fold confirmed moves from the initial board', () => {
    const editor = new WhiteboardEditor({ timers: createManualClock(0) });
    editor.submitMoveCall({ target: 'circle', direction: 'left', distance: 80 });
    editor.confirmMove('pending-1');
    editor.submitMoveCall({ target: 'circle', dx: 30, dy: 0 });
    editor.confirmMove('pending-2');
    const frames = editor.replayFrames();
    assert.equal(frames.length, 3);
    assert.equal(frames[0].circle.x, 320);
    assert.equal(frames[1].circle.x, 240);
    assert.equal(frames[2].circle.x, 270);
    // Replay is pure: live state stays at the final folded position.
    assert.equal(editor.shapes.circle.x, 270);
    assert.deepEqual(replayFrames(editor.initial, []), [editor.initial]);
    editor.stop();
  });

  test('reset restores initial board and clears history/pending/notes', () => {
    const editor = new WhiteboardEditor({ timers: createManualClock(0) });
    editor.ingestNoteChunk('n', CANONICAL_SENTENCE);
    const p = editor.submitMoveCall({ target: 'circle', direction: 'left' });
    editor.confirmMove(p.id);
    editor.reset();
    assert.equal(editor.shapes.circle.x, 320);
    assert.equal(editor.history.length, 0);
    assert.equal(editor.pending.size, 0);
    assert.equal(editor.notes.size, 0);
    editor.stop();
  });
});
