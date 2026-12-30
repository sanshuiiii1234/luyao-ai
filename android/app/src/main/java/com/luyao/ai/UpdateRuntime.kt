package com.luyao.ai

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap
import java.net.HttpURLConnection
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 后台下载共享状态：原生下载线程、前台服务通知、通知点击安装与 JS 恢复查询共用。
 * 独立于 React 实例存在，退出 Activity 后仍可继续下载。
 */
object UpdateRuntime {
  const val STATUS_IDLE = "idle"
  const val STATUS_RUNNING = "running"
  const val STATUS_DONE = "done"
  const val STATUS_ERROR = "error"

  @Volatile var status: String = STATUS_IDLE
  @Volatile var percent: Int = 0
  @Volatile var bytes: Long = 0
  @Volatile var total: Long = 0
  @Volatile var speedBps: Long = 0
  @Volatile var label: String = ""
  @Volatile var line: Int = 0
  @Volatile var filePath: String = ""
  @Volatile var error: String = ""
  @Volatile var version: String = ""
  @Volatile var apkUrl: String = ""

  val cancelled = AtomicBoolean(false)
  val activeConnections = CopyOnWriteArrayList<HttpURLConnection>()

  @Synchronized
  fun resetForStart(url: String, ver: String) {
    cancelled.set(false)
    activeConnections.clear()
    status = STATUS_RUNNING
    percent = 0
    bytes = 0
    total = 0
    speedBps = 0
    label = ""
    line = 0
    filePath = ""
    error = ""
    apkUrl = url
    version = ver
  }

  @Synchronized
  fun cancel() {
    cancelled.set(true)
    activeConnections.forEach { runCatching { it.disconnect() } }
    activeConnections.clear()
    if (status == STATUS_RUNNING) status = STATUS_IDLE
  }

  fun snapshot(): WritableMap = Arguments.createMap().apply {
    putString("status", status)
    putInt("percent", percent)
    putDouble("bytes", bytes.toDouble())
    putDouble("total", total.toDouble())
    putDouble("speedBps", speedBps.toDouble())
    putString("label", label)
    putInt("line", line)
    putString("filePath", filePath)
    putString("error", error)
    putString("version", version)
  }
}
