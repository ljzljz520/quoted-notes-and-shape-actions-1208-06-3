export {
  QuoteStreamScanner,
  analyzeWhole,
  scanChunks,
  equivalentToReference,
  decodeRun,
  KIND,
  KIND_NAME,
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
  checkCaptionNarration,
  checkListenerSeats,
  checkNarrationStress,
  benchmarkThroughput,
  CANONICAL_NOTE,
  CANONICAL_SENTENCE,
  HALF_QUOTE_PREFIX,
  HALF_QUOTE_REST,
  THROUGHPUT_MIN_MIB_PER_S,
  MiB,
} from './selfcheck.mjs';
export {
  analyzeCaption,
  readingScript,
  isOperationPayload,
  CaptionRegistry,
} from './narration.mjs';
export {
  NarratorHub,
  SeatSession,
  percentileSummary,
  SEAT_CLOSED,
} from './listener-hub.mjs';
export {
  runStressScenario,
  alternatePackets,
  stressCaptionText,
  STRESS_LISTENERS,
  STRESS_DURATION_MS,
  STRESS_P95_LIMIT_MS,
  STRESS_INTERNAL_PARAMS,
} from './listener-stress.mjs';
export { benchmarkNarrationSustainability } from './narration-bench.mjs';
