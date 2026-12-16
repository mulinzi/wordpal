// WordPal 设置页：设置管理 + 生词库管理
import { buildAgentPack } from '../lib/agentpack.js';

function send(msg) {
  return new Promise(resolve => chrome.runtime.sendMessage(msg, resolve));
}

// 复制到剪贴板：clipboard API 失败（扩展页无 clipboardWrite 权限）时退 execCommand 兜底
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* 忽略 */ }
    ta.remove();
    return ok;
  }
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

const STATUS_LABEL = { new: '新词', learning: '学习中', review: '复习中', mastered: '已掌握' };

// ---------- 设置 ----------

// 引擎配置状态徽标（v0.25.1 起不再有蓝框高亮，界面统一无框）
function updateEngineUI() {
  const apiKey = document.getElementById('apiKey').value.trim();
  const baiduOk = !!(document.getElementById('baiduAppId').value.trim() && document.getElementById('baiduKey').value.trim());
  const llmState = document.getElementById('llmState');
  llmState.textContent = apiKey ? '✅ 已配置' : '未配置';
  llmState.className = 'state ' + (apiKey ? 'ok' : 'no');
  const baiduState = document.getElementById('baiduState');
  baiduState.textContent = baiduOk ? '✅ 已配置' : '未配置';
  baiduState.className = 'state ' + (baiduOk ? 'ok' : 'no');
}
['provider', 'apiKey', 'baiduAppId', 'baiduKey'].forEach(id => {
  document.getElementById(id).addEventListener('change', updateEngineUI);
  document.getElementById(id).addEventListener('input', updateEngineUI);
});

async function loadSettings() {
  const s = await send({ type: 'getSettings' });
  document.getElementById('apiBase').value = s.apiBase || '';
  document.getElementById('modelName').value = s.modelName || '';
  document.getElementById('apiKey').value = s.apiKey || s.glmKey || ''; // glmKey 为旧版字段
  document.getElementById('provider').value = s.provider || 'auto';
  document.getElementById('targetLang').value = s.targetLang || 'en';
  document.getElementById('secondLang').value = s.secondLang || '';
  document.getElementById('dictDictapi').checked = s.dictSources?.dictapi !== false;
  document.getElementById('dictJisho').checked = s.dictSources?.jisho !== false;
  document.getElementById('autoSave').checked = !!s.autoSave;
  document.getElementById('cacheLookup').checked = s.cacheLookup !== false;
  document.getElementById('reverseLookup').checked = s.reverseLookup !== false;
  document.getElementById('autoStar').checked = !!s.autoStar;
  document.getElementById('baiduAppId').value = s.baiduAppId || '';
  document.getElementById('baiduKey').value = s.baiduKey || '';
  document.getElementById('tombstoneDays').value = String(s.tombstoneDays ?? 0);
  document.getElementById('dailyReviewLimit').value = s.dailyReviewLimit || 50;
  document.getElementById('reviewAutoSpeak').checked = s.reviewAutoSpeak !== false;
  document.getElementById('customPrompt').value = s.customPrompt || '';
  updateEngineUI();
}

// 预设一键填入（点击替换，手动可再改）
document.querySelectorAll('.preset').forEach(btn => {
  btn.addEventListener('click', () => {
    document.getElementById('customPrompt').value = btn.dataset.p;
  });
});

document.getElementById('btnSave').addEventListener('click', async () => {
  await send({
    type: 'setSettings',
    settings: {
      apiBase: document.getElementById('apiBase').value.trim(),
      modelName: document.getElementById('modelName').value.trim(),
      apiKey: document.getElementById('apiKey').value.trim(),
      provider: document.getElementById('provider').value,
      targetLang: document.getElementById('targetLang').value,
      secondLang: document.getElementById('secondLang').value,
      dictSources: {
        dictapi: document.getElementById('dictDictapi').checked,
        jisho: document.getElementById('dictJisho').checked,
      },
      autoSave: document.getElementById('autoSave').checked,
      cacheLookup: document.getElementById('cacheLookup').checked,
      reverseLookup: document.getElementById('reverseLookup').checked,
      autoStar: document.getElementById('autoStar').checked,
      baiduAppId: document.getElementById('baiduAppId').value.trim(),
      baiduKey: document.getElementById('baiduKey').value.trim(),
      tombstoneDays: Number(document.getElementById('tombstoneDays').value) || 0,
      dailyReviewLimit: Number(document.getElementById('dailyReviewLimit').value) || 50,
      reviewAutoSpeak: document.getElementById('reviewAutoSpeak').checked,
      customPrompt: document.getElementById('customPrompt').value.trim().slice(0, 200),
    },
  });
  const ok = document.getElementById('saveOk');
  ok.style.display = 'inline';
  setTimeout(() => { ok.style.display = 'none'; }, 2000);
});

// ---------- 生词库 ----------

let allWords = [];
let currentFilter = '';
let currentLangFilter = '';

function applyFilter(words) {
  // 先按语言过滤（多语言学习：英语/日语/韩语同库）
  const pool = currentLangFilter
    ? words.filter(w => (w.lang || 'en') === currentLangFilter)
    : words;
  switch (currentFilter) {
    case 'stubborn': return pool.filter(w => (w.queryCount || 0) >= 3);
    case 'starred': return pool.filter(w => w.starred);
    case 'reverse': return pool.filter(w => w.origin === 'reverse');
    case 'learning': return pool.filter(w => w.status === 'learning' || w.status === 'review');
    case 'mastered': return pool.filter(w => w.status === 'mastered');
    default: return pool;
  }
}

const EMPTY_HINT = {
  stubborn: '还没有顽固词——查过 3 次以上的词会出现在这里',
  starred: '还没有收藏的词',
  reverse: '还没有反向查询积累的词——划选中文试试（设置页可开关）',
  learning: '没有学习中的词',
  mastered: '还没有已掌握的词，坚持复习',
};

function hostnameOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); }
  catch { return url; }
}

function fmtDate(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (ts <= Date.now()) return '现在';
  if (d < new Date(today.getTime() + 86400000)) return '今天';
  return d.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
}

function renderTable(words) {
  const wrap = document.getElementById('tableWrap');
  if (!words.length) {
    wrap.innerHTML = `<div class="empty">${EMPTY_HINT[currentFilter] || '生词库是空的，去网页上划词吧'}</div>`;
    return;
  }
  const rows = words.map(w => {
    const src = (w.contexts || [])[0];
    const srcLink = src?.url
      ? ` <a class="srclink" href="${esc(src.url)}" target="_blank" rel="noopener" title="${esc(src.title || src.url)}">↗ ${esc(hostnameOf(src.url))}</a>`
      : '';
    return `
    <tr>
      <td><button class="wlink" data-word="${esc(w.word)}" title="查看词条详情">${esc(w.word)}</button> ${w.lang === 'ja' ? '<span class="badge st-review">日</span>' : ''}${w.lang === 'ko' ? '<span class="badge st-review">韩</span>' : ''}${w.origin === 'reverse' ? '<span class="badge st-reverse" title="反向查询（中→外）积累的词">反</span>' : ''} ${w.starred ? '<span class="star">★</span>' : ''}
          <div class="hint">${esc(w.phonetic || '')}${srcLink}</div></td>
      <td class="translation" title="${esc(w.translation || '')}">${esc(w.translation || '—')}</td>
      <td>${w.queryCount || 0}</td>
      <td><span class="badge st-${esc(w.status)}">${STATUS_LABEL[w.status] || w.status}</span></td>
      <td>${fmtDate(w.nextReviewAt)}</td>
      <td><button class="del" data-word="${esc(w.word)}" title="删除">✕</button></td>
    </tr>`;
  }).join('');
  wrap.innerHTML = `
    <table>
      <thead><tr><th>单词</th><th>释义</th><th>查询</th><th>状态</th><th>下次复习</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
  wrap.querySelectorAll('.del').forEach(btn =>
    btn.addEventListener('click', async () => {
      if (!confirm(`删除生词 "${btn.dataset.word}"？`)) return;
      await send({ type: 'deleteWord', word: btn.dataset.word });
      loadWords(document.getElementById('search').value);
    }));
  wrap.querySelectorAll('.wlink').forEach(btn =>
    btn.addEventListener('click', () => openWordDetail(btn.dataset.word)));
}

// ---------- 词条详情弹层（语境记录 + 查询流水全量展示） ----------

function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  const date = d.toLocaleDateString('zh-CN',
    sameYear ? { month: 'numeric', day: 'numeric' } : { year: 'numeric', month: 'numeric', day: 'numeric' });
  return `${date} ${d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
}

const clip = (s, n = 90) => (s && s.length > n ? s.slice(0, n) + '…' : s);

function srcLinkOf(url, title) {
  if (!url) return '';
  return ` <a href="${esc(url)}" target="_blank" rel="noopener" title="${esc(title || url)}">↗ ${esc(hostnameOf(url))}</a>`;
}

async function openWordDetail(word) {
  const resp = await send({ type: 'getWordDetail', word });
  if (!resp?.entry) return;
  const w = resp.entry;
  const logs = resp.logs || [];
  document.getElementById('mdWord').textContent = w.word;
  document.getElementById('mdPhon').textContent = w.phonetic || '';
  document.getElementById('mdTrans').textContent = w.translation || '';
  // 统计块：查询次数 / 来源站点数（流水 + 语境并集）/ 状态 / 下次复习
  const hosts = new Set([
    ...logs.map(l => l.url),
    ...(w.contexts || []).map(c => c.url),
  ].filter(Boolean).map(hostnameOf));
  const stat = (v, label) => `<div class="mstat"><b>${v}</b>${label}</div>`;
  document.getElementById('mdStats').innerHTML = [
    stat(w.queryCount || 0, '查询次数'),
    stat(hosts.size, '来源站点'),
    stat(STATUS_LABEL[w.status] || w.status, '学习状态'),
    stat(fmtDate(w.nextReviewAt), '下次复习'),
  ].join('');
  // 语境记录（词条入库的原句 + 来源）
  const ctxs = w.contexts || [];
  document.getElementById('mdCtxSec').style.display = ctxs.length ? '' : 'none';
  document.getElementById('mdCtx').innerHTML = ctxs.map(c => `
    <li><span class="t">${esc(fmtTime(c.ts))}</span>${c.sentence ? `<span class="s">${esc(clip(c.sentence))}</span>` : ''}${srcLinkOf(c.url, c.title)}</li>`).join('');
  // 查询流水（每次划词的时间 + 来源，新的在前）
  document.getElementById('mdLogSec').style.display = logs.length ? '' : 'none';
  document.getElementById('mdLogs').innerHTML = logs.map(l => `
    <li><span class="t">${esc(fmtTime(l.at))}</span>${l.sentence ? `<span class="s">${esc(clip(l.sentence))}</span>` : ''}${srcLinkOf(l.url)}</li>`).join('');
  document.getElementById('wordMask').classList.add('show');
}

function closeWordDetail() {
  document.getElementById('wordMask').classList.remove('show');
}
document.getElementById('mdClose').addEventListener('click', closeWordDetail);
document.getElementById('wordMask').addEventListener('click', (e) => {
  if (e.target.id === 'wordMask') closeWordDetail();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeWordDetail();
});

async function loadWords(query) {
  allWords = await send({ type: 'listWords', query: query || '' }) || [];
  renderTable(applyFilter(allWords));
}

let searchTimer = null;
document.getElementById('search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadWords(e.target.value.trim()), 250);
});

document.getElementById('filter').addEventListener('change', (e) => {
  currentFilter = e.target.value;
  renderTable(applyFilter(allWords));
});

document.getElementById('langFilter').addEventListener('change', (e) => {
  currentLangFilter = e.target.value;
  renderTable(applyFilter(allWords));
});

// ---------- 词表导入 ----------

// 标准 CSV 解析：支持引号包裹、"" 转义、多行字段（兼容自家导出格式）
function parseCSV(text) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(f => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some(f => f.trim() !== '')) rows.push(row);
  return rows;
}

function unquote(s) {
  const t = String(s || '').trim();
  return (t.startsWith('"') && t.endsWith('"')) ? t.slice(1, -1).replace(/""/g, '"') : t;
}

// 三种来源：① WordPal 自家导出（按表头列名取列） ② 每行「词,释义」/「词⇥释义」 ③ 每行一个词
function parseImport(text) {
  const t = String(text || '').replace(/^﻿/, ''); // 去 BOM（自家导出带 BOM）
  const firstLine = (t.split(/\r?\n/).find(l => l.trim()) || '').trim().toLowerCase();
  const entries = [];
  if (firstLine.startsWith('word,')) {
    const rows = parseCSV(t);
    const header = rows[0].map(h => h.trim().toLowerCase());
    const iW = header.indexOf('word'), iP = header.indexOf('phonetic'), iT = header.indexOf('translation');
    for (const r of rows.slice(1)) {
      const w = (r[iW] || '').trim();
      if (w) entries.push({ word: w, phonetic: r[iP] || '', translation: r[iT] || '' });
    }
    return entries;
  }
  for (const line of t.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    let word = s, mean = '';
    const tabIdx = s.indexOf('\t');
    const sepIdx = tabIdx !== -1 ? tabIdx : s.indexOf(',');
    if (sepIdx !== -1) {
      word = s.slice(0, sepIdx);
      mean = s.slice(sepIdx + 1);
    }
    word = unquote(word);
    if (word) entries.push({ word, phonetic: '', translation: unquote(mean) });
  }
  return entries;
}

async function handleImportText(text) {
  const entries = parseImport(text);
  if (!entries.length) {
    return alert('没有识别到有效词条。\n支持格式：每行一个词 / 每行「词,释义」或「词⇥释义」/ WordPal 导出的 CSV。');
  }
  if (!confirm(`识别到 ${entries.length} 个词条，确认导入？\n已在库中的词会跳过，不影响已有学习进度。`)) return;
  const resp = await send({ type: 'importWords', entries });
  alert(`导入完成：新增 ${resp?.added ?? 0} 个，跳过 ${resp?.skipped ?? 0} 个（重复或无效）`);
  loadWords('');
}

document.getElementById('btnImport').addEventListener('click', () => {
  document.getElementById('importFile').click();
});

document.getElementById('importFile').addEventListener('change', (e) => {
  const file = e.target.files[0];
  e.target.value = ''; // 清空，允许重复选同一文件
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) return alert('文件过大（>2MB），请拆分后分批导入');
  const reader = new FileReader();
  reader.onload = () => {
    const text = String(reader.result || '');
    if (text.includes('�')) {
      // 含乱码替换符：多半是老工具导出的 ANSI/GBK 文件，用 GBK 重读一次
      const retry = new FileReader();
      retry.onload = () => handleImportText(String(retry.result || ''));
      retry.readAsText(file, 'gbk');
      return;
    }
    handleImportText(text);
  };
  reader.readAsText(file);
});

// ---------- CSV 导出（可直接导入 Anki） ----------

function csvCell(s) {
  const v = String(s ?? '');
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

document.getElementById('btnExport').addEventListener('click', async () => {
  const words = await send({ type: 'listWords', query: '' }) || [];
  if (!words.length) return alert('生词库是空的');
  const header = 'word,phonetic,translation,senses,context_sentence,source_url,query_count,status';
  const lines = words.map(w => [
    csvCell(w.word),
    csvCell(w.phonetic),
    csvCell(w.translation),
    csvCell((w.senses || []).map(s => `${s.pos} ${s.meaning}`).join('; ')),
    csvCell(w.contexts?.[0]?.sentence || ''),
    csvCell(w.contexts?.[0]?.url || ''),
    w.queryCount || 0,
    w.status,
  ].join(','));
  const blob = new Blob(['﻿' + header + '\n' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `wordpal-vocab-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
});

// ---------- 完整备份 / 恢复（含复习进度、设置、打卡） ----------

document.getElementById('btnBackup').addEventListener('click', async () => {
  const data = await send({ type: 'exportAll' });
  if (!data?.words) return alert('备份失败，请重试');
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `wordpal-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
});

document.getElementById('btnRestore').addEventListener('click', () => {
  document.getElementById('restoreFile').click();
});

document.getElementById('restoreFile').addEventListener('change', (e) => {
  const file = e.target.files[0];
  e.target.value = ''; // 清空，允许重复选同一文件
  if (!file) return;
  if (file.size > 50 * 1024 * 1024) return alert('备份文件过大（>50MB）');
  const reader = new FileReader();
  reader.onload = async () => {
    let data;
    try { data = JSON.parse(String(reader.result || '')); }
    catch { return alert('文件损坏：不是有效的 JSON'); }
    if (data?.app !== 'wordpal' || !Array.isArray(data.words)) {
      return alert('这不是 WordPal 的备份文件');
    }
    const when = data.exportedAt ? new Date(data.exportedAt).toLocaleString('zh-CN') : '未知时间';
    if (!confirm(`备份时间：${when}\n包含 ${data.words.length} 个词条${data.settings ? ' + 全部设置' : ''}。\n恢复会与现有数据合并（较新优先，进度不回退），确认继续？`)) return;
    const resp = await send({ type: 'importAll', data });
    if (!resp?.ok) return alert('恢复失败，请重试');
    alert(`恢复完成：新增 ${resp.added} 个词条，合并更新 ${resp.merged} 个${resp.logsAdded ? `，查询记录 ${resp.logsAdded} 条` : ''}${resp.settingsRestored ? '，设置已一并恢复' : ''}`);
    loadSettings();
    loadWords('');
  };
  reader.readAsText(file);
});

loadSettings();
loadWords('');

// ---------- 学习画像（v0.27）：打开 tab 时现场统计，全本地 ----------

let profileMd = ''; // 最近一次生成的 Markdown（下载/复制共用）

async function loadProfile() {
  const body = document.getElementById('profileBody');
  body.innerHTML = '<div class="empty">统计中…</div>';
  const resp = await send({ type: 'getProfile' });
  if (!resp?.profile) {
    body.innerHTML = '<div class="empty">生成失败，请重试</div>';
    return;
  }
  const p = resp.profile;
  profileMd = resp.markdown || '';
  document.getElementById('profileTime').textContent = '· 生成于 ' + new Date(p.generatedAt).toLocaleString('zh-CN');
  if (!p.total) {
    body.innerHTML = '<div class="empty">词库还是空的——去网页上划几个词，这里就会长出你的画像</div>';
    return;
  }
  const STATUS_LABEL = { new: '新词', learning: '学习中', review: '复习中', mastered: '已掌握' };
  const stat = (v, label) => `<div class="pstat"><b>${v}</b><span>${label}</span></div>`;
  const stats = [
    stat(p.total, '总词量'),
    stat(p.byStatus.mastered || 0, '已掌握'),
    stat(p.streak, '连续复习 · 天'),
    stat(p.queries30, '近30天查词'),
    stat(p.reviewed30, '近30天复习'),
  ].join('');
  const langs = Object.entries(p.byLang).map(([k, n]) => `${{ en: '英语', ja: '日语', ko: '韩语' }[k] || k} ${n}`).join(' / ');
  const statusParts = ['new', 'learning', 'review', 'mastered']
    .filter(k => p.byStatus[k])
    .map(k => `${STATUS_LABEL[k]} ${p.byStatus[k]}`).join(' · ');
  const doms = p.domains.length
    ? p.domains.map(d => `
      <div class="dombar">
        <span class="h">${esc(d.host)}</span>
        <span class="bar" style="width:${Math.max(2, d.pct * 2.2)}px"></span>
        <span class="n">${d.pct}%（${d.count} 条语境）</span>
      </div>`).join('')
    : '<div class="hint">暂无——开始划词后，这里会记录你在哪些网站学英语</div>';
  const stub = p.stubborn.length
    ? `<table><thead><tr><th>单词</th><th>释义</th><th>查询次数</th></tr></thead><tbody>${p.stubborn.map(w => `
        <tr><td><b>${esc(w.word)}</b></td>
        <td class="translation" title="${esc(w.translation)}">${esc(w.translation || '—')}</td>
        <td>${w.queryCount}</td></tr>`).join('')}</tbody></table>`
    : '<div class="hint">暂无顽固词——查过 3 次以上还没掌握的词会出现在这里</div>';
  const recent = p.recent.length
    ? `<div class="chips">${p.recent.map(w => `<span class="chip"><b>${esc(w.word)}</b>${w.translation ? ` ${esc(w.translation.slice(0, 12))}` : ''}</span>`).join('')}</div>`
    : '<div class="hint">暂无</div>';
  body.innerHTML = `
    <div class="pstats">${stats}</div>
    <div class="hint" style="margin-top:10px">${esc(langs)}　｜　${esc(statusParts)}</div>
    <div class="pblock"><h3>常读领域（划词来源分布 → 当前学习语境）</h3>${doms}</div>
    <div class="pblock"><h3>🔥 顽固词 Top ${p.stubborn.length}（查过 3 次以上还没掌握）</h3>${stub}</div>
    <div class="pblock"><h3>最近在看的新词</h3>${recent}</div>`;
}

document.getElementById('btnProfileMd').addEventListener('click', () => {
  if (!profileMd) return alert('先打开「学习画像」页生成一次');
  const blob = new Blob([profileMd], { type: 'text/markdown;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `wordpal-profile-${new Date().toISOString().slice(0, 10)}.md`;
  a.click();
  URL.revokeObjectURL(a.href);
});

document.getElementById('btnFeedAi').addEventListener('click', async (e) => {
  if (!profileMd) return alert('先打开「学习画像」页生成一次');
  if (await copyText(profileMd)) {
    const btn = e.currentTarget;
    const old = btn.textContent;
    btn.textContent = '✓ 已复制，去粘贴给 AI';
    setTimeout(() => { btn.textContent = old; }, 2000);
  } else {
    alert('复制失败，请用左侧「下载画像 .md」');
  }
});

// Agent 迁移包（v0.27.1）：格式文档 + 画像 + 全量学习数据（无 settings/Key）拼成单个自包含 .md
document.getElementById('btnAgentPack').addEventListener('click', async () => {
  const btn = document.getElementById('btnAgentPack');
  btn.disabled = true;
  try {
    const [{ data, profileMd: packProfile }, dataMd, skillMd] = await Promise.all([
      send({ type: 'getAgentData' }),
      fetch(chrome.runtime.getURL('docs/DATA.md')).then(r => r.text()),
      fetch(chrome.runtime.getURL('docs/SKILL.md')).then(r => r.text()),
    ]);
    const md = buildAgentPack({ dataMd, skillMd, profileMd: packProfile, data });
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `wordpal-agent-pack-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
  } catch (e) {
    alert('导出失败：' + (e?.message || e));
  } finally {
    btn.disabled = false;
  }
});

// ---------- 侧边栏 tab 路由（v0.25） ----------
const TABS = ['engine', 'learn', 'vocab', 'profile', 'backup'];
function activateTab(tab) {
  if (!TABS.includes(tab)) tab = 'engine';
  document.querySelectorAll('.navitem').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tabpage').forEach(p => p.classList.toggle('active', p.id === 'page-' + tab));
  // 保存按钮只对有设置项的 tab 有意义；词语库/画像/备份页是操作区，藏掉避免误导
  document.getElementById('savebar').style.display = (tab === 'engine' || tab === 'learn') ? 'flex' : 'none';
  if (tab === 'profile') loadProfile(); // 每次打开现场统计，永远是最新数据
  if (location.hash !== '#' + tab) history.replaceState(null, '', '#' + tab);
}
document.querySelectorAll('.navitem').forEach(b => b.addEventListener('click', () => activateTab(b.dataset.tab)));
// popup「管理词库」打开 options.html#vocab → 直接落到词语库 tab
activateTab(location.hash.slice(1));
