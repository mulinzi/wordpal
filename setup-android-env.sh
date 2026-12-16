#!/bin/bash
# Android 构建环境引导：JDK 17 + Android SDK 命令行工具
set -x
export DEBIAN_FRONTEND=noninteractive

# JDK 17（Capacitor 6 / AGP 8 需要）
if ! /usr/lib/jvm/java-17-openjdk-amd64/bin/java -version 2>/dev/null; then
  apt-get install -y openjdk-17-jdk-headless || {
    apt-get update && apt-get install -y openjdk-17-jdk-headless
  }
fi

# Android SDK 命令行工具
export ANDROID_HOME=/root/android-sdk
mkdir -p $ANDROID_HOME/cmdline-tools
cd /tmp
if [ ! -x $ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager ]; then
  curl -sSL -o cmdtools.zip https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip
  rm -rf cmdline-tools
  unzip -q cmdtools.zip
  mkdir -p $ANDROID_HOME/cmdline-tools/latest
  mv cmdline-tools/* $ANDROID_HOME/cmdline-tools/latest/
fi

export PATH=$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$PATH
yes | sdkmanager --licenses >/dev/null 2>&1
sdkmanager "platform-tools" "platforms;android-34" "build-tools;34.0.0" 2>&1 | tail -3
echo "=== ENV READY ==="
/usr/lib/jvm/java-17-openjdk-amd64/bin/java -version 2>&1 | head -1
ls $ANDROID_HOME
