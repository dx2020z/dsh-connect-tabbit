// 登录态失效的处理检查
//
//   node scripts/selftest-auth-error.mjs
//
// 为什么要专门测：排查这类问题时，用户看到的原始报错是
//   Tabbit 请求失败：建房间失败（HTTP 401）：{"message": "LOGIN_INVALIDATED"}
// 它既没说"你在浏览器里退出了登录"，也没说"去设置页重新导入"。
// 更关键的是：错误对象上必须带 `status`，否则账号池判不出"该换号了"，
// 多账号用户就白配了第二个号。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tabbit-auth-selftest-'));
process.env.DSH_HOME = TMP;

const { TabbitSession } = await import('../lib/tabbit-client.js');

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

/** 造一个会话，把底层 HTTP 换成固定响应，避免真的发请求。 */
function sessionWithResponse(response) {
  const session = new TabbitSession({ cookie: 'token=test; user_id=42' });
  session.json = async () => response;
  return session;
}

const baseArgs = { prompt: '你好', question: '你好', memory: '' };

// ---------------------------------------------------------------- 401

const invalidated = await sessionWithResponse({
  status: 401,
  text: '{"message": "LOGIN_INVALIDATED"}',
})
  .chat(baseArgs)
  .then(() => null)
  .catch((e) => e);

check('LOGIN_INVALIDATED 被翻译成可操作的中文提示', () => {
  assert.ok(invalidated, '本应抛错，却成功返回了');
  assert.match(invalidated.message, /登录态已失效/);
  assert.match(invalidated.message, /设置 → Tabbit/);
  assert.match(invalidated.message, /导入/);
});

check('错误带 status=401，账号池才能判定"该换号"', () => {
  assert.equal(invalidated.status, 401);
});

check('错误带 code=LOGIN_INVALIDATED，界面才能显示"需要重新导入"', () => {
  assert.equal(invalidated.code, 'LOGIN_INVALIDATED');
});

check('错误信息里保留原始英文标记，方便搜 issue', () => {
  assert.match(invalidated.message, /LOGIN_INVALIDATED/);
});

// ---------------------------------------------------------------- 其它 401

const rejected = await sessionWithResponse({ status: 403, text: 'forbidden' })
  .chat(baseArgs)
  .then(() => null)
  .catch((e) => e);

check('403 也走认证分支，但仍保留原始响应片段', () => {
  assert.equal(rejected.status, 403);
  assert.equal(rejected.code, 'AUTH_REJECTED');
  assert.match(rejected.message, /拒绝/);
  assert.match(rejected.message, /forbidden/);
});

// ---------------------------------------------------------------- 非认证错误

const other = await sessionWithResponse({ status: 500, text: 'boom' })
  .chat(baseArgs)
  .then(() => null)
  .catch((e) => e);

check('500 不被误判为登录问题', () => {
  assert.equal(other.status, undefined, '普通失败不该带 401 语义');
  assert.match(other.message, /建房间失败/);
});

fs.rmSync(TMP, { recursive: true, force: true });

const failed = results.filter((ok) => !ok).length;
console.log(`\n结果: ${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
