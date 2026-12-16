<!-- 同步副本：源文件为仓库 docs/DATA.md，改动请改源文件后重新拷贝 -->

# WordPal 数据规范（DATA.md）

> 这份文档定义 WordPal 备份文件的**公开数据格式**。
> 目标：让任何产品、任何模型、任何 agent 拿到这份 JSON 都能读懂并使用——
> 你的词汇数据是跟随你个人成长的私人资产，不属于任何一个 App。
>
> 版本：wordpal-learning-data v1（= backupVersion 1）｜ 更新：2026-09-07（v0.27）

---

## 1. 顶层结构

```json
{
  "app": "wordpal",
  "format": "wordpal-learning-data",
  "formatVersion": 1,
  "backupVersion": 1,
  "exportedAt": 1757300000000,
  "settings": { ... },
  "reviewLog": { "2026-09-05": 12 },
  "words": [ ... ],
  "queryLog": [ ... ]
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `format` | string | 固定 `"wordpal-learning-data"`（v0.27 新增）。**生态中性的格式名**：任何 agent 读文件头即可识别并按本文档处理，无需认识 WordPal 这个产品 |
| `formatVersion` | number | 格式版本，当前为 `1`（见 §6 版本策略；与 backupVersion 同步演进） |
| `app` | string | 固定 `"wordpal"`（向后兼容旧读取方；新读取方优先认 `format`） |
| `backupVersion` | number | 同 `formatVersion`，保留给 v0.27 之前的读取方 |
| `exportedAt` | number | 导出时间，Unix 毫秒 |
| `settings` | object | 扩展设置（含 LLM 配置，**含 API Key，分享文件前注意**） |
| `reviewLog` | object | 复习打卡：`{ "YYYY-MM-DD": 当日复习次数 }` |
| `words` | array | 词条全量（**含已删除的墓碑词条**，见 §3） |
| `queryLog` | array | 查询流水（v0.23 新增，**可选**，旧备份没有此字段） |

## 2. 词条（words[]）

| 字段 | 类型 | 说明 |
|---|---|---|
| `word` | string | 主键。小写规范化后的 lemma |
| `lang` | string | 学习语言：`en` / `ja` / `ko` / ... |
| `entryType` | string | 词条分类（v0.24 新增，**可选**）：`word` 单词 / `phrase` 短语 / `point` 学习点（「＋」存入的搭配、对照表达）。缺省时可按内容推断：拉丁语系含空格→phrase，中日韩超 8 字→phrase，否则 word |
| `phonetic` | string | 英语=音标，日语=假名读音 |
| `audioUrl` | string | 真人发音录音 URL（v0.24 新增，**可选**，多为 Wikimedia 音频）；播放时优先于 TTS |
| `senses` | array | `[{ pos, meaning }]` 词性+释义列表。学习点词条只有一条且 pos 为 `搭配`/`对照` |
| `translation` | string | 整词/整句译文（无 senses 时的兜底释义） |
| `contextMeaning` | string | 「在此句中」的语境义 |
| `tip` | string | 记忆提示（词根/联想等） |
| `contexts` | array | 语境记录 `[{ sentence, url, title, ts }]`，最多 10 条，新在前。`sentence` 可为空串（抓句失败的页面仅存来源链接） |
| `queryCount` | number | 查询次数（≥3 视为顽固词信号） |
| `starred` | boolean | 是否收藏 |
| `origin` | string? | `"reverse"` 表示来自反向查询（中→外）；缺省=正向 |
| `firstSeenAt` / `lastSeenAt` | number | 首次/最近一次遇见，Unix 毫秒 |
| **SM-2 状态** | | |
| `easiness` | number | 难度系数，初始 2.5，下限 1.3 |
| `interval` | number | 当前间隔（天） |
| `repetitions` | number | 连续答对次数 |
| `nextReviewAt` | number | 下次到期时间，Unix 毫秒 |
| `status` | string | `new` / `learning` / `review` / `mastered`（interval≥21 天） |
| `lastQuality` | number? | 最近一次评分 0-5（UI 四档：1 不认识 / 3 模糊 / 4 认识 / 5 秒杀） |
| **同步钩子** | | |
| `updatedAt` | number | 任何字段变化都会刷新——合并仲裁的唯一时钟 |
| `deletedAt` | number? | 非空=墓碑（已删除）。删除也要能同步到其他设备，所以不物理删 |

## 3. 合并规则（mergeEntry）

同一个词在两个设备各有一份时的仲裁逻辑（`lib/sm2.js`，三端同一份代码）：

1. **标量**（释义、SM-2 全部字段等）：`updatedAt` 较新的一方整体胜出
2. **例外字段**，不看新旧：
   - `queryCount`：取两边**最大值**
   - `starred`：**或运算**（任一端收藏过即收藏）
   - `contexts`：按 `sentence+url` 去重**并集**（仅 URL 无原句的记录同样保留），新的在前，截断 10 条
   - `entryType` / `audioUrl`：**非空优先**（增量字段，旧端可能没有）
   - `firstSeenAt`：取**最小值**；`lastSeenAt`：取**最大值**
3. **墓碑**：`deletedAt` 非空且较新 → 删除生效；词条较新 → 词复活

性质：无论数据从哪个方向流、流几次、什么顺序，**进度只前进不回退**。

## 4. 查询流水（queryLog[]）

每次查询一条记录，供数据分析与 agent 上下文（"这个词你在哪些文档里栽过"）：

```json
{ "word": "pipeline", "at": 1757300000000, "url": "https://...", "sentence": "...", "lang": "en" }
```

- **去重合并**：`word+at` 相同视为同一条（重复导入不翻倍）
- **轮转**：每词最多保留最近 **50** 条；超过 **365 天**的记录物理清理
- 导出时不含设备本地的自增 `id`
- 旧格式备份（v0.22 及之前）没有此字段，读取方必须容忍缺省

## 5. reviewLog 合并

按日取**最大值**：`log[day] = max(local[day], remote[day])`。streak（连续天数）由消费方按"今天未复习不算断签"规则自行计算。

## 6. 版本策略

- 只增不改（新增可选字段）→ `formatVersion` **不变**，老读取方照常工作
- 破坏性变更（改含义/删字段）→ `formatVersion` 递增，读取方按版本分支
- **对第三方工具的两条要求**：① 不认识的字段原样保留（round-trip 不丢数据）；② 写入词条必须刷新 `updatedAt`，否则合并时会被判为"旧数据"
- **`x-` 扩展约定**：任何工具/agent 需要存私有数据时，用 `x-` 前缀命名字段（如 `x-myapp-note`），可挂在顶层或任意词条上。WordPal 与遵守本文档的工具都不得触碰、不得删除 `x-` 字段——数据在多个产品间接力时不丢任何一方的私有信息

## 7. 给 agent 的使用建议

- **找顽固词**：`queryCount >= 3 && status != "mastered"`
- **按类型分流**：`entryType === "point"` 是搭配/句型学习点（适合生成情景对话），`word`/`phrase` 是常规词汇；旧数据缺该字段时按 §2 规则推断
- **最近学习轨迹**：queryLog 按 `at` 排序，配合 `url`/`sentence` 还原场景
- **生成情景对话/例句**：优先取 `nextReviewAt` 最近到期 + contexts 里有原句的词
- **隐私提示**：`contexts` 与 `queryLog` 含浏览历史（URL、原句），`settings` 含 API Key——把文件交给第三方前先脱敏
