// 设置页 HTTP 路由的两个回归点（2026-12-09 修的）
//
//   node scripts/selftest-route-guards.mjs
//
// ## 为什么这两条要有测试
//
// 1. **准入层**：`/api/tabbit-connect/*` 曾经只靠 `isSameOrigin`（比较
//    `Origin.host === Host`）。这两个头都由调用方自己填，本机任意进程伪造一致的
//    值就能通过——实测把两者都写成 attacker.example，请求返回 200。
//    插件清单收录时维护者指出了这一点，他是对的。现在前面加了
//    `Reflect.get(ctx,'connection').requestRejection(req)`，它会要求
//    「已认证的 live Peer」，伪造不了。
//
// 2. **/remove 静默成功**：原来不校验 `body.id`，`a.id !== undefined` 恒为真，
//    于是一个账号都删不掉，却照样返回 `{ok:true}`，界面显示「已删除」。
//    实测 POST {} 返回 200 而数据没变。
//
// 这两条都不适合端到端跑（要起 DSH），所以这里用静态断言 + 逻辑复刻：
// 断言生产代码里那道闸**还在**，且 `remove` 的校验分支**没被删掉**。
// 它们防的是「以后有人觉得多馀顺手删掉」。

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(path.join(HERE, '..', 'lib', 'index.js'), 'utf8');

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

// ===== 闸零：宿主准入层 =====
check('路由处理器里有 requestRejection 这道闸', () => {
  assert.ok(
    /requestRejection\?\.\(req\)/.test(SRC),
    '找不到 requestRejection 调用——准入层被删了，跨源就只剩可伪造的头校验',
  );
});

check('用 Reflect.get(ctx, connection) 取服务（直接 ctx.connection 拿不到）', () => {
  assert.ok(
    /Reflect\.get\(\s*ctx\s*,\s*['"]connection['"]\s*\)/.test(SRC),
    '取 connection 服务的方式不是 Reflect.get——DSH 的 ctx 是代理，属性直取会拿不到',
  );
  assert.ok(
    !/ctx\.connection\?\./.test(SRC),
    '仍有 ctx.connection 直接访问的写法',
  );
});

check('准入被拒时返回 401/403，而不是继续往下走', () => {
  const m = SRC.match(/const rejection = Reflect[\s\S]{0,400}/);
  assert.ok(m, '找不到 rejection 取值段');
  assert.ok(/if \(rejection !== undefined\)/.test(m[0]), '缺少「有 rejection 就返回」的判断');
  assert.ok(/return send\(rejection/.test(m[0]), '没有把 rejection 状态码发回去');
});

check('isSameOrigin 仍在（宿主没有 connection 服务时的兜底）', () => {
  assert.ok(/const isSameOrigin = \(req\)/.test(SRC), 'isSameOrigin 被删了，旧版 DSH 上会无保护');
  assert.ok(/if \(!isSameOrigin\(req\)\)/.test(SRC), 'isSameOrigin 定义了却没被调用');
});

// ===== /remove 的 id 校验 =====
check('/remove 校验 id 必须有值', () => {
  const m = SRC.match(/endsWith\('\/remove'\)[\s\S]{0,900}/);
  assert.ok(m, '找不到 /remove 分支');
  assert.ok(
    /typeof body\.id !== 'string'/.test(m[0]),
    '没有校验 id 类型——body.id 为 undefined 时会把「没删掉」报成成功',
  );
  assert.ok(/return send\(400/.test(m[0]), 'id 缺失时没返回 400');
});

check('/remove 在 id 不存在时返回 404，不谎报成功', () => {
  const m = SRC.match(/endsWith\('\/remove'\)[\s\S]{0,900}/);
  assert.ok(m, '找不到 /remove 分支');
  assert.ok(
    /store\.accounts\.length === before/.test(m[0]),
    '没有比较删除前后的数量，无法识别「id 不存在」',
  );
  assert.ok(/return send\(404/.test(m[0]), 'id 不存在时没返回 404');
});

check('/remove 成功后回显删掉的是哪个 id（便于排查）', () => {
  const m = SRC.match(/endsWith\('\/remove'\)[\s\S]{0,900}/);
  assert.ok(/removed: body\.id/.test(m[0]), '成功响应里没有回显 removed id');
});

// ===== 复刻「旧写法为何静默成功」以固定这个认知 =====
check('旧写法的确会静默成功（这条是记录事实，不是测新代码）', () => {
  const accounts = [{ id: 'acc-1' }, { id: 'acc-2' }];
  const body = {};                       // 没有 id
  const after = accounts.filter((a) => a.id !== body.id);
  assert.equal(after.length, accounts.length, '旧写法本应一个都不删');
  // 而旧代码在这里照样 return {ok:true} —— 这就是那个 bug
  assert.ok(true);
});

const failed = results.filter((ok) => !ok).length;
console.log(`\n结果: ${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
