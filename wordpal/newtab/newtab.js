// WordPal 复习页：SM-2 卡片流
function send(msg) {
  return new Promise(resolve => chrome.runtime.sendMessage(msg, resolve));
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

const stage = document.getElementById('stage');
let queue = [];
let idx = 0;

document.getElementById('clock').textContent =
  new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' });

// 在来源句中高亮目标词
function highlightSentence(sentence, word) {
  const safe = esc(sentence);
  try {
    const re = new RegExp(`\\b(${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\w*)\\b`, 'i');
    return safe.replace(re, '<mark>$1</mark>');
  } catch {
    return safe;
  }
}

// 语言徽标：多语言混排复习时一眼认出这张卡是哪门语言
const LANG_BADGE = { en: 'EN', ja: '日', ko: '韩' };

// 朗读：浏览器内置 TTS（兜底）；复习是声音-词义绑定的关键场景
function speak(text, lang) {
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang === 'ja' ? 'ja-JP' : lang === 'ko' ? 'ko-KR' : 'en-US';
    u.rate = 0.95;
    speechSynthesis.speak(u);
  } catch { /* 系统无对应语音包等异常，静默 */ }
}

// 单词发音链：词条自带真人录音（词典抓取）→ 有道录音（英语，免费且国内可达）→ 系统 TTS 兜底。
// 扩展页面的 CSP 允许 https 媒体，直接播 URL 即可
async function speakWord(w) {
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

let autoSpeak = true; // 翻牌后自动朗读（设置页可关）

function renderCard(w) {
  // 原句与来源链接独立取：抓句失败的页面（代码块/标题里划的词）没有原句，
  // 但 URL 还在——来源链接照常显示（此前整段被隐藏，用户反馈"有的卡片没来源"）
  const ctxS = (w.contexts || []).find(c => c.sentence);
  const ctxU = (w.contexts || []).find(c => c.url);
  stage.innerHTML = `
    <div class="card">
      <div class="word">${esc(w.word)}<span class="lang-badge">${LANG_BADGE[w.lang] || 'EN'}</span><button class="speak" id="btnSpeak" title="朗读（P）">🔊</button></div>
      ${w.phonetic ? `<div class="phonetic">${esc(w.phonetic)}</div>` : ''}
      ${ctxS ? `<div class="context">${highlightSentence(ctxS.sentence, w.word)}</div>` : ''}
      ${ctxU ? `<div class="source">来源：<a href="${esc(ctxU.url)}" target="_blank" rel="noopener">${esc(ctxU.title || ctxU.url)}</a></div>` : ''}
      ${w.queryCount >= 3 ? `<div class="tip">🔁 你查过 ${w.queryCount} 次 —— 顽固词，重点记</div>` : ''}
      <div class="btn-row">
        <button class="btn-reveal" id="btnReveal">显示答案（空格）</button>
      </div>
      <div class="progress">${idx + 1} / ${queue.length}</div>
    </div>`;
  document.getElementById('btnReveal').addEventListener('click', () => reveal(w));
  document.getElementById('btnSpeak').addEventListener('click', () => speakWord(w));
}

function reveal(w) {
  const card = stage.querySelector('.card');
  // 学习点词条 translation 与唯一释义是同一句话（入库时双写）——只显示一次，避免答案区重复
  const list = w.senses || [];
  const dupTr = list.length === 1 && list[0].meaning && list[0].meaning === w.translation;
  const senses = dupTr ? '' : list.map(s =>
    `<li><span class="pos">${esc(s.pos || '')}</span>${esc(s.meaning || '')}</li>`).join('');
  card.querySelector('.btn-row').outerHTML = `
    <div class="answer">
      ${w.translation ? `<div class="translation">${esc(w.translation)}</div>` : ''}
      ${senses ? `<ul>${senses}</ul>` : ''}
      ${w.contextMeaning ? `<div class="ctx-meaning">💡 语境义：${esc(w.contextMeaning)}</div>` : ''}
      ${w.tip ? `<div class="tip">🧠 ${esc(w.tip)}</div>` : ''}
    </div>
    <div class="btn-row">
      <button class="q1" data-q="1">不认识</button>
      <button class="q3" data-q="3">模糊</button>
      <button class="q4" data-q="4">记得</button>
      <button class="q5" data-q="5">秒答</button>
    </div>`;
  card.querySelectorAll('[data-q]').forEach(btn =>
    btn.addEventListener('click', () => grade(w, Number(btn.dataset.q))));
  if (autoSpeak) speakWord(w); // 翻牌即发音：核对答案的同时完成声音-词义绑定
}

async function grade(w, quality) {
  await send({ type: 'review', word: w.word, quality });
  idx++;
  if (idx < queue.length) renderCard(queue[idx]);
  else renderDone();
}

async function renderDone() {
  const due = await send({ type: 'getDue' });
  stage.innerHTML = `
    <div class="card">
      <div class="done-emoji">🎉</div>
      <div class="done-title">今日复习完成！</div>
      <div class="done-sub">共复习 ${queue.length} 个词，保持住这个节奏</div>
      <div class="stat-grid">
        <div><div class="n">${due?.total ?? 0}</div><div class="l">生词库</div></div>
        <div><div class="n">${due?.mastered ?? 0}</div><div class="l">已掌握</div></div>
        <div><div class="n">${due?.starred ?? 0}</div><div class="l">收藏</div></div>
      </div>
    </div>`;
}

async function renderEmpty() {
  const due = await send({ type: 'getDue' });
  // 区分"库是空的"和"库有词但都排期在未来"两种空态，文案不同
  const hasWords = (due?.total ?? 0) > 0;
  stage.innerHTML = `
    <div class="card">
      <div class="done-emoji">🌱</div>
      <div class="done-title">${hasWords ? '今天的复习队列已清空' : '现在没有到期复习的词'}</div>
      <div class="done-sub">${hasWords
        ? `生词库里还有 ${due.total} 个词排在未来的复习日程上，明天再来看看；也可以继续去网页上划新词，新词会立即进入队列`
        : '去浏览英文网页划词吧，遇到生词会自动进入复习队列'}</div>
      <div class="stat-grid">
        <div><div class="n">${due?.total ?? 0}</div><div class="l">生词库</div></div>
        <div><div class="n">${due?.mastered ?? 0}</div><div class="l">已掌握</div></div>
        <div><div class="n">${due?.learning ?? 0}</div><div class="l">学习中</div></div>
      </div>
    </div>`;
}

// 键盘操作：空格翻面，1/2/3/4 评分，P 重听发音
document.addEventListener('keydown', (e) => {
  if (e.code === 'Space') {
    const btn = document.getElementById('btnReveal');
    if (btn) { e.preventDefault(); btn.click(); }
  }
  if (e.code === 'KeyP') {
    const btn = document.getElementById('btnSpeak');
    if (btn) btn.click();
  }
  const map = { Digit1: 1, Digit2: 3, Digit3: 4, Digit4: 5 };
  if (map[e.code]) {
    const btn = stage.querySelector(`[data-q="${map[e.code]}"]`);
    if (btn) btn.click();
  }
});

(async function init() {
  const [resp, settings] = await Promise.all([
    send({ type: 'getDueWords' }),
    send({ type: 'getSettings' }),
  ]);
  autoSpeak = settings?.reviewAutoSpeak !== false;
  // 防御：SW 异常时可能返回 {error} 对象而非数组
  queue = Array.isArray(resp) ? resp : [];
  if (!queue.length) renderEmpty();
  else renderCard(queue[0]);
})();
