/** NovelAI and SD WebUI carry bare base64 strings, without the data URI
 * prefix handled by the text log. Keep settings and counts, never a photo. */
export function omitImagePayload(key: string, value: unknown) {
    if (Array.isArray(value) && ['director_reference_images', 'reference_image_multiple', 'init_images', 'images'].includes(key)) {
        return value.map(() => '[image omitted]')
    }
    if (typeof value === 'string' && (key === 'image' || key === 'mask' || key === 'b64_json' || value.startsWith('data:image/'))) {
        return '[image omitted]'
    }
    return value
}
