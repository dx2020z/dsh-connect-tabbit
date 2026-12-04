// 凭证有效性验证
//
// 解决的问题：以前导入只检查 cookie 格式对不对，不检查**服务端认不认**。
// 于是会出现"导入成功了，但票早被吊销"——用户直到发消息才发现。
//
// ## 副作用（必须如实告知用户）
//
// 验证方式是发一次 `POST /api/v3/chat/rooms` 建房间：
//   - 不建对话、不发消息、**不消耗额度**
//   - 但**会在你的 Tabbit 里留下一个空房间**（导入一次一个，
//     「验证全部账号」按账号数各一个）
//
// 所以：只在"导入"和用户**主动点**「验证全部账号」时调用，绝不在后台定时跑。
// 空房间可以手动删，或忽略——它不占额度。

/** 验证结果的判定，与网络请求解耦，便于测试。 */
export function classifyProbe(result) {
  const status = result?.status;
  const text = String(result?.text || '');

  if (status === 200 && result?.data?.room_id) {
    return { ok: true, code: 'VALID', message: '登录态有效' };
  }
  if (status === 401 || status === 403) {
    const invalidated = /LOGIN_INVALIDATED/i.test(text);
    return {
      ok: false,
      code: invalidated ? 'LOGIN_INVALIDATED' : 'REJECTED',
      message: invalidated
        ? '这张凭证已被 Tabbit 服务端吊销（你在浏览器里点过「退出登录」）'
        : `Tabbit 拒绝了这张凭证（HTTP ${status}）`,
    };
  }
  if (status === 429) {
    // 限流不代表票有问题，不能判死
    return { ok: false, code: 'RATE_LIMITED', message: '被限流，暂时无法验证（不代表凭证无效）' };
  }
  if (status === undefined || status === null) {
    return { ok: false, code: 'NETWORK', message: '网络或代理不通，无法验证' };
  }
  return {
    ok: false,
    code: 'UNKNOWN',
    message: `无法确认（HTTP ${status}）：${text.slice(0, 160)}`,
  };
}

/**
 * 验证一个 session 的凭证。
 *
 * @param {{ json: Function }} session TabbitSession 实例
 * @returns {Promise<{ok:boolean, code:string, message:string}>}
 */
export async function probeCredential(session) {
  let result;
  try {
    result = await session.json('POST', '/api/v3/chat/rooms', {
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
  } catch (error) {
    return { ok: false, code: 'NETWORK', message: `网络或代理不通：${error.message}` };
  }
  return classifyProbe(result);
}

/** 账号上记录验证结果时用的字段名与格式。 */
export function verificationStamp(probe, now = Date.now()) {
  return {
    lastCheckedAt: new Date(now).toISOString(),
    lastCheckOk: !!probe?.ok,
    lastCheckCode: probe?.code || 'UNKNOWN',
    lastCheckMessage: probe?.message || '',
  };
}

/** 从账号记录读出验证状态，供界面展示。 */
export function readVerification(account) {
  if (!account || !account.lastCheckedAt) {
    return { known: false, ok: null, at: null, message: '尚未验证' };
  }
  return {
    known: true,
    ok: account.lastCheckOk === true,
    at: account.lastCheckedAt,
    code: account.lastCheckCode || 'UNKNOWN',
    message: account.lastCheckMessage || '',
  };
}

/** 验证结果是否已经过期（超过这个时间就不再展示"有效"，避免误导）。 */
export const VERIFICATION_TTL_MS = 6 * 60 * 60 * 1000;

export function isVerificationStale(account, now = Date.now()) {
  const v = readVerification(account);
  if (!v.known) return true;
  const at = Date.parse(v.at);
  if (!Number.isFinite(at)) return true;
  return now - at > VERIFICATION_TTL_MS;
}
