// 验证环境检测
import { detectEnvironment } from '../lib/detect-environment.js';

const r = detectEnvironment();
console.log('=== 本机检测结果 ===');
console.log('已安装:', r.installed);
console.log('安装路径:', r.installPaths.join(', ') || '(无)');
console.log('User Data:', r.userDataDir || '(无)');
console.log('Profile 数:', r.profiles.length);
for (const p of r.profiles) {
  console.log(`  ${p.name}: 已登录=${p.signedIn} Cookies=${p.hasCookies}`);
  for (const a of p.accounts) {
    console.log(`     账号: ${a.email} (gaia=${a.gaia})`);
  }
}
console.log('\n=== 建议 ===');
console.log(r.suggestion);

console.log('\n\n=== 模拟：没装 Tabbit ===');
const r2 = detectEnvironment({ localAppData: 'C:\\Nonexistent\\AppData\\Local' });
console.log('已安装:', r2.installed);
console.log('建议:', r2.suggestion);

console.log('\n\n=== 模拟：装了但没登录（用假目录）===');
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const fake = path.join(os.tmpdir(), 'fake-tabbit-' + Date.now());
fs.mkdirSync(path.join(fake, 'Tabbit', 'User Data', 'Default'), { recursive: true });
const r3 = detectEnvironment({ localAppData: fake });
console.log('已安装:', r3.installed);
console.log('Profile:', JSON.stringify(r3.profiles.map(p => ({ name: p.name, signedIn: p.signedIn }))));
console.log('建议:', r3.suggestion);
fs.rmSync(fake, { recursive: true, force: true });
