package com.luyao.ai

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.OfflineModelConfig
import com.k2fsa.sherpa.onnx.OfflineParaformerModelConfig
import com.k2fsa.sherpa.onnx.OfflineRecognizer
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig
import java.io.File
import java.io.FileOutputStream

/**
 * 内置离线语音识别：sherpa-onnx + Paraformer-zh-small（int8, 约 82MB）。
 * 模型随 APK 打包在 assets/sherpa 下，首次使用时解到 filesDir，之后纯本地识别：
 * 不联网、不依赖 Google / 厂商识别服务、不需要 API Key，也不受国产 ROM 绑定限制。
 */
class LuyaoOfflineAsrModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {

  override fun getName(): String = "LuyaoOfflineAsr"

  private var recognizer: OfflineRecognizer? = null
  private val initLock = Any()

  private val modelDir: File
    get() = File(ctx.filesDir, "sherpa-paraformer-zh-small")

  private val markerFile: File
    get() = File(modelDir, "installed.txt")

  private val modelVersion = "paraformer-zh-small-2024-03-09-v1"

  @ReactMethod
  fun isAvailable(promise: Promise) {
    promise.resolve(true)
  }

  private fun copyAsset(assetPath: String, dst: File) {
    val tmp = File(dst.parentFile, dst.name + ".tmp")
    ctx.assets.open(assetPath).use { input ->
      FileOutputStream(tmp).use { out -> input.copyTo(out, 1 shl 20) }
    }
    if (dst.exists()) dst.delete()
    if (!tmp.renameTo(dst)) {
      tmp.copyTo(dst, overwrite = true)
      tmp.delete()
    }
  }

  /** 首次启动把 assets 里的模型解到 filesDir（约 82MB，只做一次） */
  private fun ensureModelFiles() {
    val dir = modelDir
    if (!dir.exists()) dir.mkdirs()
    val model = File(dir, "model.int8.onnx")
    val tokens = File(dir, "tokens.txt")
    val installed = markerFile.exists() && markerFile.readText().trim() == modelVersion
    if (installed && model.exists() && model.length() > 0 && tokens.exists()) return
    copyAsset("sherpa/paraformer-zh-small/model.int8.onnx", model)
    copyAsset("sherpa/paraformer-zh-small/tokens.txt", tokens)
    markerFile.writeText(modelVersion)
  }

  private fun ensureRecognizer(): OfflineRecognizer {
    recognizer?.let { return it }
    synchronized(initLock) {
      recognizer?.let { return it }
      ensureModelFiles()
      val dir = modelDir
      val pf = OfflineParaformerModelConfig()
      pf.model = File(dir, "model.int8.onnx").absolutePath
      val mc = OfflineModelConfig()
      mc.paraformer = pf
      mc.tokens = File(dir, "tokens.txt").absolutePath
      mc.numThreads = 2
      mc.provider = "cpu"
      mc.debug = false
      val fc = FeatureConfig()
      fc.sampleRate = 16000
      fc.featureDim = 80
      val rc = OfflineRecognizerConfig()
      rc.featConfig = fc
      rc.modelConfig = mc
      val rec = OfflineRecognizer(null, rc)
      recognizer = rec
      return rec
    }
  }

  private fun le16(b: ByteArray, off: Int): Int =
    (b[off].toInt() and 0xff) or ((b[off + 1].toInt() and 0xff) shl 8)

  private fun le32(b: ByteArray, off: Int): Int =
    (b[off].toInt() and 0xff) or
      ((b[off + 1].toInt() and 0xff) shl 8) or
      ((b[off + 2].toInt() and 0xff) shl 16) or
      ((b[off + 3].toInt() and 0xff) shl 24)

  /** 读 16bit PCM WAV，转成 16k 单声道 float 样本 */
  private fun readWav(path: String): FloatArray {
    val bytes = File(path).readBytes()
    if (bytes.size < 44) throw IllegalArgumentException("录音文件为空")
    var pos = 12
    var channels = 1
    var sampleRate = 16000
    var bits = 16
    var dataOffset = -1
    var dataLen = 0
    while (pos + 8 <= bytes.size) {
      val id = String(bytes, pos, 4, Charsets.ISO_8859_1)
      val size = le32(bytes, pos + 4)
      if (id == "fmt " && pos + 8 + 16 <= bytes.size) {
        channels = le16(bytes, pos + 10).coerceAtLeast(1)
        sampleRate = le32(bytes, pos + 12).let { if (it <= 0) 16000 else it }
        bits = le16(bytes, pos + 22)
      } else if (id == "data") {
        dataOffset = pos + 8
        dataLen = if (size > 0) minOf(size, bytes.size - dataOffset) else bytes.size - dataOffset
        break
      }
      if (size < 0) break
      pos += 8 + size + (size and 1)
    }
    if (dataOffset < 0 || dataLen <= 0) throw IllegalArgumentException("录音文件缺少音频数据")
    if (bits != 16) throw IllegalArgumentException("只支持 16bit PCM 录音（当前 $bits bit）")
    val frames = dataLen / (2 * channels)
    val mono = FloatArray(frames)
    var idx = dataOffset
    for (i in 0 until frames) {
      var sum = 0f
      for (c in 0 until channels) {
        val lo = bytes[idx].toInt() and 0xff
        val hi = bytes[idx + 1].toInt()
        val s = ((hi shl 8) or lo).toShort().toInt()
        sum += s / 32768f
        idx += 2
      }
      mono[i] = sum / channels
    }
    if (sampleRate == 16000 || mono.isEmpty()) return mono
    // 线性重采样到 16k（正常情况下 expo 录音已是 16k，这里只是兜底）
    val outLen = (mono.size.toLong() * 16000 / sampleRate).toInt().coerceAtLeast(1)
    val out = FloatArray(outLen)
    val ratio = sampleRate.toFloat() / 16000f
    for (i in 0 until outLen) {
      val src = i * ratio
      val i0 = src.toInt().coerceAtMost(mono.size - 1)
      val i1 = (i0 + 1).coerceAtMost(mono.size - 1)
      val frac = src - i0
      out[i] = mono[i0] * (1f - frac) + mono[i1] * frac
    }
    return out
  }

  /** 预加载：拷贝模型并建好识别器，App 启动或首次使用前调用 */
  @ReactMethod
  fun prepare(promise: Promise) {
    Thread {
      try {
        ensureRecognizer()
        promise.resolve(true)
      } catch (t: Throwable) {
        promise.reject("asr_init_failed", t.message ?: "内置离线识别引擎初始化失败", t)
      }
    }.start()
  }

  /** 识别一个 16k WAV 录音文件，返回文字 */
  @ReactMethod
  fun transcribe(wavPath: String, promise: Promise) {
    Thread {
      try {
        val raw = wavPath.removePrefix("file://")
        val rec = ensureRecognizer()
        val samples = readWav(raw)
        if (samples.isEmpty()) {
          promise.resolve("")
          return@Thread
        }
        val stream = rec.createStream()
        try {
          stream.acceptWaveform(samples, 16000)
          rec.decode(stream)
          val text = rec.getResult(stream).text.trim()
          promise.resolve(text)
        } finally {
          try {
            stream.release()
          } catch (_: Throwable) {
          }
        }
      } catch (t: Throwable) {
        promise.reject("asr_failed", t.message ?: "内置离线识别失败", t)
      }
    }.start()
  }

  override fun invalidate() {
    super.invalidate()
    try {
      recognizer?.release()
    } catch (_: Throwable) {
    }
    recognizer = null
  }
}
