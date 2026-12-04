// 登录态失效后的自动恢复
//
// ## 能做什么，不能做什么
//
// 用户在 Tabbit 浏览器里**退出登录**之后，服务端会吊销 token。插件磁盘上那份
// cookie 就成了一张作废的票——`LOGIN_INVALIDATED` 是服务端说的，不是本地判断。
// **没有任何软件能复活被吊销的凭证**，除非它去登录（需要用户的密码/Google 授权，
// 插件没有也不该有）。
//
// 能自动化的只有另一半：用户**重新登录**之后，浏览器里出现了一份新 cookie，
// 插件可以自己去读，不必让用户再跑一趟设置页。
//
// ## 为什么不是每次都能成功
//
// 读浏览器 cookie 有两条路，各有前提：
//   - CDP：Tabbit 以 `--remote-debugging-port=9223` 启动
//   - 离线解密：Tabbit **完全退出**（Chromium 系对 cookie 库加独占锁）
// 最常见的状态是"Tabbit 正常开着、没开调试端口"，这时两条路都不通。
// 所以恢复失败是正常结果，必须快速失败并给出明确的人工路径，而不是拖慢请求。
//
// ## 安全约束
//
// 只有当浏览器里读到的 userId 与已存账号**一致**时才自动应用。
// 否则用户换了 Google 账号登录，插件会悄悄切号——那是意外行为，
// 宁可什么都不做，让用户自己确认。

/** 两次自动恢复尝试之间的最小间隔。恢复要读磁盘/连调试端口，不能每轮都试。 */
export const RECOVER_COOLDOWN_MS = 5 * 60 * 1000;

/**
 * 这次认证失败该不该尝试自动恢复。
 *
 * @param {object} p
 * @param {number} p.now            当前时间戳
 * @param {number} p.lastAttemptAt  上次尝试时间戳（0 表示从未尝试）
 * @param {number} [p.cooldownMs]   冷却时长
 * @returns {boolean}
 */
export function shouldAttemptRecovery({ now, lastAttemptAt = 0, cooldownMs = RECOVER_COOLDOWN_MS }) {
  if (!Number.isFinite(now)) return false;
  if (!Number.isFinite(lastAttemptAt) || lastAttemptAt <= 0) return true;
  return now - lastAttemptAt >= cooldownMs;
}

/** 这个错误是不是"登录态问题"（值得尝试恢复）。 */
export function isAuthFailure(error) {
  if (!error) return false;
  const status = error.status;
  if (status === 401 || status === 403) return true;
  const code = String(error.code || '');
  if (code === 'LOGIN_INVALIDATED' || code === 'AUTH_REJECTED') return true;
  return /LOGIN_INVALIDATED|登录态已失效|未授权|请先登录/.test(String(error.message || ''));
}

/**
 * 判断导入结果能否应用到某个已存账号。
 *
 * 返回 `{ action, account, reason }`：
 *   - `action: 'apply'`   可以更新 cookie
 *   - `action: 'skip'`    不动，`reason` 说明为什么
 */
export function matchAccountForImport(accounts, imported) {
  const list = Array.isArray(accounts) ? accounts : [];
  if (!imported || !imported.cookie) {
    return { action: 'skip', account: null, reason: '没有读到有效的 cookie' };
  }
  if (!imported.userId) {
    // 拿不到 userId 就没法确认身份，不做自动应用
    return { action: 'skip', account: null, reason: '读到的 cookie 里没有 user_id，无法确认是同一个账号' };
  }

  const sameUser = list.filter((a) => a && a.userId === imported.userId);
  if (sameUser.length === 0) {
    return {
      action: 'skip',
      account: null,
      reason: '浏览器里当前登录的是另一个账号，未自动切换（如需切换请在设置页手动导入）',
    };
  }

  const account = sameUser[0];
  if (account.cookie === imported.cookie) {
    return {
      action: 'skip',
      account,
      reason: '浏览器里的 cookie 与已存的相同，说明它本身也已失效（需要重新登录）',
    };
  }

  return { action: 'apply', account, reason: 'ok' };
}

/**
 * 把导入结果写回账号对象。只改 cookie 与过期时间，其余字段不动。
 * 返回是否真的发生了变化。
 */
export function applyImportedCookie(account, imported) {
  if (!account || !imported || !imported.cookie) return false;
  const changed = account.cookie !== imported.cookie;
  account.cookie = imported.cookie;
  if (imported.expiresAt !== undefined) account.expiresAt = imported.expiresAt;
  return changed;
}
