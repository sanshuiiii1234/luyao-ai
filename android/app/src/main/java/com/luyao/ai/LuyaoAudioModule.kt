package com.luyao.ai

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.util.Base64
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import org.concentus.OpusApplication
import org.concentus.OpusDecoder
import org.concentus.OpusEncoder
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.math.sqrt

/**
 * 小智协议的音频底座（支持边说边听）：
 *  - 上行：AudioRecord 16k 单声道 VOICE_COMMUNICATION + 硬件/系统 AEC、降噪，
 *    每 60ms 编成 Opus 帧，通过 onFrame 抛给 JS；同时每帧上报 onLevel 音量供本地插话检测
 *  - 下行：服务端下发的 Opus 帧（默认 24k，可由 hello 协商）解码后写入 AudioTrack
 *  - 采集与播放可同时运行，AEC 抵消扬声器回灌，支持播报期间插话
 */
class LuyaoAudioModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {

  companion object {
    private const val RATE_IN = 16000
    private const val FRAME_MS = 60
    private const val SAMPLES_IN = RATE_IN * FRAME_MS / 1000 // 960
    private const val MAX_FRAME_BYTES = 1600
    private const val READ_CHUNK = 320
  }

  override fun getName(): String = "LuyaoAudio"

  private var encoder: OpusEncoder? = null
  private var decoder: OpusDecoder? = null

  @Volatile
  private var capturing = false
  /** 采集代次：防止上一轮采集线程退出时的 finally 把新一轮的 capturing 清掉 */
  @Volatile
  private var captureGen = 0
  private var record: AudioRecord? = null
  private var captureThread: Thread? = null
  private var aec: AcousticEchoCanceler? = null
  private var ns: NoiseSuppressor? = null
  /** 部分机型系统 AEC 会过度抵消人声，可在配置页关闭以增强收音 */
  @Volatile private var aecEnabled = true

  @Volatile
  private var playing = false
  @Volatile
  private var playRate = 24000
  private var track: AudioTrack? = null
  private var playThread: Thread? = null
  private val playQueue = LinkedBlockingQueue<String>()

  @ReactMethod
  fun addListener(eventName: String) {}

  @ReactMethod
  fun removeListeners(count: Int) {}

  @ReactMethod
  fun isAvailable(promise: Promise) {
    promise.resolve(true)
  }

  @ReactMethod
  fun aecAvailable(promise: Promise) {
    promise.resolve(AcousticEchoCanceler.isAvailable())
  }

  @ReactMethod
  fun setAecEnabled(enabled: Boolean) {
    aecEnabled = enabled
  }

  @Volatile private var muted = false

  @ReactMethod
  fun setMuted(value: Boolean) {
    muted = value
    if (value) stopPlayback()
  }

  @ReactMethod
  fun setPlaybackRate(rate: Int) {
    if (rate == 16000 || rate == 24000 || rate == 48000) {
      if (rate != playRate) {
        stopPlayback()
        playRate = rate
      }
    }
  }

  private fun emit(event: String, payload: com.facebook.react.bridge.WritableMap) {
    if (!ctx.hasActiveReactInstance()) return
    try {
      ctx.emitDeviceEvent(event, payload)
    } catch (_: Throwable) {
    }
  }

  @ReactMethod
  fun startCapture(promise: Promise) {
    if (capturing && record != null) {
      promise.resolve(true)
      return
    }
    try {
      captureThread?.let {
        try {
          it.join(400)
        } catch (_: InterruptedException) {
        }
      }
      val minBuf = AudioRecord.getMinBufferSize(
        RATE_IN,
        AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT,
      )
      if (minBuf <= 0) {
        promise.reject("E_AUDIO", "麦克风不可用，请确认已授予录音权限")
        return
      }
      val rec = AudioRecord(
        MediaRecorder.AudioSource.VOICE_COMMUNICATION,
        RATE_IN,
        AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT,
        maxOf(minBuf, SAMPLES_IN * 2 * 6),
      )
      if (rec.state != AudioRecord.STATE_INITIALIZED) {
        try {
          rec.release()
        } catch (_: Throwable) {
        }
        promise.reject("E_AUDIO", "麦克风初始化失败，请确认已授予录音权限")
        return
      }
      // 系统回声消除与降噪：边说边听的关键，抵消自身扬声器播放的声音；
      // 部分 ROM 会过度抵消人声，可通过配置页关闭
      if (aecEnabled) {
        runCatching {
          if (AcousticEchoCanceler.isAvailable()) {
            aec = AcousticEchoCanceler.create(rec.audioSessionId)?.apply { enabled = true }
          }
        }
        runCatching {
          if (NoiseSuppressor.isAvailable()) {
            ns = NoiseSuppressor.create(rec.audioSessionId)?.apply { enabled = true }
          }
        }
      }
      if (encoder == null) {
        val enc = OpusEncoder(RATE_IN, 1, OpusApplication.OPUS_APPLICATION_VOIP)
        enc.bitrate = 24000
        enc.complexity = 5
        enc.useVBR = false
        enc.useInbandFEC = false
        enc.useDTX = false
        encoder = enc
      }
      val enc = encoder!!
      rec.startRecording()
      val gen = ++captureGen
      val myAec = aec
      val myNs = ns
      capturing = true
      record = rec
      captureThread = Thread {
        val frame = ShortArray(SAMPLES_IN)
        val chunk = ShortArray(READ_CHUNK)
        val out = ByteArray(MAX_FRAME_BYTES)
        var filled = 0
        var statFrames = 0
        var statSum = 0.0
        var statPeak = 0.0
        var statAt = System.currentTimeMillis()
        try {
          while (capturing && gen == captureGen) {
            val n = rec.read(chunk, 0, chunk.size)
            if (n <= 0) continue

            var sum = 0.0
            for (i in 0 until n) {
              val v = chunk[i] / 32768.0
              sum += v * v
            }
            val level = sqrt(sum / n).toFloat().coerceIn(0f, 1f)
            val levelMap = Arguments.createMap()
            levelMap.putDouble("level", level.toDouble())
            emit("onLevel", levelMap)

            statFrames++
            statSum += level.toDouble()
            if (level > statPeak) statPeak = level.toDouble()
            if (System.currentTimeMillis() - statAt >= 2000) {
              val stat = Arguments.createMap()
              stat.putDouble("avg", statSum / maxOf(1, statFrames))
              stat.putDouble("peak", statPeak)
              stat.putInt("frames", statFrames)
              emit("onAudioStat", stat)
              statFrames = 0
              statSum = 0.0
              statPeak = 0.0
              statAt = System.currentTimeMillis()
            }

            var offset = 0
            while (offset < n && capturing) {
              val need = SAMPLES_IN - filled
              val take = minOf(need, n - offset)
              System.arraycopy(chunk, offset, frame, filled, take)
              filled += take
              offset += take
              if (filled == SAMPLES_IN) {
                val len = enc.encode(frame, 0, SAMPLES_IN, out, 0, MAX_FRAME_BYTES)
                if (len > 0) {
                  val map = Arguments.createMap()
                  map.putString("data", Base64.encodeToString(out, 0, len, Base64.NO_WRAP))
                  emit("onFrame", map)
                }
                filled = 0
              }
            }
          }
        } catch (_: Throwable) {
        } finally {
          // 只有自己仍是当前代次时才收尾共享状态，避免影响新一轮采集
          if (gen == captureGen) {
            capturing = false
            aec = null
            ns = null
          }
          runCatching { if (rec.recordingState == AudioRecord.RECORDSTATE_RECORDING) rec.stop() }
          runCatching { myAec?.release() }
          runCatching { myNs?.release() }
          runCatching { rec.release() }
          if (record === rec) record = null
        }
      }.also {
        it.priority = Thread.MAX_PRIORITY
        it.start()
      }
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("E_AUDIO", e.message ?: "启动录音失败", e)
    }
  }

  @ReactMethod
  fun stopCapture() {
    captureGen += 1
    capturing = false
    val rec = record
    runCatching { rec?.stop() }
    captureThread?.let { runCatching { it.join(250) } }
    captureThread = null
    runCatching { aec?.release() }
    runCatching { ns?.release() }
    aec = null
    ns = null
    runCatching { rec?.release() }
    record = null
  }

  private fun ensureTrack(): AudioTrack {
    val existing = track
    if (existing != null && existing.state == AudioTrack.STATE_INITIALIZED) return existing
    val minBuf = AudioTrack.getMinBufferSize(
      playRate,
      AudioFormat.CHANNEL_OUT_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
    )
    val t = AudioTrack.Builder()
      .setAudioAttributes(
        AudioAttributes.Builder()
          // 保持 USAGE_MEDIA：与 VOICE_COMMUNICATION 采集并行时不会被部分 ROM 的通话路由抢占
          .setUsage(AudioAttributes.USAGE_MEDIA)
          .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
          .build(),
      )
      .setAudioFormat(
        AudioFormat.Builder()
          .setSampleRate(playRate)
          .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
          .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
          .build(),
      )
      .setBufferSizeInBytes(maxOf(minBuf, playRate / 10 * 2 * 4))
      .setTransferMode(AudioTrack.MODE_STREAM)
      .build()
    track = t
    return t
  }

  private fun startPlaybackIfNeeded() {
    if (playing) return
    val dec = decoder ?: OpusDecoder(playRate, 1).also { decoder = it }
    playing = true
    playThread = Thread {
      val pcm = ShortArray(playRate * FRAME_MS / 1000 * 2)
      try {
        val t = ensureTrack()
        var idle = false
        var started = false
        while (playing) {
          val b64 = playQueue.poll(160, TimeUnit.MILLISECONDS)
          if (b64 == null) {
            if (!idle && playQueue.isEmpty()) {
              idle = true
              emit("onPlaybackIdle", Arguments.createMap())
            }
            continue
          }
          idle = false
          val data = try {
            Base64.decode(b64, Base64.DEFAULT)
          } catch (_: Throwable) {
            continue
          }
          if (data.isEmpty()) continue
          val samples = try {
            dec.decode(data, 0, data.size, pcm, 0, pcm.size, false)
          } catch (_: Throwable) {
            -1
          }
          if (samples <= 0) continue
          if (!started) {
            t.play()
            started = true
          }
          var offset = 0
          var remaining = samples
          while (remaining > 0 && playing) {
            val written = t.write(pcm, offset, remaining)
            if (written <= 0) {
              try {
                Thread.sleep(6)
              } catch (_: InterruptedException) {
                break
              }
            } else {
              offset += written
              remaining -= written
            }
          }
        }
      } catch (_: Throwable) {
      } finally {
        playing = false
      }
    }.also { it.start() }
  }

  @ReactMethod
  fun playFrame(base64: String) {
    if (muted || base64.isEmpty()) return
    // 丢弃过期音频帧，避免弱网重连后播报积压延迟
    while (playQueue.size > 180) playQueue.poll()
    playQueue.offer(base64)
    startPlaybackIfNeeded()
  }

  @ReactMethod
  fun stopPlayback() {
    playQueue.clear()
    playing = false
    val t = playThread
    playThread = null
    try {
      t?.interrupt()
    } catch (_: Throwable) {
    }
    try {
      t?.join(300)
    } catch (_: Throwable) {
    }
    try {
      track?.pause()
      track?.flush()
      track?.stop()
      track?.release()
    } catch (_: Throwable) {
    }
    track = null
    decoder = null
  }

  override fun invalidate() {
    super.invalidate()
    runCatching { stopCapture() }
    runCatching { stopPlayback() }
  }
}
