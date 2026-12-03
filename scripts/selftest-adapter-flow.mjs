// 端到端验证：适配器级并发 + 限流重试
// 直接模拟 DSH 调用 TabbitAdapter.stream() 的路径
import { getSession } from './_session.mjs';
import { AccountPool } from '../lib/account-pool.js';
import { chatWithFallback } from '../lib/tabbit-client.js';
import { ConcurrencyGate, retryOnRateLimit, isRateLimited } from '../lib/rate-limit.js';

const imp = await getSession();
const pool = new AccountPool(
  [{ id: 'a1', label: '主账号', cookie: imp.cookie, userId: imp.userId, enabled: true }],
  { strategy: 'sticky', proxy: { host: '127.0.0.1', port: 7897 } }
);
const gate = new ConcurrencyGate(2);

let pass = 0, fail = 0;
const ok = (n) => { console.log(`  [PASS] ${n}`); pass++; };
const bad = (n, w) => { console.log(`  [FAIL] ${n} -- ${w}`); fail++; };

/** 复刻 adapter.stream() 的核心调用链 */
async function callLikeDSH(prompt, model = 'Default') {
  return gate.run(() =>
    retryOnRateLimit(
      async () => {
        const account = await pool.pickHealthyAccount();
        const session = pool.sessionOf(account);
        const result = await chatWithFallback(session, {
          prompt, model, timeoutMs: 180000,
        });
        if (result.error && !result.text.trim() && isRateLimited(result.error)) {
          throw new Error(result.error);
        }
        return result;
      },
      { attempts: 3, initialDelayMs: 8000 }
    )
  );
}

console.log('=== 1. 单请求 ===');
{
  const r = await callLikeDSH('用一句话说明什么是队列。');
  r.text.trim() ? ok(`成功：${r.text.slice(0, 50)}`) : bad('单请求', r.error || '空');
}

console.log('\n=== 2. 模拟 DSH + 用户同时用浏览器（5 并发）===');
{
  const t0 = Date.now();
  const results = await Promise.allSettled(
    Array.from({ length: 5 }, (_, i) => callLikeDSH(`只回答：Q${i}`))
  );
  const s = results.filter(r => r.status === 'fulfilled' && r.value?.text?.trim()).length;
  console.log(`   成功 ${s}/5，耗时 ${Math.round((Date.now()-t0)/1000)}s`);
  s === 5 ? ok('5 并发全部成功（闸门+重试生效）') : bad('并发', `${s}/5`);
}

console.log('\n=== 3. 闸门状态 ===');
{
  console.log(`   ${JSON.stringify(gate.stats)}`);
  gate.stats.active === 0 ? ok('无残留占用') : bad('闸门', `active=${gate.stats.active}`);
  gate.max === 2 ? ok('限制为 2') : bad('闸门', `max=${gate.max}`);
}

console.log('\n' + '='.repeat(50));
console.log(`结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
