// 画面からの通知（Web Notifications）。CLI の osascript の通知は、押すとスクリプトエディタが開くため、画面が開いているあいだは画面が出す。
//
// - 許可は上のバーの「通知」のボタンで聞く（自動では聞かない）。許可のあとも、同じボタンで切る・入れるができる（localStorage に覚える）。
// - 通知を出せる（許可があって入）あいだは、/api/events に ?notify=1 を付けてつなぐ。サーバーはその数を記録し、
//   cos ask などの CLI は、その数が1以上なら macOS の通知（osascript）を出さない（herdr の通知と音はそのまま）。
// - 出すもの: 新しく届いた要返事・確認依頼・やること・今朝のまとめ（CLI が知らせていた種類と同じ）と、作業セッションの質問のカード、
//   それと cos alert・cos watch の急ぎの知らせ（SSE の alert）と、承認待ち（approvals.js。触るまで消えない・通知のボタンで選べる）。つないだ時刻より前に届いた項目は出さない（切れていたあいだは CLI が出している）。
// - 押すと、この画面を前に出して、その項目（カード）を開く。
// - 同じ項目を複数のタブ・窓で二重に出さない: tag に項目の key を付け、出した key を localStorage に覚える（navigator.locks で順に確かめる）。
// - 項目は、この画面を見ている（前にあって入力の焦点がある）ときは出さない。急ぎの知らせは見ていても出す。
'use strict';

const webNotify = (() => {
  // app.js の load/save は、このファイルより後に読み込まれるので、起動時（sync）には使えない。ここで自前に持つ
  const load = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
  const save = (key, v) => { try { localStorage.setItem(key, v); } catch { /* 覚えられなくても動く */ } };
  const supported = typeof window.Notification === 'function';
  const PREF = 'cos-inbox-notify'; // 'off' のときだけ切っている（許可したら入）
  const SEEN = 'cos-inbox-notified'; // { key: 出した時刻 } 。タブ・窓をまたいで二重に出さないため
  const NOTIFY_KINDS = ['ask', 'review', 'todo', 'brief'];
  const perm = () => (supported ? Notification.permission : 'unsupported');
  const enabled = () => perm() === 'granted' && load(PREF) !== 'off';
  let onChange = () => {};
  let since = Infinity; // 最後につながった時刻（hello）。これより前に届いたものは出さない
  const known = new Set(); // この画面で見た key（出したかどうかにかかわらず）

  const btn = h('button', { class: 'notify-btn', type: 'button', id: 'notify-btn' });
  function sync() {
    const p = perm();
    btn.hidden = p === 'unsupported';
    const on = enabled();
    btn.dataset.state = on ? 'on' : p === 'denied' ? 'denied' : 'off';
    btn.textContent = on ? '通知 入' : '通知 切';
    btn.setAttribute('aria-pressed', String(on));
    btn.title = on
      ? '受け箱の手が要るものと急ぎの知らせを、この画面から通知します（押すと切る）。開いているあいだは macOS の通知（押すとスクリプトエディタが開くもの）を出しません'
      : p === 'denied'
        ? 'このブラウザで通知が拒まれています。アドレスバーのサイトの設定から通知を許可してください'
        : 'この画面から通知を出す（押すと許可を聞きます）。押した通知から、その項目が開きます';
  }
  btn.addEventListener('click', async () => {
    const p = perm();
    if (p === 'default') {
      try { await Notification.requestPermission(); } catch { /* 古い形のブラウザ */ }
      save(PREF, 'on');
    } else if (p === 'granted') {
      save(PREF, enabled() ? 'off' : 'on');
    } else if (p === 'denied') {
      showError('このブラウザで通知が拒まれています。アドレスバーのサイトの設定から通知を許可してから、もう一度押してください');
    }
    sync();
    onChange();
  });
  // ブラウザの設定で許可を変えたときも合わせる（使えるブラウザだけ）
  try {
    navigator.permissions?.query({ name: 'notifications' }).then((st) => { st.onchange = () => { sync(); onChange(); }; }).catch(() => {});
  } catch { /* 使えなくても動く */ }
  // 別のタブで切る・入れるをしたら、こちらも合わせる
  window.addEventListener('storage', (e) => { if (e.key === PREF) { sync(); onChange(); } });

  // ───── 二重に出さない ─────
  function claim(key, fn) { // まだどのタブも出していなければ印を付けて fn。印は 2 日で捨てる
    const run = () => {
      let seen = {};
      try { seen = JSON.parse(load(SEEN) || '{}') || {}; } catch { seen = {}; }
      if (seen[key]) return;
      const now = Date.now();
      for (const [k, t] of Object.entries(seen)) if (now - t > 2 * 86400000) delete seen[k];
      seen[key] = now;
      save(SEEN, JSON.stringify(seen));
      fn();
    };
    if (navigator.locks?.request) navigator.locks.request('cos-inbox-notify', run).catch(() => {});
    else run();
  }
  const looking = () => document.visibilityState === 'visible' && document.hasFocus();

  function show(key, title, body, target, { evenIfLooking = false } = {}) {
    if (!enabled()) return;
    claim(key, () => {
      if (looking() && !evenIfLooking) return; // 見ている画面に出ている。印だけ付けて、ほかのタブにも出させない
      try {
        const n = new Notification(title, { body: String(body || '').slice(0, 240), tag: key, icon: 'icon-192.png' });
        n.onclick = (e) => {
          e.preventDefault?.();
          window.focus();
          n.close();
          openTarget(target);
        };
      } catch { /* 出せない（モバイルの一部はページから出せない）ときは何もしない */ }
    });
  }

  // ───── 押したときに開く ─────
  function clearViewFilters() {
    if (!state.filter && !state.kind) return;
    state.filter = '';
    state.kind = '';
    save('cos-inbox-filter', '');
    save('cos-inbox-kind', '');
    pushView();
    render();
  }
  function rootOf(id) { // 指示につながる項目なら、スレッドの元の指示の id
    let x = state.items.find((i) => i.id === id);
    const seen = new Set();
    while (x?.replyTo && !seen.has(x.id)) {
      seen.add(x.id);
      const up = state.items.find((i) => i.id === x.replyTo);
      if (!up) return x.replyTo;
      x = up;
    }
    return x && x.id !== id ? x.id : null;
  }
  function openTarget(t) {
    if (!t) return;
    if (t.brief) {
      const el = document.getElementById('sec-morning');
      if (el && !el.hidden) el.scrollIntoView({ block: 'start' });
      return;
    }
    if (t.id) {
      if (!document.getElementById(`item-${t.id}`)) clearViewFilters();
      if (document.getElementById(`item-${t.id}`)) return jumpToItem(t.id);
      const root = rootOf(t.id);
      if (root && document.getElementById(`msg-${root}`)) return jumpToTalk(root);
      if (t.soft) return undefined; // 急ぎの知らせから: カードがまだ無ければ画面を前に出すだけ
      return jumpToItem(t.id); // 見つからなければ「いまの列に出ていません」
    }
  }

  // ───── 届いたものを見る（refresh のたびに app.js から） ─────
  function scan(items, wqs) {
    const fresh = (iso) => since !== Infinity && (!iso || Date.parse(iso) >= since - 5000); // つなぐ前（最初の読み込み）は出さない
    for (const x of items) {
      if (x.status !== 'open' || !NOTIFY_KINDS.includes(x.kind) || known.has(x.id)) continue;
      known.add(x.id);
      if (!fresh(x.createdAt)) continue;
      const label = { ask: '要返事', review: '確認依頼', todo: 'やること', brief: '今朝のまとめ' }[x.kind];
      show(x.id, `${label}（${x.chief.name}）`, x.title, x.kind === 'brief' ? { brief: true } : { id: x.id });
    }
    for (const q of wqs) {
      if (q.answered || known.has(q.id)) continue;
      known.add(q.id);
      if (!fresh(q.since)) continue;
      show(q.id, `作業セッションの質問（${q.chief.name} / ${q.worker.id}）`, wqTitle(q), { id: q.id });
    }
  }

  // cos alert・cos watch の急ぎの知らせ（SSE の alert）。作業セッションの質問（kind: question）なら、そのカードと同じ key
  // （カードが後から画面に出ても二重に出さない）。押すとカードがあればそれを開く。
  function alert(a) {
    if (!a || !a.title) return;
    const wqId = a.kind === 'question' && a.worker && a.chiefDir ? `wq:${a.chiefDir}:${a.worker}` : null;
    if (wqId) known.add(wqId);
    show(wqId || `alert:${a.id}`, a.title, a.body, wqId ? { id: wqId, soft: true } : null, { evenIfLooking: true });
  }

  // ───── 承認待ち（approvals.js） ─────
  // 触るまで消えない通知（requireInteraction: true）で出す。押すと画面を前に出して、そのカードを開く。
  // Service Worker が使えれば、通知の上に選択肢のボタン（actions）も付ける（Chrome は SW 経由の通知だけがボタンを持てる）。
  //   ボタンは Notification.maxActions まで（Chrome は 2）。1 番（ふつう「Yes」）と最後（ふつう「No」）を出す。ほかはカードで選ぶ。
  // 承認待ちが消えたら（済んだ・ほかで答えた）、出した通知を閉じる（SW の通知はどのタブからでも閉じられる）。
  // 承認待ちは、画面を見ていても出す・つなぐ前に出ていたものも出す（同じ承認待ちはタブ・窓・読み直しをまたいで1回だけ）。
  const apKey = (a) => `approval:${a.id}:${a.at}`;
  const apPage = new Map(); // key → この画面が出した Notification（SW が無いとき）
  let swReg;
  function sw() {
    if (swReg !== undefined) return swReg;
    swReg = (async () => {
      try {
        if (!('serviceWorker' in navigator) || !window.isSecureContext) return null;
        await navigator.serviceWorker.register('sw.js');
        return await navigator.serviceWorker.ready;
      } catch {
        return null;
      }
    })();
    return swReg;
  }
  function apActions(a) {
    const max = Number(Notification.maxActions) || 0;
    if (!a.canAnswer || max < 1) return [];
    const o = a.screen.options;
    const pick = max >= 2 && o.length >= 2 ? [o[0], o[o.length - 1]] : [o[0]];
    return pick.map((x) => ({ action: `opt:${x.key}`, title: `${x.key}. ${x.label}`.slice(0, 40) }));
  }
  async function approvalsNotify(list) {
    const live = new Set(list.map(apKey));
    for (const [k, n] of apPage) if (!live.has(k)) { try { n.close(); } catch { /* 閉じ済み */ } apPage.delete(k); }
    if (!supported) return;
    const reg = perm() === 'granted' ? await sw() : null;
    if (reg) {
      try {
        for (const n of await reg.getNotifications()) if (String(n.tag).startsWith('approval:') && !live.has(n.tag)) n.close();
      } catch { /* 読めなくても進める */ }
    }
    if (!enabled()) return;
    for (const a of list) {
      const key = apKey(a);
      if (known.has(key)) continue;
      known.add(key);
      claim(key, () => {
        const opts = {
          body: `${a.summary}${a.cwd ? `\n${a.cwd}` : ''}`.slice(0, 240), tag: key, icon: 'icon-192.png', requireInteraction: true, renotify: true,
          data: { approval: a.id, fingerprint: a.screen?.fingerprint ?? null },
        };
        if (reg) {
          reg.showNotification(a.title, { ...opts, actions: apActions(a) }).catch(() => {});
          return;
        }
        try {
          const n = new Notification(a.title, opts);
          n.onclick = (e) => {
            e.preventDefault?.();
            window.focus();
            n.close();
            approvals.open(a.id);
          };
          apPage.set(key, n);
        } catch { /* 出せないときは何もしない（カードは出ている） */ }
      });
    }
  }

  // terminal-notifier の通知から開いたとき（?item=<id>）。最初に全件を読んだあとで1回だけ
  let urlDone = false;
  function openFromUrl() {
    if (urlDone) return;
    urlDone = true;
    const q = new URLSearchParams(location.search);
    const id = q.get('item');
    if (!id) return;
    q.delete('item');
    const s = q.toString();
    history.replaceState(null, '', `${location.pathname}${s ? `?${s}` : ''}${location.hash}`);
    const x = state.items.find((i) => i.id === id);
    openTarget(x?.kind === 'brief' ? { brief: true } : { id });
  }

  sync();
  return {
    btn,
    enabled,
    sync,
    scan,
    alert,
    approvals: (list) => { approvalsNotify(list).catch(() => {}); },
    openFromUrl,
    connected() { since = Date.now(); },
    set onChange(f) { onChange = f; },
  };
})();
