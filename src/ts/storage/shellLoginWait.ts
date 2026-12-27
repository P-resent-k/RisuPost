import { writable } from 'svelte/store'

// This message is visible before we can read the user's language from storage.
export const shellLoginWait = writable('')

export async function waitForShellLogin(headers: Headers, alreadyRetried: boolean) {
    const korean = typeof navigator !== 'undefined' && navigator.language?.startsWith('ko')
    const raw = headers.get('retry-after') ?? headers.get('ratelimit-reset') ?? '30'
    // Both local login endpoints use the same 30 second window. Never retry
    // early, spin on another 429, or treat it as an invitation to set a password.
    if (alreadyRetried || !/^\d+$/.test(raw) || Number(raw) > 30) {
        throw new Error(korean
            ? '로그인 요청이 많습니다. 잠시 후 앱을 다시 열어 주세요.'
            : 'Too many sign-in requests. Please reopen the app in a moment.')
    }
    const wait = Math.max(1, Number(raw)) * 1000
    const until = Date.now() + wait
    const update = () => {
        const left = Math.max(1, Math.ceil((until - Date.now()) / 1000))
        shellLoginWait.set(korean
            ? `로그인 요청이 많아 ${left}초 후 자동으로 다시 시도합니다.`
            : `Too many sign-in requests. Retrying automatically in ${left}s.`)
    }
    update()
    const interval = setInterval(update, 1000)
    try {
        await new Promise<void>(resolve => setTimeout(resolve, wait))
    } finally {
        clearInterval(interval)
        shellLoginWait.set('')
    }
}
