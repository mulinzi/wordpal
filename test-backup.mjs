// v0.22 备份/恢复合并逻辑测试：node test-backup.mjs
// 测的是 importAll 的核心决策（与 background.js 同逻辑）+ mergeEntry 的保进度语义
import { mergeEntry } from './wordpal/lib/sm2.js';

let pass = 0, fail = 0;
function t(name, cond) {
  if (cond) { pass++; console.log('✓', name); }
  else { fail++; console.error('✗', name); }
}

// 与 background.js importAll 的词条循环同逻辑（Map 模拟 IndexedDB）
function restoreWords(localMap, backupWords) {
  let added = 0, merged = 0;
  for (const w of backupWords.slice(0, 50000)) {
    if (typeof w?.word !== 'string' || !w.word) continue;
    const existing = localMap.get(w.word);
    if (existing) { localMap.set(w.word, mergeEntry(existing, w)); merged++; }
    else { localMap.set(w.word, w); added++; }
  }
  return { added, merged };
}

// 与 background.js importAll 的打卡合并同逻辑
function mergeReviewLog(local, backup) {
  const log = { ...local };
  for (const [day, n] of Object.entries(backup || {})) {
    if (typeof n === 'number') log[day] = Math.max(log[day] || 0, n);
  }
  return log;
}

function entry(over) {
  return {
    word: 'test', lang: 'en', phonetic: '/test/', senses: [{ pos: 'n.', meaning: '测试' }],
    translation: '测试', contextMeaning: '', tip: '', contexts: [],
    queryCount: 1, starred: false, firstSeenAt: 1000, lastSeenAt: 2000,
    easiness: 2.5, interval: 0, repetitions: 0, nextReviewAt: 2000,
    status: 'new', lastQuality: null, updatedAt: 2000, deletedAt: null,
    ...over,
  };
}

// 1. 全新恢复：SM-2 进度逐字段保留（这是 CSV 迁移丢失的东西）
{
  const local = new Map();
  const backup = [entry({
    word: 'stubborn', easiness: 1.8, interval: 9, repetitions: 4,
    nextReviewAt: 999999, status: 'review', lastQuality: 4,
    starred: true, queryCount: 7,
    contexts: [{ sentence: 'a stubborn bug', url: 'https://github.com/x', title: 't', ts: 1 }],
  })];
  const r = restoreWords(local, backup);
  const w = local.get('stubborn');
  t('全新恢复：added=1', r.added === 1 && r.merged === 0);
  t('全新恢复：SM-2 状态原样保留', w.easiness === 1.8 && w.interval === 9 && w.repetitions === 4 && w.nextReviewAt === 999999 && w.status === 'review');
  t('全新恢复：收藏/查询次数/语境保留', w.starred === true && w.queryCount === 7 && w.contexts.length === 1);
}

// 2. 本地比备份新 → 本地进度不被回退
{
  const local = new Map([['test', entry({ interval: 30, repetitions: 8, easiness: 2.6, updatedAt: 9000, queryCount: 2 })]]);
  const backup = [entry({ interval: 1, repetitions: 1, easiness: 2.1, updatedAt: 3000, queryCount: 5 })];
  const r = restoreWords(local, backup);
  const w = local.get('test');
  t('旧备份恢复：merged=1', r.merged === 1 && r.added === 0);
  t('旧备份恢复：进度不回退（interval/easiness 取新的本地）', w.interval === 30 && w.easiness === 2.6);
  t('旧备份恢复：queryCount 取 max', w.queryCount === 5);
}

// 3. 备份比本地新 → 备份赢（换电脑场景：新电脑上手动查过几次，再恢复主备份）
{
  const local = new Map([['test', entry({ interval: 1, updatedAt: 3000 })]]);
  const backup = [entry({ interval: 15, repetitions: 6, updatedAt: 9000 })];
  restoreWords(local, backup);
  t('新备份恢复：备份进度生效', local.get('test').interval === 15 && local.get('test').repetitions === 6);
}

// 4. contexts 按 sentence+url 去重合并，starred 任一为 true 则 true，firstSeenAt 取最早
{
  const ctxA = { sentence: 'hello world', url: 'https://a.com', title: '', ts: 1 };
  const ctxB = { sentence: 'bye world', url: 'https://b.com', title: '', ts: 2 };
  const local = new Map([['test', entry({ contexts: [ctxA], starred: false, firstSeenAt: 500, updatedAt: 9000 })]]);
  const backup = [entry({ contexts: [ctxA, ctxB], starred: true, firstSeenAt: 100, updatedAt: 3000 })];
  restoreWords(local, backup);
  const w = local.get('test');
  t('合并：语境去重（A 只出现一次，B 并入）', w.contexts.length === 2 && new Set(w.contexts.map(c => c.sentence)).size === 2);
  t('合并：starred 任一为真则真', w.starred === true);
  t('合并：firstSeenAt 取最早', w.firstSeenAt === 100);
}

// 5. 备份里较新的墓碑 → 删除生效（删过的词不会因恢复诈尸）
{
  const local = new Map([['test', entry({ updatedAt: 3000 })]]);
  const backup = [entry({ deletedAt: 8000, updatedAt: 8000 })];
  restoreWords(local, backup);
  t('墓碑合并：较新删除生效', local.get('test').deletedAt === 8000);
}

// 6. 备份里的旧墓碑，本地词更新且活着 → 词保持活着
{
  const local = new Map([['test', entry({ updatedAt: 9000 })]]);
  const backup = [entry({ deletedAt: 3000, updatedAt: 3000 })];
  restoreWords(local, backup);
  t('墓碑合并：旧墓碑不覆盖活着的新词', local.get('test').deletedAt === null);
}

// 7. 打卡记录按日取大值
{
  const log = mergeReviewLog({ '2026-09-01': 5, '2026-09-03': 2 }, { '2026-09-01': 3, '2026-09-02': 7 });
  t('打卡合并：按日取 max 且并集', log['2026-09-01'] === 5 && log['2026-09-02'] === 7 && log['2026-09-03'] === 2);
}

// 8. 非法输入防护
{
  const local = new Map();
  const r = restoreWords(local, [{ word: '' }, { word: 123 }, null, { word: 'ok' }]);
  t('恢复跳过无效词条', r.added === 1 && local.has('ok'));
  const isBackup = (d) => d?.app === 'wordpal' && Array.isArray(d?.words);
  t('备份文件校验：拒绝非备份 JSON', !isBackup({ foo: 1 }) && !isBackup(null) && isBackup({ app: 'wordpal', words: [] }));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
