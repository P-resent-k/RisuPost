import { expect, test } from 'vitest'
import { omitImagePayload } from './imageLog'

test('image logs keep generation parameters without storing input or output pixels', () => {
    const body = { input:'hello', parameters:{
        director_reference_images:['face-bytes','costume-bytes'], director_reference_strength_values:[1.2,.9],
        image:'gallery-bytes', reference_image_multiple:['vibe-bytes'], seed:8,
    }, init_images:['webui-bytes'], images:['output-bytes'], data:[{b64_json:'result-bytes'}] }
    const logged = JSON.stringify(body,omitImagePayload)
    expect(logged).not.toContain('bytes')
    expect(JSON.parse(logged)).toMatchObject({ input:'hello', parameters:{
        director_reference_images:['[image omitted]','[image omitted]'],director_reference_strength_values:[1.2,.9], seed:8,
    }})
    expect(body.parameters.image).toBe('gallery-bytes')
})
