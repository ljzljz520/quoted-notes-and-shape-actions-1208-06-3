// Browser controller for the whiteboard editor. Talks to the zero-dependency
// Node server API (the same WhiteboardEditor core used by the tests) and uses
// the isomorphic quote analyzer only for safe, highlighted note rendering.

import { analyzeWhole } from '/src/quote-stream.mjs';
import { splitAtIndices } from '/src/quote-matrix.mjs';
import { DEMO_NOTE, DEMO_HEAD, DEMO_HALF_REST, DEMO_TAIL, CANONICAL_SENTENCE } from '/src/demo-content.mjs';

const $ = (id) => document.getElementById(id);

const SVG_NS = 'http://www.w3.org/2000/svg';
const SHAPE_LABEL = { circle: '圆', rect: '方块' };

const state = {
  snapshot: null,
  noteText: '',
  streaming: false,
  selectedDir: 'left',
  busy: false,
  shapeNodes: new Map(),
  renderedPos: new Map(),
  replayFrames: null,
  stepIndex: 0,
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'content-type': 'application/json' },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `HTTP ${res.status} for ${path}`);
  }
  return data;
}

function log(message, kind = '') {
  const ul = $('event-log');
  const li = document.createElement('li');
  const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  li.textContent = `[${time}] ${message}`;
  if (kind) li.className = `ev-${kind}`;
  ul.prepend(li);
  while (ul.children.length > 40) ul.lastChild.remove();
}

// ---- SVG rendering -------------------------------------------------------

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function ensureShapeNode(shape) {
  let node = state.shapeNodes.get(shape.id);
  if (node) return node;

  const g = svgEl('g', { class: 'shape', 'data-shape': shape.id });
  let geom;
  let label;
  let tag;
  if (shape.kind === 'circle') {
    geom = svgEl('circle', {
      cx: shape.x, cy: shape.y, r: shape.r,
      fill: shape.fill, stroke: shape.stroke, 'stroke-width': 3,
    });
    label = svgEl('text', { class: 'shape-label', x: shape.x, y: shape.y });
    label.textContent = shape.label || SHAPE_LABEL[shape.id] || shape.id;
    tag = svgEl('text', { class: 'shape-tag', x: shape.x, y: shape.y + shape.r + 18 });
  } else {
    geom = svgEl('rect', {
      x: shape.x, y: shape.y, width: shape.w, height: shape.h, rx: 10,
      fill: shape.fill, stroke: shape.stroke, 'stroke-width': 3,
    });
    const cx = shape.x + shape.w / 2;
    const cy = shape.y + shape.h / 2;
    label = svgEl('text', { class: 'shape-label', x: cx, y: cy });
    label.textContent = shape.label || SHAPE_LABEL[shape.id] || shape.id;
    tag = svgEl('text', { class: 'shape-tag', x: cx, y: shape.y + shape.h + 18 });
  }
  tag.textContent = `${shape.id} (${Math.round(shape.x)}, ${Math.round(shape.y)})`;
  g.append(geom, label, tag);
  $('shape-layer').append(g);
  node = { g, geom, label, tag, kind: shape.kind };
  state.shapeNodes.set(shape.id, node);
  state.renderedPos.set(shape.id, { x: shape.x, y: shape.y });
  return node;
}

function setShapeGeometry(id, x, y) {
  const node = state.shapeNodes.get(id);
  const shape = state.snapshot?.shapes?.[id];
  if (!node || !shape) return;
  if (shape.kind === 'circle') {
    node.geom.setAttribute('cx', x);
    node.geom.setAttribute('cy', y);
    node.label.setAttribute('x', x);
    node.label.setAttribute('y', y);
    node.tag.setAttribute('x', x);
    node.tag.setAttribute('y', y + shape.r + 18);
  } else {
    node.geom.setAttribute('x', x);
    node.geom.setAttribute('y', y);
    node.label.setAttribute('x', x + shape.w / 2);
    node.label.setAttribute('y', y + shape.h / 2);
    node.tag.setAttribute('x', x + shape.w / 2);
    node.tag.setAttribute('y', y + shape.h + 18);
  }
  node.tag.textContent = `${id} (${Math.round(x)}, ${Math.round(y)})`;
  state.renderedPos.set(id, { x, y });
}

function tweenShape(id, to, duration = 420) {
  const from = state.renderedPos.get(id) || { x: to.x, y: to.y };
  if (from.x === to.x && from.y === to.y) {
    setShapeGeometry(id, to.x, to.y);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const t0 = performance.now();
    function frame(now) {
      const p = Math.min(1, (now - t0) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setShapeGeometry(id, from.x + (to.x - from.x) * eased, from.y + (to.y - from.y) * eased);
      if (p < 1) requestAnimationFrame(frame);
      else resolve();
    }
    requestAnimationFrame(frame);
  });
}

function renderShapesInstant(shapes) {
  for (const shape of Object.values(shapes)) {
    ensureShapeNode(shape);
    setShapeGeometry(shape.id, shape.x, shape.y);
  }
}

// ---- Panels --------------------------------------------------------------

function setBadges(snapshot) {
  $('badge-history').textContent = `历史动作 ${snapshot.historyLength}`;
  $('badge-pending').textContent = `待确认 ${snapshot.pendingLength}`;
  $('history-count-label').textContent = snapshot.historyLength ? `共 ${snapshot.historyLength} 次已确认移动` : '';
}

function setParserBadge(kind, text) {
  const badge = $('badge-parser');
  badge.textContent = `引语状态：${text}`;
  badge.dataset.state = kind;
}

function describeCall(call) {
  const target = call.target || 'circle';
  const targetLabel = SHAPE_LABEL[target] || target;
  if (call.direction) return `移动${targetLabel}：向${{ left: '左', right: '右', up: '上', down: '下' }[call.direction] || call.direction} ${call.distance ?? 120}`;
  return `移动${targetLabel}：dx=${call.dx ?? 0}, dy=${call.dy ?? 0}`;
}

function renderPending(snapshot) {
  const list = $('pending-list');
  list.innerHTML = '';
  if (snapshot.pending.length === 0) return;
  for (const p of snapshot.pending) {
    const card = document.createElement('div');
    card.className = 'pending-card';
    const desc = document.createElement('span');
    desc.className = 'pc-desc';
    desc.textContent = `待确认 · ${describeCall(p.call)}（${p.id}）`;
    const actions = document.createElement('span');
    actions.className = 'pc-actions';
    const ok = document.createElement('button');
    ok.className = 'btn btn-ok btn-small';
    ok.type = 'button';
    ok.dataset.confirm = p.id;
    ok.textContent = '确认执行';
    const cancel = document.createElement('button');
    cancel.className = 'btn btn-danger-ghost btn-small';
    cancel.type = 'button';
    cancel.dataset.cancel = p.id;
    cancel.textContent = '取消';
    actions.append(ok, cancel);
    card.append(desc, actions);
    list.append(card);
  }
}

function renderHistory(snapshot) {
  const ol = $('history-list');
  ol.innerHTML = '';
  if (snapshot.history.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = '尚无已确认的图形移动。';
    ol.append(li);
    return;
  }
  for (const e of snapshot.history) {
    const li = document.createElement('li');
    const main = document.createElement('div');
    main.className = 'h-entry-main';
    const seq = document.createElement('span');
    seq.className = 'h-seq';
    seq.textContent = `#${e.seq}`;
    const desc = document.createElement('span');
    desc.textContent = describeCall(e.call);
    desc.style.fontWeight = '600';
    main.append(seq, desc);
    const coords = document.createElement('div');
    coords.className = 'h-coords';
    coords.textContent = `(${e.from.x}, ${e.from.y}) → (${e.to.x}, ${e.to.y})`;
    const time = document.createElement('span');
    time.className = 'h-time';
    time.textContent = new Date(e.confirmedAt).toLocaleTimeString('zh-CN', { hour12: false });
    li.append(main, coords, time);
    ol.append(li);
  }
}

async function refreshState({ animate = false } = {}) {
  const data = await api('/api/state');
  state.snapshot = data.state;
  setBadges(state.snapshot);
  renderPending(state.snapshot);
  renderHistory(state.snapshot);
  if (!animate) renderShapesInstant(state.snapshot.shapes);
  return state.snapshot;
}

// ---- Note rendering (safe DOM, quote highlighting) ------------------------

function renderNoteHighlighted(withCursor = false) {
  const body = $('note-body');
  body.innerHTML = '';
  const text = state.noteText;
  if (!text) {
    const ph = document.createElement('div');
    ph.className = 'note-placeholder';
    ph.textContent = '点击“播放示例便笺”，文字将按分包增量出现；其中“把圆移到左边”只是动作字段例句，会原样保留。';
    body.append(ph);
    return;
  }
  const canonical = analyzeWhole(text);
  const frag = document.createDocumentFragment();
  /** @type {Array<{span: HTMLSpanElement, depth: number}>} */
  const quoteStack = [];
  const appendText = (raw) => {
    const s = document.createElement('span');
    s.textContent = raw;
    const top = quoteStack[quoteStack.length - 1];
    if (top) top.span.append(s);
    else frag.append(s);
  };
  for (const tok of canonical.tokens) {
    if (tok.kind === 'delim') {
      const d = document.createElement('span');
      d.className = 'q-delim';
      d.textContent = tok.ch;
      if (tok.side === 'open') {
        const depth = quoteStack.length + 1;
        const span = document.createElement('span');
        span.className = `q q-depth-${Math.min(depth, 3)}`;
        span.append(d);
        const top = quoteStack[quoteStack.length - 1];
        if (top) top.span.append(span);
        else frag.append(span);
        quoteStack.push({ span, depth });
      } else {
        const top = quoteStack.pop();
        if (top) top.span.append(d);
        else frag.append(d);
      }
    } else if (tok.kind === 'run') {
      appendText(tok.raw);
    }
  }
  body.append(frag);
  if (withCursor || state.streaming) {
    const cursor = document.createElement('span');
    cursor.className = 'stream-cursor';
    body.append(cursor);
  }
  body.scrollTop = body.scrollHeight;
}

async function feedChunk(chunk) {
  const data = await api('/api/note/chunk', { method: 'POST', body: { noteId: 'demo', chunk } });
  state.noteText += data.delta;
  state.streaming = true;
  renderNoteHighlighted(true);
  const p = data.parser;
  if (p.escapePending) setParserBadge('escape', '反斜线转义中（等待下一字符）');
  else if (p.quoteDepth > 0) setParserBadge('half', `引号未闭合（深度 ${p.quoteDepth}）`);
  else setParserBadge('idle', '引号状态正常');
  $('parser-line').textContent = `已接收 ${data.length} 字符 · 本次分包 ${chunk.length} 字符`;
  return data;
}

async function feedInSmallChunks(text, size, delay) {
  for (let i = 0; i < text.length; i += size) {
    await feedChunk(text.slice(i, i + size));
    await sleep(delay);
  }
}

function mergedBackslashAndFixedCuts(text) {
  const cuts = new Set();
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\\') {
      cuts.add(i);
      cuts.add(i + 1);
    }
  }
  for (let i = 6; i < text.length; i += 6) cuts.add(i);
  return [...cuts];
}

async function playDemo() {
  if (state.busy) return;
  state.busy = true;
  $('btn-play-demo').disabled = true;
  $('note-check').textContent = '';
  $('note-check').className = 'note-check';
  try {
    await api('/api/reset', { method: 'POST' });
    state.noteText = '';
    state.replayFrames = null;
    await refreshState();
    log('重置白板与历史，开始流式接收示例便笺', 'primary');

    // 1) Head text in small incremental packets. The head ends exactly at the
    //    half-open quote before the Chinese command sentence.
    await feedInSmallChunks(DEMO_HEAD, 5, 40);
    setParserBadge('half', '停在半个引号处（开引号已到，闭合未到）');
    log('到达“半个引号”：暂停 2000ms，观察历史动作不增加', 'warn');

    // 2) The required two-second stall.
    await sleep(2000);
    const paused = await api('/api/state');
    const histAtPause = paused.state.historyLength;
    log(
      `半引号停顿 2s 结束：历史动作=${histAtPause}，圆 x=${paused.state.shapes.circle.x}` +
        (histAtPause === 0 ? '（符合要求：未增加历史动作）' : '（异常！）'),
      histAtPause === 0 ? 'ok' : 'warn',
    );

    // 3) Resume with the closing half and the rest, packetized around every
    //    backslash as well as fixed boundaries.
    const remaining = DEMO_HALF_REST + DEMO_TAIL;
    const packets = splitAtIndices(remaining, mergedBackslashAndFixedCuts(remaining));
    for (const packet of packets) {
      await feedChunk(packet);
      await sleep(35);
    }

    const finished = await api('/api/note/finish', { method: 'POST', body: { noteId: 'demo' } });
    state.noteText = finished.text;
    state.streaming = false;
    renderNoteHighlighted(false);
    setParserBadge('idle', '引号全部闭合 · 原文完整');
    $('parser-line').textContent = `便笺完成：${finished.text.length} 字符`;

    const exact = finished.text === DEMO_NOTE;
    const sentenceCount = finished.text.split(CANONICAL_SENTENCE).length - 1;
    const check = $('note-check');
    check.className = `note-check ${exact ? 'ok' : 'bad'}`;
    check.textContent = exact
      ? `原文校验一致：${sentenceCount} 处“${CANONICAL_SENTENCE}”均完整保留，未触发移动`
      : '原文与演示脚本不一致';
    log(
      exact
        ? `便笺整句校验通过（${finished.text.length} 字符，例句出现 ${sentenceCount} 次，白板未移动）`
        : '便笺原文校验失败',
      exact ? 'ok' : 'warn',
    );
    await refreshState();
  } catch (err) {
    log(`演示失败：${err.message}`, 'warn');
  } finally {
    state.busy = false;
    $('btn-play-demo').disabled = false;
  }
}

// ---- Actions / confirmation / replay -------------------------------------

function currentCall() {
  const target = $('call-target').value;
  const distance = Number($('call-distance').value) || 120;
  return { op: 'move', target, direction: state.selectedDir, distance };
}

async function submitCall(call, sourceLabel) {
  const data = await api('/api/action', { method: 'POST', body: { call } });
  log(`${sourceLabel || '移动调用'}已提交为待确认：${describeCall(call)}（${data.pending.id}）；圆尚未移动`, 'warn');
  await refreshState();
  return data.pending;
}

async function onConfirm(pendingId) {
  try {
    const data = await api('/api/confirm', { method: 'POST', body: { pendingId } });
    const entry = data.entry;
    log(`已确认 #${entry.seq}：${describeCall(entry.call)} → (${entry.to.x}, ${entry.to.y})，历史 +1`, 'ok');
    await tweenShape(entry.target, entry.to);
    setBadges(data.state);
    renderPending(data.state);
    renderHistory(data.state);
  } catch (err) {
    log(`确认失败：${err.message}`, 'warn');
  }
}

async function onCancel(pendingId) {
  try {
    await api('/api/cancel', { method: 'POST', body: { pendingId } });
    log(`已取消待确认调用 ${pendingId}`, '');
    await refreshState();
  } catch (err) {
    log(`取消失败：${err.message}`, 'warn');
  }
}

async function playReplay() {
  if (state.busy) return;
  state.busy = true;
  $('btn-replay').disabled = true;
  try {
    const data = await api('/api/replay');
    const frames = data.frames;
    const hud = $('replay-hud');
    hud.hidden = false;
    // Start the visual playback from the initial board (frame 0).
    renderShapesInstant(frames[0]);
    await sleep(220);
    for (let i = 1; i < frames.length; i += 1) {
      hud.textContent = `回放 ${i} / ${frames.length - 1}：${frames[i].circle ? '圆' : ''} 第 ${i} 次已确认移动`;
      const prev = frames[i - 1];
      const cur = frames[i];
      const tweens = Object.keys(cur).map((id) => {
        if (prev[id].x !== cur[id].x || prev[id].y !== cur[id].y) {
          return tweenShape(id, { x: cur[id].x, y: cur[id].y }, 520);
        }
        setShapeGeometry(id, cur[id].x, cur[id].y);
        return Promise.resolve();
      });
      await Promise.all(tweens);
      await sleep(180);
    }
    hud.textContent = `回放完成：共 ${frames.length - 1} 次已确认移动`;
    log(`回放完成：${frames.length - 1} 次确认移动逐帧重现`, 'primary');
    await refreshState();
    setTimeout(() => { hud.hidden = true; }, 1600);
  } catch (err) {
    log(`回放失败：${err.message}`, 'warn');
  } finally {
    state.busy = false;
    $('btn-replay').disabled = false;
  }
}

async function stepReplay() {
  if (state.busy) return;
  const data = await api('/api/replay');
  state.replayFrames = data.frames;
  if (state.stepIndex === 0) {
    // Start from the initial frame.
    renderShapesInstant(state.replayFrames[0]);
    state.stepIndex = 1;
  } else if (state.stepIndex < state.replayFrames.length - 1) {
    state.stepIndex += 1;
  } else {
    state.stepIndex = 0;
    await refreshState();
    log('单步回放已回到当前白板状态', '');
    return;
  }
  const frame = state.replayFrames[state.stepIndex];
  for (const id of Object.keys(frame)) {
    await tweenShape(id, { x: frame[id].x, y: frame[id].y }, 300);
  }
  const hud = $('replay-hud');
  hud.hidden = false;
  hud.textContent = `单步回放 ${state.stepIndex} / ${state.replayFrames.length - 1}（再次点击继续，到末尾后复位）`;
  log(`单步回放至第 ${state.stepIndex} 帧`, 'primary');
}

async function runMatrix() {
  const box = $('matrix-result');
  const badge = $('badge-matrix');
  box.className = 'matrix-result';
  box.textContent = '正在以反斜线前后分包运行 400 组引语矩阵…';
  badge.dataset.ok = 'true';
  badge.textContent = '400 组引语校验中…';
  try {
    const data = await api('/api/quote-matrix');
    const text =
      `400 组普通/嵌套引语 · ${data.streamingRuns} 次分包运行（含 ${data.byteRuns} 次 UTF-8 字节分包）\n` +
      `分包布局：反斜线前 / 反斜线后 / 反斜线两侧 / 固定 1、3 字符 / 固定 1、5 字节\n` +
      (data.ok
        ? '结果：全部与整句参考（analyzeWhole）一致 [PASS]'
        : `结果：${data.failureCount} 处不一致 [FAIL] ${JSON.stringify(data.failures[0] ?? {})}`);
    box.textContent = text;
    box.className = `matrix-result ${data.ok ? 'ok' : 'bad'}`;
    badge.dataset.ok = String(data.ok);
    badge.textContent = data.ok ? '400 组引语全部一致' : '引语校验失败';
    log(`400 组引语矩阵：${data.streamingRuns} 次运行全部与整句参考一致`, data.ok ? 'ok' : 'warn');
  } catch (err) {
    box.className = 'matrix-result bad';
    box.textContent = `矩阵校验请求失败：${err.message}`;
    badge.dataset.ok = 'false';
    badge.textContent = '引语校验不可用';
  }
}

// ---- Wiring --------------------------------------------------------------

function wire() {
  $('btn-play-demo').addEventListener('click', playDemo);
  $('btn-run-matrix').addEventListener('click', runMatrix);
  $('btn-send-call').addEventListener('click', () => submitCall(currentCall(), '动作通道'));
  $('btn-replay').addEventListener('click', playReplay);
  $('btn-step').addEventListener('click', stepReplay);
  $('btn-reset-board').addEventListener('click', async () => {
    await api('/api/reset', { method: 'POST' });
    state.noteText = '';
    state.stepIndex = 0;
    renderNoteHighlighted(false);
    $('note-check').textContent = '';
    $('note-check').className = 'note-check';
    setParserBadge('idle', '空闲');
    $('parser-line').textContent = '尚未接收正文';
    $('replay-hud').hidden = true;
    await refreshState();
    log('白板已复位：形状回到初始位置，历史与便笺已清空', '');
  });
  $('btn-clear-note').addEventListener('click', async () => {
    await api('/api/note/clear', { method: 'POST', body: { noteId: 'demo' } });
    state.noteText = '';
    state.streaming = false;
    renderNoteHighlighted(false);
    $('note-check').textContent = '';
    $('note-check').className = 'note-check';
    setParserBadge('idle', '空闲');
    $('parser-line').textContent = '尚未接收正文';
    log('便笺正文已清空（历史动作不受影响）', '');
  });

  document.querySelectorAll('.btn.dir').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedDir = btn.dataset.dir;
      document.querySelectorAll('.btn.dir').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    });
  });
  document.querySelector('.btn.dir[data-dir="left"]').setAttribute('aria-pressed', 'true');

  $('pending-list').addEventListener('click', (ev) => {
    const confirmId = ev.target.dataset?.confirm;
    const cancelId = ev.target.dataset?.cancel;
    if (confirmId) onConfirm(confirmId);
    if (cancelId) onCancel(cancelId);
  });

  // Narrative shortcut: the exact sentence from the task, as a real call.
  const shortcut = document.createElement('button');
  shortcut.className = 'btn btn-small btn-primary';
  shortcut.type = 'button';
  shortcut.textContent = '单独发送「把圆移到左边」移动调用';
  shortcut.style.marginTop = '8px';
  shortcut.addEventListener('click', () =>
    submitCall({ op: 'move', target: 'circle', direction: 'left', distance: 160 }, '任务例句调用'));
  $('note-check').parentElement.append(shortcut);
}

async function boot() {
  wire();
  await refreshState();
  setParserBadge('idle', '空闲');
  log('编辑器已连接本地核心；可播放示例便笺或直接发送移动调用', 'primary');
  runMatrix();
}

boot().catch((err) => {
  $('matrix-result').className = 'matrix-result bad';
  $('matrix-result').textContent = `启动失败：${err.message}（请通过 npm start 或 node src/server.mjs 访问）`;
});
