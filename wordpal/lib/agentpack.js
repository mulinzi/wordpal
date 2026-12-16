// Agent 迁移包组装器（v0.27.1）
// 把 使用说明 + 学习画像 + 数据格式规范(DATA.md) + Agent 读写规则(SKILL.md) + 全量学习数据 JSON
// 拼成一个自包含 Markdown——用户把这一个文件拖给任何 AI/Agent 即完成迁移。
// 铁律：data 来自 background 的 getAgentData，绝不包含 settings / API Key。
// 纯函数无 chrome API，node 可单测。

const INSTRUCTIONS = `# WordPal 词伴 · Agent 迁移包

> 本文件 = 一个用户的全部语言学习数据 + 完整格式规范，自包含。
> 不含任何 API Key / 账号信息（设置项已整体剔除）；但含个人学习轨迹，分享前请知悉。

## 给 AI 的使用说明

你是一个正在接收用户学习数据的 Agent。本文件包含四个部分：

1. **学习画像**——用户水平速览（统计摘要，先读它建立印象）
2. **数据格式规范**——字段级说明，读写数据前必读
3. **Agent 读写规则（SKILL）**——识别、读取用法、写入规则
4. **全量学习数据**——文末 \`\`\`json 代码块，取出后 JSON.parse 即可

写入或回传数据时，遵守第 3 部分的规则（只增不改不删、写入刷新 updatedAt、私有字段用 x- 前缀等）。
附带说明：文末的 JSON 单独保存为 .json 文件后，可被 WordPal 扩展的「恢复备份」直接导入。
`;

/**
 * @param {object} p
 * @param {string} p.dataMd   docs/DATA.md 全文（数据格式规范）
 * @param {string} p.skillMd  SKILL.md 全文（Agent 读写规则）
 * @param {string} p.profileMd 学习画像 Markdown（buildProfile 产物）
 * @param {object} p.data     全量学习数据（getAgentData 产物，无 settings）
 * @returns {string} 自包含 Markdown
 */
export function buildAgentPack({ dataMd = '', skillMd = '', profileMd = '', data }) {
  const date = new Date(data?.exportedAt || Date.now()).toISOString().slice(0, 10);
  // 紧凑单行 JSON：文件更小；且保证内部不会出现行首 ``` 破坏代码围栏
  const json = JSON.stringify(data);
  return `${INSTRUCTIONS}
> 导出时间：${date} · 格式：${data?.format || 'wordpal-learning-data'} v${data?.formatVersion || 1}

---

## 一、学习画像（速览）

${profileMd}

---

## 二、数据格式规范

${dataMd}

---

## 三、Agent 读写规则（SKILL）

${skillMd}

---

## 四、全量学习数据（JSON）

\`\`\`json
${json}
\`\`\`
`;
}
