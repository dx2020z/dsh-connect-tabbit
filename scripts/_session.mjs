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
 * 读用户真实的账号列表。
 *
 * 两个坑都要避开：
 *   ① store 里的 cookie 是**加密**的，直接读 JSON 只会拿到密文，必须走 loadStore() 解密
 *   ② 自测脚本把 DSH_HOME 指到了临时目录（防止 saveStore 覆盖真实账号），
 *      所以读之前要临时切回真实目录
 *
 * store.js 的 storePath() 是函数，每次调用才读 process.env.DSH_HOME，
 * 所以不需要重新 import 模块，设置好环境变量再调 loadStore() 就行。
 */
async function readRealAccounts() {
  const { loadStore } = await import('../lib/store.js');
  const previous = process.env.DSH_HOME;
  const realHome = path.join(os.homedir(), '.dsh');
  if (previous === realHome) return loadStore().accounts || [];
  try {
    process.env.DSH_HOME = realHome;
    return loadStore().accounts || [];
  } finally {
    process.env.DSH_HOME = previous;
  }
}

/**
 * 拿到一个可用的登录态。
 *
 * 选号策略经过一次修正：原来取"第一个 enabled 的账号"，但第一个往往是早期从
 * 主浏览器导入的那个——它的凭证可能早就被吊销了（用户在 Tabbit 里点过退出登录），
 * 于是所有联网自测都会报 LOGIN_INVALIDATED，看起来像代码坏了。
 *
 * 现在优先挑**凭证验证通过、且没过期**的账号；都没有就按最近导入的挑，
 * 让真实原因（这个号确实失效了）暴露出来，而不是随便抓一个。
 */
export async function getSession() {
  const candidates = (await readRealAccounts()).filter((a) => a.enabled !== false && a.cookie);

  if (candidates.length > 0) {
    // 优先：验证通过且结论没过期
    const verified = candidates.find((a) => a.lastCheckOk === true);
    // 次选：最近导入的（数组顺序里靠后的）
    const acc = verified || candidates[candidates.length - 1];
    const session = fromCookieHeader(acc.cookie, { source: 'store' });
    return { ...session, accountId: acc.id, label: acc.label, fromStore: true };
  }

  // 一个账号都没有，才去浏览器导入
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
