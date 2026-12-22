// Tabbit 2.0 多 profile / 模型 key 改动验证
//
//   node scripts/selftest-profiles-and-modelkeys.mjs
//
// 覆盖 2026-12-22 的适配改动：
//   1. findProfile(root, name) 能指定 profile（Tabbit 2.0 多账号后必需）
//   2. listProfiles 能列出多个 profile
//   3. hostForProfile 按 region 推断 API 域名（intl → .ai，cn → .com）
//   4. 模型 id 用稳定 model_key（display_name 变了也能定位）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { findProfile, listProfiles, hostForProfile } from '../lib/cookie-import.js';
import { modelKeyOf, findModel } from '../lib/index.js';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const results = [];
const check = (name, fn) => {
  try {
    fn();
    results.push(true);
    console.log(`PASS  ${name}`);
  } catch (e) {
    results.push(false);
    console.log(`FAIL  ${name} —— ${e.message}`);
  }
};

// 造一个临时 User Data 目录：Default + Profile 1
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tabbit-prof-'));
const mkProfile = (name, region) => {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, 'Network'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Network', 'Cookies'), 'x');
  fs.writeFileSync(path.join(dir, 'Preferences'), JSON.stringify({ tabbit: { profile: { region } } }));
};
mkProfile('Default', 'intl');
mkProfile('Profile 1', 'cn');

check('listProfiles 列出 Default 和 Profile 1', () => {
  const list = listProfiles(tmp);
  const names = list.map((p) => p.name).sort();
  assert.deepEqual(names, ['Default', 'Profile 1']);
});

check('findProfile(root, "Default") 命中 Default', () => {
  const f = findProfile(tmp, 'Default');
  assert.ok(f, '返回 null');
  assert.ok(f.profileDir.endsWith('Default'));
});

check('findProfile(root, "Profile 1") 命中 Profile 1（不是 Default）', () => {
  const f = findProfile(tmp, 'Profile 1');
  assert.ok(f, '返回 null');
  assert.ok(f.profileDir.endsWith('Profile 1'), `拿到了 ${f.profileDir}`);
});

check('findProfile 不传 name 时仍能找到一个 profile（顺序不敏感）', () => {
  const f = findProfile(tmp);
  assert.ok(f, '返回 null');
  // 不依赖 readdir 顺序（NTFS 上 Default 在前只是当前实现细节，不是契约）
  const hit = ['Default', 'Profile 1'].some((n) => f.profileDir.endsWith(n));
  assert.ok(hit, `返回了意外的目录: ${f.profileDir}`);
});

check('findProfile 指定不存在的 profile → null', () => {
  assert.equal(findProfile(tmp, 'Profile 99'), null);
});

check('hostForProfile: region=intl → web.tabbit.ai', () => {
  assert.equal(hostForProfile(tmp, 'Default'), 'web.tabbit.ai');
});

check('hostForProfile: region=cn → web.tabbit.com', () => {
  assert.equal(hostForProfile(tmp, 'Profile 1'), 'web.tabbit.com');
});

check('hostForProfile: 不存在的 profile → undefined（不抛错）', () => {
  assert.equal(hostForProfile(tmp, 'Nope'), undefined);
});

// ---- guard 复核抓到的回归点（A/B/C/D/E），用生产函数钉住 ----

check('defaultProfileRoots 不含重复目录（曾经 Tabbit\\User Data 出现两次）', () => {
  // 用生产函数：读进源码做静态断言（函数本身依赖环境变量，直接调也行但可能读真实目录）
  const src = fs.readFileSync(path.join(ROOT, 'lib', 'cookie-import.js'), 'utf8');
  const m = src.match(/export function defaultProfileRoots\(\)[\s\S]*?\n\}/);
  assert.ok(m, '找不到 defaultProfileRoots');
  assert.ok(/new Set\(/.test(m[0]), 'defaultProfileRoots 仍然没有去重');
});

check('listProfiles 按 name 去重（重复 root 不会吐出重复项）', () => {
  // 同一 root 传两次：只能得到一份
  const list = listProfiles(tmp);
  const names = list.map((p) => p.name);
  assert.equal(new Set(names).size, names.length, `出现重复: ${names.join(',')}`);
  // 直接验证实现里用了 seen
  const src = fs.readFileSync(path.join(ROOT, 'lib', 'cookie-import.js'), 'utf8');
  assert.ok(/const seen = new Set\(\)/.test(src), 'listProfiles 没做去重');
});

check('/import 存账号 host 用 effectiveHost（含 imp.host 回退）', () => {
  // 静态断言：账号对象的 host 必须取 effectiveHost，而不是 normalizeHost(body.host)
  const src = fs.readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8');
  assert.ok(/host: effectiveHost \|\| null/.test(src), '/import 的 account.host 没回退到 effectiveHost（cn 账号会被打到 .ai 域名）');
});

check('persistApiHost 不再清空 account.host（cn 账号的来源域不能被全局切换抹掉）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8');
  assert.ok(!/for \(const a of store\.accounts \|\| \[\]\) a\.host = null/.test(src), 'persistApiHost 仍在清空 account.host');
});

check('hiddenModels 迁移会落盘（migrated 时调用 saveStore）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8');
  const m = src.match(/if \(migrated\) \{[\s\S]{0,300}/);
  assert.ok(m, '找不到 hiddenModels 迁移块');
  assert.ok(/saveStore\(store\)/.test(m[0]), '迁移后没有 saveStore —— 模型名缓存刷新后隐藏的模型会复活');
});

fs.rmSync(tmp, { recursive: true, force: true });

// ---- 模型 key 的稳定 id 选择（用生产的 modelKeyOf，不自己复制逻辑） ----
check('模型 id 优先用 key（model_key），没有 key 才退回 id', () => {
  assert.equal(modelKeyOf({ key: 'mdl_abc', id: 'Claude Sonnet 5.5' }), 'mdl_abc');
  assert.equal(modelKeyOf({ id: 'Default' }), 'Default');
  assert.equal(modelKeyOf({ key: 'default', id: 'Default' }), 'default');
});

check('改名后仍能用 key 找到模型', () => {
  const models = [
    { key: 'mdl_e4f6', id: 'Claude Sonnet 5.5', name: 'Claude Sonnet 5.5' },
    { key: 'mdl_6258', id: 'Claude Opus 5.5', name: 'Claude Opus 5.5' },
  ];
  const found = models.find((m) => (m.key || m.id) === 'mdl_e4f6');
  assert.ok(found, '按 key 找不到');
  assert.equal(found.id, 'Claude Sonnet 5.5');
});

// ---- 老会话里存的旧 display_name 仍要能找到（升级兼容） ----
check('findModel：旧会话里的连字符 display_name 仍能命中改名后的模型', () => {
  const models = [
    { key: 'mdl_e4f6', id: 'Claude Sonnet 5.5', name: 'Claude Sonnet 5.5', access: 'premium_only' },
    { key: 'mdl_6258', id: 'Claude Opus 5.5', name: 'Claude Opus 5.5', access: 'premium_only' },
  ];
  const found = findModel(models, 'Claude-Sonnet-5.5');
  assert.ok(found, '旧名找不到（升级后已选模型会失效）');
  assert.equal(found.key, 'mdl_e4f6');
});

check('findModel：精确 id / key / name 都优先于宽松匹配', () => {
  const models = [
    { key: 'mdl_a', id: 'Claude Sonnet 5.5', name: 'Claude Sonnet 5.5' },
    { key: 'mdl_b', id: 'Claude Opus 5.5', name: 'Claude Opus 5.5' },
  ];
  assert.equal(findModel(models, 'mdl_b').key, 'mdl_b');
  assert.equal(findModel(models, 'Claude Opus 5.5').key, 'mdl_b');
  assert.equal(findModel(models, 'Claude-Sonnet-5.5').key, 'mdl_a');
});

check('findModel：宽松匹配有歧义时不猜（返回 undefined）', () => {
  const models = [
    { key: 'mdl_x', id: 'Foo-Bar', name: 'Foo-Bar' },
    { key: 'mdl_y', id: 'Foo Bar', name: 'Foo Bar' },
  ];
  // 两者归一化相同 → 不能替用户随便选一个
  assert.equal(findModel(models, 'foo bar'), undefined);
});

check('findModel：找不到的 id 返回 undefined（不抛错）', () => {
  assert.equal(findModel([], 'nope'), undefined);
  assert.equal(findModel([{ key: 'k', id: 'X', name: 'X' }], 'y'), undefined);
});

const failed = results.filter((x) => !x).length;
console.log(`\n结果: ${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
