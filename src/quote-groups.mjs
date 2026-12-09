// Deterministic corpus of exactly 400 quote groups:
// ordinary pairs, escaped (nested) ASCII quotes, Chinese curly nested quotes,
// deep mixed nesting, and sentences heavy with backslash sequences.
// Every group contains at least one backslash so the "split around the
// backslash" packet plans always have a boundary to exercise.

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function utf8ByteLength(text) {
  return new TextEncoder().encode(text).length;
}

const PHRASES = [
  '把圆移到左边',
  '把方块移到右边',
  '向上移动三角形',
  '把圆移到左边之后再确认',
  '便笺正文原样保留',
  '动作字段只是例子',
  '嵌套引语与反斜线',
  '整句参考保持一致',
  '只接受单独确认的移动',
  '文字增量出现',
  '回放已确认的移动',
  '半个引号处暂停',
  '白色板编辑器',
  'circle move left',
  'move the circle to the left',
  '引号内的命令不会执行',
];

const WORDS = ['动作', '便笺', '白板', '圆', '方块', '三角形', '左边', '右边', '上方', '下方', '确认', '回放', '分包', '转义', '参考', '流式'];

function pick(rand, arr) {
  return arr[Math.floor(rand() * arr.length)];
}

function somePhrase(rand) {
  return pick(rand, PHRASES);
}

// Build a raw fragment that contains backslash escape sequences and quotes.
function escapedPayload(rand) {
  const p = somePhrase(rand);
  const variant = Math.floor(rand() * 5);
  switch (variant) {
    case 0:
      // \" nested quotes inside an ASCII pair, plus a literal backslash run
      return `说：\\"${p}\\" 路径 C:\\\\tmp`;
    case 1:
      // backslash-n / backslash-t style escapes
      return `${p}\\n${pick(rand, WORDS)}\\t${pick(rand, WORDS)}`;
    case 2:
      // escaped backslash followed by escaped quote
      return `a\\\\b\\"${p}\\"c`;
    case 3:
      // unicode escape
      return `${p}\\u{4e2d}\\u6587`; // \u{...} is harmless raw text for the scanner
    default:
      return `前缀\\\\${p}\\\"后缀`;
  }
}

function buildGroup(rand, category, index) {
  const p1 = somePhrase(rand);
  const p2 = somePhrase(rand);
  const w1 = pick(rand, WORDS);
  let sentence;

  switch (category) {
    case 'ordinary-ascii': {
      // One ordinary ASCII quote pair with a backslash escape inside.
      sentence = `${w1}示例："${p1} ${p2}${escapedPayload(rand)}" 结束。`;
      break;
    }
    case 'escaped-nested-ascii': {
      // JSON-ish action field used as an example; inner quotes are escaped.
      sentence = `动作字段示例：{"action":"move","target":"circle","label":"${p1}","note":"${escapedPayload(rand)}"} 原文照录："${p2}"`;
      break;
    }
    case 'curly-nested-cjk': {
      // Chinese typographic nested quotes with a backslash fragment.
      sentence = `便笺写道：“${p1}，外层引文里还有‘${p2}’，以及路径 ${escapedPayload(rand)}”。`;
      break;
    }
    case 'deep-mixed-nesting': {
      // Three levels of mixed nesting plus escapes.
      sentence = `记录：“外层 ${w1} ‘中层 ${p1} “内层 ${p2} ${escapedPayload(rand)}” 收尾’ 完毕”。`;
      break;
    }
    case 'multi-pair': {
      // Several separate quote pairs in one sentence.
      sentence = `"${p1}" 与 “${p2}” 以及 '${w1}'；转义片段 ${escapedPayload(rand)}；再引 "${pick(rand, PHRASES)}"。`;
      break;
    }
    default:
      sentence = `"${p1}" ${escapedPayload(rand)}`;
  }

  const backslashes = [];
  for (let i = 0; i < sentence.length; i += 1) {
    if (sentence[i] === '\\') backslashes.push(i);
  }
  const quotes = [];
  for (let i = 0; i < sentence.length; i += 1) {
    const ch = sentence[i];
    if (ch === '"' || ch === "'" || ch === '“' || ch === '”' || ch === '‘' || ch === '’') {
      quotes.push({ index: i, ch });
    }
  }

  return {
    id: `Q${String(index + 1).padStart(4, '0')}`,
    category,
    sentence,
    meta: {
      length: sentence.length,
      byteLength: utf8ByteLength(sentence),
      backslashCount: backslashes.length,
      backslashIndices: backslashes,
      quoteCount: quotes.length,
      quotes,
    },
  };
}

let cached = null;

export function generateQuoteGroups() {
  if (cached) return cached;
  const rand = mulberry32(20261209);
  const groups = [];
  // 120 + 120 + 100 + 40 + 20 = 400
  const plan = [
    ['ordinary-ascii', 120],
    ['escaped-nested-ascii', 120],
    ['curly-nested-cjk', 100],
    ['deep-mixed-nesting', 40],
    ['multi-pair', 20],
  ];
  let index = 0;
  for (const [category, count] of plan) {
    for (let i = 0; i < count; i += 1) {
      groups.push(buildGroup(rand, category, index));
      index += 1;
    }
  }
  if (groups.length !== 400) throw new Error(`expected 400 groups, got ${groups.length}`);
  cached = groups;
  return groups;
}

export const CATEGORY_COUNTS = {
  'ordinary-ascii': 120,
  'escaped-nested-ascii': 120,
  'curly-nested-cjk': 100,
  'deep-mixed-nesting': 40,
  'multi-pair': 20,
};
