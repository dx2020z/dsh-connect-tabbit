// 多账号与自动换号验证（不需要第二个真实账号：用假 cookie 模拟故障账号）
import { AccountPool } from '../lib/account-pool.js';
import { getSession } from './_session.mjs';

let pass = 0, fail = 0;
const ok = (n) => { console.log(`  [PASS] ${n}`); pass++; };
const bad = (n, why) => { console.log(`  [FAIL] ${n} -- ${why}`); fail++; };

const imp = await getSession();
console.log(`真实账号: user_id=${imp.userId}\n`);

// 构造三个账号：一个真的，两个假 cookie（模拟失效账号）
const accounts = [
  { id: 'broken1', label: '失效账号A', cookie: 'token=invalid-token-a; user_id=fake-a', enabled: true },
  { id: 'real', label: '真实账号', cookie: imp.cookie, userId: imp.userId, enabled: true },
  { id: 'broken2', label: '失效账号B', cookie: 'token=invalid-token-b; user_id=fake-b', enabled: true },
];

const pool = new AccountPool(accounts, {
  strategy: 'balanced',
  proxy: { host: '127.0.0.1', port: 7897 },
  cooldownMs: 60_000,
});

console.log('=== 1. 账号池初始化 ===');
pool.size === 3 ? ok('3 个启用账号') : bad('初始化', `size=${pool.size}`);

console.log('\n=== 2. 自动换号（前两个是坏的，应该自动落到真实账号）===');
const tried = [];
try {
  const { result, account } = await pool.withFailover(async (session, acc) => {
    tried.push(acc.id);
    return session.listModels();
  });
  console.log(`    尝试顺序: ${tried.join(' -> ')}`);
  console.log(`    最终账号: ${account.label}`);
  result.length === 34 ? ok('成功拿到 34 个模型') : bad('换号', `只拿到 ${result.length}`);
  tried.includes('real') ? ok('确实换到了真实账号') : bad('换号', '没试真实账号');
} catch (e) {
  bad('自动换号', e.message);
}

console.log('\n=== 3. 失败账号应被标记冷却 ===');
const state = pool.list();
const broken1 = state.find(a => a.id === 'broken1');
broken1.coolingDown ? ok(`失效账号A 已冷却（${Math.round((broken1.cooldownUntil - Date.now())/1000)}s）`) : bad('冷却', '未标记');
broken1.failCount > 0 ? ok(`记录失败 ${broken1.failCount} 次`) : bad('失败计数', '未记录');

console.log('\n=== 4. 冷却中的账号不再被选中 ===');
const picks = [];
for (let i = 0; i < 3; i++) {
  const p = await pool.pick();
  picks.push(p?.id);
}
picks.every(p => p !== 'broken1') ? ok(`连续选号都避开冷却账号: ${picks.join(',')}`) : bad('选号', `仍选中冷却账号: ${picks.join(',')}`);

console.log('\n=== 5. 手动切换账号 ===');
pool.markActive('broken2');
pool.list().find(a => a.id === 'broken2')?.active ? ok('切换到失效账号B') : bad('切换', 'active 未变');
pool.markActive('real');
pool.list().find(a => a.id === 'real')?.active ? ok('切回真实账号') : bad('切换', 'active 未变');

console.log('\n=== 6. 禁用账号 ===');
const pool2 = new AccountPool([
  { id: 'a', label: 'A', cookie: 'token=x', enabled: false },
  { id: 'b', label: 'B', cookie: imp.cookie, enabled: true },
], { proxy: { host: '127.0.0.1', port: 7897 } });
pool2.size === 1 ? ok('禁用账号不计入 size') : bad('禁用', `size=${pool2.size}`);
const p2 = await pool2.pick();
p2?.id === 'b' ? ok('只选启用的那个') : bad('禁用', `选到了 ${p2?.id}`);

console.log('\n=== 7. 全部不可用时应明确报错 ===');
const pool3 = new AccountPool([
  { id: 'x', label: 'X', cookie: 'token=x', enabled: false },
], { proxy: { host: '127.0.0.1', port: 7897 } });
try {
  await pool3.withFailover(async () => 'should not reach');
  bad('空池', '居然成功了');
} catch (e) {
  ok(`明确报错: ${e.message.slice(0, 40)}`);
}

console.log('\n' + '='.repeat(50));
console.log(`结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
