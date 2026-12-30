package com.luyao.ai

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import android.widget.Toast
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.FileProvider
import java.io.File

/** 后台下载完成通知的点击处理：直接拉起系统安装；缺少安装权限时跳到授权页并提示。 */
class UpdateInstallReceiver : BroadcastReceiver() {

  override fun onReceive(context: Context, intent: Intent?) {
    installFromNotification(context)
  }

  companion object {
    private const val TAG = "UpdateInstallReceiver"

    fun installFromNotification(context: Context) {
      val appCtx = context.applicationContext
      UpdateRuntime.attach(appCtx)
      UpdateRuntime.restore(appCtx)
      val path = UpdateRuntime.filePath
      val file = File(path)
      if (path.isBlank() || !file.isFile || !file.name.endsWith(".apk", ignoreCase = true)) {
        openApp(appCtx)
        return
      }
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
          !appCtx.packageManager.canRequestPackageInstalls()
        ) {
          Toast.makeText(appCtx, "请先允许「安装未知应用」，再回到通知栏点击安装", Toast.LENGTH_LONG).show()
          val settings = Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:${appCtx.packageName}"),
          ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          appCtx.startActivity(settings)
          return
        }
        val uri: Uri = FileProvider.getUriForFile(appCtx, "${appCtx.packageName}.fileprovider", file)
        val install = Intent(Intent.ACTION_INSTALL_PACKAGE).apply {
          setDataAndType(uri, "application/vnd.android.package-archive")
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        appCtx.startActivity(install)
        NotificationManagerCompat.from(appCtx).cancel(LuyaoUpdateService.DONE_NOTIF_ID)
      } catch (e: Exception) {
        Log.w(TAG, "install from notification failed", e)
        openApp(appCtx)
      }
    }

    private fun openApp(appCtx: Context) {
      try {
        val launch = appCtx.packageManager.getLaunchIntentForPackage(appCtx.packageName)
          ?: Intent().setClassName(appCtx.packageName, "${appCtx.packageName}.MainActivity")
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        appCtx.startActivity(launch)
      } catch (e: Exception) {
        Log.w(TAG, "open app failed", e)
      }
    }
  }
}
