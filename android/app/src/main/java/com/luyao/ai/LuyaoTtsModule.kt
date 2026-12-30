package com.luyao.ai

import android.media.AudioAttributes
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.util.Locale
import java.util.UUID

/**
 * 常驻系统 TTS。
 *
 * expo-speech 的问题：
 *  1) 每次 speak 前都会重新设置一次 language，部分国产 TTS 引擎会因此重载语音包，首字延迟 3~4 秒；
 *  2) 只能 QUEUE_ADD 追加，必须先 stop 再 speak，stop→speak 之间又有一大段空档。
 *
 * 这里自己持有唯一的 TextToSpeech 实例：初始化后语言只设一次，
 * 之后每次播报只改语速/音调，直接 QUEUE_FLUSH 开口，并回传真正的起播事件。
 */
class LuyaoTtsModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {

  override fun getName(): String = "LuyaoTts"

  private val main = Handler(Looper.getMainLooper())
  private var tts: TextToSpeech? = null
  private var initStarted = false
  private var ready = false
  private var failed = false
  private var langOk = false
  private var initCost = 0L
  private var lastRate = 0.92f
  private var lastPitch = 0.96f
  private val pending = mutableListOf<PendingUtter>()

  private data class PendingUtter(
    val id: String,
    val text: String,
    val rate: Float,
    val pitch: Float,
    val volume: Float,
    /** true = 打断当前正在播的内容立即开口；false = 接在上一条后面 */
    val flush: Boolean,
  )

  private fun emit(event: String, id: String? = null, detail: String? = null) {
    val map = Arguments.createMap()
    id?.let { map.putString("id", it) }
    detail?.let { map.putString("detail", it) }
    ctx.emitDeviceEvent(event, map)
  }

  private fun ensureInit() {
    if (initStarted) return
    initStarted = true
    val startAt = SystemClock.elapsedRealtime()
    try {
      tts = TextToSpeech(ctx.applicationContext) { status ->
        main.post {
          initCost = SystemClock.elapsedRealtime() - startAt
          val engine = tts
          if (status == TextToSpeech.SUCCESS && engine != null) {
            try {
              engine.setAudioAttributes(
                AudioAttributes.Builder()
                  .setUsage(AudioAttributes.USAGE_MEDIA)
                  .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                  .build()
              )
            } catch (_: Exception) {
            }
            try {
              val res = engine.setLanguage(Locale.SIMPLIFIED_CHINESE)
              langOk = res != TextToSpeech.LANG_MISSING_DATA && res != TextToSpeech.LANG_NOT_SUPPORTED
            } catch (_: Exception) {
              langOk = false
            }
            try {
              engine.setSpeechRate(lastRate)
              engine.setPitch(lastPitch)
            } catch (_: Exception) {
            }
            engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
              override fun onStart(utteranceId: String?) {
                main.post { emit("onTtsStart", utteranceId) }
              }

              override fun onDone(utteranceId: String?) {
                main.post { emit("onTtsDone", utteranceId) }
              }

              @Deprecated("Deprecated in Java")
              override fun onError(utteranceId: String?) {
                main.post { emit("onTtsError", utteranceId) }
              }

              override fun onError(utteranceId: String?, errorCode: Int) {
                main.post { emit("onTtsError", utteranceId, "code=$errorCode") }
              }

              override fun onStop(utteranceId: String?, interrupted: Boolean) {
                main.post { emit("onTtsDone", utteranceId) }
              }
            })
            ready = true
            emit("onTtsReady", detail = "${engine.defaultEngine ?: "?"}|$initCost|${if (langOk) "zh" else "auto"}")
            val queued = pending.toList()
            pending.clear()
            queued.forEach { doSpeak(it) }
            return@post
          }
          failed = true
          pending.clear()
          emit("onTtsError", detail = "init_failed:$status|$initCost")
        }
      }
    } catch (e: Exception) {
      failed = true
      emit("onTtsError", detail = e.message ?: "init_exception")
    }
  }

  private fun doSpeak(u: PendingUtter) {
    val engine = tts ?: return
    try {
      if (u.rate != lastRate) {
        engine.setSpeechRate(u.rate)
        lastRate = u.rate
      }
      if (u.pitch != lastPitch) {
        engine.setPitch(u.pitch)
        lastPitch = u.pitch
      }
      val params = Bundle()
      params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, u.volume.coerceIn(0f, 1f))
      val queueMode = if (u.flush) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
      val ret = engine.speak(u.text, queueMode, params, u.id)
      if (ret != TextToSpeech.SUCCESS) emit("onTtsError", u.id, "speak_ret=$ret")
    } catch (e: Exception) {
      emit("onTtsError", u.id, e.message ?: "speak_exception")
    }
  }

  /** 启动时提前把引擎初始化好（不发声）。 */
  @ReactMethod
  fun prepare() {
    main.post { ensureInit() }
  }

  /**
   * 分句播报：segments[0] 立即打断当前内容开口，其余依次排队。
   * 返回首句的 utteranceId（供 JS 识别「真正开始出声」的事件）；引擎不可用时返回空串，由 JS 回退 expo-speech。
   */
  @ReactMethod
  fun speakBatch(segments: ReadableArray, rate: Double, pitch: Double, volume: Double, promise: Promise) {
    main.post {
      val texts = ArrayList<String>()
      for (i in 0 until segments.size()) {
        val t = try {
          segments.getString(i)
        } catch (_: Exception) {
          null
        }
        if (!t.isNullOrBlank()) texts.add(t.trim())
      }
      if (texts.isEmpty()) {
        promise.resolve("")
        return@post
      }
      ensureInit()
      if (failed) {
        promise.resolve("")
        return@post
      }
      val ids = texts.map { UUID.randomUUID().toString() }
      texts.forEachIndexed { idx, t ->
        val u = PendingUtter(
          id = ids[idx],
          text = t,
          rate = rate.toFloat(),
          pitch = pitch.toFloat(),
          volume = volume.toFloat(),
          flush = idx == 0,
        )
        if (ready) doSpeak(u) else pending.add(u)
      }
      promise.resolve(ids[0])
    }
  }

  @ReactMethod
  fun stop() {
    main.post {
      pending.clear()
      try {
        tts?.stop()
      } catch (_: Exception) {
      }
    }
  }

  /** 供诊断日志读取引擎状态。 */
  @ReactMethod
  fun info(promise: Promise) {
    main.post {
      val map = Arguments.createMap()
      map.putBoolean("ready", ready)
      map.putBoolean("failed", failed)
      map.putBoolean("langOk", langOk)
      map.putString("engine", try { tts?.defaultEngine ?: "" } catch (_: Exception) { "" })
      map.putDouble("initCost", initCost.toDouble())
      map.putInt("pending", pending.size)
      promise.resolve(map)
    }
  }

  @ReactMethod
  fun addListener(eventName: String) {}

  @ReactMethod
  fun removeListeners(count: Int) {}

  override fun invalidate() {
    main.post {
      pending.clear()
      try {
        tts?.stop()
        tts?.shutdown()
      } catch (_: Exception) {
      }
      tts = null
      ready = false
    }
    super.invalidate()
  }
}
