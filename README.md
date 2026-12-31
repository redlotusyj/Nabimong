# 나비몽 (Nabimong)

Dream Diary

눈 뜨자마자 적고, 달력과 검색으로 다시 찾는 꿈 기록 웹앱. Node 24 이상이 필요합니다.

```bash
npm install
npm start            # 이 맥에서만: http://localhost:4477
npm run start:wifi   # 같은 와이파이의 아이폰에서도 접속
npm test             # 타입 검사와 자동 테스트
```

TypeScript로 되어 있습니다. 서버(`server/`)는 Node가 바로 실행하고, 화면(`web/`)은 켤 때 `public/*.js`로 변환됩니다.
화면 코드를 고쳤다면 `npm run build` 후 새로고침하세요. 서버와 화면이 함께 쓰는 타입은 `shared/types.d.ts`에 있습니다.

`start:wifi`는 암호화되지 않은 HTTP입니다. 집처럼 믿을 수 있는 와이파이에서만 쓰세요.

## 인증 메일

`.env.example`을 `.env`로 복사하고 Gmail 주소와 앱 비밀번호를 채우면 인증번호가 메일로 갑니다.
비워 두면 서버를 켠 터미널에 인증번호가 표시됩니다.

## 데이터

맥에서 켜면 계정, 꿈, 이미지가 모두 `data/pg/`에 저장됩니다. 서버를 끄고 `data/` 폴더를 통째로 복사하면 백업입니다.
Node 안에서 도는 Postgres(PGlite)라서 인터넷에 올렸을 때 쓰는 Supabase와 같은 SQL로 동작합니다. 두 곳의 기록은 서로 이어지지 않습니다.

## 인터넷에 올리기

[DEPLOY.md](DEPLOY.md)를 보세요.

## 해몽 사전

`dictionary/dreams.json`의 한 줄이 해몽 하나입니다. 고친 뒤 서버를 다시 켜면 반영됩니다.

| 항목 | 뜻 |
| --- | --- |
| `tone` | `good`, `neutral`, `bad` |
| `nouns` | 조사까지 알아서 인식하는 명사 |
| `stems` | 활용하는 말의 앞부분 (예: `쫓기`, `쫓겼`) |
| `phrases` | 문장에서 찾을 정규식 |
| `not` | 앞뒤 단어까지 봤을 때 제외할 정규식 |
| `variants` | 같은 문장에 `when`이 있으면 대신 보여 줄 구체적인 풀이 |
| `group` | 같은 값을 가진 해몽은 하나만 표시 |
| `more` | 해몽 사전 페이지에만 보이는 긴 풀이. `title`과 `text`의 목록이고, 있으면 사전 첫 화면의 많이 찾는 꿈에도 나옴 |

연예인 성씨는 `dictionary/celebrities.json`에 있습니다. `names`는 첫 글자가 성인 이름, `stage`는 활동명과 본명의 성, `ambiguous`는 일상어와 겹쳐 "가수 비"처럼 직업과 함께 적었을 때만 인식하는 이름입니다.

사전의 해몽은 로그인 없이 볼 수 있는 해몽 사전(`/dream`, `/dream/snake`)으로도 공개됩니다. `npm run build`가 `scripts/build-dictionary.ts`로 `public/dream/`과 `public/sitemap.xml`을 만드니, 해몽을 고치면 페이지도 함께 바뀝니다. `id`가 주소가 되므로 이미 있는 해몽의 `id`는 바꾸지 마세요.

전통 해몽에서 흔히 알려진 풀이를 바탕으로 새로 쓴 내용이며, 특정 해몽 DB를 가져온 것이 아닙니다.

## 약관과 개인정보처리방침

`public/terms.html`과 `public/privacy.html`에 있고, 설정·로그인·가입 화면에서 열립니다. 수집하는 정보, 보관 기간, 외부 업체(Vercel, Supabase, Resend, Google)가 바뀌면 방침의 내용과 시행일도 함께 고칩니다.

## 버전 기록

바뀐 점은 [CHANGELOG.md](CHANGELOG.md)에 버전별로 적습니다. 배포할 때마다 함께 고치면 설정 화면의 업데이트 기록에도 나오고, main에 올리면 [GitHub 릴리스](https://github.com/redlotusyj/Nabimong/releases)도 자동으로 만들어집니다.
