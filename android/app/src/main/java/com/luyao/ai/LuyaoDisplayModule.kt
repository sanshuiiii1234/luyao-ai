package com.luyao.ai

import android.os.Build
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/** 设备形态检测：圆屏 / 方屏 / 手机 / Wear OS，供首次启动适配向导使用。 */
class LuyaoDisplayModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName(): String = "LuyaoDisplay"

  @ReactMethod
  fun deviceInfo(promise: Promise) {
    val cfg = ctx.resources.configuration
    val isRound = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) cfg.isScreenRound else false
    val isWatch = ctx.packageManager.hasSystemFeature("android.hardware.type.watch")
    promise.resolve(Arguments.createMap().apply {
      putBoolean("isRound", isRound)
      putBoolean("isWatch", isWatch)
      putBoolean("isWearOs", isWatch)
      putInt("widthDp", cfg.screenWidthDp)
      putInt("heightDp", cfg.screenHeightDp)
      putInt("densityDpi", cfg.densityDpi)
      putDouble("fontScale", cfg.fontScale.toDouble())
      putString(
        "model",
        listOf(Build.MANUFACTURER, Build.MODEL)
          .map { it.trim() }
          .filter { it.isNotEmpty() }
          .distinctBy { it.lowercase() }
          .joinToString(" "),
      )
    })
  }
}
