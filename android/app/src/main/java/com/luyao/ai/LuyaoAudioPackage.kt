package com.luyao.ai

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class LuyaoAudioPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(LuyaoSpeechModule(reactContext), LuyaoOfflineAsrModule(reactContext), LuyaoLive2dModule(reactContext), LuyaoTtsModule(reactContext), LuyaoLocalTtsModule(reactContext), LuyaoUpdateModule(reactContext), LuyaoDisplayModule(reactContext), LuyaoBackupModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<in Nothing, in Nothing>> =
    emptyList()
}
