// 用真实 DSH 规模（49496 字符 / 75435 字节）验证截断
import { truncatePrompt, DEFAULT_MAX_CONTENT_BYTES } from '../lib/tabbit-client.js';

let pass = 0, fail = 0;
const ok = (n) => { console.log(`  [PASS] ${n}`); pass++; };
const bad = (n, w) => { console.log(`  [FAIL] ${n} -- ${w}`); fail++; };

// 复刻真实规模：system 15851 字符 + 24KB 技能目录 + 记忆 + 历史
const SYSTEM = `You are an AI agent running inside DeepSeek Harness (DSH).
${'# Detailed instruction line with enough text to reach real scale.\n'.repeat(250)}
# Available tools
${Array.from({ length: 40 }, (_, i) => `- tool_${i}: Performs operation ${i}. Parameters {"input":"string","options":{"a":1}}`).join('\n')}

# Skills catalog
${Array.from({ length: 120 }, (_, i) => `## skill_${i}\nThis skill handles domain ${i}. Full description text here to bulk up the prompt size. Load when task involves ${i}.`).join('\n')}

# Memory
${'The user prefers concise answers and verified facts. '.repeat(100)}`;

const HISTORY = Array.from({ length: 20 }, (_, i) =>
  i % 2 === 0
    ? `[用户]\n第${i}轮：帮我看看这个插件配置是否正确。`
    : `[助手]\n第${i}轮：我检查了配置文件，发现 contextWindow 设置不合理，需要修正。`
).join('\n\n');

const QUESTION = '介绍一下你自己';
const NOTE = '<note>请基于以上对话直接回复，不要复述历史。</note>';

const prompt = `[系统指令]\n${SYSTEM}\n\n${HISTORY}\n\n[用户]\n${QUESTION}\n\n${NOTE}`;
const promptBytes = Buffer.byteLength(prompt, 'utf8');

console.log('=== 真实 DSH 规模 ===');
console.log(`  ${prompt.length} 字符 / ${promptBytes} 字节`);
console.log(`  需要截断: ${promptBytes > DEFAULT_MAX_CONTENT_BYTES}`);
console.log(`  提问位置: ${prompt.lastIndexOf(QUESTION)}`);

const t = truncatePrompt(prompt, DEFAULT_MAX_CONTENT_BYTES, QUESTION);

console.log('\n=== 截断后 ===');
console.log(`  ${t.length} 字符 / ${Buffer.byteLength(t, 'utf8')} 字节`);
console.log(`  含提问: ${t.includes(QUESTION)}`);
console.log(`  结尾 100 字: ${JSON.stringify(t.slice(-100))}`);

console.log('\n=== 判定 ===');
t.includes(QUESTION) ? ok('✅ 提问完整保留（这是修复的核心）') : bad('提问', '❌ 丢失！');
Buffer.byteLength(t, 'utf8') <= DEFAULT_MAX_CONTENT_BYTES ? ok('字节在预算内') : bad('预算', '超了');
t.includes('[系统指令]') ? ok('保留了系统指令') : bad('结构', '系统指令丢失');

// 关键：模拟 Tabbit 能否据此回答
const hasQuestionContext = t.includes('[用户]') && t.includes(QUESTION);
console.log(`\n  Tabbit 能看到完整的「[用户] + 提问」: ${hasQuestionContext}`);
hasQuestionContext ? ok('模型能看到提问结构') : bad('结构', '提问段不完整');

console.log('\n' + '='.repeat(50));
console.log(`结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
