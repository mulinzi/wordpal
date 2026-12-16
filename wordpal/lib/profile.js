// WordPal 学习画像（v0.27）：全本地统计，零网络零 token。
// buildProfile 出数据对象（options 页渲染用），profileMarkdown 出 Markdown（下载/喂给 AI 用）。
// 纯函数、无 chrome API——可单测，background 与未来的 App 端共用。

const STATUS_LABEL = { new: '新词', learning: '学习中', review: '复习中', mastered: '已掌握' };
const LANG_LABEL = { en: '英语', ja: '日语', ko: '韩语' };

function hostnameOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); }
  catch { return ''; }
}

function dateKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// 与 background.js calcStreak 同规则：今天没复习不算断签（从昨天往前数）
function calcStreak(log, now) {
  let streak = 0;
  const d = new Date(now);
  if (!log[dateKey(d)]) d.setDate(d.getDate() - 1);
  while (log[dateKey(d)]) {
    streak++;
    d.setDate(d.getDate() - 1);
  }
  return streak;
}

export function buildProfile({ words = [], queryLog = [], reviewLog = {}, now = Date.now() }) {
  const live = words.filter(w => !w.deletedAt);

  const byStatus = {};
  const byLang = {};
  for (const w of live) {
    const st = w.status || 'new';
    byStatus[st] = (byStatus[st] || 0) + 1;
    const lg = w.lang || 'en';
    byLang[lg] = (byLang[lg] || 0) + 1;
  }

  // 顽固词：查过 3 次以上还没掌握的，按查询次数排序
  const stubborn = live
    .filter(w => (w.queryCount || 0) >= 3 && w.status !== 'mastered')
    .sort((a, b) => (b.queryCount || 0) - (a.queryCount || 0))
    .slice(0, 20)
    .map(w => ({ word: w.word, queryCount: w.queryCount, translation: w.translation || '' }));

  // 常读领域：全部语境记录的来源域名直方图
  const dom = {};
  for (const w of live) {
    for (const c of w.contexts || []) {
      const h = hostnameOf(c.url);
      if (h) dom[h] = (dom[h] || 0) + 1;
    }
  }
  const domTotal = Object.values(dom).reduce((a, b) => a + b, 0);
  const domains = Object.entries(dom)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([host, count]) => ({ host, count, pct: domTotal ? Math.round((count / domTotal) * 100) : 0 }));

  // 最近遇见的词
  const recent = [...live]
    .sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0))
    .slice(0, 20)
    .map(w => ({ word: w.word, translation: w.translation || '', lang: w.lang || 'en' }));

  // 近 30 天活跃：查询流水算查词，reviewLog 算复习
  const DAY = 86400000;
  const d30 = now - 30 * DAY;
  const log30 = queryLog.filter(q => q && q.at >= d30);
  const activeDays30 = new Set(log30.map(q => dateKey(new Date(q.at)))).size;
  const k30 = dateKey(new Date(d30));
  const reviewed30 = Object.entries(reviewLog)
    .filter(([k]) => k >= k30)
    .reduce((a, [, n]) => a + (typeof n === 'number' ? n : 0), 0);

  return {
    generatedAt: now,
    total: live.length,
    byStatus,          // { new, learning, review, mastered }
    byLang,            // { en, ja, ko }
    stubborn,          // [{ word, queryCount, translation }] ≤20
    domains,           // [{ host, count, pct }] ≤6
    recent,            // [{ word, translation, lang }] ≤20
    queries30: log30.length,
    activeDays30,
    reviewed30,
    streak: calcStreak(reviewLog, now),
  };
}

function statusLine(byStatus) {
  const order = ['learning', 'review', 'mastered', 'new'];
  return order
    .filter(k => byStatus[k])
    .map(k => `${STATUS_LABEL[k]} ${byStatus[k]}`)
    .join(' · ') || '暂无';
}

function langLine(byLang) {
  return Object.entries(byLang)
    .map(([k, n]) => `${LANG_LABEL[k] || k} ${n}`)
    .join(' / ');
}

export function profileMarkdown(p) {
  const date = new Date(p.generatedAt).toLocaleDateString('zh-CN');
  const L = [];
  L.push(`# WordPal 学习画像 · ${date}`);
  L.push('');
  L.push('> 由 WordPal 词伴在本地生成的学习统计（不含 API Key 等敏感信息）。');
  L.push('> 完整词库数据见配套备份 JSON——格式 `wordpal-learning-data` v1，字段说明见仓库 docs/DATA.md。');
  L.push('');
  L.push('## 概览');
  L.push(`- 总词量 ${p.total}（${statusLine(p.byStatus)}）`);
  L.push(`- 语言：${langLine(p.byLang)}`);
  L.push(`- 近 30 天：查词 ${p.queries30} 次（活跃 ${p.activeDays30} 天）· 复习 ${p.reviewed30} 次 · 连续复习 ${p.streak} 天`);
  L.push('');
  L.push('## 常读领域（划词来源域名分布 → 当前学习语境）');
  if (p.domains.length) {
    L.push(p.domains.map(d => `${d.host} ${d.pct}%`).join(' · '));
  } else {
    L.push('暂无——开始划词后，这里会记录你在哪些网站学英语');
  }
  L.push('');
  L.push(`## 顽固词 Top ${p.stubborn.length}（查过 3 次以上还没掌握）`);
  if (p.stubborn.length) {
    for (const w of p.stubborn) L.push(`- ${w.word} ×${w.queryCount}${w.translation ? ` — ${w.translation}` : ''}`);
  } else {
    L.push('暂无');
  }
  L.push('');
  L.push('## 最近在看的新词');
  if (p.recent.length) {
    for (const w of p.recent) L.push(`- ${w.word}${w.translation ? ` — ${w.translation}` : ''}`);
  } else {
    L.push('暂无');
  }
  L.push('');
  return L.join('\n');
}
