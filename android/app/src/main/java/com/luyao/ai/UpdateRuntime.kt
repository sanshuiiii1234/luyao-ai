package com.luyao.ai

import android.content.Context
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap
import java.io.File
import java.net.HttpURLConnection
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 后台下载共享状态：原生下载线程、前台服务通知、通知点击安装与 JS 恢复查询共用。
 * 独立于 React 实例存在，退出 Activity 后仍可继续下载；完成状态写入 SharedPreferences，
 * 进程被系统回收后重新打开应用仍能识别已下载好的安装包，避免让用户重复下载。
 */
object UpdateRuntime {
  const val STATUS_IDLE = "idle"
  const val STATUS_RUNNING = "running"
  const val STATUS_DONE = "done"
  const val STATUS_ERROR = "error"

  private const val PREFS = "luyao_update_state"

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

  @Volatile private var appContext: Context? = null
  @Volatile private var restored = false

  fun attach(context: Context) {
    if (appContext == null) appContext = context.applicationContext
  }

  /** 进程首次访问时从磁盘恢复已完成状态；进程重启后残留的 RUNNING 任务视为已失效。 */
  @Synchronized
  fun restore(context: Context? = null) {
    context?.let { attach(it) }
    if (restored) return
    restored = true
    val ctx = appContext ?: return
    val sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val savedStatus = sp.getString("status", STATUS_IDLE) ?: STATUS_IDLE
    if (savedStatus == STATUS_DONE) {
      val path = sp.getString("filePath", "") ?: ""
      val file = File(path)
      if (path.isNotBlank() && file.isFile && file.length() > 0L) {
        status = STATUS_DONE
        filePath = path
        version = sp.getString("version", "") ?: ""
        apkUrl = sp.getString("apkUrl", "") ?: ""
        percent = 100
        bytes = file.length()
        total = file.length()
        speedBps = 0
        return
      }
    }
    // 其余情况（没有记录 / 安装包已丢失 / 任务中断）一律回到 idle
    status = STATUS_IDLE
    percent = 0
    bytes = 0
    total = 0
    speedBps = 0
    label = ""
    line = 0
    filePath = ""
    error = ""
    version = ""
    apkUrl = ""
    persist()
  }

  @Synchronized
  fun persist() {
    val ctx = appContext ?: return
    runCatching {
      ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        .putString("status", status)
        .putString("filePath", filePath)
        .putString("version", version)
        .putString("apkUrl", apkUrl)
        .apply()
    }
  }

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
    persist()
  }

  @Synchronized
  fun cancel() {
    cancelled.set(true)
    activeConnections.forEach { runCatching { it.disconnect() } }
    activeConnections.clear()
    if (status == STATUS_RUNNING) status = STATUS_IDLE
    persist()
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
