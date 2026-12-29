import type { Chat } from '../storage/databaseTypes'
import { allowsPanels, maxPanels, normalizePanels } from './panelOptions'
import { shots } from './artDirection'
import { sourceOf, type Source } from './sceneSources'

/** A prepared reply only stores scene text and source quote indices. Never
 * store image data, a provider, or a snapshot of an account's shared cards.
 * A manual click applies the current cast, prompt, and image settings. */
export type ArtDraft = { source: Source, comic: boolean, parts: { scene: string, line?: number, kind?: string, shot?: string }[] }

export function readDraft(chat: Chat, at: number) {
    const drafts = chat?.postArt?.drafts
    const message = chat?.message?.[at]
    if (!Array.isArray(drafts) || !message?.chatId) return
    const comic = chat.postArt.options?.output === 'comic'
    const draft = drafts.find(d => d?.source?.id === message.chatId)
    if (!draft || draft.comic !== comic || !Array.isArray(draft.parts) ||
        (comic ? !allowsPanels(normalizePanels(chat.postArt.options.panels),draft.parts.length) : draft.parts.length !== 1) ||
        draft.source.hash !== sourceOf(message).hash ||
        !draft.parts.every(p => typeof p?.scene === 'string' && p.scene.trim() && p.scene.length <= 4000)) return
    return draft
}

export function removeDraft(chat: Chat, id: string) {
    if (id && Array.isArray(chat.postArt?.drafts)) {
        chat.postArt.drafts = chat.postArt.drafts.filter(d => d?.source?.id && d.source.id !== id)
        if (!chat.postArt.drafts.length) delete chat.postArt.drafts
    }
}

export function saveDraft(chat: Chat, source: Source, comic: boolean, scenes: {scene:string}[], result: unknown) {
    const parts = scenes.slice(0, comic ? maxPanels : 1).map(({scene}, i) => {
        const row = comic && Array.isArray(result) ? result[i] : null
        const shot = shots.find(s => s[0] !== 'auto' && s[0] === row?.shot)?.[0]
        return { scene, shot, line: Number.isInteger(row?.line) ? row.line : 0, kind: row?.kind === 'thought' ? 'thought' : 'speech' }
    })
    removeDraft(chat, source.id)
    const rest = Array.isArray(chat.postArt?.drafts) ? chat.postArt.drafts.slice(0,11) : []
    chat.postArt = { items: [], ...chat.postArt, drafts: [{source, comic, parts}, ...rest] }
}
