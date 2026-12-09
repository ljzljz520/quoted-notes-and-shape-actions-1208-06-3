import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCaption, CaptionRegistry } from '../src/narration.mjs';
import { NarratorHub, SEAT_CLOSED, percentileSummary } from '../src/listener-hub.mjs';
import { runStressScenario, STRESS_INTERNAL_PARAMS } from '../src/listener-stress.mjs';
import { checkCaptionNarration, checkListenerSeats } from '../src/selfcheck.mjs';

describe('caption narration script', () => {
  test('prose and tool names are verbatim while operation parameters are stripped', () => {
    const raw = `图注：调用工具 playDemo 播报正文，写着"把圆移到左边"，${STRESS_INTERNAL_PARAMS} 结束。`;
    const a = analyzeCaption(raw);
    assert.equal(a.balanced, true);
    assert.equal(a.elidedOps, 1);
    assert.equal(a.spoken, `图注：调用工具 playDemo 播报正文，写着"把圆移到左边"， 结束。`);
    for (const leak of ['"action"', '"dx"', 'pendingId', '"target"', '"dy"']) {
      assert.ok(!a.spoken.includes(leak), `leaked ${leak}`);
    }
  });

  test('quoted text is heard character for character, delimiters included', () => {
    const raw = String.raw`自检："a\"b\\c" 与 “外层‘内层’”。`;
    const a = analyzeCaption(raw);
    assert.equal(a.spoken, raw);
  });

  test('an unterminated quote or trailing escape is withheld entirely', () => {
    for (const raw of ['图注写着"把圆移到左边', '路径 C:\\', '便笺写道：“外层']) {
      const a = analyzeCaption(raw);
      assert.equal(a.balanced, false);
      assert.equal(a.withheld, true);
      assert.equal(a.spoken, '');
    }
  });

  test('a quoted brace object is narrative and kept, not treated as parameters', () => {
    const raw = '正文引用："{\\"a\\":1}" 原样念出。';
    const a = analyzeCaption(raw);
    assert.equal(a.elidedOps, 0);
    assert.equal(a.spoken, raw);
  });
});

describe('listener seats', () => {
  test('only finished balanced captions on the selected board are announced', () => {
    const report = checkListenerSeats();
    assert.equal(report.seatACaptions, 1);
    assert.equal(report.draftWithheld, true);
    assert.equal(report.crossBoardLeak, false);
    assert.equal(report.switchedCleanly, true);
  });

  test('switching seats drops the old queue and invalidates its id', () => {
    const registry = new CaptionRegistry();
    let now = 0;
    const hub = new NarratorHub({ registry, now: () => now });
    hub.defineSeat('s1', 'b1');
    hub.defineSeat('s2', 'b2');
    const session = hub.selectSeat('pat', 's1');
    registry.pushChunk('b1', 'c1', '第一席："全文"', 0);
    registry.finishCaption('b1', 'c1', 0);
    hub.deliver('b1', 'c1');
    const next = hub.selectSeat('pat', 's2');
    assert.equal(session.alive, false);
    assert.equal(session.queue.length, 0);
    assert.equal(session.poll(), null); // closed sessions go silent, never speak
    assert.throws(() => session.replayVerbatim('c1'), (err) => err.code === SEAT_CLOSED);
    assert.equal(next.boardId, 'b2');
  });

  test('verbatim replay reconstructs every spoken character', () => {
    const registry = new CaptionRegistry();
    const hub = new NarratorHub({ registry, now: () => 0 });
    hub.defineSeat('s', 'b');
    const session = hub.selectSeat('kim', 's');
    registry.pushChunk('b', 'c', '图注："把圆移到左边"', 0);
    registry.finishCaption('b', 'c', 0);
    hub.deliver('b', 'c');
    session.poll(1);
    const audit = session.auditVerbatim('c');
    assert.equal(audit.matchesScript, true);
    assert.equal(audit.quotedIntact, true);
    assert.equal(audit.charCount, [...audit.script].length);
  });

  test('percentile helper reports p95 for the latency budget', () => {
    const summary = percentileSummary([10, 20, 30, 40, 200]);
    assert.equal(summary.count, 5);
    assert.equal(summary.p95, 200);
  });
});

describe('24-listener narration stress', () => {
  test('alternating byte/burst packets for 10 minutes keep P95 under 180ms', { timeout: 60000 }, () => {
    const report = runStressScenario();
    assert.equal(report.listeners, 24);
    assert.equal(report.durationMs, 10 * 60 * 1000);
    assert.equal(report.p95Pass, true);
    assert.ok(report.latencyP95 < 180, `P95 ${report.latencyP95}`);
    assert.ok(report.deliveries > 0);
  });
});
