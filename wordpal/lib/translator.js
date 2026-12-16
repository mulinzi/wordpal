// 翻译路由：多语言 + 多 provider 可切换
// llm   —— 任意 OpenAI 兼容服务（默认智谱 GLM-4-Flash 免费，可换 DeepSeek/通义/Kimi 等）
// baidu —— 百度翻译接口（国内可用，免费 100 万字符/月，需 AppID+密钥）
// gtx   —— Google 非官方免费接口（海外备选，国内被墙）
// dict  —— 免费词典补充源（dictionaryapi.dev / jisho.org，免 key）：注册表驱动，设置页可开关

const DEFAULT_API_BASE = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
const DEFAULT_MODEL = 'glm-4-flash';

const LANG_NAME = { en: '英语', ja: '日语', ko: '韩语' };

// ---------- 语言识别 ----------

export function detectLang(text) {
  if (/[぀-ゟ゠-ヿ]/.test(text)) return 'ja'; // 平假名/片假名
  if (/[가-힯]/.test(text)) return 'ko';     // 谚文
  if (/[a-zA-Z]/.test(text)) return 'en';
  if (/[一-鿿]/.test(text)) return 'zh';     // 纯汉字：中文（或日语汉字词，由 resolveLang 裁决）
  return 'other'; // 无法判断，跟随用户设置
}

// 简体中文独有字形（与日本新字体码位不同或日语不使用）：命中即判定为中文。
// 纯汉字文本的中/日歧义没有完美判据——这条正则 + 长度兜底覆盖绝大多数真实文本，
// 残留个案（如"人工智能"这类全日共用汉字词）交给 LLM 容错
const SIMPLIFIED_ONLY = /[语汉车门关发说读见贝页风电机习设计测试块网络数库广厂东乐气书长问闻间买卖头现线经营动开无过进运达远选边变点热爱论调话认识误课谢证护评词记训类战双难云处备复铁银错键链锁录应该项顺须额题单样业务员质责费资购赞转轻输软载较还这么为带帮几儿让韩团围园党总结组终级纸统给维编缓缩织约术华标准确构优势创产]/;

function resolveLang(text, settings) {
  const detected = detectLang(text);
  if (detected === 'zh') {
    if (settings.reverseLookup === false) {
      // 反向查询已关闭：保持旧行为（日语模式按日语词，其余跟随学习语言）
      return settings.targetLang === 'ja' ? 'ja' : (settings.targetLang || 'en');
    }
    // 日语模式的歧义裁决：含简体独有字形、或超长纯汉字串 → 中文（反向 中→日）；
    // 否则视为日语汉字词（读日语材料划 設計・情報 等，旧行为保留）
    const looksJapaneseWord = !SIMPLIFIED_ONLY.test(text) && [...text.trim()].length <= 5;
    if (settings.targetLang === 'ja' && looksJapaneseWord) return 'ja';
    return 'zh';
  }
  return detected !== 'other' ? detected : (settings.targetLang || 'en');
}

// 词/句判定：拉丁语系按空格分词，中日韩按字符数
function isWordLike(text, lang) {
  const t = text.trim();
  if (lang === 'ja' || lang === 'ko' || lang === 'zh') return [...t].length <= 8;
  return t.split(/\s+/).length <= 3;
}

// ---------- 带超时的 fetch（挂起保护） ----------

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒无响应）`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// ---------- MD5（百度翻译签名用；UTF-8 安全） ----------
// crypto.subtle 不支持 MD5，这里手写标准实现（RFC 1321）

function md5(str) {
  const rotl = (x, n) => (x << n) | (x >>> (32 - n));
  const msg = new TextEncoder().encode(str);
  const bitLen = msg.length * 8;
  const padded = [...msg, 0x80];
  while (padded.length % 64 !== 56) padded.push(0);
  for (let i = 0; i < 8; i++) padded.push(Math.floor(bitLen / 2 ** (8 * i)) % 256);

  const words = [];
  for (let i = 0; i < padded.length; i += 4) {
    words.push(padded[i] | (padded[i + 1] << 8) | (padded[i + 2] << 16) | (padded[i + 3] << 24));
  }

  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296));

  for (let blk = 0; blk < words.length; blk += 16) {
    let [a, b, c, d] = [a0, b0, c0, d0];
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const tmp = d;
      d = c; c = b;
      b = (b + rotl((a + f + K[i] + words[blk + g]) | 0, S[i])) | 0;
      a = tmp;
    }
    a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
  }

  return [a0, b0, c0, d0].map(w => {
    let s = '';
    for (let i = 0; i < 4; i++) s += ((w >>> (8 * i)) & 0xff).toString(16).padStart(2, '0');
    return s;
  }).join('');
}

// ---------- 百度翻译（国内可用的接口翻译） ----------

const BAIDU_LANG = { zh: 'zh', en: 'en', ja: 'jp', ko: 'kor' };

async function baiduTranslate(text, settings, to = 'zh') {
  const appid = (settings.baiduAppId || '').trim();
  const key = (settings.baiduKey || '').trim();
  if (!appid || !key) {
    throw new Error('未配置百度翻译 AppID/密钥。请到设置页填写（fanyi-api.baidu.com 免费注册，100 万字符/月）');
  }
  const salt = String(Date.now());
  const sign = md5(appid + text + salt + key);
  const params = new URLSearchParams({ q: text, from: 'auto', to: BAIDU_LANG[to] || 'zh', appid, salt, sign });
  const resp = await fetchWithTimeout(`https://fanyi-api.baidu.com/api/trans/vip/translate?${params}`, {}, 12000);
  if (!resp.ok) throw new Error(`百度翻译接口异常 (${resp.status})`);
  const data = await resp.json();
  if (data.error_code) {
    const hint = { '52003': 'AppID 或密钥错误，请到设置页检查', '54003': '触发频率限制，稍后再试', '54004': '免费额度已用完' }[data.error_code];
    throw new Error(`百度翻译错误 (${data.error_code})：${hint || data.error_msg || '未知错误'}`);
  }
  return (data.trans_result || []).map(t => t.dst).join('\n');
}

// ---------- LLM（OpenAI 兼容协议） ----------

// API 地址归一化：允许只填到域名或 .../v1（OpenAI SDK 的习惯填法），自动补全 /chat/completions
function normalizeApiBase(url) {
  const u = String(url || '').trim().replace(/\/+$/, '');
  if (!u) return DEFAULT_API_BASE;
  return /\/chat\/completions$/i.test(u) ? u : `${u}/chat/completions`;
}

function resolveLLM(settings) {
  return {
    apiBase: normalizeApiBase(settings.apiBase),
    apiKey: settings.apiKey || settings.glmKey || '', // glmKey 为旧版字段，兼容
    model: settings.modelName || DEFAULT_MODEL,
  };
}

// HTTP 错误统一处理：状态码 → 人话提示；服务方返回的 body 也带上，让报错能自解释
async function throwHttpError(resp, cfg) {
  const body = (await resp.text().catch(() => '')).trim().slice(0, 200);
  const hints = {
    400: '请求被拒绝（常见原因：模型名不存在，请到设置页核对"模型名"）',
    401: 'API Key 无效或过期，请到设置页检查',
    402: '账户余额不足，请到对应平台充值',
    404: '接口地址不存在，请核对 API 地址',
    429: '触发限流或额度不足，稍后再试',
  };
  const hint = hints[resp.status] ? `：${hints[resp.status]}` : '';
  const where = resp.status === 404 ? `（本次请求地址：${cfg.apiBase}）` : '';
  throw new Error(`模型请求失败 (${resp.status})${hint}${where}${body ? ` —— 服务方返回：${body}` : ''}`);
}

// onDelta 传入时走 SSE 流式：每收到一块就回调一次"累积全文"，让浮窗边生成边渲染
// probe（可选）：耗时埋点对象，记录 ttfb（首字节）/ firstChunk（首个内容块）/ chunks / total / stream
async function llmChat(cfg, system, user, onDelta, probe) {
  const reqBody = {
    model: cfg.model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    temperature: 0.3,
  };
  // DeepSeek 思考模式默认打开（思维链会拖慢首字、浪费 token），显式关闭；其他厂商不发此参数以免不识别
  if (/deepseek/i.test(cfg.apiBase)) reqBody.thinking = { type: 'disabled' };
  if (typeof onDelta !== 'function') {
    const t0 = Date.now();
    const resp = await fetchWithTimeout(cfg.apiBase, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify(reqBody),
    }, 20000); // LLM 生成需要时间，给 20 秒
    if (probe) { probe.ttfb = Date.now() - t0; probe.model = cfg.model; }
    if (!resp.ok) await throwHttpError(resp, cfg);
    const data = await resp.json();
    if (probe) { probe.total = Date.now() - t0; probe.stream = false; }
    // 注：data.usage 含 prompt_tokens/completion_tokens/total_tokens，未来做用量统计时取这里
    return data.choices?.[0]?.message?.content || '';
  }

  reqBody.stream = true;
  // 流式看门狗：15 秒无新块判死（卡住即断），总长上限 120 秒（失控兜底）
  const ctrl = new AbortController();
  let stall = setTimeout(() => ctrl.abort(), 15000);
  const total = setTimeout(() => ctrl.abort(), 120000);
  const bump = () => { clearTimeout(stall); stall = setTimeout(() => ctrl.abort(), 15000); };
  const t0 = Date.now();
  try {
    const resp = await fetch(cfg.apiBase, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify(reqBody),
      signal: ctrl.signal,
    });
    if (probe) { probe.ttfb = Date.now() - t0; probe.model = cfg.model; }
    if (!resp.ok) await throwHttpError(resp, cfg);
    if (!resp.body) { // 端点忽略了 stream 参数、直接返回整段 JSON：退回整读
      const data = await resp.json();
      if (probe) { probe.total = Date.now() - t0; probe.stream = false; }
      return data.choices?.[0]?.message?.content || '';
    }
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buf = '', acc = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bump();
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop(); // 最后半行留到下次拼全
      for (const line of lines) {
        const s = line.trim();
        if (!s.startsWith('data:')) continue; // 心跳/注释行跳过
        const data = s.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        try {
          const delta = JSON.parse(data).choices?.[0]?.delta?.content;
          if (delta) {
            if (probe) {
              if (probe.firstChunk == null) probe.firstChunk = Date.now() - t0;
              probe.chunks = (probe.chunks || 0) + 1;
            }
            acc += delta;
            onDelta(acc);
          }
        } catch { /* 不完整的一帧，忽略 */ }
      }
    }
    if (probe) { probe.total = Date.now() - t0; probe.stream = true; }
    return acc;
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error('生成中断（模型长时间未输出新内容），请重试');
    throw err;
  } finally {
    clearTimeout(stall);
    clearTimeout(total);
  }
}

// 从流式累积的部分 JSON 文本里提取"已闭合"的字段，供渐进渲染（尽力而为；最终以完整解析为准）
function extractPartialFields(acc) {
  const fields = {};
  const unq = s => { try { return JSON.parse(`"${s}"`); } catch { return s; } };
  for (const key of ['lemma', 'phonetic', 'translation', 'contextMeaning', 'tip', 'target', 'secondMeaning', 'secondReading', 'secondTranslation']) {
    const m = acc.match(new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`));
    if (m) fields[key] = unq(m[1]);
  }
  for (const key of ['senses', 'points', 'alternatives', 'breakdown']) {
    const at = acc.indexOf(`"${key}"`);
    if (at === -1) continue;
    const open = acc.indexOf('[', at);
    if (open === -1) continue;
    const seg = acc.slice(open);
    const close = seg.indexOf(']');
    const zone = close === -1 ? seg : seg.slice(0, close); // 只扫数组内部，防止泄漏到后续字段
    const items = [];
    if (key === 'alternatives') {
      const re = /"((?:[^"\\]|\\.)*)"/g;
      let m;
      while ((m = re.exec(zone))) items.push(unq(m[1]));
    } else {
      const re = /\{[^{}]*\}/g; // 已闭合的对象才能解析成功
      let m;
      while ((m = re.exec(zone))) { try { items.push(JSON.parse(m[0])); } catch { /* 半残对象跳过 */ } }
    }
    if (items.length) fields[key] = items;
  }
  return fields;
}

function extractJSON(text, customPrompt) {
  try {
    const m = String(text).match(/\{[\s\S]*\}/);
    if (!m) throw new Error('no-json');
    return JSON.parse(m[0]);
  } catch {
    // 自定义附加指令可能诱导模型输出非 JSON，给出排查引导
    throw new Error(customPrompt
      ? 'LLM 返回格式异常。你已设置自定义附加指令，它可能干扰了 JSON 输出——可到设置页清空"高级 · 自定义附加指令"后重试'
      : 'LLM 返回格式异常，请重试');
  }
}

// 自定义附加指令：只允许追加在主 prompt 之后，主 prompt 本体在代码里不可被覆盖
function customSuffix(customPrompt) {
  const p = String(customPrompt || '').trim().slice(0, 200);
  return p ? `\n额外要求：${p}` : '';
}

async function llmWord(word, sentence, cfg, lang, customPrompt, secondLang, onProgress, probe) {
  const langName = LANG_NAME[lang] || '英语';
  const readingSpec = lang === 'ja'
    ? '"phonetic":"假名读音(如:べんきょう)"'
    : '"phonetic":"音标(如:/əˈdres/)"';
  const lemmaSpec = lang === 'ja' ? '"lemma":"词典形(如:食べる)"' : '"lemma":"原形/lemma"';
  // 多词短语：要求逐词对应标注，让浮窗能把中文对到每个单词上
  const breakdownSpec = /\s/.test(word.trim())
    ? ',"breakdown":[{"w":"短语中的各单词","m":"对应中文"}]'
    : '';
  // 第二语言对照（实验）：同请求多要一个字段，零额外调用
  const secSpec = (secondLang && secondLang !== lang)
    ? `,"secondMeaning":"该词/短语的${LANG_NAME[secondLang]}对应表达(常用词或短语)","secondReading":"上述${LANG_NAME[secondLang]}表达的${secondLang === 'ja' ? '假名读音(如:モジュール)' : '罗马音'}"`
    : '';
  const system = '你是语言学习助手，帮助中文母语者学习外语。只输出 JSON，不要输出任何其他内容。';
  const user = `用户阅读时划选了${langName}单词/短语，请生成学习卡片，输出 JSON：
{${lemmaSpec},${readingSpec},"senses":[{"pos":"词性缩写","meaning":"中文释义"}],"contextMeaning":"该词在下面句子中的具体含义(中文,一句话,没有句子就填空字符串)","tip":"记忆提示(词根/常见搭配/易混词,一句话,没有就填空字符串)"${breakdownSpec}${secSpec}}
要求：senses 最多 2 个、按常用程度排序，meaning 每条不超过 12 字；contextMeaning 不超过 20 字；tip 不超过 25 字。输出越短越好。${secSpec ? `secondMeaning 必须是地道${LANG_NAME[secondLang]}，用${secondLang === 'ja' ? '假名和日文汉字' : '谚文'}书写，绝不能返回中文；` : ''}${customSuffix(customPrompt)}
单词：${word}
句子：${sentence || '(无)'}`;
  const raw = await llmChat(cfg, system, user, onProgress && (acc => onProgress(extractPartialFields(acc))), probe);
  const card = extractJSON(raw, customPrompt);
  return {
    kind: 'word',
    lang,
    word,
    lemma: lang === 'en' ? (card.lemma || word).toLowerCase() : (card.lemma || word),
    phonetic: card.phonetic || '',
    senses: Array.isArray(card.senses) ? card.senses.slice(0, 3) : [],
    translation: (card.senses || []).map(s => s.meaning).filter(Boolean).join('；'),
    contextMeaning: card.contextMeaning || '',
    tip: card.tip || '',
    breakdown: Array.isArray(card.breakdown) ? card.breakdown.slice(0, 8) : [],
    second: (secondLang && secondLang !== lang && card.secondMeaning)
      ? { lang: secondLang, text: String(card.secondMeaning), reading: String(card.secondReading || '') }
      : null,
    provider: 'llm',
    model: cfg.model,
  };
}

async function llmSentence(text, cfg, lang, customPrompt, secondLang, onProgress, probe) {
  const langName = LANG_NAME[lang] || '';
  // 第二语言对照（实验）：同请求多要一个译文字段，零额外调用
  const secSpec = (secondLang && secondLang !== lang)
    ? `,"secondTranslation":"地道${LANG_NAME[secondLang]}译文"`
    : '';
  const system = '你是翻译与语言学习助手，帮助中文母语者学习外语。只输出 JSON，不要输出任何其他内容。';
  const user = `把下面的${langName}文本翻译成地道自然的中文，并挖掘其中值得学习的表达，输出 JSON：
{"translation":"中文译文","points":[{"text":"原文中的搭配/句型/短语","note":"中文讲解,一句话"}]${secSpec}}
要求：points 选固定搭配、常用句型、可复用的表达（1-3 个），值得学的才给，没有就给空数组；note 不超过 20 字。
关键约束：points 的 text 必须是从【原文】中逐字摘取的${langName}片段（2-8 个词），绝不能从中文译文里选——用户学的是${langName}；只有 note 用中文。${secSpec ? `secondTranslation 必须用${LANG_NAME[secondLang]}书写，绝不能返回中文。` : ''}${customSuffix(customPrompt)}
文本：${text}`;
  const raw = await llmChat(cfg, system, user, onProgress && (acc => onProgress(extractPartialFields(acc))), probe);
  const data = extractJSON(raw, customPrompt);
  return {
    kind: 'sentence',
    lang,
    text,
    translation: data.translation || '',
    points: (Array.isArray(data.points) ? data.points : [])
      .filter(p => p && p.text)
      .slice(0, 3),
    second: (secondLang && secondLang !== lang && data.secondTranslation)
      ? { lang: secondLang, text: String(data.secondTranslation) }
      : null,
    provider: 'llm',
    model: cfg.model,
  };
}

// ---------- 反向查询（中 → 外语） ----------
// 读中文时"这个说法用外语怎么讲"：产出的是【外语学习卡片】，lang=输出语言，
// 存词库 / SM-2 复习 / 第二语言对照全部复用正向链路，无需特殊处理

async function llmReverseWord(text, cfg, outLang, customPrompt, secondLang, onProgress, probe) {
  const outName = LANG_NAME[outLang] || '英语';
  const secSpec = (secondLang && secondLang !== outLang)
    ? `,"secondMeaning":"该表达的${LANG_NAME[secondLang]}对应说法","secondReading":"上述${LANG_NAME[secondLang]}说法的${secondLang === 'ja' ? '假名读音(如:パイプライン)' : '罗马音'}"`
    : '';
  const system = '你是语言学习助手，帮助中文母语者学习外语。只输出 JSON，不要输出任何其他内容。';
  const user = `用户阅读中文时划选了词语，想知道对应的${outName}表达。请生成${outName}学习卡片，输出 JSON：
{"target":"最地道常用的${outName}对应表达(单词或短语)","lemma":"该表达的原形/词典形","phonetic":"${outLang === 'ja' ? '假名读音(如:クイックテスト)' : outLang === 'ko' ? '罗马音' : '音标(如:/ˈpaɪp.laɪn/)'}","senses":[{"pos":"词性缩写","meaning":"中文释义"}],"alternatives":["其他常见${outName}说法,最多3个,没有就空数组"],"tip":"用法/搭配/语域提示(中文,一句话,没有就空字符串)"${secSpec}}
要求：target 必须符合母语者表达习惯，不是逐字硬译；senses 最多 2 个。${secSpec ? `secondMeaning 必须是地道${LANG_NAME[secondLang]}，绝不能返回中文；` : ''}${customSuffix(customPrompt)}
中文：${text}`;
  const raw = await llmChat(cfg, system, user, onProgress && (acc => onProgress(extractPartialFields(acc))), probe);
  const card = extractJSON(raw, customPrompt);
  const target = String(card.target || card.lemma || '').trim();
  if (!target) throw new Error('LLM 未返回有效的对应表达，请重试');
  const senses = Array.isArray(card.senses) ? card.senses.slice(0, 2) : [];
  return {
    kind: 'word',
    lang: outLang,
    word: text,
    sourceText: text, // 浮窗顶部展示中文原文（反向查询的"题目"）
    lemma: outLang === 'en' ? (card.lemma || target).toLowerCase() : (card.lemma || target),
    phonetic: card.phonetic || '',
    senses,
    translation: senses.map(s => s.meaning).filter(Boolean).join('；') || text,
    alternatives: (Array.isArray(card.alternatives) ? card.alternatives : []).map(String).filter(Boolean).slice(0, 3),
    contextMeaning: '',
    tip: card.tip || '',
    breakdown: [],
    second: (secondLang && secondLang !== outLang && card.secondMeaning)
      ? { lang: secondLang, text: String(card.secondMeaning), reading: String(card.secondReading || '') }
      : null,
    origin: 'reverse', // 来源标记：反向查询（中→外），入词库后可用于筛选"输出薄弱点"
    provider: 'llm',
    model: cfg.model,
  };
}

async function llmReverseSentence(text, cfg, outLang, customPrompt, secondLang, onProgress, probe) {
  const outName = LANG_NAME[outLang] || '英语';
  const secSpec = (secondLang && secondLang !== outLang)
    ? `,"secondTranslation":"地道${LANG_NAME[secondLang]}译文"`
    : '';
  const system = '你是翻译与语言学习助手，帮助中文母语者学习外语。只输出 JSON，不要输出任何其他内容。';
  const user = `把下面的中文翻译成地道自然的${outName}，并挖掘【译文】中值得学习的表达，输出 JSON：
{"translation":"${outName}译文","points":[{"text":"译文中的地道表达/搭配","note":"中文讲解,一句话"}]${secSpec}}
要求：译文必须符合母语者表达习惯，不是逐字硬译；points 选地道搭配、常用句型、可复用的表达（1-3 个），值得学的才给，没有就给空数组。
关键约束：points 的 text 必须是从【你的${outName}译文】中逐字摘取的片段（2-8 个词），绝不能从中文原文里选——用户学的是${outName}；只有 note 用中文。${secSpec ? `secondTranslation 必须用${LANG_NAME[secondLang]}书写，绝不能返回中文。` : ''}${customSuffix(customPrompt)}
中文：${text}`;
  const raw = await llmChat(cfg, system, user, onProgress && (acc => onProgress(extractPartialFields(acc))), probe);
  const data = extractJSON(raw, customPrompt);
  return {
    kind: 'sentence',
    lang: outLang,
    text,
    translation: data.translation || '',
    points: (Array.isArray(data.points) ? data.points : [])
      .filter(p => p && p.text)
      .slice(0, 3),
    second: (secondLang && secondLang !== outLang && data.secondTranslation)
      ? { lang: secondLang, text: String(data.secondTranslation) }
      : null,
    origin: 'reverse',
    provider: 'llm',
    model: cfg.model,
  };
}

// ---------- Google gtx（非官方免费接口） ----------

async function gtxTranslate(text, tl = 'zh-CN') {
  const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=' + tl + '&dt=t&q=' + encodeURIComponent(text);
  let resp;
  try {
    resp = await fetchWithTimeout(url, {}, 12000);
  } catch (err) {
    throw new Error(`${err.message} —— Google 备用接口需要海外网络，国内不可用。请到设置页配置大模型 API（智谱 GLM-4-Flash 免费）`);
  }
  if (!resp.ok) throw new Error(`Google 备用接口异常 (${resp.status})，建议到设置页配置大模型 API Key`);
  const data = await resp.json();
  return (data[0] || []).map(seg => seg[0]).join('');
}

// ---------- 免费词典补充（英语 / 日语） ----------

export async function lookupDict(word) {
  try {
    const resp = await fetchWithTimeout(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word.toLowerCase())}`,
      {}, 8000); // 补充信息：超时短一点，别拖住主翻译
    if (!resp.ok) return null;
    const data = await resp.json();
    const entry = data?.[0];
    if (!entry) return null;
    const phonetic = entry.phonetic
      || (entry.phonetics || []).find(p => p.text)?.text
      || '';
    // 真人发音录音（Wikimedia 音频）：播放链的第一优先级，比任何 TTS 都清晰
    const audio = (entry.phonetics || []).find(p => p.audio)?.audio || '';
    const senses = [];
    for (const m of entry.meanings || []) {
      for (const d of (m.definitions || []).slice(0, 2)) {
        senses.push({ pos: m.partOfSpeech || '', meaning: d.definition || '' });
      }
    }
    return { phonetic, senses: senses.slice(0, 5), audio };
  } catch {
    return null; // 补充信息，失败静默
  }
}

// Jisho.org：免费日英词典 API，返回假名读音和英文释义
export async function lookupJisho(word) {
  try {
    const resp = await fetchWithTimeout(
      `https://jisho.org/api/v1/search/words?keyword=${encodeURIComponent(word)}`,
      {}, 8000);
    if (!resp.ok) return null;
    const data = await resp.json();
    const entry = data?.data?.[0];
    if (!entry) return null;
    const j0 = entry.japanese?.[0] || {};
    const phonetic = j0.reading || '';
    const senses = [];
    for (const s of (entry.senses || []).slice(0, 3)) {
      senses.push({
        pos: (s.parts_of_speech || []).join(', '),
        meaning: (s.english_definitions || []).join('; '),
      });
    }
    // word/reading 供"日语对照"复用：英文关键词 → 第一个日语对应表达（纯假名词条 word 为空则退回 reading）
    return { word: j0.word || j0.reading || '', reading: phonetic, phonetic, senses };
  } catch {
    return null;
  }
}

// ---------- 词典源注册表（配置化的核心） ----------
// 新增一个词典源 = 在这里加一条 + 设置页加一个开关，路由逻辑不用动。
// settings.dictSources[id] === false 时该源关闭（缺省视为开启，兼容旧版设置）。

const SUPPLEMENT_SOURCES = [
  {
    id: 'dictapi',
    name: 'dictionaryapi.dev 英语词典',
    lang: 'en',
    lookup: word => lookupDict(word.split(/\s+/)[0]), // 短语取首词查词典
  },
  {
    id: 'jisho',
    name: 'Jisho 日英词典',
    lang: 'ja',
    lookup: word => lookupJisho(word),
  },
];

function dictEnabled(settings, id) {
  return settings?.dictSources?.[id] !== false;
}

function lookupSupplement(word, lang, settings) {
  const src = SUPPLEMENT_SOURCES.find(s => s.lang === lang && dictEnabled(settings, s.id));
  return src ? src.lookup(word) : Promise.resolve(null);
}

// ---------- 接口级耗时埋点（v0.24.2） ----------
// timing 由 background 传入；每个接口调用一个子槽位：llm / dict / jisho / api

function timedSupplement(text, lang, settings, onProgress, timing) {
  const src = SUPPLEMENT_SOURCES.find(s => s.lang === lang && dictEnabled(settings, s.id));
  if (!src) {
    if (timing) timing.dict = { ms: 0, hit: false, src: null };
    return Promise.resolve(null);
  }
  const slot = timing ? (timing.dict = { src: src.id, ms: null, hit: false }) : null;
  const t0 = Date.now();
  const p = withEarlyDict(src.lookup(text), onProgress);
  if (!slot) return p;
  return p.then(d => { slot.ms = Date.now() - t0; slot.hit = !!d; return d; });
}

function timedJisho(text, timing) {
  const slot = timing ? (timing.jisho = { ms: null, hit: false }) : null;
  const t0 = Date.now();
  const p = lookupJisho(text.trim());
  if (!slot) return p;
  return p.then(j => { slot.ms = Date.now() - t0; slot.hit = !!(j && j.word); return j; });
}

function timedApi(name, p, timing) {
  if (!timing) return p;
  const slot = timing.api = { name, ms: null };
  const t0 = Date.now();
  return Promise.resolve(p).then(r => { slot.ms = Date.now() - t0; return r; });
}

// v0.24.3：锦上添花型调用（词典/Jisho）绝不允许拖长主流程。
// 词典源服务器在海外，国内网络下可能一直挂起到 8s 超时——此前 Promise.all 会等它，
// 大模型 1.5s 就生成完的卡片硬被拖到 8s。现在：主调用一完成，它们最多再宽限 graceMs，
// 回不来按未命中处理（请求在后台继续跑完，但不再被等待、不进卡片）。
function bonusRace(bonusP, mainP, graceMs = 300) {
  return Promise.race([
    bonusP,
    Promise.resolve(mainP).then(
      () => new Promise(res => setTimeout(() => res(null), graceMs)),
      () => null, // 主调用失败时不再等赠品（错误由主调用分支自己抛出）
    ),
  ]);
}

// 接口引擎路径没有"主调用完成时刻"可挂（机翻 ~0.5s 就完，词典此时是卡片内容本身），
// 给固定预算：够快就带上音标/释义，挂起就砍掉，绝不吃满 8s 超时
function budgetRace(bonusP, budgetMs) {
  return Promise.race([bonusP, new Promise(res => setTimeout(() => res(null), budgetMs))]);
}

// 两阶段渲染：词典源通常 ~0.5s 就返回，先把音标+词典释义推上浮窗（dictSenses 仅用于渐进渲染，
// 不进最终卡片——最终卡片里它叫 enSenses）；LLM 的流式字段随后到达、按键覆盖
function withEarlyDict(dictP, onProgress) {
  if (typeof onProgress !== 'function') return dictP;
  return Promise.resolve(dictP).then(d => {
    if (d) {
      const fields = {};
      if (d.phonetic) fields.phonetic = d.phonetic;
      if (d.senses?.length) fields.dictSenses = d.senses;
      if (Object.keys(fields).length) onProgress(fields);
    }
    return d;
  });
}

// 单词级"日语对照"优先走 Jisho：词典级质量、免费、任意引擎可用；
// 短语/句子 Jisho 覆盖不了，仍由 LLM 的 secondMeaning 兜底
function jishoSecondWanted(text, lang, settings) {
  return settings.secondLang === 'ja' && lang !== 'ja'
    && !/\s/.test(text.trim()) && dictEnabled(settings, 'jisho');
}

// ---------- 路由 ----------

// onProgress：仅大模型引擎有增量回调（字段级部分结果，供浮窗渐进渲染）；接口引擎一次性返回
// timing（可选，v0.24.2）：接口级耗时收集器，每个外部调用一个槽位
export async function translate({ text, sentence }, settings, onProgress, timing) {
  const llmProbe = timing ? (timing.llm = {}) : undefined;
  const lang = resolveLang(text, settings);
  const cfg = resolveLLM(settings);
  // auto 优先级：大模型 > 百度接口 > Google 备用
  let provider = settings.provider === 'auto'
    ? (cfg.apiKey ? 'llm' : (settings.baiduAppId && settings.baiduKey) ? 'baidu' : 'gtx')
    : settings.provider;
  if (provider === 'glm') provider = 'llm'; // 旧版设置值兼容

  // ---------- 反向查询：中文 → 正在学的语言 ----------
  if (lang === 'zh') {
    const outLang = (settings.targetLang && settings.targetLang !== 'zh') ? settings.targetLang : 'en';
    const isWord = isWordLike(text, 'zh');
    if (provider === 'llm') {
      return isWord
        ? llmReverseWord(text, cfg, outLang, settings.customPrompt, settings.secondLang, onProgress, llmProbe)
        : llmReverseSentence(text, cfg, outLang, settings.customPrompt, settings.secondLang, onProgress, llmProbe);
    }
    // 接口引擎：纯机翻。单词级把中文原文作为释义进卡片，存进词库后是「外语 → 中文」的正常词条
    // （第二语言对照此处不接 Jisho：要先拿到译文才能查，串行多一次请求不值——LLM 引擎内已同请求生成）
    const translation = provider === 'baidu'
      ? await timedApi('baidu', baiduTranslate(text, settings, outLang), timing)
      : await timedApi('gtx', gtxTranslate(text, outLang), timing);
    if (!isWord) return { kind: 'sentence', lang: outLang, text, translation, provider, origin: 'reverse' };
    return {
      kind: 'word',
      lang: outLang,
      word: text,
      sourceText: text,
      lemma: outLang === 'en' ? translation.toLowerCase().trim() : translation.trim(),
      phonetic: '',
      senses: [{ pos: '', meaning: text }],
      translation: text,
      contextMeaning: '',
      tip: '',
      origin: 'reverse',
      provider,
    };
  }

  if (!isWordLike(text, lang)) {
    if (provider === 'llm') return llmSentence(text, cfg, lang, settings.customPrompt, settings.secondLang, onProgress, llmProbe);
    if (provider === 'baidu') {
      const translation = await timedApi('baidu', baiduTranslate(text, settings), timing);
      return { kind: 'sentence', lang, text, translation, provider: 'baidu' };
    }
    const translation = await timedApi('gtx', gtxTranslate(text), timing);
    return { kind: 'sentence', lang, text, translation, provider: 'gtx' };
  }

  // 单词/短语
  if (provider === 'llm') {
    const useJishoSecond = jishoSecondWanted(text, lang, settings);
    const llmP = llmWord(text, sentence, cfg, lang, settings.customPrompt, settings.secondLang, onProgress, llmProbe);
    // 词典/Jisho 只搭便车：LLM 完成后再宽限 300ms，回不来就放弃——绝不让它们拖长卡片
    const [card, dict, jisho] = await Promise.all([
      llmP,
      bonusRace(timedSupplement(text, lang, settings, onProgress, timing), llmP),
      useJishoSecond ? bonusRace(timedJisho(text, timing), llmP) : Promise.resolve(null),
    ]);
    if (!card.phonetic && dict?.phonetic) card.phonetic = dict.phonetic;
    if (dict?.senses?.length) card.enSenses = dict.senses;
    card.audioUrl = dict?.audio || ''; // 真人发音（词典源），入库后复习页/浮窗优先播放
    // Jisho 命中 → 覆盖 LLM 生成的日语对照（词典级质量，自带正确假名读音）
    if (jisho?.word) {
      card.second = { lang: 'ja', text: jisho.word, reading: jisho.reading, source: 'jisho' };
    }
    return card;
  }

  // 接口翻译（百度/Google）：机翻 + 免费词典拼卡片
  const useJishoSecond = jishoSecondWanted(text, lang, settings);
  const [translation, dict, jisho] = await Promise.all([
    timedApi(provider, provider === 'baidu' ? baiduTranslate(text, settings) : gtxTranslate(text), timing),
    budgetRace(timedSupplement(text, lang, settings, onProgress, timing), 2500),
    useJishoSecond ? budgetRace(timedJisho(text, timing), 2500) : Promise.resolve(null),
  ]);
  return {
    kind: 'word',
    lang,
    word: text,
    lemma: lang === 'en' ? text.toLowerCase() : text,
    phonetic: dict?.phonetic || '',
    audioUrl: dict?.audio || '',
    senses: dict?.senses || [],
    translation: translation || '',
    contextMeaning: '',
    tip: '',
    // 单词级日语对照不依赖大模型——Jisho 词典直接给出，接口引擎也能用
    second: jisho?.word ? { lang: 'ja', text: jisho.word, reading: jisho.reading, source: 'jisho' } : null,
    provider,
  };
}
