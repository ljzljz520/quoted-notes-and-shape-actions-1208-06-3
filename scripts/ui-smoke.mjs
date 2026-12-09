// Real-browser smoke test for the whiteboard UI using Playwright Chromium
// installed in /tmp/ui-browser (tooling outside the project). Boots the current
// server core on an ephemeral port, drives the exact demo + confirm + replay
// flow, asserts DOM/SVG state, and saves screenshots for visual inspection.

import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { createServer } from '../src/server.mjs';
import { DEMO_NOTE, CANONICAL_SENTENCE } from '../src/demo-content.mjs';

// System libraries are provided via a local extracted prefix (see launch env);
// bypass Playwright's apt-based pre-flight which cannot see that prefix.
process.env.PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = '1';

const require = createRequire('/tmp/ui-browser/package.json');
const { chromium } = require('playwright');

const SHOT_DIR = process.env.UI_SHOT_DIR || '/tmp/ui-shots';
mkdirSync(SHOT_DIR, { recursive: true });

const server = createServer();
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
console.log(`UI smoke server on ${base}`);

const extraLibPath = process.env.UI_LD_LIBRARY_PATH || [
  '/tmp/ui-libs/usr/lib/aarch64-linux-gnu',
  '/tmp/ui-libs/lib/aarch64-linux-gnu',
].join(':');
const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
  env: { ...process.env, LD_LIBRARY_PATH: extraLibPath },
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });

const consoleErrors = [];
const pageErrors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});
page.on('pageerror', (err) => pageErrors.push(err.stack || err.message));

let failures = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? `  ${extra}` : ''}`);
  if (!cond) failures += 1;
};

try {
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await page.waitForSelector('#shape-layer circle');
  const initialCx = await page.getAttribute('#shape-layer circle', 'cx');
  check('initial circle rendered at x=320', initialCx === '320', `cx=${initialCx}`);

  // Matrix auto-runs against the server on load.
  await page.waitForFunction(() => {
    const b = document.getElementById('badge-matrix');
    return b && b.dataset.ok === 'true';
  }, { timeout: 20000 });
  const matrixText = await page.textContent('#matrix-result');
  check('400-group matrix badge green', /400 组/.test(matrixText) && /PASS/.test(matrixText), matrixText.split('\n')[0]);

  await page.screenshot({ path: resolve(SHOT_DIR, '01-initial.png'), fullPage: true });

  // Play the streaming note demo (includes the real 2s half-quote pause).
  await page.click('#btn-play-demo');
  await page.waitForSelector('#note-check.ok', { timeout: 40000 });
  const noteText = await page.textContent('#note-body');
  check('rendered note text equals DEMO_NOTE exactly', noteText === DEMO_NOTE, `len=${noteText.length} vs ${DEMO_NOTE.length}`);
  // Two complete occurrences in the head plus the one reassembled across the
  // half-quote stall (prefix + rest) -> three in the finished document.
  check('note keeps all three occurrences of the sentence', noteText.split(CANONICAL_SENTENCE).length - 1 === 3,
    `count=${noteText.split(CANONICAL_SENTENCE).length - 1}`);
  const histAfterDemo = await page.textContent('#badge-history');
  check('demo note created no history', histAfterDemo === '历史动作 0', histAfterDemo);
  await page.screenshot({ path: resolve(SHOT_DIR, '02-after-demo.png'), fullPage: true });

  // Send the task's exact call via the narrative shortcut -> pending only.
  await page.getByRole('button', { name: /单独发送「把圆移到左边」/ }).click();
  await page.waitForSelector('.pending-card [data-confirm]', { timeout: 5000 });
  const pendingCx = await page.getAttribute('#shape-layer circle', 'cx');
  check('pending call does not move circle', Number(pendingCx) === 320, `cx=${pendingCx}`);
  const pendingDesc = await page.textContent('.pending-card .pc-desc');
  check('pending card describes left move', /左/.test(pendingDesc), pendingDesc);

  // Explicit confirmation is the only thing that moves the circle.
  await page.click('.pending-card [data-confirm]');
  await page.waitForFunction(() => document.getElementById('badge-history').textContent === '历史动作 1', { timeout: 8000 });
  await page.waitForFunction(() => {
    const cx = document.querySelector('#shape-layer circle')?.getAttribute('cx');
    return cx !== null && Math.abs(Number(cx) - 160) < 1;
  }, { timeout: 8000 });
  const confirmedCx = await page.getAttribute('#shape-layer circle', 'cx');
  check('confirmed move animates circle to x=160', Math.abs(Number(confirmedCx) - 160) < 1, `cx=${confirmedCx}`);
  const historyItem = await page.textContent('#history-list');
  check('history list shows #1 left move', /#1/.test(historyItem) && /→ \(160, 250\)/.test(historyItem), historyItem.split('\n')[0]);
  await page.screenshot({ path: resolve(SHOT_DIR, '03-after-confirm.png'), fullPage: true });

  // Replay all confirmed moves from the initial board.
  await page.click('#btn-replay');
  await page.waitForFunction(() => {
    const h = document.getElementById('replay-hud');
    return h && !h.hidden && /回放完成/.test(h.textContent);
  }, { timeout: 15000 });
  await page.waitForTimeout(800);
  const replayCx = await page.getAttribute('#shape-layer circle', 'cx');
  check('replay ends at confirmed position x=160', Math.abs(Number(replayCx) - 160) < 1, `cx=${replayCx}`);
  await page.screenshot({ path: resolve(SHOT_DIR, '04-after-replay.png'), fullPage: true });

  // Reset via UI.
  await page.click('#btn-reset-board');
  await page.waitForFunction(() => document.getElementById('badge-history').textContent === '历史动作 0', { timeout: 8000 });
  await page.waitForFunction(() => Math.abs(Number(document.querySelector('#shape-layer circle').getAttribute('cx')) - 320) < 1);
  check('reset restores circle to x=320 and clears history', true);

  check('no uncaught page errors', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 500));
  const meaningfulConsole = consoleErrors.filter((t) => !/favicon|Failed to load resource.*favicon/i.test(t));
  check('no console errors', meaningfulConsole.length === 0, meaningfulConsole.join(' | ').slice(0, 500));
} catch (err) {
  failures += 1;
  console.error('UI SMOKE EXCEPTION:', err);
  await page.screenshot({ path: resolve(SHOT_DIR, '99-error.png'), fullPage: true }).catch(() => {});
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}

console.log(failures === 0 ? 'UI SMOKE OK' : `UI SMOKE FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
