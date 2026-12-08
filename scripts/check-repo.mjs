#!/usr/bin/env node
/**
 * 发布前自检：把「发布出去会坏掉」的东西全查一遍。
 *
 *   node scripts/check-repo.mjs
 *   node scripts/check-repo.mjs --allow-placeholder   # 占位符未替换时也能跑（本地开发用）
 *
 * 查这些：
 *   1. package.json 能不能解析，入口/图标/patch 文件是否真的存在
 *   2. package.json 的 files 是否覆盖了所有入口文件（漏了 → 用户装上就是坏的）
 *   3. lib/ 里的相对 import 是否都能解析到
 *   4. locale/*.json 是否是合法 JSON，中英 key 是否对齐
 *   5. cordis.patch.yml 形状是否对
 *   6. README / docs 里的相对链接与图片是否都存在（裂链是最常见的低级失误）
 *   7. 图片是不是真的位图（扩展名写 .png 实际是 SVG 的情况会被市场退稿）
 *   8. submit/*.yml 是否符合插件市场的条目规则
 *   9. 有没有残留的 REPLACE_ME
 *  10. .gitignore 是否挡住了凭据
 *
 * 退出码 0 = 全过；1 = 有失败项。
 */

import { readFile, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const allowPlaceholder = process.argv.includes('--allow-placeholder');

let failures = 0;
let checks = 0;

function ok(label, detail = '') {
  checks += 1;
  console.log(`\x1b[32mPASS\x1b[0m  ${label}${detail ? `  \x1b[90m${detail}\x1b[0m` : ''}`);
}

function bad(label, detail) {
  failures += 1;
  checks += 1;
  console.log(`\x1b[31mFAIL\x1b[0m  ${label}`);
  if (detail) console.log(`        ${detail}`);
}

function skip(label, why) {
  console.log(`\x1b[33mSKIP\x1b[0m  ${label}  \x1b[90m${why}\x1b[0m`);
}

function section(name) {
  console.log(`\n\x1b[1m── ${name}\x1b[0m`);
}

const rel = (p) => p.slice(ROOT.length + 1).replaceAll('\\', '/');
const exists = (p) => existsSync(p);

async function readJson(path) {
  const raw = await readFile(path, 'utf8');
  return JSON.parse(raw);
}

async function walk(dir) {
  const out = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else out.push(full);
  }
  return out;
}

// ---------------------------------------------------------------- package.json

section('package.json');

let pkg = null;
try {
  pkg = await readJson(join(ROOT, 'package.json'));
  ok('package.json 是合法 JSON');
} catch (error) {
  bad('package.json 解析失败', error.message);
}

const rasterMagic = async (path) => {
  const buf = await readFile(path);
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return null;
};

const entryPoints = new Set();

if (pkg) {
  if (typeof pkg.name === 'string' && pkg.name.length > 0) ok('name 存在', pkg.name);
  else bad('name 缺失');

  if (/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(pkg.version ?? '')) ok('version 是语义化版本', pkg.version);
  else bad('version 不是语义化版本', String(pkg.version));

  if (pkg.license) ok('license 已声明', pkg.license);
  else bad('license 缺失');

  if (pkg.type === 'module') ok('type = module');
  else bad('type 不是 module', 'lib/ 用的是 ESM 语法');

  if (pkg.dsh?.bundle?.patch) {
    const patch = join(ROOT, pkg.dsh.bundle.patch);
    if (exists(patch)) {
      ok('dsh.bundle.patch 指向的文件存在', pkg.dsh.bundle.patch);
      entryPoints.add(resolve(patch));
    } else {
      bad('dsh.bundle.patch 指向的文件不存在', pkg.dsh.bundle.patch);
    }
  } else {
    bad('没有声明 dsh.bundle.patch', '只声明 dsh.client 装不上，市场也会退稿');
  }

  const declareEntry = (label, value) => {
    if (typeof value !== 'string') return;
    const target = join(ROOT, value);
    if (exists(target)) {
      ok(`${label} 存在`, value);
      entryPoints.add(resolve(target));
    } else {
      bad(`${label} 指向的文件不存在`, value);
    }
  };

  declareEntry('main', pkg.main);

  for (const [key, value] of Object.entries(pkg.exports ?? {})) {
    if (typeof value === 'string' && !value.includes('*')) declareEntry(`exports["${key}"]`, value);
  }

  if (pkg.icon) {
    declareEntry('icon', pkg.icon);
    const kind = await rasterMagic(join(ROOT, pkg.icon));
    if (kind) ok('icon 是真的位图', kind);
    else bad('icon 不是位图（png/jpg/webp）', '市场不收矢量图');
  } else {
    bad('package.json 没有 icon 字段');
  }

  // 浏览器半：声明了 dsh.client 就必须有可用的 ./client 入口；
  // 反过来，写了 lib/client.js 却没有声明，界面永远不会出现（这个坑踩过一次）
  const clientFile = join(ROOT, 'lib', 'client.js');
  const hasClientFile = exists(clientFile);
  const clientDecl = pkg.dsh?.client;
  const clientExport = typeof pkg.exports === 'object' ? pkg.exports?.['./client'] : undefined;

  if (clientDecl) {
    if (clientDecl.platform !== 'web') {
      bad('dsh.client.platform 不是 web', String(clientDecl.platform));
    } else {
      ok('dsh.client.platform = web');
    }
    if (typeof clientExport === 'string' && exists(join(ROOT, clientExport))) {
      ok('dsh.client 的入口文件存在', clientExport);
      entryPoints.add(resolve(join(ROOT, clientExport)));
    } else {
      bad('声明了 dsh.client 但没有可用的 exports["./client"]', String(clientExport));
    }
    if (!hasClientFile) bad('声明了 dsh.client 但 lib/client.js 不存在');
  } else if (hasClientFile) {
    bad('写了 lib/client.js 却没声明 dsh.client', '浏览器半不会被加载，界面上什么都不会出现');
  }

  // engines.dsh 的预发布枚举
  const dshRange = pkg.engines?.dsh;
  if (typeof dshRange === 'string') {
    const branches = dshRange.split('||').map((part) => part.trim());
    const hasPrereleaseOnEveryBranch = branches.every((branch) => /-\w+\.\d+/.test(branch));
    if (hasPrereleaseOnEveryBranch) ok('engines.dsh 每个分支都带预发布标签', `${branches.length} 个分支`);
    else bad('engines.dsh 有分支不带预发布标签', '会静默排除 harness 的预发布版本');
  } else {
    bad('engines.dsh 缺失');
  }

  if (Array.isArray(pkg.files) && pkg.files.length > 0) {
    ok('files 已声明', `${pkg.files.length} 项`);
    const covered = (absPath) => {
      const relPath = rel(absPath);
      // npm 永远包含这几个文件，不需要写进 files
      if (['package.json', 'README.md', 'LICENSE', 'LICENCE'].includes(relPath)) return true;
      return pkg.files.some((pattern) => {
        const clean = pattern.replace(/^\.\//, '').replace(/\/$/, '');
        return relPath === clean || relPath.startsWith(`${clean}/`);
      });
    };
    const missing = [...entryPoints].filter((entry) => !covered(entry));
    if (missing.length === 0) {
      ok('files 覆盖了所有入口文件');
    } else {
      bad('files 漏掉了入口文件，用户装上就是坏的', missing.map(rel).join(', '));
    }
  } else {
    bad('files 未声明', '会把 node_modules 和自测脚本一起发出去');
  }
}

// ---------------------------------------------------------------- lib imports

section('lib/ 模块解析');

let libFiles = [];
try {
  libFiles = (await readdir(join(ROOT, 'lib'))).filter((name) => name.endsWith('.js'));
} catch {
  bad('lib/ 目录不存在');
}

let importCount = 0;
let brokenImports = 0;
/**
 * git 索引里的文件清单（相对路径）。拿不到就返回 null，后续跳过这条检查。
 *
 * 为什么必须查这个：`exists()` 只看**磁盘**。而发布有两个入口——
 *   · `npm pack` 从磁盘打包（会把未跟踪文件带上，包是好的）
 *   · `dsh plugin add github:owner/repo` 从 **git 仓库**拉（未跟踪文件拿不到）
 * 于是「lib/index.js import 了一个还没 git add 的新模块」这种状态：
 * 本地检查全绿、npm 包能装，但**从 GitHub 装的人直接 ERR_MODULE_NOT_FOUND**，
 * 因为 ESM 在链接阶段就失败，apply() 根本不执行，插件整个不生效。
 * 2026-12-09 真实出现过（lib/browser-window.js），靠人工才发现。
 */
let trackedFiles = null;
try {
  const { execFileSync } = await import('node:child_process');
  trackedFiles = new Set(
    execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean),
  );
} catch {
  // 不是 git 仓库 / 没有 git —— 跳过跟踪检查，不当作失败
}

let untrackedImports = 0;
for (const file of libFiles) {
  const abs = join(ROOT, 'lib', file);
  const source = await readFile(abs, 'utf8');
  const re = /(?:import|export)[\s\S]*?from\s+['"](\.[^'"]+)['"]/g;
  for (const match of source.matchAll(re)) {
    importCount += 1;
    const target = resolve(dirname(abs), match[1]);
    if (!exists(target)) {
      brokenImports += 1;
      bad(`lib/${file} 的相对 import 解析不到`, match[1]);
      continue;
    }
    if (trackedFiles) {
      const relTarget = rel(target);
      if (!trackedFiles.has(relTarget)) {
        untrackedImports += 1;
        bad(
          `lib/${file} import 了未被 git 跟踪的文件`,
          `${relTarget} —— 别人用 dsh plugin add github: 装会 ERR_MODULE_NOT_FOUND（本地却全绿）`,
        );
      }
    }
  }
}
if (libFiles.length > 0 && brokenImports === 0) ok('所有相对 import 都能解析', `${libFiles.length} 个模块，${importCount} 处 import`);
if (untrackedImports === 0 && trackedFiles) ok('所有被 import 的文件都已纳入 git（github 安装不会缺文件）');

// ---------------------------------------------------------------- locale

section('locale');

const localeDir = join(ROOT, 'locale');
if (exists(localeDir)) {
  const locales = {};
  for (const file of (await readdir(localeDir)).filter((n) => n.endsWith('.json'))) {
    try {
      locales[file] = await readJson(join(localeDir, file));
      ok(`locale/${file} 是合法 JSON`);
    } catch (error) {
      bad(`locale/${file} 解析失败`, error.message);
    }
  }
  const names = Object.keys(locales);
  if (names.length >= 2) {
    const keysets = names.map((name) => Object.keys(locales[name]).sort().join('\u0000'));
    if (new Set(keysets).size === 1) ok('各语言 key 完全对齐', `${Object.keys(locales[names[0]]).length} 个 key`);
    else bad('各语言 key 不对齐');
  } else if (names.length === 1) {
    bad('只有一个语言文件', '市场要求至少 locale/en.json');
  }

  // DSH 的插件页读 meta.title / meta.description；meta.detail 指向的文件必须真实存在，
  // 否则详情页会显示失败提示而不是回退到 README（pluginManager.detailMaxBytes 默认 1 MiB）
  const DETAIL_MAX_BYTES = 1048576;
  for (const [file, data] of Object.entries(locales)) {
    const meta = data?.meta ?? {};
    const missing = ['title', 'description'].filter(
      (key) => typeof meta[key] !== 'string' || meta[key].trim() === '',
    );
    if (missing.length === 0) ok(`locale/${file} 的 meta.title / meta.description 都有值`);
    else bad(`locale/${file} 缺少 ${missing.join(' / ')}`, 'DSH 插件页会回退到 package.json 的字段');

    if (meta.detail) {
      const detailPath = join(ROOT, meta.detail);
      if (!exists(detailPath)) {
        bad(`locale/${file} 的 meta.detail 指向不存在的文件`, meta.detail);
      } else {
        const { size } = await stat(detailPath);
        if (size > DETAIL_MAX_BYTES) {
          bad(`locale/${file} 的 meta.detail 文件超过 1 MiB`, `${meta.detail} = ${size} bytes`);
        } else {
          ok(`locale/${file} 的 meta.detail 存在且在大小上限内`, `${meta.detail} = ${size} bytes`);
        }
      }
    }
  }
} else {
  bad('locale/ 目录不存在');
}

// ---------------------------------------------------------------- cordis.patch.yml

section('cordis.patch.yml');

const patchPath = join(ROOT, 'cordis.patch.yml');
if (exists(patchPath)) {
  const source = await readFile(patchPath, 'utf8');
  if (/^-\s*insert:\s*$/m.test(source)) ok('有 - insert: 行');
  else bad('cordis.patch.yml 没有 - insert: 行');

  const ids = [...source.matchAll(/^\s*(?:-\s*)?id:\s*(\S+)\s*$/gm)].map((m) => m[1]);
  const names = [...source.matchAll(/^\s*(?:-\s*)?name:\s*(\S+)\s*$/gm)].map((m) => m[1]);
  if (ids.length > 0) ok('声明了插件 id', ids.join(', '));
  else bad('没有 id');

  if (pkg && names.includes(pkg.name)) ok('name 与包名一致', pkg.name);
  else if (names.length > 0) bad('name 与 package.json 的 name 不一致', `patch: ${names.join(', ')} / pkg: ${pkg?.name}`);
  else bad('没有 name');
} else {
  bad('cordis.patch.yml 不存在');
}

// ---------------------------------------------------------------- markdown links

section('Markdown 链接');

const skipTarget = (target) =>
  target.startsWith('http://') ||
  target.startsWith('https://') ||
  target.startsWith('mailto:') ||
  target.startsWith('#') ||
  target.startsWith('<') ||
  target.includes('{{') ||
  target.startsWith('data:');

let linkCount = 0;
let brokenLinks = 0;

async function checkMarkdown(file) {
  const abs = join(ROOT, file);
  const raw = await readFile(abs, 'utf8');
  // 去掉围栏代码块与行内代码：里面的东西是示例，不是链接
  const source = raw.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  const targets = new Set();

  for (const match of source.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) targets.add(match[1]);
  for (const match of source.matchAll(/(?:src|href)\s*=\s*["']([^"']+)["']/g)) targets.add(match[1]);

  for (const target of targets) {
    if (skipTarget(target)) continue;
    const clean = decodeURI(target.split('#')[0].split('?')[0]).replace(/^<|>$/g, '');
    if (clean === '') continue;
    linkCount += 1;
    const resolved = clean.startsWith('/') ? join(ROOT, clean) : resolve(dirname(abs), clean);
    if (!exists(resolved)) {
      brokenLinks += 1;
      bad(`${file} 里的链接指向不存在的文件`, `${clean} → ${rel(resolved)}`);
    }
  }
}

const mdFiles = (await walk(ROOT))
  .filter((path) => path.endsWith('.md'))
  .map(rel)
  .filter((path) => !path.startsWith('node_modules/') && !path.startsWith('scripts/'));

for (const file of mdFiles) await checkMarkdown(file);
if (brokenLinks === 0) ok('所有相对链接与图片都存在', `${mdFiles.length} 个 Markdown 文件，${linkCount} 个相对目标`);

// ---------------------------------------------------------------- raster assets

section('图片资源');

const imageFiles = (await walk(ROOT)).filter((path) => /\.(png|jpe?g|webp|svg)$/i.test(path));
let rasterChecked = 0;
let svgAsRaster = 0;
for (const path of imageFiles) {
  const ext = extname(path).toLowerCase();
  if (ext === '.svg') continue;
  rasterChecked += 1;
  const kind = await rasterMagic(path);
  if (!kind) {
    svgAsRaster += 1;
    bad(`${rel(path)} 的扩展名与内容不符`, '不是有效的位图');
  }
}
if (rasterChecked > 0 && svgAsRaster === 0) ok('位图文件都是真的位图', `${rasterChecked} 个`);

// ---------------------------------------------------------------- submit entry

section('插件市场条目');

const VALID_CATEGORIES = new Set(
  'agi ui usage theme model identity session memory tools wsl browser vision voice docs skill workflow git notify dev security remote market fun'.split(
    ' ',
  ),
);

let submitFiles = [];
try {
  submitFiles = (await readdir(join(ROOT, 'submit'))).filter((name) => name.endsWith('.yml'));
} catch {
  skip('submit/ 目录', '没有投稿条目');
}

for (const file of submitFiles) {
  const abs = join(ROOT, 'submit', file);
  const source = await readFile(abs, 'utf8');
  const label = `submit/${file}`;

  // 手写的最小解析：只认这个模板的形状，权威校验在目标仓库的 generate-readme.mjs
  const field = (key) => {
    const match = source.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'));
    return match ? match[1].trim().replace(/^['"]|['"]$/g, '') : null;
  };
  const nested = (parent, key) => {
    const block = source.match(new RegExp(`^${parent}:\\s*\\n((?:[ \\t]+.*\\n?)*)`, 'm'));
    if (!block) return null;
    const match = block[1].match(new RegExp(`^[ \\t]+${key}:\\s*(.+)$`, 'm'));
    return match ? match[1].trim().replace(/^['"]|['"]$/g, '') : null;
  };

  const url = field('url');
  const name = field('name');
  const category = field('category');
  const icon = field('icon');
  const en = nested('description', 'en');

  if (source.split(/\r?\n/).some((line) => line.trimStart().startsWith('#'))) {
    bad(`${label} 里有注释行`, 'YAML 里的东西就是数据，注释会变成条目内容');
  } else {
    ok(`${label} 没有注释行`);
  }

  if (url && /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+$/.test(url)) {
    const slug = url.replace('https://github.com/', '').replace('/', '__');
    if (file === `${slug}.yml`) ok(`${label} 文件名与 url 推出的 slug 一致`);
    else bad(`${label} 文件名与 url 推出的 slug 不一致`, `应该是 ${slug}.yml`);
  } else {
    bad(`${label} 的 url 形状不对`, String(url));
  }

  if (name === url?.replace('https://github.com/', '')) ok(`${label} name 与 url 一致`);
  else bad(`${label} name 不等于 url 的 owner/repo`, `${name} vs ${url}`);

  if (category && VALID_CATEGORIES.has(category)) ok(`${label} category 合法`, category);
  else bad(`${label} category 不在允许列表内`, String(category));

  if (en) {
    if (/\n/.test(en)) bad(`${label} description.en 不是单行`);
    else if (!/[.。]$/.test(en)) bad(`${label} description.en 没有以句号结尾`);
    else ok(`${label} description.en 是单行且以句号结尾`, `${en.length} 字符`);
  } else {
    bad(`${label} 缺少 description.en`, '这是唯一必填的描述字段');
  }

  // 含 ": " 的行必须加引号，否则 YAML 会当成嵌套键
  const risky = source
    .split(/\r?\n/)
    .filter((line) => /:\s.+:\s/.test(line) && !/:\s*['"]/.test(line) && !line.trimStart().startsWith('-'));
  if (risky.length === 0) ok(`${label} 没有未加引号的 ": " 值`);
  else bad(`${label} 有值含 ": " 却没加引号`, risky[0]);

  if (icon) {
    if (/^https:\/\/(raw\.githubusercontent\.com|github\.com)\/.+\.(png|jpg|jpeg|webp)$/.test(icon)) {
      ok(`${label} icon 是 GitHub 托管的位图`);
    } else {
      bad(`${label} icon 不合规`, '必须 https、托管在 GitHub、且是 png/jpg/jpeg/webp');
    }
  }
}

// ---------------------------------------------------------------- 占位符

section('占位符');

// 只查「占位符被当成 GitHub 主人用」的情况：文档里提到这个 token 本身不算问题，
// 出现在 URL / 安装命令 / 条目里才是真的没替换。
const textFiles = (await walk(ROOT)).filter((path) =>
  /\.(md|json|yml|yaml|js|mjs|cjs|txt)$/i.test(path),
);
const placeholders = [];
for (const path of textFiles) {
  const source = await readFile(path, 'utf8');
  const hits = source.split(/\r?\n/).filter((line) => /REPLACE_ME\//.test(line));
  if (hits.length > 0) placeholders.push(`${rel(path)}:${hits.length}`);
}
if (placeholders.length === 0) {
  ok('没有把 REPLACE_ME 当成仓库主人在用');
} else if (allowPlaceholder) {
  skip('残留的仓库占位符', `${placeholders.length} 个文件（--allow-placeholder 下放行）`);
} else {
  bad('还有仓库占位符没替换', `${placeholders.join(', ')} —— 跑 node scripts/set-repo.mjs <owner>`);
}

// ---------------------------------------------------------------- .gitignore

section('.gitignore');

const gitignorePath = join(ROOT, '.gitignore');
if (exists(gitignorePath)) {
  const source = await readFile(gitignorePath, 'utf8');
  const must = [
    ['node_modules', /(^|\n)\s*node_modules\/?\s*$/m],
    ['tabbit-connect.json', /tabbit-connect\.json/],
  ];
  for (const [name, pattern] of must) {
    if (pattern.test(source)) ok(`.gitignore 挡住了 ${name}`);
    else bad(`.gitignore 没有挡住 ${name}`, '凭据/依赖被推到公开仓库是严重的');
  }
} else {
  bad('.gitignore 不存在');
}

// ---------------------------------------------------------------- 汇总

console.log('');
if (failures === 0) {
  console.log(`\x1b[32m✓ ${checks} 项检查全部通过。\x1b[0m 可以发布了。`);
  console.log('  下一步：docs/PUBLISHING.md');
  process.exit(0);
}
console.log(`\x1b[31m✗ ${failures} 项失败 / ${checks} 项检查。\x1b[0m 修完再发。`);
process.exit(1);
