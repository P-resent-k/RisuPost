<script lang="ts">
    import {
        authorize,
        usage,
        permission,
        newDay,
        combinedCap,
        type Permission,
        type Worker
    } from 'src/ts/story/automation'
    import { roomKey } from 'src/ts/story/library.svelte'
    import { submodel } from 'src/ts/story/assist'
    import type { Desk } from 'src/ts/story/desk'
    import { ZapIcon } from '@lucide/svelte'
    let {
        desk,
        rules,
        worker,
        before = async () => true,
        stop = () => {},
        locked = false
    }: {
        desk: Desk
        rules: string
        worker: Worker
        before?: () => Promise<boolean>
        stop?: () => void
        locked?: boolean
    } = $props()
    const ko = $derived(desk.ko)
    const t = (a: string, b: string) => (ko ? a : b)
    const wiki = $derived(worker === 'wiki')
    const room = $derived(roomKey(desk.char.chaId, desk.chat.id))
    const model = $derived(submodel(desk.chat))
    let counts = $state(newDay())
    let mode = $state<Permission['mode']>('suggest')
    let permit = $state<Permission>()
    let show = $state(false)
    let failed = $state(false)
    let cap = $state<number>()
    let limits = $state({ wiki: 3, repair: 10 })
    let total = $state(10)
    let chosenTotal = $state(10)
    let busy = $state(false)
    const maximum = $derived(wiki ? 3 : 10)
    const valid = $derived(permit?.model === model.key && permit?.rules === rules)
    $effect(() => {
        const key = room
        const refresh = () => {
            permit = permission(key, worker)
            total = combinedCap(key)
            limits = { wiki: permission(key, 'wiki')?.cap ?? 3, repair: permission(key, 'repair')?.cap ?? 10 }
            void usage(key, desk.chat.storyUsage)
                .then((c) => (counts = c))
                .catch(() => (failed = true))
        }
        refresh()
        window.addEventListener('risupost:usage', refresh)
        window.addEventListener('risupost:permit', refresh)
        return () => {
            window.removeEventListener('risupost:usage', refresh)
            window.removeEventListener('risupost:permit', refresh)
        }
    })
    async function set(enabled: boolean) {
        failed = false
        busy = true
        try {
            const snapshot = {
                worker,
                model: model.key,
                mode: wiki ? ('wiki' as const) : mode,
                rules,
                since: Date.now(),
                cap: cap ?? maximum
            }
            if (enabled && (!(await before()) || snapshot.model !== model.key || snapshot.rules !== rules)) return
            if (!enabled) stop()
            authorize(room, worker, enabled ? snapshot : undefined, chosenTotal)
            show = false
        } catch {
            failed = true
        } finally {
            busy = false
        }
    }
</script>

<section class="st-card st-stack auto">
    <div class="st-row">
        <ZapIcon size={17} />
        <strong>{wiki ? t('자동 정리', 'Auto index') : t('새 답변 자동 검사', 'Check new replies')}</strong>
        <span class="st-tag"
            >{!permit
                ? t('꺼짐', 'Off')
                : !valid
                  ? t('확인 필요', 'Paused')
                  : permit.mode === 'apply'
                    ? t('자동 교정', 'Auto correct')
                    : wiki
                      ? t('켜짐', 'On')
                      : t('제안만', 'Suggest')}</span
        >
        <button
            class="st-push"
            disabled={busy || locked}
            onclick={() => {
                show = !show
                chosenTotal = total
                cap = permit?.cap ?? maximum
                mode = permit?.mode ?? 'suggest'
            }}>{show ? t('닫기', 'Close') : permit ? t('변경', 'Change') : t('설정', 'Set up')}</button
        >
        {#if permit}<button disabled={busy} onclick={() => set(false)}>{t('끄기', 'Turn off')}</button>{/if}
    </div>
    <small>{t('오늘 이 채팅', 'Today in this chat')} · {counts.zone}</small>
    <div class="limits" role="status">
        <span>{t('위키', 'Wiki')} <b>{counts.wiki} / {limits.wiki}</b></span>
        <span>{t('교정', 'Review')} <b>{counts.repair} / {limits.repair}</b></span>
        <span>{t('합계', 'Total')} <b>{counts.wiki + counts.repair} / {total}</b></span>
    </div>
    {#if permit && !valid}<p class="st-warning">
            {t(
                '연결한 모델이나 전송 조건이 바뀌었어요. 자동 요청을 멈췄어요.',
                'Model or scope changed. Automatic requests paused.'
            )}
        </p>{/if}
    {#if show}
        <p>
            {wiki
                ? t(
                      '켠 뒤에 새로 다 읽고 확정한 본문 8개마다 한 번 정리해요. 읽기 기록을 끄거나 화면을 떠나면 멈춰요.',
                      'Index 8 newly read, confirmed turns at a time. Requires reading history and an active window.'
                  )
                : t(
                      '이 기기에서 직접 요청한 새 AI 답변과 선택한 기준을 보내요. 읽기 전에도 한 답변당 한 번 요청해요.',
                      'Send each new locally requested reply with selected rules once, even before you read it.'
                  )}
        </p>
        {#if !wiki}
            <div class="st-row">
                <button aria-pressed={mode === 'suggest'} onclick={() => (mode = 'suggest')}
                    >{t('제안만', 'Suggest only')}</button
                ><button aria-pressed={mode === 'apply'} onclick={() => (mode = 'apply')}
                    >{t('자동 교정', 'Auto correct')}</button
                >
            </div>
            {#if mode === 'apply'}<p class="st-note">
                    {t(
                        '공개 전 최대 8초 기다려요. 허용하고 검증한 고정 표기, 연속 반복, 선택지 번호만 바꾸고, 뒤처리가 필요한 답변은 제안으로 남겨요.',
                        'Wait up to 8s before display. Only verified, permitted substitutions, repeats or choice numbers can change. Complex replies get suggestions.'
                    )}
                </p>{/if}
        {/if}
        <label
            >{t('하루 최대 요청 수', 'Daily limit')}<select bind:value={cap}
                >{#each Array(maximum) as _, i}<option value={i + 1}>{i + 1}</option>{/each}</select
            ></label
        >
        <label
            >{t('위키와 교정 합계 한도', 'Combined daily limit')}<select bind:value={chosenTotal}
                >{#each Array(10) as _, i}<option value={i + 1}>{i + 1}</option>{/each}</select
            ></label
        >
        <small
            >{t(
                '위키와 교정의 자동 요청만 세요. 개별 한도와 합계 중 먼저 닿는 쪽에서 멈춰요. 횟수와 중복 확인용 번호는 채팅에 저장하고, 자동 실행 권한과 한도는 기기마다 따로 설정해요.',
                'Only automatic wiki and correction requests count. The first limit reached stops requests. Counts and request identifiers travel with the chat. Limits and consent are per device.'
            )}</small
        >
        <p class="st-muted">
            {model.label || t('보조 모델 연결 필요', 'Connect a submodel')}　·　{t(
                '비용 미상. 공급자와 요청 로그에 전송 내용이 남을 수 있어요.',
                'Price unknown. Request logs and provider may retain sent text.'
            )}
        </p>
        <button class="st-primary" disabled={busy || locked || !model.key} onclick={() => set(true)}
            >{t('이 기기에서 이 채팅만 허용', 'Allow this chat on this device')}</button
        >
    {/if}
    {#if failed}<small role="alert">{t('이 기기에 설정을 저장하지 못했어요.', 'Could not save on this device.')}</small
        >{/if}
</section>

<style>
    .auto {
        gap: 9px;
    }
    .limits {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        font-size: 13px;
    }
    .limits span {
        padding: 7px 9px;
        background: var(--st-tint);
        border-radius: 9px;
        display: flex;
        gap: 10px;
        flex: auto;
        justify-content: space-between;
    }
    .limits b {
        font-variant-numeric: tabular-nums;
    }
</style>
