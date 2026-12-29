// ChatView owns the popup. Only its own composer may invoke it.
export const composerContext = Symbol('New UI composer')
export interface ComposerControls {
    readonly model: string
    readonly open: boolean
    toggle: (e: MouseEvent) => void
}
