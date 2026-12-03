// 共用测试引导：优先从已存储的账号拿 cookie，失败再走浏览器导入
// 这样自测不依赖「Tabbit 是否开着」「是否有调试端口」
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fromCookieHeader } from '../lib/cookie-import.js';

function storePath() {
  return path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'tabbit-connect.json');
}

/**
 * 拿到一个可用的登录态。
 * 优先：已存储的账号（插件正常安装后一定会有）
 * 兜底：从浏览器导入
 */
export async function getSession() {
  // 1. 先试已存储的账号
  try {
    const { loadStore } = await import('../lib/store.js');
    const store = loadStore();
    const acc = (store.accounts || []).find((a) => a.enabled !== false && a.cookie);
    if (acc) {
      const session = fromCookieHeader(acc.cookie, { source: 'store' });
      return { ...session, accountId: acc.id, label: acc.label, fromStore: true };
    }
  } catch { /* 存储不可用，继续 */ }

  // 2. 再从浏览器导入
  const { importFromTabbit } = await import('../lib/cookie-import.js');
  const imp = await importFromTabbit();
  return { ...imp, fromStore: false };
}

export function haveStore() {
  try {
    return fs.existsSync(storePath());
  } catch {
    return false;
  }
}
