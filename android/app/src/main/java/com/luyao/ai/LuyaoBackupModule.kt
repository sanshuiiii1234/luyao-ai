package com.luyao.ai

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import java.io.ByteArrayOutputStream

/**
 * 数据备份文件读写：通过系统文件选择器（SAF）导出 / 导入 JSON 备份。
 * - exportJson：让用户选择保存位置并写入 UTF-8 JSON 文本
 * - importJson：让用户选择备份文件并返回其文本内容（上限 64MB）
 */
class LuyaoBackupModule(private val ctx: ReactApplicationContext) :
  ReactContextBaseJavaModule(ctx), ActivityEventListener {

  private var pendingExport: Promise? = null
  private var pendingImport: Promise? = null
  private var exportContent: String = ""
  private var exportFallbackName: String = "AI-LuYao-backup.json"

  init {
    ctx.addActivityEventListener(this)
  }

  override fun getName(): String = "LuyaoBackup"

  @ReactMethod
  fun exportJson(fileName: String, json: String, promise: Promise) {
    if (pendingExport != null || pendingImport != null) {
      promise.reject("BUSY", "有一个文件操作还没结束，请稍候")
      return
    }
    val activity = ctx.currentActivity
    if (activity == null) {
      promise.reject("NO_ACTIVITY", "当前没有可用的界面")
      return
    }
    pendingExport = promise
    exportContent = json
    exportFallbackName = fileName.ifBlank { "AI-LuYao-backup.json" }
    val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
      addCategory(Intent.CATEGORY_OPENABLE)
      type = "application/json"
      putExtra(Intent.EXTRA_TITLE, exportFallbackName)
    }
    try {
      activity.startActivityForResult(intent, REQ_EXPORT)
    } catch (e: Exception) {
      pendingExport = null
      exportContent = ""
      promise.reject("OPEN_FAILED", "无法打开保存窗口：${e.message}")
    }
  }

  @ReactMethod
  fun importJson(promise: Promise) {
    if (pendingExport != null || pendingImport != null) {
      promise.reject("BUSY", "有一个文件操作还没结束，请稍候")
      return
    }
    val activity = ctx.currentActivity
    if (activity == null) {
      promise.reject("NO_ACTIVITY", "当前没有可用的界面")
      return
    }
    pendingImport = promise
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
      addCategory(Intent.CATEGORY_OPENABLE)
      type = "*/*"
      putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("application/json", "text/plain", "application/octet-stream"))
    }
    try {
      activity.startActivityForResult(intent, REQ_IMPORT)
    } catch (e: Exception) {
      pendingImport = null
      promise.reject("OPEN_FAILED", "无法打开文件选择器：${e.message}")
    }
  }

  override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
    when (requestCode) {
      REQ_EXPORT -> {
        val promise = pendingExport ?: return
        pendingExport = null
        val content = exportContent
        exportContent = ""
        val uri = data?.data
        if (resultCode != Activity.RESULT_OK || uri == null) {
          promise.resolve(resultMap(false, true, exportFallbackName))
          return
        }
        try {
          activity.contentResolver.openOutputStream(uri, "wt")?.use { out ->
            out.write(content.toByteArray(Charsets.UTF_8))
            out.flush()
          } ?: throw IllegalStateException("无法写入所选位置")
          promise.resolve(resultMap(true, false, displayName(activity, uri)))
        } catch (e: Exception) {
          promise.reject("WRITE_FAILED", "导出失败：${e.message}")
        }
      }
      REQ_IMPORT -> {
        val promise = pendingImport ?: return
        pendingImport = null
        val uri = data?.data
        if (resultCode != Activity.RESULT_OK || uri == null) {
          promise.resolve(resultMap(false, true, ""))
          return
        }
        try {
          val bytes = activity.contentResolver.openInputStream(uri)?.use { input ->
            val out = ByteArrayOutputStream()
            val buffer = ByteArray(8192)
            var total = 0L
            while (true) {
              val n = input.read(buffer)
              if (n < 0) break
              total += n
              if (total > MAX_BYTES) throw IllegalStateException("文件过大（超过 ${MAX_BYTES / (1024 * 1024)}MB）")
              out.write(buffer, 0, n)
            }
            out.toByteArray()
          } ?: throw IllegalStateException("无法读取所选文件")
          val map = resultMap(true, false, displayName(activity, uri))
          map.putString("json", String(bytes, Charsets.UTF_8))
          promise.resolve(map)
        } catch (e: Exception) {
          promise.reject("READ_FAILED", "读取备份文件失败：${e.message}")
        }
      }
    }
  }

  override fun onNewIntent(intent: Intent) {
    // 不需要处理
  }

  private fun resultMap(ok: Boolean, canceled: Boolean, name: String): WritableMap {
    val map = Arguments.createMap()
    map.putBoolean("ok", ok)
    map.putBoolean("canceled", canceled)
    map.putString("name", name)
    return map
  }

  private fun displayName(activity: Activity, uri: Uri): String {
    try {
      activity.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
          val name = cursor.getString(0)
          if (!name.isNullOrBlank()) return name
        }
      }
    } catch (_: Exception) {
      // 忽略查询失败，退回 uri 末段
    }
    return uri.lastPathSegment ?: exportFallbackName
  }

  companion object {
    private const val REQ_EXPORT = 4311
    private const val REQ_IMPORT = 4312
    private const val MAX_BYTES = 64L * 1024 * 1024
  }
}
