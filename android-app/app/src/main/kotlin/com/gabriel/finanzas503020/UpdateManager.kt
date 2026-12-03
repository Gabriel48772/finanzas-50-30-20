package com.gabriel.finanzas503020

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL

data class ReleaseInfo(
  val version: String,
  val notes: String,
  val apkDownloadUrl: String,
)

object UpdateManager {
  private const val CHANNEL_ID = "finanzas_updates"
  private const val NOTIFICATION_ID = 503020
  const val EXTRA_START_UPDATE = "extra_start_update"

  fun isNewerVersion(remote: String, current: String): Boolean {
    val rParts = remote.trim().removePrefix("v").split(".").map { it.toIntOrNull() ?: 0 }
    val cParts = current.trim().removePrefix("v").split(".").map { it.toIntOrNull() ?: 0 }
    val maxLen = maxOf(rParts.size, cParts.size)
    for (i in 0 until maxLen) {
      val r = rParts.getOrElse(i) { 0 }
      val c = cParts.getOrElse(i) { 0 }
      if (r > c) return true
      if (r < c) return false
    }
    return false
  }

  suspend fun fetchLatestRelease(): ReleaseInfo? = withContext(Dispatchers.IO) {
    val apiUrl = "https://api.github.com/repos/${BuildConfig.GITHUB_REPO}/releases/latest"
    val conn = (URL(apiUrl).openConnection() as HttpURLConnection).apply {
      requestMethod = "GET"
      connectTimeout = 10_000
      readTimeout = 10_000
      setRequestProperty("Accept", "application/vnd.github+json")
      setRequestProperty("User-Agent", "Finanzas503020-Android/${BuildConfig.VERSION_NAME}")
    }
    try {
      if (conn.responseCode !in 200..299) return@withContext null
      val bodyText = conn.inputStream.bufferedReader().use { it.readText() }
      val json = JSONObject(bodyText)
      val tag = json.optString("tag_name", "").removePrefix("v")
      if (tag.isBlank() || !isNewerVersion(tag, BuildConfig.VERSION_NAME)) {
        return@withContext null
      }

      val assets = json.optJSONArray("assets")
      var apkUrl = ""
      if (assets != null) {
        for (i in 0 until assets.length()) {
          val asset = assets.getJSONObject(i)
          val name = asset.optString("name", "")
          if (name.endsWith(".apk", ignoreCase = true)) {
            apkUrl = asset.optString("browser_download_url", "")
            break
          }
        }
      }
      if (apkUrl.isBlank()) return@withContext null

      ReleaseInfo(
        version = tag,
        notes = json.optString("body", "Mejoras y correcciones disponibles."),
        apkDownloadUrl = apkUrl,
      )
    } catch (_: Exception) {
      null
    } finally {
      conn.disconnect()
    }
  }

  fun showUpdateNotification(context: Context, release: ReleaseInfo) {
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(
        CHANNEL_ID,
        "Actualizaciones de Finanzas",
        NotificationManager.IMPORTANCE_HIGH
      ).apply {
        description = "Notifica cuando hay una nueva versión disponible en GitHub"
      }
      nm.createNotificationChannel(channel)
    }

    val intent = Intent(context, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      putExtra(EXTRA_START_UPDATE, true)
    }
    val pendingIntent = PendingIntent.getActivity(
      context,
      0,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    val notification = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(R.mipmap.ic_launcher)
      .setContentTitle("Actualización v${release.version} disponible")
      .setContentText("Toca para actualizar Finanzas 50/30/20 sin desinstalar.")
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true)
      .setContentIntent(pendingIntent)
      .build()

    nm.notify(NOTIFICATION_ID, notification)
  }

  suspend fun downloadAndInstallApk(
    context: Context,
    apkUrl: String,
    onProgress: (Int) -> Unit = {},
  ): Result<Unit> = withContext(Dispatchers.IO) {
    try {
      val updatesDir = File(context.cacheDir, "updates").apply { mkdirs() }
      val apkFile = File(updatesDir, "finanzas-update.apk")

      val conn = (URL(apkUrl).openConnection() as HttpURLConnection).apply {
        instanceFollowRedirects = true
        connectTimeout = 15_000
        readTimeout = 30_000
      }

      conn.connect()
      if (conn.responseCode !in 200..299) {
        return@withContext Result.failure(Exception("HTTP ${conn.responseCode} al descargar APK"))
      }

      val totalSize = conn.contentLength.takeIf { it > 0 } ?: -1
      var downloaded = 0L

      conn.inputStream.use { input ->
        FileOutputStream(apkFile).use { output ->
          val buffer = ByteArray(8192)
          var read: Int
          while (input.read(buffer).also { read = it } != -1) {
            output.write(buffer, 0, read)
            downloaded += read
            if (totalSize > 0) {
              onProgress(((downloaded * 100) / totalSize).toInt().coerceIn(0, 100))
            }
          }
        }
      }
      conn.disconnect()

      withContext(Dispatchers.Main) {
        if (!context.packageManager.canRequestPackageInstalls()) {
          val permIntent = Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:${context.packageName}")
          ).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
          context.startActivity(permIntent)
          return@withContext Result.failure(
            Exception("Habilita 'Instalar apps desconocidas' para completar la actualización sin desinstalar.")
          )
        }

        val apkUri = FileProvider.getUriForFile(
          context,
          "${context.packageName}.fileprovider",
          apkFile
        )
        val installIntent = Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(apkUri, "application/vnd.android.package-archive")
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        context.startActivity(installIntent)
        Result.success(Unit)
      }
    } catch (e: Exception) {
      Result.failure(e)
    }
  }
}
