// 서버와 화면이 주고받는 데이터의 모양. 한쪽만 고치면 타입 검사에서 걸린다.
export type Kind = 'good' | 'normal' | 'nightmare';
export type Tone = 'good' | 'neutral' | 'bad';

export interface DreamInput {
  date: string;
  kind: Kind;
  content: string;
  tags: string[];
  images: string[];
  mood: number | null;
  body: number | null;
  conditionNote: string;
}

export interface Dream extends DreamInput {
  id: number;
  createdAt: string;
}

export interface Interpretation {
  id: string;
  word: string;
  title: string;
  tone: Tone;
  text: string;
}

export interface DreamWithReading extends Dream {
  interpretations: Interpretation[];
}

// 내 꿈에 여러 번 나온 해몽. id는 해몽 사전의 주소(/dream/<id>)이기도 하다.
export interface Frequent {
  id: string;
  title: string;
  count: number;
}

export interface TagCount {
  tag: string;
  count: number;
}

export interface Account {
  email: string;
  // Google로만 가입했으면 false.
  hasPassword: boolean;
  hasGoogle: boolean;
}

export interface CodeRequest {
  token: string;
  mailSent: boolean;
}

export interface SignInOptions {
  google: boolean;
  analytics: string | null;
}

export interface Update {
  version: string;
  date: string;
  changes: string[];
}
