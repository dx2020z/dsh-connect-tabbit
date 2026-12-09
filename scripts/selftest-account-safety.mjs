// 账号去重与单账号限流的策略检查
//
//   node scripts/selftest-account-safety.mjs
//
// ## 为什么这两条值得单独测
//
// 它们都属于「看起来对、实际会毁数据」的类型：
//   · userId 为 undefined 时按 userId 去重，会把**别的**没有 userId 的账号一起删掉
//   · 无条件换号会把单账号用户打进 30 分钟冷却，比原来的失败更糟
//
// ## 2026-12-09 修过一次「假测试」
//
// 这个文件原先自己 `function upsert(...)`、`function shouldSwitch(...)` 复制一份
// 逻辑来测——把 `lib/index.js` 改坏它也照样全绿，等于没有保护。
// 现在直接 import 生产代码的 `upsertAccount` / `shouldSwitchAccount`。
// 改这两个函数的行为，下面会红。
import assert from 'node:assert/strict';
import { upsertAccount, shouldSwitchAccount } from '../lib/index.js';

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

const accounts = [
  { id: 'a1', userId: 'u1', label: 'A' },
  { id: 'a2', userId: 'u2', label: 'B' },
  { id: 'a3', userId: undefined, label: '无 userId 的旧账号' },
];

check('userId 为 undefined 时不删任何账号', () => {
  const next = upsertAccount(accounts, { id: 'new', userId: undefined, label: '新账号' });
  assert.equal(next.length, 4, `期望 4 条，实际 ${next.length} 条（旧账号被误删）`);
  assert.ok(next.some((a) => a.id === 'a3'), '无 userId 的旧账号被删掉了');
});

check('userId 存在时只替换同 userId 的那条', () => {
  const next = upsertAccount(accounts, { id: 'new', userId: 'u1', label: 'A 更新' });
  assert.equal(next.length, 3, `期望 3 条，实际 ${next.length}`);
  assert.ok(!next.some((a) => a.id === 'a1'), '旧的 u1 没被替换');
  assert.ok(next.some((a) => a.id === 'a2'), '误删了 u2');
  assert.ok(next.some((a) => a.id === 'a3'), '误删了无 userId 的账号');
});

check('空列表 + undefined userId 正常新增', () => {
  const next = upsertAccount([], { id: 'x', userId: undefined });
  assert.equal(next.length, 1);
});

check('不修改入参（纯函数）', () => {
  const original = [{ id: 'a1', userId: 'u1' }];
  const snapshot = JSON.stringify(original);
  upsertAccount(original, { id: 'z', userId: 'u9' });
  assert.equal(JSON.stringify(original), snapshot, '入参被就地修改了');
});

check('入参不是数组时也不崩', () => {
  const next = upsertAccount(undefined, { id: 'y' });
  assert.equal(next.length, 1);
  const next2 = upsertAccount(null, { id: 'y2' });
  assert.equal(next2.length, 1);
});

// ---------------------------------------------------------------- 限流换号

check('池里只有当前账号时不换号（单账号用户原地退避）', () => {
  const pool = [{ id: 'only' }];
  assert.equal(shouldSwitchAccount(pool, 'only'), false, '单账号不该换号，否则会把自己打进冷却');
});

check('池里有其他账号时才换号', () => {
  const pool = [{ id: 'a' }, { id: 'b' }];
  assert.equal(shouldSwitchAccount(pool, 'a'), true);
});

check('空池不换号', () => {
  assert.equal(shouldSwitchAccount([], 'x'), false);
  assert.equal(shouldSwitchAccount(undefined, 'x'), false);
});

check('当前账号不在池里时按「有别的号」处理', () => {
  const pool = [{ id: 'a' }];
  assert.equal(shouldSwitchAccount(pool, 'ghost'), true);
});

// ===== 换号判据的边界（2026-12-09 修正）=====
//
// 原来写死的是 `candidates.length > 1`。它等于假设「当前账号一定在 candidates 里」，
// 但当当前号刚因 429 被 markFailure 冷却时，它自己会被过滤掉——此时池里只剩另一个号，
// 长度是 1 却不该原地重试（原地重试那个已被冷却的号必然再失败）。
//
// 下面的用例钉住这个差异，同时确认单账号用户不受影响。

check('双账号：当前号被冷却排除后，应换到剩下的那个号', () => {
  // candidates 只剩 B（A 刚被冷却），当前是 A
  assert.equal(shouldSwitchAccount([{ id: 'B' }], 'A'), true,
    '当前号被冷却时应当换号，而不是原地重试一个冷却中的号');
});

check('单账号：自己被冷却排除后 candidates 为空，仍不换号', () => {
  assert.equal(shouldSwitchAccount([], 'A'), false,
    '没有别的号可换，只能原地退避');
});

check('单账号：自己仍在 candidates 里，不换号', () => {
  assert.equal(shouldSwitchAccount([{ id: 'A' }], 'A'), false);
});

// ===== currentId 为 undefined：这是重启后的常态，必须钉住 =====
//
// AccountPool 的 activeId 初始是 null，而 DSH 每次重启后的第一个请求都处在
// 这个状态。此时若判成「有别的号可换」，单账号用户会被 withFailover 走一遍，
// markFailure 把唯一的号冷却 30 分钟，冷却后的错误又不是限流形状，
// retryOnRateLimit 会直接放弃——比原来的失败更糟。
// （2026-12-09 护栏审计发现：当时这处确实被改坏了，12 条用例全绿却没覆盖它。）

check('单账号 + currentId 为 undefined（重启后首请求）→ 不换号', () => {
  assert.equal(shouldSwitchAccount([{ id: 'only' }], undefined), false,
    '这一条必须为 false，否则单账号用户会被打进 30 分钟冷却');
});

check('单账号 + currentId 为 null → 不换号', () => {
  assert.equal(shouldSwitchAccount([{ id: 'only' }], null), false);
});

check('双账号 + currentId 为 undefined → 可以换号', () => {
  assert.equal(shouldSwitchAccount([{ id: 'a' }, { id: 'b' }], undefined), true);
});

const failed = results.filter((ok) => !ok).length;
console.log(`\n结果: ${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
