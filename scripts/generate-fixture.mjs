#!/usr/bin/env node
// Writes the deterministic 400-group corpus as a standalone JSON fixture so the
// cases can be inspected or consumed by an external checker.

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateQuoteGroups, CATEGORY_COUNTS } from '../src/quote-groups.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, '../test/fixtures/quote-groups-400.json');
mkdirSync(dirname(out), { recursive: true });

const groups = generateQuoteGroups();
const fixture = {
  format: 'whiteboard-quote-groups/v1',
  count: groups.length,
  categoryCounts: CATEGORY_COUNTS,
  packetPlans: ['backslash-before', 'backslash-after', 'backslash-around', 'fixed-3', 'fixed-1', 'utf8-bytes-5', 'utf8-bytes-1'],
  reference: 'Every packetized run must equal analyzeWhole(group.sentence) canonical output.',
  groups: groups.map(({ id, category, sentence, meta }) => ({ id, category, sentence, meta })),
};
writeFileSync(out, `${JSON.stringify(fixture, null, 2)}\n`, 'utf8');
console.log(`wrote ${groups.length} quote groups to ${out}`);
