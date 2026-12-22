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
// 只看代码行（去掉注释行）：注释里会引用旧写法/示例，不该被断言当成实现。
const CODE = SRC.split('\n')
  .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
  .join('\n');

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

check('connection 不进 inject 列表，而是用 ctx.get 可选读取（老版本 DSH 没有该服务时整页仍可用）', () => {
  // inject 的每一项都是**硬依赖**：缺了它 Cordis 不会激活回调（实测：只有 webServer
  // 的上下文里 `ctx.inject(['connection','webServer'], cb)` 的回调根本不触发）。
  // 所以 connection 不能写进 inject 列表 —— 老版本 DSH 没有这个服务就会整页 404。
  // 改为按请求用 Cordis 的 `ctx.get(name)` 读（不需要 inject，缺失返回 undefined）。
  assert.ok(
    /ctx\.inject\(\s*\[\s*['"]webServer['"]\s*\]/.test(CODE),
    'webServer 应作为唯一的硬注入依赖',
  );
  assert.ok(
    !/ctx\.inject\(\s*\[[^\]]*['"]connection['"][^\]]*\]/.test(CODE),
    'connection 不能写进 inject 列表（硬依赖）——老版本 DSH 会整页 404',
  );
  assert.ok(
    /\.get\(\s*['"]connection['"]\s*[,)]/.test(CODE),
    '应该用 scoped.get("connection") 可选读取宿主准入服务',
  );
  assert.ok(
    !/\.connection\b/.test(CODE.replace(/\.get\(\s*['"]connection['"]\s*[,)]/g, '')),
    '不能直接访问 ctx.connection（注入作用域外会抛错）',
  );
});

check('取服务包了 try/catch，异常不会让整页 500', () => {
  const m = SRC.match(/try \{[\s\S]{0,200}requestRejection[\s\S]{0,120}catch/);
  assert.ok(m, 'requestRejection 调用没有 try/catch 保护');
});

check('准入被拒时返回 401/403，而不是继续往下走', () => {
  const m = SRC.match(/let rejection;[\s\S]{0,600}/);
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

// ===== 入参校验：不许「缺字段就当默认值」 =====
//
// 2026-12-09 审计实测出四个静默做错事的端点，根因都是 readJson 吞异常 + 缺字段用默认值：
//   /set-models {}                    → visible 默认 true → 隐藏配置 10→0 被清
//   /set-custom-prompt {text:12345}   → 非字符串当 '' → 已存指令被删
//   /toggle {id}                      → enabled 缺省 → 账号被停用
//   /set-host {}                      → 空值通过 → 域名被重置回默认
// 下面每条断言对应一个端点，校验被删就会红。

check('/set-models 要求 visible 是 boolean', () => {
  const m = SRC.match(/endsWith\('\/set-models'\)[\s\S]{0,400}/);
  assert.ok(m, '找不到 /set-models');
  assert.ok(/typeof body\.visible !== 'boolean'/.test(m[0]), '缺少 visible 类型校验——空 body 会清掉隐藏配置');
  assert.ok(/return send\(400/.test(m[0]), '缺 visible 时没返回 400');
});

check('/set-custom-prompt 要求 text 是字符串', () => {
  const m = SRC.match(/endsWith\('\/set-custom-prompt'\)[\s\S]{0,400}/);
  assert.ok(m, '找不到 /set-custom-prompt');
  assert.ok(/typeof body\.text !== 'string'/.test(m[0]), '缺少 text 类型校验——类型传错会被当成清空');
  assert.ok(/return send\(400/.test(m[0]), '缺 text 时没返回 400');
});

check('/set-host 要求 host 是字符串', () => {
  const m = SRC.match(/endsWith\('\/set-host'\)[\s\S]{0,400}/);
  assert.ok(m, '找不到 /set-host');
  assert.ok(/typeof body\.host !== 'string'/.test(m[0]), '缺少 host 类型校验——空 body 会重置域名');
});

check('/toggle 要求 enabled 是 boolean', () => {
  const m = SRC.match(/endsWith\('\/toggle'\)[\s\S]{0,500}/);
  assert.ok(m, '找不到 /toggle');
  assert.ok(/typeof body\.enabled !== 'boolean'/.test(m[0]), '缺少 enabled 类型校验——缺字段会把账号停用');
  assert.ok(/return send\(400/.test(m[0]), '缺 enabled 时没返回 400');
});

check('readJson 解析失败会抛错，不再返回 {}', () => {
  const m = SRC.match(/async function readJson\(req\)[\s\S]{0,1400}/);
  assert.ok(m, '找不到 readJson');
  assert.ok(/e\.status = 400/.test(m[0]), '解析失败没标 400');
  assert.ok(!/catch \{ return \{\};? \}/.test(m[0]), '仍然 catch 后返回空对象——缺字段会退化成默认值');
});

check('请求体有大小上限（原来无上限，可撑爆内存）', () => {
  const m = SRC.match(/async function readJson\(req\)[\s\S]{0,1400}/);
  assert.ok(/MAX_JSON_BYTES/.test(m[0]), '没有上限常量');
  assert.ok(/BODY_TOO_LARGE|413/.test(m[0]), '超限时没有明确拒绝');
});

check('catch 分支尊重 e.status（否则 400 会变成 500）', () => {
  const bad = SRC.split('return send(500, { error: e.message });').length - 1;
  assert.equal(bad, 0, '还有 ' + bad + ' 处直接 500，会把入参错误报成服务器错误');
});

const failed = results.filter((ok) => !ok).length;
console.log(`\n结果: ${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
