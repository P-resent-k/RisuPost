import { SvelteMap } from 'svelte/reactivity'
import type { Chat } from '../storage/databaseTypes'
import type { Illustration } from './illustrations'
import { readDraft } from './artDraft'
import { writable } from 'svelte/store'

type Job = { turn: string, stage: 'prepare' | 'analyze' | 'draw' | 'compose' | 'save', current: number, total: number, ctrl: AbortController }
export const artJobs = new SvelteMap<Chat, Job>()
export const artworkBusy = writable(false)
/** The same action on the message and in its right-click / long-press menu.
 * Check identity, not the current row number, for a resumed job. */
export function illustrationAction(chat: Chat, at: number, id: string | undefined, provider: string, ko: boolean) {
    const t = (a: string, b: string) => ko ? a : b
    const job = artJobs.get(chat)
    const pending = !job && id && chat.postArt?.pending?.source?.id === id ? chat.postArt.pending : undefined
    const prepared = !job && !pending && provider === 'novelai' ? readDraft(chat,at) : undefined
    const comic = (pending?.options ?? chat.postArt?.options)?.output === 'comic'
    const action = pending?.awaiting ? comic ? t('다음 컷 그리기','Draw next panel') : t('다음 시안 그리기','Draw next variation') :
        pending ? t('이어서 그리기','Resume illustration') :
        prepared ? prepared.comic ? t('첫 컷 그리기','Draw first panel') : t('준비한 삽화 그리기','Draw prepared illustration') :
        undefined
    const label = action ?? (comic ? t('만화 생성','Generate comic') : t('삽화 생성','Generate illustration'))
    const title = action ?? (comic ? t('이 메시지로 만화 그리기','Draw comic from this message') : t('이 메시지에 삽화 그리기','Illustrate this message'))
    return { job, pending, prepared, comic, label, title, busy: !!job || !!chat.isStreaming }
}

export function beginDrawing(chat: Chat, turn: string, total: number) {
    if (artJobs.has(chat)) return
    const ctrl = new AbortController()
    function progress(stage: Job['stage'], current = 0, resolvedTotal = total) {
        total = resolvedTotal
        artJobs.set(chat, { turn, total, stage, current, ctrl })
    }
    progress('prepare')
    artworkBusy.set(true)
    const stop = () => ctrl.abort()
    window.addEventListener('risu-session-deactivated', stop)
    return {
        signal: ctrl.signal, progress,
        finish() {
            window.removeEventListener('risu-session-deactivated', stop)
            if (artJobs.get(chat)?.ctrl === ctrl) artJobs.delete(chat)
            artworkBusy.set(!!artJobs.size)
        }
    }
}

/** A reference is opt-in and local to the next manual request in this
 * exact room. Automatic generations never use this selection. */
export const nextReference = new SvelteMap<Chat, { item: Illustration, strength: number }>()
