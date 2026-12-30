package com.luyao.ai

import android.util.Base64
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import org.json.JSONObject
import java.io.EOFException
import java.io.InputStream
import java.io.OutputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadFactory
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket

/**
 * 小智官方现行链路：MQTT over TLS（控制面）+ UDP/AES-128-CTR（音频面）。
 * 每次 connect 都创建独立的 Conn 实例，新旧连接的线程与状态完全隔离，
 * 避免旧连接退出时清理掉刚建好的新连接（重连时一直停在「正在连接」）。
 */
class LuyaoMqttModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {

  override fun getName(): String = "LuyaoMqtt"

  @Volatile private var active: Conn? = null
  @Volatile private var closedByUser = false
  /** 跨连接单调递增，避免服务端按设备防重放时丢弃上行帧 */
  private val udpSequence = AtomicInteger(0)
  private val udpTimestamp = AtomicInteger(0)

  @ReactMethod fun addListener(eventName: String) {}
  @ReactMethod fun removeListeners(count: Int) {}

  /** 一键复制诊断日志到剪贴板 */
  @ReactMethod
  fun copyText(text: String) {
    try {
      val cm = ctx.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
      cm.setPrimaryClip(android.content.ClipData.newPlainText("AI-LuYao 诊断日志", text))
    } catch (_: Throwable) {
    }
  }

  @ReactMethod
  fun isConnected(promise: Promise) {
    val c = active
    promise.resolve(c != null && c.alive && c.ready)
  }

  private fun emit(event: String, payload: WritableMap) {
    if (!ctx.hasActiveReactInstance()) return
    try {
      ctx.emitDeviceEvent(event, payload)
    } catch (_: Throwable) {
    }
  }

  @ReactMethod
  fun connect(configJson: String, promise: Promise) {
    try {
      val c = JSONObject(configJson)
      val endpoint = c.optString("endpoint")
      val clientId = c.optString("client_id")
      val username = c.optString("username")
      val password = c.optString("password")
      val publishTopic = c.optString("publish_topic").ifBlank { "device-server" }
      val subscribeTopic = c.optString("subscribe_topic")
      val deviceId = c.optString("device_id")
      if (endpoint.isBlank() || clientId.isBlank()) {
        promise.reject("E_CONFIG", "MQTT 配置不完整")
        return
      }
      closedByUser = false
      val previous = active
      active = null
      previous?.shutdown()
      val next = Conn(endpoint, clientId, username, password, publishTopic, subscribeTopic, deviceId)
      active = next
      next.start()
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("E_MQTT", e.message ?: "MQTT 初始化失败")
    }
  }

  @ReactMethod
  fun sendMessage(text: String) {
    active?.sendMessage(text)
  }

  /** 按需打开音频通道（对齐固件 OpenAudioChannel：用户按下说话时才发 hello） */
  @ReactMethod
  fun openAudioChannel() {
    active?.openAudioChannel()
  }

  /** 每轮对话后重新握手：丢弃旧会话（含 UDP 密钥与 nonce），换新的 session_id 再听 */
  @ReactMethod
  fun reopenAudioChannel() {
    active?.reopenAudioChannel()
  }

  @ReactMethod
  fun sendAudio(base64: String) {
    active?.sendAudio(base64)
  }

  @ReactMethod
  fun sendText(text: String) {
    active?.sendText(text)
  }

  @ReactMethod
  fun disconnect() {
    closedByUser = true
    val c = active
    active = null
    c?.shutdown()
  }

  override fun invalidate() {
    super.invalidate()
    disconnect()
  }

  private inner class Conn(
    private val endpoint: String,
    private val clientId: String,
    private val username: String,
    private val password: String,
    private val publishTopic: String,
    private val subscribeTopic: String,
    private val deviceId: String,
  ) {
    @Volatile var alive = true
    @Volatile var ready = false
    @Volatile private var lastIncoming = 0L
    @Volatile private var sessionId = ""
    @Volatile private var lastHelloSig = ""
    /** 是否希望维持音频通道：连接建立时先开一次校准激活，goodbye 后按需再开 */
    @Volatile private var wantHello = true
    @Volatile private var awaitingHello = false
    @Volatile private var canPublish = false
    private var helloAttempts = 0
    private var helloWatch: Thread? = null
    private var socket: Socket? = null
    private var out: OutputStream? = null
    private var udp: UdpAudio? = null
    private var reader: Thread? = null
    private var pinger: Thread? = null
    private var watchdog: Thread? = null
    private val writeLock = Any()
    private var packetId = 1
    private var closed = false

    fun start() {
      // 给上一个同 Client-Id 的连接留出服务端释放时间，避免被立即踢掉
      reader = Thread({
        try { Thread.sleep(250) } catch (_: InterruptedException) { return@Thread }
        runLoop()
      }, "luyao-mqtt-rx").apply { isDaemon = true; start() }
      watchdog = Thread({
        try {
          Thread.sleep(18_000)
          if (alive && !ready) fail("MQTT 18 秒未返回 hello，正在重连")
        } catch (_: InterruptedException) {
        }
      }, "luyao-mqtt-watchdog").apply { isDaemon = true; start() }
    }

    private fun diag(tag: String, detail: String = "") {
      val map = Arguments.createMap()
      map.putString("tag", tag)
      map.putString("detail", detail)
      emit("onMqttDiag", map)
    }

    private fun runLoop() {
      val parts = endpoint.split(":")
      val host = parts[0]
      val port = parts.getOrNull(1)?.toIntOrNull() ?: 8883
      // 官方托管走 8883 + TLS；自建 xiaozhi-mqtt-gateway 默认 1883 明文（按端口自适应）
      val useTls = port == 8883
      try {
        diag("连接 MQTT", "$host:$port" + if (useTls) "（TLS）" else "（明文）")
        val raw = Socket()
        raw.connect(InetSocketAddress(host, port), 15_000)
        raw.tcpNoDelay = true
        val stream: Socket = if (useTls) {
          val ssl = SSLContext.getInstance("TLS").apply { init(null, null, null) }
            .socketFactory.createSocket(raw, host, port, true) as SSLSocket
          ssl.startHandshake()
          diag("TLS 握手完成")
          ssl
        } else {
          diag("TCP 连接完成", "明文 MQTT（自建网关）")
          raw
        }
        socket = stream
        out = stream.getOutputStream()
        lastIncoming = System.currentTimeMillis()

        write(connectPacket())
        startPinger()

        val input = stream.getInputStream()
        while (alive) {
          val header = readByte(input)
          val type = header ushr 4
          val length = readRemainingLength(input)
          val payload = readN(input, length)
          lastIncoming = System.currentTimeMillis()
          when (type) {
            TYPE_CONNACK -> {
              val rc = payload.getOrElse(1) { 1 }.toInt()
              if (rc != 0) {
                fail("MQTT 鉴权失败（CONNACK rc=$rc）")
                return
              }
              diag("CONNACK 成功", "rc=0")
              val p2p = "devices/p2p/${deviceId.lowercase().replace(':', '_')}"
              if (subscribeTopic.isBlank() || subscribeTopic == p2p) subscribe(p2p)
              else {
                subscribe(subscribeTopic)
                subscribe(p2p)
              }
              canPublish = true
              if (wantHello) sendHello()
            }
            TYPE_PUBLISH -> handlePublish(payload, (header shr 1) and 0x03)
            TYPE_PINGRESP -> Unit
            else -> Unit
          }
        }
      } catch (t: Throwable) {
        if (!closed && !closedByUser && alive) {
          val msg = when (t) {
            is javax.net.ssl.SSLException -> "MQTT TLS 握手失败：${t.message.orEmpty()}"
            is java.net.SocketTimeoutException -> "MQTT 连接超时"
            is java.net.UnknownHostException -> "MQTT 域名解析失败：$host"
            is EOFException -> "MQTT 服务端断开连接"
            else -> "${t.javaClass.simpleName}: ${t.message.orEmpty()}"
          }
          fail(msg)
        }
      } finally {
        cleanup()
      }
    }

    private fun startPinger() {
      pinger = Thread({
        var misses = 0
        while (alive) {
          try {
            Thread.sleep(60_000)
            if (!alive) break
            val baseline = lastIncoming
            val sent = write(byteArrayOf(0xC0.toByte(), 0x00))
            if (!sent || System.currentTimeMillis() - lastIncoming > 90_000) {
              var waited = 0
              while (alive && lastIncoming <= baseline && waited < 30_000) {
                Thread.sleep(1000)
                waited += 1000
              }
            }
            misses = if (System.currentTimeMillis() - lastIncoming > 120_000) misses + 1 else 0
            if (misses >= 2) {
              fail("MQTT 心跳超时")
              break
            }
          } catch (_: InterruptedException) {
            break
          } catch (t: Throwable) {
            if (alive) fail("MQTT 心跳失败：${t.javaClass.simpleName}")
            break
          }
        }
      }, "luyao-mqtt-ping").apply { isDaemon = true; start() }
    }

    private fun write(data: ByteArray): Boolean = synchronized(writeLock) {
      try {
        out?.write(data)
        out?.flush()
        true
      } catch (_: Throwable) {
        false
      }
    }

    private fun publish(topic: String, message: String) {
      if (!alive) return
      val t = topic.toByteArray()
      val m = message.toByteArray()
      val body = ByteArray(2 + t.size + m.size)
      body[0] = ((t.size ushr 8) and 0xFF).toByte()
      body[1] = (t.size and 0xFF).toByte()
      System.arraycopy(t, 0, body, 2, t.size)
      System.arraycopy(m, 0, body, 2 + t.size, m.size)
      write(packet(TYPE_PUBLISH shl 4, body))
    }

    private fun subscribe(topic: String) {
      if (topic.isBlank() || topic == "null" || !alive) return
      val t = topic.toByteArray()
      val id = packetId++
      val body = ByteArray(4 + t.size + 1)
      body[0] = ((id ushr 8) and 0xFF).toByte()
      body[1] = (id and 0xFF).toByte()
      body[2] = ((t.size ushr 8) and 0xFF).toByte()
      body[3] = (t.size and 0xFF).toByte()
      System.arraycopy(t, 0, body, 4, t.size)
      body[4 + t.size] = 0
      write(packet(0x82, body))
      diag("已订阅", topic)
    }

    private fun publishHello() {
      val hello = JSONObject()
        .put("type", "hello")
        .put("version", 3)
        .put("transport", "udp")
        .put("features", JSONObject().put("mcp", false).put("aec", true).put("udp_probe", true))
        .put(
          "audio_params",
          JSONObject().put("format", "opus").put("sample_rate", 16000)
            .put("channels", 1).put("frame_duration", 60),
        )
      publish(publishTopic, hello.toString())
      diag("hello 已发", publishTopic)
    }

    /** 按需打开音频通道：发 hello 并等待 server hello，带重发与超时兜底 */
    fun openAudioChannel() {
      if (!alive) return
      wantHello = true
      if (ready || awaitingHello || !canPublish) return
      helloAttempts = 0
      sendHello()
    }

    /**
     * 强制换一轮新会话：服务端在一轮回复结束后可能静默作废旧 session（不再收 listen.start），
     * 因此每轮按下前都重新 hello，拿新的 session_id 与 UDP 密钥/nonce。
     */
    fun reopenAudioChannel() {
      if (!alive) return
      wantHello = true
      ready = false
      awaitingHello = false
      helloAttempts = 0
      lastHelloSig = ""
      runCatching { helloWatch?.interrupt() }
      helloWatch = null
      runCatching { udp?.close() }
      udp = null
      diag("重建语音通道", "新会话 hello")
      if (!canPublish) return
      sendHello()
    }

    private fun sendHello() {
      if (!alive || !canPublish) return
      awaitingHello = true
      helloAttempts += 1
      publishHello()
      val attempt = helloAttempts
      runCatching { helloWatch?.interrupt() }
      helloWatch = Thread({
        var round = 0
        while (alive && awaitingHello) {
          try {
            Thread.sleep(2800)
          } catch (_: InterruptedException) {
            return@Thread
          }
          if (!alive || !awaitingHello || helloAttempts != attempt) return@Thread
          round += 1
          if (round <= 2) {
            diag("hello 重发", "第 $round 次")
            publishHello()
          } else {
            awaitingHello = false
            wantHello = false
            diag("hello 超时", "未收到 server hello")
            val map = Arguments.createMap()
            map.putString("message", "语音通道握手超时，正在重连")
            emit("onMqttError", map)
            return@Thread
          }
        }
      }, "luyao-hello-watch").apply { isDaemon = true; start() }
    }

    private fun handlePublish(payload: ByteArray, qos: Int) {
      if (payload.size < 3) return
      val topicLen = ((payload[0].toInt() and 0xFF) shl 8) or (payload[1].toInt() and 0xFF)
      var offset = 2 + topicLen
      val pidPos = offset
      if (qos > 0) offset += 2
      if (payload.size < offset) return
      if (qos == 1) {
        write(packet(TYPE_PUBACK shl 4, byteArrayOf(payload[pidPos], payload[pidPos + 1])))
      }
      val text = String(payload, offset, payload.size - offset)
      val json = runCatching { JSONObject(text) }.getOrNull() ?: return
      when (json.optString("type")) {
        "hello" -> onServerHello(json)
        "goodbye" -> {
          // 旧会话的 goodbye 可能在我们主动换新会话之后才到，按 session_id 过滤，别把新通道误关
          val byeSession = json.optString("session_id")
          if (byeSession.isNotBlank() && byeSession != sessionId) {
            diag("忽略过期 goodbye", byeSession.take(8))
            return
          }
          // 对齐固件 CloseAudioChannel(false)：只关闭音频通道，不立刻抢着重发 hello
          // （服务端此时仍在清理上一轮会话），等用户下次按下说话再按需打开
          ready = false
          awaitingHello = false
          wantHello = false
          helloAttempts = 0
          lastHelloSig = ""
          runCatching { helloWatch?.interrupt() }
          helloWatch = null
          runCatching { udp?.close() }
          udp = null
          diag("会话通道已关闭", "等待下次按下重开")
          val map = Arguments.createMap()
          map.putString("session_id", sessionId)
          emit("onMqttSessionEnded", map)
        }
        else -> {
          val map = Arguments.createMap()
          map.putString("text", text)
          emit("onMqttMessage", map)
        }
      }
    }

    private fun onServerHello(json: JSONObject) {
      awaitingHello = false
      wantHello = false
      helloAttempts = 0
      sessionId = json.optString("session_id")
      val rate = json.optJSONObject("audio_params")?.optInt("sample_rate")?.takeIf { it > 0 } ?: 24000
      val udpCfg = json.optJSONObject("udp")
      val server = udpCfg?.optString("server").orEmpty()
      val port = udpCfg?.optInt("port") ?: 0
      val key = udpCfg?.optString("key").orEmpty()
      val nonce = udpCfg?.optString("nonce").orEmpty()
      if (server.isNotBlank() && port > 0 && key.length == 32 && nonce.length == 32) {
        val sig = "$sessionId|$server|$port|$key|$nonce"
        if (sig == lastHelloSig && udp != null && ready) {
          val reused = Arguments.createMap()
          reused.putString("session_id", sessionId)
          reused.putInt("sample_rate", rate)
          reused.putBoolean("reused", true)
          emit("onMqttReady", reused)
          return
        }
        lastHelloSig = sig
        runCatching { udp?.close() }
        udp = runCatching {
          UdpAudio(
            server, port, key, nonce, udpSequence, udpTimestamp,
            { opus ->
              val map = Arguments.createMap()
              map.putString("data", Base64.encodeToString(opus, Base64.NO_WRAP))
              emit("onMqttAudio", map)
            },
            { tx, rx, ok -> diag("UDP 帧统计", "tx=$tx rx=$rx pong=$ok") },
          )
        }.getOrNull()
        udp?.start()
        // 两帧静音把下行音频地址绑定到本机（探测包本身不做地址绑定）
        udp?.let { u -> repeat(2) { u.sendAndWait(SILENCE_OPUS, 200) } }
        diag("语音通道已建", "$server:$port")
      } else {
        diag("server hello 缺 UDP 配置")
      }
      ready = true
      diag("收到 server hello", sessionId)
      val map = Arguments.createMap()
      map.putString("session_id", sessionId)
      map.putInt("sample_rate", rate)
      emit("onMqttReady", map)
    }

    fun sendMessage(text: String) {
      if (!alive) return
      val json = runCatching { JSONObject(text) }.getOrNull() ?: return
      if (sessionId.isNotBlank() && !json.has("session_id")) json.put("session_id", sessionId)
      publish(publishTopic, json.toString())
    }

    fun sendAudio(base64: String) {
      if (!alive || !ready) return
      val opus = try {
        Base64.decode(base64, Base64.NO_WRAP)
      } catch (_: Throwable) {
        return
      }
      udp?.send(opus)
    }

    /** 打字输入：先补两帧静音绑定 UDP 下行地址，再按服务端 14 字上限拆句发 detect */
    fun sendText(text: String) {
      if (!alive) return
      repeat(2) { udp?.sendAndWait(SILENCE_OPUS, 150) }
      for (part in splitForDetect(text)) {
        sendMessage(
          JSONObject().put("type", "listen").put("state", "detect").put("text", part).toString(),
        )
      }
    }

    private fun splitForDetect(text: String): List<String> {
      val max = 14
      val pieces = text.split(Regex("[。！？!?；;\n]"))
        .flatMap { it.split(Regex("[，,、]")) }
        .map { it.trim() }
        .filter { it.isNotEmpty() }
      if (pieces.isEmpty()) return listOf(text)
      val out = ArrayList<String>()
      val cur = StringBuilder()
      for (p in pieces) {
        if (p.length > max) {
          if (cur.isNotEmpty()) { out.add(cur.toString()); cur.setLength(0) }
          var i = 0
          while (i < p.length) {
            out.add(p.substring(i, minOf(i + max, p.length)))
            i += max
          }
          continue
        }
        if (cur.length + p.length > max) {
          if (cur.isNotEmpty()) out.add(cur.toString())
          cur.setLength(0)
        }
        cur.append(p)
      }
      if (cur.isNotEmpty()) out.add(cur.toString())
      return out.ifEmpty { listOf(text) }
    }

    private fun fail(message: String) {
      if (closed) return
      closed = true
      cleanup()
      if (active === this) {
        active = null
        if (!closedByUser) {
          val map = Arguments.createMap()
          map.putString("message", message)
          emit("onMqttError", map)
        }
      }
    }

    fun shutdown() {
      if (closed) return
      closed = true
      runCatching { write(byteArrayOf(0xE0.toByte(), 0x00)) }
      cleanup()
      if (active === this) active = null
    }

    private fun cleanup() {
      alive = false
      ready = false
      canPublish = false
      awaitingHello = false
      wantHello = false
      runCatching { helloWatch?.interrupt() }
      helloWatch = null
      runCatching { udp?.close() }
      udp = null
      runCatching { socket?.close() }
      socket = null
      out = null
      runCatching { pinger?.interrupt() }
      runCatching { watchdog?.interrupt() }
    }

    // ------------------------------------------------------------------ MQTT 报文

    private fun connectPacket(): ByteArray {
      val id = clientId.toByteArray()
      val user = username.toByteArray()
      val pass = password.toByteArray()
      val body = ByteArray(10 + 2 + id.size + 2 + user.size + 2 + pass.size)
      var i = 0
      body[i++] = 0x00
      body[i++] = 0x04
      "MQTT".toByteArray().forEach { body[i++] = it }
      body[i++] = 0x04
      body[i++] = 0xC2.toByte()
      body[i++] = 0x00
      body[i++] = 0x78 // keepalive 120s，官方默认 240s
      i = putString(body, i, id)
      i = putString(body, i, user)
      putString(body, i, pass)
      return packet(TYPE_CONNECT shl 4, body)
    }

    private fun putString(dst: ByteArray, offset: Int, bytes: ByteArray): Int {
      var i = offset
      dst[i++] = ((bytes.size ushr 8) and 0xFF).toByte()
      dst[i++] = (bytes.size and 0xFF).toByte()
      System.arraycopy(bytes, 0, dst, i, bytes.size)
      return i + bytes.size
    }

    private fun packet(firstByte: Int, body: ByteArray): ByteArray {
      val header = ArrayList<Byte>(8)
      header.add(firstByte.toByte())
      var len = body.size
      do {
        var digit = len % 128
        len /= 128
        if (len > 0) digit = digit or 0x80
        header.add(digit.toByte())
      } while (len > 0)
      val outArr = ByteArray(header.size + body.size)
      header.forEachIndexed { index, b -> outArr[index] = b }
      System.arraycopy(body, 0, outArr, header.size, body.size)
      return outArr
    }

    private fun readByte(input: InputStream): Int {
      val b = input.read()
      if (b < 0) throw EOFException()
      return b
    }

    private fun readRemainingLength(input: InputStream): Int {
      var multiplier = 1
      var value = 0
      var byte: Int
      do {
        byte = readByte(input)
        value += (byte and 0x7F) * multiplier
        multiplier *= 128
        if (multiplier > 128 * 128 * 128) throw IllegalStateException("MQTT 报文长度非法")
      } while (byte and 0x80 != 0)
      return value
    }

    private fun readN(input: InputStream, n: Int): ByteArray {
      val buf = ByteArray(n)
      var off = 0
      while (off < n) {
        val read = input.read(buf, off, n - off)
        if (read < 0) throw EOFException()
        off += read
      }
      return buf
    }
  }

  private class UdpAudio(
    server: String,
    private val port: Int,
    keyHex: String,
    nonceHex: String,
    private val seqCounter: AtomicInteger,
    private val tsCounter: AtomicInteger,
    private val onFrame: (ByteArray) -> Unit,
    private val onStat: (Int, Int, Boolean) -> Unit,
  ) {
    private val key = hexToBytes(keyHex)
    private val baseNonce = hexToBytes(nonceHex)
    private val target: InetAddress = InetAddress.getByName(server)
    private val socket = DatagramSocket()
    private val cipher = Cipher.getInstance("AES/CTR/NoPadding")
    private val probeHeader = ByteArray(HEADER).also {
      it[0] = TYPE_PROBE.toByte()
      it[3] = HEADER.toByte()
      if (baseNonce.size >= 8) System.arraycopy(baseNonce, 4, it, 4, 4)
    }
    private var probeSeq = 0
    @Volatile private var running = true
    @Volatile private var confirmed = false
    @Volatile private var txFrames = 0
    @Volatile private var rxFrames = 0

    private val sender = ThreadPoolExecutor(
      1, 1, 0L, TimeUnit.MILLISECONDS, ArrayBlockingQueue(64),
      ThreadFactory { r -> Thread(r, "luyao-udp-tx").apply { isDaemon = true } },
      ThreadPoolExecutor.DiscardOldestPolicy(),
    )

    private val receiver = Thread({
      val buf = ByteArray(2048)
      while (running) {
        try {
          val packet = DatagramPacket(buf, buf.size)
          socket.soTimeout = 800
          socket.receive(packet)
          val len = packet.length
          if (len < HEADER) continue
          when (buf[0].toInt()) {
            TYPE_PONG -> { confirmed = true; rxFrames++ }
            TYPE_AUDIO -> {
              rxFrames++
              val data = buf.copyOfRange(packet.offset, packet.offset + len)
              val frame = decode(data)
              if (frame != null && frame.isNotEmpty()) onFrame(frame)
            }
          }
        } catch (_: java.net.SocketTimeoutException) {
        } catch (_: Throwable) {
          if (!running) break
        }
      }
    }, "luyao-udp-rx").apply { isDaemon = true }

    private val prober = Thread({
      var round = 0
      while (running) {
        try {
          if (!confirmed) {
            val plan = intArrayOf(1000, 2000, 2000)
            if (round < plan.size) {
              Thread.sleep(plan[round].toLong())
              round++
              if (!confirmed && running) sendProbe()
            } else {
              Thread.sleep(PROBE_INTERVAL_MS)
              round = 0
              if (!confirmed && running) sendProbe()
            }
          } else {
            Thread.sleep(PROBE_INTERVAL_MS)
            if (running) {
              sendProbe()
              send(keepAliveSilence)
            }
          }
          if (running && (txFrames > 0 || rxFrames > 0)) onStat(txFrames, rxFrames, confirmed)
        } catch (_: InterruptedException) {
          break
        } catch (_: Throwable) {
          break
        }
      }
    }, "luyao-udp-probe").apply { isDaemon = true }

    fun start() {
      receiver.start()
      prober.start()
      sendProbe()
    }

    private fun sendProbe() {
      if (!running) return
      try {
        probeSeq++
        putIntBe(probeHeader, 12, probeSeq)
        val packet = ByteArray(HEADER + TAG)
        System.arraycopy(probeHeader, 0, packet, 0, HEADER)
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        mac.update(probeHeader, 0, HEADER)
        System.arraycopy(mac.doFinal(), 0, packet, HEADER, TAG)
        socket.send(DatagramPacket(packet, packet.size, target, port))
      } catch (_: Throwable) {
      }
    }

    fun send(opus: ByteArray) {
      if (!running || opus.isEmpty()) return
      runCatching { sender.execute { doSend(opus) } }
    }

    fun sendAndWait(opus: ByteArray, timeoutMs: Long = 400) {
      if (!running || opus.isEmpty()) return
      try {
        sender.submit { doSend(opus) }.get(timeoutMs, TimeUnit.MILLISECONDS)
      } catch (_: Throwable) {
      }
    }

    private fun doSend(opus: ByteArray) {
      if (!running) return
      try {
        val nonce = baseNonce.copyOf()
        val len = opus.size
        nonce[0] = TYPE_AUDIO.toByte()
        nonce[2] = ((len ushr 8) and 0xFF).toByte()
        nonce[3] = (len and 0xFF).toByte()
        putIntBe(nonce, 8, tsCounter.addAndGet(960))
        putIntBe(nonce, 12, seqCounter.incrementAndGet())
        synchronized(cipher) {
          cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), IvParameterSpec(nonce))
          val encrypted = cipher.doFinal(opus)
          val datagram = ByteArray(nonce.size + encrypted.size)
          System.arraycopy(nonce, 0, datagram, 0, nonce.size)
          System.arraycopy(encrypted, 0, datagram, nonce.size, encrypted.size)
          socket.send(DatagramPacket(datagram, datagram.size, target, port))
          txFrames++
        }
      } catch (_: Throwable) {
      }
    }

    private fun decode(data: ByteArray): ByteArray? {
      if (data.size < HEADER) return null
      val len = ((data[2].toInt() and 0xFF) shl 8) or (data[3].toInt() and 0xFF)
      if (len <= 0 || data.size < HEADER + len) return null
      return try {
        synchronized(cipher) {
          cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), IvParameterSpec(data, 0, HEADER))
          cipher.doFinal(data, HEADER, len)
        }
      } catch (_: Throwable) {
        null
      }
    }

    fun close() {
      running = false
      runCatching { sender.shutdownNow() }
      runCatching { socket.close() }
    }

    private companion object {
      const val HEADER = 16
      const val TAG = 16
      const val TYPE_AUDIO = 0x01
      const val TYPE_PROBE = 0x02
      const val TYPE_PONG = 0x03
      const val PROBE_INTERVAL_MS = 15_000L
      val keepAliveSilence = byteArrayOf(0xF8.toByte(), 0xFF.toByte(), 0xFE.toByte())
      fun putIntBe(arr: ByteArray, offset: Int, value: Int) {
        arr[offset] = ((value ushr 24) and 0xFF).toByte()
        arr[offset + 1] = ((value ushr 16) and 0xFF).toByte()
        arr[offset + 2] = ((value ushr 8) and 0xFF).toByte()
        arr[offset + 3] = (value and 0xFF).toByte()
      }
      fun hexToBytes(hex: String): ByteArray {
        val clean = hex.trim()
        val out = ByteArray(clean.length / 2)
        for (i in out.indices) {
          out[i] = ((Character.digit(clean[i * 2], 16) shl 4) or Character.digit(clean[i * 2 + 1], 16)).toByte()
        }
        return out
      }
    }
  }

  private companion object {
    const val TYPE_CONNECT = 1
    const val TYPE_CONNACK = 2
    const val TYPE_PUBLISH = 3
    const val TYPE_PUBACK = 4
    const val TYPE_PINGRESP = 13
    val SILENCE_OPUS = byteArrayOf(0xF8.toByte(), 0xFF.toByte(), 0xFE.toByte())
  }
}
