// 环境检测：为「别人装了这个插件」做引导
// 检测：是否装 Tabbit / 有几个 profile / 每个 profile 的账号
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

/**
 * 检测本机 Tabbit 安装状态与账号情况。
 * 返回结构化结果，供插件在「未配置账号」时给出针对性引导。
 */
export function detectEnvironment({ localAppData } = {}) {
  const local = localAppData || process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const result = {
    installed: false,
    installPaths: [],
    userDataDir: null,
    profiles: [],
    suggestion: null,
  };

  const candidates = [
    path.join(local, 'Tabbit'),
    path.join(local, 'Tabbit Browser'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      result.installed = true;
      result.installPaths.push(c);
    }
  }

  const userData = path.join(local, 'Tabbit', 'User Data');
  if (!fs.existsSync(userData)) {
    if (!result.installed) {
      result.suggestion =
        '未检测到 Tabbit 浏览器。\n' +
        '请先从 https://www.tabbit.ai 下载并安装 Tabbit 浏览器，用 Google 账号登录后，\n' +
        '再回到这里点「从 Tabbit 导入」。\n\n' +
        '如果你已经有别人给的 Cookie，也可以直接「手动粘贴 Cookie」使用。';
    }
    return result;
  }

  result.userDataDir = userData;

  for (const entry of fs.readdirSync(userData, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^(Default|Profile \d+)$/.test(entry.name)) continue;
    const dir = path.join(userData, entry.name);
    const cookiePath = path.join(dir, 'Network', 'Cookies');
    const hasCookies = fs.existsSync(cookiePath);

    let accounts = [];
    try {
      const prefs = JSON.parse(fs.readFileSync(path.join(dir, 'Preferences'), 'utf8'));
      accounts = (prefs.account_info || []).map((a) => ({
        email: a.email || null,
        gaia: a.gaia || null,
        name: a.full_name || null,
      }));
    } catch { /* 读不到 */ }

    result.profiles.push({
      name: entry.name,
      dir,
      hasCookies,
      accounts,
      // 一个 profile 内通常只有一个"当前登录"的账号，
      // account_info 是数组但 Tabbit 只用第一个。
      signedIn: accounts.length > 0 && hasCookies,
    });
  }

  const signedInProfiles = result.profiles.filter((p) => p.signedIn);
  if (signedInProfiles.length === 0) {
    result.suggestion =
      '检测到 Tabbit 已安装，但没有找到已登录的账号。\n' +
      '请打开 Tabbit 浏览器，用 Google 账号登录一次，然后回来重试。';
  } else if (signedInProfiles.length === 1) {
    const acc = signedInProfiles[0].accounts[0];
    result.suggestion =
      `检测到 1 个已登录账号：${acc?.email || acc?.gaia || '(未知)'}\n` +
      `点击「从 Tabbit 导入」即可使用。`;
  } else {
    result.suggestion =
      `检测到 ${signedInProfiles.length} 个已登录的 profile。\n` +
      `点「从 Tabbit 导入」会导入当前活动的那个；如需其他账号，` +
      `请在 Tabbit 里切换 profile 后再次导入。`;
  }

  return result;
}
