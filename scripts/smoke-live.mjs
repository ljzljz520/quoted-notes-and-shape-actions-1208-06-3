// End-to-end smoke of the exact sequence the browser demo runs, against the
// already-running server on PORT (default 8787).
import { splitAtIndices } from '../src/quote-matrix.mjs';
import { DEMO_NOTE, DEMO_HEAD, DEMO_HALF_REST, DEMO_TAIL } from '../src/demo-content.mjs';

const base = `http://127.0.0.1:${process.env.PORT || 8787}`;
const j = async (path, body) => {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) throw new Error(`${path} -> ${res.status} ${JSON.stringify(data)}`);
  return data;
};
const get = async (path) => (await (await fetch(`${base}${path}`)).json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await j('/api/reset', {});
for (let i = 0; i < DEMO_HEAD.length; i += 5) {
  await j('/api/note/chunk', { noteId: 'demo', chunk: DEMO_HEAD.slice(i, i + 5) });
}
console.log('head fed; waiting 2000ms at half quote...');
await sleep(2000);
let state = await get('/api/state');
console.log('at pause: history =', state.state.historyLength, 'circle.x =', state.state.shapes.circle.x);
if (state.state.historyLength !== 0) throw new Error('history grew at half quote');

const remaining = DEMO_HALF_REST + DEMO_TAIL;
const cuts = new Set();
for (let i = 0; i < remaining.length; i += 1) {
  if (remaining[i] === '\\') { cuts.add(i); cuts.add(i + 1); }
}
for (let i = 6; i < remaining.length; i += 6) cuts.add(i);
const packets = splitAtIndices(remaining, [...cuts]);
for (const p of packets) await j('/api/note/chunk', { noteId: 'demo', chunk: p });
const fin = await j('/api/note/finish', { noteId: 'demo' });
console.log('note exact match:', fin.text === DEMO_NOTE, `(${fin.text.length} chars)`);
if (fin.text !== DEMO_NOTE) {
  console.log('expected:', JSON.stringify(DEMO_NOTE));
  console.log('actual:  ', JSON.stringify(fin.text));
  process.exit(1);
}

const pending = await j('/api/action', { call: { op: 'move', target: 'circle', direction: 'left', distance: 160 } });
state = await get('/api/state');
if (state.state.shapes.circle.x !== 320) throw new Error('pending moved circle');
const entry = await j('/api/confirm', { pendingId: pending.pending.id });
console.log('confirmed move #', entry.entry.seq, 'circle.x =', entry.state.shapes.circle.x);
const replay = await get('/api/replay');
console.log('replay frames:', replay.frames.length, 'positions:', replay.frames.map((f) => f.circle.x).join(' -> '));
console.log('SMOKE OK');
process.exit(0);
