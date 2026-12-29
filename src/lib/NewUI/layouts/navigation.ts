import type { NewUiLayout } from 'src/ts/gui/newUiLayouts'

export type WorkspaceLayout = Exclude<NewUiLayout, 'standard' | 'channels'>

// The row number follows the original list, including when search or pins reorder it.
export function itemNumber(index: number, layout: WorkspaceLayout) {
    const n = index + 1
    if ((layout === 'medieval' || layout === 'gothic') && n < 40) {
        const units = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX']
        return 'X'.repeat(Math.floor(n / 10)) + units[n % 10]
    }
    return String(n).padStart(layout === 'dystopia' ? 3 : 2, '0')
}

export function lastLine(chat: { message: { data: string }[], _placeholder?: boolean } | undefined) {
    if (!chat || chat._placeholder) return ''
    const data = chat.message?.at(-1)?.data
    if (!data) return ''
    return data.slice(0, 360).replace(/<[^>]*>|\{\{[^}]*\}\}/g, ' ').replace(/[*_~#`]/g, '').replace(/\s+/g, ' ').trim()
}

export function clockTime(time: number | undefined) {
    if (!time) return ''
    const date = new Date(time)
    return Number.isFinite(date.getTime()) ? date.toTimeString().slice(0, 5) : ''
}
