// trace 采集的回归测试：直接喂「真实抓包结构的」SSE 帧，验证 final.trace 算得对。
//
//   node scripts/selftest-trace-capture.mjs
//
// ## 为什么要这个文件（而不是只测 describeTrace）
//
// `selftest-trace.mjs` 只测「给一段 trace，渲染成什么文字」，它不测**trace 是怎么攒出来的**。
// 于是采集环节的 bug 能一路躲过去：2026-12-08 就有一个——`tool_started` 读的是
// `payload.tool_name`，而这个字段在真实帧里**根本不存在**（值是 `undefined`），
// 工具名其实在 `payload.tool_call_name` / `chunk_payload.tool_call_name`。
//
// 那行是死代码：永远拿不到名字，也永远不报错。表现是「联网搜索 N 次」静默消失，
// 用户看到一个凭空出现的答案却不知道它查过。这种 bug 只有喂真实结构的帧才抓得到。
//
// ## 帧结构是照抄的，不是编的
//
// 下面的帧字段名与层级全部来自 2026-12-08 的真实抓包（Default 模型、真联网搜索）。
// 改这个文件前先回去抓一次，别凭印象改。
import assert from 'node:assert/strict';
import { createTraceCollector } from '../lib/tabbit-client.js';
import { describeTrace as describeTraceLocal } from '../lib/index.js';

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

/**
 * 把一串帧喂给**生产代码里的采集器**（createTraceCollector），返回 trace。
 *
 * 这里刻意只有搬运、没有判断：所有去重/分段规则都在 lib/tabbit-client.js 里。
 * 上一版这里复制了一份留一份逻辑，导致把生产代码改回 bug 后测试仍然全绿 ——
 * 那种「自证测试」比没有测试更糟，因为它让后来人以为有保护。
 */
function replay(frames) {
  const sink = [];
  const trace = createTraceCollector(sink);
  for (const o of frames) trace.consumeEvent(o);
  return sink;
}

// ===== 真实抓包用的 id（照抄，用来锁死「两条路是同一个调用」）=====
const CALL_ID = 'call_14f4d078edfc4a85a69a9eee2579d227';

/** 构造一帧 message_tool_calls —— 字段照抄真实抓包 */
const toolCallsFrame = (name, id = CALL_ID) => ({
  event_type: 'event_message_chunk',
  payload: {
    run_id: 'run-x',
    chunk_type: 'message_tool_calls',
    chunk_payload: {
      message_id: 'msg-x',
      tool_calls: [{ id, type: 'function', function: { name, arguments: '{}' } }],
    },
  },
});

/** 构造一帧 tool_started —— 字段照抄真实抓包 */
const toolStartedFrame = (name, id = CALL_ID) => ({
  event_type: 'tool_started',
  payload: {
    run_id: 'run-x',
    chunk_type: 'tool_start',
    tool_call_id: id,
    tool_call_name: name,
    message_id: 'msg-x',
    chunk_payload: { tool_call_name: name, tool_call_id: id, message_id: 'msg-x' },
  },
});

const roundStart = (event_type = 'assistant_message_started') => ({
  event_type,
  payload: { run_id: 'run-x', chunk_type: 'message_start' },
});

const runCompleted = () => ({ event_type: 'run_completed', payload: { run_id: 'run-x' } });

// ===== 核心回归：tool_started 必须真的取到工具名 =====
check('tool_started 用 payload.tool_call_name 能取到工具名（原来读 tool_name 是死代码）', () => {
  const trace = replay([roundStart(), toolStartedFrame('parallel_web_search'), runCompleted()]);
  const all = trace.flatMap((r) => r.tools || []);
  assert.deepEqual(all, ['parallel_web_search'], `实际拿到 ${JSON.stringify(all)}`);
});

check('tool_started 在只发 chunk_payload 时也能取到（兜底路径）', () => {
  const frame = toolStartedFrame('web_fetch');
  delete frame.payload.tool_call_name; // 模拟上游只填内层
  const trace = replay([roundStart(), frame, runCompleted()]);
  assert.deepEqual(trace.flatMap((r) => r.tools || []), ['web_fetch']);
});

// ===== 去重：同一个调用从两条路各来一次，只能记 1 次 =====
check('同一调用被两条路上报只计 1 次（否则「联网搜索」会翻倍）', () => {
  const trace = replay([
    roundStart(),
    toolCallsFrame('parallel_web_search', CALL_ID),
    toolStartedFrame('parallel_web_search', CALL_ID),
    runCompleted(),
  ]);
  const all = trace.flatMap((r) => r.tools || []);
  assert.deepEqual(all, ['parallel_web_search'], `去重失败，拿到 ${JSON.stringify(all)}`);
});

check('不同 id 的两次搜索算 2 次（去重不能把真重复也吃掉）', () => {
  const trace = replay([
    roundStart(),
    toolCallsFrame('parallel_web_search', 'call_aaa'),
    toolStartedFrame('parallel_web_search', 'call_aaa'),
    toolCallsFrame('parallel_web_search', 'call_bbb'),
    toolStartedFrame('parallel_web_search', 'call_bbb'),
    runCompleted(),
  ]);
  const all = trace.flatMap((r) => r.tools || []);
  assert.equal(all.length, 2, `应记 2 次，实际 ${JSON.stringify(all)}`);
});

// ===== 无 id 帧的配对（这三条是 2026-12-08 复盘时才发现漏掉的）=====
//
// 第一版修复只做了「按 id 去重」，漏了「id 与无名帧混合」的两种顺序。
// 复现方式：把 recordTool 换回「id?`id:x`:`name:x`」的单键写法，下面三条会红。

check('有 id 在前、同名无名帧在后 → 合并成 1 次（不能变成 2 次）', () => {
  const anon = toolStartedFrame('parallel_web_search', CALL_ID);
  delete anon.payload.tool_call_id;
  delete anon.payload.chunk_payload.tool_call_id;
  anon.payload.tool_call_name = 'parallel_web_search';
  // 故意保留名字、去掉 id，模拟「另一次上报但不带 id」
  const trace = replay([
    roundStart(),
    toolCallsFrame('parallel_web_search', CALL_ID),
    anon,
    runCompleted(),
  ]);
  const all = trace.flatMap((r) => r.tools || []);
  assert.equal(all.length, 1, `应合并为 1 次，实际 ${all.length} 次：${JSON.stringify(all)}`);
});

check('无名帧在前、同调用有 id 帧在后（顺序颠倒）→ 仍只算 1 次', () => {
  const anon = toolStartedFrame('parallel_web_search', CALL_ID);
  delete anon.payload.tool_call_id;
  delete anon.payload.chunk_payload.tool_call_id;
  const trace = replay([
    roundStart(),
    anon,
    toolCallsFrame('parallel_web_search', CALL_ID),
    runCompleted(),
  ]);
  const all = trace.flatMap((r) => r.tools || []);
  assert.equal(all.length, 1, `顺序颠倒时重复计数了：${JSON.stringify(all)}`);
});

check('两次都是无名帧且确属两次独立调用 → 算 2 次（配对不能吞掉真调用）', () => {
  const anon1 = toolStartedFrame('parallel_web_search', 'x');
  delete anon1.payload.tool_call_id;
  delete anon1.payload.chunk_payload.tool_call_id;
  const anon2 = toolStartedFrame('parallel_web_search', 'y');
  delete anon2.payload.tool_call_id;
  delete anon2.payload.chunk_payload.tool_call_id;
  const trace = replay([roundStart(), anon1, anon2, runCompleted()]);
  const all = trace.flatMap((r) => r.tools || []);
  assert.equal(all.length, 2, `应该记 2 次独立调用，实际 ${all.length} 次`);
});

// ===== 段落切分 =====
check('多段：每段各自收集自己的工具，不串台', () => {
  const trace = replay([
    roundStart(),
    toolCallsFrame('parallel_web_search', 'call_a'),
    toolStartedFrame('parallel_web_search', 'call_a'),
    roundStart(),                                  // 第 2 段开始
    toolCallsFrame('web_fetch', 'call_b'),
    toolStartedFrame('web_fetch', 'call_b'),
    roundStart(),                                  // 第 3 段
    runCompleted(),
  ]);
  assert.deepEqual(trace, [
    { round: 1, tools: ['parallel_web_search'] },
    { round: 2, tools: ['web_fetch'] },
    { round: 3, tools: [] },
  ]);
});

check('去重集合按段重置（上一段的工具不影响下一段）', () => {
  const trace = replay([
    roundStart(),
    toolCallsFrame('parallel_web_search', CALL_ID),
    roundStart(),
    toolCallsFrame('parallel_web_search', CALL_ID), // 同一个 id，但在第 2 段
    runCompleted(),
  ]);
  assert.deepEqual(trace, [
    { round: 1, tools: ['parallel_web_search'] },
    { round: 2, tools: ['parallel_web_search'] },
  ], '每段都该独立记到，说明去重是段内而非全局');
});

check('run_completed 会收尾最后一段（否则最后一段的工具全丢）', () => {
  const trace = replay([
    roundStart(),
    toolCallsFrame('web_fetch', 'call_z'),
    runCompleted(),
  ]);
  assert.equal(trace.length, 1);
  assert.deepEqual(trace[0].tools, ['web_fetch']);
});

check('没有 assistant_message_started 时不产生空 trace（不污染 reasoning）', () => {
  assert.deepEqual(replay([]), []);
  assert.deepEqual(replay([runCompleted()]), []);
});

check('工具名缺失的帧不会写入空字符串', () => {
  const bad = { event_type: 'tool_started', payload: { chunk_payload: {} } };
  const trace = replay([roundStart(), bad, runCompleted()]);
  assert.deepEqual(trace, [{ round: 1, tools: [] }]);
});

// ===== 出错轮次也必须保留过程信息（2026-12-08 补）=====
//
// 之前只在 run_completed 时收尾，run_error 与超时两条路径都不 flush。
// 后果是：恰恰是出问题的那一轮，「它查了什么」全部丢失 —— 而那正是最需要的信息。

check('run_error 也要收尾，不能让 trace 变空', () => {
  const trace = replay([
    roundStart(),
    toolCallsFrame('parallel_web_search', 'call_err'),
    { event_type: 'run_error', payload: { run_id: 'run-x', message: 'boom' } },
  ]);
  assert.equal(trace.length, 1, '出错轮的 trace 不应为空');
  assert.deepEqual(trace[0].tools, ['parallel_web_search'], '出错前搜过的东西必须留下');
});

check('出错轮里多段的，前面几段也不能丢', () => {
  const trace = replay([
    roundStart(),
    toolCallsFrame('parallel_web_search', 'c1'),
    roundStart(),
    toolCallsFrame('web_fetch', 'c2'),
    { event_type: 'run_error', payload: { run_id: 'run-x' } },
  ]);
  assert.deepEqual(trace, [
    { round: 1, tools: ['parallel_web_search'] },
    { round: 2, tools: ['web_fetch'] },
  ]);
});

// ===== 收尾只能发生一次 =====
//
// 2026-12-09 真实踩过：handleBlock 的 run_error 分支先 trace.flush() 一次，
// 而 trace.consumeEvent() 内部对 run_error 也会 flush，于是推出一个空段落：
//   [{round:1,tools:[搜索]}, {round:1,tools:[]}]
// 用户看到「第 1 段」说两遍，还自相矛盾（既联网搜索又直接作答）。
//
// 现在收尾**只在 consumeEvent 内部发生**，handleBlock 只负责结束等待。
// 这条用例检查的正是这个约定：喂 run_error 只应得到一段。

check('run_error 只收尾一次，不产生重复段落', () => {
  const sink = [];
  const trace = createTraceCollector(sink);
  for (const o of [
    roundStart(),
    toolCallsFrame('parallel_web_search', 'c1'),
    { event_type: 'run_error', payload: { run_id: 'run-x' } },
  ]) {
    trace.consumeEvent(o);
  }
  assert.equal(sink.length, 1, `run_error 轮应只有 1 段，实得 ${sink.length} 段：${JSON.stringify(sink)}`);
  assert.equal(sink[0].round, 1);
  assert.deepEqual(sink[0].tools, ['parallel_web_search']);

  const text = describeTraceLocal(sink);
  assert.ok(/联网搜索/.test(text), `应说明做了联网搜索：${text}`);
  assert.ok(!/直接作答/.test(text), `不该同时说「直接作答」（自相矛盾）：${text}`);
});

check('run_completed 也只收尾一次', () => {
  const sink = [];
  const trace = createTraceCollector(sink);
  for (const o of [
    roundStart(),
    toolCallsFrame('web_fetch', 'c9'),
    { event_type: 'run_completed', payload: { run_id: 'r' } },
  ]) {
    trace.consumeEvent(o);
  }
  assert.equal(sink.length, 1, `应只有 1 段，实得 ${JSON.stringify(sink)}`);
  assert.deepEqual(sink[0].tools, ['web_fetch']);
});

const failed = results.filter((ok) => !ok).length;
console.log(`\n结果: ${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
