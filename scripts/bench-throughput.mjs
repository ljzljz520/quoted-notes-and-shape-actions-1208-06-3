#!/usr/bin/env node
import { benchmarkThroughput, THROUGHPUT_MIN_MIB_PER_S } from '../src/selfcheck.mjs';

const result = benchmarkThroughput({ targetBytes: Number(process.env.BENCH_BYTES ?? 32 * 1024 * 1024) });
console.log(
  `editor ingest:        ${result.mibPerSecond.toFixed(2)} MiB/s\n` +
    `collecting scanner:   ${result.scannerMibPerSecond.toFixed(2)} MiB/s ` +
    `(${result.bytes} bytes in ${result.seconds.toFixed(3)}s, chunk=${result.chunkChars} chars)`,
);
console.log(`requirement: >= ${THROUGHPUT_MIN_MIB_PER_S} MiB/s -> ${result.meetsRequirement && result.scannerMeetsRequirement ? 'PASS' : 'FAIL'}`);
process.exit(result.meetsRequirement && result.scannerMeetsRequirement ? 0 : 1);
