// 验证 badge 生成逻辑（修复「模型列表没有标签」）
import { fromCookieHeader } from '../lib/cookie-import.js';
import { loadStore } from '../lib/store.js';
import { TabbitSession } from '../lib/tabbit-client.js';

// 复刻 index.js 里的 badgeOf
function badgeOf(m) {
  if (m.sunsetSoon) return { text: { zh: '即将下线', en: 'Deprecating' }, tone: 'warning' };
  if (m.label === 'New') return { text: { zh: '新', en: 'New' }, tone: 'info' };
  if (m.access === 'free_unlimited') return { text: { zh: '免费不限量', en: 'Free' }, tone: 'success' };
  if (m.access === 'premium_only') return { text: { zh: '需会员', en: 'Members' }, tone: 'neutral' };
  return undefined;
}

const store = loadStore();
const acc = (store.accounts || []).find(a => a.enabled !== false);
if (!acc) { console.log('没有存储的账号'); process.exit(1); }

const s = new TabbitSession({ cookie: acc.cookie, proxy: { host: '127.0.0.1', port: 7897 } });
const models = await s.listModels();

console.log('=== 模型 badge 分布 ===\n');
const byBadge = {};
for (const m of models) {
  const b = badgeOf(m);
  const key = b ? `${b.text.zh}(${b.tone})` : '(无)';
  byBadge[key] = (byBadge[key] || 0) + 1;
}
for (const [k, v] of Object.entries(byBadge)) console.log(`  ${k.padEnd(20)} ${v} 个`);

console.log('\n=== 具体示例 ===');
const samples = [
  models.find(m => m.sunsetSoon),
  models.find(m => m.label === 'New'),
  models.find(m => m.access === 'free_unlimited'),
  models.find(m => m.access === 'premium_only' && !m.sunsetSoon && m.label !== 'New'),
  models.find(m => m.access === 'free_metered' && !m.sunsetSoon && m.label !== 'New'),
].filter(Boolean);

for (const m of samples) {
  const b = badgeOf(m);
  console.log(`  ${m.id.padEnd(22)} access=${m.access.padEnd(15)} sunset=${m.sunsetSoon} label=${m.label || '-'}`);
  console.log(`      badge: ${b ? JSON.stringify(b) : '(无)'}`);
}

console.log('\n=== 验证 badge 格式是否符合 DSH 要求 ===');
console.log('  DSH 要求: { text: string | {en,...}, tone: neutral|info|success|warning }');
let valid = 0, invalid = 0;
for (const m of models) {
  const b = badgeOf(m);
  if (!b) continue;
  const okText = typeof b.text === 'string' || (b.text && typeof b.text.zh === 'string' && typeof b.text.en === 'string');
  const okTone = ['neutral', 'info', 'success', 'warning'].includes(b.tone);
  if (okText && okTone) valid++;
  else { invalid++; console.log(`  ✗ ${m.id}: ${JSON.stringify(b)}`); }
}
console.log(`  有效: ${valid} | 无效: ${invalid}`);
console.log(invalid === 0 ? '\n✅ badge 全部合法' : '\n❌ 有非法 badge');
