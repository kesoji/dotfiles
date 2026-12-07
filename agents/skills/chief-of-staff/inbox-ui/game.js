// CoS の状況と、ユーザーの片付けた数を、ゲームのステータス画面のように絵で見せる。
// 文字の詳細は、ホバー（title）と「詳細」の開閉に残す。色・大きさ・動きは style.css の「ステータス画面」の変数とクラスで差し替える。
// app.js の関数（h・ago・when・chiefTag・workerKind・workerTitle・workerLine・setFilter・chiefOpen・save・state・repliesOf・activeThread）を使う。
'use strict';

const KIND_STATUS_JA = { work: '作業中', wait: '質問・承認待ち', done: '完了（CoS の取り込み待ち）', stale: '完了のまま放置（取り込み待ち）', idle: '待機（ターン終了）' };
const KIND_BADGE = { wait: '?', done: '✓', stale: '!' };

// 作業セッション1本＝パーティのメンバー1人。頭文字の丸と、状態のバッジ
function member(w) {
  const k = workerKind(w) || 'idle';
  const name = String(w.label || w.id);
  const days = staleDays(w);
  return h('span', { class: `member k-${k}`, title: `${KIND_STATUS_JA[k]}\n${workerTitle(w)}`, role: 'img', 'aria-label': `${name}: ${KIND_STATUS_JA[k]}` },
    h('span', { class: 'av', text: [...name.replace(/^[^\p{L}\p{N}]+/u, '')].slice(0, 2).join('') || '?' }),
    KIND_BADGE[k] ? h('span', { class: 'mbadge', text: k === 'stale' && days ? `${days}日` : KIND_BADGE[k] }) : null);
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

// CoS 1人のステータス。wait＝この CoS の、ユーザーの返事待ち（要返事・確認依頼・やること・答えていない作業セッションの質問）
function chiefCard(c, wait = 0) {
  const picked = state.filter === c.name;
  const ws = c.workers || [];
  const alive = Boolean(c.watch && c.watch.alive);
  const vital = h('span', {
    class: `vital ${alive ? 'on' : 'off'}`,
    title: alive ? `見張り中${c.watch.since ? `（${ago(c.watch.since)}から）` : ''}。指示はすぐ届きます` : `見張りなし${c.watch && c.watch.lastAt ? `（最後は${ago(c.watch.lastAt)}）` : ''}。指示は、この CoS が次に cos watch を張ったときに届きます`,
  }, h('i', { class: 'heart', 'aria-hidden': 'true' }), h('span', { class: 'vital-t', text: alive ? '見張り中' : '眠っている' }));
  const n = (k) => ws.filter((w) => (workerKind(w) || 'idle') === k).length;
  const partyTitle = ws.length ? `作業セッション ${ws.length} 本: ${['work', 'wait', 'done', 'stale', 'idle'].filter(n).map((k) => `${KIND_STATUS_JA[k]} ${n(k)}`).join('・')}` : '作業セッションはありません';
  const open = chiefOpen();
  const more = h('details', { class: 'ch-more', open: picked || open.has(c.name), ontoggle: (e) => {
    const cur = chiefOpen();
    if (e.target.open) cur.add(c.name); else cur.delete(c.name);
    save('cos-inbox-ch-open', JSON.stringify([...cur]));
  } },
  h('summary', { text: '詳細' }),
  h('p', { class: 'legend' }, ['work', 'wait', 'done', 'stale', 'idle'].map((k) => h('span', { class: `member mini k-${k}` }, h('span', { class: 'av' }), h('span', { class: 'lg-t', text: KIND_STATUS_JA[k] })))),
  h('ul', { class: 'workers' }, ws.length ? ws.map(workerLine) : h('li', { class: 'ws', text: '作業セッションはありません' })),
  h('p', { class: 'ws', text: [alive ? '見張り中' : '見張りなし', `未読の指示 ${c.unread || 0}`, `返事待ち ${wait}`, c.retro ? `振り返り ${when(c.retro.dueAt)}${c.retro.due ? '（期限超過）' : ''}` : null].filter(Boolean).join('・') }));
  return h('article', { class: `chief-card status${picked ? ' picked' : ''}`, 'data-watch': alive ? 'on' : 'off' },
    h('div', { class: 'ch-head' },
      vital,
      h('button', { class: 'ch-name', type: 'button', title: picked ? '絞り込みを外す' : 'この CoS に絞り込んで指示を書く', onclick: () => setFilter(picked ? '' : c.name) }, chiefTag(c.name)),
      c.unread ? h('span', { class: 'mail', title: `未読の指示 ${c.unread} 件（CoS がまだ読んでいない）`, 'aria-label': `未読の指示 ${c.unread} 件` }, h('i', { 'aria-hidden': 'true' }), String(c.unread)) : null),
    c.error ? h('p', { class: 'ch-error', text: `状況を読めません: ${c.error}` }) : null,
    h('div', { class: 'stats' },
      h('span', { class: 'stat party', title: partyTitle },
        h('span', { class: 'stat-l', text: 'パーティ' }),
        ws.length ? h('span', { class: 'members' }, ws.map(member)) : h('span', { class: 'stat-v none', text: 'なし' })),
      h('span', { class: 'stat wait-stat', title: `あなたの返事待ち ${wait} 件（要返事・確認依頼・やること・作業セッションの質問）` },
        h('span', { class: 'stat-l', text: '返事待ち' }), pips(wait), h('b', { class: 'stat-v', text: String(wait) })),
      retroBar(c.retro)),
    more);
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
function playerCard() {
  const s = playerStats(state.items, state.todos);
  const clear = h('span', { class: 'clear', title: `今日片付けた: 答えた項目 ${s.answered}・済にした TODO ${s.todo}` },
    h('i', { class: 'star', 'aria-hidden': 'true' }), '今日のクリア ', h('b', { text: String(s.today) }));
  if (lastClears !== null && s.today > lastClears) { clear.classList.add('bump'); setTimeout(() => clear.classList.remove('bump'), 900); }
  lastClears = s.today;
  return h('article', { class: 'player', 'aria-label': 'あなたの片付け' },
    h('span', { class: 'pl-name', text: 'あなた' }),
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
