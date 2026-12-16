// SM-2 间隔重复算法（Anki 经典算法的简化变体）
// quality: 0-5，UI 四档映射：不认识=1 / 模糊=3 / 记得=4 / 秒答=5
export const DAY = 24 * 60 * 60 * 1000;

// 词条类型推断：拉丁语系按空格分词（>1 词=短语），中日韩按字符数（>8=短语/片段）
export function inferEntryType(word, lang) {
  const t = String(word || '').trim();
  if (!t) return 'word';
  if (lang === 'ja' || lang === 'ko' || lang === 'zh') return [...t].length > 8 ? 'phrase' : 'word';
  return /\s/.test(t) ? 'phrase' : 'word';
}

export function newEntry(word, lang = 'en') {
  const now = Date.now();
  return {
    word,                       // 主键：小写规范化
    lang,                       // 学习语言：en | ja | ko | ...
    entryType: inferEntryType(word, lang), // word | phrase | point（学习点，savePoint 显式设置）
    phonetic: '',               // 英语=音标，日语=假名读音
    audioUrl: '',               // 真人发音录音 URL（词典源抓取；空则播放链回退有道/TTS）
    senses: [],                 // [{pos, meaning}]
    translation: '',
    contextMeaning: '',
    tip: '',
    contexts: [],               // [{sentence, url, title, ts}]，最多 10 条
    queryCount: 0,              // 查询频次：顽固词信号
    starred: false,
    firstSeenAt: now,
    lastSeenAt: now,
    // SM-2 状态
    easiness: 2.5,
    interval: 0,                // 天
    repetitions: 0,
    nextReviewAt: now,          // 新词立即可复习（同 Anki 新卡当天学）
    status: 'new',              // new | learning | review | mastered
    lastQuality: null,
    // 云同步钩子（为后续多设备互通预留）
    updatedAt: now,             // 任何字段变化都必须刷新
    deletedAt: null,            // 软删除 tombstone：删除也要同步到其他设备
  };
}

export function applyReview(entry, quality) {
  let { easiness, interval, repetitions } = entry;

  if (quality < 3) {
    repetitions = 0;
    interval = 1;
  } else {
    repetitions += 1;
    if (repetitions === 1) interval = 1;
    else if (repetitions === 2) interval = 3;
    else interval = Math.max(1, Math.round(interval * easiness));
  }

  easiness = Math.max(1.3, easiness + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02)));

  // 频次惩罚：查过 3 次以上还没记住的词，降低难度系数，多见几轮
  if (entry.queryCount >= 3 && repetitions < 3) {
    easiness = Math.min(easiness, 1.8);
  }

  const status = interval >= 21 ? 'mastered' : (quality < 3 ? 'learning' : 'review');

  return {
    ...entry,
    easiness: Math.round(easiness * 100) / 100,
    interval,
    repetitions,
    nextReviewAt: Date.now() + interval * DAY,
    status,
    lastQuality: quality,
    lastSeenAt: Date.now(),
    updatedAt: Date.now(),      // 同步钩子：复习进度变化也要同步
  };
}

// 多端冲突合并（本地优先架构的云端中转规则，三端共用同一逻辑）：
// 标量取 updatedAt 新的一方；queryCount 取 max；contexts 按 sentence+url 去重合并；
// starred 为 true 优先；deletedAt 非空且较新则删除生效
export function mergeEntry(local, remote) {
  if (!local) return remote;
  if (!remote) return local;

  const newer = (remote.updatedAt || 0) >= (local.updatedAt || 0) ? remote : local;
  const older = newer === remote ? local : remote;

  // tombstone：较新的一端标记了删除 → 删除生效
  if (newer.deletedAt) return { ...newer };

  // contexts 按 sentence+url 去重合并，新的在前，截断 10 条
  // （只有 url 没有原句的语境也保留——抓句失败的页面，复习卡至少能跳回来源）
  const seen = new Set();
  const contexts = [];
  for (const c of [...(newer.contexts || []), ...(older.contexts || [])]) {
    const key = `${c.sentence}|${c.url}`;
    if ((c.sentence || c.url) && !seen.has(key)) {
      seen.add(key);
      contexts.push(c);
    }
    if (contexts.length >= 10) break;
  }

  return {
    ...newer,
    deletedAt: null,
    queryCount: Math.max(local.queryCount || 0, remote.queryCount || 0),
    starred: local.starred || remote.starred,
    contexts,
    // 增量字段（后加的字段旧端可能没有）：非空优先，避免被旧端的空值冲掉
    entryType: newer.entryType || older.entryType || '',
    audioUrl: newer.audioUrl || older.audioUrl || '',
    second: newer.second || older.second || null, // 第二语言对照（v0.27.2 起随词条入库）
    firstSeenAt: Math.min(local.firstSeenAt || Infinity, remote.firstSeenAt || Infinity),
    lastSeenAt: Math.max(local.lastSeenAt || 0, remote.lastSeenAt || 0),
  };
}
