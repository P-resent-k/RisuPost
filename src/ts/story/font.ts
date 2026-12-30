import { readDevice, writeDevice } from './device'
const name = 'RisuPost Local Reader'
let active: FontFace
export async function loadLocalFont(file?: File) {
    if (!file && active) return
    if (file && (!/\.(otf|ttf)$/i.test(file.name) || file.size > 24 * 1024 * 1024)) throw Error('Invalid font')
    const encoded = file
        ? Buffer.from(await file.arrayBuffer()).toString('base64')
        : await readDevice<string>('reader-font')
    if (!encoded) throw Error('No custom font')
    const data = Uint8Array.from(Buffer.from(encoded, 'base64'))
    const face = new FontFace(name, data.buffer)
    await face.load()
    if (file) await writeDevice('reader-font', encoded)
    if (active) document.fonts.delete(active)
    document.fonts.add(face)
    active = face
    window.dispatchEvent(new Event('risupost:font'))
}
export function lowContrast(ink: string, paper: string) {
    function luminance(css: string) {
        const numbers = css.match(/[\d.]+/g)?.map(Number) ?? []
        const linear = numbers
            .slice(0, 3)
            .map((v) => (v / 255 <= 0.04045 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4))
        return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722
    }
    const a = luminance(ink),
        b = luminance(paper)
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) < 4.5
}
