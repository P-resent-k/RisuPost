import { runDisplayJob } from './snapshot'
import type { Job } from './display'

self.onmessage = async ({ data }: MessageEvent<Job>) => {
    try {
        self.postMessage({ id: data.id, output: await runDisplayJob(data) })
    } catch {
        // A failed initialization or WASM failure retires this instance.
        // No text, variable contents or exception details leave this realm.
        self.postMessage({ id: data.id, failed: true })
    }
}
