// 查询流水（queryLog）纯逻辑测试：轮转、去重合并、超龄清理边界
// 运行：node test-querylog.mjs
import { diffQueryLog, planRotation, LOG_PER_WORD } from './wordpal/lib/db.js';

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log(`  ok - ${name}`); }
  catch (e) { fail++; console.error(`  FAIL - ${name}: ${e.message}`); }
}
function eq(a, b, msg = '') {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg} 期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`);
}

const log = (word, at, extra = {}) => ({ word, at, url: '', sentence: '', lang: 'en', ...extra });

console.log('diffQueryLog：导入去重合并');

t('全新日志全部通过', () => {
  const fresh = diffQueryLog([], [log('a', 1), log('b', 2)]);
  eq(fresh.length, 2);
});

t('word+at 相同的条目被跳过（重复导入不翻倍）', () => {
  const existing = [log('a', 1), log('a', 2)];
  const fresh = diffQueryLog(existing, [log('a', 1), log('a', 3)]);
  eq(fresh.length, 1);
  eq(fresh[0].at, 3);
});

t('同词不同毫秒 → 视为两条（同秒重查不丢）', () => {
  const fresh = diffQueryLog([log('a', 1000)], [log('a', 1001)]);
  eq(fresh.length, 1);
});

t('缺 word/at 的坏条目被丢弃', () => {
  const fresh = diffQueryLog([], [{ at: 1 }, { word: 'a' }, null, log('a', 1)]);
  eq(fresh.length, 1);
});

t('空词串被丢弃', () => {
  const fresh = diffQueryLog([], [log('', 1)]);
  eq(fresh.length, 0);
});

console.log('planRotation：每词轮转');

t('未超上限不删', () => {
  const items = [log('a', 1), log('a', 2), log('b', 1)];
  eq(planRotation(items, 50).length, 0);
});

t('51 条删掉最旧的 1 条', () => {
  const items = Array.from({ length: LOG_PER_WORD + 1 }, (_, i) => log('a', i + 1));
  const del = planRotation(items);
  eq(del.length, 1);
  eq(del[0].at, 1);
});

t('超出 N 条删掉最旧 N 条，留下的都是最新的', () => {
  const items = Array.from({ length: 60 }, (_, i) => log('a', i + 1));
  const del = planRotation(items, 50);
  eq(del.length, 10);
  eq(Math.max(...del.map(d => d.at)), 10); // 删的全是 at<=10 的旧记录
});

t('乱序输入也按时间正确取舍', () => {
  const items = [log('a', 5), log('a', 1), log('a', 3), log('a', 2), log('a', 4)];
  const del = planRotation(items, 3);
  eq(del.map(d => d.at).sort(), [1, 2]);
});

t('不同词互不影响（各自独立轮转）', () => {
  const a = Array.from({ length: 55 }, (_, i) => log('a', i + 1));
  const b = Array.from({ length: 10 }, (_, i) => log('b', i + 1));
  const del = planRotation([...a, ...b], 50);
  eq(del.length, 5);
  eq(del.every(d => d.word === 'a'), true);
});

console.log('备份互通语义');

t('旧格式备份（无 queryLog 字段）→ diff 拿到 undefined 不炸', () => {
  eq(diffQueryLog([], undefined).length, 0);
});

t('双向各查 30 次合并后 ≤ 50 条且保留最新', () => {
  const pc = Array.from({ length: 30 }, (_, i) => log('a', i + 1));        // 电脑：1..30
  const phone = Array.from({ length: 30 }, (_, i) => log('a', i + 21));   // 手机：21..50（10 条重叠）
  const fresh = diffQueryLog(pc, phone);
  eq(fresh.length, 20); // 31..50 是新的
  const all = [...pc, ...fresh];
  const del = planRotation(all, 50);
  eq(del.length, 0);    // 合并后正好 50 条
  const ats = all.map(x => x.at);
  eq(Math.max(...ats), 50);
});

console.log(`\n${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
