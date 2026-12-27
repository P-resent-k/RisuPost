import { request, type IncomingMessage, type ServerResponse } from 'node:http'
import { buffer } from 'node:stream/consumers'
import { unpack } from 'msgpackr'

// Only used by the file protocol tests. Decode the actual wire format so
// catalog probes, writes, commits and retransmitted bytes are distinguishable.
type Frame = {
    to: string
    route: 'read' | 'write' | 'version'
    state?: string
    body: any
}
type Fault = 413 | 'cut' | void
export type FileObserver = {
    versions?: boolean
    before?: (frame: Frame) => Fault | Promise<Fault>
    during?: (frame: Frame) => Promise<void>
    after?: (frame: Frame, reply: any) => void | Promise<void>
}

export async function observeFileRequest(observer: FileObserver, to: { name: string, port: number },
    req: IncomingMessage, res: ServerResponse) {
    const raw = await buffer(req)
    const state = req.headers['x-risu-blob-state']
    const frame: Frame = {
        to: to.name,
        route: req.url!.split('/').at(-1) as Frame['route'],
        state: typeof state === 'string' ? state : undefined,
        body: raw.length ? unpack(raw) : null,
    }
    const fault = await observer.before?.(frame)
    if (fault === 'cut' || res.destroyed) return res.destroy()
    if (fault === 413) {
        res.writeHead(413, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'Segment exceeds test proxy limit' }))
        return
    }
    const reply = await new Promise<IncomingMessage>((resolve, reject) => {
        const target = request({
            hostname: '127.0.0.1', port: to.port, method: req.method, path: req.url,
            headers: { ...req.headers, 'accept-encoding': 'identity' },
        }, resolve)
        target.on('error', reject)
        res.once('close', () => target.destroy())
        if (observer.during && frame.state && raw.length) {
            // Hold just the last byte so both endpoints have live meters.
            // This works even for tiny status/commit requests on loopback.
            target.write(raw.subarray(0, -1))
            void observer.during(frame).then(() => target.end(raw.subarray(-1)), error => target.destroy(error))
        } else target.end(raw)
    })
    const bytes = await buffer(reply)
    if (reply.statusCode === 200) {
        const decoded = frame.route === 'read' ? unpack(bytes) : JSON.parse(bytes.toString())
        await observer.after?.(frame, decoded)
    }
    res.writeHead(reply.statusCode!, reply.headers)
    res.end(bytes)
}
