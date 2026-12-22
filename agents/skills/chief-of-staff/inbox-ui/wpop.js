// 構成図の吹き出し。開くものは3つ（key で分ける）:
//   あなた（you。図の「あなた」の箱を押す）: あなたの番・今日のクリア・連続の内訳と、この7日の棒（game.js の youDetail）。
//   作業セッション（w:<CoS の dir>#<ID>。札を押す）: その作業セッションに結びついた受け箱の項目を、その場で返事できるように出す。
//     結びつき: 同じ CoS（chief.dir）で worker がその作業セッションの ID の、未対応の要返事・確認依頼・やること。無ければ「作業セッションの質問」のカード（wq.js）。
//     カードは app.js の askCard・reviewCard・todoCard・wqCard を inPop 付きで呼んで作る（描き方・答えの送り方は列と同じ。id は付けない・最初から開いて出す）。
//     答えを送ったら、画面の自動更新（refresh → render → syncWorkerPop）で項目が片付き、吹き出しに「送りました」が出る。頭には報告書の要約。
//   指示（m:<指示の id>。図の指示の行を押す）: 本文の全文・画像・派生元と派生先・作業セッション（札を押すとその作業セッションの吹き出しへ）・
//     未読の読むだけ（開くと既読。fade.js で薄くなってから消える）・時系列（済んだ項目は押すと本文）・「返事する」（頭に固定）「派生させる」。
//     あなたの番の指示の答える欄は、図の行のすぐ下に開いたまま出ているので、ここには出さない（同じカードを2か所に出さない）。
// 吹き出しは HTML の popover 属性（Esc・外側を押すと閉じる）。広い幅は CSS anchor positioning で押した行の下に、狭い幅は画面下からのシート（style.css の「吹き出し」）。
// 図は描き直しで行を差し替えることがある。開いている間は、描き直しのたびに同じ key の行（data-pkey）を探して起点を付け替える（sync）。
// 開閉は履歴に積まない（戻る・進むは絞り込みだけ）。
'use strict';

const normDir = (d) => String(d || '').replace(/\/+$/, '');
const wpopKey = (c, w) => `${normDir(c.dir)}#${w.id}`; // 作業セッションの key（CoS の dir と作業セッションの ID）

const wpop = (() => {
  const head = h('div', { class: 'wp-head' });
  const sum = h('div', { class: 'wp-sum' }); // 作業セッション: 報告書の要約と CoS の報告待ち・指示: 本文の全文と派生・作業セッション
  let sumSig = '';
  const notice = h('p', { class: 'wp-sent', role: 'status', hidden: true });
  const list = h('div', { class: 'wp-list', id: 'wpop-list' });
  const foot = h('div', { class: 'wp-foot' });
  let footSig = '';
  const el = h('div', { class: 'wpop', id: 'wpop', popover: 'auto', role: 'dialog', 'aria-labelledby': 'wpop-title' }, head, sum, notice, list, foot);
  document.body.append(el);
  let cur = null; // { key, shown: Set<項目の id>, sent: [文] }
  let src = null; // 開いた起点（札・指示の行）
  const opener = (key) => document.querySelector(`#chief-map [data-pkey="${CSS.escape(key)}"]`);
  const expander = (s) => (s && (s.matches('button') ? s : s.querySelector('.mn-main')));
  const unmark = () => { if (src) { src.classList.remove('wp-src'); const b = expander(src); if (b) b.setAttribute('aria-expanded', 'false'); } };
  const mark = (s) => { src = s; s.classList.add('wp-src'); const b = expander(s); if (b) b.setAttribute('aria-expanded', 'true'); }; // anchor-name は wp-src に付ける（style.css）
  // 開いている起点をもう一度押すと、ブラウザが pointerdown／pointerup で外側のクリックとして先に閉じ、その後の click で開き直してしまう（source が効かないとき）。
  // pointerdown の時点で開いていた起点を覚え、その起点の click なら閉じたままにする
  let pressedOpen = '';
  document.addEventListener('pointerdown', (e) => {
    const s = e.target instanceof Element && !el.contains(e.target) ? e.target.closest('[data-pkey]') : null;
    pressedOpen = s && cur && el.matches(':popover-open') && s.dataset.pkey === cur.key ? cur.key : '';
  }, true);
  // 閉じる処理は beforetoggle（同期）で。toggle は後から非同期に来るので、同じ起点のクリックより遅れる
  el.addEventListener('beforetoggle', (e) => {
    if (e.newState !== 'closed') return;
    cur = null;
    sumSig = '';
    footSig = '';
    unmark();
  });
  el.addEventListener('toggle', (e) => { if (e.newState === 'closed' && !cur) reconcile(list, [], () => null, () => ''); });

  // いまの state から、その作業セッションと結びついた項目を集める
  function findWorker(key) {
    for (const c of state.chiefs) for (const w of c.workers || []) if (wpopKey(c, w) === key) {
      const mine = (x) => x.chief && normDir(x.chief.dir) === normDir(c.dir) && x.worker === w.id;
      const items = state.items.filter((x) => mine(x) && x.status === 'open' && WAIT_KINDS.includes(x.kind))
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
      const wq = workerQuestions([{ ...c, workers: [w] }], state.items);
      const tells = state.items.filter((x) => mine(x) && x.kind === 'tell' && (x.status === 'open' || state.kept.has(x.id)));
      return { c, w, items, wq, tells };
    }
    return null;
  }

  function paint() {
    if (cur.key.startsWith('m:')) { paintMsg(cur.key.slice(2)); return; }
    if (cur.key === 'you') { paintYou(); return; }
    el.setAttribute('aria-labelledby', 'wpop-title');
    el.removeAttribute('aria-label');
    const f = findWorker(cur.key.slice(2));
    if (!f) { el.hidePopover(); return; }
    const { c, w, items, wq, tells } = f;
    const k = workerKind(w) || 'idle';
    head.replaceChildren(
      h('div', { class: 'wp-titles' },
        h('p', { class: 'wp-who' }, chiefTag(c.name), h('b', { text: ` / ${w.id}` }), w.label && w.label !== w.id ? `「${w.label}」` : null),
        h('h3', { id: 'wpop-title', class: 'wp-title', text: w.title || w.label || w.id }),
        h('p', { class: `wp-state k-${k}` }, h('i', { class: 'led', 'aria-hidden': 'true' }), turnOver(k) ? `${KIND_STATUS_JA[k]}${w.direct ? '・ユーザーが直接やり取り中' : ''}` : `${KIND_STATUS_JA[k]}・${workerStateText(w, { pending: false })}`)),
      closeBtn());
    paintSummary(c, w);
    // 前に出していて、いま無くなった項目＝答えた（か取り下げられた）
    const ids = new Set([...items.map((x) => x.id), ...wq.map((q) => q.id)]);
    for (const id of cur.shown) if (!ids.has(id)) {
      const x = state.items.find((y) => y.id === id);
      cur.sent.push(x && x.status === 'answered' ? `送りました: ${x.title}（${answerSummary(x)}）` : `片付きました: ${x ? x.title : id}`);
    }
    cur.shown = ids;
    notice.hidden = !cur.sent.length;
    notice.replaceChildren(...cur.sent.map((t) => h('span', { text: t })));
    const entries = [...wq.map((q) => ({ id: q.id, wq: q })), ...items.map((x) => ({ id: x.id, item: x }))];
    reconcile(list, entries,
      (e) => withJump(e.wq ? wqCard(e.wq, true) : CARD_OF[e.item.kind](e.item, true), e.id),
      (e) => (e.wq ? wqSig(e.wq) : cardSig(e.item)),
      (node, e) => (e.wq ? wqTouch(node, e.wq) : touch(node, e.item)));
    list.hidden = !entries.length;
    footSig = '';
    foot.replaceChildren(...[
      // CoS の報告待ち・止まった疑いのあいだは「手の要る件はありません」を出さない（放っておいてよいと読めるので）
      entries.length || w.reportPending != null || k === 'stall' ? null : h('p', { class: 'wp-none', text: '手の要る件はありません。' }),
      tells.length ? h('div', { class: 'wp-tells' }, h('span', { class: 'wp-l', text: '読むだけ:' }),
        tells.map((x) => h('button', { class: 'jump', type: 'button', text: x.title, title: '開いて読む（開くと既読）', onclick: () => jumpFromPop(x.id) }))) : null,
    ].filter(Boolean));
  }
  const closeBtn = () => h('button', { class: 'wp-x', type: 'button', 'aria-label': '閉じる', title: '閉じる（Esc）', text: '×', onclick: () => el.hidePopover() });

  // ターンは終わったが報告書は「進行中」（止まった疑いも）。頭の状態の文を短くし、要約のかわりに進捗の最後の1件と、報告書を最後に書いてからの時間を出す
  const turnOver = (k) => k === 'turn' || k === 'stall';

  // 報告書の要約（完了・中断・質問は「## 要約」、進行中は「## 進捗」の最後の数行）・CoS の報告待ち・報告書の全文へのリンク。
  // 中身が変わったときだけ作り直す（開いた要約が自動更新で閉じないように）
  function paintSummary(c, w) {
    const pend = pendingText(w);
    const over = turnOver(workerKind(w));
    const upd = over && w.reportUpdated ? `報告書の更新は${ago(w.reportUpdated)}` : '';
    const text = over && w.progress !== undefined ? w.progress || '' : w.summary || ''; // progress を返さない古い版の Mac の CoS は要約のまま
    const sig = JSON.stringify([cur.key, text, over, upd, pend, Boolean(w.reportPath)]);
    if (sig === sumSig) return;
    sumSig = sig;
    sum.replaceChildren(...[
      pend ? h('p', { class: 'wp-pending', role: 'status', text: `${pend}。報告書は「完了」ですが、CoS はまだ受け箱にこの結果を出していません。` }) : null,
      text ? h('div', { class: 'wp-prog' }, bodyBlock({ id: `wsum:${cur.key}`, body: text, repo: null })) : over ? h('p', { class: 'wp-upd', text: '進捗はまだ書かれていません' }) : null,
      upd ? h('span', { class: 'wp-upd', text: upd }) : null,
      w.reportPath ? h('a', { class: 'wp-full', href: reportHref(c, w), target: '_blank', rel: 'noopener noreferrer', text: '報告書の全文を開く' }) : null,
    ].filter(Boolean));
    sum.hidden = !sum.childElementCount;
  }

  // あなたの吹き出し（図の「あなた」の箱を押す）: 番の数・今日のクリア・連続の内訳と、この7日の棒（game.js の youDetail）
  function paintYou() {
    el.setAttribute('aria-labelledby', 'wpop-title');
    el.removeAttribute('aria-label');
    head.replaceChildren(h('div', { class: 'wp-titles' }, h('h3', { id: 'wpop-title', class: 'wp-title', text: 'あなた' })), closeBtn());
    sumSig = '';
    sum.replaceChildren(...youDetail());
    sum.hidden = false;
    notice.hidden = true;
    list.hidden = true;
    footSig = '';
    foot.replaceChildren();
  }

  // 指示の吹き出し
  function paintMsg(id) {
    const m = msgById(id);
    if (!m || m.replyTo) { el.hidePopover(); return; }
    const t = state.threads.get(m.id);
    const you = Boolean(t && t.focus.length);
    const turn = nodeTurn(m);
    el.removeAttribute('aria-labelledby');
    el.setAttribute('aria-label', `指示: ${m.title}`);
    head.replaceChildren(
      h('div', { class: 'wp-titles' },
        h('p', { class: 'wp-who wp-mhead' }, state.filter ? null : chiefTag(m.chief.name), h('span', { class: 'mn-turn', 'data-turn': turn, text: MSG_TURN_JA[turn] ?? turn }), stepsBar(), h('span', { class: 'state' }), h('span', { class: 'wp-at', text: `送った ${ago(m.createdAt)}` })),
        nowLine(m)),
      h('div', { class: 'wp-acts' }, replyButton(m), closeBtn())); // 頭は吹き出しの上に固定（sticky）なので、本文が長くても「返事する」にスクロールなしで届く
    paintSteps(head, m);
    // 本文・派生・作業セッション（変わったときだけ作り直す）
    const ws = homesOf(m.id);
    const sig = JSON.stringify([cur.key, m.body, m.source || null, (m.images || []).length, m.todoLine || null, m.inReplyTo || null, m.derivedFrom || null, m.derivedBy || null, m.derivedFrom ? msgById(m.derivedFrom)?.title ?? null : null, derivedKids(m.id).map((k) => [k.id, k.title]),
      ws.map(({ c, w }) => [wpopKey(c, w), w.label, w.title, workerKind(w), w.reportPending != null, staleDays(w)])]);
    if (sig !== sumSig) {
      sumSig = sig;
      sum.replaceChildren(...[
        m.todoLine || aboutMark(m) || cliMark(m) ? h('p', { class: 'wp-marks' }, cliMark(m), m.todoLine ? h('span', { class: 'todo-mark', text: `☑ ${m.todoLine.title}` }) : null, aboutMark(m)) : null,
        h('p', { class: 'body plain wp-body', text: m.body || m.title }),
        sentThumbs(m),
        deriveBlock(m),
        ws.length ? h('div', { class: 'wp-ws' }, h('span', { class: 'wp-l', text: '作業セッション' }),
          ws.map(({ c, w }) => h('span', { class: 'wp-wsi' }, workerChip(c, w, true), w.title ? h('span', { class: 'wp-wst', text: w.title }) : null))) : null,
      ].filter(Boolean));
    }
    sum.hidden = false;
    notice.hidden = true;
    // 未読の読むだけ（あなたの番の指示は、図の行の下に出ている）
    const entries = !you && t ? t.unread.map((x) => ({ id: x.id, item: x })) : [];
    reconcile(list, entries, (e) => row(e.item, true), (e) => rowSig(e.item), (node, e) => touch(node, e.item));
    list.hidden = !entries.length;
    // 時系列と「返事する」「派生させる」
    const fs = JSON.stringify([cur.key, threadLog(state.items, m.id).map((x) => [x.id, x.title, x.status, x.answer, x.closes || false]), t ? [t.focus.map((x) => x.id), t.unread.map((x) => x.id)] : null]);
    if (fs !== footSig) {
      footSig = fs;
      // 「返事する」は頭に常に出す。下には「派生させる」だけ
      foot.replaceChildren(...[threadTimeline(m.id), h('p', { class: 'reply-line' }, deriveButton(m))].filter(Boolean));
    }
  }

  // カードの頭に「その場所で見る」（指示の行の下か、下の列のそのカードへ飛んで開く）
  function withJump(card, id) {
    const meta = card.querySelector('.meta');
    const btn = h('button', { class: 'jump wp-jump', type: 'button', text: '元の場所で見る', title: 'このカードが出ている場所（あなたの番の指示の下か、下の列）へ移って開く', onclick: (e) => { e.preventDefault(); e.stopPropagation(); jumpFromPop(id); } });
    if (meta) meta.append(btn); else card.prepend(btn);
    return card;
  }

  // 起点 s から key の吹き出しを開く（同じ key がもう開いていれば閉じる）
  function toggle(s, key) {
    const isOpen = el.matches(':popover-open');
    if (isOpen && cur && cur.key === key) { el.hidePopover(); return; }
    const wasOpen = pressedOpen === key;
    pressedOpen = '';
    if (!isOpen && wasOpen) return; // この起点を押したときに、外側のクリックとして閉じたところ
    show(s, key);
  }
  // 開く（開いていれば開き直して、s を新しい起点にする）
  function show(s, key) {
    if (el.matches(':popover-open')) el.hidePopover();
    mark(s);
    cur = { key, shown: new Set(), sent: [] };
    reconcile(list, [], () => null, () => '');
    paint();
    if (!cur) return; // 中身が無くて閉じた
    try { el.showPopover({ source: expander(s) || s }); } catch { el.showPopover(); }
    const first = el.querySelector('.wp-list input[type=radio], .wp-list textarea') || el.querySelector('.wp-x'); // 選択肢か入力欄へ（無ければ閉じる）
    if (first && !matchMedia('(hover: none)').matches) first.focus({ preventScroll: true });
  }
  // 図の上の起点から開く（吹き出しの中の札・ほかの場所から）
  function openKey(key) {
    const s = opener(key);
    if (!s) return false;
    if (!s.closest('.wpop')) s.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    show(s, key);
    return true;
  }

  // 描き直しのたび（render の後）: 開いていれば中身を今の state に合わせ、差し替えられた起点に印を付け直す
  function sync() {
    if (!cur || !el.matches(':popover-open')) return;
    const fresh = opener(cur.key);
    if (!fresh) { el.hidePopover(); return; } // 図から消えた（絞り込み・畳んだ）
    if (fresh !== src) { unmark(); mark(fresh); }
    paint();
  }

  // 吹き出しから別の場所へ飛ぶ: 閉じ、種類の絞り込みで隠れていれば外してから、カードを開いて少し強調する
  function jumpFromPop(id) {
    el.hidePopover();
    if (!jumpTarget(id) && state.kind) setKind('');
    jumpToItem(id);
  }

  return { toggle, show, openKey, sync, isOpen: (key) => Boolean(cur && cur.key === key && el.matches(':popover-open')) };
})();
const syncWorkerPop = () => wpop.sync();
