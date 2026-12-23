// CoS の状況と送った指示を、ロードバランサーの構成図のような模式図で見せる。あなた → CoS → 指示（派生の木）。
// 作業セッションは、それを立てた指示（台帳の replyTo。続きの指示から立てたならスレッドの頭）の行の右に、灯つきの札で付く。指示から立てていない作業セッションは、木の下の「指示なし」に並ぶ。
// 派生した指示（thread.js の deriveForest）は親の下に字下げして線でつなぐ。木の並びは あなたの番 → 未読（CoS がまだ読んでいない）→ CoS の番。根も子も完了・静かで、作業セッションも付いていない木は「完了・静か N」に畳む。
// 指示の段のいちばん上が「新しい指示」の入力欄（app.js の compose。1つだけ作って、宛先の CoS の木の頭へ動かす）。
// 行を押すと吹き出し（wpop.js）に本文の全文・作業セッション・未読の読むだけ・時系列・「返事する」「派生させる」。札を押すと作業セッションの吹き出し。
// あなたの番の指示だけは、答える欄（手が要る項目のカードと未読の読むだけ）を行のすぐ下に開いたまま出す（押す手間を増やさない）。
// ノードは HTML、線はその上に重ねた SVG で、ノードの置かれた位置から引き直す（drawWires）。図の向きは style.css の @container lbmap が決める
// （広い幅は左から右・中くらいは「あなた」を上に置いて CoS から右へ・狭い幅は上から下）。
// 図は描き直しのたびに作り直さない。行（li）は指示の id ごとに覚えて使い回し、中身が変わった行だけ差し替える（入力中の文字・フォーカス・開いた吹き出しを失わない）。
// 線の状態: あなたの番の指示へ＝橙、作業中の札がある指示へ＝流れる破線、CoS が未読の指示へ＝点線、完了・静か＝薄い線。あなた → CoS の線は見張りの有無と、あなたの番の件数。
// 未読の読むだけ（返事の要らない知らせ）が残る指示の行は、2行目の頭に吹き出しと同じ青丸（2件以上なら数も）を出す。読むと消える。「あなたの番」の数には入れない。
// 凡例（札の色・未読の青丸）は図の下に1か所だけ。色・大きさ・動きは style.css の「ステータス画面」「構成図」の変数とクラスで差し替える。
// app.js の関数（h・ago・when・chiefTag・workerKind・workerTitle・workerStateText・staleDays・setFilter・state・repliesOf・stateOf・msgTurn・reconcile・row・CARD_OF・touch・cardSig・rowSig・compose・aboutMark・derivedKids・load・save）を使う。
'use strict';

const MSG_TURN_JA = { you: 'あなたの番', '': '未読', cos: 'CoS の番', work: '作業中', told: '続きあり', done: '完了', quiet: '動きなし', withdrawn: '取り下げ' };
const KIND_STATUS_JA = { work: '作業中', turn: 'ターン終了（報告書は進行中）', stall: '止まった疑い（報告書は進行中）', wait: '質問・承認待ち', done: '完了（CoS の取り込み待ち）', stale: '完了のまま放置（取り込み待ち）', idle: '待機（ターン終了）' };
const KIND_SHORT = { work: '作業中', turn: 'ターン終了', stall: '止まった疑い', wait: '質問', done: '完了', stale: '放置', idle: '待機' };
const W_KINDS = ['work', 'turn', 'stall', 'wait', 'done', 'stale', 'idle'];
const MSG_FOLD_KEY = 'cos-inbox-msg-fold'; // 「完了・静か」の畳みの開閉
const MSG_FOLD_MAX = 30; // 畳みの中に出す木の数（新しいものから）

// 作業セッションの札（灯・ID・目立たせたい状態の一言）。押すと（Enter・Space でも）その作業セッションの吹き出し（wpop.js）。
// big: 吹き出しの中に出す札（状態の一言をいつも出す。押すと図の上の同じ札を起点に開き直す）
function workerChip(c, w, big = false) {
  const k = workerKind(w) || 'idle';
  const name = String(w.label || w.id);
  const days = staleDays(w);
  const pending = w.reportPending != null;
  const word = pending ? '報告待ち' : k === 'stale' ? `放置${days ? ` ${days}日` : ''}` : ['wait', 'turn', 'stall'].includes(k) || big ? KIND_SHORT[k] : '';
  const key = `w:${wpopKey(c, w)}`;
  const btn = h('button', {
    class: `wchip k-${k}${pending ? ' pending' : ''}${big ? ' big' : ''}`, type: 'button', 'data-pkey': big ? null : key,
    'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-controls': 'wpop', title: `${KIND_STATUS_JA[k]}\n${workerTitle(w)}`,
    'aria-label': `作業セッション ${name}: ${KIND_STATUS_JA[k]}・${workerStateText(w)}${w.title ? `・${w.title}` : ''}。押すと確認・返事`,
    onclick: (e) => { e.stopPropagation(); if (big) wpop.openKey(key); else wpop.toggle(btn, key); },
  }, h('i', { class: 'led', 'aria-hidden': 'true' }), h('b', { class: 'wc-name', text: name }), word ? h('span', { class: 'wc-state', text: word }) : null);
  return btn;
}
// 凡例（図の下に1か所）: 札の色（札があるとき）・未読の読むだけの青丸（青丸の出た行があるとき）
const lbLegend = (workers, unread) => h('p', { class: 'legend lb-legend', 'aria-label': '構成図の凡例' },
  workers ? W_KINDS.map((k) => h('span', { class: `lg-i k-${k}` }, h('i', { class: 'led', 'aria-hidden': 'true' }), KIND_STATUS_JA[k])) : null,
  unread ? h('span', { class: 'lg-i lg-unread' }, h('i', { class: 'udot', 'aria-hidden': 'true' }), '未読の読むだけ') : null);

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

// 別の Mac につながらないときの文（最後に見えた時刻と理由）
function remoteDownText(r) {
  return `${r.name} につながりません（${r.seenAt ? `最後に見えたのは${ago(r.seenAt)}` : 'まだ一度も見えていません'}${r.error ? `・${r.error}` : ''}）。答え・指示は送れません`;
}

// CoS 1人＝ロードバランサー。見張り（脈）・名前（押すと絞り込み）・未読の指示・返事待ち・稼働数・振り返り。
// c.missing: 記録が無い CoS（受け箱に指示だけが残っている）。指示は送れないので、名前と返事待ちだけ
function chiefNode(c, wait) {
  const picked = state.filter === c.name;
  const ws = c.workers || [];
  const down = Boolean(c.remote && c.remote.down); // 別の Mac の CoS で、その Mac につながらない
  const alive = !down && Boolean(c.watch && c.watch.alive);
  const n = (k) => ws.filter((w) => (workerKind(w) || 'idle') === k).length;
  const mix = ws.length ? `作業セッション ${ws.length} 本: ${W_KINDS.filter(n).map((k) => `${KIND_STATUS_JA[k]} ${n(k)}`).join('・')}` : '作業セッションはありません';
  const watchText = c.missing ? 'この CoS の記録がありません。指示は送れません'
    : down ? remoteDownText(c.remote)
      : alive ? `見張り中${c.watch.since ? `（${ago(c.watch.since)}から）` : ''}。指示はすぐ届きます` : `見張りなし${c.watch && c.watch.lastAt ? `（最後は${ago(c.watch.lastAt)}）` : ''}。指示は、この CoS が次に cos watch を張ったときに届きます`;
  return h('div', { class: `lb-node lb-chief${picked ? ' picked' : ''}${down ? ' remote-down' : ''}`, 'data-watch': down ? 'down' : alive ? 'on' : 'off', title: [`CoS ${c.name}${c.remote ? `（${c.remote.name} の Mac）` : ''}`, watchText, mix, `あなたの返事待ち ${wait} 件`].join('\n') },
    h('div', { class: 'ch-head' },
      h('span', { class: `vital ${down ? 'down' : alive ? 'on' : 'off'}`, title: watchText }, h('i', { class: 'heart', 'aria-hidden': 'true' }), h('span', { class: 'vital-t', text: c.missing ? '記録なし' : down ? 'つながらない' : alive ? '見張り中' : '眠っている' })),
      h('button', { class: 'ch-name', type: 'button', title: picked ? '絞り込みを外す' : 'この CoS に絞り込む', onclick: () => setFilter(picked ? '' : c.name) }, chiefTag(c.name)),
      c.remote ? h('span', { class: 'remote-mac', title: `${c.remote.name} の Mac の受け箱から取り込んでいる CoS。答え・指示はその Mac へ送る`, text: c.remote.name }) : null,
      c.unread ? h('span', { class: 'mail', title: `未読の指示 ${c.unread} 件（CoS がまだ読んでいない）`, 'aria-label': `未読の指示 ${c.unread} 件` }, h('i', { 'aria-hidden': 'true' }), String(c.unread)) : null),
    down ? h('p', { class: 'ch-error', text: remoteDownText(c.remote) }) : c.error ? h('p', { class: 'ch-error', text: `状況を読めません: ${c.error}` }) : null,
    c.missing ? null : h('div', { class: 'lb-stats' },
      h('span', { class: 'stat wait-stat', title: `あなたの返事待ち ${wait} 件（要返事・確認依頼・やること・作業セッションの質問）` },
        h('span', { class: 'stat-l', text: '返事待ち' }), pips(wait), h('b', { class: 'stat-v', text: String(wait) })),
      h('span', { class: 'stat', title: mix }, h('span', { class: 'stat-l', text: '稼働' }), h('span', { class: 'stat-v', text: ws.length ? `${n('work')} / ${ws.length}` : 'なし' })),
      retroBar(c.retro)));
}

// ───── 指示の木 ─────
// 作業セッションの「家」: それを立てた指示（台帳の replyTo）。続きの指示から立てたならスレッドの頭。この CoS の指示でなければ null（指示なし）
function workerHome(w, chiefName) {
  let x = w.replyTo ? state.items.find((y) => y.id === w.replyTo) : null;
  if (x && x.kind === 'message' && x.replyTo) x = state.items.find((y) => y.id === x.replyTo);
  return x && x.kind === 'message' && !x.replyTo && x.chief.name === chiefName ? x.id : null;
}
// 描き直しのたびに（app.js の render）: 指示の id → そこから立てた作業セッション [{ c, w }]、CoS の名前 → 指示なしの作業セッション
function workerHomes(chiefs) {
  const homes = new Map();
  const loose = new Map();
  const push = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
  for (const c of chiefs) for (const w of c.workers || []) {
    const id = workerHome(w, c.name);
    if (id) push(homes, id, { c, w }); else push(loose, c.name, w);
  }
  return { homes, loose };
}
const homesOf = (id) => (state.homes ? state.homes.homes.get(id) || [] : []);
// 行の番（目立ち方・札の文字）: you・''（CoS が未読）・cos・work・told・done・quiet・withdrawn。
// threadState の cos は「まだ締まっていない」全部なので、札では分ける: 作業セッションが動いている＝work、CoS が知らせたあとで締めていない＝told（順番待ち・公開待ちなど）。
// cos が残るのは、CoS がまだ返事をしていないもの（答え・続きの指示・新しい指示のあと）だけ
function nodeTurn(m) {
  if (m.status === 'withdrawn') return 'withdrawn';
  const turn = msgTurn(m);
  if (turn !== 'cos') return turn;
  if (homesOf(m.id).some(({ w }) => workerKind(w) === 'work')) return 'work';
  return stateOf(m).why === 'tell' ? 'told' : 'cos';
}
// 未読の読むだけ（まだ読んでいないもの。既読になって薄くなっている途中のものは数えない）
const unreadOf = (m) => { const t = state.threads.get(m.id); return t ? t.unread.filter((x) => x.status === 'open') : []; };
// 完了・静かな指示（畳んでよい）。あなたの番・CoS が未読・作業中・未読の読むだけが残るものは畳まない（畳むと残っていると分からない）。
// 読むだけは、既読になって薄くなって消えるまで畳まない（吹き出しの中で開いて既読にした行が、図から行ごと消えて吹き出しが閉じないように）。
// 吹き出しを開いている指示も畳まない（読んでいる最中に起点が図から消えて閉じないように。閉じた後の描き直しで畳む）。
// 完了は、締めの報告が薄くなって消えるまで畳まない。それ以外は、最後の出来事が 24 時間より前なら畳む
function msgSettled(m) {
  const t = state.threads.get(m.id);
  if (t && t.focus.length) return false;
  if (t && t.unread.length) return false; // 未読と、既読になって薄くなっている途中（kept）
  if (wpop.isOpen(`m:${m.id}`)) return false;
  if (m.status === 'open' || msgStage(m).stage === 2) return false;
  if (m.status === 'withdrawn') return true;
  const s = stateOf(m);
  if (Date.now() - Date.parse(s.at || m.createdAt) > QUIET_MS) return true;
  return s.turn === 'done' && !(t && t.unread.length);
}
const treeOf = (m) => [m, ...derivedKids(m.id).flatMap(treeOf)];
// CoS 1人の木: 開いている木（並べ替え済み）・畳む木（新しい順）
function chiefForest(c) {
  const F = state.derive;
  const roots = F ? F.roots.filter((m) => m.chief.name === c.name) : [];
  const open = [];
  const closed = [];
  for (const r of roots) {
    const nodes = treeOf(r);
    const last = Math.max(...nodes.map((m) => Date.parse(stateOf(m).at || m.createdAt) || 0), ...nodes.map((m) => Date.parse(m.createdAt) || 0));
    const yours = nodes.map((m) => state.threads.get(m.id)).filter((t) => t && t.focus.length);
    const e = { r, last, rank: yours.length ? 0 : nodes.some((m) => m.status === 'open') ? 1 : 2, wait: yours.map((t) => String(t.at)).sort()[0] || '' };
    if (nodes.every((m) => msgSettled(m) && !homesOf(m.id).length)) closed.push(e); else open.push(e);
  }
  // あなたの番（待たせている古い順）→ 未読 → CoS の番（新しく動いた順）
  open.sort((a, b) => a.rank - b.rank || (a.rank === 0 ? a.wait.localeCompare(b.wait) : b.last - a.last));
  closed.sort((a, b) => b.last - a.last);
  return { open: open.map((e) => e.r), closed: closed.map((e) => e.r) };
}

// 指示の行（.mn）。押すと吹き出し。頭に番の札、本文の1行目（全文はホバーと吹き出し）、作業セッションの札、段階のバーと経過。
// あなたの番でない行は、未読の読むだけがあれば2行目にその題（押すと吹き出しで読める）
function msgNode(m) {
  const turn = nodeTurn(m);
  const t = state.threads.get(m.id);
  const you = Boolean(t && t.focus.length);
  const fresh = unreadOf(m);
  const next = !you && t && t.unread.length ? fresh[0] || t.unread[0] : null;
  const text = String(m.body || m.title || '').split('\n').find((s) => s.trim()) || m.title;
  const full = String(m.body || m.title || '');
  const el = h('div', { class: 'mn', 'data-turn': turn, 'data-pkey': `m:${m.id}`, onclick: (e) => { if (e.target.closest('.wchip, a')) return; wpop.toggle(el, `m:${m.id}`); } },
    h('button', { class: 'mn-main', type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-controls': 'wpop', title: full.length > 400 ? `${full.slice(0, 400)}…` : full },
      h('span', { class: 'mn-turn', text: MSG_TURN_JA[turn] ?? turn }),
      h('span', { class: 't' },
        m.todoLine ? h('span', { class: 'todo-mark', title: `TODO の行（${m.todoLine.id}）について話した指示`, text: `☑ ${m.todoLine.title}` }) : null,
        cliMark(m),
        aboutMark(m),
        m.images && m.images.length ? h('span', { class: 'img-n', title: `画像 ${m.images.length} 枚`, text: `▣${m.images.length}` }) : null,
        h('span', { class: 'pv', text }))),
    homesOf(m.id).length ? h('span', { class: 'mn-ws' }, homesOf(m.id).map(({ c, w }) => workerChip(c, w))) : null,
    h('span', { class: 'mn-meta' }, stepsBar(), h('span', { class: 'age' })),
    next ? h('span', { class: `mn-next${fresh.length ? ' unread' : ''}`, title: fresh.length ? `未読の読むだけ ${fresh.length} 件（押すと吹き出しで読める）` : null },
      fresh.length ? h('i', { class: 'udot', 'aria-label': `未読 ${fresh.length} 件` }) : null,
      fresh.length > 1 ? h('b', { class: 'un-n', 'aria-hidden': 'true', text: String(fresh.length) }) : null,
      h('span', { class: 'k', text: KIND_JA.tell }), h('span', { class: 'nt', text: next.title })) : null);
  return el;
}
const msgNodeSig = (m) => {
  const t = state.threads.get(m.id);
  const you = Boolean(t && t.focus.length);
  return JSON.stringify([m.id, m.body, m.title, m.source || null, nodeTurn(m), (m.images || []).length, m.todoLine || null, m.inReplyTo || null, m.inReplyTo ? state.items.find((y) => y.id === m.inReplyTo)?.title ?? null : null, you,
    !you && t && t.unread.length ? [t.unread.map((x) => [x.id, x.title, x.status])] : null,
    homesOf(m.id).map(({ c, w }) => [wpopKey(c, w), w.label, w.title, workerKind(w), w.reportPending != null, staleDays(w), workerStateText(w)])]);
};
// 描き直さずに変えるところ: 経過・段階のバー
function touchNode(el, m) {
  el.querySelector('.age').textContent = ago(m.createdAt);
  paintSteps(el, m);
}

// 子の並びを els にそろえる。並びが変わっていない要素は動かさない（入力中の文字とフォーカスを保つ）
function placeKids(box, els) {
  const keep = new Set(els);
  for (const el of [...box.children]) if (!keep.has(el)) el.remove();
  els.forEach((el, i) => { if (box.children[i] !== el) box.insertBefore(el, box.children[i] || null); });
}

// 図の部品の覚え（描き直しで使い回す）
const lb = { map: null, you: null, youSig: '', tier: null, branches: new Map(), lis: new Map(), legend: null, legendSig: '', used: new Set() };

// あなたの番の答える欄のカードは、開いて出す（押す手間を増やさない）。この画面で閉じたものは、閉じたまま覚える（描き直しで開き直さない）
const shutCards = new Set();
function openCard(card, id) {
  const d = card.querySelector('details.cfold');
  if (!d) return card;
  if (!shutCards.has(id)) d.open = true;
  d.addEventListener('toggle', () => { if (d.open) shutCards.delete(id); else shutCards.add(id); });
  return card;
}
// 指示1つの行（li）: 行（.mn）・あなたの番の答える欄（.mt-below。id は mb-<id>）・派生した指示（ul.mt-kids）
function msgLi(m) {
  lb.used.add(m.id);
  let li = lb.lis.get(m.id);
  if (!li) {
    li = h('li', { class: 'mt-li', 'data-mid': m.id });
    li.below = h('div', { class: 'mt-below', id: `mb-${m.id}` });
    li.kids = h('ul', { class: 'mt-kids' });
    lb.lis.set(m.id, li);
  }
  const sig = msgNodeSig(m);
  if (li.sig !== sig) {
    const n = msgNode(m);
    const had = li.node && li.node.contains(document.activeElement) ? document.activeElement : null;
    if (li.node) li.node.replaceWith(n);
    li.node = n;
    li.sig = sig;
    if (had) (had.classList.contains('wchip') ? n.querySelector(`.wchip[data-pkey="${CSS.escape(had.dataset.pkey || '')}"]`) || n.querySelector('.mn-main') : n.querySelector('.mn-main')).focus({ preventScroll: true });
  }
  touchNode(li.node, m);
  const t = state.threads.get(m.id);
  const entries = t && t.focus.length ? [...t.unread.map((x) => ({ id: x.id, item: x, row: true })), ...t.focus.map((x) => ({ id: x.id, item: x }))] : [];
  reconcile(li.below, entries,
    (e) => (e.row ? row(e.item, true) : openCard(CARD_OF[e.item.kind](e.item), e.item.id)),
    (e) => (e.row ? rowSig : cardSig)(e.item),
    (el, e) => touch(el, e.item));
  li.below.hidden = !entries.length;
  placeKids(li.kids, derivedKids(m.id).map(msgLi));
  li.kids.hidden = !li.kids.childElementCount;
  placeKids(li, [li.node, li.below, li.kids]);
  return li;
}

// CoS 1人の枝: CoS のノードと、右の指示の段（新しい指示・開いている木・完了・静か・指示なし）
function branchOf(c) {
  let b = lb.branches.get(c.name);
  if (!b) {
    const fold = h('details', { class: 'mt-fold', open: load(MSG_FOLD_KEY) === '1' });
    fold.sum = h('summary', {});
    fold.ul = h('ul', { class: 'mt-roots' });
    fold.append(fold.sum, fold.ul);
    fold.addEventListener('toggle', () => {
      save(MSG_FOLD_KEY, fold.open ? '1' : '0');
      for (const x of lb.branches.values()) if (x.fold !== fold && x.fold.open !== fold.open) x.fold.open = fold.open; // どの CoS の畳みも同じに
      // 中の木は render（paintChiefMap）が組み立てる・外す。開いたらすぐ出し、閉じたら線の組からも外す（次の取り直しを待たない）。
      // どの CoS の畳みも一緒に toggle が来るので、1回にまとめる
      if (!lb.foldPending) { lb.foldPending = true; requestAnimationFrame(() => { lb.foldPending = false; if (typeof render === 'function') render(); else drawWires(); }); }
    });
    b = {
      head: h('div', { class: 'mt-head' }),
      open: h('ul', { class: 'mt-roots' }),
      fold,
      loose: h('div', { class: 'mt-loose' }),
      chiefSig: '', chief: null,
    };
    b.tree = h('div', { class: 'mt', role: 'group', 'aria-label': `${c.name} への指示` }, b.head, b.open, b.fold, b.loose);
    b.el = h('div', { class: 'lb-branch' }, b.tree);
    lb.branches.set(c.name, b);
  }
  return b;
}

// あなた → CoS → 指示の線を引く組（from → to）。drawWires が位置を測って引く。dir: up（あなた → CoS）・down（CoS → 指示の段）・tree（親 → 子）
function msgWire(m) {
  const turn = nodeTurn(m);
  if (turn === 'you') return 'm-you';
  if (homesOf(m.id).some(({ w }) => workerKind(w) === 'work')) return 'k-work';
  if (turn === '') return 'm-sent';
  return ['done', 'quiet', 'withdrawn'].includes(turn) ? 'm-dim' : 'm-cos';
}

// 図全体を描く（作り直さずに、変わったところだけ差し替える）
function paintChiefMap(slot, chiefs, waitOf) {
  lb.used = new Set();
  if (!lb.map) {
    const wires = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    wires.setAttribute('class', 'lb-wires');
    wires.setAttribute('aria-hidden', 'true');
    lb.tier = h('div', { class: 'lb-tier' });
    lb.map = h('div', { class: 'lb', role: 'group', 'aria-label': 'CoS の構成図（あなた → CoS → 指示）' }, wires, h('div', { class: 'lb-labels' }));
  }
  const map = lb.map;
  const links = [];
  const waits = chiefs.map((c) => waitOf(c.name));
  // あなた
  const s = playerStats(state.items, state.todos);
  const total = waits.reduce((a, b) => a + b, 0);
  const youSig = JSON.stringify([total, s.today, s.answered, s.todo, s.brief, s.streak, s.week]);
  lb.youTotal = total;
  if (lb.youSig !== youSig) { const y = youNode(total); if (lb.you) lb.you.replaceWith(y); lb.you = y; lb.youSig = youSig; }
  const minute = Math.floor(Date.now() / 60000);
  const target = compose.target();
  const box = lb.box || (lb.box = $('compose-box')); // 入力欄（動かしている途中で文書の外に出ることがあるので、要素を覚えておく）
  const branches = chiefs.map((c, i) => {
    const b = branchOf(c);
    const wait = waits[i];
    const alive = !c.missing && !(c.remote && c.remote.down) && Boolean(c.watch && c.watch.alive);
    const cs = JSON.stringify([c, wait, state.filter, minute]);
    if (b.chiefSig !== cs) { const n = chiefNode(c, wait); if (b.chief) b.chief.replaceWith(n); else b.el.prepend(n); b.chief = n; b.chiefSig = cs; }
    links.push({ from: lb.you, to: b.chief, dir: 'up', cls: `up ${alive ? 'up-on' : 'up-off'}`, z: 0,
      label: { text: String(wait), level: wait === 0 ? 'zero' : wait <= 3 ? 'low' : 'high', title: `${c.name}: あなたの番（返事待ち） ${wait} 件${alive ? '' : '・この CoS は見張りなし'}` } });
    // 新しい指示: 宛先がこの CoS なら入力欄、ほかの CoS なら押すと宛先をこちらに移す行
    const isTarget = !c.missing && target && target.name === c.name;
    if (isTarget) { if (b.head.firstChild !== box) b.head.replaceChildren(box); }
    else if (!c.missing) {
      if (!b.newBtn) b.newBtn = h('button', { class: 'mt-new', type: 'button', onclick: () => compose.setTo(c.dir, true) });
      b.newBtn.textContent = `${c.name} への新しい指示`;
      if (b.head.firstChild !== b.newBtn) b.head.replaceChildren(b.newBtn);
    } else b.head.replaceChildren();
    if (b.head.firstChild) links.push({ from: b.chief, to: b.head.firstChild, dir: 'down', cls: 'm-new', z: 0 });
    // 木
    const F = chiefForest(c);
    const openLis = F.open.map(msgLi);
    placeKids(b.open, openLis);
    b.open.hidden = !openLis.length;
    for (const li of openLis) links.push({ from: b.chief, to: li.node, dir: 'down', cls: msgWire(msgById(li.dataset.mid)), z: 1 });
    const shut = F.closed.slice(0, MSG_FOLD_MAX);
    // 畳んだ中の木は、開いているときだけ組み立てる（閉じているあいだは数だけ）
    const shutLis = b.fold.open ? shut.map(msgLi) : [];
    if (!b.fold.open) for (const r of shut) for (const m of treeOf(r)) if (lb.lis.has(m.id)) lb.used.add(m.id); // 閉じても覚えは捨てない（開いたときに作り直さない）
    placeKids(b.fold.ul, shutLis);
    b.fold.hidden = !F.closed.length;
    b.fold.sum.textContent = `完了・動きなし ${F.closed.length}${F.closed.length > shut.length ? `（新しい ${shut.length} 件）` : ''}`;
    if (F.closed.length) {
      links.push({ from: b.chief, to: b.fold.sum, dir: 'down', cls: 'm-dim m-fold', z: 0 });
      for (const li of shutLis) links.push({ from: b.fold.sum, to: li.node, dir: 'tree', cls: 'm-dim', z: 0 });
    }
    // 親 → 派生した指示
    const kidLinks = (li) => { for (const k of li.kids.children) { links.push({ from: li.node, to: k.node, dir: 'tree', cls: msgWire(msgById(k.dataset.mid)), z: 1 }); kidLinks(k); } };
    [...openLis, ...shutLis].forEach(kidLinks);
    // 指示なし
    const loose = (state.homes && state.homes.loose.get(c.name)) || [];
    const ls = JSON.stringify([loose.map((w) => [wpopKey(c, w), w.label, w.title, workerKind(w), w.reportPending != null, staleDays(w), workerStateText(w)])]);
    if (b.loose.sig !== ls) { b.loose.sig = ls; b.loose.replaceChildren(...(loose.length ? [h('span', { class: 'mt-loose-l', text: '指示なし' }), ...loose.map((w) => workerChip(c, w))] : [])); }
    b.loose.hidden = !loose.length;
    if (loose.length) links.push({ from: b.chief, to: b.loose, dir: 'down', cls: 'm-dim m-fold', z: 0 });
    return b.el;
  });
  if (!target || !chiefs.some((c) => !c.missing && c.name === target.name)) $('compose-park').append(box); // 宛先の CoS が図に無い（記録された CoS が無い）
  placeKids(lb.tier, branches);
  for (const [name, b] of lb.branches) if (!chiefs.some((c) => c.name === name)) { b.el.remove(); lb.branches.delete(name); }
  for (const [id, li] of lb.lis) if (!lb.used.has(id)) { li.remove(); lb.lis.delete(id); }
  placeKids(map, [map.children[0], map.children[1], lb.you, lb.tier]);
  map.lbLinks = links;
  // 凡例（札も青丸もどこにも無ければ出さない）
  const anyWorker = chiefs.some((c) => (c.workers || []).length);
  const anyUnread = Boolean(map.querySelector('.mn-next.unread'));
  const legendSig = `${anyWorker}/${anyUnread}`;
  if (lb.legendSig !== legendSig) { lb.legend = anyWorker || anyUnread ? lbLegend(anyWorker, anyUnread) : null; lb.legendSig = legendSig; }
  placeKids(slot, [map, lb.legend].filter(Boolean));
  if (lbResize && !slot.lbObserved) { lbResize.observe(slot); slot.lbObserved = true; }
  drawWires();
}

// 線を引き直す。向き（--lb-up・--lb-down: h／v）は CSS の @container で決まり、ここはそれを読むだけ。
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
// 画面に見えている要素か。閉じた details の中身は content-visibility: hidden で隠れるだけなので、getClientRects は箱を返し続ける
// （それで測ると、畳んだ行の位置に線が残る）。checkVisibility はそれも隠れているとみなす。無いブラウザでは閉じた details の中かを見る。
function shown(el) {
  if (!el.isConnected || !el.getClientRects().length) return false;
  if (typeof el.checkVisibility === 'function') return el.checkVisibility();
  for (let d = el.parentElement && el.parentElement.closest('details:not([open])'); d; d = d.parentElement && d.parentElement.closest('details:not([open])'))
    if (![...d.children].some((k) => k.tagName === 'SUMMARY' && k.contains(el))) return false;
  return true;
}
function drawWires(map = lb.map) {
  if (!map || !map.isConnected || !map.lbLinks) return;
  const box = map.getBoundingClientRect();
  if (!box.width) return; // 隠れている（欄が閉じている）
  const cs = getComputedStyle(map);
  const vert = { up: cs.getPropertyValue('--lb-up').trim() === 'v', down: cs.getPropertyValue('--lb-down').trim() === 'v', tree: true };
  map.dataset.dir = vert.down ? 'v' : vert.up ? 'm' : 'h';
  const trunk = { up: parseFloat(cs.getPropertyValue('--lb-trunk')) || 16, down: parseFloat(cs.getPropertyValue('--lb-trunk')) || 16, tree: parseFloat(cs.getPropertyValue('--mt-trunk')) || 14 };
  const at = (el) => { const r = el.getBoundingClientRect(); return { l: r.left - box.left, r: r.right - box.left, b: r.bottom - box.top, cy: (r.top + r.bottom) / 2 - box.top }; };
  const svg = map.querySelector('.lb-wires');
  svg.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
  svg.setAttribute('width', String(box.width));
  svg.setAttribute('height', String(box.height));
  const tags = [];
  const want = [];
  for (const L of [...map.lbLinks].sort((p, q) => p.z - q.z)) { // 目立たせたい線を上に重ねる
    if (!(L.from instanceof Element) || !(L.to instanceof Element) || !shown(L.from) || !shown(L.to)) continue; // 畳んだ中・隠れた行
    const p = wirePath(at(L.from), at(L.to), vert[L.dir], trunk[L.dir]);
    want.push({ cls: `wire ${L.cls}`, d: p.d });
    if (L.label) tags.push(h('span', { class: 'lb-label', 'data-level': L.label.level, title: L.label.title, style: `left:${p.lx.toFixed(1)}px;top:${p.ly.toFixed(1)}px`, text: L.label.text }));
  }
  // 線の要素は使い回す（作り直すと、流れる線の動きが頭から始まって跳ねる）
  while (svg.childElementCount > want.length) svg.lastElementChild.remove();
  want.forEach((w, i) => {
    let path = svg.children[i];
    if (!path) { path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); svg.append(path); }
    if (path.getAttribute('class') !== w.cls) path.setAttribute('class', w.cls);
    if (path.getAttribute('d') !== w.d) path.setAttribute('d', w.d);
  });
  map.querySelector('.lb-labels').replaceChildren(...tags);
}

// 大きさが変わったら（幅・畳みの開閉・カードの開閉）線を引き直す
const lbResize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => drawWires()) : null;
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => drawWires());


// ───── ユーザー側: 今日のクリア数と連続日数 ─────
// クリア＝答えた項目（要返事・確認依頼・やること。answer.at）と、済にした TODO の行（doneOn）と、今朝のまとめで片付けた行（result.at。
// 済・あとで・要らない。TODO の行も済にした行は TODO の側で数えるので、二重に数えない）。どれも、すでにある時刻から数える。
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
  const bump = (day, k) => { if (!day) return; const v = by.get(day) || { answered: 0, todo: 0, brief: 0 }; v[k]++; by.set(day, v); };
  for (const x of items) if (x.status === 'answered' && x.answer && x.answer.at) bump(dayOf(x.answer.at), 'answered');
  for (const x of items) {
    if (x.kind !== 'brief' || x.status === 'withdrawn' || !x.brief) continue;
    for (const s of x.brief.sections || []) for (const l of s.lines || []) if (l.result && l.result.at && !l.result.todoDone) bump(dayOf(l.result.at), 'brief');
  }
  for (const b of todos) for (const f of b.files) for (const t of f.todos) if (t.done && t.doneOn) bump(t.doneOn, 'todo');
  return by;
}
function playerStats(items, todos, today = dayOf(new Date().toISOString())) {
  const by = clearsByDay(items, todos);
  const n = (d) => { const v = by.get(d); return v ? v.answered + v.todo + v.brief : 0; };
  let streak = 0;
  for (let d = n(today) ? today : addDays(today, -1); n(d); d = addDays(d, -1)) streak++;
  const week = Array.from({ length: 7 }, (_, i) => { const d = addDays(today, i - 6); return { day: d, n: n(d) }; });
  const t = by.get(today) || { answered: 0, todo: 0, brief: 0 };
  return { today: n(today), answered: t.answered, todo: t.todo, brief: t.brief, streak, week, best: Math.max(1, ...week.map((x) => x.n)) };
}
let lastClears = null;
// 図の根元の「あなた」。あなたの番（返事待ち）の合計・今日のクリア・連続日数・この7日
// 箱は数を主役に、短い印だけ（あなた・番の数・★クリア・連続）。ラベル付きの内訳と7日の棒は、押すと開く吹き出し（wpop の key 'you'・youDetail）に出す。
// 文字は折り返さない。箱が細くて入らないときは、2段目の後ろ（連続 → クリア）から行ごと落とす（style.css の .pl-nums）
function youNode(total) {
  const s = playerStats(state.items, state.todos);
  const said = `あなた: あなたの番 ${total} 件・今日のクリア ${s.today}・連続 ${s.streak} 日`;
  const clear = h('span', { class: 'clear' }, h('i', { class: 'star', 'aria-hidden': 'true' }), h('b', { text: String(s.today) }));
  if (lastClears !== null && s.today > lastClears) { clear.classList.add('bump'); setTimeout(() => clear.classList.remove('bump'), 900); }
  lastClears = s.today;
  const btn = h('button', { class: 'lb-node lb-you player', type: 'button', 'data-pkey': 'you', 'aria-haspopup': 'dialog', 'aria-expanded': 'false',
    'aria-label': `${said}。押すと内訳`, title: `${said}（押すと内訳）`, onclick: () => wpop.toggle(btn, 'you') },
    h('span', { class: 'pl-top' }, h('span', { class: 'pl-name', text: 'あなた' }), h('b', { class: `you-turn${total ? '' : ' zero'}`, text: String(total) })),
    h('span', { class: 'pl-nums', 'aria-hidden': 'true' }, clear,
      h('span', { class: `streak${s.streak ? '' : ' zero'}` }, h('i', { class: 'flame', 'aria-hidden': 'true' }), h('b', { text: String(s.streak) }))));
  return btn;
}
// 吹き出しの中身（ラベル付きの内訳と、この7日の棒）
function youDetail() {
  const s = playerStats(state.items, state.todos);
  const total = lb.youTotal || 0;
  const row = (icon, label, value, note) => h('div', { class: 'yd-row' }, icon, h('dt', { text: label }), h('dd', {}, h('b', { text: value }), note ? h('span', { class: 'yd-note', text: note }) : null));
  const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;
  return [
    h('dl', { class: 'yd' },
      row(h('i', { class: `yd-dot${total ? '' : ' zero'}`, 'aria-hidden': 'true' }), 'あなたの番', `${total} 件`, '要返事・確認依頼・やること・作業セッションの質問'),
      row(h('i', { class: 'star', 'aria-hidden': 'true' }), '今日のクリア', String(s.today), `答えた項目 ${s.answered}・済にした TODO ${s.todo}・今朝のまとめの行 ${s.brief}`),
      row(h('i', { class: `flame${s.streak ? '' : ' off'}`, 'aria-hidden': 'true' }), '連続', `${s.streak} 日`, s.streak ? (s.today ? '' : '今日はまだ') : '今日なにか片付けると 1 日目')),
    h('figure', { class: 'yd-week' },
      h('figcaption', { text: 'この7日の片付け' }),
      h('ol', { class: 'yd-bars' }, s.week.map((x, i) => h('li', { 'aria-label': `${md(x.day)} ${x.n}` },
        h('span', { class: 'yd-n', text: String(x.n), 'aria-hidden': 'true' }),
        h('i', { class: x.n ? (i === 6 ? 'today' : '') : 'none', style: `--h:${x.n ? Math.max(10, Math.round((x.n / s.best) * 100)) : 4}%`, 'aria-hidden': 'true' }),
        h('span', { class: 'yd-d', text: i === 6 ? '今日' : md(x.day), 'aria-hidden': 'true' }))))),
  ];
}


// ───── 送った指示の段階: 送った → CoS が読んだ → 作業中 → 返事あり ─────
// 作業中＝この指示から立てた作業セッション（台帳の replyTo。続きの指示から立てたものも頭の指示に数える＝図の札と同じ）が、まだ「完了」になっていない。返事あり＝この指示に --reply-to でつながる項目がある。
// 返事が「あなたの番」（要返事・確認依頼・やること）なら最後の段を目立たせ、締めの報告（cos tell --closes）が出たら済の色にする。
const STEP_JA = ['送った（CoS は未読）', 'CoS が読んだ', '作業中', '返事あり'];
function msgStage(item) {
  const replies = repliesOf(item.id).filter((r) => r.status !== 'withdrawn' && r.kind !== 'message'); // ユーザーの続きの指示は返事に数えない
  const workers = homesOf(item.id).map((x) => x.w);
  const working = workers.some((w) => w.report !== '完了');
  const stage = item.status === 'withdrawn' ? -1 : working ? 2 : replies.length ? 3 : item.status === 'open' ? 0 : 1;
  // 番は thread.js の threadState（未対応がある＝あなた・締めの報告がある＝済・古い読むだけで止まっている＝quiet（控えめ）・それ以外＝CoS）
  const st = repliesOf(item.id).some((r) => r.status !== 'withdrawn') ? stateOf(item) : null;
  const now = st ? st.turn : '';
  const followup = Boolean(st && st.why === 'followup');
  const turn = now === 'you' ? 'you' : stage === 3 || followup ? now : '';
  return { stage, turn, workers, replies, followup, told: Boolean(st && st.why === 'tell') };
}
function stepsLabel(s) {
  if (s.stage < 0) return '取り下げ';
  if (s.turn === 'you') return '返事あり・あなたの番';
  if (s.turn === 'done') return '返事あり・完了';
  if (s.followup && s.turn === 'cos') return 'CoS の番・続きの指示';
  if (s.turn === 'cos') return s.told ? '返事あり・続きあり' : '返事あり・CoS の番';
  if (s.turn === 'quiet') return '返事あり';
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
