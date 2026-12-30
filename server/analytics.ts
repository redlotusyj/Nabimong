// 바뀐 개인정보처리방침을 7일 전부터 알린 뒤에 측정을 시작한다.
export const ANALYTICS_FROM = Date.parse('2027-01-07T00:00:00+09:00');

// Google 애널리틱스 측정 ID를 돌려준다. 브라우저에 공개되는 값이라 비밀이 아니다.
export function createAnalytics(env: NodeJS.ProcessEnv = process.env, now = Date.now): () => string | null {
  const id = env.GA_MEASUREMENT_ID?.trim() ?? '';
  return () => (/^G-[A-Z0-9]+$/.test(id) && now() >= ANALYTICS_FROM ? id : null);
}
