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

/**
 * 明确是「占位示例」的 8 位 id。
 *
 * 这些不是任何人的真实 userId：
 *   · a1b2c3d4 —— 文档里演示「账号 id 长什么样」的经典假值
 *   · 1184e90f —— 规则自身的注释举例（说明这条规则在抓什么）
 *
 * 之所以要白名单而不是改原文：原文是对的，写的是示例；把示例改得含糊反而
 * 降低文档可读性。真正要防的是「把某人的真 id 写进来」，那类值不在这个表里。
 */
const USER_ID_SAMPLE_ALLOW = new Set(['a1b2c3d4', '1184e90f']);

const isPlaceholder = (text) => /<[^<>]{1,20}>/.test(text);

/**
 * 中文词里「长得像人名但其实不是」的白名单。
 *
 * 中文姓名规则最大的敌人是误报：技术文档里满是「插件」「用户」「账号」这类
 * 两字词，而百家姓正则会把它们卷进来。误报的代价和漏报一样实在——
 * 天天报红，人就学会忽略它，真泄露反而漏掉。
 *
 * 所以白名单要**大方**地列：宁可多列，也不要让人被假警报烦到关掉检查。
 */
const CHINESE_NAME_ALLOW = new Set([
  // 技术/产品常用词
  '插件', '用户在', '账号', '密码', '登录', '超时', '请求', '响应', '模型', '通道',
  '余额', '额度', '会员', '端口', '代理', '域名', '接口', '文档', '仓库', '版本',
  '发布', '检查', '测试', '脚本', '文件', '目录', '路径', '缓存', '内存', '安全',
  '隐私', '风险', '限制', '错误', '异常', '失败', '成功', '状态', '事件', '消息',
  '安静', '安全', '常见', '完全', '方便', '方法', '方向', '方式', '体系', '内容',
  '文章', '文化', '文件', '文案', '文字', '文法', '方向', '方面', '旁边', '边界',
  '黄金', '白色', '黑色', '费用', '昂贵', '严格', '严重', '严格', '荣誉', '荣光',
  '关节', '关注', '关于', '连续', '连接', '团队', '原因', '原理', '原则', '原文',
  '咨询', '查询', '检查', '修改', '外部', '补充', '成本', '成品', '成员', '成分',
  '能力', '能量', '主持', '主要', '主动', '主语', '包月', '包含', '包装', '包裹',
  '胡子', '夏天', '秋季', '冬季', '春季', '农田', '田园', '石头', '程序', '程度',
  '章节', '高山', '高层', '高档', '高度', '高原', '集中', '钟表', '油田',
  '节省', '钱包', '钟点', '铁路', '路线', '马路', '路径', '潘多', '葛兰', '温度',
  '温暖', '温和', '程序', '种群', '成长', '成本', '荣誉', '客户', '客观', '客厅',
  '健康', '康复', '床位', '尤其', '允许', '许可', '许多', '设计', '设施', '设备',
  '语言', '语句', '语法', '说明', '应该', '应用', '结束', '结果', '复杂', '纠正',
  '刁钻', '东方', '西欧', '首都', '干部', '事情', '支付', '走廊', '执行', '指出',
  '指导', '指针', '指示', '指令', '钟表', '钟头', '显著', '表现出', '正常', '正式',
  '武器', '武力', '武装', '石油', '石蜡', '常规', '经常', '经历', '经过', '经营',
  '极端', '极其', '极点', '根本', '根据', '根源', '区块', '区域', '区分', '比例',
  '比如', '毕竟', '毕业', '胜负', '韧性', '辩解', '台阶', '阶段', '阶级', '阳台',
  '沈默', '深度', '深入', '选拔', '选择', '序号', '序列', '庄重', '庆祝', '库存',
  '感谢', '感激', '苗头', '苗木', '花香', '花费', '养殖', '丰富', '丰盛', '了解',
  '解剖', '解释', '解开', '尽量', '管道', '管理', '管道', '箭头', '标题', '标准',
  '标记', '标志', '系列', '系统', '索求', '索取', '艰难', '蓝色', '蓝色', '背景',
  '背部', '戒烟', '严谨', '验证', '证件', '证据', '称赞',
  '必将', '必定', '必然', '快速', '快乐', '次数', '层次', '局部', '局面', '局限',
  '夏季', '奖励', '弟弟', '强烈', '强迫', '强化', '强烈', '说明', '成果', '成果',
]);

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
  {
    label: '疑似真实 userId 前缀',
    // 插件会在界面与注释里用 userId 前 8 位当账号默认名（如「账号 1184e90f」）。
    // 热门到直接进了注释和 README 样例。单独的 8 位 hex 太容易误报，
    // 所以只在**紧邻「账号」（「账号」「id」等词）**时才算。
    re: /(?:账号|用户|userId)[^\S\r\n]*[:：]?[^\S\r\n]*`?([0-9a-f]{8})(?![0-9a-f])/gi,
    severity: 'fail',
    why: '真实 userId 前缀出现在示例里；请换成 <userId 前 8 位> 之类的占位符',
    allow: (text, match) => USER_ID_SAMPLE_ALLOW.has(match[1].toLowerCase()),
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

/**
 * 把**未跟踪**的新文件也纳入扫描。
 *
 * 为什么必须加：`git ls-files` 只列已跟踪文件。发布前正在写的新文件（比如刚加的
 * 文档、刚补的脚本）恰恰还没进索引，于是它们**完全不会被扫**——2026-12-08 的
 * 真实泄露就是这么漏掉的：README 里刚写进去的真名只存在于工作区，
 * 检查报「全绿」，人也就放心了。
 *
 * 用 `git ls-files --others --exclude-standard` 拿到未跟踪但没被 .gitignore 挡住的
 * 文件（所以 node_modules、*.tgz、tabbit-connect.json 都不会进来）。
 */
try {
  const untracked = execFileSync(
    'git', ['ls-files', '--others', '--exclude-standard'],
    { cwd: ROOT, encoding: 'utf8' },
  )
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((f) => !SKIP_EXT.test(f))
    .map((f) => path.join(ROOT, f));
  if (untracked.length) {
    targets = [...new Set([...targets, ...untracked])];
    console.log(`（含 ${untracked.length} 个尚未提交的新文件）`);
  }
} catch {
  // 拿不到就算了，别让检查本身崩掉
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
