package com.luyao.ai

import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * 手机自带语音识别（无需 API Key、无需云端 ASR 配置）：
 * 用 Android 系统 SpeechRecognizer 把中文语音直接转成文字，事件回传 JS。
 * 交互采用「点一下开始 → 说完自动回调」，避免长按过短把还没就绪的识别 cancel 掉。
 */
class LuyaoSpeechModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {

  override fun getName(): String = "LuyaoSpeech"

  private val main = Handler(Looper.getMainLooper())
  private var recognizer: SpeechRecognizer? = null
  private var listening = false
  private var cleanupTask: Runnable? = null
  private var stopRequested = false
  private var offlineRetryUsed = false

  private fun emit(event: String, text: String? = null, error: String? = null) {
    val map = Arguments.createMap()
    text?.let { map.putString("text", it) }
    error?.let { map.putString("error", it) }
    ctx.emitDeviceEvent(event, map)
  }

  private fun scheduleCleanup(delayMs: Long = 300) {
    cleanupTask?.let { main.removeCallbacks(it) }
    val task = Runnable {
      try {
        recognizer?.cancel()
      } catch (e: Exception) {
        // 忽略
      }
      try {
        recognizer?.destroy()
      } catch (e: Exception) {
        // 忽略
      }
      recognizer = null
      listening = false
      stopRequested = false
    }
    cleanupTask = task
    main.postDelayed(task, delayMs)
  }

  @ReactMethod
  fun isAvailable(promise: Promise) {
    promise.resolve(SpeechRecognizer.isRecognitionAvailable(ctx))
  }

  @ReactMethod
  fun start() {
    main.post {
      offlineRetryUsed = false
      startInternal(preferOffline = false)
    }
  }

  private fun startInternal(preferOffline: Boolean) {
    try {
      cleanupTask?.let { main.removeCallbacks(it) }
      cleanupTask = null
      stopRequested = false
      listening = false
      if (!SpeechRecognizer.isRecognitionAvailable(ctx)) {
        emit("onSpeechError", error = "这台手机没有可用的系统语音识别服务，请改用小智模式或设置里的云端 ASR。")
        return
      }
      try {
        recognizer?.cancel()
        recognizer?.destroy()
      } catch (e: Exception) {
        // 忽略
      }
      val host = ctx
      val rec = SpeechRecognizer.createSpeechRecognizer(host)
      recognizer = rec
      rec.setRecognitionListener(object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) {
          listening = true
          emit("onSpeechReady")
          // 用户在识别就绪前就点过停止：稍等片刻让首字进入识别，再收尾
          if (stopRequested) {
            main.postDelayed({
              if (listening) {
                try {
                  recognizer?.stopListening()
                } catch (e: Exception) {
                  scheduleCleanup(0)
                }
              }
            }, 700)
          }
        }

        override fun onBeginningOfSpeech() {
          emit("onSpeechBegin")
        }

        override fun onRmsChanged(rmsdB: Float) = Unit

        override fun onBufferReceived(buffer: ByteArray?) = Unit

        override fun onPartialResults(partialResults: Bundle?) {
          val text = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
          if (!text.isNullOrBlank()) emit("onSpeechPartial", text = text)
        }

        override fun onEndOfSpeech() {
          listening = false
          emit("onSpeechEnd")
        }

        override fun onError(error: Int) {
          listening = false
          val code = when (error) {
            SpeechRecognizer.ERROR_NO_MATCH -> "no_match"
            SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "timeout"
            SpeechRecognizer.ERROR_AUDIO -> "audio"
            SpeechRecognizer.ERROR_NETWORK -> "network"
            SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "network_timeout"
            SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "permission"
            SpeechRecognizer.ERROR_CLIENT -> "client"
            SpeechRecognizer.ERROR_SERVER -> "server"
            SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "busy"
            else -> "error_$error"
          }
          // 在线识别服务不可用时（国内 ROM 常见），自动降级试一次离线优先识别
          if (!offlineRetryUsed && !preferOffline && error in listOf(
              SpeechRecognizer.ERROR_NETWORK,
              SpeechRecognizer.ERROR_NETWORK_TIMEOUT,
              SpeechRecognizer.ERROR_CLIENT,
              SpeechRecognizer.ERROR_SERVER,
            )
          ) {
            offlineRetryUsed = true
            emit("onSpeechRetry")
            scheduleCleanup(0)
            main.postDelayed({ startInternal(preferOffline = true) }, 250)
            return
          }
          emit("onSpeechError", error = code)
          scheduleCleanup()
        }

        override fun onResults(results: Bundle?) {
          listening = false
          val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()
          emit("onSpeechFinal", text = text)
          scheduleCleanup()
        }

        override fun onEvent(eventType: Int, params: Bundle?) = Unit
      })
      val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN")
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "zh-CN")
        putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, preferOffline)
        putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
        // Android 11+ 必需，否则部分国产 ROM 直接回调 ERROR_CLIENT
        putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, host.packageName)
      }
      rec.startListening(intent)
    } catch (e: Exception) {
      val msg = e.message ?: "系统语音识别启动失败"
      // Android 11+ 部分 ROM 会拒绝第三方 App 绑定识别服务：Not allowed to bind to service Intent ...
      val code = if (msg.contains("Not allowed to bind", ignoreCase = true)) "bind_denied" else msg
      emit("onSpeechError", error = code)
      scheduleCleanup()
    }
  }

  /** 点一下结束：先让系统识别收尾并回调 onSpeechFinal，不立刻 destroy。 */
  @ReactMethod
  fun stop() {
    main.post {
      try {
        if (listening) recognizer?.stopListening() else stopRequested = true
      } catch (e: Exception) {
        scheduleCleanup(0)
      }
    }
  }

  /** 彻底取消（切换模式 / 关闭页面时）。 */
  @ReactMethod
  fun cancel() {
    main.post { scheduleCleanup(0) }
  }

  override fun onCatalystInstanceDestroy() {
    main.post { scheduleCleanup(0) }
    super.onCatalystInstanceDestroy()
  }
}
