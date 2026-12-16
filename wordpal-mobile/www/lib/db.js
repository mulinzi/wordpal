// IndexedDB 薄封装：生词库（store: words, keyPath: word）+ 查询流水（store: queryLog, 自增 id）
// 同步设计：删除 = 软删除（deletedAt tombstone），按设置保留期物理清理（默认永久）
// queryLog：每次查询的流水（时间/来源），供数据分析与 agent 上下文；每词轮转保留最近 50 条，超 1 年物理清理
const DB_NAME = 'wordpal';
const DB_VERSION = 2;
const STORE = 'words';
const LOG_STORE = 'queryLog';

// queryLog 轮转策略
export const LOG_PER_WORD = 50;        // 每个词最多保留的查询记录数
export const LOG_MAX_AGE_DAYS = 365;   // 超过该天数的记录物理清理

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'word' });
        store.createIndex('nextReviewAt', 'nextReviewAt', { unique: false });
        store.createIndex('status', 'status', { unique: false });
      }
      if (!db.objectStoreNames.contains(LOG_STORE)) {
        const log = db.createObjectStore(LOG_STORE, { keyPath: 'id', autoIncrement: true });
        log.createIndex('byWord', 'word', { unique: false });
        log.createIndex('byAt', 'at', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function toPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function store(mode) {
  const db = await openDB();
  return db.transaction(STORE, mode).objectStore(STORE);
}

export async function getWord(word) {
  return toPromise((await store('readonly')).get(word));
}

export async function putWord(entry) {
  return toPromise((await store('readwrite')).put(entry));
}

// 软删除：打 tombstone，让删除操作能同步到其他设备
export async function deleteWord(word) {
  const existing = await getWord(word);
  const tombstone = existing
    ? { ...existing, deletedAt: Date.now(), updatedAt: Date.now() }
    : { word, deletedAt: Date.now(), updatedAt: Date.now() };
  return putWord(tombstone);
}

// 物理删除（仅用于 tombstone 清理）
export async function hardDelete(word) {
  return toPromise((await store('readwrite')).delete(word));
}

// 默认过滤 tombstone；同步场景传 includeDeleted=true 拿全量
export async function getAllWords(includeDeleted = false) {
  const all = await toPromise((await store('readonly')).getAll());
  return includeDeleted ? all : all.filter(w => !w.deletedAt);
}

// 到期词条：nextReviewAt <= now，按到期时间升序，跳过 tombstone
export async function getDueWords(now, limit = 50) {
  const s = await store('readonly');
  const range = IDBKeyRange.upperBound(now);
  const req = s.index('nextReviewAt').openCursor(range);
  return new Promise((resolve, reject) => {
    const out = [];
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor && out.length < limit) {
        if (!cursor.value.deletedAt) out.push(cursor.value);
        cursor.continue();
      } else {
        resolve(out);
      }
    };
    req.onerror = () => reject(req.error);
  });
}

export async function countDue(now) {
  const due = await getDueWords(now, 10000);
  return due.length;
}

export async function countByStatus() {
  const all = await getAllWords();
  const stats = { total: all.length, mastered: 0, starred: 0, learning: 0 };
  for (const w of all) {
    if (w.status === 'mastered') stats.mastered++;
    if (w.starred) stats.starred++;
    if (w.status === 'learning' || w.status === 'review') stats.learning++;
  }
  return stats;
}

// 物理清理过期 tombstone。ttlDays<=0 表示永久保留（默认），不做任何清理
export async function cleanupTombstones(ttlDays = 0) {
  if (!ttlDays || ttlDays <= 0) return 0;
  const all = await getAllWords(true);
  const cutoff = Date.now() - ttlDays * 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const w of all) {
    if (w.deletedAt && w.deletedAt < cutoff) {
      await hardDelete(w.word);
      removed++;
    }
  }
  return removed;
}

// ---------- 查询流水（queryLog） ----------

// 纯函数：过滤出本地没有的日志条目（按 word+at 去重），供导入合并用
export function diffQueryLog(existing, incoming) {
  const seen = new Set(existing.map(e => `${e.word}|${e.at}`));
  return (incoming || []).filter(e =>
    e && typeof e.word === 'string' && e.word &&
    typeof e.at === 'number' && !seen.has(`${e.word}|${e.at}`));
}

// 纯函数：轮转计划——按词分组，超过 cap 的词返回最旧的待删条目（新旧的交界保持"留新删旧"）
export function planRotation(items, cap = LOG_PER_WORD) {
  const byWord = new Map();
  for (const it of items) {
    if (!byWord.has(it.word)) byWord.set(it.word, []);
    byWord.get(it.word).push(it);
  }
  const toDelete = [];
  for (const arr of byWord.values()) {
    if (arr.length > cap) {
      arr.sort((a, b) => a.at - b.at);
      toDelete.push(...arr.slice(0, arr.length - cap));
    }
  }
  return toDelete;
}

async function logStore(mode) {
  const db = await openDB();
  return db.transaction(LOG_STORE, mode).objectStore(LOG_STORE);
}

// 记录一次查询。item: {word, at, url?, sentence?, lang?}。失败不抛给调用方（日志永不应拖垮主流程）
export async function logQuery(item) {
  const s = await logStore('readwrite');
  await toPromise(s.add({
    word: item.word, at: item.at,
    url: item.url || '', sentence: item.sentence || '', lang: item.lang || '',
  }));
  const all = await toPromise(s.index('byWord').getAll(item.word));
  for (const d of planRotation(all)) {
    if (d.id != null) await toPromise(s.delete(d.id));
  }
}

// 导出用：全量日志，剥离设备本地的自增 id
export async function getAllQueryLog() {
  const all = await toPromise((await logStore('readonly')).getAll());
  return all.map(({ id, ...rest }) => rest);
}

// 词条详情用：单个词的查询流水，新的在前，剥离本地自增 id
export async function getQueryLogFor(word) {
  const all = await toPromise((await logStore('readonly')).index('byWord').getAll(word));
  all.sort((a, b) => b.at - a.at);
  return all.map(({ id, ...rest }) => rest);
}

// 导入合并：word+at 去重后写入，再按词轮转。返回新增条数
export async function importQueryLog(entries) {
  const s = await logStore('readwrite');
  const existing = await toPromise(s.getAll());
  const fresh = diffQueryLog(existing, entries);
  for (const f of fresh) {
    await toPromise(s.add({ word: f.word, at: f.at, url: f.url || '', sentence: f.sentence || '', lang: f.lang || '' }));
  }
  if (fresh.length) {
    const all = await toPromise(s.getAll());
    for (const d of planRotation(all)) {
      if (d.id != null) await toPromise(s.delete(d.id));
    }
  }
  return fresh.length;
}

// 物理清理超龄日志（默认 1 年）
export async function pruneQueryLog(maxAgeDays = LOG_MAX_AGE_DAYS) {
  if (!maxAgeDays || maxAgeDays <= 0) return 0;
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  const s = await logStore('readwrite');
  const range = IDBKeyRange.upperBound(cutoff);
  const req = s.index('byAt').openCursor(range);
  let removed = 0;
  return new Promise((resolve, reject) => {
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        cursor.delete();
        removed++;
        cursor.continue();
      } else {
        resolve(removed);
      }
    };
    req.onerror = () => reject(req.error);
  });
}
