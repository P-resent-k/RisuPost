<script lang="ts">
    import { onMount } from 'svelte'
    import { FingerprintIcon, LockKeyholeIcon } from '@lucide/svelte'
    import ShButton from 'src/lib/UI/GUI/ShButton.svelte'
    import { requestAppLock, type AppLockAction, type AppLockStatus } from 'src/ts/native/shell'

    let { kind, ko }: { kind: 'android'|'ios', ko:boolean } = $props()
    const t = (a:string,b:string) => ko ? a : b
    let status = $state<AppLockStatus>()
    let waiting = $state(false)
    let unsupported = $state(false)
    let timeout: ReturnType<typeof setTimeout>

    function send(action:AppLockAction) {
        clearTimeout(timeout)
        waiting = true
        unsupported = false
        if (!requestAppLock(action)) {
            waiting = false
            unsupported = true
        } else if (waiting) {
            timeout = setTimeout(() => {
                waiting = false
                unsupported = !status
            }, 4500)
        }
    }

    onMount(() => {
        function result(e:Event) {
            const state = (e as CustomEvent<AppLockStatus>).detail
            if (typeof state?.enabled !== 'boolean' || typeof state.available !== 'boolean' || typeof state.pending !== 'boolean') return
            clearTimeout(timeout)
            status = state
            waiting = unsupported = false
        }
        window.addEventListener('risupost-app-lock', result)
        send('status')
        return () => {
            clearTimeout(timeout)
            window.removeEventListener('risupost-app-lock', result)
        }
    })
</script>

<section class="app-lock flex flex-col gap-3" aria-labelledby="device-lock-title">
    <div class="flex items-center gap-2">
        <LockKeyholeIcon size={18}/>
        <h3 id="device-lock-title" class="font-semibold">{t('앱 화면 잠금','App lock')}</h3>
        {#if status}
            <span class="state" class:enabled={status.enabled}>{status.enabled ? t('사용 중','On') : t('꺼짐','Off')}</span>
        {/if}
    </div>
    <p class="text-sm text-textcolor2">{kind === 'android'
        ? t('앱을 열거나 다른 앱에서 돌아올 때 기기 PIN, 패턴, 비밀번호 또는 지원되는 생체 인증을 요청합니다.', 'Use the device PIN, pattern, password or supported biometrics when opening or returning to the app.')
        : t('앱을 열거나 다른 앱에서 돌아올 때 Face ID, Touch ID 또는 기기 암호를 요청합니다.', 'Use Face ID, Touch ID or the device passcode when opening or returning to the app.')}</p>
    <div class="box flex flex-col gap-3">
        <p class="row-info"><FingerprintIcon size={20}/>
            {t('이 기기에만 적용됩니다. 잠금을 켜거나 끌 때도 기기 인증이 필요합니다.', 'Applies only to this device. Changes also require device authentication.')}
        </p>
        <p class="text-sm text-textcolor2">
            {kind === 'android'
                ? t('잠금을 켜면 화면 캡처를 차단하고 최근 앱과 답변 알림에 대화 내용을 숨깁니다.', 'When enabled, screenshots are blocked and conversations are hidden in Recents and reply notifications.')
                : t('잠금을 켜면 앱 전환 화면과 답변 알림에 대화 내용을 숨깁니다.', 'When enabled, conversations are hidden in the app switcher and reply notifications.')}
        </p>
        <div role="status" class="text-sm text-textcolor2">
            {#if unsupported}
                {t('앱을 최신 버전으로 업데이트한 뒤 다시 확인하세요.', 'Update the app and try again.')}
            {:else if waiting || status?.pending}
                {status?.pending ? t('기기에서 인증해 주세요.', 'Authenticate on your device.') : t('잠금 상태 확인 중…','Checking app lock…')}
            {:else if status && !status.available}
                {t('기기의 보안 설정에서 먼저 화면 잠금을 등록하세요.', 'Set a screen lock in the device security settings first.')}
            {:else if status?.error}
                {t('인증이 완료되지 않아 잠금 설정을 그대로 두었습니다.', 'Authentication was not completed. The setting is unchanged.')}
            {/if}
        </div>
        <div class="flex gap-2 flex-wrap">
            {#if unsupported || (status && !status.available)}
                <ShButton variant="outline" disabled={waiting} onclick={() => send('status')}>{t('다시 확인','Check again')}</ShButton>
            {:else if status?.enabled}
                <ShButton disabled={waiting || status.pending} onclick={() => send('lock')}>{t('지금 잠그기','Lock now')}</ShButton>
                <ShButton variant="outline" disabled={waiting || status.pending} onclick={() => send('disable')}>{t('잠금 끄기','Turn off app lock')}</ShButton>
            {:else}
                <ShButton disabled={waiting || !status || status.pending} onclick={() => send('enable')}>{t('잠금 켜기','Turn on app lock')}</ShButton>
            {/if}
        </div>
    </div>
</section>

<style>
    .app-lock { word-break:keep-all; overflow-wrap:anywhere }
    .state { margin-left:auto; font-size:12px; color:var(--risu-theme-textcolor2) }
    .enabled { color:color-mix(in srgb,var(--risu-theme-primary) 65%,var(--risu-theme-textcolor)); font-weight:600 }
    .box { padding:16px; background:var(--risu-theme-darkbg); border:1px solid var(--risu-theme-darkborderc); border-radius:12px }
    .row-info { display:flex; align-items:center; gap:9px; font-size:14px }
    .row-info :global(svg) { flex:none }
    [role=status]:empty { display:none }
</style>
