// 凭证验证的判定逻辑检查
//
//   node scripts/selftest-credential-check.mjs
//
// 不联网。测的是"这个响应该怎么判"——判错会导致两种严重后果：
//   把有效判成无效 → 用户白折腾去重新登录
//   把无效判成有效 → 用户以为能用，发消息才发现票死了
import assert from 'node:assert/strict';
import {
  classifyProbe,
  verificationStamp,
  readVerification,
  isVerificationStale,
  VERIFICATION_TTL_MS,
} from '../lib/credential-check.js';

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

// ---------------------------------------------------------------- 判定

check('200 + room_id → 有效', () => {
  const r = classifyProbe({ status: 200, data: { room_id: 'abc' } });
  assert.equal(r.ok, true);
  assert.equal(r.code, 'VALID');
});

check('401 + LOGIN_INVALIDATED → 吊销，且说明原因', () => {
  const r = classifyProbe({ status: 401, text: '{"message": "LOGIN_INVALIDATED"}' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'LOGIN_INVALIDATED');
  assert.match(r.message, /吊销/);
  assert.match(r.message, /退出登录/);
});

check('401 但不是 LOGIN_INVALIDATED → 拒绝，与吊销区分开', () => {
  const r = classifyProbe({ status: 401, text: '{"message": "请先登录"}' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'REJECTED');
});

check('403 也判为拒绝', () => {
  assert.equal(classifyProbe({ status: 403, text: 'forbidden' }).code, 'REJECTED');
});

check('429 不判死（限流不代表凭证有问题）', () => {
  const r = classifyProbe({ status: 429, text: '操作过于频繁' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'RATE_LIMITED');
  assert.match(r.message, /不代表凭证无效/);
});

check('网络异常不判死', () => {
  const r = classifyProbe({ status: undefined });
  assert.equal(r.code, 'NETWORK');
});

check('200 但没有 room_id 不判为有效（防半截响应）', () => {
  assert.equal(classifyProbe({ status: 200, data: {} }).ok, false);
});

check('未知状态码带出原文，便于排查', () => {
  const r = classifyProbe({ status: 500, text: 'boom' });
  assert.equal(r.code, 'UNKNOWN');
  assert.match(r.message, /boom/);
});

// ---------------------------------------------------------------- 记录

check('验证结果能写成账号上的字段', () => {
  const stamp = verificationStamp({ ok: true, code: 'VALID', message: '登录态有效' }, 1_700_000_000_000);
  assert.equal(stamp.lastCheckOk, true);
  assert.equal(stamp.lastCheckCode, 'VALID');
  assert.ok(stamp.lastCheckedAt.startsWith('2023-'));
});

check('没验证过的账号：known=false', () => {
  const v = readVerification({});
  assert.equal(v.known, false);
  assert.equal(v.ok, null);
  assert.match(v.message, /尚未验证/);
});

check('验证过的账号能读回状态', () => {
  const v = readVerification({
    lastCheckedAt: '2026-12-04T08:00:00.000Z',
    lastCheckOk: false,
    lastCheckCode: 'LOGIN_INVALIDATED',
    lastCheckMessage: '已被吊销',
  });
  assert.equal(v.known, true);
  assert.equal(v.ok, false);
  assert.equal(v.code, 'LOGIN_INVALIDATED');
});

// ---------------------------------------------------------------- 过期

check('超过 TTL 的"有效"不再可信（避免展示过时结论）', () => {
  const now = Date.parse('2026-12-04T20:00:00.000Z');
  const stale = {
    lastCheckedAt: new Date(now - VERIFICATION_TTL_MS - 1000).toISOString(),
    lastCheckOk: true,
  };
  assert.equal(isVerificationStale(stale, now), true);

  const fresh = {
    lastCheckedAt: new Date(now - 1000).toISOString(),
    lastCheckOk: true,
  };
  assert.equal(isVerificationStale(fresh, now), false);
});

check('没验证过的一律算过期', () => {
  assert.equal(isVerificationStale({}), true);
});

check('时间戳损坏算过期（不让坏数据冒充有效）', () => {
  assert.equal(isVerificationStale({ lastCheckedAt: '不是时间' }), true);
});

const failed = results.filter((ok) => !ok).length;
console.log(`\n结果: ${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
