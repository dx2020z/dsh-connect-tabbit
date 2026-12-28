// DSH Connect Tabbit —— Host 插件入口。
//
// 把 Tabbit Browser 的内置模型接成 DSH 的一个 provider 路由（默认 `tabbit`）。
//
// 实现选择：直接实现 `LlmAdapter`，而不是走 pi-ai 的 loopback shim。
// 理由（实测 + 源码核实）：
//   1. Tabbit 的能力面很窄：纯文本、无 tool calling、无图片。
//   2. pi-ai 的 PiAiAdapter 配置面很大（profiles/auth/catalog/compat），
//      为了一个"只会吐文本"的后端去构造它，是净负担。
//   3. 自己实现只要 ~150 行，且每个行为都可解释、可测。
//
// 能力边界（务必如实告知用户，不要假装支持）：
//   - 不支持 tool calling：Tabbit 是 agent 产品，会截走工具调用。
//     因此 `stream()` 永不产出 tool-call 块，finish 永远是 'stop'。
//   - 不支持图片输入：会以文字占位符代替。

import Schema from '@deepseek-ai/schemastery';
import { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm';
import { AccountPool } from './account-pool.js';
import { chatWithFallback, TabbitSession, HOST, KNOWN_HOSTS, normalizeHost, isTransportError } from './tabbit-client.js';
import { importFromTabbit, readCookies, masterKeyFromLocalState, listProfiles } from './cookie-import.js';
import { loadStore, saveStore } from './store.js';
import { ConcurrencyGate, retryOnRateLimit, isRateLimited } from './rate-limit.js';
import { loadModelCache, saveModelCache, shouldAcceptCatalog } from './model-cache.js';
import {
  shouldAttemptRecovery,
  isAuthFailure,
  matchAccountForImport,
  applyImportedCookie,
} from './auth-recovery.js';
import { probeCredential, verificationStamp, readVerification, isVerificationStale } from './credential-check.js';
import { loginInIsolatedWindow } from './login-window.js';
import {
  openAccountWindow,
  closeAccountWindow,
  closeAllWindows,
  listRunning,
  windowState,
} from './browser-window.js';
import { soundsMeta } from './meta-detect.js';
import { detectEnvironment } from './detect-environment.js';
import { expandFileAttachments } from './file-attachments.js';

export const name = 'dsh-connect-tabbit';
export const inject = ['llm'];

const PROVIDER = 'tabbit';

export const Config = Schema.object({
  proxyHost: Schema.string().default('127.0.0.1').description('HTTP 代理地址（Tabbit 必须经代理访问）'),
  proxyPort: Schema.number().default(7897).description('HTTP 代理端口'),
  strategy: Schema.union(['balanced', 'quota-first', 'sticky'])
    .default('sticky')
    .description('选号策略：sticky 固定当前账号 / quota-first 额度多的优先 / balanced 失败少的优先'),
  defaultModel: Schema.string().default('Default').description('默认模型（Default 不扣额度）'),
  cooldownMinutes: Schema.number().default(30).description('触发限流/额度耗尽后，该账号冷却多少分钟'),
  timeoutSeconds: Schema.number()
    .default(300)
    .description(
      '单次请求超时（秒）。实测 Tabbit 的长回答可能需要 5-10 分钟（测到 308s 和 608s 仍在写），' +
      '默认 300 秒。超时时若已收到部分内容，会把内容作为「部分结果」返回而不是报错'
    ),
  contextWindowTokens: Schema.number()
    .default(200000)
    .description(
      '向 DSH 声明的上下文窗口（token）。必须【足够大】，否则 DSH 会频繁触发压缩，' +
      '而会话本身的固定开销压不掉，就会报「no safe compaction range」。' +
      '真正不能超的 Tabbit 单轮上限由插件内部截断负责，与这个值无关。默认 200000'
    ),
  maxOutputTokens: Schema.number()
    .default(32000)
    .description('单次回复预留的 token 数。它从上下文窗口里扣除，影响 DSH 的压缩阈值'),
  maxContentBytes: Schema.number()
    .default(19000)
    .description(
      '单次发送给 Tabbit 的 content 字节上限。实测服务的限制是【整个请求体约 20KB 字节】，' +
      '与字符数无关（中文 UTF-8 是 3 字节/字，约合 6300 汉字）。默认 19000'
    ),
  maxConcurrentRequests: Schema.number()
    .default(2)
    .description(
      '同时向 Tabbit 发出的最大请求数。实测并发 3 个以内正常、5 个会触发「操作过于频繁」。' +
      '留 2 是为了给你自己用 Tabbit 浏览器提问留出余量。超出的请求会排队而不是失败'
    ),
  rateLimitRetries: Schema.number()
    .default(3)
    .description('被限流后的最大重试次数。实测限流约 10 秒恢复，退避从 8 秒起'),
  readFileAttachments: Schema.boolean()
    .default(true)
    .description(
      '是否把你在 DSH 里 @ 的文件读出来、把内容发给 Tabbit。' +
      '开启后 Tabbit 就能"看到"文件内容（它自己不能读你电脑上的文件）。' +
      '⚠️ 文件内容会发送到 Tabbit 的服务器，敏感文件请关闭此项'
    ),
  maxFileAttachmentBytes: Schema.number()
    .default(65536)
    .description('单个附件最多读取多少字节，超出会截断。默认 64KB'),
});

/**
 * 本渠道向 DSH 声明的「容量策略」。
 *
 * 这是整个插件最容易搞错的一处，我先后搞错过两次，所以完整记录成因：
 *
 * ## 两个职责必须分离
 *
 *  - **DSH 侧：保留完整对话历史。** 它根据 `contextWindow` 算压缩阈值：
 *        threshold = (contextWindow − maxTokens) × 0.8
 *    历史一旦超过 threshold，DSH 就尝试压缩。
 *  - **插件侧：只把最相关的部分喂给 Tabbit。** Tabbit 单轮上限实测约 2 万字符，
 *    由 `tabbit-client.js` 的 `truncatePrompt()` 负责截断。
 *
 * ## 为什么 contextWindow 必须【大】
 *
 * DSH 一个会话有约 6000 tokens 的**固定开销**（system prompt + 注入 + 工具表），
 * 这部分**不可压缩**。如果阈值算得比"历史总量"低，DSH 就会进入压缩流程，
 * 而压缩只能砍对话消息、砍不动固定开销，于是：
 *     no safe compaction range can reduce context below threshold
 * 用户看到的就是「一切换模型就报压缩错误」。
 *
 * 实测：把窗口设成 26000 时，26000−4000−65536 是**负数**，
 * 意味着任何历史都超标，每个请求必然压缩、必然失败。这比不改还糟。
 *
 * ## 所以这里是反直觉的
 *
 * 窗口越大，DSH 越不会触发压缩，用户越不会遇到压缩错误；
 * 而真正"不能超"的那条线，由插件内部的截断负责。
 * 这不是虚报容量：DSH 需要的是"历史能存多少"，插件需要的是
 * "单次能发多少"，两者本来就不是同一个数。
 *
 * 默认 200000 / 32000：
 *   threshold = min(200000×0.8, 200000−32000−65536) = min(160000, 102464) = 102464
 * 约合 6.8 万中文字的历史，普通会话远达不到，因此永不触发压缩。
 */
function capacityPolicy(config) {
  const maxTokens = Math.max(512, Number(config.maxOutputTokens) || 32000);
  const rawContext = Number(config.contextWindowTokens) || 200000;
  // 硬保底：窗口必须让 pressureBudget 为正且有余量，否则压缩必然失败。
  const minimum = maxTokens + COMPACTION_HEADROOM + 8192;
  return { contextWindow: Math.max(rawContext, minimum), maxTokens };
}

/** DSH compaction 的固定 headroom 预留（dsh-compaction-basic 源码默认 65536）。 */
const COMPACTION_HEADROOM = 65536;

/**
 * 从 DSH 的 system prompt 里剔除「对 Tabbit 毫无意义」的部分。
 *
 * ## 为什么要做这件事（实测依据）
 *
 * DSH 的 system prompt 是 15851 字符，包含：
 *   - 工具清单（40+ 个，含 bash/read/write、taskboard 系列、tabbit 系列、mnemon 系列）
 *   - 任务看板的工作纪律（"开工先查板""先认领再干活"）
 *   - 记忆快照（用户的个人情况）
 *   - 运行时上下文
 *
 * 但 **Tabbit 一个工具都调不了** —— 它看到"你有 taskboard_list 工具"只会
 * 产生两种有害反应（都实测到了）：
 *   ① 澄清"我不是那个 agent，我没接入这些工具"（Claude-Sonnet-5 实测就是这么回的）
 *   ② 把整段当成"注入内容"并提醒用户有风险
 *
 * 这既浪费宝贵的 19KB 字节预算，又挤占真正有用的对话历史，
 * 还让回答偏离用户的问题。
 *
 * ## 剔除策略
 *
 * 只保留「人格/风格」类的段落，剔除工具/看板/记忆/运行时上下文。
 * 保守起见：如果某个段落识别不出类别，就保留（宁可多留，不要误删系统人格）。
 */
function slimSystemPrompt(system) {
  if (!system || !system.trim()) return '';

  // 按 markdown 标题切段（# / ## / ###），并保留无标题的开头
  const lines = system.split('\n');
  const sections = [];
  let current = { title: '', lines: [] };

  for (const line of lines) {
    const m = /^(#{1,4})\s+(.*)$/.exec(line);
    if (m) {
      if (current.lines.length || current.title) sections.push(current);
      current = { title: m[2].trim(), lines: [line] };
    } else {
      current.lines.push(line);
    }
  }
  if (current.lines.length || current.title) sections.push(current);

  // 只剔除「Tabbit 用不到的能力描述」，**保留记忆和人格**。
  //
  // 用户明确要求：让 Tabbit 能看到「我的记忆预先大概的部分」，
  // 但「和他无关、用不到的工具能力不给看」。
  // 所以这里剔除的是工具/看板/技能/运行时，记忆（Memory/USER.md/MEMORY.md）保留。
  const DROP_PATTERNS = [
    /tool/i,                    // Available tools / Tool list
    /task\s*board/i,            // Task board
    /看板/,
    /skill/i,                   // Skills / Skills catalog
    /技能/,
    /runtime\s*context/i,       // Runtime context（工作目录、平台等，Tabbit 不需要）
    /运行时/,
    /工作纪律/,
    /instructions?$/i,          // 纯 "Instructions" 段（通常是工具使用方法）
    /mnemon/i,                  // mnemon 工具相关（不是记忆内容本身）
  ];

  // 记忆类段落要保留 —— 这些是用户希望 Tabbit 知道的
  const KEEP_PATTERNS = [
    /memory/i, /记忆/, /user\.md/i, /memory\.md/i, /用户档案/, /用户偏好/,
  ];

  const kept = [];
  for (const s of sections) {
    const title = s.title || '';
    const body = s.lines.join('\n');
    // 命中 KEEP 的，无论是否命中 DROP 都保留
    const isKeep = KEEP_PATTERNS.some((re) => re.test(title));
    const isDrop = DROP_PATTERNS.some((re) => re.test(title));
    const shouldKeep = isKeep || !isDrop;
    if (shouldKeep && body.trim()) kept.push(body.trim());
  }

  const result = kept.join('\n\n').trim();
  // 兜底：如果全被剔掉了（说明格式识别失败），就保留原始内容的前 2000 字符
  if (!result) return system.trim().slice(0, 2000);
  return result;
}

/**
 * 把 DSH 的 RequestMessage 拍成一段文本（Tabbit 是单轮聊天，没有多轮 API）。
 *
 * 返回 `{ prompt, question, memory }`：
 *   - `prompt`   拍平后的文本
 *   - `question` 最后一条用户消息的正文（截断时必须保住）
 *   - `memory`   **单独提取出来的记忆内容**，会被放到 prompt 最前面
 *
 * ## DSH 的记忆到底在哪（实测，容易搞错）
 *
 * 我原以为记忆在 system prompt 的 `# Memory` 段里，于是去剔除它。
 * 实际查会话归档发现：**DSH 的记忆是作为独立的 user 消息注入的**，
 * `source.kind = 'dsh-mnemon'`，内容形如：
 *   `PINNED RUNTIME MEMORY (quoted memory; current instructions win) USER.md pinned entries: ...`
 *
 * 一轮对话的真实构成（49421 字符）：
 *   system          15851
 *   skill-catalog   24935   ← 最大头，Tabbit 完全用不到
 *   runtime-context  2347
 *   dsh-mnemon       6027   ← 记忆在这里
 *   time-context      254
 *   user 提问           7
 *
 * 所以正确做法是：**按 source.kind 识别**，把记忆挑出来单独保留，
 * 把 skill-catalog / runtime-context / time-context 丢掉。
 */
/**
 * 上下文注入的可选项。默认全开 = 既有的行为。
 *
 * 每一项都对应"DSH 会往请求里塞什么"的一类内容，用户可以在设置页里逐项关掉。
 * 关掉一项 = 之后调用 Tabbit 模型时不再把这类内容发过去。
 *
 * 永远剔除、不提供开关的：`skill-catalog`、`runtime-context`、`time-context`
 * —— 它们对本渠道无用（Tabbit 调不了技能、也用不上工作目录），
 * 留着只会挤占 19 KB 的正文预算。
 */
export const CONTEXT_DEFAULTS = Object.freeze({
  /** DSH 的记忆快照（USER.md / MEMORY.md，source.kind = 'dsh-mnemon'） */
  memory: true,
  /** 系统提示词里保留下来的人格/风格部分 */
  system: true,
  /** 多轮对话历史（关掉就只发当前这一问） */
  history: true,
  /** 你在 DSH 里 @ 的文件内容 */
  files: true,
});

export function normalizeContextOptions(raw) {
  const out = { ...CONTEXT_DEFAULTS };
  if (raw && typeof raw === 'object') {
    for (const key of Object.keys(CONTEXT_DEFAULTS)) {
      if (typeof raw[key] === 'boolean') out[key] = raw[key];
    }
  }
  return out;
}

export function flatten(messages, system, contextOptions, customInstruction) {
  const opts = normalizeContextOptions(contextOptions);
  const parts = [];
  /** 最后一条用户消息的纯正文 */
  let question = '';
  /** history 关掉时，只保留最后这一条用户消息 */
  let lastUserOnly = '';
  /** 记忆相关的内容（会放到最前面，确保不被截断） */
  const memoryBlocks = [];

  // 用户自己写的指令放在最前面：它优先级最高，也不受 system 开关影响
  // （那个开关管的是 DSH 的系统提示词，不是用户自己的话）。
  const custom = typeof customInstruction === 'string' ? customInstruction.trim() : '';
  if (custom) parts.push(`[自定义指令]\n${custom}`);

  // system 先精简：剔除工具清单/看板纪律/运行时
  if (opts.system) {
    const slim = slimSystemPrompt(system);
    if (slim.trim()) parts.push(`[系统指令]\n${slim.trim()}`);
  }

  for (const m of messages || []) {
    const role = m?.role || 'user';
    const text = contentToText(m?.content);
    if (!text.trim()) continue;

    // DSH 的注入消息带 source.kind，据此分流
    const kind = m?.source?.kind || '';

    if (kind === 'dsh-mnemon') {
      // 记忆：单独收集，放到最前，不参与后续截断。关掉就整类不发。
      if (opts.memory) memoryBlocks.push(text);
      continue;
    }
    if (kind === 'skill-catalog' || kind === 'runtime-context' || kind === 'time-context') {
      // 这些对 Tabbit 无用：技能目录它调不了、运行时上下文它不需要
      continue;
    }

    if (role === 'system' || role === 'developer') {
      if (!opts.system) continue;
      const s2 = slimSystemPrompt(text);
      if (s2.trim()) parts.push(`[系统指令]\n${s2.trim()}`);
    } else if (role === 'assistant') {
      if (!opts.history) continue;
      parts.push(`[助手]\n${text}`);
    } else if (role === 'tool') {
      if (!opts.history) continue;
      parts.push(`[工具结果]\n${text}`);
    } else {
      question = text;
      if (opts.history) parts.push(`[用户]\n${text}`);
      else lastUserOnly = `[用户]\n${text}`;
    }
  }

  // 历史关掉时，仍然要把**当前这一问**发过去，否则模型无从作答
  if (!opts.history && lastUserOnly) parts.push(lastUserOnly);

  const memory = memoryBlocks.join('\n\n').trim();

  if (parts.length <= 1 && !memory) {
    const only = parts.join('\n\n').replace(/^\[(用户|系统指令)\]\n/, '');
    return { prompt: only, question: question || only, memory: '' };
  }
  const prompt = parts.join('\n\n') + '\n\n<note>请基于以上对话直接回复，不要复述历史。</note>';
  return { prompt, question, memory };
}

function contentToText(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => {
        if (typeof c === 'string') return c;
        if (c?.type === 'text') return c.text || '';
        if (c?.type === 'reasoning') return '';
        if (c?.type === 'image') return '[图片已省略：该通道不支持图片输入]';
        if (c?.type === 'file') return '[附件已省略：该通道不支持文件输入]';
        if (c?.type === 'tool-call') return `[工具调用 ${c.name || ''}：该通道不支持工具]`;
        return '';
      })
      .join('\n');
  }
  return String(content);
}

function estimateTokens(text) {
  let cjk = 0, other = 0;
  for (const ch of String(text)) { if (/[\u4e00-\u9fff]/.test(ch)) cjk++; else other++; }
  return Math.ceil(cjk + other / 4);
}

/** Tabbit 专用 LlmAdapter。 */
class TabbitAdapter extends LlmAdapter {
  constructor({ getPool, modelCatalog, getContextOptions, getCustomInstruction, recoverCredentials, config }) {
    super();
    // 用 getter 而不是直接持有 pool：账号增删会重建 pool，
    // 直接持有会让 adapter 一直用旧的那份（旧 cookie、旧策略）。
    this.getPool = getPool;
    this.modelCatalog = modelCatalog;
    // 同理：设置页改了「发什么内容过去」要立刻生效，不能缓存
    this.getContextOptions = getContextOptions;
    this.getCustomInstruction = getCustomInstruction;
    // 登录态失效时调用，返回 { recovered, reason }
    this.recoverCredentials = recoverCredentials;
    this.config = config;
    /**
     * 并发闸门。
     *
     * 实测（2026-12-03）：Tabbit 并发 3 个以内正常，并发 5 个会返回
     * 「操作过于频繁，请稍后重试」的 429。用户同时用 Tabbit 浏览器提问、
     * DSH 这边也在请求时，就会撞上这个限制 —— 表现就是「连接不上/一直转」。
     *
     * 所以这里把并发限制在 2，超出的排队等待，而不是让用户看到失败。
     */
    this.gate = new ConcurrencyGate(config.maxConcurrentRequests ?? 2);
    /** 重试时的回调（供 UI 显示"正在重试"）。 */
    this.onRetryNotice = null;
  }

  providerInfo(provider) {
    return { id: provider, name: 'Tabbit' };
  }

  async listModels() {
    const models = this.modelCatalog();
    if (models.length) {
      return models.map((m) => {
        const entry = {
          provider: PROVIDER,
          // ⚠️ id 用**稳定的 model_key**（"mdl_xxxxxxxx"），不用 display_name。
          // 2026-12-22 实测：Tabbit 把 "Claude-Sonnet-5.5" 改名成 "Claude Sonnet 5.5"
          // （连字符→空格）。display_name 会变，model_key 不变。
          // 用 display_name 当 id 的后果：用户已选的旧 id 突然找不到模型，静默失效。
          id: modelKeyOf(m),
          name: m.name || m.id,
          description: describeModel(m),
          // 纯文本通道：明确不声明 image 模态，避免 UI 允许传图后失败
          inputModalities: ['text'],
        };
        // DSH 的模型选择器支持 badge（文本 + 色调），这是把 Tabbit 的
        // sunset_soon / display_label 呈现给用户的唯一途径。
        const badge = badgeOf(m);
        if (badge) entry.badge = badge;
        return entry;
      });
    }
    // 兜底：账号不可用时不返回空列表，至少给出 Default
    return [
      {
        provider: PROVIDER,
        id: 'Default',
        name: 'Tabbit Default',
        description: '免费不限量（未连接到 Tabbit，列表为兜底）',
        inputModalities: ['text'],
        badge: { text: { zh: '未连接', en: 'Offline' }, tone: 'warning' },
      },
    ];
  }

  async resolveModel(provider, model) {
    const models = this.modelCatalog();
    // id 用的是稳定的 model_key；同时兼容旧调用方传改名前的 display_name。
    const found = findModel(models, model);
    const policy = capacityPolicy(this.config);
    return {
      provider,
      id: model,
      name: found?.name || model,
      description: found ? describeModel(found) : undefined,
      inputModalities: ['text'],
      // 这里声明的容量必须如实反映「Tabbit 实际能吃多少」，
      // 否则 DSH 的压缩阈值会高于 Tabbit 的真实上限，导致每次请求都 429。
      // 详见 capacityPolicy() 的注释。
      context: { contextWindow: policy.contextWindow },
      defaultMaxTokens: policy.maxTokens,
    };
  }

  async *stream(options) {
    const { model, messages, system, signal } = options;

    // 用户可以在设置页里逐项关掉「发什么过去」。默认全开。
    const ctxOpts = normalizeContextOptions(this.getContextOptions?.());

    // 先把「你在 DSH 里 @ 的文件」展开成实际内容。
    // 为什么必须做这一步：DSH 传给模型的是文件**句柄**（路径 + "自己去读"的提示），
    // 不是内容。能调工具的模型会自己去读，但 Tabbit 调不了工具，
    // 收到路径也只能说"读不到"。所以插件替它读出来，把内容塞进 prompt。
    const expanded = expandFileAttachments(messages, {
      enabled: this.config.readFileAttachments !== false && ctxOpts.files,
      maxFileBytes: this.config.maxFileAttachmentBytes || 65536,
      maxTotalBytes: Math.min(100 * 1024, (this.config.maxContentBytes || 19000) * 3),
    });
    const effectiveMessages = expanded.messages;
    if (expanded.attached.length) {
      this.onAttachmentNotice?.({
        files: expanded.attached,
        note: expanded.note,
      });
    }

    // question 必须显式传给截断函数 —— 否则长 prompt 被截断时
    // 用户的问题会被砍掉，模型只能回一句"已了解"（这是空内容的根因）。
    // memory 单独拿出来，会拼到 prompt 最前面，保证不被截断。
    const { prompt, question, memory } = flatten(
      effectiveMessages,
      system,
      ctxOpts,
      this.getCustomInstruction?.(),
    );
    if (!prompt.trim()) {
      throw new LlmError('Tabbit 请求内容为空', 'INVALID_CONFIG');
    }

    // 没有配置任何账号时，给出可操作的错误，而不是让请求挂到超时
    const pool = this.getPool();
    if (!pool || pool.size === 0) {
      throw new LlmError(
        '还没有导入 Tabbit 账号。请在插件设置里点「从 Tabbit 导入」，或手动粘贴 Cookie。',
        'MISSING_CREDENTIAL'
      );
    }

    // 选了当前账号等级用不了的模型时，先给出明确提示。
    //
    // 为什么要在客户端拦：Tabbit 服务端对不可用的模型**不报错**，而是静默回退到
    // 别的模型（实测：传一个不存在的模型名，它会用 Gemini 回答你）。
    // 也就是说，如果不管，用户会以为自己在用 Claude-Opus，实际用的是别的模型。
    // 这不是"帮用户拦截"，而是"不让用户被静默欺骗"。
    const models = this.modelCatalog();
    // DSH 传来的 `model` 现在是稳定的 model_key（形如 mdl_xxxxxxxx），
    // 而 Tabbit 的 selected_model 要的是**当前的 display_name**（实测：传 display_name 才选中）。
    // 所以这里先按 key 找到目标模型，再把它的当前名称作为 wireModel 发出去。
    // 兼容旧调用方（传的仍是改名前的 display_name）。
    const target = models.length ? findModel(models, model) : undefined;
    const wireModel = target?.id || model;

    if (models.length) {
      if (target && target.access === 'premium_only') {
        let memberOk = false;
        try {
          const view = await pool.modelAvailability();
          memberOk = !!view.tier?.active;
          if (!memberOk) {
            const why = view.tier?.expired
              ? `会员已于 ${view.tier.membershipEnd} 到期`
              : `当前账号等级为 ${view.tier?.memberLevel || '免费'}`;
            throw new LlmError(
              `${why}，无法使用 ${model}（需要 pro/max/ultra 会员）。\n` +
              `可选：改用 Default（不扣额度）或 free_metered 模型。\n` +
              `注意：Tabbit 服务端对不可用模型不会报错，而是静默换成别的模型回答——` +
              `为避免你误以为用的是 ${model}，这里提前拦下。`,
              'MODEL_NOT_AVAILABLE'
            );
          }
        } catch (e) {
          // 已经是我们自己抛的，直接向上抛
          if (e instanceof LlmError) throw e;
          // 查不到会员状态时不阻断请求（网络问题不该挡用户）
        }
      }
    }

    let final;
    try {
      // ① 并发闸门：Tabbit 实测并发 5 个会触发「操作过于频繁」，
      //    3 个以内安全。默认限 2，第 3 个起排队而不是直接失败。
      // ② 限流处理顺序：**先换号，换不到才原地退避**。
      //
      //    早先的写法是"在同一个账号会话上原地重试"，注释理由是"限流是账号维度的，
      //    换号会打乱节奏"。这个推理方向反了：正因为限流是**账号维度**的，
      //    另一个账号此刻通常根本没被限流——换号可以立刻成功，而原地重试要等
      //    同一个号的窗口恢复（竞品实测这会越拖越长）。
      //
      //    现在的顺序：withFailover 先逐个试池里的号（429 会被 markFailure
      //    判成 shouldSwitch，自动换下一个），全部都不行才落到 retryOnRateLimit
      //    的退避重试。单账号用户的行为和以前一样。
      final = await this.gate.run(() =>
        retryOnRateLimit(
          async () => {
            // 关键：换号只在"池里还有别的可用账号"时才做。
            //
            // 如果无条件用 withFailover，单账号用户会被坑得很惨：
            //   第 1 次 429 → markFailure 把唯一账号冷却 30 分钟 → 抛 429
            //   → 退避 8 秒后重试 → #available() 已空 → 抛
            //     「没有可用账号（全部禁用/冷却/额度耗尽/登录失效）」
            //   这个错误不是限流形状，retryOnRateLimit 直接放弃，
            //   16s/32s 两轮退避全部不再发生。
            // 而实测 Tabbit 约 10 秒就恢复，原来的原地重试本来能成功。
            //
            // 所以：有备用号 → 换号（立刻成功）；只有自己 → 原地重试（不冷却）。
            const candidates = pool.list().filter((a) => a.enabled && !a.coolingDown && !a.exhausted);
            // 判据抽到 shouldSwitchAccount 里，测试能直接覆盖这条规则。
            // 不能写死 `candidates.length > 1`：那等于假设"当前账号一定在 candidates 里"。
            // 若当前号刚好被冷却排除、池里只剩另一个号，长度是 1 却应当换号。
            const current = pool.list().find((a) => a.active);
            if (shouldSwitchAccount(candidates, current && current.id)) {
              const { result } = await pool.withFailover(
                (session) =>
                  chatWithFallback(session, {
                    prompt,
                    question,
                    memory,
                    model: wireModel,
                    timeoutMs: this.config.timeoutSeconds * 1000,
                    maxContentBytes: this.config.maxContentBytes,
                    signal,
                  }),
                // 不走健康探活：真正的请求本身就是最好的探活，
                // 多探一次等于每次调用多发一个请求，白烧一次额度。
                { healthCheck: false },
              );
              if (result.error && !result.text.trim() && isRateLimited(result.error)) {
                throw new Error(result.error);
              }
              return result;
            }

            // 单账号（或只剩一个可用）：原地重试，**不经过 withFailover**，
            // 这样 429 不会把唯一账号打进 30 分钟冷却。
            const account = await pool.pickHealthyAccount();
            const session = pool.sessionOf(account);
            const result = await chatWithFallback(session, {
              prompt,
              question,
              memory,
              model: wireModel,
              timeoutMs: this.config.timeoutSeconds * 1000,
              maxContentBytes: this.config.maxContentBytes,
              signal,
            });
            if (result.error && !result.text.trim() && isRateLimited(result.error)) {
              // 抛出限流形状的错误，交给 retryOnRateLimit 继续退避
              const rateError = new Error(result.error);
              rateError.status = 429;
              throw rateError;
            }
            return result;
          },
          {
            attempts: this.config.rateLimitRetries ?? 3,
            initialDelayMs: 8000,
            signal,
            onRetry: ({ attempt, delay, reason }) => {
              this.onRetryNotice?.({
                attempt,
                delay,
                reason,
                message: `Tabbit 被限流（${reason}），${Math.round(delay / 1000)} 秒后第 ${attempt} 次重试…`,
              });
            },
          }
        )
      );
    } catch (e) {
      // 登录态失效时，先自己尝试从浏览器读一次新 cookie。
      // 这是唯一能自动化的部分——服务端吊销的凭证救不回来，
      // 但"用户重新登录之后要再跑一趟设置页"这件事可以省掉。
      //
      // 注意：恢复成功后**不在这里重试并 return**。这是个生成器，
      // 中途 return 会跳过下面所有 yield，用户什么都拿不到。
      // 所以只把新的结果写回 `final`，让它顺着同一条输出路径走下去。
      if (isAuthFailure(e)) {
        const recovery = await this.recoverCredentials?.();
        if (recovery?.recovered) {
          this.onRetryNotice?.({
            attempt: 1,
            delay: 0,
            reason: 'auth',
            message: '检测到登录态已失效，已从 Tabbit 浏览器自动恢复登录态，正在重试…',
          });
          try {
            // 必须重新取 pool：自动恢复内部会 rebuild()，旧 pool 连同它缓存的
            // 旧 session（旧 cookie）已经作废。继续用捕获的那个 `pool` 变量
            // 等于拿废票再试一次，恢复就白做了。
            const freshPool = this.getPool();
            const { result } = await freshPool.withFailover(
              (session) =>
                chatWithFallback(session, {
                  prompt,
                  question,
                  memory,
                  model: wireModel,
                  timeoutMs: this.config.timeoutSeconds * 1000,
                  maxContentBytes: this.config.maxContentBytes,
                  signal,
                }),
              { healthCheck: false },
            );
            if (result.error && !result.text.trim()) throw new Error(result.error || '恢复后仍无正文');
            final = result;
          } catch (retryError) {
            throw new LlmError(
              `${e.message}\n\n登录态已自动恢复，但重试仍失败：${retryError.message}`,
              'UPSTREAM_ERROR',
            );
          }
        } else {
          throw new LlmError(
            `${e.message}\n\n自动恢复未成功：${recovery?.reason || '未知原因'}`,
            'MISSING_CREDENTIAL',
          );
        }
      } else {
        throw new LlmError(`Tabbit 请求失败：${e.message}`, 'UPSTREAM_ERROR');
      }
    }

    if (final.error && !final.text.trim()) {
      throw new LlmError(final.error, 'UPSTREAM_ERROR');
    }
    if (!final.text.trim()) {
      // 空正文是这条通道最常见的失败形态，必须给出可操作的信息，
      // 而不是笼统的"可能是内容审查"。把诊断信息一并带出去。
      const diag = [];
      if (final.toolCalls?.length) {
        diag.push(`Tabbit 走了自己的工具链（${[...new Set(final.toolCalls)].join(', ')}）`);
      }
      if (final.partial) diag.push('回答被中断或超时，且未收到任何正文');
      if (final.cancelled) diag.push('请求被取消');
      if (!diag.length) {
        diag.push('上游未返回正文，常见原因：这次请求被 Tabbit 判定为"需要它自己的 agent 干活"，' +
          '或该模型当时不可用');
      }
      throw new LlmError(
        `Tabbit 返回了空内容。诊断：${diag.join('；')}。` +
        `建议：① 换一个模型（如 Default）重试；② 开个新对话再试；③ 如果反复出现，把这条信息发给插件作者。`,
        'EMPTY_RESPONSE'
      );
    }

    // ===== 输出思考（reasoning）块 =====
    //
    // Tabbit 的思考内容在 `payload.chunk_payload.reasoning_content` 和
    // `payload.agent_message.data.reasoning_content`，由 tabbit-client 收集到
    // `final.thinking`。但**不是所有模型都输出思考**：
    //   实测 Default 不输出（0 字）、Claude-Sonnet-5 88 字、
    //   Kimi-K3 30 字、DeepSeek-V4.1-Flash 708 字。
    // 所以有内容才发；没有就跳过，别发一个空的 reasoning 块。
    let nextIndex = 0;

    // 先把「这一轮它实际做了什么」拼出来。
    //
    // 为什么需要：Tabbit 是 agent 产品，一轮请求里会反复「思考 → 联网搜索 → 思考 →
    // 再搜索」，最后才吐答案。DSH 这边只拿到最后的正文，中间的搜索过程完全不可见——
    // 用户不知道它查了几次、查了什么，甚至不知道它到底有没有查。
    // 这些信息在事件流里是有的（assistant_message 分段 + tool_started），
    // 之前被丢掉了。现在如实呈现，让用户能判断"这个回答到底靠不靠谱"。
    const traceText = describeTrace(final.trace);

    // 「提示词腔」提示：它谈论的是输入怎么拼装的，而不是回答你的问题。
    //
    // 为什么会这样：我们要把 system / 记忆 / 历史压进一个 19KB 的请求体，
    // 模型有时会**转而评论这件事本身**——「上下文被省略了」「我不是那个 agent」
    // 「提示词被注入了」。用户要的是答案，不是对请求结构的吐槽。
    //
    // 判据放在 lib/meta-detect.js（锁完整句式、不锁单个词，配 13 条正反例测试）。
    // 这里只做一件事：命中就**如实告诉用户**，不改写它的正文——
    // 我们不能替模型润色，但可以提示「这一条可能是它在抱怨输入」。
    const metaHit = soundsMeta(final.text);
    // 注意：soundsMeta 返回的是命中的**正则对象**，不是文本。
    // 直接把正则塞给用户会渲染成 `/上下文\s*(被|...)/` 这种机器码（实测过），
    // 所以这里只用它判断「有没有命中」，不暴露正则本身。
    const metaText = metaHit
      ? '⚠ 这条回答里可能混入了「提示词腔」：它谈的也许是输入怎么拼装，而不是你的问题本身。\n' +
        '这通常是因为我们把系统指令、记忆、历史压进了很小的请求体。可以换个问法，或开个新对话再试。'
      : '';

    const thinkingText = [final.thinking, traceText, metaText].filter(Boolean).join('\n\n');

    if (thinkingText && thinkingText.trim()) {
      const reasoningIndex = nextIndex++;
      yield { type: 'block-start', index: reasoningIndex, blockType: 'reasoning' };
      for (const piece of splitForStreaming(thinkingText)) {
        yield { type: 'reasoning-delta', index: reasoningIndex, text: piece };
      }
      yield {
        type: 'block-end',
        index: reasoningIndex,
        block: { type: 'reasoning', text: thinkingText },
      };
    }

    // ===== 输出正文块 =====
    const textIndex = nextIndex++;
    yield { type: 'block-start', index: textIndex, blockType: 'text' };

    // Tabbit 的 SSE 是整段到达的，这里按段落切块，让前端有渐进感
    for (const piece of splitForStreaming(final.text)) {
      yield { type: 'text-delta', index: textIndex, text: piece };
    }

    yield {
      type: 'block-end',
      index: textIndex,
      block: { type: 'text', text: final.text },
    };

    yield {
      type: 'usage',
      usage: {
        inputTokens: estimateTokens(prompt),
        outputTokens: estimateTokens(final.text),
        // 思考也算输出 token
        totalTokens: estimateTokens(prompt) + estimateTokens(final.text) + estimateTokens(final.thinking || ''),
      },
    };

    // 永远 'stop'：这条通道不产出 tool-call 块
    yield { type: 'finish', reason: { kind: 'stop' } };
  }
}

function describeModel(m) {
  const bits = [];
  if (m.access === 'free_unlimited') bits.push('不扣额度');
  else if (m.access === 'free_metered') bits.push('扣少量额度');
  else if (m.access === 'premium_only') bits.push('需会员');
  if (m.sunsetSoon) bits.push('即将下线');
  if (m.description) bits.push(m.description);
  return bits.join(' · ') || undefined;
}

/**
 * 把 Tabbit 的模型元数据映射成 DSH 选择器上的 badge。
 *
 * 优先级：即将下线 > New > 免费不限量 > 需会员。
 * 一个模型只显示一个 badge —— DSH 的 badge 只有单个槽位，
 * 多标签会被覆盖，所以这里必须做优先级取舍。
 */
function badgeOf(m) {
  if (m.sunsetSoon) {
    return { text: { zh: '即将下线', en: 'Deprecating' }, tone: 'warning' };
  }
  if (m.label === 'New') {
    return { text: { zh: '新', en: 'New' }, tone: 'info' };
  }
  if (m.access === 'free_unlimited') {
    return { text: { zh: '免费不限量', en: 'Free' }, tone: 'success' };
  }
  if (m.access === 'premium_only') {
    return { text: { zh: '需会员', en: 'Members' }, tone: 'neutral' };
  }
  return undefined;
}

/** 把整段文本切成小块，模拟流式（Tabbit 一次性返回全文）。 */
function splitForStreaming(text, size = 24) {
  if (text.length <= size) return [text];
  const out = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

/** 工具名映射成人话，便于用户理解它在干什么。 */
const TOOL_LABELS = {
  parallel_web_search: '联网搜索',
  web_fetch: '抓取网页',
  browser_task_tool: '操作浏览器',
  agent_v2_subagent: '派子任务',
  web_search: '联网搜索',
};

/**
 * 把 trace 拼成一段可读的"过程说明"。
 *
 * 这段会作为 reasoning 块的一部分展示，让用户看到这一轮到底发生了什么，
 * 而不是只看到一个凭空出现的答案。
 *
 * @param {Array<{round:number, tools:string[]}>} trace
 */
export function describeTrace(trace) {
  if (!Array.isArray(trace) || trace.length === 0) return '';

  const lines = [];
  const total = trace.length;
  const allTools = trace.flatMap((r) => r.tools || []);
  const toolNames = [...new Set(allTools)];

  if (total > 1) {
    lines.push(`这一轮它分 ${total} 段完成：`);
    for (const r of trace) {
      const tools = (r.tools || []).map((t) => TOOL_LABELS[t] || t);
      const uniq = [...new Set(tools)];
      lines.push(
        uniq.length
          ? `  第 ${r.round} 段 → ${uniq.join('、')}`
          : `  第 ${r.round} 段 → 直接作答`,
      );
    }
  } else {
    const tools = (trace[0].tools || []).map((t) => TOOL_LABELS[t] || t);
    const uniq = [...new Set(tools)];
    lines.push(uniq.length ? `这一轮它调用了：${uniq.join('、')}` : '这一轮它直接作答，没有调用工具。');
  }

  if (toolNames.length > 0) {
    const searchCount = allTools.filter((t) => /search/i.test(t)).length;
    if (searchCount > 0) lines.push(`其中联网搜索 ${searchCount} 次。`);
    lines.push('（这些都是它自己在这个会话里做的，DSH 这边看不到具体搜索内容。）');
  }

  return lines.join('\n');
}

/**
 * 把一条新账号合进已有列表，按 userId 去重。
 *
 * ## 为什么必须判 userId 有没有值
 *
 * 有些账号取不到 userId（旧版本导入的、或上游响应里缺字段）。如果无条件用
 * `filter(a => a.userId !== incoming.userId)` 去重，那么 `incoming.userId` 为
 * undefined 时，`a.userId !== undefined` 对所有「也没有 userId」的账号都成立为真——
 * 于是把它们**连带删掉**。这是会毁数据的类型，不是小问题。
 *
 * 抽成模块级函数是为了让 `scripts/selftest-account-safety.mjs` 能测**真代码**。
 * 那个测试原先自己复制了一份逻辑来跑，把这里改坏它也照样绿。
 *
 * @param {Array<{id:string, userId?:string}>} existing 现有账号
 * @param {{id:string, userId?:string}} incoming 新账号
 * @returns {Array} 新列表（不修改入参）
 */
export function upsertAccount(existing, incoming) {
  const list = Array.isArray(existing) ? existing : [];
  const kept = incoming && incoming.userId
    ? list.filter((a) => a.userId !== incoming.userId)
    : [...list];
  return [...kept, incoming];
}

/**
 * 限流时该不该换号。
 *
 * 规则：池里还有**别的可用账号**才换；单账号用户原地退避重试。
 * 反过来（无条件换号）的后果是把唯一账号打进 30 分钟冷却，
 * 比原来的失败更糟——所以这条判断值得单独可测。
 *
 * ## currentId 为 undefined 是最常见的情况，不是例外
 *
 * `AccountPool` 的 `activeId` 初始是 `null`，而 `rebuild()` 只在
 * 「上一轮的 active 仍存在」时才 `markActive`。于是**DSH 每次重启后的第一个请求**
 * `activeId` 都是 `null` → 这里收到的 `currentId` 就是 `undefined`。
 *
 * 如果不单独处理它，`a.id !== undefined` 对所有账号都为真，
 * 单账号用户会被判成「有别的号可换」→ 走 withFailover → `markFailure` 把唯一的号
 * 冷却 30 分钟。而冷却后的错误不是限流形状，`retryOnRateLimit` 会直接放弃重试。
 * 那正是 `index.js` 里 560-566 行注释明确要避免的路径。
 * （2026-12-09 由护栏审计发现，当时确实把这处改坏了。）
 *
 * @param {Array<{id:string}>} poolList 可用账号（已过滤掉冷却/耗尽的）
 * @param {string|undefined} currentId 当前 active 账号 id，可能为 undefined
 * @returns {boolean}
 */
export function shouldSwitchAccount(poolList, currentId) {
  const list = Array.isArray(poolList) ? poolList : [];
  if (list.length === 0) return false;
  // 没有 active（刚重启/刚重建）：只有存在第二个号时才值得换。
  if (!currentId) return list.length > 1;
  return list.some((a) => a.id !== currentId);
}

/**
 * 模型的稳定标识：优先 model_key（`mdl_xxxxxxxx`），没有 key 才退回 display_name。
 *
 * 2026-12-22 起用它当 DSH 选择器里的 id。原因：Tabbit 会给模型改名
 * （"Claude-Sonnet-5.5" → "Claude Sonnet 5.5"，连字符变空格），
 * 用 display_name 当 id 会让用户已选的模型突然找不到。
 * 发给 Tabbit 的 `selected_model` 仍然用当前 display_name（见 stream 里的 wireModel）。
 */
export function modelKeyOf(m) {
  return m?.key || m?.id;
}

/** 模型名的宽松归一：Tabbit 会改名（`Claude-Sonnet-5.5` → `Claude Sonnet 5.5`）。 */
const canonicalModelName = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * 按 id / 名称找到模型，兼容「旧版本存的是改名前的 display_name」。
 *
 * 升级前 DSH 会话里保存的可能是旧名字（连字符版）；升级后模型 id 已经是
 * model_key，display_name 也变了。所以先精确匹配（key → id → name），
 * 再按归一化名字匹配；只有唯一命中才算，避免把两个不同的模型混为一个。
 *
 * @param {Array} models 模型目录
 * @param {string} id     模型 key 或 display_name（任意版本）
 * @returns {object|undefined}
 */
export function findModel(models, id) {
  if (!id) return undefined;
  const list = Array.isArray(models) ? models : [];
  const exact =
    list.find((m) => modelKeyOf(m) === id) ||
    list.find((m) => m.id === id) ||
    list.find((m) => m.name === id);
  if (exact) return exact;
  const want = canonicalModelName(id);
  if (!want) return undefined;
  const hits = list.filter(
    (m) => canonicalModelName(m.id) === want || canonicalModelName(m.name) === want,
  );
  return hits.length === 1 ? hits[0] : undefined;
}

export function apply(ctx, config) {
  // 激活入口打点：宿主日志里这行的时间戳 - host.process.start 的时间戳，
  // 就是「插件被调度到激活」的真实等待（43s 归因实测用）。
  ctx.logger?.info?.('tabbit: apply 开始');
  const store = loadStore();
  // 启动时先用磁盘缓存，这样哪怕这轮刷新失败（没网、限流、账号过期），
  // 模型选择器也不会是空的。
  let models = loadModelCache();
  let pool = null;

  // 模型显示开关：hidden 里的模型不进 DSH 的模型选择器，但仍保留在设置页里可勾回来。
  // 存进同一个加密 store，跟账号一起持久化。
  //
  // ⚠️ 迁移（2026-12-22）：旧版本 hiddenModels 存的是 display_name
  // （如 "Claude-Sonnet-5.5"）。现在 id 改用稳定的 model_key，如果直接拿 key 去比，
  // 用户过去隐藏的 27 个模型会全部“复活”。所以启动时把旧名字翻译成 key。
  const hidden = new Set(Array.isArray(store.hiddenModels) ? store.hiddenModels : []);
  /**
   * 把 hiddenModels 里的旧 display_name 迁移成稳定 model_key。
   *
   * 2026-12-22：旧版本 hiddenModels 存的是 display_name（如 "Claude-Sonnet-5.5"），
   * 现在 id 改用 model_key（mdl_xxx）。不迁移的话，用户过去隐藏的 27 个模型会「复活」。
   *
   * 为什么做成可重复调用的函数（而不是启动时一次）：
   *   · 启动时模型缓存可能为空（首次升级 / 缓存损坏）→ 那时候没有 key 可映射；
   *   · refreshModels 之后 models 会换成新目录（含 key）→ 要再迁移一次。
   * 幂等：已经是 key 的项跳过。
   */
  const migrateHidden = () => {
    let migrated = false;
    const knownKeys = new Set(models.map((m) => m.key).filter(Boolean));
    for (const h of [...hidden]) {
      if (knownKeys.has(h)) continue; // 已经是 key
      const m = findModel(models, h);
      if (m && m.key) {
        hidden.delete(h);
        hidden.add(m.key);
        migrated = true;
      }
    }
    if (migrated) {
      // 迁移结果必须落盘：只在内存里改的话，升级后若模型缓存先刷新成新名字
      // （refreshModels 会写 tabbit-models.json），用户隐藏的模型会「复活」。
      // store.__loadError 时 hiddenModels 为空、migrated 恒为 false，不会走到这里。
      store.hiddenModels = [...hidden];
      saveStore(store);
    }
  };
  migrateHidden();
  const persistHidden = () => {
    store.hiddenModels = [...hidden];
    saveStore(store);
  };
  // hidden 里可能同时有旧名和新 key（迁移前导入的账号之类的边界），几个都查。
  const isHidden = (m) => hidden.has(modelKeyOf(m)) || hidden.has(m.id) || hidden.has(m.name);
  const visibleModels = () => models.filter((m) => !isHidden(m));

  // API 域名：国际版 web.tabbit.ai、国内版 web.tabbit.com，也接受自定义。
  // 存法跟模型开关一致，不塞进 Config —— 这样设置页能直接改。
  const apiHost = () => normalizeHost(store.apiHost) || HOST;

  // 代理地址：环境变量 TABBIT_PROXY_HOST / TABBIT_PROXY_PORT **显式覆盖**设置页配置
  //（无人值守 / 便携环境用；没设这两个变量时行为与原来完全一致，默认 127.0.0.1:7897）。
  const currentProxy = () => ({
    host: process.env.TABBIT_PROXY_HOST || config.proxyHost,
    port: Number(process.env.TABBIT_PROXY_PORT) || config.proxyPort,
  });

  // 用户自定义指令：留空 = 不注入。
  // 用途是「把 DSH 的上下文全关掉之后，仍然能给这条渠道一个人设/规矩」。
  const customInstruction = () =>
    typeof store.customSystemPrompt === 'string' ? store.customSystemPrompt : '';

  // 「发什么内容给 Tabbit」的用户选择。默认全开（= 原有行为）。
  const contextOptions = () => normalizeContextOptions(store.contextItems);
  const persistContext = (next) => {
    store.contextItems = normalizeContextOptions(next);
    saveStore(store);
  };

  const rebuild = () => {
    const accounts = store.accounts || [];
    const prevActive = pool?.activeId;
    pool = new AccountPool(accounts, {
      proxy: currentProxy(),
      strategy: config.strategy,
      cooldownMs: config.cooldownMinutes * 60 * 1000,
      host: apiHost(),
    });
    // 重建后保留"当前选中账号"，否则每次增删账号都会悄悄换号
    if (prevActive && accounts.some((a) => a.id === prevActive && a.enabled)) {
      pool.markActive(prevActive);
    }
  };
  rebuild();

  // —— 启动期轻量拉取（2026-12-26 修「启动吃光 60 秒」事故）——
  //
  // listModels 是**公开端点**（自己注释里写明：不能拿来判断账号有效性）。
  // 旧实现却让它走 withFailover + 逐账号健康检查：串行 15s×账号数的 CONNECT
  // 超时，把宿主启动预算吃光，还顺带把所有账号冷却 30 分钟。
  //
  // 现在的规则：
  //   · 激活阶段零网络；模型目录延后 STARTUP_REFRESH_DELAY_MS 再拉；
  //   · 公开端点直连一次（第一个可用账号的 session，不经账号池、不健康检查）
  //     —— 启动期网络请求总数 = 1，不随账号数线性增长；
  //   · CONNECT ≤2s、整请求 ≤3s 的硬预算，失败保留磁盘缓存，5 分钟内不重试；
  //   · 传输层故障（代理不通等）60 秒内不再撞（proxyFailUntil），且**绝不**
  //     冷却任何账号 —— 账号可能是好好的。
  const LIGHT_FETCH = { connectTimeoutMs: 2000, timeoutMs: 3000 };
  const LIGHT_RETRY_MS = 5 * 60 * 1000;
  const PROXY_FAIL_BACKOFF_MS = 60 * 1000;
  const STARTUP_REFRESH_DELAY_MS = 5000;
  let lastLightAttemptAt = 0;
  let proxyFailUntil = 0;

  const fetchCatalogLight = async () => {
    const now = Date.now();
    if (now - lastLightAttemptAt < LIGHT_RETRY_MS) return;
    if (now < proxyFailUntil) return;
    lastLightAttemptAt = now;
    // 优先用第一个可用账号的 session（它带着账号自己的 host，cn 账号不会被
    // 打到国际版）；一个账号都没有时用 dummy 会话 —— listModels 是公开端点，
    // 空 cookie 也能拿，零账号用户照样能看到模型目录。
    const account = (store.accounts || []).find((a) => a.enabled !== false && a.cookie);
    const session = account
      ? pool.sessionOf(account)
      : new TabbitSession({ cookie: 'token=unavailable', proxy: currentProxy(), host: apiHost() });
    try {
      const result = await session.listModels(LIGHT_FETCH);
      if (!shouldAcceptCatalog(models, result)) {
        ctx.logger?.warn?.(`tabbit: 启动拉到的模型目录异常（${result.length} 个，上次 ${models.length} 个），保留旧目录`);
        return;
      }
      models = result;
      saveModelCache(result);
      migrateHidden();
      ctx.logger?.info?.(`tabbit: 已加载 ${models.length} 个模型（启动轻量拉取）`);
    } catch (e) {
      // 这里连账号池都没碰 —— 传输层故障不可能冷却任何账号。
      if (isTransportError(e)) proxyFailUntil = Date.now() + PROXY_FAIL_BACKOFF_MS;
      ctx.logger?.warn?.(
        `tabbit: 启动拉取模型目录失败（约 ${Math.round((Date.now() - now) / 100) / 10}s），先用磁盘缓存 —— ${e.message}`,
      );
    }
  };

  const refreshModels = async ({ light = false } = {}) => {
    if (!pool || pool.size === 0) { models = loadModelCache(); return; }
    // —— 启动期轻量路径：不经账号池、不做健康检查、单次直连 ——（详见下方 fetchCatalogLight）
    if (light) return fetchCatalogLight();
    try {
      // healthCheck:false：listModels 是公开端点，探活毫无意义还引入串行探测。
      // 传输层故障时 withFailover 现在会立即抛「网络不可用」并保留账号不冷却。
      const { result } = await pool.withFailover((s) => s.listModels(), { healthCheck: false });

      // 腰斩保护：上游改接口时常常先返回一个残缺列表，
      // 照着它覆盖会让用户以为一堆模型被下线了。
      if (!shouldAcceptCatalog(models, result)) {
        ctx.logger?.warn?.(
          `tabbit: 拉到的模型目录异常（${result.length} 个，上次 ${models.length} 个），拒绝覆盖，保留旧目录`,
        );
        return;
      }

      models = result;
      saveModelCache(result);
      // 刷新后模型目录带上 key 了，再迁移一次 hiddenModels（启动时缓存可能是空的）
      migrateHidden();
      ctx.logger?.info?.(`tabbit: 已加载 ${models.length} 个模型`);
    } catch (e) {
      // 拉取失败**不要清空**已有目录。
      //
      // 原来这里写的是 `models = []`，后果很具体：一次瞬时 429 或网络抖动，
      // 模型选择器里的 Tabbit 渠道就整个空掉，直到下次刷新成功才恢复。
      // 用户看到的是"插件突然没模型了"，而实际只是这一次请求失败。
      ctx.logger?.warn?.(
        `tabbit: 拉取模型列表失败，保留上一次成功的 ${models.length} 个模型 —— ${e.message}`,
      );
    }
  };

  // 切换 API 域名必须重建 pool：会话按账号缓存，里面存着旧域名。
  //
  // ⚠️ 与「账号自带 host」的关系（2026-12-22 多 profile 后）：
  //   · 账号是从 profile 导入的 → account.host 记着它属于哪个域（intl=.ai / cn=.com）
  //   · 这份「来源域」是账号的**固有属性**：cn 账号的 token 只对 web.tabbit.com 有效，
  //     把它当"可被全局覆盖的缓存"清掉，cn 账号会立刻 401（guard 复核时抓到过）。
  //   · store.apiHost 现在是「没有来源域的账号（手动粘贴/自定义）的默认域」。
  //   所以这里只改 store.apiHost，**绝不动 account.host**。
  //   UI 上要说明：从 profile 导入的账号用自己的域，全局切换只影响没有来源域的账号。
  const persistApiHost = (value) => {
    const next = normalizeHost(value) || HOST;
    store.apiHost = next;
    saveStore(store);
    rebuild();
    // 用户主动切域名：走完整路径（探测选号 + 拉目录）。探测已有 8s 总预算 +
    // 传输层故障快速放弃，不会再像旧版那样串行撞满 15s×账号数。
    void refreshModels({ light: false });
    return next;
  };

  // 登录态失效后的自动恢复
  //
  // 用户重新登录 Tabbit 之后，浏览器里有了一份新 cookie。这里自己去读一次，
  // 省掉"让用户再跑一趟设置页"。
  //
  // 读不到是常态：Tabbit 正常开着且没开调试端口时，cookie 库被独占锁住。
  // 所以冷却 5 分钟，失败就快速返回，不拖慢请求。
  let lastRecoveryAt = 0;

  const tryRecoverCredentials = async () => {
    const now = Date.now();
    if (!shouldAttemptRecovery({ now, lastAttemptAt: lastRecoveryAt })) {
      return { recovered: false, reason: '刚尝试过，冷却中' };
    }
    lastRecoveryAt = now;

    // 多 profile（Tabbit 2.0）：自动恢复也要能覆盖 Profile 1 / Profile 2。
    //
    // 旧实现只调 importFromTabbit()，而它不传 profile 时只读第一个（Default）。
    // 后果：用 cn 账号（Profile 1）的用户登录态失效后，自动恢复永远读到的是
    // Default 的 cookie，userId 对不上 → 恢复失败，只能手动导入。
    //
    // 现在：先试账号自己记录的 profile（account.profile），再试全部已知 profile。
    // 每个 profile 读出来都过一遍 matchAccountForImport（按 userId 匹配），
    // 只有 userId 一致的才会被应用——不会误切别人的号。
    const accountProfiles = [...new Set(
      (store.accounts || []).map((a) => a.profile).filter((p) => typeof p === 'string' && p)
    )];
    let allProfiles = [];
    try {
      allProfiles = listProfiles().map((p) => p.name);
    } catch { /* 读不到就用账号记录的 */ }
    const candidates = [...new Set([...accountProfiles, ...allProfiles])];

    let imported;
    let match = { action: 'skip', reason: '还没有尝试读取任何 profile' };
    try {
      if (candidates.length === 0) {
        // 没有可枚举的 profile（老版本 Tabbit 或非 Windows）：退回旧行为
        imported = await importFromTabbit({ host: apiHost() });
        match = matchAccountForImport(store.accounts, imported);
      } else {
        for (const prof of candidates) {
          try {
            // 不能传全局 apiHost()：那会让 cn 的 Profile 1 按国际版域名去解释
            // cookie（buildResult 会按 host 选 token 副本 → 选错）。不传 host 时
            // importFromTabbit 会按 profile 的 region 推断（intl→.ai / cn→.com）。
            const imp = await importFromTabbit({ profile: prof });
            const m = matchAccountForImport(store.accounts, imp);
            if (m.action === 'apply') {
              imported = imp;
              match = m;
              break;
            }
            // 记下最后一次的匹配失败原因（更有信息量）
            if (!match || match.action === 'skip') match = m;
          } catch { /* 这个 profile 读不到就试下一个 */ }
        }
      }
    } catch (e) {
      return {
        recovered: false,
        reason:
          `${e.message}` +
          '\n（这是读取浏览器登录态失败，不是插件坏了。重新登录 Tabbit 后，' +
          '请完全退出它再从设置页导入；或直接用手动粘贴 Cookie。）',
      };
    }

    if (match.action !== 'apply') {
      return { recovered: false, reason: match.reason };
    }

    applyImportedCookie(match.account, imported);
    saveStore(store);
    rebuild();
    ctx.logger?.info?.('tabbit: 登录态已自动恢复（从浏览器读到新 cookie）');
    return { recovered: true, account: match.account, reason: '已自动更新登录态' };
  };

  const adapter = new TabbitAdapter({
    getPool: () => pool,
    modelCatalog: () => visibleModels(),
    getContextOptions: () => contextOptions(),
    getCustomInstruction: () => customInstruction(),
    // 登录态失效时由 adapter 回调，去浏览器里读一次新 cookie
    recoverCredentials: () => tryRecoverCredentials(),
    config,
  });
  const release = ctx.llm.registerAdapter([PROVIDER], adapter);

  // provider 注册完成的日志紧跟在注册之后：这条日志是排障时的关键锚点
  // （「模型选择器里没有 Tabbit 渠道」时先看它出没出现）。旧位置在 apply 末尾、
  // 路由注册块之后，日志晚了才出现，会把「路由没注册上」误读成「provider 没注册上」。
  ctx.logger?.info?.('tabbit: provider 已注册（能力：纯文本对话，不支持工具调用与图片输入）');

  ctx.effect(() => () => { release(); });

  // 插件卸载 / DSH 关闭时，把这些账号浏览器窗口一并收掉。
  //
  // 用户明确要求：窗口归属于插件，插件没了窗口就该没了，不能留，也不能影响
  // 他自己电脑上正在用的那个 Tabbit。
  //
  // 注意 ctx.effect 的清理函数是同步调用的，不能 await。所以这里发起关闭
  // 之后不等待结果；进程退出前还有一道 process.on('exit') 的兜底（见
  // browser-window.js 的 installExitHandlers），两者配合能覆盖绝大多数情况。
  ctx.effect(() => () => {
    try {
      void closeAllWindows({ onLog: (m) => ctx.logger?.info?.(`tabbit: ${m}`) });
    } catch (e) {
      ctx.logger?.warn?.(`tabbit: 关闭浏览器窗口失败 —— ${e.message}`);
    }
  });

  // ## 启动期与网络彻底解耦（2026-12-26）
  //
  // DSH 给宿主启动的预算是 60 秒，插件激活被记在这笔预算里。旧实现在这里
  // 直接 `void refreshModels()` → withFailover → pickHealthy（串行健康检查，
  // 每账号一次 CONNECT，超时 15 秒）—— 代理一抖，启动期就烧掉几十秒，
  // 还把所有账号冷却 30 分钟（5 次启动失败、每次同一个坏点）。
  //
  // 现在：激活阶段**零网络请求**。模型目录延后 5 秒再拉，走上面的轻量路径
  // （单次直连 + 硬预算 + 失败用磁盘缓存），对宿主启动预算零占用。
  const startupTimer = setTimeout(() => { void refreshModels({ light: true }); }, STARTUP_REFRESH_DELAY_MS);
  startupTimer.unref?.(); // 计时器绝不反过来拖住进程退出
  ctx.effect(() => () => clearTimeout(startupTimer));

  // 暴露设置页要用的 HTTP 端点：账号增删、导入、查额度、模型显示开关
  //
  // 注意 `ctx.inject(deps, cb)` 传进来的是**作用域 ctx**，不是服务实例本身：
  // 必须写 scoped.webServer.register(...)。曾经写成 `web.register(...)`，
  // 于是回调里抛 TypeError、整组路由一个都没注册上，设置页每次请求都 404。
  //
  // ## 跨源防护（不能省）
  //
  // `@deepseek-ai/dsh-host-webserver` 自己的 README 写明它**不带任何请求策略**——
  // 那是每个路由主人的责任。不加防护的后果很具体：
  //
  //   你在浏览器里打开任何一个网页，它的脚本都能 fetch
  //   `http://127.0.0.1:<port>/api/tabbit-connect/remove`，
  //   用 `Content-Type: text/plain` 发 POST 还能绕过 CORS 预检，
  //   于是「删掉账号」「切换接口域名」这类操作会被陌生网页触发。
  //
  // 所以这里做三道闸：宿主连接准入层 + 同源校验 + 有副作用的端点只收 POST。
  //
  // ⚠️ 关于 `connection`：不把它写进 inject 列表，而是按请求可选读取。
  //
  // 历史教训：在注入作用域外访问 `ctx.connection` 会**抛错**
  // （`cannot get property "connection" without inject`）。0.2.2 的修法是把
  // `connection` 写进 inject 列表——但这会带来一个新的兼容性问题：
  // inject 的每一项都是**硬依赖**，Cordis 在依赖缺失时不会激活回调
  // （实测：`ctx.inject(['connection','webServer'], cb)` 在只有 webServer 的
  // 上下文中 cb 根本不触发）→ 老版本 DSH 没有 connection 服务时，整个设置页
  // 的所有路由都不会注册（404）。
  //
  // 所以改成：
  //   · 只 inject `webServer`（设置页的载体，缺了没意义，硬依赖）；
  //   · 用 Cordis 的 `ctx.get(name, strict)` 按请求可选读取 `connection`
  //     （它不需要依赖注入，缺失时返回 undefined，不抛错）。
  //   · 新版 DSH 有 connection → 宿主准入层生效；老版本没有 → 退回同源校验。
  // 两种宿主机都能用，且老版本不会整页 404。
  ctx.effect(() =>
    ctx.inject(['webServer'], (scoped) => {
      /** 这些端点只读，允许 GET；其余一律要求 POST。 */
      const READ_ONLY = new Set(['state', 'environment', 'availability', 'quotas', 'windows']);
      /** 有副作用的端点——必须 POST，否则任意 <img>/<a>/表单都能触发。 */
      const MUTATING = new Set([
        'import',
        'import-cookie',
        'refresh-models',
        'toggle-model',
        'set-models',
        'set-context',
        'set-host',
        'set-custom-prompt',
        'switch',
        'toggle',
        'remove',
        'test',
        'verify-accounts',
        'login-window',
        // 开/关浏览器窗口都是副作用：一个会启动进程，一个会杀进程。
        'open-window',
        'close-window',
        'rename',
      ]);

      /**
       * 只接受同源请求。
       *
       * - `sec-fetch-site`：现代浏览器对跨源请求必带 `cross-site`/`same-site`，直接拒。
       * - `origin`：同源 fetch 通常也带，必须与 Host 一致；没有 Origin 头的（curl、
       *   同源导航）放行——命令行工具本来就有权限直接调，挡不住也没必要挡。
       */
      const isSameOrigin = (req) => {
        const site = req.headers['sec-fetch-site'];
        if (site && site !== 'same-origin' && site !== 'none') return false;

        const origin = req.headers.origin;
        if (!origin) return true;
        try {
          const parsed = new URL(origin);
          return parsed.host === req.headers.host;
        } catch {
          return false;
        }
      };

      const route = {
        kind: 'prefix',
        path: '/api/tabbit-connect',
        handler: async (req, res) => {
          const url = new URL(req.url, 'http://127.0.0.1');
          const send = (code, obj) => {
            const body = JSON.stringify(obj);
            res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(body);
          };
          try {
            // 闸零：接 DSH 宿主的准入层。
            //
            // 这是**最强**的一道闸，也是之前缺的那道：`requestRejection` 会做
            // Host/Origin fence **并要求请求带已认证的 live Peer**（浏览器会话或
            // 签发的 API 凭据）。下面那道 `isSameOrigin` 只比较 `Origin.host === Host`，
            // 而这两个头都由调用方自己填——本机任意进程伪造一致的值就能通过
            // （2026-12-09 实测：把 Host 与 Origin 都写成 attacker.example，请求照样 200）。
            //
            // 取服务：
            //   · 用 Cordis 的 `scoped.get('connection')`（= ReflectService.get）：
            //     它按设计不需要 inject，服务没提供时返回 undefined、不会抛错；
            //     `scoped.connection` 则会抛 `cannot get property "connection" without inject`。
            //   · 老版本 DSH 没有 connection 服务 → 这里拿到 undefined，
            //     不阻断请求，继续走下面那道同源校验兜底。
            let rejection;
            try {
              const connection = typeof scoped.get === 'function'
                ? scoped.get('connection')
                : undefined;
              rejection = connection?.requestRejection?.(req);
            } catch {
              rejection = undefined;
            }
            if (rejection !== undefined) {
              return send(rejection, { error: rejection === 401 ? '未认证' : '请求来源不被信任' });
            }

            // 闸一：跨源一律拒绝（`isSameOrigin` 仍在，作为宿主准入不可用时的兜底）
            if (!isSameOrigin(req)) {
              return send(403, { error: '跨源请求被拒绝（本接口只接受 DSH 页面自身的请求）' });
            }

            // 闸二：未知路径先回 404；有副作用的端点只收 POST
            const leaf = url.pathname.split('/').filter(Boolean).pop() || '';
            if (!READ_ONLY.has(leaf) && !MUTATING.has(leaf)) {
              return send(404, { error: 'unknown route' });
            }
            if (MUTATING.has(leaf) && req.method !== 'POST') {
              return send(405, { error: `${leaf} 只接受 POST` });
            }

            if (url.pathname.endsWith('/state')) {
              return send(200, {
                // 附上"这张票服务端认不认"的最近一次验证结果。
                // pool.list() 只管运行时状态（冷却/耗尽），不含凭证有效性。
                accounts: await Promise.all(
                  pool.list().map(async (a) => {
                    const stored = (store.accounts || []).find((x) => x.id === a.id);
                    const v = readVerification(stored);
                    // 真实查一次进程：用户点了叉，这里就会自动变回"未打开"，
                    // 同时把残余进程清掉（见 browser-window.js 的 windowState）。
                    const w = await windowState(a.id);
                    return {
                      ...a,
                      // 用户自定义的备注名，没有就用默认 label
                      label: stored?.note || a.label,
                      note: stored?.note || '',
                      verification: { ...v, stale: isVerificationStale(stored) },
                      // 有没有独立的浏览器 profile（决定「在浏览器里打开」能不能用）
                      hasProfile: Boolean(stored?.profileKey),
                      profileKey: stored?.profileKey || null,
                      // 这个账号来自 Tabbit 哪个 Chromium profile（多 profile 后有意义）
                      sourceProfile: stored?.profile || null,
                      // 这个账号属于哪个 API 域名（null = 用全局 apiHost）
                      accountHost: stored?.host || null,
                      // 这个账号的窗口现在是不是真的开着
                      windowOpen: w.open,
                    };
                  }),
                ),
                models: models.map((m) => ({
                  // id 用稳定的 model_key，与 DSH 模型选择器里的 id 一致；
                  // name 是展示名（Tabbit 改名时变，id 不变）。
                  id: modelKeyOf(m),
                  name: m.name,
                  access: m.access,
                  sunsetSoon: m.sunsetSoon,
                  label: m.label,
                  createdAt: m.createdAt,
                  hidden: isHidden(m),
                })),
                hiddenCount: hidden.size,
                context: contextOptions(),
                contextDefaults: { ...CONTEXT_DEFAULTS },
                apiHost: apiHost(),
                knownHosts: KNOWN_HOSTS,
                customPrompt: customInstruction(),
                strategy: config.strategy,
                capabilities: {
                  toolCalling: false,
                  imageInput: false,
                  note: 'Tabbit 是带自己 agent 的产品，会截走工具调用；本渠道为纯文本对话',
                },
                limits: {
                  maxContentBytes: config.maxContentBytes,
                  approxChineseChars: Math.floor(config.maxContentBytes / 3),
                  approxEnglishChars: config.maxContentBytes,
                  contextWindowTokens: capacityPolicy(config).contextWindow,
                },
              });
            }
            // 环境检测：告诉用户「装没装 Tabbit」「登录了没有」「有几个账号」
            // 这是给"别人第一次装这个插件"的引导，避免他们看到空白不知道下一步
            if (url.pathname.endsWith('/environment')) {
              try {
                const env = detectEnvironment();
                return send(200, env);
              } catch (e) {
                return send(e.status || 500, { error: e.message });
              }
            }
            // 账号等级 + 每个模型的可用性（给用户"选之前就知道能不能用"）
            if (url.pathname.endsWith('/availability')) {
              try {
                const view = await pool.modelAvailability();
                return send(200, view);
              } catch (e) {
                return send(e.status || 500, { error: e.message });
              }
            }
            // 隔离登录窗口：开一个独立的 Tabbit 实例让用户登录另一个账号
            //
            // 为什么需要它：Tabbit 没有"切换账号"，只能"退出登录"，
            // 而退出登录会让服务端**吊销**当前 token。用隔离 profile 各登各的，
            // 全程不点退出，多个账号就能同时有效。
            if (url.pathname.endsWith('/login-window')) {
              const body = await readJson(req);
              const host = normalizeHost(body.host) || apiHost();

              // profile 选择策略（这里踩过一个大坑）：
              //
              // ❌ 曾经写成"优先复用最近一个已有登录态的 profile"。
              //    后果是灾难性的：用户第一次登录 A（profile 存了 A），
              //    第二次想加 B → 复用 A 的 profile → 窗口一开就已经是 A 登录态，
              //    用户为了登 B 必须先点「退出登录」→ **A 的 token 被吊销**。
              //    而 A 正是刚导入、正在用的账号。这恰好触发了本功能要解决的
              //    那个问题，而且是在主用例（加第二个号）上必然触发。
              //
              // ✅ 正确策略：
              //    - 前端显式传 key（"继续登录上次那个窗口"）→ 复用
              //    - 否则**每次开全新 profile**（w<时间戳>），互不干扰
              //    - 已登录的 profile 由 listProfiles 保留，供将来"免密重进"使用，
              //      但不会被当作"默认要复用的那个"
              const key = body.key
                ? String(body.key)
                : `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

              let parsed;
              try {
                parsed = await loginInIsolatedWindow({
                  accountKey: key,
                  host,
                  timeoutMs: Math.min(15 * 60 * 1000, Number(body.timeoutMs) || 10 * 60 * 1000),
                  onProgress: (message) => ctx.logger?.info?.(`tabbit: ${message}`),
                  // 窗口关掉后从磁盘读 cookie —— 见 login-window.js 的说明
                  readCookies,
                  masterKeyFrom: masterKeyFromLocalState,
                });
              } catch (e) {
                return send(e.status || 500, { error: e.message });
              }

              const probe = await probeCredential(
                new TabbitSession({
                  cookie: parsed.cookie,
                  proxy: { host: config.proxyHost, port: config.proxyPort },
                  host,
                }),
              );

              const account = {
                id: `acc_${Date.now().toString(36)}`,
                label: parsed.userId ? `账号 ${parsed.userId.slice(0, 8)}` : 'Tabbit 账号',
                cookie: parsed.cookie,
                userId: parsed.userId,
                enabled: true,
                profileKey: key,
                // 存探测时实际用的 host（= body.host || apiHost()），与 loginInIsolatedWindow
                // 和 probe 保持一致。之前存的是 normalizeHost(body.host)||null：body 没给时
                // 存的 null 会回落到全局域，与探测时用的 host 可能不一致。
                host: normalizeHost(host) || null,
                ...verificationStamp(probe),
              };
              // 去重规则见 upsertAccount：userId 缺失时不能当成"匹配所有账号"，
              // 否则会把同样没有 userId 的旧账号一并删掉。
              store.accounts = upsertAccount(store.accounts, account);
              saveStore(store);
              rebuild();
              pool.markActive(account.id);
              await refreshModels();
              return send(200, {
                ok: true,
                account: { id: account.id, label: account.label, userId: account.userId },
                probe,
              });
            }
            // 用某个账号的隔离 profile 打开一个可见的 Tabbit 窗口
            //
            // 用途：进去看/删那个账号里的聊天记录，或者单纯用那个账号提问。
            // 和主实例完全隔离，不会冲突；DSH 关闭时会被一起收掉。
            if (url.pathname.endsWith('/open-window')) {
              const body = await readJson(req);
              const id = String(body.id || '');
              const acc = (store.accounts || []).find((a) => a.id === id);
              if (!acc) return send(404, { error: '账号不存在' });
              if (!acc.profileKey) {
                return send(400, {
                  error:
                    '这个账号没有对应的浏览器 profile。它是从你本机主浏览器导入的，' +
                    '不是用「新窗口登录」加的，所以没有独立 profile 可以打开。' +
                    '要让它也能打开，请用「用新窗口登录另一个账号」重新登录一次这个账号。',
                });
              }
              const result = await openAccountWindow({
                accountId: acc.id,
                profileKey: acc.profileKey,
                host: apiHost(),
                onLog: (message) => ctx.logger?.info?.(`tabbit: ${message}`),
              });
              if (!result.opened) return send(400, { error: result.reason });
              return send(200, { ok: true, pid: result.pid, alreadyOpen: result.reason === '窗口已经开着' });
            }
            if (url.pathname.endsWith('/close-window')) {
              const body = await readJson(req);
              const result = await closeAccountWindow(String(body.id || ''), {
                onLog: (message) => ctx.logger?.info?.(`tabbit: ${message}`),
              });
              if (!result.closed) return send(400, { error: result.reason });
              return send(200, { ok: true });
            }
            // 日志级别稍高：这个只读，用于设置页显示哪些窗口开着
            if (url.pathname.endsWith('/windows')) {
              return send(200, { windows: listRunning() });
            }
            // 逐个账号问一次服务端：这些票还活着吗？
            //
            // 多账号场景下这是唯一能让用户看清"我到底有几个号能用"的手段。
            // 串行执行——并发探活反而可能触发限流，把好号也探成 429。
            if (url.pathname.endsWith('/verify-accounts')) {
              const results = [];
              for (const acc of store.accounts || []) {
                const probe = await probeCredential(pool.sessionOf(acc));
                Object.assign(acc, verificationStamp(probe));
                results.push({
                  id: acc.id,
                  label: acc.label,
                  ...probe,
                });
              }
              saveStore(store);
              return send(200, { results });
            }
            // 手动刷新模型目录（Tabbit 上新模型/改权限后，点一下就同步）
            if (url.pathname.endsWith('/refresh-models')) {
              await refreshModels({ light: false });
              return send(200, {
                ok: true,
                count: models.length,
                models: models.map((m) => ({
                  // 与 /state、DSH 选择器一致的稳定 id
                  id: modelKeyOf(m),
                  name: m.name,
                  access: m.access,
                  sunsetSoon: m.sunsetSoon,
                  label: m.label,
                })),
              });
            }
            if (url.pathname.endsWith('/import')) {
              // 可以指定 profile（Tabbit 2.0 起一台机器可能有多个 Chromium profile）：
              //   /import            → 旧行为，取第一个含 Cookies 的 profile（默认 Default）
              //   /import { profile: 'Profile 1' } → 只读那一个
              // host 优先级：body.host 显式给 > profile 的 region 推断 > 全局 apiHost()
              //
              // 不吞 readJson 的异常：非法 JSON → 400、body 超 64KB → 413。
              // 空 body 由 readJson 自己返回 {}（旧调用不带 body 仍然能用）。
              const body = await readJson(req);
              const profile = typeof body.profile === 'string' && body.profile.trim()
                ? body.profile.trim()
                : undefined;
              // profile 名必须是 Default / Profile N —— 防 `../` 逃出 User Data 根目录
              if (profile !== undefined && !/^(Default|Profile \d+)$/.test(profile)) {
                return send(400, { error: 'profile 名字不合法（应形如 Default 或 Profile 1）' });
              }
              const imp = await importFromTabbit({
                profile,
                host: normalizeHost(body.host) || undefined,
              });
              // buildResult 已经选好了这张票所属的域名（没有显式 host 时按 token 所在域判断）
              const effectiveHost = normalizeHost(body.host) || normalizeHost(imp.host) || apiHost();

              // 导入后立刻问一次服务端：这张票是活的还是已被吊销？
              //
              // 不验证的话会出现最糟的情况——界面上"导入成功"，用户以为能用，
              // 发消息才收到 LOGIN_INVALIDATED。而那时他已经关掉了浏览器、
              // 甚至已经登出了那个号。
              const probe = await probeCredential(
                new TabbitSession({
                  cookie: imp.cookie,
                  proxy: { host: config.proxyHost, port: config.proxyPort },
                  host: effectiveHost,
                }),
              );

              const account = {
                id: `acc_${Date.now().toString(36)}`,
                label: imp.userId ? `账号 ${imp.userId.slice(0, 8)}` : 'Tabbit 账号',
                cookie: imp.cookie,
                userId: imp.userId,
                expiresAt: imp.expiresAt,
                enabled: true,
                // 记下实际读到的 profile（不指定 profile 时可自动探测到 Profile 1）
                profile: imp.profile || profile || null,
                // 必须存 effectiveHost（= body.host || imp.host || apiHost()）而不是
                // 只存 body.host：用户选 Profile 1（cn）导入时 body 只有 {profile}，
                // 若存 null，AccountPool.#sessionOf 会回落到全局 apiHost（默认 .ai），
                // cn 账号的会话就被建到国际版域名上 → 导入显示有效、一聊天 401。
                host: effectiveHost || null,
                ...verificationStamp(probe),
              };
              store.accounts = upsertAccount(store.accounts, account);
              saveStore(store);
              rebuild();
              pool.markActive(account.id);
              await refreshModels();
              return send(200, {
                ok: true,
                account: { id: account.id, label: account.label, userId: account.userId, profile: account.profile },
                profile: profile || null,
                probe,
              });
            }
            // 手动粘贴 cookie：自动导入失败时的兜底（非 Windows、多用户机器、加密方案变更）
            if (url.pathname.endsWith('/import-cookie')) {
              const body = await readJson(req);
              const cookie = String(body.cookie || '').trim();
              if (!cookie.includes('token=')) {
                return send(400, { error: 'cookie 里没有 token=，请确认复制的是完整 Cookie 头' });
              }              const session = new TabbitSession({
                cookie,
                proxy: { host: config.proxyHost, port: config.proxyPort },
                host: apiHost(),
              });
              let q = null;
              try { q = await session.quota(); } catch { /* 网络问题不阻断保存 */ }
              const account = {
                id: `acc_${Date.now().toString(36)}`,
                label: body.label || (q?.userId ? `账号 ${q.userId.slice(0, 8)}` : 'Tabbit 账号（手动）'),
                cookie,
                userId: q?.userId,
                enabled: true,
              };
              store.accounts = upsertAccount(store.accounts, account);
              saveStore(store);
              rebuild();
              pool.markActive(account.id);
              await refreshModels();
              return send(200, { ok: true, account: { id: account.id, label: account.label, userId: account.userId }, quota: q });
            }
            if (url.pathname.endsWith('/test')) {
              const body = await readJson(req);
              const text = String(body.text || '只回答两个字：收到').slice(0, 2000);
              // body.model 可能是稳定 key，也可能（旧前端）是 display_name；
              // chat() 的 selected_model 必须收到 display_name，所以这里归一。
              const rawModel = String(body.model || 'Default');
              const m = findModel(models, rawModel);
              const model = m?.id || rawModel;
              const t0 = Date.now();
              try {
                const { result, account } = await pool.withFailover((s) =>
                  chatWithFallback(s, { prompt: text, model, timeoutMs: 120000 })
                );
                return send(200, {
                  ok: !result.error && !!result.text.trim(),
                  account: account?.label,
                  ms: Date.now() - t0,
                  text: result.text,
                  toolCalls: result.toolCalls,
                  error: result.error,
                });
              } catch (e) {
                return send(200, { ok: false, ms: Date.now() - t0, error: e.message });
              }
            }
            if (url.pathname.endsWith('/toggle-model')) {
              const body = await readJson(req);
              const id = String(body.id || '');
              if (!id) return send(400, { error: '缺少模型 id' });
              const visible = body.visible !== false;
              // 前端传的是稳定 key；旧调用方可能传改名前的 display_name —— 统一归一成 key 再存。
              const target = findModel(models, id);
              const key = target ? modelKeyOf(target) : id;
              if (visible) hidden.delete(key);
              else hidden.add(key);
              // 旧名（display_name）还在集合里时一并清掉，避免同一模型两条记录
              if (target && target.id !== key) hidden.delete(target.id);
              if (target && target.name && target.name !== key) hidden.delete(target.name);
              persistHidden();
              return send(200, { ok: true, hiddenCount: hidden.size });
            }
            // 自定义指令：留空即关闭（不注入任何额外内容）
            if (url.pathname.endsWith('/set-custom-prompt')) {
              const body = await readJson(req);
              // 必须是字符串。原来 `typeof body.text === 'string' ? body.text : ''`
              // 会把「类型传错」当成「清空」——实测 POST {text:12345} 直接删掉了
              // 已经存好的自定义指令，还返回 ok:true。
              if (typeof body.text !== 'string') {
                return send(400, { error: 'set-custom-prompt 需要 text（字符串；要清空请传空字符串）' });
              }
              const text = body.text;
              // 上限 4000 字符：它会被拼进 19 KB 的正文预算里，写太长会挤掉对话本身
              if (text.length > 4000) {
                return send(400, { error: '自定义指令不能超过 4000 字符（它会占用 19 KB 的正文预算）' });
              }
              store.customSystemPrompt = text;
              saveStore(store);
              return send(200, { ok: true, customPrompt: text, active: text.trim() !== '' });
            }
            // 切换 API 域名（国际版 / 国内版 / 自定义）
            if (url.pathname.endsWith('/set-host')) {
              const body = await readJson(req);
              // 必须显式给 host。原来 `String(body.host || '')` 让空 body 通过校验，
              // persistApiHost('') 回落默认值——实测把 web.tabbit.com 静默重置成 web.tabbit.ai。
              if (typeof body.host !== 'string') {
                return send(400, { error: 'set-host 需要 host（字符串；要恢复默认请显式传 web.tabbit.ai）' });
              }
              const raw = body.host.trim();
              const normalized = normalizeHost(raw);
              if (raw && !normalized) {
                return send(400, { error: `「${raw}」不像一个域名（示例：web.tabbit.ai）` });
              }
              const applied = persistApiHost(normalized);
              return send(200, { ok: true, apiHost: applied });
            }
            // 「发什么内容过去」的开关：合并写入，改动从下一次请求起生效
            if (url.pathname.endsWith('/set-context')) {
              const body = await readJson(req);
              const next = { ...contextOptions() };
              const incoming = body?.items && typeof body.items === 'object' ? body.items : body;
              for (const key of Object.keys(CONTEXT_DEFAULTS)) {
                if (typeof incoming?.[key] === 'boolean') next[key] = incoming[key];
              }
              persistContext(next);
              return send(200, { ok: true, context: contextOptions() });
            }
            // 批量：按分类一键隐藏/显示（比如"把所有需会员的模型藏起来"）
            if (url.pathname.endsWith('/set-models')) {
              const body = await readJson(req);
              // 两个字段都必须显式给出。原来 `visible = body.visible !== false`
              // 让空 body 变成「把全部模型恢复显示」——实测 hiddenCount 10→0，
              // 用户的隐藏配置被一次空请求全清掉。
              if (typeof body.visible !== 'boolean') {
                return send(400, { error: 'set-models 需要 visible（true/false）' });
              }
              const visible = body.visible;
              const access = body.access ? String(body.access) : null;
              for (const m of models) {
                if (access && m.access !== access) continue;
                const key = modelKeyOf(m);
                if (visible) {
                  hidden.delete(key);
                  // 旧 display_name 也删掉（缓存是旧名时的遗留；否则模型一直「隐藏」）
                  if (m.id !== key) hidden.delete(m.id);
                  if (m.name && m.name !== key) hidden.delete(m.name);
                } else {
                  hidden.add(key);
                }
              }
              persistHidden();
              return send(200, { ok: true, hiddenCount: hidden.size });
            }
            if (url.pathname.endsWith('/quotas')) {
              return send(200, { quotas: await pool.quotas() });
            }
            // 改账号备注名。
            //
            // 为什么需要：多账号时默认 label 是 `账号 <userId 前 8 位>` 这种前缀，
            // 根本分不清哪个是哪个号。让用户起个自己能认出来的名字。
            if (url.pathname.endsWith('/rename')) {
              const body = await readJson(req);
              const acc = store.accounts?.find((a) => a.id === body.id);
              if (!acc) return send(404, { error: '账号不存在' });
              const note = String(body.note ?? '').trim().slice(0, 40);
              // 允许清空备注，回退到默认 label
              if (note) acc.note = note;
              else delete acc.note;
              saveStore(store);
              rebuild();
              return send(200, { ok: true, note });
            }
            if (url.pathname.endsWith('/switch')) {
              const body = await readJson(req);
              if (!store.accounts?.some((a) => a.id === body.id)) {
                return send(404, { error: '账号不存在' });
              }
              pool.markActive(body.id);
              return send(200, { ok: true });
            }
            if (url.pathname.endsWith('/toggle')) {
              const body = await readJson(req);
              // enabled 必须显式为 boolean。原来 `!!body.enabled` 让「没传」等于 false——
              // 实测 POST {id} 会把账号**停用**，用户以为只是查了一下。
              if (typeof body.enabled !== 'boolean') {
                return send(400, { error: 'toggle 需要 enabled（true/false）' });
              }
              const acc = store.accounts?.find((a) => a.id === body.id);
              if (!acc) return send(404, { error: '账号不存在' });
              acc.enabled = body.enabled;
              saveStore(store);
              rebuild();
              return send(200, { ok: true });
            }
            if (url.pathname.endsWith('/remove')) {
              const body = await readJson(req);
              // id 必须有值。曾经这里不校验：body.id 是 undefined 时
              // `a.id !== undefined` 恒为真 → 一个账号都不会删，但接口照样返回
              // {ok:true}，界面于是显示「已删除」，用户以为删掉了。
              // 2026-12-09 实测复现（POST {} 返回 200 却什么都没发生）。
              if (typeof body.id !== 'string' || !body.id.trim()) {
                return send(400, { error: 'remove 需要 id' });
              }
              const before = (store.accounts || []).length;
              store.accounts = (store.accounts || []).filter((a) => a.id !== body.id);
              if (store.accounts.length === before) {
                return send(404, { error: `没有这个账号：${body.id}` });
              }
              saveStore(store);
              rebuild();
              return send(200, { ok: true, removed: body.id });
            }
            return send(404, { error: 'unknown route' });
          } catch (e) {
            return send(e.status || 500, { error: e.message });
          }
        },
      };
      let dispose;
      try {
        dispose = scoped.webServer.register(route);
      } catch (e) {
        ctx.logger?.warn?.(`tabbit: 设置页接口注册失败（设置页会显示 404）—— ${e.message}`);
        return () => {};
      }
      return () => dispose();
    })
  );
}

/** 请求体上限。设置页的入参都是小 JSON，超过这个量说明不是它在发。 */
const MAX_JSON_BYTES = 64 * 1024;

/**
 * 读取请求体并解析 JSON。
 *
 * ## 为什么不再「解析失败就返回 {}」
 *
 * 原来的写法 `catch { return {} }` 把所有「缺字段」退化成「用默认值」，
 * 于是好几个端点会**静默做错事**（2026-12-09 审计发现）：
 *   · `/set-models {}`      → visible 默认 true → 把所有隐藏模型全恢复（hiddenCount 10→0）
 *   · `/set-custom-prompt {text:12345}` → 非字符串当作 '' → 清空已存的自定义指令
 *   · `/toggle {id}`        → enabled 缺省 → !!undefined = false → 账号被停用
 *   · `/set-host {}`        → 空值通过校验 → 域名被静默重置回默认
 *
 * 现在解析失败直接抛，由调用方统一回 400。缺字段仍由各端点自己校验。
 *
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<object>}
 * @throws {Error & { status?: number, code?: string }} 请求体过大或不是合法 JSON
 */
async function readJson(req) {
  let raw = '';
  for await (const c of req) {
    raw += c;
    if (Buffer.byteLength(raw, 'utf8') > MAX_JSON_BYTES) {
      const e = new Error(`请求体超过 ${MAX_JSON_BYTES} 字节上限`);
      e.status = 413;
      e.code = 'BODY_TOO_LARGE';
      throw e;
    }
  }
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    // 只接受对象：数组/字符串/数字都不是这些端点的入参形状
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const e = new Error('请求体必须是 JSON 对象');
      e.status = 400;
      e.code = 'BAD_JSON';
      throw e;
    }
    return parsed;
  } catch (err) {
    if (err && err.status) throw err;
    const e = new Error('请求体不是合法 JSON');
    e.status = 400;
    e.code = 'BAD_JSON';
    throw e;
  }
}
