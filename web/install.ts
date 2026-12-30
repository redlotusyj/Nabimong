// 휴대폰 홈 화면에 나비몽을 추가하는 안내.
// 안드로이드 크롬은 버튼으로 바로 추가할 수 있고, 아이폰은 그런 기능이 없어 순서를 알려 준다.
import { h } from './dom.ts';

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}
export type Way = 'button' | 'ios' | 'android' | 'inapp' | null;

const HIDDEN = 'install-tip';
let offer: InstallPrompt | null = null;
let added = false;
let repaint = () => {};

// 아이패드의 사파리는 스스로를 맥이라고 알린다.
export const isIOS = (ua: string, touchPoints: number) => /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);

export function wayFor(ua: string, touchPoints: number, installed: boolean, canPrompt: boolean): Way {
  const ios = isIOS(ua, touchPoints);
  if (installed || !(ios || /Android/.test(ua))) return null;
  if (/KAKAOTALK|NAVER\(inapp|Instagram|FBAN|FBAV|\bLine\//i.test(ua)) return 'inapp';
  if (ios) return 'ios';
  return canPrompt ? 'button' : 'android';
}

const way = () => wayFor(navigator.userAgent, navigator.maxTouchPoints,
  added || matchMedia('(display-mode: standalone)').matches || Boolean((navigator as { standalone?: boolean }).standalone), offer !== null);

// 브라우저가 준비되면 한 번 알려 주므로 처음부터 듣고 있어야 한다.
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); offer = e as InstallPrompt; repaint(); });
addEventListener('appinstalled', () => { added = true; offer = null; repaint(); });

async function add() {
  const asked = offer;
  if (!asked) return;
  offer = null; // 한 번만 쓸 수 있다.
  await asked.prompt();
  if ((await asked.userChoice).outcome === 'accepted') added = true;
  repaint();
}

const steps = (...items: string[]) => h('ol', {}, items.map((text) => h('li', {}, text)));

function guide(how: Exclude<Way, null>) {
  if (how === 'button') return h('button', { type: 'button', class: 'quiet', onclick: add }, '홈 화면에 추가하기');
  if (how === 'inapp') return h('p', {}, '지금 열린 앱 안에서는 추가할 수 없어요. 메뉴에서 "다른 브라우저로 열기"를 누르거나, 사파리나 크롬에 nabimong.kr을 적어 열어 주세요.');
  if (how === 'android') return steps('브라우저의 메뉴(⋮ 또는 ≡)를 누르세요.', '"홈 화면에 추가"나 "앱 설치"를 누르세요.', '"추가"나 "설치"를 누르면 끝나요.');
  return [
    steps('공유 버튼(네모 위로 화살표가 나온 모양)을 누르세요. 안 보이면 ⋯ 메뉴 안에 있어요.', '아래로 내려 "홈 화면에 추가"를 누르세요.', '오른쪽 위의 "추가"를 누르면 끝나요.'),
    h('p', { class: 'dim' }, '홈 화면에서 처음 열 때 다시 로그인해야 할 수 있어요.'),
  ];
}

// closable이면 꿈을 저장한 뒤 보이는 권유라서, 닫으면 다시 나오지 않는다. 설정에서는 늘 볼 수 있다.
export function installGuide({ closable = false } = {}) {
  const box = h('section', { class: `install${closable ? ' tip' : ''}`, 'aria-label': '홈 화면에 추가' });
  const paint = () => {
    const how = way();
    box.hidden = !how || (closable && localStorage.getItem(HIDDEN) !== null);
    if (!how) return box.replaceChildren();
    if (!closable) return box.replaceChildren(h('p', { class: 'label' }, '홈 화면에 추가'), h('div', { class: 'how' }, guide(how)));
    box.replaceChildren(h('details', {}, h('summary', {}, '홈 화면에 나비몽을 두면 바로 적을 수 있어요'),
      h('div', { class: 'how' }, guide(how), h('button', { type: 'button', class: 'link', onclick: () => { localStorage.setItem(HIDDEN, 'closed'); box.hidden = true; } }, '다시 보지 않기'))));
  };
  repaint = paint;
  paint();
  return box;
}
