import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/server.mjs';
import { splitAtIndices } from '../src/quote-matrix.mjs';
import { CANONICAL_NOTE } from '../src/demo-content.mjs';

describe('HTTP server + API', () => {
  let server;
  let base;

  before(async () => {
    server = createServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  async function getJson(path) {
    const res = await fetch(`${base}${path}`);
    return { status: res.status, json: await res.json() };
  }

  async function postJson(path, body) {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  }

  test('serves the browser shell and shared modules', async () => {
    const index = await fetch(`${base}/`);
    assert.equal(index.status, 200);
    assert.match(await index.text(), /便笺白板编辑器/);

    const app = await fetch(`${base}/app.js`);
    assert.equal(app.status, 200);
    assert.match(app.headers.get('content-type'), /javascript/);

    const core = await fetch(`${base}/src/quote-stream.mjs`);
    assert.equal(core.status, 200);
    assert.match(await core.text(), /QuoteStreamScanner/);
  });

  test('initial state exposes circle and empty history', async () => {
    const { json } = await getJson('/api/state');
    assert.equal(json.ok, true);
    assert.equal(json.state.shapes.circle.x, 320);
    assert.equal(json.state.historyLength, 0);
  });

  test('canonical note streamed in backslash-straddling packets is preserved and moves nothing', async () => {
    const cuts = new Set();
    for (let i = 0; i < CANONICAL_NOTE.length; i += 1) {
      if (CANONICAL_NOTE[i] === '\\') {
        cuts.add(i);
        cuts.add(i + 1);
      }
    }
    const packets = splitAtIndices(CANONICAL_NOTE, [...cuts]);
    assert.ok(packets.length > 1);

    for (const chunk of packets) {
      const r = await postJson('/api/note/chunk', { noteId: 'http-scenario', chunk });
      assert.equal(r.status, 200);
      assert.equal(r.json.ok, true);
    }
    const finished = await postJson('/api/note/finish', { noteId: 'http-scenario' });
    assert.equal(finished.json.text, CANONICAL_NOTE);
    assert.equal(finished.json.canonical.quoteDepth, 0);

    const state = await getJson('/api/state');
    assert.equal(state.json.state.historyLength, 0);
    assert.equal(state.json.state.shapes.circle.x, 320);
  });

  test('action call stays pending until confirm, then moves circle and appears in replay', async () => {
    const action = await postJson('/api/action', {
      call: { op: 'move', target: 'circle', direction: 'left', distance: 160 },
    });
    assert.equal(action.status, 201);
    const pendingId = action.json.pending.id;

    let state = await getJson('/api/state');
    assert.equal(state.json.state.shapes.circle.x, 320, 'pending call must not move the circle');
    assert.equal(state.json.state.pendingLength, 1);

    const confirmed = await postJson('/api/confirm', { pendingId });
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.json.entry.seq, 1);
    assert.equal(confirmed.json.state.shapes.circle.x, 160);

    const replay = await getJson('/api/replay');
    assert.equal(replay.json.frames.length, 2);
    assert.equal(replay.json.frames[0].circle.x, 320);
    assert.equal(replay.json.frames[1].circle.x, 160);

    const duplicate = await postJson('/api/confirm', { pendingId });
    assert.equal(duplicate.status, 400);
  });

  test('quote-matrix endpoint runs the full 400-group matrix server-side', async () => {
    const { json } = await getJson('/api/quote-matrix');
    assert.equal(json.ok, true);
    assert.equal(json.groupCount, 400);
    assert.equal(json.failureCount, 0);
    assert.ok(json.streamingRuns >= 2800);
  });

  test('quote equivalence endpoint compares chunks with the whole reference', async () => {
    const sentence = '他说："把圆移到左边\\"" 然后走了';
    const r = await postJson('/api/quote/equivalence', {
      sentence,
      chunks: ['他说："把圆移到', '左边\\"" 然后走了'],
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.match, true);
  });

  test('caption narration strips internal params, keeps quotes, and delivers per seat', async () => {
    const params = '{"action":"move","target":"circle","dx":-160,"dy":0,"pendingId":"p1"}';
    const raw = `图注：调用工具 playDemo，写着"把圆移到左边"，${params} 结束。`;
    const seats = await getJson('/api/seats');
    assert.equal(seats.json.seats.length, 2);

    const sel = await postJson('/api/seat/select', { listenerId: 'user-1', seatId: 'seat-board-alt' });
    assert.equal(sel.json.ok, true);
    assert.equal(sel.json.boardId, 'board-alt');
    assert.ok(Array.isArray(sel.json.backfilled));

    const chunks = [raw.slice(0, 6), raw.slice(6)];
    for (const chunk of chunks) {
      const r = await postJson('/api/caption/chunk', { boardId: 'board-alt', captionId: 'c1', chunk });
      assert.equal(r.json.visible, false, 'caption must not be visible while streaming');
    }
    const fin = await postJson('/api/caption/finish', { boardId: 'board-alt', captionId: 'c1' });
    assert.equal(fin.json.caption.visible, true);
    assert.ok(!fin.json.caption.spoken.includes('"action"'));
    assert.ok(fin.json.caption.spoken.includes('"把圆移到左边"'));
    assert.deepEqual(fin.json.delivered.map((d) => d.listenerId), ['user-1']);

    const poll = await postJson('/api/narration/poll', {});
    assert.equal(poll.json.started.length, 1);

    const replay = await postJson('/api/narration/replay', { listenerId: 'user-1', captionId: 'c1' });
    assert.equal(replay.json.audit.matchesScript, true);
    assert.equal(replay.json.audit.quotedIntact, true);
    assert.equal(replay.json.audit.audible, fin.json.caption.spoken);

    // Switching seats disconnects the previous session cleanly.
    const before = await getJson('/api/seats');
    const previous = before.json.listeners.find((l) => l.listenerId === 'user-1');
    assert.equal(previous.alive, true);
    await postJson('/api/seat/select', { listenerId: 'user-1', seatId: 'seat-board-main' });
    const replayOld = await postJson('/api/narration/replay', { listenerId: 'user-1', captionId: 'c1' });
    assert.equal(replayOld.json.ok, false, 'old caption must not be replayable after a seat switch');

    // An unbalanced caption is withheld from narration.
    await postJson('/api/caption/chunk', { boardId: 'board-main', captionId: 'half', chunk: '写着"还没写完' });
    const half = await postJson('/api/caption/finish', { boardId: 'board-main', captionId: 'half' });
    assert.equal(half.json.caption.visible, false);
    assert.equal(half.json.delivered.length, 0);
    await postJson('/api/seat/leave', { listenerId: 'user-1' });
  });

  test('a listener joining after a caption completed is backfilled with it', async () => {
    // Register a balanced caption on board-main, then join and expect backfill.
    for (const chunk of ['主画板图注：', '"完整句子"']) {
      await postJson('/api/caption/chunk', { boardId: 'board-main', captionId: 'ready-1', chunk });
    }
    const fin = await postJson('/api/caption/finish', { boardId: 'board-main', captionId: 'ready-1' });
    assert.equal(fin.json.caption.visible, true);
    assert.equal(fin.json.delivered.length, 0, 'no listener yet on board-main');

    const sel = await postJson('/api/seat/select', { listenerId: 'late', seatId: 'seat-board-main' });
    assert.ok(sel.json.backfilled.includes('ready-1'), JSON.stringify(sel.json.backfilled));
    const poll = await postJson('/api/narration/poll', {});
    assert.equal(poll.json.started.length, 1);
    const replay = await postJson('/api/narration/replay', { listenerId: 'late', captionId: 'ready-1' });
    assert.equal(replay.json.audit.matchesScript, true);
    await postJson('/api/seat/leave', { listenerId: 'late' });
  });

  test('unknown api routes and bad bodies return structured errors', async () => {
    const missing = await postJson('/api/note/chunk', { noteId: 'x' });
    assert.equal(missing.status, 400);
    assert.equal(missing.json.ok, false);

    const unknown = await getJson('/api/nope');
    assert.equal(unknown.status, 404);
  });
});
