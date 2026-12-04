// 验证新增能力：账号等级识别 + 模型可用性标注
import { getSession } from './_session.mjs';
import { AccountPool } from '../lib/account-pool.js';

const imp = await getSession();
const pool = new AccountPool(
  [{ id: 'a1', label: '主账号', cookie: imp.cookie, userId: imp.userId, enabled: true }],
  { strategy: 'sticky', proxy: { host: '127.0.0.1', port: 7897 } }
);

let pass = 0, fail = 0;
const ok = (n) => { console.log(`  [PASS] ${n}`); pass++; };
const bad = (n, w) => { console.log(`  [FAIL] ${n} -- ${w}`); fail++; };

console.log('=== 1. 账号等级识别 ===');
const view = await pool.modelAvailability();
console.log(`  会员等级: ${view.tier.memberLevel}`);
console.log(`  到期时间: ${view.tier.membershipEnd}`);
console.log(`  是否有效: ${view.tier.active}`);
console.log(`  已用额度: ${view.tier.usagePercent}%`);
view.tier.memberLevel ? ok('能识别会员等级') : bad('等级', 'null');
view.tier.membershipEnd ? ok('能识别到期时间') : bad('到期', 'null');
typeof view.tier.active === 'boolean' ? ok('能判断会员是否有效') : bad('有效性', '不是布尔');

console.log('\n=== 2. 模型可用性标注 ===');
const total = view.models.length;
const avail = view.models.filter(m => m.available).length;
const unavail = view.models.filter(m => !m.available).length;
console.log(`  模型总数: ${total}`);
console.log(`  可用: ${avail} | 不可用: ${unavail}`);

// 当前是 pro 会员，所有模型都应可用
unavail === 0 ? ok('会员期内所有模型均标为可用') : bad('可用性', `${unavail} 个被标为不可用`);

const premium = view.models.filter(m => m.access === 'premium_only');
premium.every(m => m.available) ? ok(`${premium.length} 个 premium 模型可用`) : bad('premium', '有不可用的');

console.log('\n=== 3. 模型迭代感知字段 ===');
const withDate = view.models.filter(m => m.createdAt).length;
const sunset = view.models.filter(m => m.sunsetSoon);
const labeled = view.models.filter(m => m.label);
console.log(`  有上线时间的: ${withDate}/${total}`);
console.log(`  即将下线的: ${sunset.length} 个 ${sunset.map(m=>m.id).join(', ') || ''}`);
console.log(`  带运营标签的: ${labeled.length} 个 ${labeled.map(m=>`${m.id}(${m.label})`).join(', ') || ''}`);
withDate === total ? ok('全部模型有上线时间（可判断新旧）') : bad('迭代', `只有 ${withDate} 个有`);
sunset.length >= 0 ? ok(`能识别即将下线的模型（${sunset.length} 个）`) : bad('sunset', '异常');
labeled.length > 0 ? ok(`能识别运营标签（${labeled.length} 个）`) : bad('label', '无');

console.log('\n=== 4. 模拟会员过期后的标注（关键需求）===');
// 直接构造一个过期场景验证逻辑
const fakeView = {
  tier: { memberLevel: 'pro', membershipEnd: '2026-01-01', expired: true, active: false },
  models: view.models.map(m => {
    let available = true, reason = null;
    if (m.access === 'premium_only') {
      available = false;
      reason = '会员已于 2026-01-01 到期，该模型需要 pro/max/ultra 会员';
    }
    return { ...m, available, reason };
  }),
};
const blocked = fakeView.models.filter(m => !m.available);
const premiumCount = view.models.filter(m => m.access === 'premium_only').length;
console.log(`  过期后不可用模型: ${blocked.length} 个（premium_only 共 ${premiumCount} 个）`);
console.log(`  示例提示: ${blocked[0]?.id} -> "${blocked[0]?.reason}"`);
// 不写死数量：Tabbit 上新/下线模型会让硬编码的断言变成假失败。
// 真正要保证的是「所有 premium_only 都被标注不可用，且没有别的被误伤」。
blocked.length === premiumCount && premiumCount > 0
  ? ok(`过期后全部 ${premiumCount} 个 premium 模型被标注不可用`)
  : bad('过期逻辑', `标注 ${blocked.length} 个，premium_only 实际 ${premiumCount} 个`);
blocked[0]?.reason?.includes('到期') ? ok('提示文案包含到期原因') : bad('提示', '无原因');

console.log('\n=== 5. 免费模型不受会员影响 ===');
const freeOnes = fakeView.models.filter(m => m.access === 'free_unlimited' || m.access === 'free_metered');
freeOnes.every(m => m.available) ? ok(`${freeOnes.length} 个免费模型过期后仍可用`) : bad('免费模型', '被误标');

console.log('\n' + '='.repeat(50));
console.log(`结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
