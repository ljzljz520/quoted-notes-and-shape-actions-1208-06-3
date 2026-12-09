export {
  QuoteStreamScanner,
  analyzeWhole,
  scanChunks,
  equivalentToReference,
  decodeRun,
  QUOTE_KINDS,
} from './quote-stream.mjs';
export {
  runQuoteMatrix,
  assertQuoteMatrix,
  splitAtIndices,
  splitAroundBackslashes,
  splitFixed,
  splitUtf8Bytes,
} from './quote-matrix.mjs';
export { generateQuoteGroups, CATEGORY_COUNTS } from './quote-groups.mjs';
export {
  WhiteboardEditor,
  initialShapes,
  resolveMoveDelta,
  applyMoveEntry,
  replayFrames,
  DIRECTION_DELTA,
  IDLE_DELAY_MS,
} from './editor.mjs';
export { createManualClock, realTimers } from './clock.mjs';
export {
  runAllChecks,
  checkQuoteMatrix,
  checkCanonicalScenario,
  checkHalfQuoteStallWithManualClock,
  checkHalfQuoteStallRealTimers,
  benchmarkThroughput,
  CANONICAL_NOTE,
  CANONICAL_SENTENCE,
  HALF_QUOTE_PREFIX,
  HALF_QUOTE_REST,
  THROUGHPUT_MIN_MIB_PER_S,
  MiB,
} from './selfcheck.mjs';
