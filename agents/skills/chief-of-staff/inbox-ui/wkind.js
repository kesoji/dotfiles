// 作業セッションの種別（札・灯・凡例・ポップアップの色と文）。
// 画面（app.js・game.js・wpop.js）と自己テスト（scripts/cos.mjs の selfTest）が、同じこの関数を使う。DOM には触らない。
//
// workerKind(w) → w は GET /api/chiefs の workers[] の1件
//   stale  完了のまま放置（取り込み待ちが長い）
//   wait   質問・承認待ち
//   done   報告書が「完了」（CoS の取り込み待ち）
//   work   作業中（herdr の状態が working）
//   stall  止まった疑い（ターンが終わって報告書は「進行中」のまま、見張りが stalled を出した）
//   turn   ターンは終わったが、報告書は「進行中」。裏で長いコマンドが動いているのか、ただ止まっているのかは、ここでは分からない
//          （herdr は裏のシェルコマンドを状態に出さない）。だから「裏で作業中」とは書かない
//   ''     待機（ほかの全部）
'use strict';

function workerKind(w) {
  if (w.staleDone != null) return 'stale';
  if (w.report === '質問' || w.status === 'blocked') return 'wait';
  if (w.report === '完了') return 'done';
  if (w.state !== 'running') return '';
  if (w.status === 'working') return 'work';
  if (w.report === '進行中' && (w.status === 'idle' || w.status === 'done')) return w.stalled ? 'stall' : 'turn';
  return '';
}
