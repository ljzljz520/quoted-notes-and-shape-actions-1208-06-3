// 400-group quote packet matrix.
//
// For every group we cut the sentence into packets in layouts that straddle
// each backslash:
//   - "before"  : boundary immediately before every backslash (the '\' starts
//                 the next packet)
//   - "after"   : boundary immediately after every backslash (the '\' ends the
//                 previous packet, leaving escape-pending state)
//   - "around"  : both boundaries (a lone '\' can become its own packet)
//   - "fixed-3" : fixed 3 UTF-16-unit packets
//   - "bytes-5" : fixed 5 UTF-8-byte packets (multibyte splits, Node only)
// Every streaming result must be canonically identical to analyzeWhole().

import { QuoteStreamScanner, analyzeWhole } from './quote-stream.mjs';
import { generateQuoteGroups } from './quote-groups.mjs';

export function splitAtIndices(sentence, cuts) {
  const sorted = [...new Set(cuts.filter((c) => c > 0 && c < sentence.length))].sort((a, b) => a - b);
  const chunks = [];
  let start = 0;
  for (const cut of sorted) {
    chunks.push(sentence.slice(start, cut));
    start = cut;
  }
  chunks.push(sentence.slice(start));
  return chunks.filter((c) => c.length > 0);
}

export function splitAroundBackslashes(sentence, mode) {
  const indices = [];
  for (let i = 0; i < sentence.length; i += 1) {
    if (sentence[i] !== '\\') continue;
    if (mode === 'before') indices.push(i); // cut at i: '\' goes to next chunk
    else if (mode === 'after') indices.push(i + 1); // cut at i+1: '\' stays at end
    else if (mode === 'around') indices.push(i, i + 1);
    else throw new Error(`unknown split mode ${mode}`);
  }
  if (indices.length === 0) return [sentence];
  return splitAtIndices(sentence, indices);
}

export function splitFixed(sentence, size) {
  const chunks = [];
  for (let i = 0; i < sentence.length; i += size) chunks.push(sentence.slice(i, i + size));
  return chunks;
}

// Split into fixed-size UTF-8 byte packets. A multibyte character can be cut
// between bytes; the Node StringDecoder-equivalent handling lives in the
// byte wrapper, so here we split on bytes and decode each packet leniently via
// TextDecoder(stream) to emulate a real byte transport.
export function splitUtf8Bytes(sentence, byteSize = 5) {
  const bytes = Buffer.from(sentence, 'utf8');
  const packets = [];
  for (let i = 0; i < bytes.length; i += byteSize) packets.push(bytes.subarray(i, i + byteSize));
  return packets;
}

function runStringChunks(chunks) {
  const scanner = new QuoteStreamScanner();
  for (const chunk of chunks) scanner.push(chunk);
  return scanner.finish();
}

function runBytePackets(bytePackets) {
  const decoder = new TextDecoder('utf-8');
  const scanner = new QuoteStreamScanner();
  for (const packet of bytePackets) {
    // { stream: true } carries partial multibyte sequences across packets.
    scanner.push(decoder.decode(packet, { stream: true }));
  }
  scanner.push(decoder.decode());
  return scanner.finish();
}

function canonicalKey(result) {
  return JSON.stringify(result);
}

export function runQuoteMatrix(groups = generateQuoteGroups(), options = {}) {
  const includeBytePackets = options.includeBytePackets !== false;
  const failures = [];
  let streamingRuns = 0;
  let byteRuns = 0;

  const check = (groupId, layout, chunks, reference, mode) => {
    const streamed = mode === 'bytes' ? runBytePackets(chunks) : runStringChunks(chunks);
    streamingRuns += 1;
    if (mode === 'bytes') byteRuns += 1;

    if (streamed.raw !== reference.raw) {
      failures.push({ groupId, layout, reason: 'raw reconstruction differs', streamedRaw: streamed.raw, referenceRaw: reference.raw });
      return;
    }
    if (canonicalKey(streamed) !== canonicalKey(reference)) {
      failures.push({ groupId, layout, reason: 'canonical tokens differ' });
    }
  };

  for (const group of groups) {
    const reference = analyzeWhole(group.sentence);

    // Every generated group is a complete, balanced sentence.
    if (reference.quoteDepth !== 0 || reference.escapePending) {
      failures.push({
        groupId: group.id,
        layout: 'reference-balance',
        reason: `whole sentence is not balanced (depth=${reference.quoteDepth}, escapePending=${reference.escapePending})`,
      });
    }
    const opens = reference.tokens.filter((t) => t.kind === 'delim' && t.side === 'open').length;
    const closes = reference.tokens.filter((t) => t.kind === 'delim' && t.side === 'close').length;
    if (opens !== closes) {
      failures.push({ groupId: group.id, layout: 'reference-balance', reason: `open/close delimiter count ${opens} != ${closes}` });
    }

    for (const mode of ['before', 'after', 'around']) {
      const chunks = splitAroundBackslashes(group.sentence, mode);
      check(group.id, `backslash-${mode}`, chunks, reference, 'string');
    }

    check(group.id, 'fixed-3', splitFixed(group.sentence, 3), reference, 'string');
    check(group.id, 'fixed-1', splitFixed(group.sentence, 1), reference, 'string');

    if (includeBytePackets && typeof Buffer !== 'undefined') {
      check(group.id, 'utf8-bytes-5', splitUtf8Bytes(group.sentence, 5), reference, 'bytes');
      check(group.id, 'utf8-bytes-1', splitUtf8Bytes(group.sentence, 1), reference, 'bytes');
    }
  }

  return {
    groupCount: groups.length,
    streamingRuns,
    byteRuns,
    failureCount: failures.length,
    failures: failures.slice(0, 20),
    allPassed: failures.length === 0,
  };
}

export function assertQuoteMatrix(groups) {
  const result = runQuoteMatrix(groups);
  if (!result.allPassed) {
    const first = result.failures[0];
    throw new Error(`quote matrix failed: ${result.failureCount} mismatch(es); first=${JSON.stringify(first)}`);
  }
  return result;
}
