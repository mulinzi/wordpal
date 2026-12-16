# WordPal 词伴 — 技术方案

> 版本：v0.25.0 · 2026-09-07（功能清单见 FEATURES.md，产品定位见 PRD.md，上架流程见 PUBLISHING.md）

## 1. 技术选型决策

| 决策 | 选择 | 理由 |
|---|---|---|
| 扩展规范 | Manifest V3 | Chrome 强制要求 |
| 代码形态 | **纯原生 JS，无构建** | 零工具链，chrome://extensions 加载即用；工程化（Vite+TS）留到真正需要时 |
| 浮窗样式 | Shadow DOM | 彻底隔离页面 CSS 污染 |
| 存储 | IndexedDB（原生薄封装） | 生词库结构化存储，无第三方依赖 |
| 复习算法 | SM-2（手写 ~60 行） | Anki 验证过的经典算法 |
| 翻译主力 | **任意 OpenAI 兼容 LLM**（默认 GLM-4-Flash 免费） | BYOK：apiBase/modelName/apiKey 全可配，DeepSeek/Kimi/通义改配置即用 |
| 翻译兜底 | 百度翻译接口（国内）/ Google gtx（海外） | 无 Key 用户也能用；auto 模式自动路由 |
| 词典补充 | dictionaryapi.dev（英）/ Jisho（日），**注册表驱动 + 设置开关** | 免 key；与主翻译并行，失败静默 |
| 发音 | 真人录音优先（词条 audioUrl → 有道 dictvoice），SpeechSynthesis TTS 兜底 | 录音听感远好于 TTS；TTS 免费兜底（v0.24 起，见 §4 发音播放链） |
| 定时 | chrome.alarms | MV3 Service Worker 会休眠，不能用 setInterval |

## 2. 架构

```
┌─ content/content.js ──────────────────────────────────┐
│  划词监听 → Shadow DOM 浮窗（渲染+交互）                │
│  25s 看门狗 + requestSeq 竞态防护                       │
│  ──chrome.runtime.sendMessage──┐                      │
└────────────────────────────────┼──────────────────────┘
┌─ background.js (Service Worker, ES module)            │
│  消息路由 · 设置存取（含旧字段迁移）· 生词写入/导入      │◄┘
│  复习打卡 reviewLog · alarms → 到期数 → 图标角标        │
│  ├─ lib/translator.js  语言判定 + 翻译路由 + 卡片生成   │
│  │    ├─ provider：llm（OpenAI 兼容）/ baidu / gtx     │
│  │    ├─ 正向：单词卡/多词标注/句子学习点               │
│  │    ├─ 反向：中→外语（卡片语言=输出语言）             │
│  │    └─ SUPPLEMENT_SOURCES 词典源注册表（可开关）      │
│  ├─ lib/db.js          IndexedDB 封装（tombstone）     │
│  └─ lib/sm2.js         SM-2 + mergeEntry（同步预留）   │
├─ popup/    今日打卡 + 待复习数 + 三个快捷入口           │
├─ newtab/   复习卡片流（覆盖新标签页，四档评分）         │
└─ options/  设置（v0.25 侧边栏四 tab）+ 生词库（筛选/导入/导出）   │
```

**关键设计：`lang` 是词条上的数据字段，不是代码分支。** 词库、SM-2、复习、筛选、导入导出、反向查询全部不感知具体语言——加一门语言 ≈ 十来处一行映射（见 §7）。

## 3. 目录结构

```
wordpal/
├─ manifest.json            # MV3：permissions=[storage, alarms]，host_permissions=<all_urls>
├─ background.js            # 消息路由 + 生词写入/导入 + 打卡 + alarms 角标
├─ lib/
│  ├─ db.js                 # IndexedDB 封装（words 墓碑软删除 + queryLog 查询流水轮转）
│  ├─ sm2.js                # SM-2 间隔重复 + mergeEntry 合并规则
│  └─ translator.js         # 语言判定（detectLang/resolveLang）+ provider + 词典注册表
├─ content/
│  ├─ content.js            # 划词监听 + 浮窗（样式内联于 shadow root）
│  └─ content.css           # host 元素定位用（极少）
├─ popup/popup.html|.js
├─ newtab/newtab.html|.js   # 复习页
├─ options/options.html|.js # 设置（侧边栏：引擎/学习/词库/备份）+ 生词管理（导入解析器在此）
└─ README.md
```

## 4. 消息协议（各页面 → background）

### 端到端流程：一次划词翻译的完整旅程

```
页面 mouseup（content/content.js）
  │  取选区文本 + extractSentence 抓原句（>1500 字符弹提示上限）
  ▼
chrome.runtime.connect Port「translate」── 流式长连接（v0.21）
  ▼
background.js handleTranslate
  │ ① findCacheHit：词已在生词库？→ 直接返回已存卡片（⚡秒出，不调大模型）
  │    英语词形归一候选（studies→study 等）；查询次数/语境照常累计
  │ ② 未命中 ↓
  ▼
lib/translator.js translate() 路由
  │  detectLang / resolveLang 判定语言与方向（正向 / 反向中→外）
  │  ├─ 单词 → llmWord（大模型出学习卡 JSON：lemma/音标/释义/语境义/记忆提示）
  │  ├─ 句子 → llmSentence（译文 + 学习点）
  │  │   （或 baidu / gtx 接口引擎——快但无学习内容）
  │  └─ 并行 lookupSupplement（SUPPLEMENT_SOURCES 词典注册表）
  │      └─ v0.24 两阶段渲染：词典一回来（~0.5s）先推 {phonetic, dictSenses} 上屏
  ▼
background.js：流式 delta 逐块推回浮窗（增量累积器按键合并后整体下发）
  │  完成后 → saveWord 入 IndexedDB（新词条带 entryType/audioUrl 骨架）
  ▼
lib/db.js（存储）+ lib/sm2.js（SM-2 排期：下次复习时间）
```

代码地图：

| 文件 | 职责 |
|---|---|
| `content/content.js` | 划词监听、浮窗渲染与交互、发音播放、本页生词标记 |
| `background.js` | 消息路由、缓存命中、入库、发音代抓、耗时埋点 |
| `lib/translator.js` | 翻译引擎（llm/baidu/gtx）、语言判定、词典源注册表 |
| `lib/db.js` | IndexedDB 封装（words + queryLog） |
| `lib/sm2.js` | SM-2 复习算法 + mergeEntry 合并规则 + inferEntryType |
| `newtab/` `options/` `popup/` | 复习页 / 设置+词库 / 弹窗 |

手机端 `wordpal-mobile/www/app.js` 只有复习界面——翻译只发生在浏览器端。

### 耗时埋点（v0.24.2 接口级细分）

每次划词在**页面 F12 Console** 输出折叠分组 `[WordPal 耗时]`（console.table）。v0.24.2 起拆到**每个接口调用**一级，行按实际发生的调用动态出现：

**接口调用行（慢在哪个接口一眼定位）：**

| 阶段 | 计时点 | 典型值 |
|---|---|---|
| 缓存检查 | findCacheHit 耗时；命中则标注"命中" | 1–5 ms |
| 词典查询 | `timing.dict = {src, ms, hit}`：免费词典源耗时与命中；`src=null` 表示该语言无源/已关闭；**`ms=null` 表示"放弃等待"**（v0.24.3 搭便车机制，见下） | 300–800 ms；海外源在国内可能挂起 |
| 大模型·首字节 TTFB | `timing.llm.ttfb`：请求发出 → 响应头到达。**这里大 = 排队/网络/通道拥堵** | 0.5–3 s（免费通道波动大） |
| 大模型·首个内容块 | `timing.llm.firstChunk`：→ 吐出第一段内容。TTFB 与它的差 = 模型首 token 延迟 | ≈ TTFB + 0–2 s |
| 大模型·生成完成 | `timing.llm.total`（含 `chunks` 块数）：整卡生成完毕。**生成段 ≈ 输出 token 数 ÷ 出字速度** | 2–8 s（300–500 token 学习卡） |
| 翻译接口 | `timing.api = {name, ms}`：baidu/gtx 机翻调用（仅接口引擎路径） | 200–800 ms |
| Jisho 对照 | `timing.jisho = {ms, hit}`：单词级 secondLang=ja 时并行查；`ms=null` 同样表示放弃等待 | 300–800 ms |

**阶段汇总行（每条查询都有）：**

| 阶段 | 计时点 | 典型值 |
|---|---|---|
| 后台首个增量 | t0 → 第一个 delta（词典抢先结果在此） | ~500 ms |
| 页面收到首个内容 | 页面发出请求 → 首个 delta 到达；与上行差值 ≈ 消息往返 | +5–20 ms |
| 翻译引擎完成 | translate() 全程 = 各并行接口中的最慢者 | 2–8 s |
| 入库 | saveWord 写 IndexedDB | 2–10 ms |
| 后台总耗时 | t0 → done 下发 | ≈ 缓存+引擎+入库 |
| 页面总耗时 | 划词 → 渲染完成（用户真实感知） | ≈ 后台+消息往返 |

实现：background 的 Port 处理器建 `timing` 收集器传入 `handleTranslate` → `translate()`；translator.js 内 `llmChat` 的 `probe` 参数记录 ttfb/firstChunk/chunks/total/stream，`timedSupplement`/`timedJisho`/`timedApi` 包装各并行调用；`done` 消息携带下发，content 用 `performance.now()` 记页面侧时刻，`printTiming()` 动态行输出。缓存命中时无接口行、总耗时应 <50ms。诊断口诀：**TTFB 大 = 通道慢（排队/限流，换付费通道或小模型对比）；TTFB 小但生成完成大 = 出字慢/输出长（学习卡 300–500 token 是结构性成本）；两者都小但总耗大 = 看词典/接口行。**

**词典源搭便车机制（v0.24.3）**：dictionaryapi.dev / jisho.org 是海外免费源，国内网络下可能挂起到 8s 超时——此前 `Promise.all` 会等最慢者，LLM 1.5s 生成的卡片被拖到 8s（真实案例：improvements 总耗 8015ms，其中 LLM 仅 1522ms、词典挂 8002ms 未命中）。现在：LLM 路径用 `bonusRace`（主调用完成后宽限 300ms，回不来按未命中处理，请求后台继续跑完但不进卡片）；接口引擎路径（词典是卡片音标/释义来源）用 `budgetRace` 固定 2500ms 预算。被放弃时 `timing.dict.ms=null`，耗时表显示"放弃等待"；background 在 done 后置 `alive=false`，吞掉迟到 delta 防止卡片闪回渐进视图。想彻底不发请求：设置页关闭对应词典源开关。

### 消息一览

| type | 来源 | payload | 返回 |
|---|---|---|---|
| `translate` | content | `{text, sentence}` | 单词卡 `{kind:'word', lemma, phonetic, audioUrl?, senses, contextMeaning, tip, translation, breakdown?, alternatives?, second?, origin?, saved?}`；句子卡 `{kind:'sentence', translation, points?, second?, origin?}` |
| `savePoint` | content | `{text, note, lang, phonetic?, pos?, sentence?}` | `{ok}` — 学习点/对照表达一键入库（entryType='point'，带语境存 contexts） |
| `starWord` | content | `{word}` | `{ok, starred}` |
| `fetchAudio` | content | `{url}` | `{ok, dataUrl?}` — SW 代抓发音音频转 base64 dataURL（v0.24；绕过页面 CSP 的 media-src 限制） |
| `getVocabForMark` | content | — | `{word: [queryCount, status]}` — 本页生词标记的数据包（v0.24，仅英语有效词条） |
| `importWords` | options | `{entries:[{word, phonetic?, translation?}]}` | `{ok, added, skipped}` — 重复跳过、墓碑复活、语言自动识别 |
| `getDue` | popup/newtab | — | `{dueCount, total, mastered, todayReviewed, streak}` |
| `getDueWords` | newtab | — | 到期词条数组（按 dailyReviewLimit 截断；收藏优先、顽固词其次） |
| `review` | newtab | `{word, quality}` | `{ok, entry}` — quality ∈ 1/3/4/5；同时写 reviewLog 打卡 |
| `listWords` | options | `{query}` | 词条数组（按 lastSeenAt 倒序） |
| `deleteWord` | options | `{word}` | `{ok}` — 软删除（墓碑） |
| `getSettings` / `setSettings` | 各页 | — / settings 子集 | 合并后的 settings |
| `exportAll` | options | — | `{app:'wordpal', backupVersion, exportedAt, settings, reviewLog, words, queryLog}` — 完整备份（words 含墓碑；queryLog 为 v0.23+） |
| `importAll` | options | `{data}` | `{ok, added, merged, settingsRestored, logsAdded}` — 词条经 `mergeEntry` 合并（较新优先、进度不回退），设置覆盖，打卡按日取 max，查询流水 word+at 去重 |

注：词典补充查询不再走独立消息——`translate` 内部并行调 SUPPLEMENT_SOURCES，结果合并进卡片返回。

**流式通道（v0.21 新增）**：content ↔ background 另有一条 `chrome.runtime.connect({name:'translate'})` Port 长连接。content 发 payload 后，background 执行与 `translate` 消息完全相同的 `handleTranslate`，但大模型引擎每生成一块就推 `{status:'delta', fields}`（`extractPartialFields` 从累积的部分 JSON 提取已闭合字段），完成推 `{status:'done', result, timing}`（timing = v0.24.2 接口级耗时对象，见上节），失败推 `{status:'error', message}`；缓存命中与接口引擎无 delta，直接 done。sendMessage 版 `translate` 保留（非流式，向后兼容）。

**两阶段渲染（v0.24）**：单词查询时 background 在 Port 上维护增量累积器——词典补充源（~0.5s）先推 `{phonetic, dictSenses}`，LLM 流式字段随后按键覆盖合并下发；浮窗在 LLM 释义到达前先显示「⚡ 词典抢先结果」。`dictSenses` 仅用于渐进渲染，不进最终卡片（卡片里叫 `enSenses`）。

**发音播放链（v0.24）**：`词条 audioUrl（词典真人录音）→ 有道 dictvoice（英语）→ 系统 TTS`。content 经 `fetchAudio` 由 SW 代抓成 dataURL 播放；扩展页与手机 WebView 直接播 URL。audioUrl 来自 dictionaryapi.dev 的 `phonetics[].audio`，查词时随卡片入库。

## 5. 存储 Schema

**chrome.storage.local → settings**（`getSettings` 做默认值合并 + 旧字段迁移 glmKey→apiKey、provider 'glm'→'llm'）：
```js
{ apiKey: '', apiBase: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
  modelName: 'glm-4-flash',
  provider: 'auto',        // auto | llm | baidu | gtx
  baiduAppId: '', baiduKey: '',
  targetLang: 'en',        // 学习语言：en | ja | ko
  secondLang: '',          // 第二语言对照：'' | ja | ko
  reverseLookup: true,     // 反向查询（中→外语）总开关
  dictSources: { dictapi: true, jisho: true },  // 与 SUPPLEMENT_SOURCES 逐条对应
  customPrompt: '',        // 追加式自定义指令（≤200 字，主 prompt 代码常量不可覆盖）
  autoSave: true, autoStar: false,
  dailyReviewLimit: 50,
  tombstoneDays: 0 }       // 墓碑保留天数：0=永久
```

**chrome.storage.local → reviewLog**：`{'2026-09-02': 12, ...}` 按日计数的复习打卡；streak 计算时当天未复习不算断签。

**IndexedDB `wordpal` → store `queryLog`**（v0.23 新增，DB v2；自增 `id`，索引：`byWord`、`byAt`）：
```js
{ word, at, url, sentence, lang }   // 每次查询一条流水
```
轮转策略：每词保留最近 50 条（`planRotation`），超 365 天物理清理（`pruneQueryLog`，随 due-check 闹钟执行）；`saveWord` 记日志失败静默，不拖垮翻译主流程；导出剥离自增 id，导入按 `word+at` 去重合并（`diffQueryLog`）。公开格式见 docs/DATA.md。

**IndexedDB `wordpal` → store `words`**（keyPath: `word`，索引：`nextReviewAt`、`status`）：
```js
{ word,              // 主键：小写规范化的 lemma
  lang,              // en | ja | ko | ...（数据字段，新语言零迁移）
  entryType,         // v0.24：'word' | 'phrase' | 'point'（学习点），inferEntryType 推断 + 存量回填
  origin,            // 可选 'reverse'：反向查询来源；首触标记，正向查询不覆盖
  phonetic,          // 英=音标 / 日=假名 / 韩=罗马音
  audioUrl,          // v0.24：真人发音录音 URL（dictionaryapi.dev），播放链最优先
  senses: [{pos, meaning}], translation, contextMeaning, tip,
  contexts: [{sentence, url, title, ts}],   // 最多 10 条，词库页可跳回原文
  queryCount,        // ≥3 → 顽固词（SM-2 easiness 上限 1.8）
  starred, firstSeenAt, lastSeenAt,
  // SM-2 状态
  easiness: 2.5, interval, repetitions, nextReviewAt,  // 新词=now，当天可复习
  status,            // new | learning | review | mastered
  lastQuality,
  // 云同步钩子
  updatedAt, deletedAt }   // deletedAt=墓碑，保留期由 tombstoneDays 控制
```

### 多端同步设计（已埋钩子，后端未建）
- 模型：本地优先 + 云端中转；单端点双向增量同步 `POST /sync {since, changes} → {serverTime, changes}`
- 合并规则已实现于 `lib/sm2.js` 的 `mergeEntry()`：标量取 `updatedAt` 新者、`queryCount` 取 max、`contexts` 按 sentence+url 去重、`starred` true 优先、较新 tombstone 使删除生效
- 认证规划：免注册配对码（6 位码绑定多设备）

## 6. 翻译 Provider 与词典源

### LLM（主力）：任意 OpenAI 兼容服务
- 默认 `POST {apiBase}`（智谱 GLM-4-Flash），`Authorization: Bearer {apiKey}`，模型可换
- 四种卡片生成函数：`llmWord`（单词卡+多词 breakdown）、`llmSentence`（译文+学习点）、`llmReverseWord` / `llmReverseSentence`（中→外）
- 全部 JSON-mode 输出 + `extractJSON` 正则兜底解析；prompt 含硬约束（学习点必须逐字摘自指定文本、第二语言字段绝不能返回中文）
- `customPrompt` 以追加方式拼在 prompt 末尾（200 字上限）；解析失败且有自定义指令时，报错文案引导用户清空
- `provider: 'auto'` = 有 apiKey → llm，有百度配置 → baidu，否则 → gtx

### 百度翻译（接口兜底，国内可用）
- 通用翻译 API，`BAIDU_LANG` 映射 `{zh, en, jp, kor}`；手写 MD5 签名（appid+q+salt+key）

### Google gtx（接口兜底，海外）
- `GET translate.googleapis.com/translate_a/single?client=gtx&...&tl={目标}`，`tl` 已参数化支持多语言

### 词典源注册表 `SUPPLEMENT_SOURCES`
```js
[{ id: 'dictapi', name: '...', lang: 'en', lookup: word => ... },
 { id: 'jisho',  name: '...', lang: 'ja', lookup: word => ... }]
```
- 每个源 = 一条数据 + 设置页一个开关（`dictSources[id]`）；新增词典源只需加一条注册
- **Jisho 双重角色**：① 日语正向卡的词典补充；② `secondLang=ja` 时单词级日语对照优先取 Jisho（`second.source='jisho'`，卡片标注来源），未命中回退 LLM——此路径不依赖大模型，百度/gtx 引擎下也可用
- 反向查询不接 Jisho（需先拿到译文才能查，串行不值）

### 超时与竞态
- fetch 全部包 AbortController：baidu·gtx 12s / 词典补充 8s
- LLM 流式（v0.21 起）：**15 秒无新块判死**（每收到一块自动续时）+ 120 秒总长上限——取代旧的 20s 整体超时（长句/段落在免费通道上稳定超 20s，是"长文本翻译不出来"的根因之一）；端点忽略 stream 参数时回退整读
- content 层 25s 看门狗，流式期间每次增量自动续命；`requestSeq` 单调递增，快速连划时丢弃过期响应

## 7. 多语言与反向查询

- `detectLang()`：假名→ja、谚文→ko、拉丁字母→en、**纯汉字→zh**、其他→'other'（跟随 targetLang）
- `resolveLang()` 仲裁纯汉字歧义（核心规则）：
  - `reverseLookup` 关闭 → 旧行为（ja 模式按日语词，其余跟随 targetLang）
  - ja 模式下：命中 `SIMPLIFIED_ONLY`（约 130 个简体独有字形，与日本新字体码位不同）或纯汉字 >5 字 → 'zh'（反向 中→日）；否则按日语词（設計・情報 等旧行为保留）
  - 已知边界：全日共用汉字短词（人工智能 等）在 ja 模式仍判 ja，靠 LLM 容错
- **反向查询的架构红利**：卡片 `lang = 输出语言`，因此复习/对照/朗读/筛选全部复用正向链路；`origin='reverse'` 仅作首触来源标记
- content 放行规则（`isTranslatable`）：拉丁字母/假名谚文总是放行；纯汉字在 ja 模式或 reverseLookup 开启时放行；`extractSentence` 断句符含中文标点
- **加一门语言的成本**：`LANG_NAME` / `BAIDU_LANG` / TTS 语音 / UI 三处下拉 / 徽标映射 ≈ 十处一行改动；唯一真工作是拉丁语系检测（法德西与英语同字母，需变音符启发式 + 信任 targetLang）。语言数超过 ~6 门时，把散落映射收敛为 `LANG_PROFILES` 配置表（同 SUPPLEMENT_SOURCES 注册表模式）

## 8. 划词监听要点（content.js）

- `mouseup` 取 `window.getSelection()` 文本与选区矩形定位；> `MAX_SELECT`（1500 字符，v0.21 起，原 300）弹提示说明上限（此前静默忽略，用户无从得知原因）
- 排除：`input/textarea/[contenteditable]`、自家 shadow host 内
- 词/句判定（`isWordLike`）：拉丁语系 ≤3 个空格分隔词；日韩中按字符数 ≤8
- 关闭：Esc、点击浮窗外（`composedPath()` 不含 host）
- 浮窗内交互 `stopPropagation`，避免触发"点外部关闭"

## 9. 后台任务

- `chrome.alarms.create('due-check', {periodInMinutes: 30})` → `countDue(now)` → `setBadgeText`（>99 显示 99）；同时按 `tombstoneDays` 清理过期墓碑
- 每次 saveWord / savePoint / importWords / review / deleteWord 后即时刷新角标
- `onInstalled` / `onStartup` 也刷新一次

## 10. 开发调试

1. `chrome://extensions` → 开发者模式 → 加载已解压扩展 → 选 `wordpal/` 目录
2. content 调试：目标页面 DevTools（浮窗在 shadow root 内，Elements 面板展开 host 可见）
3. background 调试：扩展管理页点 "Service Worker" 链接看 console
4. 改代码后：扩展管理页点刷新按钮，页面需重新加载
5. **扩展 ID 已固定（v0.21 起）**：manifest 内置 `key`（RSA 公钥，私钥 `wordpal-key.pem` 在仓库根、不进 zip），ID 恒为 `ifnoiihomfdmilnagdlnejeadkegdhnf`。
   - **日常更新（零数据操作）**：新版文件**覆盖当前加载的那个目录** → 扩展管理页点刷新。注意两个坑：换路径加载同 ID 扩展会被 Chrome 拒绝（duplicate ID）；点"移除"旧加载项会**清空** IndexedDB 与 storage——所以更新 ≠ 移除重装，是覆盖 + 刷新
   - **换目录 / 从 v0.20 及之前迁移**：设置页「备份与迁移」导出完整 JSON（v0.22 起，含复习进度/设置/打卡；更旧版本在设置页 F12 控制台跑导出脚本）→ 新版「恢复备份」无损合并（mergeEntry 较新优先）
   - **将来上架商店**：商店包用同一 key → 同 ID 原位更新，商店版自动更新、数据平滑过渡

## 11. 后续技术路线

- **语言扩展**：第 4 门语言起做拉丁检测启发式；~6 门起收敛 `LANG_PROFILES` 配置表
- **本地 ECDICT**：裁剪词频前 10 万词 → 压缩打包 → 首次启动入 IndexedDB（离线单词卡）
- **句中生词高亮**：翻译句子时对 token 匹配生词库
- **BYO 词典端点**：注册表第三层——用户自定义 URL 模板 + JSON 字段映射（host_permissions 已是 `<all_urls>`，无权限障碍）
- **整页翻译**：需求已讨论，待用户拍板方案
- **工程化**：迁移 Vite + TypeScript（CRXJS），待学习闭环验证后
- **同步后端**：单端点 /sync + 配对码认证，候选腾讯云 CloudBase / LeanCloud（先验证复习习惯再投入）
