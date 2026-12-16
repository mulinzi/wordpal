# WordPal 词伴 隐私政策 / Privacy Policy

更新日期：2026-09-07

## 中文

### 一句话版本

**WordPal 没有自己的服务器，你的全部数据只存在你自己的浏览器里。** 我们（开发者）不收集、不传输、不出售你的任何数据。

### 数据存储

- 生词库、复习进度、设置、API Key 全部存储在浏览器本地（IndexedDB 与 chrome.storage.local），卸载扩展即被浏览器删除。
- 备份/导出文件由你主动触发，只保存到你自己的设备。

### 网络请求（仅在你划词翻译时发生）

划选文本后，扩展把**你选中的文本**（及所在页面的 URL/标题/原句，用于生成语境）发送给**你自己配置的翻译服务**，包括：

| 服务 | 用途 | 何时 |
|---|---|---|
| 你配置的 OpenAI 兼容大模型（如智谱、DeepSeek） | 生成学习卡片 | 仅当你填了 API Key 并划词时 |
| 百度翻译 / Google 翻译 | 接口翻译（备选引擎） | 仅当你选用接口引擎时 |
| dictionaryapi.dev / jisho.org | 免费词典补充（音标、释义） | 可在设置中关闭 |
| 有道 dictvoice | 单词真人发音音频 | 点 🔊 播放时 |

这些请求直连对应服务商，受其各自隐私政策约束；WordPal 不经过任何中间服务器，也不向任何其他地址发送数据。

### 我们不做的

不收集使用统计、不放广告、不做跟踪、不要求注册账号、不出售或共享任何数据、不读取你未划选的页面内容。

### 权限说明

- **访问所有网站（`<all_urls>`）**：仅用于在你主动划选文本的页面上显示翻译浮窗；不浏览、不上传页面内容。
- **storage**：保存你的生词库与设置。
- **alarms**：定时刷新图标上的待复习数量角标。

### 联系

通过扩展商店页或项目仓库（开源后）的 Issue 区联系我们。政策变更将更新本文件并注明日期。

---

## English

**WordPal has no servers of its own. All your data stays in your browser.** We do not collect, transmit, or sell any of your data.

- **Local storage only**: vocabulary, review progress, settings, and API keys live in IndexedDB / chrome.storage.local and are removed by the browser on uninstall. Backups are created only when you explicitly export them, to your own device.
- **Network requests happen only when you look up selected text**: the selected text (plus page URL/title/sentence for context) is sent directly to the translation services **you configured** — your OpenAI-compatible LLM endpoint (e.g. Zhipu, DeepSeek), Baidu/Google Translate (if you choose an MT engine), dictionaryapi.dev / jisho.org (free dictionary supplements, can be disabled), and Youdao dictvoice (pronunciation audio). No intermediate servers, no other destinations.
- **We do not**: collect analytics, show ads, track you, require an account, sell or share data, or read page content you didn't select.
- **Permissions**: `<all_urls>` is used solely to render the translation popup on pages where you select text; `storage` keeps your local data; `alarms` refreshes the due-review badge count.
- **Contact**: via the store listing or the project repository's issue tracker. Changes to this policy will be noted here with a date.
