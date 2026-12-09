import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  QuoteStreamScanner,
  analyzeWhole,
  scanChunks,
  decodeRun,
} from '../src/quote-stream.mjs';
import { splitAroundBackslashes, splitAtIndices } from '../src/quote-matrix.mjs';

describe('QuoteStreamScanner basics', () => {
  test('parses an ordinary ASCII quote pair', () => {
    const c = analyzeWhole('写着"把圆移到左边"。');
    assert.equal(c.quoteDepth, 0);
    const delims = c.tokens.filter((t) => t.kind === 'delim');
    assert.deepEqual(
      delims.map((d) => [d.side, d.q, d.ch]),
      [
        ['open', 'ascii-double', '"'],
        ['close', 'ascii-double', '"'],
      ],
    );
    assert.equal(c.raw, '写着"把圆移到左边"。');
    const quotedRun = c.tokens.find((t) => t.kind === 'run' && t.ctx === 'ascii-double');
    assert.equal(quotedRun.raw, '把圆移到左边');
    assert.equal(quotedRun.decoded, '把圆移到左边');
  });

  test('closing ASCII quote closes even though open/close char is identical', () => {
    const c = analyzeWhole('"a" and "b"');
    const opens = c.tokens.filter((t) => t.kind === 'delim' && t.side === 'open');
    const closes = c.tokens.filter((t) => t.kind === 'delim' && t.side === 'close');
    assert.equal(opens.length, 2);
    assert.equal(closes.length, 2);
    assert.equal(c.quoteDepth, 0);
  });

  test('escaped inner quotes form a nested-looking pair and decode correctly', () => {
    const raw = String.raw`外层"她说：\"把圆移到左边\"结束"`;
    const c = analyzeWhole(raw);
    assert.equal(c.quoteDepth, 0);
    // Only the two outer unescaped quotes are delimiters.
    const delims = c.tokens.filter((t) => t.kind === 'delim');
    assert.equal(delims.length, 2);
    const inner = c.tokens.find((t) => t.kind === 'run' && t.ctx === 'ascii-double');
    assert.ok(inner.raw.includes(String.raw`\"把圆移到左边\"`));
    assert.ok(inner.decoded.includes('"把圆移到左边"'));
    assert.equal(decodeRun(String.raw`a\\b\"c`), String.raw`a\b"c`);
  });

  test('Chinese curly quotes nest with distinct open/close delimiters', () => {
    const c = analyzeWhole('“外层‘内层’收尾”');
    assert.equal(c.quoteDepth, 0);
    const sides = c.tokens.filter((t) => t.kind === 'delim').map((d) => d.ch);
    assert.deepEqual(sides, ['“', '‘', '’', '”']);
  });

  test('three-level mixed nesting keeps the stack balanced', () => {
    const c = analyzeWhole('“a ‘b “c” d’ e”');
    assert.equal(c.quoteDepth, 0);
    assert.deepEqual(c.openQuotes, []);
  });

  test('unmatched closing delimiter is treated as literal text', () => {
    const c = analyzeWhole('a”b');
    assert.equal(c.quoteDepth, 0);
    assert.equal(c.raw, 'a”b');
    assert.equal(c.tokens.filter((t) => t.kind === 'delim').length, 0);
  });

  test('a trailing backslash keeps escape-pending state across chunks', () => {
    const scanner = new QuoteStreamScanner();
    scanner.push('路径 C:\\'); // ends with one raw backslash
    assert.equal(scanner.escapePending, true);
    assert.equal(scanner.state, 'escape-pending');
    scanner.push('tmp"x"'); // the char after '\' is 't' (escaped literal), then quotes balance
    const c = scanner.finish();
    assert.equal(c.quoteDepth, 0);
    assert.equal(c.raw, String.raw`路径 C:\tmp"x"`);
  });

  test('splitting exactly before and after a backslash gives identical canonical output', () => {
    const sentence = String.raw`备注："a\"b\\c" 完成`;
    const reference = analyzeWhole(sentence);
    for (const mode of ['before', 'after', 'around']) {
      const chunks = splitAroundBackslashes(sentence, mode);
      const streamed = scanChunks(chunks);
      assert.deepEqual(streamed, reference, `mode ${mode} mismatch`);
    }
  });

  test('splitAtIndices validates and sorts cuts', () => {
    assert.deepEqual(splitAtIndices('abcdef', [3, 1, 3, 0, 99]), ['a', 'bc', 'def']);
  });

  test('non-collecting scanner reports state without tokens', () => {
    const s = new QuoteStreamScanner({ collect: false });
    s.push('"abc');
    assert.equal(s.quoteDepth, 1);
    assert.equal(s.state, 'in-quote:ascii-double');
    const out = s.finish();
    assert.equal(out.tokens.length, 0);
    assert.deepEqual(out.openQuotes, ['ascii-double']);
  });
});
