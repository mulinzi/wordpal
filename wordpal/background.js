// WordPal Service Worker：消息路由 + 生词写入 + 复习角标
import { getWord, putWord, deleteWord, getAllWords, getDueWords, countDue, countByStatus, cleanupTombstones, logQuery, getAllQueryLog, getQueryLogFor, importQueryLog, pruneQueryLog } from './lib/db.js';
import { newEntry, applyReview, mergeEntry, inferEntryType } from './lib/sm2.js';
import { translate, detectLang } from './lib/translator.js';
import { buildProfile, profileMarkdown } from './lib/profile.js';

const DEFAULT_SETTINGS = {
  apiKey: '',            // OpenAI 兼容服务的 Key
  apiBase: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
  modelName: 'glm-4-flash',
  provider: 'auto',      // auto | llm | gtx
  autoSave: true,        // 查询过的单词自动入库
  cacheLookup: true,     // 已入库的词重复查询时直接显示已存卡片（秒出，不调大模型）
  autoStar: false,       // 新词自动标记收藏 ★
  dailyReviewLimit: 50,
  reviewAutoSpeak: true, // 复习翻牌后自动朗读单词（newtab 复习页）
  tombstoneDays: 0,      // 已删词条（墓碑）保留天数：0 = 永久
  baiduAppId: '',        // 百度翻译接口（国内可用的"接口翻译"选项）
  baiduKey: '',
  customPrompt: '',      // 用户自定义附加指令（追加到 LLM prompt 末尾，主 prompt 不可改）
  targetLang: 'en',      // 我在学习的语言：en | ja | ko
  reverseLookup: true,   // 反向查询：划选中文时翻译成正在学的语言（日语模式下纯汉字词仍按日语处理）
  secondLang: '',        // 第二语言对照（实验）：'' 关闭 | ja | ko，卡片底部额外显示该语言对应表达
  dictSources: { dictapi: true, jisho: true }, // 免费词典补充源开关（与 translator.js 注册表逐条对应）
};

async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  const merged = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  // 嵌套对象单独合并：旧设置里可能只有部分词典源开关
  merged.dictSources = { ...DEFAULT_SETTINGS.dictSources, ...(settings?.dictSources || {}) };
  // 旧版字段迁移：glmKey → apiKey，provider 'glm' → 'llm'
  if (!merged.apiKey && merged.glmKey) merged.apiKey = merged.glmKey;
  if (merged.provider === 'glm') merged.provider = 'llm';
  return merged;
}

// ---------- 生词入库 ----------

// 翻译主流程（sendMessage 与 Port 流式共用）：缓存 → translate → 入库
// onProgress：流式模式下模型每生成一块就回调一次部分字段，供浮窗渐进渲染
// timing：可选耗时收集器（各阶段毫秒数），Port 通道传入并随 done 下发给 content 打印
async function handleTranslate(payload, tab, onProgress, timing) {
  const settings = await getSettings();
  // 重复查询缓存：词已在生词库就直接返回已存卡片（秒出，不调大模型），查询次数/语境照常累计
  if (settings.cacheLookup !== false) {
    const tCache = Date.now();
    const hit = await findCacheHit(payload?.text);
    if (timing) timing.cache = Date.now() - tCache;
    if (hit) {
      if (timing) timing.cacheHit = true;
      const tSave = Date.now();
      const saved = await saveWord({ lemma: hit.word, lang: hit.lang }, payload, tab, settings);
      if (timing) timing.save = Date.now() - tSave;
      refreshBadge();
      return {
        kind: 'word', lang: hit.lang, word: hit.word, lemma: hit.word,
        phonetic: hit.phonetic, senses: hit.senses, translation: hit.translation,
        contextMeaning: hit.contextMeaning, tip: hit.tip, origin: hit.origin,
        audioUrl: hit.audioUrl || '',
        // 第二语言对照（v0.27.2）：库存词条带回了 second，但要与当前设置匹配才展示
        second: (settings.secondLang && hit.second?.lang === settings.secondLang) ? hit.second : null,
        fromCache: true,
        saved: { queryCount: saved.queryCount, starred: saved.starred },
      };
    }
  }
  const tTrans = Date.now();
  const result = await translate(payload, settings, onProgress, timing);
  if (timing) timing.translate = Date.now() - tTrans;
  // v0.26：什么都没配置（无大模型 Key、无百度）→ 卡片提示"配置免费 Key 解锁学习卡片"
  if (!settings.apiKey && !(settings.baiduAppId && settings.baiduKey)) result.keyHint = true;
  if (result.kind === 'word' && settings.autoSave) {
    const tSave = Date.now();
    const saved = await saveWord(result, payload, tab, settings);
    if (timing) timing.save = Date.now() - tSave;
    result.saved = { queryCount: saved.queryCount, starred: saved.starred };
    refreshBadge();
  } else if (result.kind === 'word') {
    const existing = await getWord((result.lemma || result.word).toLowerCase());
    if (existing) result.saved = { queryCount: existing.queryCount, starred: existing.starred };
  }
  return result;
}

// 流式翻译通道：content 用 Port 长连接，模型边生成边推 delta（字段级增量），done 带完整结果
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'translate') return;
  port.onMessage.addListener(async payload => {
    let alive = true;
    port.onDisconnect.addListener(() => { alive = false; });
    // 耗时埋点：各阶段相对 t0（后台收到请求时刻）计时，随 done 下发，content 打印到页面 F12 Console
    const t0 = Date.now();
    const timing = { cache: null, cacheHit: false, firstDelta: null, translate: null, save: null, total: null };
    try {
      // 增量累积器：两阶段渲染时词典源先推 {phonetic, dictSenses}，LLM 后续的字段级增量
      // 不含这些键——逐次合并后下发，防止先到的内容被后来的增量"闪没"
      const acc = {};
      const result = await handleTranslate(payload, port.sender.tab, fields => {
        if (alive) {
          if (timing.firstDelta === null) timing.firstDelta = Date.now() - t0;
          Object.assign(acc, fields);
          try { port.postMessage({ status: 'delta', fields: { ...acc } }); }
          catch { alive = false; }
        }
      }, timing);
      timing.total = Date.now() - t0;
      if (alive) port.postMessage({ status: 'done', result, timing });
      alive = false; // v0.24.3：被放弃的词典源可能在 done 之后才超时返回，迟到的 delta 一律吞掉，
                     // 防止它把已渲染完成的卡片"闪回"成渐进视图
    } catch (e) {
      if (alive) port.postMessage({ status: 'error', message: e?.message || String(e) });
    }
  });
});

// 在生词库里找划选文本对应的已存词条：先精确匹配，再试英语常见词形还原
// （词形猜错只会得到一个查不到的键，不会误命中；墓碑/无释义词条跳过）
async function findCacheHit(text) {
  const t = String(text || '').trim().toLowerCase();
  if (!t || t.length > 100) return null;
  const cands = [t];
  if (/^[a-z][a-z' -]*$/.test(t)) {
    cands.push(
      t.replace(/ies$/, 'y'),   // studies → study
      t.replace(/ied$/, 'y'),   // studied → study
      t.replace(/es$/, ''),     // watches → watch
      t.replace(/s$/, ''),      // runs → run
      t.replace(/ed$/, ''),     // greeted → greet
      t.replace(/d$/, ''),      // loved → love
      t.replace(/ing$/, ''),    // running → runn（查不到则跳过）
      t.replace(/ing$/, 'e'),   // making → make
    );
  }
  for (const key of [...new Set(cands)]) {
    if (!key) continue;
    const w = await getWord(key);
    if (w && !w.deletedAt && (w.translation || w.senses?.length)) return w;
  }
  return null;
}

async function saveWord(result, payload, tab, settings) {
  const lemma = (result.lemma || result.word || payload.text).toLowerCase().trim();
  const existing = await getWord(lemma);
  const context = {
    sentence: payload.sentence || '',
    url: tab?.url || '',
    title: tab?.title || '',
    ts: Date.now(),
  };
  // 查询流水（带轮转，失败静默——日志永不应拖垮翻译主流程）
  await logQuery({ word: lemma, at: context.ts, url: context.url, sentence: context.sentence, lang: result.lang || 'en' }).catch(() => {});

  if (existing) {
    if (existing.deletedAt) existing.deletedAt = null; // 查回被删的词 → 复活
    existing.queryCount += 1;
    existing.lastSeenAt = Date.now();
    existing.updatedAt = Date.now();
    // 刷新释义（LLM 结果可能更好）
    if (result.phonetic) existing.phonetic = result.phonetic;
    if (result.audioUrl) existing.audioUrl = result.audioUrl; // 词典抓到的真人发音
    if (result.senses?.length) existing.senses = result.senses;
    if (result.translation) existing.translation = result.translation;
    if (result.contextMeaning) existing.contextMeaning = result.contextMeaning;
    if (result.tip) existing.tip = result.tip;
    if (result.second) existing.second = result.second; // 第二语言对照随词条入库（v0.27.2：修复缓存命中时对照区消失）
    // 有原句按原句去重；没原句（抓句失败）按 URL 去重——复习卡至少能显示来源链接
    const dup = context.sentence
      ? existing.contexts.some(c => c.sentence === context.sentence)
      : existing.contexts.some(c => !c.sentence && c.url === context.url);
    if ((context.sentence || context.url) && !dup) {
      existing.contexts.unshift(context);
      existing.contexts = existing.contexts.slice(0, 10);
    }
    await putWord(existing);
    return existing;
  }

  const entry = newEntry(lemma, result.lang || 'en');
  entry.phonetic = result.phonetic || '';
  entry.audioUrl = result.audioUrl || '';
  entry.senses = result.senses || [];
  entry.translation = result.translation || '';
  entry.contextMeaning = result.contextMeaning || '';
  entry.tip = result.tip || '';
  entry.second = result.second || null; // 第二语言对照（展示用字段，随设置生成）
  if (result.origin === 'reverse') entry.origin = 'reverse'; // 来源标记：反向查询（中→外）；首次来源为准，后续正向查询不覆盖
  entry.queryCount = 1;
  entry.contexts = (context.sentence || context.url) ? [context] : [];
  entry.starred = !!settings?.autoStar; // 默认收藏：仅新词生效，不动已有词（保留用户手动取消的选择）
  await putWord(entry);
  return entry;
}

// ---------- 复习打卡（streak） ----------

function dateKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function bumpReviewLog() {
  const { reviewLog } = await chrome.storage.local.get('reviewLog');
  const log = reviewLog || {};
  const key = dateKey(new Date());
  log[key] = (log[key] || 0) + 1;
  await chrome.storage.local.set({ reviewLog: log });
}

// 连续复习天数：今天还没复习不算断签（从昨天往前数）
function calcStreak(log) {
  let streak = 0;
  const d = new Date();
  if (!log[dateKey(d)]) d.setDate(d.getDate() - 1);
  while (log[dateKey(d)]) {
    streak++;
    d.setDate(d.getDate() - 1);
  }
  return streak;
}

// ---------- 角标 ----------

async function refreshBadge() {
  try {
    const n = await countDue(Date.now());
    await chrome.action.setBadgeText({ text: n > 0 ? String(Math.min(n, 99)) : '' });
    await chrome.action.setBadgeBackgroundColor({ color: '#e0245e' });
  } catch { /* SW 冷启动时 IndexedDB 偶发不可用，忽略 */ }
}

chrome.alarms.create('due-check', { periodInMinutes: 30 });
chrome.alarms.onAlarm.addListener(a => {
  if (a.name === 'due-check') {
    refreshBadge();
    // 按设置清理过期 tombstone（默认永久保留则跳过）+ 清理超龄查询流水（默认 1 年）
    getSettings().then(s => cleanupTombstones(s.tombstoneDays)).catch(() => {});
    pruneQueryLog().catch(() => {});
  }
});
chrome.runtime.onInstalled.addListener((details) => {
  refreshBadge();
  backfillEntryType().catch(() => {});
  // v0.26：首次安装打开欢迎页（引导配置免费大模型 Key）；更新不打扰
  if (details.reason === 'install') chrome.tabs.create({ url: 'welcome/welcome.html' }).catch(() => {});
});
chrome.runtime.onStartup.addListener(refreshBadge);

// 存量回填（v0.24）：老词条没有 entryType——按内容推断补写。
// 老的"学习点＋/对照＋"词条识别标记：释义只有一条且词性是 搭配/对照（savePoint 专属写入路径）
async function backfillEntryType() {
  const all = await getAllWords(true);
  for (const w of all) {
    if (w.entryType) continue;
    const pos = w.senses?.[0]?.pos;
    w.entryType = (w.senses?.length === 1 && (pos === '搭配' || pos === '对照'))
      ? 'point'
      : inferEntryType(w.word, w.lang);
    w.updatedAt = w.updatedAt || Date.now(); // 不刷新 updatedAt：回填不该改变合并仲裁的新旧关系
    await putWord(w);
  }
}

// ---------- 消息路由 ----------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg, sender)
    .then(sendResponse)
    .catch(err => sendResponse({ error: String(err?.message || err) }));
  return true; // 异步响应
});

async function handle(msg, sender) {
  switch (msg.type) {
    case 'translate': {
      return handleTranslate(msg.payload, sender.tab);
    }

    case 'savePoint': {
      // 学习点（搭配/句型）或第二语言对照表达，一键入生词库
      const { text, note, lang, phonetic, pos, sentence } = msg.payload || {};
      const lemma = String(text || '').toLowerCase().trim();
      if (!lemma) return { ok: false };
      // 语境与划词入库同构：来源句 + 页面链接，复习卡片上才能显示"来源"
      const context = {
        sentence: String(sentence || ''),
        url: sender.tab?.url || '',
        title: sender.tab?.title || '',
        ts: Date.now(),
      };
      const existing = await getWord(lemma);
      if (existing) {
        if (existing.deletedAt) existing.deletedAt = null; // 复活
        existing.queryCount += 1;
        existing.updatedAt = Date.now();
        if (context.sentence && !(existing.contexts || []).some(c => c.sentence === context.sentence)) {
          existing.contexts = [context, ...(existing.contexts || [])].slice(0, 10);
        }
        await putWord(existing);
      } else {
        const entry = newEntry(lemma, lang || 'en');
        entry.entryType = 'point'; // 学习点：与单词/短语区分，复习筛选与统计可用
        entry.senses = [{ pos: pos || '搭配', meaning: String(note || '') }];
        entry.translation = String(note || '');
        entry.phonetic = String(phonetic || '');
        entry.queryCount = 1;
        entry.contexts = (context.sentence || context.url) ? [context] : [];
        await putWord(entry);
      }
      refreshBadge();
      return { ok: true };
    }

    case 'importWords': {
      // 批量导入词表：已在库的词跳过（保住学习进度），墓碑词复活；语言按内容自动识别
      const list = Array.isArray(msg.entries) ? msg.entries.slice(0, 10000) : [];
      const settings = await getSettings();
      let added = 0, skipped = 0;
      for (const item of list) {
        const lemma = String(item?.word || '').toLowerCase().trim();
        if (!lemma || lemma.length > 100) { skipped++; continue; }
        const existing = await getWord(lemma);
        if (existing) {
          if (existing.deletedAt) { // 导回被删的词 → 复活
            existing.deletedAt = null;
            existing.updatedAt = Date.now();
            await putWord(existing);
          }
          skipped++;
          continue;
        }
        const detected = detectLang(lemma);
        const entry = newEntry(lemma, detected !== 'other' ? detected : (settings.targetLang || 'en'));
        entry.phonetic = String(item?.phonetic || '');
        entry.translation = String(item?.translation || '');
        if (entry.translation) entry.senses = [{ pos: '', meaning: entry.translation }];
        entry.queryCount = 1;
        entry.starred = !!settings.autoStar; // 与划词入库一致：仅新词生效
        await putWord(entry);
        added++;
      }
      refreshBadge();
      return { ok: true, added, skipped };
    }

    case 'exportAll': {
      // 完整备份：词条（含墓碑）+ 设置 + 复习打卡 + 查询流水，一个 JSON 全带走
      const [settings, { reviewLog }, words, queryLog] = await Promise.all([
        getSettings(),
        chrome.storage.local.get('reviewLog'),
        getAllWords(true),
        getAllQueryLog(),
      ]);
      // format/formatVersion：生态中性格式名（v0.27），任何 agent 读文件头即可识别；app/backupVersion 保留向后兼容
      return { app: 'wordpal', format: 'wordpal-learning-data', formatVersion: 1, backupVersion: 1, exportedAt: Date.now(), settings, reviewLog: reviewLog || {}, words, queryLog };
    }

    case 'importAll': {
      // 恢复备份：词条按 mergeEntry 合并（较新优先，进度不回退）；设置覆盖；打卡按日取大值；查询流水 word+at 去重
      const data = msg.data;
      if (data?.app !== 'wordpal' || !Array.isArray(data.words)) return { ok: false, reason: 'not-backup' };
      let added = 0, merged = 0;
      for (const w of data.words.slice(0, 50000)) {
        if (typeof w?.word !== 'string' || !w.word) continue;
        const existing = await getWord(w.word);
        if (existing) { await putWord(mergeEntry(existing, w)); merged++; }
        else { await putWord(w); added++; }
      }
      let settingsRestored = false;
      if (data.settings && typeof data.settings === 'object') {
        const cur = await getSettings();
        await chrome.storage.local.set({ settings: { ...cur, ...data.settings } });
        settingsRestored = true;
      }
      if (data.reviewLog && typeof data.reviewLog === 'object') {
        const { reviewLog } = await chrome.storage.local.get('reviewLog');
        const log = reviewLog || {};
        for (const [day, n] of Object.entries(data.reviewLog)) {
          if (typeof n === 'number') log[day] = Math.max(log[day] || 0, n);
        }
        await chrome.storage.local.set({ reviewLog: log });
      }
      let logsAdded = 0;
      if (Array.isArray(data.queryLog)) {
        logsAdded = await importQueryLog(data.queryLog.slice(0, 200000)).catch(() => 0);
      }
      refreshBadge();
      return { ok: true, added, merged, settingsRestored, logsAdded };
    }

    case 'starWord': {
      const w = String(msg.word || '').toLowerCase();
      const entry = await getWord(w);
      if (!entry) return { ok: false, reason: 'not-found' };
      entry.starred = !entry.starred;
      entry.updatedAt = Date.now();
      await putWord(entry);
      return { ok: true, starred: entry.starred };
    }

    case 'getDue': {
      const now = Date.now();
      const [{ reviewLog }, dueCount, stats] = await Promise.all([
        chrome.storage.local.get('reviewLog'),
        countDue(now),
        countByStatus(),
      ]);
      const log = reviewLog || {};
      return {
        dueCount,
        ...stats,
        todayReviewed: log[dateKey(new Date())] || 0,
        streak: calcStreak(log),
      };
    }

    case 'getDueWords': {
      const settings = await getSettings();
      const words = await getDueWords(Date.now(), settings.dailyReviewLimit);
      // 收藏的优先，其次查询次数多的（顽固词优先）
      words.sort((a, b) => (b.starred - a.starred) || (b.queryCount - a.queryCount));
      return words;
    }

    case 'review': {
      const entry = await getWord(String(msg.word || '').toLowerCase());
      if (!entry) return { ok: false };
      const updated = applyReview(entry, msg.quality);
      await putWord(updated);
      await bumpReviewLog(); // 打卡：今天复习数 +1
      refreshBadge();
      return { ok: true, entry: updated };
    }

    case 'listWords': {
      const all = await getAllWords();
      const q = String(msg.query || '').toLowerCase();
      const filtered = q
        ? all.filter(w => w.word.includes(q) || (w.translation || '').includes(q))
        : all;
      filtered.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
      return filtered;
    }

    case 'deleteWord': {
      await deleteWord(String(msg.word || '').toLowerCase());
      refreshBadge();
      return { ok: true };
    }

    // 词条详情（单词本点词查看）：词条 + 该词全部查询流水（新的在前）
    case 'getWordDetail': {
      const w = String(msg.word || '').toLowerCase();
      const [entry, logs] = await Promise.all([getWord(w), getQueryLogFor(w)]);
      return { entry: entry || null, logs: logs || [] };
    }

    case 'fetchAudio': {
      // 代抓发音音频 → base64 dataURL。content script 直接播跨域音频会被页面 CSP（如 github 的 media-src）
      // 拦截；Service Worker 有 host_permissions 不受页面 CSP 限制，抓回 dataURL 给 content 播放
      try {
        const url = String(msg.url || '');
        if (!/^https:\/\//.test(url)) return { ok: false };
        const resp = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (!resp.ok) return { ok: false };
        const buf = await resp.arrayBuffer();
        if (!buf.byteLength || buf.byteLength > 2 * 1024 * 1024) return { ok: false }; // 发音文件不应超 2MB
        const bytes = new Uint8Array(buf);
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
          bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        }
        const mime = (resp.headers.get('content-type') || 'audio/mpeg').split(';')[0];
        return { ok: true, dataUrl: `data:${mime};base64,${btoa(bin)}` };
      } catch {
        return { ok: false }; // 播放链还有下一级兜底，失败静默
      }
    }

    case 'getVocabForMark': {
      // 本页生词标记的数据包：英语有效词条的 词→(查询数, 状态)，紧凑传输
      const all = await getAllWords();
      const out = {};
      for (const w of all) {
        if (w.deletedAt || w.lang !== 'en' || !(w.translation || w.senses?.length)) continue;
        out[w.word] = [w.queryCount || 0, w.status || 'new'];
      }
      return out;
    }

    case 'getSettings':
      return getSettings();

    case 'getProfile': {
      // 学习画像（v0.27）：全本地统计出数据对象 + Markdown，options 页打开时现算
      const [words, queryLog, { reviewLog }] = await Promise.all([
        getAllWords(),
        getAllQueryLog(),
        chrome.storage.local.get('reviewLog'),
      ]);
      const profile = buildProfile({ words, queryLog, reviewLog: reviewLog || {} });
      return { profile, markdown: profileMarkdown(profile) };
    }

    case 'getAgentData': {
      // Agent 迁移包数据（v0.27.1）：与 exportAll 同源，但绝不带 settings——API Key 不出本地
      // 保留 app/backupVersion 字段：文末 JSON 单独保存后可直接走「恢复备份」导回
      const [words, queryLog, { reviewLog }] = await Promise.all([
        getAllWords(true),
        getAllQueryLog(),
        chrome.storage.local.get('reviewLog'),
      ]);
      const profile = buildProfile({ words, queryLog, reviewLog: reviewLog || {} });
      return {
        data: { app: 'wordpal', format: 'wordpal-learning-data', formatVersion: 1, backupVersion: 1, exportedAt: Date.now(), reviewLog: reviewLog || {}, words, queryLog },
        profileMd: profileMarkdown(profile),
      };
    }

    case 'openOptions':
      // 卡片上的"配置 Key"提示跳转设置页（content script 无权直接开）
      await chrome.runtime.openOptionsPage();
      return { ok: true };

    case 'setSettings': {
      const cur = await getSettings();
      const next = { ...cur, ...msg.settings };
      await chrome.storage.local.set({ settings: next });
      return next;
    }

    default:
      return { error: 'unknown message type' };
  }
}
