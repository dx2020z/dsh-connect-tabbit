// 账号池：多账号管理、自动选号、失败换号、额度可见。
// 设计参考 dsh-connect-workbuddy 的账号池语义（用户已认可该插件的行为），
// 但按 Tabbit 的特点简化：Tabbit 一个账号就是一份 cookie，切号成本极低。

import { TabbitSession, isTransportError, transportError } from './tabbit-client.js';

/** 一个账号的运行时状态（不持久化，重启重算）。 */
function freshState() {
  return {
    cooldownUntil: 0,     // 限流冷却到什么时候
    exhausted: false,     // 额度是否耗尽
    lastError: null,
    lastUsed: 0,
    failCount: 0,
  };
}

export class AccountPool {
  /**
   * @param {Array<{id:string,label?:string,cookie:string,enabled?:boolean}>} accounts
   * @param {object} options
   */
  constructor(accounts, options = {}) {
    this.options = {
      proxy: options.proxy || { host: '127.0.0.1', port: 7897 },
      signKey: options.signKey,
      strategy: options.strategy || 'balanced', // balanced | quota-first | sticky
      preferFreeUnlimited: options.preferFreeUnlimited !== false,
      cooldownMs: options.cooldownMs ?? 30 * 60 * 1000,
      ...options,
    };
    this.accounts = [];
    this.setState = new Map();
    this.activeId = null;
    this.setAccounts(accounts);
  }

  setAccounts(accounts) {
    this.accounts = (accounts || []).map((a) => ({
      id: a.id || `acc_${Math.random().toString(36).slice(2, 10)}`,
      label: a.label || '',
      cookie: a.cookie,
      enabled: a.enabled !== false,
      // 多 profile（Tabbit 2.0）：记下这个账号从哪个 profile 来、属于哪个 API 域名。
      // 两个字段都要保留到 session，否则 cn 账号会拿国际版的 host 去请求。
      profile: a.profile || null,
      host: a.host || null,
    }));
    for (const a of this.accounts) {
      if (!this.setState.has(a.id)) this.setState.set(a.id, freshState());
    }
    // 清掉已删除账号的状态
    for (const id of [...this.setState.keys()]) {
      if (!this.accounts.some((a) => a.id === id)) this.setState.delete(id);
    }
    if (this.activeId && !this.accounts.some((a) => a.id === this.activeId && a.enabled)) {
      this.activeId = null;
    }
    this.#sessions = new Map();
  }

  #sessions = new Map();

  #sessionOf(account) {
    if (!this.#sessions.has(account.id)) {
      this.#sessions.set(
        account.id,
        new TabbitSession({
          cookie: account.cookie,
          proxy: this.options.proxy,
          signKey: this.options.signKey,
          deviceSeed: account.id,
          // 域名的选择（2026-12 多 profile 后）：
          //   · 账号自己带了 host（从 profile 导入时推断出来的）→ 用它的
          //   · 否则退回全局 options.host（旧行为：国际版/国内版全局切换）
          // 会话按账号缓存，所以改了 host 必须重建 pool —— 见 index.js 的 rebuild()。
          host: account.host || this.options.host,
        })
      );
    }
    return this.#sessions.get(account.id);
  }

  get size() {
    return this.accounts.filter((a) => a.enabled).length;
  }

  list() {
    return this.accounts.map((a) => {
      const st = this.setState.get(a.id) || freshState();
      return {
        id: a.id,
        label: a.label,
        enabled: a.enabled,
        active: a.id === this.activeId,
        cooldownUntil: st.cooldownUntil,
        coolingDown: st.cooldownUntil > Date.now(),
        exhausted: st.exhausted,
        failCount: st.failCount,
        lastError: st.lastError,
      };
    });
  }

  /** 可用的账号（未被禁用、未冷却、未耗尽）。 */
  #available() {
    const now = Date.now();
    return this.accounts.filter((a) => {
      if (!a.enabled) return false;
      const st = this.setState.get(a.id) || freshState();
      if (st.cooldownUntil > now) return false;
      if (st.exhausted) return false;
      return true;
    });
  }

  /**
   * 选号。返回 account 或 null。
   * sticky：优先当前 active；quota-first：额度剩余多的优先；balanced：失败少的 + 最久没用的。
   */
  async pick() {
    const avail = this.#available();
    if (!avail.length) return null;

    if (this.options.strategy === 'sticky' && this.activeId) {
      const cur = avail.find((a) => a.id === this.activeId);
      if (cur) return cur;
    }

    if (this.options.strategy === 'quota-first' && avail.length > 1) {
      const scored = [];
      for (const a of avail) {
        let usage = 100;
        try {
          // 探额度的超时要短：选号是前置步骤，不是主请求（详见 pickHealthy 的预算说明）
          const q = await this.#sessionOf(a).quota(8000);
          usage = q?.usagePercent ?? 100;
        } catch { /* 查不到按满额算 */ }
        scored.push({ a, usage });
      }
      scored.sort((x, y) => x.usage - y.usage);
      return scored[0].a;
    }

    // balanced：失败少优先，其次最久没用
    const scored = avail.map((a) => {
      const st = this.setState.get(a.id) || freshState();
      return { a, st };
    });
    scored.sort((x, y) => (x.st.failCount - y.st.failCount) || (x.st.lastUsed - y.st.lastUsed));
    return scored[0].a;
  }

  /**
   * 选一个**确认可用**的账号（做真实健康检查）。
   *
   * 为什么需要这个：`/proxy/v1/model_config/models` 是公开端点，
   * 用假 cookie 也能拿到模型列表（实测 36 个）—— 拿它当健康检查会误判账号有效。
   * 必须用需要鉴权的 quota 端点确认。
   *
   * ## 预算与错误分类（2026-12-26，修「启动吃光 60 秒」事故）
   *
   * 旧实现有两个连环坑：
   *   ① **没有总预算**：最多 5 个账号串行探测，每个 CONNECT 超时 15 秒 ——
   *      代理一抖就是 75 秒起步，把 DSH 宿主启动的 60 秒预算整个吃光。
   *   ② **不区分错误类型**：任何异常（包括代理超时）都把账号冷却 30 分钟。
   *      传输层故障跟账号毫无关系，却把整个账号池判死刑。
   *
   * 现在：整体预算 `budgetMs`（默认 8s）内串行探测；遇到传输层错误
   * 立即放弃整轮（换个账号只会把同样的超时再吃一遍），且**绝不**冷却账号；
   * 只有账号维度的失败（鉴权/限流/额度）才走 markFailure 冷却。
   *
   * @returns {Promise<{account: object|null, checked: number, skipped: string[], transportDown: boolean}>}
   */
  async pickHealthy({ maxProbe = 5, budgetMs = 8000, probeTimeoutMs = 8000 } = {}) {
    const skipped = [];
    const start = Date.now();
    let transportDown = false;
    for (let i = 0; i < maxProbe; i++) {
      if (Date.now() - start > budgetMs) break;
      const account = await this.pick();
      if (!account) break;
      try {
        await this.#sessionOf(account).healthCheck(probeTimeoutMs);
        return { account, checked: i + 1, skipped, transportDown: false };
      } catch (e) {
        skipped.push(`${account.label || account.id}: ${e.message}`);
        // 响应级超时（CONNECT/TLS 都成功了，只是这次响应慢）：服务端可达，
        // 不能判死整轮 —— 不冷却、不记失败，换下一个账号继续探。
        if (e?.responseTimeout) continue;
        if (isTransportError(e)) {
          // 连接建立失败（代理不通/TLS/连接拒绝）是共享基建的问题，换个账号
          // 只会把同样的超时再吃一遍：立即放弃整轮，且**绝不**冷却账号。
          transportDown = true;
          break;
        }
        const { shouldSwitch } = this.markFailure(account.id, e);
        // 鉴权/限流/额度类失败冷却该账号；「其它也冷却」仅限非传输层的
        // 账号维度异常（如额度接口 5xx），传输层已在上面拦截。
        const st = this.setState.get(account.id);
        if (st && !st.cooldownUntil) st.cooldownUntil = Date.now() + this.options.cooldownMs;
        if (!shouldSwitch && i === maxProbe - 1) break;
      }
    }
    return { account: null, checked: skipped.length, skipped, transportDown };
  }

  markActive(id) {
    this.activeId = id;
    const st = this.setState.get(id);
    if (st) st.lastUsed = Date.now();
  }

  markSuccess(id) {
    const st = this.setState.get(id);
    if (st) { st.failCount = 0; st.lastError = null; }
  }

  /**
   * 记录一次失败并决定是否换号。
   * 参考 workbuddy 的语义：限流/额度/鉴权类错误换号；参数类错误不换（换号也没用）。
   */
  markFailure(id, error) {
    const st = this.setState.get(id);
    if (!st) return { shouldSwitch: false };
    st.failCount += 1;
    st.lastError = String(error?.message || error).slice(0, 300);
    const status = error?.status;
    const msg = String(error?.message || '');

    const rateLimited = status === 429 || /429|限流|rate.?limit/i.test(msg);
    const exhausted = /额度|quota|余额|insufficient|402/i.test(msg);
    const authBad = status === 401 || status === 403 || /401|403|未授权|登录|token/i.test(msg);

    if (rateLimited || exhausted || authBad) {
      st.cooldownUntil = Date.now() + this.options.cooldownMs;
      if (exhausted) st.exhausted = true;
      return { shouldSwitch: true, reason: exhausted ? 'quota' : rateLimited ? 'rate-limit' : 'auth' };
    }
    // 参数/内容类错误：换号无意义
    return { shouldSwitch: false, reason: 'other' };
  }

  /** 一次性拉所有账号的额度，给设置面板用。 */
  async quotas() {
    const out = [];
    for (const a of this.accounts) {
      const st = this.setState.get(a.id) || freshState();
      let quota = null, error = null;
      try {
        quota = await this.#sessionOf(a).quota();
      } catch (e) {
        error = e.message;
      }
      out.push({
        id: a.id,
        label: a.label,
        enabled: a.enabled,
        active: a.id === this.activeId,
        cooldownUntil: st.cooldownUntil,
        exhausted: st.exhausted,
        lastError: st.lastError,
        quota,
        error,
      });
    }
    return out;
  }

  /**
   * 当前账号的模型可用性视图。
   *
   * 这是插件对用户最重要的一项呈现：告诉用户「以你这个账号的等级，
   * 哪些模型能用、哪些需要会员」。判断依据完全来自服务端的两个事实：
   *   ① quota.memberLevel / membershipEnd —— 账号的会员状态
   *   ② 模型的 model_access_type —— 该模型要什么等级
   *
   * 注意：这只是**给用户的提示**，不是拦截。Tabbit 服务端对不可用的模型
   * 不会报错，而是静默回退到别的模型（实测）。我们无法替它拦截，
   * 只能如实标注，让用户在选之前就知道。
   */
  async modelAvailability() {
    const account = await this.pick();
    if (!account) throw new Error('没有可用账号');

    const session = this.#sessionOf(account);
    const quota = await session.quota();
    const info = await session.modelCatalog();

    const level = String(quota?.memberLevel || '').toLowerCase();
    const isMember = ['pro', 'max', 'ultra'].includes(level);
    let memberExpired = false;
    if (quota?.membershipEnd) {
      const end = new Date(String(quota.membershipEnd).replace(/\./g, '-'));
      memberExpired = !Number.isNaN(end.getTime()) && end.getTime() < Date.now();
    }
    const memberActive = isMember && !memberExpired;

    return {
      account: { id: account.id, label: account.label },
      tier: {
        memberLevel: quota?.memberLevel ?? null,
        membershipEnd: quota?.membershipEnd ?? null,
        expired: memberExpired,
        active: memberActive,
        usagePercent: quota?.usagePercent ?? null,
      },
      models: info.map((m) => {
        let available = true;
        let reason = null;
        if (m.access === 'premium_only' && !memberActive) {
          available = false;
          reason = memberExpired
            ? `会员已于 ${quota.membershipEnd} 到期，该模型需要 pro/max/ultra 会员`
            : '该模型需要 pro/max/ultra 会员';
        }
        return {
          // 与 DSH 选择器 / /state 保持同一个稳定 id（model_key）
          id: m.key || m.id,
          name: m.name,
          access: m.access,
          available,
          reason,
          sunsetSoon: !!m.sunsetSoon,
          label: m.label || null,
          createdAt: m.createdAt || null,
          multiplier: m.multiplier,
        };
      }),
    };
  }

  /**
   * 选一个确认健康的账号并返回**账号对象**（不执行请求）。
   * 供需要「在同一账号上原地重试」的调用方使用（如限流退避重试）。
   */
  async pickHealthyAccount({ maxProbe = 5 } = {}) {
    const { account } = await this.pickHealthy({ maxProbe });
    if (!account) throw new Error('没有可用账号（全部禁用/冷却/额度耗尽/登录失效）');
    this.markActive(account.id);
    return account;
  }

  /** 拿到某个账号的会话（不检查健康度，调用方自己负责）。 */
  sessionOf(account) {
    return this.#sessionOf(account);
  }

  /**
   * 带换号的执行：最多尝试 available 数量次。
   *
   * 关键：第一次尝试前先做健康检查，避免把"公开端点能通"误当成"账号有效"。
   * 失效账号会被标记冷却，后续直接跳过。
   *
   * `budgetMs` 只约束**探测阶段**（选号 + 健康检查），不约束 fn 本身 ——
   * 聊天/SSE 的合法耗时与探测预算无关。
   */
  async withFailover(fn, { maxAttempts, healthCheck = true, budgetMs = 8000 } = {}) {
    const attempts = maxAttempts ?? Math.max(1, this.#available().length);
    let lastErr = null;
    const tried = new Set();
    const probeSkips = [];

    for (let i = 0; i < attempts; i++) {
      let account;
      if (healthCheck) {
        // 选号 + 健康检查一体，坏账号会被自动冷却并跳过
        const picked = await this.pickHealthy({ budgetMs });
        account = picked.account;
        probeSkips.push(...picked.skipped);
        if (!account) {
          // 传输层挂了（代理不通/TLS/连接拒绝）：把「网络不可用」如实抛出去，
          // 别伪装成「没有可用账号」—— 那会引导用户去排查账号，而真正该检查
          // 的是代理/网络。此时账号一个都没冷却，代理恢复后立即可用。
          if (picked.transportDown) {
            throw transportError(
              '网络不可用（代理/连接问题），未执行任何账号请求。' +
              (picked.skipped[0] ? `最近一次探测：${picked.skipped[0]}。` : '') +
              '\n请检查代理是否在运行、端口是否正确（设置页 → 代理地址/端口）。',
            );
          }
          break;
        }
        if (tried.has(account.id)) {
          // 已经试过这个账号还不行，换下一个
          this.markFailure(account.id, new Error('重复选中且仍失败'));
          continue;
        }
      } else {
        account = await this.pick();
        if (!account) break;
        if (tried.has(account.id) && this.#available().length <= tried.size) break;
      }

      tried.add(account.id);
      this.markActive(account.id);
      try {
        const result = await fn(this.#sessionOf(account), account);
        this.markSuccess(account.id);
        return { result, account, skipped: probeSkips };
      } catch (e) {
        lastErr = e;
        const { shouldSwitch } = this.markFailure(account.id, e);
        if (!shouldSwitch) throw e;
      }
    }
    if (lastErr) throw lastErr;
    const detail = probeSkips.length ? `\n跳过的账号：\n- ${probeSkips.join('\n- ')}` : '';
    throw new Error(`没有可用账号（全部禁用/冷却/额度耗尽/登录失效）${detail}`);
  }
}
