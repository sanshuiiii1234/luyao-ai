# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# react-native-reanimated
-keep class com.swmansion.reanimated.** { *; }
-keep class com.facebook.react.turbomodule.** { *; }

# Add any project specific keep options here:

# sherpa-onnx 离线语音识别（JNI 回调依赖类名，不能被混淆）
-keep class com.k2fsa.sherpa.onnx.** { *; }
-keep class com.luyao.ai.LuyaoOfflineAsrModule { *; }

# Live2D 模型导入原生模块（React Native 按名字反射调用）
-keep class com.luyao.ai.LuyaoLive2dModule { *; }

# 常驻系统 TTS 原生模块（React Native 按名字反射调用）
-keep class com.luyao.ai.LuyaoTtsModule { *; }

# 内置离线语音合成模块
-keep class com.luyao.ai.LuyaoLocalTtsModule { *; }
