package dev.risupost.local

import dev.risupost.local.AppLockSession.Action
import org.junit.Assert.*
import org.junit.Test

class AppLockSessionTest {
    @Test fun disabledByDefaultAndChangingEitherWayRequiresSystemConfirmation() {
        val s = AppLockSession(false)
        assertFalse(s.covered)
        assertNull(s.begin(Action.ENABLE))
        assertFalse(s.resume())
        assertNull(s.begin(Action.UNLOCK))
        val denied = s.begin(Action.ENABLE)!!
        assertTrue(s.covered)
        assertNull(s.begin(Action.ENABLE))
        assertFalse(s.finish(denied, false) { error("cannot persist a failed verification") })
        assertFalse(s.covered)
        val allowed = s.begin(Action.ENABLE)!!
        assertTrue(s.finish(allowed, true) { it })
        assertTrue(s.enabled)
        val remove = s.begin(Action.DISABLE)!!
        assertFalse(s.finish(remove, false) { error("cannot turn off on cancellation") })
        assertTrue(s.enabled)
        assertTrue(s.finish(s.begin(Action.DISABLE)!!, true) { !it })
        s.pause()
        assertFalse(s.covered)
    }

    @Test fun lockedAtColdStartAndAfterLeavingEvenIfThePageIsStillRunning() {
        val s = AppLockSession(true)
        assertTrue(s.covered)
        assertTrue(s.resume())
        assertTrue(s.covered)
        assertNull(s.begin(Action.DISABLE))
        val first = s.begin(Action.UNLOCK)!!
        assertFalse(s.finish(first, false) { false })
        assertTrue(s.covered)
        assertFalse(s.resume()) // no prompt loop after cancelling
        val retry = s.begin(Action.UNLOCK)!!
        assertFalse(s.finish(first, true) { true })
        assertTrue(s.covered)
        assertTrue(s.finish(retry, true) { error("do not persist unlocked state") })
        assertFalse(s.covered)
        s.pause()
        assertTrue(s.covered)
        s.background()
        assertTrue(s.resume())
        assertTrue(s.locked)
    }

    @Test fun credentialActivityCanReturnBeforeResumeAndNeverExposesContentInBackground() {
        val s = AppLockSession(true)
        s.resume()
        val ticket = s.begin(Action.UNLOCK)!!
        s.pause()
        s.background()
        assertTrue(s.finish(ticket, true) { true })
        assertTrue(s.covered)
        assertFalse(s.resume())
        assertFalse(s.covered)
        s.lockNow()
        assertTrue(s.covered)
        val old = s.begin(Action.UNLOCK)!!
        s.invalidate()
        assertFalse(s.finish(old, true) { true })
        assertTrue(s.covered)
    }

    @Test fun failedStorageOrDismissedSettingsChallengeCannotTurnOffProtection() {
        val s = AppLockSession(true)
        s.resume()
        s.finish(s.begin(Action.UNLOCK)!!, true) { true }
        val ticket = s.begin(Action.DISABLE)!!
        s.pause()
        s.background()
        assertFalse(s.resume())
        assertFalse(s.finish(ticket, true) { false })
        assertTrue(s.enabled)
        assertTrue(s.covered)
        assertNull(s.begin(Action.DISABLE))
    }
}
