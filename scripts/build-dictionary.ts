// dictionary/dreams.json을 누구나 볼 수 있는 해몽 사전(public/dream/*.html)과 sitemap.xml로 바꾼다.
// 긴 풀이(more)가 있는 해몽은 목록 맨 위의 '많이 찾는 꿈'에도 나온다.
// 검색에서 들어오는 길이므로 로그인 없이, 스크립트 없이도 읽히는 HTML로 만든다.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Entry } from '../server/interpret.ts';
import type { Tone } from '../shared/types.d.ts';

export const SITE = 'https://nabimong.kr';
const TONES: Record<Tone, string> = { good: '길몽으로 봐요', neutral: '상황에 따라 달라요', bad: '마음을 살펴볼 꿈' };
const NOTE = '해몽은 전해 내려오는 풀이를 바탕으로 한, 재미로 읽는 참고 자료예요. 앞날을 예측하거나 진단하지 않아요.';

export const esc = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const tone = (t: Tone) => `<small class="tone ${t}">${TONES[t]}</small>`;

function page(path: string, title: string, description: string, body: string, script = ''): string {
  const url = SITE + path;
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)} | 나비몽</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="article">
<meta property="og:site_name" content="나비몽">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${SITE}/icon.png">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#17120e">
<script src="/theme.js"></script>
<link rel="icon" href="/icon.png">
<link rel="stylesheet" href="/style.css">${script}
</head>
<body>
<main class="doc dict">
${body}
<p class="dim">${NOTE}</p>
<p class="policies dim"><a href="/terms.html">이용약관</a><a href="/privacy.html">개인정보처리방침</a></p>
</main>
</body>
</html>
`;
}

const invite = `<aside class="invite">
<h2>내 꿈에 맞는 해몽 찾기</h2>
<p>나비몽에 꿈을 적어 두면 내용에 맞는 해몽을 찾아 드려요. 달력과 검색으로 언제든 다시 볼 수 있어요.</p>
<a class="primary" href="/">나비몽에서 꿈 적기</a>
</aside>`;

// 사전은 비슷한 주제끼리 이어져 있어, 앞뒤 항목이 곧 관련 해몽이다.
function neighbors(entries: Entry[], at: number, count = 6): Entry[] {
  const half = count / 2;
  const picked: Entry[] = [];
  for (let step = -half; picked.length < Math.min(count, entries.length - 1); step++) {
    if (step !== 0) picked.push(entries[(at + step + entries.length) % entries.length]);
  }
  return picked;
}

export function renderEntry(entries: Entry[], at: number): string {
  const entry = entries[at];
  const variants = entry.variants ?? [];
  const words = entry.nouns ?? [];
  return page(`/dream/${entry.id}`, `${entry.title} 해몽`, entry.text, `<a class="link" href="/dream">꿈 해몽 사전</a>
<h1>${esc(entry.title)} 해몽</h1>
<p>${tone(entry.tone)}</p>
<p class="reading-text">${esc(entry.text)}</p>
${(entry.more ?? []).map((m) => `<h2>${esc(m.title)}</h2>
<p>${esc(m.text)}</p>`).join('\n')}
${variants.length ? `<h2>상황에 따라 달라지는 풀이</h2>
${variants.map((v) => `<section class="variant">
<h3>${esc(v.title)} ${tone(v.tone)}</h3>
<p>${esc(v.text)}</p>
</section>`).join('\n')}` : ''}
${words.length ? `<h2>이런 말이 나오는 꿈도 함께 풀이해요</h2>
<p class="chips">${words.map((w) => `<span class="chip">${esc(w)}</span>`).join('')}</p>` : ''}
${invite}
<h2>다른 꿈 해몽</h2>
<ul class="list">
${neighbors(entries, at).map((e) => `<li><a href="/dream/${e.id}">${esc(e.title)}</a></li>`).join('\n')}
</ul>`);
}

export function renderIndex(entries: Entry[]): string {
  const description = `뱀, 돼지, 이가 빠지는 꿈, 쫓기는 꿈까지. 자주 꾸는 꿈 ${entries.length}가지의 해몽을 한곳에서 찾아보세요.`;
  return page('/dream', '꿈 해몽 사전', description, `<a class="link" href="/">나비몽</a>
<h1>꿈 해몽 사전</h1>
<p>자주 꾸는 꿈 ${entries.length}가지를 전해 내려오는 풀이로 정리했어요.</p>
<h2>많이 찾는 꿈</h2>
<p class="chips">${entries.filter((e) => e.more).map((e) => `<a class="chip" href="/dream/${e.id}">${esc(e.title)}</a>`).join('')}</p>
<h2>모든 꿈</h2>
<label class="find" hidden>찾을 말<input type="search" id="find" placeholder="뱀, 이빨, 시험…" autocomplete="off"></label>
<p class="dim" id="none" hidden>아직 사전에 없는 말이에요. 나비몽에 꿈을 적으면 문장 속에서 맞는 해몽을 찾아 드려요.</p>
<ul class="list" id="entries">
${entries.map((e) => `<li data-words="${esc([e.title, ...(e.nouns ?? []), ...(e.variants ?? []).map((v) => v.title)].join(' '))}"><a href="/dream/${e.id}"><span class="body"><span>${esc(e.title)} ${tone(e.tone)}</span><span class="excerpt dim">${esc(e.text)}</span></span></a></li>`).join('\n')}
</ul>
${invite}`, '\n<script type="module" src="/dictionary.js"></script>');
}

export function renderSitemap(entries: Entry[]): string {
  const paths = ['/', '/dream', ...entries.map((e) => `/dream/${e.id}`)];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${paths.map((p) => `<url><loc>${SITE}${p}</loc></url>`).join('\n')}
</urlset>
`;
}

if (import.meta.main) {
  const root = join(import.meta.dirname, '..');
  const entries = JSON.parse(readFileSync(join(root, 'dictionary/dreams.json'), 'utf8')) as Entry[];
  const out = join(root, 'public/dream');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out);
  writeFileSync(join(out, 'index.html'), renderIndex(entries));
  entries.forEach((entry, at) => writeFileSync(join(out, `${entry.id}.html`), renderEntry(entries, at)));
  writeFileSync(join(root, 'public/sitemap.xml'), renderSitemap(entries));
}
