/**
 * Tabbit 插件的设置页（浏览器半）。
 *
 * 为什么需要这个文件：Host 半只注册了 provider 和一组 `/api/tabbit-connect/*`
 * 端点，没有任何界面。对使用者来说那等于「装完就没有入口」——模型选择器里能选
 * Tabbit，但导入账号、切号、看额度全都无处可点。所以这里把设置页补上。
 *
 * 注册位置：`settings.section`（设置左侧导航的一项）+ `settings.section.icon`
 * （同一 id 的图标）。用这个 LIST 槽而不是 Plugins 页的 `plugins.bundle.config`，
 * 是因为后者是靠包名精确匹配的 keyed 槽，名字对不上就整块静默不渲染；
 * `settings.section` 的 id 由本插件自己拥有，且使用者会在「设置」里找它。
 *
 * 这个文件是懒工厂格式，不需要构建：DSH 的浏览器模块表提供 React。
 */

window.__ModuleLoader__.load({
  id: 'dsh-connect-tabbit',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useState } = React;

    const API = '/api/tabbit-connect';
    const SECTION_ID = 'dsh-connect-tabbit';
    const PKG_NAME = 'dsh-connect-tabbit';
    const LOCALE_NS = 'settings.tabbit';

    // ------------------------------------------------------------------ 文案

    const COPY = {
      zh: {
        'nav.panel': 'Tabbit',
        'page.title': 'Tabbit 渠道',
        'page.subtitle': '把 Tabbit 浏览器的内置模型接到 DSH 里。纯文本对话，不支持工具调用与图片输入。',

        'notice.proxy.title': '必须先能访问 Tabbit',
        'notice.proxy.body':
          '本插件要连 web.tabbit.ai，国内直连会被 CDN 拦（403）。使用前请确认代理可用，并在下方填对代理地址。',
        'notice.international.title': '默认针对 Tabbit 国际版',
        'notice.international.body':
          '插件默认连国际版。国内版是另一套域名，接口路径与未登录响应实测一致；可从国内版 profile 导入账号（会自动走 web.tabbit.com），也可以在下面「接口域名」手动切。注意：接口域名切换只影响没有来源域的账号（手动粘贴/自定义）；从 profile 导入的账号用自己的来源域。',

        'env.title': '环境检测',
        'env.installed': 'Tabbit 浏览器',
        'env.installed.yes': '已安装',
        'env.installed.no': '未检测到',
        'env.profiles': '配置文件',
        'env.signedIn': '已登录',
        'env.profilePick': '导入哪个配置文件',
        'env.profileAuto': '自动（第一个）',
        'env.suggestion': '下一步',

        'accounts.title': '账号',
        'accounts.empty': '还没有账号。点下面的「从 Tabbit 导入」把当前登录态读进来。',
        'accounts.active': '当前使用',
        'accounts.disabled': '已停用',
        'accounts.relogin': '登录态失效，需要重新导入',
        'accounts.verify': '验证全部账号',
        'accounts.verifying': '正在验证…',
        'accounts.verified.valid': '凭证有效',
        'accounts.verified.invalid': '凭证已失效',
        'accounts.verified.unknown': '凭证未验证',
        'accounts.verified.stale': '（结论已过期）',
        'accounts.verified.at': '验证于 {t}',
        'ok.verified': '已逐个验证 {n} 个账号',
        'ok.imported.valid': '导入成功，凭证有效',
        'ok.imported.invalid': '导入完成，但凭证已被服务端吊销',
        'accounts.cooling': '冷却中',
        'accounts.exhausted': '额度已耗尽',
        'accounts.switch': '切换到这个',
        'accounts.enable': '启用',
        'accounts.disable': '停用',
        'accounts.remove': '移除',
        'accounts.remove.confirm': '确定移除这个账号？',
        'accounts.quota': '额度',
        'accounts.quota.used': '已用',
        'accounts.quota.left': '剩余',
        'accounts.quota.load': '查询额度',
        'accounts.quota.loading': '查询中…',
        'accounts.window.closed': '浏览器里打开',
        'accounts.window.open': '窗口已开',
        'accounts.window.opening': '正在打开…',
        'accounts.window.close': '关闭窗口',
        'accounts.window.hint': '用这个账号的独立 profile 打开一个 Tabbit 窗口，可以进去看或删那个账号里的聊天记录。不会影响你电脑上正在用的那个。',
        'accounts.window.noProfile':
          '这个账号没有独立的浏览器 profile（它是从你本机主浏览器导入的）。要让它也能打开，请用「用新窗口登录另一个账号」重新登录一次这个账号。',
        'ok.windowOpened': '窗口已打开',
        'ok.windowClosed': '窗口已关闭',
        'ok.renamed': '备注已保存',
        'accounts.note.add': '加备注',
        'accounts.note.edit': '改备注',
        'accounts.note.hint': '给这个账号起一个你自己认得出的名字，比如「大号 - 会员」「小号 - 备用」',
        'accounts.note.placeholder': '比如：大号 / 小号 / 工作号',
        'accounts.member': '会员',
        'accounts.expires': '到期',
        'accounts.lastError': '上次错误',

        'actions.loginWindow': '用新窗口登录另一个账号',
        'actions.loginWindow.busy': '等待登录中…',
        'actions.loginWindow.hint':
          '会打开一个独立的 Tabbit 窗口（不影响你现在用的那个），在里面登录另一个账号即可。全程不需要「退出登录」，所以已有账号不会被作废。',
        'ok.loginWindow': '新账号已加入，凭证有效',
        'ok.loginWindow.invalid': '新账号已加入，但凭证被服务端拒绝',

        'actions.import': '从 Tabbit 导入',
        'actions.import.busy': '正在导入…',
        'actions.import.hint':
          '导入的是「当前」在 Tabbit 浏览器里登录的那个账号的一次快照。导入后这份登录态独立保存，之后切号在插件里完成，不必再去 Tabbit 切换。想加更多账号：点上面的「用新窗口登录另一个账号」。',
        'actions.manual': '手动粘贴 Cookie',
        'actions.manual.hide': '收起手动粘贴',
        'actions.manual.placeholder':
          '从浏览器开发者工具里复制完整的 Cookie 请求头，粘到这里（必须包含 token=…）',
        'actions.manual.submit': '用这个 Cookie 添加',
        'actions.refresh': '刷新模型目录',
        'actions.refresh.busy': '正在刷新…',

        'models.title': '模型目录',
        'models.count': '共 {n} 个模型',
        'models.empty': '还没拉到模型。点「刷新模型目录」即可拉取（公开端点，无需先导入账号）；导入账号用于看额度与切号。',
        'models.free': '不扣额度',
        'models.metered': '按量',
        'models.premium': '需会员',
        'models.sunset': '即将下线',
        'models.hint':
          '不勾的模型不会出现在 DSH 的模型选择器里，但仍然保留在这里，随时可以勾回来。',
        'models.visibleCount': '{shown} / {total} 个显示在选择器里',
        'models.hidePremium': '隐藏全部需会员的',
        'models.showAll': '全部显示',

        'host.title': '接口域名',
        'host.subtitle':
          '插件默认连国际版 web.tabbit.ai。国内版用的是另一套域名（web.tabbit.com），接口路径和未登录响应实测一致。从 cn profile 导入的账号会自动使用 web.tabbit.com。这里的切换只影响没有来源域的账号（手动粘贴/自定义），不会改掉 profile 账号的来源域。',
        'host.current': '当前',
        'host.verified': '已实测',
        'host.unverified': '未实测',
        'host.customLabel': '或者自己填',
        'host.placeholder': 'web.tabbit.ai',
        'host.apply': '应用',
        'host.saved': '已切换接口域名（账号会话已重建）',
        'host.bad': '这看起来不像一个域名',

        'custom.title': '自定义指令',
        'custom.subtitle':
          '留空 = 不注入。填了会作为「自定义指令」放在每次请求的最前面——即使你把上面的 DSH 上下文全关掉，这一段也照发。用途是在关掉记忆之后，仍然能给自己定一个人设或规矩。',
        'custom.placeholder': '例如：你是一个只讲结论的助手，回答不超过三句话。拿不准时直接说不确定，不要编。',
        'custom.save': '保存',
        'custom.clear': '清空',
        'custom.saved': '自定义指令已保存（下一次请求起生效）',
        'custom.cleared': '自定义指令已清空，不再注入',
        'custom.count': '{n} / 4000 字符',

        'ctx.title': '发什么内容给 Tabbit',
        'ctx.subtitle':
          '下面每一项都是 DSH 原本会自动塞进请求的一类内容。取消勾选后，之后调用 Tabbit 模型时不再把这一类发过去。',
        'ctx.memory': '记忆',
        'ctx.memory.hint': 'DSH 把你长期记忆的快照（USER.md / MEMORY.md）作为独立消息注入。关掉它，Tabbit 就完全看不到你的记忆。',
        'ctx.system': '系统提示词',
        'ctx.system.hint': '只发送保留下来的人格与风格部分；工具清单、看板纪律等本来就已经剔除了。',
        'ctx.history': '多轮对话历史',
        'ctx.history.hint': '关掉后每次只发当前这一问，Tabbit 不会知道前面聊过什么。',
        'ctx.files': '你 @ 的文件内容',
        'ctx.files.hint': 'DSH 传给模型的是文件句柄而不是内容，插件替你读出来再发过去。关掉后 Tabbit 读不到这些文件。',
        'ctx.alwaysDropped':
          '始终不会发送（Tabbit 用不上，只会占掉 19 KB 的正文预算）：技能目录、运行时上下文（工作目录 / 平台）、时间上下文。',
        'ctx.important':
          '注意：这里的开关只管「插件往外发什么」。你在 Tabbit 网页版里设的名字、人设、偏好存在那个账号里，每次请求它都会自己带上，插件关不掉。实测发送只剩「你好」时它仍能叫出你的名字。',
        'ctx.saved': '已保存 —— 下一次请求起生效',
        'ctx.allOn': '全部开启',
        'ctx.allOff': '全部关闭',

        'limits.title': '容量上限',
        'limits.body': '单次请求正文上限约 {bytes} 字节（约中文 {zh} 字）。超出会被截断。',

        'capability.title': '能力边界',
        'capability.body': '纯文本对话。不支持工具调用，不支持图片输入。',

        'privacy.title': '数据会发往哪里',
        'privacy.body':
          '你的对话、DSH 的记忆快照、以及你用 @ 引入的文件内容，都会发给 web.tabbit.ai。这三类的开关都在上面的「发什么内容给 Tabbit」里，可以按需关掉——关掉之后就不再外发，代价是 Tabbit 看不到那部分内容。',

        'state.loading': '加载中…',
        'state.error': '加载失败',
        'state.retry': '重试',
        'state.hint404':
          'HTTP 404 说明插件的后端路由没有注册上（插件没被完整加载）。请重启 DSH 进程本身，只刷新浏览器页面不够。',
        'ok.imported': '导入成功',
        'ok.switched': '已切换账号',
        'ok.refreshed': '模型目录已刷新',
        'mobile.hint': '',
      },
      en: {
        'nav.panel': 'Tabbit',
        'page.title': 'Tabbit provider',
        'page.subtitle':
          "Connect Tabbit Browser's built-in models to DSH. Text chat only — no tool calling, no image input.",

        'notice.proxy.title': 'Tabbit must be reachable first',
        'notice.proxy.body':
          'This plugin calls web.tabbit.ai, which a direct connection in mainland China cannot reach (CDN 403). Make sure a proxy is running and configured below.',
        'notice.international.title': 'International Tabbit by default',
        'notice.international.body':
          'The plugin targets international Tabbit by default. The domestic build is a different host; its endpoint path and unauthenticated response measure identically. Importing a cn-profile account uses web.tabbit.com automatically. The API-host switch below only affects accounts without a source domain (manual/ custom); accounts imported from a profile keep their own domain.',

        'env.title': 'Environment',
        'env.installed': 'Tabbit Browser',
        'env.installed.yes': 'installed',
        'env.installed.no': 'not found',
        'env.profiles': 'Profiles',
        'env.signedIn': 'signed in',
        'env.profilePick': 'Profile to import',
        'env.profileAuto': 'Auto (first)',
        'env.suggestion': 'Next step',

        'accounts.title': 'Accounts',
        'accounts.empty': 'No account yet. Use "Import from Tabbit" below to read the current sign-in.',
        'accounts.active': 'in use',
        'accounts.disabled': 'disabled',
        'accounts.relogin': 'sign-in expired — re-import needed',
        'accounts.verify': 'Verify all accounts',
        'accounts.verifying': 'Verifying…',
        'accounts.verified.valid': 'credential valid',
        'accounts.verified.invalid': 'credential revoked',
        'accounts.verified.unknown': 'not verified',
        'accounts.verified.stale': '(stale result)',
        'accounts.verified.at': 'checked {t}',
        'ok.verified': 'Verified {n} accounts',
        'ok.imported.valid': 'Imported — credential is valid',
        'ok.imported.invalid': 'Imported, but the credential has been revoked',
        'accounts.cooling': 'cooling down',
        'accounts.exhausted': 'quota exhausted',
        'accounts.switch': 'Use this one',
        'accounts.enable': 'Enable',
        'accounts.disable': 'Disable',
        'accounts.remove': 'Remove',
        'accounts.remove.confirm': 'Remove this account?',
        'accounts.quota': 'Quota',
        'accounts.quota.used': 'used',
        'accounts.quota.left': 'left',
        'accounts.quota.load': 'Load quota',
        'accounts.quota.loading': 'Loading…',
        'accounts.window.closed': 'Open in browser',
        'accounts.window.open': 'Window open',
        'accounts.window.opening': 'Opening…',
        'accounts.window.close': 'Close window',
        'accounts.window.hint':
          'Opens a Tabbit window using this account\'s own profile, so you can look at or delete that account\'s chat history. Your currently running Tabbit is untouched.',
        'accounts.window.noProfile':
          'This account has no separate browser profile — it was imported from your main browser. To make it openable, sign in to it again via "Sign in to another account in a new window".',
        'ok.windowOpened': 'Window opened',
        'ok.windowClosed': 'Window closed',
        'ok.renamed': 'Note saved',
        'accounts.note.add': 'Add note',
        'accounts.note.edit': 'Edit note',
        'accounts.note.hint': 'Give this account a name you will recognise, e.g. "main - member" or "alt - backup"',
        'accounts.note.placeholder': 'e.g. main / alt / work',
        'accounts.member': 'Membership',
        'accounts.expires': 'Expires',
        'accounts.lastError': 'Last error',

        'actions.loginWindow': 'Sign in to another account in a new window',
        'actions.loginWindow.busy': 'Waiting for sign-in…',
        'actions.loginWindow.hint':
          'Opens a separate Tabbit window (your current one is untouched). Sign in to another account there. No "sign out" is involved, so existing accounts are never invalidated.',
        'ok.loginWindow': 'Account added — credential is valid',
        'ok.loginWindow.invalid': 'Account added, but the credential was rejected',

        'actions.import': 'Import from Tabbit',
        'actions.import.busy': 'Importing…',
        'actions.import.hint':
          'Imports a snapshot of whichever account is signed in to Tabbit right now. After that the session is stored independently, so switching happens here — not in Tabbit. To add more accounts, use "Sign in to another account in a new window" above.',
        'actions.manual': 'Paste a cookie instead',
        'actions.manual.hide': 'Hide cookie form',
        'actions.manual.placeholder':
          'Paste the full Cookie request header from your browser dev tools (must contain token=…)',
        'actions.manual.submit': 'Add this cookie',
        'actions.refresh': 'Refresh model catalog',
        'actions.refresh.busy': 'Refreshing…',

        'models.title': 'Model catalog',
        'models.count': '{n} models',
        'models.empty': 'No models yet. Click "Refresh catalog" to fetch one (public endpoint, no account needed); importing an account adds quota views and switching.',
        'models.free': 'free',
        'models.metered': 'metered',
        'models.premium': 'membership',
        'models.sunset': 'retiring soon',
        'models.hint':
          'An unchecked model stays out of the DSH model picker but remains here, ready to be checked again.',
        'models.visibleCount': '{shown} / {total} shown in the picker',
        'models.hidePremium': 'Hide all membership-only',
        'models.showAll': 'Show all',

        'host.title': 'API host',
        'host.subtitle':
          'The plugin targets international Tabbit (web.tabbit.ai) by default. The domestic build uses a different host (web.tabbit.com); its endpoint path and unauthenticated response measure identically. Accounts imported from a cn profile use web.tabbit.com automatically. This switch only affects accounts without a source domain, not profile-imported accounts.',
        'host.current': 'Current',
        'host.verified': 'verified',
        'host.unverified': 'unverified',
        'host.customLabel': 'Or enter one',
        'host.placeholder': 'web.tabbit.ai',
        'host.apply': 'Apply',
        'host.saved': 'API host switched (account sessions rebuilt)',
        'host.bad': 'That does not look like a hostname',

        'custom.title': 'Custom instruction',
        'custom.subtitle':
          'Empty means nothing is injected. Anything here is sent first on every request — even with all the DSH context above switched off. Useful for keeping a persona or rule after you turn memory off.',
        'custom.placeholder':
          'e.g. You are a terse assistant. Answer in at most three sentences. When unsure, say so instead of guessing.',
        'custom.save': 'Save',
        'custom.clear': 'Clear',
        'custom.saved': 'Custom instruction saved (effective from the next request)',
        'custom.cleared': 'Custom instruction cleared — nothing injected',
        'custom.count': '{n} / 4000 characters',

        'ctx.title': 'What gets sent to Tabbit',
        'ctx.subtitle':
          'Each item below is something DSH would otherwise put into the request. Unchecked items stop being sent on the next call.',
        'ctx.memory': 'Memory',
        'ctx.memory.hint':
          'DSH injects a snapshot of your long-term memory (USER.md / MEMORY.md) as its own message. Turn this off and Tabbit sees no memory at all.',
        'ctx.system': 'System prompt',
        'ctx.system.hint':
          'Only the persona and style sections survive; tool lists and board rules are already stripped.',
        'ctx.history': 'Conversation history',
        'ctx.history.hint': 'When off, only the current question is sent — Tabbit knows nothing about earlier turns.',
        'ctx.files': 'Contents of files you @',
        'ctx.files.hint':
          'DSH hands the model a file handle, not the contents; the plugin reads it for you. Turn this off and Tabbit cannot see those files.',
        'ctx.alwaysDropped':
          'Never sent (useless to Tabbit and it would only eat the 19 KB body budget): skill catalog, runtime context (working directory / platform), time context.',
        'ctx.important':
          'Note: these switches only control what the plugin sends. The name, persona and preferences you set in Tabbit\'s web UI live in that account and are attached by Tabbit itself on every request — the plugin cannot turn them off. Measured: with only "hello" being sent, it still greeted the user by name.',
        'ctx.saved': 'Saved — effective from the next request',
        'ctx.allOn': 'All on',
        'ctx.allOff': 'All off',

        'limits.title': 'Capacity',
        'limits.body':
          'One request body is capped at about {bytes} bytes (roughly {zh} Chinese characters). Anything longer is truncated.',

        'capability.title': 'What it cannot do',
        'capability.body': 'Plain text only. No tool calling, no image input.',

        'privacy.title': 'Where your data goes',
        'privacy.body':
          'Your conversation, the DSH memory snapshot, and any @-file contents are sent to web.tabbit.ai. All three have switches in "What gets sent to Tabbit" above — turn one off and it stops being sent, at the cost of Tabbit not seeing that part.',

        'state.loading': 'Loading…',
        'state.error': 'Failed to load',
        'state.retry': 'Retry',
        'state.hint404':
          'HTTP 404 means the plugin backend routes never registered (the plugin did not load completely). Restart the DSH process itself — reloading the browser page is not enough.',
        'ok.imported': 'Imported',
        'ok.switched': 'Account switched',
        'ok.refreshed': 'Model catalog refreshed',
        'mobile.hint': '',
      },
    };

    const FALLBACK_LOCALE = 'zh';    let translate = (key, vars) => {
      const dict = COPY[FALLBACK_LOCALE];
      let text = dict[key] ?? key;
      if (vars) for (const [name, value] of Object.entries(vars)) text = text.split(`{${name}}`).join(String(value));
      return text;
    };
    const t = (key, vars) => translate(key, vars);

    /** 由用户逐项开关的上下文类别（与宿主半的 CONTEXT_DEFAULTS 对应）。 */
    const CONTEXT_KEYS = ['memory', 'system', 'history', 'files'];

    /**
     * 额度文案。
     *
     * 上游给的是**已用**百分比，不是剩余。只写「额度 92%」会被读成"还剩 92%"——
     * 意思正好反过来，所以两个都写出来，并且把"已用"放前面。
     */
    function quotaLine(quota) {
      if (!quota) return '';
      const used = quota.usagePercent;
      const hasUsed = typeof used === 'number' && Number.isFinite(used);
      const left = hasUsed ? Math.max(0, Math.round((100 - used) * 100) / 100) : null;
      const parts = [
        `${t('accounts.quota.used')} ${hasUsed ? `${used}%` : '—'}`,
        `${t('accounts.quota.left')} ${left === null ? '—' : `${left}%`}`,
      ];
      if (quota.memberLevel) parts.push(`${t('accounts.member')} ${quota.memberLevel}`);
      if (quota.membershipEnd) parts.push(`${t('accounts.expires')} ${quota.membershipEnd}`);
      return parts.join(' · ');
    }

    // ------------------------------------------------------------------ 主题

    const C = {
      text: 'var(--dsw-alias-label-primary, inherit)',
      sub: 'var(--dsw-alias-label-secondary, currentColor)',
      border: 'var(--dsw-alias-border-l1, rgba(127,127,127,.28))',
      borderStrong: 'var(--dsw-alias-border-l2, rgba(127,127,127,.45))',
      layer1: 'var(--dsw-alias-bg-layer-1, transparent)',
      layer2: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,.06))',
      brand: 'var(--dsw-alias-brand-primary, #4B6BFB)',
      error: 'var(--dsw-alias-state-error-primary, #d33)',
      warn: 'var(--dsw-alias-state-warn-primary, #b7791f)',
      ok: 'var(--dsw-alias-state-success-primary, #2f855a)',
      idle: 'var(--dsw-alias-state-idle-primary, rgba(127,127,127,.6))',
    };

    const S = {
      page: { padding: '4px 2px 32px', color: C.text, fontSize: 13, lineHeight: 1.6, maxWidth: 780 },
      h1: { fontSize: 16, fontWeight: 600, margin: '0 0 4px' },
      sub: { color: C.sub, margin: '0 0 18px' },
      card: {
        border: `1px solid ${C.border}`,
        borderRadius: 10,
        padding: '14px 16px',
        marginBottom: 12,
        background: C.layer1,
      },
      cardTitle: { fontSize: 13, fontWeight: 600, margin: '0 0 8px' },
      banner: {
        border: `1px solid ${C.borderStrong}`,
        borderRadius: 10,
        padding: '12px 14px',
        marginBottom: 12,
        background: C.layer2,
      },
      bannerTitle: { fontWeight: 600, margin: '0 0 4px' },
      bannerBody: { color: C.sub, margin: 0, fontSize: 12.5 },
      row: {
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '10px 0',
        borderTop: `1px solid ${C.border}`,
      },
      rowFirst: { display: 'flex', alignItems: 'center', gap: 10, padding: '2px 0 10px' },
      grow: { flex: '1 1 auto', minWidth: 0 },
      mono: { fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: 12 },
      // 全部用「透明底 + 描边」，主按钮只把描边和文字换成品牌色。
      // 不用填充色：主题里的 brand 在深色模式下可能接近白，配白字就成了白底白字
      // （第一版就是这么翻车的）。
      button: (variant) => ({
        font: 'inherit',
        fontSize: 12.5,
        lineHeight: 1.2,
        padding: '6px 12px',
        borderRadius: 7,
        cursor: 'pointer',
        border: `1px solid ${variant === 'primary' ? C.brand : C.borderStrong}`,
        background: 'transparent',
        color: variant === 'primary' ? C.brand : C.text,
        fontWeight: variant === 'primary' ? 600 : 400,
        whiteSpace: 'nowrap',
      }),
      buttonDisabled: { opacity: 0.5, cursor: 'default' },
      badge: (tone) => ({
        display: 'inline-block',
        padding: '1px 7px',
        borderRadius: 999,
        fontSize: 11,
        border: `1px solid ${tone === 'error' ? C.error : tone === 'warn' ? C.warn : tone === 'ok' ? C.ok : C.border}`,
        color: tone === 'error' ? C.error : tone === 'warn' ? C.warn : tone === 'ok' ? C.ok : C.sub,
        whiteSpace: 'nowrap',
      }),
      textarea: {
        font: 'inherit',
        fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
        fontSize: 12,
        width: '100%',
        boxSizing: 'border-box',
        minHeight: 78,
        padding: 8,
        borderRadius: 7,
        border: `1px solid ${C.borderStrong}`,
        background: C.layer2,
        color: C.text,
        resize: 'vertical',
      },
      error: { color: C.error, margin: '8px 0 0' },
      ok: { color: C.ok, margin: '8px 0 0' },
      hint: { color: C.sub, fontSize: 12 },
      pre: {
        margin: '6px 0 0',
        fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
        fontSize: 11.5,
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        color: C.sub,
      },
      table: { width: '100%', borderCollapse: 'collapse', fontSize: 12 },
      cell: { padding: '5px 8px 5px 0', borderTop: `1px solid ${C.border}`, verticalAlign: 'top' },
      cellRight: { padding: '5px 0', borderTop: `1px solid ${C.border}`, textAlign: 'right', whiteSpace: 'nowrap' },
    };

    // ------------------------------------------------------------------ 请求

    async function request(path, init) {
      const res = await fetch(`${API}${path}`, {
        credentials: 'same-origin',
        headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
        ...init,
      });
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      if (!res.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      return data ?? {};
    }

    const post = (path, body) => request(path, { method: 'POST', body: JSON.stringify(body ?? {}) });

    // ------------------------------------------------------------------ 小组件

    function Button({ children, onClick, disabled, variant }) {
      return h(
        'button',
        {
          type: 'button',
          onClick,
          disabled,
          style: { ...S.button(variant), ...(disabled ? S.buttonDisabled : null) },
        },
        children,
      );
    }

    function Badge({ tone, children }) {
      return h('span', { style: S.badge(tone) }, children);
    }

    function Banner({ title, body, tone }) {
      return h(
        'div',
        { style: { ...S.banner, ...(tone ? { borderColor: tone } : null) } },
        h('p', { style: { ...S.bannerTitle, ...(tone ? { color: tone } : null) } }, title),
        h('p', { style: S.bannerBody }, body),
      );
    }

    function Section({ title, children }) {
      return h('div', { style: S.card }, h('p', { style: S.cardTitle }, title), children);
    }

    // ------------------------------------------------------------------ 设置页

    function TabbitSettings() {
      const [state, setState] = useState(null);
      const [env, setEnv] = useState(null);
      const [quotaById, setQuotaById] = useState({});
      const [busy, setBusy] = useState('');
      const [error, setError] = useState(null);
      const [notice, setNotice] = useState(null);
      const [manualOpen, setManualOpen] = useState(false);
      const [cookieText, setCookieText] = useState('');
      const [hostInput, setHostInput] = useState('');
      const [customText, setCustomText] = useState('');
      // 多 profile（Tabbit 2.0）：导入时选哪个 profile；'' = 自动（第一个）
      const [selectedProfile, setSelectedProfile] = useState('');
      // 正在改名的是哪个账号（null = 没有在改）
      const [renaming, setRenaming] = useState(null);
      const [customTouched, setCustomTouched] = useState(false);
      const [loading, setLoading] = useState(true);

      const load = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
          const [nextState, nextEnv] = await Promise.all([
            request('/state').catch((e) => ({ __error: e.message })),
            request('/environment').catch(() => null),
          ]);
          if (nextState?.__error) throw new Error(nextState.__error);
          setState(nextState);
          setEnv(nextEnv);
        } catch (e) {
          setError(e.message);
        } finally {
          setLoading(false);
        }
      }, []);

      useEffect(() => {
        void load();
      }, [load]);

      const run = useCallback(
        async (name, fn, successMessage) => {
          setBusy(name);
          setError(null);
          setNotice(null);
          try {
            await fn();
            if (successMessage) setNotice(successMessage);
            await load();
            return true;
          } catch (e) {
            setError(e.message);
            return false;
          } finally {
            setBusy('');
          }
        },
        [load],
      );

      const loadQuota = useCallback(async (id) => {
        setBusy(`quota:${id}`);
        try {
          const data = await request('/quotas');
          const next = {};
          for (const item of data.quotas ?? []) next[item.id] = item;
          setQuotaById(next);
        } catch (e) {
          setError(e.message);
        } finally {
          setBusy('');
        }
      }, []);

      const accounts = state?.accounts ?? [];
      const models = state?.models ?? [];
      const shownCount = models.filter((m) => !m.hidden).length;
      const context = state?.context ?? {};
      const apiHost = state?.apiHost ?? '';
      const knownHosts = state?.knownHosts ?? [];
      const savedPrompt = state?.customPrompt ?? '';
      const limits = state?.limits ?? {};

      // 服务端值变化时同步输入框；用户正在编辑时不要覆盖他的草稿
      if (!customTouched && savedPrompt !== customText) setCustomText(savedPrompt);
      const signedIn = (env?.profiles ?? []).filter((p) => p?.signedIn);

      return h(
        'div',
        { style: S.page },
        h('h1', { style: S.h1 }, t('page.title')),
        h('p', { style: S.sub }, t('page.subtitle')),

        h(Banner, { title: t('notice.proxy.title'), body: t('notice.proxy.body'), tone: C.warn }),
        h(Banner, {
          title: t('notice.international.title'),
          body: t('notice.international.body'),
        }),

        loading && !state ? h('p', { style: S.hint }, t('state.loading')) : null,

        error
          ? h(
              'div',
              { style: S.card },
              h('p', { style: S.error }, `${t('state.error')}：${error}`),
              // 404 几乎只有一个原因：宿主半的 HTTP 路由没注册上。这条提示是写给
              // "装完看着一片空白"的人看的，不然只会以为是插件坏了。
              /404/.test(String(error))
                ? h('p', { style: S.hint }, t('state.hint404'))
                : null,
              h(Button, { onClick: () => void load() }, t('state.retry')),
            )
          : null,
        notice ? h('p', { style: S.ok }, notice) : null,

        // ---- 环境
        env
          ? h(
              Section,
              { title: t('env.title') },
              h(
                'div',
                { style: S.rowFirst },
                h('span', { style: S.grow }, t('env.installed')),
                h(Badge, { tone: env.installed ? 'ok' : 'warn' }, env.installed ? t('env.installed.yes') : t('env.installed.no')),
              ),
              (env.profiles ?? []).length
                ? h(
                    'div',
                    { style: S.row },
                    h('span', { style: S.grow }, t('env.profiles')),
                    h(
                      'span',
                      { style: { ...S.sub, fontSize: 12 } },
                      (env.profiles ?? [])
                        .map((p) => `${p.name}${p.signedIn ? ` · ${t('env.signedIn')}` : ''}`)
                        .join(' / '),
                    ),
                  )
                : null,
              // 多 profile（Tabbit 2.0）：导入时可选哪一个
              signedIn.length > 1
                ? h(
                    'div',
                    { style: S.row },
                    h('span', { style: S.grow }, t('env.profilePick')),
                    h(
                      'select',
                      {
                        value: selectedProfile,
                        onChange: (e) => setSelectedProfile(e.target.value),
                        style: { marginLeft: 8 },
                      },
                      h('option', { value: '' }, t('env.profileAuto')),
                      ...signedIn.map((p) =>
                        h(
                          'option',
                          { key: p.name, value: p.name },
                          `${p.name}${p.loginContact ? ` · ${p.loginContact}` : ''}`,
                        ),
                      ),
                    ),
                  )
                : null,
              env.suggestion
                ? h(
                    'div',
                    { style: S.row },
                    h('span', { style: { ...S.grow, color: C.sub } }, env.suggestion),
                  )
                : null,
            )
          : null,

        // ---- 账号
        h(
          Section,
          { title: `${t('accounts.title')}${accounts.length ? ` · ${accounts.length}` : ''}` },
          accounts.length === 0
            ? h('p', { style: S.hint }, t('accounts.empty'))
            : h(
                'div',
                null,
                accounts.map((acc, index) => {
                  const quota = quotaById[acc.id]?.quota ?? null;
                  const quotaError = quotaById[acc.id]?.error ?? null;
                  // 登录态失效要显眼：用户往往是"在 Tabbit 里退出了登录"，
                  // 而界面上只显示一句原始报错的话，他会以为插件坏了。
                  const needsRelogin = /LOGIN_INVALIDATED|登录态已失效|AUTH_REJECTED/.test(acc.lastError || '');
                  // 服务端验证结果（"这张票还活着吗"），与运行时 lastError 互补
                  const verification = acc.verification || { known: false };
                  const verifyBadge = !verification.known
                    ? h(Badge, null, t('accounts.verified.unknown'))
                    : verification.ok
                      ? h(Badge, { tone: 'ok' }, t('accounts.verified.valid'))
                      : h(Badge, { tone: 'error' }, t('accounts.verified.invalid'));
                  return h(
                    'div',
                    { key: acc.id, style: index === 0 ? S.rowFirst : S.row },
                    h(
                      'div',
                      { style: S.grow },
                      h(
                        'div',
                        { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                        h('span', { style: { fontWeight: acc.active ? 600 : 400 } }, acc.label || acc.id),
                        // 改名/备注：点一下就地编辑，回车保存、Esc 取消。
                        // 多账号时默认 label 是 userId 前缀，根本认不出是哪个号。
                        renaming === acc.id
                          ? h('input', {
                              type: 'text',
                              defaultValue: acc.note || '',
                              autoFocus: true,
                              maxLength: 40,
                              placeholder: t('accounts.note.placeholder'),
                              onKeyDown: (event) => {
                                if (event.key === 'Enter') {
                                  const value = event.target.value;
                                  setRenaming(null);
                                  void run(
                                    `rename:${acc.id}`,
                                    () => post('/rename', { id: acc.id, note: value }),
                                    t('ok.renamed'),
                                  );
                                } else if (event.key === 'Escape') {
                                  setRenaming(null);
                                }
                              },
                              onBlur: (event) => {
                                const value = event.target.value;
                                setRenaming(null);
                                if (value !== (acc.note || '')) {
                                  void run(
                                    `rename:${acc.id}`,
                                    () => post('/rename', { id: acc.id, note: value }),
                                    t('ok.renamed'),
                                  );
                                }
                              },
                              style: {
                                font: 'inherit',
                                fontSize: 12,
                                padding: '2px 6px',
                                borderRadius: 5,
                                border: `1px solid ${C.borderStrong}`,
                                background: C.layer2,
                                color: C.text,
                                width: 140,
                              },
                            })
                          : h(
                              'button',
                              {
                                type: 'button',
                                title: t('accounts.note.hint'),
                                onClick: () => setRenaming(acc.id),
                                style: {
                                  font: 'inherit',
                                  fontSize: 11,
                                  padding: '1px 6px',
                                  borderRadius: 5,
                                  border: `1px dashed ${C.border}`,
                                  background: 'transparent',
                                  color: C.sub,
                                  cursor: 'pointer',
                                },
                              },
                              acc.note ? t('accounts.note.edit') : t('accounts.note.add'),
                            ),
                        acc.active ? h(Badge, { tone: 'ok' }, t('accounts.active')) : null,
                        !acc.enabled ? h(Badge, null, t('accounts.disabled')) : null,
                        needsRelogin ? h(Badge, { tone: 'error' }, t('accounts.relogin')) : null,
                        acc.coolingDown ? h(Badge, { tone: 'warn' }, t('accounts.cooling')) : null,
                        acc.exhausted ? h(Badge, { tone: 'error' }, t('accounts.exhausted')) : null,
                        verifyBadge,
                      ),
                      // 验证结论有时效：过期的"有效"会误导人，所以把时间也写出来
                      verification.known
                        ? h(
                            'div',
                            { style: { ...S.hint, marginTop: 2 } },
                            t('accounts.verified.at', {
                              t: String(verification.at || '').slice(0, 16).replace('T', ' '),
                            }),
                            verification.stale ? ` ${t('accounts.verified.stale')}` : '',
                          )
                        : null,
                      quota
                        ? h('div', { style: { ...S.hint, marginTop: 2 } }, quotaLine(quota))
                        : null,
                      quotaError ? h('pre', { style: S.pre }, quotaError) : null,
                      acc.lastError && !quotaError ? h('pre', { style: S.pre }, `${t('accounts.lastError')}：${acc.lastError}`) : null,
                    ),
                    h(
                      'div',
                      { style: { display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' } },
                      !acc.active && acc.enabled
                        ? h(
                            Button,
                            {
                              disabled: Boolean(busy),
                              onClick: () =>
                                void run(`switch:${acc.id}`, () => post('/switch', { id: acc.id }), t('ok.switched')),
                            },
                            t('accounts.switch'),
                          )
                        : null,
                      // 用这个账号的隔离 profile 开一个可见窗口。
                      // 没有 profile 的账号按钮置灰，标题说明原因。
                      h(
                        Button,
                        {
                          disabled: Boolean(busy) || !acc.hasProfile,
                          title: acc.hasProfile ? t('accounts.window.hint') : t('accounts.window.noProfile'),
                          onClick: async () => {
                            setBusy(`window:${acc.id}`);
                            setError(null);
                            setNotice(null);
                            try {
                              await post('/open-window', { id: acc.id });
                              setNotice(t('ok.windowOpened'));
                              await load();
                            } catch (e) {
                              setError(e.message);
                            } finally {
                              setBusy('');
                            }
                          },
                        },
                        busy === `window:${acc.id}`
                          ? t('accounts.window.opening')
                          : acc.windowOpen
                            ? t('accounts.window.open')
                            : t('accounts.window.closed'),
                      ),
                      acc.windowOpen
                        ? h(
                            Button,
                            {
                              disabled: Boolean(busy),
                              onClick: async () => {
                                setBusy(`closeWindow:${acc.id}`);
                                setError(null);
                                setNotice(null);
                                try {
                                  await post('/close-window', { id: acc.id });
                                  setNotice(t('ok.windowClosed'));
                                  await load();
                                } catch (e) {
                                  setError(e.message);
                                } finally {
                                  setBusy('');
                                }
                              },
                            },
                            t('accounts.window.close'),
                          )
                        : null,
                      h(
                        Button,
                        {
                          disabled: Boolean(busy),
                          onClick: () =>
                            void run(`quota:${acc.id}`, () => loadQuota(acc.id)),
                        },
                        busy === `quota:${acc.id}` ? t('accounts.quota.loading') : t('accounts.quota.load'),
                      ),
                      h(
                        Button,
                        {
                          disabled: Boolean(busy),
                          onClick: () => void run(`toggle:${acc.id}`, () => post('/toggle', { id: acc.id, enabled: !acc.enabled })),
                        },
                        acc.enabled ? t('accounts.disable') : t('accounts.enable'),
                      ),
                      h(
                        Button,
                        {
                          disabled: Boolean(busy),
                          onClick: () => {
                            if (!window.confirm(t('accounts.remove.confirm'))) return;
                            void run(`remove:${acc.id}`, () => post('/remove', { id: acc.id }));
                          },
                        },
                        t('accounts.remove'),
                      ),
                    ),
                  );
                }),
              ),
            h(
              'div',
              { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 14, alignItems: 'center' } },
              h(
                Button,
                {
                  variant: 'primary',
                  disabled: Boolean(busy),
                  onClick: async () => {
                    // 导入后立刻把服务端判定结果告诉用户。
                    // 只说"导入成功"是不够的——票可能已经被吊销了。
                    setBusy('import');
                    setError(null);
                    setNotice(null);
                    try {
                      const data = await post('/import', selectedProfile ? { profile: selectedProfile } : {});
                      const probe = data?.probe;
                      setNotice(
                        probe?.ok
                          ? t('ok.imported.valid')
                          : `${t('ok.imported.invalid')}：${probe?.message || ''}`,
                      );
                      await load();
                    } catch (e) {
                      setError(e.message);
                    } finally {
                      setBusy('');
                    }
                  },
                },
                busy === 'import' ? t('actions.import.busy') : t('actions.import'),
              ),
              h(
                Button,
                { disabled: Boolean(busy), onClick: () => setManualOpen((v) => !v) },
                manualOpen ? t('actions.manual.hide') : t('actions.manual'),
              ),
              h(
                Button,
                {
                  variant: 'primary',
                  disabled: Boolean(busy),
                  onClick: async () => {
                    // 会开一个独立窗口，可能要等几分钟用户登录。
                    // 期间保持 busy 状态，避免重复点击开出多个实例。
                    setBusy('loginWindow');
                    setError(null);
                    setNotice(null);
                    try {
                      const data = await post('/login-window', { host: apiHost });
                      const probe = data?.probe;
                      setNotice(
                        probe?.ok
                          ? t('ok.loginWindow')
                          : `${t('ok.loginWindow.invalid')}：${probe?.message || ''}`,
                      );
                      await load();
                    } catch (e) {
                      setError(e.message);
                    } finally {
                      setBusy('');
                    }
                  },
                },
                busy === 'loginWindow' ? t('actions.loginWindow.busy') : t('actions.loginWindow'),
              ),
              h(
                Button,
                {
                  disabled: Boolean(busy) || accounts.length === 0,
                  onClick: async () => {
                    setBusy('verify');
                    setError(null);
                    setNotice(null);
                    try {
                      const data = await post('/verify-accounts');
                      const list = data?.results ?? [];
                      const bad = list.filter((r) => !r.ok);
                      setNotice(
                        bad.length === 0
                          ? t('ok.verified', { n: list.length })
                          : `${t('ok.verified', { n: list.length })}；${bad.length} 个不可用：${bad
                              .map((r) => `${r.label}（${r.message}）`)
                              .join('；')}`,
                      );
                      await load();
                    } catch (e) {
                      setError(e.message);
                    } finally {
                      setBusy('');
                    }
                  },
                },
                busy === 'verify' ? t('accounts.verifying') : t('accounts.verify'),
              ),
              h(
                Button,
                {
                  disabled: Boolean(busy),
                  onClick: () => void run('refresh', () => post('/refresh-models'), t('ok.refreshed')),
                },
                busy === 'refresh' ? t('actions.refresh.busy') : t('actions.refresh'),
              ),
            ),
            // 说明「导入」到底导入的是什么——不写清楚的话，很容易误以为
            // 账号池是"跟着浏览器当前登录账号走"的。
            h(
              'p',
              { style: { ...S.hint, margin: '10px 0 0' } },
              t('actions.import.hint'),
            ),
            manualOpen
              ? h(
                  'div',
                  { style: { marginTop: 12 } },
                  h('textarea', {
                    style: S.textarea,
                    value: cookieText,
                    placeholder: t('actions.manual.placeholder'),
                    onChange: (event) => setCookieText(event.target.value),
                  }),
                  h(
                    'div',
                    { style: { marginTop: 8 } },
                    h(
                      Button,
                      {
                        disabled: Boolean(busy) || cookieText.trim() === '',
                        onClick: async () => {
                          const okDone = await run(
                            'manual',
                            () => post('/import-cookie', { cookie: cookieText }),
                            t('ok.imported'),
                          );
                          if (okDone) {
                            setCookieText('');
                            setManualOpen(false);
                          }
                        },
                      },
                      t('actions.manual.submit'),
                    ),
                  ),
                )
              : null,
        ),

        // ---- 模型（带显示开关）
        h(
          Section,
          { title: `${t('models.title')}${models.length ? ` · ${t('models.count', { n: models.length })}` : ''}` },
          models.length === 0
            ? h('p', { style: S.hint }, t('models.empty'))
            : h(
                'div',
                null,
                h(
                  'p',
                  { style: { ...S.hint, margin: '0 0 10px' } },
                  t('models.visibleCount', { shown: shownCount, total: models.length }),
                  ' ',
                  t('models.hint'),
                ),
                h(
                  'div',
                  { style: { display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' } },
                  h(
                    Button,
                    {
                      disabled: Boolean(busy),
                      onClick: () => void run('hidePremium', () => post('/set-models', { visible: false, access: 'premium_only' })),
                    },
                    t('models.hidePremium'),
                  ),
                  h(
                    Button,
                    {
                      disabled: Boolean(busy),
                      onClick: () => void run('showAll', () => post('/set-models', { visible: true })),
                    },
                    t('models.showAll'),
                  ),
                ),
                h(
                  'table',
                  { style: S.table },
                  h(
                    'tbody',
                    null,
                    models.map((m) => {
                      const checkboxId = `tabbit-model-${m.id}`;
                      return h(
                        'tr',
                        { key: m.id },
                        h(
                          'td',
                          { style: { ...S.cell, width: 26, paddingRight: 0 } },
                          h('input', {
                            id: checkboxId,
                            type: 'checkbox',
                            checked: !m.hidden,
                            disabled: Boolean(busy),
                            style: { cursor: 'pointer', accentColor: C.brand, margin: 0 },
                            onChange: (event) =>
                              void run(`model:${m.id}`, () =>
                                post('/toggle-model', { id: m.id, visible: event.target.checked }),
                              ),
                          }),
                        ),
                        h(
                          'td',
                          { style: S.cell },
                          h(
                            'label',
                            {
                              htmlFor: checkboxId,
                              style: {
                                cursor: 'pointer',
                                opacity: m.hidden ? 0.5 : 1,
                                fontWeight: m.access === 'free_unlimited' ? 600 : 400,
                              },
                            },
                            m.name || m.id,
                          ),
                        ),
                        h(
                          'td',
                          { style: S.cellRight },
                          m.access === 'free_unlimited'
                            ? h(Badge, { tone: 'ok' }, t('models.free'))
                            : m.access === 'premium_only'
                              ? h(Badge, { tone: 'warn' }, t('models.premium'))
                              : h(Badge, null, t('models.metered')),
                          m.sunsetSoon
                            ? h('span', { style: { marginLeft: 6 } }, h(Badge, { tone: 'error' }, t('models.sunset')))
                            : null,
                        ),
                      );
                    }),
                  ),
                ),
              ),
        ),

        // ---- 接口域名
        h(
          Section,
          { title: t('host.title') },
          h('p', { style: { ...S.hint, margin: '0 0 12px' } }, t('host.subtitle')),
          h(
            'div',
            { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 } },
            knownHosts.map((item) =>
              h(
                Button,
                {
                  key: item.host,
                  variant: item.host === apiHost ? 'primary' : undefined,
                  disabled: Boolean(busy),
                  onClick: () =>
                    void run('host', () => post('/set-host', { host: item.host }), t('host.saved')),
                },
                `${item.label} · ${item.host}${item.verified ? '' : ` (${t('host.unverified')})`}`,
              ),
            ),
          ),
          h(
            'p',
            { style: { ...S.hint, margin: '0 0 10px' } },
            `${t('host.current')}：`,
            h('code', { style: { ...S.mono, color: C.text } }, apiHost || '—'),
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
            h('input', {
              type: 'text',
              value: hostInput,
              placeholder: t('host.placeholder'),
              onChange: (event) => setHostInput(event.target.value),
              style: {
                font: 'inherit',
                fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
                fontSize: 12,
                padding: '6px 9px',
                borderRadius: 7,
                border: `1px solid ${C.borderStrong}`,
                background: C.layer2,
                color: C.text,
                flex: '1 1 200px',
                minWidth: 140,
              },
            }),
            h(
              Button,
              {
                disabled: Boolean(busy) || hostInput.trim() === '',
                onClick: async () => {
                  const done = await run(
                    'hostCustom',
                    () => post('/set-host', { host: hostInput }),
                    t('host.saved'),
                  );
                  if (done) setHostInput('');
                },
              },
              t('host.apply'),
            ),
          ),
        ),

        // ---- 上下文注入开关（决定之后每次请求发什么过去）
        h(
          Section,
          { title: t('ctx.title') },
          h('p', { style: { ...S.hint, margin: '0 0 12px' } }, t('ctx.subtitle')),
          CONTEXT_KEYS.map((key, index) => {
            const checkboxId = `tabbit-ctx-${key}`;
            const checked = context[key] !== false;
            return h(
              'div',
              {
                key,
                style: {
                  padding: '9px 0',
                  borderTop: index === 0 ? 'none' : `1px solid ${C.border}`,
                },
              },
              h(
                'label',
                { htmlFor: checkboxId, style: { display: 'flex', gap: 9, alignItems: 'flex-start', cursor: 'pointer' } },
                h('input', {
                  id: checkboxId,
                  type: 'checkbox',
                  checked,
                  disabled: Boolean(busy),
                  style: { marginTop: 3, cursor: 'pointer', accentColor: C.brand },
                  onChange: (event) =>
                    void run(
                      `ctx:${key}`,
                      () => post('/set-context', { items: { [key]: event.target.checked } }),
                      t('ctx.saved'),
                    ),
                }),
                h(
                  'span',
                  { style: S.grow },
                  h('span', { style: { fontWeight: 500 } }, t(`ctx.${key}`)),
                  h('div', { style: { ...S.hint, marginTop: 2 } }, t(`ctx.${key}.hint`)),
                ),
              ),
            );
          }),
          h(
            'div',
            { style: { display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' } },
            h(
              Button,
              {
                disabled: Boolean(busy),
                onClick: () =>
                  void run(
                    'ctxAllOn',
                    () => post('/set-context', { items: { memory: true, system: true, history: true, files: true } }),
                    t('ctx.saved'),
                  ),
              },
              t('ctx.allOn'),
            ),
            h(
              Button,
              {
                disabled: Boolean(busy),
                onClick: () =>
                  void run(
                    'ctxAllOff',
                    () => post('/set-context', { items: { memory: false, system: false, history: false, files: false } }),
                    t('ctx.saved'),
                  ),
              },
              t('ctx.allOff'),
            ),
          ),
          h(
            'p',
            {
              style: {
                ...S.hint,
                marginTop: 12,
                paddingTop: 9,
                borderTop: `1px solid ${C.border}`,
              },
            },
            t('ctx.alwaysDropped'),
          ),
          // 这一条容易被误解，放在开关正下方而不是折叠区：
          // 用户以为关了四个开关就"什么都不带了"，实际 Tabbit 账号自己的记忆还在生效。
          h(
            'p',
            {
              style: {
                ...S.hint,
                marginTop: 10,
                paddingTop: 9,
                borderTop: `1px solid ${C.border}`,
                color: C.warn,
              },
            },
            t('ctx.important'),
          ),
        ),

        // ---- 自定义指令（关掉 DSH 上下文之后，仍然能定人设/规矩）
        h(
          Section,
          { title: t('custom.title') },
          h('p', { style: { ...S.hint, margin: '0 0 10px' } }, t('custom.subtitle')),
          h('textarea', {
            style: { ...S.textarea, minHeight: 96 },
            value: customText,
            placeholder: t('custom.placeholder'),
            maxLength: 4000,
            onChange: (event) => {
              setCustomTouched(true);
              setCustomText(event.target.value);
            },
          }),
          h(
            'div',
            { style: { display: 'flex', gap: 8, marginTop: 8, alignItems: 'center', flexWrap: 'wrap' } },
            h(
              Button,
              {
                variant: 'primary',
                disabled: Boolean(busy),
                onClick: async () => {
                  const done = await run(
                    'custom',
                    () => post('/set-custom-prompt', { text: customText }),
                    t('custom.saved'),
                  );
                  if (done) setCustomTouched(false);
                },
              },
              t('custom.save'),
            ),
            h(
              Button,
              {
                disabled: Boolean(busy) || customText === '',
                onClick: async () => {
                  const done = await run(
                    'customClear',
                    () => post('/set-custom-prompt', { text: '' }),
                    t('custom.cleared'),
                  );
                  if (done) {
                    setCustomTouched(false);
                    setCustomText('');
                  }
                },
              },
              t('custom.clear'),
            ),
            h('span', { style: S.hint }, t('custom.count', { n: customText.length })),
          ),
        ),

        // ---- 说明
        h(
          Section,
          { title: t('capability.title') },
          h('p', { style: { margin: 0 } }, t('capability.body')),
          limits.maxContentBytes
            ? h('p', { style: { ...S.hint, marginTop: 6 } },
                t('limits.body', { bytes: limits.maxContentBytes, zh: limits.approxChineseChars ?? '—' }))
            : null,
        ),
        h(Section, { title: t('privacy.title') }, h('p', { style: { margin: 0, ...S.hint } }, t('privacy.body'))),
      );
    }

    // ------------------------------------------------------------------ 图标

    function TabbitIcon(iconProps) {
      const size = typeof iconProps?.size === 'number' ? iconProps.size : 16;
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          'aria-hidden': true,
          style: { display: 'block' },
        },
        h('path', {
          d: 'M4 7.5h16M4 12h10M4 16.5h13',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
        }),
        h('circle', { cx: 18.5, cy: 16.5, r: 2.2, fill: 'currentColor' }),
      );
    }

    // ------------------------------------------------------------------ 挂载

    return {
      // 只把 `slots` 写进 inject 列表（设置页挂载点，缺了本来就没有设置页）。
      // `locale` 不做硬依赖：Cordis 的 inject 列表里每一项都必须存在，缺一个整个
      // apply 都不会执行 —— 旧版 DSH 没有 locale 服务时设置页会整个消失。
      // 做法：先看 `ctx.get('locale')` 是否已就绪；没有再嵌套 `ctx.inject(['locale'])`
      // 等它出现（软依赖，服务缺席只是不注册文案，设置页照样渲染中文兜底）。
      inject: ['slots'],
      apply(ctx) {
        const warn = (message) => {
          try {
            ctx.logger?.warn?.(`tabbit: ${message}`);
          } catch {
            /* 日志不可用就算了 */
          }
        };

        const bindLocale = (scoped, locale) => {
          try {
            if (!locale) return;
            scoped.effect(
              () => locale.register(LOCALE_NS, { zh: COPY.zh, en: COPY.en }),
              'dsh-connect-tabbit: settings copy',
            );
            const bound = locale.bind(LOCALE_NS);
            translate = (key, vars) => {
              let text = bound(key);
              if (text === undefined || text === key) text = COPY[FALLBACK_LOCALE][key] ?? key;
              if (vars) {
                for (const [name, value] of Object.entries(vars)) text = text.split(`{${name}}`).join(String(value));
              }
              return text;
            };
          } catch (error) {
            warn(`文案注册失败，退回内置中文 —— ${error.message}`);
          }
        };

        // 文案：优先走 Client locale 服务，拿不到就退回内置中文（并与 locale 晚到兼容）
        try {
          const ready = typeof ctx.get === 'function' ? ctx.get('locale') : undefined;
          if (ready) {
            bindLocale(ctx, ready);
          } else if (typeof ctx.inject === 'function') {
            ctx.inject(['locale'], (scoped) => bindLocale(scoped, scoped.locale));
          }
        } catch (error) {
          warn(`文案服务不可用，退回内置中文 —— ${error.message}`);
        }

        // 设置页：注册失败要能看见，而不是安静地什么都不出现
        //
        // order 16 = 紧跟内置的「插件」(15) 之后。原来放在 55，会被排在
        // workbuddy(35)、market(40) 后面，导航一长就得往下滚才看得见。
        try {
          ctx.effect(() =>
            ctx.slots.inject('settings.section', () =>
              ctx.slots.register(
                {
                  name: 'settings.section',
                  id: SECTION_ID,
                  order: 16,
                  label: () => {
                    // 这个 thunk 在 shell 渲染导航时被调用；它一旦抛异常，
                    // 整行可能被跳过，看起来就像"没做设置页"。所以自己兜住。
                    try {
                      return translate('nav.panel');
                    } catch {
                      return 'Tabbit';
                    }
                  },
                  locale: LOCALE_NS,
                },
                TabbitSettings,
              ),
            ),
          );
        } catch (error) {
          warn(`设置页注册失败（设置里不会出现 Tabbit 一项）—— ${error.message}`);
        }

        // 同一页面再挂一份到「插件」页里本插件自己的卡片上。
        // 使用者第一反应是去"插件"里找，而那个位置是 keyed 槽（按包名精确匹配），
        // 匹配不上就静默不渲染——所以这里只当作"多一个入口"，失败不影响设置页。
        try {
          ctx.effect(() =>
            ctx.slots.inject('plugins.bundle.config', () =>
              ctx.slots.register({ name: 'plugins.bundle.config', key: PKG_NAME }, TabbitSettings),
            ),
          );
        } catch (error) {
          warn(`插件页上的设置面板注册失败（设置页仍然可用）—— ${error.message}`);
        }

        // 导航图标：与上面的 id 相同，缺了只是退回默认字形，不影响功能
        try {
          ctx.effect(() =>
            ctx.slots.inject('settings.section.icon', () =>
              ctx.slots.register({ name: 'settings.section.icon', id: SECTION_ID, locale: LOCALE_NS }, TabbitIcon),
            ),
          );
        } catch (error) {
          warn(`设置页图标注册失败，使用默认字形 —— ${error.message}`);
        }
      },
    };
  },
});
