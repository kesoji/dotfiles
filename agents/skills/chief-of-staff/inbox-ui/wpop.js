// 構成図の作業セッション（箱と右の詳細の1行＝ボタン）を押したときのポップアップ。その作業セッションに結びついた受け箱の項目を、その場で返事できるように出す。
// 結びつき: 同じ CoS（chief.dir）で worker がその作業セッションの ID の、未対応の要返事・確認依頼・やること。無ければ「作業セッションの質問」のカード（wq.js）。
// カードは app.js の askCard・reviewCard・todoCard・wqCard を inPop 付きで呼んで作る（描き方・答えの送り方は列と同じ。id は付けない・最初から開いて出す）。
// 答えを送ったら、画面の自動更新（refresh → render → syncWorkerPop）で項目が片付き、ポップアップに「送りました」が出る。
// ポップアップは HTML の popover 属性（Esc・外側を押すと閉じる）。広い幅は CSS anchor positioning で押した行の下に、狭い幅は画面下からのシート（style.css の「ポップアップ」）。
// 開閉は履歴に積まない（戻る・進むは絞り込みだけ）。
'use strict';

const normDir = (d) => String(d || '').replace(/\/+$/, '');
const wpopKey = (c, w) => `${normDir(c.dir)}#${w.id}`; // 行の data-wkey（CoS の dir と作業セッションの ID）

const wpop = (() => {
  const head = h('div', { class: 'wp-head' });
  const sum = h('div', { class: 'wp-sum' }); // 報告書の要約（CoS の報告を待たずに結果を読む）と CoS の報告待ち
  let sumSig = '';
  const notice = h('p', { class: 'wp-sent', role: 'status', hidden: true });
  const list = h('div', { class: 'wp-list', id: 'wpop-list' });
  const foot = h('div', { class: 'wp-foot' });
  const el = h('div', { class: 'wpop', id: 'wpop', popover: 'auto', role: 'dialog', 'aria-labelledby': 'wpop-title' }, head, sum, notice, list, foot);
  document.body.append(el);
  let cur = null; // { key, shown: Set<項目の id>, sent: [文] }
  let src = null; // 開いた行（ボタン）
  // 開いている行をもう一度押すと、ブラウザが pointerdown／pointerup で外側のクリックとして先に閉じ、その後の click で開き直してしまう（source が効かないとき）。
  // pointerdown の時点で開いていた行を覚え、その行の click なら閉じたままにする
  let pressedOpen = '';
  document.addEventListener('pointerdown', (e) => {
    const row = e.target instanceof Element ? e.target.closest('.lb-row') : null;
    pressedOpen = row && cur && el.matches(':popover-open') && row.dataset.wkey === cur.key ? cur.key : '';
  }, true);
  // 閉じる処理は beforetoggle（同期）で。toggle は後から非同期に来るので、同じ行のクリックより遅れる
  el.addEventListener('beforetoggle', (e) => {
    if (e.newState !== 'closed') return;
    cur = null;
    sumSig = '';
    if (src) { src.classList.remove('wp-src'); src.setAttribute('aria-expanded', 'false'); }
  });
  el.addEventListener('toggle', (e) => { if (e.newState === 'closed' && !cur) reconcile(list, [], () => null, () => ''); });

  // いまの state から、その作業セッションと結びついた項目を集める
  function find(key) {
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
    const f = find(cur.key);
    if (!f) { el.hidePopover(); return; }
    const { c, w, items, wq, tells } = f;
    const k = workerKind(w) || 'idle';
    head.replaceChildren(
      h('div', { class: 'wp-titles' },
        h('p', { class: 'wp-who' }, chiefTag(c.name), h('b', { text: ` / ${w.id}` }), w.label && w.label !== w.id ? `「${w.label}」` : null),
        h('h3', { id: 'wpop-title', class: 'wp-title', text: w.title || w.label || w.id }),
        h('p', { class: `wp-state k-${k}` }, h('i', { class: 'led', 'aria-hidden': 'true' }), `${KIND_STATUS_JA[k]}・${workerStateText(w, { pending: false })}`)),
      h('button', { class: 'wp-x', type: 'button', 'aria-label': '閉じる', title: '閉じる（Esc）', text: '×', onclick: () => el.hidePopover() }));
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
    foot.replaceChildren(...[
      // CoS の報告待ちのあいだは「手の要る件はありません」を出さない（放っておいてよいと読めるので）
      entries.length || w.reportPending != null ? null : h('p', { class: 'wp-none', text: '手の要る件はありません。' }),
      tells.length ? h('div', { class: 'wp-tells' }, h('span', { class: 'wp-l', text: '読むだけ:' }),
        tells.map((x) => h('button', { class: 'jump', type: 'button', text: `${x.title} ↓`, title: '下の列で開く（開くと既読）', onclick: () => jumpFromPop(x.id) }))) : null,
      entries.length || tells.length || w.reportPending != null ? null : h('p', { class: 'wp-l', text: '下の列にも、この作業セッションの項目はありません。' })].filter(Boolean));
  }

  // 報告書の要約（完了・中断・質問は「## 要約」、進行中は「## 進捗」の最後の数行）・CoS の報告待ち・報告書の全文へのリンク。
  // 中身が変わったときだけ作り直す（開いた要約が自動更新で閉じないように）
  function paintSummary(c, w) {
    const pend = pendingText(w);
    const sig = JSON.stringify([cur.key, w.summary || '', pend, Boolean(w.reportPath)]);
    if (sig === sumSig) return;
    sumSig = sig;
    sum.replaceChildren(...[
      pend ? h('p', { class: 'wp-pending', role: 'status', text: `${pend}。報告書は「完了」ですが、CoS はまだ受け箱にこの結果を出していません。` }) : null,
      w.summary ? bodyBlock({ id: `wsum:${cur.key}`, body: w.summary, repo: null }) : null,
      w.reportPath ? h('a', { class: 'wp-full', href: reportHref(c, w), target: '_blank', rel: 'noopener noreferrer', text: '報告書の全文を開く' }) : null,
    ].filter(Boolean));
    sum.hidden = !sum.childElementCount;
  }

  // カードの頭に「列で見る」（下の列のそのカードへ飛んで開く）
  function withJump(card, id) {
    const meta = card.querySelector('.meta');
    const btn = h('button', { class: 'jump wp-jump', type: 'button', text: '列で見る ↓', title: '下の列のこのカードへ移って開く', onclick: (e) => { e.preventDefault(); e.stopPropagation(); jumpFromPop(id); } });
    if (meta) meta.append(btn); else card.prepend(btn);
    return card;
  }

  function toggle(btn, c, w) {
    const key = wpopKey(c, w);
    const isOpen = el.matches(':popover-open');
    if (isOpen && cur && cur.key === key) { el.hidePopover(); return; }
    const wasOpen = pressedOpen === key;
    pressedOpen = '';
    if (!isOpen && wasOpen) return; // この行を押したときに、外側のクリックとして閉じたところ
    if (isOpen) el.hidePopover(); // 別の行へ移る: 開き直して、押した行を新しい起点にする
    src = btn;
    btn.classList.add('wp-src'); // anchor-name はこのクラスに付ける（style.css）
    btn.setAttribute('aria-expanded', 'true');
    cur = { key, shown: new Set(), sent: [] };
    reconcile(list, [], () => null, () => '');
    paint();
    try { el.showPopover({ source: btn }); } catch { el.showPopover(); }
    const first = el.querySelector('.wp-list input[type=radio], .wp-list textarea') || el.querySelector('.wp-x'); // 選択肢か入力欄へ（無ければ閉じる）
    if (first && !matchMedia('(hover: none)').matches) first.focus({ preventScroll: true });
  }

  // 描き直しのたび（render の後）: 開いていれば中身を今の state に合わせ、作り直された行に印を付け直す
  function sync() {
    if (!cur || !el.matches(':popover-open')) return;
    const fresh = document.querySelector(`.lb-row[data-wkey="${CSS.escape(cur.key)}"]`);
    if (fresh && fresh !== src) { if (src) src.classList.remove('wp-src'); src = fresh; src.classList.add('wp-src'); src.setAttribute('aria-expanded', 'true'); }
    if (!fresh) { el.hidePopover(); return; } // 作業セッションが図から消えた（絞り込み・閉じた）
    paint();
  }

  // 下の列へ飛ぶ: ポップアップを閉じ、種類の絞り込みで隠れていれば外してから、カードを開いて少し強調する
  function jumpFromPop(id) {
    el.hidePopover();
    if (!jumpTarget(id) && state.kind) setKind('');
    jumpToItem(id);
  }

  return { toggle, sync };
})();
const syncWorkerPop = () => wpop.sync();
