// 画像の貼り付け（指示の入力欄・作業セッションの質問への答え・返事のモーダル・カードの一言の欄）。Cmd+V（Ctrl+V）・ドラッグ＆ドロップ・「画像」ボタンで足し、小さな見本を並べる。
// 送るときは images()（[{ name, data }]。data は data: URL）を POST /api/messages（カードの答えなら POST /api/items/:id/answer）の images に載せる。サーバーが中身で種類と大きさを確かめ直す。
// 上限はサーバー（scripts/inbox.mjs の MAX_IMAGES・MAX_IMAGE_BYTES・IMAGE_EXT）と同じ。ここで先に断るのは、送ってから断られるのを避けるため。
'use strict';

const PASTE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const PASTE_MAX = 5;
const PASTE_MAX_BYTES = 10 << 20;

// imagePicker({ list, onchange, onerror }) → { strip, button, attach(el), images(), count(), clear() }
//   list      書きかけの画像を覚えておく配列（描き直しても失わないよう、呼ぶ側の draft に持たせる）。要素は { name, data, size }
//   strip     見本の並び（空なら隠れる）。button は「画像」ボタン（ファイルを選ぶ）
//   attach    貼り付け（paste）を受ける入力欄と、落とす（drop）場所を登録する
function imagePicker({ list, onchange, onerror }) {
  const strip = h('div', { class: 'thumbs', 'aria-label': '送る画像' });
  const file = h('input', { type: 'file', accept: PASTE_TYPES.join(','), multiple: true, hidden: true, onchange: () => { add([...file.files]); file.value = ''; } });
  const button = h('button', { class: 'btn img-btn', type: 'button', title: `画像を足す（Cmd+V で貼る・ドラッグでも。png・jpg・gif・webp、1枚 ${PASTE_MAX_BYTES >> 20}MB・${PASTE_MAX} 枚まで）`, 'aria-label': '画像を足す', onclick: () => file.click() }, h('span', { class: 'img-ico', 'aria-hidden': 'true' }), file);
  const draw = () => {
    strip.replaceChildren(...list.map((x, i) => h('figure', { class: 'thumb', title: `${x.name || '画像'}（${(x.size / 1024).toFixed(0)}KB）` },
      h('img', { src: x.data, alt: x.name || `画像 ${i + 1}` }),
      h('button', { type: 'button', class: 'thumb-x', 'aria-label': `${x.name || `画像 ${i + 1}`} を外す`, text: '×', onclick: () => { list.splice(i, 1); draw(); onchange(); } }))));
    strip.hidden = !list.length;
  };
  async function add(files) {
    for (const f of files) {
      if (!PASTE_TYPES.includes(f.type)) { onerror(`${f.name || 'そのファイル'} は送れません（png・jpg・gif・webp だけ）`); continue; }
      if (f.size > PASTE_MAX_BYTES) { onerror(`${f.name || '画像'} が大きすぎます（1枚 ${PASTE_MAX_BYTES >> 20}MB まで）`); continue; }
      if (list.length >= PASTE_MAX) { onerror(`画像は ${PASTE_MAX} 枚までです`); break; }
      const data = await new Promise((ok, ng) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => ng(r.error); r.readAsDataURL(f); }).catch(() => null);
      if (data) list.push({ name: f.name && f.name !== 'image.png' ? f.name : '', data, size: f.size });
    }
    draw();
    onchange();
  }
  function attach(input, dropZone) {
    // 貼ったものに画像があれば取る（文字も一緒なら、文字はそのまま入力欄に入る）
    input.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (!files.length) return;
      if (!(e.clipboardData.getData('text/plain') || '').trim()) e.preventDefault();
      add(files);
    });
    const zone = dropZone || input;
    zone.addEventListener('dragover', (e) => {
      if (![...(e.dataTransfer?.items || [])].some((x) => x.kind === 'file')) return;
      e.preventDefault();
      zone.classList.add('drop-on');
    });
    zone.addEventListener('dragleave', (e) => { if (!zone.contains(e.relatedTarget)) zone.classList.remove('drop-on'); });
    zone.addEventListener('drop', (e) => {
      zone.classList.remove('drop-on');
      const files = [...(e.dataTransfer?.files || [])];
      if (!files.length) return;
      e.preventDefault();
      add(files);
    });
  }
  draw();
  return {
    strip, button, attach,
    images: () => list.map((x) => ({ name: x.name || null, data: x.data })),
    count: () => list.length,
    clear: () => { list.length = 0; draw(); onchange(); },
  };
}

// 送った指示に付いている画像の見本（押すと別タブで原寸）
function sentThumbs(item) {
  if (!item.images || !item.images.length) return null;
  return h('div', { class: 'thumbs sent' }, item.images.map((x, i) => h('a', { class: 'thumb', href: x.url, target: '_blank', rel: 'noopener', title: x.name || `画像 ${i + 1}` },
    h('img', { src: x.url, alt: x.name || `画像 ${i + 1}`, loading: 'lazy' }))));
}
