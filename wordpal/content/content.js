// WordPal content script：划词监听 + Shadow DOM 浮窗
(() => {
  if (window.__wordpalInjected) return;
  window.__wordpalInjected = true;

  const PANEL_WIDTH = 360;
  const MAX_SELECT = 1500; // 单次划选上限（字符）：覆盖段落翻译，同时防误选全页导致请求失控
  let host = null;
  let shadow = null;
  let panel = null;
  let currentResult = null;

  // 缓存设置（影响划词语言判定），启动时读取并监听变更
  let cachedSettings = { targetLang: 'en' };
  try {
    chrome.storage.local.get('settings').then(({ settings }) => {
      if (settings) cachedSettings = { ...cachedSettings, ...settings };
    }).catch(() => {});
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.settings) {
        cachedSettings = { ...cachedSettings, ...changes.settings.newValue };
      }
    });
  } catch { /* 扩展上下文失效时忽略 */ }

  // ---------- 工具 ----------

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function speak(text, lang) {
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = lang === 'ja' ? 'ja-JP' : lang === 'ko' ? 'ko-KR' : 'en-US';
      u.rate = 0.95;
      speechSynthesis.speak(u);
    } catch { /* 忽略 */ }
  }

  // 单词发音链：词条自带真人录音（词典抓取）→ 有道录音（英语，免费且国内可达）→ 系统 TTS 兜底。
  // 音频由后台 Service Worker 代抓成 dataURL 再播——content script 直接加载跨域音频会被
  // 页面自身的 CSP（如 github.com 的 media-src）拦截，SW 有 host_permissions 不受此限
  function speakWord(text, lang, audioUrl) {
    const urls = [];
    if (audioUrl) urls.push(audioUrl.startsWith('//') ? 'https:' + audioUrl : audioUrl);
    if ((lang || 'en') === 'en') {
      urls.push(`https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(text)}&type=2`);
    }
    const tryNext = (i) => {
      if (i >= urls.length) return speak(text, lang); // 录音全部不可用，退回 TTS
      try {
        chrome.runtime.sendMessage({ type: 'fetchAudio', url: urls[i] }, (resp) => {
          if (chrome.runtime.lastError) return speak(text, lang);
          if (!resp?.ok) return tryNext(i + 1);
          new Audio(resp.dataUrl).play().catch(() => tryNext(i + 1));
        });
      } catch { speak(text, lang); }
    };
    tryNext(0);
  }

  // 划选文本是否可翻译：拉丁字母（英语等）/ 假名谚文（日韩）/ 纯汉字（日语模式按日语词；其余开了反向查询则按 中→外语）
  function isTranslatable(text) {
    if (/[a-zA-Z]{2}/.test(text)) return true;
    if (/[぀-ゟ゠-ヿ가-힯]/.test(text)) return true;
    if (/[一-鿿]/.test(text)) {
      return cachedSettings.targetLang === 'ja' || cachedSettings.reverseLookup !== false;
    }
    return false;
  }

  // 从选区所在文本节点提取完整句子
  function extractSentence(selected) {
    try {
      const sel = window.getSelection();
      const node = sel?.anchorNode;
      if (!node || !node.textContent) return '';
      const t = node.textContent;
      const idx = t.indexOf(selected);
      if (idx === -1) return '';
      const breaks = ['.', '!', '?', '\n', ';', '。', '！', '？', '；']; // 含中文标点，反向查询时才能正确截句
      let start = 0;
      for (const ch of breaks) {
        const i = t.lastIndexOf(ch, Math.max(0, idx - 1));
        if (i >= start) start = i + 1;
      }
      let end = t.length;
      for (const ch of breaks) {
        const i = t.indexOf(ch, idx + selected.length);
        if (i !== -1 && i < end) end = i + 1;
      }
      const s = t.slice(start, end).trim();
      return (s.length > 5 && s.length <= 400) ? s : '';
    } catch {
      return '';
    }
  }

  // ---------- 浮窗骨架 ----------

  const PANEL_CSS = `
    :host { all: initial; }
    .wp-panel {
      position: absolute; z-index: 2147483647; width: ${PANEL_WIDTH}px;
      background: #fff; border-radius: 12px; color: #1a1a1a;
      box-shadow: 0 8px 30px rgba(0,0,0,.18), 0 0 0 1px rgba(0,0,0,.06);
      font: 14px/1.6 -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      padding: 14px 16px; box-sizing: border-box; display: none;
    }
    .wp-head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
    .wp-word { font-size: 20px; font-weight: 700; }
    .wp-phonetic { color: #888; font-size: 13px; }
    .wp-speak {
      border: none; background: none; cursor: pointer; font-size: 15px;
      padding: 2px 4px; border-radius: 6px;
    }
    .wp-speak:hover { background: #f0f0f0; }
    .wp-senses { margin: 8px 0 0; padding: 0; list-style: none; }
    .wp-senses li { margin: 3px 0; }
    .wp-pos {
      display: inline-block; min-width: 28px; color: #4a7ddb;
      font-size: 12px; font-weight: 600; margin-right: 6px;
    }
    .wp-ctx {
      margin-top: 10px; padding: 8px 10px; background: #fff8e1;
      border-left: 3px solid #f5c518; border-radius: 0 8px 8px 0; font-size: 13px;
    }
    .wp-tip { margin-top: 8px; color: #666; font-size: 12.5px; }
    .wp-alt { margin-top: 6px; color: #888; font-size: 12.5px; }
    .wp-en { margin-top: 8px; color: #999; font-size: 12px; }
    .wp-translation { margin-top: 8px; font-size: 15px; white-space: pre-wrap; }
    .wp-src { color: #aaa; font-size: 12px; max-height: 3.2em; overflow: hidden; }
    .wp-foot {
      margin-top: 12px; padding-top: 10px; border-top: 1px solid #f0f0f0;
      display: flex; align-items: center; justify-content: space-between;
    }
    .wp-meta { color: #aaa; font-size: 12px; }
    .wp-star {
      border: 1px solid #e0e0e0; background: #fff; border-radius: 8px;
      padding: 4px 12px; cursor: pointer; font-size: 13px; color: #555;
    }
    .wp-star:hover { border-color: #f5c518; }
    .wp-star.on { background: #fff8e1; border-color: #f5c518; color: #b8860b; }
    .wp-loading, .wp-error { color: #999; padding: 6px 0; font-size: 13px; }
    .wp-error { color: #c0392b; white-space: pre-wrap; }
    .wp-engine { margin-top: 6px; font-size: 11px; color: #bbb; }
    .wp-keyhint {
      display: block; width: 100%; margin-top: 10px; text-align: left;
      background: #eef3fd; color: #4a7ddb; border: none; border-radius: 8px;
      padding: 7px 10px; font-size: 12px; cursor: pointer;
    }
    .wp-keyhint:hover { background: #dde8fa; }
    .wp-livecurs { color: #4a7ddb; font-size: 12px; animation: wpblink 1s steps(1) infinite; }
    @keyframes wpblink { 50% { opacity: 0; } }
    .wp-brand {
      position: absolute; top: 10px; right: 14px; font-size: 10px;
      color: #ddd; letter-spacing: 1px; display: flex; align-items: center; gap: 6px;
    }
    .wp-lang {
      border: 1px solid #e8e8e8; background: #fafafa; color: #999;
      font-size: 10px; border-radius: 5px; padding: 1px 2px; cursor: pointer;
      letter-spacing: 0;
    }
    .wp-lang:hover { border-color: #4a7ddb; color: #4a7ddb; }
    .wp-breakdown {
      margin-top: 8px; padding: 7px 10px; background: #f4f7ff;
      border-radius: 8px; font-size: 12.5px; color: #555;
    }
    .wp-breakdown b { color: #1a1a1a; }
    .wp-bd-sep { color: #ccc; margin: 0 5px; }
    .wp-en summary {
      cursor: pointer; font-size: 11px; font-weight: 600; color: #bbb;
      user-select: none; list-style-position: inside;
    }
    .wp-en summary:hover { color: #4a7ddb; }
    .wp-en[open] summary { margin-bottom: 3px; }
    .wp-second {
      margin-top: 10px; padding: 7px 10px; background: #f7f2fb;
      border-left: 3px solid #8e44ad; border-radius: 0 8px 8px 0; font-size: 13px;
    }
    .wp-second summary {
      cursor: pointer; font-size: 11px; font-weight: 600; color: #8e44ad;
      user-select: none; list-style-position: inside;
    }
    .wp-second summary:hover { color: #6c3483; }
    .wp-second-src { font-weight: 400; color: #c39bd3; margin-left: 4px; }
    .wp-second-main { display: flex; align-items: baseline; gap: 8px; margin: 6px 0 2px; flex-wrap: wrap; }
    .wp-second-text { font-size: 15px; color: #1a1a1a; }
    .wp-second-sentence { color: #1a1a1a; flex: 1; min-width: 140px; }
    .wp-second .wp-speak { font-size: 13px; }
    .wp-second-add { border-color: #d9c8ec; color: #8e44ad; }
    .wp-second-add:hover { background: #8e44ad; color: #fff; }
    .wp-second-add:disabled { background: #efe8f7; color: #8e44ad; border-color: transparent; }
    .wp-points {
      margin-top: 10px; padding: 9px 10px 7px; background: #f0faf4;
      border-left: 3px solid #239b56; border-radius: 0 8px 8px 0;
    }
    .wp-points-title { font-size: 12px; font-weight: 600; color: #239b56; margin-bottom: 4px; }
    .wp-point { display: flex; align-items: baseline; gap: 6px; margin: 4px 0; font-size: 12.5px; }
    .wp-point-text { font-weight: 600; color: #1a1a1a; white-space: nowrap; }
    .wp-point-note { color: #555; flex: 1; }
    .wp-addpt {
      border: 1px solid #cde8d8; background: #fff; color: #239b56; border-radius: 6px;
      width: 20px; height: 20px; line-height: 1; cursor: pointer; font-size: 13px;
      flex: none; align-self: center; padding: 0;
    }
    .wp-addpt:hover { background: #239b56; color: #fff; }
    .wp-addpt:disabled { background: #e8f5ee; color: #239b56; cursor: default; border-color: transparent; }
    .wp-dict { margin-top: 8px; color: #999; font-size: 12px; }
    .wp-dict-tag {
      display: inline-block; font-size: 11px; font-weight: 600; color: #4a7ddb;
      background: #eef3fd; border-radius: 5px; padding: 0 5px; margin-bottom: 3px;
    }
  `;

  function ensureHost() {
    if (host) return;
    host = document.createElement('div');
    host.id = 'wordpal-shadow-host';
    shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = PANEL_CSS;
    panel = document.createElement('div');
    panel.className = 'wp-panel';
    shadow.appendChild(style);
    shadow.appendChild(panel);
    document.documentElement.appendChild(host);
    // 浮窗内的交互不冒泡到页面，避免触发"点击外部关闭"
    panel.addEventListener('mousedown', e => e.stopPropagation());
    panel.addEventListener('mouseup', e => e.stopPropagation());
  }

  function hide() {
    if (panel) panel.style.display = 'none';
    currentResult = null;
  }

  function placePanel(rect) {
    const margin = 8;
    let left = rect.left + window.scrollX;
    const top = rect.bottom + window.scrollY + margin;
    const maxLeft = window.scrollX + document.documentElement.clientWidth - PANEL_WIDTH - margin;
    left = Math.max(window.scrollX + margin, Math.min(left, maxLeft));
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    panel.style.display = 'block';
  }

  // ---------- 渲染 ----------

  // 浮窗右上角：品牌 + 学习语言快捷切换（EN/日/韩），切换后立即重查当前划词
  function brandHtml() {
    const cur = cachedSettings.targetLang || 'en';
    return `<div class="wp-brand"><select class="wp-lang" title="学习语言（切换后自动重查）">
      <option value="en" ${cur === 'en' ? 'selected' : ''}>EN</option>
      <option value="ja" ${cur === 'ja' ? 'selected' : ''}>日</option>
      <option value="ko" ${cur === 'ko' ? 'selected' : ''}>韩</option>
    </select>WORDPAL</div>`;
  }

  function bindLangSwitch() {
    const sel = panel.querySelector('.wp-lang');
    if (!sel) return;
    sel.addEventListener('change', () => {
      cachedSettings.targetLang = sel.value; // 先更新本地缓存，重渲染时选中新值
      chrome.storage.local.get('settings', ({ settings }) => {
        chrome.storage.local.set({ settings: { ...(settings || {}), targetLang: sel.value } }, () => {
          if (currentQuery) lookup(currentQuery.text, currentQuery.rect);
        });
      });
    });
  }

  // 按当前设置推断本次会走哪个引擎，loading 时就告诉用户
  function pendingEngineLabel() {
    const s = cachedSettings || {};
    let p = s.provider || 'auto';
    if (p === 'glm') p = 'llm';
    if (p === 'auto') p = (s.apiKey || s.glmKey) ? 'llm' : (s.baiduAppId && s.baiduKey) ? 'baidu' : 'gtx';
    if (p === 'llm') return `🤖 正在调用大模型 ${s.modelName || 'glm-4-flash'} …`;
    if (p === 'baidu') return '📡 正在使用百度翻译接口 …';
    return '🌐 正在使用 Google 备用接口 …（国内网络不可用）';
  }

  function renderLoading() {
    panel.innerHTML = `${brandHtml()}<div class="wp-loading">翻译中…<div class="wp-engine">${pendingEngineLabel()}</div></div>`;
    bindLangSwitch();
  }

  function renderError(msg) {
    panel.innerHTML = `${brandHtml()}<div class="wp-error">⚠ ${esc(msg)}</div>`;
    bindLangSwitch();
  }

  // 翻译来源标识：让用户看清本次是大模型还是接口
  function engineLabel(r) {
    if (r.provider === 'llm') return `🤖 ${r.model || 'LLM'}`;
    if (r.provider === 'baidu') return '📡 百度翻译';
    if (r.provider === 'gtx') return '🌐 Google 翻译';
    return '';
  }

  // 第二语言对照区（实验）：默认折叠；展开后格式对齐主卡片（表达+读音+朗读），单词卡可存进对应语言词库
  function secondHtml(r) {
    if (!r.second || !r.second.text || r.second.lang === r.lang) return '';
    const label = r.second.lang === 'ja' ? '🇯🇵 日语对照' : '🇰🇷 韩语对照';
    // Jisho 词典提供的对照标注来源（词典级质量），LLM 生成的不标注
    const srcTag = r.second.source === 'jisho' ? '<span class="wp-second-src">Jisho 词典</span>' : '';
    const body = r.kind === 'word'
      ? `<div class="wp-second-main">
           <b class="wp-second-text">${esc(r.second.text)}</b>
           ${r.second.reading ? `<span class="wp-phonetic">${esc(r.second.reading)}</span>` : ''}
           <button class="wp-speak wp-second-speak" title="朗读">🔊</button>
           <button class="wp-addpt wp-second-add" title="存进${r.second.lang === 'ja' ? '日语' : '韩语'}词库">＋</button>
         </div>`
      : `<div class="wp-second-main">
           <span class="wp-second-sentence">${esc(r.second.text)}</span>
           <button class="wp-speak wp-second-speak" title="朗读">🔊</button>
         </div>`;
    return `<details class="wp-second"><summary>${label}${srcTag}</summary>${body}</details>`;
  }

  function bindSecond(r) {
    if (!r.second) return;
    const sp = panel.querySelector('.wp-second-speak');
    if (sp) sp.addEventListener('click', () => speak(r.second.text, r.second.lang));
    const add = panel.querySelector('.wp-second-add');
    if (add) add.addEventListener('click', () => {
      chrome.runtime.sendMessage({
        type: 'savePoint',
        payload: {
          text: r.second.text,
          note: (r.senses || [])[0]?.meaning || r.translation || '',
          lang: r.second.lang,
          phonetic: r.second.reading || '',
          pos: '对照',
          sentence: currentQuery?.sentence || '', // 带上语境：复习卡片才能显示来源
        },
      }, (resp) => {
        if (resp?.ok) { add.textContent = '✓'; add.disabled = true; add.title = '已存入词库'; }
      });
    });
  }

  // v0.26：用户什么都没配置时，机翻卡片底部给"配置免费 Key"引导（background 标 keyHint）
  function keyHintHtml(r) {
    if (!r.keyHint) return '';
    return `<button class="wp-keyhint">🔑 当前为机翻兜底 — 配置免费大模型 Key，解锁语境释义与记忆卡片 →</button>`;
  }
  function bindKeyHint() {
    const b = panel.querySelector('.wp-keyhint');
    if (b) b.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'openOptions' }));
  }

  function renderWord(r) {
    const senses = (r.senses || []).map(s =>
      `<li><span class="wp-pos">${esc(s.pos || '')}</span>${esc(s.meaning || '')}</li>`).join('');
    const enSenses = (r.enSenses || []).map(s =>
      `<div>· ${esc(s.pos)} ${esc(s.meaning)}</div>`).join('');
    const starred = r.saved?.starred;
    const qc = r.saved?.queryCount;
    const metaParts = [];
    if (qc) metaParts.push(`第 ${qc} 次查询${qc >= 3 ? ' · 顽固词，会多复习' : ''}`);
    if (r.fromCache) metaParts.push('⚡ 秒出（已存卡片）');
    if (r.origin === 'reverse') metaParts.push('🔁 反向查询');
    if (engineLabel(r)) metaParts.push(engineLabel(r));
    // 多词短语：逐词对应标注（仅 LLM 引擎输出该字段）
    const breakdown = (r.breakdown || []).map(b =>
      `<span><b>${esc(b.w)}</b> ${esc(b.m)}</span>`).join('<span class="wp-bd-sep">·</span>');

    panel.innerHTML = `
      ${brandHtml()}
      ${r.sourceText ? `<div class="wp-src">${esc(r.sourceText)}</div>` : ''}
      <div class="wp-head">
        <span class="wp-word">${esc(r.lemma || r.word)}</span>
        ${r.phonetic ? `<span class="wp-phonetic">${esc(r.phonetic)}</span>` : ''}
        <button class="wp-speak" title="发音">🔊</button>
      </div>
      ${senses ? `<ul class="wp-senses">${senses}</ul>`
               : (r.translation ? `<div class="wp-translation">${esc(r.translation)}</div>` : '')}
      ${breakdown ? `<div class="wp-breakdown">${breakdown}</div>` : ''}
      ${(r.alternatives || []).length ? `<div class="wp-alt">🔁 也可说：${r.alternatives.map(esc).join(' / ')}</div>` : ''}
      ${r.contextMeaning ? `<div class="wp-ctx">💡 在此句中：${esc(r.contextMeaning)}</div>` : ''}
      ${r.tip ? `<div class="wp-tip">🧠 ${esc(r.tip)}</div>` : ''}
      ${enSenses ? `<details class="wp-en"><summary>${r.lang === 'ja' ? '📖 词典释义（英文解释）' : '📖 英英词典释义'}（${r.enSenses.length} 条）</summary>${enSenses}</details>` : ''}
      ${secondHtml(r)}
      ${keyHintHtml(r)}
      <div class="wp-foot">
        <span class="wp-meta">${metaParts.join(' · ')}</span>
        <button class="wp-star ${starred ? 'on' : ''}">${starred ? '★ 已收藏' : '☆ 收藏'}</button>
      </div>`;

    panel.querySelector('.wp-speak:not(.wp-second-speak)').addEventListener('click', () => speakWord(r.lemma || r.word, r.lang, r.audioUrl));
    panel.querySelector('.wp-star').addEventListener('click', onStar);
    bindSecond(r);
    bindKeyHint();
    bindLangSwitch();
  }

  function renderSentence(r) {
    // 句子精讲：译文 + 学习点（搭配/句型，仅 LLM 引擎挖掘），每个学习点可一键入生词库
    const pts = (r.points || []).map((p, i) => `
      <div class="wp-point">
        <span class="wp-point-text">${esc(p.text)}</span>
        <span class="wp-point-note">${esc(p.note || '')}</span>
        <button class="wp-addpt" data-i="${i}" title="加入生词库">＋</button>
      </div>`).join('');

    panel.innerHTML = `
      ${brandHtml()}
      <div class="wp-src">${esc(r.text)}</div>
      <div class="wp-translation">${esc(r.translation)}</div>
      ${pts ? `<div class="wp-points"><div class="wp-points-title">📚 学习点</div>${pts}</div>` : ''}
      ${secondHtml(r)}
      ${keyHintHtml(r)}
      <div class="wp-foot"><span class="wp-meta">${engineLabel(r)}</span></div>`;

    bindSecond(r);
    bindKeyHint();
    panel.querySelectorAll('.wp-addpt').forEach(btn => btn.addEventListener('click', () => {
      const p = (r.points || [])[Number(btn.dataset.i)];
      if (!p) return;
      chrome.runtime.sendMessage(
        // 学习点的语境就是当前翻译的这句原文本身
        { type: 'savePoint', payload: { text: p.text, note: p.note, lang: r.lang, sentence: r.text || '' } },
        (resp) => {
          if (resp?.ok) { btn.textContent = '✓'; btn.disabled = true; btn.title = '已加入生词库'; }
        });
    }));
    bindLangSwitch();
  }

  function onStar() {
    if (!currentResult || currentResult.kind !== 'word') return;
    chrome.runtime.sendMessage(
      { type: 'starWord', word: currentResult.lemma || currentResult.word },
      (resp) => {
        if (resp?.ok) renderWord({ ...currentResult, saved: { ...currentResult.saved, starred: resp.starred } });
      });
  }

  // ---------- 主流程 ----------

  let requestSeq = 0;
  let currentQuery = null; // 当前划词，供切换学习语言后重查

  // 流式翻译：Port 长连接，模型边生成边收 delta（字段级部分结果），done 拿完整卡片
  function translateStream(payload, onDelta) {
    return new Promise((resolve, reject) => {
      const port = chrome.runtime.connect({ name: 'translate' });
      let settled = false;
      const finish = (fn, v) => {
        if (settled) return;
        settled = true;
        try { port.disconnect(); } catch { /* 已断开 */ }
        fn(v);
      };
      port.onMessage.addListener(m => {
        if (m?.status === 'delta') onDelta?.(m.fields);
        else if (m?.status === 'done') {
          if (m.timing) m.result = Object.assign(m.result || {}, { _timing: m.timing });
          finish(resolve, m.result);
        }
        else if (m?.status === 'error') finish(reject, new Error(m.message || '翻译失败'));
      });
      port.onDisconnect.addListener(() =>
        finish(reject, new Error(chrome.runtime.lastError?.message || '扩展通信中断，请到 chrome://extensions 刷新扩展后重试')));
      port.postMessage(payload);
    });
  }

  // 流式进行中的渐进卡片：只放纯文本（发音/收藏/学习点按钮等交互件在完整渲染时出现），
  // 每次增量重建这块轻量 HTML，内容"长出来"的过程对用户可见
  function renderLive(f) {
    const senses = (f.senses || []).map(s =>
      `<li><span class="wp-pos">${esc(s.pos || '')}</span>${esc(s.meaning || '')}</li>`).join('');
    const pts = (f.points || []).map(p => `
      <div class="wp-point">
        <span class="wp-point-text">${esc(p.text || '')}</span>
        <span class="wp-point-note">${esc(p.note || '')}</span>
      </div>`).join('');
    const bd = (f.breakdown || []).map(b =>
      `<span><b>${esc(b.w || '')}</b> ${esc(b.m || '')}</span>`).join('<span class="wp-bd-sep">·</span>');
    // 两阶段渲染：词典源 ~0.5s 先推 {phonetic, dictSenses}，LLM 释义（senses）到达前先用它填内容区
    const dSenses = (f.dictSenses || []).map(s =>
      `<div>· ${esc(s.pos || '')} ${esc(s.meaning || '')}</div>`).join('');
    const head = f.target || f.lemma; // 反向卡先出 target，正向卡先出 lemma
    panel.innerHTML = `
      ${brandHtml()}
      <div class="wp-live">
        ${head ? `<div class="wp-head"><span class="wp-word">${esc(head)}</span>${f.phonetic ? `<span class="wp-phonetic">${esc(f.phonetic)}</span>` : ''}</div>` : ''}
        ${f.translation ? `<div class="wp-translation">${esc(f.translation)}</div>` : ''}
        ${senses ? `<ul class="wp-senses">${senses}</ul>`
                : (dSenses ? `<div class="wp-dict"><span class="wp-dict-tag">⚡ 词典抢先结果</span>${dSenses}</div>` : '')}
        ${bd ? `<div class="wp-breakdown">${bd}</div>` : ''}
        ${(f.alternatives || []).length ? `<div class="wp-alt">🔁 也可说：${f.alternatives.map(esc).join(' / ')}</div>` : ''}
        ${pts ? `<div class="wp-points"><div class="wp-points-title">📚 学习点</div>${pts}</div>` : ''}
        ${f.contextMeaning ? `<div class="wp-ctx">💡 在此句中：${esc(f.contextMeaning)}</div>` : ''}
        ${f.tip ? `<div class="wp-tip">🧠 ${esc(f.tip)}</div>` : ''}
        ${f.secondMeaning ? `<div class="wp-alt">🌐 ${esc(f.secondMeaning)}${f.secondReading ? `（${esc(f.secondReading)}）` : ''}</div>` : (f.secondTranslation ? `<div class="wp-alt">🌐 ${esc(f.secondTranslation)}</div>` : '')}
        <span class="wp-livecurs">▍</span>
      </div>`;
    bindLangSwitch();
  }

  // 耗时打印（v0.24.2 接口级细分）：每次查询在 F12 Console 输出**每一个接口调用**的耗时，
  // 折叠分组、不刷屏；回答"慢在哪一步"——缓存 / 词典 / 大模型(TTFB·首块·生成) / 机翻接口 / 入库
  function printTiming(text, r, tStart, tFirst) {
    try {
      const t = r._timing || {};
      const total = Math.round(performance.now() - tStart);
      const ms = v => (v == null ? '—' : `${v} ms`);
      const short = text.length > 24 ? text.slice(0, 24) + '…' : text;
      const rows = [];
      const push = (阶段, 耗时, 这一步在做什么) => rows.push({ 阶段, 耗时, 这一步在做什么 });

      push('缓存检查', t.cache == null ? '已关闭' : `${t.cache} ms${t.cacheHit ? '（命中）' : '（未命中）'}`, '查生词库找已存卡片');
      // —— 各接口调用（哪个慢一眼定位）——
      if (t.dict) {
        push('词典查询',
          t.dict.src == null ? '无此语言源/已关闭'
            : t.dict.ms == null ? `放弃等待〔${t.dict.src}〕（太慢，没让它拖慢卡片）`
            : `${t.dict.ms} ms${t.dict.hit ? '（命中）' : '（未命中）'}〔${t.dict.src}〕`,
          '免费词典补充音标/释义；v0.24.3 起只搭便车：主翻译完成后宽限 0.3s，回不来就放弃');
      }
      if (t.llm && t.llm.total != null) {
        push('大模型·首字节 TTFB', ms(t.llm.ttfb), '请求发出 → 服务器开始响应：这里大 = 排队/网络/通道拥堵');
        if (t.llm.stream) {
          push('大模型·首个内容块', ms(t.llm.firstChunk), '→ 吐出第一段内容：这里大 = 模型开工慢（首 token 延迟）');
          push('大模型·生成完成', `${ms(t.llm.total)}（${t.llm.chunks || 0} 块）`, '整张卡片生成完毕；生成段时长 ≈ 输出 token 数 ÷ 出字速度');
        } else {
          push('大模型·整包返回', ms(t.llm.total), '该端点未走流式（忽略 stream 参数），一次性返回');
        }
      }
      if (t.api) push('翻译接口', `${ms(t.api.ms)}〔${t.api.name}〕`, '百度/Google 机翻接口，无生成过程，正常应 <1s');
      if (t.jisho) push('Jisho 对照',
        t.jisho.ms == null ? '放弃等待（太慢，未影响总耗时）' : `${t.jisho.ms} ms${t.jisho.hit ? '（命中）' : '（未命中）'}`,
        '日语对照词典（单词级 secondLang=ja 时启用）；同样只搭便车');
      // —— 阶段汇总 ——
      push('后台首个增量', ms(t.firstDelta), '第一个上屏内容（词典抢先结果在此）');
      push('页面收到首个内容', tFirst == null ? '—' : `${Math.round(tFirst)} ms`, '与上一行的差值 ≈ 消息往返延迟');
      push('翻译引擎完成', ms(t.translate), 'translate() 全程 = 上面各并行接口中的最慢者');
      push('入库', ms(t.save), '写入生词库（IndexedDB）');
      push('后台总耗时', ms(t.total), '后台收到请求 → 处理完毕');
      push('页面总耗时', `${total} ms`, '划词 → 卡片渲染完成');

      rows.forEach((row, i) => { row.阶段 = `${String.fromCodePoint(0x2460 + i)} ${row.阶段}`; }); // ①②③…
      console.groupCollapsed(
        `[WordPal 耗时] "${short}" 共 ${total} ms（${engineLabel(r) || '未知引擎'}${r.fromCache ? ' · ⚡缓存秒出' : ''}）`);
      console.table(rows);
      console.groupEnd();
    } catch { /* 打印失败不影响使用 */ }
  }

  function lookup(text, rect) {
    ensureHost();
    placePanel(rect);
    const sentence = extractSentence(text);
    currentQuery = { text, rect, sentence }; // sentence 供「对照＋」入库时带语境
    const seq = ++requestSeq;
    renderLoading();
    // 看门狗：25 秒完全无响应才报错；流式期间每收到增量就续命（后台另有 15 秒停顿判死）
    let watchdog;
    const onTimeout = () => {
      if (seq === requestSeq) {
        renderError('等待响应超时（25 秒无内容）。\n请检查：① 设置页 API Key 是否已保存 ② 网络是否正常。\n若正在使用 Google 备用接口——它在国内无法访问，请配置大模型 API（智谱 GLM-4-Flash 免费）。');
      }
    };
    const kick = () => { clearTimeout(watchdog); watchdog = setTimeout(onTimeout, 25000); };
    kick();
    const tStart = performance.now(); // 页面侧计时起点：发出翻译请求
    let tFirst = null;                // 页面收到第一个增量的时刻
    translateStream({ text, sentence }, fields => {
      if (seq !== requestSeq) return;
      if (tFirst === null) tFirst = performance.now() - tStart;
      kick();
      renderLive(fields);
    }).then(resp => {
      clearTimeout(watchdog);
      if (seq !== requestSeq) return; // 已有更新的划词，丢弃旧响应
      if (!resp) return renderError('无响应');
      currentResult = resp;
      if (resp.kind === 'word') renderWord(resp);
      else renderSentence(resp);
      printTiming(text, resp, tStart, tFirst);
    }).catch(err => {
      clearTimeout(watchdog);
      if (seq !== requestSeq) return;
      renderError(err?.message || '翻译失败');
    });
  }

  document.addEventListener('mouseup', (e) => {
    if (host && e.composedPath().includes(host)) return;
    const target = e.target;
    if (target?.closest?.('input, textarea, [contenteditable="true"]')) return;

    setTimeout(() => {
      const sel = window.getSelection();
      const text = sel ? sel.toString().trim() : '';
      if (!text || !isTranslatable(text)) {
        if (!text) hide();
        return;
      }
      if (!sel.rangeCount) return;
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) return;
      if (text.length > MAX_SELECT) {
        // 超长不再静默忽略：明确告知上限（此前 >300 字符直接无反应，用户无从得知原因）
        ensureHost();
        placePanel(rect);
        renderError(`选中文本过长（${text.length} 字符），单次最多翻译 ${MAX_SELECT} 字符。请分段划选。`);
        return;
      }
      lookup(text, rect);
    }, 10);
  });

  document.addEventListener('mousedown', (e) => {
    if (host && !e.composedPath().includes(host)) hide();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hide();
  });

  // ---------- 本页生词标记 ----------
  // popup「标记本页生词」触发：遍历页面文本节点，命中词库的英语单词标彩色下划线
  // （顽固词红 / 学习中黄 / 已掌握不标），点击标记词直接弹卡片（词已在库 → 缓存秒出）。
  // 手动开关、不自动标——阅读时不打扰是产品原则
  const MARK_CSS = `
    .wp-mark { cursor: pointer; border-radius: 3px; padding: 0 1px; }
    .wp-mark-hot { background: rgba(224,36,94,.12); border-bottom: 2px solid #e0245e; }
    .wp-mark-learning { background: rgba(245,197,24,.16); border-bottom: 2px solid #d9a400; }
  `;
  let markState = 'off';
  let markCount = 0;
  let markStyleEl = null;

  function markClickHandler(e) {
    const m = e.target?.closest?.('.wp-mark');
    if (!m) return;
    e.preventDefault();
    e.stopPropagation(); // 标在链接里的词：弹卡片而不是跳转
    lookup(m.dataset.w || m.textContent, m.getBoundingClientRect());
  }

  // 与 background.js findCacheHit 同源的英语词形还原候选
  // （content script 无法 import SW 的 ES module，两处保持同步修改）
  function stemCandidates(t) {
    return [t,
      t.replace(/ies$/, 'y'),   // studies → study
      t.replace(/ied$/, 'y'),   // studied → study
      t.replace(/es$/, ''),     // watches → watch
      t.replace(/s$/, ''),      // runs → run
      t.replace(/ed$/, ''),     // greeted → greet
      t.replace(/d$/, ''),      // loved → love
      t.replace(/ing$/, ''),    // running → runn（查不到则跳过）
      t.replace(/ing$/, 'e')];  // making → make
  }

  function markPage(vocab) {
    markStyleEl = document.createElement('style');
    markStyleEl.textContent = MARK_CSS;
    document.documentElement.appendChild(markStyleEl);

    // 先收集再改写，避免边遍历边改 DOM 使 TreeWalker 状态错乱
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        // 跳过非阅读区与代码区（代码里的标识符不是"生词"）
        if (p.closest('script,style,noscript,textarea,input,select,option,code,pre,kbd,samp,[contenteditable="true"],.wp-mark,#wordpal-shadow-host')) {
          return NodeFilter.FILTER_REJECT;
        }
        return /[a-zA-Z]{3}/.test(node.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      },
    });
    const jobs = [];
    let walked = 0;
    const WALK_LIMIT = 400000; // 字符预算：超长页面只标前 40 万字符，防卡顿
    let node;
    while ((node = walker.nextNode())) {
      jobs.push(node);
      walked += node.nodeValue.length;
      if (walked > WALK_LIMIT) break;
    }

    const TOKEN = /[A-Za-z][A-Za-z'-]{2,}/g;
    let count = 0;
    for (const textNode of jobs) {
      const text = textNode.nodeValue;
      TOKEN.lastIndex = 0;
      let m, last = 0, hit = false;
      const frag = document.createDocumentFragment();
      while ((m = TOKEN.exec(text))) {
        const lower = m[0].toLowerCase();
        let entry = null;
        for (const c of stemCandidates(lower)) {
          if (vocab[c]) { entry = vocab[c]; break; }
        }
        if (!entry) continue;
        const [qc, status] = entry;
        if (status === 'mastered') continue; // 已掌握不标
        hit = true;
        if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
        const span = document.createElement('span');
        span.className = 'wp-mark ' + (qc >= 3 ? 'wp-mark-hot' : 'wp-mark-learning');
        span.dataset.w = lower;
        span.title = qc >= 3 ? '顽固词（查过 ≥3 次）· 点击看卡片' : '学习中的词 · 点击看卡片';
        span.textContent = m[0];
        frag.appendChild(span);
        count++;
        last = m.index + m[0].length;
      }
      if (hit) {
        if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
        textNode.parentNode.replaceChild(frag, textNode);
      }
    }
    if (count > 0) {
      markState = 'on';
      markCount = count;
      document.addEventListener('click', markClickHandler, true);
    } else {
      markStyleEl.remove();
      markStyleEl = null;
    }
    return count;
  }

  function clearMarks() {
    const parents = new Set();
    document.querySelectorAll('.wp-mark').forEach(span => {
      parents.add(span.parentNode);
      span.replaceWith(document.createTextNode(span.textContent));
    });
    parents.forEach(p => p?.normalize?.()); // 合并相邻文本节点，恢复页面原状
    markStyleEl?.remove();
    markStyleEl = null;
    document.removeEventListener('click', markClickHandler, true);
    markState = 'off';
    markCount = 0;
  }

  async function toggleMarks() {
    if (markState === 'on') { clearMarks(); return { marked: false, count: 0 }; }
    const vocab = await new Promise(res => {
      try {
        chrome.runtime.sendMessage({ type: 'getVocabForMark' },
          r => res(chrome.runtime.lastError ? null : r));
      } catch { res(null); }
    });
    if (!vocab || typeof vocab !== 'object') return { marked: false, count: 0 };
    const count = markPage(vocab);
    return { marked: count > 0, count };
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg?.type === 'toggleMark') {
      toggleMarks().then(sendResponse);
      return true; // 异步响应
    }
    if (msg?.type === 'markState') {
      sendResponse({ marked: markState === 'on', count: markCount });
      return false;
    }
  });
})();
