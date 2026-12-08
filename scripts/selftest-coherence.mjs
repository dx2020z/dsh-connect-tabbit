// 端到端验证：优化后模型是否更"连贯"（不提身份/不提省略）
//
// 注意模型选择：这个脚本原本硬编码 Claude-Sonnet-5，那是 premium_only 模型，
// 会员一到期就必然 403（实测 2026-12-05 会员到期当天就撞上了）。
// 现在只用免费模型跑，这样它在任何账号状态下都有意义；
// 需要验 premium 的行为请单独跑，并先确认会员有效。
import { pickAccount } from './_account.mjs';
import { TabbitSession } from '../lib/tabbit-client.js';
import { soundsMeta } from '../lib/meta-detect.js';

const acc = pickAccount();
const s = new TabbitSession({ cookie: acc.cookie, proxy: { host: '127.0.0.1', port: 7897 } });

// 模拟优化后的 prompt（system 已精简到 ~100 字符）
const SLIM_SYSTEM = `You are an AI agent running inside DeepSeek Harness (DSH). You help the user customize DSH itself.`;

const QUESTION = '那你想想，你能帮我干啥？你知道我的一些记忆，一些情况吗？';

/**
 * 判据在 lib/meta-detect.js 里，有自己的测试（selftest-meta-detect.mjs）。
 * 这里只负责跑真实对话、拿结果去比对。
 */

/** 只用免费模型：Default 不扣额度；Kimi-K3 在这个账号上可能要会员，不可用就跳过。 */
const MODELS = ['Default', 'Kimi-K3'];

let pass = 0;
let fail = 0;
const ok = (n) => { console.log(`  [PASS] ${n}`); pass++; };
const bad = (n, w) => { console.log(`  [FAIL] ${n} -- ${w}`); fail++; };

console.log('=== 优化后：精简 system ===\n');

const prompt = `[系统指令]\n${SLIM_SYSTEM}\n\n[用户]\n${QUESTION}\n\n<note>请基于以上对话直接回复，不要复述历史。</note>`;
console.log(`prompt: ${prompt.length} 字符 / ${Buffer.byteLength(prompt, 'utf8')} 字节`);

for (const model of MODELS) {
  const t0 = Date.now();
  let r;
  try {
    r = await s.chat({ prompt, question: QUESTION, model, timeoutMs: 120000 });
  } catch (e) {
    // 模型不可用（会员到期等）是账号事实，不是代码缺陷，单独标出来
    if (e.status === 403 || /仅高级用户可用/.test(e.message)) {
      console.log(`\n[${model}] 跳过：当前账号用不了这个模型（${e.message.slice(0, 60)}）`);
      continue;
    }
    throw e;
  }
  const el = Math.round((Date.now() - t0) / 1000);

  if (!r.text.trim()) {
    bad(`${model} 有正文`, r.error || '空内容');
    continue;
  }

  const meta = soundsMeta(r.text);
  meta
    ? bad(`${model} 回答连贯`, `命中了「${meta}」：${r.text.slice(0, 120)}`)
    : ok(`${model} 回答连贯（${el}s，${r.text.length} 字）`);
  console.log(`  ${r.text.slice(0, 200).replace(/\n/g, ' ')}`);
  await new Promise((x) => setTimeout(x, 3000));
}

console.log('\n' + '='.repeat(50));
console.log(`结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
