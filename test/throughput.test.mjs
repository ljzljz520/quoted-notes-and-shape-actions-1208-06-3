import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { benchmarkThroughput, THROUGHPUT_MIN_MIB_PER_S, MiB } from '../src/selfcheck.mjs';

describe('single-core throughput', () => {
  test('editor ingestion and the collecting quote scanner both exceed 6 MiB/s', { timeout: 60000 }, () => {
    const result = benchmarkThroughput({ targetBytes: 24 * MiB });
    console.log(
      `throughput editor=${result.mibPerSecond.toFixed(2)} MiB/s, ` +
        `collecting scanner=${result.scannerMibPerSecond.toFixed(2)} MiB/s over ${(result.bytes / MiB).toFixed(0)} MiB`,
    );
    assert.ok(
      result.mibPerSecond >= THROUGHPUT_MIN_MIB_PER_S,
      `editor ingestion ${result.mibPerSecond.toFixed(2)} MiB/s < ${THROUGHPUT_MIN_MIB_PER_S}`,
    );
    assert.ok(
      result.scannerMibPerSecond >= THROUGHPUT_MIN_MIB_PER_S,
      `quote scanner ${result.scannerMibPerSecond.toFixed(2)} MiB/s < ${THROUGHPUT_MIN_MIB_PER_S}`,
    );
  });
});
