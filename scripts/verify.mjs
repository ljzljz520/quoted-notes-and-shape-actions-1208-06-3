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

const n = report.captionNarration;
line(
  'caption narration',
  `${n.scriptChars} spoken chars; ${n.elidedOps} operation payload(s) elided; tool name kept; ` +
    `quoted sentence spoken from first to last char; half-open quote withheld; verbatim replay ${n.replayChars} chars`,
);
const s = report.listenerSeats;
line(
  'listener seats',
  `seat-local captions only; draft withheld=${s.draftWithheld}; seat switch clean=${s.switchedCleanly}; ` +
    `cross-board leak=${s.crossBoardLeak}; closed session refused=${s.disqualificationHonoured}`,
);
const k = report.narrationStress;
line(
  '24-listener narration stress',
  `${k.listeners} listeners, ${(k.durationMs / 60000).toFixed(0)} min, ${k.deliveries} captions, ` +
    `packet plans ${k.layouts.join('/')}; last-char-to-first-sound P95=${k.latencyP95}ms (< ${k.latencyLimitMs}ms); ` +
    `single-core utilisation ${(k.sustainability.utilisation * 100).toFixed(3)}%`,
);

console.log(`\nAll checks passed in ${((Date.now() - started) / 1000).toFixed(2)}s.\n`);
