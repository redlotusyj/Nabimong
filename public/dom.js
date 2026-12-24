// 문자열은 항상 텍스트 노드로 넣는다. 사용자가 적은 내용이 HTML로 해석되지 않는다.
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}

export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: method === 'GET' ? {} : { 'X-Dream-Diary': '1' },
      body: body instanceof Blob ? body : body && JSON.stringify(body),
    });
  } catch {
    throw new Error('서버에 연결할 수 없어요. 잠시 후 다시 해 주세요.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? '문제가 생겼어요.'), { status: res.status });
  return data;
}

let timer;
export function toast(message) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.classList.add('on');
  clearTimeout(timer);
  timer = setTimeout(() => el.classList.remove('on'), 3200);
}
