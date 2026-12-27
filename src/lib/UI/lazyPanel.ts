import type { Component } from 'svelte'

// One module request per panel, shared across Classic, New UI and mobile.
// Only the component definition survives closing. Stores, callbacks and
// presentation state stay with the current mount.
export function lazyPanel(where: string, load: () => Promise<{ default: Component<any> }>) {
    let component: Component<any> | null = null
    let pending: Promise<Component<any>> | null = null
    return {
        where,
        get component() { return component },
        load(retry = false) {
            if (component) return Promise.resolve(component)
            if (pending && !retry) return pending
            // A timed-out request may still settle after a manual retry.
            // It must not replace or clear the newer result.
            const next = load().then(module => {
                if (!module?.default) throw new Error(`Failed to load ${where}`)
                if (pending === next) component = module.default
                return module.default
            }).finally(() => { if (pending === next) pending = null })
            pending = next
            return next
        },
    }
}

export type LazyPanelSource = ReturnType<typeof lazyPanel>

// Share a single chunk between related popups. Independent entry points
// otherwise promote dozens of small shared UI and icon modules to separate
// requests on every cold start.
function popup(where: string, name: keyof typeof import('./popupPanels')) {
    return lazyPanel(where, async () => ({ default: (await import('./popupPanels'))[name] }))
}

export const panels = {
    settings: lazyPanel('settings', () => import('../Setting/Settings.svelte')),
    characters: popup('character-manager', 'characters'),
    presets: popup('preset-list', 'presets'),
    models: popup('model-preset-list', 'models'),
    profiles: popup('model-profiles', 'profiles'),
    themes: popup('theme-presets', 'themes'),
    personas: popup('personas', 'personas'),
    memory: popup('memory-presets', 'memory'),
    bookmarks: popup('bookmarks', 'bookmarks'),
    summaries: popup('memory-summaries', 'summaries'),
    editor: popup('popup-editor', 'editor'),
    assets: popup('asset-viewer', 'assets'),
    inspector: popup('prompt-inspector', 'inspector'),
}
