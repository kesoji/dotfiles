// スレッドの組み立て（1つの指示＝message と、その指示に replyTo でつながる項目を1つにまとめる）。
// 画面（app.js）と自己テスト（scripts/inbox.mjs の selfTestInbox）が、同じこの関数を使う。DOM には触らない。
//
// buildThreads(items, { kept }) → { threads, inThread, byRoot }
//   threads   [{ id, root, items, focus, prev, column, at }]
//     id・root  元の指示（message）の id と項目
//     items     その指示につながる項目（取り下げたものを除く・古い順）
//     focus     手が要る項目（未対応の要返事・確認依頼・やること）。スレッドの中で大きく出す
//     prev      それ以外（読むだけ・済んだ項目）。小さく畳んで上に並べる
//     column    スレッドを置く列。focus があれば ask → review → todo の先にあるもの、無くて未読の読むだけがあれば tell、どれも無ければ null（済んだ）
//     at        列の中の並びに使う時刻（手が要る項目・未読の読むだけのうち、いちばん古いもの）
//   inThread  列に出ているスレッド（column が null でない）の項目の id。列にそのまま出すと二重になるので、画面はこれを外す
//   byRoot    指示の id → スレッド
// kept は、この画面で開いて既読にした読むだけの id（読んでいる最中にスレッドを消さない）。
'use strict';

function buildThreads(items, opts) {
  const kept = (opts && opts.kept) || new Set();
  const WAIT = ['ask', 'review', 'todo'];
  const byId = new Map(items.map((x) => [x.id, x]));
  const groups = new Map();
  for (const x of items) {
    if (!x.replyTo || x.kind === 'message' || x.status === 'withdrawn') continue;
    const root = byId.get(x.replyTo);
    if (!root || root.kind !== 'message') continue;
    if (!groups.has(root.id)) groups.set(root.id, []);
    groups.get(root.id).push(x);
  }
  const threads = [];
  const inThread = new Set();
  const byRoot = new Map();
  for (const [id, list] of groups) {
    list.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    const focus = list.filter((x) => x.status === 'open' && WAIT.includes(x.kind));
    const fresh = list.filter((x) => x.kind === 'tell' && (x.status === 'open' || kept.has(x.id)));
    const column = WAIT.find((k) => focus.some((x) => x.kind === k)) || (fresh.length ? 'tell' : null);
    const t = { id, root: byId.get(id), items: list, focus, prev: list.filter((x) => !focus.includes(x)), column, at: (focus[0] || fresh[0] || list[0]).createdAt };
    threads.push(t);
    byRoot.set(id, t);
    if (column) for (const x of list) inThread.add(x.id);
  }
  return { threads, inThread, byRoot };
}

// ───── スレッドの「いまどうなったか」 ─────
// 画面（送った指示の行・スレッドの見出し）と cos status（threadsWaitingCos）が同じこの関数を使う。DOM に触らない。

// 指示につながる項目を、取り下げたものも含めて古い順に（時系列で読むため。取り下げは画面で薄く出す）
function threadLog(items, rootId) {
  return items.filter((x) => x.replyTo === rootId && x.kind !== 'message')
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

// 項目にユーザーがどう答えたかの短い文。答えが無いもの（未対応・読むだけ）は ''。
function answerText(x) {
  if (x.status === 'withdrawn') return x.supersededBy ? '取り下げ（置き換え）' : '取り下げ';
  const a = x.answer;
  if (x.status !== 'answered' || !a) return '';
  const t = a.text ? String(a.text) : '';
  if (x.kind === 'review') return `${a.choice === 'approve' ? '✓ 承認' : '✗ 差し戻し'}${t ? `: ${t}` : ''}`;
  if (x.kind === 'todo') return `${a.choice === 'done' ? '✓ やった' : '✗ できない'}${t ? `: ${t}` : ''}`;
  if (x.kind === 'ask') {
    const o = (x.options || []).find((y) => y.key === a.choice);
    const label = o ? o.label : a.choice;
    return label ? `選んだ: ${label}${t ? `（${t}）` : ''}` : `答え: ${t}`;
  }
  return t;
}

// スレッドのいまの番。{ turn, why, item, at }
//   turn 'you'  未対応の要返事・確認依頼・やることがある（item はいちばん古いもの）
//        'done' 最後の出来事が締めの報告（closes の付いた tell）。item はその tell
//        'cos'  それ以外。why 'answer'＝最後がユーザーの答え（at はその時刻）・'tell'＝最後が締めでない読むだけ・'none'＝続きがまだ無い
//        'quiet' 最後が締めでない読むだけで、それが nowMs から QUIET_MS（24 時間）より前（why 'old-tell'）。
//               締めの印ができる前の古いスレッドに「CoS の番」を出し続けないため、番は出さない。最後がユーザーの答えなら古くても 'cos' のまま。
// 出来事は、CoS の項目が出た時刻と、ユーザーが答えた時刻。取り下げた項目は数えない。nowMs を渡さなければ 'quiet' にしない。
const QUIET_MS = 24 * 3600000;
function threadState(root, items, nowMs) {
  const log = items.filter((x) => x.status !== 'withdrawn');
  const wait = log.find((x) => x.status === 'open' && ['ask', 'review', 'todo'].includes(x.kind));
  if (wait) return { turn: 'you', why: 'wait', item: wait, at: wait.createdAt };
  const ev = [];
  for (const x of log) {
    ev.push({ at: String(x.createdAt), who: 'cos', item: x });
    if (x.status === 'answered' && x.answer && x.answer.at) ev.push({ at: String(x.answer.at), who: 'you', item: x });
  }
  if (!ev.length) return { turn: 'cos', why: 'none', item: null, at: (root && (root.readAt || root.createdAt)) || null };
  ev.sort((a, b) => a.at.localeCompare(b.at));
  const last = ev[ev.length - 1];
  if (last.who === 'you') return { turn: 'cos', why: 'answer', item: last.item, at: last.at };
  if (last.item.kind === 'tell' && last.item.closes) return { turn: 'done', why: 'closes', item: last.item, at: last.at };
  if (nowMs != null && nowMs - Date.parse(last.at) > QUIET_MS) return { turn: 'quiet', why: 'old-tell', item: last.item, at: last.at };
  return { turn: 'cos', why: 'tell', item: last.item, at: last.at };
}
