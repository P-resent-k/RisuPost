// Three asynchronous sources race at startup: the database view, presence
// replies and the first authenticated status. Only the first database read
// says which data is on screen. Listeners are installed after boot, so keep
// the newest observation until then. No saves or automatic claims here.
export class DataEpoch {
    private read = false
    private loaded: number | null = null
    private latest: number | null = null
    private notify?: (epoch: number) => void

    constructor(private shown: number | null = null) {}

    database(header: string | null) {
        if (this.read) return
        this.read = true
        if (header && /^\d+$/.test(header) && Number.isSafeInteger(Number(header))) {
            this.loaded = this.shown = Number(header)
        }
        this.dispatch()
    }

    // Observing or announcing an arrival never changes the snapshot on
    // screen. Without a definitive first-read header we must reload.
    get displayedEpoch() { return this.loaded }

    isLoaded(epoch: number | undefined) {
        return this.loaded !== null && this.loaded === epoch && (this.latest === null || this.latest <= epoch)
    }

    canAdvance(epoch: number) {
        return this.loaded !== null && this.loaded + 1 === epoch && this.latest === epoch
    }

    acceptUpdate(epoch: number) {
        if (!this.canAdvance(epoch)) return false
        this.loaded = epoch
        return true
    }

    listen(notify: (epoch: number) => void) {
        this.notify = notify
        this.dispatch()
    }

    observe(value: number | undefined) {
        if (!Number.isSafeInteger(value) || value < 0) return
        if (this.shown === null) this.shown = value // old server, no header
        this.latest = Math.max(this.latest ?? 0, value)
        this.dispatch()
    }

    private dispatch() {
        if (!this.notify || this.latest === null || this.shown === null || this.latest <= this.shown) return
        this.shown = this.latest
        this.notify(this.latest)
    }
}

const EPOCH_KEY = 'risu-sync-epoch'
function readCarriedEpoch(): number | null {
    try {
        const saved = JSON.parse(sessionStorage.getItem(EPOCH_KEY) ?? 'null')
        sessionStorage.removeItem(EPOCH_KEY)
        if (Number.isSafeInteger(saved?.epoch) && performance.timeOrigin - saved.at < 30_000) return saved.epoch
    } catch { /* no carried baseline */ }
    return null
}

export const dataEpoch = new DataEpoch(typeof window === 'undefined' ? null : readCarriedEpoch())
export const SYNC_DATA_ARRIVED_EVENT = 'risu-sync-data-arrived'
let arrivalsReady = false
let unversionedArrival = false

/** A completed local apply (including undo) must use the same save/edit
 * guard as an incoming sync. An old server may lack revision numbers. */
export function reportAppliedSync(epoch?: number) {
    if (Number.isSafeInteger(epoch) && epoch >= 0) dataEpoch.observe(epoch)
    else if (arrivalsReady) window.dispatchEvent(new CustomEvent(SYNC_DATA_ARRIVED_EVENT))
    else unversionedArrival = true
}

/** Called after the save loop has installed its unsaved-edit guard. */
export function listenForSyncArrivals() {
    arrivalsReady = true
    dataEpoch.listen(epoch => {
        unversionedArrival = false
        // Older servers do not yet include the epoch with a database read.
        try { sessionStorage.setItem(EPOCH_KEY, JSON.stringify({ epoch, at: Date.now() })) } catch { /* best effort */ }
        window.dispatchEvent(new CustomEvent(SYNC_DATA_ARRIVED_EVENT, { detail: { epoch } }))
    })
    if (unversionedArrival) {
        unversionedArrival = false
        reportAppliedSync()
    }
}
