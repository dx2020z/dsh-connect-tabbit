// 插件完整自测：模拟真实使用路径
//
// 注意：这个脚本会写 store。**必须先在临时目录里跑**，不能碰用户真实的
// `~/.dsh/tabbit-connect.json`——早期版本没有隔离，一次自测就把用户的
// 账号列表覆盖成了一条假数据（`a1 / 主账号`），真实的多个账号全丢了。
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

// 在 import 任何 lib 之前设好 DSH_HOME，否则 store 已经解析成真实路径了。
const TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'tabbit-selftest-'));
process.env.DSH_HOME = TMP_HOME;

const { getSession } = await import('./_session.mjs');
const { AccountPool } = await import('../lib/account-pool.js');
const { chatWithFallback } = await import('../lib/tabbit-client.js');
const { loadStore, saveStore } = await import('../lib/store.js');

let pass = 0, fail = 0;
const ok = (n) => { console.log(`  [PASS] ${n}`); pass++; };
const bad = (n, why) => { console.log(`  [FAIL] ${n} -- ${why}`); fail++; };

console.log('=== 1. 获取登录态 ===');
// 注意：getSession() 会读真实 store 拿 cookie，但**不会写它**（见 _session.mjs）。
// 下面的 saveStore 只写到临时目录，不会影响用户真实的账号列表。
const imp = await getSession();
imp.cookie && imp.cookie.includes('token=')
  ? ok(`来源=${imp.source}, ${imp.count} 个 cookie, user_id=${imp.userId}`)
  : bad('登录态', 'cookie 不含 token');

console.log('\n=== 2. 存储加密 ===');
const store = { version: 1, accounts: [{ id: 'a1', label: '主账号', cookie: imp.cookie, userId: imp.userId, enabled: true }] };
saveStore(store);
const back = loadStore();
back.accounts[0]?.cookie === imp.cookie ? ok('加密往返一致') : bad('存储', 'cookie 不一致');

// 写到临时 DSH_HOME 里，检查完就删——绝不留在用户真实目录
const storePath = path.join(TMP_HOME, 'tabbit-connect.json');
const raw = fs.readFileSync(storePath, 'utf8');
!raw.includes('eyJhbGciOiJSUzI1NiIs') ? ok('落盘无明文 JWT') : bad('存储', '明文泄露');
console.log(`  （测试写在临时目录：${TMP_HOME}）`);

console.log('\n=== 3. 账号池 ===');
const pool = new AccountPool(back.accounts, { strategy: 'sticky', proxy: { host: '127.0.0.1', port: 7897 } });
pool.size === 1 ? ok('池大小=1') : bad('账号池', `size=${pool.size}`);
const picked = await pool.pick();
picked?.id === 'a1' ? ok('选号正确') : bad('账号池', '选号失败');

console.log('\n=== 4. 模型列表 ===');
const { result: models, account } = await pool.withFailover((s) => s.listModels());
models.length > 0 ? ok(`拿到 ${models.length} 个模型（账号: ${account.label}）`) : bad('模型列表', '一个模型都没拿到');
const byAccess = {};
for (const m of models) byAccess[m.access] = (byAccess[m.access] || 0) + 1;
byAccess.free_unlimited === 1 ? ok('有 1 个 free_unlimited') : bad('模型分类', JSON.stringify(byAccess));
models.find(m => m.id === 'Default') ? ok('Default 存在') : bad('模型', '缺 Default');
models.every(m => m.createdAt) ? ok('全部模型有上线时间（可感知迭代）') : bad('迭代字段', '部分缺失');

console.log('\n=== 5. 额度 ===');
const { result: q } = await pool.withFailover((s) => s.quota());
q && typeof q.usagePercent === 'number'
  ? ok(`额度 ${q.usagePercent}%, 会员 ${q.memberLevel}, 到期 ${q.membershipEnd}`)
  : bad('额度', JSON.stringify(q));

console.log('\n=== 6. 对话（agentMode=false 主路径）===');
const t0 = Date.now();
const { result: r1 } = await pool.withFailover((s) => chatWithFallback(s, { prompt: '用一句话说明什么是栈。', model: 'Default', timeoutMs: 120000 }));
r1.text.trim()
  ? ok(`${Date.now() - t0}ms, 工具调用=${r1.toolCalls.length ? r1.toolCalls.join(',') : '无'}, 正文 ${r1.text.length} 字`)
  : bad('对话', r1.error || '空');

console.log('\n=== 7. 工具调用被拦截时的行为 ===');
const { result: r2 } = await pool.withFailover((s) => chatWithFallback(s, { prompt: '读一下 C:/Windows/System32/drivers/etc/hosts', model: 'Default', timeoutMs: 120000 }));
if (r2.text.trim()) {
  ok(`返回了文本（降级成功）: ${r2.text.slice(0, 50)}`);
} else if (r2.error) {
  ok(`明确报错而非空回答: ${r2.error.slice(0, 60)}`);
} else {
  bad('工具拦截处理', '既无文本也无错误 -- 会伪装成空回答');
}

console.log('\n=== 8. 流式回调 ===');
let streamed = '';
const { result: r3 } = await pool.withFailover((s) => chatWithFallback(s, {
  prompt: '数到3，只给数字', model: 'Default', timeoutMs: 120000,
  onDelta: (d) => { streamed += d; },
}));
streamed.length > 0 ? ok(`流式回调收到 ${streamed.length} 字符`) : bad('流式', '没有回调');

console.log('\n=== 9. 超长上下文自动截断 ===');
const huge = '背景信息'.repeat(20000); // 8 万字
const { result: r4 } = await pool.withFailover((s) => chatWithFallback(s, {
  prompt: huge + '\n\n只回答：收到', model: 'Default', timeoutMs: 120000,
}));
r4.text.trim()
  ? ok(`8 万字输入仍成功（截断=${r4.truncated}），正文=${r4.text.slice(0, 20)}`)
  : bad('截断', r4.error || '空');

console.log('\n=== 10. 账号池状态 ===');
const list = pool.list();
list[0].active ? ok('active 标记正确') : bad('账号池', 'active 未设置');

console.log('\n' + '='.repeat(50));
console.log(`结果: ${pass} 通过 / ${fail} 失败`);

// 清掉临时目录。测试绝不留下痕迹。
try {
  fs.rmSync(TMP_HOME, { recursive: true, force: true });
} catch {
  /* 删不掉就算了，反正不在用户目录里 */
}

process.exit(fail > 0 ? 1 : 0);
