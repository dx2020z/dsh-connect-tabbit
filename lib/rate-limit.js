// 并发闸门 + 429 自动重试
//
// 实测依据（2026-12-03）：
//   - 串行请求：间隔 500ms 也不触发限流
//   - 并发 3 个：正常
//   - 并发 5 个：出现 "操作过于频繁" 的 429
//   - 被限流后约 10 秒自动恢复
//
// 所以问题的根因不是"发得太快"，而是"同时发太多"。
// 用户同时用 Tabbit 浏览器提问 + DSH 发请求，就会撞上并发限制。

/**
 * 全局并发闸门：同一时刻最多 N 个请求在飞。
 * 第 N+1 个会排队等待，而不是直接失败。
 */
export class ConcurrencyGate {
  constructor(maxConcurrent = 2) {
    this.max = Math.max(1, maxConcurrent);
    this.active = 0;
    this.waiters = [];
  }

  setLimit(n) {
    this.max = Math.max(1, Number(n) || 2);
    this.#drain();
  }

  async acquire() {
    if (this.active < this.max) {
      this.active++;
      return;
    }
    // 排队。注意：槽位在 #drain() 里就已经 +1 了，
    // 不能在这里再 ++（否则并发会超限 —— 这是实测踩到的 bug）。
    await new Promise((resolve) => this.waiters.push(resolve));
  }

  release() {
    this.active = Math.max(0, this.active - 1);
    this.#drain();
  }

  #drain() {
    // 关键：只有在真正还有空槽时才放行，并且放行时就占住槽位。
    while (this.active < this.max && this.waiters.length > 0) {
      const next = this.waiters.shift();
      this.active++;      // 先占槽，再唤醒
      next();
    }
  }

  get stats() {
    return { active: this.active, queued: this.waiters.length, max: this.max };
  }

  /** 在闸门内执行一个函数。 */
  async run(fn) {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }
}

/** 判断一个错误/结果是不是"操作过于频繁"的限流。 */
export function isRateLimited(err) {
  const s = String(err?.message || err || '');
  const inner = String(err?.error || '');
  return /操作过于频繁/.test(s) || /操作过于频繁/.test(inner);
}

/**
 * 带指数退避的重试包装。
 *
 * 被限流后实测约 10 秒恢复，所以退避从 8 秒起、上限 40 秒，
 * 而不是常见的 1s/2s/4s —— 那对 Tabbit 太短，等于白等。
 */
export async function retryOnRateLimit(fn, {
  attempts = 3,
  initialDelayMs = 8000,
  maxDelayMs = 40000,
  onRetry,
  signal,
} = {}) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    if (signal?.aborted) throw new Error('aborted');
    try {
      const result = await fn();
      // 结果对象里带 error 字段的情况（chat() 不抛错而是返回 error）
      if (result && typeof result === 'object' && result.error && isRateLimited(result.error)) {
        lastErr = new Error(result.error);
        if (i === attempts - 1) return result;
        const delay = Math.min(initialDelayMs * 2 ** i, maxDelayMs);
        onRetry?.({ attempt: i + 1, delay, reason: 'rate-limit' });
        await sleep(delay, signal);
        continue;
      }
      return result;
    } catch (e) {
      lastErr = e;
      if (!isRateLimited(e) || i === attempts - 1) throw e;
      const delay = Math.min(initialDelayMs * 2 ** i, maxDelayMs);
      onRetry?.({ attempt: i + 1, delay, reason: 'rate-limit' });
      await sleep(delay, signal);
    }
  }
  throw lastErr || new Error('重试次数用尽');
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    if (signal) {
      const onAbort = () => { clearTimeout(t); reject(new Error('aborted')); };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}
