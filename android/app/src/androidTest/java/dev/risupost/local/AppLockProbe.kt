package dev.risupost.local

import android.app.Activity
import android.app.Instrumentation
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.WebView
import android.widget.Button
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Interactive test for a disposable emulator with a screen lock. Run once
 * normally, then again with -e phase cold. Follow RisuPostLockProbe in logcat.
 * The test never sets, reads or supplies a credential.
 */
class AppLockProbe : Instrumentation() {
    private lateinit var activity: Activity
    private lateinit var page: WebView
    private var cold = false
    private val secure get() = activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0
    private val enabled get() = DeviceAppLock.enabled(activity)
    private val local get() = page.url?.startsWith("http://127.0.0.1:") == true

    override fun onCreate(arguments: Bundle?) {
        super.onCreate(arguments)
        cold = arguments?.getString("phase") == "cold"
        start()
    }

    private fun views(root: View): Sequence<View> = sequence {
        yield(root)
        if (root is ViewGroup) for (i in 0 until root.childCount) yieldAll(views(root.getChildAt(i)))
    }

    private fun unlockButtons() = views(activity.window.decorView)
        .filterIsInstance<Button>().filter { it.isShown && it.isEnabled }

    private fun js(source: String) {
        val done = CountDownLatch(1)
        var ok = false
        runOnMainSync {
            page.evaluateJavascript("(() => { $source; return true })()") {
                ok = it == "true"
                done.countDown()
            }
        }
        check(done.await(30, TimeUnit.SECONDS) && ok) { "WebView bridge not ready" }
    }

    private fun await(label: String, test: () -> Boolean) {
        Log.i("RisuPostLockProbe", label)
        val deadline = SystemClock.uptimeMillis() + 240_000L
        do {
            var ready = false
            runOnMainSync { ready = test() }
            if (ready) return
            Thread.sleep(300)
        } while (SystemClock.uptimeMillis() < deadline)
        error("Timed out at $label")
    }

    private fun revealed() = enabled && secure && local && page.isShown && activity.hasWindowFocus()

    override fun onStart() {
        val info = Bundle()
        try {
            check(Build.VERSION.SDK_INT >= 30 && (Build.MODEL.contains("sdk", ignoreCase = true) ||
                Build.FINGERPRINT.contains("generic"))) { "Requires a disposable API 30+ emulator" }
            val ctx = targetContext
            check(ctx.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true) { "Set the emulator PIN first" }
            val launch = Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            activity = startActivitySync(launch)
            runOnMainSync { page = views(activity.window.decorView).filterIsInstance<WebView>().first() }
            check(enabled == cold) { "Start with app lock off, then run with -e phase cold" }
            if (cold) {
                runOnMainSync { check(secure && !local && !page.isShown) }
                await("Authenticate on cold start") { revealed() }
                js("RisuPostApp.appLock('disable')")
                await("Authenticate to disable") { !enabled && !secure && page.isShown }
                info.putString("result", "PASS cold start, gated load and authenticated disable")
            } else {
                await("Waiting for local page") { local && page.isShown && activity.hasWindowFocus() && page.progress == 100 }
                js("RisuPostApp.appLock('enable')")
                await("Authenticate to enable") { revealed() }
                js("RisuPostApp.appLock('lock')")
                await("Manual lock") { secure && !page.isShown && unlockButtons().any() }
                js("RisuPostApp.appLock('unlock'); RisuPostApp.appLock('disable')")
                runOnMainSync {
                    check(!page.isShown && enabled && secure)
                    unlockButtons().first().performClick()
                }
                await("Cancel authentication") { !page.isShown && secure && enabled && unlockButtons().any() && activity.hasWindowFocus() }
                runOnMainSync { unlockButtons().last().performClick() }
                await("Authenticate to retry") { revealed() }
                val stopped = CountDownLatch(1)
                val listener = object : android.app.Application.ActivityLifecycleCallbacks by EmptyLifecycleCallbacks {
                    override fun onActivityStopped(a: Activity) { if (a === activity) stopped.countDown() }
                }
                activity.application.registerActivityLifecycleCallbacks(listener)
                runOnMainSync { check(activity.moveTaskToBack(true)) }
                check(stopped.await(30, TimeUnit.SECONDS)) { "Activity did not stop" }
                activity.application.unregisterActivityLifecycleCallbacks(listener)
                js("RisuPostApp.notify('Private character', 'Private reply')")
                await("Redacted background notification") {
                    val extras = ctx.getSystemService(NotificationManager::class.java)?.activeNotifications
                        ?.find { it.id == 2 }?.notification?.extras
                    extras?.getString(Notification.EXTRA_TITLE) == "RisuPost" &&
                        extras.getString(Notification.EXTRA_TEXT)?.contains("Private") == false
                }
                ctx.startActivity(launch)
                await("Returning from background") { activity.window.decorView.isShown && !page.isShown && secure }
                await("Authenticate on return") { revealed() }
                info.putString("result", "PASS enable, lock, cancel, retry, redaction and background return")
            }
            finish(Activity.RESULT_OK, info)
        } catch (e: Throwable) {
            info.putString("result", "FAIL")
            info.putString("trace", Log.getStackTraceString(e))
            finish(Activity.RESULT_CANCELED, info)
        }
    }

    private object EmptyLifecycleCallbacks : android.app.Application.ActivityLifecycleCallbacks {
        override fun onActivityCreated(a: Activity, state: Bundle?) {}
        override fun onActivityStarted(a: Activity) {}
        override fun onActivityResumed(a: Activity) {}
        override fun onActivityPaused(a: Activity) {}
        override fun onActivityStopped(a: Activity) {}
        override fun onActivitySaveInstanceState(a: Activity, state: Bundle) {}
        override fun onActivityDestroyed(a: Activity) {}
    }
}
