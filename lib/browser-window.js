// 账户浏览器窗口：用某个账号的隔离 profile 打开一个 Tabbit
//
// ## 它解决什么问题
//
// Tabbit 浏览器一次只能登一个账号，换号必须退出登录，而退出登录会让服务端
// **吊销**那个账号的凭证。插件用独立 profile 各存一份登录态（见 login-window.js），
// 但用户仍然看不到那些账号里到底有什么——比如之前留下的聊天记录。
//
// 这个模块负责：**用某个账号的 profile 打开一个可见的 Tabbit 窗口**，
// 让用户能像操作普通浏览器一样进去看、删记录、提问。
//
// ## 关键教训：不能靠 spawn 返回的 pid
//
// 实测（2026-12-05）：`spawn` 出来的进程**立刻退出**，真正的浏览器是它拉起的
// 另一个进程（同样的命令行带 `--user-data-dir=<我们的目录>`）。
// 所以早期版本里 `child.on('exit')` 一触发就以为"窗口关了"，实际窗口还在，
// 用户点了叉之后插件还以为开着，必须再点一次"关闭窗口"才真关。
//
// 现在的做法：**按命令行里的 profile 目录识别进程树**，不依赖 spawn 句柄。
// 判断"窗口是否还在"用主窗口句柄，而不是进程存活——
// 因为用户点叉之后进程可能还在（Chromium 的收尾），但已经没有可见窗口了。
//
// ## 生命周期（用户明确要求）
//
//   · 用户点窗口的叉 → 视为关闭，插件把该 profile 的残余进程一并收掉
//   · DSH 关闭 → 所有窗口跟着关，不留残留
//   · 关掉之后可以再次打开（profile 里的登录态还在）

import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { findTabbitBinary, profileDirFor, clearSingletonLocks, cleanProfileCache } from './login-window.js';

const execFileAsync = promisify(execFile);

/** 正在运行的窗口：accountId → { key, profileDir, startedAt } */
const running = new Map();

/**
 * 列出某个 profile 目录下的所有 Tabbit 进程。
 *
 * 用 PowerShell 读命令行——Windows 上没有更轻的办法拿到 CommandLine。
 * 返回 `[{ pid, hasWindow, isBrowser, title }]`。
 */
async function processesForProfile(profileDir) {
  if (process.platform !== 'win32') return [];
  const escaped = profileDir.replace(/'/g, "''");
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
$target = '${escaped}'
Get-CimInstance Win32_Process -Filter "Name='Tabbit Browser.exe'" |
  Where-Object { $_.CommandLine -and $_.CommandLine.Contains($target) } |
  ForEach-Object {
    $p = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
    [PSCustomObject]@{
      Pid = [int]$_.ProcessId
      HasWindow = if ($p) { [int]($p.MainWindowHandle -ne 0) } else { 0 }
      Type = if ($_.CommandLine -match '--type=([a-z-]+)') { $Matches[1] } else { 'browser' }
      Title = if ($p) { [string]$p.MainWindowTitle } else { '' }
    }
  } | ConvertTo-Json -Compress
`;
  try {
    const { stdout } = await execFileAsync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
    );
    const text = String(stdout).trim();
    if (!text) return [];
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

/** 杀掉给 pid 的整棵进程树。 */
async function killTree(pid) {
  if (!pid) return false;
  try {
    if (process.platform === 'win32') {
      await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    } else {
      process.kill(pid, 'SIGKILL');
    }
    return true;
  } catch {
    return false;
  }
}

/** 把这个 profile 的所有进程都收掉（包括已无窗口的残余）。 */
async function killProfileProcesses(profileDir) {
  const procs = await processesForProfile(profileDir);
  if (procs.length === 0) return 0;
  let killed = 0;
  // 主进程优先：杀掉它，子进程会跟着走；再兜底清理剩余
  const sorted = [...procs].sort((a, b) => (a.Type === 'browser' ? -1 : 1) - (b.Type === 'browser' ? -1 : 1));
  for (const p of sorted) {
    if (await killTree(p.Pid)) killed += 1;
  }
  return killed;
}

/**
 * 某个账号的窗口现在是不是真的开着。
 *
 * 判据是**有可见窗口**，不是进程存活：
 * 用户点了叉之后 Chromium 可能还在收尾，但那个窗口已经不可见了，
 * 对用户来说就是关掉了。
 */
export async function windowState(accountId) {
  const id = String(accountId || '');
  const info = running.get(id);
  if (!info) return { open: false, known: false };
  const procs = await processesForProfile(info.profileDir);
  const visible = procs.find((p) => p.HasWindow === 1);
  if (!visible) {
    // 窗口没了。可能是用户点了叉——顺手把残余进程收掉，避免"关了还在跑"。
    if (procs.length > 0) await killProfileProcesses(info.profileDir);
    running.delete(id);
    try {
      cleanProfileCache(info.profileDir);
    } catch {
      /* 清理失败无所谓 */
    }
    return { open: false, known: true };
  }
  return { open: true, known: true, pid: visible.Pid, title: visible.Title };
}

/** 同步判断，给不需要 await 的场合用（会稍慢，但能用）。 */
export function isRunning(accountId) {
  const id = String(accountId || '');
  if (!running.has(id)) return false;
  const info = running.get(id);
  try {
    const out = execFileSync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command',
        `$t='${info.profileDir.replace(/'/g, "''")}'; ` +
        `(Get-CimInstance Win32_Process -Filter "Name='Tabbit Browser.exe'" | ` +
        `Where-Object { $_.CommandLine -and $_.CommandLine.Contains($t) } | ` +
        `ForEach-Object { (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue).MainWindowHandle } | ` +
        `Where-Object { $_ -ne 0 } | Measure-Object).Count`],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 },
    );
    return Number(String(out).trim()) > 0;
  } catch {
    return false;
  }
}

/** 当前所有打开的窗口（设置页展示用）。 */
export function listRunning() {
  return [...running.entries()].map(([id, info]) => ({
    accountId: id,
    profileKey: info.key,
    startedAt: info.startedAt,
  }));
}

/**
 * 打开某个账号的浏览器窗口。
 *
 * @param {object} options
 * @param {string} options.accountId  账号 id（用于登记）
 * @param {string} options.profileKey profile 目录标识
 * @param {string} [options.host]     打开时落到哪个域名
 * @param {(msg:string)=>void} [options.onLog]
 * @returns {Promise<{opened:boolean, pid?:number, reason?:string}>}
 */
export async function openAccountWindow({ accountId, profileKey, host = 'web.tabbit.ai', onLog } = {}) {
  const id = String(accountId || '');
  if (!id) throw new Error('缺少账号 id');
  if (!profileKey) {
    return { opened: false, reason: '这个账号没有对应的浏览器 profile（不是用隔离窗口登录的）' };
  }

  const directory = profileDirFor(profileKey);

  // 已经开着就直接返回，不要开第二个
  const existing = await windowState(id);
  if (existing.open) {
    return { opened: true, pid: existing.pid, reason: '窗口已经开着' };
  }

  const binary = findTabbitBinary();
  if (!binary) {
    return { opened: false, reason: '找不到 Tabbit 浏览器可执行文件' };
  }
  if (!fs.existsSync(path.join(directory, 'Default', 'Network', 'Cookies'))) {
    return { opened: false, reason: '这个 profile 里还没有登录态，请先用隔离窗口登录一次' };
  }

  // 上次非正常退出可能留下单实例锁，会导致启动失败
  clearSingletonLocks(directory);

  onLog?.(`正在打开账号 ${id} 的浏览器窗口…`);
  const child = spawn(
    binary,
    [
      `--user-data-dir=${directory}`,
      '--no-first-run',
      '--no-default-browser-check',
      // 故意**不加**调试端口：这是给用户看的窗口，不是给插件控制的。
      `https://${host}/newtab`,
    ],
    { stdio: 'ignore', detached: false, windowsHide: false },
  );

  // 注意：这个 child 很可能几秒内就退出（启动器角色），
  // 所以**不要**把它的 exit 当作窗口关闭的信号。
  child.on('error', (error) => onLog?.(`窗口启动失败：${error.message}`));
  child.unref?.();

  running.set(id, { key: profileKey, profileDir: directory, startedAt: Date.now() });

  // 等一小会儿让真正的浏览器进程起来，然后报一个可靠的 pid
  await new Promise((r) => setTimeout(r, 2500));
  const procs = await processesForProfile(directory);
  const visible = procs.find((p) => p.HasWindow === 1);
  if (!visible) {
    onLog?.('窗口似乎没有起来，可能是 profile 被占用或 Tabbit 启动失败');
    return { opened: false, reason: '窗口没有起来。请确认 Tabbit 没有被别的程序占用，或稍后重试' };
  }
  onLog?.(`窗口已打开（PID ${visible.Pid}）`);
  return { opened: true, pid: visible.Pid };
}

/**
 * 关闭某个账号的窗口。
 *
 * 会把该 profile 下的**所有**进程都收掉，包括用户点叉之后残留的那些，
 * 确保"关闭"是真的关闭。
 */
export async function closeAccountWindow(accountId, { onLog } = {}) {
  const id = String(accountId || '');
  const info = running.get(id);
  if (!info) return { closed: false, reason: '这个账号的窗口没有开着' };
  const killed = await killProfileProcesses(info.profileDir);
  running.delete(id);
  try {
    cleanProfileCache(info.profileDir);
  } catch {
    /* 忽略 */
  }
  onLog?.(`已关闭账号 ${id} 的浏览器窗口（清理了 ${killed} 个进程）`);
  return { closed: true, killed };
}

/** 关闭全部窗口。DSH 退出时调用。 */
export async function closeAllWindows({ onLog } = {}) {
  const ids = [...running.keys()];
  if (ids.length === 0) return { closed: 0 };
  onLog?.(`正在关闭 ${ids.length} 个浏览器窗口…`);
  await Promise.all(ids.map((id) => closeAccountWindow(id, { onLog }).catch(() => null)));
  return { closed: ids.length };
}

/**
 * 注册退出钩子：进程收到退出信号时把窗口收掉。
 *
 * 这是兜底——真正可靠的是插件 dispose 时主动调 closeAllWindows()。
 * 进程被强杀时这段跑不到，但 `--user-data-dir` 隔离保证即使残留也不会污染主实例。
 */
export function installExitHandlers() {
  const handler = () => {
    for (const [, info] of running) {
      try {
        execFileSync(
          'powershell',
          ['-NoProfile', '-NonInteractive', '-Command',
            `$t='${info.profileDir.replace(/'/g, "''")}'; ` +
            `Get-CimInstance Win32_Process -Filter "Name='Tabbit Browser.exe'" | ` +
            `Where-Object { $_.CommandLine -and $_.CommandLine.Contains($t) } | ` +
            `ForEach-Object { taskkill /PID $_.ProcessId /T /F 2>$null }`],
          { stdio: 'ignore', windowsHide: true, timeout: 8000 },
        );
      } catch {
        /* 尽力而为 */
      }
    }
    running.clear();
  };

  process.once('exit', handler);
  return () => process.removeListener('exit', handler);
}
