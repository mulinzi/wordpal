// v0.21 流式改造测试：extractPartialFields（部分 JSON 字段提取）+ llmChat（SSE 解析）
import fs from 'fs';

const src = fs.readFileSync('lib/translator.js', 'utf8');
const grab = re => {
  const m = src.match(re);
  if (!m) { console.log('EXTRACT FAIL', re); process.exit(1); }
  return m[0];
};
const code = [
  grab(/async function fetchWithTimeout[\s\S]*?\n\}/),
  grab(/async function throwHttpError[\s\S]*?\n\}/),
  grab(/async function llmChat[\s\S]*?\n\}/),
  grab(/function extractPartialFields[\s\S]*?\n\}/),
  'return { llmChat, extractPartialFields };',
].join('\n');
const { llmChat, extractPartialFields } = new Function(code)();

let pass = 0, total = 0;
const check = (name, got, want) => {
  total++;
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) pass++; else console.log('FAIL', name, '→', JSON.stringify(got), 'want', JSON.stringify(want));
};

// ---------- 1. extractPartialFields ----------
const full = '{"lemma":"greet","phonetic":"/gri:t/","senses":[{"pos":"v","meaning":"问候"},{"pos":"n","meaning":"招呼"}],"contextMeaning":"向某人致意","tip":"greet sb by name"}';
const cutAt = n => full.slice(0, n);
check('只有lemma', extractPartialFields(cutAt(18)), { lemma: 'greet' });
check('音标未闭合不算', extractPartialFields(cutAt(25)), { lemma: 'greet' });
check('音标闭合', extractPartialFields(cutAt(40)), { lemma: 'greet', phonetic: '/gri:t/' });
check('第一个sense闭合', extractPartialFields(cutAt(75)).senses, [{ pos: 'v', meaning: '问候' }]);
check('完整卡片senses数', extractPartialFields(full).senses.length, 2);
check('完整卡片tip', extractPartialFields(full).tip, 'greet sb by name');
check('contextMeaning', extractPartialFields(full).contextMeaning, '向某人致意');
// alternatives 泄漏防护：tip 的字符串绝不能混进 alternatives
const rev = '{"target":"快速接入","senses":[{"pos":"phr","meaning":"快速接入"}],"alternatives":["quick onboarding","fast setup"],"tip":"正式场合用前者"}';
check('alternatives不泄漏tip', extractPartialFields(rev).alternatives, ['quick onboarding', 'fast setup']);
check('反向卡target', extractPartialFields(rev).target, '快速接入');
// 转义引号
check('转义引号', extractPartialFields('{"translation":"say \\"hi\\" to"}').translation, 'say "hi" to');
// 数组里半截对象不算
check('半截对象不算', extractPartialFields('{"senses":[{"pos":"v","mean').senses, undefined);
// points（句子精讲）
const sent = '{"translation":"这个函数按名字问候用户。","points":[{"text":"greet someone by name","note":"按名字问候"}]}';
check('points提取', extractPartialFields(sent).points, [{ text: 'greet someone by name', note: '按名字问候' }]);
// secondMeaning（第二语言对照）
check('secondMeaning', extractPartialFields('{"secondMeaning":"挨拶する","secondReading":"あいさつする"}'), { secondMeaning: '挨拶する', secondReading: 'あいさつする' });

// ---------- 2. llmChat 流式 ----------
const enc = new TextEncoder();
const sse = chunks => new Response(
  new ReadableStream({ start(c) { chunks.forEach(ch => c.enqueue(enc.encode(ch))); c.close(); } }),
  { status: 200 });
const card = '{"lemma":"greet","senses":[{"pos":"v","meaning":"问候"}]}';
const frame = content => `data: {"choices":[{"delta":{"content":${JSON.stringify(content)}}}]}\n\n`;

// 故意：一帧切成两半传输、插入心跳注释行、结尾 [DONE]
globalThis.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  if (body.stream !== true) throw new Error('stream 标志没带上');
  const half = Math.ceil(card.length / 2);
  const f1 = frame(card.slice(0, half));
  const f2 = frame(card.slice(half));
  return sse([
    f1.slice(0, 20),                 // 半帧
    f1.slice(20) + ': keep-alive\n\n' + f2.slice(0, 10),
    f2.slice(10) + 'data: [DONE]\n\n',
  ]);
};
const deltas = [];
const cfg = { apiBase: 'https://mock/v1/chat/completions', apiKey: 'k', model: 'm' };
const out = await llmChat(cfg, 's', 'u', acc => deltas.push(acc));
check('流式最终全文', out, card);
check('增量递增且首帧即达',
  [deltas.length > 0, deltas[0].length < out.length, deltas[deltas.length - 1] === out],
  [true, true, true]);

// 非流式路径：不带 stream 标志，整读
globalThis.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  if ('stream' in body) throw new Error('非流式不应带 stream');
  return new Response(JSON.stringify({ choices: [{ message: { content: card } }] }), { status: 200 });
};
check('非流式整读', await llmChat(cfg, 's', 'u'), card);

// 错误路径：400 + 服务方 body → 自解释报错
globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: 'Model Not Exist' } }), { status: 400 });
let errMsg = '';
try { await llmChat(cfg, 's', 'u', () => {}); } catch (e) { errMsg = e.message; }
check('400自解释',
  [errMsg.includes('400'), errMsg.includes('模型名'), errMsg.includes('Model Not Exist')],
  [true, true, true]);

console.log(`${pass}/${total} passed`);
process.exit(pass === total ? 0 : 1);
