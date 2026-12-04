// 登录态自动恢复的判定逻辑检查
//
//   node scripts/selftest-auth-recovery.mjs
//
// 这里测的全是"该不该做"的判断，不碰网络、不碰浏览器。
// 真实恢复能不能成取决于 Tabbit 有没有开调试端口 / 有没有完全退出，
// 那部分只能真机验证，测不了。
import assert from 'node:assert/strict';
import {
  shouldAttemptRecovery,
  isAuthFailure,
  matchAccountForImport,
  applyImportedCookie,
  RECOVER_COOLDOWN_MS,
} from '../lib/auth-recovery.js';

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

// ---------------------------------------------------------------- 冷却

check('从未尝试过时允许恢复', () => {
  assert.equal(shouldAttemptRecovery({ now: 1000, lastAttemptAt: 0 }), true);
});

check('刚尝试过时不允许（避免每轮请求都去读磁盘）', () => {
  const now = 1_000_000;
  assert.equal(shouldAttemptRecovery({ now, lastAttemptAt: now - 1000 }), false);
});

check('超过冷却时间后允许再次尝试', () => {
  const now = 10_000_000;
  assert.equal(
    shouldAttemptRecovery({ now, lastAttemptAt: now - RECOVER_COOLDOWN_MS }),
    true,
  );
});

check('非法时间戳一律拒绝（防止 NaN 穿透）', () => {
  assert.equal(shouldAttemptRecovery({ now: NaN, lastAttemptAt: 0 }), false);
  assert.equal(shouldAttemptRecovery({ now: 1000, lastAttemptAt: NaN }), true);
});

// ---------------------------------------------------------------- 错误识别

check('401/403 被识别为认证失败', () => {
  assert.equal(isAuthFailure({ status: 401 }), true);
  assert.equal(isAuthFailure({ status: 403 }), true);
});

check('LOGIN_INVALIDATED 的 code 与文案都能识别', () => {
  assert.equal(isAuthFailure({ code: 'LOGIN_INVALIDATED' }), true);
  assert.equal(isAuthFailure({ message: 'Tabbit 登录态已失效（LOGIN_INVALIDATED）' }), true);
});

check('限流/参数错误不算认证失败（不该触发恢复）', () => {
  assert.equal(isAuthFailure({ status: 429, message: '操作过于频繁' }), false);
  assert.equal(isAuthFailure({ status: 400, message: '请求体过大' }), false);
  assert.equal(isAuthFailure(null), false);
});

// ---------------------------------------------------------------- 账号匹配

const accounts = [
  { id: 'acc_a', userId: 'u1', cookie: 'token=old1', label: 'A' },
  { id: 'acc_b', userId: 'u2', cookie: 'token=old2', label: 'B' },
];

check('userId 一致且 cookie 变新 → 应用', () => {
  const r = matchAccountForImport(accounts, { userId: 'u1', cookie: 'token=new1' });
  assert.equal(r.action, 'apply');
  assert.equal(r.account.id, 'acc_a');
});

check('cookie 与已存完全相同 → 跳过（说明浏览器里那份也失效了）', () => {
  const r = matchAccountForImport(accounts, { userId: 'u1', cookie: 'token=old1' });
  assert.equal(r.action, 'skip');
  assert.match(r.reason, /本身也已失效/);
});

check('浏览器里换成了另一个账号 → 跳过，不自动切号', () => {
  const r = matchAccountForImport(accounts, { userId: 'u3', cookie: 'token=other' });
  assert.equal(r.action, 'skip');
  assert.match(r.reason, /另一个账号/);
});

check('拿不到 userId → 跳过（无法确认身份）', () => {
  const r = matchAccountForImport(accounts, { cookie: 'token=x' });
  assert.equal(r.action, 'skip');
  assert.match(r.reason, /user_id/);
});

check('没有账号或没有 cookie → 跳过，不抛错', () => {
  assert.equal(matchAccountForImport([], { userId: 'u1', cookie: 't' }).action, 'skip');
  assert.equal(matchAccountForImport(accounts, null).action, 'skip');
  assert.equal(matchAccountForImport(accounts, { userId: 'u1' }).action, 'skip');
});

// ---------------------------------------------------------------- 写回

check('写回只改 cookie 与过期时间，其余字段不动', () => {
  const account = { id: 'acc_a', userId: 'u1', cookie: 'token=old', label: '主账号', enabled: true };
  const changed = applyImportedCookie(account, { cookie: 'token=new', expiresAt: '2026-12-31' });
  assert.equal(changed, true);
  assert.equal(account.cookie, 'token=new');
  assert.equal(account.expiresAt, '2026-12-31');
  assert.equal(account.label, '主账号', 'label 被改动了');
  assert.equal(account.enabled, true, 'enabled 被改动了');
  assert.equal(account.userId, 'u1', 'userId 被改动了');
});

check('cookie 没变化时返回 false（调用方据此跳过写盘）', () => {
  const account = { cookie: 'token=same' };
  assert.equal(applyImportedCookie(account, { cookie: 'token=same' }), false);
});

const failed = results.filter((ok) => !ok).length;
console.log(`\n结果: ${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
