// WordPal popup：今日待复习 + 最近查询 + 快捷入口
function send(msg) {
  return new Promise(resolve => chrome.runtime.sendMessage(msg, resolve));
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

async function init() {
  const due = await send({ type: 'getDue' });
  document.getElementById('dueNum').textContent = due?.dueCount ?? 0;
  document.getElementById('stats').textContent = due
    ? `生词 ${due.total} · 已掌握 ${due.mastered} · 收藏 ${due.starred}`
    : '';

  const streakEl = document.getElementById('streakLine');
  if (due && due.streak > 0) {
    streakEl.textContent = `🔥 连续复习 ${due.streak} 天 · 今天已复习 ${due.todayReviewed} 词`;
  } else if (due && due.todayReviewed > 0) {
    streakEl.textContent = `今天已复习 ${due.todayReviewed} 词`;
  } else {
    streakEl.textContent = '今天还没复习，从 1 个词开始';
    streakEl.classList.add('cold');
  }

  const words = await send({ type: 'listWords', query: '' }) || [];
  const ul = document.getElementById('recent');
  ul.innerHTML = '';
  if (!words.length) {
    ul.innerHTML = '<li class="empty">还没有生词，去网页上划一个词试试</li>';
    return;
  }
  for (const w of words.slice(0, 5)) {
    const li = document.createElement('li');
    li.innerHTML = `<b>${esc(w.word)}</b><span>${esc(w.translation || '')}</span>`;
    ul.appendChild(li);
  }
}

document.getElementById('btnReview').addEventListener('click', () => {
  // 直接打开扩展的复习页：chrome://newtab/ 在装了多个新标签页扩展时可能跳错
  chrome.tabs.create({ url: chrome.runtime.getURL('newtab/newtab.html') });
  window.close();
});

document.getElementById('btnManage').addEventListener('click', () => {
  // 词库在设置页下半部分，用 hash 定位直接滚动过去
  chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html#vocab') });
  window.close();
});

document.getElementById('btnSettings').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
  window.close();
});

// ---------- 本页生词标记 ----------
// 开关在当前标签页的 content script 里执行；popup 只负责转发和显示状态
const btnMark = document.getElementById('btnMark');

function setMarkBtn(marked, count) {
  btnMark.classList.toggle('on', !!marked);
  btnMark.textContent = marked ? `🖍 已标 ${count} 处 · 再点清除` : '🖍 标记本页生词';
}

async function activeTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id;
}

btnMark.addEventListener('click', async () => {
  btnMark.disabled = true;
  try {
    const tabId = await activeTabId();
    const resp = await chrome.tabs.sendMessage(tabId, { type: 'toggleMark' });
    if (resp?.marked) {
      setMarkBtn(true, resp.count);
    } else if (resp && resp.count === 0 && markWasOff) {
      // 开关是从关→开，但一个都没标上：词库为空或本页无命中
      btnMark.textContent = '本页没有命中词库的生词';
      setTimeout(() => setMarkBtn(false), 1500);
    } else {
      setMarkBtn(false);
    }
  } catch {
    // chrome:// 页面、应用店等无 content script 的页面
    btnMark.textContent = '此页面无法标记';
    setTimeout(() => setMarkBtn(false), 1500);
  } finally {
    btnMark.disabled = false;
  }
});

let markWasOff = true; // 本次点击前开关状态（用于区分"清除"与"标了 0 处"）
btnMark.addEventListener('mousedown', () => { markWasOff = !btnMark.classList.contains('on'); });

// 打开 popup 时同步当前页的标记状态（页面无 content script 时保持默认文案）
(async () => {
  try {
    const tabId = await activeTabId();
    const resp = await chrome.tabs.sendMessage(tabId, { type: 'markState' });
    if (resp?.marked) setMarkBtn(true, resp.count);
  } catch { /* 无 content script 的页面，保持默认 */ }
})();

init();
