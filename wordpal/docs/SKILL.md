<!-- 同步副本：源文件为仓库 skill/wordpal-data/SKILL.md，改动请改源文件后重新拷贝 -->

---
name: wordpal-data
description: 读写 WordPal 词伴导出的学习数据（格式 wordpal-learning-data v1）。当用户给你 wordpal 备份 JSON、学习画像 Markdown，或要求你生成/合并该格式的数据时使用。
---

# WordPal 学习数据（wordpal-learning-data v1）

用户的数据来自「WordPal 词伴」——一个划词翻译 + SM-2 间隔重复背单词的浏览器扩展。
**核心原则：这是用户的私人学习资产，跟着用户走，不属于任何 App。** 你的职责是读懂它、善用它，
并在需要写出数据时保持格式兼容，让数据能在产品之间接力不丢失。

## 识别

JSON 文件顶层含 `"format": "wordpal-learning-data"`（或旧文件的 `"app": "wordpal"`）即为本格式。
用户也可能给你一份「WordPal 学习画像」Markdown——那是同一份数据的统计摘要，直接用即可。

## 顶层结构

| 字段 | 说明 |
|---|---|
| `format` / `formatVersion` | 格式名与版本（当前 v1）。旧文件用 `app`/`backupVersion`，等价看待 |
| `exportedAt` | 导出时间，Unix 毫秒 |
| `settings` | 用户设置。**含 API Key——除非用户明确要求，不要把它的内容发出去或复述** |
| `reviewLog` | 复习打卡 `{ "YYYY-MM-DD": 次数 }`；连续天数按"今天没复习不算断签"规则计算 |
| `words` | 词条全量（含墓碑，见下） |
| `queryLog` | 查询流水（可选，旧文件没有） |

## 词条（words[]）关键字段

- `word` 主键（小写 lemma）；`lang` 学习语言 en/ja/ko；`entryType` word/phrase/point（point=搭配/对照学习点）
- `senses` `[{pos, meaning}]`；`translation` 兜底释义；`contextMeaning` 语境义；`tip` 记忆提示
- `contexts` `[{sentence, url, title, ts}]` ≤10 条新在前——**用户的真实阅读场景**
- `queryCount` 查询次数，**≥3 且未掌握 = 顽固词**
- `starred` 收藏；`origin` `"reverse"`=反向查询（中→外）积累的表达
- SM-2：`easiness`(初始2.5) / `interval`(天) / `repetitions` / `nextReviewAt` / `status`（new→learning→review→mastered，interval≥21 天为 mastered）/ `lastQuality`(0-5)
- `updatedAt` 合并仲裁时钟；`deletedAt` 非空=已删除的墓碑（默认跳过，除非做合并）
- 完整字段表与合并规则见项目仓库 `docs/DATA.md`（本文件是其摘要）

## 怎么用（读取场景）

- **个性化教学**：优先拿 顽固词（queryCount≥3 未掌握）、`nextReviewAt` 最近到期的词、recent 新词出题/出例句
- **了解学习语境**：`contexts[].url` 域名分布 = 用户常读的网站类型；`sentence` 是现成的真题语境
- **学习轨迹**：`queryLog` 按 `at` 排序，回答"这个词在哪些文档里栽过"
- **隐私**：`contexts`/`queryLog` 含浏览历史，`settings` 含 API Key。用户把数据交给你是信任——不要把原文转发给第三方服务，不要复述 Key

## 怎么写（生成/合并场景）

1. **只增不改不删**：你不认识的字段（包括别人的 `x-` 字段）原样保留，round-trip 不丢数据
2. **写入词条必须刷新 `updatedAt = 当前毫秒`**，否则 WordPal 合并时会把你的数据判为"旧数据"丢掉
3. **合并仲裁**：标量取 updatedAt 较新方；`queryCount` 取最大值；`starred` 或运算；`contexts` 按 sentence+url 去重并集截 10 条；墓碑较新则删除生效
4. **你的私有数据用 `x-` 前缀**（如 `x-myapp-note`），可挂顶层或词条上——其他遵守本格式的工具都不会碰它
5. 新词词条最小集：`word`、`lang`、`updatedAt`；建议补 `firstSeenAt`/`lastSeenAt`、SM-2 默认值（easiness 2.5, interval 0, repetitions 0, nextReviewAt=now, status "new"）
