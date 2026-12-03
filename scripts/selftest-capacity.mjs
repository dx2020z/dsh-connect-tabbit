// 容量策略与截断的完整自测
import { getSession } from './_session.mjs';
import { AccountPool } from '../lib/account-pool.js';
import {
  chatWithFallback, truncatePrompt,
  MAX_BODY_BYTES, DEFAULT_MAX_CONTENT_BYTES,
} from '../lib/tabbit-client.js';

const HEADROOM = 65536;
function capacityPolicy(cwTokens, maxOut) {
  const maxTokens = Math.max(512, maxOut || 32000);
  const rawContext = cwTokens || 200000;
  const minimum = maxTokens + HEADROOM + 8192;
  return { contextWindow: Math.max(rawContext, minimum), maxTokens };
}
function threshold(cw, maxOut) {
  const pb = (cw - maxOut) - HEADROOM;
  return Math.floor(Math.min(cw * 0.8, pb));
}

let pass = 0, fail = 0;
const ok = (n) => { console.log(`  [PASS] ${n}`); pass++; };
const bad = (n, w) => { console.log(`  [FAIL] ${n} -- ${w}`); fail++; };

console.log('=== 1. 压缩阈值（修复「切模型报压缩错误」）===');
{
  const p = capacityPolicy(200000, 32000);
  const th = threshold(p.contextWindow, p.maxTokens);
  console.log(`    contextWindow=${p.contextWindow} maxTokens=${p.maxTokens}`);
  console.log(`    threshold=${th} tokens`);
  th > 36863 ? ok(`阈值 ${th} > 报错时的历史 36863 → 不会触发压缩`) : bad('阈值', `${th} 过低`);
}

console.log('\n=== 2. 防呆：小窗口被自动修正 ===');
{
  const p = capacityPolicy(26000, 4000);
  p.contextWindow > 26000 ? ok(`26000 → ${p.contextWindow}（已修正）`) : bad('防呆', '未修正');
  threshold(p.contextWindow, p.maxTokens) > 0 ? ok('阈值为正数') : bad('防呆', '阈值非正');
}

console.log('\n=== 3. 按字节截断（不是按字符）===');
{
  console.log(`    预算: ${DEFAULT_MAX_CONTENT_BYTES} 字节 / 请求体上限 ${MAX_BODY_BYTES}`);

  // 中文 3 字节/字
  const cn = '测'.repeat(20000);
  const t1 = truncatePrompt(cn);
  const b1 = Buffer.byteLength(t1, 'utf8');
  b1 <= DEFAULT_MAX_CONTENT_BYTES ? ok(`中文 20000 字 → ${t1.length} 字 / ${b1} 字节（超预算则截断）`) : bad('中文截断', `${b1} 字节超预算`);

  // 英文 1 字节/字符
  const en = 'a'.repeat(50000);
  const t2 = truncatePrompt(en);
  const b2 = Buffer.byteLength(t2, 'utf8');
  b2 <= DEFAULT_MAX_CONTENT_BYTES ? ok(`英文 50000 字符 → ${t2.length} 字符 / ${b2} 字节`) : bad('英文截断', `${b2} 超预算`);

  // 短文本不动
  const short = '很短的内容';
  truncatePrompt(short) === short ? ok('短文本不截断') : bad('短文本', '被误截');

  // 保留开头 + 提问（新设计：尾部固定为 [用户]+提问+note）
  const long = 'A'.repeat(1000) + 'M'.repeat(50000);
  const t3 = truncatePrompt(long, DEFAULT_MAX_CONTENT_BYTES, '这是用户的问题');
  t3.startsWith('A') ? ok('保留开头') : bad('截断', '开头丢失');
  t3.includes('这是用户的问题') ? ok('保留提问') : bad('截断', '提问丢失');
  // 标记已改为中性提示（不再用「中间省略」，因为模型看到会说"内容被省略了"）
  (t3.includes('以上为较早的对话记录') || t3.includes('以下继续'))
    ? ok('有中性分隔提示') : bad('截断', '无分隔提示');
}

console.log('\n=== 4. 端到端 ===');
const imp = await getSession();
const pool = new AccountPool(
  [{ id: 'a1', label: '主账号', cookie: imp.cookie, userId: imp.userId, enabled: true }],
  { strategy: 'sticky', proxy: { host: '127.0.0.1', port: 7897 } }
);
{
  const t0 = Date.now();
  const { result } = await pool.withFailover((s) =>
    chatWithFallback(s, { prompt: '用一句话说明什么是栈。', model: 'Default', timeoutMs: 120000 })
  );
  result.text.trim() ? ok(`${Date.now()-t0}ms 正文 ${result.text.length} 字`) : bad('对话', result.error || '空');
}

console.log('\n=== 5. 大输入（真实场景）===');
for (const [label, chars] of [['5000 中文字', 5000], ['20000 中文字', 20000], ['100000 中文字', 100000]]) {
  const text = '这是一段测试内容用于验证容量。'.repeat(Math.ceil(chars / 15)).slice(0, chars);
  const t0 = Date.now();
  try {
    const { result } = await pool.withFailover((s) =>
      chatWithFallback(s, { prompt: text + '\n\n只回答：收到', model: 'Default', timeoutMs: 180000 })
    );
    result.text.trim()
      ? ok(`${label} ✓ ${Date.now()-t0}ms truncated=${result.truncated}`)
      : bad(label, result.error || '空');
  } catch (e) {
    bad(label, e.message.slice(0, 60));
  }
  await new Promise(x => setTimeout(x, 1500));
}

console.log('\n' + '='.repeat(50));
console.log(`结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
