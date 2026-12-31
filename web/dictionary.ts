// 해몽 사전 목록에서 적은 말이 들어간 해몽만 남긴다. 스크립트가 꺼져 있으면 찾기 칸 없이 전체 목록이 보인다.
const input = document.querySelector<HTMLInputElement>('#find')!;
const none = document.querySelector<HTMLElement>('#none')!;
const items = [...document.querySelectorAll<HTMLElement>('#entries li')];

function filter() {
  const words = input.value.trim().split(/\s+/).filter(Boolean);
  let shown = 0;
  for (const item of items) {
    item.hidden = !words.every((w) => item.dataset.words!.includes(w));
    if (!item.hidden) shown++;
  }
  none.hidden = shown > 0;
}

input.addEventListener('input', filter);
input.closest('label')!.hidden = false;
filter();

export {};
