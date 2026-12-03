// 端到端：模拟真实一轮对话，验证记忆保留 + 技能剔除 + 思考链
//
// 直接 import 真实的 flatten()。原先靠正则从源码里抠函数再 eval，
// flatten 一旦依赖模块内其它函数就会失效——那种失败说明不了行为对不对。
import { flatten } from '../lib/index.js';

// 复刻真实 DSH 一轮对话的结构
const SYSTEM = `You are an AI agent powered by DeepSeek Harness.

You are a coding agent powered by the Claude-Sonnet-5 model.

Tabbit Browser integration: the tabbit_browser tool runs Playwright code...

# Available tools
${Array.from({ length: 40 }, (_, i) => `- tool_${i}: operation ${i} with params`).join('\n')}

# Instructions
1. Always verify.
2. Use tools.`;

const messages = [
  // 用户提问
  { role: 'user', content: [{ type: 'text', text: '介绍一下你自己' }], source: { kind: 'user' } },
  // 运行时上下文（应剔除）
  { role: 'user', content: [{ type: 'text', text: '<system-reminder>Image tools default provider: google; generation model: gemini...</system-reminder>' }], source: { kind: 'runtime-context' } },
  // 技能目录（应剔除，24935 字符的大头）
  { role: 'user', content: [{ type: 'text', text: 'A skill is a reusable set of task-specific instructions.\n<available_skills>\n' + '- `a-stock-analyzer`: A 股综合分析技能...'.repeat(300) + '\n</available_skills>' }], source: { kind: 'skill-catalog' } },
  // 时间（应剔除）
  { role: 'user', content: [{ type: 'text', text: 'Time sampled while preparing turn 1, step 1: 2026-12-03T15:59:08+08:00' }], source: { kind: 'time-context' } },
  // 记忆（应保留）
  { role: 'user', content: [{ type: 'text', text: 'PINNED RUNTIME MEMORY\nUSER.md pinned entries:\n用户最稀缺的，永远是"可支配的注意力时间"。\n用户的核心变现卡点：不敢卖自己。' }], source: { kind: 'dsh-mnemon' } },
];

console.log('=== 原始输入 ===');
console.log(`  system: ${SYSTEM.length} 字符`);
for (const m of messages) {
  const t = m.content[0].text;
  console.log(`  ${(m.source?.kind || 'user').padEnd(18)} ${String(t.length).padStart(6)} 字符`);
}
const totalRaw = SYSTEM.length + messages.reduce((a, m) => a + m.content[0].text.length, 0);
console.log(`  合计: ${totalRaw} 字符`);

const r = flatten(messages, SYSTEM);

console.log('\n=== 插件处理后的 prompt ===');
console.log(`  ${r.prompt.length} 字符 / ${Buffer.byteLength(r.prompt, 'utf8')} 字节`);
console.log(`  压缩率: ${((1 - r.prompt.length / totalRaw) * 100).toFixed(1)}%`);
console.log(`\n  question: ${JSON.stringify(r.question)}`);
console.log(`  memory: ${JSON.stringify((r.memory || '').slice(0, 100))}`);

console.log('\n--- 处理后的 prompt ---');
console.log(r.prompt);

console.log('\n=== 验证 ===');
const checks = {
  '提问保留': r.prompt.includes('介绍一下你自己'),
  '记忆被单独提取': r.memory && r.memory.includes('不敢卖自己'),
  '技能目录已剔除': !r.prompt.includes('a-stock-analyzer'),
  '运行时上下文已剔除': !r.prompt.includes('Image tools default provider'),
  '时间上下文已剔除': !r.prompt.includes('Time sampled'),
  '工具清单已剔除': !r.prompt.includes('tool_0'),
  '字节远低于19140上限': Buffer.byteLength(r.prompt, 'utf8') < 19140,
};
let pass = 0, fail = 0;
for (const [k, v] of Object.entries(checks)) {
  console.log(`  ${v ? '✓' : '✗'} ${k}`);
  v ? pass++ : fail++;
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
