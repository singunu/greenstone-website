# ㈜그린석재 공식 홈페이지

경기 포천 자연석 판석 생산 전문 ㈜그린석재의 홈페이지입니다.
의존성 없는 정적 사이트 + 문의 게시판 API 서버(node 단일 파일)로 구성되어 있습니다.

## 구성

| 경로 | 내용 |
|---|---|
| `index.html` | 홈 — three.js 3D 스크롤 스토리(원석 → 할석 → 마감 → 재단 → 포장 → 건축) |
| `company / production / products / procurement / projects / contact.html` | 콘텐츠 페이지 |
| `procurement.html` | ★ 나라장터 G2B 식별번호 검색기 (클라이언트 필터, `data.js`) |
| `board.html` | 문의 게시판 (공개/비공개 · 비밀번호 열람 · 관리자 답변) — **API 서버 필요** |
| `server.js` | 정적 서빙 + 게시판 API (node 18+, 외부 의존성 없음) |
| `shared/` | 폰트(SUIT · Pretendard, OFL) · three.js r169(MIT) · Lenis(MIT) |

## 실행

```bash
node server.js          # http://localhost:8080
```

시작 로그에 문의 관리자 주소(`/board.html?key=…`)가 출력됩니다.
문의 데이터는 `_data/inquiries.json`에 저장되며 저장소에 커밋되지 않습니다.

## 배포

### 프론트엔드 — GitHub Pages (현재 자동 배포 중)
`main` 브랜치에 푸시하면 GitHub Actions가 Pages로 배포합니다.
정적 호스팅에서는 게시판이 "전화 안내" 폴백으로 표시됩니다(그 외 전 기능 동작).

### 풀스택(게시판 포함) — 아무 node 호스팅
`server.js` 하나면 됩니다. npm install 불필요.

- **Docker**: `docker build -t greenstone . && docker run -p 8080:8080 -v greenstone_data:/app/_data greenstone`
- **Render / Railway 등**: 이 저장소 연결 → Start Command `node server.js` (PORT 환경변수 자동 인식)
- **일반 VM(NHN Cloud 등)**: node 18+ 설치 후 `node server.js`, 리버스 프록시로 80/443 연결
- 문의 데이터(`_data/`)는 디스크에 남으므로 볼륨/백업을 붙여주세요

## 문의

㈜그린석재 · TEL 031-536-9330~1 · FAX 031-536-9332
공장: 경기도 포천시 일동면 청지로 45 / 본점: 강원특별자치도 철원군 갈말읍 명성로 74
