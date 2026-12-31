import type { Account, CodeRequest, Dream, DreamInput, DreamWithReading, Frequent, Kind, SignInOptions, TagCount, Tone, Update } from '../shared/types.d.ts';
import { api, ApiError, h, messageOf, toast, type Child } from './dom.ts';
import { openDrawing, shrinkPhoto } from './draw.ts';
import { allowAnalytics, analyticsAllowed, analyticsReady, setUpAnalytics, showScreen, track, type Screen } from './analytics.ts';
import { installGuide, isIOS } from './install.ts';
import { listen, type Listening, type VoiceEnd } from './voice.ts';

type AuthMode = 'login' | 'signup' | 'reset';
type InputEv = Event & { currentTarget: HTMLInputElement };
// 늦게 도착한 응답이 이미 떠난 화면을 덮어쓰지 않도록, 그리기 전에 isCurrent()를 확인한다.
type View = (isCurrent: () => boolean, id: string | undefined, params: URLSearchParams) => void | Promise<void>;

const view = document.getElementById('view')!;
const tabs = document.getElementById('tabs')!;
const KINDS: [Kind, string][] = [['good', '좋은 꿈'], ['normal', '보통'], ['nightmare', '악몽']];
const KIND = Object.fromEntries(KINDS) as Record<Kind, string>;
const MOODS = ['많이 나쁨', '나쁨', '보통', '좋음', '아주 좋음'];
const BODIES = ['많이 피곤', '피곤', '보통', '괜찮음', '가뿐함'];
const TONES: Record<Tone, string> = { good: '길몽으로 봐요', neutral: '상황에 따라 달라요', bad: '마음을 살펴볼 꿈' };
const DRAFT = 'dream-draft';
const VOICE_END: Record<VoiceEnd, string> = {
  stopped: '',
  silent: '말소리가 들리지 않아 멈췄어요.',
  blocked: '마이크를 쓸 수 없어요. 브라우저의 마이크 권한과 기기의 받아쓰기 설정을 확인하거나, 키보드의 마이크 버튼으로 말해 주세요.',
  offline: '음성 인식에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.',
};
let me: Account | null = null;
let listening: Listening | null = null;

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => iso(new Date());
const parse = (s: string) => new Date(`${s}T00:00:00`);
const day = (s: string) => parse(s).toLocaleDateString('ko-KR', {
  ...(s.slice(0, 4) !== today().slice(0, 4) && { year: 'numeric' }), month: 'long', day: 'numeric', weekday: 'long',
});
// 처음 기록한 때를 보는 사람의 시간대로 보여 준다. 꿈꾼 날과 다른 날에 적었으면 날짜도 붙인다.
const recorded = (d: Dream) => {
  const at = new Date(d.createdAt);
  const time = at.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
  const date = iso(at) === d.date ? '' : `${at.toLocaleDateString('ko-KR', { ...(at.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }), month: 'long', day: 'numeric' })} `;
  return h('time', { class: 'dim', datetime: d.createdAt }, `${date}${time}에 기록`);
};
const mark = (kind: Kind) => h('span', { class: `mark ${kind}`, 'aria-hidden': 'true' });
const kindLabel = (kind: Kind) => h('span', { class: 'kind' }, mark(kind), KIND[kind]);
const imageUrl = (id: string) => `/api/images/${id}`;

// 가입하면서 읽을 때 적던 내용이 사라지지 않도록 새 창으로 열 수 있게 한다.
const policy = (name: 'terms' | 'privacy', newTab = false) =>
  h('a', { class: 'link', href: `/${name}.html`, target: newTab ? '_blank' : null }, name === 'terms' ? '이용약관' : '개인정보처리방침');

/* ---------- 가입·로그인 ---------- */
const options = api<SignInOptions>('GET', '/options').catch((): SignInOptions => ({ google: false, analytics: null }));
void options.then((o) => setUpAnalytics(o.analytics));
// Google에 다녀오면 화면이 새로 열리므로, 로그인을 시작했다는 표시를 남겨 둔다.
const GOOGLE_PENDING = 'google-login';
const GOOGLE_NOTICE: Record<string, string> = {
  cancelled: 'Google 로그인을 취소했어요.',
  failed: 'Google로 로그인하지 못했어요. 잠시 후 다시 해 주세요.',
  taken: '이미 이메일로 가입한 계정이 있어요. 이메일과 비밀번호로 로그인해 주세요.',
};

// 체크하지 않으면 브라우저가 보내기 전에 막는다. 서버도 agreed를 다시 확인한다.
const agree = (...label: Child[]) => h('label', { class: 'check' }, h('input', { type: 'checkbox', required: true }), h('span', {}, label));
const agreements = () => [
  agree('만 14세 이상이에요. (필수)'),
  agree(policy('terms', true), '에 동의하고, ', policy('privacy', true), '을 확인했어요. (필수)'),
];

// 가입·로그인의 모든 단계가 함께 쓰는 폼. 보내는 동안 버튼을 막고, 실패하면 이유를 보여 준다.
function authForm(label: string, submit: () => Promise<void>, fields: Child[], notice = '') {
  const error = h('p', { class: 'error', role: 'alert' }, notice);
  const button = h('button', { class: 'primary' }, label);
  return h('form', {
    onsubmit: async (e: SubmitEvent) => {
      e.preventDefault();
      button.disabled = true;
      error.textContent = '';
      try { await submit(); } catch (err) { error.textContent = messageOf(err); button.disabled = false; }
    },
  }, fields, error, button);
}

function authView(mode: AuthMode = 'login', email = '', notice = '') {
  tabs.hidden = true;
  sessionStorage.removeItem(GOOGLE_PENDING);
  showScreen(mode);
  const [title, label, lead] = {
    login: ['나비몽', '로그인', '눈 뜨자마자, 잊기 전에 적어 두세요.'],
    signup: ['가입하기', '인증번호 받기', '이메일로 6자리 인증번호를 보내 드려요.'],
    reset: ['비밀번호 다시 정하기', '인증번호 받기', '가입한 이메일로 인증하면 새 비밀번호를 정할 수 있어요.'],
  }[mode];
  const mail = h('input', { type: 'email', name: 'email', autocomplete: 'username', required: true, value: email });
  const pass = h('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true });
  const go = (m: AuthMode, text: string) => h('button', { type: 'button', class: 'link', onclick: () => authView(m, mail.value) }, text);
  const google = h('div', { class: 'google', hidden: true },
    h('p', { class: 'or' }, '또는'),
    h('a', { href: '/api/google', onclick: () => { sessionStorage.setItem(GOOGLE_PENDING, '1'); track('google_start'); } }, h('img', { src: '/google.svg', alt: '' }), 'Google로 계속하기'));
  if (mode !== 'reset') void options.then((o) => { google.hidden = !o.google; });
  view.replaceChildren(h('div', { class: 'auth' },
    h('img', { src: '/icon.png', alt: '' }), h('h1', {}, title), h('p', { class: 'dim' }, lead),
    authForm(label, async () => {
      if (mode === 'login') {
        me = await api<Account>('POST', '/login', { email: mail.value, password: pass.value });
        track('login', { method: 'email' });
        enter();
      } else {
        const sent = await api<CodeRequest>('POST', `/${mode}`, { email: mail.value, agreed: mode === 'signup' });
        if (mode === 'signup') track('signup_code_sent');
        codeView(mode, mail.value.trim(), sent);
      }
    }, [
      h('label', {}, '이메일', mail),
      mode === 'login' && h('label', {}, '비밀번호', pass),
      mode === 'signup' && agreements(),
    ], notice),
    google,
    h('div', { class: 'links' }, mode === 'login' ? [go('signup', '처음이에요, 가입하기'), go('reset', '비밀번호를 잊었어요')] : go('login', '로그인으로 돌아가기')),
    mode === 'login' && h('a', { class: 'quiet dictionary', href: '/dream' }, '꿈 해몽 사전'),
    mode === 'login' && h('div', { class: 'policies' }, policy('terms'), policy('privacy'))));
}

function codeView(mode: AuthMode, email: string, { token, mailSent }: CodeRequest) {
  showScreen('verify');
  const code = h('input', { class: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, pattern: '[0-9]{6}', required: true });
  view.replaceChildren(h('div', { class: 'auth' },
    h('h1', {}, '인증번호를 적어 주세요'),
    h('p', { class: 'dim' }, mailSent
      ? `${email}로 보냈어요. 안 보이면 스팸함도 확인해 주세요. 10분 동안 쓸 수 있어요.`
      : '아직 메일 발송이 설정되지 않아, 인증번호가 서버를 켠 터미널에 표시됐어요.'),
    authForm('확인', async () => {
      try { await api('POST', '/verify', { token, code: code.value }); } catch (err) { code.select(); throw err; }
      if (mode === 'signup') track('signup_verified');
      passwordView(mode, email, token);
    }, [h('label', {}, '인증번호 6자리', code)]),
    h('div', { class: 'links' }, h('button', { type: 'button', class: 'link', onclick: () => authView(mode, email) }, '이메일 다시 적기'))));
  code.focus();
}

function passwordView(mode: AuthMode, email: string, token: string) {
  showScreen('password');
  const pass = h('input', { type: 'password', name: 'password', autocomplete: 'new-password', required: true, minlength: 8, maxlength: 200 });
  view.replaceChildren(h('div', { class: 'auth' },
    h('h1', {}, mode === 'signup' ? '비밀번호를 정해 주세요' : '새 비밀번호를 정해 주세요'),
    h('p', { class: 'dim' }, mode === 'signup' ? '이메일을 확인했어요. 이제 마지막 단계예요.' : '이메일을 확인했어요. 바꾸면 다른 기기에서는 로그아웃돼요.'),
    authForm(mode === 'signup' ? '가입 완료' : '비밀번호 바꾸기', async () => {
      me = await api<Account>('POST', '/finish', { token, password: pass.value });
      if (mode === 'signup') track('sign_up', { method: 'email' });
      enter();
    }, [
      // 비밀번호 관리 앱이 어느 계정의 비밀번호인지 알 수 있게 이메일도 함께 둔다.
      h('label', {}, '이메일', h('input', { type: 'email', name: 'email', autocomplete: 'username', readonly: true, value: email })),
      h('label', {}, '비밀번호 (8자 이상)', pass),
    ]),
    h('div', { class: 'links' }, h('button', { type: 'button', class: 'link', onclick: () => authView('login', email) }, '로그인으로 돌아가기'))));
  pass.focus();
}

// Google에서 본인 확인을 마친 첫 방문. 약관에 동의하면 가입된다.
async function joinView(isCurrent: () => boolean) {
  tabs.hidden = true;
  const { email } = await api<{ email: string }>('GET', '/join');
  if (!isCurrent()) return;
  showScreen('join');
  view.replaceChildren(h('div', { class: 'auth' },
    h('img', { src: '/icon.png', alt: '' }), h('h1', {}, '가입하기'),
    h('p', { class: 'dim' }, `${email} 계정으로 새로 가입해요. 이미 다른 이메일로 가입했다면, 그 이메일로 로그인한 뒤 설정에서 Google을 연결해 주세요.`),
    authForm('가입 완료', async () => { me = await api<Account>('POST', '/join', { agreed: true }); track('sign_up', { method: 'google' }); enter(); }, agreements()),
    h('div', { class: 'links' }, h('button', { type: 'button', class: 'link', onclick: () => { history.replaceState(null, '', '#/write'); authView(); } }, '로그인으로 돌아가기'))));
}

function enter() {
  if (location.hash === '#/write') route();
  else location.hash = '#/write';
}

/* ---------- 적기 ---------- */
function readDraft(): DreamInput | null {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT) ?? 'null') as { email: string; dream: DreamInput } | null;
    return d && d.email === me?.email ? d.dream : null;
  } catch { return null; }
}

function choices<T>(label: string, items: [T, Child][], get: () => T | null, set: (value: T) => void, { five = false } = {}) {
  const row = h('div', { class: `choices${five ? ' five' : ''}` });
  const paint = () => [...row.children].forEach((b, i) => b.setAttribute('aria-pressed', String(get() === items[i][0])));
  row.append(...items.map(([value, content]) => h('button', {
    type: 'button', onclick: () => { set(value); paint(); },
  }, content)));
  paint();
  return h('fieldset', {}, h('legend', {}, label), row);
}

// 5단계 고르기. 고른 것을 다시 누르면 선택을 푼다.
const scale = (label: string, names: string[], get: () => number | null, set: (value: number | null) => void) =>
  choices<number>(label, names.map((name, i): [number, Child] => [i + 1, name]), get, (v) => set(get() === v ? null : v), { five: true });

const writeView: View = async (isCurrent, id, params) => {
  const original = id ? await api<Dream>('GET', `/dreams/${id}`) : null;
  const known = await api<TagCount[]>('GET', '/tags');
  if (!isCurrent()) return;
  const draft = id ? null : readDraft();
  const d: DreamInput = {
    date: today(), kind: 'normal', content: '', tags: [], images: [], mood: null, body: null, conditionNote: '',
    ...(original ?? draft ?? {}),
  };
  let started = Boolean(id || draft);
  const wrote = () => d.content.trim() || d.images.length || d.tags.length || d.conditionNote || d.mood || d.body;
  const asked = params.get('date');
  if (!id && asked) d.date = asked;
  const keep = () => {
    if (id) return;
    if (!started && wrote()) { started = true; track('dream_start'); }
    if (wrote()) localStorage.setItem(DRAFT, JSON.stringify({ email: me?.email, dream: d }));
    else localStorage.removeItem(DRAFT);
  };

  const dateText = h('h1');
  const dateInput = h('input', {
    type: 'date', value: d.date, required: true, 'aria-label': '꿈꾼 날짜',
    onclick: (e: InputEv) => { try { e.currentTarget.showPicker(); } catch { /* 지원하지 않는 브라우저는 기본 동작 */ } },
    onchange: (e: InputEv) => { if (e.currentTarget.value) d.date = e.currentTarget.value; e.currentTarget.value = d.date; dateText.textContent = day(d.date); keep(); },
  });
  dateText.textContent = day(d.date);

  const text = h('textarea', {
    'aria-label': '꿈 내용', placeholder: '무슨 꿈을 꿨나요?', maxlength: 20000, value: d.content,
    oninput: () => { d.content = text.value; keep(); },
  });

  const ios = isIOS(navigator.userAgent, navigator.maxTouchPoints);
  const voiceHint = h('div', { class: 'dim voice', role: 'status' });
  const voiceLabel = h('span', {}, '말로 적기');
  const voice = h('button', { type: 'button', class: 'quiet', 'aria-pressed': 'false', onclick: () => (listening ? listening.stop() : startVoice()) }, h('span', { class: 'mic', 'aria-hidden': 'true' }), voiceLabel);
  let deaf: ReturnType<typeof setTimeout> | undefined;
  const paintVoice = (on: boolean, hint: string) => {
    clearTimeout(deaf);
    voiceLabel.textContent = on ? '그만 말하기' : '말로 적기';
    voice.setAttribute('aria-pressed', String(on));
    text.readOnly = on; // 듣는 동안 고치면 다음 말이 덮어쓴다.
    voiceHint.textContent = hint;
  };
  // 아이폰에서 직접 듣기가 안 될 때 쓰는 키보드 받아쓰기 안내. 마이크 버튼은 기기 설정에 따라 없을 수도 있다.
  const showKeyboardGuide = (why: string) => voiceHint.replaceChildren(
    h('p', {}, why),
    h('button', { type: 'button', class: 'quiet', onclick: () => {
      stopListening();
      paintVoice(false, '');
      showKeyboardGuide('키보드의 마이크 버튼을 누르고 말하면 여기에 적혀요.');
      text.focus();
    } }, '키보드로 말하기'),
    h('details', {}, h('summary', {}, '키보드에 마이크 버튼이 안 보여요'), h('ol', {},
      h('li', {}, '아이폰의 설정 앱에서 일반 → 키보드로 들어가 "받아쓰기 활성화"를 켜세요.'),
      h('li', {}, '다른 회사의 키보드를 쓰고 있다면 지구본 버튼을 길게 눌러 기본 한국어 키보드로 바꾸세요.'),
      h('li', {}, '나비몽으로 돌아와 글 칸을 누르고, 키보드 아래쪽에서 마이크 버튼을 찾아보세요.'))));

  function startVoice() {
    const Recognizer = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Recognizer) {
      if (ios) showKeyboardGuide('키보드의 마이크 버튼을 누르고 말하면 여기에 적혀요.');
      else voiceHint.textContent = '키보드의 마이크 버튼을 누르고 말하면 여기에 적혀요.';
      return text.focus();
    }
    const written = d.content.trimEnd();
    let caught = false;
    paintVoice(true, '듣고 있어요. 꿈 이야기를 들려주세요.');
    // iOS 27에서는 듣는 척만 하고 결과도 오류도 주지 않을 때가 있다(WebKit 버그 321436). 듣기는 두고 다른 방법을 알려 준다.
    if (ios) deaf = setTimeout(() => showKeyboardGuide('아직 들은 말이 없어요. 말했는데도 적히지 않으면 키보드로 말해 보세요.'), 7000);
    // 안드로이드 크롬은 이어 듣기를 켜면 같은 말을 여러 번 돌려준다.
    listening = listen(() => new Recognizer(), !/Android/.test(navigator.userAgent), (heard) => {
      if (heard && !caught) {
        caught = true;
        clearTimeout(deaf);
        voiceHint.textContent = '듣고 있어요. 꿈 이야기를 들려주세요.';
      }
      text.value = d.content = [written, heard].filter(Boolean).join(' ').slice(0, 20000);
      text.scrollTop = text.scrollHeight;
      keep();
    }, (why) => {
      listening = null;
      paintVoice(false, VOICE_END[why]);
      if (ios && !caught && why !== 'offline') showKeyboardGuide(why === 'blocked' ? '지금은 바로 들을 수 없어요. 키보드로 말해 보세요.' : '말소리가 들리지 않았어요. 키보드로 말해 보세요.');
    });
  }

  const thumbs = h('div', { class: 'thumbs' });
  const paintThumbs = () => thumbs.replaceChildren(...d.images.map((img, i) => h('div', { class: 'thumb' },
    h('img', { src: imageUrl(img), alt: `붙인 이미지 ${i + 1}` }),
    h('button', { type: 'button', 'aria-label': `이미지 ${i + 1} 빼기`, onclick: () => { d.images.splice(i, 1); paintThumbs(); keep(); } }, h('span', {}, '×')))));
  let uploads = 0;
  async function attach(blob: Blob) {
    uploads++;
    save.disabled = true;
    try {
      if (d.images.length >= 8) throw new Error('이미지는 8장까지 붙일 수 있어요.');
      d.images.push((await api<{ id: string }>('POST', '/images', blob)).id);
      paintThumbs();
      keep();
    } catch (err) { toast(messageOf(err)); } finally { save.disabled = --uploads > 0; }
  }
  const file = h('input', {
    type: 'file', accept: 'image/*', multiple: true,
    onchange: async () => {
      const files = [...(file.files ?? [])];
      file.value = '';
      for (const f of files) {
        try { await attach(await shrinkPhoto(f)); } catch (err) { toast(messageOf(err)); }
      }
    },
  });

  const picked = h('div', { class: 'chips' });
  const suggested = h('div', { class: 'chips' });
  const addTag = (raw: string) => {
    const tag = raw.replace(/^[#\s]+/, '').trim().slice(0, 30);
    if (tag && d.tags.length < 20 && !d.tags.some((t) => t.toLowerCase() === tag.toLowerCase())) d.tags.push(tag);
    paintTags();
    keep();
  };
  const paintTags = () => {
    picked.replaceChildren(...d.tags.map((t) => h('button', {
      type: 'button', class: 'chip on', 'aria-label': `${t} 태그 빼기`,
      onclick: () => { d.tags = d.tags.filter((x) => x !== t); paintTags(); keep(); },
    }, `#${t} ×`)));
    suggested.replaceChildren(...known.map((k) => k.tag).filter((t) => !d.tags.includes(t)).slice(0, 8)
      .map((t) => h('button', { type: 'button', class: 'chip', onclick: () => addTag(t) }, `#${t}`)));
  };
  const takeTag = () => { addTag(tagInput.value); tagInput.value = ''; };
  const tagInput = h('input', {
    'aria-label': '태그 추가', placeholder: '태그를 적고 엔터 (예: 바다)', maxlength: 31, enterkeyhint: 'done', autocapitalize: 'off',
    onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); if (!e.isComposing) takeTag(); } },
    oninput: (e: InputEvent) => { if (!e.isComposing && tagInput.value.includes(',')) { tagInput.value = tagInput.value.replace(',', ''); takeTag(); } },
    onblur: takeTag,
  });

  const note = h('input', {
    'aria-label': '컨디션 메모', placeholder: '예: 야근하고 늦게 잠', maxlength: 500, value: d.conditionNote,
    oninput: () => { d.conditionNote = note.value; keep(); },
  });
  const save = h('button', { class: 'primary' }, id ? '고친 내용 저장' : '저장하고 해몽 보기');

  view.replaceChildren(h('form', {
    class: 'write',
    onsubmit: async (e: SubmitEvent) => {
      e.preventDefault();
      if (tagInput.value) takeTag();
      if (!d.content.trim() && !d.images.length) { toast('꿈 내용이나 그림을 남겨 주세요.'); return text.focus(); }
      if (listening) { stopListening(); paintVoice(false, ''); }
      voice.disabled = save.disabled = true;
      try {
        const saved = await api<Dream>(id ? 'PUT' : 'POST', id ? `/dreams/${id}` : '/dreams', d);
        if (!id) { localStorage.removeItem(DRAFT); track('dream_save'); }
        toast('저장했어요.');
        location.replace(`#/dream/${saved.id}`);
      } catch (err) {
        toast(messageOf(err));
        voice.disabled = save.disabled = false;
      }
    },
  },
  h('div', { class: 'datebar' }, dateText, h('span', { class: 'change', 'aria-hidden': 'true' }, '날짜 바꾸기'), dateInput),
  h('div', { class: 'paper' }, text, thumbs, voiceHint, h('div', { class: 'tools' },
    voice,
    h('button', { type: 'button', class: 'quiet', onclick: async () => { const b = await openDrawing(); if (b) attach(b); } }, '그림 그리기'),
    h('label', { class: 'quiet' }, '이미지 첨부', file))),
  choices('어떤 꿈이었나요?', KINDS.map(([v]): [Kind, Child] => [v, kindLabel(v)]), () => d.kind, (v) => { d.kind = v; keep(); }),
  h('div', { class: 'tagbox' }, picked, tagInput, suggested),
  h('details', { open: Boolean(d.mood || d.body || d.conditionNote) }, h('summary', {}, '전날 컨디션'), h('div', { class: 'inside' },
    scale('기분', MOODS, () => d.mood, (v) => { d.mood = v; keep(); }),
    scale('몸 상태', BODIES, () => d.body, (v) => { d.body = v; keep(); }),
    note)),
  save,
  id && h('button', { type: 'button', class: 'link', onclick: () => history.back() }, '고치지 않고 돌아가기')));
  paintThumbs();
  paintTags();
  if (!id && !d.content) text.focus();
};

/* ---------- 목록 ---------- */
function highlight(text: string, words: string[]): Child[] {
  if (!words.length) return [text];
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return text.split(re).map((part, i) => (i % 2 ? h('mark', {}, part) : part));
}

function dreamList(dreams: Dream[], words: string[] = []) {
  return h('ul', { class: 'list' }, dreams.map((d) => {
    const at = Math.min(...words.map((w) => d.content.toLowerCase().indexOf(w.toLowerCase())).filter((i) => i >= 0));
    const excerpt = Number.isFinite(at) && at > 40 ? `…${d.content.slice(at - 20)}` : d.content;
    return h('li', {}, h('a', { href: `#/dream/${d.id}` },
      h('div', { class: 'body' },
        h('div', { class: 'meta' }, day(d.date), kindLabel(d.kind), recorded(d)),
        h('p', { class: 'excerpt' }, d.content ? highlight(excerpt.slice(0, 300), words) : '그림으로 남긴 꿈'),
        d.tags.length > 0 && h('p', { class: 'dim' }, highlight(d.tags.map((t) => `#${t}`).join(' '), words))),
      d.images[0] && h('img', { src: imageUrl(d.images[0]), alt: '', loading: 'lazy' })));
  }));
}

/* ---------- 달력 ---------- */
const calendarView: View = async (isCurrent, _id, params) => {
  const asked = params.get('m') ?? '';
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : today().slice(0, 7);
  const dreams = await api<Dream[]>('GET', `/dreams?month=${month}`);
  if (!isCurrent()) return;
  const [y, m] = month.split('-').map(Number);
  const shift = (n: number) => { location.hash = `#/calendar?m=${iso(new Date(y, m - 1 + n, 1)).slice(0, 7)}`; };
  const byDay = Map.groupBy(dreams, (d) => d.date);
  let selected: string | null = null;
  const below = h('section', { 'aria-live': 'polite' });
  const cells: [string, HTMLButtonElement][] = [];

  function paint() {
    cells.forEach(([date, b]) => b.setAttribute('aria-pressed', String(date === selected)));
    const shown = selected ? byDay.get(selected) ?? [] : dreams;
    below.replaceChildren(
      h('h2', {}, selected ? day(selected) : `${m}월의 꿈 ${dreams.length}개`),
      shown.length ? dreamList(shown) : h('div', { class: 'empty' }, h('p', { class: 'dim' }, selected ? '이날은 적어 둔 꿈이 없어요.' : '이달에는 아직 적어 둔 꿈이 없어요.')),
      selected && selected <= today() ? h('a', { class: 'link', href: `#/write?date=${selected}` }, '이날 꿈 적기') : '');
  }

  const slots: (number | null)[] = [...Array(new Date(y, m - 1, 1).getDay()).fill(null), ...Array.from({ length: new Date(y, m, 0).getDate() }, (_, i) => i + 1)];
  while (slots.length % 7) slots.push(null);
  const rows: HTMLTableRowElement[] = [];
  for (let i = 0; i < slots.length; i += 7) {
    rows.push(h('tr', {}, slots.slice(i, i + 7).map((n) => {
      if (!n) return h('td');
      const date = `${month}-${pad(n)}`;
      const has = byDay.get(date) ?? [];
      const b = h('button', {
        type: 'button', class: has.length ? 'has' : '', 'aria-label': `${day(date)}${has.length ? `, ${has.map((d) => KIND[d.kind]).join(', ')}` : ''}`,
        onclick: () => { selected = selected === date ? null : date; paint(); },
      }, h('span', { class: date === today() ? 'today' : '' }, String(n)), h('span', { class: 'marks' }, has.slice(0, 3).map((d) => mark(d.kind))));
      cells.push([date, b]);
      return h('td', {}, b);
    })));
  }
  const monthInput = h('input', {
    type: 'month', value: month, 'aria-label': '달 고르기',
    onclick: (e: InputEv) => { try { e.currentTarget.showPicker(); } catch { /* 기본 동작 */ } },
    onchange: (e: InputEv) => { if (e.currentTarget.value) location.hash = `#/calendar?m=${e.currentTarget.value}`; },
  });
  view.replaceChildren(
    h('div', { class: 'topline' },
      h('div', { class: 'monthnav' },
        h('button', { 'aria-label': '이전 달', onclick: () => shift(-1) }, '‹'),
        h('div', { class: 'datebar' }, h('h1', {}, `${y}년 ${m}월`), monthInput),
        h('button', { 'aria-label': '다음 달', onclick: () => shift(1) }, '›')),
      month !== today().slice(0, 7) && h('a', { class: 'link', href: '#/calendar' }, '이번 달')),
    h('table', { class: 'cal' }, h('thead', {}, h('tr', {}, [...'일월화수목금토'].map((w) => h('th', { scope: 'col' }, w)))), h('tbody', {}, rows)),
    below);
  paint();
};

/* ---------- 찾기 ---------- */
const searchView: View = async (isCurrent, _id, params) => {
  const [known, often] = await Promise.all([api<TagCount[]>('GET', '/tags'), api<Frequent[]>('GET', '/frequent')]);
  if (!isCurrent()) return;
  const state = { q: params.get('q') ?? '', tag: params.get('tag') ?? '', kind: params.get('kind') ?? '', symbol: params.get('symbol') ?? '' };
  // 꿈을 지워 더는 자주 꾸는 꿈이 아니면, 풀 단추가 없으므로 고르지 않은 것으로 한다.
  if (!often.some((f) => f.id === state.symbol)) state.symbol = '';
  const results = h('section', { 'aria-live': 'polite' });
  let run = 0;
  let timer: number | undefined;
  async function find() {
    const mine = ++run;
    const query = new URLSearchParams(Object.entries(state).filter(([, v]) => v.trim()));
    // 꿈을 보고 돌아왔을 때 찾던 상태가 남도록 주소에 기록한다.
    history.replaceState(null, '', `#/search${query.size ? `?${query}` : ''}`);
    try {
      const dreams = await api<Dream[]>('GET', `/dreams?${query}`);
      if (mine !== run || !isCurrent()) return;
      const words = state.q.split(/\s+/).map((w) => w.replace(/^#/, '')).filter(Boolean);
      const picked = often.find((f) => f.id === state.symbol);
      results.replaceChildren(
        h('h2', {}, query.size ? `찾은 꿈 ${dreams.length}개` : `모든 꿈 ${dreams.length}개`),
        picked ? h('a', { class: 'link', href: `/dream/${picked.id}` }, `${picked.title} 해몽 보기`) : '',
        dreams.length ? dreamList(dreams, words) : h('p', { class: 'dim empty' }, query.size ? '맞는 꿈이 없어요. 단어를 줄이거나 태그를 풀어 보세요.' : '아직 적어 둔 꿈이 없어요.'));
    } catch (err) { if (mine === run) failed(err); }
  }
  const toggles = (items: [string, Child][], key: 'kind' | 'tag' | 'symbol') => {
    const row = h('div', { class: 'chips' });
    const paint = () => [...row.children].forEach((b, i) => b.setAttribute('aria-pressed', String(state[key] === items[i][0])));
    row.append(...items.map(([v, label]) => h('button', {
      type: 'button', class: 'chip', onclick: () => { state[key] = state[key] === v ? '' : v; paint(); find(); },
    }, label)));
    paint();
    return row;
  };
  const input = h('input', {
    type: 'search', 'aria-label': '꿈 검색', placeholder: '내용이나 태그로 찾기', value: state.q, enterkeyhint: 'search',
    oninput: () => { state.q = input.value; clearTimeout(timer); timer = setTimeout(() => isCurrent() && find(), 250); },
  });
  view.replaceChildren(h('div', { class: 'search' },
    h('h1', {}, '찾기'),
    input, toggles(KINDS.map(([v]) => [v, kindLabel(v)]), 'kind'),
    known.length > 0 && toggles(known.slice(0, 30).map((t) => [t.tag, `#${t.tag} ${t.count}`]), 'tag'),
    h('div', {}, h('p', { class: 'label' }, '자주 꾸는 꿈'), often.length
      ? toggles(often.map((f) => [f.id, `${f.title} ${f.count}`]), 'symbol')
      : h('p', { class: 'dim' }, '같은 꿈을 두 번 이상 적으면 여기에 모아 보여 드려요.')),
    results));
  await find();
};

/* ---------- 설정 ---------- */
const LINK_NOTICE: Record<string, string> = {
  linked: 'Google 계정을 연결했어요. 이제 Google로도 로그인할 수 있어요.',
  cancelled: 'Google 연결을 취소했어요.',
  failed: 'Google 계정을 연결하지 못했어요. 잠시 후 다시 해 주세요.',
  taken: '고른 Google 계정으로 만든 다른 나비몽 계정이 있어요. 그 계정으로 로그인해 탈퇴한 뒤 다시 연결해 주세요. 탈퇴하면 그 계정의 꿈은 지워져요.',
};

function googleLink(result: string) {
  const notice = h('p', { class: result === 'linked' ? 'dim' : 'error', role: 'status' }, LINK_NOTICE[result] ?? '');
  const unlink = async () => {
    if (!confirm('Google 연결을 끊을까요? 앞으로는 이메일과 비밀번호로 로그인해야 해요.')) return;
    try {
      await api('DELETE', '/google');
      me = { ...me!, hasGoogle: false };
      toast('Google 연결을 끊었어요.');
      route();
    } catch (err) { toast(messageOf(err)); }
  };
  return h('div', { class: 'link-google' }, h('p', { class: 'label' }, 'Google 로그인'),
    me?.hasGoogle
      ? [h('p', {}, '연결되어 있어요.'), me.hasPassword && h('button', { type: 'button', class: 'quiet', onclick: unlink }, '연결 끊기')]
      : [h('p', { class: 'dim' }, '연결하면 이메일 주소가 달라도 Google로 이 계정에 로그인할 수 있어요.'),
        h('a', { class: 'quiet', href: '/api/google?link' }, h('img', { src: '/google.svg', alt: '' }), 'Google 계정 연결하기')],
    notice);
}

const POLICY_FROM = '2027-01-07';

const settingsView: View = async (isCurrent, _id, params) => {
  const { google } = await options;
  if (!isCurrent()) return;
  const result = params.get('google') ?? '';
  // 새로고침해도 안내가 다시 나오지 않게 한다.
  if (result) history.replaceState(null, '', '#/settings');
  const hint = h('p', { class: 'dim', 'aria-live': 'polite' });
  const explain = () => {
    hint.textContent = {
      auto: '기기의 라이트·다크 모드를 따라 바뀌어요.',
      dark: '낮에도 어두운 화면을 유지해요.',
      light: '밤에도 밝은 화면을 유지해요.',
    }[window.theme.get()];
  };
  explain();
  view.replaceChildren(h('div', { class: 'settings' },
    h('h1', {}, '설정'),
    h('div', {}, choices<ThemeChoice>('화면', [['auto', '자동'], ['dark', '항상 밤'], ['light', '항상 낮']], window.theme.get, (v) => { window.theme.set(v); explain(); }), hint),
    installGuide(),
    h('div', {}, h('p', { class: 'label' }, '로그인한 계정'), h('p', {}, me?.email)),
    h('button', { type: 'button', class: 'quiet', onclick: logout }, '로그아웃'),
    (google || me?.hasGoogle) && googleLink(result),
    analyticsReady() && h('div', {}, choices<boolean>('방문 통계', [[true, '동의'], [false, '동의 안 함']], analyticsAllowed, allowAnalytics),
      h('p', { class: 'dim' }, '동의하면 본 화면과 누른 단계를 Google 애널리틱스로 모아요. 꿈 내용과 이메일은 보내지 않아요.')),
    h('div', {}, h('p', { class: 'label' }, '해몽 사전'), h('a', { class: 'link', href: '/dream' }, '꿈 해몽 사전 보기')),
    h('div', {}, h('p', { class: 'label' }, '약관과 정책'), h('div', { class: 'policies' }, policy('terms'), policy('privacy')),
      today() < POLICY_FROM && h('p', { class: 'dim' }, '2027년 1월 7일부터 개인정보처리방침이 바뀌어요. 동의한 분에 한해 방문 통계를 모으는 내용이 들어가요.')),
    updateLog(),
    withdrawal()));
};

function updateLog() {
  const now = h('small', { class: 'dim' });
  const list = h('div', { class: 'inside updates' });
  const load = async () => {
    try {
      const res = await fetch('/updates.json');
      if (!res.ok) throw new Error();
      const updates = await res.json() as Update[];
      now.textContent = updates[0].version;
      list.replaceChildren(...updates.map((u) => h('section', {}, h('h2', {}, u.version, h('time', { class: 'dim', datetime: u.date }, u.date.replaceAll('-', '. '))),
        h('ul', {}, u.changes.map((text) => h('li', {}, text))))));
    } catch {
      list.replaceChildren(h('p', {}, '업데이트 기록을 불러오지 못했어요.'), h('button', { type: 'button', class: 'quiet', onclick: load }, '다시 시도'));
    }
  };
  void load();
  return h('details', {}, h('summary', {}, h('span', {}, '업데이트 기록 ', now)), list);
}

function withdrawal() {
  const error = h('p', { class: 'error', role: 'alert' });
  // Google로만 가입했으면 비밀번호가 없어, 대신 '탈퇴'라고 적는다.
  const byPassword = Boolean(me?.hasPassword);
  const answer = h('input', byPassword
    ? { type: 'password', autocomplete: 'current-password', required: true }
    : { type: 'text', autocomplete: 'off', required: true });
  const button = h('button', { class: 'quiet danger' }, '탈퇴하고 모두 지우기');
  return h('details', {}, h('summary', {}, '회원 탈퇴'), h('form', {
    class: 'inside',
    onsubmit: async (e: SubmitEvent) => {
      e.preventDefault();
      if (!confirm('정말 탈퇴할까요? 계정과 모든 꿈, 그림이 바로 지워지고 되돌릴 수 없어요.')) return;
      button.disabled = true;
      error.textContent = '';
      try {
        await api('DELETE', '/me', byPassword ? { password: answer.value } : { confirm: answer.value });
        signedOut();
        toast('탈퇴했어요. 기록을 모두 지웠어요.');
      } catch (err) { error.textContent = messageOf(err); button.disabled = false; }
    },
  },
  h('p', {}, '계정과 지금까지 적은 꿈, 태그, 그림을 모두 지워요. 되돌릴 수 없어요.'),
  h('label', { class: 'label' }, byPassword ? '확인을 위해 비밀번호를 적어 주세요' : '확인을 위해 "탈퇴"라고 적어 주세요', answer),
  error, button));
}

function signedOut() {
  localStorage.removeItem(DRAFT);
  me = null;
  history.replaceState(null, '', '#/write');
  route();
}

async function logout() {
  if (readDraft() && !confirm('적다 만 꿈이 있어요. 로그아웃하면 지워져요. 계속할까요?')) return;
  try {
    await api('POST', '/logout');
    signedOut();
  } catch (err) { toast(messageOf(err)); }
}

/* ---------- 꿈 하나 ---------- */
const detailView: View = async (isCurrent, id) => {
  const d = await api<DreamWithReading>('GET', `/dreams/${id}`);
  if (!isCurrent()) return;
  const condition = [d.mood && `기분 ${MOODS[d.mood - 1]}`, d.body && `몸 상태 ${BODIES[d.body - 1]}`, d.conditionNote].filter(Boolean);
  view.replaceChildren(h('article', { class: 'detail' },
    h('header', {}, h('h1', {}, day(d.date)), kindLabel(d.kind), recorded(d)),
    d.content && h('p', { class: 'content' }, d.content),
    d.images.length > 0 && h('div', { class: 'pics' }, d.images.map((img, i) => h('img', { src: imageUrl(img), alt: `꿈 이미지 ${i + 1}` }))),
    d.tags.length > 0 && h('div', { class: 'chips' }, d.tags.map((t) => h('a', { class: 'chip', href: `#/search?${new URLSearchParams({ tag: t })}` }, `#${t}`))),
    condition.length > 0 && h('div', {}, h('p', { class: 'label' }, '전날 컨디션'), h('p', {}, condition.join(' · '))),
    h('div', { class: 'actions' },
      h('button', { class: 'quiet', onclick: () => { location.hash = `#/edit/${id}`; } }, '고치기'),
      h('button', {
        class: 'quiet', onclick: async () => {
          if (!confirm('이 꿈을 지울까요? 붙인 그림도 함께 지워지고, 되돌릴 수 없어요.')) return;
          try { await api('DELETE', `/dreams/${id}`); toast('지웠어요.'); location.replace(`#/calendar?m=${d.date.slice(0, 7)}`); }
          catch (err) { toast(messageOf(err)); }
        },
      }, '지우기')),
    h('section', { class: 'reading' }, d.interpretations.length
      ? [h('h2', {}, '관련된 해몽'),
        // 내 기록보다 눈에 띄지 않게, 풀이는 누르면 펼친다.
        d.interpretations.map((r) => h('details', {}, h('summary', {}, h('span', {}, r.title, h('small', { class: `tone ${r.tone}` }, TONES[r.tone]))), h('p', {}, r.text, ' ', h('a', { href: `/dream/${r.id}` }, '자세히 보기')))),
        h('p', { class: 'dim' }, '전해 내려오는 풀이를 모은 것이니 가볍게 읽어 주세요.')]
      : [h('h2', {}, '관련된 해몽을 찾을 수 없어요.'), h('p', { class: 'dim' }, '꿈에 나온 동물, 장소, 물건을 태그로 더하면 다시 찾아볼게요.')]),
    installGuide({ closable: true })));
};

/* ---------- 이동 ---------- */
const VIEWS: Record<string, View | undefined> = { write: writeView, edit: writeView, calendar: calendarView, search: searchView, dream: detailView, settings: settingsView };
let visit = 0;
let openedOn = today();

function failed(err: unknown) {
  // 동의를 기다리는 시간이 지난 Google 가입.
  if (err instanceof ApiError && err.status === 410) {
    history.replaceState(null, '', '#/write');
    return authView('login', '', messageOf(err));
  }
  if (err instanceof ApiError && err.status === 401) { me = null; return authView(); }
  view.replaceChildren(h('div', { class: 'empty' }, h('p', {}, messageOf(err)), h('button', { class: 'quiet', onclick: route }, '다시 시도')));
}

function stopListening() {
  listening?.cancel();
  listening = null;
}

async function route() {
  stopListening();
  const mine = ++visit;
  const isCurrent = () => mine === visit;
  const [path, query] = location.hash.slice(2).split('?');
  const [name, id] = path.split('/');
  try {
    // Google에서 돌아온 직후.
    if (name === 'google') {
      sessionStorage.removeItem(GOOGLE_PENDING);
      if (id === 'join') return await joinView(isCurrent);
      history.replaceState(null, '', '#/write');
      return authView('login', '', GOOGLE_NOTICE[id] ?? '');
    }
    me ??= await api<Account>('GET', '/me');
    if (!isCurrent()) return;
    if (sessionStorage.getItem(GOOGLE_PENDING)) { sessionStorage.removeItem(GOOGLE_PENDING); await options; track('login', { method: 'google' }); }
    const render = VIEWS[name] ?? writeView;
    showScreen((VIEWS[name] ? name : 'write') as Screen);
    tabs.hidden = false;
    for (const a of tabs.querySelectorAll('a')) {
      if (a.hash === `#/${VIEWS[name] ? name : 'write'}`) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
    await render(isCurrent, id, new URLSearchParams(query));
    if (isCurrent()) scrollTo(0, 0);
  } catch (err) { if (isCurrent()) failed(err); }
}

addEventListener('hashchange', route);
// 밤새 켜 둔 앱을 아침에 다시 열면 '오늘'을 새 날짜로 맞춘다. 적다 만 꿈은 임시 저장본에서 이어진다.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) listening?.stop();
  if (document.hidden || openedOn === today()) return;
  openedOn = today();
  const typing = location.hash.startsWith('#/edit') || document.querySelector('dialog[open]') || (me && readDraft());
  if (me && !typing) route();
});
route();
