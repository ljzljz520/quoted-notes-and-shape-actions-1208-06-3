import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { checkHalfQuoteStallRealTimers } from '../src/selfcheck.mjs';

describe('real wall-clock half-quote stall', () => {
  test('waiting 2.15s at a half quote adds no history and does not move the circle', { timeout: 15000 }, async () => {
    const result = await checkHalfQuoteStallRealTimers(2150);
    assert.equal(result.idleFired, true, 'the 2s idle watchdog should fire');
    assert.equal(result.historyLength, 0);
    assert.equal(result.circleX, result.initialX);
  });
});
