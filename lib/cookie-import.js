// 从 Tabbit Browser 的本地 profile 直接导入登录态（cookie）。
//
// 为什么这条路值得做（实测结论）：
//   - Tabbit 的 cookie 是 Chrome 传统的 `v10` 加密（不是 Chrome 127+ 的 v20 App-Bound），
//     主密钥在 `Local State` 的 `os_crypt.encrypted_key`，用当前用户的 DPAPI 就能解。
//   - 因此**不需要**开 `--remote-debugging-port`、不需要 CDP、不需要用户手动复制 cookie。
//     用户点一下「从 Tabbit 导入」，插件自己去读。
//
// 安全边界：
//   - 只在本机解密，只读取 `*tabbit*` 域的 cookie，明文只在内存里存在。
//   - 落盘的是插件自己的加密副本（见 store.js），不是浏览器原文件。
//   - 不做任何网络上传。
//
// 多 profile（2026-12 起）：
//   Tabbit 2.0 支持同一台机器多个 Chromium profile（Default、Profile 1…），
//   各自登录着不同的 Tabbit 账号（国际版 intl / 国内版 cn）。
//   调用方应当显式传 `profile` 选一个；不传时退化为 old 行为（只找 Default）。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** 常见的 Tabbit profile 根目录（Windows）。 */
export function defaultProfileRoots() {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  // 去重：`Tabbit\User Data` 曾在数组里出现两次，导致 listProfiles 返回重复项
  // （设置页 <select> 会出现重复 option，React key 也会冲突）。
  return [...new Set([
    path.join(local, 'Tabbit', 'User Data'),
    path.join(local, 'Tabbit Browser', 'User Data'),
  ])];
}

/**
 * 列出根目录下所有可用 profile 名（Default / Profile 1 / ...）。
 * 用于设置页的 profile 选择器。目录不可读时返回空数组。
 */
export function listProfiles(root) {
  const dirs = [];
  const seen = new Set();
  for (const r of root ? [root] : defaultProfileRoots()) {
    if (!fs.existsSync(r)) continue;
    try {
      for (const entry of fs.readdirSync(r, { withFileTypes: true })) {
        if (entry.isDirectory() && /^(Default|Profile \d+)$/.test(entry.name)) {
          // 按 name 去重（不同 root 下同名 profile 只保留第一次出现）
          if (seen.has(entry.name)) continue;
          seen.add(entry.name);
          dirs.push({ root: r, name: entry.name, dir: path.join(r, entry.name) });
        }
      }
    } catch { /* 目录不可读 */ }
  }
  return dirs;
}

/**
 * 找到含 Cookies 的 profile 目录。
 *
 * Tabbit 2.0 起同一台机器可以有多个 Chromium profile（Default、Profile 1...），
 * 每个 profile 登录着不同的 Tabbit 账号（国际版/国内版、谷歌/手机号）。
 * 指定 `name` 时只找那一个；不指定时按 readdir 顺序取第一个——
 * 这是旧行为，保留它只为兼容老调用方。
 *
 * @param {string} root User Data 根目录
 * @param {string} [name] profile 名（"Default" | "Profile 1" …）
 */
export function findProfile(root, name) {
  const candidates = [];
  if (name) {
    // profile 名只允许 Default / Profile N。否则 `../` 之类可以逃出 User Data 根目录
    // （虽然 /import 端点也校验了，这里再挡一道：findProfile 也可能被其他调用方直接用）。
    if (!/^(Default|Profile \d+)$/.test(name)) return null;
    candidates.push(path.join(root, name));
  } else {
    candidates.push(root);
    try {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory() && /^(Default|Profile \d+)$/.test(entry.name)) {
          candidates.push(path.join(root, entry.name));
        }
      }
    } catch { /* 目录不可读 */ }
  }

  for (const dir of candidates) {
    for (const rel of [['Network', 'Cookies'], ['Cookies']]) {
      const p = path.join(dir, ...rel);
      if (fs.existsSync(p)) return { profileDir: dir, cookiePath: p, root };
    }
  }
  return null;
}

/** 用 DPAPI 解出 AES 主密钥。仅 Windows。 */
export async function masterKeyFromLocalState(root) {
  const lsPath = path.join(root, 'Local State');
  if (!fs.existsSync(lsPath)) throw new Error('找不到 Local State，无法取得解密密钥');
  const ls = JSON.parse(fs.readFileSync(lsPath, 'utf8'));
  const b64 = ls?.os_crypt?.encrypted_key;
  if (!b64) throw new Error('Local State 里没有 os_crypt.encrypted_key');
  if (ls?.os_crypt?.app_bound_encrypted_key) {
    // 存在 App-Bound key 时，v10 仍用老路径，但更稳妥的是直接报错让用户走手动 cookie。
    // 目前实测 Tabbit 没有 app_bound_encrypted_key，这里只做提示。
  }
  const raw = Buffer.from(b64, 'base64');
  const prefix = raw.slice(0, 5).toString('latin1');
  if (prefix !== 'DPAPI') throw new Error(`未知的密钥保护方式：${prefix}`);

  if (process.platform !== 'win32') {
    throw new Error('自动导入目前只支持 Windows（依赖 DPAPI）');
  }
  const ps = `
Add-Type -AssemblyName System.Security
$bytes = [Convert]::FromBase64String('${raw.slice(5).toString('base64')}')
$plain = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
Write-Output ([Convert]::ToBase64String($plain))
`;
  const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8',
    windowsHide: true,
  });
  const key = Buffer.from(stdout.trim(), 'base64');
  if (key.length !== 32) throw new Error(`主密钥长度异常：${key.length}`);
  return key;
}

/**
 * 解一条 v10 cookie。
 * 新版 Chrome 会在明文前加 32 字节的 SHA256(host_key) 做域绑定校验，需要剥掉。
 */
function decryptV10(encBuf, key, hostKey) {
  if (encBuf.slice(0, 3).toString('latin1') !== 'v10') return null;
  const nonce = encBuf.slice(3, 15);
  const tag = encBuf.slice(encBuf.length - 16);
  const ct = encBuf.slice(15, encBuf.length - 16);
  let plain;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key, nonce);
    d.setAuthTag(tag);
    plain = Buffer.concat([d.update(ct), d.final()]);
  } catch {
    return null;
  }
  // 剥掉 32 字节域绑定前缀（若匹配）
  if (plain.length > 32) {
    const expect = crypto.createHash('sha256').update(String(hostKey || '')).digest();
    if (plain.slice(0, 32).equals(expect)) return plain.slice(32).toString('utf8');
  }
  // 有些版本不写前缀，直接是明文
  const s = plain.toString('utf8');
  return s;
}

/**
 * 把被占用的文件复制到临时路径。
 *
 * 关键点：Chrome 系浏览器打开 Cookies 时用的是「共享读」而非独占，
 * 所以用 Node 的 copyFileSync 会 EBUSY，但用允许共享的句柄可以读出来。
 * 这里先试普通复制，失败则退到「共享读 + 流式拷贝」，最后才报错。
 */
async function copyWithSharing(src, dst) {
  try {
    fs.copyFileSync(src, dst);
    return;
  } catch (e) {
    if (!/EBUSY|EPERM|EACCES/i.test(e.code || '')) throw e;
  }
  // 用 PowerShell 以 FileShare.ReadWrite 打开并拷贝（Windows 特有）
  if (process.platform !== 'win32') {
    throw new Error('Cookie 文件被占用，且当前平台不支持共享读取。请完全退出 Tabbit 后重试。');
  }
  const ps = `
$src = '${src.replace(/'/g, "''")}'
$dst = '${dst.replace(/'/g, "''")}'
$fs = [System.IO.File]::Open($src, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
try {
  $out = [System.IO.File]::Create($dst)
  try { $fs.CopyTo($out) } finally { $out.Dispose() }
} finally { $fs.Dispose() }
`;
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  try {
    await promisify(execFile)('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8',
      windowsHide: true,
    });
  } catch {
    // 把 PowerShell 的原始报错吞掉，换成用户能执行的一句话。
    //
    // 原来的实现把整段 `[System.IO.File]::Open ... Exception calling "Open"`
    // 连同中文乱码一起抛给用户，看起来像插件崩了。真实原因只有一个：
    // **Tabbit 正在运行，Chromium 对 Cookie 库加了独占锁。**
    // 用户需要知道的不是 .NET 堆栈，而是"关掉 Tabbit 再试"。
    throw new Error(
      'Tabbit 正在运行，它的 Cookie 数据库被独占锁定，读不出来。\n' +
      '请「完全退出」Tabbit —— 右键系统托盘里的 Tabbit 图标选退出，只关窗口不算 —— ' +
      '然后再点一次「从 Tabbit 导入」。',
    );
  }
}

/** 读出指定域的所有 cookie（解密后）。 */
export async function readCookies(cookiePath, key, domainFilter) {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    throw new Error('当前 Node 不支持 node:sqlite（需要 22.5+），无法自动导入');
  }

  // 复制一份再读，避免浏览器持有锁。Tabbit 运行时用共享读也能拷出来。
  const tmp = path.join(os.tmpdir(), `tabbit-cookies-${crypto.randomUUID()}.db`);
  let copied = false;
  let lastErr;
  for (let i = 0; i < 3; i++) {
    try {
      await copyWithSharing(cookiePath, tmp);
      copied = true;
      break;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 300 * (i + 1)));
    }
  }
  if (!copied) {
    // copyWithSharing 已经给出了可执行的原因，这里不要再套一层技术细节。
    throw lastErr instanceof Error ? lastErr : new Error('读取 Cookie 数据库失败，请完全退出 Tabbit 后重试。');
  }

  let db;
  try {
    db = new DatabaseSync(tmp, { readOnly: true });
    const rows = db
      .prepare(
        `SELECT host_key, name, value, encrypted_value, is_httponly, is_secure
         FROM cookies WHERE host_key LIKE ?`
      )
      .all(domainFilter);

    const out = [];
    for (const r of rows) {
      const enc = Buffer.from(r.encrypted_value || []);
      let value = r.value || '';
      if (enc.length) {
        const dec = decryptV10(enc, key, r.host_key);
        if (dec == null) continue;
        value = dec;
      }
      if (!value) continue;
      out.push({
        host: r.host_key,
        name: r.name,
        value,
        httpOnly: !!r.is_httponly,
        secure: !!r.is_secure,
      });
    }
    return out;
  } finally {
    try { db?.close(); } catch { /* 已关闭 */ }
    try { fs.unlinkSync(tmp); } catch { /* 文件仍被占用，留待系统清理 */ }
  }
}

/**
 * 从 Tabbit 导入登录态。三条路依次尝试：
 *   ① CDP（Tabbit 以 --remote-debugging-port 启动时）—— 最可靠，Tabbit 开着也能取
 *   ② 离线解密本地 Cookie 库 —— 需要 Tabbit 完全退出（Chrome 系对该文件独占锁）
 *   ③ 手动粘贴 —— 前两条都失败时由用户提供
 *
 * @param {{profileRoot?: string, profile?: string, cdpPort?: number, prefer?: 'cdp'|'offline', host?: string}} options
 *   `profile` 是 profile 名（"Default" / "Profile 1" …）；不传则沿用旧行为（取第一个）。
 *   `host` 是期望的 API 域名；不传则按 profile 的 region 推断（intl → web.tabbit.ai，cn → web.tabbit.com）。
 */
export async function importFromTabbit({ profileRoot, profile, cdpPort = 9223, prefer = 'cdp', host } = {}) {
  const errors = [];

  const tryCdp = async () => {
    // ⚠️ CDP 路径拿不到「指定 profile」的 cookie：`Network.getAllCookies` 返回的是调试端口所连
    // 那个实例当前 profile 的全部 cookie（通常是 Default），与 `profile` 参数无关。
    // 所以指定了 profile 时根本不把它放进候选顺序（见下方 order），只走离线解密。
    const cookies = await readCookiesViaCdp(cdpPort);
    return buildResult(cookies, { source: 'cdp', profileDir: `CDP:${cdpPort}`, host });
  };

  const tryOffline = async () => {
    const roots = profileRoot ? [profileRoot] : defaultProfileRoots();
    // 不指定 profile（旧调用方 / 只有一个已登录 profile 的老前端）时：
    // 不能只拿第一个「有 Cookies 文件」的 profile —— 那个 profile 可能没登录
    // （token 不存在），而真正登录的是 Profile 1。所以按 Default → Profile N
    // 依次解密，第一个读出有效登录态的就是它。
    if (!profile) {
      const tried = [];
      let lastErr;
      for (const r of roots) {
        if (!fs.existsSync(r)) continue;
        for (const p of listProfiles(r)) {
          try {
            const found = findProfile(r, p.name);
            if (!found) continue;
            const key = await masterKeyFromLocalState(found.root);
            const cookies = await readCookies(found.cookiePath, key, '%tabbit%');
            return buildResult(cookies, {
              source: 'offline',
              profileDir: found.profileDir,
              profileName: p.name,
              host: host || hostForProfile(found.root, p.name) || undefined,
            });
          } catch (e) {
            tried.push(`${p.name}: ${e.message}`);
            lastErr = e;
          }
        }
      }
      if (tried.length) {
        throw new Error(`没有可用的已登录 profile：\n- ${tried.join('\n- ')}`);
      }
      throw lastErr || new Error(
        '找不到 Tabbit 的浏览器数据目录。请确认已安装 Tabbit Browser 并至少登录过一次，' +
        '或在设置里手动填写 cookie。'
      );
    }

    let found = null;
    for (const r of roots) {
      if (!fs.existsSync(r)) continue;
      found = findProfile(r, profile);
      if (found) break;
    }
    if (!found) {
      throw new Error(
        '找不到 Tabbit 的浏览器数据目录（profile: ' + profile + '）。请确认已安装 Tabbit Browser 并至少登录过一次，' +
        '或在设置里手动填写 cookie。'
      );
    }
    const key = await masterKeyFromLocalState(found.root);
    const cookies = await readCookies(found.cookiePath, key, '%tabbit%');
    return buildResult(cookies, {
      source: 'offline',
      profileDir: found.profileDir,
      profileName: profile,
      host: host || hostForProfile(found.root, profile) || undefined,
    });
  };

  const order = profile
    ? [tryOffline]                       // 指定 profile：只走离线解密（CDP 选不了 profile）
    : (prefer === 'offline' ? [tryOffline, tryCdp] : [tryCdp, tryOffline]);
  for (const fn of order) {
    try {
      return await fn();
    } catch (e) {
      errors.push(e.message);
    }
  }
  throw new Error(
    '自动导入失败，可改用「手动粘贴 Cookie」。原因：\n- ' + errors.join('\n- ')
  );
}

/**
 * 从 profile 的 Preferences 推断 API 域名。
 * Tabbit 把区域写在 `tabbit.profile.region`：intl → web.tabbit.ai，cn → web.tabbit.com。
 * 读不到就返回 undefined，由调用方回退到默认。
 */
export function hostForProfile(root, profile) {
  if (!profile) return undefined;
  try {
    const prefs = JSON.parse(
      fs.readFileSync(path.join(root, profile, 'Preferences'), 'utf8')
    );
    const region = prefs?.tabbit?.profile?.region;
    if (region === 'cn') return 'web.tabbit.com';
    if (region === 'intl') return 'web.tabbit.ai';
  } catch { /* 读不到 */ }
  return undefined;
}

/**
 * 解析一段 Cookie 头字符串，转成统一的 cookie 列表结构。
 * 用于「手动粘贴」路径，也用于从已存储的 cookie 复原。
 */
export function parseCookieHeader(cookieHeader, host = 'web.tabbit.ai') {
  const out = [];
  for (const part of String(cookieHeader || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (!name) continue;
    out.push({ host, name, value, httpOnly: false, secure: true });
  }
  return out;
}

/**
 * 从一段 Cookie 头字符串构造导入结果（不读浏览器、不联网）。
 * 这是「手动粘贴」与「复用已存 cookie」的公共路径。
 */
export function fromCookieHeader(cookieHeader, meta = {}) {
  const cookies = parseCookieHeader(cookieHeader, meta.host);
  return buildResult(cookies, {
    source: meta.source || 'manual',
    profileDir: meta.profileDir || '',
    host: meta.host,
  });
}

/** 通过 CDP 从运行中的 Tabbit 取 cookie（最可靠）。 */
async function readCookiesViaCdp(port) {
  let ver;
  try {
    ver = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json());
  } catch {
    throw new Error(`CDP 不可达（127.0.0.1:${port}）：Tabbit 未以调试端口启动`);
  }
  const ws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error('CDP WebSocket 连接失败'));
    setTimeout(() => rej(new Error('CDP 连接超时')), 8000);
  });

  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
    }
  };
  const send = (method, params = {}, sid) =>
    new Promise((res, rej) => {
      const i = ++id;
      pending.set(i, { resolve: res, reject: rej });
      ws.send(JSON.stringify({ id: i, method, params, ...(sid ? { sessionId: sid } : {}) }));
      setTimeout(() => {
        if (pending.has(i)) { pending.delete(i); rej(new Error('CDP 超时: ' + method)); }
      }, 15000);
    });

  try {
    const { targetInfos } = await send('Target.getTargets');
    const page = targetInfos.find((t) => t.type === 'page' && t.url.includes('tabbit'));
    if (!page) throw new Error('Tabbit 里没有已打开的页面');
    const { sessionId } = await send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
    const r = await send('Network.getAllCookies', {}, sessionId);
    return (r.cookies || [])
      .filter((c) => /(^|\.)tabbit\.(ai|com)$|(^|\.)tabbit-ai\.com$/.test(c.domain))
      .map((c) => ({
        host: c.domain,
        name: c.name,
        value: c.value,
        httpOnly: !!c.httpOnly,
        secure: !!c.secure,
      }));
  } finally {
    try { ws.close(); } catch { /* 已关闭 */ }
  }
}

/** 把 cookie 列表拼成结果（去重 + 提取 token/user_id/过期时间）。 */
function buildResult(cookies, meta) {
  const token = cookies.find((c) => c.name === 'token');
  if (!token) {
    throw new Error('在 Tabbit 的 cookie 里没找到 token，可能尚未登录。请先在 Tabbit 里登录。');
  }

  // 同一个名字可能在 web.tabbit.ai / web.tabbit.com / skills.tabbit-ai.com 各存一份，
  // 按 name 去重，优先保留**当前 API 域名**的那份（国际版和国内版都能认）。
  //
  // ⚠️ 2026-12 起一台机器可能有多个 profile（国际版 Default + 国内版 Profile 1）：
  //   如果调用方没传 host（比如旧的 /import 路径），我们按 cookie 里 token 的 issuer 推断。
  //   token JWT 的 iss 是 `https://web.tab-browser.com` 之类，不能直接用；
  //   所以改为「哪个域名有 token 就用哪个」——两者都有时优先 web.tabbit.ai（保持旧行为）。
  //   域名规则与 CDP 路径的过滤保持一致（含 tabbit-ai.com —— skills 站点的域名）。
  const isTabbit = (host) => /(^|\.)tabbit\.(ai|com)$|(^|\.)tabbit-ai\.com$/.test(host || '');
  const relevant = cookies.filter((c) => isTabbit(c.host));
  let preferred = meta?.host;
  if (!preferred) {
    // 若 cookies 里只有 .com 的 token，说明是 cn 账号
    const hasAi = relevant.some((c) => c.name === 'token' && c.host.endsWith('tabbit.ai'));
    const hasCom = relevant.some((c) => c.name === 'token' && c.host.endsWith('tabbit.com'));
    preferred = hasAi ? 'web.tabbit.ai' : (hasCom ? 'web.tabbit.com' : 'web.tabbit.ai');
  }
  const byName = new Map();
  for (const c of relevant) {
    const existing = byName.get(c.name);
    if (!existing) { byName.set(c.name, c); continue; }
    if (c.host === preferred && existing.host !== preferred) byName.set(c.name, c);
  }
  const deduped = [...byName.values()];
  const cookieHeader = deduped.map((c) => `${c.name}=${c.value}`).join('; ');
  const userId = deduped.find((c) => c.name === 'user_id')?.value;

  let expiresAt;
  try {
    const payload = JSON.parse(Buffer.from(token.value.split('.')[1], 'base64url').toString('utf8'));
    if (payload.exp) expiresAt = new Date(payload.exp * 1000).toISOString();
  } catch { /* 非 JWT 或解析失败，忽略 */ }

  return {
    cookie: cookieHeader,
    userId,
    expiresAt,
    profileDir: meta.profileDir,
    // 实际读到的 profile 名（不指定 profile 自动探测时，可能是 Profile 1 而 Default 未登录）
    profile: meta.profileName || null,
    // 这张票属于哪个 API 域名（用于多 profile 时选对 host）
    host: preferred,
    count: deduped.length,
    source: meta.source,
  };
}
