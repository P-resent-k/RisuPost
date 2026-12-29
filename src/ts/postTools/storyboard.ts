import type { Chat } from '../storage/databaseTypes'
import { type Source, type Moment, allowsScene, maxParagraphs, paragraphText, sourceOf } from './sceneSources'
import { castForScene, matchCast, readCasting, type Casting, type CastMember } from './artCast'
import { shots } from './artDirection'
import { imageSeed, normalizeLook, type IllustrationLook } from './illustrations'

export type Scene = {
    id: string, scene: string, at?: number, source?: Source, attached: boolean
    paragraph?: number, casting?: Casting[], shot?: string
}
export type Storyboard = { scenes: Scene[], look: IllustrationLook, seed: string }
export const maxScenes = 6

/** Resolve a stored target by stable identity. A turn number alone is not
 * sufficient after a swipe, branch, insert, or edit on another device. */
export function sceneTarget(chat: Chat, scene: Scene): number {
    const src = scene.source
    if (!src?.id) return -1
    const at = chat.message[scene.at]?.chatId === src.id ? scene.at : chat.message.findIndex(m => m.chatId === src.id)
    const row = chat.message[at]
    if (!row || !allowsScene(chat, at) || sourceOf(row).hash !== src.hash) return -1
    if (scene.paragraph != null && (!Number.isInteger(scene.paragraph) || scene.paragraph < 1 ||
        scene.paragraph > paragraphText(row.data).length)) return -1
    return at
}

export function compactBoard(board?: Storyboard): Storyboard {
    const scenes: Scene[] = []
    for (const entry of Array.isArray(board?.scenes) ? board.scenes.slice(0, maxScenes) : []) {
        if (!entry || typeof entry.id !== 'string' || !entry.id || entry.id.length > 160 ||
            scenes.some(i => i.id === entry.id) || typeof entry.scene !== 'string' || !entry.scene.trim()) continue
        const src = entry.source
        const source = src && typeof src.id === 'string' && src.id && src.id.length < 256 &&
            typeof src.hash === 'string' && src.hash.length < 100 ? { id: src.id, hash: src.hash } : undefined
        const at = Number.isSafeInteger(entry.at) && entry.at >= 0 ? entry.at : undefined
        const paragraph = Number.isInteger(entry.paragraph) && entry.paragraph > 0 && entry.paragraph <= maxParagraphs ? entry.paragraph : undefined
        const shot = shots.find(s => s[0] === entry.shot)?.[0]
        scenes.push({ id: entry.id, scene: entry.scene.trim().slice(0, 4000), source, at, paragraph, shot,
            casting: readCasting(entry.casting), attached: !!(source && entry.attached === true && paragraph === entry.paragraph) })
    }
    const seed = typeof board?.seed === 'string' && Number.isFinite(imageSeed(board.seed)) ? board.seed : ''
    return { scenes, look: normalizeLook(board?.look), seed }
}

export function suggestScenes(raw: unknown, lines: Moment[], count: number, uuid: () => string) {
    const scenes: Scene[] = []
    if (!Array.isArray(raw) || !Number.isSafeInteger(count) || count < 1) return scenes
    for (const row of raw.slice(0, maxScenes)) {
        if (scenes.length === count) break
        if (!row || typeof row.scene !== 'string' || !row.scene.trim() || row.scene.length > 4000) continue
        const line = lines.find(l => l.at + 1 === row.turn && l.paragraph === row.paragraph)
        if (!line?.source || scenes.some(s => sameSlot(s, line))) continue
        scenes.push({ id: uuid(), at: line.at, paragraph: line.paragraph, source: { ...line.source }, scene: row.scene.trim(), attached: true })
    }
    return scenes.sort((a, b) => a.at - b.at || (a.paragraph ?? 0) - (b.paragraph ?? 0))
}

type Slot = Pick<Scene, 'source' | 'paragraph'>
export function sameSlot(a: Slot, b: Slot) {
    return !!a.source && a.source.id === b.source?.id && a.source.hash === b.source.hash && a.paragraph === b.paragraph
}

export function frameLook(look: IllustrationLook, scene: Pick<Scene, 'shot' | 'casting'>): IllustrationLook {
    return { ...look, shot: scene.shot ?? look.shot, characters: castForScene(look.characters, scene.casting) }
}

export const sequences = [
    ['auto', '자동', 'Auto'],
    ['cinema', '영화처럼', 'Cinematic'],
    ['reaction', '표정 중심', 'Expressions'],
    ['landscape', '풍경 중심', 'Establishing shots'],
    ['follow', '기본 구도', 'Use current camera'],
] as const
export type Sequence = typeof sequences[number][0]

/** Keep the selection spread over the reply. Prefer a concrete image or
 * action over short dialogue or punctuation inside each interval. */
export function chooseMoments(lines: Moment[], desired: number): Moment[] {
    const n = Math.min(maxScenes, lines.length, Math.floor(desired))
    if (!Number.isFinite(n) || n < 1) return []
    const score = (s: string) => Math.min(100, s.length) +
        (/빛|표정|눈을|바라|돌아|내밀|하늘|문을|그림자|웃|걸어|미소|light|turn|eyes|look|smil|sky|影|空|振り|笑/iu.test(s) ? 48 : 0)
        - (/^["'“‘「『]/.test(s) ? 35 : 0)
    return Array.from({ length: n }, (_, index) => {
        const group = lines.slice(Math.floor(index * lines.length / n), Math.floor((index + 1) * lines.length / n))
        return group.reduce((best, line) => score(line.text) >= score(best.text) ? line : best)
    })
}

/** A model may suggest a camera only in automatic mode. For local-only
 * planning or an unknown suggestion use the visible action of that panel. */
function sceneShot(scene: Scene, index: number, count: number) {
    const shot = shots.find(s => s[0] !== 'auto' && s[0] === scene.shot)
    if (shot) return shot[0]
    const text = scene.scene
    if (/시점|내 눈앞|일인칭|first.person|\bpov\b|一人称/iu.test(text)) return 'pov'
    if (/눈물|미소|표정|웃[었는으며]|얼굴|흐느|smil|tear|blush|gaze|expression|whisper|笑顔|涙|表情/iu.test(text)) return 'face'
    if (/달리|달려|뛰어|걸어|춤추|몸을|walk|danc|jump|running|sprint|走り|歩き/iu.test(text)) return 'full'
    if (/풍경|수평선|하늘|골목|도시|바다|전경|horizon|sky|ocean|landscape|city|street|風景|街並/iu.test(text)) return 'wide'
    if (/^["“「『]/u.test(text)) return 'face'
    return count === 1 ? 'half' : index === 0 ? 'wide' : index === count - 1 ? 'face' : 'half'
}

export function directScenes(scenes: Scene[], lines: Moment[], sequence: Sequence, cards?: CastMember[]) {
    return scenes.map((scene, i): Scene => {
        const shot = sequence === 'auto' ? sceneShot(scene, i, scenes.length) :
            sequence === 'follow' ? undefined : sequence === 'landscape' ? 'wide' : sequence === 'reaction' ? 'face' :
            scenes.length === 1 ? 'half' : i === 0 ? 'wide' : i === scenes.length - 1 ? 'face' : 'half'
        const line = lines.find(l => sameSlot(l, scene))
        const casting = cards && line ? matchCast(cards, line.text) : undefined
        return { ...scene, shot, casting }
    })
}

export function canIllustrate(chat: Chat, scenes: Scene[]) {
    if (!scenes.length || scenes.length > maxScenes) return false
    const pending: Scene[] = []
    for (const scene of scenes) {
        if (!scene.scene.trim() || scene.scene.length > 4000) return false
        if (!scene.attached) continue
        if (sceneTarget(chat, scene) === -1 || pending.some(s => sameSlot(s, scene))) return false
        pending.push(scene)
    }
    return true
}

/** A completed image and removal of its saved draft form one chat save.
 * The remaining drafts survive a failed provider call or app restart. */
export function completeScene(chat: Chat, id: string) {
    const board = chat.postArt?.board
    if (!Array.isArray(board?.scenes) || !board.scenes.some(row => row?.id === id)) return
    const next = compactBoard(board)
    next.scenes = next.scenes.filter(s => s.id !== id)
    if (next.scenes.length) chat.postArt.board = next
    else delete chat.postArt.board
}
