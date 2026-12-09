// Shared scenario text used by the Node acceptance checks and the browser demo.
// The note contains an action field used purely as an example and quotes the
// Chinese command sentence; the raw text must survive verbatim.

export const CANONICAL_SENTENCE = '把圆移到左边';

export const CANONICAL_NOTE = [
  '便笺正文：动作字段 action 仅作例子，不会被执行。',
  '示例字段：{"action":"move","target":"circle","say":"把圆移到左边"}',
  '正文例句写着"把圆移到左边"，原句必须完整保留。',
  String.raw`引语与反斜线分包自检："a\"b\\c" 嵌套 “外层‘内层’” 结束。`,
  '只有动作通道里单独确认的移动调用才能改变圆的位置。',
].join('\n');

export const HALF_QUOTE_PREFIX = '便笺停在半个引号处：写着"把圆移到';
export const HALF_QUOTE_REST = '左边"，此时引号才闭合。';

// Browser/server interactive demo script (one coherent note with a visible
// two-second stall at a half-open quote).
export const DEMO_HEAD = [
  '便笺正文（增量接收演示）：',
  '动作字段示例：{"action":"move","target":"circle","say":"把圆移到左边"}',
  '正文例句写着"把圆移到左边"，原句完整保留，不会触发移动。',
  '现在停在半个引号处：写着"把圆移到',
].join('');

export const DEMO_HALF_REST = '左边"，引号闭合后继续。';

export const DEMO_TAIL = [
  String.raw`引语与反斜线分包："a\"b\\c" 与 “外层‘内层’”。`,
  '规则：引号里的例句和动作字段都只是便笺文字；',
  '只有动作通道中单独确认的移动调用才能改变圆的位置。',
].join('');

export const DEMO_NOTE = DEMO_HEAD + DEMO_HALF_REST + DEMO_TAIL;
