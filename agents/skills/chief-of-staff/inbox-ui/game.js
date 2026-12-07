// CoS の状況を、ロードバランサーの構成図のような模式図で見せる。あなた → CoS（ロードバランサー）→ 作業セッション（後ろのサーバー）。
// ノードは HTML、線はその上に重ねた SVG で、ノードの置かれた位置から引き直す（drawWires）。広い幅は左から右へ、狭い幅は上から下へ（style.css の @container lbmap）。
// 線の状態: 作業中＝流れる破線、質問＝橙の点滅、完了＝青の実線、放置＝赤、待機＝薄い灰、見張りなしの CoS へ＝灰の点線。あなた → CoS の線に、あなたの番の件数。
// 文字の詳細は、ホバー（title）と、図の下の「詳細」の開閉に残す。色・大きさ・動きは style.css の「ステータス画面」「構成図」の変数とクラスで差し替える。
// app.js の関数（h・ago・when・chiefTag・workerKind・workerTitle・workerLine・staleDays・setFilter・chiefOpen・save・state・repliesOf・activeThread）を使う。
'use strict';

const KIND_STATUS_JA = { work: '作業中', wait: '質問・承認待ち', done: '完了（CoS の取り込み待ち）', stale: '完了のまま放置（取り込み待ち）', idle: '待機（ターン終了）' };
const KIND_SHORT = { work: '作業中', wait: '質問', done: '完了', stale: '放置', idle: '待機' };
const W_KINDS = ['work', 'wait', 'done', 'stale', 'idle'];

// 作業セッション1本＝後ろのサーバー1台。状態の灯と、ラベル・状態。big（CoS を選んだとき）は題も出す
function workerNode(w, big) {
  const k = workerKind(w) || 'idle';
  const name = String(w.label || w.id);
  const days = staleDays(w);
  return h('div', { class: `lb-node lb-server k-${k}`, role: 'listitem', title: `${KIND_STATUS_JA[k]}\n${workerTitle(w)}`, 'aria-label': `${name}: ${KIND_STATUS_JA[k]}` },
    h('i', { class: 'led', 'aria-hidden': 'true' }),
    h('span', { class: 'sv-name', text: name }),
    h('span', { class: 'sv-state', text: k === 'stale' && days ? `放置 ${days}日` : KIND_SHORT[k] }),
    big && w.title ? h('span', { class: 'sv-title', text: w.title }) : null);
}

// 返事待ちの件数を玉（pip）で。多いほど色が強くなる（data-level）
const PIP_MAX = 8;
function pips(n) {
  const level = n === 0 ? 'zero' : n <= 3 ? 'low' : 'high';
  return h('span', { class: 'pips', 'data-level': level, 'aria-hidden': 'true' },
    n === 0 ? h('span', { class: 'pip-ok', text: '✓' }) : Array.from({ length: Math.min(n, PIP_MAX) }, () => h('i')),
    n > PIP_MAX ? h('span', { class: 'pip-more', text: '+' }) : null);
}

// 振り返りまでの進み具合（前回から期限までのうち、どこまで来たか）
function retroBar(r) {
  if (!r || !r.dueAt) return null;
  const due = Date.parse(r.dueAt);
  const span = (Number(r.intervalDays) || 7) * 86400000;
  const pct = r.due ? 100 : Math.max(0, Math.min(100, ((Date.now() - (due - span)) / span) * 100));
  const left = due - Date.now();
  const label = r.due ? '期限超過' : left < 86400000 ? `あと${Math.max(1, Math.round(left / 3600000))}時間` : `あと${Math.ceil(left / 86400000)}日`;
  const level = r.due ? 'over' : pct >= 80 ? 'near' : 'ok';
  return h('span', { class: 'stat retro-stat', 'data-level': level, title: `振り返りの期限 ${when(r.dueAt)}（${r.intervalDays || '?'}日ごと）${r.due ? '・期限を過ぎています' : ''}` },
    h('span', { class: 'stat-l', text: '振り返り' }),
    h('span', { class: 'bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(pct)), 'aria-label': `振り返りまで ${label}` }, h('i', { style: `width:${pct.toFixed(1)}%` })),
    h('span', { class: 'stat-v', text: label }));
}

// CoS 1人の詳細（図の下に置く開閉）。CoS を選んでいるときは開いておく
function chiefMore(c, wait, picked) {
  const ws = c.workers || [];
  const alive = Boolean(c.watch && c.watch.alive);
  return h('details', { class: 'ch-more', open: picked || chiefOpen().has(c.name), ontoggle: (e) => {
    const cur = chiefOpen();
    if (e.target.open) cur.add(c.name); else cur.delete(c.name);
    save('cos-inbox-ch-open', JSON.stringify([...cur]));
    if (e.target.lbBtn) e.target.lbBtn.setAttribute('aria-expanded', String(e.target.open));
  } },
  h('summary', {}, '詳細 ', chiefTag(c.name)),
  h('p', { class: 'legend' }, W_KINDS.map((k) => h('span', { class: `member mini k-${k}` }, h('span', { class: 'av' }), h('span', { class: 'lg-t', text: KIND_STATUS_JA[k] })))),
  h('ul', { class: 'workers' }, ws.length ? ws.map(workerLine) : h('li', { class: 'ws', text: '作業セッションはありません' })),
  h('p', { class: 'ws', text: [alive ? '見張り中' : '見張りなし', `未読の指示 ${c.unread || 0}`, `返事待ち ${wait}`, c.retro ? `振り返り ${when(c.retro.dueAt)}${c.retro.due ? '（期限超過）' : ''}` : null].filter(Boolean).join('・') }));
}

// CoS 1人＝ロードバランサー。見張り（脈）・名前（押すと絞り込み）・未読の指示・返事待ち・稼働数・振り返り・詳細の開閉
function chiefNode(c, wait, more) {
  const picked = state.filter === c.name;
  const ws = c.workers || [];
  const alive = Boolean(c.watch && c.watch.alive);
  const n = (k) => ws.filter((w) => (workerKind(w) || 'idle') === k).length;
  const mix = ws.length ? `作業セッション ${ws.length} 本: ${W_KINDS.filter(n).map((k) => `${KIND_STATUS_JA[k]} ${n(k)}`).join('・')}` : '作業セッションはありません';
  const watchText = alive ? `見張り中${c.watch.since ? `（${ago(c.watch.since)}から）` : ''}。指示はすぐ届きます` : `見張りなし${c.watch && c.watch.lastAt ? `（最後は${ago(c.watch.lastAt)}）` : ''}。指示は、この CoS が次に cos watch を張ったときに届きます`;
  const btn = h('button', { class: 'lb-more-btn', type: 'button', 'aria-expanded': String(more.open), title: '作業セッションの一覧を開く・閉じる（図の下）', text: '詳細',
    onclick: () => { more.open = !more.open; if (more.open) more.scrollIntoView({ block: 'nearest' }); } });
  more.lbBtn = btn;
  return h('div', { class: `lb-node lb-chief${picked ? ' picked' : ''}`, 'data-watch': alive ? 'on' : 'off', title: [`CoS ${c.name}`, watchText, mix, `あなたの返事待ち ${wait} 件`].join('\n') },
    h('div', { class: 'ch-head' },
      h('span', { class: `vital ${alive ? 'on' : 'off'}`, title: watchText }, h('i', { class: 'heart', 'aria-hidden': 'true' }), h('span', { class: 'vital-t', text: alive ? '見張り中' : '眠っている' })),
      h('button', { class: 'ch-name', type: 'button', title: picked ? '絞り込みを外す' : 'この CoS に絞り込んで指示を書く', onclick: () => setFilter(picked ? '' : c.name) }, chiefTag(c.name)),
      c.unread ? h('span', { class: 'mail', title: `未読の指示 ${c.unread} 件（CoS がまだ読んでいない）`, 'aria-label': `未読の指示 ${c.unread} 件` }, h('i', { 'aria-hidden': 'true' }), String(c.unread)) : null),
    c.error ? h('p', { class: 'ch-error', text: `状況を読めません: ${c.error}` }) : null,
    h('div', { class: 'lb-stats' },
      h('span', { class: 'stat wait-stat', title: `あなたの返事待ち ${wait} 件（要返事・確認依頼・やること・作業セッションの質問）` },
        h('span', { class: 'stat-l', text: '返事待ち' }), pips(wait), h('b', { class: 'stat-v', text: String(wait) })),
      h('span', { class: 'stat', title: mix }, h('span', { class: 'stat-l', text: '稼働' }), h('span', { class: 'stat-v', text: ws.length ? `${n('work')} / ${ws.length}` : 'なし' })),
      retroBar(c.retro),
      btn));
}

// 図全体。返すのは [図, 詳細の並び]。線を引く組（from → to）は図の lbLinks に持たせ、drawWires が位置を測って引く
let lbMap = null;
function chiefMap(chiefs, waitOf) {
  const big = Boolean(state.filter);
  const waits = chiefs.map((c) => waitOf(c.name));
  const you = youNode(waits.reduce((a, b) => a + b, 0));
  const links = [];
  const mores = [];
  const branches = chiefs.map((c, i) => {
    const wait = waits[i];
    const alive = Boolean(c.watch && c.watch.alive);
    const more = chiefMore(c, wait, state.filter === c.name);
    mores.push(more);
    const node = chiefNode(c, wait, more);
    links.push({ from: you, to: node, cls: `up ${alive ? 'up-on' : 'up-off'}`, z: 0,
      label: { text: String(wait), level: wait === 0 ? 'zero' : wait <= 3 ? 'low' : 'high', title: `${c.name}: あなたの番（返事待ち） ${wait} 件${alive ? '' : '・この CoS は見張りなし'}` } });
    const ws = c.workers || [];
    const servers = ws.length
      ? ws.map((w) => { const el = workerNode(w, big); const k = workerKind(w) || 'idle'; links.push({ from: node, to: el, cls: `down k-${k}`, z: 1 + ['idle', 'done', 'stale', 'work', 'wait'].indexOf(k) }); return el; })
      : [h('div', { class: 'lb-node lb-server empty', role: 'listitem', title: 'この CoS には作業セッションがありません' }, h('span', { class: 'sv-name', text: '作業セッションなし' }))];
    if (!ws.length) links.push({ from: node, to: servers[0], cls: 'down empty', z: 0 });
    return h('div', { class: 'lb-branch' }, node, h('div', { class: 'lb-servers', role: 'list', 'aria-label': `${c.name} の作業セッション` }, servers));
  });
  const wires = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  wires.setAttribute('class', 'lb-wires');
  wires.setAttribute('aria-hidden', 'true');
  const map = h('div', { class: `lb${big ? ' big' : ''}`, role: 'group', 'aria-label': 'CoS の構成図（あなた → CoS → 作業セッション）' },
    wires, h('div', { class: 'lb-labels' }), you, h('div', { class: 'lb-tier' }, branches));
  map.lbLinks = links;
  lbMap = map;
  return [map, h('div', { class: `lb-more${big ? ' big' : ''}` }, mores)];
}

// 線を引き直す。向き（--lb-dir: h／v）は CSS の @container で決まり、ここはそれを読むだけ。
// 横: 元の右端 → 間の縦の幹 → 先の左端（同じ元からの線は幹を共有する＝バス）。縦: 元の左寄りの幹を下ろし、先の左端へ曲げる（木の形）。
function wirePath(a, b, vert, trunk) {
  const f = (v) => Math.round(v * 10) / 10;
  if (vert) {
    const x = a.l + trunk, y1 = a.b, y2 = b.cy, x2 = b.l;
    const r = Math.max(0, Math.min(8, (y2 - y1) / 2, (x2 - x) / 2));
    return { d: `M${f(x)} ${f(y1)}V${f(y2 - r)}Q${f(x)} ${f(y2)} ${f(x + r)} ${f(y2)}H${f(x2)}`, lx: (x + x2) / 2, ly: y2 };
  }
  const x1 = a.r, y1 = a.cy, x2 = b.l, y2 = b.cy, mx = (x1 + x2) / 2;
  const dy = y2 - y1, s = Math.sign(dy);
  const r = Math.max(0, Math.min(8, Math.abs(dy) / 2, (x2 - x1) / 4));
  const d = Math.abs(dy) < 1 ? `M${f(x1)} ${f(y1)}H${f(x2)}`
    : `M${f(x1)} ${f(y1)}H${f(mx - r)}Q${f(mx)} ${f(y1)} ${f(mx)} ${f(y1 + s * r)}V${f(y2 - s * r)}Q${f(mx)} ${f(y2)} ${f(mx + r)} ${f(y2)}H${f(x2)}`;
  return { d, lx: (mx + x2) / 2, ly: y2 };
}
function drawWires(map = lbMap) {
  if (!map || !map.isConnected) return;
  const box = map.getBoundingClientRect();
  if (!box.width) return; // 隠れている（欄が閉じている）
  const cs = getComputedStyle(map);
  const vert = cs.getPropertyValue('--lb-dir').trim() === 'v';
  map.dataset.dir = vert ? 'v' : 'h';
  const trunk = parseFloat(cs.getPropertyValue('--lb-trunk')) || 16;
  const at = (el) => { const r = el.getBoundingClientRect(); return { l: r.left - box.left, r: r.right - box.left, b: r.bottom - box.top, cy: (r.top + r.bottom) / 2 - box.top }; };
  const svg = map.querySelector('.lb-wires');
  svg.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
  svg.setAttribute('width', String(box.width));
  svg.setAttribute('height', String(box.height));
  const paths = [];
  const tags = [];
  for (const L of [...map.lbLinks].sort((p, q) => p.z - q.z)) { // 目立たせたい線（質問・作業中）を上に重ねる
    const p = wirePath(at(L.from), at(L.to), vert, trunk);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('class', `wire ${L.cls}`);
    path.setAttribute('d', p.d);
    paths.push(path);
    if (L.label) tags.push(h('span', { class: 'lb-label', 'data-level': L.label.level, title: L.label.title, style: `left:${p.lx.toFixed(1)}px;top:${p.ly.toFixed(1)}px`, text: L.label.text }));
  }
  svg.replaceChildren(...paths);
  map.querySelector('.lb-labels').replaceChildren(...tags);
}

// 欄に図を置く。中身が変わらないなら作り直さない（線の動きが毎回頭から始まって跳ねないように）
const lbResize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => drawWires()) : null;
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => drawWires());
function paintChiefMap(slot, chiefs, waitOf) {
  const s = playerStats(state.items, state.todos);
  const sig = JSON.stringify([state.filter, chiefs, chiefs.map((c) => waitOf(c.name)), s.today, s.streak, s.week, Math.floor(Date.now() / 60000)]);
  if (slot.lbSig !== sig) {
    slot.lbSig = sig;
    slot.replaceChildren(...chiefMap(chiefs, waitOf));
  }
  if (lbResize && !slot.lbObserved) { lbResize.observe(slot); slot.lbObserved = true; }
  drawWires();
}

// ───── ユーザー側: 今日のクリア数と連続日数 ─────
// クリア＝答えた項目（要返事・確認依頼・やること。answer.at）と、済にした TODO の行（doneOn）。どちらも、すでにある時刻から数える。
function dayOf(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function addDays(day, n) {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + n);
  return dayOf(d.toISOString());
}
function clearsByDay(items, todos) {
  const by = new Map();
  const bump = (day, k) => { if (!day) return; const v = by.get(day) || { answered: 0, todo: 0 }; v[k]++; by.set(day, v); };
  for (const x of items) if (x.status === 'answered' && x.answer && x.answer.at) bump(dayOf(x.answer.at), 'answered');
  for (const b of todos) for (const f of b.files) for (const t of f.todos) if (t.done && t.doneOn) bump(t.doneOn, 'todo');
  return by;
}
function playerStats(items, todos, today = dayOf(new Date().toISOString())) {
  const by = clearsByDay(items, todos);
  const n = (d) => { const v = by.get(d); return v ? v.answered + v.todo : 0; };
  let streak = 0;
  for (let d = n(today) ? today : addDays(today, -1); n(d); d = addDays(d, -1)) streak++;
  const week = Array.from({ length: 7 }, (_, i) => { const d = addDays(today, i - 6); return { day: d, n: n(d) }; });
  const t = by.get(today) || { answered: 0, todo: 0 };
  return { today: n(today), answered: t.answered, todo: t.todo, streak, week, best: Math.max(1, ...week.map((x) => x.n)) };
}
let lastClears = null;
// 図の根元の「あなた」。あなたの番（返事待ち）の合計・今日のクリア・連続日数・この7日
function youNode(total) {
  const s = playerStats(state.items, state.todos);
  const clear = h('span', { class: 'clear', title: `今日片付けた: 答えた項目 ${s.answered}・済にした TODO ${s.todo}` },
    h('i', { class: 'star', 'aria-hidden': 'true' }), '今日のクリア ', h('b', { text: String(s.today) }));
  if (lastClears !== null && s.today > lastClears) { clear.classList.add('bump'); setTimeout(() => clear.classList.remove('bump'), 900); }
  lastClears = s.today;
  return h('div', { class: 'lb-node lb-you player', role: 'group', 'aria-label': 'あなた' },
    h('span', { class: 'pl-name', text: 'あなた' }),
    h('span', { class: `you-turn${total ? '' : ' zero'}`, title: `あなたの番（要返事・確認依頼・やること・作業セッションの質問）の合計 ${total} 件` }, 'あなたの番 ', h('b', { text: String(total) })),
    clear,
    h('span', { class: `streak${s.streak ? '' : ' zero'}`, title: s.streak ? `片付けた日が ${s.streak} 日続いています${s.today ? '' : '（今日はまだ）'}` : '今日なにか片付けると 1 日目' },
      h('i', { class: 'flame', 'aria-hidden': 'true' }), '連続 ', h('b', { text: String(s.streak) }), ' 日'),
    h('span', { class: 'week', title: `この7日: ${s.week.map((x) => `${Number(x.day.slice(5, 7))}/${Number(x.day.slice(8))} ${x.n}`).join('・')}`, role: 'img', 'aria-label': `この7日の片付け ${s.week.map((x) => x.n).join('・')}` },
      s.week.map((x, i) => h('i', { class: x.n ? (i === 6 ? 'today' : '') : 'none', style: `--h:${x.n ? Math.max(18, Math.round((x.n / s.best) * 100)) : 8}%` }))));
}


// ───── 送った指示の段階: 送った → CoS が読んだ → 作業中 → 返事あり ─────
// 作業中＝この指示から立てた作業セッション（台帳の replyTo）が、まだ「完了」になっていない。返事あり＝この指示に --reply-to でつながる項目がある。
// 返事が「あなたの番」（要返事・確認依頼・やること）なら最後の段を目立たせ、全部片付いたら済の色にする。
const STEP_JA = ['送った（CoS は未読）', 'CoS が読んだ', '作業中', '返事あり'];
function msgStage(item) {
  const replies = repliesOf(item.id).filter((r) => r.status !== 'withdrawn');
  const workers = state.chiefs.flatMap((c) => c.workers || []).filter((w) => w.replyTo === item.id);
  const working = workers.some((w) => w.report !== '完了');
  const stage = item.status === 'withdrawn' ? -1 : working ? 2 : replies.length ? 3 : item.status === 'open' ? 0 : 1;
  const t = activeThread(item.id);
  const turn = t && ['ask', 'review', 'todo'].includes(t.column) ? 'you' : stage === 3 && !t ? 'done' : '';
  return { stage, turn, workers, replies };
}
function stepsLabel(s) {
  if (s.stage < 0) return '取り下げ';
  if (s.turn === 'you') return '返事あり・あなたの番';
  if (s.turn === 'done') return '返事あり・済';
  return STEP_JA[s.stage] + (s.stage === 2 && s.workers.length ? `（${s.workers.map((w) => w.label || w.id).join('・')}）` : '');
}
function paintSteps(el, item) {
  const s = msgStage(item);
  const bar = el.querySelector('.steps');
  if (!bar) return;
  bar.dataset.stage = String(s.stage);
  bar.dataset.turn = s.turn;
  bar.title = `${STEP_JA.join(' → ')}\nいま: ${stepsLabel(s)}`;
  bar.setAttribute('aria-label', `指示の段階: ${stepsLabel(s)}`);
  const st = el.querySelector('.state');
  if (st) st.textContent = stepsLabel(s);
}
const stepsBar = () => h('span', { class: 'steps', role: 'img' }, h('i'), h('i'), h('i'), h('i'));
