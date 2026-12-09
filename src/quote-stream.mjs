// Streaming quote / backslash-aware scanner.
//
// The scanner is a single state machine that is safe to feed in arbitrary
// chunks: a quote opened in one chunk may close in a later one, and a
// backslash that lands at a chunk boundary keeps its "escape next char"
// state until the next chunk arrives.
//
// Two modes share the same transition loop:
//   collect: true  -> retains canonical tokens (matrix / whole-reference)
//   collect: false -> only quote-stack/escape state (high-throughput ingest)
//
// Both the one-shot reference (analyzeWhole) and the chunked streaming path
// run the exact same transitions, so canonical token streams are identical.

export const KIND = {
  'ascii-double': 1,
  'ascii-single': 2,
  'curly-double': 3,
  'curly-single': 4,
};

export const KIND_NAME = {
  1: 'ascii-double',
  2: 'ascii-single',
  3: 'curly-double',
  4: 'curly-single',
};

// UTF-16 code units of the delimiter characters (all are BMP).
const CODE_BACKSLASH = 0x5c; // 92
const CODE_ASCII_DQ = 0x22; // 34  "
const CODE_ASCII_SQ = 0x27; // 39  '
const CODE_CURLY_D_OPEN = 0x201c; // 8220 “
const CODE_CURLY_D_CLOSE = 0x201d; // 8221 ”
const CODE_CURLY_S_OPEN = 0x2018; // 8216 ‘
const CODE_CURLY_S_CLOSE = 0x2019; // 8217 ’

const OPEN_CODE = new Map([
  [CODE_ASCII_DQ, KIND['ascii-double']],
  [CODE_ASCII_SQ, KIND['ascii-single']],
  [CODE_CURLY_D_OPEN, KIND['curly-double']],
  [CODE_CURLY_S_OPEN, KIND['curly-single']],
]);

const CLOSE_CODE = new Map([
  [CODE_ASCII_DQ, KIND['ascii-double']],
  [CODE_ASCII_SQ, KIND['ascii-single']],
  [CODE_CURLY_D_CLOSE, KIND['curly-double']],
  [CODE_CURLY_S_CLOSE, KIND['curly-single']],
]);

export const CLOSE_CHAR_FOR_KIND = {
  'ascii-double': '"',
  'ascii-single': "'",
  'curly-double': '”',
  'curly-single': '’',
};

function decodeEscapePair(raw, i) {
  const c = raw[i + 1];
  switch (c) {
    case 'n': return ['\n', 2];
    case 't': return ['\t', 2];
    case 'r': return ['\r', 2];
    case 'b': return ['\b', 2];
    case 'f': return ['\f', 2];
    case 'v': return ['\v', 2];
    case '0': return ['\0', 2];
    case '\\': return ['\\', 2];
    case '"': return ['"', 2];
    case "'": return ["'", 2];
    case 'u': {
      const hex = raw.slice(i + 2, i + 6);
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        return [String.fromCharCode(Number.parseInt(hex, 16)), 6];
      }
      return [c, 2];
    }
    case 'x': {
      const hex = raw.slice(i + 2, i + 4);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        return [String.fromCharCode(Number.parseInt(hex, 16)), 4];
      }
      return [c, 2];
    }
    default:
      return [c, 2];
  }
}

// Decode backslash escapes inside a raw run. A lone trailing backslash (only
// possible while a stream is still open) is preserved as-is.
export function decodeRun(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === '\\' && i + 1 < raw.length) {
      const [decoded, advance] = decodeEscapePair(raw, i);
      out += decoded;
      i += advance - 1;
    } else {
      out += raw[i];
    }
  }
  return out;
}

export class QuoteStreamScanner {
  constructor(options = {}) {
    this.collect = options.collect !== false;
    this.reset();
  }

  reset() {
    /** @type {Array<{kind:'run', depth:number, ctx:string|null, raw:string}>} */
    this.tokens = [];
    /** @type {number[]} quote stack frames (KIND ids) */
    this.stack = [];
    this.escapePending = false;
    this.ended = false;
    this.totalChars = 0;
    this._activeRun = null;
  }

  get quoteDepth() {
    return this.stack.length;
  }

  get state() {
    if (this.escapePending) return 'escape-pending';
    if (this.stack.length > 0) return `in-quote:${KIND_NAME[this.stack[this.stack.length - 1]]}`;
    return 'text';
  }

  _beginRun() {
    const depth = this.stack.length;
    const ctx = depth > 0 ? KIND_NAME[this.stack[depth - 1]] : null;
    const run = { kind: 'run', depth, ctx, raw: '' };
    this.tokens.push(run);
    this._activeRun = run;
    return run;
  }

  _addChar(ch) {
    let run = this._activeRun;
    const depth = this.stack.length;
    const ctx = depth > 0 ? KIND_NAME[this.stack[depth - 1]] : null;
    if (!run || run.depth !== depth || run.ctx !== ctx) {
      run = this._beginRun();
    }
    run.raw += ch;
  }

  _flushRun() {
    this._activeRun = null;
  }

  // Feed one string chunk. Returns this for chaining.
  push(chunk) {
    if (this.ended) throw new Error('QuoteStreamScanner: push after finish()');
    if (typeof chunk !== 'string') {
      throw new TypeError('QuoteStreamScanner.push expects a string');
    }

    const collect = this.collect;
    const stack = this.stack;
    let escapePending = this.escapePending;
    this.totalChars += chunk.length;

    for (let i = 0; i < chunk.length; i += 1) {
      const code = chunk.charCodeAt(i);
      const ch = chunk[i];

      if (escapePending) {
        // The character following a backslash is literal, even if it is a
        // quote or another backslash.
        escapePending = false;
        if (collect) this._addChar(ch);
        continue;
      }

      if (code === CODE_BACKSLASH) {
        escapePending = true;
        if (collect) this._addChar(ch);
        continue;
      }

      const closeId = CLOSE_CODE.get(code);
      if (closeId !== undefined && stack[stack.length - 1] === closeId) {
        // Matching closing delimiter. Close-first matters for ASCII quotes
        // whose open and close character is identical.
        if (collect) {
          this._flushRun();
          this.tokens.push({ kind: 'delim', side: 'close', q: KIND_NAME[closeId], ch });
        }
        stack.pop();
        continue;
      }

      const openId = OPEN_CODE.get(code);
      if (openId !== undefined) {
        if (collect) {
          this._flushRun();
          this.tokens.push({ kind: 'delim', side: 'open', q: KIND_NAME[openId], ch });
        }
        stack.push(openId);
        continue;
      }

      // Ordinary character, or an unmatched closing delimiter treated as text.
      if (collect) this._addChar(ch);
    }

    this.escapePending = escapePending;
    return this;
  }

  // Close the input. A trailing pending escape is reported via escapePending;
  // an unclosed quote stays reported via openQuotes.
  finish() {
    this.ended = true;
    this._flushRun();
    if (!this.collect) {
      return {
        tokens: [],
        quoteDepth: this.stack.length,
        openQuotes: this.stack.map((id) => KIND_NAME[id]),
        escapePending: this.escapePending,
        totalChars: this.totalChars,
        raw: '',
      };
    }
    return this.canonical();
  }

  // JSON-safe canonical representation. Contiguous runs with identical
  // (depth, context) are merged, so chunk boundaries never affect the result.
  canonical() {
    const tokens = this.tokens.map((t) => {
      if (t.kind === 'run') {
        return { kind: 'run', depth: t.depth, ctx: t.ctx, raw: t.raw, decoded: decodeRun(t.raw) };
      }
      return { ...t };
    });
    return {
      tokens,
      quoteDepth: this.stack.length,
      openQuotes: this.stack.map((id) => KIND_NAME[id]),
      escapePending: this.escapePending,
      totalChars: this.totalChars,
      raw: tokens.reduce((acc, t) => acc + (t.kind === 'run' ? t.raw : t.ch), ''),
    };
  }
}

// One-shot reference: parse a complete sentence in a single push.
export function analyzeWhole(sentence) {
  const scanner = new QuoteStreamScanner();
  scanner.push(sentence);
  return scanner.finish();
}

// Drive a fresh scanner with an array of chunks and finish it.
export function scanChunks(chunks) {
  const scanner = new QuoteStreamScanner();
  for (const chunk of chunks) scanner.push(chunk);
  return scanner.finish();
}

// True when the canonical token streams of chunked and one-shot runs agree.
export function equivalentToReference(chunks, sentence) {
  const streamed = scanChunks(chunks);
  const reference = analyzeWhole(sentence);
  return JSON.stringify(streamed) === JSON.stringify(reference);
}
