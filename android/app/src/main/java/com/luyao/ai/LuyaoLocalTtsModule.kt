package com.luyao.ai

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.k2fsa.sherpa.onnx.OfflineTts
import com.k2fsa.sherpa.onnx.OfflineTtsConfig
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsVitsModelConfig
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.atomic.AtomicInteger

/**
 * 内置离线语音合成（sherpa-onnx + VITS 中文女声「小雅」）。
 * 完全不依赖系统 TTS 引擎与网络：首次使用时把随包的 20MB 模型解到私有目录，
 * 之后每句直接本地推理（几十到几百毫秒）并用 AudioTrack 流式播放。
 */
class LuyaoLocalTtsModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {

  override fun getName(): String = "LuyaoLocalTts"

  private val main = Handler(Looper.getMainLooper())
  private val lock = Any()
  private val prepareLock = Any()
  private val speakToken = AtomicInteger(0)
  private var prepareStarted = false
  private val prepCallbacks = mutableListOf<Promise>()

  @Volatile private var tts: OfflineTts? = null
  @Volatile private var ready = false
  @Volatile private var failed = false
  @Volatile private var track: AudioTrack? = null

  private fun emit(event: String, detail: String? = null) {
    val map = Arguments.createMap()
    detail?.let { map.putString("detail", it) }
    ctx.emitDeviceEvent(event, map)
  }

  private fun modelDir(): File = File(ctx.filesDir, "sherpa-tts/xiaoya")

  private fun ensureFiles(dir: File) {
    val names = listOf("zh_CN-xiao_ya-medium.onnx", "lexicon.txt", "tokens.txt")
    if (names.all { File(dir, it).length() > 0L }) return
    dir.mkdirs()
    for (name in names) {
      val out = File(dir, name)
      if (out.length() > 0L) continue
      val tmp = File(dir, "$name.part")
      if (tmp.exists()) tmp.delete()
      ctx.assets.open("sherpa/tts-xiaoya/$name").use { input ->
        FileOutputStream(tmp).use { output -> input.copyTo(output, 64 * 1024) }
      }
      if (!tmp.renameTo(out)) {
        tmp.delete()
        throw RuntimeException("无法写入语音模型：$name")
      }
    }
  }

  private fun initEngine(): Boolean {
    val dir = modelDir()
    ensureFiles(dir)
    val config = OfflineTtsConfig(
      model = OfflineTtsModelConfig(
        vits = OfflineTtsVitsModelConfig(
          model = File(dir, "zh_CN-xiao_ya-medium.onnx").absolutePath,
          lexicon = File(dir, "lexicon.txt").absolutePath,
          tokens = File(dir, "tokens.txt").absolutePath,
        ),
        numThreads = 4,
        debug = false,
        provider = "cpu",
      ),
      maxNumSentences = 1,
    )
    tts = OfflineTts(ctx.assets, config)
    return true
  }

  /** 预加载：解压模型并建好推理引擎（不发声）。 */
  @ReactMethod
  fun prepare(promise: Promise) {
    if (ready) {
      promise.resolve(true)
      return
    }
    if (failed) {
      promise.resolve(false)
      return
    }
    synchronized(prepareLock) {
      prepCallbacks.add(promise)
      if (prepareStarted) return
      prepareStarted = true
    }
    Thread {
      var ok = false
      try {
        ok = initEngine()
      } catch (e: Throwable) {
        ok = false
        emit("onLocalTtsError", e.message ?: "init_failed")
      }
      ready = ok
      failed = !ok
      if (ok) emit("onLocalTtsReady")
      main.post {
        val cbs = synchronized(prepareLock) {
          val list = prepCallbacks.toList()
          prepCallbacks.clear()
          list
        }
        cbs.forEach { it.resolve(ok) }
      }
    }.start()
  }

  @ReactMethod
  fun speak(segments: ReadableArray, speed: Double, promise: Promise) {
    val list = ArrayList<String>()
    for (i in 0 until segments.size()) {
      val s = try {
        segments.getString(i)
      } catch (_: Exception) {
        null
      }
      if (!s.isNullOrBlank()) list.add(s.trim())
    }
    val engine = tts
    if (!ready || engine == null || list.isEmpty()) {
      promise.resolve(false)
      return
    }
    stop()
    val token = speakToken.get()
    promise.resolve(true)
    Thread { playAudio(engine, list, speed.toFloat(), token) }.start()
  }

  private fun playAudio(engine: OfflineTts, segments: List<String>, speed: Float, token: Int) {
    var audioTrack: AudioTrack? = null
    var started = false
    var framesWritten = 0L
    try {
      for (seg in segments) {
        if (speakToken.get() != token) return
        val audio = engine.generate(seg, 0, speed)
        if (speakToken.get() != token) return
        val samples = audio.samples
        if (samples == null || samples.isEmpty()) continue
        val sr = audio.sampleRate
        val t = audioTrack ?: AudioTrack.Builder()
          .setAudioAttributes(
            AudioAttributes.Builder()
              .setUsage(AudioAttributes.USAGE_MEDIA)
              .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
              .build()
          )
          .setAudioFormat(
            AudioFormat.Builder()
              .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
              .setSampleRate(sr)
              .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
              .build()
          )
          .setBufferSizeInBytes(maxOf(AudioTrack.getMinBufferSize(sr, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_FLOAT), sr * 2))
          .setTransferMode(AudioTrack.MODE_STREAM)
          .build()
          .also { audioTrack = it }
        synchronized(lock) {
          if (speakToken.get() != token) {
            try {
              t.release()
            } catch (_: Exception) {
            }
            return
          }
          track = t
        }
        t.play()
        if (!started) {
          started = true
          main.post { if (speakToken.get() == token) emit("onLocalTtsStart") }
        }
        var offset = 0
        while (offset < samples.size) {
          if (speakToken.get() != token) return
          val n = t.write(samples, offset, minOf(4096, samples.size - offset), AudioTrack.WRITE_BLOCKING)
          if (n <= 0) break
          offset += n
          framesWritten += n
        }
      }
      // 等缓冲区里剩下的声音放完，避免最后半句被掐掉
      val at = audioTrack
      if (at != null && started) {
        val deadline = System.currentTimeMillis() + 60000
        while (speakToken.get() == token && System.currentTimeMillis() < deadline) {
          if (at.playState != AudioTrack.PLAYSTATE_PLAYING) break
          if (at.playbackHeadPosition.toLong() >= framesWritten) break
          Thread.sleep(20)
        }
      }
      if (speakToken.get() == token) main.post { emit("onLocalTtsDone") }
    } catch (e: Throwable) {
      if (speakToken.get() == token) main.post { emit("onLocalTtsError", e.message ?: "play_failed") }
    } finally {
      synchronized(lock) {
        if (track === audioTrack) track = null
      }
      try {
        audioTrack?.stop()
      } catch (_: Exception) {
      }
      try {
        audioTrack?.release()
      } catch (_: Exception) {
      }
    }
  }

  @ReactMethod
  fun stop() {
    speakToken.incrementAndGet()
    val t = synchronized(lock) {
      val cur = track
      track = null
      cur
    }
    if (t != null) {
      try {
        t.pause()
        t.flush()
      } catch (_: Exception) {
      }
      try {
        t.release()
      } catch (_: Exception) {
      }
    }
  }

  @ReactMethod
  fun addListener(eventName: String) {}

  @ReactMethod
  fun removeListeners(count: Int) {}

  override fun invalidate() {
    stop()
    try {
      tts?.release()
    } catch (_: Exception) {
    }
    tts = null
    ready = false
    super.invalidate()
  }
}
