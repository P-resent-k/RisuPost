import { pluginV2 } from '../../plugins/pluginRegistry'
import { performanceFeatures } from '../../performanceOptions'
import { yieldTask } from '../../gui/yieldTask'
import type { Message } from '../../storage/database.svelte'
import { getInlayAsset, getInlayInfosBatch } from '../files/inlays'
import type { MultiModal } from '../index.svelte'
import type { SendContext } from './context'

type Asset = Awaited<ReturnType<typeof getInlayAsset>>

/** Identical handling for eager reads and a file whose type changed since the batch. */
export function appendInlay(target: MultiModal[], asset: Asset) {
    if (!asset) return
    if (asset.type === 'image') {
        target.push({ type: 'image', base64: asset.data, width: asset.width, height: asset.height })
    } else if (asset.type === 'signature' || (!target.length && (asset.type === 'video' || asset.type === 'audio'))) {
        target.push({ type: asset.type, base64: asset.data })
    }
}

/** Only use the sidecars to select candidates. They have no shared version
 * with the body, so never use their dimensions to decide the cutoff. */
export async function prepareHistoryInlays(ctx: SendContext, messages: Message[]) {
    const overhead = ctx.arg?.chatAdditonalTokens ?? 0
    if (!performanceFeatures.deferHistoryImages || ctx.triggerResult ||
        pluginV2.editprocess.size || pluginV2.replacerbeforeRequest.size ||
        !Number.isSafeInteger(overhead) || overhead < 0) return null
    const ids = new Set<string>()
    let references = 0
    let yieldAt = performance.now() + 9
    for (let i = 0; i < messages.length; i++) {
        if (i % 64 === 0 && performance.now() >= yieldAt) {
            await ctx.owned(yieldTask())
            yieldAt = performance.now() + 9
        }
        const message = messages[i]
        const text = message.data
        if (typeof text !== 'string' || !text.includes('{{inlay')) continue
        for (const match of text.matchAll(/{{(inlay|inlayed|inlayeddata)::(.+?)}}/g)) {
            if (message.role === 'char' && match[1] !== 'inlayeddata') continue
            ids.add(match[2])
            references++
        }
    }
    if (references < 2) return null
    const infos = await ctx.owned(getInlayInfosBatch([...ids]).catch(() => null))
    if (!infos) return null
    for (const id of ids) {
        const info = Object.hasOwn(infos, id) && infos[id]
        if (!info || info.type !== 'image' || !Number.isSafeInteger(info.width) || !(info.width > 0) ||
            !Number.isSafeInteger(info.height) || !(info.height > 0)) ids.delete(id)
    }
    return ids.size ? new HistoryInlays(ids) : null
}

export class HistoryInlays {
    private rows: { at: number, ids: string[] }[] = []
    private loaded = new Map<string, Asset>()

    constructor(private candidates: Set<string>) {}

    defer(at: number, ids: string[]) {
        // Mixed rows stay eager: placement affects which video/audio is kept.
        if (!ids.every(id => this.candidates.has(id))) return false
        this.rows.push({ at, ids })
        return true
    }

    hasRowFrom(first: number) {
        return this.rows.length > 0 && this.rows.at(-1)!.at >= first
    }

    async loadLatest(ctx: SendContext) {
        const { at, ids } = this.rows.pop()!
        const chat = ctx.chats[at]
        const parts: MultiModal[] = []
        for (const id of ids) {
            if (!this.loaded.has(id)) {
                const asset = await ctx.owned(getInlayAsset(id, { knownInfo: true }))
                this.loaded.set(id, asset)
            }
            appendInlay(parts, this.loaded.get(id))
        }
        if (!parts.length) return
        // asset_prompt images are appended after inlays in the eager path.
        let extra = 0
        for (const part of parts) extra += await ctx.owned(ctx.tokenizer.tokenizeMultiModal(part))
        chat.multimodals = parts.concat(chat.multimodals ?? [])
        const costs = ctx.historyCosts!
        costs[at - (ctx.chats.length - costs.length)] += extra
        ctx.currentTokens += extra
    }
}
