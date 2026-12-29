// Pure chunk classification helpers for the standalone web build (scripts/web/build.mjs).
// Separates first-execution mandatory JS from offline precached assets and verifies
// that the six on-demand language dictionaries never leak into mandatory startup chunks.

export const LAZY_LANG_MODULE_RE = /(?:^|[\\/])src[\\/]lang[\\/](?:help\.)?(?:cn|de|es|ja|vi|zh-Hant)\.ts$/
export const OPTIONAL_OFFLINE_JS_EXCLUDE_RE = /(?:\.worker-|\.worker\.|\.worker\.js|translator-worker|^assets\/(?:ts\.|editor\.api|worker-|transformers|cl100k|o200k|lib-|protonDrive))/

function normalizePath(id) {
    return typeof id === 'string' ? id.replaceAll('\\', '/') : ''
}

export function isLazyLanguageChunk(chunk) {
    if (!chunk || chunk.type !== 'chunk') return false
    if (LAZY_LANG_MODULE_RE.test(normalizePath(chunk.facadeModuleId))) return true
    if (Array.isArray(chunk.moduleIds)) {
        return chunk.moduleIds.some((id) => LAZY_LANG_MODULE_RE.test(normalizePath(id)))
    }
    return false
}

export function collectBundleChunkSets(output) {
    const byName = new Map()
    for (const item of output) {
        if (item?.type === 'chunk') byName.set(item.fileName, item)
    }

    const mandatory = new Set()
    function follow(chunk) {
        if (!chunk || chunk.type !== 'chunk' || mandatory.has(chunk.fileName)) return
        mandatory.add(chunk.fileName)
        for (const name of chunk.imports ?? []) {
            follow(byName.get(name))
        }
    }

    for (const chunk of byName.values()) {
        const facade = normalizePath(chunk.facadeModuleId)
        if (chunk.isEntry || /\/(?:main|ts\/web\/(?:storage|library))\.ts$/.test(facade)) {
            follow(chunk)
        }
    }

    const lazyLangFiles = new Set()
    for (const chunk of byName.values()) {
        if (isLazyLanguageChunk(chunk)) {
            lazyLangFiles.add(chunk.fileName)
        }
    }

    const leakedLazyLang = [...lazyLangFiles].filter((name) => mandatory.has(name))
    if (leakedLazyLang.length > 0) {
        throw new Error('Lazy language module leaked into mandatory entry chunk: ' + leakedLazyLang.join(', '))
    }

    return { mandatory, lazyLangFiles }
}

export function isCoreOfflineAsset(name, mandatory, lazyLangFiles) {
    return mandatory.has(name)
        || lazyLangFiles.has(name)
        // Startup can request the default engine before the first service
        // worker takes control. Include it and its display worker at install.
        || /^assets\/(?:rcbs2-[\w-]+\.wasm|display\.worker-[\w-]+\.js)$/.test(name)
        || /\.(?:html|css|woff2|svg)$/i.test(name)
        || /^logo_\d+\.png$/.test(name)
        || ['manifest.json', 'none.webp', 'bg.webp', 'logo_typo_small.avif'].includes(name)
        || (name.endsWith('.js') && !OPTIONAL_OFFLINE_JS_EXCLUDE_RE.test(name))
}
