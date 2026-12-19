# 사진·영상 메타데이터 클리너

파일을 서버에 올리지 않고 브라우저 안에서만 사진·영상의 GPS·기기·촬영시각 메타데이터를 제거하는 정적 PWA입니다.

- 라이브: https://jjoljjol.github.io/local-meta-cleaner/
- 브랜드: AIorSI
- 언어: 한국어
- 처리 방식: 서버 없음, 정적 GitHub Pages, 데이터는 브라우저 안에서만 처리

## 기능 (설계 기준)

| 기능 | 내용 |
|---|---|
| 로컬 처리 | 100% 브라우저 안에서 처리, 업로드 0 |
| 지원 형식 | JPG·PNG·WebP·HEIC·MP4·MOV |
| 탐지 리포트 | 제거 전/후 항목과 위험 배지 표시 |
| ZIP 다운로드 | 정리된 파일 일괄 저장 |

> 이 저장소는 Phase 0 공통 스캐폴딩 상태입니다. 앱 기능은 Phase 1·2에서 구현합니다.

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

## 개인정보 · 약관

- 개인정보처리방침: [privacy.html](./privacy.html)
- 이용약관: [terms.html](./terms.html)

모든 처리는 브라우저 안에서 이루어지며 파일·위치·입력값을 서버로 보내지 않습니다.

## 라이선스

MIT · [LICENSE](./LICENSE)
