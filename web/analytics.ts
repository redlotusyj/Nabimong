// 동의한 사람의 방문만 Google 애널리틱스로 측정한다.
// 주소에는 검색어와 꿈 번호가 들어가므로 실제 주소 대신 화면 이름만 보낸다. 꿈 내용, 태그, 종류, 이메일은 보내지 않는다.
import { h } from './dom.ts';

export type Screen = 'login' | 'signup' | 'reset' | 'verify' | 'password' | 'join' | 'write' | 'edit' | 'calendar' | 'search' | 'dream' | 'settings';
type Method = { method: 'email' | 'google' };
interface Events {
  google_start: undefined; // Google 버튼을 누름
  signup_code_sent: undefined; // 인증번호를 받음
  signup_verified: undefined; // 인증번호를 맞힘
  sign_up: Method;
  login: Method;
  dream_start: undefined; // 새 꿈을 적기 시작함
  dream_save: undefined; // 새 꿈을 저장함
}

const CHOICE = 'analytics';
const YEAR = 365 * 24 * 60 * 60;
let id: string | null = null;
let running = false;
let loaded = false;
let screen: Screen | null = null;
let campaign = campaignOf(location.search);

export function campaignOf(search: string): string {
  const kept = [...new URLSearchParams(search)].filter(([k]) => k.startsWith('utm_'));
  return kept.length ? `?${new URLSearchParams(kept)}` : '';
}

// gtag.js는 배열이 아니라 arguments 객체를 받아야 한다.
function gtag(..._args: unknown[]) {
  (window.dataLayer ??= []).push(arguments);
}

const saved = () => { try { return localStorage.getItem(CHOICE); } catch { return null; } };
export const analyticsReady = () => id !== null;
export const analyticsAllowed = () => saved() === 'yes';

function start() {
  if (!id || running) return;
  running = true;
  (window as unknown as Record<string, unknown>)[`ga-disable-${id}`] = false;
  if (!loaded) {
    loaded = true;
    gtag('consent', 'default', { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'granted' });
    gtag('js', new Date());
    gtag('config', id, {
      send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false,
      cookie_expires: YEAR, cookie_update: false, page_location: `${location.origin}/`, page_title: 'nabimong',
      // Google 로그인에서 돌아온 것을 새 유입으로 세지 않는다.
      ignore_referrer: document.referrer.startsWith('https://accounts.google.com'),
    });
    document.head.append(h('script', { src: `https://www.googletagmanager.com/gtag/js?id=${id}`, async: true }));
  } else gtag('consent', 'update', { analytics_storage: 'granted' });
  if (screen) sendScreen(screen);
}

function stop() {
  running = false;
  if (!id) return;
  (window as unknown as Record<string, unknown>)[`ga-disable-${id}`] = true;
  if (loaded) gtag('consent', 'update', { analytics_storage: 'denied' });
  for (const name of document.cookie.split('; ').map((c) => c.split('=')[0]).filter((n) => n.startsWith('_ga'))) {
    for (const domain of ['', `; Domain=${location.hostname}`]) document.cookie = `${name}=; Path=/; Max-Age=0${domain}`;
  }
}

export function allowAnalytics(yes: boolean) {
  localStorage.setItem(CHOICE, yes ? 'yes' : 'no');
  document.getElementById('measure')?.remove();
  if (yes) start(); else stop();
}

function sendScreen(name: Screen) {
  const where = { page_location: `${location.origin}/${name}${campaign}`, page_title: name };
  campaign = '';
  gtag('set', where);
  gtag('event', 'page_view', where);
}

export function showScreen(name: Screen) {
  screen = name;
  if (running) sendScreen(name);
}

export function track<K extends keyof Events>(name: K, ...[params]: Events[K] extends undefined ? [] : [Events[K]]) {
  if (running) gtag('event', name, params ?? {});
}

export function setUpAnalytics(measurementId: string | null) {
  id = measurementId;
  if (!id) return;
  if (saved() === 'yes') return start();
  if (saved() === 'no') return;
  const button = (yes: boolean, text: string) => h('button', { type: 'button', class: 'quiet', onclick: () => allowAnalytics(yes) }, text);
  document.body.append(h('section', { id: 'measure', 'aria-label': '방문 통계 동의' },
    h('p', {}, '나비몽을 고치는 데 쓸 방문 통계를 모아도 될까요? 본 화면과 누른 단계, 기기 정보가 미국 등의 Google로 전송돼요. 꿈 내용과 이메일은 보내지 않아요. 동의하지 않아도 똑같이 쓸 수 있어요.'),
    h('div', {}, button(false, '동의 안 함'), button(true, '동의')),
    h('a', { class: 'link', href: '/privacy.html#analytics', target: '_blank' }, '자세히 보기')));
}
