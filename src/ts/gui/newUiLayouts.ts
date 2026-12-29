// These identifiers travel with a theme. Only built-in layouts can be selected.
// "channels" is the original Discord layout and keeps its saved identifier.
export const newUiLayouts = {
    standard: { panel: 'characters', bar: 'standard', ko: '기본 캐릭터 목록', en: 'Character list' },
    channels: { panel: 'channels', bar: 'standard', ko: '텍스트 채널', en: 'Text channels' },
    gemini: { panel: 'assistant', bar: 'assistant', ko: '채팅', en: 'Chats' },
    gpt: { panel: 'assistant', bar: 'assistant', ko: '내 채팅', en: 'Your chats' },
    medieval: { panel: 'book', bar: 'pages', ko: '모험 연대기', en: 'Chronicles' },
    cyberpunk: { panel: 'radio', bar: 'signal', ko: '통신 채널', en: 'Comms' },
    everyday: { panel: 'contacts', bar: 'contact', ko: '채팅', en: 'Chats' },
    urban: { panel: 'party', bar: 'signal', ko: '계약 기록', en: 'Contracts' },
    future: { panel: 'route', bar: 'pages', ko: '노선도', en: 'Route map' },
    dystopia: { panel: 'files', bar: 'tabs', ko: '문서 대장', en: 'Registry' },
    wasteland: { panel: 'contacts', bar: 'contact', ko: '생존자 명단', en: 'Survivors' },
    detective: { panel: 'files', bar: 'tabs', ko: '사건철', en: 'Case files' },
    orbit: { panel: 'radio', bar: 'signal', ko: '항해 일지', en: 'Flight log' },
    retro: { panel: 'tree', bar: 'tabs', ko: '탐색기', en: 'Explorer' },
    comic: { panel: 'shelf', bar: 'pages', ko: '연재 목록', en: 'Series' },
    wuxia: { panel: 'book', bar: 'pages', ko: '강호 서신', en: 'Letters' },
    palace: { panel: 'book', bar: 'pages', ko: '궁중 서찰', en: 'Court letters' },
    gothic: { panel: 'book', bar: 'pages', ko: '고해록', en: 'Confessions' },
    abyss: { panel: 'radio', bar: 'signal', ko: '관측 일지', en: 'Observations' },
    pixel: { panel: 'party', bar: 'signal', ko: '모험 기록', en: 'Adventure log' },
    film: { panel: 'shelf', bar: 'pages', ko: '사진 보관함', en: 'Photo library' },
} as const

export type NewUiLayout = keyof typeof newUiLayouts
export type StoryLayout = Exclude<NewUiLayout, 'standard' | 'channels' | 'gemini' | 'gpt'>

export function normalizeNavigation(value: unknown): NewUiLayout {
    return typeof value === 'string' && Object.hasOwn(newUiLayouts, value) ? value as NewUiLayout : 'standard'
}
