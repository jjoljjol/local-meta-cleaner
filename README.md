# 사진·영상 메타데이터 클리너 · Photo & Video Metadata Cleaner

파일을 **서버에 올리지 않고** 브라우저 안에서만 사진·영상의 GPS·기기·촬영시각 메타데이터를 제거하고, 제거 전/후 리포트와 ZIP을 내려주는 정적 PWA입니다.

- 라이브: https://jjoljjol.github.io/local-meta-cleaner/
- 브랜드: AIorSI
- 언어: 한국어 / English (페이지 내 언어 토글, `?lang=ko` / `?lang=en`)
- 처리 방식: 서버 없음, 정적 GitHub Pages, 100% 브라우저 안에서 처리 (업로드 0)
- 버전: 0.2.2 (MVP · Phase 1-4)

## 기능

| 기능 | 내용 |
|---|---|
| 입력 | 드래그&드롭 / 파일 선택 / 폴더 선택, 파일 수 고정 한도 없음(브라우저 메모리 한도 내) |
| 지원 형식 | JPG · PNG · WebP · HEIC / MP4 · MOV (GIF·기타는 탐지만) |
| 제거 방식 | 바이트 수준 세그먼트·청크·박스 제거. **재인코딩 없음 → 화질 손실 0** |
| JPEG | APP1(EXIF/XMP)·APP11(C2PA JUMBF)·APP13(IPTC)·COM 제거. EXIF Orientation(태그 274)이 2~8이면 최소 EXIF APP1로 유지하고 리포트에 표시. 1이거나 없으면 APP1을 넣지 않음. ICC(APP2)는 기본 유지, 옵션으로 제거 |
| PNG | `tEXt`/`iTXt`/`zTXt`/`eXIf`/`tIME`/`caBX` 청크 제거 + 남긴 청크 CRC 재계산 |
| WebP | RIFF `EXIF`/`XMP `/`C2PA` 청크 제거, `VP8X` 플래그 정리, RIFF 크기 보정. `ICCP`는 기본 유지 |
| HEIC | `meta/iinf/iloc`로 Exif·XMP·C2PA·ICC 아이템과 ICC `colr` 프로필을 찾아 **제자리에서 0으로 덮어쓰기**(구조 유지). `removeC2PA`·`removeICC` 옵션 반영. 안전하게 지울 수 없으면 "EXIF 표시만"으로 정직하게 보고 |
| MP4/MOV | `moov/udta`(©xyz GPS·©mak/©mod/©day 등)·`moov/meta`·최상위 `meta`/`udta`·XMP `uuid`·C2PA JUMBF(`uuid`) 제거, `mvhd`/`tkhd`/`mdhd` 생성·수정 시각 0 처리, **`stco`/`co64`/`tfhd`/`trun`·`sidx`·`tfra` 오프셋 재계산**으로 재생 유지. 보정이 확실하지 않은 fMP4는 깨뜨리지 않고 원본을 그대로 돌려주며 "메타를 제거하지 못했습니다(재생 보존 우선)"로 보고 |
| 탐지 리포트 | 파일별 형식·전/후 크기, 찾은 항목(GPS·기기·일련번호·촬영시각·소프트웨어·저작권·C2PA·ICC·IPTC·XMP·주석), 위험 배지(높음 GPS / 중간 기기·시각 / 낮음 기타), 제거 N개·유지 N개 |
| C2PA | 탐지해 "제작 이력 서명" 표시. 제거 기본값 ON, 옵션으로 유지 + "출처 증명이 필요한 파일은 남겨 두세요" 안내 |
| 다운로드 | 개별 다운로드 + ZIP(자체 store 방식 ZIP 작성기, UTF-8 파일명). 파일명 `원본명_clean.ext`, 충돌 시 `(2)`, `(3)` |
| 정직한 고지 | SynthID·플랫폼 자체 AI 라벨·워터마크는 제거하지 않음. 프라이버시(위치·신원) 중심 포지셔닝 |
| 프라이버시 | "100% in your browser — 0 upload" 배지. 앱 로직에 `fetch`/`XMLHttpRequest` 없음. 첫 방문 뒤 오프라인(PWA) 동작 |
| PWA | `manifest.webmanifest` + `sw.js` network-first 캐시(`aiorsi-local-meta-cleaner-v0.2.2`), 오프라인 시 캐시·`index.html` fallback |
| SEO | canonical·hreflang(ko/en/x-default)·OG·JSON-LD(WebApplication/FAQPage/HowTo)·robots.txt·sitemap.xml |
| 광고 자리 | AdSense 메타·스크립트 없음. 숨김 광고 placeholder 3곳(`below-summary`, `below-report`, `below-content`)만 유지 |

### 제거하지 않는 것 (비범위)

- SynthID·플랫폼 자체 AI 라벨·픽셀/영상 데이터 안의 워터마크
- 얼굴 모자이크, 클라우드 저장, 계정·결제, 대용량 유료 기능

## 엔진 (DOM 없는 순수 함수 · 외부 런타임 의존성 0)

파서·제거기·리포트·ZIP 모두 **자체 구현**입니다. 외부 파서 라이브러리·CDN 을 쓰지 않으므로 라이선스 고지나 `vendor/` 고정이 필요 없습니다.

| 파일 | 역할 |
|---|---|
| `tiff-core.js` | TIFF/EXIF 파서 (IFD0·Exif IFD·GPS IFD, LE/BE) |
| `exif-core.js` | JPEG·PNG·WebP 세그먼트/청크 파서·분석·무손실 제거, GIF 탐지 |
| `bmff-core.js` | ISO BMFF(MP4/MOV/HEIC) 박스 파서·분석·제거, 오프셋 재계산 |
| `report-core.js` | 형식 판별, 제거 전/후 리포트(`processFile`), 파일명 충돌 처리, 요약, 바이트 표기 |
| `zip-core.js` | CRC32 + ZIP 작성기 (store 방식, UTF-8 이름) |
| `i18n.js` | EN/KR 문구 사전과 언어 감지 |
| `app.js` | UI 연결(드래그&드롭·목록·리포트 카드·다운로드) |

테스트용 바이트 빌더는 `fixtures-image.js` / `fixtures-bmff.js` 에 있습니다(브라우저 E2E에서도 재사용).

## 완료 기준 대응 테스트 (`node --test`)

- JPG/PNG/WebP: 제거 후 재파싱 시 메타 0, 픽셀 동일(IDAT/스캔 데이터 바이트 동일, PNG CRC 재계산 검증), ICC 옵션 유지/제거
- MP4/MOV: GPS(`©xyz`)·기기·시각·C2PA 제거 후 `stco`/`co64` 오프셋이 이동한 `mdat` 페이로드를 정확히 가리킴, 길이(timescale/duration) 필드 유지, 생성시각 0
- HEIC: Exif·XMP 아이템 제자리 덮어쓰기(파일 크기 동일, 재분석 시 메타 0), 안전하지 않으면 detect-only
- 리포트·파일명 충돌·ZIP 구조·EN/KR 문구 키 일치·`fetch`/XHR 부재·실명/이메일 부재

## 실행

빌드가 필요 없습니다. 정적 서버로 엽니다.

```bash
python3 -m http.server 8080
# 브라우저에서 http://localhost:8080/ 열기
```

## 테스트

```bash
node --test
```

## 라이선스

MIT · [LICENSE](./LICENSE). 외부 런타임 라이브러리 없음.

## 개인정보 · 약관

- 개인정보처리방침: [privacy.html](./privacy.html)
- 이용약관: [terms.html](./terms.html)
