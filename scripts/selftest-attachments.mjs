// 验证文件附件功能
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { extractHandlePath, isFileHandle, readAttachment, expandFileAttachments } from '../lib/file-attachments.js';

let pass = 0, fail = 0;
const ok = (n) => { console.log(`  [PASS] ${n}`); pass++; };
const bad = (n, w) => { console.log(`  [FAIL] ${n} -- ${w}`); fail++; };

console.log('=== 1. 句柄路径提取 ===');
{
  const t1 = '[File "test.txt" (1234 bytes, sha256:abcd1234): verbatim read-only copy saved at "C:/Users/demo/.dsh/attachments/v1/ab". Read that path with your file tools when its contents are needed; copy it to a writable location before modifying it.]';
  extractHandlePath(t1) === 'C:/Users/demo/.dsh/attachments/v1/ab' ? ok('标准路径提取') : bad('提取', extractHandlePath(t1));

  const t2 = '[File "测 试.txt" (99 bytes, sha256:xx): verbatim read-only copy saved at "C:\\Users\\demo\\a b.txt". Read]';
  extractHandlePath(t2) === 'C:\\Users\\demo\\a b.txt' ? ok('含空格中文路径') : bad('提取', extractHandlePath(t2));

  const t3 = '[File "x" (1 bytes): was uploaded, but the current execution environment cannot access a readable path.]';
  extractHandlePath(t3) === null ? ok('无路径时返回 null') : bad('提取', '应返回 null');

  isFileHandle(t1) ? ok('识别为文件句柄') : bad('识别', '失败');
  !isFileHandle('普通文本') ? ok('普通文本不误判') : bad('识别', '误判');
}

console.log('\n=== 2. 读取真实文件 ===');
{
  const tmp = path.join(os.tmpdir(), `tabbit-test-${Date.now()}.txt`);
  fs.writeFileSync(tmp, '这是测试内容\n第二行\n', 'utf8');
  const r = readAttachment(tmp);
  r.ok && r.content.includes('这是测试内容') ? ok('读取成功') : bad('读取', r.note);
  fs.unlinkSync(tmp);

  const r2 = readAttachment('C:/Nonexistent/file.txt');
  !r2.ok ? ok('不存在的文件返回错误') : bad('读取', '应失败');

  const r3 = readAttachment('relative/path.txt');
  !r3.ok && r3.note.includes('绝对路径') ? ok('相对路径被拒绝') : bad('读取', '未拒绝');

  const r4 = readAttachment(os.tmpdir());
  !r4.ok && r4.note.includes('目录') ? ok('目录被拒绝') : bad('读取', '未拒绝目录');
}

console.log('\n=== 3. 大文件截断 ===');
{
  const tmp = path.join(os.tmpdir(), `tabbit-big-${Date.now()}.txt`);
  fs.writeFileSync(tmp, 'A'.repeat(200000), 'utf8');
  const r = readAttachment(tmp, { maxBytes: 1000 });
  r.ok && r.truncated && r.content.length === 1000 ? ok(`大文件截断到 ${r.content.length} 字符`) : bad('截断', JSON.stringify(r).slice(0, 100));
  fs.unlinkSync(tmp);
}

console.log('\n=== 4. expandFileAttachments 集成 ===');
{
  const tmp = path.join(os.tmpdir(), `tabbit-inc-${Date.now()}.txt`);
  fs.writeFileSync(tmp, '包含答案：42', 'utf8');

  const messages = [
    { role: 'user', content: [{ type: 'text', text: '看看这个文件' }], source: { kind: 'user' } },
    {
      role: 'user',
      content: [{ type: 'file', text: `[File "inc.txt" (100 bytes, sha256:xx): verbatim read-only copy saved at "${tmp}". Read that path]` }],
      source: { kind: 'user' },
    },
  ];

  const r = expandFileAttachments(messages, { enabled: true });
  const hasContent = r.messages.some(m => m.content.some(c => c.type === 'text' && c.text.includes('包含答案：42')));
  hasContent ? ok('文件内容被塞进消息') : bad('集成', '内容未插入');
  r.attached.length === 1 ? ok(`记录了附件: ${r.attached[0]?.name}`) : bad('集成', `attached=${r.attached.length}`);

  fs.unlinkSync(tmp);

  // 关闭开关
  const r2 = expandFileAttachments(messages, { enabled: false });
  r2.attached.length === 0 ? ok('关闭时不读文件') : bad('开关', '仍然读取');
}

console.log('\n' + '='.repeat(50));
console.log(`结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
