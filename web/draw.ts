import { h } from './dom.ts';

const SIZE = 1080;
const PAPER = '#241c16';
type Point = [number, number];
interface Stroke {
  color: string;
  width: number;
  points: Point[];
}
type Option<T> = [name: string, value: T, face: Node];

const INKS: [string, string][] = [['흰색', '#f1e6d4'], ['노랑', '#e9b44c'], ['빨강', '#d9604a'], ['초록', '#8fae6b'], ['파랑', '#6f9fc4'], ['보라', '#a583bd'], ['검정', '#080605']];
const WIDTHS: [string, number][] = [['가늘게', 8], ['보통', 20], ['굵게', 52]];

// 그림판을 띄우고, 완료하면 PNG Blob을, 취소하면 null을 돌려준다.
export function openDrawing(): Promise<Blob | null> {
  return new Promise((resolve) => {
    const strokes: Stroke[] = [];
    let color = INKS[0][1], width = WIDTHS[1][1];
    let current: Stroke | null = null, pointer: number | null = null, result: Blob | null = null;
    const canvas = h('canvas', { width: SIZE, height: SIZE, 'aria-label': '그림판' });
    const ctx = canvas.getContext('2d')!;
    ctx.lineCap = ctx.lineJoin = 'round';

    function drawStroke(s: Stroke) {
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width;
      ctx.beginPath();
      ctx.moveTo(...s.points[0]);
      for (let i = 1; i < s.points.length; i++) {
        const [x0, y0] = s.points[i - 1], [x, y] = s.points[i];
        ctx.quadraticCurveTo(x0, y0, (x0 + x) / 2, (y0 + y) / 2);
      }
      ctx.lineTo(...s.points[s.points.length - 1]);
      ctx.stroke();
    }
    function redraw() {
      ctx.fillStyle = PAPER;
      ctx.fillRect(0, 0, SIZE, SIZE);
      strokes.forEach(drawStroke);
      undo.disabled = done.disabled = !strokes.length;
    }
    const at = (e: PointerEvent): Point => {
      const r = canvas.getBoundingClientRect();
      return [(e.clientX - r.left) / r.width * SIZE, (e.clientY - r.top) / r.height * SIZE];
    };
    canvas.addEventListener('pointerdown', (e) => {
      if (pointer != null || e.button) return;
      e.preventDefault();
      pointer = e.pointerId;
      canvas.setPointerCapture(pointer);
      current = { color, width, points: [at(e)] };
      strokes.push(current);
      redraw();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerId !== pointer || !current) return;
      const stroke = current;
      const events = e.getCoalescedEvents?.() ?? [];
      (events.length ? events : [e]).forEach((p) => stroke.points.push(at(p)));
      drawStroke(stroke);
    });
    const end = (e: PointerEvent) => { if (e.pointerId === pointer) { pointer = current = null; redraw(); } };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);

    const picker = <T>(items: Option<T>[], isOn: (item: Option<T>) => boolean, pick: (item: Option<T>) => void) => {
      const row = h('div', { class: 'inks' });
      const paint = () => [...row.children].forEach((b, i) => b.setAttribute('aria-pressed', String(isOn(items[i]))));
      row.append(...items.map((item) => h('button', {
        type: 'button', 'aria-label': item[0], onclick: () => { pick(item); paint(); },
      }, item[2])));
      paint();
      return row;
    };
    const swatch = (c: string) => { const s = h('span', { class: 'swatch' }); s.style.background = c; return s; };
    const dot = (w: number) => { const s = h('span'); s.style.width = s.style.height = `${6 + w / 2.6}px`; return s; };

    const undo = h('button', { type: 'button', class: 'quiet', onclick: () => { strokes.pop(); redraw(); } }, '되돌리기');
    const done = h('button', { type: 'button', class: 'primary', onclick: () => canvas.toBlob((b) => { result = b; dialog.close(); }, 'image/png') }, '붙이기');
    const confirmLeave = () => !strokes.length || confirm('그리던 그림을 버릴까요?');
    const dialog: HTMLDialogElement = h('dialog', { class: 'draw', 'aria-label': '그림 그리기' },
      h('div', { class: 'bar' },
        h('button', { type: 'button', class: 'quiet', onclick: () => confirmLeave() && dialog.close() }, '취소'), undo, done),
      h('div', { class: 'stage' }, canvas),
      picker<string>([...INKS.map(([n, c]): Option<string> => [n, c, swatch(c)]), ['지우개', PAPER, h('b', { class: 'eraser' }, '지움')]], (i) => i[1] === color, (i) => { color = i[1]; }),
      picker(WIDTHS.map(([n, w]): Option<number> => [n, w, dot(w)]), (i) => i[1] === width, (i) => { width = i[1]; }));
    dialog.addEventListener('cancel', (e) => { if (!confirmLeave()) e.preventDefault(); });
    dialog.addEventListener('close', () => { dialog.remove(); resolve(result); });
    document.body.append(dialog);
    redraw();
    dialog.showModal();
  });
}

// 사진은 긴 변 1600px JPEG로 줄여 올린다. 용량이 줄고 위치 정보도 함께 지워진다.
export async function shrinkPhoto(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => { throw new Error('열 수 없는 이미지예요.'); });
    const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = h('canvas', { width: Math.round(img.naturalWidth * k), height: Math.round(img.naturalHeight * k) });
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('이미지를 줄이지 못했어요.'))), 'image/jpeg', 0.85));
  } finally {
    URL.revokeObjectURL(url);
  }
}
