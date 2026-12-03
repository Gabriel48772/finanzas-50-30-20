package com.gabriel.finanzas503020

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class MainActivity : ComponentActivity() {
  private lateinit var webView: WebView
  private var pendingRelease: ReleaseInfo? = null

  private val notificationPermissionLauncher = registerForActivityResult(
    ActivityResultContracts.RequestPermission()
  ) { /* permiso manejado */ }

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    requestNotificationPermissionIfNeeded()
    scheduleBackgroundUpdateChecks()

    webView = WebView(this).apply {
      settings.javaScriptEnabled = true
      settings.domStorageEnabled = true
      settings.databaseEnabled = true
      settings.allowFileAccess = true
      settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
      webViewClient = object : WebViewClient() {
        override fun onPageFinished(view: WebView?, url: String?) {
          super.onPageFinished(view, url)
          checkGitHubUpdates(notifyUser = false)
        }
      }
      webChromeClient = WebChromeClient()
      addJavascriptInterface(AndroidUpdaterBridge(), "AndroidUpdater")
    }

    setContentView(webView)
    webView.loadUrl("file:///android_asset/www/index.html")

    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        if (webView.canGoBack()) webView.goBack() else finish()
      }
    })

    if (intent?.getBooleanExtra(UpdateManager.EXTRA_START_UPDATE, false) == true) {
      triggerImmediateUpdateFromNotification()
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    if (intent.getBooleanExtra(UpdateManager.EXTRA_START_UPDATE, false)) {
      triggerImmediateUpdateFromNotification()
    }
  }

  private fun requestNotificationPermissionIfNeeded() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val granted = ContextCompat.checkSelfPermission(
        this,
        Manifest.permission.POST_NOTIFICATIONS
      ) == PackageManager.PERMISSION_GRANTED
      if (!granted) {
        notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
      }
    }
  }

  private fun scheduleBackgroundUpdateChecks() {
    val constraints = Constraints.Builder()
      .setRequiredNetworkType(NetworkType.CONNECTED)
      .build()
    val work = PeriodicWorkRequestBuilder<UpdateCheckWorker>(6, TimeUnit.HOURS)
      .setConstraints(constraints)
      .build()
    WorkManager.getInstance(applicationContext).enqueueUniquePeriodicWork(
      "finanzas_github_update_check",
      ExistingPeriodicWorkPolicy.KEEP,
      work
    )
  }

  private fun checkGitHubUpdates(notifyUser: Boolean) {
    lifecycleScope.launch {
      val release = UpdateManager.fetchLatestRelease()
      if (release != null) {
        pendingRelease = release
        UpdateManager.showUpdateNotification(this@MainActivity, release)
        val vEsc = JSONObject.quote(release.version)
        val nEsc = JSONObject.quote(release.notes.take(180))
        webView.evaluateJavascript("window.onAndroidUpdateAvailable($vEsc, $nEsc);", null)
      } else if (notifyUser) {
        Toast.makeText(
          this@MainActivity,
          "Ya tienes la última versión (v${BuildConfig.VERSION_NAME})",
          Toast.LENGTH_SHORT
        ).show()
      }
    }
  }

  private fun triggerImmediateUpdateFromNotification() {
    lifecycleScope.launch {
      val release = pendingRelease ?: UpdateManager.fetchLatestRelease()
      if (release != null) {
        pendingRelease = release
        installPendingRelease(release)
      }
    }
  }

  private fun installPendingRelease(release: ReleaseInfo) {
    lifecycleScope.launch {
      Toast.makeText(
        this@MainActivity,
        "Descargando actualización v${release.version}...",
        Toast.LENGTH_SHORT
      ).show()
      val result = UpdateManager.downloadAndInstallApk(this@MainActivity, release.apkDownloadUrl)
      result.onFailure { err ->
        Toast.makeText(this@MainActivity, err.message ?: "Error al actualizar", Toast.LENGTH_LONG).show()
      }
    }
  }

  inner class AndroidUpdaterBridge {
    @JavascriptInterface
    fun getAppVersion(): String = BuildConfig.VERSION_NAME

    @JavascriptInterface
    fun checkForUpdates() {
      runOnUiThread { checkGitHubUpdates(notifyUser = true) }
    }

    @JavascriptInterface
    fun startUpdate() {
      runOnUiThread {
        val rel = pendingRelease
        if (rel != null) {
          installPendingRelease(rel)
        } else {
          triggerImmediateUpdateFromNotification()
        }
      }
    }
  }
}
