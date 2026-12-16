# WordPal 词伴

> 翻译是入口，学习是目的。划词即查，查过即记，到期推着你复习。

WordPal 是面向英语学习者的划词翻译与复习工具，包含 Chrome 扩展和安卓复习 App。

## 当前版本

- **Chrome 扩展：v0.27.3**
- **安卓复习 App：App v1.3**

历史 ZIP/APK 统一归档在 GitHub **Releases**，不放入 Git 源码仓库。

## 主要功能

- 划词翻译：音标、词性、中英释义、发音、语境释义和记忆提示
- 自动生词库：记录查询次数、来源句子和来源网页
- SM-2 间隔重复：新标签页复习卡片与到期提醒
- 生词管理：搜索、收藏、删除和 CSV 导出
- 安卓复习：备份导入导出、通知复习
- 数据可迁移：公开备份格式与 Agent 迁移包

## 仓库结构

| 路径 | 内容 |
|---|---|
| `wordpal/` | Chrome 扩展源码（Manifest V3，无构建步骤） |
| `wordpal-mobile/` | Capacitor 安卓复习 App 与 Android 工程 |
| `docs/` | 产品、技术、数据、隐私与上架文档 |
| `store-assets/` | 商店宣传素材 |
| `store-screenshots/` | 产品截图 |
| `skill/wordpal-data/` | 词伴数据技能说明 |
| `test-*.mjs` | 纯逻辑回归测试 |

## 使用与开发

- Chrome 安装与配置：[`wordpal/README.md`](wordpal/README.md)
- 仓库地图与修改约定：[`INDEX.md`](INDEX.md)
- 技术协议：[`docs/TECH.md`](docs/TECH.md)
- 安卓打包：[`wordpal-mobile/BUILD.md`](wordpal-mobile/BUILD.md)
- 数据备份格式：[`docs/DATA.md`](docs/DATA.md)

## 隐私与安全

生词数据默认存储在本地浏览器 IndexedDB。翻译内容会发送至用户配置的翻译服务，详见 [`docs/PRIVACY.md`](docs/PRIVACY.md)。

扩展签名私钥、安卓签名文件、API 凭据、依赖和构建缓存不进入本仓库。
