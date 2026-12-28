// Tabbit 直连客户端：纯 Node，不依赖浏览器。
// 实测依据（见 ../../Tabbit协议勘察报告.md）：
//   - 直连 web.tabbit.ai 被 CDN 403，必须走 HTTP 代理（CONNECT 隧道）
//   - /join 要 HMAC 签名；/runs 要 unique-uuid 且绝不能带签名（否则 429）
//   - 必须先 POST /api/v3/chat/rooms 建房间，否则 /join 404
//   - SSE 正文在 payload.chunk_payload.content

import net from 'node:net';
import tls from 'node:tls';
import zlib from 'node:zlib';
import { createHash, createHmac, randomUUID } from 'node:crypto';

export const HOST = 'web.tabbit.ai';

/** 已知的两个 API 域名。顺序即设置页下拉的顺序。 */
export const KNOWN_HOSTS = [
  { host: 'web.tabbit.ai', label: '国际版', verified: true },
  { host: 'web.tabbit.com', label: '国内版', verified: false },
];

/**
 * 归一化用户填的域名：去掉协议、路径、末尾斜杠和端口。
 * 允许用户直接粘贴 `https://web.tabbit.com/` 这种。
 */
export function normalizeHost(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let value = raw.trim();
  if (!value) return '';
  value = value.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/:\d+$/, '');
  if (!/^[a-z0-9.-]+$/i.test(value)) return '';
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(value)) return '';
  return value.toLowerCase();
}
const DEFAULT_SIGN_KEY = 'f8d0e6a73f8d4b1a9c3d2e1f9a4b7c6d';

/**
 * 传输层错误（代理 / TCP / TLS 层面的故障）。
 *
 * ## 为什么要单独标记
 *
 * 账号池曾经把**任何**异常都当成「账号坏了」冷却 30 分钟 —— 代理抖一下，
 * 全部账号被挨个冷却，用户最后看到「没有可用账号（全部禁用/冷却/额度耗尽/登录失效）」，
 * 于是去排查账号；而真正该检查的是代理。传输层故障跟账号毫无关系，
 * 换 100 个账号也一样连不上。所以传输层错误带 `transport: true` 标记，
 * 账号池看到它就**不冷却、不记失败、直接放弃本轮探测**。
 */
export function transportError(message) {
  return Object.assign(new Error(message), { transport: true, code: 'TRANSPORT' });
}

/** 判断一个错误是不是传输层故障（兼容没有标记的历史错误，按消息正则兜底）。 */
export function isTransportError(e) {
  if (!e) return false;
  if (e.transport) return true;
  // 带 HTTP status 的是「响应级」错误 —— 哪怕上游网关的响应正文里含「超时/代理」
  // 等字样（我们有些错误文案会嵌入原始响应片段），那也只是回显，不能判成传输层，
  // 否则限流/额度错误会被洗白、账号换号逻辑被跳过。
  if (Number.isFinite(e.status)) return false;
  return /代理连接失败|代理 CONNECT|TLS 握手|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|socket hang up|fetch failed|请求超时/i.test(
    String(e?.message || ''),
  );
}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36';

/** 通过 HTTP CONNECT 建立到目标主机的 TCP 隧道。 */
function connectViaProxy(proxy, host, port, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(proxy.port, proxy.host, () => {
      sock.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n\r\n`);
    });
    let buf = '';
    const onData = (d) => {
      buf += d.toString('latin1');
      if (!buf.includes('\r\n\r\n')) return;
      sock.removeListener('data', onData);
      clearTimeout(timer);
      const statusLine = buf.split('\r\n')[0];
      if (!/^HTTP\/1\.[01] 200/.test(statusLine)) {
        sock.destroy();
        reject(transportError(`代理 CONNECT 失败（${proxy.host}:${proxy.port}）：${statusLine}`));
        return;
      }
      resolve(sock);
    };
    sock.on('data', onData);
    sock.on('error', (e) => { clearTimeout(timer); reject(transportError(`代理连接失败（${proxy.host}:${proxy.port}）：${e.message}`)); });
    // ⚠️ 这个定时器只用于「建立隧道」阶段。隧道建好后必须 clearTimeout，
    // 否则 15 秒后会把底层 socket 掐掉 —— 而 SSE 长连接正是跑在这条 socket 上。
    // 这个 bug 曾导致：直连短 prompt 能成功（首字节 <15s），
    // 而 DSH 的长 prompt / agentMode 请求（首字节可能 28s+）必然被掐断，
    // 表现为「300 秒内没有返回任何内容」。
    const timer = setTimeout(() => {
      sock.destroy();
      reject(transportError('代理 CONNECT 超时'));
    }, timeoutMs);
  });
}

function decodeBody(headText, buf) {
  const m = /content-encoding:\s*([^\r\n]+)/i.exec(headText);
  const enc = (m ? m[1] : '').trim().toLowerCase();
  try {
    if (enc === 'gzip') return zlib.gunzipSync(buf).toString('utf8');
    if (enc === 'br') return zlib.brotliDecompressSync(buf).toString('utf8');
    if (enc === 'deflate') return zlib.inflateSync(buf).toString('utf8');
    if (enc === 'zstd' && typeof zlib.zstdDecompressSync === 'function') {
      return zlib.zstdDecompressSync(buf).toString('utf8');
    }
  } catch (e) {
    throw new Error(`响应解压失败（${enc}）：${e.message}`);
  }
  return buf.toString('utf8');
}

function dechunk(buf) {
  const out = [];
  let p = 0;
  while (p < buf.length) {
    const e = buf.indexOf('\r\n', p);
    if (e < 0) break;
    const len = parseInt(buf.slice(p, e).toString('latin1'), 16);
    if (!len || Number.isNaN(len)) break;
    out.push(buf.slice(e + 2, e + 2 + len));
    p = e + 2 + len + 2;
  }
  return Buffer.concat(out);
}

export function signHeaders(body, signKey = DEFAULT_SIGN_KEY) {
  const ts = String(Date.now());
  const nonce = randomUUID();
  const bodyHash = createHash('sha256').update(body).digest('hex');
  const sig = createHmac('sha256', signKey).update(`${ts}.${nonce}.${bodyHash}`).digest('hex');
  return { 'x-timestamp': ts, 'x-nonce': sig, 'x-signature': nonce };
}

/** 由账号标识派生一个稳定的 64 位 hex，用作 device_id_hash。 */
export function deriveDeviceHash(seed) {
  return createHash('sha256').update(String(seed || 'tabbit')).digest('hex');
}

/**
 * 一个 Tabbit 账号的会话。
 * 所有请求经 proxy 隧道发出，带该账号的 cookie。
 */
/**
 * trace 采集器：把 SSE 事件流里「这一轮它做了什么」攒成 trace。
 *
 * ## 为什么是独立的工厂函数
 *
 * 这段逻辑原先是内联在 `chat()` 闭包里的，于是测试只能在**自己文件里复制一份**
 * 来跑——测试测的是副本，把生产代码改回 bug 时测试照样全绿。
 * 2026-12-08 就真发生过：`tool_started` 读了一个根本不存在的字段，
 * 而当时的 selftest-trace-capture.mjs 12/12 全过，对这次回归**零约束**。
 *
 * 抽出来之后 `chat()` 和测试调用的是同一个 `createTraceCollector`，
 * 改坏生产代码，`scripts/selftest-trace-capture.mjs` 就会红。
 *
 * @param {Array<{round:number, tools:string[]}>} sink 收集结果写进这个数组（即 result.trace）
 */
export function createTraceCollector(sink) {
  let roundIndex = 0;
  let currentTools = [];
  /** 本段已记过的调用 id */
  let seenToolIds = new Set();
  /** 工具名 → 已记过、还没被无名帧配对掉的「有 id」次数 */
  let idsAwaitingAnon = new Map();
  /** 工具名 → 已记过、还没被 id 配对掉的「无 id」次数 */
  let anonAwaitingId = new Map();

  const bump = (map, key, by) => map.set(key, Math.max(0, (map.get(key) || 0) + by));

  const resetRound = () => {
    currentTools = [];
    seenToolIds = new Set();
    idsAwaitingAnon = new Map();
    anonAwaitingId = new Map();
  };

  /**
   * 收尾当前这一段，把「这段调了什么工具」记进 trace。
   *
   * 为什么要记：Tabbit 的 agent 产品会在一轮请求里反复「思考 → 联网搜索 → 思考 →
   * 再搜索」，最后才输出答案。DSH 这边只看到最后的正文，中间的搜索过程完全不可见，
   * 用户根本不知道它查了几次、查了什么。把段落和工具记下来，至少能如实呈现
   * 「这一轮它做了什么」。
   */
  const flush = () => {
    if (roundIndex === 0) return;
    sink.push({ round: roundIndex, tools: currentTools.slice() });
    resetRound();
  };

  return {
    /** 遇到 assistant_message_started：收尾上一段、开新一段 */
    startRound() {
      flush();
      roundIndex += 1;
    },
    /** 收尾（run_completed / 出错 / 超时都要调，否则最后一段会丢） */
    flush,
    /**
     * 从一个已解析的 SSE 事件里就地采集 trace 信息。
     *
     * **这一层必须留在生产代码里**：字段名（`p.tool_call_name` vs 曾经的
     * `p.tool_name`）正是出过 bug 的地方。如果测试自己写「从帧到采集器」的映射，
     * 那么改坏这里的字段名，测试是发现不了的——实测过，照样 12/12 全绿。
     * 所以测试只负责「构造帧 → 调这个方法 → 断言 sink」。
     *
     * @param {object} o 已 JSON.parse 的 SSE 事件
     */
    consumeEvent(o) {
      if (!o || typeof o !== 'object') return;
      const p = o.payload || {};
      const cp = p.chunk_payload || {};

      if (o.event_type === 'assistant_message_started') {
        this.startRound();
      }

      if (p.chunk_type === 'message_tool_calls' && Array.isArray(cp.tool_calls)) {
        for (const tc of cp.tool_calls) this.recordTool(tc?.function?.name, tc?.id);
      }

      // tool_started 是最可靠的「它真的去调了这个工具」的信号。
      // 字段名在 payload 顶层与 chunk_payload 内层各有一份，实测都带 id。
      if (o.event_type === 'tool_started') {
        this.recordTool(p.tool_call_name || cp.tool_call_name, p.tool_call_id || cp.tool_call_id);
      }

      // run_error / run_completed / run_finished 都要收尾。
      // 2026-12-08 之前只处理了 run_completed，导致出错那一轮 trace 恒为空。
      if (/run_completed|run_finished|run_error/.test(o.event_type || '')) {
        this.flush();
      }
    },
    /**
     * 记一次「这段调用了某工具」，把同一调用的两条上报合并成一次。
     *
     * 为什么需要去重：同一个工具调用会从**两条路**各报一次——
     *   · `chunk_type === 'message_tool_calls'`，id 在 `cp.tool_calls[].id`
     *   · `event_type === 'tool_started'`，id 在 `p.tool_call_id`
     * 实测两者是同一个 id（如 `call_14f4d078…`）。不去重就会把「联网搜索 1 次」
     * 说成「2 次」——比漏报更糟，因为它是凭空多出来的数字。
     *
     * 字段名的坑（真实踩过）：`tool_started` 早期读的是 `p.tool_name`，
     * 而真实帧里**根本没有这个字段**，工具名在 `p.tool_call_name` 与
     * `cp.tool_call_name`。写错时这行是死代码，不报错也不生效。
     *
     * 没有 id 的帧：真伪从单帧分不出来，所以用「无名帧与 id 互相配对」的办法，
     * 两种到达顺序都不会重复计数，真正独立的两次也都留得下。
     *
     * @param {string|undefined} name 工具名
     * @param {string|undefined} id   调用 id
     */
    recordTool(name, id) {
      if (!name) return;
      const tool = String(name);
      if (id) {
        const key = `id:${id}`;
        if (seenToolIds.has(key)) return;          // 同 id 重复上报
        seenToolIds.add(key);
        if ((anonAwaitingId.get(tool) || 0) > 0) {
          bump(anonAwaitingId, tool, -1);          // 认领先到的无名帧，同一调用
          return;
        }
        bump(idsAwaitingAnon, tool, +1);
        currentTools.push(tool);
        return;
      }
      // 无 id
      if ((idsAwaitingAnon.get(tool) || 0) > 0) {
        bump(idsAwaitingAnon, tool, -1);           // 它就是那个有 id 调用的另一条上报
        return;
      }
      bump(anonAwaitingId, tool, +1);
      currentTools.push(tool);
    },
  };
}

export class TabbitSession {
  constructor({ cookie, proxy, signKey, deviceSeed, host }) {
    if (!cookie) throw new Error('缺少 cookie');
    this.cookie = cookie;
    this.proxy = proxy || { host: '127.0.0.1', port: 7897 };
    this.signKey = signKey || DEFAULT_SIGN_KEY;
    // API 域名。国际版 web.tabbit.ai，国内版 web.tabbit.com。
    // 实测两者对 POST /api/v3/chat/rooms 的未登录响应逐字相同（401 {"message":"请先登录"}），
    // 所以同一套协议大概率通用——但国内版没有账号可测，标记为未验证。
    this.host = normalizeHost(host) || HOST;
    this.deviceHash = deriveDeviceHash(deviceSeed || cookie.slice(-64));
    this.userId = this.#extractUserId(cookie);
  }

  #extractUserId(cookie) {
    const m = /(?:^|;\s*)user_id=([^;]+)/.exec(cookie);
    return m ? m[1].trim() : undefined;
  }

  #baseHeaders(extra) {
    // 曾经这里写死了 `x-req-ctx: MS4yNC4xMSgxMDEyNDAxMSk=`（= 1.24.11(10124011)）。
    // 2026-12-22 实测：服务端**不校验**这个头 —— 不带、乱填、旧版本值，
    // `/proxy/v1/model_config/models` 都返回 200；POST /api/v3/chat/rooms 也照样 401。
    // 而且去 Tabbit 2.0.50 的二进制里搜不到构建号，没法从本机推断出新值来。
    // 与其继续发一个过期的假指纹，不如不发。
    return Object.assign(
      {
        Host: this.host,
        'User-Agent': UA,
        Accept: 'application/json',
        'Accept-Encoding': 'gzip, br',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        Origin: `https://${this.host}`,
        Referer: `https://${this.host}/newtab`,
        'sec-ch-ua': '"Not-A.Brand";v="99", "Tabbit";v="157", "Chromium";v="157"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"Windows"',
        Cookie: this.cookie,
      },
      extra
    );
  }

  /**
   * 一次性请求（非流式）。
   *
   * 超时三段全部有界且可清理（2026-12-26）：
   *   · CONNECT 隧道 —— connectTimeoutMs（默认 15s）
   *   · TLS 握手   —— tlsTimeoutMs（默认 10s）。旧代码这里**完全没有超时**：
   *     CONNECT 通了但 TLS 卡住会永久挂起，曾把 DSH 启动的 60 秒预算整个吃光。
   *   · 响应       —— timeoutMs（默认 60s）。旧代码超时用 **resolve**：
   *     走到「无头部结束标记」分支，把真实原因掩盖成「响应格式异常」，
   *     而且 setTimeout 从不清理（定时器挂满 60 秒）。
   * 任何一段失败都会 destroy 底层 socket 并 reject 带 transport 标记的错误。
   */
  async request(method, path, { headers, body, timeoutMs = 60000, connectTimeoutMs, tlsTimeoutMs = 10000 } = {}) {
    const raw = await connectViaProxy(this.proxy, this.host, 443, connectTimeoutMs);
    let sock;
    const chunks = []; // 声明在 try 外：下面的解析段（Buffer.concat）也要用它
    try {
      sock = tls.connect({ socket: raw, servername: this.host });
      await new Promise((res, rej) => {
        const timer = setTimeout(() => {
          sock.destroy();
          rej(transportError(`TLS 握手超时（${tlsTimeoutMs} ms）`));
        }, tlsTimeoutMs);
        sock.once('secureConnect', () => { clearTimeout(timer); res(); });
        sock.once('error', (e) => { clearTimeout(timer); rej(transportError(`TLS 握手失败：${e.message}`)); });
      });

      const h = this.#baseHeaders(Object.assign({ Connection: 'close' }, headers));
      if (body) h['Content-Length'] = Buffer.byteLength(body);
      let head = `${method} ${path} HTTP/1.1\r\n`;
      for (const [k, v] of Object.entries(h)) head += `${k}: ${v}\r\n`;
      head += '\r\n';
      sock.write(head);
      if (body) sock.write(body);

      await new Promise((res, rej) => {
        const timer = setTimeout(() => {
          sock.destroy();
          // responseTimeout：与连接建立失败区分开 —— 此时 CONNECT/TLS 都已成功，
          // 服务端可达，只是这次响应慢。账号池看到它**不判死整轮**（别的账号
          // 可能正常），只是不冷却这个账号（慢不一定是账号的错）。
          rej(Object.assign(
            transportError(`请求超时（${timeoutMs} ms 内未收到完整响应）`),
            { responseTimeout: true },
          ));
        }, timeoutMs);
        sock.on('data', (c) => chunks.push(c));
        sock.on('end', () => { clearTimeout(timer); res(); });
        sock.on('error', (e) => { clearTimeout(timer); rej(transportError(`连接错误：${e.message}`)); });
      });
    } catch (e) {
      try { sock?.destroy(); } catch { /* 已经死了 */ }
      try { raw.destroy(); } catch { /* 已经死了 */ }
      throw e;
    }
    sock.destroy();

    const all = Buffer.concat(chunks);
    const sep = all.indexOf('\r\n\r\n');
    if (sep < 0) throw new Error('响应格式异常（无头部结束标记）');
    const headText = all.slice(0, sep).toString('latin1');
    let bodyBuf = all.slice(sep + 4);
    if (/transfer-encoding:\s*chunked/i.test(headText)) bodyBuf = dechunk(bodyBuf);
    const status = parseInt(headText.split(' ')[1], 10);
    return { status, head: headText, text: decodeBody(headText, bodyBuf) };
  }

  async json(method, path, opts) {
    const r = await this.request(method, path, opts);
    let data = null;
    try { data = JSON.parse(r.text); } catch { /* 保留原始文本 */ }
    return { status: r.status, data, text: r.text };
  }

  async listModels(opts = {}) {
    // 注意：这个端点是**公开的**，不需要鉴权（实测：任意 cookie 甚至空 cookie 都能拿到）。
    // 因此它不能用来判断账号是否有效 —— 健康检查必须用 quota() 或真实发消息。
    // opts 透传 request()（connectTimeoutMs / timeoutMs）：启动期的轻量拉取用它压缩预算。
    const r = await this.json('GET', '/proxy/v1/model_config/models?a=0&scene=chat', opts);
    if (r.status !== 200 || !r.data) throw new Error(`拉模型列表失败（HTTP ${r.status}）`);
    return (r.data.models || []).map((m) => ({
      key: m.model_key,
      id: m.display_name,
      name: m.display_name,
      access: m.model_access_type,
      supportsImages: !!m.supports_images,
      supportsTools: !!m.supports_tools,
      supportsThinking: !!m.support_thinking,
      description: m.description || '',
      multiplier: m.display_multiplier,
      // 以下字段用于「模型迭代感知」：
      sunsetSoon: !!m.sunset_soon,        // 即将下线
      label: m.display_label || null,     // "New" 等运营标签
      createdAt: m.created_at || null,    // 上线时间，可判断新旧
      series: m.model_series?.label || null,
    }));
  }

  /** 同 listModels，语义更明确的别名（供账号池的可用性视图使用）。 */
  async modelCatalog() {
    return this.listModels();
  }

  /**
   * 健康检查：确认这个账号的登录态真的有效。
   * 用 quota 端点（需要鉴权，失效会拿不到 user_id 或返回非 200）。
   *
   * @param {number} [timeoutMs] 单次探测预算。账号池批量探测时传短值
   *   （如 8s），避免一个挂死的账号吃掉整轮预算。
   */
  async healthCheck(timeoutMs = 15000) {
    if (!this.userId) {
      throw Object.assign(new Error('cookie 里没有 user_id，登录态不完整'), { status: 401 });
    }
    const r = await this.json('GET', `/api/commerce/quota/v1/usage?user_id=${encodeURIComponent(this.userId)}`, { timeoutMs });
    if (r.status === 401 || r.status === 403) {
      throw Object.assign(new Error(`登录态已失效（HTTP ${r.status}）`), { status: r.status });
    }
    if (r.status !== 200 || !r.data || !r.data.user_id) {
      throw Object.assign(new Error(`额度接口异常（HTTP ${r.status}）`), { status: r.status });
    }
    // 确认返回的 user_id 与 cookie 里的一致（防止 cookie 串号）
    if (r.data.user_id !== this.userId) {
      throw Object.assign(new Error('cookie 的 user_id 与服务端不一致'), { status: 401 });
    }
    return true;
  }

  async quota(timeoutMs = 15000) {
    if (!this.userId) return null;
    const r = await this.json('GET', `/api/commerce/quota/v1/usage?user_id=${encodeURIComponent(this.userId)}`, { timeoutMs });
    if (r.status !== 200 || !r.data) return null;
    const d = r.data;
    const pct = typeof d.usage_percentage === 'string' ? parseFloat(d.usage_percentage) : d.usage_percentage;
    return {
      userId: this.userId,
      usagePercent: Number.isFinite(pct) ? pct : null,
      memberLevel: d.member_level,
      membershipEnd: d.membership_end_time,
      resetHours: d.remaining_reset_hours != null ? Number(d.remaining_reset_hours) : null,
    };
  }

  /** 会员是否仍有效（premium 模型的前提）。 */
  async premiumUsable() {
    const q = await this.quota();
    if (!q) return false;
    if (!['pro', 'max', 'ultra'].includes(String(q.memberLevel || '').toLowerCase())) return false;
    if (!q.membershipEnd) return true;
    const end = new Date(String(q.membershipEnd).replace(/\./g, '-'));
    return !Number.isNaN(end.getTime()) && end.getTime() > Date.now();
  }

  /**
   * 发一条消息，边收 SSE 边回调。
   *
   * agentMode 的选择（实测依据，见 Tabbit协议勘察报告.md 第五节）：
   *   - `false`：普通问题直接返回文本、**不派 subagent**、快一倍（约 10s vs 17s）、
   *     不触发 Tabbit 自己的工具链 → 不额外烧额度。**默认用它。**
   *     代价：涉及"读本机文件/执行命令"时会返回空正文。
   *   - `true`：Tabbit 会派 agent_v2_subagent 走自己的流程，慢，且可能烧额度；
   *     但对"读文件"这类请求能返回一段文本说明。
   *   所以策略是：先用 false，若空正文且检测到工具调用，再用 true 兜底重试。
   *
   * @returns {Promise<{text:string, thinking:string, toolCalls:string[], error?:string}>}
   */
  async chat({ prompt, question, memory, model = 'Default', agentMode = false, thinking = 'on', onDelta, onThinking, signal, timeoutMs = 180000, maxContentBytes = DEFAULT_MAX_CONTENT_BYTES }) {
    // 服务端限制的是**整个请求体字节数**（实测约 20000 字节）。
    // 现在不再发送 metadatas.html_content，所以 content 可以用满预算。
    //
    // memory：DSH 的记忆（USER.md / MEMORY.md）是作为独立的 user 消息注入的
    //   （`source.kind = 'dsh-mnemon'`），由 flatten() 单独挑出来放在这里。
    //   它会被**优先保留**，因为它比对话历史更重要 —— 用户明确要求
    //   "让 Tabbit 知道我的记忆"。
    // question：截断时必须保住，否则模型看不到问题。
    let safePrompt = truncatePrompt(prompt, maxContentBytes, question, memory);
    let wasTruncated = safePrompt.length !== prompt.length;

    // 最后一道保险：如果截断后请求体仍超上限，按实际字节再收一次。
    if (Buffer.byteLength(safePrompt, 'utf8') > maxContentBytes) {
      safePrompt = truncatePrompt(safePrompt, Math.floor(maxContentBytes * 0.85), question, memory);
      wasTruncated = true;
    }

    // ① 建房间
    const created = await this.json('POST', '/api/v3/chat/rooms', {
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (created.status === 401 || created.status === 403) {
      // 登录态问题必须翻译成人话，并带上 status 让账号池能判定"该换号了"。
      //
      // 触发场景很常见：用户在 Tabbit 浏览器里退出了登录（或换了账号），
      // 插件存的 cookie 立刻失效。上游只回一个 `LOGIN_INVALIDATED`，
      // 直接抛给用户等于什么都没说。
      const raw = String(created.text || '');
      const invalidated = /LOGIN_INVALIDATED/i.test(raw);
      const error = new Error(
        invalidated
          ? 'Tabbit 登录态已失效（LOGIN_INVALIDATED）。通常是你在 Tabbit 浏览器里退出了登录、或 cookie 被轮换。' +
            '请在 DSH 里打开「设置 → Tabbit」，点「从 Tabbit 导入」重新导入；如果你有多个账号，也可以在设置页切换到仍然有效的那个。'
          : `Tabbit 拒绝了请求（HTTP ${created.status}）。请确认账号仍然登录，必要时在「设置 → Tabbit」重新导入。原始响应：${raw.slice(0, 200)}`,
      );
      error.status = created.status;
      error.code = invalidated ? 'LOGIN_INVALIDATED' : 'AUTH_REJECTED';
      throw error;
    }
    if (created.status !== 200 || !created.data?.room_id) {
      throw new Error(`建房间失败（HTTP ${created.status}）：${String(created.text).slice(0, 200)}`);
    }
    const roomId = created.data.room_id;

    // ② 连 SSE（带签名）
    const joinBody = JSON.stringify({
      page_instance_id: randomUUID(),
      device_id_hash: this.deviceHash,
      surface: 'session',
      last_event_id: null,
    });
    const jh = signHeaders(joinBody, this.signKey);
    const raw = await connectViaProxy(this.proxy, this.host, 443);
    const sock = tls.connect({ socket: raw, servername: this.host });
    // TLS 握手必须有超时（旧代码会永久挂起）。注意：**只**给握手加 ——
    // SSE 的响应不设总超时（长回答实测可达 10 分钟，超时/取消逻辑在下面单独处理）。
    await new Promise((res, rej) => {
      const timer = setTimeout(() => {
        sock.destroy();
        rej(transportError('TLS 握手超时（10 s）'));
      }, 10000);
      sock.once('secureConnect', () => { clearTimeout(timer); res(); });
      sock.once('error', (e) => { clearTimeout(timer); rej(transportError(`TLS 握手失败：${e.message}`)); });
    });
    const joinHeaders = this.#baseHeaders({
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Content-Length': Buffer.byteLength(joinBody),
      // 注意：SSE 必须保持连接，不能用 Connection: close —— 否则流会被提前关闭，
      // 正文全部丢失（实测：Default 模型 308s 超时、正文为空）。
      Connection: 'keep-alive',
      ...jh,
    });
    let head = `POST /api/v3/chat/rooms/${roomId}/join HTTP/1.1\r\n`;
    for (const [k, v] of Object.entries(joinHeaders)) head += `${k}: ${v}\r\n`;
    head += '\r\n';
    sock.write(head);
    sock.write(joinBody);

    const result = { text: '', thinking: '', toolCalls: [], error: undefined, truncated: wasTruncated, trace: [] };
    /**
     * trace 采集器。
     *
     * **为什么抽成模块级函数而不是内联**：它原来写在 `chat()` 闭包里，于是
     * `scripts/selftest-trace-capture.mjs` 只能在测试里**复制一份**逻辑来跑——
     * 测试测的是副本，把生产代码改回 bug 时测试照样全绿，等于没有回归保护
     * （这个坑真实发生过，见下面 recordTool 的注释）。
     * 现在 `chat()` 和测试调用的是**同一个** createTraceCollector，改坏生产代码测试就会红。
     */
    const trace = createTraceCollector(result.trace);
    let raw_ = '';
    let headerDone = false;
    let joinStatus = null;
    let finished = false;
    let resolveFinished;
    const finishedPromise = new Promise((r) => { resolveFinished = r; });

    const handleBlock = (block) => {
      let data = '';
      for (const ln of block.split('\n')) if (ln.startsWith('data:')) data += ln.slice(5).trim();
      if (!data) return;
      let o;
      try { o = JSON.parse(data); } catch { return; }
      const p = o.payload;
      if (!p) return;
      const cp = p.chunk_payload || {};

      // 采集「这一轮做了什么」。字段名与去重规则都在采集器里，别在这里复制一份。
      //
      // 注：这里原本还有一个 `onEvent` 回调，把每个事件的骨架交给上层做进度提示。
      // 但它从未接上任何调用方（全仓库零处传入），而它想提供的信息现在已经由
      // trace（段落 + 工具 + 搜索次数）以**更可靠**的方式给出——trace 有测试覆盖，
      // onEvent 没有。留一个声明了却没人用、也没人测的接口，只会让后来人以为
      // 「进度提示已经做好了」。
      // 真要做实时进度，应当基于 trace 的事件做，并同时补测试；届时再加参数。
      trace.consumeEvent(o);

      // 正文可能出现在三个地方，必须都读：
      //   ① chunk_payload.content      —— 普通对话（agentMode=false）
      //   ② chunk_payload.delta        —— 部分增量帧
      //   ③ agent_message.data.content —— **agentMode=true 时正文在这里**
      //
      // 第 ③ 条是踩过的坑：agentMode=true 时，Tabbit 会走它自己的 agent 流程，
      // 正文通过 `agent_v2_streaming_content` 事件放在 payload.agent_message.data.content，
      // 而 chunk_payload 只带工具调用的碎片。早期版本只读 ①②，导致
      // 「明明有回答却返回空内容」。
      if (cp.content) { result.text += cp.content; onDelta?.(cp.content); }
      if (cp.delta) { result.text += cp.delta; onDelta?.(cp.delta); }
      if (cp.reasoning_content) { result.thinking += cp.reasoning_content; onThinking?.(cp.reasoning_content); }

      const agentMsg = p.agent_message;
      if (agentMsg && agentMsg.data) {
        const d = agentMsg.data;
        // 这两种帧的语义不同，绝不能都追加：
        //   - 带 delta 的增量帧：只取 delta
        //   - 不带 delta 的整帧：取 content，且**整段覆盖**（不是追加）
        //
        // 早期实现两种都追加，导致正文重复（"我是 Tabbit…我是 Tabbit…"）。
        if (typeof d.delta === 'string' && d.delta) {
          result.text += d.delta;
          onDelta?.(d.delta);
        } else if (typeof d.content === 'string' && d.content) {
          // 整帧：如果它比已收到的更长，就以它为准（整帧是权威的完整内容）
          if (d.content.length > result.text.length) {
            const fresh = d.content.slice(result.text.length);
            if (fresh) {
              result.text = d.content;
              onDelta?.(fresh);
            }
          }
        }
        if (typeof d.reasoning_content === 'string' && d.reasoning_content) {
          // 思考内容同样做「整帧覆盖」判断，避免重复
          if (d.reasoning_content.length > result.thinking.length) {
            result.thinking = d.reasoning_content;
            onThinking?.(d.reasoning_content);
          }
        }
      }

      if (p.chunk_type === 'message_tool_calls' && Array.isArray(cp.tool_calls)) {
        for (const tc of cp.tool_calls) {
          const name = tc?.function?.name;
          if (name && !result.toolCalls.includes(name)) result.toolCalls.push(name);
        }
      }
      if (p.chunk_type === 'message_tool_call_delta' && cp.tool_call_name) {
        if (!result.toolCalls.includes(cp.tool_call_name)) result.toolCalls.push(cp.tool_call_name);
      }
      const et = o.event_type || '';
      if (et === 'run_error') {
        result.error = JSON.stringify(p).slice(0, 400);
        // 注意：收尾（flush）由上面的 trace.consumeEvent() 负责，它已覆盖 run_error。
        // **这里不要再 flush**——多推进一段会让用户看到「第 1 段」出现两遍，
        // 且自相矛盾（既联网搜索又直接作答）。2026-12-09 实测复现过。
        finished = true; resolveFinished();
      }
      if (/run_completed|run_finished/.test(et)) {
        // 同上：收尾归 consumeEvent。这里只管结束等待。
        finished = true; resolveFinished();
      }
    };

    sock.on('data', (c) => {
      raw_ += c.toString('utf8');
      if (!headerDone) {
        const sep = raw_.indexOf('\r\n\r\n');
        if (sep < 0) return;
        joinStatus = parseInt(raw_.split(' ')[1], 10);
        raw_ = raw_.slice(sep + 4);
        headerDone = true;
        if (joinStatus !== 200) { finished = true; resolveFinished(); }
      }
      let idx;
      while ((idx = raw_.indexOf('\n\n')) >= 0) {
        const block = raw_.slice(0, idx);
        raw_ = raw_.slice(idx + 2);
        handleBlock(block);
      }
    });
    sock.on('end', () => { finished = true; resolveFinished(); });
    // socket 被 destroy 时只触发 'close'，不触发 'end'。
    // 不监听 'close' 的话，连接意外断开会让 finished 永远为 false，
    // 一直干等到 timeoutMs（表现为「N 秒内没有返回任何内容」）。
    sock.on('close', () => {
      if (!finished) {
        // 已收到内容就当正常结束；没收到才是错误
        if (!result.text.trim() && !result.error) {
          result.error = 'SSE 连接在收到任何内容前被关闭';
        }
        finished = true;
        resolveFinished();
      }
    });
    sock.on('error', (e) => { result.error = `SSE 连接错误：${e.message}`; finished = true; resolveFinished(); });

    // 等 SSE 就绪
    for (let i = 0; i < 40 && !headerDone; i++) await new Promise((r) => setTimeout(r, 100));
    if (joinStatus !== 200) {
      sock.destroy();
      throw new Error(`/join 失败（HTTP ${joinStatus}）`);
    }

    // ③ 发消息（unique-uuid，绝不带签名）
    const runBody = JSON.stringify({
      client_run_id: 'tab_' + randomUUID(),
      client_message_id: 'tab_' + randomUUID(),
      agent_plan_mode_enabled: true,
      input_payload: {
        task_name: 'chat',
        content: safePrompt,
        parent_message_id: null,
        selected_model: model,
        references: [],
        // metadatas.html_content 会把你说的内容再复制一份，
        // 而服务的限制是**整个请求体字节数**（约 20KB）。
        // 实测：去掉 html_content 后接口照常工作，等于把可用容量翻倍。
        page_info_list: [],
        is_mobile: false,
        agent_mode: agentMode,
        thinking,
      },
    });
    const run = await this.json('POST', `/api/v3/chat/rooms/${roomId}/runs`, {
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'unique-uuid': randomUUID(),
      },
      body: runBody,
    });
    if (run.status !== 200) {
      sock.destroy();
      throw new Error(`/runs 失败（HTTP ${run.status}）：${String(run.text).slice(0, 200)}`);
    }

    // ④ 等结束
    //
    // 超时处理有两个必须区分的情况（实测教训）：
    //   - **已经在产出内容、但还没写完**：不能当成失败。实测长文回答可能跑
    //     5-10 分钟（两次测试分别是 308s 和 608s），而插件默认超时较短。
    //     这时如果直接报错，用户会以为模型坏了，其实只是还没写完。
    //     正确做法：把已收到的部分当作「部分结果」返回，并标注超时。
    //   - **一个字节都没收到**：这才是真的失败。
    //
    // ⚠️ 关于 DSH 的 AbortSignal：
    // DSH 会在某些时机 abort（用户点停止、切模型、会话被回收等）。
    // 如果这时我们已经收到了内容，**不能当作失败丢掉** —— 那样用户会看到
    // 「返回了空内容」，而实际上模型已经答了一半。
    const onAbort = () => { finished = true; resolveFinished(); };
    signal?.addEventListener?.('abort', onAbort, { once: true });
    const timedOut = await Promise.race([
      finishedPromise.then(() => false),
      new Promise((r) => setTimeout(() => r(true), timeoutMs)),
    ]);
    signal?.removeEventListener?.('abort', onAbort);
    sock.destroy();

    if (signal?.aborted) {
      if (result.text.trim()) {
        // 被取消但已有内容：当作部分结果返回，别丢掉已经答出来的东西
        result.partial = true;
        result.cancelled = true;
        result.note =
          `本次回答被中断（已收到 ${result.text.length} 字符）。常见原因：你点了停止、切换了模型，或会话被回收。`;
        return result;
      }
      throw new Error('aborted');
    }

    if (timedOut && !finished) {
      // 超时也要收尾，理由同 run_error：超时轮次正好最需要「它做了什么」。
      trace.flush();
      if (result.text.trim()) {
        // 有内容：作为部分结果返回，不报错
        result.partial = true;
        result.timeoutMs = timeoutMs;
        result.note =
          `回答在 ${Math.round(timeoutMs / 1000)} 秒时被截断（已收到 ${result.text.length} 字符）。` +
          `Tabbit 的长回答可能需要更久，可在设置里调大 timeoutSeconds。`;
      } else {
        result.error = `Tabbit 在 ${Math.round(timeoutMs / 1000)} 秒内没有返回任何内容（超时）`;
      }
    }
    return result;
  }
}

/**
 * Tabbit 单次请求的**请求体字节上限**。
 *
 * ## 这段注释记录了三次错误的排查过程，值得保留
 *
 * **错误一**：以为有「2 万字符」硬上限。依据是测到 25000 字符时返回
 * `429 code 492`。后来做矩阵实验发现：那次恰好是缺 `unique-uuid` 头，
 * 与长度无关。
 *
 * **错误二**：以为「没有上限」（因为 120 万字符的测试通过了）。其实那个测试
 * 用的是 `s.chat()`，而 `chat()` 内部有截断 —— 根本没把完整内容发出去。
 *
 * **错误三（本方法修复的）**：截断按「字符」算，但真实限制是「字节」。
 * 中文 UTF-8 是 3 字节/字，所以 120000 字符 = 360000 字节，
 * 超了上限 18 倍。
 *
 * ## 实测的真实边界
 *
 * 二分测试（纯 ASCII 请求体）：
 *   19,950 字节 → 200 OK
 *   21,106 字节 → 429 code 492
 *
 * 所以上限约 **20,000 字节的整个请求体**（不是 content 字段，是整个 JSON）。
 * 换算：
 *   - 纯中文：约 6,600 汉字
 *   - 纯英文：约 20,000 字符
 *   - 中英混合：介于两者之间
 *
 * ## 所以这里按字节截断
 *
 * 留出余量：请求体除 content 外还有约 400 字节的结构开销（含 html_content
 * 那份副本），所以 content 预算取 18,000 字节。
 */
export const MAX_BODY_BYTES = 20000;
/**
 * content 字段可用的字节预算。
 *
 * 实测（去掉 html_content 后，纯 ASCII 二分）：
 *   20,555 字节请求体 → 200 OK
 *   20,886 字节请求体 → 429 code 492
 *
 * 请求体里除 content 外还有约 320 字节结构开销，所以 content 可用约 20,235 字节。
 * 取 19,000 留约 1.2KB 安全余量（中文按 UTF-8 3 字节/字，边界上可能有波动）。
 *
 * 换算：
 *   - 纯中文：约 6,300 汉字
 *   - 纯英文：约 19,000 字符
 */
export const DEFAULT_MAX_CONTENT_BYTES = 19000;

/**
 * 按**字节**截断 prompt，保证整个请求体不超上限，同时**保证提问不丢**。
 *
 * ## 为什么必须显式传 question
 *
 * 这个函数曾两次修错，都是因为"想从文本里猜出哪个是用户的提问"：
 *   - 第一版：按 head 45% / tail 50% 砍中间 → 提问正好落在被砍的中间。
 *   - 第二版：用 `lastIndexOf('[用户]')` 找提问 → 但调用方在末尾追加的
 *     引导句也用 `[用户]` 前缀，命中的是引导句。
 * 结果都一样：Model 收到的是一大段系统指令 + "请直接回复"，
 * 完全不知道用户问了什么，只能回一句"已了解"或干脆空 —— 这就是
 * "返回空内容"的真正原因（A/B 实测：提问被砍时回 22-30 字符的敷衍话；
 * 提问保住时正常回 280-320 字符）。
 *
 * 所以现在由调用方把 `question` 显式传进来，不再猜。
 *
 * ## 截断结构
 *
 *     memory（DSH 的记忆，优先保留，最多占 40% 预算）
 *     head（system 指令 + 早期历史，按剩余预算尽量多留）
 *     （以上为较早的对话记录，以下继续）
 *     [用户]
 *     question（完整保留，永不截断，除非它自己就超预算）
 *     <note>请基于以上对话直接回复，不要复述历史。</note>
 *
 * @param {string} prompt 完整拍平文本
 * @param {number} maxBytes 字节预算
 * @param {string} [question] 最后一条用户提问的正文（强烈建议传）
 * @param {string} [memory] DSH 的记忆内容（用户要求让 Tabbit 知道）
 */
export function truncatePrompt(prompt, maxBytes = DEFAULT_MAX_CONTENT_BYTES, question = '', memory = '') {
  const size = Buffer.byteLength(prompt, 'utf8');
  const memBytes = Buffer.byteLength(memory || '', 'utf8');
  if (size <= maxBytes && memBytes === 0) return prompt;

  const note = '<note>请基于以上对话直接回复，不要复述历史。</note>';
  const qText = question && question.trim() ? question.trim() : '';
  const tail = qText ? `\n\n[用户]\n${qText}\n\n${note}` : `\n\n${note}`;
  const tailBytes = Buffer.byteLength(tail, 'utf8');

  // 记忆段：最多占 40% 预算，超了就截断记忆本身（记忆是"大概"就够了）
  let memoryBlock = '';
  if (memory && memory.trim()) {
    const memBudget = Math.floor(maxBytes * 0.4);
    let m = `[关于用户]\n${memory.trim()}`;
    if (Buffer.byteLength(m, 'utf8') > memBudget) {
      let ratio = memBudget / Buffer.byteLength(m, 'utf8');
      m = m.slice(0, Math.floor(m.length * ratio * 0.9));
      let guard = 0;
      while (Buffer.byteLength(m, 'utf8') > memBudget && guard++ < 20) {
        m = m.slice(0, Math.floor(m.length * 0.9));
      }
      m += '\n[...记忆较长，已截断]';
    }
    memoryBlock = m + '\n\n';
  }
  const memoryBytes = Buffer.byteLength(memoryBlock, 'utf8');

  // 提问本身就超预算：只保住提问
  if (tailBytes + memoryBytes >= maxBytes) {
    const budget = Math.floor(maxBytes * 0.92);
    let keep = tail;
    let guard = 0;
    while (Buffer.byteLength(keep, 'utf8') > budget && guard++ < 30) {
      keep = keep.slice(Math.ceil(keep.length * 0.08));
    }
    return `${memoryBlock}${keep}`;
  }

  const markerReserve = 80;
  const headBudget = maxBytes - tailBytes - memoryBytes - markerReserve;

  // 去掉 prompt 里「提问本身」和「引导句」的重复部分，只留前面的历史
  let headSource = prompt;
  if (qText) {
    const qi = prompt.lastIndexOf(qText);
    if (qi > 0) headSource = prompt.slice(0, qi);
  }
  // 再剥掉源文本末尾可能已有的旧引导句
  headSource = headSource.replace(/\[用户\]\s*请基于以上对话直接回复，不要复述历史。\s*$/m, '');
  headSource = headSource.replace(/<note>请基于以上对话直接回复，不要复述历史。<\/note>\s*$/m, '');

  let head = headSource.trimEnd();
  if (Buffer.byteLength(head, 'utf8') > headBudget) {
    let ratio = headBudget / Buffer.byteLength(head, 'utf8');
    head = head.slice(0, Math.floor(head.length * ratio * 0.9));
    let guard = 0;
    while (Buffer.byteLength(head, 'utf8') > headBudget && guard++ < 20) {
      head = head.slice(0, Math.floor(head.length * 0.92));
    }
    // ⚠️ 标记要「不显眼」。
    // 早期用 `...[中间省略约 N 字符]...`，实测模型看到会回
    // "由于之前的对话内容已被省略，我目前没有可以依据的上下文" ——
    // 它把注意力放在了"历史丢了"上，而不是回答用户的问题。
    // 现在改成一个中性的分隔提示，不再强调"省略了多少"。
    return `${memoryBlock}${head}\n\n（以上为较早的对话记录，以下继续）\n\n${tail}`;
  }
  return memoryBlock + head + tail;
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * 带降级的对话：
 *   ① agentMode=false（快、不烧额外额度）→ 有正文就直接返回
 *   ② 空正文 / 超时 / 走了工具链 → agentMode=true 再试一次
 *   ③ 仍空 → 返回带 error 的结果，绝不把空字符串伪装成正常回答
 *
 * 关于「超时也重试」：实测 agentMode=false 首字节通常 <15s，而
 * agentMode=true 因为要起远端 sandbox，首字节可能 28s+。但前者也可能
 * 因为上游抖动而卡住。既然已经失败了，再试一次另一种模式是合理的，
 * 不能因为「第一次是超时」就直接放弃 —— 那等于把一个本来可能成功的路堵死。
 */
export async function chatWithFallback(session, opts) {
  const first = await session.chat({ ...opts, agentMode: false });
  if (first.text.trim()) return first;
  if (opts.signal?.aborted) throw new Error('aborted');

  const timedOut = /超时|timeout|没有返回任何内容/i.test(first.error || '');
  const shouldRetry = first.toolCalls.length > 0 || !first.error || timedOut;
  if (!shouldRetry) return first;

  const second = await session.chat({ ...opts, agentMode: true });
  if (second.text.trim()) return second;

  return {
    ...second,
    error:
      second.error ||
      (second.toolCalls.length
        ? `Tabbit 内部 agent 走了自己的工具链（${[...new Set(second.toolCalls)].join(', ')}），没有返回文本。` +
          `这是 Tabbit 自身 agent 流程的行为：涉及读本机文件/执行命令时，它不会把结果交回兼容接口。`
        : 'Tabbit 返回了空内容（可能是内容审查或上游异常）。'),
  };
}
