#!/usr/bin/env node
/**
 * 一次性把仓库占位符替换成真实的 GitHub 主人 / 仓库名。
 *
 *   node scripts/set-repo.mjs <owner> [repo]
 *   node scripts/set-repo.mjs dx2020z
 *   node scripts/set-repo.mjs someuser dsh-connect-tabbit
 *
 * 做的事：
 *   1. 把 package.json / README*.md / submit/*.yml / docs/*.md 里的 `REPLACE_ME` 换成 <owner>
 *   2. repo 名不是 dsh-connect-tabbit 时，改写 github.com / raw.githubusercontent.com 后的仓库名
 *   3. 把 submit/REPLACE_ME__dsh-connect-tabbit.yml 重命名为 <owner>__<repo>.yml
 *
 * 幂等：已经替换过（文件里没有 REPLACE_ME）时不重复改动，只做检查。
 */

import { readFile, writeFile, rename, access } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLACEHOLDER = 'REPLACE_ME';
const DEFAULT_REPO = 'dsh-connect-tabbit';

const TARGETS = [
  'package.json',
  'README.md',
  'README.en.md',
  'CHANGELOG.md',
  'cordis.patch.yml',
  'submit/REPLACE_ME__dsh-connect-tabbit.yml',
  'docs/DISCLAIMER.md',
  'docs/DISCLAIMER.en.md',
];

function fail(message) {
  console.error(`\x1b[31m✗\x1b[0m ${message}`);
  process.exit(1);
}

const argv = process.argv.slice(2);
if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
  console.log('用法: node scripts/set-repo.mjs <owner> [repo]');
  process.exit(argv.length === 0 ? 1 : 0);
}

const spec = argv[0].replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
const parts = spec.split('/');
const owner = parts[0];
const repo = parts[1] || DEFAULT_REPO;

if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner)) {
  fail(`owner 不像合法的 GitHub 用户名: ${owner}`);
}
if (!/^[A-Za-z0-9._-]{1,100}$/.test(repo)) {
  fail(`repo 名不合法: ${repo}`);
}
if (owner === PLACEHOLDER) {
  fail('owner 还是占位符，请填真实的 GitHub 用户名');
}

const exists = async (path) => access(path).then(
  () => true,
  () => false,
);

let changed = 0;
let untouched = 0;

for (const rel of TARGETS) {
  const path = join(ROOT, rel);
  if (!(await exists(path))) continue;

  const before = await readFile(path, 'utf8');
  let after = before.replaceAll(PLACEHOLDER, owner);

  if (repo !== DEFAULT_REPO) {
    // 只改 URL 里的仓库名，不要碰正文里作为包名出现的 dsh-connect-tabbit
    const urlRe = new RegExp(
      `((?:github\\.com|githubusercontent\\.com|github:)[/ ]?${owner.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/)${DEFAULT_REPO}`,
      'g',
    );
    after = after.replace(urlRe, `$1${repo}`);
  }

  if (after === before) {
    untouched += 1;
    continue;
  }
  await writeFile(path, after, 'utf8');
  changed += 1;
  console.log(`\x1b[32m✓\x1b[0m ${relative(ROOT, path)}`);
}

// 重命名投稿条目文件
const oldEntry = join(ROOT, 'submit', `${PLACEHOLDER}__${DEFAULT_REPO}.yml`);
const newEntry = join(ROOT, 'submit', `${owner}__${repo}.yml`);
if ((await exists(oldEntry)) && oldEntry !== newEntry) {
  await rename(oldEntry, newEntry);
  console.log(`\x1b[32m✓\x1b[0m submit/${owner}__${repo}.yml（已重命名）`);
} else if (await exists(newEntry)) {
  console.log(`\x1b[90m·\x1b[0m submit/${owner}__${repo}.yml（文件名已就位）`);
}

// 收尾检查
const problems = [];
const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
if (pkg.repository?.url?.includes(PLACEHOLDER)) problems.push('package.json 的 repository 仍含占位符');
if (pkg.homepage?.includes(PLACEHOLDER)) problems.push('package.json 的 homepage 仍含占位符');
if (pkg.name !== repo) {
  problems.push(`package.json 的 name 是 ${pkg.name}，但仓库名是 ${repo}（安装命令会用仓库名）`);
}
if (!(await exists(join(ROOT, 'assets', 'community-qr.png')))) {
  problems.push('assets/community-qr.png 不存在，README 里的交流群会显示裂图');
}

console.log('');
console.log(`替换完成：${changed} 个文件改动，${untouched} 个文件无需改动。`);
console.log(`仓库地址：https://github.com/${owner}/${repo}`);

if (problems.length > 0) {
  console.log('');
  console.log('\x1b[33m还需要手工处理：\x1b[0m');
  for (const item of problems) console.log(`  - ${item}`);
} else {
  console.log('');
  console.log('\x1b[32m占位符已全部替换。\x1b[0m 下一步见 docs/PUBLISHING.md。');
}
