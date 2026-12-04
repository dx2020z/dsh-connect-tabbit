// 隔离登录窗口的工具函数检查
//
//   node scripts/selftest-login-window.mjs
//
// 不启动浏览器、不联网。测的是那些容易出错、又很难在真实流程里复现的部分：
// profile 路径生成、cookie 过滤、缓存清单、锁文件清理。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tabbit-login-window-'));
process.env.DSH_HOME = TMP;

const {
  findTabbitBinary,
  profilesRoot,
  profileDirFor,
  cleanProfileCache,
  clearSingletonLocks,
  cookieHeaderFrom,
} = await import('../lib/login-window.js');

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

// ---------------------------------------------------------------- 路径

check('profilesRoot 落在 DSH_HOME 下', () => {
  assert.equal(profilesRoot(), path.join(TMP, 'tabbit-profiles'));
});

check('profileDirFor 生成稳定且安全的目录名', () => {
  const a = profileDirFor('acc-123');
  const b = profileDirFor('acc-123');
  assert.equal(a, b, '同一 key 应得到同一目录（否则无法复用登录态）');
  assert.ok(a.startsWith(profilesRoot()));
});

check('profileDirFor 清理路径穿越与非法字符', () => {
  const evil = profileDirFor('../../etc/passwd');
  assert.ok(!evil.includes('..'), `路径穿越未被清理：${evil}`);
  assert.ok(evil.startsWith(profilesRoot()));
  assert.ok(!evil.includes('passwd') || evil.includes('etcpasswd'), '保留了非法分隔符');
});

check('profileDirFor 不产生双重 acc- 前缀（曾导致"登录过却是空 profile"）', () => {
  const a = profileDirFor('mx8sukla');
  const b = profileDirFor('acc-mx8sukla');
  assert.equal(a, b, '带不带 acc- 应落到同一个目录');
  assert.ok(!path.basename(a).startsWith('acc-acc-'), `出现双重前缀：${path.basename(a)}`);
  // 极端情况：调用方已经套了两层，也应归一化
  const c = profileDirFor('acc-acc-mx8sukla');
  assert.ok(!path.basename(c).startsWith('acc-acc-acc-'));
});

check('profileDirFor 对空值有兜底', () => {
  const d = profileDirFor('');
  assert.ok(d.startsWith(profilesRoot()));
  assert.ok(d.length > profilesRoot().length);
});

// ---------------------------------------------------------------- cookie 过滤

check('只保留目标域名的 cookie，拼成 Cookie 头', () => {
  const cookies = [
    { domain: '.tabbit.ai', name: 'token', value: 'AAA' },
    { domain: '.tabbit.ai', name: 'user_id', value: 'u1' },
    { domain: '.google.com', name: 'SID', value: 'g1' },
  ];
  const r = cookieHeaderFrom(cookies, { host: 'web.tabbit.ai' });
  assert.equal(r.cookie, 'token=AAA; user_id=u1');
  assert.equal(r.userId, 'u1');
  assert.ok(!r.cookie.includes('SID'), '混入了别的域名的 cookie');
});

check('没有 token 时返回 null（未登录）', () => {
  const r = cookieHeaderFrom([{ domain: '.tabbit.ai', name: 'user_id', value: 'u1' }], {
    host: 'web.tabbit.ai',
  });
  assert.equal(r, null);
});

check('域名匹配不误伤（tabbit.ai 不该匹配 nottabbit.ai）', () => {
  const cookies = [
    { domain: '.tabbit.ai', name: 'token', value: 'AAA' },
    { domain: '.nottabbit.ai', name: 'evil', value: 'X' },
  ];
  const r = cookieHeaderFrom(cookies, { host: 'web.tabbit.ai' });
  assert.ok(!r.cookie.includes('evil'), '把相似域名当成了同一域');
});

check('国内版域名单独过滤（两版账号不通用）', () => {
  const cookies = [
    { domain: '.tabbit.ai', name: 'token', value: 'INTL' },
    { domain: '.tabbit.com', name: 'token', value: 'CN' },
  ];
  const intl = cookieHeaderFrom(cookies, { host: 'web.tabbit.ai' });
  const cn = cookieHeaderFrom(cookies, { host: 'web.tabbit.com' });
  assert.equal(intl.cookie, 'token=INTL');
  assert.equal(cn.cookie, 'token=CN');
});

// ---------------------------------------------------------------- 清理

check('清缓存：只删缓存目录，保留登录态', () => {
  const dir = path.join(TMP, 'prof');
  const def = path.join(dir, 'Default');
  for (const sub of ['Cache', 'Code Cache', 'GPUCache', 'Network', 'Local Storage', 'IndexedDB']) {
    fs.mkdirSync(path.join(def, sub), { recursive: true });
    fs.writeFileSync(path.join(def, sub, 'f.txt'), 'x');
  }
  const removed = cleanProfileCache(dir);
  assert.ok(removed.includes('Cache'));
  assert.ok(removed.includes('Service Worker') === false, '不存在的目录不该报为已删');
  assert.ok(!fs.existsSync(path.join(def, 'Cache')), 'Cache 没被删');
  assert.ok(fs.existsSync(path.join(def, 'Network')), 'Network 被误删了（登录态在里面）');
  assert.ok(fs.existsSync(path.join(def, 'Local Storage')), 'Local Storage 被误删了（SSO 状态）');
  assert.ok(fs.existsSync(path.join(def, 'IndexedDB')), 'IndexedDB 被误删了');
});

check('清缓存对不存在的目录不抛错', () => {
  assert.deepEqual(cleanProfileCache(path.join(TMP, 'nope')), []);
});

check('清单实例锁：只删三个锁文件', () => {
  const dir = path.join(TMP, 'locks');
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ['SingletonLock', 'SingletonCookie', 'SingletonSocket', 'KeepMe']) {
    fs.writeFileSync(path.join(dir, f), 'x');
  }
  const removed = clearSingletonLocks(dir);
  assert.equal(removed.length, 3);
  assert.ok(!fs.existsSync(path.join(dir, 'SingletonLock')));
  assert.ok(fs.existsSync(path.join(dir, 'KeepMe')), '误删了非锁文件');
});

// ---------------------------------------------------------------- 可执行文件

check('找不到 Tabbit 时返回 null 而不是抛错', () => {
  const r = findTabbitBinary({ localAppData: path.join(TMP, 'no-such-dir') });
  assert.equal(r, null);
});

fs.rmSync(TMP, { recursive: true, force: true });

const failed = results.filter((ok) => !ok).length;
console.log(`\n结果: ${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
