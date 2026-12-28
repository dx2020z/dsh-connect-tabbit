// 验证 engines.dsh / peer 范围对某个 DSH 版本是否成立
//
//   node scripts/check-peer-range.cjs              # 跑内置矩阵
//   node scripts/check-peer-range.cjs 0.4.0-rc.1   # 校验 package.json 的范围对某个版本成立不成立
//
// ## 尺子必须和宿主一致（2026-12-28 修正）
//
// 宿主的安装期校验在 app.asar 的 `@deepseek-ai/dsh-app-boot`（plugin-compatibility.ts）：
//
//   satisfies(runtimeVersion, range) {
//     return range.trim() !== '' && semver.satisfies(runtimeVersion, range, { includePrerelease: true })
//   }
//
// **宿主带 `includePrerelease: true`**：预发布版本按普通比较参与所有比较符，
// 不存在「必须同元组预发布比较符才放行」的限制。本工具曾按严格的 node-semver
// 规则实现，据此得出「宽带不匹配预发布、必须逐 minor 分段」的结论——那是
// 尺子错了，不是宿主（workbuddy 用一条宽区间在任何宿主上都能装，就是反例）。
//
// 默认按宿主语义（includePrerelease: true）判定；传 `--strict` 可切到严格
// node-semver 规则做对照。依赖为零，任何机器都能跑。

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
 * 把 `^1.2.3` / `~1.2.3` / `1.2.3` 展开成比较符数组（按 node-semver）：
 *   ^1.2.3 → >=1.2.3 <2.0.0-0     ^0.2.3 → >=0.2.3 <0.3.0-0
 *   ~1.2.3 → >=1.2.3 <1.3.0-0     ~1.2  → >=1.2.0 <1.3.0-0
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
  if (v.major > 0) return [floor, `<${v.major + 1}.0.0-0`];
  if (v.minor > 0) return [floor, `<0.${v.minor + 1}.0-0`];
  return [floor, `<0.0.${v.patch + 1}-0`];
}

/**
 * 判断 v 是否落在 range 内。
 *
 * @param {string} versionStr
 * @param {string} rangeStr
 * @param {{includePrerelease?: boolean}} [opts]
 *   includePrerelease（默认 true，与宿主 dsh-app-boot 一致）：预发布版本按普通
 *   比较参与所有比较符。false 时复刻严格 node-semver：预发布必须有同元组的
 *   预发布比较符作为「入口」才可能匹配。
 */
function satisfies(versionStr, rangeStr, opts = {}) {
  const includePrerelease = opts.includePrerelease !== false;
  const v = parse(versionStr);
  if (!v) return false;

  const sets = String(rangeStr).split('||').map((s) => s.trim()).filter(Boolean);
  for (const set of sets) {
    const parts = set.split(/\s+/).filter(Boolean);
    const expanded = parts.flatMap(expandShorthand);
    const comparators = expanded.map((p) => {
      const m = p.match(/^(>=|<=|>|<|=)?\s*(.+)$/);
      return { op: m[1] || '=', target: parse(m[2]), raw: p };
    });
    if (comparators.some((c) => !c.target)) continue;

    const allPass = comparators.every((c) => testComparator(v, c.op, c.target));
    if (!allPass) continue;

    if (includePrerelease) return true;   // 宿主语义：预发布直接放行
    if (v.pre.length === 0) return true;  // 严格模式：正式版无需放行

    // 严格模式：预发布必须有同元组的预发布比较符作为「入口」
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
//
// 尺子先校尺子：期望值取自 node-semver includePrerelease=true 的已知行为
// （与宿主 dsh-app-boot 的 plugin-compatibility.ts 一致）。
const SELF_CHECK = [
  // --- 宿主语义（includePrerelease: true，默认）---
  ['0.2.2-rc.5', '>=0.1.7-rc.1 <0.3.0-0', true],    // ip 下宽带放过预发布
  ['0.4.0-rc.1', '>=0.1.7-rc.1 <0.5.0-0', true],    // workbuddy 式宽带
  ['0.3.0-rc.1', '>=0.1.7-rc.1 <0.5.0-0', true],
  ['0.4.5',      '>=0.1.7-rc.1 <0.5.0-0', true],
  ['0.1.7',      '>=0.1.7-rc.1 <0.5.0-0', true],
  ['0.5.0-rc.1', '>=0.1.7-rc.1 <0.5.0-0', false],   // 0.5.0-rc.1 > 0.5.0-0，上界挡住
  ['0.4.0-rc.1', '>=0.4.0-0 <0.5.0-0', true],       // doubao 式 -0 下界宽带
  ['0.4.0-0',    '>=0.4.0-0 <0.5.0-0', true],
  ['1.0.0-rc.1', '<1.0.0', true],                   // prerelease < 正式版
  ['1.0.0-rc.1', '<1.0.0-0', false],                // -0 上界挡同元组 rc
  ['0.1.0-rc.6', '>=0.0.1-rc.1 <0.2.0', true],
  ['0.2.1-rc.2', '>=0.1.7-rc.1 <0.3.0-0 || >=0.2.2-rc.5 <0.3.0-0', true],

  // ^ 与 ~ 的展开（不受 ip 影响）
  ['1.9.9',  '^1.0.0', true],
  ['2.0.0',  '^1.0.0', false],
  ['0.2.3',  '^0.2.0', true],
  ['0.3.0',  '^0.2.0', false],
  ['0.0.3',  '^0.0.3', true],
  ['0.0.4',  '^0.0.3', false],
  ['3.0.0',  '^1.0.0 || ^3.0.0', true],
  ['2.0.0',  '^1.0.0 || ^3.0.0', false],
  ['1.2.9',  '~1.2.3', true],
  ['1.3.0',  '~1.2.3', false],

  // 比较符边界与预发布排序
  ['1.2.3', '1.2.3', true],
  ['1.2.4', '1.2.3', false],
  ['1.2.3', '>1.2.3', false],
  ['0.0.0', '>=0.0.0', true],
  ['1.0.0-alpha', '<1.0.0-beta', true],
  ['1.0.0-alpha.1', '<1.0.0-alpha.2', true],
  ['1.0.0-alpha.10', '>1.0.0-alpha.9', true],       // 数字段按数值比，不是字典序
];

// 严格模式对照（includePrerelease: false，复刻 node-semver 默认）
const STRICT_CHECK = [
  ['0.2.2-rc.5', '>=0.1.7-rc.1 <0.3.0-0', false],   // 宽带静默排除预发布
  ['0.4.0-rc.1', '>=0.4.0-rc.1 <0.5.0-0', true],    // 同元组预发布比较符放行
  ['0.4.0-rc.1', '>=0.4.0-0 <0.5.0-0', true],       // -0 下界也是同元组入口
  ['0.2.2-rc.5', '>=0.2.2-rc.5 <0.3.0-0', true],
];

let selfFailed = 0;
for (const [v, r, want] of SELF_CHECK) {
  const got = satisfies(v, r);
  if (got !== want) {
    selfFailed++;
    console.error(`❌ 自检失败（宿主语义）：${v} 在 ${r} 中应为 ${want}，实得 ${got}`);
  }
}
for (const [v, r, want] of STRICT_CHECK) {
  const got = satisfies(v, r, { includePrerelease: false });
  if (got !== want) {
    selfFailed++;
    console.error(`❌ 自检失败（严格对照）：${v} 在 ${r} 中应为 ${want}，实得 ${got}`);
  }
}
if (selfFailed > 0) {
  console.error(`\n❌ 内置比较器自检未通过（${selfFailed} 条），下面的结论不可信。`);
  process.exit(2);
}
console.log(`✓ 内置比较器自检通过（宿主语义 ${SELF_CHECK.length} 条 + 严格对照 ${STRICT_CHECK.length} 条）`);

// ---------- 主逻辑 ----------

// 带参数：校验 package.json 里真实的 engines.dsh 对某个版本成立不成立
const arg = process.argv.filter((a) => !a.startsWith('--'))[2];
const strict = process.argv.includes('--strict');
if (arg) {
  const pkgPath = path.join(__dirname, '..', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const engines = (pkg.engines && pkg.engines.dsh) || '';
  const peers = pkg.peerDependencies || {};
  console.log(`\npackage.json 里的范围：\n  engines.dsh = ${engines}`);
  console.log(`（${strict ? '严格 node-semver' : '宿主语义 includePrerelease'}）`);
  const ok = satisfies(arg, engines, { includePrerelease: !strict });
  console.log(`\n${ok ? '✅' : '❌'} ${arg} ${ok ? '匹配' : '不匹配'} engines.dsh`);
  let bad = false;
  for (const [name, r] of Object.entries(peers)) {
    // 只校验跟着 dsh 版本走的包（dsh-* 家族）。cordis / schemastery 有独立版本线，
    // 拿 dsh 的版本号去套它们必然 ❌，那是误报而不是真问题。
    if (!/^@deepseek-ai\/dsh-/.test(name)) {
      console.log(`  ⏭  peer ${name} = ${r}（独立版本线，不用 dsh 版本校验）`);
      continue;
    }
    const p = satisfies(arg, r, { includePrerelease: !strict });
    if (!p) bad = true;
    console.log(`  ${p ? '✅' : '❌'} peer ${name} = ${r}`);
  }
  if (!ok || bad) {
    console.log('\n→ DSH 升 minor 后上面对不上，把两条范围的上界 <X.Y.0-0 抬到下一个 minor 即可，');
    console.log('   例如 <0.6.0-0（宿主是 includePrerelease 语义，一条宽带覆盖该 minor 的全部 rc）。');
  }
  process.exit(ok && !bad ? 0 : 1);
}

// 无参数：跑内置矩阵（展示宿主语义与严格语义的差异）
const RANGES = [
  '>=0.1.7-rc.1 <0.5.0-0',
  '>=0.1.7-rc.1 <0.3.0-0',
  '*',
];
const VERSIONS = ['0.2.2-rc.5', '0.3.0-rc.1', '0.3.5', '0.4.0-rc.1', '0.4.5', '0.5.0-rc.1'];

console.log('\n' + '范围'.padEnd(30) + '| 版本'.padEnd(14) + '| 宿主语义 | 严格语义');
console.log('-'.repeat(75));
for (const r of RANGES) {
  for (const v of VERSIONS) {
    const host = satisfies(v, r);
    const strict = satisfies(v, r, { includePrerelease: false });
    console.log(r.padEnd(30) + '| ' + v.padEnd(12) + '| ' + (host ? '✅' : '❌').padEnd(6) + ' | ' + (strict ? '✅' : '❌'));
  }
  console.log('');
}
console.log('说明：宿主安装期校验带 includePrerelease（见文件头注释），本工具默认与之对齐。');
