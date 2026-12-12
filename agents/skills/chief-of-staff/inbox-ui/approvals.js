// 承認待ちのカード（Claude Code が権限の確認の画面で止まっているセッション。scripts/approval.mjs）。
//
// - GET /api/approvals を、受け箱の change のたびに取り直して、いちばん上の欄（sec-approvals）にカードで出す。
// - カードには、どこのセッションか（リポジトリ・CoS か作業セッションか・ペイン）、何を許すか（ツール名と入力の全文）、
//   ペインの承認の画面の本文と、そこに並んでいる選択肢をそのまま出す。
// - 選択肢を押すと POST /api/approvals/<id>/choose。サーバーは、いまもそのペインが同じ承認の画面かを確かめてから、その番号のキーだけを送る。
//   済んでいれば何も送らず「もう済んでいます」、画面が変わっていれば新しい選択肢に入れ替えて「選び直してください」と出す。
// - 通知は画面からは出さない。フック（cos approval-hook）がいつも terminal-notifier で出し、押すと ?approval=<id> でこの画面のカードが開く。
//   済んだら、フック・サーバーの見回り・カードで選んだときに terminal-notifier の通知も消す（scripts/approval.mjs）。
'use strict';

const approvals = (() => {
  let list = [];
  const busy = new Set();
  const notes = new Map(); // id → { text, ok }（押した結果。カードが消えたあとも欄に少し残す）
  let flash = { id: null, at: 0 }; // 通知から開いたカード（描き直しても少しのあいだ光らせる）

  async function post(id, body) {
    const res = await fetch(`/api/approvals/${encodeURIComponent(id)}/choose`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store',
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  }

  async function choose(a, o) {
    if (busy.has(a.id)) return;
    busy.add(a.id);
    render();
    try {
      const r = await post(a.id, { key: o.key, fingerprint: a.screen.fingerprint });
      if (r.status === 200) note(a.id, `「${o.key}. ${o.label}」を ${a.pane} に送りました`, true);
      else if (r.json.changed && r.json.approval) {
        list = list.map((x) => (x.id === a.id ? r.json.approval : x));
        note(a.id, r.json.error || '選択肢が変わりました。選び直してください', false);
      } else note(a.id, r.json.error || `送れませんでした（${r.status}）`, false);
    } catch (e) {
      note(a.id, `送れませんでした: ${e.message}`, false);
    } finally {
      busy.delete(a.id);
      render();
      refresh();
    }
  }

  function note(id, text, ok) {
    notes.set(id, { text, ok, at: Date.now() });
    setTimeout(() => { if (Date.now() - (notes.get(id)?.at ?? 0) >= 9000) { notes.delete(id); render(); } }, 10000);
  }

  function inputBlock(t) {
    if (!t) return null;
    const i = t.input || {};
    const rows = [];
    if (typeof i.command === 'string') rows.push(['コマンド', i.command]);
    if (typeof i.file_path === 'string') rows.push(['ファイル', i.file_path]);
    if (typeof i.url === 'string') rows.push(['URL', i.url]);
    if (typeof i.description === 'string' && rows.length) rows.push(['説明', i.description]);
    const rest = Object.fromEntries(Object.entries(i).filter(([k]) => !['command', 'file_path', 'url', 'description'].includes(k)));
    return h('div', { class: 'ap-tool' },
      h('div', { class: 'ap-tname', text: `ツール: ${t.name}${t.mcpServer?.name ? `（${t.mcpServer.name}）` : ''}` }),
      rows.map(([k, v]) => h('div', { class: 'ap-row' }, h('span', { class: 'ap-k', text: k }), h('pre', { class: 'ap-v', text: v }))),
      Object.keys(rest).length ? h('details', { class: 'ap-more' }, h('summary', { text: 'ほかの入力' }), h('pre', { class: 'ap-v', text: JSON.stringify(rest, null, 2) })) : null);
  }

  function card(a) {
    const n = notes.get(a.id);
    const opts = a.canAnswer
      ? h('div', { class: 'ap-opts', role: 'group', 'aria-label': '承認の画面の選択肢' }, a.screen.options.map((o, i) => h('button', {
        type: 'button', class: `btn${i === 0 ? ' primary' : ''} ap-opt`, disabled: busy.has(a.id), title: `ペイン ${a.pane} に「${o.key}」を送る`,
        onclick: () => choose(a, o),
      }, h('span', { class: 'ap-key', text: `${o.key}.` }), ` ${o.label}`)))
      : h('p', { class: 'ap-note', text: a.pane ? '画面から選択肢を読めませんでした。ペインで答えてください' : 'このセッションは herdr の外なので、ここからは返事できません。ターミナルで答えてください' });
    return h('article', { class: `card approval${flash.id === a.id && Date.now() - flash.at < 2000 ? ' flash' : ''}`, id: `approval-${a.id}`, 'data-id': a.id },
      h('div', { class: 'meta' },
        h('span', { class: 'ap-mark', text: '承認待ち' }),
        h('span', { class: 'who', text: `${a.repo} · ${a.label || a.role}${a.label && a.label !== a.role ? `（${a.role}）` : ''}${a.pane ? ` · ペイン ${a.pane}` : ''}` }),
        h('span', { class: 'age', text: `${ago(a.at)}から止まっている` })),
      h('h3', { class: 'title', text: a.summary }),
      inputBlock(a.tool),
      a.screen ? h('details', { class: 'ap-screen', open: !a.tool }, h('summary', { text: `ペインの画面: ${a.screen.question || '承認の画面'}` }), h('pre', { text: a.screen.body })) : null,
      a.cwd ? h('p', { class: 'ap-cwd', text: a.cwd }) : null,
      opts,
      n ? h('p', { class: `ap-result${n.ok ? ' ok' : ''}`, role: 'status', text: n.text }) : null);
  }

  function render() {
    const sec = $('sec-approvals');
    if (!sec) return;
    const ids = new Set(list.map((a) => a.id));
    const orphanNotes = [...notes].filter(([id]) => !ids.has(id));
    sec.hidden = !list.length && !orphanNotes.length;
    sec.replaceChildren(
      h('h2', { class: 'ap-head', text: list.length ? `承認待ち ${list.length} 件（止まっています）` : '承認待ち' }),
      ...list.map(card),
      ...orphanNotes.map(([, n]) => h('p', { class: `ap-result${n.ok ? ' ok' : ''}`, role: 'status', text: n.text })));
  }

  function update(next) {
    list = next || [];
    render();
    openFromUrl();
  }

  function open(id) {
    const el = document.getElementById(`approval-${id}`);
    if (!el) return false;
    flash = { id, at: Date.now() };
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
    el.querySelector('.ap-opt')?.focus({ preventScroll: true });
    return true;
  }

  // 通知から開いたとき（?approval=<id>）。最初に一覧を読んだあとで1回だけ
  let urlDone = false;
  function openFromUrl() {
    if (urlDone) return;
    urlDone = true;
    const q = new URLSearchParams(location.search);
    const id = q.get('approval');
    if (!id) return;
    q.delete('approval');
    const s = q.toString();
    history.replaceState(null, '', `${location.pathname}${s ? `?${s}` : ''}${location.hash}`);
    if (!open(id)) showError('その承認待ちは、もう済んでいます');
  }

  // 前の版は承認待ちを Web Notifications（Service Worker の sw.js 経由・ボタン付き）で出していた。
  // 残っている通知を閉じ、Service Worker を外す（今は Service Worker を使わない）。
  (async () => {
    try {
      for (const reg of (await navigator.serviceWorker?.getRegistrations?.()) || []) {
        for (const n of await reg.getNotifications().catch(() => [])) if (String(n.tag).startsWith('approval:')) n.close();
        await reg.unregister();
      }
    } catch { /* Service Worker の無いブラウザ */ }
  })();

  return { update, open, get list() { return list; } };
})();
