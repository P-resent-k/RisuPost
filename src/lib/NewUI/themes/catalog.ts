import type { ColorScheme } from 'src/ts/gui/colorscheme'
import type { themePreset } from 'src/ts/storage/databaseTypes'

type LocalizedDesign = { name: string, description: string, layout: string }

export interface ThemeDesign {
    id: string
    ko: LocalizedDesign
    en: LocalizedDesign
    color: ColorScheme
    /** Distinct from the primary fill so small text remains readable. */
    voice: string
    reply: string
    lineHeight: number
    width?: themePreset['nodeOnlyStandardChatWidth']
    navigation: NonNullable<themePreset['newUiNavigation']>
}

export const designs: ThemeDesign[] = [
    {
        id: 'discord',
        navigation: 'channels',
        ko: { name: '디스코드 · 라운지', description: '짙은 회색 라운지와 촘촘하게 이어지는 시간 표시 메시지',
            layout: '캐릭터 아이콘 열과 # 채널, 오른쪽 참여자 목록' },
        en: { name: 'Discord · Lounge', description: 'Compact, time-stamped messages in a dark gray lounge',
            layout: 'A character rail, # channels and a member panel' },
        color: {
            type: 'dark', bgcolor: '#313338', darkbg: '#232428', borderc: '#79818e', selected: '#41444c',
            draculared: '#ff8e91', textcolor: '#eff1f5', textcolor2: '#bec3cf', darkBorderc: '#494b53',
            darkbutton: '#3e4148', primary: '#505bd8',
        },
        voice: '#a6d6ff', reply: '#81e0bf', lineHeight: 1.31, width: 'full',
    },
    {
        id: 'gemini', navigation: 'gemini',
        ko: { name: 'Gemini · 오로라', description: '푸른 말풍선과 넓게 펼친 답변, 은은한 그라데이션 입력창',
            layout: '최근 채팅과 하단 설정, 입력창 안의 도구와 모델 선택' },
        en: { name: 'Gemini · Aurora', description: 'Blue prompts, airy responses and a soft gradient focus ring',
            layout: 'Recent chats, settings at the bottom and a two-row composer with tools and a model picker' },
        color: {
            type: 'light', bgcolor: '#ffffff', darkbg: '#f0f4fa', borderc: '#7b8799', selected: '#dce9fc',
            draculared: '#b3261e', textcolor: '#202533', textcolor2: '#535e70', darkBorderc: '#cdd8e6',
            darkbutton: '#e6edf7', primary: '#185abd',
        },
        voice: '#194a83', reply: '#27354b', lineHeight: 1.49,
    },
    {
        id: 'gpt', navigation: 'gpt',
        ko: { name: 'GPT · 포커스', description: '오른쪽 질문과 여백이 넓은 본문, 흑백 입력창',
            layout: '채팅 검색과 기록, 상단 모델 메뉴, 한 줄로 시작하는 입력창' },
        en: { name: 'GPT · Focus', description: 'Right-aligned prompts and a quiet monochrome reading column',
            layout: 'Chat search and history, a header model menu and an expanding composer' },
        color: {
            type: 'dark', bgcolor: '#212121', darkbg: '#171717', borderc: '#858585', selected: '#393939',
            draculared: '#ff918d', textcolor: '#f5f5f5', textcolor2: '#bdbdbd', darkBorderc: '#444444',
            darkbutton: '#303030', primary: '#316c5f',
        },
        voice: '#f5f5f5', reply: '#f5f5f5', lineHeight: 1.51,
    },
    {
        id: 'medieval', navigation: 'medieval',
        ko: { name: '중세 판타지 · 왕의 서약', description: '성채 선화와 금박 양피지, 방패 문장과 밀랍 인장',
            layout: '방패 문장 아래 로마 숫자 목차와 이전·다음 장 이동' },
        en: { name: 'Medieval Fantasy · Royal Oath', description: 'A citadel in pen and ink, gilded parchment, heraldic shields and wax seals',
            layout: 'A heraldic portrait, Roman numerals and chapter navigation' },
        color: {
            type: 'light', bgcolor: '#fbf1d7', darkbg: '#eee0c3', borderc: '#927949', selected: '#e6cfab',
            draculared: '#992720', textcolor: '#302017', textcolor2: '#60452d', darkBorderc: '#c3a674',
            darkbutton: '#e6d2ac', primary: '#792a30',
        },
        voice: '#802526', reply: '#174738', lineHeight: 1.6,
    },
    {
        id: 'cyberpunk', navigation: 'cyberpunk',
        ko: { name: '사이버펑크 · 네온 골목', description: '도쿄 골목의 네온 간판과 여우 홀로그램, 청록·자홍 통신창',
            layout: '캐릭터 아이콘 열 옆의 청록·자홍 교신 목록과 채널 번호' },
        en: { name: 'Cyberpunk · Neon Alley', description: 'Neon signs in a Tokyo alley, a holographic fox and cyan and magenta transmissions',
            layout: 'A contact rail beside numbered cyan and magenta transmissions' },
        color: {
            type: 'dark', bgcolor: '#101125', darkbg: '#090e1b', borderc: '#647b92', selected: '#253451',
            draculared: '#ff89a7', textcolor: '#e9f5ff', textcolor2: '#b0c4df', darkBorderc: '#354169',
            darkbutton: '#1c233e', primary: '#9f256d',
        },
        voice: '#77f6f8', reply: '#ffa4dc', lineHeight: 1.48, width: 'wide',
    },
    {
        id: 'everyday', navigation: 'everyday',
        ko: { name: '현대 일상 · 오후 네 시', description: '구름이 떠 있는 하늘 아래 주고받는 메신저 말풍선',
            layout: '친구 바로가기와 마지막 메시지, 시각이 보이는 연락처 목록' },
        en: { name: 'Slice of Life · Four O’clock', description: 'Messenger bubbles against a neighborhood sky',
            layout: 'Contact shortcuts and a chat list with message previews and times' },
        color: {
            type: 'light', bgcolor: '#f8fbff', darkbg: '#eaf2f7', borderc: '#748c9c', selected: '#d8e7f1',
            draculared: '#ad283a', textcolor: '#233042', textcolor2: '#47596a', darkBorderc: '#c0d4e0',
            darkbutton: '#deecf3', primary: '#235c86',
        },
        voice: '#22436a', reply: '#683c28', lineHeight: 1.43,
    },
    {
        id: 'urban', navigation: 'urban',
        ko: { name: '현대 판타지 · 이면의 서울', description: '도시 위에 열린 빛의 문과 초상을 감싸는 마법진',
            layout: '마법진으로 감싼 캐릭터와 계약 기록, 동료 바로가기' },
        en: { name: 'Urban Fantasy · Seoul Beyond', description: 'A portal above the skyline and portraits framed by magic circles',
            layout: 'A portrait in a magic circle, companion shortcuts and contract records' },
        color: {
            type: 'dark', bgcolor: '#1f1d34', darkbg: '#171729', borderc: '#84779e', selected: '#413757',
            draculared: '#ff9bad', textcolor: '#f6f1ff', textcolor2: '#c5bfdc', darkBorderc: '#4c4466',
            darkbutton: '#322d4b', primary: '#674198',
        },
        voice: '#a1f3dc', reply: '#ffda9e', lineHeight: 1.55,
    },
    {
        id: 'future', navigation: 'future',
        ko: { name: '미래 · 해상도시', description: '해상 철로와 열차 승차권을 닮은 대화창, 유선형 입력창',
            layout: '정거장처럼 이어진 대화 목록과 노선 이동 버튼' },
        en: { name: 'Future · Skyrail', description: 'A coastal railway, ticket-shaped messages and a streamlined composer',
            layout: 'A transit map of conversations with previous and next stops' },
        color: {
            type: 'light', bgcolor: '#f4fbff', darkbg: '#e5f2fa', borderc: '#668a9d', selected: '#cde3f0',
            draculared: '#ad3041', textcolor: '#112e42', textcolor2: '#3d5869', darkBorderc: '#bad5e2',
            darkbutton: '#d4e9f4', primary: '#005a9b',
        },
        voice: '#004f88', reply: '#843213', lineHeight: 1.45, width: 'wide',
    },
    {
        id: 'dystopia', navigation: 'dystopia',
        ko: { name: '디스토피아 · 제7기록국', description: '붉은 검열선과 일련번호가 찍힌 흑백 기록지',
            layout: '일련번호가 붙은 문서 대장과 대화 탭' },
        en: { name: 'Dystopia · Bureau 07', description: 'Serial numbers, redaction bars and a rigid records grid',
            layout: 'A numbered registry with a row of open files' },
        color: {
            type: 'light', bgcolor: '#f3f2ed', darkbg: '#deddd6', borderc: '#77766e', selected: '#cfcec7',
            draculared: '#a32324', textcolor: '#201f1c', textcolor2: '#504f4d', darkBorderc: '#aaa9a0',
            darkbutton: '#d8d7d1', primary: '#ab231f',
        },
        voice: '#901c1c', reply: '#27272b', lineHeight: 1.41, width: 'wide',
    },
    {
        id: 'wasteland', navigation: 'wasteland',
        ko: { name: '포스트 아포칼립스 · 다시, 봄', description: '풀과 덩굴이 자란 폐허, 버려진 버스와 새잎을 끼운 생존 일지',
            layout: '사진을 붙인 생존자 명단과 마지막 교신 기록' },
        en: { name: 'Post-apocalypse · After the Rains', description: 'Ruins overgrown with grass and vines, an abandoned bus and a field journal',
            layout: 'A field roster with taped portraits and the last message received' },
        color: {
            type: 'light', bgcolor: '#f4f2e3', darkbg: '#e1e6d3', borderc: '#6b826b', selected: '#c7d7bb',
            draculared: '#982b24', textcolor: '#253120', textcolor2: '#45523b', darkBorderc: '#a7b499',
            darkbutton: '#d8dfc7', primary: '#3c5836',
        },
        voice: '#20512f', reply: '#74380c', lineHeight: 1.48,
    },
    {
        id: 'detective', navigation: 'detective',
        ko: { name: '추리 · 미제 사건철', description: '서류철 탭과 핀으로 고정한 증언, 줄노트 위의 메모',
            layout: '색인 탭으로 넘기는 사건철과 대화별 메시지 수' },
        en: { name: 'Mystery · Cold Case', description: 'File tabs, pinned statements and ruled notes',
            layout: 'Tabbed case files with a message count for each conversation' },
        color: {
            type: 'light', bgcolor: '#fbf9f2', darkbg: '#e7e2d6', borderc: '#82796c', selected: '#dcd3bf',
            draculared: '#a12629', textcolor: '#28292b', textcolor2: '#575347', darkBorderc: '#c7bfac',
            darkbutton: '#e1d8c3', primary: '#804138',
        },
        voice: '#813425', reply: '#235174', lineHeight: 1.52,
    },
    {
        id: 'orbit', navigation: 'orbit',
        ko: { name: '우주 항해 · 궤도의 새벽', description: '일출을 맞는 행성 가장자리와 우주선의 교신 기록',
            layout: '승무원 아이콘 열과 궤도 초상, 번호별 항해 일지' },
        en: { name: 'Spaceflight · Orbital Dawn', description: 'Time-stamped transmissions at sunrise over a distant planet',
            layout: 'A crew rail, an orbital portrait and numbered flight logs' },
        color: {
            type: 'dark', bgcolor: '#0d1119', darkbg: '#080b11', borderc: '#718094', selected: '#283140',
            draculared: '#ff9a8d', textcolor: '#eef3fa', textcolor2: '#b1becf', darkBorderc: '#394151',
            darkbutton: '#1d2530', primary: '#395b82',
        },
        voice: '#ffcb9f', reply: '#a3d5ff', lineHeight: 1.52, width: 'wide',
    },
    {
        id: 'retro', navigation: 'retro',
        ko: { name: '레트로 PC · 모뎀 시절', description: '입체 버튼과 파란 제목 표시줄이 달린 고전 데스크톱',
            layout: '캐릭터 폴더를 펼쳐 대화 파일을 여는 탐색기와 창 탭' },
        en: { name: 'Retro PC · Dial-up', description: 'Classic desktop windows, bevels and cobalt title bars',
            layout: 'An expandable tree of character folders with tabbed conversations' },
        color: {
            type: 'light', bgcolor: '#f9f9f9', darkbg: '#d8d8d8', borderc: '#727272', selected: '#c3cfe7',
            draculared: '#a10015', textcolor: '#111628', textcolor2: '#424659', darkBorderc: '#969696',
            darkbutton: '#cecece', primary: '#112b88',
        },
        voice: '#122794', reply: '#751876', lineHeight: 1.36, width: 'wide',
    },
    {
        id: 'comic', navigation: 'comic',
        ko: { name: '일본 만화 · 흑백 연재', description: '흑백 초상과 집중선, 사각 지문 칸과 대사 말풍선',
            layout: '흑백 표지를 두 열로 배치한 연재 목록과 회차 이동' },
        en: { name: 'Manga · Black & White', description: 'Monochrome portraits, speed lines, narration panels and speech balloons',
            layout: 'A two-column shelf of monochrome covers with episode controls' },
        color: {
            type: 'light', bgcolor: '#ffffff', darkbg: '#f2f2f2', borderc: '#727272', selected: '#e0e0e0',
            draculared: '#932425', textcolor: '#121212', textcolor2: '#424242', darkBorderc: '#9c9c9c',
            darkbutton: '#e8e8e8', primary: '#191919',
        },
        voice: '#111111', reply: '#242424', lineHeight: 1.5, width: 'wide',
    },
    {
        id: 'wuxia', navigation: 'wuxia',
        ko: { name: '무협 · 강호서간', description: '수묵 산수와 붉은 낙관, 세로로 새긴 이름표',
            layout: '세로 낙관을 누르면 열리는 인물 목록과 강호 서신함' },
        en: { name: 'Wuxia · Letters from Jianghu', description: 'Ink-wash mountains, vertical nameplates and vermilion seals',
            layout: 'A vertical seal for choosing a character and an inbox of letters' },
        color: {
            type: 'light', bgcolor: '#f8f7ef', darkbg: '#e9eae1', borderc: '#72837c', selected: '#d5e0d6',
            draculared: '#a42320', textcolor: '#1d302d', textcolor2: '#4b5e58', darkBorderc: '#bbc8be',
            darkbutton: '#dfe6dc', primary: '#904134',
        },
        voice: '#863527', reply: '#175749', lineHeight: 1.68,
    },
    {
        id: 'palace', navigation: 'palace',
        ko: { name: '조선 궁중극 · 화중서', description: '매화 가지와 전통 매듭, 비단 띠로 여민 궁중 서찰',
            layout: '전통 매듭으로 묶은 초상과 비단 책갈피가 달린 서찰함' },
        en: { name: 'Joseon Court · Palace Letters', description: 'Plum blossoms, decorative knots and court letters tied with silk ribbons',
            layout: 'Knotted portrait cards and a collection of silk-bound letters' },
        color: {
            type: 'light', bgcolor: '#fff7e9', darkbg: '#f1e7d7', borderc: '#8c7861', selected: '#e3d9c6',
            draculared: '#992929', textcolor: '#362e26', textcolor2: '#625043', darkBorderc: '#ccb79c',
            darkbutton: '#ebdcc6', primary: '#265746',
        },
        voice: '#8f2837', reply: '#175446', lineHeight: 1.65,
    },
    {
        id: 'gothic', navigation: 'gothic',
        ko: { name: '고딕 호러 · 장미 예배당', description: '장미창과 뾰족한 아치, 진홍색 선으로 구분한 고백',
            layout: '아치형 초상과 장미창 아래에서 넘겨 보는 고해록' },
        en: { name: 'Gothic Horror · Rose Chapel', description: 'A rose window, pointed arches and confessions divided by crimson rules',
            layout: 'Numbered confessions below an arched portrait and rose windows' },
        color: {
            type: 'dark', bgcolor: '#17131b', darkbg: '#100d12', borderc: '#8d7885', selected: '#392432',
            draculared: '#ff9c9f', textcolor: '#f3ece4', textcolor2: '#cbbcbd', darkBorderc: '#503947',
            darkbutton: '#2b202b', primary: '#8c213e',
        },
        voice: '#ff9cb6', reply: '#f2cd98', lineHeight: 1.62,
    },
    {
        id: 'abyss', navigation: 'abyss',
        ko: { name: '심해 · 해파리 정원', description: '해파리와 둥근 관측창을 닮은 초상, 물빛 대화창',
            layout: '둥근 관측창 모양의 바로가기와 시간순 교신 정보' },
        en: { name: 'Deep Sea · Jellyfish Garden', description: 'Jellyfish, porthole portraits and translucent message panels',
            layout: 'Porthole shortcuts and observation logs with message times' },
        color: {
            type: 'dark', bgcolor: '#081d30', darkbg: '#061829', borderc: '#547f96', selected: '#16435c',
            draculared: '#ff9eaf', textcolor: '#e4f9ff', textcolor2: '#a8ccda', darkBorderc: '#20516b',
            darkbutton: '#13354c', primary: '#00607a',
        },
        voice: '#89f3e7', reply: '#ffc3e5', lineHeight: 1.53, width: 'wide',
    },
    {
        id: 'pixel', navigation: 'pixel',
        ko: { name: '픽셀 RPG · 별빛 여관', description: '도트로 그린 여관과 두툼한 테두리의 대화 상자',
            layout: '두 줄로 펼친 파티 초상과 커서로 표시한 저장 슬롯' },
        en: { name: 'Pixel RPG · Starlight Inn', description: 'A pixel inn and chunky dialogue windows',
            layout: 'A party grid and save slots marked by a pixel cursor' },
        color: {
            type: 'dark', bgcolor: '#1d203e', darkbg: '#12162d', borderc: '#8894c4', selected: '#353d65',
            draculared: '#ff9898', textcolor: '#fff7e2', textcolor2: '#ccd2ed', darkBorderc: '#586189',
            darkbutton: '#323957', primary: '#574596',
        },
        voice: '#ffdb80', reply: '#95f2d2', lineHeight: 1.52, width: 'wide',
    },
    {
        id: 'film', navigation: 'film',
        ko: { name: '아날로그 필름 · 여름의 잔상', description: '필름 가장자리와 인화지에 담은 초상, 주황색 시각 표시',
            layout: '가로 사진을 모은 필름띠와 프레임 이동 버튼' },
        en: { name: 'Analog Film · Summer Afterglow', description: 'Film perforations, printed portraits and orange time stamps',
            layout: 'A contact sheet of landscape prints with frame controls' },
        color: {
            type: 'light', bgcolor: '#fbf8ef', darkbg: '#ece8dc', borderc: '#877968', selected: '#dcd7cb',
            draculared: '#a02c24', textcolor: '#282722', textcolor2: '#534f44', darkBorderc: '#c5bcab',
            darkbutton: '#e5dece', primary: '#934027',
        },
        voice: '#8e391b', reply: '#1f5051', lineHeight: 1.54,
    },
]
