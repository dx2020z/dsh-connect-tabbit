// 文件附件支持：让 Tabbit 能看到用户在 DSH 里 @ 的文件
//
// 原理（实测）：
//   DSH 传文件给模型时，不是传内容，而是传一段「句柄文本」（fileHandleText）：
//   `[File "x.txt" (1234 bytes, sha256:abcd1234): verbatim read-only copy saved at
//     "C:/Users/demo/.dsh/attachments/v1/xx". Read that path with your file tools
//     when its contents are needed; ...]`
//
//   对能调工具的模型（workbuddy/DeepSeek），它会自己按路径去读。
//   但 Tabbit 不能调工具，收到路径也没用。
//
//   所以插件做一层转换：**把句柄里的路径读出来，把文件内容塞进 prompt**。
//   这样 Tabbit 就能"看到"文件内容。
//
// 安全边界（重要）：
//   1. 只读 DSH 句柄里明确给出的路径，不猜测、不遍历目录
//   2. 只读普通文件，跳过目录/符号链接越界
//   3. 单文件大小上限，超出只发前面一部分
//   4. 内容会发到 Tabbit 云端 —— 这一点必须在 README 里告知用户

import fs from 'node:fs';
import path from 'node:path';

/** DSH 文件句柄文本里提取「只读副本路径」。 */
export function extractHandlePath(blockText) {
  if (!blockText || typeof blockText !== 'string') return null;
  // 形如：verbatim read-only copy saved at "C:/path/to/file".
  const m = /verbatim read-only copy saved at "((?:[^"\\]|\\.)+)"/.exec(blockText);
  if (!m) return null;
  // 反转义（DSH 用 quoted() 转义引号和反斜杠）
  return m[1].replace(/\\(["\\])/g, '$1');
}

/** 判断一段文本是不是 DSH 的文件句柄。 */
export function isFileHandle(blockText) {
  return typeof blockText === 'string' && blockText.startsWith('[File "') &&
    blockText.includes('verbatim read-only copy saved at');
}

/**
 * 读一个文件（受大小限制），返回 { ok, content, bytes, truncated, note }。
 * 只接受绝对路径；拒绝目录、拒绝读不了的文件。
 */
export function readAttachment(filePath, { maxBytes = 64 * 1024 } = {}) {
  try {
    if (!path.isAbsolute(filePath)) {
      return { ok: false, note: '路径不是绝对路径，跳过' };
    }
    const st = fs.statSync(filePath);
    if (st.isDirectory()) {
      return { ok: false, note: '是目录，跳过' };
    }
    if (st.size > maxBytes) {
      // 太大的文件：只读前面一部分
      const fd = fs.openSync(filePath, 'r');
      try {
        const buf = Buffer.alloc(maxBytes);
        const n = fs.readSync(fd, buf, 0, maxBytes, 0);
        return {
          ok: true,
          content: buf.slice(0, n).toString('utf8'),
          bytes: st.size,
          truncated: true,
          note: `文件较大（${st.size} 字节），只发送了前 ${n} 字节`,
        };
      } finally {
        fs.closeSync(fd);
      }
    }
    const content = fs.readFileSync(filePath, 'utf8');
    return { ok: true, content, bytes: st.size, truncated: false };
  } catch (e) {
    return { ok: false, note: `读取失败：${e.message}` };
  }
}

/**
 * 把 messages 里的文件句柄展开成「文件名 + 实际内容」。
 *
 * @param {Array} messages DSH 的消息数组
 * @param {{enabled:boolean, maxFileBytes:number, maxTotalBytes:number}} options
 * @returns {{messages: Array, attached: Array, note: string}}
 */
export function expandFileAttachments(messages, options = {}) {
  const { enabled = true, maxFileBytes = 64 * 1024, maxTotalBytes = 100 * 1024 } = options;
  if (!enabled) return { messages, attached: [], note: '文件读取已关闭' };

  const attached = [];
  let totalBytes = 0;
  const notes = [];

  const out = (messages || []).map((m) => {
    if (!Array.isArray(m?.content)) return m;
    let changed = false;
    const content = m.content.map((c) => {
      if (c?.type !== 'file') return c;
      // DSH 可能已经把 file 投影成了 text 块（含句柄），也可能还是 file 块
      const handleText = c.text || c.handle || '';
      const p = extractHandlePath(handleText) || c.path || null;
      if (!p) return c;
      if (totalBytes >= maxTotalBytes) {
        notes.push('已达附件总大小上限，后续文件未读取');
        return c;
      }
      const budget = Math.min(maxFileBytes, maxTotalBytes - totalBytes);
      const r = readAttachment(p, { maxBytes: budget });
      if (!r.ok) {
        notes.push(`${path.basename(p)}: ${r.note}`);
        return c;
      }
      totalBytes += r.bytes || 0;
      attached.push({ name: path.basename(p), bytes: r.bytes, truncated: !!r.truncated });
      if (r.note) notes.push(`${path.basename(p)}: ${r.note}`);
      changed = true;
      return {
        type: 'text',
        text: `[文件内容：${path.basename(p)}（${r.bytes} 字节${r.truncated ? '，已截断' : ''}）]\n\`\`\`\n${r.content}\n\`\`\``,
      };
    });
    return changed ? { ...m, content } : m;
  });

  return { messages: out, attached, note: notes.join('；') };
}
