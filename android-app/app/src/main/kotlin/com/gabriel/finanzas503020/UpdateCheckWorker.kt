package com.gabriel.finanzas503020

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters

class UpdateCheckWorker(
  appContext: Context,
  params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

  override suspend fun doWork(): Result {
    val release = UpdateManager.fetchLatestRelease()
    if (release != null) {
      UpdateManager.showUpdateNotification(applicationContext, release)
    }
    return Result.success()
  }
}
