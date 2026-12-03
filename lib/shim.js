// 把 Tabbit 接成 DSH 的 LLM provider。
//
// 架构选择（与 dsh-connect-workbuddy / dsh-connect-trae 同源）：
//   用 @deepseek-ai/dsh-llm-pi-ai 的 PiAiAdapter + 一个只监听 127.0.0.1 的
//   loopback shim（本文件里的 createShim）。shim 把 OpenAI 格式的请求翻译成
//   Tabbit 的 /rooms + /join + /runs 协议，再把 SSE 翻译回 OpenAI 格式。
//
// 为什么不在本进程直接实现 LlmAdapter：
//   1. PiAiAdapter 已经把「DSH 的 GenerateOptions ↔ OpenAI 线格式」这一层
//      处理好了（工具历史、图片、思考块、重放），自己重写会踩很多坑。
//   2. shim 是普通 HTTP，调试和复现都容易（curl 就能测）。

import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { chatWithFallback } from './tabbit-client.js';

/** 把 OpenAI 的 messages 压成 Tabbit 能接受的一段文本。 */
export function flattenMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return '';
  const parts = [];
  for (const m of messages) {
    const role = m?.role || 'user';
    const text = contentToText(m?.content);
    if (!text.trim()) continue;
    if (role === 'system' || role === 'developer') parts.push(`[系统指令]\n${text}`);
    else if (role === 'assistant') parts.push(`[助手]\n${text}`);
    else if (role === 'tool') parts.push(`[工具结果]\n${text}`);
    else parts.push(`[用户]\n${text}`);
  }
  if (parts.length === 1) return parts[0].replace(/^\[(用户|系统指令)\]\n/, '');
  return parts.join('\n\n') + '\n\n[用户]\n请基于以上对话直接回复，不要复述历史。';
}

function contentToText(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => {
        if (typeof c === 'string') return c;
        if (c?.type === 'text') return c.text || '';
        if (c?.type === 'image_url') return '[图片已省略]';
        return '';
      })
      .join('\n');
  }
  return String(content);
}

function estimateTokens(x) {
  const s = typeof x === 'string' ? x : JSON.stringify(x ?? '');
  let cjk = 0, other = 0;
  for (const ch of s) { if (/[\u4e00-\u9fff]/.test(ch)) cjk++; else other++; }
  return Math.ceil(cjk + other / 4);
}

/**
 * 起一个 loopback shim，暴露 OpenAI 兼容端点。
 * @param {import('./account-pool.js').AccountPool} pool
 * @param {() => Array<{id:string,access:string}>} modelList
 */
export async function createShim(pool, modelList, { onLog } = {}) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const path = url.pathname;

    const sendJson = (code, obj) => {
      const body = JSON.stringify(obj);
      res.writeHead(code, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
      });
      res.end(body);
    };

    if (path === '/v1/models' && req.method === 'GET') {
      const models = modelList();
      return sendJson(200, {
        object: 'list',
        data: models.map((m) => ({
          id: m.id,
          object: 'model',
          created: Math.floor(Date.now() / 1000),
          owned_by: 'tabbit',
        })),
      });
    }

    if (path === '/health') {
      return sendJson(200, { ok: true, accounts: pool.size });
    }

    if (path === '/v1/chat/completions' && req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      let body;
      try { body = JSON.parse(raw || '{}'); } catch {
        return sendJson(400, { error: { message: 'JSON 解析失败', type: 'invalid_request_error' } });
      }
      const messages = body.messages || [];
      const model = body.model || 'Default';
      const wantStream = !!body.stream;
      if (!messages.length) {
        return sendJson(400, { error: { message: 'messages 不能为空', type: 'invalid_request_error' } });
      }
      const prompt = flattenMessages(messages);
      const id = 'chatcmpl-' + randomUUID().replace(/-/g, '').slice(0, 24);
      const created = Math.floor(Date.now() / 1000);

      if (!wantStream) {
        try {
          const { result } = await pool.withFailover((session) =>
            chatWithFallback(session, { prompt, model, timeoutMs: 180000 })
          );
          if (result.error || !result.text.trim()) {
            return sendJson(502, {
              error: {
                message: result.error || 'Tabbit 返回了空内容',
                type: 'tabbit_upstream_error',
              },
            });
          }
          return sendJson(200, {
            id, object: 'chat.completion', created, model,
            choices: [{
              index: 0,
              message: { role: 'assistant', content: result.text },
              finish_reason: 'stop',
            }],
            usage: {
              prompt_tokens: estimateTokens(messages),
              completion_tokens: estimateTokens(result.text),
              total_tokens: estimateTokens(messages) + estimateTokens(result.text),
            },
          });
        } catch (e) {
          return sendJson(502, { error: { message: e.message, type: 'tabbit_upstream_error' } });
        }
      }

      // 流式
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const send = (obj) => { try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch { /* 客户端已断开 */ } };
      const chunk = (delta, finish = null) =>
        send({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta, finish_reason: finish }] });

      chunk({ role: 'assistant', content: '' });
      try {
        const { result } = await pool.withFailover((session) =>
          chatWithFallback(session, {
            prompt,
            model,
            timeoutMs: 180000,
            onDelta: (d) => chunk({ content: d }),
          })
        );
        if (result.error || !result.text.trim()) {
          send({ error: { message: result.error || 'Tabbit 返回了空内容', type: 'tabbit_upstream_error' } });
        } else {
          chunk({}, 'stop');
          send({
            id, object: 'chat.completion.chunk', created, model, choices: [],
            usage: {
              prompt_tokens: estimateTokens(messages),
              completion_tokens: estimateTokens(result.text),
              total_tokens: estimateTokens(messages) + estimateTokens(result.text),
            },
          });
        }
      } catch (e) {
        send({ error: { message: e.message, type: 'tabbit_upstream_error' } });
      } finally {
        try { res.write('data: [DONE]\n\n'); res.end(); } catch { /* 已断开 */ }
      }
      return;
    }

    sendJson(404, { error: { message: `未知端点 ${req.method} ${path}`, type: 'not_found' } });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  onLog?.(`loopback shim 已监听 127.0.0.1:${port}`);

  return {
    port,
    baseURL: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise((r) => server.close(r)),
  };
}
