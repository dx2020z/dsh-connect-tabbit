#!/usr/bin/env node
/**
 * 凭证与隐私扫描：确认这个仓库可以公开。
 *
 *   node scripts/check-secrets.mjs
 *   node scripts/check-secrets.mjs --all    # 连 git 历史（所有 blob）一起扫
 *
 * 查什么：
 *   1. JWT（`eyJ...`）—— Tabbit 的登录态就是 JWT，泄露等于账号被接管
 *   2. `token=` 后面跟长串 —— cookie 头里最敏感的那段
 *   3. 真实邮箱 —— 你的 Tabbit 账号标识会出现在实测记录里
 *   4. 本机绝对路径（`C:\Users\<真名>`、`D:\<中文目录>`）—— 暴露用户名和目录结构
 *   5. 21 位数字 —— Google userId 形态
 *
 * 32 位以上的 hex 只告警不失败：Tabbit 的签名密钥是逆向出来的固定值，
 * 插件必须带着它才能工作，那是协议资料而不是谁的私钥。但你要知道它在。
 *
 * 退出码 0 = 可以公开；1 = 有必须处理的内容。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const scanHistory = process.argv.includes('--all');

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage']);
const SKIP_EXT = /\.(png|jpg|jpeg|webp|gif|ico|tgz|zip|woff2?)$/i;

/** 文档里允许出现的示例值 —— 这些不是真凭据。 */
const EMAIL_ALLOWLIST = [
  /^xxx@/i,
  /^a1b2c3d4/i,
  /^example@/i,
  /@example\.(com|org)$/i,
  /@users\.noreply\.github\.com$/i,
  /^demo@/i,
  /^user@/i,
  /^test@/i,
];

/** 允许出现在路径示例里的占位用户名。 */
const USER_ALLOWLIST = /^(demo|user|username|public|you|your-name)$/i;

/** 任何尖括号占位符都算示例，比如 `<真名>`、`<user>`。 */
const isPlaceholder = (text) => /<[^<>]{1,20}>/.test(text);

const RULES = [
  {
    label: 'JWT（登录态）',
    re: /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{5,}/g,
    severity: 'fail',
    why: 'Tabbit 的 token 是 httpOnly JWT，泄露等于账号被接管',
  },
  {
    label: 'cookie token',
    re: /(?:^|[^A-Za-z0-9])token=([A-Za-z0-9._%~-]{16,})/g,
    severity: 'fail',
    why: '完整 Cookie 头里的 token',
  },
  {
    label: '疑似真实邮箱',
    re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    severity: 'fail',
    why: '你的 Tabbit 账号标识会出现在实测记录里，公开前要脱敏',
    allow: (text) => EMAIL_ALLOWLIST.some((re) => re.test(text)),
  },
  {
    label: '本机绝对路径（Windows 用户目录）',
    re: /[A-Za-z]:[\\/]+Users[\\/]+([^\\/\s"']+)/g,
    severity: 'fail',
    why: '暴露 Windows 用户名',
    allow: (text, match) => USER_ALLOWLIST.test(match[1]),
  },
  {
    label: '本机绝对路径（POSIX 用户目录）',
    re: /\/(?:home|Users)\/([^/\s"']+)/g,
    severity: 'fail',
    why: '暴露用户名',
    allow: (text, match) => USER_ALLOWLIST.test(match[1]),
  },
  {
    label: '中文盘符路径',
    // 前置断言很重要：没有它，`https://…` 里的 `s:/` 会被当成盘符，
    // 于是每一个中文链接都变成"暴露本机目录结构"的假警报。
    re: /(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s"']*[\u4e00-\u9fa5]{2,}[^\s"']*/g,
    severity: 'fail',
    why: '暴露本机目录结构',
  },
  {
    label: 'Google userId 形态',
    re: /\b\d{21}\b/g,
    severity: 'fail',
    why: 'Google 账号内部 id',
  },
  {
    label: '长 hex（可能被当成密钥）',
    re: /\b[0-9a-f]{32,}\b/gi,
    severity: 'warn',
    why: 'Tabbit 的签名密钥是逆向所得、插件必须带；确认它不是你的私钥即可',
  },
];

// ---------------------------------------------------------------- 收集文件

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') && entry.name !== '.github') continue;
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (!SKIP_EXT.test(entry.name)) out.push(full);
  }
  return out;
}

const rel = (p) => path.relative(ROOT, p).replaceAll('\\', '/');

let targets = [];
try {
  targets = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((f) => !SKIP_EXT.test(f))
    .map((f) => path.join(ROOT, f));
} catch {
  targets = walk(ROOT);
}

// ---------------------------------------------------------------- 扫描

const failures = [];
const warnings = [];

function scanText(label, text) {
  for (const rule of RULES) {
    for (const match of text.matchAll(rule.re)) {
      const hit = match[0];
      if (rule.allow && rule.allow(hit, match)) continue;
      // git 自己的对象 id（40 位）和 sha256（64 位）不是密钥。
      // 不排除的话，扫历史时每一条 commit / blob 都会变成"长 hex"告警。
      if (rule.label.startsWith('长 hex') && (hit.length === 40 || hit.length === 64)) continue;
      // 尖括号占位符（本文件自己的说明文字里就有）不算泄露
      if (isPlaceholder(hit)) continue;
      const entry = {
        where: label,
        rule: rule.label,
        sample: hit.length > 70 ? `${hit.slice(0, 70)}…` : hit,
        why: rule.why,
      };
      if (rule.severity === 'fail') failures.push(entry);
      else warnings.push(entry);
    }
  }
}

console.log(`扫描 ${targets.length} 个仓库文件…\n`);
for (const file of targets) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  scanText(rel(file), text);
}

if (scanHistory) {
  const blobs = execFileSync('git', ['rev-list', '--objects', '--all'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\n')
    .map((line) => line.trim().split(' ')[0])
    .filter((sha) => /^[0-9a-f]{40}$/.test(sha));

  console.log(`扫描 ${blobs.length} 个 git 对象（历史）…\n`);
  for (const sha of blobs) {
    let text;
    try {
      text = execFileSync('git', ['cat-file', '-p', sha], {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      continue;
    }
    if (text.includes('\u0000')) continue; // 二进制
    scanText(`blob:${sha.slice(0, 8)}`, text);
  }
}

// ---------------------------------------------------------------- 报告

const dedupe = (list) => {
  const seen = new Set();
  return list.filter((item) => {
    const key = `${item.where}|${item.rule}|${item.sample}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

if (warnings.length) {
  console.log(`\x1b[33m告警 ${dedupe(warnings).length} 处（不阻塞，但你需要知道）\x1b[0m`);
  for (const w of dedupe(warnings)) {
    console.log(`  · ${w.where}  [${w.rule}]  ${w.sample}`);
    console.log(`    ${w.why}`);
  }
}

if (failures.length) {
  console.log(`\n\x1b[31m必须处理 ${dedupe(failures).length} 处\x1b[0m`);
  for (const f of dedupe(failures)) {
    console.log(`  ✗ ${f.where}  [${f.rule}]  ${f.sample}`);
    console.log(`    ${f.why}`);
  }
  console.log('\n修完再提交/推送。已经进过 git 历史的话，历史里也还在——重建仓库或用 filter-repo 重写。');
  process.exit(1);
}

console.log(`\n\x1b[32m✓ ${targets.length} 个文件${scanHistory ? ' + 全部 git 对象' : ''} 扫描完毕，没有必须处理的内容。\x1b[0m`);
if (!scanHistory) console.log('  想连历史一起查：node scripts/check-secrets.mjs --all');
