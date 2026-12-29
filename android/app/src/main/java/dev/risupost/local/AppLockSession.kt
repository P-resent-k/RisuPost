package dev.risupost.local

/** In-memory authorization for one activity. The only persisted value is
 * the opt-in flag. No intent, saved state, or web command can unlock it. */
internal class AppLockSession(initiallyEnabled: Boolean) {
    enum class Action { ENABLE, DISABLE, UNLOCK }
    class Attempt(val action: Action)

    var enabled = initiallyEnabled
        private set
    var locked = initiallyEnabled
        private set
    var active = false
        private set
    var attempt: Attempt? = null
        private set
    private var promptOnReturn = initiallyEnabled

    // The native shield is also up before a task switch snapshot is taken,
    // and while the device is authenticating a settings change.
    val covered get() = locked || (enabled && !active) || attempt != null

    fun resume(): Boolean {
        active = true
        val prompt = locked && attempt == null && promptOnReturn
        promptOnReturn = false
        return prompt
    }

    fun pause() { active = false }

    fun background() {
        active = false
        locked = enabled
        promptOnReturn = locked && attempt == null
    }

    fun lockNow() {
        if (enabled && active && attempt == null) {
            locked = true
            promptOnReturn = false
        }
    }

    fun begin(action: Action): Attempt? {
        if (!active || attempt != null) return null
        when (action) {
            Action.ENABLE -> if (enabled || locked) return null
            Action.DISABLE -> if (!enabled || locked) return null
            Action.UNLOCK -> if (!locked || !enabled) return null
        }
        return Attempt(action).also { attempt = it }
    }

    /** Only the callback of the current system prompt may finish an attempt.
     * A credential activity may return RESULT_OK just before onResume. */
    fun finish(ticket: Attempt, verified: Boolean, persist: (Boolean) -> Boolean): Boolean {
        if (ticket !== attempt) return false
        attempt = null
        promptOnReturn = false
        if (!verified) return false
        if (ticket.action != Action.UNLOCK) {
            val target = ticket.action == Action.ENABLE
            if (!persist(target)) return false
            enabled = target
        }
        locked = false
        return true
    }

    fun invalidate() {
        attempt = null
        background()
    }
}
