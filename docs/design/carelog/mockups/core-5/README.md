# Carelog 대표 5화면 시안 (보존본)

**가상 데이터로 만든 시안이다. 제품 반영 승인이 아니다.** 만든 날은 2026-12-23이다.

- 화면: 오늘 일정, 방문 상세, 다음 일정 추가, 고객 목록, 고객 상세.
- **◇ 표시는 승인되지 않은 제안이다.** 제품 기능이나 계약으로 읽지 않는다. "시안 도구"에서 켜야 보인다.
- 현행 계약은 `docs/design/carelog/README.md`다. 시안과 다르면 계약이 이긴다.

## 여는 법

저장소를 받은 상태에서 `index.html`을 브라우저로 연다. 글꼴은 `src/assets/fonts/PretendardVariable.woff2`를 쓴다. 이 폴더만 따로 떼어 내면 기본 글꼴로 보인다. Safari와 Firefox에서는 확인하지 않았다.

## 원본과 다른 점

| 항목   | 원본 ZIP               | 이 보존본                                  |
| ------ | ---------------------- | ------------------------------------------ |
| HTML   | 글꼴을 파일 안에 넣음  | 글꼴을 빼고 저장소 형식에 맞게 줄을 정리함 |
| 그림   | PNG 114장(상태별 포함) | 밝은 화면 대표 12장(WebP로 압축)           |
| 영상   | PC, 모바일             | 모바일 1개(압축)                           |
| 안내문 | `시작.html`            | 이 README                                  |

원본 `Carelog-대표-5화면.zip`은 따로 보관하며 저장소에 넣지 않는다. 원본 ZIP의 sha256:

`6e34252194d4bb19eb7d6ab3dda6af73c1320f7163d0e231cb2ed7bad88aec5d`

Chromium에서 폭 1440과 375, 밝음과 어두움으로 52개 화면을 비교했고 원본과 픽셀이 같았다.

`.gitignore`는 제품 CSS 빌드가 시안을 읽지 않게 하려는 것이다. `index.html`은 Git에 포함돼 있다.

## 파일별 sha256

| 파일                                  | sha256                                                             |
| ------------------------------------- | ------------------------------------------------------------------ |
| `index.html`                          | `60752e092f65e9104cbc917461df5c0874f8b6e721ec01b8a7760bf40e548bb3` |
| `img/customer-mobile.webp`            | `0144ff8a154f29fce5463a8980670a25149b69de4080df06f3fea70b1286dcc9` |
| `img/customer-pc.webp`                | `2e766a6b485d4d39b7d615cc330a2f8739226e3a2088b5e49e07fc7aae4211cc` |
| `img/customers-mobile.webp`           | `40a4c8d5f43a3de4a58b710037baf0654fba45ad6c41698e8dd3d6c866341182` |
| `img/customers-name-only-mobile.webp` | `48006a1e5cddd26c0b35962e45af199958b762ebf1313f56470961bc6c875e3f` |
| `img/customers-name-only-pc.webp`     | `9612f947f098f02e38399f11317ecec7161f9223baf5d8c8c161ec6d795e18c0` |
| `img/customers-pc.webp`               | `37d908daa196c86e69b90857f53790c85410c77e9f970bbc629cceb99e19c21b` |
| `img/next-visit-mobile.webp`          | `e9978c39e05da3686cc148914fb0955f30dafc29add0bf3240b83666e293b088` |
| `img/next-visit-pc.webp`              | `b6392f019cdcbc66c23190ff5593d847c50510072bc7cebb068eec8de390236a` |
| `img/today-mobile.webp`               | `2adfa2a0c6587f2ac7a246a2c4def67156ae782d2ea99ed162187eddbac39835` |
| `img/today-pc.webp`                   | `13fceda8dcdd92491012cb08031fd29c2a7bba3bbc64d1bf09130bfd0f3fb549` |
| `img/visit-mobile.webp`               | `6ee677581c761814522cce558570b16a0790d3027a056878e04fbd930c6d2922` |
| `img/visit-pc.webp`                   | `addf3aef628e4ced29b43c21e2ce54cb020ca3854f932baa06d708155c193548` |
| `video/flow-mobile.mp4`               | `ff530a594ad9940a44d9bac96f1c9d4898b81e54ab12899bbe5e0ea913a926b2` |
