// 模型目录缓存检查
//
//   node scripts/selftest-model-cache.mjs
//
// 为什么要有这个：原来 refreshModels() 一失败就 `models = []`，
// 一次瞬时 429 就能让 DSH 的模型选择器里 Tabbit 渠道整个空掉。
// 现在改成"失败保留旧目录 + 磁盘缓存 + 腰斩保护"，
// 这三件事都必须有测试，否则下次改动很容易又退回旧行为。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tabbit-model-cache-'));
process.env.DSH_HOME = TMP;

const {
  loadModelCache,
  saveModelCache,
  shouldAcceptCatalog,
  modelCachePath,
  MIN_SHRINK_RATIO,
  SHRINK_GUARD_MIN,
} = await import('../lib/model-cache.js');

const results = [];
const check = (name, fn) => {
  try {
    fn();
    results.push(true);
    console.log(`PASS  ${name}`);
  } catch (error) {
    results.push(false);
    console.log(`FAIL  ${name} —— ${error.message}`);
  }
};

const models = (n) =>
  Array.from({ length: n }, (_, i) => ({
    id: `model-${i}`,
    name: `Model ${i}`,
    access: i === 0 ? 'free_unlimited' : 'free_metered',
  }));

// ---------------------------------------------------------------- 往返

check('没有缓存文件时返回空数组', () => {
  assert.deepEqual(loadModelCache(), []);
});

check('写入后能读回同样的目录', () => {
  saveModelCache(models(5));
  const back = loadModelCache();
  assert.equal(back.length, 5);
  assert.equal(back[0].id, 'model-0');
  assert.equal(back[0].access, 'free_unlimited');
});

check('缓存文件落在 DSH_HOME 下、是明文 JSON（不含凭据）', () => {
  const p = modelCachePath();
  assert.ok(p.startsWith(TMP), `缓存路径不在临时 DSH_HOME 下：${p}`);
  const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.equal(raw.version, 1);
  assert.ok(Array.isArray(raw.models));
});

check('损坏的缓存文件不会抛错，只会当作空', () => {
  fs.writeFileSync(modelCachePath(), '{ 这不是 JSON');
  assert.deepEqual(loadModelCache(), []);
});

check('缺少必要字段的条目被过滤掉', () => {
  fs.writeFileSync(
    modelCachePath(),
    JSON.stringify({ version: 1, models: [{ id: 'ok', name: 'OK' }, { name: '无 id' }, null, { id: 'x' }] }),
  );
  const back = loadModelCache();
  assert.deepEqual(back.map((m) => m.id), ['ok']);
});

check('空数组不写盘（避免把好目录覆盖成空）', () => {
  saveModelCache(models(3));
  assert.equal(saveModelCache([]), false);
  assert.equal(loadModelCache().length, 3, '空数组把已有缓存清掉了');
});

// ---------------------------------------------------------------- 腰斩保护

check('空目录一律拒绝', () => {
  assert.equal(shouldAcceptCatalog(models(30), []), false);
  assert.equal(shouldAcceptCatalog(models(30), null), false);
});

check('数量正常时接受', () => {
  assert.equal(shouldAcceptCatalog(models(30), models(34)), true);
  assert.equal(shouldAcceptCatalog(models(30), models(30)), true);
  assert.equal(shouldAcceptCatalog(models(30), models(16)), true, '过半应该接受');
});

check('数量腰斩时拒绝（上游返回残缺列表）', () => {
  assert.equal(shouldAcceptCatalog(models(30), models(10)), false);
  assert.equal(shouldAcceptCatalog(models(34), models(3)), false);
});

check('上次目录本来就很少时不启用腰斩保护', () => {
  // 首次拉取 / 小目录场景：3 → 5 是增长，3 → 1 也不该被拦
  assert.equal(shouldAcceptCatalog([], models(1)), true);
  assert.equal(shouldAcceptCatalog(models(SHRINK_GUARD_MIN - 1), models(1)), true);
});

check('阈值常量符合预期（防止有人手改成不合理值）', () => {
  assert.equal(MIN_SHRINK_RATIO, 0.5);
  assert.equal(SHRINK_GUARD_MIN, 8);
});

fs.rmSync(TMP, { recursive: true, force: true });

const failed = results.filter((ok) => !ok).length;
console.log(`\n结果: ${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
