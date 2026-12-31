import celebrityData from '../dictionary/celebrities.json' with { type: 'json' };
import dreamData from '../dictionary/dreams.json' with { type: 'json' };
import type { Frequent, Interpretation, Tone } from '../shared/types.d.ts';

interface Variant {
  when: string;
  title: string;
  tone: Tone;
  text: string;
}
export interface Entry {
  id: string;
  title: string;
  tone: Tone;
  text: string;
  nouns?: string[];
  stems?: string[];
  phrases?: string[];
  not?: string;
  group?: string;
  variants?: Variant[];
  // 해몽 사전 페이지에만 보이는 긴 풀이.
  more?: { title: string; text: string }[];
}
interface Celebrities {
  names: string[];
  stage: Record<string, string>;
  ambiguous: Record<string, string>;
}
interface Sentence {
  text: string;
  tokens: string[];
}
interface Hit {
  word: string;
  text: string;
}
interface Star extends Hit {
  surname: string;
  real?: boolean;
}
type Found = Interpretation & { group?: string; order: number; specific: boolean };

const dictionary = dreamData as Entry[];
const celebrities: Celebrities = celebrityData;

// 명사 뒤에 붙을 수 있는 말. 이 밖의 글자가 이어지면 다른 단어로 본다(물 → "물이" O, "물건" X).
const PARTICLE = '이|가|은|는|을|를|의|에|에게|에게서|한테|한테서|께|께서|에서|와|과|랑|이랑|하고|로|으로|도|만|까지|부터|처럼|같은|같이|마다|보다|나|이나|든|이든|라|이라|라는|이라는|라고|이라고|인|인데|이고|였다|이었다|였는데|이었는데|였어|이었어|다|이다';
const TAIL = new RegExp(`^(?:들)?(?:속|안|위|밖|옆|앞|뒤|밑|쪽)?(?:${PARTICLE})?(?:는|도|만|의)?$`);

function nounHit(token: string, noun: string): boolean {
  // 두 글자 이상이면 붙여 쓴 합성어도 인정한다(검은고양이, 우리학교).
  const at = noun.length > 1 ? token.lastIndexOf(noun) : token.startsWith(noun) ? 0 : -1;
  return at >= 0 && TAIL.test(token.slice(at + noun.length));
}

// 사전 항목: nouns(조사까지 인식) · stems(단어 앞부분 일치, 활용형용) · phrases(문장 속 정규식)
//            group(같은 값끼리는 하나만 표시)
//            not(앞뒤 단어까지 본 문맥이 맞으면 제외) · variants(같은 문장에 when이 있으면 더 구체적인 풀이)
function findHit(entry: Entry, sentences: Sentence[]): Hit | null {
  const not = entry.not ? new RegExp(entry.not) : null;
  for (const { text, tokens } of sentences) {
    const phrase = entry.phrases?.map((p) => new RegExp(p).exec(text)).find(Boolean);
    if (phrase) return { word: phrase[0], text };
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      const word = entry.nouns?.find((n) => nounHit(token, n)) ?? (entry.stems?.some((s) => token.startsWith(s)) && token);
      if (word && !not?.test(tokens.slice(Math.max(0, i - 1), i + 2).join(' '))) return { word, text };
    }
  }
  return null;
}

const ROLE = /^(?:연예인|배우|가수|아이돌|개그맨|개그우먼|탤런트|래퍼)$/;
const SURNAME = /^(?:남궁|황보|선우|독고|[김이박최정강조윤장임한오서신권황안송류유전홍고문양손배백허남심노하곽성차주우구민진지엄채원천방공현함변염추도소석선설마길연위표명기반왕금옥육인맹제모탁국어은편용봉])/;
// '배우 이야기', '가수 나왔다'처럼 이름이 아닌 말
const NOT_NAME = /^(?:이야기|이상형|이름|나[오와왔온타]|안나|유명|신나|한테|한명|한사람|공연|방송|주인공|주변|우리|지나|전부|전체|노래|인사|구경|하고|하는|했|선물|전화|같)/;

// 목록에 있는 이름이거나 '배우 김○○'처럼 직업 뒤에 온 세 글자 이름이면 성씨를 알아낸다.
function findCelebrity(sentences: Sentence[]): Star | null {
  const { names, stage, ambiguous } = celebrities;
  const starts = (token: string, name: string) => token.startsWith(name) && nounHit(token, name);
  for (const { text, tokens } of sentences) {
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      const full = names.find((n) => starts(token, n));
      if (full) return { word: full, surname: full[0], text };
      const alias = Object.keys(stage).find((n) => starts(token, n));
      if (alias) return { word: alias, surname: stage[alias], real: true, text };
      if (!ROLE.test(tokens[i - 1] ?? '')) continue;
      const other = Object.keys(ambiguous).find((n) => starts(token, n));
      if (other) return { word: other, surname: ambiguous[other], real: true, text };
      const name = token.slice(0, 3);
      const surname = SURNAME.exec(name)?.[0];
      const bareParticle = token.length === 3 && /[이가은는을를의에와과랑도만]$/.test(token);
      if (surname && name.length === 3 && !bareParticle && !NOT_NAME.test(token) && TAIL.test(token.slice(3))) {
        return { word: name, surname, text };
      }
    }
  }
  return null;
}

export function interpret(content: string, tags: string[] = []): Interpretation[] {
  const sentences = [...content.split(/[.!?…\n]+/), ...tags]
    .map((s) => s.normalize('NFC').trim()).filter(Boolean)
    .map((text): Sentence => ({ text, tokens: text.match(/[가-힣]+|[0-9]+|[A-Za-z]+/g) ?? [] }));
  const found: Found[] = [];
  for (const entry of dictionary) {
    const star = entry.id === 'celebrity' && findCelebrity(sentences);
    if (star) {
      found.push({
        id: entry.id, word: star.word, title: `연예인 ${star.word}, ${star.surname}씨 조상신이 나오는 꿈`, tone: entry.tone,
        text: `${star.word}의 ${star.real ? '본명 ' : ''}성씨는 ${star.surname}씨예요. ${star.surname}씨 집안의 조상신이 연예인의 모습으로 찾아온 꿈이라고 풀이해요.`,
        order: content.indexOf(star.word), specific: true,
      });
      continue;
    }
    const hit = findHit(entry, sentences);
    if (!hit) continue;
    const variant = entry.variants?.find((v) => new RegExp(v.when).test(hit.text));
    found.push({
      id: entry.id, group: entry.group, word: hit.word, title: variant?.title ?? entry.title,
      tone: variant?.tone ?? entry.tone, text: variant?.text ?? entry.text,
      order: content.indexOf(hit.word), specific: Boolean(variant),
    });
  }
  // 상황까지 맞는 풀이를 먼저, 그다음 글에 나온 순서대로.
  return found
    .sort((a, b) => Number(b.specific) - Number(a.specific) || Number(a.order < 0) - Number(b.order < 0) || a.order - b.order)
    // 엄마와 친구가 함께 나와도 같은 조상 풀이는 한 번만 보여 준다.
    .filter((r, i, all) => !r.group || all.findIndex((x) => x.group === r.group) === i)
    .slice(0, 8)
    .map(({ order, specific, group, ...rest }) => rest);
}

// 두 번 이상 나온 해몽을 많이 나온 순서로. 한 꿈에서는 한 번만 센다.
export function frequent(dreams: { content: string; tags: string[] }[], limit = 12): Frequent[] {
  const counts = new Map<string, number>();
  for (const d of dreams) {
    for (const { id } of interpret(d.content, d.tags)) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return dictionary
    .map(({ id, title }): Frequent => ({ id, title, count: counts.get(id) ?? 0 }))
    .filter((f) => f.count > 1)
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}
