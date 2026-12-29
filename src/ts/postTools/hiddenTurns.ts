import type { Chat } from '../storage/databaseTypes'

// Older saves could hide individual turns or limit their linked sources
// to a particular viewpoint. Removing the editor must not expose these
// messages to the assistant or an illustration provider.
type LegacyLink = { knownBy?: unknown, sources?: { id?: unknown }[] }
type LegacyRestrictions = { excluded?: unknown, cards?: LegacyLink[], viewpoint?: unknown }

function name(value: unknown) {
    if (typeof value !== 'string' || value.length > 160) return ''
    const text = value.trim().replace(/\s+/g, ' ')
    return /[<>{}\u0000-\u001f]/u.test(text) ? '' : text.normalize('NFKC').toLowerCase()
}

export function hiddenTurns(chat: Chat) {
    const hidden = new Set<string>()
    const legacy = chat.postMemory as LegacyRestrictions | undefined
    if (Array.isArray(legacy?.cards)) {
        const viewer = name(legacy.viewpoint)
        for (const card of legacy.cards) {
            if (!Array.isArray(card?.sources) || card.knownBy === undefined) continue
            if (Array.isArray(card.knownBy) && (!card.knownBy.length ||
                (viewer && card.knownBy.some(n => name(n) === viewer)))) continue
            for (const ref of card.sources) if (typeof ref?.id === 'string' && ref.id) hidden.add(ref.id)
        }
        // A restricted turn can also be cited alongside others. Walk joint
        // citations transitively, even if they form cycles or span a branch cut.
        if (hidden.size) {
            const groups = new Map<string, LegacyLink[]>()
            for (const card of legacy.cards) {
                if (!Array.isArray(card?.sources) || card.sources.length < 2) continue
                for (const ref of card.sources) {
                    if (typeof ref?.id !== 'string' || !ref.id) continue
                    const related = groups.get(ref.id)
                    if (related) related.push(card)
                    else groups.set(ref.id, [card])
                }
            }
            const visited = new Set<LegacyLink>()
            for (const id of hidden) for (const card of groups.get(id) ?? []) {
                if (visited.has(card)) continue
                visited.add(card)
                for (const ref of card.sources) if (typeof ref?.id === 'string' && ref.id) hidden.add(ref.id)
            }
        }
    }
    // Manual exclusions only apply to the exact turn.
    for (const ids of [legacy?.excluded, chat.toolHiddenTurns]) {
        if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string' && id) hidden.add(id)
    }
    return hidden
}

/** Only for detached copies. Drop old note contents and carry over the
 * visibility of surviving messages under their new ids. */
export function remapHiddenTurns(chat: Chat, idMap: ReadonlyMap<string, string>) {
    if (!chat.postMemory && !chat.toolHiddenTurns) return
    const ids: string[] = []
    for (const id of hiddenTurns(chat)) {
        const mapped = idMap.get(id)
        if (mapped) ids.push(mapped)
    }
    delete chat.postMemory
    if (ids.length) chat.toolHiddenTurns = ids
    else delete chat.toolHiddenTurns
}
