// 验证 agentMode=true 时能否拿到正文（第三个 bug 的修复）
import { loadStore } from '../lib/store.js';
import { TabbitSession, chatWithFallback } from '../lib/tabbit-client.js';

const store = loadStore();
const acc = (store.accounts || []).find(a => a.enabled !== false);
const s = new TabbitSession({ cookie: acc.cookie, proxy: { host: '127.0.0.1', port: 7897 } });

let pass = 0, fail = 0;
const ok = (n) => { console.log(`  [PASS] ${n}`); pass++; };
const bad = (n, w) => { console.log(`  [FAIL] ${n} -- ${w}`); fail++; };

console.log('=== agentMode=true 时能否拿到正文 ===\n');

for (let i = 1; i <= 2; i++) {
  const t0 = Date.now();
  try {
    const r = await s.chat({
      prompt: '用两句话介绍一下你自己',
      model: 'Default',
      agentMode: true,
      timeoutMs: 120000,
    });
    const elapsed = Math.round((Date.now() - t0) / 1000);
    console.log(`第${i}次: ${r.text.trim() ? 'OK' : '空'} ${elapsed}s 正文=${r.text.length} 工具=${r.toolCalls.join(',') || '无'}`);
    console.log(`  内容: ${JSON.stringify(r.text.slice(0, 150))}`);
    if (r.text.trim()) ok(`agentMode=true 第${i}次拿到正文`);
    else bad(`agentMode=true 第${i}次`, r.error || '空');
  } catch (e) {
    console.log(`第${i}次 THROW: ${e.message.slice(0, 100)}`);
    bad(`agentMode=true 第${i}次`, e.message.slice(0, 60));
  }
  await new Promise(x => setTimeout(x, 3000));
}

console.log('\n=== chatWithFallback（先 false 后 true）===');
{
  const t0 = Date.now();
  const r = await chatWithFallback(s, { prompt: '用一句话说明什么是递归。', model: 'Default', timeoutMs: 120000 });
  console.log(`  ${r.text.trim() ? 'OK' : '空'} ${Math.round((Date.now()-t0)/1000)}s 正文=${r.text.length}`);
  console.log(`  内容: ${JSON.stringify(r.text.slice(0, 100))}`);
  r.text.trim() ? ok('chatWithFallback 成功') : bad('chatWithFallback', r.error || '空');
}

console.log('\n' + '='.repeat(50));
console.log(`结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
