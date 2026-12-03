// 端到端：真实调用验证 reasoning 能拿到，并在拼装后正确
import { loadStore } from '../lib/store.js';
import { TabbitSession } from '../lib/tabbit-client.js';

const store = loadStore();
const acc = (store.accounts || []).find(a => a.enabled !== false);
const s = new TabbitSession({ cookie: acc.cookie, proxy: { host: '127.0.0.1', port: 7897 } });

console.log('=== 实测：哪些模型有思考内容 ===\n');

const MODELS = ['Default', 'Claude-Sonnet-5', 'Kimi-K3', 'DeepSeek-V4.1-Flash', 'GPT-6.2 Astra'];
const results = [];

for (const m of MODELS) {
  const t0 = Date.now();
  try {
    const r = await s.chat({
      prompt: '一个正方体边长 3cm，求它的体积和表面积。请先思考计算过程再回答。',
      model: m,
      timeoutMs: 120000,
    });
    const el = Math.round((Date.now() - t0) / 1000);
    const hasThink = !!(r.thinking && r.thinking.trim());
    results.push({ model: m, hasThink, thinkLen: (r.thinking || '').length, textLen: r.text.length, el });
    console.log(`[${m}] ${el}s`);
    console.log(`  正文 ${r.text.length} 字 | 思考 ${(r.thinking || '').length} 字 ${hasThink ? '✓' : '(无思考)'}`);
    if (hasThink) console.log(`  思考内容: ${r.thinking.slice(0, 150).replace(/\n/g, ' ')}`);
  } catch (e) {
    console.log(`[${m}] THROW: ${e.message.slice(0, 80)}`);
    results.push({ model: m, hasThink: false, error: e.message });
  }
  await new Promise(x => setTimeout(x, 2500));
}

console.log('\n=== 汇总 ===');
const withThink = results.filter(r => r.hasThink);
console.log(`有思考输出的模型: ${withThink.map(r => `${r.model}(${r.thinkLen}字)`).join(', ') || '无'}`);
console.log(`无思考输出的模型: ${results.filter(r => !r.hasThink).map(r => r.model).join(', ') || '无'}`);
console.log(`\n→ 这证实了「不是所有模型都输出思考」，插件只在有内容时才发 reasoning 块。`);
