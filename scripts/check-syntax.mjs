// 逐文件语法检查 + （能加载的）模块加载检查
//
//   node scripts/check-syntax.mjs
//
// 路径从本脚本位置推出，不写死绝对路径——别人 clone 下来也能跑。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = path.join(HERE, '..', 'lib');

// 浏览器半（client.js）没有 import/export，也不能在 Node 里加载：它依赖 window。
const BROWSER_HALF = new Set(['client.js']);

const files = fs
  .readdirSync(LIB)
  .filter((name) => name.endsWith('.js'))
  .sort();

let fail = 0;

for (const file of files) {
  const source = fs.readFileSync(path.join(LIB, file), 'utf8');

  // 剥掉 ESM 语法后用 Function 解析（只解析，不执行）
  const body = source
    .replace(/^\s*import\s[\s\S]*?;\s*$/gm, '')
    .replace(/^\s*export\s+(const|let|var|function|class|async function)\s/gm, '$1 ')
    .replace(/^\s*export\s+default\s+/gm, '')
    .replace(/^\s*export\s*\{[\s\S]*?\}\s*;?\s*$/gm, '');

  try {
    // eslint-disable-next-line no-new-func
    new Function(body);
    console.log(`OK   ${file}`);
  } catch (error) {
    console.log(`FAIL ${file} -- ${error.message}`);
    fail += 1;
  }
}

// 能加载的模块真的 import 一次，抓「语法对但依赖解析错」的情况
for (const file of files) {
  if (BROWSER_HALF.has(file)) {
    console.log(`SKIP ${file}（浏览器半，依赖 window）`);
    continue;
  }
  if (file === 'index.js') continue; // 入口依赖宿主包，由真实运行验证
  try {
    await import(pathToFileURL(path.join(LIB, file)).href);
    console.log(`LOAD ${file} 可加载`);
  } catch (error) {
    if (/Cannot find package '@deepseek-ai\//.test(error.message)) {
      console.log(`LOAD ${file} 跳过（依赖宿主包）`);
    } else {
      console.log(`LOAD ${file} 失败: ${error.message.slice(0, 160)}`);
      fail += 1;
    }
  }
}

console.log(fail === 0 ? '\n全部通过' : `\n${fail} 个失败`);
process.exit(fail ? 1 : 0);
