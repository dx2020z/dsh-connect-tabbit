// system prompt 精简测试：保留记忆、剔除工具能力
import fs from 'node:fs';
import path from 'node:path';

// 从源文件里提取 slimSystemPrompt 的实现来测试（避免依赖 DSH 运行时）
const SRC = path.join(process.cwd(), 'lib', 'index.js');
const src = fs.readFileSync(SRC, 'utf8');

// 提取函数体
const start = src.indexOf('function slimSystemPrompt');
const end = src.indexOf('\n}\n', start) + 3;
if (start < 0) { console.log('找不到 slimSystemPrompt'); process.exit(1); }
const fnSrc = src.slice(start, end);

// 用 Function 构造出来
// eslint-disable-next-line no-new-func
const slimSystemPrompt = new Function(`${fnSrc}; return slimSystemPrompt;`)();

let pass = 0, fail = 0;
const ok = (n) => { console.log(`  [PASS] ${n}`); pass++; };
const bad = (n, w) => { console.log(`  [FAIL] ${n} -- ${w}`); fail++; };

const SYSTEM = `You are an AI agent running inside DeepSeek Harness.

# Runtime context
- Current working directory: E:\\test
- Platform: win32

# Task board (dsh-taskboard)
工作纪律：1.开工先查板 2.先认领再干活

# Available tools
- tool_0: op 0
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

console.log('=== system prompt 精简 ===\n');
console.log('原始:', SYSTEM.length, '字符');
const slim = slimSystemPrompt(SYSTEM);
console.log('精简后:', slim.length, '字符');
console.log(`压缩率: ${((1 - slim.length / SYSTEM.length) * 100).toFixed(1)}%`);

console.log('\n--- 精简后内容 ---');
console.log(slim);
console.log('\n--- 检查 ---');

// 必须剔除（Tabbit 用不到的能力）
!slim.includes('tool_0') ? ok('工具清单已剔除') : bad('工具', '未剔除');
!slim.includes('taskboard') ? ok('任务看板已剔除') : bad('看板', '未剔除');
!slim.includes('skill_0') ? ok('技能目录已剔除') : bad('技能', '未剔除');
!slim.includes('Current working directory') ? ok('运行时上下文已剔除') : bad('运行时', '未剔除');

// 必须保留（用户明确要求：让 Tabbit 知道我的记忆）
slim.includes('注意力时间') ? ok('记忆内容保留（用户要求）') : bad('记忆', '被误删');
slim.includes('不敢卖自己') ? ok('关键记忆条目保留') : bad('记忆', '内容丢失');

// 人格保留
slim.includes('DeepSeek Harness') ? ok('基础人格保留') : bad('人格', '丢失');

console.log('\n=== 边界测试 ===\n');

// 全是被剔除的内容
const onlyTools = `# Available tools\n- a\n- b\n# Skills\n## s1\ntext`;
const r1 = slimSystemPrompt(onlyTools);
r1.length > 0 ? ok('全是工具时走兜底（保留部分内容）') : bad('兜底', '返回空');

// 空输入
slimSystemPrompt('') === '' ? ok('空输入返回空') : bad('空输入', '异常');
slimSystemPrompt(null) === '' ? ok('null 输入返回空') : bad('null', '异常');

// 纯记忆
const onlyMemory = `# Memory\nUSER.md:\n- 用户偏好简洁`;
const r2 = slimSystemPrompt(onlyMemory);
r2.includes('用户偏好简洁') ? ok('纯记忆保留') : bad('纯记忆', '丢失');

console.log('\n' + '='.repeat(50));
console.log(`结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
