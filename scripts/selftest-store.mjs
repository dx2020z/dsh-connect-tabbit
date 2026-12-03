// 存储往返检查
//
//   node scripts/selftest-store.mjs
//
// 为什么专门测这个：曾经 saveStore() 只持久化 `accounts` 一个字段，
// 而设置页后来新增的四个字段（模型开关、上下文开关、自定义指令、接口域名）
// 全都没被写盘——进程内看着正常，一重启全部悄悄归零。
// 其中"上下文开关"丢失意味着记忆重新开始外发，属于隐私回归。
//
// 这类 bug 的特点是：没有任何报错，界面上也不会红，只有重启之后才看得出来。
// 所以必须有一条自动测试把它钉住。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tabbit-store-selftest-'));
process.env.DSH_HOME = TMP;

const { loadStore, saveStore, storePath } = await import('../lib/store.js');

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

// ---------------------------------------------------------------- 全字段往返

const sample = {
  accounts: [
    {
      id: 'acc_a',
      label: '主账号',
      cookie: 'token=' + 'x'.repeat(1200) + '; user_id=42',
      userId: '42',
      enabled: true,
    },
  ],
  hiddenModels: ['Gemini-4-Neon', 'Kimi-K3'],
  contextItems: { memory: false, system: true, history: false, files: true },
  customSystemPrompt: '你是一个只讲结论的助手。',
  apiHost: 'web.tabbit.com',
};

saveStore(sample);
const back = loadStore();

check('账号往返一致（含 cookie 全文）', () => {
  assert.equal(back.accounts.length, 1);
  assert.equal(back.accounts[0].cookie, sample.accounts[0].cookie);
  assert.equal(back.accounts[0].userId, '42');
});

check('模型显示开关被持久化', () => {
  assert.deepEqual(back.hiddenModels, sample.hiddenModels);
});

check('上下文注入开关被持久化（隐私相关）', () => {
  assert.deepEqual(back.contextItems, sample.contextItems);
  assert.equal(back.contextItems.memory, false, '记忆开关没存下来 = 重启后记忆会重新外发');
});

check('自定义指令被持久化', () => {
  assert.equal(back.customSystemPrompt, sample.customSystemPrompt);
});

check('接口域名被持久化', () => {
  assert.equal(back.apiHost, 'web.tabbit.com');
});

// ---------------------------------------------------------------- 加密

check('磁盘上不是明文', () => {
  const raw = fs.readFileSync(storePath(), 'utf8');
  assert.ok(!raw.includes('token='), '磁盘上出现了 token=');
  assert.ok(!raw.includes('user_id'), '磁盘上出现了 user_id');
  assert.ok(!raw.includes('只讲结论'), '磁盘上出现了自定义指令明文');
  const parsed = JSON.parse(raw);
  assert.ok(['dpapi', 'aes-gcm'].includes(parsed.scheme), '未知的加密方式');
  assert.ok(typeof parsed.data === 'string' && parsed.data.length > 100);
});

// ---------------------------------------------------------------- 兼容旧文件

check('旧格式文件（只有 accounts）能读，新字段回落到默认值', () => {
  // 手工造一个"老版本写出来的"文件：只有 accounts
  fs.rmSync(storePath(), { force: true });
  const legacy = { accounts: [{ id: 'acc_old', label: '旧账号', cookie: 'token=old', enabled: true }] };
  saveStore({ accounts: legacy.accounts }); // 走同一套加密，只是其余字段缺省

  const loaded = loadStore();
  assert.equal(loaded.accounts.length, 1);
  assert.deepEqual(loaded.hiddenModels, []);
  assert.deepEqual(loaded.contextItems, {});
  assert.equal(loaded.customSystemPrompt, '');
  assert.equal(loaded.apiHost, '');
});

check('文件不存在时返回安全的空结构', () => {
  fs.rmSync(storePath(), { force: true });
  const empty = loadStore();
  assert.deepEqual(empty.accounts, []);
  assert.deepEqual(empty.hiddenModels, []);
  assert.deepEqual(empty.contextItems, {});
});

// ---------------------------------------------------------------- 大负载

check('40 个账号 / 160KB 明文能存能取（不被命令行长度限制打断）', () => {
  const many = {
    accounts: Array.from({ length: 40 }, (_, i) => ({
      id: `acc_${i}`,
      label: `账号${i}`,
      cookie: 'token=' + 'y'.repeat(4000),
      enabled: true,
    })),
    hiddenModels: [],
    contextItems: {},
    customSystemPrompt: '',
    apiHost: '',
  };
  saveStore(many);
  const loaded = loadStore();
  assert.equal(loaded.accounts.length, 40);
  assert.equal(loaded.accounts[39].cookie.length, many.accounts[39].cookie.length);
});

fs.rmSync(TMP, { recursive: true, force: true });

const failed = results.filter((ok) => !ok).length;
console.log(`\n结果: ${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
