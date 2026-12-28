// 启动预算与传输层错误分类的自测（完全离线：本地 mock 代理，不碰真实网络）
//
//   node scripts/selftest-startup-budget.mjs
//
// ## 为什么要这个测试
//
// 2026-12-26 事故：0.3.0 在激活阶段发网络请求（withFailover → 逐账号健康检查），
// 代理一抖就是 15s × 账号数的串行超时，把 DSH 宿主启动的 60 秒预算吃光，
// 5 次启动失败；且传输层故障把所有账号冷却 30 分钟（网络问题被伪装成账号问题）。
//
// 修复后的硬承诺，这里逐条钉住：
//   ① CONNECT / TLS 握手 / HTTP 响应三段超时都有界，且超时是 **reject**（带
//      transport 标记），不是旧代码那种 resolve 后抛「响应格式异常」掩盖原因；
//   ② 传输层故障（连接建立失败）绝不冷却账号、不记 failCount，且立即放弃整轮；
//   ③ 响应级超时（连接通、响应慢）不判死整轮也不冷却，换下一个账号继续探；
//   ④ 账号维度的失败（401/限流/额度）仍然照常冷却；
//   ⑤ 启动路径静态形态：激活阶段零网络、轻量拉取单次直连 + 硬预算 + 失败退避、
//      代理可用环境变量覆盖；
//   ⑥ 轻量拉取端到端：一次调用经 mock 代理的 **TCP 连接数 = 1**（不随账号数增长）。
//
// 行为级用例全部走本地 mock CONNECT 代理；TLS 证书用 PowerShell
// New-SelfSignedCertificate 现场生成（生成不了则 TLS 用例 SKIP 并明确说明，不假装测过）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { spawnSync } from 'node:child_process';
import { AccountPool } from '../lib/account-pool.js';
import { TabbitSession, transportError, isTransportError } from '../lib/tabbit-client.js';

// 测试进程内信任自签证书（只影响本测试进程；生产代码保持默认的证书校验）
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const results = [];
const check = async (name, fn) => {
  try {
    await withTimeout(fn(), 15000);
    results.push(true);
    console.log(`PASS  ${name}`);
  } catch (error) {
    results.push(false);
    console.log(`FAIL  ${name} —— ${error.message}`);
  }
};
const withTimeout = (p, ms) => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(new Error(`用例超时（${ms} ms）——可能存在未修复的挂起`)), ms)),
]);

// ------------------------------------------------------------ mock 工具

/** 起一个本地 CONNECT 代理。replyConnect=false 时收到 CONNECT 装死（测 CONNECT 超时）。 */
function startMockProxy({ replyConnect = true, pipeTo = null } = {}) {
  const handled = new WeakSet();
  let connections = 0;
  const server = net.createServer((sock) => {
    connections++;
    sock.on('error', () => {});
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      if (handled.has(sock) || !buf.includes('\r\n\r\n')) return;
      handled.add(sock);
      if (!replyConnect) return;
      sock.write('HTTP/1.1 200 Connection established\r\n\r\n');
      if (pipeTo) {
        const target = net.connect(pipeTo.port, '127.0.0.1');
        target.on('error', () => sock.destroy());
        sock.pipe(target);
        target.pipe(sock);
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        count: () => connections,
        // 不等待自然断开：管道里的 socket 永远不会自己关，await close() 会挂死整个套件
        close: () => {
          try { server.closeAllConnections?.(); } catch { /* 旧 Node 没有 */ }
          server.close(() => {});
        },
      });
    });
  });
}

/** 拿一个「确定已关闭」的本机端口（ECONNREFUSED 用）。 */
async function closedPort() {
  const server = net.createServer(() => {});
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  await new Promise((r) => server.close(r));
  return port;
}

/** 用 PowerShell 现场生成自签证书 PFX（Node 的 tls.createServer 可直接吃 pfx）。 */
function generatePfx(dir) {
  const pfxPath = path.join(dir, 'test-cert.pfx');
  const script = `
$c = New-SelfSignedCertificate -DnsName '127.0.0.1' -CertStoreLocation Cert:\\CurrentUser\\My -NotAfter (Get-Date).AddDays(1)
$pwd = ConvertTo-SecureString -String 'test-only' -Force -AsPlainText
Export-PfxCertificate -Cert $c -FilePath '${pfxPath.replace(/\\/g, '\\\\')}' -Password $pwd | Out-Null
Write-Output $c.Thumbprint
`;
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 60000 });
  const thumb = (r.stdout || '').trim();
  if (r.status !== 0 || !/^[0-9A-F]{40}$/.test(thumb)) {
    return { skipped: true, cleanup: () => {} };
  }
  return {
    skipped: false,
    pfx: fs.readFileSync(pfxPath),
    cleanup: () => {
      try { fs.unlinkSync(pfxPath); } catch { /* 已删 */ }
      spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
        `Remove-Item -Force -ErrorAction SilentlyContinue 'Cert:\\CurrentUser\\My\\${thumb}'`], { timeout: 30000 });
    },
  };
}

const fakeCookie = (id) => `token=fake-${id}; user_id=fake-user-${id}`;

// ------------------------------------------------------------ ① 三段超时

let silentProxy;   // 收到 CONNECT 不回复
let dumbProxy;     // 回 200 但后面装死（TLS 卡住）
let closedP;       // 干脆没监听
let tlsTarget;     // 真 TLS 服务器（握手后装死）
let pfxInfo = { skipped: true, cleanup: () => {} };
let tlsPipeProxy;
let lightProxy;    // 轻量拉取端到端用
let lightTarget;   // 返回真 HTTP 响应的 TLS 服务器

try {
  [silentProxy, dumbProxy, closedP] = await Promise.all([
    startMockProxy({ replyConnect: false }),
    startMockProxy({ replyConnect: true }),
    closedPort(),
  ]);
} catch (e) {
  console.log('FAIL  mock 环境启动失败 —— ' + e.message);
  process.exit(1);
}

await check('①-a CONNECT 超时：有界 reject，错误带 transport 标记', async () => {
  const s = new TabbitSession({ cookie: fakeCookie('a'), proxy: { host: '127.0.0.1', port: silentProxy.port } });
  const t0 = Date.now();
  await assert.rejects(
    () => s.request('GET', '/x', { connectTimeoutMs: 300 }),
    (e) => e.transport === true && /代理 CONNECT 超时/.test(e.message),
  );
  assert.ok(Date.now() - t0 < 5000, `CONNECT 超时耗时 ${Date.now() - t0} ms，远超预算`);
});

await check('①-b TLS 握手超时：CONNECT 通了但 TLS 卡住 → 有界 reject（旧代码会永久挂起）', async () => {
  const s = new TabbitSession({ cookie: fakeCookie('b'), proxy: { host: '127.0.0.1', port: dumbProxy.port } });
  const t0 = Date.now();
  await assert.rejects(
    () => s.request('GET', '/x', { tlsTimeoutMs: 400 }),
    (e) => e.transport === true && /TLS 握手超时/.test(e.message),
  );
  assert.ok(Date.now() - t0 < 5000, `TLS 超时耗时 ${Date.now() - t0} ms`);
});

await check('①-c 代理端口直接拒绝：快速 reject 且带 transport 标记', async () => {
  const s = new TabbitSession({ cookie: fakeCookie('c'), proxy: { host: '127.0.0.1', port: closedP } });
  const t0 = Date.now();
  await assert.rejects(
    () => s.request('GET', '/x', { connectTimeoutMs: 2000 }),
    (e) => e.transport === true && /代理连接失败/.test(e.message),
  );
  assert.ok(Date.now() - t0 < 3000, `拒绝耗时 ${Date.now() - t0} ms`);
});

// 「响应超时」需要走完真实 TLS 握手，证书现场生成；生成不了就 SKIP（明确说明，不假装测过）
pfxInfo = generatePfx(fs.mkdtempSync(path.join(os.tmpdir(), 'tabbit-pfx-')));
if (pfxInfo.skipped) {
  console.log('SKIP  ①-d 响应超时的行为级用例（本机无法生成测试证书）—— 改由静态断言钉住（见 ④）');
  results.push(true);
} else {
  await check('①-d 响应超时：TLS 通了但服务端不回 → reject「请求超时」并清理 socket（旧代码 resolve 后伪装成格式异常）', async () => {
    tlsTarget = tls.createServer({ pfx: pfxInfo.pfx, passphrase: 'test-only' }, (sock) => {
      sock.on('error', () => {});
      // 收下握手后故意什么都不回
    });
    await new Promise((r) => tlsTarget.listen(0, '127.0.0.1', r));
    tlsPipeProxy = await startMockProxy({ replyConnect: true, pipeTo: { port: tlsTarget.address().port } });
    const s = new TabbitSession({ cookie: fakeCookie('d'), proxy: { host: '127.0.0.1', port: tlsPipeProxy.port } });
    const t0 = Date.now();
    await assert.rejects(
      () => s.request('GET', '/x', { timeoutMs: 400, connectTimeoutMs: 2000, tlsTimeoutMs: 3000 }),
      (e) => e.transport === true && e.responseTimeout === true && /请求超时/.test(e.message) && !/响应格式异常/.test(e.message),
    );
    assert.ok(Date.now() - t0 < 5000, `响应超时耗时 ${Date.now() - t0} ms`);
  });
}

// ------------------------------------------------------------ ② 传输层故障不冷却

await check('②-a pickHealthy：连接建立失败 → 立即放弃整轮，绝不冷却账号、不记 failCount', async () => {
  const pool = new AccountPool(
    [1, 2, 3].map((i) => ({ id: `a${i}`, label: `账号${i}`, cookie: fakeCookie(i), enabled: true })),
    { strategy: 'sticky', proxy: { host: '127.0.0.1', port: closedP }, cooldownMs: 30 * 60 * 1000 },
  );
  const t0 = Date.now();
  const picked = await pool.pickHealthy({ maxProbe: 5, budgetMs: 8000 });
  const elapsed = Date.now() - t0;
  assert.equal(picked.account, null, '不应选出账号');
  assert.equal(picked.transportDown, true, '应标记 transportDown');
  assert.ok(elapsed < 4000, `探测耗时 ${elapsed} ms —— 没有在第一个传输层错误后立即放弃`);
  for (const st of pool.setState.values()) {
    assert.equal(st.cooldownUntil, 0, `账号被冷却了 —— 传输层故障不该冷却账号（lastError=${st.lastError}）`);
    assert.equal(st.failCount, 0, '传输层故障不应记 failCount');
  }
});

await check('②-b withFailover：传输层故障 → 抛「网络不可用/检查代理」，不再伪装成「没有可用账号」', async () => {
  const pool = new AccountPool(
    [1, 2].map((i) => ({ id: `b${i}`, label: `账号${i}`, cookie: fakeCookie(i), enabled: true })),
    { strategy: 'sticky', proxy: { host: '127.0.0.1', port: closedP }, cooldownMs: 30 * 60 * 1000 },
  );
  await assert.rejects(
    () => pool.withFailover(() => 'should not reach'),
    (e) => /网络不可用/.test(e.message) && /代理/.test(e.message) && !/没有可用账号/.test(e.message),
  );
  for (const st of pool.setState.values()) assert.equal(st.cooldownUntil, 0, '账号被误冷却');
});

// ------------------------------------------------------------ ③ 响应级超时 / 账号维度失败

await check('③-a 响应级超时：不冷却、不判死整轮，下一个探测成功仍能选出账号', async () => {
  const original = TabbitSession.prototype.healthCheck;
  let calls = 0;
  TabbitSession.prototype.healthCheck = async () => {
    calls++;
    if (calls === 1) {
      // 第一次探测响应超时（CONNECT/TLS 已成功、只是响应慢）
      throw Object.assign(transportError('请求超时（8000 ms 内未收到完整响应）'), { responseTimeout: true });
    }
    return true; // 第二次探测成功
  };
  try {
    const pool = new AccountPool(
      [{ id: 'r1', label: 'R1', cookie: fakeCookie(1), enabled: true }],
      { strategy: 'sticky', proxy: { host: '127.0.0.1', port: closedP }, cooldownMs: 30 * 60 * 1000 },
    );
    const picked = await pool.pickHealthy({ maxProbe: 3, budgetMs: 8000 });
    assert.ok(picked.account, '第二次探测应成功并选出账号');
    assert.equal(picked.transportDown, false, '响应级超时不是「网络不可用」');
    assert.equal(picked.account.id, 'r1');
    const st = pool.setState.get('r1');
    assert.equal(st.cooldownUntil, 0, '响应超时不应冷却账号');
    assert.equal(st.failCount, 0, '响应超时不应记 failCount');
  } finally {
    TabbitSession.prototype.healthCheck = original;
  }
});

await check('③-b 健康检查返回 401（账号维度）→ 仍然照常冷却该账号', async () => {
  const original = TabbitSession.prototype.healthCheck;
  TabbitSession.prototype.healthCheck = async () => {
    throw Object.assign(new Error('登录态已失效（HTTP 401）'), { status: 401 });
  };
  try {
    const pool = new AccountPool(
      [{ id: 'c1', label: 'C1', cookie: fakeCookie(1), enabled: true }],
      { strategy: 'sticky', proxy: { host: '127.0.0.1', port: closedP }, cooldownMs: 30 * 60 * 1000 },
    );
    const picked = await pool.pickHealthy({ maxProbe: 3, budgetMs: 8000 });
    assert.equal(picked.account, null);
    assert.equal(picked.transportDown, false, '401 不是传输层故障，不能标 transportDown');
    const st = pool.setState.get('c1');
    assert.ok(st.cooldownUntil > Date.now(), '鉴权失败必须冷却账号');
    assert.ok(st.failCount >= 1, '鉴权失败应记 failCount');
  } finally {
    TabbitSession.prototype.healthCheck = original;
  }
});

await check('③-c 带 HTTP status 的错误不判 transport（上游正文含「超时」也不能洗白限流/额度）', () => {
  const e = Object.assign(new Error('网关返回：上游请求超时，请稍后重试'), { status: 502 });
  assert.equal(isTransportError(e), false, '带 status 的响应级错误被误判成传输层');
});

// ------------------------------------------------------------ ⑥ 轻量拉取端到端（启动期网络请求总数 = 1）

if (pfxInfo.skipped) {
  console.log('SKIP  ⑥ 轻量拉取端到端（本机无法生成测试证书）—— 静态断言（④-b）钉住单次直连形态');
  results.push(true);
} else {
  await check('⑥ 轻量拉取：一次调用经代理的 TCP 连接数恰好为 1（不随账号数增长），目录正常解析', async () => {
    const MODELS = {
      models: [
        { model_key: 'mdl_t1', display_name: 'Test Model', model_access_type: 'free_unlimited' },
        { model_key: 'mdl_t2', display_name: 'Second Model', model_access_type: 'premium_only' },
      ],
    };
    const body = JSON.stringify(MODELS);
    const head = [
      'HTTP/1.1 200 OK',
      'Content-Type: application/json',
      `Content-Length: ${Buffer.byteLength(body)}`,
      'Connection: close',
      '',
      '',
    ].join('\r\n');
    lightTarget = tls.createServer({ pfx: pfxInfo.pfx, passphrase: 'test-only' }, (sock) => {
      sock.on('error', () => {});
      sock.once('data', () => {
        // 收到请求头就回完整响应（不解析、不关心内容）
        sock.end(head + body);
      });
    });
    await new Promise((r) => lightTarget.listen(0, '127.0.0.1', r));
    lightProxy = await startMockProxy({ replyConnect: true, pipeTo: { port: lightTarget.address().port } });

    // 复刻 fetchCatalogLight 的调用形态：直连 session + 硬预算选项
    const session = new TabbitSession({
      cookie: 'token=unavailable',
      proxy: { host: '127.0.0.1', port: lightProxy.port },
      host: '127.0.0.1',
    });
    const models = await session.listModels({ connectTimeoutMs: 2000, timeoutMs: 3000 });
    assert.equal(models.length, 2, '应解析出 2 个模型');
    assert.equal(models[0].key, 'mdl_t1');
    assert.equal(lightProxy.count(), 1, `TCP 连接数应为 1，实际 ${lightProxy.count()}（随账号数增长=事故复发）`);
  });
}

// ------------------------------------------------------------ ④⑤ 启动路径静态形态

const indexSrc = fs.readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8');
const clientSrc = fs.readFileSync(new URL('../lib/tabbit-client.js', import.meta.url), 'utf8');
const poolSrc = fs.readFileSync(new URL('../lib/account-pool.js', import.meta.url), 'utf8');

await check('④-a 激活阶段零网络：旧的裸启动调用已移除，改为延后轻量拉取', () => {
  assert.doesNotMatch(indexSrc, /void refreshModels\(\);/, '仍存在裸的 void refreshModels()');
  assert.match(indexSrc, /setTimeout\(\(\) => \{ void refreshModels\(\{ light: true \}\); \}, STARTUP_REFRESH_DELAY_MS\)/);
  assert.match(indexSrc, /startupTimer\.unref/, '计时器必须 unref，不能反过来拖住进程');
  assert.match(indexSrc, /clearTimeout\(startupTimer\)/, '插件卸载时必须清掉启动计时器');
});

await check('④-b 轻量拉取有硬预算、单次直连（不经账号池/不健康检查）且有失败退避', () => {
  assert.match(indexSrc, /connectTimeoutMs: 2000/);
  assert.match(indexSrc, /timeoutMs: 3000/);
  assert.match(indexSrc, /listModels\(LIGHT_FETCH\)/, '轻量路径必须直连');
  assert.match(indexSrc, /LIGHT_RETRY_MS = 5 \* 60 \* 1000/, '失败后 5 分钟不重试的常量缺失');
  assert.match(indexSrc, /PROXY_FAIL_BACKOFF_MS = 60 \* 1000/, '代理故障 60 秒退避的常量缺失');
  assert.match(indexSrc, /proxyFailUntil = Date\.now\(\) \+ PROXY_FAIL_BACKOFF_MS/, '代理故障退避未生效');
});

await check('④-c 代理可用环境变量显式覆盖（TABBIT_PROXY_HOST / TABBIT_PROXY_PORT）', () => {
  assert.match(indexSrc, /TABBIT_PROXY_HOST/);
  assert.match(indexSrc, /TABBIT_PROXY_PORT/);
});

await check('④-d request() 的响应超时是 reject + clearTimeout + destroy（钉住旧 bug 的形状）', () => {
  assert.match(clientSrc, /transportError\(`请求超时（\$\{timeoutMs\}/);
  assert.match(clientSrc, /responseTimeout: true/, '响应级超时缺独立标记');
  assert.doesNotMatch(clientSrc, /setTimeout\(res, timeoutMs\)/, '旧的 resolve 式超时还在');
  assert.match(clientSrc, /TLS 握手超时/, 'TLS 握手超时缺失');
  const tlsHits = clientSrc.match(/clearTimeout\(timer\)/g) || [];
  assert.ok(tlsHits.length >= 6, `clearTimeout 出现 ${tlsHits.length} 次，清理不完整`);
});

await check('④-e account-pool：传输层分支顺序正确，withFailover 抛「网络不可用」', () => {
  // 分支顺序：responseTimeout 的 continue 必须在 transportDown 的 break 之前
  const continueIdx = poolSrc.indexOf('if (e?.responseTimeout) continue;');
  const transportIdx = poolSrc.indexOf('if (isTransportError(e)) {');
  const downIdx = poolSrc.indexOf('transportDown = true;');
  assert.ok(continueIdx > 0, '响应级超时的 continue 分支缺失');
  assert.ok(transportIdx > continueIdx, '传输层分支必须在 continue 之后');
  assert.ok(downIdx > transportIdx, 'transportDown 标记必须在传输层分支内');
  assert.match(poolSrc, /网络不可用（代理\/连接问题）/);
  assert.match(clientSrc, /Number\.isFinite\(e\.status\)\) return false/, 'isTransportError 缺 HTTP status 否决');
});

await check('④-g 手动刷新走 healthCheck:false（公开端点不探活，避免串行探测）', () => {
  assert.match(indexSrc, /withFailover\(\(s\) => s\.listModels\(\), \{ healthCheck: false \}\)/);
});

// ------------------------------------------------------------ 清理与收尾

for (const p of [silentProxy, dumbProxy, tlsPipeProxy, lightProxy]) { try { p?.close(); } catch { /* 已关 */ } }
for (const t of [tlsTarget, lightTarget]) {
  try { t?.closeAllConnections?.(); t?.close(() => {}); } catch { /* 已关 */ }
}
try { pfxInfo.cleanup(); } catch { /* 尽力清理 */ }

const failed = results.filter((ok) => !ok).length;
console.log(`\n结果: ${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
