// 验证 peer 范围对 DSH 预发布版本是否成立
// 这是 contributing.md 明确警告的坑：不带显式预发布分支的 >= 范围会静默排除预发布版
let semver;
try { semver = require('semver'); } catch { semver = null; }

const RANGES = [
  '>=0.1.7-rc.1 <0.3.0-0',
  '>=0.1.7-rc.1 <0.3.0-0 || >=0.2.2-rc.5',
  '>=0.1.7-rc.1 <0.3.0-0 || >=0.2.2-rc.5 <0.3.0-0',
  '>=0.0.1-rc.1 <0.2.0',
  '>=0.0.1-rc.1 <0.1.0 || >=0.1.0-rc.1 <0.2.0-0',
];
const VERSIONS = ['0.2.2-rc.5', '0.2.1-rc.2', '0.2.0-rc.2', '0.1.7', '0.1.7-rc.1', '0.1.0-rc.6'];

if (!semver) {
  console.log('semver 不可用，尝试从环境变量指定的目录加载');
  // 不写死本机路径：这个脚本要能在别人的机器上跑。
  // 用法：DSH_SEMVER_PATH=<DSH 安装目录>/node_modules/semver node scripts/check-peer-range.cjs
  const paths = [process.env.DSH_SEMVER_PATH].filter(Boolean);
  if (paths.length === 0) {
    console.log('提示：设置 DSH_SEMVER_PATH 指向 semver 包目录（内含 package.json）后重试；');
    console.log('      或者在本仓库执行 `npm i --no-save semver` 后再跑。');
  }
  for (const p of paths) {
    try { semver = require(p); console.log('从', p, '加载成功'); break; } catch {}
  }
}

if (!semver) {
  console.error('❌ 无法加载 semver，验证**没有执行**。');
  console.error('   这不是"通过"——PUBLISHING 把它当作 DSH 升级时的唯一校验手段，');
  console.error('   跳过却返回 0 会让自动化误以为检查过了。');
  console.error('   修法：npm i --no-save semver  或  DSH_SEMVER_PATH=<...>/node_modules/semver 后再跑。');
  process.exit(2);
}

console.log('\n范围'.padEnd(52) + '| 版本'.padEnd(14) + '| 匹配');
console.log('-'.repeat(85));
for (const r of RANGES) {
  for (const v of VERSIONS) {
    const ok = semver.satisfies(v, r);
    console.log(r.padEnd(52) + '| ' + v.padEnd(12) + '| ' + (ok ? '✅' : '❌'));
  }
  console.log('');
}
