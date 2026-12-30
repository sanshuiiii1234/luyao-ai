package com.luyao.ai

import android.app.Activity
import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.util.Locale
import java.util.zip.ZipInputStream

/**
 * Live 路遥 · Live2D 模型导入（Cubism 3/4 的 .model3.json 模型）。
 *
 * 只做两件事：把用户选的 zip 或文件夹解到应用私有目录 files/live2d/model/，
 * 校验模型描述文件与贴图是否齐全，返回 { path, name, summary } 给 JS 去喂给 WebView 里的渲染页。
 * APK 已内置小桃模型（assets/live2d/model/），用户导入的模型会替换掉私有目录里的副本。
 */
class LuyaoLive2dModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {

  override fun getName(): String = "LuyaoLive2d"

  private var zipPromise: Promise? = null
  private var dirPromise: Promise? = null

  private val listener = object : BaseActivityEventListener() {
    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
      if (requestCode == REQ_ZIP) {
        val p = zipPromise ?: return
        zipPromise = null
        val uri = data?.data
        if (resultCode != Activity.RESULT_OK || uri == null) {
          p.resolve(null)
          return
        }
        runImport(p) { extractZip(uri) }
      } else if (requestCode == REQ_DIR) {
        val p = dirPromise ?: return
        dirPromise = null
        val uri = data?.data
        if (resultCode != Activity.RESULT_OK || uri == null) {
          p.resolve(null)
          return
        }
        runImport(p) { extractTree(uri) }
      }
    }
  }

  init {
    ctx.addActivityEventListener(listener)
  }

  @ReactMethod
  fun pickZip(promise: Promise) {
    val activity = ctx.currentActivity
    if (activity == null) {
      promise.reject("no_activity", "当前没有可用的界面")
      return
    }
    if (zipPromise != null || dirPromise != null) {
      promise.reject("busy", "上一次选择还没结束，请稍候")
      return
    }
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
      addCategory(Intent.CATEGORY_OPENABLE)
      type = "application/zip"
      putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("application/zip", "application/x-zip-compressed", "application/octet-stream"))
    }
    zipPromise = promise
    try {
      activity.startActivityForResult(intent, REQ_ZIP)
    } catch (e: Exception) {
      zipPromise = null
      promise.reject("open_failed", e.message ?: "打不开文件选择器", e)
    }
  }

  @ReactMethod
  fun pickFolder(promise: Promise) {
    val activity = ctx.currentActivity
    if (activity == null) {
      promise.reject("no_activity", "当前没有可用的界面")
      return
    }
    if (zipPromise != null || dirPromise != null) {
      promise.reject("busy", "上一次选择还没结束，请稍候")
      return
    }
    dirPromise = promise
    try {
      activity.startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), REQ_DIR)
    } catch (e: Exception) {
      dirPromise = null
      promise.reject("open_failed", e.message ?: "打不开文件夹选择器", e)
    }
  }

  /** 读取已保存的模型是否还在（文件被清理后返回 false，界面回到图片形象） */
  @ReactMethod
  fun statModel(path: String, promise: Promise) {
    try {
      promise.resolve(File(path).isFile)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun clearModel(promise: Promise) {
    Thread {
      try {
        File(ctx.filesDir, "live2d").deleteRecursively()
        promise.resolve(true)
      } catch (e: Exception) {
        promise.reject("clear_failed", e.message ?: "清理模型失败", e)
      }
    }.start()
  }

  /* ------------------------------------------------------------------ */

  private fun runImport(promise: Promise, block: () -> Map<String, String>) {
    Thread {
      try {
        promise.resolve(Arguments.makeNativeMap(block()))
      } catch (e: Exception) {
        promise.reject("import_failed", e.message ?: "导入模型失败", e)
      }
    }.start()
  }

  private fun prepareTmp(): File {
    val base = File(ctx.filesDir, "live2d")
    if (!base.exists() && !base.mkdirs()) throw IllegalStateException("无法创建模型目录")
    val tmp = File(base, "model-tmp")
    tmp.deleteRecursively()
    if (!tmp.mkdirs()) throw IllegalStateException("无法创建临时目录")
    return tmp
  }

  private fun isJunk(name: String): Boolean {
    if (name.isEmpty()) return true
    if (name.startsWith("__MACOSX/")) return true
    if (name == "__MACOSX") return true
    if (name.endsWith(".DS_Store")) return true
    if (name.startsWith(".")) return true
    return false
  }

  private fun extractZip(uri: Uri): Map<String, String> {
    val tmp = prepareTmp()
    var count = 0
    var total = 0L
    val resolver = ctx.contentResolver
    val raw = resolver.openInputStream(uri) ?: throw IllegalStateException("读不到这个压缩包")
    ZipInputStream(BufferedInputStream(raw)).use { zip ->
      var entry = zip.nextEntry
      while (entry != null) {
        val name = entry.name.replace('\\', '/')
        if (entry.isDirectory || isJunk(name)) {
          zip.closeEntry()
          entry = zip.nextEntry
          continue
        }
        if (name.startsWith("/") || name.contains("..")) {
          throw IllegalStateException("压缩包里的路径不安全：$name")
        }
        val out = File(tmp, name)
        val parent = out.parentFile
        if (parent != null && !parent.exists() && !parent.mkdirs()) {
          throw IllegalStateException("无法写入模型文件")
        }
        if (!out.canonicalPath.startsWith(tmp.canonicalPath + File.separator)) {
          throw IllegalStateException("压缩包里的路径不安全：$name")
        }
        FileOutputStream(out).use { fos ->
          val buf = ByteArray(16 * 1024)
          var n = zip.read(buf)
          while (n > 0) {
            fos.write(buf, 0, n)
            total += n
            if (total > MAX_TOTAL_BYTES) throw IllegalStateException("模型包太大了（超过 300MB），请精简后再导入")
            n = zip.read(buf)
          }
        }
        count++
        if (count > MAX_FILES) throw IllegalStateException("模型文件太多了（超过 800 个）")
        zip.closeEntry()
        entry = zip.nextEntry
      }
    }
    if (count == 0) throw IllegalStateException("压缩包是空的")
    return finishImport(tmp)
  }

  private class CopyState(var files: Int, var bytes: Long)

  private fun extractTree(treeUri: Uri): Map<String, String> {
    val tmp = prepareTmp()
    val resolver = ctx.contentResolver
    val rootId = DocumentsContract.getTreeDocumentId(treeUri)
    val state = CopyState(0, 0L)
    copyDir(resolver, treeUri, rootId, tmp, 0, state)
    if (state.files == 0) throw IllegalStateException("选中的文件夹里没有文件")
    return finishImport(tmp)
  }

  private fun copyDir(
    resolver: ContentResolver,
    treeUri: Uri,
    dirId: String,
    dest: File,
    depth: Int,
    state: CopyState,
  ) {
    if (depth > 6) return
    val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, dirId)
    val projection = arrayOf(
      DocumentsContract.Document.COLUMN_DOCUMENT_ID,
      DocumentsContract.Document.COLUMN_DISPLAY_NAME,
      DocumentsContract.Document.COLUMN_MIME_TYPE,
    )
    val cursor = try {
      resolver.query(childrenUri, projection, null, null, null)
    } catch (e: Exception) {
      null
    } ?: return
    cursor.use { c ->
      while (c.moveToNext()) {
        val docId = c.getString(0) ?: continue
        val name = c.getString(1) ?: continue
        val mime = c.getString(2) ?: ""
        if (isJunk(name) || name.contains("/") || name.contains("\\")) continue
        if (mime == DocumentsContract.Document.MIME_TYPE_DIR) {
          val sub = File(dest, name)
          if (!sub.exists() && !sub.mkdirs()) continue
          copyDir(resolver, treeUri, docId, sub, depth + 1, state)
        } else {
          val out = File(dest, name)
          val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)
          val input = try {
            resolver.openInputStream(docUri)
          } catch (e: Exception) {
            null
          } ?: continue
          input.use { ins ->
            FileOutputStream(out).use { fos ->
              val buf = ByteArray(16 * 1024)
              var n = ins.read(buf)
              while (n > 0) {
                fos.write(buf, 0, n)
                state.bytes += n
                if (state.bytes > MAX_TOTAL_BYTES) throw IllegalStateException("模型文件太大了（超过 300MB）")
                n = ins.read(buf)
              }
            }
          }
          state.files++
          if (state.files > MAX_FILES) throw IllegalStateException("模型文件太多了（超过 800 个）")
        }
      }
    }
  }

  /** 在解压目录里找到 .model3.json，校验引用文件，然后把临时目录换成正式的 model 目录 */
  private fun finishImport(tmp: File): Map<String, String> {
    var best: File? = null
    var bestDepth = Int.MAX_VALUE
    var legacy = false
    var modelJsonCount = 0

    fun scan(dir: File, depth: Int) {
      if (depth > 5) return
      val files = dir.listFiles() ?: return
      for (f in files) {
        if (f.name.startsWith(".") || f.name == "__MACOSX") continue
        if (f.isDirectory) {
          scan(f, depth + 1)
          continue
        }
        val lower = f.name.lowercase(Locale.ROOT)
        if (lower.endsWith(".model3.json")) {
          modelJsonCount++
          if (depth < bestDepth) {
            best = f
            bestDepth = depth
          }
        } else if (lower.endsWith(".model.json")) {
          legacy = true
        }
      }
    }
    scan(tmp, 0)

    val modelFile = best
    if (modelFile == null) {
      if (legacy) {
        throw IllegalStateException("这是旧版 Cubism 2 模型（.model.json），请在建模软件里升级导出 Cubism 4 的 .model3.json 后再导入")
      }
      throw IllegalStateException("没找到 .model3.json：请把包含 .model3.json、.moc3 和贴图文件夹的整个模型文件夹打成 zip，或直接选这个文件夹")
    }

    val tmpPath = tmp.toURI()
    val rel = tmpPath.relativize(modelFile.toURI()).path
    val descriptor = inspect(modelFile)

    val base = File(ctx.filesDir, "live2d")
    val target = File(base, "model")
    if (target.exists()) target.deleteRecursively()
    if (!tmp.renameTo(target)) throw IllegalStateException("模型保存失败，请重试")

    val finalFile = File(target, rel)
    val name = finalFile.name.removeSuffix(".model3.json").ifEmpty { "Live2D" }
    val out = HashMap<String, String>()
    out["path"] = finalFile.absolutePath
    out["name"] = name
    out["summary"] = descriptor
    out["count"] = modelJsonCount.toString()
    return out
  }

  /** 校验 .model3.json 引用的 moc3 / 贴图 / 动作 / 表情 / 物理文件是否齐全，返回一句摘要 */
  private fun inspect(modelFile: File): String {
    val json = try {
      JSONObject(modelFile.readText(Charsets.UTF_8))
    } catch (e: Exception) {
      throw IllegalStateException("模型的 .model3.json 解析失败，文件可能不完整")
    }
    val fr = json.optJSONObject("FileReferences") ?: throw IllegalStateException("模型描述文件里缺少 FileReferences")
    val moc = fr.optString("Moc", "")
    if (moc.isEmpty()) throw IllegalStateException("模型描述文件里缺少 Moc（.moc3 模型文件）")
    val textures = fr.optJSONArray("Textures")
    if (textures == null || textures.length() == 0) throw IllegalStateException("模型描述文件里没有贴图（Textures）")

    val parent = modelFile.parentFile ?: File("/")
    val missing = ArrayList<String>()
    fun requireFile(rel: String) {
      if (rel.isEmpty()) return
      if (!File(parent, rel).isFile) missing.add(rel)
    }

    requireFile(moc)
    for (i in 0 until textures.length()) requireFile(textures.optString(i))
    val physics = fr.optString("Physics", "")
    if (physics.isNotEmpty()) requireFile(physics)
    val pose = fr.optString("Pose", "")
    if (pose.isNotEmpty()) requireFile(pose)

    var motionCount = 0
    fr.optJSONObject("Motions")?.let { groups ->
      val keys = groups.keys()
      while (keys.hasNext()) {
        val arr = groups.optJSONArray(keys.next()) ?: continue
        for (i in 0 until arr.length()) {
          val file = arr.optJSONObject(i)?.optString("File", "") ?: ""
          if (file.isNotEmpty()) {
            motionCount++
            requireFile(file)
          }
        }
      }
    }
    fr.optJSONArray("Expressions")?.let { arr ->
      for (i in 0 until arr.length()) {
        val file = arr.optJSONObject(i)?.optString("File", "") ?: ""
        if (file.isNotEmpty()) requireFile(file)
      }
    }

    if (missing.isNotEmpty()) {
      val shown = missing.take(4).joinToString("、")
      val more = if (missing.size > 4) " 等 ${missing.size} 个文件" else ""
      throw IllegalStateException("模型文件不完整，缺少：$shown$more。请把整个模型文件夹一起导入，不要只选 .model3.json")
    }

    val sb = StringBuilder()
    sb.append("贴图 ").append(textures.length()).append(" 张")
    if (motionCount > 0) sb.append(" · 动作 ").append(motionCount).append(" 个")
    return sb.toString()
  }

  companion object {
    private const val REQ_ZIP = 9301
    private const val REQ_DIR = 9302
    private const val MAX_FILES = 800
    private const val MAX_TOTAL_BYTES = 300L * 1024 * 1024
  }
}
