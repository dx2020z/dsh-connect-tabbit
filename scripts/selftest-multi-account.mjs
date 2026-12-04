// 多账号凭证独立性检查
//
//   node scripts/selftest-multi-account.mjs
//
// 回答一个很具体的质疑：
//   "我在浏览器只登录了一个账号，插件里存了好几个，
//    切号时凭什么能用其他账号的凭证？"
//
// 这个测试证明：每个账号的 session 用的是**自己那份 cookie**，
// 与浏览器当前登录谁、与其它账号都无关。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tabbit-multi-'));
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

// 三个"不同账号"，cookie 各不相同
const accounts = [
  { id: 'acc_a', label: '主账号', cookie: 'token=AAA111; user_id=u1', userId: 'u1', enabled: true },
  { id: 'acc_b', label: '备用1', cookie: 'token=BBB222; user_id=u2', userId: 'u2', enabled: true },
  { id: 'acc_c', label: '备用2', cookie: 'token=CCC333; user_id=u3', userId: 'u3', enabled: true },
];

const pool = new AccountPool(accounts, { strategy: 'sticky', host: 'web.tabbit.ai' });

// ---------------------------------------------------------------- 核心：凭证独立

check('每个账号的 session 携带自己的 cookie，互不干扰', () => {
  const a = pool.sessionOf({ id: 'acc_a', cookie: 'token=AAA111; user_id=u1' });
  const b = pool.sessionOf({ id: 'acc_b', cookie: 'token=BBB222; user_id=u2' });
  const c = pool.sessionOf({ id: 'acc_c', cookie: 'token=CCC333; user_id=u3' });

  assert.equal(a.cookie, 'token=AAA111; user_id=u1');
  assert.equal(b.cookie, 'token=BBB222; user_id=u2');
  assert.equal(c.cookie, 'token=CCC333; user_id=u3');
  assert.notEqual(a, b, '两个账号共用了同一个 session 对象');
});

check('session 按账号 id 缓存，同一账号多次取到同一个实例', () => {
  const first = pool.sessionOf({ id: 'acc_a', cookie: 'token=AAA111; user_id=u1' });
  const again = pool.sessionOf({ id: 'acc_a', cookie: 'token=AAA111; user_id=u1' });
  assert.equal(first, again, '没有复用 session，每次都在新建');
});

check('从 cookie 解析出的 userId 也是各自独立的', () => {
  const a = pool.sessionOf({ id: 'acc_a', cookie: 'token=AAA111; user_id=u1' });
  const b = pool.sessionOf({ id: 'acc_b', cookie: 'token=BBB222; user_id=u2' });
  assert.equal(a.userId, 'u1');
  assert.equal(b.userId, 'u2');
});

// ---------------------------------------------------------------- 换号时用的是谁的凭证

check('切换账号后，取到的是新账号的 session 和 cookie', async () => {
  pool.markActive('acc_a');
  const before = pool.sessionOf(pool.accounts.find((x) => x.id === 'acc_a'));
  assert.equal(before.cookie, 'token=AAA111; user_id=u1');

  pool.markActive('acc_b');
  const after = pool.sessionOf(pool.accounts.find((x) => x.id === 'acc_b'));
  assert.equal(after.cookie, 'token=BBB222; user_id=u2');
  assert.notEqual(before.cookie, after.cookie, '换号后 cookie 没变');
});

check('withFailover 换号时，传给回调的是那个账号自己的 session', async () => {
  const seen = [];
  let first = true;
  const p = new AccountPool(accounts, { strategy: 'sticky', host: 'web.tabbit.ai' });
  p.markActive('acc_a');

  await p.withFailover(
    (session, account) => {
      seen.push({ id: account.id, cookie: session.cookie });
      if (first) {
        first = false;
        const err = new Error('操作过于频繁');
        err.status = 429;
        throw err;
      }
      return { ok: true };
    },
    { healthCheck: false },
  );

  assert.equal(seen.length, 2, `只试了 ${seen.length} 个账号`);
  assert.notEqual(seen[0].id, seen[1].id, '两次是同一个账号');
  // 关键：第二次拿到的 cookie 必须是第二个账号自己的
  const second = accounts.find((x) => x.id === seen[1].id);
  assert.equal(seen[1].cookie, second.cookie, '换号后用的还是第一个账号的 cookie');
});

// ---------------------------------------------------------------- 一个号失效不影响其他

check('一个账号登录失效后，其他账号仍可用', async () => {
  const p = new AccountPool(accounts, { strategy: 'sticky', host: 'web.tabbit.ai' });
  p.markActive('acc_a');
  const tried = [];

  const { account } = await p.withFailover(
    (session, acc) => {
      tried.push(acc.id);
      if (acc.id === 'acc_a') {
        const err = new Error('Tabbit 登录态已失效（LOGIN_INVALIDATED）');
        err.status = 401;
        throw err;
      }
      return { text: 'ok', usedCookie: session.cookie };
    },
    { healthCheck: false },
  );

  assert.equal(tried[0], 'acc_a', '没有先试主账号');
  assert.notEqual(account.id, 'acc_a', '仍然用了失效的主账号');
  assert.notEqual(account.cookie, 'token=AAA111; user_id=u1', '用的是失效账号的 cookie');
});

check('失效账号被标记后，不会拖累健康账号', () => {
  const p = new AccountPool(accounts, { strategy: 'sticky', host: 'web.tabbit.ai' });
  p.markFailure('acc_a', Object.assign(new Error('登录失效'), { status: 401 }));
  const states = p.list();
  const a = states.find((s) => s.id === 'acc_a');
  const b = states.find((s) => s.id === 'acc_b');
  assert.ok(a.coolingDown, '失效账号没有进入冷却');
  assert.equal(b.coolingDown, false, '健康账号被误伤');
});

// ---------------------------------------------------------------- 额度是按账号的

check('额度查询按账号逐个进行（每个账号一条独立记录）', async () => {
  const p = new AccountPool(accounts, { strategy: 'sticky', host: 'web.tabbit.ai' });
  // 打桩：让每个账号返回不同的额度，模拟"每个账号额度不一样"
  const fakeQuota = { acc_a: 95, acc_b: 12, acc_c: 40 };
  for (const acc of p.accounts) {
    const session = p.sessionOf(acc);
    session.quota = async () => ({ usagePercent: fakeQuota[acc.id], memberLevel: 'pro' });
  }

  const quotas = await p.quotas();
  assert.equal(quotas.length, 3);
  const byId = Object.fromEntries(quotas.map((q) => [q.id, q.quota?.usagePercent]));
  assert.equal(byId.acc_a, 95);
  assert.equal(byId.acc_b, 12);
  assert.equal(byId.acc_c, 40);
});

fs.rmSync(TMP, { recursive: true, force: true });

const failed = results.filter((ok) => !ok).length;
console.log(`\n结果: ${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
