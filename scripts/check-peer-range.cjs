// 验证 peer 范围对 DSH 预发布版本是否成立
//
// 这是 contributing.md 明确警告的坑：不带显式预发布分支的 `>=x` 范围会**静默排除**
// 所有预发布版本。node-semver 的规则是：只有当范围内**某个比较符与目标版本的
// major.minor.patch 元组完全一致、且自身带预发布标签**时，才放行预发布版本。
//
// ## 为什么不用 semver 包
//
// 原来这个脚本 require('semver')，但本仓库没有它、DSH 安装目录里也没有，
// 于是它直接 exit 2「验证没有执行」。而 PUBLISHING.md 把这一步当作 DSH 升级时
// **唯一**的范围校验手段——一个跑不起来的校验等于没有校验。
//
// 现在改成自带的极简实现：只覆盖本脚本需要的那部分语义（比较符 + 或 + 预发布放行规则）。
// 依赖为零，任何机器上 `node scripts/check-peer-range.cjs` 都能跑。
//
// 用法：
//   node scripts/check-peer-range.cjs              # 跑内置矩阵
//   node scripts/check-peer-range.cjs 0.2.3-rc.1   # 校验某个具体版本（读 package.json 的范围）

const fs = require('node:fs');
const path = require('node:path');

// ---------- 极简 semver ----------

/** '0.2.2-rc.5' → { major:0, minor:2, patch:2, pre:['rc','5'] } */
function parse(v) {
  const m = String(v).trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/);
  if (!m) return null;
  return {
    major: +m[1], minor: +m[2], patch: +m[3],
    pre: m[4] ? m[4].split('.') : [],
  };
}

/** 数字段比较 */
function cmpCore(a, b) {
  for (const k of ['major', 'minor', 'patch']) {
    if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  }
  return 0;
}

/**
 * 预发布标识符比较（按 semver 规范）：
 * 有预发布 < 无预发布；同为数字按数值；数字 < 字母；字母按字典序。
 */
function cmpPre(a, b) {
  const A = a.pre, B = b.pre;
  if (A.length === 0 && B.length === 0) return 0;
  if (A.length === 0) return 1;   // 正式版 > 预发布
  if (B.length === 0) return -1;
  const n = Math.min(A.length, B.length);
  for (let i = 0; i < n; i++) {
    const x = A[i], y = B[i];
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
    if (xn && yn) { const d = +x - +y; if (d) return d < 0 ? -1 : 1; }
    else if (xn !== yn) return xn ? -1 : 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return A.length === B.length ? 0 : A.length < B.length ? -1 : 1;
}

function compare(a, b) {
  const c = cmpCore(a, b);
  return c !== 0 ? c : cmpPre(a, b);
}

/** 单个比较符是否成立 */
function testComparator(v, op, target) {
  const c = compare(v, target);
  switch (op) {
    case '>=': return c >= 0;
    case '>': return c > 0;
    case '<=': return c <= 0;
    case '<': return c < 0;
    case '=': case '': return c === 0;
    default: throw new Error(`不支持的比较符：${op}`);
  }
}

/**
 * 把 `^1.2.3` / `~1.2.3` / `1.2.3` 展开成比较符数组。
 *
 * 为什么必须有：这个脚本是用来校验**任意**版本范围的，不只是本仓库那几条。
 * 别人（或未来的自己）写的 `^0.2.0` 若被当成 `=^0.2.0` 直接解析失败，
 * 脚本会静默判成「不匹配」——那比报错更误导。
 *
 * 展开规则按 node-semver：
 *   ^1.2.3 → >=1.2.3 <2.0.0-0     ^0.2.3 → >=0.2.3 <0.3.0-0
 *   ^0.0.3 → >=0.0.3 <0.0.4-0     ~1.2.3 → >=1.2.3 <1.3.0-0
 *   ~1.2   → >=1.2.0 <1.3.0-0
 */
function expandShorthand(token) {
  const m = token.match(/^([\^~])(.+)$/);
  if (!m) return [token];
  const kind = m[1];
  const raw = m[2];
  const v = parse(raw);
  if (!v) return [token];
  const floor = `>=${v.major}.${v.minor}.${v.patch}${v.pre.length ? '-' + v.pre.join('.') : ''}`;
  if (kind === '~') {
    return [floor, `<${v.major}.${v.minor + 1}.0-0`];
  }
  // ^
  if (v.major > 0) return [floor, `<${v.major + 1}.0.0-0`];
  if (v.minor > 0) return [floor, `<0.${v.minor + 1}.0-0`];
  return [floor, `<0.0.${v.patch + 1}-0`];
}

/**
 * 判断 v 是否落在 range 内，**并复刻 node-semver 的预发布放行规则**。
 *
 * 规则（关键，也是这个脚本存在的理由）：
 *   若 v 是预发布版本，只有当区间里存在某个比较符的 target 版本
 *   与 v 的 major.minor.patch 完全相同、且该 target 自己也是预发布时，才可能匹配。
 */
function satisfies(versionStr, rangeStr) {
  const v = parse(versionStr);
  if (!v) return false;

  const sets = String(rangeStr).split('||').map((s) => s.trim()).filter(Boolean);
  for (const set of sets) {
    const parts = set.split(/\s+/).filter(Boolean);
    // 先把 ^ / ~ 展开成显式比较符
    const expanded = parts.flatMap(expandShorthand);
    const comparators = expanded.map((p) => {
      const m = p.match(/^(>=|<=|>|<|=)?\s*(.+)$/);
      return { op: m[1] || '=', target: parse(m[2]), raw: p };
    });
    if (comparators.some((c) => !c.target)) continue;

    const allPass = comparators.every((c) => testComparator(v, c.op, c.target));
    if (!allPass) continue;

    if (v.pre.length === 0) return true;   // 正式版，无需额外放行

    // 预发布版本：必须有同元组的预发布比较符作为「入口」
    const hasPreGate = comparators.some((c) => {
      const t = c.target;
      return t.pre.length > 0
        && t.major === v.major && t.minor === v.minor && t.patch === v.patch;
    });
    if (hasPreGate) return true;
  }
  return false;
}

// ---------- 自检 ----------

// 先把「我自己实现的 semver」对照已知正确答案校一遍。
// 不校就用它下判断，等于拿一个没验证过的尺子量别人。
const SELF_CHECK = [
  // [版本, 范围, 期望]
  ['0.2.2-rc.5', '>=0.1.7-rc.1 <0.3.0-0', false],   // 经典坑：宽带不放过预发布
  ['0.2.2-rc.5', '>=0.1.7-rc.1 <0.3.0-0 || >=0.2.2-rc.5', true],
  ['0.2.2-rc.5', '>=0.1.7-rc.1 <0.3.0-0 || >=0.2.2-rc.5 <0.3.0-0', true],
  ['0.2.1-rc.2', '>=0.1.7-rc.1 <0.3.0-0 || >=0.2.2-rc.5 <0.3.0-0', false],
  ['0.1.7', '>=0.1.7-rc.1 <0.2.0-0', true],          // 正式版能进
  ['0.1.7-rc.1', '>=0.1.7-rc.1 <0.2.0-0', true],     // 同元组预发布能进
  ['0.1.0-rc.6', '>=0.0.1-rc.1 <0.2.0', false],      // 预发布被静默排除
  ['0.1.0-rc.6', '>=0.0.1-rc.1 <0.1.0 || >=0.1.0-rc.1 <0.2.0-0', true],

  // ^ 与 ~ 的展开（2026-12-09 补：原来完全不支持，会把 ^ 判成不匹配）
  ['1.9.9', '^1.0.0', true],
  ['2.0.0', '^1.0.0', false],
  ['0.2.3', '^0.2.0', true],
  ['0.3.0', '^0.2.0', false],
  ['0.0.3', '^0.0.3', true],
  ['0.0.4', '^0.0.3', false],
  ['3.0.0', '^1.0.0 || ^3.0.0', true],
  ['2.0.0', '^1.0.0 || ^3.0.0', false],
  ['1.2.9', '~1.2.3', true],
  ['1.3.0', '~1.2.3', false],

  // 比较符边界与预发布排序
  ['1.2.3', '1.2.3', true],
  ['1.2.4', '1.2.3', false],
  ['1.2.3', '>1.2.3', false],
  ['0.0.0', '>=0.0.0', true],
  ['1.0.0-alpha', '<1.0.0-beta', true],
  ['1.0.0-alpha.1', '<1.0.0-alpha.2', true],
  ['1.0.0-alpha.10', '>1.0.0-alpha.9', true],     // 数字段按数值比，不是字典序
  ['1.0.0-rc.1', '<1.0.0', false],                // 规范：没有同元组预发布比较符就不放行
];

let selfFailed = 0;
for (const [v, r, want] of SELF_CHECK) {
  const got = satisfies(v, r);
  if (got !== want) {
    selfFailed++;
    console.error(`❌ 自检失败：${v} 在 ${r} 中应为 ${want}，实得 ${got}`);
  }
}
if (selfFailed > 0) {
  console.error(`\n❌ 内置比较器自检未通过（${selfFailed} 条），下面的结论不可信。`);
  process.exit(2);
}
console.log(`✓ 内置比较器自检通过（${SELF_CHECK.length} 条，与 node-semver 已知行为一致）`);

// ---------- 主逻辑 ----------

const RANGES = [
  '>=0.1.7-rc.1 <0.3.0-0',
  '>=0.1.7-rc.1 <0.3.0-0 || >=0.2.2-rc.5',
  '>=0.1.7-rc.1 <0.3.0-0 || >=0.2.2-rc.5 <0.3.0-0',
  '>=0.0.1-rc.1 <0.2.0',
  '>=0.0.1-rc.1 <0.1.0 || >=0.1.0-rc.1 <0.2.0-0',
];
const VERSIONS = ['0.2.2-rc.5', '0.2.1-rc.2', '0.2.0-rc.2', '0.1.7', '0.1.7-rc.1', '0.1.0-rc.6'];

// 带参数：校验 package.json 里真实的 engines.dsh 对某个版本成立不成立
const arg = process.argv[2];
if (arg) {
  const pkgPath = path.join(__dirname, '..', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const engines = (pkg.engines && pkg.engines.dsh) || '';
  const peers = pkg.peerDependencies || {};
  console.log(`\npackage.json 里的范围：\n  engines.dsh = ${engines}`);
  const ok = satisfies(arg, engines);
  console.log(`\n${ok ? '✅' : '❌'} ${arg} ${ok ? '匹配' : '不匹配'} engines.dsh`);
  let bad = false;
  for (const [name, r] of Object.entries(peers)) {
    // 只校验跟着 dsh 版本走的包（dsh-* 与 cordis 以外的 dsh 家族）。
    // cordis / schemastery 这些有**自己独立的版本线**（cordis 是 4.x），
    // 拿 dsh 的版本号去套它们必然 ❌，那是误报而不是真问题。
    if (!/^@deepseek-ai\/dsh-/.test(name)) {
      console.log(`  ⏭  peer ${name} = ${r}（独立版本线，不用 dsh 版本校验）`);
      continue;
    }
    const p = satisfies(arg, r);
    if (!p) bad = true;
    console.log(`  ${p ? '✅' : '❌'} peer ${name} = ${r}`);
  }
  if (!ok || bad) {
    console.log('\n→ DSH 发新版后，若上面对不上，就在范围末尾补一个该元组的分支，例如：');
    console.log(`   || >=${arg} <${String(arg).replace(/-\w+.*$/, '')}---- 请按实际下一个元组填写`);
  }
  process.exit(ok && !bad ? 0 : 1);
}

console.log('\n' + '范围'.padEnd(52) + '| 版本'.padEnd(14) + '| 匹配');
console.log('-'.repeat(85));
for (const r of RANGES) {
  for (const v of VERSIONS) {
    const ok = satisfies(v, r);
    console.log(r.padEnd(52) + '| ' + v.padEnd(12) + '| ' + (ok ? '✅' : '❌'));
  }
  console.log('');
}

console.log('说明：❌ 不代表写错了——比如「宽带 >=0.1.7-rc.1 <0.3.0-0」本来就匹配不到');
console.log('0.2.2-rc.5，这正是 PUBLISHING.md 让逐元组枚举的原因。');
