// WordPal 手机复习端：复习流 + 备份导入导出（与电脑扩展同一格式互通）
// 复用扩展的纯 JS 核心：lib/db.js（IndexedDB）、lib/sm2.js（SM-2 + mergeEntry）
import { getWord, putWord, getAllWords, getDueWords, countDue, getAllQueryLog, importQueryLog } from './lib/db.js';
import { applyReview, mergeEntry } from './lib/sm2.js';

const $ = id => document.getElementById(id);
const Cap = window.Capacitor;
const isNative = !!Cap?.isNativePlatform?.();
const DAILY_LIMIT = 50;

// ---------- 设置与打卡（localStorage） ----------

const store = {
  get reviewLog() { try { return JSON.parse(localStorage.getItem('reviewLog') || '{}'); } catch { return {}; } },
  set reviewLog(v) { localStorage.setItem('reviewLog', JSON.stringify(v)); },
  get autoSpeak() { return localStorage.getItem('autoSpeak') !== '0'; },
  set autoSpeak(v) { localStorage.setItem('autoSpeak', v ? '1' : '0'); },
  get notifyReview() { return localStorage.getItem('notifyReview') !== '0'; },   // 送词通知，默认开
  set notifyReview(v) { localStorage.setItem('notifyReview', v ? '1' : '0'); },
  get pushedToday() { try { return JSON.parse(localStorage.getItem('pushedToday') || '{}'); } catch { return {}; } },
  set pushedToday(v) { localStorage.setItem('pushedToday', JSON.stringify(v)); },
  get notifyTimes() {  // 送词时段，默认 4 次；用户可在首页改
    try {
      const t = JSON.parse(localStorage.getItem('notifyTimes'));
      if (Array.isArray(t) && t.length && t.every(x => Number.isInteger(x?.h) && Number.isInteger(x?.m))) return t;
    } catch { /* 落入默认 */ }
    return [{ h: 9, m: 30 }, { h: 12, m: 30 }, { h: 18, m: 30 }, { h: 21, m: 30 }];
  },
  set notifyTimes(v) { localStorage.setItem('notifyTimes', JSON.stringify(v)); },
};

function dateKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function bumpReviewLog() {
  const log = store.reviewLog;
  const key = dateKey(new Date());
  log[key] = (log[key] || 0) + 1;
  store.reviewLog = log;
}

// 连续复习天数：今天没复习不算断签（与扩展同规则）
function calcStreak(log) {
  let streak = 0;
  const d = new Date();
  if (!log[dateKey(d)]) d.setDate(d.getDate() - 1);
  while (log[dateKey(d)]) { streak++; d.setDate(d.getDate() - 1); }
  return streak;
}

// ---------- 朗读 ----------

const TTS_LANG = { en: 'en-US', ja: 'ja-JP', ko: 'ko-KR' };
function speak(text, lang) {
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = TTS_LANG[lang] || 'en-US';
    u.rate = 0.95;
    speechSynthesis.speak(u);
  } catch { /* 无 TTS 环境时静默 */ }
}

// 单词发音链：词条自带真人录音（电脑端查词时词典抓取，随备份同步过来）→
// 有道录音（英语，免费且国内可达）→ 系统 TTS 兜底。
// 这是"手机上发音听不清"的修复：国产 ROM 的英文 TTS 语音包质量差，真人录音稳定清晰
async function speakWord(w) {
  if (!w) return;
  const urls = [];
  if (w.audioUrl) urls.push(w.audioUrl.startsWith('//') ? 'https:' + w.audioUrl : w.audioUrl);
  if ((w.lang || 'en') === 'en') {
    urls.push(`https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(w.word)}&type=2`);
  }
  for (const u of urls) {
    try { await new Audio(u).play(); return; } catch { /* 试播放链下一级 */ }
  }
  speak(w.word, w.lang);
}

// ---------- 首页 ----------

async function renderHome() {
  const [all, due] = await Promise.all([getAllWords(), countDue(Date.now())]);
  const log = store.reviewLog;
  $('dueNum').textContent = due;
  $('streakLine').textContent =
    `词库共 ${all.length} 词 · 今天已复习 ${log[dateKey(new Date())] || 0} 词 · 连续 ${calcStreak(log)} 天`;
  $('btnStart').disabled = due === 0;
  $('btnStart').textContent = due === 0 ? '今天没有到期单词' : `开始复习（${Math.min(due, DAILY_LIMIT)} 词）`;
  $('autoSpeak').checked = store.autoSpeak;
  $('notifyReview').checked = store.notifyReview;
  loadNotifyTimeInputs();
  show('home');
}

function show(name) {
  for (const s of ['home', 'review', 'done']) $(s).classList.toggle('hidden', s !== name);
}

// ---------- 复习流 ----------

let session = [];  // 本次到期词条
let idx = 0;
let flipped = false;

const LANG_BADGE = { en: 'EN', ja: '日', ko: '韩' };

async function startReview() {
  session = await getDueWords(Date.now(), DAILY_LIMIT);
  // 收藏优先，其次查询次数多的（顽固词），与扩展同规则
  session.sort((a, b) => (b.starred - a.starred) || (b.queryCount - a.queryCount));
  if (!session.length) return;
  idx = 0;
  renderCard();
  show('review');
}

function renderCard() {
  const w = session[idx];
  flipped = false;
  $('progress').textContent = `第 ${idx + 1} / ${session.length} 个`;
  $('wcBadges').innerHTML =
    (LANG_BADGE[w.lang] ? `<span class="lang-badge">${LANG_BADGE[w.lang]}</span>` : '') +
    (w.origin === 'reverse' ? '<span class="origin-badge">反</span>' : '') +
    (w.starred ? '<span style="color:#f5c518">★</span>' : '');
  $('wcWord').textContent = w.word;
  $('wcPhonetic').textContent = w.phonetic || '';
  // 原句与来源独立取：抓句失败的词条没有原句，但来源页标题/URL 照常显示
  const srcS = (w.contexts || []).find(c => c.sentence);
  const srcU = (w.contexts || []).find(c => c.url);
  $('wcSrc').textContent = srcU ? `来源：${srcU.title || srcU.url}` : '';
  $('wcSenses').innerHTML = (w.senses?.length
    ? w.senses.map(s => `<div class="wc-sense">${s.pos ? `<span class="pos">${esc(s.pos)}</span>` : ''}${esc(s.meaning)}</div>`).join('')
    : `<div class="wc-sense">${esc(w.translation || '—')}</div>`);
  toggleSec('secCtxMeaning', w.contextMeaning, 'wcCtxMeaning');
  toggleSec('secTip', w.tip, 'wcTip');
  $('secCtx').classList.toggle('hidden', !srcS?.sentence);
  if (srcS?.sentence) $('wcCtx').textContent = `“${srcS.sentence}”`;
  $('wcBack').classList.add('hidden');
  $('grades').classList.add('hidden');
  $('flipZone').classList.remove('hidden');
}

function toggleSec(secId, val, valId) {
  $(secId).classList.toggle('hidden', !val);
  if (val) $(valId).textContent = val;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function flip() {
  if (flipped) return;
  flipped = true;
  $('wcBack').classList.remove('hidden');
  $('grades').classList.remove('hidden');
  $('flipZone').classList.add('hidden');
  if (store.autoSpeak) speakWord(session[idx]);
}

async function grade(q) {
  const w = session[idx];
  await putWord(applyReview(w, q));  // applyReview 内部会刷新 updatedAt，保证传回电脑后按"较新"合并
  bumpReviewLog();
  idx++;
  if (idx < session.length) {
    renderCard();
  } else {
    $('doneText').textContent = `本次复习完成，共 ${session.length} 个词`;
    $('doneSub').textContent = '记得导出备份传回电脑，进度会按"较新优先"合并';
    show('done');
    renderHomeStatsOnly();
    scheduleWordNotifications();
  }
}

// 只刷新数字，不切屏
async function renderHomeStatsOnly() {
  const [all, due] = await Promise.all([getAllWords(), countDue(Date.now())]);
  const log = store.reviewLog;
  $('dueNum').textContent = due;
  $('streakLine').textContent =
    `词库共 ${all.length} 词 · 今天已复习 ${log[dateKey(new Date())] || 0} 词 · 连续 ${calcStreak(log)} 天`;
}

// ---------- 导入（电脑端备份 JSON，格式与扩展 v0.22 一致） ----------

async function importBackup(data) {
  if (data?.app !== 'wordpal' || !Array.isArray(data.words)) {
    return alert('这不是 WordPal 的备份文件');
  }
  let added = 0, merged = 0;
  for (const w of data.words.slice(0, 50000)) {
    if (typeof w?.word !== 'string' || !w.word) continue;
    const existing = await getWord(w.word);
    if (existing) { await putWord(mergeEntry(existing, w)); merged++; }
    else { await putWord(w); added++; }
  }
  // 打卡记录：按日取大值
  if (data.reviewLog && typeof data.reviewLog === 'object') {
    const log = store.reviewLog;
    for (const [day, n] of Object.entries(data.reviewLog)) {
      if (typeof n === 'number') log[day] = Math.max(log[day] || 0, n);
    }
    store.reviewLog = log;
  }
  if (typeof data.settings?.reviewAutoSpeak === 'boolean') {
    store.autoSpeak = data.settings.reviewAutoSpeak;
  }
  // 查询流水：word+at 去重合并（旧格式备份无此字段则跳过）
  let logsAdded = 0;
  if (Array.isArray(data.queryLog)) {
    logsAdded = await importQueryLog(data.queryLog.slice(0, 200000)).catch(() => 0);
  }
  alert(`导入完成：新增 ${added} 个词条，合并更新 ${merged} 个${logsAdded ? `，查询记录 ${logsAdded} 条` : ''}`);
  renderHome();
  scheduleWordNotifications();
}

// ---------- 导出（同一 JSON 格式，电脑端「恢复备份」可读） ----------

async function exportBackup() {
  const [words, queryLog] = await Promise.all([getAllWords(true), getAllQueryLog()]); // 含墓碑，与扩展一致
  const data = {
    app: 'wordpal', backupVersion: 1, exportedAt: Date.now(),
    settings: { reviewAutoSpeak: store.autoSpeak },
    reviewLog: store.reviewLog,
    words, queryLog,
  };
  const filename = `wordpal-backup-${new Date().toISOString().slice(0, 10)}.json`;
  const json = JSON.stringify(data);

  const FS = Cap?.Plugins?.Filesystem;
  if (isNative && FS) {
    try {
      const r = await FS.writeFile({ path: filename, data: json, directory: 'DOCUMENTS', recursive: true });
      alert(`已保存到手机：${r.uri}\n把这个文件传回电脑，在扩展设置页「恢复备份」即可合并进度`);
      return;
    } catch (e) { /* 落入浏览器下载兜底 */ }
  }
  const blob = new Blob([json], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------- 通知即复习（每日送词上门：通知只展示单词，零认知负担；点一下直接翻到该词卡片，在 App 内评分） ----------

const NOTIFY_BASE_ID = 100;
const NOTIFY_MAX_SLOTS = 8; // 取消时按上限清，覆盖历史遗留的时段数

// 监听通知点击（App 启动时调一次）。actionId 'tap' = 点了通知本体
function registerNotificationTap(LN) {
  try {
    LN.addListener('localNotificationActionPerformed', e => {
      if (e.actionId !== 'tap') return;
      const word = e.notification?.extra?.word;
      if (word) openWordFromNotification(word);
    });
  } catch { /* 通知不可用时静默 */ }
}

// 点通知 → 直接打开这张词的复习卡（翻牌看释义 → 四档评分，走正常复习流）
async function openWordFromNotification(word) {
  try {
    const w = await getWord(word);
    if (w && !w.deletedAt) {
      session = [w];
      idx = 0;
      renderCard();
      show('review');
    } else {
      renderHome();
    }
  } catch { renderHome(); }
}

// 按用户设置的时段送词（默认 4 次；收藏/高频优先，当天不重复；词库轮完则循环）
async function scheduleWordNotifications() {
  const LN = Cap?.Plugins?.LocalNotifications;
  if (!isNative || !LN) return;
  try {
    await LN.cancel({
      notifications: Array.from({ length: NOTIFY_MAX_SLOTS }, (_, i) => ({ id: NOTIFY_BASE_ID + i })),
    });
    if (!store.notifyReview) return;
    const perm = await LN.requestPermissions();
    if (perm.display !== 'granted') return;

    const times = store.notifyTimes.slice(0, NOTIFY_MAX_SLOTS);
    if (!times.length) return;
    const due = await getDueWords(Date.now(), 200);
    if (!due.length) return;
    due.sort((a, b) => (b.starred - a.starred) || (b.queryCount - a.queryCount));

    const today = dateKey(new Date());
    let pushed = store.pushedToday;
    if (pushed.date !== today) pushed = { date: today, words: [] };
    const fresh = due.filter(w => !pushed.words.includes(w.word));
    const pick = (fresh.length ? fresh : due).slice(0, times.length);

    await LN.schedule({
      notifications: pick.map((w, i) => ({
        id: NOTIFY_BASE_ID + i,
        title: `📖 ${w.word}${w.phonetic ? '  ' + w.phonetic : ''}`,
        body: '还记得它的意思吗？点我翻牌',
        schedule: { on: { hour: times[i].h, minute: times[i].m }, repeats: true },
        extra: { word: w.word },
      })),
    });
    store.pushedToday = { date: today, words: [...pushed.words, ...pick.map(w => w.word)] };
  } catch { /* 静默 */ }
}

// ---------- 事件绑定 ----------

$('btnStart').addEventListener('click', startReview);
$('wordCard').addEventListener('click', flip);
$('wcSpeak').addEventListener('click', e => {
  e.stopPropagation();
  speakWord(session[idx]);
});
document.querySelectorAll('.grade').forEach(btn =>
  btn.addEventListener('click', () => grade(Number(btn.dataset.q))));
$('btnHome').addEventListener('click', renderHome);
$('btnExport').addEventListener('click', exportBackup);
$('btnExport2').addEventListener('click', exportBackup);
$('btnImport').addEventListener('click', () => $('importFile').click());
$('autoSpeak').addEventListener('change', e => { store.autoSpeak = e.target.checked; });
$('notifyReview').addEventListener('change', e => {
  store.notifyReview = e.target.checked;
  scheduleWordNotifications(); // 关掉时内部会先取消全部送词通知
});

// 推送时段设置：4 个时间框，留空=该时段不推，改完立即生效
function fmtTime(t) { return `${String(t.h).padStart(2, '0')}:${String(t.m).padStart(2, '0')}`; }
function loadNotifyTimeInputs() {
  const ts = store.notifyTimes;
  for (let i = 0; i < 4; i++) {
    const el = $('nt' + i);
    if (el) el.value = ts[i] ? fmtTime(ts[i]) : '';
  }
}
for (let i = 0; i < 4; i++) {
  $('nt' + i)?.addEventListener('change', () => {
    const ts = [];
    for (let j = 0; j < 4; j++) {
      const v = $('nt' + j)?.value;
      if (v) { const [h, m] = v.split(':').map(Number); ts.push({ h, m }); }
    }
    if (ts.length) { store.notifyTimes = ts; scheduleWordNotifications(); }
    else loadNotifyTimeInputs(); // 全清空则回退默认（不允许零推送时段的歧义态）
  });
}
$('importFile').addEventListener('change', e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try { importBackup(JSON.parse(String(reader.result || ''))); }
    catch { alert('文件损坏：不是有效的 JSON'); }
  };
  reader.readAsText(file);
});

renderHome();
if (isNative && Cap?.Plugins?.LocalNotifications) {
  registerNotificationTap(Cap.Plugins.LocalNotifications);
}
scheduleWordNotifications();
