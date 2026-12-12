// 受け箱の Service Worker。承認待ちの通知（notify.js の webNotify.approvals）を押したときだけに使う（キャッシュはしない）。
// - 通知のボタン（actions）を押した: その選択肢を POST /api/approvals/<id>/choose で送る（サーバーがペインを確かめてから送る）。
//   送れなかった（もう済んでいる・画面が変わった）ときは、受け箱の画面を前に出して、そのカードとわけを出す。
// - 通知の本文を押した: 受け箱の画面を前に出して（無ければ開いて）、そのカードを開く。
'use strict';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('notificationclick', (e) => {
  const n = e.notification;
  const d = n.data || {};
  n.close();
  e.waitUntil((async () => {
    let error = null;
    if (d.approval && typeof e.action === 'string' && e.action.startsWith('opt:')) {
      try {
        const r = await fetch(`api/approvals/${encodeURIComponent(d.approval)}/choose`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: e.action.slice(4), fingerprint: d.fingerprint }),
        });
        if (r.ok) return; // 送れた（カードは change で消える）
        error = (await r.json().catch(() => ({}))).error || `送れませんでした（${r.status}）`;
      } catch (err) {
        error = `送れませんでした: ${err.message}`;
      }
    }
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const mine = wins.find((c) => new URL(c.url).origin === self.location.origin);
    if (mine) {
      await mine.focus().catch(() => {});
      mine.postMessage({ openApproval: d.approval || null, error });
      return;
    }
    await self.clients.openWindow(d.approval ? `./?approval=${encodeURIComponent(d.approval)}` : './');
  })());
});
