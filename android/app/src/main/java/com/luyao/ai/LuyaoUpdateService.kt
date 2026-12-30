package com.luyao.ai

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import java.util.Locale

/**
 * 更新下载前台服务：让 APK 下载在切后台 / 退出界面后继续进行，
 * 并把进度、完成状态显示在通知栏（点击完成通知直接拉起安装）。
 */
class LuyaoUpdateService : Service() {

  companion object {
    private const val TAG = "LuyaoUpdateService"
    const val CHANNEL_ID = "luyao_update"
    const val NOTIF_ID = 4301
    const val DONE_NOTIF_ID = 4302
    const val ACTION_START = "com.luyao.ai.update.START"
    const val ACTION_INSTALL = "com.luyao.ai.update.INSTALL"
  }

  @Volatile
  private var ticker: Thread? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    UpdateRuntime.attach(applicationContext)
    UpdateRuntime.restore(applicationContext)
    createChannel()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      "com.luyao.ai.update.CANCEL" -> {
        UpdateRuntime.cancel()
        stopForegroundCompat(true)
        stopSelf()
        return START_NOT_STICKY
      }
      else -> {
        startForegroundCompat(buildProgressNotification(0, "正在准备下载…"))
        startTicker()
      }
    }
    return START_STICKY
  }

  override fun onDestroy() {
    ticker?.interrupt()
    ticker = null
    super.onDestroy()
  }

  private fun createChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = getSystemService(NotificationManager::class.java) ?: return
    if (nm.getNotificationChannel(CHANNEL_ID) != null) return
    val channel = NotificationChannel(CHANNEL_ID, "应用更新", NotificationManager.IMPORTANCE_LOW).apply {
      description = "应用内更新下载进度与完成提醒"
      setShowBadge(false)
    }
    nm.createNotificationChannel(channel)
  }

  private fun startForegroundCompat(notification: Notification) {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      } else {
        startForeground(NOTIF_ID, notification)
      }
    } catch (e: Exception) {
      Log.w(TAG, "startForeground failed", e)
    }
  }

  private fun stopForegroundCompat(removeNotification: Boolean) {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        stopForeground(if (removeNotification) STOP_FOREGROUND_REMOVE else STOP_FOREGROUND_DETACH)
      } else {
        @Suppress("DEPRECATION")
        stopForeground(removeNotification)
      }
    } catch (e: Exception) {
      Log.w(TAG, "stopForeground failed", e)
    }
  }

  private fun smallIcon(): Int = R.mipmap.ic_launcher

  private fun contentIntent(): PendingIntent {
    val launch = packageManager.getLaunchIntentForPackage(packageName)?.apply {
      addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK)
    } ?: Intent().setClassName(packageName, "$packageName.MainActivity")
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or
      (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
    return PendingIntent.getActivity(this, 0, launch, flags)
  }

  private fun buildProgressNotification(percent: Int, text: String): Notification {
    val builder = NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(smallIcon())
      .setContentTitle("正在下载 AI·LuYao 更新")
      .setContentText(text)
      .setOnlyAlertOnce(true)
      .setOngoing(true)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setProgress(100, percent.coerceIn(0, 100), percent <= 0)
      .setContentIntent(contentIntent())
    return builder.build()
  }

  private fun buildDoneNotification(version: String): Notification {
    val installIntent = Intent(this, UpdateInstallReceiver::class.java).setAction(ACTION_INSTALL)
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or
      (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
    val installPending = PendingIntent.getBroadcast(this, 2, installIntent, flags)
    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(smallIcon())
      .setContentTitle("AI·LuYao 更新下载完成")
      .setContentText(if (version.isNotBlank()) "v$version 已下载，点击立即安装" else "安装包已下载，点击立即安装")
      .setAutoCancel(true)
      .setOnlyAlertOnce(false)
      .setPriority(NotificationCompat.PRIORITY_DEFAULT)
      .setContentIntent(installPending)
      .addAction(0, "立即安装", installPending)
      .build()
  }

  private fun buildErrorNotification(message: String): Notification {
    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(smallIcon())
      .setContentTitle("AI·LuYao 更新下载失败")
      .setContentText(message.ifBlank { "请稍后重试" })
      .setAutoCancel(true)
      .setPriority(NotificationCompat.PRIORITY_DEFAULT)
      .setContentIntent(contentIntent())
      .build()
  }

  private fun startTicker() {
    if (ticker?.isAlive == true) return
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    ticker = Thread({
      var lastUpdateAt = 0L
      try {
        while (!Thread.currentThread().isInterrupted) {
          val status = UpdateRuntime.status
          when (status) {
            UpdateRuntime.STATUS_RUNNING -> {
              val now = System.currentTimeMillis()
              if (now - lastUpdateAt >= 400) {
                lastUpdateAt = now
                val pct = UpdateRuntime.percent.coerceIn(0, 100)
                val speed = UpdateRuntime.speedBps
                val speedText = if (speed > 0) formatSpeed(speed) else ""
                val detail = buildString {
                  append("$pct%")
                  if (speedText.isNotEmpty()) append(" · ").append(speedText)
                  if (UpdateRuntime.label.isNotBlank()) append(" · ").append(UpdateRuntime.label)
                  if (UpdateRuntime.line > 1) append(" · ${UpdateRuntime.line} 路并行")
                  append(" · 后台进行中")
                }
                runCatching {
                  nm.notify(NOTIF_ID, buildProgressNotification(pct, detail))
                }
              }
              Thread.sleep(400)
            }
            UpdateRuntime.STATUS_DONE -> {
              stopForegroundCompat(true)
              runCatching {
                nm.notify(DONE_NOTIF_ID, buildDoneNotification(UpdateRuntime.version))
              }
              break
            }
            UpdateRuntime.STATUS_ERROR -> {
              stopForegroundCompat(true)
              runCatching {
                nm.notify(DONE_NOTIF_ID, buildErrorNotification(UpdateRuntime.error))
              }
              break
            }
            else -> {
              // idle / 取消
              stopForegroundCompat(true)
              break
            }
          }
        }
      } catch (_: InterruptedException) {
        // 服务被停止
      } finally {
        stopSelf()
      }
    }, "luyao-update-ticker").also { it.start() }
  }

  private fun formatSpeed(bytesPerSec: Long): String = when {
    bytesPerSec >= 1024 * 1024 -> String.format(Locale.US, "%.1f MB/s", bytesPerSec / (1024.0 * 1024.0))
    bytesPerSec >= 1024 -> String.format(Locale.US, "%.0f KB/s", bytesPerSec / 1024.0)
    else -> "$bytesPerSec B/s"
  }
}
