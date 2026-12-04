// 账号去重与单账号限流策略检查
//
//   node scripts/selftest-account-safety.mjs
//
// 这两个都是"看起来对、实际会毁数据/毁体验"的类型：
//   · userId 为 undefined 时按 userId 去重会把别的账号一起删掉
//   · 无条件换号会把单账号用户打进 30 分钟冷却，反而比原来更差
import assert from 'node:assert/strict';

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

// ---------------------------------------------------------------- 去重
//
// 复刻 index.js 里的去重逻辑（三处用法一致），验证 undefined 不会误删。

function upsert(existing, incoming) {
  const kept = incoming.userId
    ? existing.filter((a) => a.userId !== incoming.userId)
    : [...existing];
  return [...kept, incoming];
}

const accounts = [
  { id: 'a1', userId: 'u1', label: 'A' },
  { id: 'a2', userId: 'u2', label: 'B' },
  { id: 'a3', userId: undefined, label: '无 userId 的旧账号' },
];

check('userId 为 undefined 时不删任何账号', () => {
  const next = upsert(accounts, { id: 'new', userId: undefined, label: '新账号' });
  assert.equal(next.length, 4, `期望 4 条，实际 ${next.length} 条（旧账号被误删）`);
  assert.ok(next.some((a) => a.id === 'a3'), '无 userId 的旧账号被删掉了');
});

check('userId 存在时只替换同 userId 的那条', () => {
  const next = upsert(accounts, { id: 'new', userId: 'u1', label: 'A 更新' });
  assert.equal(next.length, 3, `期望 3 条，实际 ${next.length}`);
  assert.ok(!next.some((a) => a.id === 'a1'), '旧的 u1 没被替换');
  assert.ok(next.some((a) => a.id === 'a2'), '误删了 u2');
  assert.ok(next.some((a) => a.id === 'a3'), '误删了无 userId 的账号');
});

check('空列表 + undefined userId 正常新增', () => {
  const next = upsert([], { id: 'x', userId: undefined });
  assert.equal(next.length, 1);
});

// ---------------------------------------------------------------- 限流策略
//
// 复刻 index.js 的分支判断：可用账号 > 1 才换号，否则原地重试。

function shouldSwitchAccount(poolList) {
  return poolList.filter((a) => a.enabled && !a.coolingDown && !a.exhausted).length > 1;
}

check('单账号：不换号（避免把自己打进 30 分钟冷却）', () => {
  assert.equal(shouldSwitchAccount([{ enabled: true }]), false);
});

check('两个健康账号：换号', () => {
  assert.equal(shouldSwitchAccount([{ enabled: true }, { enabled: true }]), true);
});

check('一个健康 + 一个冷却中：不换号（换了也没用）', () => {
  assert.equal(
    shouldSwitchAccount([{ enabled: true }, { enabled: true, coolingDown: true }]),
    false,
  );
});

check('一个健康 + 一个已耗尽：不换号', () => {
  assert.equal(
    shouldSwitchAccount([{ enabled: true }, { enabled: true, exhausted: true }]),
    false,
  );
});

check('一个健康 + 一个被停用：不换号', () => {
  assert.equal(
    shouldSwitchAccount([{ enabled: true }, { enabled: false }]),
    false,
  );
});

check('三个都健康：换号', () => {
  assert.equal(
    shouldSwitchAccount([{ enabled: true }, { enabled: true }, { enabled: true }]),
    true,
  );
});

const failed = results.filter((ok) => !ok).length;
console.log(`\n结果: ${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
