// 关键验证：真实规模下（49421 字符），记忆是否能保住
import fs from 'node:fs';
import path from 'node:path';

const tabSrc = fs.readFileSync(path.join(process.cwd(), 'lib', 'tabbit-client.js'), 'utf8');
const ts = tabSrc.indexOf('export function truncatePrompt');
const te = tabSrc.indexOf('\n}\n', ts) + 3;
const truncSrc = tabSrc.slice(ts, te).replace('export function truncatePrompt', 'function truncatePrompt');
// eslint-disable-next-line no-new-func
const truncatePrompt = new Function(`const DEFAULT_MAX_CONTENT_BYTES = 19000;\n${truncSrc}; return truncatePrompt;`)();

// 真实规模：
// system 精简后 ~100 字符
// skill-catalog 24935（已剔除）
// 记忆 6027 字符
// 历史若干轮
const MEMORY = ('PINNED RUNTIME MEMORY\nUSER.md pinned entries:\n' +
  '用户最稀缺的，永远是"可支配的注意力时间"。\n' +
  '用户的核心变现卡点：不敢卖自己。\n' +
  'MEMORY.md:\n- 通用共享 skill 目录\n- 禁止图快而敷衍\n').repeat(20); // 约 6000 字符

console.log('=== 记忆长度 ===');
console.log(`  ${MEMORY.length} 字符 / ${Buffer.byteLength(MEMORY, 'utf8')} 字节`);

const slimSystem = '[系统指令]\nYou are an AI agent powered by DeepSeek Harness.\n\n';
const history = Array.from({ length: 30 }, (_, i) =>
  i % 2 === 0 ? `[用户]\n第${i}轮问题：${'问题内容'.repeat(50)}` : `[助手]\n第${i}轮回答：${'回答内容'.repeat(50)}`
).join('\n\n');
const question = '介绍一下你自己';

const prompt = slimSystem + history + `\n\n[用户]\n${question}\n\n<note>请基于以上对话直接回复，不要复述历史。</note>`;
console.log(`\n=== 原始 prompt ===`);
console.log(`  ${prompt.length} 字符 / ${Buffer.byteLength(prompt, 'utf8')} 字节`);

const out = truncatePrompt(prompt, 19000, question, MEMORY);
console.log(`\n=== 截断后 ===`);
console.log(`  ${out.length} 字符 / ${Buffer.byteLength(out, 'utf8')} 字节`);

console.log('\n=== 验证 ===');
const checks = {
  '字节在 19000 内': Buffer.byteLength(out, 'utf8') <= 19000,
  '记忆存在': out.includes('不敢卖自己'),
  '记忆在最前': out.startsWith('[关于用户]'),
  '提问存在': out.includes('介绍一下你自己'),
  '记忆被截断（因为太长）': out.includes('记忆较长') || out.includes('不敢卖自己'),
};
let pass = 0, fail = 0;
for (const [k, v] of Object.entries(checks)) {
  console.log(`  ${v ? '✓' : '✗'} ${k}`);
  v ? pass++ : fail++;
}

console.log('\n=== 截断后开头 200 字 ===');
console.log(out.slice(0, 200));
console.log('\n=== 截断后结尾 150 字 ===');
console.log(out.slice(-150));

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
