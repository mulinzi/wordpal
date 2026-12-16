// WordPal 欢迎页（v0.26 首次安装引导）：配置免费 GLM Key 或跳过用机翻
function send(msg) {
  return new Promise(resolve => chrome.runtime.sendMessage(msg, resolve));
}

function showDone() {
  document.getElementById('setup').style.display = 'none';
  document.getElementById('done').style.display = 'block';
}

document.getElementById('btnSave').addEventListener('click', async () => {
  const key = document.getElementById('key').value.trim();
  const err = document.getElementById('err');
  if (!key) {
    err.textContent = '请先粘贴 Key，或选下方"先不配置"';
    err.style.display = 'inline';
    return;
  }
  err.style.display = 'none';
  // apiBase / modelName 在 background 已预填 GLM 默认值，这里只需存 Key
  const next = await send({ type: 'setSettings', settings: { apiKey: key } });
  if (next?.apiKey === key) showDone();
  else { err.textContent = '保存失败，请重试'; err.style.display = 'inline'; }
});

document.getElementById('btnSkip').addEventListener('click', () => window.close());
document.getElementById('btnClose').addEventListener('click', () => window.close());

// ③ 从备份恢复（v0.27.3）：兼容完整备份 JSON 与 Agent 迁移包（.md，取尾部压缩 JSON）
function extractBackup(text) {
  try { const d = JSON.parse(text); if (d?.app === 'wordpal') return d; } catch (e) { /* 不是纯 JSON，按迁移包处理 */ }
  const i = text.lastIndexOf('{"app":"wordpal"');
  if (i >= 0) {
    const tail = text.slice(i).replace(/```[\s\S]*$/, '').trim();
    try { const d = JSON.parse(tail); if (d?.app === 'wordpal') return d; } catch (e) { /* 尾部 JSON 不完整 */ }
  }
  return null;
}

const fileEl = document.getElementById('file');
const impMsg = document.getElementById('impMsg');
document.getElementById('btnImport').addEventListener('click', () => fileEl.click());
fileEl.addEventListener('change', async () => {
  const f = fileEl.files[0];
  if (!f) return;
  impMsg.className = 'hint';
  impMsg.textContent = '恢复中…';
  let data = null;
  try { data = extractBackup(await f.text()); } catch (e) { data = null; }
  if (!data) {
    impMsg.className = 'err';
    impMsg.style.display = 'inline';
    impMsg.textContent = '不是有效的 WordPal 备份文件';
    return;
  }
  const r = await send({ type: 'importAll', data });
  if (!r?.ok) {
    impMsg.className = 'err';
    impMsg.style.display = 'inline';
    impMsg.textContent = '恢复失败，请重试';
    return;
  }
  impMsg.className = 'ok';
  impMsg.textContent = `✓ 恢复完成：新增 ${r.added} 词 · 合并 ${r.merged} 词${r.settingsRestored ? ' · 设置已恢复' : ''}`;
  // Key 随备份回来了，稍候直接进入完成态
  const s = await send({ type: 'getSettings' });
  if (s?.apiKey) setTimeout(showDone, 1500);
});

// 已配置过 Key 的用户（重装/换机恢复后）直接显示完成态
send({ type: 'getSettings' }).then(s => { if (s?.apiKey) showDone(); });
