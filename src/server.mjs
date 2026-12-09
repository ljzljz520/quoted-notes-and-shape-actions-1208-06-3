// Zero-dependency HTTP server: serves the browser editor and exposes the same
// WhiteboardEditor core over JSON so the streaming scenario, confirm-only
// moves, replay and the 400-group matrix can be driven black-box.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, join, normalize, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { WhiteboardEditor } from './editor.mjs';
import { runQuoteMatrix } from './quote-matrix.mjs';
import { generateQuoteGroups } from './quote-groups.mjs';
import { analyzeWhole, scanChunks, equivalentToReference } from './quote-stream.mjs';
import { CaptionRegistry, analyzeCaption } from './narration.mjs';
import { NarratorHub, percentileSummary } from './listener-hub.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = resolve(here, '..', 'public');
const SRC_DIR = here;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const MAX_BODY_BYTES = 64 * 1024 * 1024;

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new Error(`request body exceeds ${MAX_BODY_BYTES} bytes`);
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw.trim()) return {};
  return JSON.parse(raw);
}

async function serveStatic(res, urlPath) {
  let rel = urlPath;
  let root = PUBLIC_DIR;
  if (rel === '/' || rel === '') rel = '/index.html';
  if (rel.startsWith('/src/')) {
    root = SRC_DIR;
    rel = rel.slice('/src/'.length);
  } else if (rel.startsWith('/')) {
    rel = rel.slice(1);
  }

  const filePath = normalize(join(root, rel));
  if (!filePath.startsWith(root + '/') && filePath !== root) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }

  try {
    const data = await readFile(filePath);
    const type = MIME[extname(filePath)] || 'application/octet-stream';
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
  }
}

export function createServer(session = new WhiteboardEditor()) {
  const registry = new CaptionRegistry();
  const hub = new NarratorHub({ registry });
  // One seat per whiteboard. The default board doubles as the editor's board.
  const BOARD_IDS = ['board-main', 'board-alt'];
  for (const boardId of BOARD_IDS) hub.defineSeat(`seat-${boardId}`, boardId);

  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;

    try {
      if (pathname === '/api/state' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, state: session.snapshot() });
        return;
      }

      if (pathname === '/api/replay' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, frames: session.replayFrames() });
        return;
      }

      if (pathname === '/api/quote-matrix' && req.method === 'GET') {
        const result = runQuoteMatrix(generateQuoteGroups());
        sendJson(res, 200, {
          ok: result.allPassed,
          groupCount: result.groupCount,
          streamingRuns: result.streamingRuns,
          byteRuns: result.byteRuns,
          failureCount: result.failureCount,
          failures: result.failures,
        });
        return;
      }

      if (pathname === '/api/quote-groups' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, count: 400, groups: generateQuoteGroups() });
        return;
      }

      if (pathname === '/api/seats' && req.method === 'GET') {
        sendJson(res, 200, {
          ok: true,
          seats: [...hub.seats.values()],
          listeners: [...hub.listeners.values()].map((s) => s.summary()),
          latency: percentileSummary(hub.aggregateLatencies()),
        });
        return;
      }

      if (pathname === '/api/board' && req.method === 'GET') {
        const boardId = url.searchParams.get('boardId') || 'board-main';
        sendJson(res, 200, { ok: true, board: registry.boardSnapshot(boardId) });
        return;
      }

      if (pathname.startsWith('/api/') && req.method === 'POST') {
        const body = await readJsonBody(req);

        if (pathname === '/api/reset') {
          sendJson(res, 200, { ok: true, state: session.reset() });
          return;
        }

        if (pathname === '/api/note/chunk') {
          const noteId = body.noteId || 'note-1';
          if (typeof body.chunk !== 'string') throw new Error('body.chunk must be a string');
          const delta = session.ingestNoteChunk(noteId, body.chunk);
          sendJson(res, 200, { ok: true, ...delta });
          return;
        }

        if (pathname === '/api/note/finish') {
          const finished = session.finishNote(body.noteId || 'note-1');
          sendJson(res, 200, { ok: true, noteId: finished.noteId, text: finished.text, canonical: finished.canonical });
          return;
        }

        if (pathname === '/api/note/clear') {
          sendJson(res, 200, { ok: true, ...session.clearNote(body.noteId || 'note-1') });
          return;
        }

        if (pathname === '/api/action') {
          const call = body.call && typeof body.call === 'object' ? body.call : body;
          const pending = session.submitMoveCall(call, body.pendingId ? { pendingId: body.pendingId } : {});
          sendJson(res, 201, { ok: true, pending });
          return;
        }

        if (pathname === '/api/confirm') {
          if (!body.pendingId) throw new Error('body.pendingId required');
          const entry = session.confirmMove(body.pendingId);
          sendJson(res, 200, { ok: true, entry, state: session.snapshot() });
          return;
        }

        if (pathname === '/api/cancel') {
          if (!body.pendingId) throw new Error('body.pendingId required');
          const pending = session.cancelMove(body.pendingId);
          sendJson(res, 200, { ok: true, pending, state: session.snapshot() });
          return;
        }

        if (pathname === '/api/confirm-all') {
          const entries = session.confirmAllPending();
          sendJson(res, 200, { ok: true, entries, state: session.snapshot() });
          return;
        }

        if (pathname === '/api/quote/equivalence') {
          const { sentence, chunks } = body;
          if (typeof sentence !== 'string' || !Array.isArray(chunks)) {
            throw new Error('body requires { sentence: string, chunks: string[] }');
          }
          sendJson(res, 200, {
            ok: true,
            match: equivalentToReference(chunks, sentence),
            reference: analyzeWhole(sentence),
            streamed: scanChunks(chunks),
          });
          return;
        }

        if (pathname === '/api/caption/chunk') {
          const boardId = body.boardId || 'board-main';
          const captionId = body.captionId || 'caption-1';
          if (typeof body.chunk !== 'string') throw new Error('body.chunk must be a string');
          const delta = registry.pushChunk(boardId, captionId, body.chunk, Date.now());
          sendJson(res, 200, { ok: true, ...delta });
          return;
        }

        if (pathname === '/api/caption/finish') {
          const boardId = body.boardId || 'board-main';
          const captionId = body.captionId || 'caption-1';
          const caption = registry.finishCaption(boardId, captionId, Date.now());
          // A finished, balanced caption is announced to every listener seated
          // on this board; an unbalanced one stays invisible.
          const receipt = caption.visible ? hub.deliver(boardId, captionId) : { delivered: [], refused: 'caption withheld' };
          sendJson(res, 200, { ok: true, caption, delivered: receipt.delivered });
          return;
        }

        if (pathname === '/api/seat/select') {
          if (typeof body.listenerId !== 'string' || typeof body.seatId !== 'string') {
            throw new Error('body requires { listenerId: string, seatId: string }');
          }
          const seatSession = hub.selectSeat(body.listenerId, body.seatId);
          // Re-deliver captions that completed before this listener joined,
          // registering them on the fresh session so they can be replayed.
          const backfill = hub.deliverVisible(seatSession.boardId);
          sendJson(res, 200, {
            ok: true,
            seatId: seatSession.seatId,
            boardId: seatSession.boardId,
            backfilled: backfill.filter((r) => r.delivered.length > 0).map((r) => r.captionId),
          });
          return;
        }

        if (pathname === '/api/seat/leave') {
          if (typeof body.listenerId !== 'string') throw new Error('body.listenerId required');
          sendJson(res, 200, { ok: true, summary: hub.disconnect(body.listenerId) });
          return;
        }

        if (pathname === '/api/narration/poll') {
          sendJson(res, 200, { ok: true, started: hub.pollAll(Date.now()) });
          return;
        }

        if (pathname === '/api/narration/replay') {
          if (typeof body.listenerId !== 'string' || typeof body.captionId !== 'string') {
            throw new Error('body requires { listenerId, captionId }');
          }
          const seatSession = hub.sessionOf(body.listenerId);
          if (!seatSession) throw new Error(`no active seat session for listener ${body.listenerId}`);
          sendJson(res, 200, { ok: true, audit: seatSession.auditVerbatim(body.captionId) });
          return;
        }

        if (pathname === '/api/narration/compile') {
          if (typeof body.text !== 'string') throw new Error('body.text must be a string');
          sendJson(res, 200, { ok: true, analysis: analyzeCaption(body.text) });
          return;
        }

        sendJson(res, 404, { ok: false, error: `unknown api route: ${pathname}` });
        return;
      }

      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { ok: false, error: `unknown api route: ${pathname}` });
        return;
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        await serveStatic(res, pathname);
        return;
      }

      res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('method not allowed');
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err?.message || String(err) });
    }
  });
}

export function main() {
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || '0.0.0.0';
  const server = createServer();
  server.listen(port, host, () => {
    console.log(`Whiteboard note editor running: http://localhost:${port}/`);
    console.log(`  API state:  GET  http://localhost:${port}/api/state`);
    console.log(`  Quote matrix: GET http://localhost:${port}/api/quote-matrix`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  return server;
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  main();
}
