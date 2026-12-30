// 브라우저의 음성 인식으로 말을 글로 바꾼다. 소리는 나비몽 서버로 보내지 않는다.
// 쓰는 만큼만 적은 타입. TypeScript 기본 타입에는 아직 SpeechRecognition이 없다.
export interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
export type VoiceEnd = 'stopped' | 'silent' | 'blocked' | 'offline';
export interface Listening {
  stop(): void;
  cancel(): void;
}

const join = (a: string, b: string) => [a, b].filter(Boolean).join(' ');

// 말이 바뀔 때마다 onText에 지금까지 들은 전부를 넘긴다. 멈추면 onEnd를 한 번만 부른다.
export function listen(create: () => Recognition, continuous: boolean, onText: (heard: string) => void, onEnd: (why: VoiceEnd) => void): Listening {
  let rec: Recognition;
  let before = '';
  let silent = 0;
  let why: VoiceEnd | null = null;
  let over = false;
  const finish = (reason: VoiceEnd) => {
    if (over) return;
    over = true;
    onEnd(reason);
  };

  function run() {
    let said = '';
    rec = create();
    rec.lang = 'ko-KR';
    rec.continuous = continuous;
    rec.interimResults = true;
    rec.onresult = (e) => {
      if (over) return;
      said = Array.from(e.results, (r) => r[0].transcript.trim()).filter(Boolean).join(' ');
      onText(join(before, said));
    };
    rec.onerror = ({ error }) => {
      if (error === 'network') why ??= 'offline';
      else if (error !== 'no-speech' && error !== 'aborted') why ??= 'blocked';
    };
    // 브라우저는 잠깐 말을 쉬어도 듣기를 끝낸다. 직접 멈출 때까지 이어서 듣되, 두 번 내리 조용하면 끝낸다.
    rec.onend = () => {
      if (over) return;
      before = join(before, said);
      silent = said ? 0 : silent + 1;
      if (silent >= 2) why ??= 'silent';
      if (why) finish(why);
      else run();
    };
    try { rec.start(); } catch { finish('blocked'); }
  }
  run();

  return {
    // 멈춘 뒤에도 마지막 말이 마저 적히도록 잠시 기다린다.
    stop() {
      why ??= 'stopped';
      rec.stop();
      setTimeout(() => finish('stopped'), 1500);
    },
    // 화면을 떠날 때. 더 적지 않고 바로 마이크를 끈다.
    cancel() {
      over = true;
      rec.abort();
    },
  };
}
