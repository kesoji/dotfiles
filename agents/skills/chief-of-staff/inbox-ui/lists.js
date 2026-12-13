// 「CoS の状況と指示」の見出しの右の、課題リスト・タスクリストのチップ（#chief-lists）と、押すと出る一覧の吹き出し（#lpop）。
// CoS を1つに絞ったとき（?cos=名前）だけ、その CoS の cos.json の issueLists・taskLists（todoFiles の todo も）を並べる。「全部」のときは出さない。
//   1つのチップ: 種類のしるし（Notion／GitHub／Markdown／ROADMAP）・id・課題かタスクか・未完了の件数（サーバーが間を置いて数えたもの。
//   数えられなければ出さない）。description・置き場所・件数を数えた時刻はホバーで出す。
//   押すと、その場に未完了の一覧（GET /api/lists/items。開いたときに取る）を吹き出しで出す。もう一度押す・Esc・外側で閉じる。
//   吹き出しの作りと操作は構成図の吹き出し（wpop.js）とそろえる: popover="auto"、広い幅は押したチップの下（anchor positioning）、
//   狭い幅は画面下からのシート（style.css の「吹き出し」と「リストの一覧」）。
//   1行: 状態・題・期日・ラベル（github）／主なプロパティ（notion の fields の値）・更新からの日数。行を押すと元の項目が開く。
//   上に「元の場所で開く」（今までのチップの行き先）。多いときは上から 50 件と「ほか n 件（元の場所で見る）」。
//   読むだけ（状態・ラベルを画面から書き換えない）。
// データは GET /api/chiefs の chiefs[].lists（・listsError）と GET /api/lists/items。リストの無い CoS に絞ったときは隠す。
// app.js の関数（h・ago・api）を使う。
'use strict';

const CL_KIND = { issue: '課題', task: 'タスク' };
const clKey = (c, l) => `${String(c.dir || '').replace(/\/+$/, '')}|${l.kind}:${l.id}`;

function clWhere(l) {
  if (l.type === 'local-md') return l.file ? `ファイル ${l.file}${l.fromTodoFiles ? '（todoFiles）' : ''}` : '';
  if (l.type === 'roadmap') return l.file ? `ファイル ${l.file}（開くと閉じていない項目だけ）` : '';
  if (l.type === 'github') return l.where || '';
  return l.filter && l.filter.length ? `絞り込み: ${l.filter.join('・')}` : '';
}

function clCount(l) {
  if (l.count == null) return null;
  const n = `${l.count}${l.countMore ? '+' : ''}`;
  return h('span', { class: 'cl-count' }, l.countOpen ? '未完了 ' : '', h('b', { text: n }), l.countOpen ? '' : ' 件');
}

// ホバーで出す説明（description・置き場所・件数のこと）
function clTitle(l) {
  const count = l.count == null
    ? (l.countError ? `件数なし（${l.countError}）` : '')
    : `${l.countOpen ? '未完了' : '全部'}の件数${l.countAt ? `・${ago(l.countAt)}に数えた` : ''}（10 分ごとに数え直す）`;
  return [l.description, clWhere(l), count, '押すと未完了の一覧'].filter(Boolean).join('\n');
}

// 元の場所（今までのチップの行き先）。local-md は画面がファイルの中身を出す（roadmap は閉じていない項目だけ）
const clHref = (c, l) => (l.type === 'local-md' || l.type === 'roadmap' ? `/api/lists/file?to=${encodeURIComponent(c.dir)}&list=${encodeURIComponent(`${l.kind}:${l.id}`)}` : l.url);

function clChip(c, l) {
  const key = clKey(c, l);
  const b = h('button', { class: 'cl-chip', type: 'button', title: clTitle(l), 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'data-lkey': key },
    h('span', { class: 'cl-type', 'data-type': l.type, text: l.typeLabel || l.type }),
    h('b', { class: 'cl-id', text: l.id }),
    h('span', { class: 'cl-kind', text: CL_KIND[l.kind] || l.kind }),
    clCount(l));
  b.addEventListener('click', () => lpop.toggle(b, c, l));
  return b;
}

// chief は絞り込んだ CoS（「全部」のときは null）。
function paintChiefLists(slot, chief) {
  if (!slot) return;
  const ls = (chief && chief.lists) || [];
  const err = chief && chief.listsError;
  const sig = JSON.stringify(chief ? [chief.name, chief.dir, ls, err] : null);
  if (slot.dataset.sig === sig) return;
  slot.dataset.sig = sig;
  slot.hidden = !ls.length && !err;
  slot.replaceChildren(
    ...ls.map((l) => clChip(chief, l)),
    ...(err ? [h('span', { class: 'cl-chip cl-err', title: err, text: 'リストの設定が読めません' })] : []));
  lpop.sync(slot, chief);
}

// ───── 一覧の吹き出し ─────

// local-md の状態（todofile の dueState）
const LP_LOCAL_STATE = { overdue: '期限切れ', today: '今日', startable: '着手できる', future: '先', noted: '記録', anytime: 'いつでも', unreadable: '期日が読めない' };

function lpToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// 期日（notion・github は YYYY-MM-DD…・local-md は書いてある文字と状態）→ { text, cls }。行は種類を問わず、1件の形にあるものだけを出す
// （issuelist.mjs の ITEM_SOURCES の上の共通部分。新しい種類は lpState に状態の出し方を足すだけでよい）
function lpDue(it, type) {
  if (type === 'local-md') {
    if (!it.due) return null;
    return { text: it.due, cls: it.state === 'overdue' ? 'lp-over' : it.state === 'today' ? 'lp-today' : '' };
  }
  if (!it.due) return null;
  if (!/^\d{4}-\d{2}-\d{2}/.test(String(it.due))) return { text: String(it.due), cls: '' }; // 日付の形でない期日（新しい種類）はそのまま
  const d = String(it.due).slice(0, 10);
  const today = lpToday();
  const [y, m, dd] = d.split('-').map(Number);
  const text = `${y !== Number(today.slice(0, 4)) ? `${y}/` : ''}${m}/${dd}${String(it.due).length > 10 ? ` ${String(it.due).slice(11, 16)}` : ''}`;
  return { text, cls: d < today ? 'lp-over' : d === today ? 'lp-today' : '' };
}

function lpState(it, type) {
  if (type === 'github') return it.state && it.state !== 'open' ? it.state : null; // 一覧は open だけなので、open は出さない
  if (type === 'local-md') return it.state === 'overdue' || it.state === 'today' ? null : LP_LOCAL_STATE[it.state] || null; // 期限切れ・今日は期日の色で
  return it.state || null;
}

// notion の主なプロパティ（状態・期日・絞り込みで固定の値は除く）
function lpProps(it) {
  return (it.props || []).filter((p) => !p.role && p.text !== '' && !(p.type === 'checkbox' && !p.value)).map((p) =>
    h('span', { class: 'lp-prop', title: `${p.name}（${p.property !== p.name ? `${p.property}・` : ''}${p.type}）` },
      h('span', { class: 'lp-pn', text: p.name }), p.type === 'checkbox' ? '✓' : p.text));
}

function lpLabel(l) {
  const c = /^[0-9a-f]{6}$/i.test(l.color || '') ? `#${l.color}` : null;
  return h('span', { class: 'lp-label', style: c ? `--lc: ${c}` : null, text: l.name });
}

function lpRow(it, type) {
  const st = lpState(it, type);
  const due = lpDue(it, type);
  const meta = [
    due ? h('span', { class: `lp-due ${due.cls}`, title: '期日', text: due.text }) : null,
    ...(it.labels || []).map(lpLabel),
    ...lpProps(it),
    it.assignees && it.assignees.length ? h('span', { class: 'lp-who', title: '担当', text: `@${it.assignees.join(' @')}` }) : null,
    it.section ? h('span', { class: 'lp-prop', title: 'セクション' }, h('span', { class: 'lp-pn', text: '節' }), it.section) : null,
    it.milestone ? h('span', { class: 'lp-prop', title: 'マイルストーン' }, h('span', { class: 'lp-pn', text: 'MS' }), it.milestone) : null,
    it.note ? h('span', { class: 'lp-note', title: it.note, text: it.note }) : null,
    it.updatedAt ? h('span', { class: 'lp-upd', title: `更新 ${new Date(it.updatedAt).toLocaleString()}`, text: `更新 ${ago(it.updatedAt)}` }) : null,
  ].filter(Boolean);
  const titleKids = [
    st ? h('span', { class: 'lp-st', text: st }) : null,
    it.number != null ? h('span', { class: 'lp-num', text: `#${it.number}` }) : it.key ? h('span', { class: 'lp-num', text: it.key }) : null,
    h('span', { class: 'lp-t', text: it.title || '(題なし)' }),
  ];
  const head = it.url
    ? h('a', { class: 'lp-main', href: it.url, target: '_blank', rel: 'noopener noreferrer', title: '元の項目を開く' }, ...titleKids)
    : h('span', { class: 'lp-main' }, ...titleKids);
  const other = (it.other || []).length
    ? h('details', { class: 'lp-other' }, h('summary', { text: `ほかの項目 ${it.other.length}` }),
      h('dl', {}, it.other.flatMap((o) => [h('dt', { text: o.name }), h('dd', { text: o.text })])))
    : null;
  return h('li', { class: 'lp-row' }, head, meta.length ? h('div', { class: 'lp-meta' }, ...meta) : null, other);
}

const lpop = (() => {
  const head = h('div', { class: 'wp-head' });
  const bar = h('div', { class: 'lp-bar' });
  const body = h('div', { class: 'lp-body', 'aria-live': 'polite' });
  const el = h('div', { class: 'wpop lpop', id: 'lpop', popover: 'auto', role: 'dialog', 'aria-labelledby': 'lpop-title' }, head, bar, body);
  document.body.append(el);
  let cur = null; // { key, c, l, seq }
  let src = null;
  let seq = 0;
  const unmark = () => { if (src) { src.classList.remove('lp-src'); src.setAttribute('aria-expanded', 'false'); } src = null; };
  const mark = (s) => { src = s; s.classList.add('lp-src'); s.setAttribute('aria-expanded', 'true'); };
  // 開いているチップをもう一度押したとき、外側のクリックとして先に閉じ、その後の click で開き直さないように（wpop.js と同じ）
  let pressedOpen = '';
  document.addEventListener('pointerdown', (e) => {
    const s = e.target instanceof Element && !el.contains(e.target) ? e.target.closest('[data-lkey]') : null;
    pressedOpen = s && cur && el.matches(':popover-open') && s.dataset.lkey === cur.key ? cur.key : '';
  }, true);
  el.addEventListener('beforetoggle', (e) => {
    if (e.newState !== 'closed') return;
    cur = null;
    unmark();
  });
  const closeBtn = () => h('button', { class: 'wp-x', type: 'button', 'aria-label': '閉じる', title: '閉じる（Esc）', text: '×', onclick: () => el.hidePopover() });

  function paintHead(c, l, data) {
    const n = data && data.total != null ? data.total : l.count;
    head.replaceChildren(
      h('div', { class: 'wp-titles' },
        h('p', { class: 'wp-who' }, h('span', { class: 'cl-type', 'data-type': l.type, text: l.typeLabel || l.type }), ' ', h('b', { text: l.id }), ` ${CL_KIND[l.kind] || l.kind}リスト`),
        h('h3', { id: 'lpop-title', class: 'wp-title', text: `${data && data.list && !data.list.open ? '一覧（済んだものも含む）' : '未完了'}${n != null ? ` ${n}${l.countMore && !(data && data.total != null) ? '+' : ''} 件` : ''}` }),
        l.description ? h('p', { class: 'lp-desc', text: l.description }) : null),
      closeBtn());
  }

  function paintBar(c, l, data, loading) {
    const href = clHref(c, l);
    bar.replaceChildren(
      href ? h('a', { class: 'lp-open', href, target: '_blank', rel: 'noopener noreferrer', text: '元の場所で開く' }) : h('span', { class: 'lp-open', text: 'リンクがありません（cos.json の url か database を書く）' }),
      h('span', { class: 'lp-at', text: loading ? '取得中…' : data && data.at ? `${ago(data.at)}に取得` : '' }),
      h('button', { class: 'jump lp-reload', type: 'button', text: '取り直す', disabled: loading, onclick: () => load(true) }));
  }

  function paintBody(c, l, data) {
    if (data.error) {
      body.replaceChildren(h('p', { class: 'lp-err', text: `取れませんでした: ${data.error}` }));
      return;
    }
    const items = data.items || [];
    const type = (data.list && data.list.type) || l.type;
    const rest = data.total != null ? data.total - items.length : null;
    const href = clHref(c, l);
    const more = data.more
      ? h('p', { class: 'lp-more' }, href
        ? h('a', { href, target: '_blank', rel: 'noopener noreferrer', text: rest > 0 ? `ほか ${rest} 件（元の場所で見る）` : 'ほかにもあります（元の場所で見る）' })
        : rest > 0 ? `ほか ${rest} 件` : 'ほかにもあります')
      : null;
    body.replaceChildren(...[
      items.length ? h('ul', { class: 'lp-list' }, items.map((it) => lpRow(it, type))) : h('p', { class: 'wp-none', text: '未完了はありません。' }),
      more,
    ].filter(Boolean));
  }

  async function load(fresh) {
    if (!cur) return;
    const my = ++seq;
    cur.seq = my;
    const { c, l } = cur;
    paintBar(c, l, cur.data, true);
    if (!cur.data) body.replaceChildren(h('p', { class: 'lp-loading', text: '取得中…' }));
    let data;
    try {
      data = await api('GET', `/api/lists/items?to=${encodeURIComponent(c.dir)}&list=${encodeURIComponent(`${l.kind}:${l.id}`)}${fresh ? '&fresh=1' : ''}`);
    } catch (e) {
      data = { error: e.message, items: [] };
    }
    if (!cur || cur.seq !== my) return; // 閉じた・別のリストを開いた
    cur.data = data;
    paintHead(c, l, data);
    paintBar(c, l, data, false);
    paintBody(c, l, data);
  }

  function show(s, c, l) {
    if (el.matches(':popover-open')) el.hidePopover();
    mark(s);
    cur = { key: clKey(c, l), c, l, data: null, seq: 0 };
    paintHead(c, l, null);
    body.replaceChildren();
    try { el.showPopover({ source: s }); } catch { el.showPopover(); }
    if (!matchMedia('(hover: none)').matches) el.querySelector('.wp-x').focus({ preventScroll: true });
    load(false);
  }

  // チップから開く（同じリストがもう開いていれば閉じる）
  function toggle(s, c, l) {
    const key = clKey(c, l);
    const isOpen = el.matches(':popover-open');
    if (isOpen && cur && cur.key === key) { el.hidePopover(); return; }
    const wasOpen = pressedOpen === key;
    pressedOpen = '';
    if (!isOpen && wasOpen) return;
    show(s, c, l);
  }

  // チップを描き直したとき: 開いていれば同じ key のチップに起点を付け替える（無くなれば閉じる）
  function sync(slot, chief) {
    if (!cur || !el.matches(':popover-open')) return;
    const fresh = slot.hidden ? null : slot.querySelector(`[data-lkey="${CSS.escape(cur.key)}"]`);
    if (!fresh) { el.hidePopover(); return; }
    if (fresh !== src) { unmark(); mark(fresh); }
    const l = (chief.lists || []).find((x) => clKey(chief, x) === cur.key);
    if (l) { cur.c = chief; cur.l = l; paintHead(chief, l, cur.data); }
  }

  return { toggle, sync };
})();
