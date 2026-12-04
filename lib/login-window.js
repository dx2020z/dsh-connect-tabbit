// 隔离登录窗口
//
// ## 解决的问题
//
// Tabbit 浏览器没有"切换账号"功能，只能"退出登录"再登另一个。
// 而**退出登录会让服务端吊销当前 token**——这是用户最痛的点：
// 加一个账号，就把上一个账号废掉了。
//
// 解法：为每个账号开一个**独立的浏览器 profile**（`--user-data-dir`），
// 各自登录一次。因为从未点过"退出登录"，token 不会被吊销，
// 多个账号可以同时有效。
//
// ## 已实测确认的事实（2026-12-04，本机）
//
//   - `--user-data-dir` 被完全支持，隔离目录能正常创建
//   - 两个隔离实例可以**同时运行**，各自的调试端口互不冲突
//   - 主实例完全不受影响
//   - 关闭实例后 cookie 库的文件锁释放
//
// ## 为什么用 `--remote-debugging-port` 而不是 `--remote-debugging-pipe`
//
// 管道（pipe）更隐蔽，但实现复杂（fd 3/4 的二进制帧协议）。
// 端口方式简单可靠，且**绑定在 127.0.0.1 的随机高位端口**上，
// 只在本机、只在登录期间存在。登录完成立即关闭。
// 这不是安全弱点：调试端口只在隔离 profile 的登录窗口存活期间开放，
// 且该 profile 里只有用户自己刚登录的那个账号。
//
// ## profile 保留还是删除
//
// **保留，但清缓存。** 理由：
//   - 保留：下次重新登录时 Google SSO 状态还在，可能免密
//   - 清缓存：实测主 profile 占 1.2 GB，而真正需要的 Cookies 只有 1.2 MB
//   - 不清：每个账号吃 1 GB+，几个号就撑爆磁盘
//
// 保留清单（登录态与 SSO 相关）：Cookies、Local Storage、IndexedDB、Local State
// 清理清单（纯缓存）：Cache、Code Cache、GPUCache、Service Worker、ShaderCache

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { spawn } from 'node:child_process';

/** 每个 profile 里可以安全删除的缓存目录（相对 `Default/`）。 */
const CACHE_DIRS = [
  'Cache',
  'Code Cache',
  'GPUCache',
  'Service Worker',
  'ShaderCache',
  'GrShaderCache',
  'GraphiteDawnCache',
  'DawnCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
];

/** Chromium 的单实例锁文件。上次非正常退出会留下它们，导致启动失败。 */
const SINGLETON_FILES = ['SingletonLock', 'SingletonCookie', 'SingletonSocket'];

/** Tabbit 可执行文件的常见位置。 */
export function findTabbitBinary({ localAppData } = {}) {
  const local = localAppData || process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const candidates = [
    path.join(local, 'Tabbit', 'Application', 'Tabbit Browser.exe'),
    path.join(local, 'Tabbit', 'Tabbit.exe'),
    path.join(local, 'Tabbit Browser', 'Tabbit Browser.exe'),
    path.join(local, 'Tabbit Browser', 'Application', 'Tabbit Browser.exe'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* 不存在 */
    }
  }
  return null;
}

/** 隔离 profile 的根目录。放在 DSH_HOME 下，不散落到临时目录。 */
export function profilesRoot({ dshHome } = {}) {
  const home = dshHome || process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return path.join(home, 'tabbit-profiles');
}

/**
 * 生成一个稳定的 profile 目录路径（按账号标识）。
 *
 * 前缀 `acc-` 由本函数统一添加，调用方传**裸标识**即可。
 * 如果调用方传进来的已经带了 `acc-`，先剥掉——否则会得到
 * `acc-acc-xxx` 这种双重前缀，导致"同一个账号每次落到不同目录"，
 * 表现出来就是"明明登录过，下次打开又是空 profile"。
 */
export function profileDirFor(accountKey, options = {}) {
  let key = String(accountKey || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
  key = key.replace(/^acc-/, '');
  if (!key) key = 'default';
  return path.join(profilesRoot(options), `acc-${key}`);
}

/** 找一个空闲的本地端口。 */
function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** 清掉缓存与残留锁，保留登录态。返回删掉了哪些目录（便于测试与日志）。 */
export function cleanProfileCache(directory) {
  const removed = [];
  const defaultDir = path.join(directory, 'Default');
  for (const name of CACHE_DIRS) {
    const target = path.join(defaultDir, name);
    try {
      if (fs.existsSync(target)) {
        fs.rmSync(target, { recursive: true, force: true, maxRetries: 2, retryDelay: 80 });
        removed.push(name);
      }
    } catch {
      /* 文件可能仍被占用，下次再清 */
    }
  }
  return removed;
}

/** 启动前清掉上次残留的单实例锁。返回清掉了哪些。 */
export function clearSingletonLocks(directory) {
  const removed = [];
  for (const name of SINGLETON_FILES) {
    const target = path.join(directory, name);
    try {
      if (fs.existsSync(target)) {
        fs.rmSync(target, { force: true });
        removed.push(name);
      }
    } catch {
      /* 忽略 */
    }
  }
  return removed;
}

/** 轮询等待 CDP 端点就绪，返回 `webSocketDebuggerUrl`。 */
async function waitForCdp(port, { timeoutMs = 30000, intervalMs = 300 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) {
        const data = await res.json();
        if (data.webSocketDebuggerUrl) return data.webSocketDebuggerUrl;
      }
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`登录窗口在 ${Math.round(timeoutMs / 1000)} 秒内没有就绪`);
}

/**
 * 极简 CDP 客户端：只用得到 `Network.getCookies` 和 `Browser.close`。
 *
 * 不引入 puppeteer 之类的依赖——为两个命令装一个浏览器自动化框架不值得，
 * 而且那些框架默认会接管用户的浏览器，风险面更大。
 */
class CdpConnection {
  #ws = null;
  #nextId = 1;
  #pending = new Map();

  static async open(wsUrl, { timeoutMs = 15000 } = {}) {
    const conn = new CdpConnection();
    await conn.#connect(wsUrl, timeoutMs);
    return conn;
  }

  #connect(wsUrl, timeoutMs) {
    return new Promise((resolve, reject) => {
      // Node 22+ 内置 WebSocket（undici 提供），不需要额外依赖
      const ws = new WebSocket(wsUrl);
      // 握手没有超时的话，一旦卡住就永远不 settle——设置页会永久转圈。
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          /* 已关闭 */
        }
        reject(new Error('连接登录窗口超时（15 秒无响应）'));
      }, timeoutMs);
      const fail = (event) => {
        clearTimeout(timer);
        reject(new Error(`无法连接登录窗口：${event?.message || '未知原因'}`));
      };
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        this.#ws = ws;
        resolve();
      }, { once: true });
      ws.addEventListener('error', fail, { once: true });
      ws.addEventListener('message', (event) => {
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }
        const waiter = this.#pending.get(msg.id);
        if (!waiter) return;
        this.#pending.delete(msg.id);
        clearTimeout(waiter.timer);
        if (msg.error) waiter.reject(new Error(msg.error.message || 'CDP 错误'));
        else waiter.resolve(msg.result);
      });
    });
  }

  send(method, params = {}, { timeoutMs = 15000 } = {}) {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      if (!this.#ws) return reject(new Error('连接已关闭'));
      // 每个命令都要有超时：`Browser.close` 卡住会让 finally 永不返回，
      // 结果窗口不关、缓存不清、HTTP 请求挂死。
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`CDP 命令 ${method} 超时`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      try {
        this.#ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.#pending.delete(id);
        reject(error);
      }
    });
  }

  close() {
    try {
      this.#ws?.close();
    } catch {
      /* 已关闭 */
    }
    this.#ws = null;
  }
}

/** 把 CDP 返回的 cookie 数组拼成 `Cookie` 头。 */
export function cookieHeaderFrom(cookies, { host }) {
  const list = Array.isArray(cookies) ? cookies : [];
  const hostOf = (domain) => String(domain || '').replace(/^\./, '').toLowerCase();
  const matches = list.filter((c) => {
    const d = hostOf(c.domain);
    if (!d) return true;
    return host === d || host.endsWith(`.${d}`);
  });
  if (!matches.some((c) => c.name === 'token')) return null;
  const header = matches.map((c) => `${c.name}=${c.value}`).join('; ');
  const userId = matches.find((c) => c.name === 'user_id')?.value;
  return { cookie: header, userId, count: matches.length };
}

/**
 * 列出已有的 profile 目录（按最近使用排序）。
 * 用于"复用已登录的 profile，不必每次新建"。
 */
export function listProfiles(options = {}) {
  const root = profilesRoot(options);
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.startsWith('acc-'))
      .map((e) => {
        const full = path.join(root, e.name);
        let mtime = 0;
        try {
          mtime = fs.statSync(path.join(full, 'Default', 'Network', 'Cookies')).mtimeMs;
        } catch {
          /* 没登录过 */
        }
        return { name: e.name, dir: full, hasCookies: mtime > 0, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
}

/**
 * 从 profile 的 Cookies 数据库直接读出 cookie（明文解密）。
 *
 * 为什么不用 CDP 读：
 *   实测 `Storage.getCookies` 在 Tabbit 上只返回当前进程内存里的极少数 cookie
 *   （1 个 NEXT_LOCALE），而磁盘数据库里有 15 个（含 token）。
 *   与其和 CDP 的域边界纠缠，不如关掉窗口、释放文件锁、直接读库——
 *   这条路我们本来就有（`cookie-import.js` 的离线解密），已验证可靠。
 *
 * @param {string} directory profile 目录
 * @param {{ host: string, masterKeyFrom: Function, readCookies: Function }} deps
 */
export async function readProfileCookies(directory, { host, readCookies, masterKeyFrom }) {
  const cookiePath = path.join(directory, 'Default', 'Network', 'Cookies');
  if (!fs.existsSync(cookiePath)) return null;

  // 窗口关掉之后锁才释放；Chromium 的退出是异步的，可能还要几百毫秒。
  // 实测：进程 exit 事件触发后，Cookies 文件仍可能被短暂占用。
  // 所以给到 ~9 秒的重试窗口（6 次 × 1.5 秒），而不是 3 秒。
  let lastError = null;
  for (let i = 0; i < 6; i++) {
    try {
      const key = await masterKeyFrom(directory);
      const cookies = await readCookies(cookiePath, key, '%tabbit%');
      const parsed = cookieHeaderFrom(cookies, { host });
      if (parsed) return parsed;
      return null; // 读到了但没有 token（确实没登录）
    } catch (e) {
      lastError = e;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  throw new Error(
    `无法读取登录态：${lastError?.message || '未知错误'}。请完全退出那个窗口后重试。`,
  );
}

/**
 * 打开一个隔离的登录窗口，等用户登录完成后返回 cookie。
 *
 * 调用方负责保存结果；本函数只负责"开窗口 → 等到有 token → 关窗口 → 清缓存"。
 *
 * @param {object} options
 * @param {string} options.accountKey  profile 目录标识（同一账号复用同一目录）
 * @param {string} options.host        目标域名（web.tabbit.ai 或 web.tabbit.com）
 * @param {number} [options.timeoutMs] 等待登录的超时
 * @param {(msg:string)=>void} [options.onProgress]
 */
export async function loginInIsolatedWindow({
  accountKey,
  host = 'web.tabbit.ai',
  timeoutMs = 10 * 60 * 1000,
  onProgress,
  readCookies,
  masterKeyFrom,
} = {}) {
  // 依赖检查放在入口：缺了要立刻说，而不是让用户等 10 分钟才发现。
  if (!readCookies || !masterKeyFrom) {
    throw new Error('内部错误：缺少读取 cookie 所需的依赖（readCookies / masterKeyFrom）');
  }

  const binary = findTabbitBinary();
  if (!binary) {
    throw new Error(
      '找不到 Tabbit 浏览器。请确认已安装 Tabbit，或改用「手动粘贴 Cookie」。',
    );
  }

  // 复用已有的 profile：如果这个 key 之前登录过，直接用同一个目录，
  // 里面的 Google SSO 状态还在，可能免密。
  //
  // 第一版每次都 mkdtemp 新目录，导致"第二次打开还是没登录"——
  // 用户以为登录丢了，其实只是换了一个空 profile。
  const directory = profileDirFor(accountKey);
  const existed = fs.existsSync(path.join(directory, 'Default', 'Network', 'Cookies'));
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  clearSingletonLocks(directory);

  const port = await findFreePort();
  onProgress?.(
    existed
      ? '正在打开 Tabbit 窗口（这个 profile 之前登录过，可能免密）…'
      : '正在打开独立的 Tabbit 窗口（不会影响你正在用的那个）…',
  );

  const child = spawn(
    binary,
    [
      `--user-data-dir=${directory}`,
      `--remote-debugging-port=${port}`,
      '--no-first-run',
      '--no-default-browser-check',
      `https://${host}/newtab`,
    ],
    { windowsHide: false, stdio: 'ignore', detached: false },
  );

  let conn = null;
  /** CDP 在窗口存活期间读到的 cookie（优先用这份，不必等文件锁释放） */
  let fromCdp = null;
  /** spawn 的失败要记下来，不能在 finally 里当成"已退出"忽略 */
  let spawnError = null;
  child.on('error', (error) => {
    // 没有这个监听，spawn 失败会抛未捕获的 'error' 事件，
    // **把整个 DSH 宿主进程打崩**——不是这个请求失败，是所有会话一起挂。
    spawnError = error;
  });
  try {
    const wsUrl = await waitForCdp(port, { timeoutMs: 30000 });
    conn = await CdpConnection.open(wsUrl);
    onProgress?.('窗口已打开，请在弹出的 Tabbit 里登录。登录完成后会自动读取，不用点别的。');

    const deadline = Date.now() + timeoutMs;
    let pollCount = 0;
    let sawToken = false;
    while (Date.now() < deadline) {
      pollCount += 1;
      // 直接用 CDP 读 cookie 判断是否已登录。
      //
      // 修正一个我先前的错误结论：`Storage.getCookies` **是能读到 token 的**。
      // 之前读到 1 个，是因为那个窗口是全新空 profile（还没登录）。
      // 用已登录的 profile 实测能读到 45 个 cookie，含 token / user_id / SAPISID。
      //
      // 也不再依赖"页面跳转"判断——实测 Tabbit 登录后页面**一直停在 /newtab**，
      // 从不跳走，所以等跳转必然超时。
      try {
        const { cookies } = await conn.send('Storage.getCookies', {});
        const list = cookies || [];
        const parsed = cookieHeaderFrom(list, { host });
        if (parsed) {
          sawToken = true;
          // 窗口还活着时就把 cookie 拿到手，省掉"关窗口→等锁释放→读磁盘"
          // 这一段最容易失败的环节。
          fromCdp = parsed;
          await new Promise((r) => setTimeout(r, 800));
          break;
        }
        if (pollCount % 20 === 0) {
          onProgress?.(`还在等待登录…（当前 ${list.length} 个 cookie，尚未出现 token）`);
        }
      } catch {
        /* 探测失败不算致命 */
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    if (!sawToken) {
      onProgress?.('等待超时，会尝试从磁盘再读一次…');
    }
  } finally {
    try {
      // 给 Browser.close 一个短超时：它卡住会让 finally 永不返回，
      // 结果窗口不关、缓存不清、HTTP 请求挂死。
      await conn?.send('Browser.close', {}, { timeoutMs: 5000 });
    } catch {
      /* 已经关了，或者没响应——下面还有 kill 兜底 */
    }
    conn?.close();
    // 兜底：等 5 秒还不退就强杀。Chromium 完整退出要写盘，2 秒常常不够。
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* 已退出 */
        }
        resolve();
      }, 5000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    // 关掉之后文件锁才释放；此时清缓存最安全
    cleanProfileCache(directory);
  }

  // 优先用 CDP 在窗口存活期间拿到的 cookie。
  // 只有 CDP 没拿到（比如超时后用户才登录）才回退到读磁盘。
  if (fromCdp) return fromCdp;

  // spawn 直接失败（找不到 exe、权限不足、杀软拦截）时，给准确原因，
  // 不要让用户看到"没找到登录态"这种误导性结论。
  if (spawnError) {
    throw new Error(
      `无法启动 Tabbit：${spawnError.message}。请确认 Tabbit 已安装且可以正常打开。`,
    );
  }

  const parsed = await readProfileCookies(directory, { host, readCookies, masterKeyFrom });
  if (!parsed) {
    throw new Error(
      '窗口已关闭，但里面没有找到登录态。请确认在弹出的窗口里完成了登录（能看到 Tabbit 主界面），再重试。',
    );
  }
  return parsed;
}
