// 共用：挑一个真正可用的账号（供联网自测用）
//
// 为什么单独抽出来：真实用户存了多个账号时，**靠前的那个往往是早期从主浏览器
// 导入的，凭证早就被吊销了**（用户在 Tabbit 里点过退出登录）。
// 直接取 `find(a => a.enabled)` 会拿到那个失效号，于是所有联网自测都报
// LOGIN_INVALIDATED——看起来像代码坏了，其实是挑错了账号。
//
// 挑法：优先 `lastCheckOk === true` 的；否则取数组最后一个（最近导入的）。
// 都不行就抛一个说得清楚的错，而不是让下游去猜。
import os from 'node:os';
import path from 'node:path';
import { loadStore } from '../lib/store.js';

/** 读用户真实账号（不受测试脚本设置的 DSH_HOME 影响）。 */
export function realAccounts() {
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

/** 挑一个可用的账号；没有就抛出原因。 */
export function pickAccount() {
  const all = realAccounts().filter((a) => a.enabled !== false && a.cookie);
  if (all.length === 0) {
    throw new Error(
      '没有任何已导入的 Tabbit 账号。请先在「设置 → Tabbit」里导入一个，再来跑联网自测。',
    );
  }
  const verified = all.find((a) => a.lastCheckOk === true);
  return verified || all[all.length - 1];
}
