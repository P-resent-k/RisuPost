package dev.risupost.local

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.annotation.RequiresApi
import dev.risupost.local.AppLockSession.Action
import dev.risupost.local.AppLockSession.Attempt
import org.json.JSONObject

/** A native screen above the entire app, including renderer replacements.
 * Authentication belongs to the OS. The page can request a setting change
 * but cannot supply a PIN, a success flag, or a command to unlock. */
internal class DeviceAppLock(
    private val activity: Activity,
    private val content: View,
    private val onChange: (covered: Boolean, status: String) -> Unit,
) {
    companion object {
        private const val PREFS = "device_privacy"
        private const val ENABLED = "app_lock"
        const val CONFIRM_DEVICE = 731
        fun enabled(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(ENABLED, false)
    }

    private val session = AppLockSession(enabled(activity))
    private val korean get() = activity.resources.configuration.locales[0].language == "ko"
    private fun t(ko: String, en: String) = if (korean) ko else en
    private val keyguard get() = activity.getSystemService(KeyguardManager::class.java)
    private val available get() = keyguard?.isDeviceSecure == true
    private var credentialAttempt: Attempt? = null
    private var cancellation: CancellationSignal? = null
    private var error = ""
    private val hint = TextView(activity)
    private val unlock = Button(activity)
    private val pin = Button(activity)
    private val panel = ScrollView(activity)
    private fun dp(n: Int) = (activity.resources.displayMetrics.density * n).toInt()
    val covered get() = session.covered

    val host = FrameLayout(activity).apply {
        setBackgroundColor(Color.rgb(27, 23, 24))
        addView(content, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        addView(panel, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    }

    init {
        panel.isFillViewport = true
        panel.isClickable = true
        panel.isFocusableInTouchMode = true
        panel.contentDescription = t("리스포스트 앱 잠금", "RisuPost app lock")
        val stack = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(24), dp(24), dp(24), dp(24))
        }
        stack.addView(TextView(activity).apply {
            text = "RisuPost"
            textSize = 17f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Color.rgb(247, 141, 164))
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dp(16))
        })
        stack.addView(TextView(activity).apply {
            text = t("앱이 잠겨 있습니다", "App locked")
            textSize = 24f
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            setTypeface(null, Typeface.BOLD)
        })
        stack.addView(hint.apply {
            setTextColor(Color.rgb(213, 202, 205))
            gravity = Gravity.CENTER
            setPadding(0, dp(12), 0, dp(24))
            maxWidth = dp(380)
            textSize = 15f
        })
        stack.addView(unlock.apply {
            isAllCaps = false
            filterTouchesWhenObscured = true
            background = GradientDrawable().apply {
                cornerRadius = dp(14).toFloat()
                setColor(Color.rgb(178, 35, 73))
            }
            setTextColor(Color.WHITE)
            setPadding(dp(28), dp(12), dp(28), dp(12))
            minWidth = dp(200)
            setOnClickListener {
                if (available) start(Action.UNLOCK)
                else runCatching { activity.startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS)) }
            }
        })
        stack.addView(pin.apply {
            text = t("기기 PIN·패턴·비밀번호로 열기", "Use device PIN, pattern or password")
            isAllCaps = false
            filterTouchesWhenObscured = true
            setTextColor(Color.rgb(247, 157, 181))
            setBackgroundColor(Color.TRANSPARENT)
            setOnClickListener { start(Action.UNLOCK, pinOnly = true) }
        })
        panel.addView(stack)
        display()
    }

    /** Commands are delivered on the main thread from the app's local page. */
    fun command(value: String) {
        if (value == "status") { publish(); return }
        if (covered || !session.active) return
        when (value) {
            "enable" -> start(Action.ENABLE)
            "disable" -> start(Action.DISABLE)
            "lock" -> { session.lockNow(); display() }
        }
    }

    fun resume() {
        val prompt = session.resume()
        display()
        if (prompt && available) host.post { if (session.active && session.locked) start(Action.UNLOCK) }
    }
    fun pause() { session.pause(); display() }
    fun stop() { session.background(); display() }
    fun destroy() {
        session.invalidate()
        credentialAttempt = null
        cancellation?.cancel()
        cancellation = null
    }

    fun credentialResult(resultCode: Int) {
        val attempt = credentialAttempt ?: return
        credentialAttempt = null
        finish(attempt, resultCode == Activity.RESULT_OK)
    }

    private fun publish() {
        val data = JSONObject()
            .put("enabled", session.enabled)
            .put("available", available)
            .put("pending", session.attempt != null)
            .put("error", error)
        onChange(covered, data.toString())
    }

    private fun display() {
        val secure = WindowManager.LayoutParams.FLAG_SECURE
        if (session.enabled || session.attempt != null) activity.window.addFlags(secure)
        else activity.window.clearFlags(secure)
        if (covered) {
            if (content.visibility == View.VISIBLE) {
                activity.getSystemService(InputMethodManager::class.java)?.hideSoftInputFromWindow(content.windowToken, 0)
                content.clearFocus()
                content.visibility = View.INVISIBLE
            }
            panel.visibility = View.VISIBLE
            hint.text = when {
                !available -> t("기기 화면 잠금을 설정한 뒤 다시 시도하세요.", "Set a device screen lock, then return here.")
                session.attempt != null -> t("기기에서 인증해 주세요.", "Authenticate on your device.")
                error == "failed" -> t("인증하지 못했습니다. 다시 시도하세요.", "Could not verify. Try again.")
                else -> t("기기 잠금이나 생체 인증으로 대화를 엽니다.", "Use your screen lock or biometrics to see your chats.")
            }
            unlock.text = if (available) t("잠금 해제", "Unlock") else t("보안 설정 열기", "Open security settings")
            unlock.isEnabled = session.attempt == null
            pin.visibility = if (available && session.attempt == null && Build.VERSION.SDK_INT >= 29) View.VISIBLE else View.GONE
        } else {
            panel.visibility = View.GONE
            content.visibility = View.VISIBLE
        }
        publish()
    }

    private fun start(action: Action, pinOnly: Boolean = false) {
        val ticket = session.begin(action) ?: return
        error = ""
        if (!available) { finish(ticket, false); return }
        display()
        val title = when (action) {
            Action.ENABLE -> t("RisuPost 앱 잠금 켜기", "Enable RisuPost app lock")
            Action.DISABLE -> t("RisuPost 앱 잠금 끄기", "Disable RisuPost app lock")
            Action.UNLOCK -> t("RisuPost 잠금 해제", "Unlock RisuPost")
        }
        try {
            if (Build.VERSION.SDK_INT >= 30 || (Build.VERSION.SDK_INT == 29 && !pinOnly)) {
                prompt(ticket, title, pinOnly)
            } else {
                // Android 7–9 and the PIN-only action on Android 10.
                @Suppress("DEPRECATION")
                val intent = keyguard?.createConfirmDeviceCredentialIntent(title, null)
                    ?: return finish(ticket, false)
                credentialAttempt = ticket
                @Suppress("DEPRECATION")
                activity.startActivityForResult(intent, CONFIRM_DEVICE)
            }
        } catch (_: Exception) {
            credentialAttempt = null
            finish(ticket, false)
        }
    }

    @RequiresApi(29)
    private fun prompt(ticket: Attempt, title: String, pinOnly: Boolean) {
        val builder = BiometricPrompt.Builder(activity).setTitle(title)
        if (Build.VERSION.SDK_INT >= 30) {
            val pin = BiometricManager.Authenticators.DEVICE_CREDENTIAL
            builder.setAllowedAuthenticators(if (pinOnly) pin else pin or BiometricManager.Authenticators.BIOMETRIC_STRONG)
        } else {
            @Suppress("DEPRECATION")
            builder.setDeviceCredentialAllowed(true)
        }
        val signal = CancellationSignal()
        cancellation = signal
        builder.build().authenticate(signal, activity.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = finish(ticket, true)
            override fun onAuthenticationError(code: Int, message: CharSequence) = finish(ticket, false)
            // onAuthenticationFailed is a rejected scan. The system dialog
            // is still open and can continue with another finger or PIN.
        })
    }

    private fun finish(ticket: Attempt, verified: Boolean) {
        if (session.attempt !== ticket || activity.isFinishing || activity.isDestroyed) return
        cancellation = null
        val ok = session.finish(ticket, verified && available) { enabled ->
            activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(ENABLED, enabled).commit()
        }
        error = if (ok) "" else "failed"
        display()
    }
}
