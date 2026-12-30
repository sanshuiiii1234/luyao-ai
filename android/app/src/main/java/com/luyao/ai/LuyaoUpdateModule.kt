package com.luyao.ai

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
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
import java.util.concurrent.atomic.AtomicLongArray

/**
 * 应用内更新：GitHub Releases 检查 + 多镜像测速选源 + 多线路并行分段下载 + APK 安装。
 *
 * 镜像策略：
 * - API 检查走 gh-proxy.com / gh-proxy.org / ghproxy.net，直连兜底；
 * - 下载先对内置镜像 + MirrorHub 自动巡检节点做短测速，选最快的若干条线路并行分段下载，
 *   单段失败自动换线路重试；节点列表来源：https://github.com/mihsian77/MirrorHub
 */
class LuyaoUpdateModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {

  companion object {
    private const val TAG = "LuyaoUpdate"
    const val EVENT_PROGRESS = "LuyaoUpdateProgress"

    private val API_MIRRORS = listOf("https://gh-proxy.com/", "https://gh-proxy.org/", "https://ghproxy.net/")
    private val NOTICE_MIRRORS = listOf(
      "https://gh-proxy.org/", "https://ghproxy.net/", "https://gh-proxy.com/",
      "https://gh-proxy.gdpicp.top/", "https://ghfast.top/", "",
    )
    /** 内置下载镜像：结合国内实测与 MirrorHub 巡检结果，动态节点会补充在后面 */
    private val DOWNLOAD_MIRRORS = listOf(
      "https://gh-proxy.gdpicp.top/",
      "https://ghproxy.stevenzxs.cn/",
      "https://gh-proxy.org/",
      "https://ghproxy.net/",
      "https://cdn.crashmc.com/",
      "https://gh.dpik.top/",
      "https://ghfast.top/",
      "https://gh-proxy.com/",
      "https://gh.sixyin.com/",
      "", // 直连兜底
    )
    private const val NODES_JSON = "https://raw.githubusercontent.com/mihsian77/MirrorHub/main/active-nodes.json"
    private const val CONNECT_MS = 8_000
    private const val READ_MS = 20_000
    private const val SEGMENTS = 8
    private const val MAX_ACTIVE_LINES = 6
    private const val PROBE_BYTES = 512 * 1024
    private const val BUFFER_SIZE = 64 * 1024
    private val REPO_PATTERN = Regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")

    // 独立发布仓库：Release tag 用 v*（如 v0.38.0），公告文件为根目录 notice.json。
    private const val NOTICE_FILE = "notice.json"
    private const val API_PAGE_SIZE = 100
  }

  private data class Mirror(val label: String, val url: String)
  private data class Probe(
    val url: String,
    val label: String,
    val total: Long,
    val supportsRange: Boolean,
    val speedBps: Long = 0,
  )

  init {
    UpdateRuntime.attach(ctx.applicationContext)
  }

  @Volatile
  private var dynamicNodesLoaded = false
  private val dynamicDomains = CopyOnWriteArrayList<String>()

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
    for (prefix in NOTICE_MIRRORS) {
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

  /** 测速所有候选镜像，返回按速度降序排列的线路列表，供 UI 选源。 */
  @ReactMethod
  fun probeMirrors(apkUrl: String, promise: Promise) {
    if (!apkUrl.startsWith("https://")) {
      promise.resolve("[]")
      return
    }
    val candidates = allMirrors(apkUrl)
    val probes = probeMirrorsInternal(apkUrl, 0L, candidates, timeoutMs = 8_000)
    val arr = JSONArray()
    for (p in probes) {
      arr.put(JSONObject().apply {
        put("label", p.label)
        put("url", p.url)
        put("speedBps", p.speedBps)
      })
    }
    promise.resolve(arr.toString())
  }

  /** 加载 MirrorHub 自动巡检的在线节点（仅保留通过内容校验、支持 Release Range 的节点）。 */
  private fun loadDynamicNodes() {
    if (dynamicNodesLoaded) return
    dynamicNodesLoaded = true
    val urls = listOf("https://gh-proxy.org/", "https://gh-proxy.com/", "") +
      listOf("https://gh-proxy.gdpicp.top/")
    for (prefix in urls) {
      if (dynamicDomains.isNotEmpty()) break
      val conn = try {
        open(prefix + NODES_JSON, null, 5_000, 8_000)
      } catch (e: Exception) {
        continue
      }
      try {
        if (conn.responseCode !in 200..299) continue
        val body = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        val arr = JSONObject(body).optJSONArray("nodes") ?: continue
        val found = mutableListOf<Pair<String, Double>>()
        for (i in 0 until arr.length()) {
          val n = arr.optJSONObject(i) ?: continue
          val domain = n.optString("domain", "")
          val rangeOk = n.optBoolean("release_range_ok", false)
          val caps = n.optJSONArray("capabilities")
          val canRelease = (0 until (caps?.length() ?: 0)).any {
            caps?.optString(it) == "release"
          }
          if (domain.isNotEmpty() && rangeOk && canRelease) {
            found += domain to n.optDouble("bandwidth_mbps", 0.0)
          }
        }
        found.sortByDescending { it.second }
        found.take(10).forEach { dynamicDomains.add(it.first) }
      } catch (e: Exception) {
        Log.w(TAG, "load dynamic nodes failed", e)
      } finally {
        conn.disconnect()
      }
    }
  }

  /** 内置镜像 + 动态节点，去重；直连始终位于末尾。 */
  private fun allMirrors(apkUrl: String): List<Mirror> {
    loadDynamicNodes()
    val prefixes = LinkedHashSet<String>()
    prefixes.addAll(DOWNLOAD_MIRRORS)
    dynamicDomains.forEach { prefixes.add("https://$it/") }
    val direct = prefixes.contains("")
    prefixes.remove("")
    val list = prefixes.map { prefix ->
      val label = prefix.trimEnd('/').removePrefix("https://")
      Mirror(label, prefix + apkUrl)
    }.toMutableList()
    if (direct) list.add(Mirror("直连", apkUrl))
    return list
  }

  /** 并发读取每条线路前 512KB 测速，只保留支持 Range 206 且可用的线路，按实测吞吐降序。 */
  private fun probeMirrorsInternal(
    apkUrl: String,
    expectedSize: Long,
    candidates: List<Mirror>,
    timeoutMs: Int = 7_000,
  ): List<Probe> {
    val results = CopyOnWriteArrayList<Probe>()
    val threads = candidates.map { m ->
      Thread({
        val conn = try {
          open(m.url, "bytes=0-${PROBE_BYTES - 1}", 6_000, timeoutMs)
        } catch (e: Exception) {
          return@Thread
        }
        UpdateRuntime.activeConnections.add(conn)
        val t0 = System.currentTimeMillis()
        try {
          if (conn.responseCode != 206) return@Thread
          val range = conn.getHeaderField("Content-Range")
          val total = range?.substringAfterLast('/')?.toLongOrNull()
            ?: expectedSize
          var bytes = 0L
          val buf = ByteArray(32 * 1024)
          conn.inputStream.use { input ->
            while (bytes < PROBE_BYTES && !UpdateRuntime.cancelled.get()) {
              val n = input.read(buf, 0, minOf(buf.size, (PROBE_BYTES - bytes).toInt()))
              if (n < 0) break
              bytes += n
            }
          }
          val elapsed = (System.currentTimeMillis() - t0).coerceAtLeast(1)
          if (bytes >= 64 * 1024) {
            val speed = bytes * 1000L / elapsed
            results.add(Probe(m.url, m.label, total, true, speed))
          }
        } catch (e: Exception) {
          Log.d(TAG, "probe ${m.label} failed: ${e.message}")
        } finally {
          UpdateRuntime.activeConnections.remove(conn)
          conn.disconnect()
        }
      }, "luyao-probe-${m.label.take(12)}").also { it.start() }
    }
    threads.forEach { it.join(timeoutMs + 4_000L) }
    return results.sortedByDescending { it.speedBps }
  }

  /** 启动后台下载：前台服务保活 + 独立线程执行，立即返回；进度与结果通过 getDownloadState 查询。 */
  @ReactMethod
  fun startDownload(apkUrl: String, expectedSize: Double, preferredLabel: String, version: String, promise: Promise) {
    if (!apkUrl.startsWith("https://")) {
      promise.reject("BAD_URL", "下载地址无效")
      return
    }
    UpdateRuntime.restore(ctx)
    if (UpdateRuntime.status == UpdateRuntime.STATUS_DONE) {
      // 同一安装包已经下载完成：直接复用，不再重复下载
      val done = File(UpdateRuntime.filePath)
      if (UpdateRuntime.apkUrl == apkUrl && done.isFile && done.length() > 0L) {
        promise.resolve(true)
        return
      }
    }
    if (UpdateRuntime.status == UpdateRuntime.STATUS_RUNNING) {
      // 已有任务在进行：复用，不重复启动
      promise.resolve(UpdateRuntime.apkUrl == apkUrl)
      return
    }
    requestNotificationPermission()
    UpdateRuntime.resetForStart(apkUrl, version)
    val svc = Intent(ctx, LuyaoUpdateService::class.java).setAction(LuyaoUpdateService.ACTION_START)
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(svc) else ctx.startService(svc)
    } catch (e: Exception) {
      Log.w(TAG, "start update service failed", e)
    }
    Thread({ runDownload(apkUrl, expectedSize, preferredLabel) }, "luyao-update-download").start()
    promise.resolve(true)
  }

  private fun requestNotificationPermission() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
    try {
      val activity = ctx.currentActivity ?: return
      if (ContextCompat.checkSelfPermission(activity, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
        ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 4301)
      }
    } catch (_: Exception) {
      // 没有前台 Activity 时忽略，前台服务仍可继续下载
    }
  }

  /** 查询后台下载状态：退出应用后重新进入更新页时用于恢复进度或「立即安装」 */
  @ReactMethod
  fun getDownloadState(promise: Promise) {
    try {
      UpdateRuntime.restore(ctx)
      promise.resolve(UpdateRuntime.snapshot())
    } catch (e: Exception) {
      promise.reject("STATE_FAILED", e)
    }
  }

  private fun markDone(file: File) {
    UpdateRuntime.filePath = file.absolutePath
    UpdateRuntime.percent = 100
    UpdateRuntime.bytes = file.length()
    if (UpdateRuntime.total <= 0) UpdateRuntime.total = file.length()
    UpdateRuntime.speedBps = 0
    UpdateRuntime.status = UpdateRuntime.STATUS_DONE
    UpdateRuntime.persist()
  }

  private fun markError(message: String) {
    if (UpdateRuntime.cancelled.get()) {
      UpdateRuntime.status = UpdateRuntime.STATUS_IDLE
    } else {
      UpdateRuntime.error = message
      UpdateRuntime.status = UpdateRuntime.STATUS_ERROR
    }
    UpdateRuntime.persist()
  }

  private fun runDownload(apkUrl: String, expectedSize: Double, preferredLabel: String) {
    val dir = File(ctx.cacheDir, "luyao-update")
    if (!dir.exists()) dir.mkdirs()
    val partFile = File(dir, "luyao-update.apk.part")
    val finalFile = File(dir, "luyao-update.apk")
    val size = expectedSize.toLong().coerceAtLeast(0)

    val mirrors = allMirrors(apkUrl)
    val ordered = if (preferredLabel.isNotBlank()) {
      val preferred = mirrors.filter { it.label.equals(preferredLabel.trim(), ignoreCase = true) }
      preferred + mirrors.filterNot { it.label.equals(preferredLabel.trim(), ignoreCase = true) }
    } else mirrors

    val probes = probeMirrorsInternal(apkUrl, size, ordered)
    val lines = probes.take(MAX_ACTIVE_LINES)

    if (lines.isNotEmpty()) {
      if (partFile.exists()) partFile.delete()
      try {
        val total = if (size > 0) size else lines.first().total
        val labelText = if (lines.size > 1) "多线路并行" else lines.first().label
        downloadMultiLine(lines, partFile, total, labelText)
        if (size > 0 && partFile.length() != size) {
          throw IOException("安装包大小不匹配（${partFile.length()} / $size）")
        }
        if (partFile.length() <= 0L) throw IOException("下载内容为空")
        emitProgress(100, partFile.length(), size, 0, labelText, lines.size)
        if (finalFile.exists()) finalFile.delete()
        if (!partFile.renameTo(finalFile)) {
          partFile.copyTo(finalFile, overwrite = true)
          partFile.delete()
        }
        markDone(finalFile)
        return
      } catch (e: Exception) {
        if (UpdateRuntime.cancelled.get()) {
          partFile.delete()
          markError("已取消下载")
          return
        }
        Log.w(TAG, "multi-line download failed, fallback to single mirror", e)
        emitProgress(0, 0, size, 0, "切换线路…", 0)
      } finally {
        UpdateRuntime.activeConnections.clear()
      }
    }

    // 兜底：测速全部失败时按原始顺序逐条尝试
    var lastError: Exception? = null
    for (m in ordered) {
      if (UpdateRuntime.cancelled.get()) break
      try {
        if (partFile.exists()) partFile.delete()
        val probe = probe(m.url, m.label, size)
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
        emitProgress(100, partFile.length(), total, 0, m.label, SEGMENTS)
        if (finalFile.exists()) finalFile.delete()
        if (!partFile.renameTo(finalFile)) {
          partFile.copyTo(finalFile, overwrite = true)
          partFile.delete()
        }
        markDone(finalFile)
        return
      } catch (e: Exception) {
        if (UpdateRuntime.cancelled.get()) {
          markError("已取消下载")
          return
        }
        lastError = e
        Log.w(TAG, "download via ${m.label} failed", e)
        emitProgress(0, 0, size, 0, "切换线路…", 0)
      } finally {
        UpdateRuntime.activeConnections.clear()
      }
    }
    partFile.delete()
    markError(lastError?.message ?: "全部镜像下载失败，请稍后重试")
  }

  @ReactMethod
  fun cancelDownload() {
    UpdateRuntime.cancel()
    try {
      val nm = NotificationManagerCompat.from(ctx)
      nm.cancel(LuyaoUpdateService.NOTIF_ID)
      nm.cancel(LuyaoUpdateService.DONE_NOTIF_ID)
    } catch (_: Exception) {
      // 忽略通知取消失败
    }
    runCatching { ctx.stopService(Intent(ctx, LuyaoUpdateService::class.java)) }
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

  /** 先用 Range 0-0 探测是否支持断点与总大小；不支持时退化为单连接下载。 */
  private fun probe(url: String, label: String, expectedSize: Long): Probe {
    var fallbackTotal = expectedSize
    val conn = open(url, "bytes=0-0", 6_000, 10_000)
    UpdateRuntime.activeConnections.add(conn)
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
      UpdateRuntime.activeConnections.remove(conn)
      conn.disconnect()
    }
  }

  /** 多线路并行分段：每段优先走不同镜像，失败自动换下一条线路重试。 */
  private fun downloadMultiLine(lines: List<Probe>, target: File, total: Long, labelText: String) {
    val count = if (total < 1024 * 1024) 1 else SEGMENTS
    val chunk = total / count
    val ranges = (0 until count).map { i ->
      val start = i * chunk
      val end = if (i == count - 1) total - 1 else (i + 1) * chunk - 1
      start to end
    }
    val partDone = AtomicLongArray(count)
    val errors = CopyOnWriteArrayList<Exception>()
    val threads = ranges.mapIndexed { index, (start, end) ->
      Thread({
        val attempts = minOf(lines.size, 3)
        var ok = false
        for (attempt in 0 until attempts) {
          if (UpdateRuntime.cancelled.get()) break
          val line = lines[(index + attempt) % lines.size]
          partDone.set(index, 0L)
          val conn = try {
            open(line.url, "bytes=$start-$end")
          } catch (e: Exception) {
            errors.add(e)
            continue
          }
          UpdateRuntime.activeConnections.add(conn)
          try {
            if (conn.responseCode != 206) throw IOException("分段 $index 线路 ${line.label} 返回 HTTP ${conn.responseCode}")
            RandomAccessFile(target, "rw").use { raf ->
              raf.seek(start)
              conn.inputStream.use { input ->
                val buf = ByteArray(BUFFER_SIZE)
                while (!UpdateRuntime.cancelled.get()) {
                  val n = input.read(buf)
                  if (n < 0) break
                  raf.write(buf, 0, n)
                  partDone.addAndGet(index, n.toLong())
                }
              }
            }
            if (UpdateRuntime.cancelled.get()) throw IOException("UpdateRuntime.cancelled")
            ok = true
            break
          } catch (e: Exception) {
            errors.add(e)
            Log.w(TAG, "segment $index via ${line.label} failed (attempt $attempt)", e)
          } finally {
            UpdateRuntime.activeConnections.remove(conn)
            conn.disconnect()
          }
        }
        if (!ok && !UpdateRuntime.cancelled.get()) errors.add(IOException("分段 $index 下载失败"))
      }, "luyao-ml-$index").also { it.start() }
    }
    val reporter = Thread({
      var lastAt = System.currentTimeMillis()
      var lastBytes = 0L
      while (!UpdateRuntime.cancelled.get() && threads.any { it.isAlive }) {
        Thread.sleep(250)
        val now = System.currentTimeMillis()
        var cur = 0L
        for (i in 0 until count) cur += partDone.get(i)
        val speed = (cur - lastBytes) * 1000L / (now - lastAt).coerceAtLeast(1)
        emitProgress(
          percent = (cur * 100 / total).toInt().coerceIn(0, 99),
          bytes = cur,
          total = total,
          speedBps = speed,
          label = labelText,
          line = lines.size,
        )
        lastAt = now
        lastBytes = cur
      }
    }, "luyao-ml-progress").also { it.start() }
    threads.forEach { it.join() }
    reporter.join(1_000)
    if (UpdateRuntime.cancelled.get()) throw IOException("UpdateRuntime.cancelled")
    if (errors.isNotEmpty()) throw errors.first()
    if (target.length() != total) throw IOException("下载长度不匹配（${target.length()} / $total）")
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
          UpdateRuntime.activeConnections.add(conn)
          try {
            if (conn.responseCode != 206) throw IOException("分段 $index 返回 HTTP ${conn.responseCode}")
            RandomAccessFile(target, "rw").use { raf ->
              raf.seek(start)
              conn.inputStream.use { input ->
                val buf = ByteArray(BUFFER_SIZE)
                while (!UpdateRuntime.cancelled.get()) {
                  val n = input.read(buf)
                  if (n < 0) break
                  raf.write(buf, 0, n)
                  downloaded.addAndGet(n.toLong())
                }
              }
            }
            if (UpdateRuntime.cancelled.get()) throw IOException("UpdateRuntime.cancelled")
          } finally {
            UpdateRuntime.activeConnections.remove(conn)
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
      while (!UpdateRuntime.cancelled.get() && threads.any { it.isAlive }) {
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
    if (UpdateRuntime.cancelled.get()) throw IOException("UpdateRuntime.cancelled")
    if (errors.isNotEmpty()) throw errors.first()
    if (expectedSize > 0 && target.length() != expectedSize) {
      throw IOException("分段下载长度不匹配（${target.length()} / $expectedSize）")
    }
    emitProgress(100, target.length(), total, 0, p.label, SEGMENTS)
  }

  private fun downloadSingle(p: Probe, target: File, expectedSize: Long) {
    val conn = open(p.url, null)
    UpdateRuntime.activeConnections.add(conn)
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
          while (!UpdateRuntime.cancelled.get()) {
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
      if (UpdateRuntime.cancelled.get()) throw IOException("UpdateRuntime.cancelled")
    } finally {
      UpdateRuntime.activeConnections.remove(conn)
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
    UpdateRuntime.percent = percent
    UpdateRuntime.bytes = bytes
    UpdateRuntime.total = total
    UpdateRuntime.speedBps = speedBps
    UpdateRuntime.label = label
    UpdateRuntime.line = line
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
