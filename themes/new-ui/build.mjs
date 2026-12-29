// From the repository root: node --experimental-strip-types themes/new-ui/build.mjs
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { designs } from '../../src/lib/NewUI/themes/catalog.ts'
import { presetFile, previewName, themeFields, variantNames, variants } from '../../src/lib/NewUI/themes/preset.ts'
import { packTheme } from '../pack.mjs'

const dir = import.meta.dirname
const source = path.resolve(dir, '../../src/lib/NewUI/themes')
const output = path.resolve(dir, '../../build/new-ui-themes')
const read = name => readFileSync(path.join(source, name), 'utf8')
const files = { './base.css': read('base.css'), './standard.css': read('standard.css') }
for (const asset of readdirSync(path.join(source, 'art'))) files['./art/' + asset] = read('art/' + asset)

// Builds before the gallery already have the standard renderer, but lack
// its rp-turn* class names. Constrain legacy selectors to the direct children
// of the native message. Never match utilities in a character's own HTML.
const frame = '.nodeonly-standard .risu-chat[data-chat-index] > div'
const turn = frame + ' > .bg-bgcolor'
const legacy = {
    '.rp-turn-frame': frame,
    '.rp-turn': turn,
    '.rp-turn-head': turn + ' > .mb-4',
    '.rp-turn-body': turn + ' > .leading-relaxed',
    '.rp-turn-foot': turn + ' > .border-t',
    '.rp-turn-info': turn + ' > .border-t > .min-w-0',
    '.rp-turn-tools': turn + ' > .border-t > .ml-auto',
}

const template = readFileSync(path.join(dir, 'gallery.template.html'), 'utf8')
const data = new Map()
mkdirSync(output, { recursive: true })
for (const variant of variants) {
    mkdirSync(path.join(dir, 'presets', variant), { recursive: true })
    for (const [index, design] of designs.entries()) {
        files['./' + design.id + '.css'] = read(design.id + '.css')
        const preset = themeFields(design, files, 'ko', variant)
        preset.customCSS = preset.customCSS.replace(/\.rp-turn(?:-[\w-]+)?\b/g, hook => {
            if (!legacy[hook]) throw Error('Missing compatibility selector for ' + hook)
            return `:is(${hook}, :where(${legacy[hook]}))`
        })
        const file = 'presets/' + variant + '/' + presetFile(index, design.id, variant)
        const packed = await packTheme(preset)
        writeFileSync(path.join(dir, file), packed)
        data.set(file, packed)
    }
}

function bundle(included, suffix) {
    const both = included.length === variants.length
    const label = both ? '기본형과 전용형' : variantNames.ko[included[0]]
    const archive = {}
    const guide = [
        'RisuPost · New UI ' + label + '  /  ' + designs.length * included.length + '개 프리셋', '',
        '압축을 풀고 미리보기.html을 열면 PC와 휴대폰 화면을 볼 수 있습니다.',
        '설정 → 디스플레이에서 New RisuPost UI 사용을 켭니다.',
        '1.7.1부터 .risutheme 또는 테마 ZIP을 앱 창에 끌어다 놓으면 첫 번째 유효한 테마를 적용하고 나머지도 저장합니다.',
        '현재 테마 프리셋 → 가져오기에서 여러 파일을 함께 선택하면 화면을 바꾸지 않고 목록에 추가할 수 있습니다.',
        '목록에서 원래 프리셋을 누르면 이전 설정으로 돌아갑니다.', '',
        ...included.map(v => v === 'standard'
            ? 'presets/standard  ·  기본형은 New UI의 캐릭터 목록과 상단바, 입력 도구를 유지합니다.'
            : 'presets/themed  ·  전용형은 테마별로 사이드바와 대화 도구의 배치가 달라집니다.'),
        ...(included.includes('themed') ? [
            '전용형은 RisuPost 1.7.1의 New UI에서 모든 화면 구성을 지원합니다.',
            '구버전에서는 지원하는 기본 배치에 테마 스타일이 적용됩니다.',
            'Gemini와 GPT는 화면 디자인입니다. 연결된 AI 모델은 바뀌지 않습니다.',
        ] : []), '',
    ]

    function picture(file, alt, width, height) {
        archive[file] ??= readFileSync(path.join(source, file))
        return `<a href="${file}"><img src="${file}" alt="${alt}" width="${width}" height="${height}" loading="lazy"></a>`
    }
    function panels(id) {
        const discord = id === 'discord'
        const home = id === 'gemini' || id === 'gpt'
        const extra = discord ? picture('panels/discord-members.jpg', 'PC 참여자 패널', 1480, 760)
            : home ? picture('panels/' + id + '-home.jpg', 'PC 홈', 1100, 720) : ''
        const drawer = picture('panels/' + id + (discord ? '-channels' : '-nav') + '.jpg', '휴대폰 메뉴', 390, 844)
        const title = discord ? '참여자 패널과 채널 목록' : home ? '홈과 휴대폰 메뉴' : '휴대폰 메뉴'
        return `<details><summary>${title} 보기</summary>
            <div class="${extra ? 'pair' : 'drawer'}">${extra}${drawer}</div></details>`
    }
    const preview = designs.map((d, i) => {
        const number = String(i + 1).padStart(2, '0')
        const rows = included.map(v => {
            const file = 'presets/' + v + '/' + presetFile(i, d.id, v)
            const name = d.ko.name + ' · ' + variantNames.ko[v]
            const desktop = picture('preview/' + previewName(d.id, v), name + ' PC', 1100, 720)
            const phone = picture('preview/' + previewName(d.id, v, true), name + ' 휴대폰', 390, 844)
            guide.push(number + '  ' + name + '   ·   ' + file)
            if (!data.has(file)) throw Error('Missing preset ' + file)
            archive[file] = data.get(file)
            return `<div data-variant="${v}">
                <header><h3>${variantNames.ko[v]}</h3><a href="${file}" download>${file.split('/').at(-1)}</a></header>
                <p>${v === 'standard' ? d.ko.description : d.ko.layout}</p>
                <div class="pair">${desktop}${phone}</div>
                ${v === 'themed' ? panels(d.id) : ''}
            </div>`
        })
        return `<section id="${d.id}"><h2><span>${number}</span> ${d.ko.name}</h2>${rows.join('\n')}</section>`
    })
    const page = template
        .replaceAll('{{count}}', String(designs.length))
        .replaceAll('{{version}}', label)
        .replaceAll('{{total}}', String(designs.length * included.length))
        .replace('<!-- variant selector -->', both ? `<fieldset>
            <legend>화면 구성</legend>
            <label><input type="radio" name="view" value="both" checked>두 버전 비교</label>
            <label><input type="radio" name="view" value="standard">기본형</label>
            <label><input type="radio" name="view" value="themed">전용형</label>
        </fieldset>` : '')
        .replace('<!-- navigation -->', designs.map((d, i) =>
            `<a href="#${d.id}">${String(i + 1).padStart(2, '0')} ${d.ko.name.split(' · ')[0]}</a>`).join('\n'))
        .replace('<!-- themes -->', preview.join('\n'))
    archive['미리보기.html'] = strToU8(page)
    archive['사용법.txt'] = strToU8('\uFEFF' + guide.join('\r\n') + '\r\n')
    const zip = 'RisuPost-New-UI-' + suffix + '.zip'
    writeFileSync(path.join(output, zip), zipSync(archive, { level: 6, mtime: new Date(2020, 0, 1) }))
    console.log('Built', zip, 'with', designs.length * included.length, 'presets')
    if (both) {
        writeFileSync(path.join(output, 'gallery.html'), page
            .replaceAll('"preview/', '"../../src/lib/NewUI/themes/preview/')
            .replaceAll('"panels/', '"../../src/lib/NewUI/themes/panels/')
            .replaceAll('"presets/', '"../../themes/new-ui/presets/'))
    }
}

bundle(['standard'], 'Standard-' + designs.length)
bundle(['themed'], 'Themed-' + designs.length)
bundle(variants, String(designs.length * variants.length))
