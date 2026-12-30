# 인터넷에 올리기 (Vercel + Supabase)

앱은 Vercel에서 돌고, 계정·꿈·이미지는 Supabase의 Postgres에 저장됩니다.
비밀번호가 들어가는 값은 Vercel 설정 화면에만 넣고, 코드나 채팅에는 남기지 마세요.

## 1. Supabase

1. 새 프로젝트를 만듭니다. 지역은 **Seoul (ap-northeast-2)** 을 고르고, DB 비밀번호는 영문과 숫자로만 길게 정해 보관합니다.
2. **SQL Editor**에 [`db/schema.sql`](db/schema.sql) 내용을 모두 붙여 넣고 실행합니다.
3. 위쪽 **Connect**에서 **Transaction pooler** 주소(포트 6543)를 복사하고, `[YOUR-PASSWORD]`를 DB 비밀번호로 바꿉니다. 이것이 `DATABASE_URL`입니다.

## 2. Gmail 앱 비밀번호

2단계 인증을 켠 뒤 https://myaccount.google.com/apppasswords 에서 만듭니다.

## 3. Vercel

1. **Add New → Project**에서 GitHub의 `Nabimong`을 가져옵니다. 빌드 설정은 `vercel.json`에 있으니 바꾸지 않습니다.
2. **Environment Variables**에 넣고 배포합니다.

| 이름 | 값 |
| --- | --- |
| `DATABASE_URL` | 1번에서 만든 주소 |
| `SMTP_USER` | 보내는 Gmail 주소 |
| `SMTP_PASS` | Gmail 앱 비밀번호 |
| `DATABASE_CA` | (선택, 권장) Supabase의 Database Settings → SSL Configuration에서 받은 인증서 파일 내용. 넣으면 접속한 DB가 진짜 Supabase인지까지 확인합니다. 없으면 암호화만 합니다. |

값을 나중에 바꾸면 **Redeploy**를 해야 반영됩니다.

## 4. 도메인

1. Vercel 프로젝트의 **Settings → Domains**에 `nabimong.kr`과 `www.nabimong.kr`을 추가합니다.
2. 화면에 나오는 A 레코드(`@`)와 CNAME 레코드(`www`)를 가비아 DNS 설정에 넣습니다. 같은 호스트의 기존 레코드는 지웁니다.

## 5. 인증 메일을 내 도메인 주소로 보내기 (선택)

Gmail 대신 [Resend](https://resend.com)로 `noti@nabimong.kr`에서 보냅니다. 무료 요금제는 하루 100통, 한 달 3,000통까지입니다.

1. Resend의 **Domains**에 `nabimong.kr`을 추가하고, 화면에 나오는 DNS 레코드를 가비아에 넣어 인증(Verified)을 받습니다.
2. **API Keys**에서 보내기 권한(Sending access)만 있는 키를 만듭니다.
3. Vercel 환경 변수를 아래처럼 바꾸고 **Redeploy**합니다. 도메인 인증 전에 바꾸면 메일이 나가지 않습니다.

| 이름 | 값 |
| --- | --- |
| `SMTP_HOST` | `smtp.resend.com` |
| `SMTP_USER` | `resend` |
| `SMTP_PASS` | Resend API 키 |
| `MAIL_FROM` | `noti@nabimong.kr` |

보내기 전용 주소라, 이 주소로 온 답장은 받을 수 없습니다.

## 6. Google 로그인 (선택)

[Google Cloud Console](https://console.cloud.google.com/auth/overview)에서 만듭니다.

1. 새 프로젝트 `nabimong`을 만들고 **Google 인증 플랫폼**을 시작합니다. 앱 이름은 `나비몽`, 대상은 **외부**입니다.
2. **브랜딩**에 홈페이지 `https://nabimong.kr`, 개인정보처리방침 `https://nabimong.kr/privacy.html`, 약관 `https://nabimong.kr/terms.html`, 승인된 도메인 `nabimong.kr`을 넣습니다.
3. **대상**에서 **앱 게시**를 누릅니다. 테스트 상태로 두면 등록한 사람만 로그인할 수 있습니다.
4. **클라이언트 → 클라이언트 만들기**에서 **웹 애플리케이션**을 고르고, 승인된 리디렉션 URI에 `https://nabimong.kr/api/google/callback`을 넣습니다. 맥에서도 쓰려면 `http://localhost:4477/api/google/callback`도 넣습니다.
5. 클라이언트 ID와 보안 비밀번호를 Vercel 환경 변수에 넣고 **Redeploy**합니다. 둘 다 있어야 버튼이 보입니다.

| 이름 | 값 |
| --- | --- |
| `GOOGLE_CLIENT_ID` | 클라이언트 ID |
| `GOOGLE_CLIENT_SECRET` | 클라이언트 보안 비밀번호 |

## 7. 방문 통계 (선택)

Google 애널리틱스(GA4)로 방문자 수와 가입·꿈 적기 퍼널을 봅니다. 이용자가 동의한 경우에만 측정합니다.

1. [analytics.google.com](https://analytics.google.com)에서 속성을 만들고, 시간대는 대한민국으로 고릅니다. 웹 데이터 스트림의 주소는 `https://nabimong.kr`입니다.
2. 스트림의 **향상된 측정을 끕니다.** 켜 두면 찾기 화면의 검색어가 든 주소를 Google이 스스로 읽어 갈 수 있습니다.
3. 데이터 보관 기간은 14개월로 고르고, **새 사용자 활동 발생 시 재설정**을 끕니다. 켜 두면 14개월보다 오래 남습니다. Google 신호 데이터는 켜지 않습니다. 개인정보처리방침에 이렇게 적혀 있습니다.
4. 측정 ID(`G-`로 시작)를 Vercel의 `GA_MEASUREMENT_ID`에 넣고 다시 배포합니다.

새 방침의 시행일(`server/analytics.ts`의 `ANALYTICS_FROM`) 전에는 ID를 넣어도 측정하지 않습니다.

퍼널은 GA의 **탐색 → 유입경로 탐색 분석**에서 아래 이벤트를 차례로 넣어 만듭니다.

| 퍼널 | 단계 |
| --- | --- |
| 이메일 가입 | `page_view`(페이지 제목 `signup`) → `signup_code_sent` → `signup_verified` → `sign_up` |
| Google 가입 | `google_start` → `page_view`(페이지 제목 `join`) → `sign_up` |
| 첫 기록 | `sign_up` → `dream_start` → `dream_save` |

## DB 모양이 바뀌었을 때

`db/schema.sql`이 바뀐 버전을 올릴 때는 SQL Editor에서 파일 전체를 다시 실행합니다. 기존 기록은 지워지지 않습니다.

## 문제가 생기면

- **"서버 설정이 아직 끝나지 않았어요"**: 괄호 안의 환경 변수가 빠졌습니다.
- **"서버에 문제가 생겼어요"**: Vercel의 **Logs**를 봅니다. `relation "users" does not exist`는 1-2번을 하지 않은 것이고, `password authentication failed`는 DB 비밀번호가 틀린 것입니다.
- 무료 Supabase 프로젝트는 일주일 동안 쓰지 않으면 멈춥니다. Supabase 화면에서 다시 켜면 기록은 그대로 있습니다.
