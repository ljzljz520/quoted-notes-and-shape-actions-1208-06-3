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

  test('unknown api routes and bad bodies return structured errors', async () => {
    const missing = await postJson('/api/note/chunk', { noteId: 'x' });
    assert.equal(missing.status, 400);
    assert.equal(missing.json.ok, false);

    const unknown = await getJson('/api/nope');
    assert.equal(unknown.status, 404);
  });
});
