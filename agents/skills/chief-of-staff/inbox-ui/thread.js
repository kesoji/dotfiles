// スレッドの組み立て（1つの指示＝message と、その指示に replyTo でつながる項目を1つにまとめる）。
// 画面（app.js）と自己テスト（scripts/inbox.mjs の selfTestInbox）が、同じこの関数を使う。DOM には触らない。
// 答える場所は「送った指示」の行の中だけにする（列に同じスレッドを重ねて出さない）。
//
// buildThreads(items, { kept }) → { threads, inThread, byRoot }
//   threads   [{ id, root, items, focus, unread, prev, at }]
//     id・root  元の指示（message）の id と項目
//     items     その指示につながる項目（取り下げたものを除く・古い順）
//     focus     手が要る項目（未対応の要返事・確認依頼・やること）。送った指示の行の中にカードで出す
//     unread    未読の読むだけ（既読になって薄くなっている途中の kept も含む）。送った指示の行の中に1行で出す
//     prev      それ以外（済んだ項目・既読の読むだけ・ユーザーの続きの指示）。行を開いた中の時系列にだけ出る
//     at        手が要る項目のうちいちばん古いものの時刻（無ければ未読の読むだけ・無ければ最初の項目）。「あなたの番」の行の並びに使う
//   inThread  指示につながる項目の id（取り下げたものも含む）。列（要返事・確認依頼・やること・読むだけ・済んだもの）には出さない
//   byRoot    指示の id → スレッド
// kept は、既読になって薄くなっている途中の読むだけの id（fade.js。消えるまで行の外から消さない）。
'use strict';

function buildThreads(items, opts) {
  const kept = (opts && opts.kept) || new Set();
  const WAIT = ['ask', 'review', 'todo'];
  const byId = new Map(items.map((x) => [x.id, x]));
  const groups = new Map();
  const inThread = new Set();
  for (const x of items) {
    if (!x.replyTo) continue;
    const root = byId.get(x.replyTo);
    if (!root || root.kind !== 'message') continue;
    inThread.add(x.id);
    if (x.status === 'withdrawn') continue;
    if (!groups.has(root.id)) groups.set(root.id, []);
    groups.get(root.id).push(x);
  }
  const threads = [];
  const byRoot = new Map();
  for (const [id, list] of groups) {
    list.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    const focus = list.filter((x) => x.status === 'open' && WAIT.includes(x.kind));
    const unread = list.filter((x) => x.kind === 'tell' && (x.status === 'open' || kept.has(x.id)));
    const t = { id, root: byId.get(id), items: list, focus, unread, prev: list.filter((x) => !focus.includes(x) && !unread.includes(x)), at: (focus[0] || unread[0] || list[0]).createdAt };
    threads.push(t);
    byRoot.set(id, t);
  }
  return { threads, inThread, byRoot };
}

// ───── スレッドの「いまどうなったか」 ─────
// 画面（送った指示の行・スレッドの見出し）と cos status（threadsWaitingCos）が同じこの関数を使う。DOM に触らない。

// 指示につながる項目（ユーザーの続きの指示も）を、取り下げたものも含めて古い順に（時系列で読むため。取り下げは画面で薄く出す）
function threadLog(items, rootId) {
  return items.filter((x) => x.replyTo === rootId)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

// 項目にユーザーがどう答えたかの短い文。答えが無いもの（未対応・読むだけ）は ''。
function answerText(x) {
  if (x.status === 'withdrawn') return x.supersededBy ? '取り下げ（置き換え）' : '取り下げ';
  const a = x.answer;
  if (x.status !== 'answered' || !a) return '';
  const n = a.images?.length || 0;
  const t = [a.text ? String(a.text) : '', n ? `（画像 ${n} 枚）` : ''].filter(Boolean).join(' ');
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
//        'done' 最後の出来事が締めの報告（closes の付いた tell）か今朝のまとめ（brief）。item はその項目
//        'cos'  それ以外。why 'followup'＝最後がユーザーの続きの指示（at はその時刻。取り下げでなければ、完了していたスレッドもここに戻る）・'answer'＝最後がユーザーの答え（at はその時刻）・'tell'＝最後が締めでない読むだけ・'none'＝続きがまだ無い
//        'quiet' 最後が締めでない読むだけで、それが nowMs から QUIET_MS（24 時間）より前（why 'old-tell'）。
//               締めの印ができる前の古いスレッドに「CoS の番」を出し続けないため、番は出さない。最後がユーザーの答えなら古くても 'cos' のまま。
//               CoS のペインで打った文の指示（source: cli）で、続きがまだ無いもの（why 'cli'）も 'quiet'（nowMs に関係なく）。
// 出来事は、CoS の項目が出た時刻と、ユーザーが答えた時刻。取り下げた項目は数えない。nowMs を渡さなければ 'quiet' にしない。
const QUIET_MS = 24 * 3600000;
function threadState(root, items, nowMs) {
  const log = items.filter((x) => x.status !== 'withdrawn');
  const wait = log.find((x) => x.status === 'open' && ['ask', 'review', 'todo'].includes(x.kind));
  if (wait) return { turn: 'you', why: 'wait', item: wait, at: wait.createdAt };
  const ev = [];
  for (const x of log) {
    ev.push({ at: String(x.createdAt), who: x.kind === 'message' ? 'you' : 'cos', item: x });
    if (x.status === 'answered' && x.answer && x.answer.at) ev.push({ at: String(x.answer.at), who: 'you', item: x });
  }
  // CoS のペインで打った文（source: cli）は、CoS がまだ何もつないでいなければ番を出さない（相づち・前の件への返事も置くため）
  if (!ev.length && root && root.source === 'cli') return { turn: 'quiet', why: 'cli', item: null, at: root.readAt || root.createdAt || null };
  if (!ev.length) return { turn: 'cos', why: 'none', item: null, at: (root && (root.readAt || root.createdAt)) || null };
  ev.sort((a, b) => a.at.localeCompare(b.at));
  const last = ev[ev.length - 1];
  if (last.who === 'you' && last.item.kind === 'message') return { turn: 'cos', why: 'followup', item: last.item, at: last.at };
  if (last.who === 'you') return { turn: 'cos', why: 'answer', item: last.item, at: last.at };
  if (last.item.kind === 'tell' && last.item.closes) return { turn: 'done', why: 'closes', item: last.item, at: last.at };
  if (last.item.kind === 'brief') return { turn: 'done', why: 'brief', item: last.item, at: last.at }; // 「おはよう」に今朝のまとめが返った（片付けは一番上のカードでする）
  if (last.item.kind === 'evening') return { turn: 'done', why: 'evening', item: last.item, at: last.at }; // 「おつかれ」に今日のまとめが返った（読むのは一番上のカード）
  if (nowMs != null && nowMs - Date.parse(last.at) > QUIET_MS) return { turn: 'quiet', why: 'old-tell', item: last.item, at: last.at };
  return { turn: 'cos', why: 'tell', item: last.item, at: last.at };
}

// ───── 指示の派生（derivedFrom）の森 ─────
// 画面（スレッドの「派生元」「ここから派生」と、つながりの木）と自己テストが同じこの関数を使う。DOM に触らない。
// deriveForest(items) → { parentOf, children, roots, nodes }
//   nodes     スレッドの頭の指示（message・replyTo なし）。古い順
//   parentOf  指示の id → 派生元の指示の id
//   children  指示の id → 派生した指示（古い順）
//   roots     派生元を持たない指示（古い順）
// 派生元が受け箱に無い・スレッドの頭でない・輪になっている指示は、根として扱う（古い項目・壊れた項目でも木が崩れないように）。
function deriveForest(items) {
  const nodes = items.filter((x) => x.kind === 'message' && !x.replyTo)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const byId = new Map(nodes.map((x) => [x.id, x]));
  const parentOf = new Map();
  for (const x of nodes) if (x.derivedFrom && x.derivedFrom !== x.id && byId.has(x.derivedFrom)) parentOf.set(x.id, x.derivedFrom);
  for (const x of nodes) { // 輪を切る（輪の中で、たどり始めた指示の派生元を外す）
    const seen = new Set([x.id]);
    for (let p = parentOf.get(x.id); p; p = parentOf.get(p)) {
      if (seen.has(p)) { parentOf.delete(x.id); break; }
      seen.add(p);
    }
  }
  const children = new Map();
  for (const x of nodes) {
    const p = parentOf.get(x.id);
    if (!p) continue;
    if (!children.has(p)) children.set(p, []);
    children.get(p).push(x);
  }
  return { nodes, parentOf, children, roots: nodes.filter((x) => !parentOf.has(x.id)) };
}

// 木の中に、sinceMs 以降に送った指示が1つでもある根（古い順）。つながりの木の面が「今日」「今週」で絞るのに使う。
// 木は丸ごと出す（前の週の派生元から今週枝分かれしたものも、根からつながって見えるように）。
function forestSince(forest, sinceMs) {
  const recent = (x) => Date.parse(x.createdAt) >= sinceMs || (forest.children.get(x.id) || []).some(recent);
  return forest.roots.filter(recent);
}
