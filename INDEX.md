# WordPal 仓库地图（INDEX.md）

> 给 AI 与人类的 100 行速览：**先读这张地图，再按需深读对应文件**——不要把整个仓库塞进上下文。
> 详细技术协议见 `docs/TECH.md`，数据格式见 `docs/DATA.md`，功能清单见 `docs/FEATURES.md`，上架流程见 `docs/PUBLISHING.md`。

## 产品是什么

Chrome 扩展（划词翻译→生词库→SM-2 复习）+ 安卓复习 App（Capacitor 套壳）。
**翻译是入口，学习是目的**。纯原生 JS，无构建步骤。

## 版本号约定（两端独立编号）

| 端 | 版本号 | 当前 | 载体 |
|---|---|---|---|
| **电脑浏览器扩展** | `v0.x`（wordpal/manifest.json 的 version） | **v0.27.3** | wordpal-vX.XX.zip |
| **安卓复习 App** | `App v1.x`（APK 文件名） | **App v1.3** | wordpal-复习-vX.X.apk |

看到"v0.27.0"= 浏览器插件；"App v1.3" = 手机端。两端的备份数据格式统一由 docs/DATA.md 定义（backupVersion 独立于此）。

## 目录结构

```
wordpal/                  Chrome 扩展（MV3，chrome://extensions 直接加载）
├── manifest.json         版本号、权限、固定 key（扩展 ID 恒定）
├── background.js         消息路由 + 翻译编排 + LLM/词典调用 + 备份恢复（service worker）
├── content.js            划词浮窗（注入页面，SSE 流式渲染，TTS）
├── lib/
│   ├── db.js             IndexedDB 薄封装：words 词条 + queryLog 查询流水（纯 JS，无 chrome 依赖）
│   ├── sm2.js            SM-2 算法 + newEntry/applyReview/mergeEntry（纯 JS，三端共用）
│   └── agentpack.js      v0.27.1 Agent 迁移包组装器（纯函数，无 chrome 依赖）
├── docs/                 打进扩展包的格式文档（DATA.md / SKILL.md 同步副本，源文件在仓库 docs/ 与 skill/）
├── newtab/               新标签页复习卡片（翻牌四档评分）
├── welcome/              v0.26 首次安装欢迎页（引导配置免费 GLM Key）
├── options/              设置页（v0.25 侧边栏五 tab：模型/学习/词库/画像/备份）+ v0.27 学习画像 + 备份/恢复
└── popup/                工具栏弹窗（开始复习/管理词库/设置 + 打卡显示）

wordpal-mobile/           安卓复习 App（Capacitor 6）
├── www/
│   ├── index.html        三屏：首页 / 复习 / 完成
│   ├── app.js            复习流 + 备份导入导出 + 通知即复习（每日送词，通知按钮直接评分）
│   └── lib/              ← 与 wordpal/lib/ 逐字一致（db.js / sm2.js，改时两边一起改）
├── android/              Capacitor 生成的安卓工程
└── BUILD.md              打包环境（JDK17/SDK/国内镜像）与重建步骤

docs/
├── PRD.md                产品定位与决策（v0.1 时期，历史文档）
├── TECH.md               技术协议全书：翻译主流程/消息协议/settings schema/超时竞态/更新流程
├── FEATURES.md           逐版本功能清单（最新版本看这里）
├── DATA.md               备份数据规范（公开格式，供第三方/agent 使用）
└── PUBLISHING.md         上架流程：扩展商店（Edge/CWS）+ 安卓商店（酷安/Play/国内）

test-*.mjs                纯逻辑测试（node 直接跑，不依赖浏览器）
wordpal-key.pem           扩展签名私钥【绝不进 zip、勿外泄】
```

## 架构铁律（改代码前必读）

1. **lib/ 是纯 JS 净土**：`db.js`、`sm2.js` 不含任何 `chrome.*` 调用——手机端逐字复用，改动必须两端同步
2. **注册表扩展点**：翻译引擎（LLM/百度/gtx）与词典源（dictapi/Jisho）都是"加一条数据+一个开关"即可新增，不要散写 if-else
3. **合并仲裁只看 updatedAt**：任何写入词条的地方必须刷新 `updatedAt`，否则同步时会被判为旧数据丢弃
4. **删除=墓碑**：永远用 `deleteWord` 软删除，物理删除只发生在墓碑清理
5. **日志失败静默**：queryLog 是旁路，永不允许拖垮翻译主流程

## 常用任务入口

| 要做什么 | 改哪里 | 跑什么验证 |
|---|---|---|
| 加翻译引擎/词典源 | background.js 注册表 + options 设置项 | test-backup.mjs 回归 |
| 改复习算法/合并规则 | lib/sm2.js（两端同步！） | test-backup.mjs + test-querylog.mjs |
| 改词条字段 | lib/sm2.js newEntry + docs/DATA.md | 同上 |
| 改备份格式 | background.js exportAll/importAll + 手机端 app.js + DATA.md | test-backup.mjs |
| 手机端 UI/通知 | wordpal-mobile/www/ | npx cap sync android 后重新打包（BUILD.md） |
