// 插件自己的持久化：账号列表（含 cookie）。
//
// 安全设计：
//   - cookie 是完整登录凭据（含 httpOnly token），**不能明文落盘**。
//   - 用 DPAPI（Windows 当前用户）加密整个账号数组，再存 JSON。
//   - 非 Windows 平台退回 AES-256-GCM + 本机随机密钥（密钥文件权限收紧）。
//   - 文件落在 DSH_HOME 下，不写到工作区，不进 git。
//
// 为什么不用 ctx.credentials：
//   credentials 适合"一个 key 一个值"，这里是可变长度的账号数组，
//   且要支持多账号增删，用独立的加密文件更直接。README 里会说明这一点。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const FILE_NAME = 'tabbit-connect.json';

function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

export function storePath() {
  return path.join(dshHome(), FILE_NAME);
}

/** Windows：用 DPAPI 加密（只当前用户可解）。 */
function dpapiProtect(plainBuf) {
  const b64 = plainBuf.toString('base64');
  const ps = `
Add-Type -AssemblyName System.Security
$bytes = [Convert]::FromBase64String('${b64}')
$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
Write-Output ([Convert]::ToBase64String($enc))
`;
  const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8',
    windowsHide: true,
  });
  return Buffer.from(out.trim(), 'base64');
}

function dpapiUnprotect(encBuf) {
  const b64 = encBuf.toString('base64');
  const ps = `
Add-Type -AssemblyName System.Security
$bytes = [Convert]::FromBase64String('${b64}')
$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
Write-Output ([Convert]::ToBase64String($dec))
`;
  const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8',
    windowsHide: true,
  });
  return Buffer.from(out.trim(), 'base64');
}

/** 非 Windows：AES-256-GCM + 本机密钥文件。 */
function localKey() {
  const keyPath = path.join(dshHome(), '.tabbit-connect.key');
  if (fs.existsSync(keyPath)) return fs.readFileSync(keyPath);
  const key = crypto.randomBytes(32);
  fs.mkdirSync(path.dirname(keyPath), { recursive: true });
  fs.writeFileSync(keyPath, key, { mode: 0o600 });
  try { fs.chmodSync(keyPath, 0o600); } catch { /* 平台不支持 */ }
  return key;
}

function aesEncrypt(plainBuf) {
  const key = localKey();
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(plainBuf), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}

function aesDecrypt(buf) {
  const key = localKey();
  const iv = buf.slice(0, 12);
  const tag = buf.slice(12, 28);
  const ct = buf.slice(28);
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]);
}

function encrypt(plainBuf) {
  if (process.platform === 'win32') {
    try {
      return { scheme: 'dpapi', data: dpapiProtect(plainBuf).toString('base64') };
    } catch {
      // DPAPI 不可用时退回 AES
    }
  }
  return { scheme: 'aes-gcm', data: aesEncrypt(plainBuf).toString('base64') };
}

function decrypt(scheme, b64) {
  const buf = Buffer.from(b64, 'base64');
  if (scheme === 'dpapi') return dpapiUnprotect(buf);
  if (scheme === 'aes-gcm') return aesDecrypt(buf);
  throw new Error(`未知的加密方式：${scheme}`);
}

/** 读存储。文件不存在或解不开时返回空结构，绝不抛错阻断插件加载。 */
export function loadStore() {
  const p = storePath();
  if (!fs.existsSync(p)) return { version: 1, accounts: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!raw.scheme || !raw.data) return { version: 1, accounts: [] };
    const plain = decrypt(raw.scheme, raw.data);
    const obj = JSON.parse(plain.toString('utf8'));
    return { version: 1, accounts: Array.isArray(obj.accounts) ? obj.accounts : [] };
  } catch {
    // 解密失败（换机器/换用户/文件损坏）——当作空，不删原文件，便于人工排查
    return { version: 1, accounts: [], __loadError: true };
  }
}

/** 写存储（原子写）。 */
export function saveStore(store) {
  const p = storePath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const plain = Buffer.from(JSON.stringify({ accounts: store.accounts || [] }), 'utf8');
  const enc = encrypt(plain);
  const payload = JSON.stringify({ version: 1, scheme: enc.scheme, data: enc.data }, null, 2);
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, payload, { mode: 0o600 });
  fs.renameSync(tmp, p);
  try { fs.chmodSync(p, 0o600); } catch { /* 平台不支持 */ }
}
