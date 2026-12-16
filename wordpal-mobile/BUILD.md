# WordPal 安卓复习端 · 构建说明

Capacitor 6 套壳 App，直接复用扩展的 `lib/db.js` / `lib/sm2.js`（纯 JS，零 chrome 依赖，与扩展完全同源）。备份格式与扩展 v0.22 的「备份全部数据」一致，双向手动互通。

## 目录结构

```
wordpal-mobile/
├── capacitor.config.json   # appId com.wordpal.app, webDir www
├── www/
│   ├── index.html          # 三屏：首页 / 复习 / 完成
│   ├── app.js              # 复习流 + 导入导出 + 本地提醒 + TTS
│   └── lib/
│       ├── db.js           # ← 与 wordpal/lib/db.js 逐字一致
│       └── sm2.js          # ← 与 wordpal/lib/sm2.js 逐字一致
└── android/                # Capacitor 生成的安卓工程
```

## 环境（一次性）

```bash
# JDK 17（AGP 8.x 要求）
sudo apt install openjdk-17-jdk-headless

# Android SDK（命令行工具 + platform-34 + build-tools 34）
# 参考工作区根目录 setup-android-env.sh；装完在 /root/android-sdk

# 国内镜像（必做，否则 gradle/maven 拉不动）
# 1) android/gradle/wrapper/gradle-wrapper.properties:
#    distributionUrl=https://mirrors.cloud.tencent.com/gradle/gradle-8.2.1-bin.zip
#    validateDistributionUrl=false
# 2) ~/.gradle/init.d/aliyun.gradle: 注入 mirrors.aliyun.com 的 google/public/gradle-plugin 仓库
```

## 重新打包

```bash
cd wordpal-mobile
npm install                 # 装 @capacitor/cli 等
npx cap sync android        # 把 www/ 拷进 android 工程

cd android
JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 \
ANDROID_HOME=/root/android-sdk \
./gradlew assembleDebug
# 产物：android/app/build/outputs/apk/debug/app-debug.apk（约 3.7MB）
```

## 注意

- **改 www/ 后必须 `npx cap sync android`**，否则打进去的是旧代码。
- 当前是 **debug 自签名包**，个人装用足够；上架需 release 签名（`./gradlew assembleRelease` + 自己的 keystore）。
- 本地复习提醒用的 LocalNotifications 每日 8:30 重复触发；Android 14 默认禁精确闹钟，所以**不要**在 schedule 里加 `allowWhileIdle: true`，会 SecurityException。
- `www/lib/` 下两个文件是从扩展复制来的，改算法/数据结构时**两边一起改**，否则备份互通会坏。
