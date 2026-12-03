// 验证：记忆提取 + 截断优先级
//
// 直接 import 真实的 flatten()，而不是把函数源码抠出来再 eval。
// 抠源码的写法在 flatten 依赖了模块内其它函数（normalizeContextOptions）之后
// 就悄悄失效了 —— 测试通过与否取决于源码排版，那不是在测行为。
import { flatten } from '../lib/index.js';
import { truncatePrompt } from '../lib/tabbit-client.js';

let pass = 0, fail = 0;
const ok = (n) => { console.log(`  [PASS] ${n}`); pass++; };
const bad = (n, w) => { console.log(`  [FAIL] ${n} -- ${w}`); fail++; };

console.log('=== 1. 记忆从 dsh-mnemon 消息中提取 ===\n');

const messages = [
  { role: 'user', content: [{ type: 'text', text: '介绍一下你自己' }], source: { kind: 'user' } },
  { role: 'user', content: [{ type: 'text', text: '<system-reminder>runtime info...</system-reminder>' }], source: { kind: 'runtime-context' } },
  { role: 'user', content: [{ type: 'text', text: 'A skill is a reusable set...skills catalog' }], source: { kind: 'skill-catalog' } },
  { role: 'user', content: [{ type: 'text', text: 'Time sampled while preparing turn 1' }], source: { kind: 'time-context' } },
  { role: 'user', content: [{ type: 'text', text: 'PINNED RUNTIME MEMORY\nUSER.md: 用户偏好简洁\nMEMORY.md: 禁止敷衍' }], source: { kind: 'dsh-mnemon' } },
];

const SYSTEM = `You are an AI agent running inside DeepSeek Harness.
# Available tools
- tool_0: op
# Memory
should be kept`;

const r = flatten(messages, SYSTEM);
console.log('prompt 长度:', r.prompt.length);
console.log('question:', JSON.stringify(r.question));
console.log('memory:', JSON.stringify(r.memory));
console.log('\n--- prompt 内容 ---');
console.log(r.prompt);

r.question === '介绍一下你自己' ? ok('question 提取正确') : bad('question', r.question);
r.memory.includes('用户偏好简洁') ? ok('记忆被提取') : bad('记忆', r.memory);
!r.prompt.includes('skills catalog') ? ok('技能目录被剔除') : bad('技能', '未剔除');
!r.prompt.includes('runtime info') ? ok('运行时上下文被剔除') : bad('运行时', '未剔除');
!r.prompt.includes('Time sampled') ? ok('时间上下文被剔除') : bad('时间', '未剔除');

console.log('\n=== 2. 截断时记忆优先级 ===\n');

const bigPrompt = 'A'.repeat(60000);
const mem = '用户偏好简洁准确。核心卡点：不敢卖自己。'.repeat(10);

const out = truncatePrompt(bigPrompt, 19000, '介绍一下你自己', mem);
const outBytes = Buffer.byteLength(out, 'utf8');

console.log(`输出: ${out.length} 字符 / ${outBytes} 字节`);
console.log(`开头: ${JSON.stringify(out.slice(0, 80))}`);
console.log(`结尾: ${JSON.stringify(out.slice(-100))}`);

outBytes <= 19000 ? ok('字节在预算内') : bad('预算', `${outBytes} 超限`);
out.includes('用户偏好简洁') ? ok('记忆被保留') : bad('记忆', '丢失');
out.includes('介绍一下你自己') ? ok('提问被保留') : bad('提问', '丢失');
out.startsWith('[关于用户]') ? ok('记忆在最前面（优先保留）') : bad('顺序', '记忆不在前面');

console.log('\n=== 3. 无记忆时正常 ===\n');
const out2 = truncatePrompt(bigPrompt, 19000, '介绍一下你自己', '');
Buffer.byteLength(out2, 'utf8') <= 19000 ? ok('无记忆时正常') : bad('无记忆', '超限');
!out2.startsWith('[关于用户]') ? ok('无记忆时不加标记') : bad('无记忆', '错误加了标记');

console.log('\n' + '='.repeat(50));
console.log(`结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
