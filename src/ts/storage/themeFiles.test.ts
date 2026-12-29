import { describe, expect, it } from 'vitest'
import { zipSync, strToU8 } from 'fflate'
import { isDroppedTheme, isThemeDocument, themeEntries } from './themeFiles'

const bytes = strToU8('fixture')
const zip = (entries: string[]) => ({
    name: 'themes.ZIP', data: zipSync(Object.fromEntries(entries.map(name => [name,bytes]))),
})
const asFile = (name: string, data: Uint8Array) => ({
    name, size:data.length, text:async () => new TextDecoder().decode(data),
    arrayBuffer:async () => data.slice().buffer,
} as File)

describe('theme file dispatch', () => {
    it('distinguishes exported and partial themes from character, chat and prompt JSON', async () => {
        for (const doc of [{name:'A',theme:'',guiHTML:''},{customCSS:'.nu-root{}'},{newUiNavigation:'channels'},
            {name:'Light',colorScheme:{type:'light'}}]) {
            expect(isThemeDocument(doc)).toBe(true)
            expect(await isDroppedTheme(asFile('theme.JSON', strToU8(JSON.stringify(doc))))).toBe(true)
        }
        for (const doc of [{name:'A'},{theme:''},{spec:'chara_card_v3',customCSS:''},
            {first_mes:'Hello',customCSS:''},{promptTemplate:[],customCSS:''},{type:'risuChat',colorScheme:{}},[],null]) {
            expect(isThemeDocument(doc)).toBe(false)
        }
        expect(await isDroppedTheme(asFile('bad.json',bytes))).toBe(false)
    })
    it('keeps package order, ignores hidden metadata and refuses non-theme ZIPs', async () => {
        const group = zip(['README.md','__MACOSX/._a.risutheme','folder/01.RISUTHEME','.hidden/ignore.risutheme','02.risutheme','preview.png'])
        expect(await isDroppedTheme(asFile(group.name,group.data))).toBe(true)
        expect(themeEntries(group).map(f => f.name)).toEqual(['folder/01.RISUTHEME','02.risutheme'])
        expect(() => themeEntries(zip(['readme.txt','card.json']))).toThrow(/No/)
        expect(await isDroppedTheme(asFile('other.zip',zip(['a.js']).data))).toBe(false)
        expect(await isDroppedTheme(asFile('broken.zip',bytes))).toBe(false)
    })
    it('checks limits before expanding theme members', () => {
        expect(() => themeEntries(zip(Array.from({length:257},(_,i) => i+'.risutheme')))).toThrow(/256/)
        const bomb = zip(['small.risutheme'])
        const view = new DataView(bomb.data.buffer)
        const centralOffset = view.getUint32(bomb.data.length - 6,true)
        view.setUint32(centralOffset + 24, 64*1024*1024 + 1, true)
        expect(() => themeEntries(bomb)).toThrow(/64 MiB/)
    })
})
