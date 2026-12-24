// 문자열은 항상 텍스트 노드로 넣는다. 사용자가 적은 내용이 HTML로 해석되지 않는다.
// 이벤트 처리 함수는 쓰는 쪽에서 이벤트 타입을 적는다.
type Prop = string | number | boolean | null | undefined | ((event: never) => unknown);
export type Child = Node | string | false | null | undefined | 0 | Child[];

function flatten(children: Child[]): (Node | string)[] {
  return children.flatMap((c) => (Array.isArray(c) ? flatten(c) : c instanceof Node || typeof c === 'string' ? [c] : []));
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, Prop> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k === 'value') (el as HTMLInputElement).value = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...flatten(children));
  return el;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export const messageOf = (err: unknown) => (err instanceof Error ? err.message : '문제가 생겼어요.');

export async function api<T = unknown>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: object): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: method === 'GET' ? {} : { 'X-Dream-Diary': '1' },
      body: body instanceof Blob ? body : body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('서버에 연결할 수 없어요. 잠시 후 다시 해 주세요.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error ?? '문제가 생겼어요.', res.status);
  return data;
}

let timer: number | undefined;
export function toast(message: string): void {
  const el = document.getElementById('toast')!;
  el.textContent = message;
  el.classList.add('on');
  clearTimeout(timer);
  timer = setTimeout(() => el.classList.remove('on'), 3200);
}
