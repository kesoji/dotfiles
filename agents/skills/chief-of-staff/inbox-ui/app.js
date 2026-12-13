// CoS 受け箱の画面。API（/api/items・/api/items/:id/images/:n・/api/items/:id/answer-images/:n・/api/items/:id/answer・/api/items/:id/read・/api/items/:id/lines/:lineId・/api/chiefs・/api/lists/file・/api/messages・/api/todos・/api/todos/done・/api/approvals・/api/approvals/:id/choose・/api/events）だけに依存する。
// 項目の形は ../inbox-schema.md。作り直すときは、このディレクトリを差し替える（cos inbox serve --ui-dir）。
'use strict';

const $ = (id) => document.getElementById(id);
const KINDS = ['ask', 'review', 'todo', 'tell'];
const FILTER_KINDS = [...KINDS, 'tfile']; // 種類の絞り込み（Mac は ⌃1〜5・Mac 以外は Alt+1〜5）。tfile＝TODO ファイルの行（受け箱の項目ではない）
const state = {
  items: [],
  counts: { ask: 0, review: 0, todo: 0, tell: 0 },
  staleAskDays: 3,
  reveal: false, // サーバーが「Finder で開く」に対応しているか（GET /api/items の reveal）
  filter: urlView().cos ?? (load('cos-inbox-filter') || ''), // URL（?cos=）が先、無ければ前に選んだもの
  kind: (() => { const k = urlView().kind ?? load('cos-inbox-kind'); return FILTER_KINDS.includes(k) ? k : ''; })(), // 種類の絞り込み（CoS の絞り込みとは独立。両方が効く。URL は ?kind=）
  drafts: new Map(), // id → { choice, text, rejecting }（描き直しても書きかけを失わない）
  openRows: new Set(), // この画面で開いた1行の項目（読むだけ・済んだもの）の id。既読になって行が作り直されても開いたまま保つ（読み直すまで）
  kept: new Set(), // 既読になって、薄くなっている途中の「読むだけ」（fade.js の makeFader が出し入れする。消えるまで列・スレッドに残す）
  openBodies: new Set(), // 長い本文を全部開いている項目の id（描き直しても開閉を保つ）
  openCards: (() => { try { const v = JSON.parse(load('cos-inbox-open-cards') || '[]'); return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string' && !x.startsWith('thread:')) : []); } catch { return new Set(); } })(), // 開いているカードの key（項目の id・作業セッションの質問の id・`msg:指示の id`＝送った指示の行）。localStorage に覚える
  derive: null, // 指示の派生の森（thread.js の deriveForest。render のたびに作り直す）
  treeRange: load('cos-inbox-tree-range') === 'today' ? 'today' : 'week', // つながりの木の期間（今日・この7日）
  threads: new Map(), // 指示の id → スレッド（thread.js の buildThreads。render のたびに作り直す）
  busy: new Set(),
  chiefs: [], // GET /api/chiefs（記録されている CoS と状況）
  compose: { to: '', text: '', sending: false, images: [], todo: null }, // 指示の書きかけ（to は CoS の dir。images は貼った画像・todo は「話す」で選んだ TODO の行）
  todos: [], // GET /api/todos の chiefs（TODO ファイルを持つ CoS と、その行）
  todosLoaded: false,
  today: '', // サーバーの今日（YYYY-MM-DD）
};

// 絞り込み（CoS・種類）は URL のクエリ（?cos=名前&kind=種類）にも持つ。切り替えるたびに履歴に積み、
// ブラウザやマウスの戻る・進むボタンで前の絞り込みに戻る（popstate）。再読み込みしても同じ絞り込みで開く。
function urlView() {
  const q = new URLSearchParams(location.search);
  return { cos: q.get('cos'), kind: q.get('kind') };
}
function viewUrl() {
  const q = new URLSearchParams(location.search);
  if (state.filter) q.set('cos', state.filter); else q.delete('cos');
  if (state.kind) q.set('kind', state.kind); else q.delete('kind');
  const s = q.toString();
  return `${location.pathname}${s ? `?${s}` : ''}${location.hash}`;
}
function pushView() {
  const u = viewUrl();
  if (u !== `${location.pathname}${location.search}${location.hash}`) history.pushState(null, '', u);
}
window.addEventListener('popstate', () => {
  const v = urlView();
  state.filter = v.cos || '';
  state.kind = FILTER_KINDS.includes(v.kind) ? v.kind : '';
  save('cos-inbox-filter', state.filter);
  save('cos-inbox-kind', state.kind);
  render();
});

function load(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function save(key, v) {
  try { localStorage.setItem(key, v); } catch { /* 覚えられなくても動く */ }
}

// ───── 時刻 ─────
function ago(iso) {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return 'たった今';
  if (s < 5400) return `${Math.round(s / 60)}分前`;
  if (s < 129600) return `${Math.round(s / 3600)}時間前`;
  return `${Math.floor(s / 86400)}日前`;
}
function isStale(item) {
  return (item.kind === 'ask' || item.kind === 'todo') && item.status === 'open' && Date.now() - Date.parse(item.createdAt) >= state.staleAskDays * 86400000;
}

// ───── API ─────
async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error || `失敗しました（${res.status}）`), { status: res.status });
  return json;
}

let errorTimer = null;
function showError(msg) {
  const el = $('error');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(errorTimer);
  errorTimer = setTimeout(() => { el.hidden = true; }, 8000);
}

let loading = null;
let again = false;
function refresh() { // 全件を取り直す。取り直している最中に次の知らせが来たら、終わってからもう一度。
  if (loading) { again = true; return loading; }
  loading = (async () => {
    try {
      // CoS の状況は取れなくても受け箱は出す（古い版のサーバーには /api/chiefs が無い）
      // TODO も同じ（古い版のサーバーには /api/todos が無い＝TODO の欄を出さない）
      // 承認待ち（approvals.js）も同じ（古い版のサーバーには /api/approvals が無い＝欄を出さない）
      const [j, c, t, ap] = await Promise.all([api('GET', '/api/items'), api('GET', '/api/chiefs').catch(() => null), api('GET', '/api/todos').catch(() => null), api('GET', '/api/approvals').catch(() => null)]);
      if (c) state.chiefs = c.chiefs || [];
      state.todos = t ? t.chiefs || [] : [];
      state.today = t ? t.today : '';
      state.todosLoaded = true;
      state.items = j.items;
      state.counts = j.counts;
      state.staleAskDays = j.staleAskDays ?? 3;
      state.reveal = Boolean(j.reveal); // 古い版のサーバーには無い＝Finder の押しボタンを出さない
      approvals.update(ap ? ap.approvals || [] : []); // 承認待ちのカード（通知はフックが terminal-notifier で出す）。render の前に入れる（タブの題と favicon の件数に足すため）
      render();
      webNotify.scan(state.items, workerQuestions(state.chiefs, state.items)); // 新しく届いた手の要るものを通知する（notify.js）
      webNotify.openFromUrl(); // ?item=<id>（terminal-notifier の通知から開いた）
    } catch (e) {
      showError(`受け箱を読めません: ${e.message}`);
    } finally {
      loading = null;
      if (again) { again = false; refresh(); }
    }
  })();
  return loading;
}

async function act(id, path, body) {
  if (state.busy.has(id)) return;
  state.busy.add(id);
  try {
    await api('POST', `/api/items/${encodeURIComponent(id)}/${path}`, body || {});
    state.drafts.delete(id);
  } catch (e) {
    showError(e.message);
  } finally {
    state.busy.delete(id);
    refresh();
  }
}

// ───── 押し出し（SSE）。切れたら自動でつなぎ直し、つながるたびに全件を取り直す ─────
function setConn(s) {
  const el = $('conn');
  el.dataset.state = s;
  el.textContent = { live: '同期中', lost: '切れました。つなぎ直しています…', connecting: 'つないでいます…' }[s];
}
// 通知を出せる（notify.js の webNotify.enabled）あいだは ?notify=1 でつなぐ＝サーバーが数え、CLI は macOS の通知を出さない。
// 通知を入れる・切るたびに、つなぎ直して申告し直す。
let es = null;
function connect() {
  if (es) es.close();
  const me = new EventSource(webNotify.enabled() ? '/api/events?notify=1' : '/api/events');
  es = me;
  me.addEventListener('hello', () => { setConn('live'); webNotify.connected(); refresh(); });
  me.addEventListener('change', () => refresh());
  me.addEventListener('alert', (e) => { try { webNotify.alert(JSON.parse(e.data)); } catch { /* 読めない知らせは捨てる */ } });
  me.onerror = () => {
    if (es !== me) return;
    setConn('lost');
    if (me.readyState === EventSource.CLOSED) { // ブラウザがつなぎ直しをやめたときは自分でやり直す
      me.close();
      setTimeout(() => { if (es === me) connect(); }, 1500);
    }
  };
}
webNotify.onChange = () => connect();

// ───── 複数行の入力欄 ─────
// Enter で送る・Shift+Enter で改行。⌘Enter（Mac 以外は Ctrl+Enter）でも送る。
// 日本語の変換を確定する Enter（isComposing / keyCode 229）では送らない。
// 行が増えたら高さを伸ばす（上限は CSS の max-height。超えたらスクロール）。
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
// 種類の絞り込みの修飾キー（Mac は Control、Mac 以外は Alt。Mac 以外の Ctrl は CoS の切り替えに使う）
const KIND_MOD = IS_MAC ? 'Control' : 'Alt';
const KIND_MOD_HINT = IS_MAC ? '⌃' : 'Alt+';
const MOD_ENTER = IS_MAC ? '⌘Enter' : 'Ctrl+Enter';
function grow(ta) {
  if (!ta.isConnected) return;
  ta.style.height = 'auto';
  ta.style.height = `${ta.scrollHeight + 2}px`;
}
function autoText({ value = '', placeholder = '', label = '', oninput, onsubmit }) {
  const ta = h('textarea', {
    class: 'auto', rows: 1, value, placeholder, 'aria-label': label, autocomplete: 'off',
    oninput: () => { grow(ta); if (oninput) oninput(ta.value); },
    onkeydown: (e) => {
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
      const mod = IS_MAC ? e.metaKey : e.ctrlKey;
      if (!mod && e.shiftKey) return; // 改行
      e.preventDefault();
      if (onsubmit) onsubmit();
    },
  });
  requestAnimationFrame(() => grow(ta)); // DOM に入ってから高さを合わせる（書きかけを戻したとき）
  return ta;
}

// ───── CoS ごとの色 ─────
// 名前のハッシュで色を決め、ほかの CoS とぶつかったら次の色へずらす（開番地法）。
// 一度決まった色は localStorage に覚えて、CoS が増えても変えない。
const PALETTE = [
  ['#e3f0ff', '#1f5fbf'], ['#e6f6ea', '#1d7a3a'], ['#fdeee2', '#b3541e'], ['#f3e8fd', '#7b3fc4'],
  ['#fde8ef', '#b8326a'], ['#e2f5f5', '#14787a'], ['#fbf3d9', '#8a6a00'], ['#ececf9', '#4447b0'],
  ['#f9e6e3', '#a8382a'], ['#e9f2df', '#4f7a1c'], ['#e5eef3', '#3d6278'], ['#f6e9df', '#7d5232'],
];
function fnv1a(s) {
  let x = 0x811c9dc5;
  for (const ch of s) { x ^= ch.codePointAt(0); x = Math.imul(x, 0x01000193) >>> 0; }
  return x;
}
const colors = (() => { try { return JSON.parse(load('cos-inbox-colors') || '{}'); } catch { return {}; } })();
function colorOf(name) {
  if (colors[name] === undefined) {
    const used = new Set(Object.values(colors));
    let i = fnv1a(name) % PALETTE.length;
    for (let n = 0; n < PALETTE.length && used.has(i); n++) i = (i + 1) % PALETTE.length; // 全部使い切ったら重なってよい
    colors[name] = i;
    save('cos-inbox-colors', JSON.stringify(colors));
  }
  return PALETTE[colors[name]];
}
// 色は data-chief の CSS で付ける（描き直さずに済む）
function paintChiefs(names) {
  const css = [...names].sort().map((n) => { const [bg, fg] = colorOf(n); return `[data-chief="${CSS.escape(n)}"]{--c-bg:${bg};--c-fg:${fg}}`; }).join('\n');
  let el = document.getElementById('chief-colors');
  if (!el) { el = h('style', { id: 'chief-colors' }); document.head.append(el); }
  if (el.textContent !== css) el.textContent = css;
}
const chiefTag = (name) => h('span', { class: 'tag', 'data-chief': name, text: name });

// ───── 描く ─────
function whoBlock(item) {
  return h('span', { class: 'who' }, chiefTag(item.chief.name), item.worker ? ` / ${item.worker}` : null);
}

// ───── カードの開け閉め ─────
// 要返事・確認依頼・やること・作業セッションの質問のカードは、最初は閉じて出す（頭の行と題だけ）。題か頭の行を押すと開き、もう一度で閉じる。
// details/summary なのでキーボード（Tab で移って Enter・Space）でも開け閉めできる。開いたものは state.openCards に覚え、描き直し・再読み込みでも閉じ直さない。
function saveOpenCards() { save('cos-inbox-open-cards', JSON.stringify([...state.openCards])); }
// key が null（構成図のポップアップの中のカード）は、最初から開いて出し、開閉は覚えない。
function foldCard(key, head, ...rest) {
  const d = h('details', { class: 'cfold', open: key === null || state.openCards.has(key) },
    h('summary', { class: 'chead', title: '押すと開く・閉じる' }, ...head),
    h('div', { class: 'cbody' }, ...rest));
  if (key === null) return d;
  d.dataset.key = key;
  d.addEventListener('toggle', () => {
    if (d.open === state.openCards.has(key)) return;
    if (d.open) state.openCards.add(key); else state.openCards.delete(key);
    saveOpenCards();
    syncFoldAll();
  });
  return d;
}
// 上のバーの「全部開く・全部閉じる」。いま画面に出ているカードのどれかが閉じていれば「全部開く」
const foldAllBtn = h('button', { class: 'fold-all', type: 'button', id: 'fold-all', hidden: true });
function visibleFolds() { return [...document.querySelectorAll('#cols .col:not([hidden]) details.cfold')]; }
function syncFoldAll() {
  const ds = visibleFolds();
  foldAllBtn.hidden = !ds.length;
  const anyClosed = ds.some((d) => !d.open);
  foldAllBtn.textContent = anyClosed ? '全部開く' : '全部閉じる';
  foldAllBtn.setAttribute('aria-label', anyClosed ? 'カードを全部開く' : 'カードを全部閉じる');
}
foldAllBtn.addEventListener('click', () => {
  const ds = visibleFolds();
  const want = ds.some((d) => !d.open);
  for (const d of ds) {
    d.open = want;
    if (want) state.openCards.add(d.dataset.key); else state.openCards.delete(d.dataset.key);
  }
  saveOpenCards();
  syncFoldAll();
});

// 本文。長い本文は、カードでは最初の約2行だけを出し、2行目の途中から下へ透明にしていく（題と選択肢を先に見せる）。
// 「▸ 本文を開く」か薄くなっている本文を押すと全部が開く。開いたら本文の上と下に「▾ 本文を閉じる」を出し、どちらでも閉じられる。
// 押したボタンの場所で開閉を続けられるよう、開け閉めの後は、代わりに出たボタンが押したボタンと同じ高さに来るようにスクロールを合わせる
// （開く → 上の「閉じる」がそこに来る・閉じる → 「開く」がそこに来る）。開閉は state.openBodies に覚える（描き直しても保つ）。
// preview: false（1行の項目を開いたときの本文・時系列の1件）は、開いた時点で全部を出す（開閉のボタンは無い）。
function bodyBlock(item, preview = true) {
  if (!item.body || !item.body.trim()) return null;
  const body = h('div', { class: 'body' }, markdown(item.body, item.repo));
  if (!preview || !(item.body.length > 700 || item.body.split('\n').length > 14)) return body;
  const top = h('button', { class: 'fold-btn fold-top', type: 'button', text: '本文を閉じる', 'aria-expanded': 'true' });
  const btn = h('button', { class: 'fold-btn', type: 'button' });
  const wrap = h('div', { class: 'fold' }, top, body, btn);
  const set = (open) => {
    wrap.classList.toggle('open', open);
    top.hidden = !open;
    btn.textContent = open ? '本文を閉じる' : '本文を開く';
    btn.setAttribute('aria-expanded', String(open));
    if (open) state.openBodies.add(item.id); else state.openBodies.delete(item.id);
  };
  // from（押したボタン）の画面の高さに、開閉の後に出ているボタン（開いたら上の「閉じる」・閉じたら「開く」）を合わせる
  const toggleAt = (from) => {
    const y = from.getBoundingClientRect().top;
    const open = !wrap.classList.contains('open');
    set(open);
    const to = open ? top : btn;
    keepAt(to, y);
    to.focus({ preventScroll: true });
  };
  top.addEventListener('click', () => toggleAt(top));
  btn.addEventListener('click', () => toggleAt(btn));
  body.addEventListener('click', (e) => { // 薄くなっている本文を押しても開く（中のリンクはそのまま開く）
    if (wrap.classList.contains('open') || e.target.closest('a')) return;
    set(true);
  });
  set(state.openBodies.has(item.id));
  return wrap;
}
// el の画面の高さが y になるようにスクロールする（スクロールする入れ物＝構成図のポップアップなどがあればその中、無ければページ）
function keepAt(el, y) {
  const dy = el.getBoundingClientRect().top - y;
  if (!dy) return;
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) { p.scrollTop += dy; return; }
  }
  window.scrollBy(0, dy);
}

// 手元のファイルのリンクは、もう片方のホスト名（127.0.0.1 ⇄ localhost）の URL で開く。同じサーバーだがオリジンが別なので、
// アプリ（PWA）の窓の中ではなく、ブラウザの別タブで開く（PWA の範囲は入れたときのオリジンだけ）。どちらでもないホスト名なら同じオリジンのまま。
const ALT_ORIGIN = (() => {
  const other = { '127.0.0.1': 'localhost', localhost: '127.0.0.1' }[location.hostname];
  return other ? `${location.protocol}//${other}${location.port ? `:${location.port}` : ''}` : '';
})();
// 手元の .md は view.html で Markdown として表示する（元のテキストはそこから開ける）。.html はサーバーが sandbox 付きの HTML で返す。
function linkHref(l, repo) {
  const url = l.url || l.href;
  if (!url.startsWith('/api/')) return url;
  if (/\.(md|markdown)$/i.test(l.href)) return `${ALT_ORIGIN}/view.html?src=${encodeURIComponent(url)}&name=${encodeURIComponent(l.label)}${repo ? `&repo=${encodeURIComponent(repo)}` : ''}`;
  return `${ALT_ORIGIN}${url}`;
}
// 手元のファイルのリンク（サーバーが file に様子を付ける）。大きすぎる・フォルダは画面で出せないので案内に替え、
// サーバーが対応していれば（state.reveal）「Finder で開く」を添える。別の Mac の項目（id が @ で始まる）には出さない（Finder はその Mac で開く）。
const LINK_NOTE = { big: (f) => `大きすぎて画面では出せません（${(f.size / 1048576).toFixed(1)}MB）`, dir: () => 'フォルダです', missing: () => 'ファイルがありません', other: () => '画面では出せません' };
function linkItem(item, l, i) {
  const f = l.file;
  const open = !f || f.view === 'ok' ? h('a', { href: linkHref(l, item.repo), target: '_blank', rel: 'noopener noreferrer', text: `${l.label} を開く` }) : null;
  const note = open ? null : h('span', { class: 'link-note', text: `${l.label}: ${(LINK_NOTE[f.view] || LINK_NOTE.other)(f)}` });
  const canReveal = f && f.view !== 'missing' && state.reveal && !String(item.id).startsWith('@');
  const reveal = canReveal ? h('button', { type: 'button', class: 'reveal', title: 'この Mac の Finder で場所を開きます（ファイルは選んだ状態）', text: 'Finder で開く', onclick: (e) => revealLink(item, i, e.currentTarget) }) : null;
  return note || reveal ? h('span', { class: 'link-file' }, open, note, reveal) : open;
}
async function revealLink(item, i, btn) {
  btn.disabled = true;
  try {
    await api('POST', `/api/items/${encodeURIComponent(item.id)}/links/${i}/reveal`, {});
  } catch (e) {
    showError(`Finder で開けません: ${e.message}`);
  } finally {
    btn.disabled = false;
  }
}
function linksBlock(item) {
  if (!item.links || !item.links.length) return null;
  return h('div', { class: 'links' }, item.links.map((l, i) => linkItem(item, l, i)));
}

// 指示への返事なら、元の指示を1行で出す
function replyOf(item) {
  if (!item.replyTo) return null;
  const m = state.items.find((x) => x.id === item.replyTo);
  return h('span', { class: 'reply-to', text: `↩ 指示「${m ? m.title : item.replyTo}」への返事` });
}

function metaBlock(item) {
  return h('div', { class: 'meta' },
    whoBlock(item),
    h('span', { text: '・' }),
    h('span', { class: 'age' }),
    h('span', { class: 'badge', text: `${state.staleAskDays}日以上`, hidden: true }),
    replyOf(item),
    item.todoLine ? h('span', { class: 'reply-to', text: `☑ TODO「${item.todoLine.title}」から（「やった」で TODO も済になる）` }) : null);
}

function draftOf(id) {
  if (!state.drafts.has(id)) state.drafts.set(id, { choice: null, text: '', rejecting: false, images: [] });
  return state.drafts.get(id);
}

// ───── 答えずに送る質問・読むだけへの返事（POST /api/messages の replyTo に項目の id） ─────
// カードの一言の欄の文を、答えにせずに、その項目を出した CoS への指示として送る。項目は未対応のまま残る。
// スレッドの中の項目なら、そのスレッドの続きの指示になる（replyTo＝頭・inReplyTo＝この項目）。スレッドに属さない項目なら、inReplyTo だけを持つ新しいスレッドの頭になる。
// 欄の Enter で質問を送ることはない（送るのはボタン）。要返事のカードの Enter は「返す」（askCard）。確認依頼とやることの一言の欄は、Enter では何も送らない。
// 欄には画像も貼れる（cardPics。指示の欄と同じ）。答えなら POST /api/items/:id/answer の images に、質問なら POST /api/messages の images に載せる。
const ANSWER_KEY_HINT = 'Shift+Enter で改行・送るのはボタン・画像は Cmd+V かドラッグ';
const hasDraft = (d) => Boolean(d.text.trim() || d.images.length);
const draftImages = (d) => (d.images.length ? d.images.map((x) => ({ name: x.name || null, data: x.data })) : undefined);
function questionButton(item, d, after) {
  const b = h('button', { class: 'btn', type: 'button', text: '質問する', title: '答えずに、書いた文（と画像）を CoS に送る（この項目は残る）', disabled: !hasDraft(d) });
  b.onclick = async () => {
    const text = d.text.trim();
    if (!hasDraft(d) || d.sending) return;
    d.sending = true; b.disabled = true;
    try {
      await api('POST', '/api/messages', { to: item.chief.dir, text, images: draftImages(d), replyTo: item.id });
      d.text = '';
      d.images.length = 0;
      after();
    } catch (err) {
      showError(err.message);
    } finally {
      d.sending = false; b.disabled = !hasDraft(d); refresh();
    }
  };
  return b;
}
// カードの一言の欄の画像（paste.js の imagePicker）。描き直すたびに作り直す（書きかけの画像は d.images に残る）。
// 返す { pics, box(row) }: box は見本の並びと一言の段を包む要素（落とす場所）。欄（row の textarea）に貼り付けを登録する。
function cardPics(d, onchange) {
  const pics = imagePicker({ list: d.images, onchange, onerror: showError });
  return {
    pics,
    box(row) {
      const el = h('div', { class: 'reply-box' }, pics.strip, row);
      pics.attach(row.querySelector('textarea'), el);
      return el;
    },
  };
}
// この項目への返事（あなたが送った指示）。カードと1行の中に、送った順に「送った（CoS は未読）→ CoS が読んだ」で並べる。押すとその指示へ
const sentAbout = (id) => state.items.filter((m) => m.kind === 'message' && m.inReplyTo === id && m.status !== 'withdrawn').sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
function paintSent(el, item) {
  const ul = el.querySelector('.q-sent');
  if (!ul) return;
  ul.replaceChildren(...sentAbout(item.id).map((m) => h('li', { class: m.status === 'open' ? 'pending' : '' },
    h('button', { class: 'wa-t q-jump', type: 'button', title: '送った指示へ', text: m.body, onclick: () => (m.replyTo ? jumpToItem(m.id) : jumpToTalk(m.id)) }),
    h('span', { class: 'state', text: msgState(m) }),
    h('span', { class: 'age', text: ago(m.createdAt) }))));
}

function askCard(item, inPop = false) {
  const d = draftOf(item.id);
  const opts = item.options || [];
  const send = h('button', { class: 'btn primary', type: 'submit', text: '返す', title: `Enter か ${MOD_ENTER} でも送れる` });
  const text = autoText({
    value: d.text,
    placeholder: opts.length ? (item.freeText ? '一言（任意）。選ばずに文章だけで返してもよい' : '一言（任意）') : '返事を書く',
    label: '一言',
    oninput: (v) => { d.text = v; sync(); },
    onsubmit: () => form.requestSubmit(), // Enter は「返す」。押せないときは form の onsubmit が何もしない
  });
  const cp = cardPics(d, () => sync());
  const ask = questionButton(item, d, () => { text.value = ''; grow(text); cp.pics.clear(); });
  const sync = () => { send.disabled = !(d.choice || (item.freeText && hasDraft(d))); ask.disabled = d.sending || !hasDraft(d); };
  const form = h('form', {
    onsubmit: (e) => {
      e.preventDefault();
      if (send.disabled) return;
      send.disabled = true;
      act(item.id, 'answer', { choice: d.choice, text: d.text.trim() || null, images: draftImages(d) });
    },
  },
  opts.length ? h('fieldset', { class: 'options' }, h('legend', { hidden: true, text: '選択肢' }), opts.map((o) => h('label', { class: 'opt' },
    h('input', { type: 'radio', name: `opt-${item.id}`, value: o.key, checked: d.choice === o.key, onchange: () => { d.choice = o.key; sync(); } }),
    h('span', {}, h('span', { class: 'label', text: o.label }), o.key === item.recommend ? h('span', { class: 'rec', text: '★ おすすめ' }) : null),
    o.detail ? h('span', { class: 'detail', text: o.detail }) : null))) : null,
  cp.box(h('div', { class: 'reply' }, text, cp.pics.button, send, ask, h('span', { class: 'key-hint', text: 'Enter で返す・Shift+Enter で改行・画像は Cmd+V かドラッグ' }))));
  sync();
  return h('article', { class: 'card', id: inPop ? null : `item-${item.id}` }, foldCard(inPop ? null : item.id, [metaBlock(item), h('h3', { class: 'title' }, refLinks(item.title, item.repo))], bodyBlock(item), linksBlock(item), h('ul', { class: 'wq-answers q-sent' }), form));
}

function reviewCard(item, inPop = false) {
  // 一言は承認でも差し戻しでも書ける（承認は任意・差し戻しは必須）。Enter は承認・差し戻し・質問のどれか決められないので送らない。
  const d = draftOf(item.id);
  const reply = h('div');
  const draw = () => {
    const approve = h('button', { class: 'btn primary', type: 'button', text: '承認', onclick: () => { approve.disabled = true; reject.disabled = true; act(item.id, 'answer', { choice: 'approve', text: d.text.trim() || null, images: draftImages(d) }); } });
    const reject = h('button', { class: 'btn danger', type: 'button', text: '差し戻す', title: '差し戻すには一言が要ります', disabled: !d.text.trim(), onclick: () => { approve.disabled = true; reject.disabled = true; act(item.id, 'answer', { choice: 'reject', text: d.text.trim(), images: draftImages(d) }); } });
    const ask = questionButton(item, d, draw);
    const cp = cardPics(d, () => { ask.disabled = d.sending || !hasDraft(d); });
    const ta = autoText({ value: d.text, placeholder: '一言（承認は任意・差し戻すときは理由や直してほしい点）', label: '一言', oninput: (v) => { d.text = v; reject.disabled = !d.text.trim(); ask.disabled = d.sending || !hasDraft(d); } });
    reply.replaceChildren(cp.box(h('div', { class: 'reply' }, ta, cp.pics.button, approve, reject, ask, h('span', { class: 'key-hint', text: ANSWER_KEY_HINT }))));
  };
  draw();
  return h('article', { class: 'card', id: inPop ? null : `item-${item.id}` }, foldCard(inPop ? null : item.id, [metaBlock(item), h('h3', { class: 'title' }, refLinks(item.title, item.repo))], bodyBlock(item), linksBlock(item), h('ul', { class: 'wq-answers q-sent' }), reply));
}

// やること: 「やった」（一言は任意）と「できない…」（コメント必須）と「質問する」。押すまで受け箱に残る。
// 一言の欄の Enter では送らない（書いた文が結果なのか質問なのか決められないため。前は Enter で「やった」になっていた）。
function todoCard(item, inPop = false) {
  const d = draftOf(item.id);
  const reply = h('div');
  const draw = () => {
    if (!d.rejecting) {
      const done = h('button', { class: 'btn primary', type: 'button', text: 'やった', onclick: () => { done.disabled = true; act(item.id, 'answer', { choice: 'done', text: d.text.trim() || null, images: draftImages(d) }); } });
      const ask = questionButton(item, d, draw);
      const cp = cardPics(d, () => { ask.disabled = d.sending || !hasDraft(d); });
      const ta = autoText({ value: d.text, placeholder: '一言（任意・結果など）', label: '一言', oninput: (v) => { d.text = v; ask.disabled = d.sending || !hasDraft(d); } });
      reply.replaceChildren(cp.box(h('div', { class: 'reply' }, ta, cp.pics.button, done,
        h('button', { class: 'btn danger', type: 'button', text: 'できない…', onclick: () => { d.rejecting = true; draw(); reply.querySelector('textarea').focus(); } }),
        ask,
        h('span', { class: 'key-hint', text: ANSWER_KEY_HINT }))));
      return;
    }
    const send = h('button', { class: 'btn danger', type: 'button', text: 'できないと返す', title: `Enter か ${MOD_ENTER} でも送れる`, disabled: !d.text.trim(), onclick: () => { send.disabled = true; act(item.id, 'answer', { choice: 'cannot', text: d.text.trim(), images: draftImages(d) }); } });
    const cp = cardPics(d, () => {});
    const ta = autoText({ value: d.text, placeholder: 'できない理由・どこで止まったか（必須）', label: 'できない理由', oninput: (v) => { d.text = v; send.disabled = !d.text.trim(); }, onsubmit: () => send.click() });
    reply.replaceChildren(cp.box(h('div', { class: 'reply' }, ta, cp.pics.button, send, h('button', { class: 'btn', type: 'button', text: 'やめる', onclick: () => { d.rejecting = false; draw(); } }),
      h('span', { class: 'key-hint', text: 'Enter で送る・Shift+Enter で改行・画像は Cmd+V かドラッグ' }))));
  };
  draw();
  return h('article', { class: 'card', id: inPop ? null : `item-${item.id}` }, foldCard(inPop ? null : item.id, [metaBlock(item), h('h3', { class: 'title' }, refLinks(item.title, item.repo))], bodyBlock(item), linksBlock(item), h('ul', { class: 'wq-answers q-sent' }), reply));
}

function answerSummary(item) {
  if (item.status === 'read') return '既読';
  return answerText(item) || '返事済み'; // 「✓ 承認」「✓ やった: …」「選んだ: …（一言）」「取り下げ」（thread.js）
}

// 1行の項目（読むだけ・済んだもの）。開くと本文。読むだけは開いたら既読にする。
// compact はスレッドの中の小さい行（CoS の名前と元の指示は見出しにあるので出さず、種類を出す）。
function row(item, compact = false) {
  const el = h('details', { class: compact ? 'row compact' : 'row', id: `item-${item.id}`, open: state.openRows.has(item.id) },
    h('summary', {},
      compact ? h('span', { class: 'who', text: `${KIND_JA[item.kind] || item.kind}${item.worker ? ` / ${item.worker}` : ''}` }) : whoBlock(item),
      h('span', { class: 't' }, refLinks(item.title, item.repo)),
      h('span', { class: 'state' }),
      h('span', { class: 'age' })),
    h('div', { class: 'inner' }, item.replyTo && !compact ? h('p', { class: 'meta' }, replyOf(item)) : null, bodyBlock(item, false) || h('p', { class: 'body', text: '（本文なし）' }), linksBlock(item), h('p', { class: 'answer', hidden: true }), h('div', { class: 'answer-imgs' }), h('ul', { class: 'wq-answers q-sent' }), canReply(item) ? h('p', { class: 'reply-line' }, replyButton(item)) : null));
  el.addEventListener('toggle', () => {
    if (el.open) state.openRows.add(item.id); else state.openRows.delete(item.id);
    const cur = state.items.find((x) => x.id === item.id);
    if (!cur || cur.kind !== 'tell') return;
    // 開いた: 読んでいる（既読になったあと、消えるまでのあいだはゆっくり薄くなる）・閉じた: そこから速めに薄くなって消える（fade.js）
    if (el.open && (cur.status === 'open' || fader.has(item.id))) fader.read(item.id);
    else if (!el.open) fader.away(item.id);
    if (el.open && cur.status === 'open') act(item.id, 'read');
  });
  return el;
}

// ───── スレッド（1つの指示から続く項目のまとまり。thread.js の buildThreads） ─────
// 答える場所は「送った指示」の行の中だけ（msgRow）。手が要る項目（要返事・確認依頼・やること）はカード、未読の読むだけは1行で、その行の下に出す。
const CARD_OF = { ask: askCard, review: reviewCard, todo: todoCard };

// ───── スレッドへの返事（続きの指示） ─────
// 送った指示の行と、その中の CoS の項目（読むだけ・締めの報告）に「返事する」を付ける。押すとモーダルが開き、元の指示と同じ CoS への続きの指示（POST /api/messages の replyTo）として送る。
// 入力欄は指示の入力欄と同じ（画像は Cmd+V・ドラッグ・「画像」ボタン。Enter か ⌘Enter で送る・Esc で閉じる）。書きかけは相手の項目ごとに覚える。
const rootOf = (x) => (x.kind === 'message' && !x.replyTo ? x : state.items.find((y) => y.id === x.replyTo && y.kind === 'message'));
// スレッドに属さない CoS の項目（読むだけ・済んだ要返事など）にも返事できる。送った指示が、その項目を起点にした新しいスレッドの頭になる（inReplyTo）
const LOOSE_REPLY_KINDS = ['ask', 'review', 'todo', 'tell'];
const canReply = (x) => x.status !== 'withdrawn' && (Boolean(rootOf(x)) || LOOSE_REPLY_KINDS.includes(x.kind));
function replyButton(target) {
  return h('button', { class: 'btn reply-btn', type: 'button', text: '返事する', title: 'この件への続きの指示を、その場で書いて送る', onclick: () => openReplyModal(target) });
}
let replyModal = null;
// その場で書いて送るモーダル（スレッドへの返事・今朝のまとめの行への FB が使う）。
//   key: 書きかけの鍵・heading: 見出し・chief: 宛先の CoS（{ name, dir }）・note: 宛先の横の一言・quote: 上に出す引用（要素）・
//   placeholder・label: 入力欄・extra: POST /api/messages に足すもの（replyTo・briefLine など）・onsent: 送った後
function openMessageModal({ key, heading, chief, note, quote, placeholder, label, extra, onsent }) {
  if (!replyModal) {
    const dlg = h('dialog', { class: 'reply-modal', 'aria-labelledby': 'reply-modal-title' });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); }); // 外（暗いところ）を押したら閉じる
    document.body.append(dlg);
    replyModal = dlg;
  }
  const dlg = replyModal;
  const d = draftOf(key);
  if (!d.images) d.images = [];
  const send = h('button', { class: 'btn primary', type: 'submit', text: 'CoS に送る', title: `Enter か ${MOD_ENTER} でも送れる` });
  const sync = () => { send.disabled = d.sending || !(d.text.trim() || d.images.length); };
  const pics = imagePicker({ list: d.images, onchange: sync, onerror: showError });
  const text = autoText({ value: d.text, placeholder, label, oninput: (v) => { d.text = v; sync(); }, onsubmit: () => form.requestSubmit() });
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (send.disabled) return;
      d.sending = true; sync();
      try {
        await api('POST', '/api/messages', { to: chief.dir, text: d.text.trim(), images: pics.count() ? pics.images() : undefined, ...extra });
        state.drafts.delete(key);
        dlg.close();
        if (onsent) onsent();
      } catch (err) {
        showError(err.message);
      } finally {
        d.sending = false; sync(); refresh();
      }
    },
  }, h('div', { class: 'rm-input' }, text), pics.strip, h('div', { class: 'rm-foot' }, h('button', { class: 'btn', type: 'button', text: 'やめる', onclick: () => dlg.close() }), pics.button, h('span', { class: 'key-hint', text: `Enter か ${MOD_ENTER} で送る・Esc で閉じる` }), send));
  pics.attach(text, form);
  dlg.replaceChildren(
    h('h3', { id: 'reply-modal-title', class: 'rm-title', text: heading }),
    h('p', { class: 'rm-to' }, '宛先: ', chiefTag(chief.name), note ? h('span', { class: 'rm-root', text: ` ・${note}` }) : null),
    quote, form);
  sync();
  if (!dlg.open) dlg.showModal();
  text.focus();
}
function openReplyModal(target) {
  const root = rootOf(target);
  if (!root && !canReply(target)) { showError('元の指示が見つかりません'); return; }
  const quoteBody = String(target.body || '').trim();
  const quote = h('blockquote', { class: 'rm-quote' },
    h('p', { class: 'rm-qhead' }, target.kind === 'message' ? 'あなたの指示' : [chiefTag(target.chief.name), ` の${KIND_JA[target.kind] || target.kind}`], `「${target.title}」`),
    quoteBody && target.kind !== 'message' ? h('p', { class: 'rm-qbody', text: quoteBody.length > 280 ? `${quoteBody.slice(0, 280)}…` : quoteBody }) : null);
  openMessageModal({
    key: `reply:${target.id}`, heading: '返事する', chief: root ? root.chief : target.chief, note: root ? `元の指示「${root.title}」の続き` : null, quote,
    placeholder: '返事を書く（Enter で送る・Shift+Enter で改行・画像は Cmd+V かドラッグ）', label: 'CoS への返事', extra: { replyTo: target.id },
  });
}

// ───── 作業セッションの質問（CoS がまだ受け箱に出していないもの。wq.js の workerQuestions） ─────
// 要返事の列にカードで出す。答えは、その CoS 宛ての指示（POST /api/messages の worker 付き）として送り、CoS が cos send で作業セッションに渡す。
// 送った答えは、カードの中に指示と同じ印（送った（CoS は未読）→ CoS が読んだ）で並べる。
const msgState = (m) => (m.status === 'open' ? '送った（CoS は未読）' : m.status === 'read' ? `CoS が読んだ（${ago(m.readAt || m.createdAt)}）` : '取り下げ');
function wqCard(q, inPop = false) {
  const d = draftOf(q.id);
  const w = q.worker;
  const send = h('button', { class: 'btn primary', type: 'submit', text: 'CoS に送る', title: `Enter か ${MOD_ENTER} でも送れる` });
  if (!d.images) d.images = [];
  const sync = () => { send.disabled = d.sending || !(d.text.trim() || d.images.length); };
  const pics = imagePicker({ list: d.images, onchange: () => sync(), onerror: showError });
  const text = autoText({
    value: d.text,
    placeholder: q.answered ? '付け足す（CoS に指示として届きます）' : '答えを書く（CoS に指示として届き、CoS が作業セッションに渡します。画像は Cmd+V で貼れる）',
    label: `作業セッション ${w.id} の質問への答え`,
    oninput: (v) => { d.text = v; sync(); },
    onsubmit: () => form.requestSubmit(),
  });
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (send.disabled) return;
      d.sending = true; sync();
      try {
        await api('POST', '/api/messages', { to: q.chief.dir, text: d.text.trim(), worker: w.id, images: pics.count() ? pics.images() : undefined });
        d.text = ''; text.value = ''; grow(text); pics.clear();
      } catch (err) {
        showError(err.message);
      } finally {
        d.sending = false; sync(); refresh();
      }
    },
  }, pics.strip, h('div', { class: 'reply' }, text, pics.button, send, h('span', { class: 'key-hint', text: 'Enter で送る・Shift+Enter で改行・画像は Cmd+V かドラッグ' })));
  pics.attach(text, form);
  sync();
  const body = q.question ? bodyBlock({ id: q.id, body: q.question, repo: null }) : h('p', { class: 'body plain', text: '（報告書に質問の節が見つかりません。作業セッションのペインか報告書を見てください）' });
  return h('article', { class: 'card wq', id: inPop ? null : `item-${q.id}` }, foldCard(inPop ? null : q.id, [
    h('div', { class: 'meta' },
      h('span', { class: 'wq-mark', text: '作業セッションの質問' }),
      h('span', { class: 'who' }, chiefTag(q.chief.name), ` / ${w.id}${w.label && w.label !== w.id ? `「${w.label}」` : ''}`),
      h('span', { class: 'age' })),
    h('h3', { class: 'title', text: wqTitle(q) })],
  h('p', { class: 'wq-note', text: 'CoS はまだ受け箱に出していません。答えは CoS への指示として届きます。' }),
  body,
  h('ul', { class: 'wq-answers' }),
  form));
}
// 閉じたカードの題: 質問の節の最初の中身のある行（見出しや箇条書きの印を外し、長ければ切る）
function wqTitle(q) {
  const line = String(q.question || '').split('\n').map((l) => l.replace(/^\s*(#+|[-*>]|\d+[.)])\s*/, '').replace(/[*`]/g, '').trim()).find(Boolean);
  if (!line) return `${q.worker.label || q.worker.id} が止まっている`;
  return line.length > 80 ? `${line.slice(0, 80)}…` : line;
}
function wqTouch(el, q) {
  el.querySelector('.age').textContent = q.since ? `${ago(q.since)}から止まっている` : '';
  el.classList.toggle('answered', q.answered);
  el.querySelector('.wq-answers').replaceChildren(...q.answers.map((m) => h('li', { class: m.status === 'open' ? 'pending' : '' },
    h('span', { class: 'wa-t', text: `答え: ${m.body.startsWith(`作業セッション ${q.worker.id} の質問への答え: `) ? m.body.slice(`作業セッション ${q.worker.id} の質問への答え: `.length) : m.body}` }),
    h('span', { class: 'state', text: msgState(m) }),
    h('span', { class: 'age', text: ago(m.createdAt) }))));
}
const wqSig = (q) => JSON.stringify([q.id, q.chief.name, q.worker.id, q.worker.label, q.question, q.answered]);
// 列に出すもの（指示につながらない項目）を古い順に並べる
function entriesOf(items) {
  return items.map((x) => ({ id: x.id, at: x.createdAt, item: x })).sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

// ───── CoS への指示と CoS の状況 ─────
const repliesOf = (id) => state.items.filter((x) => x.replyTo === id);
const stateOf = (root) => threadState(root, threadLog(state.items, root.id), Date.now());
// スレッドのいまの番を1行で（thread.js の threadState）。続きがまだ無く、CoS も読んでいなければ ''（段階のバーが「送った」と出している）。
function nowText(root) {
  const s = stateOf(root);
  if (s.turn === 'you') return `あなたの番: ${s.item.title}`;
  if (s.turn === 'done') return `完了: ${s.item.title}`;
  if (s.turn === 'quiet') return `最後の知らせ ${when(s.at)}`;
  if (s.why === 'followup') return s.item.status === 'open' ? 'CoS の番（続きの指示が未読）' : `CoS の番（続きの指示を読んだ・${when(s.at)}・まだ返事なし）`;
  if (s.why === 'answer') return `CoS の番（最後の答え ${when(s.at)}・まだ報告なし）`;
  if (s.why === 'tell') return `CoS の番（最後の知らせ ${when(s.at)}・締めの報告なし）`;
  return root.status === 'open' ? '' : 'CoS の番（まだ返事なし）';
}
function nowLine(root) {
  const text = nowText(root);
  return text ? h('span', { class: `th-now turn-${stateOf(root).turn}`, text }) : null;
}
// 指示から続いた項目を古い順に1行ずつ: 時刻・種類・題・ユーザーの答え。取り下げは薄く、締めの報告には印。
// 済んだ項目は押すと本文が開く（id は item-<id>。構成図のポップアップ・TODO の行から飛べる）。
// 手が要る項目と未読の読むだけは、行の下にカード・1行で出ているので、ここでは開かない（同じ本文を2か所に出さない）。
function threadTimeline(id) {
  const log = threadLog(state.items, id);
  if (!log.length) return null;
  const t = state.threads.get(id);
  const below = new Set(t ? [...t.focus, ...t.unread].map((x) => x.id) : []);
  const shown = log.filter((x) => !below.has(x.id)); // 下にカード・1行で出す項目は、時系列には並べない（同じ題を2回出さない）
  if (!shown.length) return null;
  return h('ol', { class: 'timeline' }, shown.map((x) => {
    if (x.kind === 'message') { // あなたの続きの指示
      const mine = [h('span', { class: 'tl-at', text: when(x.createdAt) }), h('span', { class: 'tl-kind', text: 'あなた' }), h('span', { class: 'tl-t', text: x.title }), h('span', { class: 'tl-ans', text: msgState(x) })];
      return h('li', { class: `you${x.status === 'withdrawn' ? ' withdrawn' : ''}` }, h('details', { class: 'tl-item', id: `item-${x.id}` },
        h('summary', { class: 'tl-line', title: '押すと本文' }, ...mine),
        h('div', { class: 'tl-body' }, h('p', { class: 'body plain', text: x.body }), sentThumbs(x))));
    }
    const ans = answerText(x);
    const head = [
      h('span', { class: 'tl-at', text: when(x.createdAt) }),
      h('span', { class: 'tl-kind', text: x.closes ? '締めの報告' : KIND_JA[x.kind] || x.kind }),
      h('span', { class: 'tl-t', text: x.title }),
      below.has(x.id) ? h('span', { class: 'tl-ans wait', text: x.kind === 'tell' ? '未読・下に出ています' : 'あなたの番・下のカードで答える' })
        : ans ? h('span', { class: 'tl-ans', title: x.answer?.at ? `${when(x.answer.at)} に答えた` : '', text: `${ans}${x.answer?.at ? `（${when(x.answer.at)}）` : ''}` }) : null];
    const cls = [x.status === 'withdrawn' ? 'withdrawn' : '', below.has(x.id) ? 'waiting' : '', x.closes ? 'closes' : ''].filter(Boolean).join(' ');
    if (below.has(x.id) || x.status === 'withdrawn') return h('li', { class: cls }, h('div', { class: 'tl-line' }, ...head));
    return h('li', { class: cls }, h('details', { class: 'tl-item', id: `item-${x.id}` },
      h('summary', { class: 'tl-line', title: '押すと本文' }, ...head),
      h('div', { class: 'tl-body' }, bodyBlock(x, false) || h('p', { class: 'body plain', text: '（本文なし）' }), linksBlock(x), h('p', { class: 'reply-line' }, replyButton(x)))));
  }));
}
const KIND_JA = { ask: '要返事', review: '確認依頼', todo: 'やること', tell: '読むだけ', brief: '今朝のまとめ' };
const WAIT_KINDS = ['ask', 'review', 'todo']; // ユーザーの返事待ち

// 閉じた指示の行の本文（.pv）が2行に収まらないときだけ、.t に more を付けて2行目の途中から薄くする（style.css）。
// 幅が変わると折り返しも変わるので、ResizeObserver で測り直す。1行で収まる本文は薄くしない（続きが無いのに押せそうに見せない）。
const pvMeasure = typeof ResizeObserver === 'function' ? new ResizeObserver((es) => {
  for (const e of es) {
    const t = e.target;
    if (!t.isConnected) { pvMeasure.unobserve(t); continue; }
    if (t.closest('details[open]')) continue; // 開いているあいだは本文を出していないので測らない（閉じると大きさが変わって、また来る）
    t.classList.toggle('more', t.scrollHeight > t.clientHeight + 1);
  }
}) : null;

// 送った指示の1行。開くと全文と、CoS の返事（--reply-to で出された項目）の時系列。
// 閉じているあいだは題の代わりに本文そのものを出し、2行目の途中から下へ薄くする（続きがあると見て分かる）。
// 開いたら頭の行の本文は隠し、中に全文を1回だけ出す（題として1行目を重ねない）。
// 頭の行に段階のバー（送った → CoS が読んだ → 作業中 → 返事あり。game.js の paintSteps が touch で進める）。
// 行の下（閉じていても見える）に、この指示から続く手が要る項目のカードと、未読の読むだけの1行を出す。答える場所はここだけ（列には出さない）。
// 外側は article（id は msg-<id>）。番（data-turn）で目立ち方を変える（style.css の .msg-wrap）。
function msgRow(item) {
  const t = state.threads.get(item.id);
  const replies = repliesOf(item.id);
  const parts = []; // [要素, 項目の id]（touchMsg が経過・既読の印を進める）
  const part = (el, x) => { parts.push([el, x.id]); return el; };
  const key = `msg:${item.id}`;
  const tl = h('span', { class: 't' }, item.todoLine ? h('span', { class: 'todo-mark', title: `TODO の行（${item.todoLine.id}）について話した指示`, text: `☑ ${item.todoLine.title}` }) : null, aboutMark(item), deriveMark(item), deriveCount(item), item.images && item.images.length ? h('span', { class: 'img-n', title: `画像 ${item.images.length} 枚`, text: `▣${item.images.length}` }) : null, h('span', { class: 'pv', text: item.body || item.title }));
  if (pvMeasure) pvMeasure.observe(tl);
  const det = h('details', { class: 'row msg', open: state.openCards.has(key) },
    h('summary', {},
      h('span', { class: 'who' }, '→ ', chiefTag(item.chief.name)),
      tl,
      stepsBar(),
      h('span', { class: 'state' }),
      h('span', { class: 'age' }),
      replies.length && !shownBelow(item, t) ? nowLine(item) : null),
    h('div', { class: 'inner' },
      h('p', { class: 'body plain', text: item.body || item.title }),
      sentThumbs(item),
      deriveBlock(item),
      threadTimeline(item.id),
      // 下に項目が出ていれば、「返事する」はそちらの1つにする。「派生させる」は指示の行にだけ付く
      h('p', { class: 'reply-line' }, t && (t.focus.length || t.unread.length) ? null : replyButton(item), deriveButton(item))));
  det.addEventListener('toggle', () => {
    if (det.open === state.openCards.has(key)) return;
    if (det.open) state.openCards.add(key); else state.openCards.delete(key);
    saveOpenCards();
  });
  const below = t && (t.focus.length || t.unread.length)
    ? h('div', { class: 'msg-below' }, t.unread.map((x) => part(row(x, true), x)), t.focus.map((x) => part(CARD_OF[x.kind](x), x)))
    : null;
  const el = h('article', { class: 'msg-wrap', id: `msg-${item.id}`, 'data-turn': msgTurn(item) }, det, below);
  el._parts = parts;
  return el;
}
// スレッドに属さない項目への返事から始まった指示の、相手の項目の印（頭の行の題の前）
function aboutMark(item) {
  if (item.replyTo || !item.inReplyTo) return null;
  const x = state.items.find((y) => y.id === item.inReplyTo);
  return h('span', { class: 'todo-mark about-mark', title: `${x ? KIND_JA[x.kind] || x.kind : '項目'}「${x ? x.title : item.inReplyTo}」への返事`, text: `↩ ${x ? x.title : item.inReplyTo}` });
}
// ───── 指示の派生（derivedFrom。thread.js の deriveForest） ─────
// 指示の途中で出た「ついでにこれも」は、「派生させる」で元の指示から枝分かれした新しいスレッドにする（状態・締めは元と別）。
// CoS が cos inbox link でつないだものには「CoS がつないだ」と出し、ユーザーが外せる（POST /api/items/:id/unlink）。
const msgById = (id) => state.items.find((y) => y.id === id && y.kind === 'message');
const derivedKids = (id) => (state.derive ? state.derive.children.get(id) || [] : []);
function deriveButton(item) {
  return h('button', { class: 'btn reply-btn derive-btn', type: 'button', text: '派生させる', title: 'この指示から枝分かれした別の件として、その場で書いて送る', onclick: () => openDeriveModal(item) });
}
function openDeriveModal(root) {
  const quote = h('blockquote', { class: 'rm-quote' }, h('p', { class: 'rm-qhead' }, 'あなたの指示', `「${root.title}」`));
  openMessageModal({
    key: `derive:${root.id}`, heading: '派生させる', chief: root.chief, note: `「${root.title}」から派生`, quote,
    placeholder: '別の件として書く（Enter で送る・Shift+Enter で改行・画像は Cmd+V かドラッグ）', label: '派生させる指示', extra: { derivedFrom: root.id },
  });
}
// 頭の行の題の前: 派生元の題（押すと行が開き、中の「派生元」から飛べる）
function deriveMark(item) {
  if (!item.derivedFrom) return null;
  const src = msgById(item.derivedFrom);
  return h('span', { class: 'todo-mark derive-mark', title: `「${src ? src.title : item.derivedFrom}」から派生${item.derivedBy === 'chief' ? '（CoS がつないだ）' : ''}`, text: `⤷ ${src ? src.title : item.derivedFrom}` });
}
// 頭の行の題の後ろ: ここから派生した指示の数
function deriveCount(item) {
  const n = derivedKids(item.id).length;
  return n ? h('span', { class: 'derive-n', title: `ここから派生した指示 ${n} 件`, text: `⑂${n}` }) : null;
}
const jumpBtn = (x) => h('button', { class: 'link-btn', type: 'button', text: x.title, title: '押すとその指示へ', onclick: () => jumpToTalk(x.id) });
// 行を開いた中: 派生元（CoS がつないだなら印と「外す」）と、ここから派生した指示
function deriveBlock(item) {
  const kids = derivedKids(item.id);
  const src = item.derivedFrom ? msgById(item.derivedFrom) : null;
  if (!item.derivedFrom && !kids.length) return null;
  return h('div', { class: 'derive-line' },
    item.derivedFrom ? h('p', {}, '派生元: ', src ? jumpBtn(src) : h('span', { text: item.derivedFrom }),
      item.derivedBy === 'chief' ? h('span', { class: 'derive-by', text: 'CoS がつないだ' }) : null,
      h('button', { class: 'btn reply-btn', type: 'button', text: '外す', title: item.movedFrom ? '派生のつながりを外し、元のスレッドの続きに戻す' : '派生のつながりを外す（別の新しい指示になる）', onclick: () => act(item.id, 'unlink') })) : null,
    kids.length ? h('p', {}, `ここから派生 ${kids.length} 件: `, kids.flatMap((k, i) => [i ? '・' : null, jumpBtn(k)])) : null);
}

// ───── 指示のつながりの木（送った指示の下に畳んで置く。今日・この7日の指示を、派生で枝分かれした木で並べる） ─────
const TURN_JA = { you: 'あなたの番', cos: 'CoS の番', done: '完了', quiet: '静か' };
function nodeTurn(m) {
  if (!repliesOf(m.id).length) return 'cos';
  return stateOf(m).turn;
}
function treeNode(m, showChief) {
  const turn = nodeTurn(m);
  const kids = derivedKids(m.id);
  return h('li', {},
    h('button', { class: 'dt-node', type: 'button', 'data-turn': turn, title: '押すとその指示へ', onclick: () => jumpToTalk(m.id) },
      h('span', { class: 'dt-turn', text: TURN_JA[turn] || turn }),
      h('span', { class: 'dt-t', text: m.title }),
      m.derivedBy === 'chief' ? h('span', { class: 'derive-by', text: 'CoS がつないだ' }) : null,
      showChief ? chiefTag(m.chief.name) : null,
      h('span', { class: 'dt-at', text: when(m.createdAt) })),
    kids.length ? h('ul', {}, kids.map((k) => treeNode(k, showChief))) : null);
}
let treeSig = '';
function paintDeriveTree(seen) {
  const box = $('msg-tree');
  const F = state.derive;
  const range = state.treeRange === 'today' ? 'today' : 'week';
  const d = new Date(); d.setHours(0, 0, 0, 0);
  const since = range === 'today' ? d.getTime() : d.getTime() - 6 * 86400000;
  const weekSince = d.getTime() - 6 * 86400000;
  const branched = (r) => derivedKids(r.id).length > 0;
  const weekRoots = forestSince(F, weekSince).filter(seen);
  // 派生が1つも無ければ、送った指示の一覧と同じものになるので出さない
  box.hidden = !weekRoots.some(branched);
  if (box.hidden) return;
  const roots = forestSince(F, since).filter(seen).reverse(); // 新しい木を上に
  const showChief = !state.filter;
  const sig = JSON.stringify([range, showChief, roots.map((r) => r.id), F.nodes.map((m) => [m.id, m.title, m.derivedFrom || null, m.derivedBy || null, nodeTurn(m), when(m.createdAt)])]);
  $('msg-tree-n').textContent = `${weekRoots.filter(branched).length}`;
  if (sig === treeSig) return;
  treeSig = sig;
  const pick = (r, label) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(range === r), text: label, onclick: () => { state.treeRange = r; save('cos-inbox-tree-range', r); render(); } });
  $('msg-tree-body').replaceChildren(
    h('div', { class: 'dt-range' }, pick('today', '今日'), pick('week', 'この7日')),
    roots.length ? h('ul', { class: 'dtree' }, roots.map((r) => treeNode(r, showChief))) : h('p', { class: 'col-none', text: 'なし' }));
}

// いまの番の1行が指す項目が、行の下にカードか1行で出ているか（出ていれば番の1行は出さない＝同じ題を2回並べない）
function shownBelow(item, t) {
  const s = stateOf(item);
  return Boolean(t && s.item && [...t.focus, ...t.unread].some((x) => x.id === s.item.id));
}
// 行の番（目立ち方に使う）: you・cos・done・quiet、続きがまだ無く CoS も読んでいなければ ''
function msgTurn(item) {
  if (!repliesOf(item.id).length) return item.status === 'open' ? '' : 'cos';
  return stateOf(item).turn;
}
function touchMsg(el, item) {
  touch(el.querySelector('details.row.msg'), item);
  el.classList.toggle('pending', item.status === 'open');
  for (const [pe, id] of el._parts) {
    const x = state.items.find((y) => y.id === id);
    if (x) touch(pe, x);
  }
}
const msgSig = (x) => { const t = state.threads.get(x.id); return JSON.stringify([x.id, x.body, x.chief.name, x.todoLine || null, x.inReplyTo || null, x.inReplyTo ? state.items.find((y) => y.id === x.inReplyTo)?.title ?? null : null, (x.images || []).length, repliesOf(x.id).map((r) => [r.id, r.title, r.body, r.status, r.answer, r.closes || false]), t ? [t.focus.map(cardSig), t.unread.map(rowSig)] : null, nowText(x), msgTurn(x), x.derivedFrom || null, x.derivedBy || null, x.derivedFrom ? msgById(x.derivedFrom)?.title ?? null : null, derivedKids(x.id).map((k) => [k.id, k.title])]); };

const WORKER_STATUS = { working: '作業中', idle: 'ターン終了', done: 'ターン終了', blocked: '承認待ち', gone: 'いない' };
const workerStatusText = (w) => (w.state !== 'running' ? w.state : (WORKER_STATUS[w.status] || w.status || '?'));
const staleDays = (w) => (w.staleDone != null ? Math.floor(w.staleDone / 86400000) : null);
// 作業セッションの種別: stale＝完了のまま放置（取り込み待ちが長い）、wait＝質問・承認待ち、done＝報告書が「完了」（CoS の取り込み待ち）、work＝作業中、他は空（待機）
function workerKind(w) {
  if (w.staleDone != null) return 'stale';
  if (w.report === '質問' || w.status === 'blocked') return 'wait';
  if (w.report === '完了') return 'done';
  if (w.state === 'running' && w.status === 'working') return 'work';
  return '';
}
// CoS の報告待ち（報告書が「完了」になってから reportPendingMin 分、CoS がこの作業セッションの項目を受け箱に出していない）の文。でなければ ''
function pendingText(w) {
  if (w.reportPending == null) return '';
  const m = Math.floor(w.reportPending / 60000);
  return `CoS の報告待ち（${m < 60 ? `${m} 分` : m < 2880 ? `${Math.floor(m / 60)} 時間` : `${Math.floor(m / 1440)} 日`}）`;
}
// 状態の文（例「ターン終了・報告「完了」（27日前）・取り込み待ち 27日」）。pending: false で CoS の報告待ちを付けない（ポップアップは別の行で出す）
function workerStateText(w, { pending = true } = {}) {
  const days = staleDays(w);
  const p = pending ? pendingText(w) : '';
  return `${workerStatusText(w)}・報告「${w.report || 'なし'}」${w.reportUpdated ? `（${ago(w.reportUpdated)}）` : ''}${days != null ? `・取り込み待ち${days ? ` ${days}日` : ''}` : ''}${p ? `・${p}` : ''}${w.direct ? '・ユーザーが直接やり取り中' : ''}`;
}
// 作業セッションの報告書の全文を view.html（Markdown）で開く URL（GET /api/chiefs/report）
function reportHref(c, w) {
  const src = `/api/chiefs/report?to=${encodeURIComponent(c.dir)}&worker=${encodeURIComponent(w.id)}`;
  return `${ALT_ORIGIN}/view.html?src=${encodeURIComponent(src)}&name=${encodeURIComponent(`${w.id} の報告書`)}`;
}
function workerTitle(w) {
  return [`${w.id}${w.label && w.label !== w.id ? `「${w.label}」` : ''}`, workerStateText(w), w.title || null].filter(Boolean).join('\n');
}
function when(iso) {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
// CoS の構成図（chiefMap・paintChiefMap）と、ユーザーの片付けた数（youNode）は game.js

function setKind(k) {
  state.kind = k;
  save('cos-inbox-kind', k);
  pushView();
  render();
}

function setFilter(name) {
  state.filter = name;
  save('cos-inbox-filter', name);
  pushView();
  render();
}

// ───── 絞り込みの並びと、数字キーでの切り替え ─────
// 並びは「全部」が先頭、その後ろに CoS。CoS は初めて画面に出た順（同時に出たものは名前順）で、順番を localStorage に覚える。
// 名前順のままだと、CoS が1つ増えるたびに後ろの番号がずれるため。新しい CoS は末尾に付き、いなくなった CoS の席は詰める。
function chiefOrder(names) {
  let known = [];
  try { const v = JSON.parse(load('cos-inbox-order') || '[]'); if (Array.isArray(v)) known = v.filter((x) => typeof x === 'string'); } catch { /* 壊れていたら作り直す */ }
  const fresh = [...names].filter((n) => !known.includes(n)).sort();
  if (fresh.length) { known = [...known, ...fresh]; save('cos-inbox-order', JSON.stringify(known)); }
  return known.filter((n) => names.has(n));
}
// ⌘1〜9（Mac 以外は Ctrl+1〜9）で、絞り込みの 1〜9 番目を選ぶ（1＝全部）。
// 普通のタブではブラウザが ⌘数字をタブの切り替えに使って画面に届かないので、入力欄にフォーカスが無いときは数字だけでも切り替える。
// アプリ（PWA）の窓では ⌘数字が届く。ボタンのヒントは、その窓で効くほうを出す。
const IS_APP = ['standalone', 'minimal-ui', 'window-controls-overlay'].some((m) => { try { return matchMedia(`(display-mode: ${m})`).matches; } catch { return false; } }) || navigator.standalone === true;
const keyHint = (i) => (i > 8 ? null : IS_APP ? `${IS_MAC ? '⌘' : 'Ctrl+'}${i + 1}` : String(i + 1));
const typing = (el) => Boolean(el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)));
document.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229 || e.repeat || e.altKey || e.shiftKey) return;
  if (!/^[1-9]$/.test(e.key)) return;
  const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod && (e.metaKey || e.ctrlKey || typing(document.activeElement))) return; // 文字を打っている最中の数字は奪わない
  const chip = $('chips').hidden ? null : $('chips').children[Number(e.key) - 1];
  if (!chip) return; // 当てはまる絞り込みが無ければブラウザに任せる
  e.preventDefault();
  if (chip.getAttribute('aria-pressed') !== 'true') chip.click();
});

// Mac では Control+1〜5、Mac 以外では Alt+1〜5 で種類の絞り込み（5 は TODO）（押している種類をもう一度で解除）。
// CoS の切り替え（Mac は ⌘数字・Mac 以外は Ctrl+数字）とはぶつけない。修飾キーで数字が別の文字になることがあるので e.code で見る。
document.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229 || e.repeat || e.metaKey || e.shiftKey) return;
  if (IS_MAC ? !e.ctrlKey || e.altKey : !e.altKey || e.ctrlKey) return;
  const m = /^Digit([1-5])$/.exec(e.code);
  if (!m) return;
  const k = FILTER_KINDS[Number(m[1]) - 1];
  if (k === 'tfile' && !state.todos.length) return; // TODO ファイルを持つ CoS がいなければ何もしない
  e.preventDefault();
  setKind(state.kind === k ? '' : k);
});

// 指示の入力欄（1つだけ作って使い回す＝描き直しても書きかけを失わない）
// 画像は Cmd+V・ドラッグ・「画像」ボタンで足す（paste.js）。TODO の行の「話す」から来たときは、その行を todoLine として一緒に送る。
// 空のときは、何を書けばよいかの例を薄いボタンで出す（押すとその書き出しが入る）。
const COMPOSE_EXAMPLES = [
  ['進み具合を聞く', '〇〇の件、いまどこまで進んでいる？'],
  ['頼む', '〇〇を調べて、結果を受け箱に出して'],
  ['TODO を足す', 'TODO: 金曜までに〇〇'],
  ['画面を見せる', 'この画面（画像を貼る）の〇〇がおかしい。直して'],
];
const compose = (() => {
  const c = state.compose;
  const to = h('select', { id: 'compose-to', 'aria-label': '宛先の CoS', onchange: () => { c.to = to.value; sync(); } });
  const send = h('button', { class: 'btn primary', type: 'submit', text: '送る', title: `Enter か ${MOD_ENTER} でも送れる` });
  const pics = imagePicker({ list: c.images, onchange: () => sync(), onerror: showError });
  const text = autoText({ placeholder: '', label: 'CoS への指示', oninput: (v) => { c.text = v; sync(); }, onsubmit: () => form.requestSubmit() });
  const target = () => (state.filter ? state.chiefs.find((x) => x.name === state.filter) : state.chiefs.find((x) => x.dir === c.to));
  const todoChip = h('p', { class: 'todo-link', hidden: true });
  const examples = h('p', { class: 'examples' }, h('span', { class: 'ex-l', text: '例:' }), COMPOSE_EXAMPLES.map(([label, body]) => h('button', {
    type: 'button', class: 'ex', text: label, title: body,
    onclick: () => { // 書き出しを入れ、〇〇を選んだ状態にする（そのまま打てば置き換わる）
      c.text = body; text.value = body; grow(text); text.focus();
      const at = body.indexOf('〇〇');
      if (at >= 0) text.setSelectionRange(at, at + 2);
      sync();
    },
  })));
  function sync() {
    const t = target();
    if (c.todo && (!t || t.dir !== c.todo.dir)) c.todo = null; // 宛先を変えたら TODO の行とのつながりは外す
    send.disabled = c.sending || !t || !(c.text.trim() || c.images.length);
    examples.hidden = Boolean(c.text || c.images.length);
    todoChip.hidden = !c.todo;
    if (c.todo) {
      todoChip.replaceChildren(h('span', { class: 'todo-mark', text: `☑ TODO「${c.todo.title}」の話として送る` }),
        h('button', { type: 'button', class: 'thumb-x', 'aria-label': 'TODO の行とのつながりを外す', title: 'TODO の行とのつながりを外す', text: '×', onclick: () => { c.todo = null; sync(); } }));
    }
  }
  const form = h('form', {
    class: 'compose',
    onsubmit: async (e) => {
      e.preventDefault();
      const t = target();
      if (c.sending || !t || !(c.text.trim() || c.images.length)) return;
      c.sending = true; sync();
      try {
        await api('POST', '/api/messages', { to: t.dir, text: c.text, images: pics.count() ? pics.images() : undefined, todoLine: c.todo ? { file: c.todo.file, id: c.todo.id } : undefined });
        c.text = ''; text.value = ''; grow(text); c.todo = null; pics.clear();
      } catch (err) {
        showError(err.message);
      } finally {
        c.sending = false; sync(); refresh();
      }
    },
  }, to, text, pics.button, send);
  pics.attach(text, $('compose-box'));
  // 宛先の選択肢と見出しを今の絞り込みに合わせる（入力中の文字には触らない）
  function update() {
    const want = JSON.stringify(state.chiefs.map((x) => [x.dir, x.name]));
    if (to.dataset.sig !== want) {
      to.dataset.sig = want;
      to.replaceChildren(h('option', { value: '', text: '宛先を選ぶ…' }), ...state.chiefs.map((x) => h('option', { value: x.dir, text: x.name })));
      to.value = state.chiefs.some((x) => x.dir === c.to) ? c.to : '';
      c.to = to.value;
    }
    to.hidden = Boolean(state.filter);
    text.placeholder = state.filter ? `${state.filter} への指示（Enter で送る・Shift+Enter で改行・画像は Cmd+V）` : '指示を書く（Enter で送る・Shift+Enter で改行・画像は Cmd+V）';
    const t = target();
    $('compose-note').textContent = t && t.remote && t.remote.down ? `${remoteDownText(t.remote)}。`
      : t && !(t.watch && t.watch.alive)
        ? `${t.name} は見張り（cos watch）を張っていません。指示は、次に見張りを張ったときに届きます。`
        : '';
    $('compose-note').hidden = !$('compose-note').textContent;
    sync();
  }
  // TODO の行の「話す」: 宛先をその CoS にし、本文の頭に行の文面と id を入れて、入力欄へ移る
  function talkAbout(r) {
    if (state.filter && state.filter !== r.chief) setFilter(r.chief);
    c.to = r.dir; to.value = r.dir;
    c.todo = { dir: r.dir, file: r.file, id: r.t.id, title: r.t.title || r.t.dueText || r.t.id };
    const head = `TODO「${c.todo.title}」（${r.t.id}）について: `;
    if (!c.text.startsWith(head)) c.text = head + c.text;
    text.value = c.text;
    update();
    $('compose-box').scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    text.focus();
    text.setSelectionRange(text.value.length, text.value.length);
    grow(text);
  }
  return { form, extra: [todoChip, pics.strip, examples], update, talkAbout };
})();

// ───── TODO（CoS の TODO ファイルの行。受け箱の項目とは別で、足しても済にしても CoS は起きない） ─────
// 行は { key, chief, dir, file, label, t }（t は GET /api/todos の行）。並びはサーバーの state と期日で決める。
// 締切を過ぎた → 今日 → 着手できる → 先のもの → 起きた日だけ → いつでも → 読めない行 → 済（todofile.mjs の STATE_RANK と同じ）。知らない state は先のものと同じに
const TF_RANK = { overdue: 0, today: 1, startable: 2, future: 3, noted: 4, anytime: 5, unreadable: 6, done: 7 };
const tfRank = (t) => TF_RANK[t.state] ?? TF_RANK.future;
function todoRows(boards) {
  const rows = boards.flatMap((b) => b.files.flatMap((f) => f.todos.map((t) => ({ id: `${b.dir}\n${f.path}\n${t.id}`, chief: b.name, dir: b.dir, file: f.path, label: f.label, t }))));
  return rows.sort((a, b) => tfRank(a.t) - tfRank(b.t)
    || (a.t.done ? String(b.t.doneOn || '').localeCompare(String(a.t.doneOn || '')) : String(a.t.due || '').localeCompare(String(b.t.due || '')))
    || a.chief.localeCompare(b.chief) || a.t.n - b.t.n);
}
// 期日の添え書き。日付の読み取りと種類（dueKind）はサーバーがする（due は YYYY-MM-DD）。
//   締切: 「3日過ぎ」「今日」「明日」「あと5日」
//   着手日（after）: 来る前は「明日」「あと5日」、当日は「今日から」、過ぎたら「着手できる」（赤くしない）
//   起きた日（since）: 「3日前」
function dueNote(t) {
  if (!t.due || !state.today) return '';
  const d = Math.round((Date.parse(`${t.due}T00:00:00Z`) - Date.parse(`${state.today}T00:00:00Z`)) / 86400000);
  if (t.dueKind === 'since') return d < 0 ? `${-d}日前` : '';
  if (t.dueKind === 'after' && d <= 0) return d === 0 ? '今日から' : '着手できる';
  return d < 0 ? `${-d}日過ぎ` : d === 0 ? '今日' : d === 1 ? '明日' : d <= 14 ? `あと${d}日` : '';
}
const DUE_KIND_JA = { after: '着手日（この日から）', deadline: '締切', since: '起きた日' };
async function todoAct(r, done, box) {
  if (state.busy.has(r.id)) return;
  state.busy.add(r.id);
  box.disabled = true;
  try {
    const j = await api('POST', '/api/todos/done', { to: r.dir, file: r.file, id: r.t.id, done });
    if (j.commit && j.commit.reason) showError(`TODO は書き換えましたが、コミットできませんでした: ${j.commit.reason}`);
  } catch (e) {
    showError(e.message);
    box.checked = !done;
    box.disabled = false;
  } finally {
    state.busy.delete(r.id);
    refresh();
  }
}
// el を囲む details を全部開く（toggle で開閉の覚えも進む）
function openAncestors(el) {
  for (let d = el.parentElement?.closest('details'); d; d = d.parentElement?.closest('details')) if (!d.open) d.open = true;
}
// 項目の id → 列の要素（カードか1行。ポップアップの中のカードには id が無いので当たらない）
const jumpTarget = (id) => document.getElementById(`item-${id}`);
function jumpToItem(id) {
  const el = jumpTarget(id);
  if (!el) return showError('その項目は、いまの列に出ていません');
  const fold = el.querySelector('details.cfold');
  if (fold && !fold.open) fold.open = true; // TODO の行・構成図のポップアップから飛んだら、そのカードを開く（toggle で覚える）
  openAncestors(el); // 送った指示の行の時系列・畳んだ指示の中にあれば、それも開く
  if (el.matches('details.row, details.tl-item')) el.open = true; // 1行の項目（読むだけ・時系列の1件）は開く
  el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1800);
}
// 期日の表示を「1/5(火) 以降」の形にそろえる（書き方が 2027-01-05・1/6・1/15(金) とばらばらでも）。
// 日付は due（YYYY-MM-DD）から作り、書いた文の日付と曜日を除いた残り（以降・朝・16:30 など）を後ろに付ける。年は今日から半年より離れたときだけ。
const WD = '日月火水木金土';
function dueLabel(t) {
  if (!t.due) return t.dueText || 'いつでも';
  const [y, m, d] = t.due.split('-').map(Number);
  const wd = WD[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const far = state.today && Math.abs(Date.parse(`${t.due}T00:00:00Z`) - Date.parse(`${state.today}T00:00:00Z`)) > 180 * 86400000;
  const day = `${far ? `${y}/` : ''}${m}/${d}(${wd})`;
  const rest = String(t.dueText || '').replace(/^\s*(\d{4}[-/])?\d{1,2}[-/]\d{1,2}\s*(\([日月火水木金土]\)|（[日月火水木金土]）)?/, '').trim();
  return rest ? `${day} ${rest}` : day;
}
function todoRow(r) {
  const t = r.t;
  const box = h('input', { type: 'checkbox', checked: t.done, 'aria-label': t.done ? `未完了に戻す: ${t.title}` : `済にする: ${t.title}`, title: t.done ? '未完了に戻す' : '済にする', onchange: () => todoAct(r, box.checked, box) });
  const note = dueNote(t);
  const due = t.state === 'unreadable' ? h('span', { class: 'tf-due', text: '期日が読めない', title: '頭の太字が期日でも「いつでも」でもない行です。TODO ファイルを手で直すと期日で並びます（この行の文字は変えません）' })
    : h('span', { class: 'tf-due', title: t.dueKind ? DUE_KIND_JA[t.dueKind] : '' }, h('span', { class: 'tf-due-text', text: dueLabel(t), title: t.dueText && t.dueText !== dueLabel(t) ? `書いた期日: ${t.dueText}` : null }), !t.done && note && note !== t.dueText ? h('b', { text: note }) : null);
  const linked = (t.items || []).filter((id) => document.getElementById(`item-${id}`)?.classList.contains('card') || state.items.some((x) => x.id === id && x.status === 'open')); // 済んだものの1行（row）にも id があるので、カードだけ
  const talks = (t.talks || []).filter((id) => state.items.some((x) => x.id === id));
  // この行について CoS と話す（指示の入力欄へ。宛先と行の文面が入る）。話した指示があれば吹き出しと件数（押すと最新のスレッドか指示へ）
  const talk = h('span', { class: 'tf-talk' },
    talks.length ? h('button', { class: 'talks', type: 'button', title: `この行について話した指示 ${talks.length} 件（押すと最新へ）`, 'aria-label': `この行について話した指示 ${talks.length} 件。最新へ移る`, onclick: () => jumpToTalk(talks[talks.length - 1]) }, h('i', { class: 'bubble', 'aria-hidden': 'true' }), String(talks.length)) : null,
    t.done ? null : h('button', { class: 'talk', type: 'button', text: '話す', title: 'この TODO について CoS と話す（指示の入力欄に、この行が入る）', onclick: () => compose.talkAbout(r) }));
  return h('div', { class: 'tf-row', 'data-state': t.state },
    h('label', { class: 'tf-box' }, box),
    due,
    h('span', { class: 'tf-main' },
      // 題が期日の文字と同じ（太字が期日だけで、題にする語が無い行）なら、期日の欄に出ているので出さない
      t.title && t.title !== t.dueText ? h('span', { class: 'tf-title' }, inline(t.title, null)) : null,
      t.note ? h('span', { class: 'tf-note' }, inline(t.note, null)) : null,
      t.done && t.doneOn ? h('span', { class: 'tf-note', text: `済 ${t.doneOn}${t.doneNote ? `: ${t.doneNote}` : ''}` }) : null,
      linked.length ? h('button', { class: 'jump', type: 'button', text: 'やることに出ている ↓', title: 'この行から CoS が出した「やること」へ移る', onclick: () => jumpToItem(linked[0]) }) : null),
    talk,
    state.todos.length > 1 && !state.filter ? chiefTag(r.chief) : null);
}
const todoSig = (r) => JSON.stringify([r.id, r.t, state.todos.length > 1 && !state.filter, state.today]);
// 話した指示へ: 「送った指示」の行へ移る。手が要るカードがあればその行のまま、無ければ行を開いて時系列を出す（畳んだ中なら畳みも開く）
function jumpToTalk(id) {
  const el = document.getElementById(`msg-${id}`);
  if (!el) return showError('その指示は「送った指示」の一覧から外れています（完了・静かな指示は新しい 30 件だけを出しています）');
  openAncestors(el);
  const det = el.querySelector('details.row.msg');
  if (det && !el.querySelector('.msg-below')) det.open = true;
  el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1800);
}

// TODO は画面からは足さない（ユーザーの決定: CoS に「TODO: 〜」と指示で頼み、CoS が cos todo-file で整えて足す）。
// 画面でできるのは済にする・戻すだけ。ここには足し方の案内だけを出す。
const todoAdd = (() => {
  const form = h('p', { class: 'tf-add-hint' });
  function update() {
    const b = state.filter ? state.todos.find((x) => x.name === state.filter) : state.todos.length === 1 ? state.todos[0] : null;
    form.hidden = !(b && b.files.length);
    if (form.hidden) return;
    form.textContent = `TODO を足すときは、${b.name} への指示に「TODO: 〜」と書いてください（CoS が期日と言い回しを整えて足します）。ここでは済にする・戻すだけができます。`;
  }
  return { form, update };
})();

// 描き直さずに変えられるところ（経過・赤・既読の印）
function touch(el, item) {
  if (item.kind === 'message') {
    el.querySelector('.age').textContent = ago(item.createdAt);
    el.classList.toggle('pending', item.status === 'open');
    el.querySelector('.state').textContent = msgState(item);
    paintSteps(el, item);
    return;
  }
  const age = el.querySelector('.age');
  if (age) age.textContent = ago(item.status === 'open' ? item.createdAt : (item.answer?.at || item.readAt || item.withdrawnAt || item.createdAt));
  paintSent(el, item);
  if (el.classList.contains('card')) {
    const stale = isStale(item);
    el.classList.toggle('stale', stale);
    el.querySelector('.badge').hidden = !stale;
  } else {
    el.classList.toggle('unread', item.status === 'open');
    const st = el.querySelector('.state');
    st.textContent = item.status === 'open' ? '' : answerSummary(item);
    const ans = el.querySelector('.answer');
    const closedKind = item.kind !== 'tell' && item.status === 'answered';
    ans.hidden = !closedKind;
    if (closedKind) ans.textContent = `返事: ${answerSummary(item)}`;
    // 答えに添えた画像の見本（枚数が変わったときだけ描き直す＝毎回読み込み直さない）
    const ai = el.querySelector('.answer-imgs');
    const imgs = closedKind ? item.answer?.images || [] : [];
    if (ai && ai.dataset.n !== String(imgs.length)) { ai.dataset.n = String(imgs.length); ai.replaceChildren(...(imgs.length ? [sentThumbs({ images: imgs })] : [])); }
    fader.paintEl(el, item.id); // 既読になって消えるまでの薄さ（fade.js）
  }
}

// 項目の並びを DOM に反映する。変わっていない項目の要素は作り直さない・動かさない（入力中の文字とフォーカスを保つ）。
const built = new Map(); // `${場所}:${id}` → { el, sig }
function reconcile(container, items, make, sigOf, touchOf = touch) {
  const want = [];
  for (const item of items) {
    const key = `${container.id}:${item.id}`;
    const sig = sigOf(item);
    let b = built.get(key);
    if (!b || b.sig !== sig) {
      b = { el: make(item), sig };
      built.set(key, b);
    }
    touchOf(b.el, item);
    want.push(b.el);
  }
  const keep = new Set(want);
  for (const el of [...container.children]) if (!keep.has(el)) el.remove();
  want.forEach((el, i) => {
    if (container.children[i] !== el) container.insertBefore(el, container.children[i] || null);
  });
  for (const key of [...built.keys()]) {
    if (key.startsWith(`${container.id}:`) && !keep.has(built.get(key).el)) built.delete(key);
  }
}

const cardSig = (x) => JSON.stringify([x.id, x.title, x.body, x.options, x.recommend, x.freeText, x.links, x.worker, x.chief.name, x.replyTo, x.repo, x.todoLine]);
const rowSig = (x) => JSON.stringify([x.id, x.title, x.body, x.links, x.worker, x.chief.name, x.replyTo, x.repo]);

// 既読の読むだけを、薄くしてから消す（fade.js）。消えたら開いていた印も捨てて描き直す（「済んだもの」には閉じて出る）
const fader = makeFader({
  kept: state.kept,
  elOf: (id) => { const el = document.getElementById(`item-${id}`); return el && el.matches('details.row') ? el : null; },
  onDrop: (id) => { state.openRows.delete(id); render(); },
});

function render() {
  const all = state.items;
  fader.scan(all); // この画面で開かないまま既読になった読むだけ（CLI・ほかの端末・スレッドの続き）も、薄くし始める
  const open = all.filter((x) => x.status === 'open');
  // 絞り込みに出す CoS: 記録されている CoS（指示の宛先になる）と、未対応の項目を持つ CoS
  const chiefs = chiefOrder(new Set([...state.chiefs.map((c) => c.name), ...all.filter((x) => x.status === 'open' || state.kept.has(x.id)).map((x) => x.chief.name)]));
  if (state.filter && !chiefs.includes(state.filter)) state.filter = '';
  const seen = (x) => !state.filter || x.chief.name === state.filter;
  paintChiefs(new Set([...all.map((x) => x.chief.name), ...chiefs]));

  // 見出しの件数（CoS で絞っているときは、その CoS の件数。アプリのバッジとタブの題は全 CoS の返事待ちのまま）
  const c = state.counts;
  // 作業セッションの質問（CoS が受け箱に出していないもの）。答えを送っていないものは要返事に数える（送ったら CoS の番）
  const wqAll = workerQuestions(state.chiefs, all);
  const wqWait = wqAll.filter((q) => !q.answered);
  const wqN = (name) => wqWait.filter((q) => !name || q.chief.name === name).length;
  // todo は、知らない版のサーバー（counts に無い）でも画面が数える
  const nTodo = c.todo ?? open.filter((x) => x.kind === 'todo').length;
  // 件数は押せる＝その種類だけを並べる（もう一度押すと外れる）
  // TODO（TODO ファイルの未完了の行。受け箱の項目ではないので、返事待ちには数えない）
  if (state.kind === 'tfile' && state.todosLoaded && !state.todos.length) state.kind = '';
  const tfAll = todoRows(state.todos);
  const tfOpenN = (name) => tfAll.filter((r) => !r.t.done && (!name || r.chief === name)).length;
  const tfDueN = tfAll.filter((r) => (r.t.state === 'overdue' || r.t.state === 'today') && (!state.filter || r.chief === state.filter)).length;
  const allN = { ask: c.ask + wqN(''), review: c.review, todo: nTodo, tell: c.tell, tfile: tfOpenN('') };
  const kindLabel = { ask: '要返事', review: '確認', todo: 'やること', tell: '読むだけ', tfile: 'TODO' };
  const hereN = (k) => (k === 'tfile' ? tfOpenN(state.filter) : open.filter((x) => x.kind === k && x.chief.name === state.filter).length + (k === 'ask' ? wqN(state.filter) : 0));
  const kindN = Object.fromEntries(Object.entries(allN).map(([k, n]) => [k, state.filter ? hereN(k) : n]));
  $('counts').replaceChildren(...FILTER_KINDS.filter((k) => k !== 'tfile' || state.todos.length).flatMap((k, i) => [
    i ? ' ・ ' : null,
    h('button', {
      class: 'kind', type: 'button', 'aria-pressed': String(state.kind === k), 'data-kind': k,
      title: state.kind === k ? '種類の絞り込みを外す' : state.filter ? `${state.filter} の${kindLabel[k]}だけを並べる（全 CoS では ${allN[k]}）` : `${kindLabel[k]}だけを、すべての CoS ぶん並べる`,
      'aria-keyshortcuts': `${KIND_MOD}+${i + 1}`,
      onclick: () => setKind(state.kind === k ? '' : k),
    }, `${kindLabel[k]} `, h('b', { text: String(kindN[k]) }),
    k === 'tfile' && tfDueN ? h('span', { class: 'due-n', title: '期日が今日か、過ぎている TODO', text: `期日 ${tfDueN}` }) : null,
    h('kbd', { class: 'key', 'aria-hidden': 'true', text: `${KIND_MOD_HINT}${i + 1}` })),
  ]).filter(Boolean));
  const waiting = c.ask + wqN('') + c.review + nTodo + approvals.list.length; // 返事待ち＝ユーザーが返すまで残るもの（承認待ちも、選ぶまで止まっているので足す）
  document.title = `${waiting ? `(${waiting}) ` : ''}CoS 受け箱`;
  { const fav = $('favicon'); const want = waiting ? 'favicon-alert.svg' : 'favicon.svg'; if (fav && !fav.getAttribute('href').endsWith(want)) fav.setAttribute('href', want); } // 返事待ちがあればタブのアイコンに赤丸
  // アプリ（PWA）のアイコンに、返事待ち（要返事＋確認依頼＋やること）の件数を出す。使えないブラウザでは何もしない。
  try {
    if (waiting && navigator.setAppBadge) navigator.setAppBadge(waiting).catch(() => {});
    else if (!waiting && navigator.clearAppBadge) navigator.clearAppBadge().catch(() => {});
  } catch { /* バッジが出せなくても動く */ }

  // CoS ごとの絞り込み
  const chip = (name, label, n, i) => h('button', {
    class: 'chip', type: 'button', 'aria-pressed': String(state.filter === name),
    'aria-keyshortcuts': i > 8 ? null : `${IS_MAC ? 'Meta' : 'Control'}+${i + 1} ${i + 1}`,
    onclick: () => setFilter(name),
  }, name ? h('span', { class: 'swatch', 'data-chief': name }) : null, label, h('span', { class: 'n', text: String(n) }),
  keyHint(i) ? h('kbd', { class: 'key', 'aria-hidden': 'true', text: keyHint(i) }) : null);
  const mine = open.filter((x) => x.kind !== 'message' && x.kind !== 'brief'); // 件数はユーザーの番のものだけ（今朝のまとめは一番上のカードで片付ける）
  $('chips').replaceChildren(chip('', '全部', mine.length + wqN(''), 0), ...chiefs.map((n, i) => chip(n, n, mine.filter((x) => x.chief.name === n).length + wqN(n), i + 1)));
  $('chips').hidden = chiefs.length < (state.chiefs.length ? 1 : 2);

  // スレッド: 指示（message）に replyTo でつながる項目をまとめる。それらは「送った指示」の行の中だけに出し、列には出さない。
  const T = buildThreads(all, { kept: state.kept });
  state.threads = T.byRoot;
  state.derive = deriveForest(all); // 指示の派生の森（スレッドの「派生元」「ここから派生」と、つながりの木）
  const loose = (x) => !T.inThread.has(x.id);

  // CoS の状況と、指示の入力欄・送った指示
  const cards = state.chiefs.filter((c) => !state.filter || c.name === state.filter);
  const waitOf = (name) => open.filter((x) => WAIT_KINDS.includes(x.kind) && x.chief.name === name).length + wqN(name);
  paintChiefMap($('chief-map'), cards, waitOf);
  paintChiefLists($('chief-lists'), cards); // 課題リスト・タスクリスト（lists.js）
  if (!$('compose-slot').firstChild) $('compose-slot').append(compose.form, ...compose.extra);
  compose.update();
  // 送った指示の並び: あなたの番（手が要るカードがある）を頭に、待っているものの古い順。次に、それ以外の新しい順。
  // 完了の行と、最後の出来事が 24 時間より前の静かな行は、下に畳む（件数だけ出し、押すと開く。新しい 30 件まで）。
  // ただし CoS がまだ読んでいない指示・作業中の指示は畳まない。完了の行も、締めの報告が未読のうち（24 時間以内）は畳まない。
  // 未読の読むだけが残っていても、最後の出来事が 24 時間より前なら畳む（読まずに置いた古い知らせで、この場所を埋めない）。
  const msgsAll = all.filter((x) => x.kind === 'message' && !x.replyTo && seen(x)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const thr = (m) => T.byRoot.get(m.id);
  const yours = msgsAll.filter((m) => thr(m)?.focus.length).sort((a, b) => String(thr(a).at).localeCompare(String(thr(b).at)));
  const restMsgs = msgsAll.filter((m) => !thr(m)?.focus.length);
  const quietMsg = (m) => {
    if (m.status === 'open' || msgStage(m).stage === 2) return false;
    if (m.status === 'withdrawn') return true;
    const s = stateOf(m);
    if (Date.now() - Date.parse(s.at || m.createdAt) > QUIET_MS) return true;
    return s.turn === 'done' && !thr(m)?.unread.length;
  };
  const msgs = [...yours, ...restMsgs.filter((m) => !quietMsg(m))];
  const quietAll = restMsgs.filter(quietMsg);
  const quiet = quietAll.slice(0, 30);
  reconcile($('list-msg'), msgs, msgRow, msgSig, touchMsg);
  reconcile($('list-msg-old'), quiet, msgRow, msgSig, touchMsg);
  $('list-msg').hidden = !msgs.length;
  $('msg-fold').hidden = !quiet.length;
  $('msg-fold-sum').textContent = `完了・静かな指示 ${quietAll.length} 件${quietAll.length > quiet.length ? `（新しい ${quiet.length} 件を出す）` : ''}`;
  paintDeriveTree(seen);
  $('sec-chiefs').hidden = !state.chiefs.length && !msgs.length && !quiet.length;
  $('compose-box').hidden = !state.chiefs.length;

  const kindOk = (k) => !state.kind || state.kind === k; // 種類で絞っているときは、その種類の列だけ
  const wqs = wqAll.filter((q) => seen(q)).map((q) => ({ id: q.id, at: q.since || '', wq: q }));
  const asks = kindOk('ask') ? [...wqs, ...entriesOf(open.filter((x) => x.kind === 'ask' && seen(x) && loose(x)))].sort((a, b) => String(a.at).localeCompare(String(b.at))) : [];
  const reviews = kindOk('review') ? entriesOf(open.filter((x) => x.kind === 'review' && seen(x) && loose(x))) : [];
  const todos = kindOk('todo') ? entriesOf(open.filter((x) => x.kind === 'todo' && seen(x) && loose(x))) : [];
  const looseTells = all.filter((x) => x.kind === 'tell' && (x.status === 'open' || (state.kept.has(x.id) && x.status === 'read')) && seen(x) && loose(x));
  const tells = kindOk('tell') ? entriesOf(looseTells) : [];
  // 送った指示の行の中で待っているもの（「いま待っているものはありません」を出さないため。種類で絞っていればその種類だけ）
  const inMsgs = yours.reduce((n, m) => n + thr(m).focus.filter((x) => kindOk(x.kind)).length, 0);
  const done = state.kind ? [] : all.filter((x) => x.status !== 'open' && x.kind !== 'message' && !looseTells.includes(x) && seen(x) && loose(x)).slice(0, 30);
  document.querySelector('main').classList.toggle('by-kind', Boolean(state.kind));

  // 列の1件は、指示につながらない項目（カードか1行）か、作業セッションの質問
  const col = (list, entries, make) => reconcile(list, entries,
    (e) => (e.wq ? wqCard(e.wq) : make(e.item)),
    (e) => (e.wq ? wqSig(e.wq) : (make === row ? rowSig : cardSig)(e.item)),
    (el, e) => (e.wq ? wqTouch(el, e.wq) : touch(el, e.item)));
  col($('list-ask'), asks, askCard);
  col($('list-review'), reviews, reviewCard);
  col($('list-todo'), todos, todoCard);
  col($('list-tell'), tells, row);
  reconcile($('list-done'), done, row, rowSig);
  // 列は種類で絞っているときだけ隠す。空の列は is-empty（広い画面では最低限の幅で「なし」と出して場所を残す・狭い画面では隠す。style.css の段組み）
  const colState = (id, kind, n) => {
    $(id).hidden = Boolean(state.kind) && state.kind !== kind;
    $(id).classList.toggle('is-empty', !n);
  };
  // 列の見出しの件数（絞り込みを反映した、その列に見えている数。送った指示の行の中のものは数えない）
  const colN = (id, n) => { $(id).textContent = n ? String(n) : ''; };
  colN('n-ask', asks.length); colN('n-review', reviews.length); colN('n-todo', todos.length); colN('n-tell', tells.length);
  colState('sec-ask', 'ask', asks.length);
  colState('sec-review', 'review', reviews.length);
  colState('sec-todo', 'todo', todos.length);
  colState('sec-tell', 'tell', tells.length);
  $('sec-done').hidden = !done.length;
  $('done-count').textContent = done.length ? `（直近 ${done.length} 件）` : '';

  // TODO の欄: 絞り込んだ CoS の TODO ファイルの行。未完了を期日の近い順に、済んだものは畳んで下に。
  const boards = kindOk('tfile') ? state.todos.filter((b) => !state.filter || b.name === state.filter) : [];
  const tfRows = todoRows(boards);
  const tfOpen = tfRows.filter((r) => !r.t.done);
  const tfDone = tfRows.filter((r) => r.t.done);
  const noTouch = () => {};
  reconcile($('list-tfile'), tfOpen, todoRow, todoSig, noTouch);
  reconcile($('list-tfile-done'), tfDone, todoRow, todoSig, noTouch);
  if (!$('tfile-add-slot').firstChild) $('tfile-add-slot').append(todoAdd.form);
  todoAdd.update();
  // TODO の列は、TODO ファイルを持つ CoS がいる限り残す（絞り込んだ CoS に無ければ「未完了の TODO はありません」）
  colState('sec-tfile', 'tfile', tfOpen.length);
  colN('n-tfile', tfOpen.length);
  if (!state.todos.length) $('sec-tfile').hidden = true;
  $('list-tfile').hidden = !tfOpen.length;
  $('tfile-empty').hidden = Boolean(tfOpen.length);
  $('tfile-done').hidden = !tfDone.length;
  $('tfile-done-count').textContent = `（${tfDone.length} 件）`;
  $('tfile-sub').textContent = boards.flatMap((b) => b.files.map((f) => `${boards.length > 1 ? `${b.name} の ` : ''}${f.label}`)).join('・');
  const tfErr = boards.flatMap((b) => b.files.filter((f) => f.error).map((f) => `${b.name} の ${f.label} が読めません（${f.error}）`));
  $('tfile-error').textContent = tfErr.join('・');
  $('tfile-error').hidden = !tfErr.length;

  // 構成図の右の「あなたの番」（side.js）。種類の絞り込みとは別に、絞り込んだ CoS の TODO と要返事・やることを出す。
  // 出しているときは、下の TODO の欄は隠す（同じ行を2か所で済にできると、どちらを見ればよいか迷うため）。
  // TODO だけを並べる絞り込み（⌃5）のときは、下の欄を全幅で出す（済んだものも含めて一覧で見たいとき）。
  const ytBoards = state.todos.filter((b) => !state.filter || b.name === state.filter);
  const ytItems = open.filter((x) => (x.kind === 'ask' || x.kind === 'todo') && seen(x)).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const side = paintYourTurn($('yt'), { boards: ytBoards, items: ytItems });
  $('split').classList.toggle('has-side', side);
  if (side && state.kind !== 'tfile') $('sec-tfile').hidden = true;
  requestAnimationFrame(() => drawWires()); // 右の面の有無で図の幅が変わる

  $('empty').hidden = Boolean(asks.length || reviews.length || todos.length || tells.length || boards.length || inMsgs);
  $('empty').textContent = state.kind ? `${kindLabel[state.kind]}で待っているものはありません。` : 'いま待っているものはありません。';

  // 消えた項目の書きかけは捨てる
  for (const id of [...state.drafts.keys()]) if (!open.some((x) => x.id === id) && !wqAll.some((q) => q.id === id)) state.drafts.delete(id);
  for (const id of [...state.openBodies]) if (!all.some((x) => x.id === id) && !wqAll.some((q) => q.id === id)) state.openBodies.delete(id);
  // 答えて片付いた項目の「開いている」印は捨てる（スレッドは指示が残っている間は覚える）
  const before = state.openCards.size;
  for (const key of [...state.openCards]) {
    const live = key.startsWith('msg:') ? all.some((x) => x.id === key.slice(4)) : open.some((x) => x.id === key) || wqAll.some((q) => q.id === key);
    if (!live) state.openCards.delete(key);
  }
  if (state.openCards.size !== before) saveOpenCards();
  if (!foldAllBtn.isConnected) $('conn').before(foldAllBtn);
  if (!webNotify.btn.isConnected) $('conn').before(webNotify.btn);
  syncFoldAll();
  syncWorkerPop(); // 構成図のポップアップが開いていれば、中身を今の項目に合わせる（wpop.js）
  paintMorning(); // 一番上の「おはよう」・今朝のまとめ（morning.js）
}

// 完了・静かな指示の畳みの開閉は localStorage に覚える
{ const f = $('msg-tree'); f.open = load('cos-inbox-msg-tree') === '1'; f.addEventListener('toggle', () => save('cos-inbox-msg-tree', f.open ? '1' : '0')); }
{ const f = $('msg-fold'); f.open = load('cos-inbox-msg-fold') === '1'; f.addEventListener('toggle', () => save('cos-inbox-msg-fold', f.open ? '1' : '0')); }
history.replaceState(null, '', viewUrl()); // 前に選んだ絞り込みで開いたときも URL に出す（再読み込み・戻るの起点）
connect();
refresh();
setInterval(() => { if (state.items.length) render(); }, 60000); // 「3時間前」と赤の印を進める
setInterval(refresh, 15000); // CoS の状況（見張り・作業セッション）は受け箱の変更では知らされないので、時々取り直す
window.addEventListener('resize', () => document.querySelectorAll('textarea.auto').forEach(grow));
