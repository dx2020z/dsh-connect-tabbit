// 模型目录的磁盘缓存
//
// 解决的问题：`refreshModels()` 以前一失败就把内存里的 `models` 清空，
// 于是一次瞬时 429 或网络抖动，模型选择器里的 Tabbit 渠道就整个空掉，
// 直到下次刷新成功才恢复。用户看到的是"插件突然没模型了"。
//
// 现在两道保护：
//   1. 失败时保留上一次成功的列表（内存 + 磁盘）
//   2. 新目录数量腰斩时判定为上游异常，拒绝覆盖
//      （Tabbit 改接口时常常先返回一个残缺列表，照着它覆盖会让用户
//        以为一堆模型被下线了）
//
// 为什么不放进 store.js：那里是凭据（DPAPI 加密，每次要 spawn PowerShell）。
// 模型名不是机密，用独立的明文 JSON 更轻，也不会让加密包无限膨胀。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const FILE_NAME = 'tabbit-models.json';

/** 目录"腰斩"判据：新列表不到上次的一半就认为上游异常。 */
const MIN_SHRINK_RATIO = 0.5;

/** 少于这个数量时不启用腰斩保护（首次拉取、或本来就没几个模型）。 */
const SHRINK_GUARD_MIN = 8;

function cachePath() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return path.join(home, FILE_NAME);
}

/** 读缓存。文件不存在、损坏、格式不对，一律返回空数组，绝不抛错。 */
export function loadModelCache() {
  try {
    const raw = JSON.parse(fs.readFileSync(cachePath(), 'utf8'));
    if (!Array.isArray(raw?.models)) return [];
    return raw.models.filter(
      (m) => m && typeof m.id === 'string' && typeof m.name === 'string',
    );
  } catch {
    return [];
  }
}

/** 写缓存（原子写）。失败只返回 false，不影响调用方。 */
export function saveModelCache(models) {
  if (!Array.isArray(models) || models.length === 0) return false;
  try {
    const target = cachePath();
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const payload = JSON.stringify(
      { version: 1, savedAt: new Date().toISOString(), models },
      null,
      2,
    );
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, payload);
    fs.renameSync(tmp, target);
    return true;
  } catch {
    return false;
  }
}

/**
 * 这次拉到的目录该不该覆盖旧的。
 *
 * @param {Array} previous 上一次成功的目录
 * @param {Array} next     这次拉到的目录
 * @returns {boolean}
 */
export function shouldAcceptCatalog(previous, next) {
  if (!Array.isArray(next) || next.length === 0) return false;
  if (!Array.isArray(previous) || previous.length < SHRINK_GUARD_MIN) return true;
  return next.length >= Math.ceil(previous.length * MIN_SHRINK_RATIO);
}

export { cachePath as modelCachePath, MIN_SHRINK_RATIO, SHRINK_GUARD_MIN };
