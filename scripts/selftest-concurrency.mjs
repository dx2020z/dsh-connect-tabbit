// 验证并发闸门 + 重试是否真能解决冲突
import { getSession } from './_session.mjs';
import { TabbitSession } from '../lib/tabbit-client.js';
import { ConcurrencyGate, retryOnRateLimit, isRateLimited } from '../lib/rate-limit.js';

let pass = 0, fail = 0;
const ok = (n) => { console.log(`  [PASS] ${n}`); pass++; };
const bad = (n, w) => { console.log(`  [FAIL] ${n} -- ${w}`); fail++; };

const imp = await getSession();
const PROXY = { host: '127.0.0.1', port: 7897 };
const mk = () => new TabbitSession({ cookie: imp.cookie, proxy: PROXY });

console.log('=== 1. 并发闸门基本行为 ===');
{
  const gate = new ConcurrencyGate(2);
  let maxSeen = 0;
  const tasks = Array.from({ length: 6 }, () => gate.run(async () => {
    maxSeen = Math.max(maxSeen, gate.stats.active);
    await new Promise(r => setTimeout(r, 200));
    return true;
  }));
  await Promise.all(tasks);
  maxSeen <= 2 ? ok(`6 个任务并发峰值 ${maxSeen} <= 2`) : bad('闸门', `峰值 ${maxSeen} 超限`);
  gate.stats.active === 0 ? ok('全部释放，active=0') : bad('闸门', `残留 ${gate.stats.active}`);
}

console.log('\n=== 2. 限流识别 ===');
{
  isRateLimited(new Error('/runs 失败（HTTP 429）：{"message":"操作过于频繁，请稍后重试。"')) ? ok('识别"操作过于频繁"') : bad('识别', '失败');
  isRateLimited('{"error":"操作过于频繁"}') ? ok('识别字符串形式') : bad('识别', '字符串失败');
  !isRateLimited(new Error('普通错误')) ? ok('普通错误不误判') : bad('识别', '误判');
  !isRateLimited(new Error('{"message":"欢迎使用 Tabbit"}')) ? ok('"欢迎使用"不误判为限流') : bad('识别', '误判 welcome');
}

console.log('\n=== 3. 真实并发（5 个同时，经过闸门应全部成功）===');
{
  const gate = new ConcurrencyGate(2);
  const s = mk();
  const t0 = Date.now();
  const results = await Promise.allSettled(
    Array.from({ length: 5 }, (_, i) =>
      gate.run(() => retryOnRateLimit(
        () => s.chat({ prompt: `只回答：N${i}`, model: 'Default', timeoutMs: 180000 }),
        { attempts: 3, initialDelayMs: 8000 }
      ))
    )
  );
  let success = 0;
  const details = [];
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (r.status === 'fulfilled' && r.value?.text?.trim()) {
      success++;
      details.push(`N${i}=${r.value.text.trim().slice(0,8)}`);
    } else {
      details.push(`N${i}=FAIL`);
    }
  }
  console.log(`   ${details.join(' | ')}`);
  console.log(`   耗时 ${Date.now()-t0}ms`);
  success === 5 ? ok(`5/5 全部成功（闸门 + 重试生效）`) : bad('并发', `只有 ${success}/5`);
}

console.log('\n=== 4. 极端并发（8 个，测重试兜底）===');
{
  const gate = new ConcurrencyGate(2);
  const s = mk();
  let retries = 0;
  const t0 = Date.now();
  const results = await Promise.allSettled(
    Array.from({ length: 8 }, (_, i) =>
      gate.run(() => retryOnRateLimit(
        () => s.chat({ prompt: `只回答：X${i}`, model: 'Default', timeoutMs: 240000 }),
        { attempts: 3, initialDelayMs: 8000, onRetry: () => retries++ }
      ))
    )
  );
  const success = results.filter(r => r.status === 'fulfilled' && r.value?.text?.trim()).length;
  console.log(`   成功 ${success}/8，重试 ${retries} 次，耗时 ${Math.round((Date.now()-t0)/1000)}s`);
  success >= 7 ? ok(`极端并发下 ${success}/8 成功（重试兜底有效）`) : bad('极端并发', `${success}/8`);
}

console.log('\n' + '='.repeat(50));
console.log(`结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
