# RisuPost · New UI 테마 20종과 프리셋 40개

모든 테마에 **New UI 기본형**과 **테마 전용형**이 있습니다. 두 버전은 같은 색상과 글꼴, 말풍선, 초상 장식을 공유합니다. 배경은 단색이나 옅은 그라데이션을 쓰며, 그림이 있는 경우 **현대 일상 · 오후 네 시**처럼 가장자리에 간단한 선과 실루엣을 둡니다. 그림은 프리셋에 포함되고 글꼴은 기기에 설치된 것을 사용합니다.

| 버전 | 화면 구성 | 저장 위치 |
| --- | --- | --- |
| **[기본형]** | 기존 New UI의 캐릭터 목록, 상단바, 오른쪽 패널, 입력 도구와 휴대폰 내비게이션 유지 | [presets/standard](presets/standard) |
| **[전용형]** | 테마별 사이드바와 대화 이동 방식 사용. 휴대폰에서 왼쪽 위 버튼으로 메뉴 열기 | [presets/themed](presets/themed) |

## 앱에서 비교하고 저장하기

1. **설정 → 디스플레이**에서 **New RisuPost UI 사용**을 켭니다.
2. **현재 테마 프리셋 → New UI 테마**를 엽니다. 같은 그림을 선택한 채 위의 **New UI 기본형**과 **테마 전용형**을 번갈아 누르면 적용 전에 비교할 수 있습니다.
3. 미리보기를 누르면 확대됩니다. 좌우 화살표로 다른 테마를 볼 수 있고, 전용형에서 **메뉴**를 누르면 휴대폰 사이드바가 보입니다. PC에서 디스코드는 **참여자**, Gemini와 GPT는 **홈**을 볼 수 있습니다.
4. **기본형 적용** 또는 **전용형 적용**을 누릅니다. 두 버전을 모두 적용하면 프리셋 목록에 각각 따로 저장됩니다. 예를 들어 **[기본형] Gemini · 오로라**와 **[전용형] Gemini · 오로라**를 각각 수정할 수 있습니다.
5. **현재 테마 프리셋**에서 저장된 항목이나 원래 프리셋을 고르면 해당 설정으로 돌아갑니다. 기본 제공 테마를 다시 적용하면 변경하지 않은 프리셋은 재사용하며, 직접 수정한 프리셋은 남겨 두고 새 사본을 만듭니다.

**설정 → 디스플레이 → New UI 화면 구성**에서는 현재 프리셋의 배치만 바꿀 수도 있습니다. 이 선택은 현재 프리셋에 저장됩니다. 기본형과 전용형을 별도로 보관하려면 갤러리에서 두 버전을 각각 적용하세요.

## 파일로 설치하기

**RisuPost 1.7.1부터** 앱 창에 `.risutheme`, 내보낸 테마 JSON 또는 테마 ZIP 파일을 끌어 놓으면 바로 적용됩니다. 여러 파일을 놓으면 처음 읽은 유효한 테마를 적용하고 나머지도 목록에 저장합니다. 테마 40개를 모두 추가하려면 통합 ZIP 한 개만 놓으세요.

현재 화면을 유지하면서 추가하려면 **설정 → 디스플레이 → 현재 테마 프리셋 → 가져오기**에서 여러 파일을 함께 선택합니다. 나중에 목록에서 원하는 프리셋을 누르세요. ZIP을 풀고 **미리보기.html**을 열면 설치 전에 모양을 비교할 수 있습니다.

파일 이름 끝의 `-standard`는 기본형, `-themed`는 전용형입니다. 전용형은 1.7.1의 **New UI**에서 테마별 화면 구성을 모두 지원합니다. 구버전은 지원하는 배치에 스타일만 적용할 수 있습니다. 프리셋에는 모델이나 API 키가 들어 있지 않습니다.

## 전용형에서 달라지는 점

- **디스코드**에서 왼쪽 캐릭터를 고르고 **# 채널**을 누르면 대화가 열립니다. **텍스트 채널** 옆의 **+**로 새 대화를 만듭니다. 캐릭터 이름을 누르면 전체 목록, 채널 제목을 누르면 [참여자 패널](../../src/lib/NewUI/themes/panels/discord-members.jpg)이 열립니다.
- **[Gemini 홈](../../src/lib/NewUI/themes/panels/gemini-home.jpg)**과 **[GPT 홈](../../src/lib/NewUI/themes/panels/gpt-home.jpg)**에서 캐릭터를 검색하고 최근 대화를 이어 갈 수 있습니다. Gemini는 입력창 아래의 **도구**와 모델 선택, GPT는 입력창의 **+**와 상단 모델 메뉴를 사용합니다. **빠른 답장**은 도구 메뉴에서 다시 펼칠 수 있습니다. 테마를 바꿔도 연결한 모델은 그대로입니다.
- **목차와 노선도**에서 화살표는 이전 또는 다음 대화를 엽니다. **사건철과 탐색기**의 상단 탭은 가까운 대화로 이동합니다. **연락처와 표지**에서는 현재 캐릭터를 다시 누르면 그 캐릭터의 대화 목록이 열립니다.
- 전체 캐릭터 관리, 대화 검색, 설정, 대화별 메뉴는 전용형에서도 사용할 수 있습니다. 대화를 우클릭하거나 옆의 점 세 개를 눌러 고정, 이름 변경 등의 작업을 선택하세요.

## 테마와 미리보기

같은 가상 대화를 PC와 휴대폰 크기로 촬영했습니다. 각 화면은 실제 앱에서 연 예시입니다.

| 테마 | New UI 기본형 | 테마 전용형 | 전용형 화면 구성 |
| --- | --- | --- | --- |
| 01 디스코드 · 라운지 | [파일](presets/standard/01-discord-standard.risutheme) · [PC](../../src/lib/NewUI/themes/preview/discord-standard.jpg) · [폰](../../src/lib/NewUI/themes/preview/discord-standard-phone.jpg) | [파일](presets/themed/01-discord-themed.risutheme) · [PC](../../src/lib/NewUI/themes/preview/discord.jpg) · [폰](../../src/lib/NewUI/themes/preview/discord-phone.jpg) · [메뉴](../../src/lib/NewUI/themes/panels/discord-channels.jpg) | 캐릭터 아이콘 열과 # 채널, 오른쪽 참여자 목록 |
| 02 Gemini · 오로라 | [파일](presets/standard/02-gemini-standard.risutheme) · [PC](../../src/lib/NewUI/themes/preview/gemini-standard.jpg) · [폰](../../src/lib/NewUI/themes/preview/gemini-standard-phone.jpg) | [파일](presets/themed/02-gemini-themed.risutheme) · [PC](../../src/lib/NewUI/themes/preview/gemini.jpg) · [폰](../../src/lib/NewUI/themes/preview/gemini-phone.jpg) · [메뉴](../../src/lib/NewUI/themes/panels/gemini-nav.jpg) | 최근 채팅과 하단 설정, 입력창 안의 도구와 모델 선택 |
| 03 GPT · 포커스 | [파일](presets/standard/03-gpt-standard.risutheme) · [PC](../../src/lib/NewUI/themes/preview/gpt-standard.jpg) · [폰](../../src/lib/NewUI/themes/preview/gpt-standard-phone.jpg) | [파일](presets/themed/03-gpt-themed.risutheme) · [PC](../../src/lib/NewUI/themes/preview/gpt.jpg) · [폰](../../src/lib/NewUI/themes/preview/gpt-phone.jpg) · [메뉴](../../src/lib/NewUI/themes/panels/gpt-nav.jpg) | 채팅 검색과 기록, 상단 모델 메뉴, 한 줄로 시작하는 입력창 |
| 04 중세 판타지 · 왕의 서약 | [파일](presets/standard/04-medieval-standard.risutheme) · [PC](../../src/lib/NewUI/themes/preview/medieval-standard.jpg) · [폰](../../src/lib/NewUI/themes/preview/medieval-standard-phone.jpg) | [파일](presets/themed/04-medieval-themed.risutheme) · [PC](../../src/lib/NewUI/themes/preview/medieval.jpg) · [폰](../../src/lib/NewUI/themes/preview/medieval-phone.jpg) · [메뉴](../../src/lib/NewUI/themes/panels/medieval-nav.jpg) | 방패 문장 아래 로마 숫자 목차와 이전·다음 장 이동 |
| 05 사이버펑크 · 네온 골목 | [파일](presets/standard/05-cyberpunk-standard.risutheme) · [PC](../../src/lib/NewUI/themes/preview/cyberpunk-standard.jpg) · [폰](../../src/lib/NewUI/themes/preview/cyberpunk-standard-phone.jpg) | [파일](presets/themed/05-cyberpunk-themed.risutheme) · [PC](../../src/lib/NewUI/themes/preview/cyberpunk.jpg) · [폰](../../src/lib/NewUI/themes/preview/cyberpunk-phone.jpg) · [메뉴](../../src/lib/NewUI/themes/panels/cyberpunk-nav.jpg) | 캐릭터 아이콘 열 옆의 청록·자홍 교신 목록과 채널 번호 |
| 06 현대 일상 · 오후 네 시 | [파일](presets/standard/06-everyday-standard.risutheme) · [PC](../../src/lib/NewUI/themes/preview/everyday-standard.jpg) · [폰](../../src/lib/NewUI/themes/preview/everyday-standard-phone.jpg) | [파일](presets/themed/06-everyday-themed.risutheme) · [PC](../../src/lib/NewUI/themes/preview/everyday.jpg) · [폰](../../src/lib/NewUI/themes/preview/everyday-phone.jpg) · [메뉴](../../src/lib/NewUI/themes/panels/everyday-nav.jpg) | 친구 바로가기와 마지막 메시지, 시각이 보이는 연락처 목록 |
| 07 현대 판타지 · 이면의 서울 | [파일](presets/standard/07-urban-standard.risutheme) · [PC](../../src/lib/NewUI/themes/preview/urban-standard.jpg) · [폰](../../src/lib/NewUI/themes/preview/urban-standard-phone.jpg) | [파일](presets/themed/07-urban-themed.risutheme) · [PC](../../src/lib/NewUI/themes/preview/urban.jpg) · [폰](../../src/lib/NewUI/themes/preview/urban-phone.jpg) · [메뉴](../../src/lib/NewUI/themes/panels/urban-nav.jpg) | 마법진으로 감싼 캐릭터와 계약 기록, 동료 바로가기 |
| 08 미래 · 해상도시 | [파일](presets/standard/08-future-standard.risutheme) · [PC](../../src/lib/NewUI/themes/preview/future-standard.jpg) · [폰](../../src/lib/NewUI/themes/preview/future-standard-phone.jpg) | [파일](presets/themed/08-future-themed.risutheme) · [PC](../../src/lib/NewUI/themes/preview/future.jpg) · [폰](../../src/lib/NewUI/themes/preview/future-phone.jpg) · [메뉴](../../src/lib/NewUI/themes/panels/future-nav.jpg) | 정거장처럼 이어진 대화 목록과 노선 이동 버튼 |
| 09 디스토피아 · 제7기록국 | [파일](presets/standard/09-dystopia-standard.risutheme) · [PC](../../src/lib/NewUI/themes/preview/dystopia-standard.jpg) · [폰](../../src/lib/NewUI/themes/preview/dystopia-standard-phone.jpg) | [파일](presets/themed/09-dystopia-themed.risutheme) · [PC](../../src/lib/NewUI/themes/preview/dystopia.jpg) · [폰](../../src/lib/NewUI/themes/preview/dystopia-phone.jpg) · [메뉴](../../src/lib/NewUI/themes/panels/dystopia-nav.jpg) | 일련번호가 붙은 문서 대장과 대화 탭 |
| 10 포스트 아포칼립스 · 다시, 봄 | [파일](presets/standard/10-wasteland-standard.risutheme) · [PC](../../src/lib/NewUI/themes/preview/wasteland-standard.jpg) · [폰](../../src/lib/NewUI/themes/preview/wasteland-standard-phone.jpg) | [파일](presets/themed/10-wasteland-themed.risutheme) · [PC](../../src/lib/NewUI/themes/preview/wasteland.jpg) · [폰](../../src/lib/NewUI/themes/preview/wasteland-phone.jpg) · [메뉴](../../src/lib/NewUI/themes/panels/wasteland-nav.jpg) | 사진을 붙인 생존자 명단과 마지막 교신 기록 |
| 11 추리 · 미제 사건철 | [파일](presets/standard/11-detective-standard.risutheme) · [PC](../../src/lib/NewUI/themes/preview/detective-standard.jpg) · [폰](../../src/lib/NewUI/themes/preview/detective-standard-phone.jpg) | [파일](presets/themed/11-detective-themed.risutheme) · [PC](../../src/lib/NewUI/themes/preview/detective.jpg) · [폰](../../src/lib/NewUI/themes/preview/detective-phone.jpg) · [메뉴](../../src/lib/NewUI/themes/panels/detective-nav.jpg) | 색인 탭으로 넘기는 사건철과 대화별 메시지 수 |
| 12 우주 항해 · 궤도의 새벽 | [파일](presets/standard/12-orbit-standard.risutheme) · [PC](../../src/lib/NewUI/themes/preview/orbit-standard.jpg) · [폰](../../src/lib/NewUI/themes/preview/orbit-standard-phone.jpg) | [파일](presets/themed/12-orbit-themed.risutheme) · [PC](../../src/lib/NewUI/themes/preview/orbit.jpg) · [폰](../../src/lib/NewUI/themes/preview/orbit-phone.jpg) · [메뉴](../../src/lib/NewUI/themes/panels/orbit-nav.jpg) | 승무원 아이콘 열과 궤도 초상, 번호별 항해 일지 |
| 13 레트로 PC · 모뎀 시절 | [파일](presets/standard/13-retro-standard.risutheme) · [PC](../../src/lib/NewUI/themes/preview/retro-standard.jpg) · [폰](../../src/lib/NewUI/themes/preview/retro-standard-phone.jpg) | [파일](presets/themed/13-retro-themed.risutheme) · [PC](../../src/lib/NewUI/themes/preview/retro.jpg) · [폰](../../src/lib/NewUI/themes/preview/retro-phone.jpg) · [메뉴](../../src/lib/NewUI/themes/panels/retro-nav.jpg) | 캐릭터 폴더를 펼쳐 대화 파일을 여는 탐색기와 창 탭 |
| 14 일본 만화 · 흑백 연재 | [파일](presets/standard/14-comic-standard.risutheme) · [PC](../../src/lib/NewUI/themes/preview/comic-standard.jpg) · [폰](../../src/lib/NewUI/themes/preview/comic-standard-phone.jpg) | [파일](presets/themed/14-comic-themed.risutheme) · [PC](../../src/lib/NewUI/themes/preview/comic.jpg) · [폰](../../src/lib/NewUI/themes/preview/comic-phone.jpg) · [메뉴](../../src/lib/NewUI/themes/panels/comic-nav.jpg) | 흑백 표지를 두 열로 배치한 연재 목록과 회차 이동 |
| 15 무협 · 강호서간 | [파일](presets/standard/15-wuxia-standard.risutheme) · [PC](../../src/lib/NewUI/themes/preview/wuxia-standard.jpg) · [폰](../../src/lib/NewUI/themes/preview/wuxia-standard-phone.jpg) | [파일](presets/themed/15-wuxia-themed.risutheme) · [PC](../../src/lib/NewUI/themes/preview/wuxia.jpg) · [폰](../../src/lib/NewUI/themes/preview/wuxia-phone.jpg) · [메뉴](../../src/lib/NewUI/themes/panels/wuxia-nav.jpg) | 세로 낙관을 누르면 열리는 인물 목록과 강호 서신함 |
| 16 조선 궁중극 · 화중서 | [파일](presets/standard/16-palace-standard.risutheme) · [PC](../../src/lib/NewUI/themes/preview/palace-standard.jpg) · [폰](../../src/lib/NewUI/themes/preview/palace-standard-phone.jpg) | [파일](presets/themed/16-palace-themed.risutheme) · [PC](../../src/lib/NewUI/themes/preview/palace.jpg) · [폰](../../src/lib/NewUI/themes/preview/palace-phone.jpg) · [메뉴](../../src/lib/NewUI/themes/panels/palace-nav.jpg) | 전통 매듭으로 묶은 초상과 비단 책갈피가 달린 서찰함 |
| 17 고딕 호러 · 장미 예배당 | [파일](presets/standard/17-gothic-standard.risutheme) · [PC](../../src/lib/NewUI/themes/preview/gothic-standard.jpg) · [폰](../../src/lib/NewUI/themes/preview/gothic-standard-phone.jpg) | [파일](presets/themed/17-gothic-themed.risutheme) · [PC](../../src/lib/NewUI/themes/preview/gothic.jpg) · [폰](../../src/lib/NewUI/themes/preview/gothic-phone.jpg) · [메뉴](../../src/lib/NewUI/themes/panels/gothic-nav.jpg) | 아치형 초상과 장미창 아래에서 넘겨 보는 고해록 |
| 18 심해 · 해파리 정원 | [파일](presets/standard/18-abyss-standard.risutheme) · [PC](../../src/lib/NewUI/themes/preview/abyss-standard.jpg) · [폰](../../src/lib/NewUI/themes/preview/abyss-standard-phone.jpg) | [파일](presets/themed/18-abyss-themed.risutheme) · [PC](../../src/lib/NewUI/themes/preview/abyss.jpg) · [폰](../../src/lib/NewUI/themes/preview/abyss-phone.jpg) · [메뉴](../../src/lib/NewUI/themes/panels/abyss-nav.jpg) | 둥근 관측창 모양의 바로가기와 시간순 교신 정보 |
| 19 픽셀 RPG · 별빛 여관 | [파일](presets/standard/19-pixel-standard.risutheme) · [PC](../../src/lib/NewUI/themes/preview/pixel-standard.jpg) · [폰](../../src/lib/NewUI/themes/preview/pixel-standard-phone.jpg) | [파일](presets/themed/19-pixel-themed.risutheme) · [PC](../../src/lib/NewUI/themes/preview/pixel.jpg) · [폰](../../src/lib/NewUI/themes/preview/pixel-phone.jpg) · [메뉴](../../src/lib/NewUI/themes/panels/pixel-nav.jpg) | 두 줄로 펼친 파티 초상과 커서로 표시한 저장 슬롯 |
| 20 아날로그 필름 · 여름의 잔상 | [파일](presets/standard/20-film-standard.risutheme) · [PC](../../src/lib/NewUI/themes/preview/film-standard.jpg) · [폰](../../src/lib/NewUI/themes/preview/film-standard-phone.jpg) | [파일](presets/themed/20-film-themed.risutheme) · [PC](../../src/lib/NewUI/themes/preview/film.jpg) · [폰](../../src/lib/NewUI/themes/preview/film-phone.jpg) · [메뉴](../../src/lib/NewUI/themes/panels/film-nav.jpg) | 가로 사진을 모은 필름띠와 프레임 이동 버튼 |

## 빌드와 검사

저장소 루트에서 아래 명령을 실행합니다.

```sh
pnpm exec vitest run src/lib/NewUI/themes
node --experimental-strip-types themes/new-ui/build.mjs
```

[앱의 디자인 정의](../../src/lib/NewUI/themes/catalog.ts)와 [프리셋 생성 코드](../../src/lib/NewUI/themes/preset.ts)를 공유합니다. 가져오기용 테마는 [presets](presets)에, 다음 결과물은 `build/new-ui-themes/`에 생깁니다.

- `RisuPost-New-UI-Standard-20.zip`에 기본형 20개가 들어 있습니다.
- `RisuPost-New-UI-Themed-20.zip`에 전용형 20개와 추가 화면이 들어 있습니다.
- `RisuPost-New-UI-40.zip`에 두 버전과 비교용 미리보기가 들어 있습니다.
- `gallery.html`은 저장소의 현재 파일을 이용하는 로컬 미리보기입니다.

화면 검증에는 [골든 시험 환경](../../test/golden/README.md)이 필요합니다. 테스트용 서버, Chromium 및 Playwright 경로를 설정하고 `GOLDEN_APPROOT`를 아래 빌드 출력 폴더로 지정합니다. 임시 데이터 폴더와 [샘플 대화](sample.mjs)를 사용합니다.

```sh
node test/golden/harness/build-approot.mjs --ref worktree --out build/new-ui-themes/approot
node --experimental-strip-types themes/new-ui/screens.mjs
node --experimental-strip-types themes/new-ui/screens.mjs --files
```

기본 검사는 갤러리 전환, 원본 배치와 전용 도구, 별도 저장과 수정본 보존, 이전 프리셋 복원을 확인합니다. `--files`는 앱의 가져오기 창으로 40개 파일을 검사합니다. 두 검사 모두 PC와 휴대폰 크기에서 양쪽 화자의 그림 버튼 색상을 편집 버튼과 비교하고, PC에서는 메시지 우클릭 메뉴의 **삽화 생성**까지 확인합니다. 실제로 이미지를 요청하지는 않습니다.

디자인을 수정했다면 새로 빌드한 앱에서 `screens.mjs --write`로 미리보기를 촬영한 다음 앱과 테마 묶음을 다시 빌드하세요. 동기화 중인 폴더에서 파일 쓰기가 지연되면 `RISUPOST_THEME_CAPTURE_DIR`을 임시 폴더로 지정할 수 있습니다. 촬영을 마친 뒤 그 안의 `preview`와 `panels` 폴더를 `src/lib/NewUI/themes`에 복사하세요.
