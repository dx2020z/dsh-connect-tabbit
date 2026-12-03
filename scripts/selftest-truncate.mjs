// 决定性的验收测试：用真实 DSH 规模的 prompt 验证提问是否保住
import { truncatePrompt, DEFAULT_MAX_CONTENT_BYTES } from '../lib/tabbit-client.js';

let pass = 0, fail = 0;
const ok = (n) => { console.log(`  [PASS] ${n}`); pass++; };
const bad = (n, w) => { console.log(`  [FAIL] ${n} -- ${w}`); fail++; };

// 复刻 DSH 真实结构：system(15851字符) + 24KB技能目录 + 记忆 + 历史 + 提问 + 引导句
const SYSTEM = `You are an AI agent running inside DeepSeek Harness (DSH).

# Runtime context
- Current working directory: D:\\work\\my-project
- Platform: win32
- DSH version: 0.2.2-rc.5

# Available tools
${Array.from({ length: 40 }, (_, i) => `- tool_${i}: Performs operation ${i}. Parameters {"input":"string"}`).join('\n')}

# Skills catalog
${Array.from({ length: 50 }, (_, i) => `## skill_${i}\nThis skill handles domain ${i}. Load when task involves ${i}. Description text here.`).join('\n')}

# Memory
The user prefers concise answers. Working on plugin development.

# Instructions
1. Always verify facts.
2. Use tools for information.
3. Be concise and accurate.`;

const HISTORY = Array.from({ length: 8 }, (_, i) =>
  i % 2 === 0 ? `[用户]\n第${i}轮：帮我检查下这个配置` : `[助手]\n第${i}轮：我检查了，发现三处问题需要修正。`
).join('\n\n');

const QUESTION = '介绍一下你自己';
const NOTE = '<note>请基于以上对话直接回复，不要复述历史。</note>';

const realPrompt = `[系统指令]\n${SYSTEM}\n\n${HISTORY}\n\n[用户]\n${QUESTION}\n\n${NOTE}`;

console.log('=== 真实规模 prompt ===');
console.log(`  总长: ${realPrompt.length} 字符 / ${Buffer.byteLength(realPrompt, 'utf8')} 字节`);
console.log(`  提问位置: ${realPrompt.lastIndexOf(QUESTION)}`);
console.log(`  预算: ${DEFAULT_MAX_CONTENT_BYTES} 字节`);
console.log(`  会截断: ${Buffer.byteLength(realPrompt, 'utf8') > DEFAULT_MAX_CONTENT_BYTES}`);

console.log('\n=== 截断（传 question）===');
const t = truncatePrompt(realPrompt, DEFAULT_MAX_CONTENT_BYTES, QUESTION);
const tBytes = Buffer.byteLength(t, 'utf8');
console.log(`  截断后: ${t.length} 字符 / ${tBytes} 字节`);
console.log(`  含提问: ${t.includes(QUESTION)}`);
console.log(`  结尾: ${JSON.stringify(t.slice(-80))}`);
console.log(`  是否超预算: ${tBytes > DEFAULT_MAX_CONTENT_BYTES}`);

t.includes(QUESTION) ? ok('提问被完整保留') : bad('截断', '提问丢失！');
tBytes <= DEFAULT_MAX_CONTENT_BYTES ? ok('字节未超预算') : bad('截断', `${tBytes} 超预算`);
t.includes('介绍一下你自己') ? ok('内容可验证') : bad('截断', '内容异常');

console.log('\n=== 多轮历史场景 ===');
for (const n of [10, 100, 400]) {
  const hist = Array.from({ length: n }, (_, i) =>
    i % 2 === 0 ? `[用户]\n第${i}轮问题` : `[助手]\n第${i}轮回答内容`
  ).join('\n\n');
  const p = `[系统指令]\n${SYSTEM}\n\n${hist}\n\n[用户]\n${QUESTION}\n\n${NOTE}`;
  const tt = truncatePrompt(p, DEFAULT_MAX_CONTENT_BYTES, QUESTION);
  const ok1 = tt.includes(QUESTION);
  const ok2 = Buffer.byteLength(tt, 'utf8') <= DEFAULT_MAX_CONTENT_BYTES;
  console.log(`  ${String(n).padStart(3)} 轮: ${String(Buffer.byteLength(p,'utf8')).padStart(7)}字节 → ${String(Buffer.byteLength(tt,'utf8')).padStart(6)}字节  提问=${ok1} 预算内=${ok2}`);
  (ok1 && ok2) ? ok(`${n} 轮通过`) : bad(`${n} 轮`, `提问=${ok1} 预算内=${ok2}`);
}

console.log('\n=== 不传 question 时是否还能工作（向后兼容）===');
{
  const tt = truncatePrompt(realPrompt, DEFAULT_MAX_CONTENT_BYTES);
  const bytes = Buffer.byteLength(tt, 'utf8');
  bytes <= DEFAULT_MAX_CONTENT_BYTES ? ok('不传 question 也不超预算') : bad('兼容', `${bytes} 超预算`);
}

console.log('\n=== 短 prompt 原样 ===');
{
  const s = '[用户]\n你好';
  truncatePrompt(s, DEFAULT_MAX_CONTENT_BYTES, '你好') === s ? ok('短 prompt 不变') : bad('短 prompt', '被改动');
}

console.log('\n' + '='.repeat(50));
console.log(`结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
