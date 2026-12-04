// 限流换号策略检查
//
//   node scripts/selftest-failover.mjs
//
// 背景：早先的实现是"被限流就在同一个账号上原地退避重试"，理由是
// "限流是账号维度、换号会打乱节奏"。这个推理方向反了 —— 正因为限流是
// 账号维度的，另一个账号此刻通常完全没被限流，换号能立刻成功，
// 原地重试却要等同一个号的窗口恢复。
//
// 现在顺序是：先逐个试池里的号，全都不行才退回退避重试。
// 这个测试钉住第一半：429/401 必须换号，非限流错误不许换号。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tabbit-failover-'));
process.env.DSH_HOME = TMP;

const { AccountPool } = await import('../lib/account-pool.js');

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

const accounts = [
  { id: 'acc_a', label: 'A', cookie: 'token=a; user_id=1', enabled: true },
  { id: 'acc_b', label: 'B', cookie: 'token=b; user_id=2', enabled: true },
];

async function runWith(firstError, { strategy = 'sticky' } = {}) {
  const pool = new AccountPool(accounts, { strategy, host: 'web.tabbit.ai' });
  const tried = [];
  let outcome = null;
  let thrown = null;
  try {
    outcome = await pool.withFailover(
      (session, account) => {
        tried.push(account.id);
        if (tried.length === 1) throw firstError;
        return { text: 'ok', account: account.id };
      },
      { healthCheck: false },
    );
  } catch (error) {
    thrown = error;
  }
  return { tried, outcome, thrown };
}

const rateLimited = () => {
  const error = new Error('操作过于频繁，请稍后重试');
  error.status = 429;
  return error;
};

// ---------------------------------------------------------------- 换号

{
  const { tried, outcome } = await runWith(rateLimited());
  check('429 时换到下一个账号，而不是原地重试', () => {
    assert.equal(tried.length, 2, `只尝试了 ${tried.length} 个账号`);
    assert.notEqual(tried[0], tried[1], '两次都打在同一个账号上');
    assert.equal(outcome?.result?.text, 'ok');
  });
  check('换号成功后返回的是第二个账号', () => {
    assert.equal(outcome?.account?.id, tried[1]);
  });
}

{
  const authError = () => {
    const error = new Error('Tabbit 登录态已失效（LOGIN_INVALIDATED）');
    error.status = 401;
    return error;
  };
  const { tried, outcome } = await runWith(authError());
  check('401 登录失效也换号（多账号时另一个号可能还有效）', () => {
    assert.equal(tried.length, 2);
    assert.equal(outcome?.result?.text, 'ok');
  });
}

// ---------------------------------------------------------------- 不该换号

{
  const badRequest = () => {
    const error = new Error('请求体过大');
    error.status = 400;
    return error;
  };
  const { tried, thrown } = await runWith(badRequest());
  check('非限流/非认证错误不换号（换号也没用，直接抛出）', () => {
    assert.equal(tried.length, 1, `换了 ${tried.length} 个号，不该换`);
    assert.ok(thrown, '本应抛出错误');
    assert.match(thrown.message, /请求体过大/);
  });
}

// ---------------------------------------------------------------- 全都不行

{
  const pool = new AccountPool(accounts, { strategy: 'sticky', host: 'web.tabbit.ai' });
  let thrown = null;
  const tried = [];
  try {
    await pool.withFailover(
      (_session, account) => {
        tried.push(account.id);
        throw rateLimited();
      },
      { healthCheck: false },
    );
  } catch (error) {
    thrown = error;
  }
  check('所有账号都被限流时抛出错误（交给上层退避重试）', () => {
    assert.ok(thrown, '本应抛出');
    assert.match(thrown.message, /过于频繁|429/);
    assert.ok(tried.length >= 1);
  });
}

// ---------------------------------------------------------------- 单账号

{
  const pool = new AccountPool([accounts[0]], { strategy: 'sticky', host: 'web.tabbit.ai' });
  let thrown = null;
  try {
    await pool.withFailover(
      () => {
        throw rateLimited();
      },
      { healthCheck: false },
    );
  } catch (error) {
    thrown = error;
  }
  check('只有一个账号时行为和以前一致：抛出让上层退避', () => {
    assert.ok(thrown);
  });
}

fs.rmSync(TMP, { recursive: true, force: true });

const failed = results.filter((ok) => !ok).length;
console.log(`\n结果: ${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
