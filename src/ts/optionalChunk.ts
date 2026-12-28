// Vite dispatches vite:preloadError before the import promise rejects.
// The global warning waits one task so a recoverable feature can handle
// its own failure. Other concurrent chunk failures remain visible.
const recovered = new WeakSet<object>()

export function handleOptionalChunkError(error: unknown) {
    if (error && typeof error === 'object') recovered.add(error)
}

export function handledOptionalChunkError(error: unknown) {
    return !!error && typeof error === 'object' && recovered.has(error)
}
