package com.luyao.ai

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import androidx.core.content.FileProvider
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * 应用内更新：GitHub Releases 检查 + 国内镜像优先 + 4 段并行下载 + APK 安装。
 *
 * 镜像策略沿用实测结论：
 * - API 检查走 gh-proxy.com / gh-proxy.org（ghfast.top 对 api.github.com 返回 403），直连兜底；
 * - 下载走 ghfast.top / gh-proxy.com / gh-proxy.org，直连兜底；支持 Range 206 时 4 段并行提速。
 */
class LuyaoUpdateModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {

  companion object {
    private const val TAG = "LuyaoUpdate"
    const val EVENT_PROGRESS = "LuyaoUpdateProgress"

    private val API_MIRRORS = listOf("https://gh-proxy.com/", "https://gh-proxy.org/")
    private val DOWNLOAD_MIRRORS = listOf(
      "https://ghfast.top/",
      "https://gh-proxy.com/",
      "https://gh-proxy.org/",
      "", // 直连兜底
    )
    private const val CONNECT_MS = 8_000
    private const val READ_MS = 20_000
    private const val SEGMENTS = 4
    private const val BUFFER_SIZE = 64 * 1024
    private val REPO_PATTERN = Regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")

    // 独立发布仓库：Release tag 用 v*（如 v0.38.0），公告文件为根目录 notice.json。
    private const val NOTICE_FILE = "notice.json"
    private const val API_PAGE_SIZE = 100
  }

  private val cancelled = AtomicBoolean(false)
  private val activeConnections = CopyOnWriteArrayList<HttpURLConnection>()

  override fun getName(): String = "LuyaoUpdate"

  @ReactMethod
  fun appVersion(promise: Promise) {
    try {
      val info = ctx.packageManager.getPackageInfo(ctx.packageName, 0)
      promise.resolve(info.versionName ?: "")
    } catch (e: Exception) {
      promise.reject("APP_VERSION", e)
    }
  }

  @ReactMethod
  fun appVersionCode(promise: Promise) {
    try {
      val info = ctx.packageManager.getPackageInfo(ctx.packageName, 0)
      @Suppress("DEPRECATION")
      promise.resolve(info.versionCode.toDouble())
    } catch (e: Exception) {
      promise.reject("APP_VERSION", e)
    }
  }

  private fun isPrereleaseTag(tag: String): Boolean =
    listOf("-beta", "-rc", "-alpha").any { tag.contains(it, ignoreCase = true) }

  private fun isReleaseVisible(obj: JSONObject, includePrerelease: Boolean): Boolean {
    if (obj.optBoolean("draft", false)) return false
    val tag = obj.optString("tag_name", "").trim()
    val prerelease = obj.optBoolean("prerelease", false) || isPrereleaseTag(tag)
    return includePrerelease || !prerelease
  }

  /** 检查最新 Release（列表接口，按通道过滤 draft / prerelease）。 */
  @ReactMethod
  fun checkUpdate(repo: String, includePrerelease: Boolean, promise: Promise) {
    if (!REPO_PATTERN.matches(repo.trim())) {
      promise.reject("BAD_REPO", "请填写正确的 GitHub 仓库地址（owner/repo）")
      return
    }
    val cleanRepo = repo.trim()
    val apiUrl = "https://api.github.com/repos/$cleanRepo/releases?per_page=$API_PAGE_SIZE"
    try {
      val body = fetchApiBody(apiUrl)
        ?: throw IOException("连不上 GitHub 与镜像，请稍后重试")
      val arr = JSONArray(body)
      val release = (0 until arr.length())
        .mapNotNull { arr.optJSONObject(it) }
        .firstOrNull { isReleaseVisible(it, includePrerelease) }
        ?: throw IOException("该仓库还没有发布任何 Release")
      promise.resolve(parseRelease(release, cleanRepo).toString())
    } catch (e: Exception) {
      Log.w(TAG, "checkUpdate failed", e)
      promise.reject("CHECK_FAILED", e.message ?: "检查更新失败")
    }
  }

  /** 拉取本项目更新日志列表（最多 limit 条，用于「更新日志」页）。 */
  @ReactMethod
  fun fetchReleases(repo: String, limit: Int, promise: Promise) {
    if (!REPO_PATTERN.matches(repo.trim())) {
      promise.reject("BAD_REPO", "请填写正确的 GitHub 仓库地址（owner/repo）")
      return
    }
    val cleanRepo = repo.trim()
    val size = limit.coerceIn(1, 50)
    val apiUrl = "https://api.github.com/repos/$cleanRepo/releases?per_page=$API_PAGE_SIZE"
    try {
      val body = fetchApiBody(apiUrl)
        ?: throw IOException("连不上 GitHub 与镜像，请稍后重试")
      val arr = JSONArray(body)
      val result = JSONArray()
      for (i in 0 until arr.length()) {
        val obj = arr.optJSONObject(i) ?: continue
        if (!isReleaseVisible(obj, true)) continue
        result.put(parseRelease(obj, cleanRepo))
        if (result.length() >= size) break
      }
      promise.resolve(result.toString())
    } catch (e: Exception) {
      Log.w(TAG, "fetchReleases failed", e)
      promise.reject("LOG_FAILED", e.message ?: "获取更新日志失败")
    }
  }

  /** 拉取仓库根目录的 notice.json（镜像优先、直连兜底）；失败返回 null，绝不打断启动。 */
  @ReactMethod
  fun fetchNotice(repo: String, promise: Promise) {
    val cleanRepo = repo.trim()
    if (!REPO_PATTERN.matches(cleanRepo)) {
      promise.resolve(null)
      return
    }
    val rawUrl = "https://raw.githubusercontent.com/$cleanRepo/main/$NOTICE_FILE"
    val mirrors = listOf("https://gh-proxy.com/", "https://ghfast.top/", "")
    for (prefix in mirrors) {
      val candidate = prefix + rawUrl
      val conn = try {
        open(candidate, null, 6_000, 10_000)
      } catch (e: Exception) {
        continue
      }
      try {
        if (conn.responseCode in 200..299) {
          val body = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
          promise.resolve(body)
          return
        }
      } catch (e: Exception) {
        Log.w(TAG, "fetchNotice read failed: $candidate", e)
      } finally {
        conn.disconnect()
      }
    }
    promise.resolve(null)
  }

  /** 下载 APK 到应用缓存目录；完成时 resolve 本地绝对路径，进度走 EVENT_PROGRESS 事件。 */
  @ReactMethod
  fun downloadApk(apkUrl: String, expectedSize: Double, promise: Promise) {
    if (!apkUrl.startsWith("https://")) {
      promise.reject("BAD_URL", "下载地址无效")
      return
    }
    cancelled.set(false)
    activeConnections.clear()
    val dir = File(ctx.cacheDir, "luyao-update")
    if (!dir.exists()) dir.mkdirs()
    val partFile = File(dir, "luyao-update.apk.part")
    val finalFile = File(dir, "luyao-update.apk")
    val size = expectedSize.toLong().coerceAtLeast(0)

    val candidates = DOWNLOAD_MIRRORS.map { prefix ->
      val label = if (prefix.isEmpty()) "直连" else prefix.trimEnd('/').removePrefix("https://")
      label to (prefix + apkUrl)
    }

    var lastError: Exception? = null
    for ((label, url) in candidates) {
      if (cancelled.get()) break
      try {
        if (partFile.exists()) partFile.delete()
        val probe = probe(url, label, size)
        if (probe.supportsRange && probe.total > SEGMENTS) {
          downloadSegmented(probe, partFile, size)
        } else {
          downloadSingle(probe, partFile, size)
        }
        val total = if (size > 0) size else partFile.length()
        if (size > 0 && partFile.length() != size) {
          throw IOException("安装包大小不匹配（${partFile.length()} / $size），已换线路")
        }
        if (partFile.length() <= 0L) throw IOException("下载内容为空")
        emitProgress(100, partFile.length(), total, 0, label, SEGMENTS)
        if (finalFile.exists()) finalFile.delete()
        if (!partFile.renameTo(finalFile)) {
          partFile.copyTo(finalFile, overwrite = true)
          partFile.delete()
        }
        promise.resolve(finalFile.absolutePath)
        return
      } catch (e: Exception) {
        if (cancelled.get()) {
          promise.reject("CANCELLED", "已取消下载")
          return
        }
        lastError = e
        Log.w(TAG, "download via $label failed", e)
        emitProgress(0, 0, size, 0, "切换线路…", 0)
      } finally {
        activeConnections.clear()
      }
    }
    partFile.delete()
    promise.reject("DOWNLOAD_FAILED", lastError?.message ?: "全部镜像下载失败，请稍后重试")
  }

  @ReactMethod
  fun cancelDownload() {
    cancelled.set(true)
    activeConnections.forEach { runCatching { it.disconnect() } }
    activeConnections.clear()
  }

  @ReactMethod
  fun canInstallUnknownApps(promise: Promise) {
    val allowed = Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
      ctx.packageManager.canRequestPackageInstalls()
    promise.resolve(allowed)
  }

  @ReactMethod
  fun openInstallSettings() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    try {
      val intent = Intent(
        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
        Uri.parse("package:${ctx.packageName}"),
      ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      ctx.startActivity(intent)
    } catch (e: Exception) {
      Log.w(TAG, "open install settings failed", e)
    }
  }

  /** 通过 FileProvider 安装 APK；若系统未授予「安装未知应用」权限则 reject UNKNOWN_SOURCES。 */
  @ReactMethod
  fun installApk(path: String, promise: Promise) {
    try {
      val file = File(path)
      if (!file.isFile || !file.name.endsWith(".apk", ignoreCase = true)) {
        promise.reject("BAD_FILE", "安装包不存在或不是 APK")
        return
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
        !ctx.packageManager.canRequestPackageInstalls()
      ) {
        promise.reject("UNKNOWN_SOURCES", "需要允许「安装未知应用」权限后才能更新")
        return
      }
      val uri: Uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", file)
      val intent = Intent(Intent.ACTION_INSTALL_PACKAGE).apply {
        setDataAndType(uri, "application/vnd.android.package-archive")
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      ctx.startActivity(intent)
      promise.resolve(true)
    } catch (e: Exception) {
      Log.w(TAG, "installApk failed", e)
      promise.reject("INSTALL_FAILED", e.message ?: "拉起安装失败")
    }
  }

  private data class Probe(val url: String, val label: String, val total: Long, val supportsRange: Boolean)

  /** 先用 Range 0-0 探测是否支持断点与总大小；不支持时退化为单连接下载。 */
  private fun probe(url: String, label: String, expectedSize: Long): Probe {
    var fallbackTotal = expectedSize
    val conn = open(url, "bytes=0-0", 6_000, 10_000)
    activeConnections.add(conn)
    try {
      when (conn.responseCode) {
        206 -> {
          val range = conn.getHeaderField("Content-Range")
          val total = range?.substringAfterLast('/')?.toLongOrNull()
            ?: conn.getHeaderField("Content-Length")?.toLongOrNull()
            ?: expectedSize
          conn.inputStream.use { it.read() }
          return Probe(url, label, total, true)
        }
        200 -> {
          fallbackTotal = expectedSize.takeIf { it > 0 } ?: conn.contentLengthLong
          return Probe(url, label, fallbackTotal, false)
        }
        else -> throw IOException("HTTP ${conn.responseCode}")
      }
    } finally {
      activeConnections.remove(conn)
      conn.disconnect()
    }
  }

  private fun downloadSegmented(p: Probe, target: File, expectedSize: Long) {
    val total = if (expectedSize > 0) expectedSize else p.total
    val chunk = total / SEGMENTS
    val ranges = (0 until SEGMENTS).map { i ->
      val start = i * chunk
      val end = if (i == SEGMENTS - 1) total - 1 else (i + 1) * chunk - 1
      start to end
    }
    val downloaded = AtomicLong(0)
    val errors = CopyOnWriteArrayList<Exception>()
    val threads = ranges.mapIndexed { index, (start, end) ->
      Thread({
        try {
          val conn = open(p.url, "bytes=$start-$end")
          activeConnections.add(conn)
          try {
            if (conn.responseCode != 206) throw IOException("分段 $index 返回 HTTP ${conn.responseCode}")
            RandomAccessFile(target, "rw").use { raf ->
              raf.seek(start)
              conn.inputStream.use { input ->
                val buf = ByteArray(BUFFER_SIZE)
                while (!cancelled.get()) {
                  val n = input.read(buf)
                  if (n < 0) break
                  raf.write(buf, 0, n)
                  downloaded.addAndGet(n.toLong())
                }
              }
            }
            if (cancelled.get()) throw IOException("cancelled")
          } finally {
            activeConnections.remove(conn)
            conn.disconnect()
          }
        } catch (e: Exception) {
          errors.add(e)
        }
      }, "luyao-dl-$index").also { it.start() }
    }
    val reporter = Thread({
      var lastAt = System.currentTimeMillis()
      var lastBytes = 0L
      while (!cancelled.get() && threads.any { it.isAlive }) {
        Thread.sleep(250)
        val now = System.currentTimeMillis()
        val cur = downloaded.get()
        val speed = (cur - lastBytes) * 1000L / (now - lastAt).coerceAtLeast(1)
        emitProgress(
          percent = (cur * 100 / total).toInt().coerceIn(0, 99),
          bytes = cur,
          total = total,
          speedBps = speed,
          label = p.label,
          line = SEGMENTS,
        )
        lastAt = now
        lastBytes = cur
      }
    }, "luyao-dl-progress").also { it.start() }
    threads.forEach { it.join() }
    reporter.join(1_000)
    if (cancelled.get()) throw IOException("cancelled")
    if (errors.isNotEmpty()) throw errors.first()
    if (expectedSize > 0 && target.length() != expectedSize) {
      throw IOException("分段下载长度不匹配（${target.length()} / $expectedSize）")
    }
    emitProgress(100, target.length(), total, 0, p.label, SEGMENTS)
  }

  private fun downloadSingle(p: Probe, target: File, expectedSize: Long) {
    val conn = open(p.url, null)
    activeConnections.add(conn)
    val startAt = System.currentTimeMillis()
    var lastReportAt = startAt
    var lastBytes = 0L
    try {
      val code = conn.responseCode
      if (code !in 200..299) throw IOException("HTTP $code")
      val total = if (expectedSize > 0) expectedSize else conn.contentLengthLong
      target.outputStream().use { out ->
        conn.inputStream.use { input ->
          val buf = ByteArray(BUFFER_SIZE)
          var count = 0L
          while (!cancelled.get()) {
            val n = input.read(buf)
            if (n < 0) break
            out.write(buf, 0, n)
            count += n
            val now = System.currentTimeMillis()
            if (now - lastReportAt >= 250) {
              val speed = (count - lastBytes) * 1000L / (now - lastReportAt).coerceAtLeast(1)
              emitProgress(
                percent = if (total > 0) (count * 100 / total).toInt().coerceIn(0, 99) else 0,
                bytes = count,
                total = total,
                speedBps = speed,
                label = p.label,
                line = 1,
              )
              lastReportAt = now
              lastBytes = count
            }
          }
        }
      }
      if (cancelled.get()) throw IOException("cancelled")
    } finally {
      activeConnections.remove(conn)
      conn.disconnect()
    }
  }

  private fun open(url: String, range: String?, connectMs: Int = CONNECT_MS, readMs: Int = READ_MS): HttpURLConnection {
    val conn = URL(url).openConnection() as HttpURLConnection
    conn.connectTimeout = connectMs
    conn.readTimeout = readMs
    conn.instanceFollowRedirects = true
    conn.setRequestProperty("User-Agent", "LuyaoUpdate/1.0 (Android)")
    conn.setRequestProperty("Accept", "*/*")
    if (range != null) conn.setRequestProperty("Range", range)
    return conn
  }

  /** 镜像优先、直连兜底，返回第一个 2xx 响应体。 */
  private fun fetchApiBody(apiUrl: String): String? {
    for (prefix in API_MIRRORS + "") {
      val candidate = prefix + apiUrl
      val conn = try {
        open(candidate, null, 6_000, 12_000)
      } catch (e: Exception) {
        Log.w(TAG, "api connect failed: $candidate", e)
        continue
      }
      try {
        if (conn.responseCode in 200..299) {
          return conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        }
        Log.w(TAG, "api HTTP ${conn.responseCode}: $candidate")
      } catch (e: Exception) {
        Log.w(TAG, "api read failed: $candidate", e)
      } finally {
        conn.disconnect()
      }
    }
    return null
  }

  private fun parseRelease(obj: JSONObject, repo: String): JSONObject {
    val tag = obj.optString("tag_name", "").trim()
    val assets = obj.optJSONArray("assets")
    var apkName = ""
    var apkUrl = ""
    var apkSize = 0L
    if (assets != null) {
      for (i in 0 until assets.length()) {
        val a = assets.optJSONObject(i) ?: continue
        val name = a.optString("name", "")
        if (!name.endsWith(".apk", ignoreCase = true)) continue
        val url = a.optString("browser_download_url", "")
        if (url.startsWith("https://")) {
          apkName = name
          apkUrl = url
          apkSize = a.optLong("size", 0)
          break
        }
      }
    }
    return JSONObject().apply {
      put("tag", tag)
      put("version", tag.removePrefix("v").removePrefix("V"))
      put("title", obj.optString("name", tag))
      put("body", obj.optString("body", ""))
      put("htmlUrl", obj.optString("html_url", "https://github.com/$repo/releases/tag/$tag"))
      put("prerelease", obj.optBoolean("prerelease", false) || isPrereleaseTag(tag))
      put("publishedAt", obj.optString("published_at", ""))
      put("apkName", apkName)
      put("apkUrl", apkUrl)
      put("apkSize", apkSize)
    }
  }

  private fun emitProgress(
    percent: Int,
    bytes: Long,
    total: Long,
    speedBps: Long,
    label: String,
    line: Int,
  ) {
    try {
      val map = Arguments.createMap().apply {
        putInt("percent", percent)
        putDouble("bytes", bytes.toDouble())
        putDouble("total", total.toDouble())
        putDouble("speedBps", speedBps.toDouble())
        putString("label", label)
        putInt("line", line)
      }
      ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit(EVENT_PROGRESS, map)
    } catch (_: Exception) {
      // JS 侧已卸载时忽略
    }
  }
}
