// 过程描述的可读性检查
//
//   node scripts/selftest-trace.mjs
//
// 这段文字会作为 reasoning 块展示给用户，让他知道"这一轮它到底做了什么"。
// Tabbit 是 agent 产品，会在一次请求里反复「思考 → 联网搜索 → 思考」，最后才出答案；
// 以前这些过程全被丢掉，用户只看到一个凭空出现的回答。
import assert from 'node:assert/strict';
import { describeTrace } from '../lib/index.js';

const results = [];
const check = (name, fn) => {
  try {
    fn();
    results.push(true);
    console.log(`PASS  ${name}`);
  } catch (error) {
    results.push(false);
    console.log(`FAIL  ${name} —— ${error.message}`);
  }
};

check('没有 trace 时返回空串（不污染 reasoning 块）', () => {
  assert.equal(describeTrace([]), '');
  assert.equal(describeTrace(undefined), '');
  assert.equal(describeTrace(null), '');
});

check('单段且没调工具 → 说明它直接作答', () => {
  const text = describeTrace([{ round: 1, tools: [] }]);
  assert.match(text, /直接作答/);
  assert.ok(!text.includes('联网搜索'));
});

check('多段带搜索 → 列出每段做了什么，并统计次数', () => {
  const text = describeTrace([
    { round: 1, tools: ['parallel_web_search'] },
    { round: 2, tools: ['parallel_web_search'] },
    { round: 3, tools: [] },
  ]);
  assert.match(text, /分 3 段完成/);
  assert.match(text, /第 1 段 → 联网搜索/);
  assert.match(text, /第 2 段 → 联网搜索/);
  assert.match(text, /第 3 段 → 直接作答/);
  assert.match(text, /联网搜索 2 次/);
});

check('工具名翻译成人话，不是原始英文常量', () => {
  const text = describeTrace([{ round: 1, tools: ['parallel_web_search'] }]);
  assert.match(text, /联网搜索/);
  assert.ok(!text.includes('parallel_web_search'), '原始常量泄漏到界面上了');
});

check('未知工具名原样保留（不能吞掉信息）', () => {
  const text = describeTrace([{ round: 1, tools: ['some_future_tool'] }]);
  assert.match(text, /some_future_tool/);
});

check('同段重复调同一工具只列一次（避免刷屏）', () => {
  const text = describeTrace([{ round: 1, tools: ['web_fetch', 'web_fetch', 'web_fetch'] }]);
  const occurrences = (text.match(/抓取网页/g) || []).length;
  // 段落行里只出现一次；统计行说的是"联网搜索"所以不冲突
  assert.equal(occurrences, 1, `出现了 ${occurrences} 次`);
});

check('没有搜索时不说"联网搜索 N 次"', () => {
  const text = describeTrace([{ round: 1, tools: ['web_fetch'] }]);
  assert.ok(!/联网搜索 \d+ 次/.test(text));
});

check('诚实说明边界：具体搜索内容这边看不到', () => {
  const text = describeTrace([{ round: 1, tools: ['parallel_web_search'] }]);
  assert.match(text, /看不到具体搜索内容/);
});

const failed = results.filter((ok) => !ok).length;
console.log(`\n结果: ${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
