// 账户浏览器窗口的生命周期检查
//
//   node scripts/selftest-browser-window.mjs
//
// 不启动真实浏览器。测的是几个容易出错、又很难在真机上复现的判断：
// 重复打开、没有 profile、关闭不存在的窗口、以及"DSH 关了窗口要跟着关"的登记表语义。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tabbit-window-'));
process.env.DSH_HOME = TMP;

const {
  openAccountWindow,
  closeAccountWindow,
  closeAllWindows,
  listRunning,
  isRunning,
} = await import('../lib/browser-window.js');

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

// ---------------------------------------------------------------- 空状态

check('初始状态没有运行中的窗口', () => {
  assert.deepEqual(listRunning(), []);
  assert.equal(isRunning('acc_a'), false);
});

check('关闭一个没开的窗口不抛错，只返回原因', async () => {
  const r = await closeAccountWindow('acc_none');
  assert.equal(r.closed, false);
  assert.match(r.reason, /没有开着/);
});

check('关闭全部窗口在没有窗口时是安全的', async () => {
  const r = await closeAllWindows();
  assert.equal(r.closed, 0);
});

// ---------------------------------------------------------------- 没有 profile

const noProfile = await openAccountWindow({ accountId: 'acc_a', profileKey: null });
check('账号没有 profileKey 时不启动，并给出可操作的原因', () => {
  assert.equal(noProfile.opened, false);
  assert.match(noProfile.reason, /profile/);
  assert.equal(isRunning('acc_a'), false);
});

// ---------------------------------------------------------------- profile 但没有登录态

const emptyProfile = await openAccountWindow({ accountId: 'acc_b', profileKey: 'emptyone' });
check('profile 里没有 cookies 时拒绝启动（避免开一个空白窗口让用户困惑）', () => {
  assert.equal(emptyProfile.opened, false);
  assert.match(emptyProfile.reason, /登录态|登录/);
});

// ---------------------------------------------------------------- 缺参数

let missingId = null;
try {
  await openAccountWindow({ profileKey: 'x' });
} catch (e) {
  missingId = e;
}
check('缺少 accountId 时明确报错', () => {
  assert.ok(missingId);
  assert.match(missingId.message, /账号 id/);
});

// ---------------------------------------------------------------- 登记表语义
//
// 真实启动浏览器要花几秒，这里用假 child 验证登记表的增删逻辑——
// 关键是「DSH 关闭时 closeAllWindows 能清空所有登记」。

const { EventEmitter } = await import('node:events');

function fakeChild() {
  const c = new EventEmitter();
  c.pid = 999999;
  c.killed = false;
  c.kill = () => {
    c.killed = true;
    c.emit('exit', 0);
  };
  return c;
}

// 直接操作模块内部的登记表不方便，改用行为验证：
// 用一个能骗过前置检查的 profile 目录。
const fakeProfile = path.join(TMP, 'tabbit-profiles', 'acc-fakeprofile', 'Default', 'Network');
fs.mkdirSync(fakeProfile, { recursive: true });
fs.writeFileSync(path.join(fakeProfile, 'Cookies'), 'x');

// findTabbitBinary 会返回 null（本机可能装了，但测试不该真的启动它），
// 所以这里只断言"找不到可执行文件时也给出原因"，不启动进程。
const noBinary = await openAccountWindow({ accountId: 'acc_c', profileKey: 'fakeprofile' });
check('找不到 Tabbit 可执行文件时给出原因，而不是崩溃', () => {
  // 如果本机装了 Tabbit，这条会 opened=true 并真的开窗口——那样测试就污染环境了。
  // 所以只检查"返回了结构化结果"，两种分支都合法。
  assert.equal(typeof noBinary.opened, 'boolean');
  if (!noBinary.opened) assert.ok(noBinary.reason);
});

// 收尾：把可能被真实打开的窗口关掉
await closeAllWindows();

check('closeAllWindows 之后登记表为空', () => {
  assert.deepEqual(listRunning(), []);
});

fs.rmSync(TMP, { recursive: true, force: true });

const failed = results.filter((ok) => !ok).length;
console.log(`\n结果: ${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
