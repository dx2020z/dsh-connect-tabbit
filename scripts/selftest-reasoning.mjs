// 验证：① reasoning 块能发出 ② 记忆保留、工具剔除
import fs from 'node:fs';

// === 测试 1：slimSystemPrompt 是否保留记忆、剔除工具 ===
function slimSystemPrompt(system) {
  if (!system || !system.trim()) return '';
  const lines = system.split('\n');
  const sections = [];
  let current = { title: '', lines: [] };
  for (const line of lines) {
    const m = /^(#{1,4})\s+(.*)$/.exec(line);
    if (m) {
      if (current.lines.length || current.title) sections.push(current);
      current = { title: m[2].trim(), lines: [line] };
    } else {
      current.lines.push(line);
    }
  }
  if (current.lines.length || current.title) sections.push(current);

  const DROP_PATTERNS = [
    /tool/i, /task\s*board/i, /看板/, /skill/i, /技能/,
    /runtime\s*context/i, /运行时/, /工作纪律/, /instructions?$/i, /mnemon/i,
  ];
  const KEEP_PATTERNS = [/memory/i, /记忆/, /user\.md/i, /memory\.md/i, /用户档案/, /用户偏好/];

  const kept = [];
  for (const s of sections) {
    const title = s.title || '';
    const body = s.lines.join('\n');
    const isKeep = KEEP_PATTERNS.some((re) => re.test(title));
    const isDrop = DROP_PATTERNS.some((re) => re.test(title));
    const shouldKeep = isKeep || !isDrop;
    if (shouldKeep && body.trim()) kept.push(body.trim());
  }
  const result = kept.join('\n\n').trim();
  if (!result) return system.trim().slice(0, 2000);
  return result;
}

const SYSTEM = `You are an AI agent running inside DeepSeek Harness.

# Runtime context
- Current working directory: E:\\test
- Platform: win32

# Task board (dsh-taskboard)
工作纪律：1.开工先查板 2.先认领再干活

# Available tools
- tool_0: op 0
- tool_1: op 1
- taskboard_list
- tabbit_browser

# Skills
## skill_0
Domain 0 handler

# Memory
USER.md:
- 用户最稀缺的是注意力时间
MEMORY.md:
- 禁止图快而敷衍
- 用户的核心变现卡点：不敢卖自己

# Instructions
1. Always verify.
2. Use tools.`;

const slim = slimSystemPrompt(SYSTEM);

let pass = 0, fail = 0;
const ok = (n) => { console.log(`  [PASS] ${n}`); pass++; };
const bad = (n, w) => { console.log(`  [FAIL] ${n} -- ${w}`); fail++; };

console.log('=== 1. system prompt 精简：保留记忆，剔除工具 ===\n');
console.log('原始:', SYSTEM.length, '字符');
console.log('精简后:', slim.length, '字符');
console.log('\n--- 精简后的内容 ---');
console.log(slim);
console.log('\n--- 检查 ---');

!slim.includes('tool_0') && !slim.includes('Available tools') ? ok('工具清单已剔除') : bad('工具', '未剔除');
!slim.includes('taskboard') && !slim.includes('开工先查板') ? ok('任务看板已剔除') : bad('看板', '未剔除');
!slim.includes('skill_0') ? ok('技能目录已剔除') : bad('技能', '未剔除');
!slim.includes('Current working directory') ? ok('运行时上下文已剔除') : bad('运行时', '未剔除');

slim.includes('注意力时间') || slim.includes('Memory') ? ok('记忆已保留（用户要求）') : bad('记忆', '被误删');
slim.includes('不敢卖自己') ? ok('关键记忆内容保留') : bad('记忆', '内容丢失');

console.log('\n=== 2. reasoning 块输出验证 ===\n');
// 模拟 stream() 的输出逻辑
function simulateStream(final) {
  const chunks = [];
  let nextIndex = 0;
  if (final.thinking && final.thinking.trim()) {
    const ri = nextIndex++;
    chunks.push({ type: 'block-start', index: ri, blockType: 'reasoning' });
    for (let i = 0; i < final.thinking.length; i += 24) {
      chunks.push({ type: 'reasoning-delta', index: ri, text: final.thinking.slice(i, i + 24) });
    }
    chunks.push({ type: 'block-end', index: ri, block: { type: 'reasoning', text: final.thinking } });
  }
  const ti = nextIndex++;
  chunks.push({ type: 'block-start', index: ti, blockType: 'text' });
  chunks.push({ type: 'text-delta', index: ti, text: final.text });
  chunks.push({ type: 'block-end', index: ti, block: { type: 'text', text: final.text } });
  chunks.push({ type: 'finish', reason: { kind: 'stop' } });
  return chunks;
}

// 有思考的情况
const withThinking = simulateStream({ text: '答案是 56', thinking: '7×8=56，这是基础乘法。' });
const hasReasoning = withThinking.some(c => c.blockType === 'reasoning');
const hasReasoningDelta = withThinking.some(c => c.type === 'reasoning-delta');
const reasoningFirst = withThinking[0].blockType === 'reasoning';
const textIndexIs1 = withThinking.find(c => c.type === 'block-start' && c.blockType === 'text').index === 1;
hasReasoning ? ok('有思考时发出 reasoning 块') : bad('reasoning', '未发出');
hasReasoningDelta ? ok('发出 reasoning-delta') : bad('reasoning-delta', '缺失');
reasoningFirst ? ok('reasoning 在正文之前') : bad('顺序', '顺序错误');
textIndexIs1 ? ok('正文 index 正确顺延为 1') : bad('index', 'index 错误');

console.log(`  chunk 序列: ${withThinking.map(c => c.type + (c.blockType ? '(' + c.blockType + ')' : '')).join(' → ')}`);

// 无思考的情况
const noThinking = simulateStream({ text: '答案是 56', thinking: '' });
const noReasoning = !noThinking.some(c => c.blockType === 'reasoning');
const startIsText = noThinking[0].blockType === 'text';
noReasoning ? ok('无思考时不发 reasoning 块') : bad('reasoning', '发了空块');
startIsText ? ok('无思考时正文 index 为 0') : bad('index', '错误');

console.log(`  chunk 序列: ${noThinking.map(c => c.type + (c.blockType ? '(' + c.blockType + ')' : '')).join(' → ')}`);

console.log('\n' + '='.repeat(50));
console.log(`结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
