#!/usr/bin/env node
/**
 * 公开仓库的内容边界检查。
 *
 *   node scripts/check-public-boundary.mjs
 *
 * ## 为什么需要这个
 *
 * 这个仓库是给别人装插件用的。它应该只包含：能跑的功能、说明怎么用、以及使用者
 * 该知道的风险。**不应该**包含：
 *   - 作者的排查过程（"我先以为是 X，后来发现是 Y"）
 *   - 对同类项目的评价
 *   - 内部复盘、判断取舍、bug 修复心路
 *   - 任何"我是怎么想出来的"内容
 *
 * 这些对用户没有价值，对同行也没必要公开。它们属于作者的本地笔记。
 *
 * 靠人记是记不住的（已经发生过一次：4 篇过程文档被推到公开仓库）。所以要机械化。
 *
 * ## 检查什么
 *
 * 1. **文件名黑名单**：`bugfix-*`、`*-issues`、`*-research`、`judgment*`、`*-review`、
 *    `debug-*`、`postmortem*` 这类名字，出现在仓库里就报警
 * 2. **内容指纹**：文档里出现第一人称的过程叙述（"我曾经以为"、"我改错了"、
 *    "你截图里的"），说明它写的是对话复盘而不是产品文档
 * 3. **敏感表述**：对其它项目的评价（"被封"、"作者账号"）、"我引入的 bug"
 *
 * 退出码 0 = 边界干净；1 = 有不该公开的内容。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage']);

/** 文件名黑名单：命中即说明这是作者的本地笔记，不该进公开仓库。 */
const FILENAME_RULES = [
  { re: /^bugfix[-_]/i, why: 'bug 修复过程记录' },
  { re: /issues\.md$/i, why: '问题排查记录' },
  { re: /research\.md$/i, why: '调研/竞品分析' },
  { re: /judgment\.md$/i, why: '判断与取舍' },
  { re: /^debug[-_]/i, why: '调试记录' },
  { re: /^postmortem/i, why: '事故复盘' },
  { re: /^retro[-_]/i, why: '回顾复盘' },
  { re: /^notes?[-_]/i, why: '随手笔记' },
  { re: /-review\.md$/i, why: '评审记录' },
  { re: /^devlog/i, why: '开发日志' },
];

/**
 * 内容规则：这些表述只可能出现在"跟某个人对话后写的复盘"里，
 * 不会是给用户的产品文档。
 */
const CONTENT_RULES = [
  {
    label: '第一人称排查过程',
    re: /(我曾经以为|我原以为|我以为|我搞错|我改错|我后来|我当时|我踩过|我引入的)/g,
    why: '写的是作者自己的排查过程，不是给用户看的',
  },
  {
    label: '对话式引用',
    re: /(你截图|你贴的|你提的(两个)?需求|你遇到的那次|跟你说)/g,
    why: '写的是和某个人的对话，不是产品文档',
  },
  {
    label: '对同类项目的评价',
    re: /(作者账号(被封|已封)|同类插件(都|的)|竞品|生态调研)/g,
    why: '评价他人项目不该公开在插件仓库里',
  },
];

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') && entry.name !== '.github') continue;
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const rel = (p) => path.relative(ROOT, p).replaceAll('\\', '/');

// 查两类文件：已被 git 跟踪的 + 尚未跟踪但会被发布的新文件。
//
// 为什么要把未跟踪的也算进来：发布前正在写的新文档/新脚本恰恰还没 `git add`，
// 而它们下一步就会被提交并公开。只查 `git ls-files` 等于「把最可能带着
// 不该公开内容的那批文件排除在外」——check-secrets 已因同一原因修过一次，
// 这条防线必须跟上，否则同一类漏网换个检查还会漏。
let files = [];
try {
  files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((f) => path.join(ROOT, f));

  const untracked = execFileSync(
    'git', ['ls-files', '--others', '--exclude-standard'],
    { cwd: ROOT, encoding: 'utf8' },
  )
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((f) => path.join(ROOT, f));

  if (untracked.length) {
    files = [...new Set([...files, ...untracked])];
    console.log(`（含 ${untracked.length} 个尚未提交的新文件）`);
  }
} catch {
  files = walk(ROOT);
}

const failures = [];

// ---- 1. 文件名
for (const file of files) {
  const name = path.basename(file);
  for (const rule of FILENAME_RULES) {
    if (rule.re.test(name)) {
      failures.push({ where: rel(file), kind: '文件名', hit: name, why: rule.why });
    }
  }
}

// ---- 2. 内容（只查 .md，且跳过自检脚本自己）
const selfPath = rel(import.meta.url ? fileURLToPath(import.meta.url) : '');
for (const file of files) {
  if (!file.endsWith('.md')) continue;
  if (rel(file) === selfPath) continue;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  for (const rule of CONTENT_RULES) {
    for (const match of text.matchAll(rule.re)) {
      failures.push({
        where: rel(file),
        kind: rule.label,
        hit: match[0],
        why: rule.why,
      });
    }
  }
}

// ---- 3. docs 目录白名单（防止将来又塞进过程文档）
const ALLOWED_DOCS = new Set([
  'DETAIL.md',
  'DISCLAIMER.md',
  'DISCLAIMER.en.md',
  'PUBLISHING.md',
  'capacity-and-switching.md',
  'concurrency-and-onboarding.md',
  'local-capabilities.md',
  'permissions-memory-context.md',
  'reasoning-and-memory.md',
]);
const docsDir = path.join(ROOT, 'docs');
if (fs.existsSync(docsDir)) {
  for (const name of fs.readdirSync(docsDir)) {
    if (!name.endsWith('.md')) continue;
    if (!ALLOWED_DOCS.has(name)) {
      failures.push({
        where: `docs/${name}`,
        kind: '不在白名单',
        hit: name,
        why: '新增文档前先判断：它是给用户的产品文档，还是作者的本地笔记？后者放仓库外',
      });
    }
  }
}

// ---- 报告
if (failures.length === 0) {
  console.log(`\x1b[32m✓\x1b[0m ${files.length} 个文件，公开边界干净。`);
  process.exit(0);
}

console.log(`\x1b[31m✗ 发现 ${failures.length} 处不该公开的内容\x1b[0m\n`);
for (const f of failures) {
  console.log(`  ${f.where}`);
  console.log(`    [${f.kind}] "${f.hit}" —— ${f.why}`);
}
console.log(`
处理方式：
  · 过程性/复盘类文档 → 移到仓库外的本地笔记目录，不要留在 docs/ 里
  · 产品文档里的第一人称叙述 → 改写成客观陈述
  · 如果确实要新增一篇用户文档 → 加进本脚本的 ALLOWED_DOCS 白名单
`);
process.exit(1);
