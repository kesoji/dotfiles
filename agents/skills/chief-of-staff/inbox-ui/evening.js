// 「おはよう」のカードの下の「おつかれ」のカード（#sec-evening）。1枚のカードが、その日のうちに3つの姿に変わる:
//   1. おつかれ       平日の 17:00 から、今日の「今日のまとめ」がまだ無く、「おつかれ」も送っていない。押すと決まった CoS に「おつかれ」の指示（intent: evening）を送る
//   2. まとめています… 今日「おつかれ」を送り、CoS（か裏の実行）がまだ今日のまとめ（kind: evening）を返していない
//   3. 今日のまとめ   一言（praise）・数字（件数・突発・工数の目安・稼働の目安・前の日や週との比べ）・分類ごとの帯・
//                    段（今日やったこと・明日に持ち越す）。行は読むだけ（片付けは無い）。行ごとに「対応する」と FB だけ。
//                    「読んだ」（POST /api/items/:id/read）でカードを閉じ、そのあとは「済んだもの」の1行になる（app.js の render）
// 自動（cos.json の periodic の at）で先に出た日は、1 を飛ばして 3 から出る。週末は 1 を出さない（まとめが届いていれば出す）。
// 宛先の CoS は、前に選んだもの（localStorage）→ cos-hub → CoS が1つならそれ（朝のカードとは別に覚える）。
// 工数（hours）は CoS が Slack の時刻・セッションの記録から推定した目安。画面でも必ず「目安」と書く。
// morning.js の関数（mdJa・lineMsgs・lineFbs・lineActs）と app.js の関数（h・state・api・refresh・showError・chiefTag・inline・ago・load・save・openMessageModal）を使う。
'use strict';

const EVENING_DEFAULT = 'cos-hub';
const EVENING_TO_KEY = 'cos-inbox-evening-to';
const EVENING_SKIP_KEY = 'cos-inbox-evening-skip'; // 「今日は出さない」を押した日
const EVENING_FROM_HOUR = 17; // 「おつかれ」のカードを出し始める時刻（平日）
const EVENING_SHOW = 8; // 「今日やったこと」で畳まずに出す行の数
const EVENING_KIND = { adhoc: '突発', planned: '予定' };
const eveningUi = { sending: false, reading: false, openMore: false, sig: '' };

function eveningTarget() {
  const saved = load(EVENING_TO_KEY);
  return state.chiefs.find((c) => c.name === saved) || state.chiefs.find((c) => c.name === EVENING_DEFAULT) || (state.chiefs.length === 1 ? state.chiefs[0] : null);
}

// 今日のまとめ（新しいもの）と、まだまとめが返っていない今日の「おつかれ」
function eveningNow(today = morningToday()) {
  const items = state.items;
  const evening = items.filter((x) => x.kind === 'evening' && x.status !== 'withdrawn' && x.evening && (x.evening.day || dayOf(x.createdAt)) === today)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] || null;
  const asked = items.filter((m) => m.kind === 'message' && m.intent === 'evening' && m.status !== 'withdrawn' && dayOf(m.createdAt) === today
    && !items.some((x) => x.kind === 'evening' && x.replyTo === m.id && x.status !== 'withdrawn'))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] || null;
  return { evening, asked };
}

async function sayEvening(target) {
  if (eveningUi.sending || !target) return;
  eveningUi.sending = true;
  paintEvening(true);
  try {
    await api('POST', '/api/messages', { to: target.dir, text: 'おつかれ', intent: 'evening' });
  } catch (e) {
    showError(e.message);
  } finally {
    eveningUi.sending = false;
    await refresh();
  }
}

async function readEvening(item) {
  if (eveningUi.reading) return;
  eveningUi.reading = true;
  paintEvening(true);
  try {
    await api('POST', `/api/items/${encodeURIComponent(item.id)}/read`, {});
  } catch (e) {
    showError(e.message);
  } finally {
    eveningUi.reading = false;
    await refresh();
  }
}

const fmtHours = (n) => `${Math.round(n * 100) / 100}h`;
const eveningSectionTitle = (item, l) => (item.evening.sections.find((s) => s.lines.some((x) => x.id === l.id)) || {}).title || '';

function eveningQuote(item, l, extra) {
  return h('blockquote', { class: 'rm-quote' },
    h('p', { class: 'rm-qhead' }, `今日のまとめ・${eveningSectionTitle(item, l)}`),
    h('p', { class: 'rm-qbody', text: `${l.text}${l.note ? `\n${l.note}` : ''}` }),
    extra);
}

// 行への FB（工数の目安が違う・分類が違う・これは数えなくていい など）。まとめを出した CoS への指示（briefLine 付き）
function openEveningFb(item, l) {
  const fbs = lineFbs(item, l);
  openMessageModal({
    key: `evening-fb:${item.id}/${l.id}`, heading: 'この行について CoS に伝える', chief: item.chief, note: '今日のまとめの行への FB',
    quote: eveningQuote(item, l, fbs.length ? h('p', { class: 'rm-qbody', text: `この行に送った FB ${fbs.length} 件（最後: ${ago(fbs[fbs.length - 1].createdAt)}）` }) : null),
    placeholder: '例: これは 2h くらい・これは突発じゃない・数えなくていい（Enter で送る・Shift+Enter で改行）', label: '今日のまとめの行への FB',
    extra: { briefLine: { item: item.id, line: l.id } },
  });
}

// 「対応する」（明日に持ち越すもの・やり残しを CoS に回す）。intent: act
function openEveningAct(item, l) {
  const acts = lineActs(item, l);
  const last = acts[acts.length - 1];
  openMessageModal({
    key: `evening-act:${item.id}/${l.id}`, heading: 'この行に対応する', chief: item.chief, note: '今日のまとめの行への対応の依頼',
    quote: eveningQuote(item, l, last ? h('p', { class: 'rm-qbody', text: `この行はもう「対応する」に回した（${ago(last.createdAt)}）` }) : null),
    placeholder: '一言（任意）: 例: 明日の朝いちばんに・TODO に足しておいて（Enter で送る・Shift+Enter で改行）', label: '今日のまとめの行に対応する',
    extra: { briefLine: { item: item.id, line: l.id }, intent: 'act' }, allowEmpty: true, sendLabel: '対応する',
  });
}

function eveningLineEl(item, l, section) {
  const tags = section === 'done' ? [
    l.kind ? h('span', { class: `el-kind k-${l.kind}`, text: EVENING_KIND[l.kind] || l.kind }) : null,
    l.category ? h('span', { class: 'el-cat', text: l.category }) : null,
  ].filter(Boolean) : [];
  const acts = lineActs(item, l);
  const fbs = lineFbs(item, l);
  const links = [
    l.via ? h('span', { class: 'el-via', text: `経路: ${l.via}` }) : null,
    l.link || l.slack ? h('a', { class: 'bl-link', href: l.link || l.slack, target: '_blank', rel: 'noopener', text: l.channel === 'mail' ? 'メールで開く' : 'Slack で開く' }) : null,
    l.task ? (/^https?:/.test(l.task) ? h('a', { class: 'bl-link', href: l.task, target: '_blank', rel: 'noopener', text: 'タスクを開く' }) : h('span', { class: 'bl-todo', title: 'タスクリストに載せた行', text: `☑ ${l.task}` })) : null,
    l.todo ? h('span', { class: 'bl-todo', title: `TODO の行「${l.todo.title || l.todo.id}」`, text: '☑ TODO' }) : null,
    h('button', { class: `bl-go${acts.length ? ' has' : ''}`, type: 'button', 'aria-label': `この行に対応する: ${l.text}`, title: acts.length ? 'この行は「対応する」に回した。押すと続けて頼める' : 'この行に対応したい（CoS が TODO に足す・作業セッションを立てる・やることにする のどれかで受ける）', onclick: () => openEveningAct(item, l) },
      acts.length ? '→ 対応に回した' : '対応する', acts.some((m) => m.status === 'open') ? h('span', { class: 'bl-fb-unread', 'aria-hidden': 'true' }) : null),
    h('button', { class: `bl-fb${fbs.length ? ' has' : ''}`, type: 'button', 'aria-label': `この行について CoS に伝える: ${l.text}${fbs.length ? `（送った FB ${fbs.length} 件）` : ''}`, title: 'この行について CoS に伝える（工数の目安・分類が違う など）', onclick: () => openEveningFb(item, l) },
      h('i', { class: 'bubble', 'aria-hidden': 'true' }), fbs.length ? h('b', { text: String(fbs.length) }) : 'FB', fbs.some((m) => m.status === 'open') ? h('span', { class: 'bl-fb-unread', 'aria-hidden': 'true' }) : null),
  ].filter(Boolean);
  return h('li', { class: 'bl el', 'data-acting': acts.length ? '1' : null },
    h('div', { class: 'bl-main' },
      h('p', { class: 'bl-text' }, ...tags, h('span', {}, inline(l.text, null))),
      l.note ? h('p', { class: 'bl-note' }, inline(l.note, null)) : null,
      h('p', { class: 'bl-links' }, links)),
    typeof l.hours === 'number' ? h('span', { class: 'el-hours', title: '工数の目安（CoS の推定）', text: `目安 ${fmtHours(l.hours)}` }) : h('span', {}));
}

function eveningSection(item, s) {
  const lines = s.lines || [];
  const many = s.key === 'done' && lines.length > EVENING_SHOW;
  const shown = many ? lines.slice(0, EVENING_SHOW - 1) : lines;
  const rest = lines.slice(shown.length);
  const more = rest.length ? h('details', { class: 'bs-more', open: eveningUi.openMore },
    h('summary', { text: `ほか ${rest.length} 件` }),
    h('ul', { class: 'bl-list' }, rest.map((l) => eveningLineEl(item, l, s.key)))) : null;
  if (more) more.addEventListener('toggle', () => { eveningUi.openMore = more.open; });
  return h('section', { class: 'bs', 'data-key': s.key },
    h('h3', { class: 'bs-title' }, s.title, h('span', { class: 'bs-n', text: lines.length ? `${lines.length}件` : '' })),
    lines.length ? h('ul', { class: 'bl-list' }, shown.map((l) => eveningLineEl(item, l, s.key))) : h('p', { class: 'bs-none', text: 'なし' }),
    more);
}

// 前の日・週の平均との比べ（「前の日 3件・2h」）
function eveningCompare(st) {
  const one = (label, c) => (c ? `${label} ${[c.count != null ? `${c.count}件` : null, c.hours != null ? fmtHours(c.hours) : null].filter(Boolean).join('・')}` : null);
  return [one('前の日', st.prevDay), one('週の平均', st.weekAvg)].filter(Boolean).join(' ／ ');
}

// 数字の段: 件数・突発・工数の目安・稼働の目安と、分類ごとの帯（工数の目安があれば時間、無ければ件数の割合）
function eveningStatsEl(item) {
  const st = item.evening.stats || {};
  const tile = (label, value, sub, title) => h('div', { class: 'es-tile', title: title || '' }, h('span', { class: 'es-label', text: label }), h('b', { class: 'es-value', text: value }), sub ? h('small', { text: sub }) : null);
  const tiles = [
    tile('やったこと', `${st.count || 0}件`),
    tile('突発', `${st.adhoc || 0}件`, st.adhocRatio != null ? `${Math.round(st.adhocRatio * 100)}%` : null),
    st.hours != null ? tile('工数の目安', fmtHours(st.hours), null, '行ごとの工数の目安（CoS の推定）の合計') : null,
    st.activeHours != null ? tile('稼働の目安', fmtHours(st.activeHours), null, 'Slack の時刻・セッションの記録から推定した、手を動かしていた時間') : null,
  ].filter(Boolean);
  const cats = Object.entries(st.byCategory || {});
  const byHours = cats.some(([, c]) => c.hours > 0);
  const total = cats.reduce((a, [, c]) => a + (byHours ? c.hours : c.count), 0);
  const bar = total > 0 && cats.length > 1 ? h('div', { class: 'es-cats' },
    h('div', { class: 'es-bar', role: 'img', 'aria-label': `分類ごとの${byHours ? '工数の目安' : '件数'}: ${cats.map(([k, c]) => `${k} ${byHours ? fmtHours(c.hours) : `${c.count}件`}`).join('、')}` },
      cats.map(([k, c], i) => h('i', { class: `c${i % 6}`, style: `flex-grow:${byHours ? c.hours : c.count}`, title: `${k} ${byHours ? fmtHours(c.hours) : `${c.count}件`}` }))),
    h('ul', { class: 'es-legend' }, cats.map(([k, c], i) => h('li', {}, h('i', { class: `c${i % 6}`, 'aria-hidden': 'true' }), `${k} `, h('small', { text: byHours ? `${fmtHours(c.hours)}・${c.count}件` : `${c.count}件` }))))) : null;
  const cmp = eveningCompare(st);
  return h('div', { class: 'es' },
    h('div', { class: 'es-tiles' }, tiles),
    bar,
    cmp || st.note ? h('p', { class: 'es-note' }, cmp, cmp && st.note ? ' ・ ' : '', st.note ? inline(st.note, null) : null) : null,
    st.hours != null || st.activeHours != null ? h('p', { class: 'es-foot', text: '時間はどれも目安（CoS が Slack の時刻と Claude のセッションの記録から推定）' }) : null);
}

// まとめの中身。一番上のカードと「済んだもの」の1行（app.js の row）が使う
function eveningBodyEl(item, inCard = false) {
  const e = item.evening;
  const parts = [
    e.praise ? h('p', { class: 'ec-praise' }, h('span', { class: 'ec-star', 'aria-hidden': 'true', text: '★' }), inline(e.praise, null)) : null,
    e.summary ? h('p', { class: 'mc-summary' }, inline(e.summary, null)) : null,
    eveningStatsEl(item),
    h('div', { class: 'bs-grid' }, e.sections.map((s) => eveningSection(item, s))),
  ];
  return inCard ? parts : h('div', { class: 'morning evening brief-row' }, ...parts);
}

// 「済んだもの」の1行の右の文（「5件・目安 4h」）
function eveningDoneText(item) {
  const st = item.evening.stats || {};
  return [`${st.count || 0}件`, st.hours != null ? `目安 ${fmtHours(st.hours)}` : null].filter(Boolean).join('・');
}

function eveningCard(item, today) {
  const day = item.evening.day || today;
  return h('div', { class: 'mc mc-brief mc-evening' },
    h('header', { class: 'mc-head' },
      h('h2', { class: 'mc-title' }, '今日のまとめ ', h('small', { text: mdJa(day) }),
        h('span', { class: 'mc-from' }, chiefTag(item.chief.name), h('small', { text: ` ${ago(item.createdAt)}` }))),
      h('button', { class: 'btn mc-read', type: 'button', disabled: eveningUi.reading, text: eveningUi.reading ? '閉じています…' : '読んだ', title: '読んだ印を付けてカードを閉じる（「済んだもの」に残る）', onclick: () => readEvening(item) })),
    ...eveningBodyEl(item, true));
}

function otsukareCard(target, today) {
  const sel = h('select', { class: 'mc-to', 'aria-label': '「おつかれ」を送る CoS', onchange: () => { save(EVENING_TO_KEY, sel.value); paintEvening(true); } },
    target ? null : h('option', { value: '', text: '宛先を選ぶ…' }),
    state.chiefs.map((c) => h('option', { value: c.name, text: c.name, selected: target && c.name === target.name })));
  const sleeping = target && !(target.watch && target.watch.alive);
  return h('div', { class: 'mc mc-hello' },
    h('div', { class: 'mc-sun mc-moon', 'aria-hidden': 'true' }),
    h('div', { class: 'mc-text' },
      h('h2', { class: 'mc-title', text: '今日もおつかれさまでした' }),
      h('p', { class: 'mc-sub', text: `今日やったこと（突発も）を ${target ? target.name : 'CoS'} が拾い、タスクリストに済で載せ、工数の目安と一緒に1枚にまとめます。` }),
      sleeping ? h('p', { class: 'mc-warn', text: `${target.name} は見張り（cos watch）を張っていません。次に見張りを張ったときに届きます。` }) : null),
    h('button', { class: 'btn primary mc-go', type: 'button', disabled: !target || eveningUi.sending, onclick: () => sayEvening(target), text: eveningUi.sending ? '送っています…' : 'おつかれ' }),
    h('p', { class: 'mc-foot' }, '宛先 ', sel, ' ・ ',
      h('button', { class: 'mc-skip', type: 'button', text: '今日は出さない', title: 'このカードを今日は隠す（明日の夕方にまた出る）', onclick: () => { save(EVENING_SKIP_KEY, today); paintEvening(true); } })));
}

function eveningWaitCard(m) {
  const target = state.chiefs.find((c) => c.dir === m.chief.dir) || null;
  const sleeping = target && !(target.watch && target.watch.alive);
  const text = m.status === 'open' ? `${m.chief.name} はまだ読んでいません（${ago(m.createdAt) === 'たった今' ? 'いま送った' : `${ago(m.createdAt)}に送った`}）` : `${m.chief.name} が読みました。今日の記録を集めています（${ago(m.readAt || m.createdAt)}に読んだ）`;
  return h('div', { class: 'mc mc-wait', 'aria-live': 'polite' },
    h('span', { class: 'mc-spin', 'aria-hidden': 'true' }),
    h('div', { class: 'mc-text' },
      h('h2', { class: 'mc-title', text: 'まとめています…' }),
      h('p', { class: 'mc-sub', text }),
      sleeping && m.status === 'open' ? h('p', { class: 'mc-warn', text: `${m.chief.name} は見張り（cos watch）を張っていません。次に見張りを張ったときに届きます。` }) : null));
}

// 描く。force でなければ、中身が変わったときだけ作り直す
function paintEvening(force = false) {
  const el = document.getElementById('sec-evening');
  if (!el) return;
  const today = morningToday();
  const { evening, asked } = eveningNow(today);
  const target = eveningTarget();
  const now = new Date();
  const weekday = now.getDay() >= 1 && now.getDay() <= 5;
  const skipped = load(EVENING_SKIP_KEY) === today && !evening && !asked;
  const early = !(weekday && now.getHours() >= EVENING_FROM_HOUR) && !evening && !asked; // 平日の 17 時より前・週末は「おつかれ」を出さない
  const gone = Boolean(evening) && evening.status === 'read'; // 読んだ（「済んだもの」に出る。「おつかれ」も出し直さない）
  const hide = Boolean(state.kind) || skipped || early || gone || (!state.chiefs.length && !evening);
  const fbSig = evening ? state.items.filter((m) => m.kind === 'message' && m.briefLine && m.briefLine.item === evening.id).map((m) => [m.id, m.status, m.intent]) : null;
  const sig = JSON.stringify([hide, today, evening && [evening.id, evening.status, evening.evening], fbSig, asked && [asked.id, asked.status], target && [target.name, target.watch && target.watch.alive], state.chiefs.map((c) => c.name), eveningUi.sending, eveningUi.reading, Math.floor(Date.now() / 60000)]);
  if (!force && sig === eveningUi.sig) return;
  eveningUi.sig = sig;
  el.hidden = hide;
  if (hide) { el.replaceChildren(); return; }
  const card = evening ? eveningCard(evening, today) : asked ? eveningWaitCard(asked) : otsukareCard(target, today);
  const a = document.activeElement;
  const focusKey = a && el.contains(a) ? a.getAttribute('aria-label') || a.textContent : null;
  el.replaceChildren(card);
  if (focusKey) {
    const back = [...el.querySelectorAll('button, select, a')].find((b) => (b.getAttribute('aria-label') || b.textContent) === focusKey);
    if (back) back.focus({ preventScroll: true });
  }
}
