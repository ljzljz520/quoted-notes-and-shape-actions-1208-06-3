#!/usr/bin/env node
// Runs every acceptance criterion and prints a human-readable report.
// Exit code is non-zero if any check fails.

import { runAllChecks } from '../src/selfcheck.mjs';

const started = Date.now();
const report = await runAllChecks();

const line = (name, detail) => console.log(`  PASS  ${name}  ${detail}`);

console.log('\nWhiteboard editor acceptance verification\n');
line(
  '400 quote groups',
  `${report.quoteMatrix.groups} groups / ${report.quoteMatrix.streamingRuns} streaming runs ` +
    `(incl. ${report.quoteMatrix.byteRuns} UTF-8 byte-packet runs) all match whole-sentence reference`,
);
line(
  'canonical scenario',
  `note preserved (${report.scenario.noteChars} chars, ${report.scenario.sentenceOccurrences}× "把圆移到左边"); ` +
    `confirmed moves=${report.scenario.confirmedMoves}; replay frames=${report.scenario.replayFrames}; circle x=${report.scenario.circleXAfter}`,
);
line(
  'half-quote stall (virtual clock)',
  `idle at ${report.manualStall.idleAtMs}ms fired ${report.manualStall.idleEvents}×; history=${report.manualStall.historyAfterStall}`,
);
line(
  'half-quote stall (real timers)',
  `waited ${report.realStall.waitedMs}ms; idleFired=${report.realStall.idleFired}; history=${report.realStall.historyLength}; circle unchanged`,
);
const t = report.throughput;
line(
  'single-core throughput',
  `editor ingest ${t.mibPerSecond.toFixed(2)} MiB/s; collecting quote scanner ${t.scannerMibPerSecond.toFixed(2)} MiB/s ` +
    `over ${(t.bytes / 1024 / 1024).toFixed(1)} MiB (limit ${6} MiB/s, chunk=${t.chunkChars} chars)`,
);

console.log(`\nAll checks passed in ${((Date.now() - started) / 1000).toFixed(2)}s.\n`);
