# RisuPost용 PostCBS

RisuPost 1.7.0부터 사용하는 기본 엔진이다. PostCBS는 RisuPost에서 RapidCBS를 바탕으로 개발한 엔진이다. 기존 설정과 호환되도록 저장된 버전 값은 2로 유지한다. 원본 패키지의 버전은 `@panpka/rapidcbs@0.3.2`로 유지한다. 고급 설정의 프롬프트·생성 탭에서 이전 RapidCBS로 돌아가거나 JavaScript를 선택할 수 있다.

## 원본과 변경분

- 원본은 panpka의 [RapidCBS v0.3.2](https://github.com/panpka/rapidcbs/tree/c366d2839b00ada0d413c44c108cab45a274e377)이다. 기준 커밋은 `c366d2839b00ada0d413c44c108cab45a274e377`이다.
- 원본과 파생 엔진은 GPL-3.0-or-later로 제공한다. [원본 라이선스](./LICENSE.txt)를 함께 보관한다.
- [engine.patch](./engine.patch)는 단일 실행 범위의 호스트 읽기 재사용, RisuPost 플랫폼 정보 전달, 배열·객체 조회와 쓰기 무효화를 추가한다. [indexed.rs](./indexed.rs)는 같은 변수를 재조회할 때 쓰는 인덱스다.
- 앱은 빌드한 [rcbs2.wasm](../../src/ts/parser/rapid/rcbs2.wasm)을 기본으로 불러온다. 브라우저 단독판은 PostCBS WASM과 표시 워커를 오프라인에서도 쓸 수 있도록 저장한다. 기본 앱 빌드에는 Rust 도구나 원본 저장소 연결이 필요 없다. [어댑터](../../src/ts/parser/rapidCbs.ts), [컴파일과 캐시](../../src/ts/parser/rapid/compiled.ts), [표시 워커](../../src/ts/parser/rapid/display.ts)는 앱 소스에 있다.

## 재빌드와 확인

저장소 루트에서 Git, Node.js, Rust와 Cargo를 사용한다. 원본의 최소 Rust 버전은 1.88이다. 포함된 바이너리는 Windows x64, `rustc 1.100.0 (0ef1bc386 2026-11-09)`, `wasm32-unknown-unknown`, `+simd128`, 릴리스 프로필과 원본의 잠금 파일로 빌드했다. 도구 버전이 달라지면 출력 바이트가 달라질 수 있다.

```sh
rustup target add wasm32-unknown-unknown
node tools/rapidcbs/build.mjs --check
```

`--check`는 지정한 원본 태그와 커밋을 대조하고, 작업용 복제본에 변경분을 적용한 뒤 WASM 내보내기 목록과 파일 전체를 비교한다. 앱에 포함된 파일을 갱신할 때만 `--check`를 빼고 실행한다. `RAPIDCBS_SOURCE`로 `v0.3.2` 태그가 있는 로컬 Git 저장소를 지정할 수 있다. Cargo 의존성도 캐시돼 있으면 `CARGO_NET_OFFLINE=true`로 검증할 수 있다.

| 산출물 | 값 |
| --- | --- |
| 크기 | 516,282 B |
| SHA-256 | `a0b586ea9e34ff2d11387b6016c4f74e7068d566b803b6f5f2f7e7e6b8c7c8d9` |

## 동작 비교

```sh
pnpm exec vitest run src/ts/parser/tests/rapidCbs.test.ts src/ts/parser/tests/rapidDisplay.test.ts
node scripts/bench-rapidcbs.mjs
```

두 WASM은 같은 SDK의 인스턴스를 순서대로 사용한다. 비교 스크립트는 출력을 대조한 후 합성 입력의 중앙값과 호스트 호출 수를 표시한다. 앱 내부 측정은 [성능 검증 보고서](../../docs/ko/performance-implementation-1.6.4.md)의 브라우저 시험 절차를 따른다.

## 동작 범위

- 단순 변수와 독립적인 조건·반복문은 변한 조각만 다시 만든다. 동적 표현식은 통째로 실행하며 실제로 읽은 값이 안전하게 확인되는 경우에만 결과를 재사용한다. 쓰기, 날짜, 난수, 실행 예산 지정 등은 결과 재사용에서 제외한다.
- 배열·객체 인덱스는 호출당 최대 8개, 추정 크기 768 KiB까지 만든다. 단일 조회, 잘못된 JSON, 구분자가 들어간 값, 지원하지 않는 문법은 기존 평가 경로를 따른다. 변수 변경 시 해당 인덱스를 폐기한다.
- 화면 전용 워커에는 후보 템플릿과 필요한 변수만 전달한다. 취소·화면 교체 후 이전 결과를 적용하지 않는다. 초기화 실패와 시간 초과 시 워커를 종료하고 30초 뒤 다시 시도한다.
- 초기화 실패나 일반 실행 오류가 발생하면 JavaScript로 처리한다. 기존 깊이·할당 예산 초과는 오류 결과를 유지한다. 성공 전에는 변수 쓰기를 채팅에 반영하지 않는다.
