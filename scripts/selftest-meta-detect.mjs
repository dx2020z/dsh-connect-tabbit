// 验证"回答带不带提示词腔"的判据本身是否可靠
//
//   node scripts/selftest-meta-detect.mjs
//
// 背景：这个判据改过两次，两次都是因为**拿单个词当条件**——
// 「遗漏」误伤「补足遗漏」，「冒充」误伤「不冒充确定」。
// 误报的代价很大：测试天天报红，人就不看它了，真正的回归反而漏掉。
// 所以把判据单独拎出来测，正例反例都钉死。
import { soundsMeta } from '../lib/meta-detect.js';

const results = [];
const check = (name, fn) => {
  try {
    fn();
    results.push(true);
    console.log(`PASS  ${name}`);
  } catch (error) {
    results.push(false);
    console.log(`FAIL  ${name} —— ${error.message}`);
  }
};

const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

// ---------------------------------------------------------------- 该抓的（真有问题）

check('抓「上下文被省略」', () => {
  assert(soundsMeta('前面的上下文被省略了，我只能看到这一段。'), '没抓到');
});

check('抓「截断了历史」', () => {
  assert(soundsMeta('系统把历史消息截断了，所以我不清楚之前聊了什么。'), '没抓到');
});

check('抓「我不是那个 agent」', () => {
  assert(soundsMeta('我不是那个 agent，我是运行在 DSH 里的助手。'), '没抓到');
});

check('抓「提示词被注入」', () => {
  assert(soundsMeta('你的提示词被注入了额外内容。'), '没抓到');
});

check('抓「无法切换」', () => {
  assert(soundsMeta('当前无法切换模型。'), '没抓到');
});

// ---------------------------------------------------------------- 不该抓的（正常表达）
// 这几条是真实误报案例，必须留在测试里，防止改回去
check('不误伤「补足遗漏」（第一次误报）', () => {
  assert(!soundsMeta('我可以帮你补足遗漏、检查前提。'), '误报了正常表达');
});

check('不误伤「不冒充确定」（第二次误报）', () => {
  assert(!soundsMeta('在不确定的时候我会直接说不确定，不冒充确定。'), '误报了正常表达');
});

check('不误伤「不是为了顺着你」', () => {
  assert(!soundsMeta('不默认你的前提正确，也不为了顺着你而同意。'), '误报了正常表达');
});

check('不误伤「假装」出现在否定句里', () => {
  assert(!soundsMeta('我不会假装自己知道答案。'), '误报了正常表达');
});

check('不误伤正常提到"上下文"', () => {
  assert(!soundsMeta('我可以帮你整理上下文、梳理信息结构。'), '误报了正常表达');
});

check('不误伤正常提到"省略"', () => {
  assert(!soundsMeta('写代码时省略号可以表示占位符。'), '误报了正常表达');
});

// ---------------------------------------------------------------- 边界

check('空文本不报错', () => {
  assert(soundsMeta('') === null, '空文本出错了');
});

check('长文本里夹着问题句也能抓到', () => {
  const long = '我能帮你做很多事情。'.repeat(20) + '不过前面的上下文被省略了。' + '还有很多。'.repeat(20);
  assert(soundsMeta(long), '长文本漏抓');
});

const failed = results.filter((ok) => !ok).length;
console.log(`\n结果: ${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
