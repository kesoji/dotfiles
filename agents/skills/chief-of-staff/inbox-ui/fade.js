// 既読になった「読むだけ」を、すぐには消さず、少しずつ薄くしてから消す（画面の表示だけ。項目の status には触らない）。
//   読んでいる（行が開いていて、焦点がその行にある）あいだ: FADE.readMs かけて不透明度 1 → FADE.readMin へ。読めなくなるほど薄くしない。
//   焦点が外れた（行を閉じた・別の行を押した・画面の外を押した・窓の焦点が外れた）: そこから FADE.awayMs かけて 0 へ。0 になったら高さを畳んで消す。
//   薄くなっている途中で開き直す・焦点を戻すと、元の濃さに戻して「読んでいる」からやり直す。
//   この画面で開いていないまま既読になったもの（CLI・ほかの端末・スレッドの続き）は、最初から「焦点が外れた」で薄くなる。
//   prefers-reduced-motion のときは動かさない（読んでいるあいだは readMin、外れたら awayDim のまま awayMs 置いて消す）。
// 消えたものは「済んだもの」の一覧に出る（app.js の render）。
// 全部の行を片付けた今朝のまとめ（kind: brief。サーバーが read にする）も同じ動きで消す。行は一番上の「今朝の分は終わり ✓」の1行（details.mc-done・morning.js）。
//   この画面で片付け終えた・この画面を開いているあいだに片付いた状態で届いたもの（行が無い日のまとめ）は、外れた扱いで薄くし始める。
//   薄くなっている途中で行を「戻す」と（status が open に戻る）、薄さを捨てて元のカードに戻す。
// 時刻からの計算（fadeTrack）は DOM に触らない。自己テスト（scripts/inbox.mjs）が同じ関数を読んで試す。
'use strict';

const FADE = {
  readMs: 3 * 60000, // 読んでいるあいだに readMin まで薄くなる時間
  readMin: 0.6, // 読んでいるあいだの下限
  awayMs: 25000, // 焦点が外れてから消えるまで
  collapseMs: 320, // 消えるときに高さを畳む時間
  backMs: 200, // 開き直したときに元の濃さへ戻る時間
  awayDim: 0.4, // 動かさない設定のときの、外れてから消えるまでの濃さ
};

// entry: { phase: 'reading' | 'away', at: 始めた時刻（ms）, from: away を始めたときの濃さ }
// → { opacity: いまの濃さ, to: 向かう濃さ, ms: 残りの時間, done: 消してよい }
function fadeTrack(entry, now, reduced = false) {
  const p = (ms) => Math.min(1, Math.max(0, (now - entry.at) / ms));
  if (entry.phase === 'reading') {
    if (reduced) return { opacity: FADE.readMin, to: FADE.readMin, ms: 0, done: false };
    const k = p(FADE.readMs);
    return { opacity: 1 - (1 - FADE.readMin) * k, to: FADE.readMin, ms: FADE.readMs * (1 - k), done: false };
  }
  const k = p(FADE.awayMs);
  if (reduced) return { opacity: FADE.awayDim, to: FADE.awayDim, ms: FADE.awayMs * (1 - k), done: k >= 1 };
  const from = entry.from ?? 1;
  return { opacity: from * (1 - k), to: 0, ms: FADE.awayMs * (1 - k), done: k >= 1 };
}

// いまの濃さ cur から t（fadeTrack の返り値）へ向かうアニメーションのコマと長さ。濃さが離れていれば、先に backMs で t.opacity へ戻す。
// offset は 0〜1 に収める（外れると el.animate が投げ、一覧の描画ごと止まる）。残り 0ms（3分より長く開いていた行の描き直し）では戻しのコマを入れない。
function fadeFrames(t, cur) {
  const back = Math.abs(cur - t.opacity) > 0.02 ? FADE.backMs : 0;
  const total = Math.max(1, t.ms + back);
  const frames = back ? [{ opacity: cur }, { opacity: t.opacity, offset: Math.min(1, back / total) }, { opacity: t.to }] : [{ opacity: t.opacity }, { opacity: t.to }];
  return { frames, total };
}

// 画面の側。kept（Set）に、薄くなっている途中の id を持つ（app.js の state.kept。列・スレッドはこれを見て行を残す）。
//   elOf(id)  → その項目の1行（details.row）か null
//   onDrop(id) → 消えたあと（描き直す）
const FADE_KINDS = ['tell', 'brief']; // 薄くしてから消す種類
function makeFader({ kept, elOf, onDrop }) {
  const entries = new Map(); // id → { phase, at, from, timer }
  const seenOpen = new Set(); // この画面で未読として見た id（読み込んだときにもう既読のものは薄くしない）
  const known = new Set(); // 一度でも scan で見た id（今朝のまとめが既読で届いたかを見分ける）
  let scanned = false; // 最初の scan（読み込んだときの項目）を済ませたか
  let resume = null; // 窓の焦点が外れたときに読んでいた id（戻ったら読んでいるに戻す）
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  function paint(id) {
    const el = elOf(id);
    if (el) paintEl(el, id);
  }
  // 行に、いまの濃さと向かう先を付ける（Web Animations）。描き直しで行が作り直されても、時刻から同じところを続ける。
  function paintEl(el, id) {
    const e = entries.get(id);
    if (!e) {
      if (el._fade) { el._fade.cancel(); el._fade = null; }
      delete el.dataset.fade;
      return;
    }
    const sig = `${e.phase}:${e.at}`;
    el.dataset.fade = e.phase;
    if (el._fadeSig === sig && el._fade) return; // 同じ段の途中（動いているまま）
    el._fadeSig = sig;
    const t = fadeTrack(e, Date.now(), reduced());
    const cur = el._fade ? Number(getComputedStyle(el).opacity) : t.opacity;
    if (el._fade) el._fade.cancel();
    if (reduced()) { el._fade = el.animate([{ opacity: t.opacity }, { opacity: t.opacity }], { duration: 1, fill: 'forwards' }); return; }
    const { frames, total } = fadeFrames(t, cur);
    el._fade = el.animate(frames, { duration: total, easing: 'linear', fill: 'forwards' });
  }

  function set(id, phase, from) {
    const old = entries.get(id);
    if (old) clearTimeout(old.timer);
    const e = { phase, at: Date.now(), from };
    entries.set(id, e);
    kept.add(id);
    if (phase === 'away') e.timer = setTimeout(() => collapse(id), FADE.awayMs);
    paint(id);
  }
  const opacityNow = (id) => { const e = entries.get(id); return e ? fadeTrack(e, Date.now(), reduced()).opacity : 1; };

  // 高さを畳んでから消す（下の行が跳ねないように）。行が画面に無ければそのまま消す。
  function collapse(id) {
    const el = elOf(id);
    const drop = () => { if (!entries.has(id)) return; entries.delete(id); kept.delete(id); onDrop(id); };
    if (!el || reduced() || !el.isConnected || !el.offsetHeight) { drop(); return; }
    if (el._fade) { el._fade.cancel(); el._fade = null; }
    const gap = parseFloat(getComputedStyle(el.parentElement).rowGap) || 0; // 並びの間隔（grid の gap）も一緒に詰める
    const edge = el.previousElementSibling ? 'marginTop' : 'marginBottom';
    const cs = getComputedStyle(el);
    el.style.overflow = 'hidden';
    el.animate([
      { height: `${el.offsetHeight}px`, opacity: 0, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, borderTopWidth: cs.borderTopWidth, borderBottomWidth: cs.borderBottomWidth, [edge]: '0px' },
      { height: '0px', opacity: 0, paddingTop: '0px', paddingBottom: '0px', borderTopWidth: '0px', borderBottomWidth: '0px', [edge]: `${-gap}px` },
    ], { duration: FADE.collapseMs, easing: 'ease', fill: 'forwards' }).finished.then(drop, drop);
  }

  const readingIds = () => [...entries].filter(([, e]) => e.phase === 'reading').map(([id]) => id);
  const fader = {
    has: (id) => entries.has(id),
    // 行を開いた・焦点を戻した: 読んでいる（途中なら元の濃さに戻す）。ほかに読んでいる行があれば、それは外れた扱い
    read(id) {
      for (const other of readingIds()) if (other !== id) fader.away(other);
      const e = entries.get(id);
      if (e && e.phase === 'reading') return;
      set(id, 'reading');
    },
    // 焦点が外れた: いまの濃さから消えるまで
    away(id) {
      const e = entries.get(id);
      if (!e || e.phase === 'away') return;
      set(id, 'away', opacityNow(id));
    },
    // 描き直しのたびに: 未読を覚え、この画面で開かないまま既読になったものを、外れた扱いで薄くし始める
    scan(items) {
      for (const x of items) {
        if (!FADE_KINDS.includes(x.kind)) continue;
        const fresh = scanned && !known.has(x.id);
        known.add(x.id);
        if (x.status === 'open') {
          seenOpen.add(x.id);
          if (entries.has(x.id)) fader.forget(x.id); // 未読に戻った（今朝のまとめの行を戻した）
          continue;
        }
        if (!seenOpen.delete(x.id) && !(fresh && x.kind === 'brief')) continue;
        if (x.status === 'read' && !entries.has(x.id)) set(x.id, 'away', 1);
      }
      if (items.length) scanned = true;
    },
    // 薄くするのをやめて元の濃さに戻す（消さない）
    forget(id) {
      const e = entries.get(id);
      if (!e) return;
      clearTimeout(e.timer);
      entries.delete(id);
      kept.delete(id);
      const el = elOf(id);
      if (el) paintEl(el, id);
    },
    paintEl,
  };

  // 焦点の出入り。返事のモーダル（dialog）の中の操作は、行から外れた扱いにしない（その行への返事を書いている）
  const rowIdOf = (t) => { const r = t instanceof Element ? t.closest('details.row, details.mc-done') : null; return r && r.id.startsWith('item-') ? r.id.slice(5) : null; };
  const onInside = (e) => {
    if (e.target instanceof Element && e.target.closest('dialog')) return;
    const id = rowIdOf(e.target);
    for (const other of readingIds()) if (other !== id) fader.away(other);
    const el = id && elOf(id);
    if (id && entries.has(id) && el && el.open) fader.read(id);
  };
  document.addEventListener('pointerdown', onInside, true);
  document.addEventListener('focusin', onInside, true);
  const leave = () => { const r = readingIds(); if (r.length) resume = r[0]; for (const id of r) fader.away(id); };
  const back = () => {
    const id = resume;
    resume = null;
    const el = id && elOf(id);
    if (id && entries.has(id) && el && el.open) fader.read(id);
  };
  window.addEventListener('blur', leave);
  window.addEventListener('focus', back);
  document.addEventListener('visibilitychange', () => (document.hidden ? leave() : back()));
  return fader;
}
