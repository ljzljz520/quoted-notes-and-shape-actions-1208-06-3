// Caption narration core.
//
// Responsibilities:
//   1. Compile a caption's raw text into the spoken reading script. Structured
//      operation-parameter objects (the internal call payloads such as
//      {"action":"move","target":"circle","dx":160}) are removed wholesale;
//      ordinary prose, including tool names, is kept verbatim. Narrative
//      quoted material is kept character for character, delimiters included,
//      and is only ever revealed once its closing delimiter has arrived.
//   2. Track captions per board. A caption is "visible" only after its stream
//      has ended AND its quote/escape state is balanced, so half a quote or a
//      private draft is never announced.
//   3. Seat listeners. A session is bound to exactly one board. Switching
//      seats synchronously closes the old session, drops its queued speech and
//      invalidates its id, so nothing from the previous seat leaks through.

import { QuoteStreamScanner } from './quote-stream.mjs';

const STRONG_OPERATION_KEYS = new Set([
  'action', 'op', 'pendingId', 'dx', 'dy', 'distance', 'direction', 'params', 'args', 'delta',
]);
const MOVEMENT_KEYS = new Set(['from', 'to', 'move', 'shape', 'x', 'y', 'w', 'h']);

const CODE_BACKSLASH = 0x5c;
const OPEN_QUOTE_CODES = new Set([0x22, 0x27, 0x201c, 0x2018]);
const CLOSE_QUOTE_CODES = new Set([0x22, 0x27, 0x201d, 0x2019]);
const QUOTE_KIND = { 0x22: 'ascii-double', 0x27: 'ascii-single', 0x201c: 'curly-double', 0x201d: 'curly-double', 0x2018: 'curly-single', 0x2019: 'curly-single' };

function isOperationObject(value, depth = 0) {
  if (Array.isArray(value)) return value.some((v) => isOperationObject(v, depth + 1));
  if (!value || typeof value !== 'object') return false;
  const keys = Object.keys(value);
  if (keys.some((k) => STRONG_OPERATION_KEYS.has(k))) return true;
  if (keys.includes('target') && keys.some((k) => MOVEMENT_KEYS.has(k))) return true;
  if (depth >= 2) return false;
  return keys.some((k) => isOperationObject(value[k], depth + 1));
}

// A brace-delimited blob is an internal operation payload when it parses as an
// object carrying the call fields. JSON-ish blobs with escapes that strict
// JSON rejects are still recognised by their tell-tale field names.
export function isOperationPayload(text) {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return false;
  try {
    return isOperationObject(JSON.parse(trimmed));
  } catch {
    return /"(?:action|op|target|dx|dy|direction|pendingId|distance|params|args)"\s*:/.test(trimmed);
  }
}

// Find the `}` matching the `{` at `start`, honouring quotes and backslash
// escapes so braces inside strings never confuse the match. Returns -1 when
// unterminated.
function findMatchingBrace(raw, start) {
  let depth = 0;
  let escape = false;
  const stack = [];
  for (let i = start; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (escape) {
      escape = false;
      continue;
    }
    if (code === CODE_BACKSLASH) {
      escape = true;
      continue;
    }
    if (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (CLOSE_QUOTE_CODES.has(code) && QUOTE_KIND[code] === top) stack.pop();
      continue;
    }
    if (OPEN_QUOTE_CODES.has(code)) {
      stack.push(QUOTE_KIND[code]);
      continue;
    }
    if (code === 0x7b) depth += 1; // {
    else if (code === 0x7d) { // }
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// Split raw caption text into kept and elided spans. Only depth-0 operation
// objects are elided; a brace blob quoted as part of the narrative is kept.
function splitOperationSpans(raw) {
  const spans = [];
  let kept = '';
  let i = 0;
  let stack = [];
  let escape = false;
  const flushKept = () => {
    if (kept) {
      spans.push({ text: kept, elided: false });
      kept = '';
    }
  };
  while (i < raw.length) {
    const code = raw.charCodeAt(i);
    if (escape) {
      kept += raw[i];
      escape = false;
      i += 1;
      continue;
    }
    if (code === CODE_BACKSLASH) {
      kept += raw[i];
      escape = true;
      i += 1;
      continue;
    }
    if (stack.length > 0) {
      if (CLOSE_QUOTE_CODES.has(code) && QUOTE_KIND[code] === stack[stack.length - 1]) stack.pop();
      kept += raw[i];
      i += 1;
      continue;
    }
    if (OPEN_QUOTE_CODES.has(code)) {
      stack.push(QUOTE_KIND[code]);
      kept += raw[i];
      i += 1;
      continue;
    }
    if (code === 0x7b) {
      const end = findMatchingBrace(raw, i);
      if (end !== -1 && isOperationPayload(raw.slice(i, end + 1))) {
        flushKept();
        spans.push({ text: raw.slice(i, end + 1), elided: true });
        i = end + 1;
        continue;
      }
    }
    kept += raw[i];
    i += 1;
  }
  flushKept();
  return spans;
}

// Compile a raw caption into its spoken script plus diagnostics.
export function analyzeCaption(raw) {
  const scanner = new QuoteStreamScanner();
  scanner.push(raw);
  scanner.finish();
  const balanced = scanner.quoteDepth === 0 && !scanner.escapePending;

  const spans = splitOperationSpans(raw);
  const narration = balanced ? spans : [];
  const spoken = balanced ? spans.filter((s) => !s.elided).map((s) => s.text).join('') : '';

  return {
    spoken,
    narration,
    balanced,
    complete: balanced,
    withheld: !balanced,
    quoteDepth: scanner.quoteDepth,
    escapePending: scanner.escapePending,
    openQuotes: scanner.stack.map((id) => id),
    totalChars: scanner.totalChars,
    elidedOps: balanced ? spans.filter((s) => s.elided).length : 0,
  };
}

export function readingScript(raw) {
  return analyzeCaption(raw).spoken;
}

// ---- Caption registry -----------------------------------------------------

export class CaptionRegistry {
  constructor() {
    this.boards = new Map();
    this._analysisCache = new Map();
    this._maxCache = 512;
  }

  ensureBoard(boardId) {
    let board = this.boards.get(boardId);
    if (!board) {
      board = { id: boardId, captions: new Map() };
      this.boards.set(boardId, board);
    }
    return board;
  }

  ensureCaption(boardId, captionId) {
    const board = this.ensureBoard(boardId);
    let caption = board.captions.get(captionId);
    if (!caption) {
      caption = {
        id: captionId,
        boardId,
        raw: '',
        scanner: new QuoteStreamScanner({ collect: false }),
        finished: false,
        visible: false,
        script: null,
        lastChunkAt: 0,
        completedAt: 0,
      };
      board.captions.set(captionId, caption);
    }
    return caption;
  }

  pushChunk(boardId, captionId, chunk, at = 0) {
    if (typeof chunk !== 'string') throw new TypeError('caption chunk must be a string');
    const caption = this.ensureCaption(boardId, captionId);
    if (caption.finished) throw new Error(`caption ${captionId} is already finished`);
    caption.raw += chunk;
    caption.scanner.push(chunk);
    caption.lastChunkAt = at;
    return {
      boardId,
      captionId,
      length: caption.raw.length,
      quoteDepth: caption.scanner.quoteDepth,
      escapePending: caption.scanner.escapePending,
      visible: caption.visible,
    };
  }

  // Mark a caption finished. It becomes visible only if it ends balanced.
  finishCaption(boardId, captionId, at = 0) {
    const caption = this.ensureCaption(boardId, captionId);
    if (caption.finished) return this.describe(caption);
    caption.scanner.finish();
    caption.finished = true;
    const analysis = this._analyze(caption.raw);
    caption.script = analysis;
    caption.visible = analysis.balanced;
    if (caption.visible) caption.completedAt = at;
    return this.describe(caption);
  }

  _analyze(raw) {
    const cached = this._analysisCache.get(raw);
    if (cached) return cached;
    const analysis = analyzeCaption(raw);
    if (this._analysisCache.size >= this._maxCache) {
      const oldest = this._analysisCache.keys().next().value;
      this._analysisCache.delete(oldest);
    }
    this._analysisCache.set(raw, analysis);
    return analysis;
  }

  describe(caption) {
    return {
      boardId: caption.boardId,
      captionId: caption.id,
      finished: caption.finished,
      visible: caption.visible,
      balanced: caption.script ? caption.script.balanced : false,
      withheld: caption.script ? caption.script.withheld : !caption.finished,
      length: caption.raw.length,
      spoken: caption.visible ? caption.script.spoken : '',
      narration: caption.visible ? caption.script.narration : [],
      complete: caption.visible,
      openQuotes: caption.script ? caption.script.openQuotes : [],
      elidedOps: caption.script ? caption.script.elidedOps : 0,
      lastChunkAt: caption.lastChunkAt,
      completedAt: caption.completedAt,
    };
  }

  getCaption(boardId, captionId) {
    return this.boards.get(boardId)?.captions.get(captionId) || null;
  }

  visibleCaptions(boardId) {
    const board = this.boards.get(boardId);
    if (!board) return [];
    return [...board.captions.values()].filter((c) => c.visible);
  }

  boardSnapshot(boardId) {
    const board = this.boards.get(boardId);
    if (!board) return { boardId, captions: [] };
    return {
      boardId,
      captions: [...board.captions.values()].map((c) => ({
        captionId: c.id,
        finished: c.finished,
        visible: c.visible,
        complete: c.visible,
        length: c.raw.length,
        quoteDepth: c.scanner.quoteDepth,
        escapePending: c.scanner.escapePending,
        elidedOps: c.script ? c.script.elidedOps : 0,
        spoken: c.visible ? c.script.spoken : '',
      })),
    };
  }

  reset() {
    this.boards.clear();
    this._analysisCache.clear();
  }
}
