// v0.24 新增逻辑回归：entryType 推断 / mergeEntry 增量字段保留 / URL-only 语境合并
// 运行：node test-entrytype.mjs（在 workspace 根目录，引用 wordpal/lib/sm2.js）
import { newEntry, mergeEntry, inferEntryType } from './wordpal/lib/sm2.js';

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ok -', name); }
  else { fail++; console.log('  FAIL -', name); }
}

console.log('entryType 推断');
ok(inferEntryType('pipeline', 'en') === 'word', '英语单词 → word');
ok(inferEntryType('run into', 'en') === 'phrase', '英语多词 → phrase');
ok(inferEntryType('食べる', 'ja') === 'word', '日语短词 → word');
ok(inferEntryType('これはペンですかどうかな', 'ja') === 'phrase', '日语超 8 字 → phrase');
ok(newEntry('break down', 'en').entryType === 'phrase', 'newEntry 自动推断短语');
ok(newEntry('greet', 'en').entryType === 'word', 'newEntry 自动推断单词');
ok(newEntry('x', 'en').audioUrl === '', 'newEntry 带 audioUrl 空串骨架');

console.log('mergeEntry 增量字段（旧端没有 entryType/audioUrl 的场景）');
const older = { ...newEntry('greet', 'en'), updatedAt: 1000 }; // 模拟旧版本词条：无这两个字段
delete older.entryType; delete older.audioUrl;
const newer = { ...newEntry('greet', 'en'), entryType: 'word', audioUrl: 'https://a.mp3', updatedAt: 2000 };
let m = mergeEntry(older, newer);
ok(m.audioUrl === 'https://a.mp3', '新端有 audioUrl → 保留');
m = mergeEntry(newer, older);
ok(m.audioUrl === 'https://a.mp3', '反向合并 audioUrl 也不丢');
const a2 = { ...newer, audioUrl: '' };
m = mergeEntry(a2, older);
ok(m.audioUrl === '', '两端都没有 → 空串不炸');
const pt = { ...newEntry('run into', 'en'), entryType: 'point', updatedAt: 3000 };
const bare = { ...newEntry('run into', 'en'), updatedAt: 1000 }; delete bare.entryType;
m = mergeEntry(bare, pt);
ok(m.entryType === 'point', '学习点类型跨端合并保留');

console.log('URL-only 语境合并（抓句失败的页面，来源链接不丢）');
const w1 = { ...newEntry('format', 'en'), updatedAt: 1000,
  contexts: [{ sentence: '', url: 'https://a.com', title: 'A', ts: 1 }] };
const w2 = { ...newEntry('format', 'en'), updatedAt: 2000,
  contexts: [{ sentence: 'Format the disk.', url: 'https://b.com', title: 'B', ts: 2 }] };
m = mergeEntry(w1, w2);
ok(m.contexts.length === 2, '有句+无句语境都保留');
ok(m.contexts[0].sentence === 'Format the disk.', '新端语境在前');
const w3 = { ...newEntry('format', 'en'), updatedAt: 3000,
  contexts: [{ sentence: '', url: 'https://a.com', title: 'A2', ts: 3 }] };
m = mergeEntry(w1, w3);
ok(m.contexts.length === 1, '同 sentence+url 去重');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
