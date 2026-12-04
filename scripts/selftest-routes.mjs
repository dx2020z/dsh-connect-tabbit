// 设置页后端接口的注册检查
//
//   node scripts/selftest-routes.mjs
//
// 为什么专门为这件事写测试：曾经 apply() 里写成
//   ctx.inject(['webServer'], (web) => { web.register(route) })
// 而 `ctx.inject` 的回调拿到的是**作用域 ctx**，不是 webserver 服务本身。
// 于是回调里抛 TypeError、整组路由一个都没注册上，设置页每次都 404，
// 而插件其它部分（模型 provider）完全正常 —— 从界面上看像"插件坏了"，
// 从代码上看却什么都不缺。这个测试就是钉住那一次事故。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply, Config, CONTEXT_DEFAULTS, flatten, normalizeContextOptions } from '../lib/index.js';
import { normalizeHost } from '../lib/tabbit-client.js';

// 隔离：这套用例会写 store（模型开关、上下文开关）。
// 不隔离的话它会把真实账号文件当试验田 —— 测试永远不该碰用户的凭据。
const TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'tabbit-selftest-'));
process.env.DSH_HOME = TMP_HOME;

const results = [];
const check = (name, fn) => {
  try {
    fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.log(`FAIL  ${name} —— ${error.message}`);
  }
};

// ---------------------------------------------------------------- 伪 ctx

function makeCtx() {
  const registered = [];
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    effect(fn) {
      const dispose = fn();
      return typeof dispose === 'function' ? dispose : () => {};
    },
    // 真实 Cordis 的语义：回调拿到的是作用域 ctx，不是服务实例
    inject(_deps, callback) {
      callback(ctx);
      return () => {};
    },
    llm: {
      registerAdapter(providers, adapter) {
        ctx.__providers = providers;
        ctx.__adapter = adapter;
        return () => {};
      },
    },
    webServer: {
      register(route) {
        registered.push(route);
        return () => {};
      },
    },
    __registered: registered,
  };
  return ctx;
}

const config = Config({});
const ctx = makeCtx();

apply(ctx, config);

// ---------------------------------------------------------------- 注册

check('apply() 注册了恰好一个 HTTP 路由', () => {
  assert.equal(ctx.__registered.length, 1, `实际注册了 ${ctx.__registered.length} 个`);
});

const route = ctx.__registered[0];

check('路由是 /api/tabbit-connect 的前缀路由', () => {
  assert.ok(route, '没有注册任何路由 —— 检查 apply() 里的 ctx.inject 用法');
  assert.equal(route.kind, 'prefix');
  assert.equal(route.path, '/api/tabbit-connect');
});

check('provider 仍然照常注册（修路由不能把 provider 弄丢）', () => {
  assert.deepEqual(ctx.__providers, ['tabbit']);
  assert.ok(ctx.__adapter, 'adapter 没注册上');
});

// ---------------------------------------------------------------- 端点

/** 造一对最小的 req/res，跑一次 handler 并取回 JSON。 */
async function callRoute(pathname, init = {}) {
  const chunks = [];
  const res = {
    statusCode: 0,
    headers: null,
    writeHead(code, headers) {
      res.statusCode = code;
      res.headers = headers;
      return res;
    },
    end(body) {
      chunks.push(body ?? '');
    },
  };
  const bodyText = init.body ?? '';
  const req = {
    method: init.method ?? 'GET',
    url: pathname,
    // 同源请求：默认不带 Origin、带 sec-fetch-site: same-origin，
    // 这正是 DSH 自己页面里 fetch 的样子。
    headers: {
      host: '127.0.0.1:3124',
      'sec-fetch-site': 'same-origin',
      ...(init.headers ?? {}),
    },
    async *[Symbol.asyncIterator]() {
      if (bodyText) yield Buffer.from(bodyText);
    },
  };
  await route.handler(req, res);
  const text = chunks.join('');
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: res.statusCode, json, text };
}

const cases = [];

// /state：设置页一打开就调它，之前 404 就是这里挂的
cases.push(
  (async () => {
    const { status, json } = await callRoute('/api/tabbit-connect/state');
    check('GET /state 返回 200 且是 JSON', () => {
      assert.equal(status, 200, `实际 ${status}`);
      assert.ok(json, '响应不是 JSON');
    });
    check('/state 带上 accounts / models / hiddenCount / limits', () => {
      for (const key of ['accounts', 'models', 'hiddenCount', 'limits', 'capabilities']) {
        assert.ok(key in json, `缺少字段 ${key}`);
      }
      assert.ok(Array.isArray(json.models));
      assert.ok(typeof json.hiddenCount === 'number');
      assert.ok(json.limits.maxContentBytes > 0);
    });
    check('/state 里每个模型都带 hidden 标记', () => {
      for (const model of json.models) {
        assert.equal(typeof model.hidden, 'boolean', `模型 ${model.id} 没有 hidden`);
      }
    });
  })(),
);

// /toggle-model：模型显示开关
cases.push(
  (async () => {
    const off = await callRoute('/api/tabbit-connect/toggle-model', {
      method: 'POST',
      body: JSON.stringify({ id: '__selftest_model__', visible: false }),
    });
    check('POST /toggle-model 能隐藏一个模型', () => {
      assert.equal(off.status, 200);
      assert.equal(off.json.ok, true);
    });

    const stateAfterHide = await callRoute('/api/tabbit-connect/state');
    const hiddenAfterHide = stateAfterHide.json.hiddenCount;
    assert.ok(hiddenAfterHide >= 1, '隐藏后 hiddenCount 没有增加');

    const on = await callRoute('/api/tabbit-connect/toggle-model', {
      method: 'POST',
      body: JSON.stringify({ id: '__selftest_model__', visible: true }),
    });
    check('POST /toggle-model 能再显示回来（幂等可逆）', () => {
      assert.equal(on.status, 200);
    });

    const stateAfterShow = await callRoute('/api/tabbit-connect/state');
    assert.equal(stateAfterShow.json.hiddenCount, hiddenAfterHide - 1, '显示回来后计数没恢复');
  })(),
);

// 跨源防护
cases.push(
  (async () => {
    const crossSite = await callRoute('/api/tabbit-connect/remove', {
      method: 'POST',
      headers: { 'sec-fetch-site': 'cross-site' },
      body: JSON.stringify({ id: 'acc_x' }),
    });
    check('跨源请求被拒绝（陌生网页不能删账号）', () => {
      assert.equal(crossSite.status, 403);
    });

    const wrongOrigin = await callRoute('/api/tabbit-connect/set-host', {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ host: 'evil.example' }),
    });
    check('Origin 与 Host 不一致时被拒绝', () => {
      assert.equal(wrongOrigin.status, 403);
    });

    const getMutation = await callRoute('/api/tabbit-connect/remove');
    check('有副作用的端点拒绝 GET（405）', () => {
      assert.equal(getMutation.status, 405);
    });

    const sameOriginMutation = await callRoute('/api/tabbit-connect/set-host', {
      method: 'POST',
      headers: { origin: 'http://127.0.0.1:3124' },
      body: JSON.stringify({ host: 'web.tabbit.ai' }),
    });
    check('同源 POST 正常放行', () => {
      assert.equal(sameOriginMutation.status, 200);
    });
  })(),
);

// 未知路径要 404，而不是把 SPA 首页吐出来
cases.push(
  (async () => {
    const { status } = await callRoute('/api/tabbit-connect/nope');
    check('未知子路径返回 404', () => {
      assert.equal(status, 404);
    });
  })(),
);

// /set-context：上下文注入开关
cases.push(
  (async () => {
    const off = await callRoute('/api/tabbit-connect/set-context', {
      method: 'POST',
      body: JSON.stringify({ items: { memory: false } }),
    });
    check('POST /set-context 能关掉记忆并返回新值', () => {
      assert.equal(off.status, 200);
      assert.equal(off.json.context.memory, false);
    });

    const stateNow = await callRoute('/api/tabbit-connect/state');
    check('/state 反映关掉之后的 context', () => {
      assert.equal(stateNow.json.context.memory, false);
      assert.equal(stateNow.json.context.history, true, '只该改 memory，其它项应保持默认');
    });

    const back = await callRoute('/api/tabbit-connect/set-context', {
      method: 'POST',
      body: JSON.stringify({ items: { memory: true } }),
    });
    check('POST /set-context 能再打开（可逆）', () => {
      assert.equal(back.json.context.memory, true);
    });
  })(),
);

// /set-host：接口域名切换（国际版 / 国内版 / 自定义）
cases.push(
  (async () => {
    const bad = await callRoute('/api/tabbit-connect/set-host', {
      method: 'POST',
      body: JSON.stringify({ host: '这不是域名' }),
    });
    check('POST /set-host 拒绝非法域名', () => {
      assert.equal(bad.status, 400);
    });

    const switched = await callRoute('/api/tabbit-connect/set-host', {
      method: 'POST',
      body: JSON.stringify({ host: 'https://web.tabbit.com/' }),
    });
    check('POST /set-host 接受带协议的国内版域名并归一化', () => {
      assert.equal(switched.status, 200);
      assert.equal(switched.json.apiHost, 'web.tabbit.com');
    });

    const stateNow = await callRoute('/api/tabbit-connect/state');
    check('/state 反映切换后的 apiHost', () => {
      assert.equal(stateNow.json.apiHost, 'web.tabbit.com');
      assert.ok(Array.isArray(stateNow.json.knownHosts) && stateNow.json.knownHosts.length >= 2);
    });

    await callRoute('/api/tabbit-connect/set-host', {
      method: 'POST',
      body: JSON.stringify({ host: 'web.tabbit.ai' }),
    });
    const restored = await callRoute('/api/tabbit-connect/state');
    check('切回国际版（可逆）', () => {
      assert.equal(restored.json.apiHost, 'web.tabbit.ai');
    });
  })(),
);

// /set-custom-prompt：自定义指令
cases.push(
  (async () => {
    const tooLong = await callRoute('/api/tabbit-connect/set-custom-prompt', {
      method: 'POST',
      body: JSON.stringify({ text: 'x'.repeat(4001) }),
    });
    check('POST /set-custom-prompt 拒绝超长内容（会挤占正文预算）', () => {
      assert.equal(tooLong.status, 400);
    });

    const saved = await callRoute('/api/tabbit-connect/set-custom-prompt', {
      method: 'POST',
      body: JSON.stringify({ text: '你是一个只讲结论的助手。' }),
    });
    check('POST /set-custom-prompt 保存成功', () => {
      assert.equal(saved.status, 200);
      assert.equal(saved.json.active, true);
    });

    const stateNow = await callRoute('/api/tabbit-connect/state');
    check('/state 反映自定义指令', () => {
      assert.equal(stateNow.json.customPrompt, '你是一个只讲结论的助手。');
    });

    const cleared = await callRoute('/api/tabbit-connect/set-custom-prompt', {
      method: 'POST',
      body: JSON.stringify({ text: '' }),
    });
    check('POST /set-custom-prompt 清空后 active=false（等于关闭）', () => {
      assert.equal(cleared.json.active, false);
      assert.equal(cleared.json.customPrompt, '');
    });
  })(),
);

// ---------------------------------------------------------------- 域名归一化

check('normalizeHost 去掉协议、路径、端口与大小写', () => {
  assert.equal(normalizeHost('https://web.tabbit.com/'), 'web.tabbit.com');
  assert.equal(normalizeHost('http://web.tabbit.ai:443/api'), 'web.tabbit.ai');
  assert.equal(normalizeHost('  WEB.Tabbit.AI  '), 'web.tabbit.ai');
});

check('normalizeHost 拒绝空值与非域名', () => {
  for (const input of ['', '   ', undefined, null, '不是域名', 'web', 'localhost', 'a b.com']) {
    assert.equal(normalizeHost(input), '', `对 ${JSON.stringify(input)} 应返回空串`);
  }
});

// ---------------------------------------------------------------- 上下文开关语义
//
// 这一组测的是「用户关掉某一项之后，到底还发不发」。
// 只测接口返回 true/false 是不够的 —— 真正要钉的是 flatten() 有没有照做。

const SAMPLE_MESSAGES = [
  { role: 'user', content: '记忆快照：用户喜欢喝茶', source: { kind: 'dsh-mnemon' } },
  { role: 'user', content: '【以前的提问】' },
  { role: 'assistant', content: '【以前的回答】' },
  { role: 'user', content: '【现在的问题】' },
];
const SAMPLE_SYSTEM = '# 人格\n你是一个务实的助手。\n\n# Available tools\npwsh, read';

check('默认全开 = 原有行为（记忆/历史/系统提示都在）', () => {
  const { prompt, memory, question } = flatten(SAMPLE_MESSAGES, SAMPLE_SYSTEM, CONTEXT_DEFAULTS);
  assert.match(memory, /用户喜欢喝茶/);
  assert.match(prompt, /【以前的回答】/);
  assert.match(prompt, /系统指令/);
  assert.equal(question, '【现在的问题】');
});

check('关掉记忆 → 快照完全不出现', () => {
  const { prompt, memory } = flatten(SAMPLE_MESSAGES, SAMPLE_SYSTEM, { ...CONTEXT_DEFAULTS, memory: false });
  assert.equal(memory, '');
  assert.doesNotMatch(prompt, /用户喜欢喝茶/);
});

check('关掉历史 → 只发当前这一问，不带以前的问答', () => {
  const { prompt, question } = flatten(SAMPLE_MESSAGES, SAMPLE_SYSTEM, { ...CONTEXT_DEFAULTS, history: false });
  assert.match(prompt, /【现在的问题】/);
  assert.doesNotMatch(prompt, /【以前的回答】/);
  assert.doesNotMatch(prompt, /【以前的提问】/);
  assert.equal(question, '【现在的问题】');
});

check('关掉系统提示词 → 人格段也不发', () => {
  const { prompt } = flatten(SAMPLE_MESSAGES, SAMPLE_SYSTEM, { ...CONTEXT_DEFAULTS, system: false });
  assert.doesNotMatch(prompt, /系统指令/);
  assert.doesNotMatch(prompt, /务实的助手/);
});

check('全部关掉 → 仍然把当前问题发出去（否则无从作答）', () => {
  const { prompt, memory } = flatten(SAMPLE_MESSAGES, SAMPLE_SYSTEM, {
    memory: false,
    system: false,
    history: false,
    files: false,
  });
  assert.match(prompt, /【现在的问题】/);
  assert.equal(memory, '');
});

check('normalizeContextOptions 只认布尔值，垃圾输入回退默认', () => {
  assert.deepEqual(normalizeContextOptions(undefined), { ...CONTEXT_DEFAULTS });
  assert.deepEqual(normalizeContextOptions({ memory: 'yes', history: false }), {
    ...CONTEXT_DEFAULTS,
    history: false,
  });
});

check('自定义指令被注入，且排在系统指令之前', () => {
  const { prompt } = flatten(SAMPLE_MESSAGES, SAMPLE_SYSTEM, CONTEXT_DEFAULTS, '你只讲结论，三句话以内。');
  assert.match(prompt, /\[自定义指令\]/);
  assert.match(prompt, /你只讲结论，三句话以内。/);
  assert.ok(
    prompt.indexOf('[自定义指令]') < prompt.indexOf('[系统指令]'),
    '自定义指令应排在系统指令前面',
  );
});

check('自定义指令在关掉 DSH 上下文后依然保留（这正是它的用途）', () => {
  const { prompt, memory } = flatten(
    SAMPLE_MESSAGES,
    SAMPLE_SYSTEM,
    { memory: false, system: false, history: false, files: false },
    '你是我的私人助理。',
  );
  assert.match(prompt, /你是我的私人助理。/);
  assert.match(prompt, /【现在的问题】/);
  assert.equal(memory, '');
  assert.doesNotMatch(prompt, /系统指令/);
});

check('自定义指令为空/空白时完全不注入', () => {
  for (const empty of ['', '   ', '\n\n', undefined, null]) {
    const { prompt } = flatten(SAMPLE_MESSAGES, SAMPLE_SYSTEM, CONTEXT_DEFAULTS, empty);
    assert.doesNotMatch(prompt, /\[自定义指令\]/, `对 ${JSON.stringify(empty)} 不应注入`);
  }
});

// 这些用例在上面已经被调用，这里逐个等它们结束（顺序执行，避免互相干扰 hiddenCount）
for (const pending of cases) {
  try {
    await pending;
  } catch (error) {
    check('端点用例未抛异常', () => {
      throw error;
    });
  }
}

const failed = results.filter((r) => !r.ok).length;

fs.rmSync(TMP_HOME, { recursive: true, force: true });

console.log(`\n结果: ${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
