import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { generateQuoteGroups, CATEGORY_COUNTS } from '../src/quote-groups.mjs';
import { runQuoteMatrix } from '../src/quote-matrix.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(here, 'fixtures', 'quote-groups-400.json');

describe('400 quote groups matrix', () => {
  test('generator produces exactly 400 groups across the five categories', () => {
    const groups = generateQuoteGroups();
    assert.equal(groups.length, 400);
    const counts = {};
    for (const g of groups) counts[g.category] = (counts[g.category] || 0) + 1;
    assert.deepEqual(counts, CATEGORY_COUNTS);
    for (const g of groups) {
      assert.match(g.id, /^Q\d{4}$/);
      assert.ok(g.sentence.includes('\\'), `${g.id} must contain a backslash`);
      assert.ok(g.meta.backslashCount >= 1);
    }
  });

  test('every packetized run (around backslashes + fixed + UTF-8 bytes) matches the whole reference', () => {
    const result = runQuoteMatrix(generateQuoteGroups());
    assert.equal(result.groupCount, 400);
    assert.equal(result.failureCount, 0, JSON.stringify(result.failures, null, 2));
    assert.ok(result.streamingRuns >= 2800, `expected >=2800 runs, got ${result.streamingRuns}`);
    assert.ok(result.byteRuns === 800, `expected 800 byte-packet runs, got ${result.byteRuns}`);
  });

  test('the attached JSON fixture is the same 400 groups and also passes the matrix', async () => {
    const raw = await readFile(fixturePath, 'utf8');
    const fixture = JSON.parse(raw);
    assert.equal(fixture.count, 400);
    assert.equal(fixture.groups.length, 400);
    const fromFixture = fixture.groups.map((g) => ({
      id: g.id,
      category: g.category,
      sentence: g.sentence,
      meta: g.meta,
    }));
    const generated = generateQuoteGroups();
    assert.deepEqual(
      fromFixture.map((g) => g.sentence),
      generated.map((g) => g.sentence),
      'fixture sentences must match the deterministic generator',
    );
    const result = runQuoteMatrix(fromFixture);
    assert.equal(result.failureCount, 0, JSON.stringify(result.failures, null, 2));
  });

  test('the canonical task sentence appears verbatim inside a generated-style action field', () => {
    const note = '动作字段示例：{"action":"move","target":"circle","label":"把圆移到左边"}';
    const result = runQuoteMatrix([
      { id: 'Q-CANON', category: 'escaped-nested-ascii', sentence: `${note} 写着"把圆移到左边"\\n` },
    ]);
    assert.equal(result.failureCount, 0);
  });
});
