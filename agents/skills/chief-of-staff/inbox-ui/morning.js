// 画面の一番上の「おはよう」のカード（#sec-morning）。1枚のカードが、その日のうちに4つの姿に変わる:
//   1. おはよう       今日の「今朝のまとめ」がまだ無く、「おはよう」も送っていない。押すと決まった CoS に「おはよう」の指示（intent: morning）を送る
//   2. まとめています… 今日「おはよう」を送り、CoS がまだまとめ（kind: brief）を返していない
//   3. 今朝のまとめ   3つの段（今日やること・読んでおくとよいこと・返事が来た／まだ来ない）。各段は5件まで出し、残りは「ほか n 件」に畳む。
//                    行ごとに ✓ 済・⏰ あとで・✕ 要らない（POST /api/items/:id/lines/:lineId）。押した行は薄くなって段の下へ沈む
//   4. 終わり         全部の行を片付けたら「今朝の分は終わり ✓」の1行に縮む（押すと中身）。この1行は、既読の読むだけと同じく薄くなってから消え（fade.js）、
//                    そのあとは「済んだもの」の1行になる（app.js の render）。消えたあとは、その日の「おはよう」は出し直さない（カードごと隠す）
// 宛先の CoS は、前に選んだもの（localStorage）→ cos-hub → CoS が1つならそれ。カードの下の「宛先」で変えられる。
// 片付けた行は、構成図の「あなた」の今日のクリアと連続日数に数える（game.js の clearsByDay）。
// 行の「対応する」は、同じモーダルで intent: act の指示を送る。行の吹き出し（FB）は、その場のモーダル（app.js の openMessageModal）で、まとめを出した CoS への指示（briefLine 付き）を送る。行の片付けには触らない。
// app.js の関数（h・state・api・refresh・showError・chiefTag・inline・ago・load・save・openMessageModal）と game.js の dayOf を使う。
'use strict';

const MORNING_DEFAULT = 'cos-hub'; // 既定の宛先（カードの「宛先」で変えると localStorage に覚える）
const MORNING_TO_KEY = 'cos-inbox-morning-to';
const MORNING_SKIP_KEY = 'cos-inbox-morning-skip'; // 「今日は出さない」を押した日
const BRIEF_SHOW = 5; // 段ごとに出す行の数。これより多ければ (BRIEF_SHOW - 1) 件を出して残りを「ほか n 件」に畳む
const BRIEF_LATE_DAYS = 3; // 返事待ちがこの日数を過ぎたら、名前の横に赤い点
const BRIEF_ACTS = [
  { choice: 'done', icon: '✓', label: '済', title: '済にする（TODO の行に紐づいていれば、その行も済にする）' },
  { choice: 'later', icon: '⏰', label: 'あとで', title: 'あとで（明日の朝のまとめにもう一度出す）' },
  { choice: 'drop', icon: '✕', label: '要らない', title: '要らない（TODO の行に紐づいていれば、補足「要らない」で済にする）' },
];
const BRIEF_RESULT = { done: '✓ 済', later: '⏰ あとで', drop: '✕ 要らない' };
const morningUi = { sending: false, openMore: new Set(), doneOpen: false, sig: '' };

function morningToday() { return dayOf(new Date().toISOString()); }
function weekdayJa(day) { return new Intl.DateTimeFormat('ja-JP', { weekday: 'short' }).format(new Date(`${day}T12:00:00`)); }
function mdJa(day) { return `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}(${weekdayJa(day)})`; }

// 宛先の CoS（GET /api/chiefs の1件）。決まらなければ null（カードで選んでもらう）
function morningTarget() {
  const saved = load(MORNING_TO_KEY);
  return state.chiefs.find((c) => c.name === saved) || state.chiefs.find((c) => c.name === MORNING_DEFAULT) || (state.chiefs.length === 1 ? state.chiefs[0] : null);
}

// 今日のまとめ（新しいもの）と、まだまとめが返っていない今日の「おはよう」
function morningNow(today = morningToday()) {
  const items = state.items;
  const brief = items.filter((x) => x.kind === 'brief' && x.status !== 'withdrawn' && x.brief && (x.brief.day || dayOf(x.createdAt)) === today)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] || null;
  const asked = items.filter((m) => m.kind === 'message' && m.intent === 'morning' && m.status !== 'withdrawn' && dayOf(m.createdAt) === today
    && !items.some((x) => x.kind === 'brief' && x.replyTo === m.id && x.status !== 'withdrawn'))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] || null;
  return { brief, asked };
}

async function sayMorning(target) {
  if (morningUi.sending || !target) return;
  morningUi.sending = true;
  paintMorning();
  try {
    await api('POST', '/api/messages', { to: target.dir, text: 'おはよう', intent: 'morning' });
  } catch (e) {
    showError(e.message);
  } finally {
    morningUi.sending = false;
    await refresh();
  }
}

async function briefAct(item, line, choice) {
  const key = `${item.id}/${line.id}`;
  if (state.busy.has(key)) return;
  state.busy.add(key);
  paintMorning(true);
  try {
    const j = await api('POST', `/api/items/${encodeURIComponent(item.id)}/lines/${encodeURIComponent(line.id)}`, { choice });
    const r = (j.brief?.sections || []).flatMap((s) => s.lines).find((l) => l.id === line.id)?.result;
    if (r && r.todoError) showError(`片付けましたが、TODO の行は書き換えられませんでした: ${r.todoError}`);
  } catch (e) {
    showError(e.message);
  } finally {
    state.busy.delete(key);
    await refresh();
  }
}

// この行に送った FB（取り下げを除く・古い順）
function lineMsgs(item, l) {
  return state.items.filter((m) => m.kind === 'message' && m.briefLine && m.briefLine.item === item.id && m.briefLine.line === l.id && m.status !== 'withdrawn')
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}
const lineFbs = (item, l) => lineMsgs(item, l).filter((m) => m.intent !== 'act');
// この行に「対応する」で送った依頼（取り下げを除く・古い順）
const lineActs = (item, l) => lineMsgs(item, l).filter((m) => m.intent === 'act');
const sectionTitle = (item, l) => (item.brief.sections.find((s) => s.lines.some((x) => x.id === l.id)) || {}).title || '';

// 行への FB: その場のモーダル（app.js の openMessageModal＝スレッドの「返事する」と同じもの）で、まとめを出した CoS への指示として送る。
// 行の片付け（済・あとで・要らない）と、まとめの状態には触らない。
function openBriefFb(item, l) {
  const fbs = lineFbs(item, l);
  const quote = h('blockquote', { class: 'rm-quote' },
    h('p', { class: 'rm-qhead' }, `今朝のまとめ・${sectionTitle(item, l)}`),
    h('p', { class: 'rm-qbody', text: `${l.person ? `${l.person}: ` : ''}${l.text}${l.note ? `\n${l.note}` : ''}` }),
    fbs.length ? h('p', { class: 'rm-qbody', text: `この行に送った FB ${fbs.length} 件（最後: ${ago(fbs[fbs.length - 1].createdAt)}・${fbs[fbs.length - 1].status === 'open' ? 'CoS は未読' : 'CoS が読んだ'}）` }) : null);
  openMessageModal({
    key: `brief-fb:${item.id}/${l.id}`, heading: 'この行について CoS に伝える', chief: item.chief, note: '今朝のまとめの行への FB', quote,
    placeholder: '例: この種類は読まなくていい・もっと詳しく・誰に聞けばいい？（Enter で送る・Shift+Enter で改行）', label: '今朝のまとめの行への FB',
    extra: { briefLine: { item: item.id, line: l.id } },
  });
}

// 「対応する」: この行を「自分（か CoS）が動く件」に回す。まとめを出した CoS への指示（intent: act・briefLine 付き）として、一言（任意）を添えて送る。
// 行の片付け（済・あとで・要らない）には触らない（押した行は片付いていない行のまま、「対応する」に回したと分かる表示になる）。
function openBriefAct(item, l) {
  const acts = lineActs(item, l);
  const last = acts[acts.length - 1];
  const quote = h('blockquote', { class: 'rm-quote' },
    h('p', { class: 'rm-qhead' }, `今朝のまとめ・${sectionTitle(item, l)}`),
    h('p', { class: 'rm-qbody', text: `${l.person ? `${l.person}: ` : ''}${l.text}${l.note ? `\n${l.note}` : ''}` }),
    last ? h('p', { class: 'rm-qbody', text: `この行はもう「対応する」に回した（${ago(last.createdAt)}・${last.status === 'open' ? 'CoS は未読' : 'CoS が読んだ'}）` }) : null);
  openMessageModal({
    key: `brief-act:${item.id}/${l.id}`, heading: 'この行に対応する', chief: item.chief, note: '今朝のまとめの行への対応の依頼', quote,
    placeholder: '一言（任意）: 例: 返事の案を作って・作業セッションを立てて・TODO に足しておいて（Enter で送る・Shift+Enter で改行）', label: '今朝のまとめの行に対応する',
    extra: { briefLine: { item: item.id, line: l.id }, intent: 'act' }, allowEmpty: true, sendLabel: '対応する',
  });
}

// 返事待ちの日数（waitSince があればそこから数える。無ければ CoS が書いた waitDays）
function lineWaitDays(l) {
  if (l.waitSince) return Math.max(0, Math.floor((Date.now() - Date.parse(l.waitSince)) / 86400000));
  return typeof l.waitDays === 'number' ? l.waitDays : null;
}

// 行の文に書いてある受け箱の項目の id を、その項目へ移るボタンにする（文からは id を消す）。
// 別の Mac の項目は手元では「@<name>:<id>」なので、印を外した形でも探す。いまの受け箱に無い id は文のまま残す
const BRIEF_REF = /\b\d{8}-\d{4}-[a-z0-9]+(?:-[a-z0-9]+)*-[0-9a-f]{3}\b/g;
function briefRefs(text) {
  const items = [];
  const kept = String(text || '').replace(BRIEF_REF, (id) => {
    const x = state.items.find((i) => i.id === id) || state.items.find((i) => i.id.startsWith('@') && i.id.endsWith(`:${id}`));
    if (!x) return id;
    if (!items.includes(x)) items.push(x);
    return '\u0000';
  });
  if (!items.length) return { text: String(text || ''), items };
  const clean = kept
    .replace(/(?:受け箱の?\s*)?\u0000(?:\s*[・、,]\s*\u0000)*/g, '\u0000') // 「受け箱 <id>・<id>」をまとめて1つに
    .replace(/[（(]\s*\u0000\s*[）)]/g, '')
    .replace(/(^|。)\s*\u0000\s*(?:。|$)/g, '$1')
    .replace(/\s*\u0000\s*/g, '受け箱') // 文の途中（「電力は <id>」）
    .trim();
  return { text: clean, items };
}
function briefJump(x, many) {
  const label = many ? (x.title.length > 24 ? `${x.title.slice(0, 23)}…` : x.title) : '受け箱で開く';
  return h('button', { class: 'bl-link bl-jump', type: 'button', title: `受け箱の「${x.title}」へ移る`, 'aria-label': `受け箱の「${x.title}」へ移る`, text: `${label}${['withdrawn', 'answered'].includes(x.status) ? '（済み）' : ''} ↓`, onclick: () => webNotify.open({ id: x.id }) });
}

function briefLineEl(item, l) {
  const ref = briefRefs(l.note);
  const r = l.result;
  const busy = state.busy.has(`${item.id}/${l.id}`);
  const days = lineWaitDays(l);
  const late = days !== null && days > BRIEF_LATE_DAYS;
  const person = l.person ? h('span', { class: 'bl-person' + (late ? ' late' : ''), title: late ? `${BRIEF_LATE_DAYS}日を過ぎて返事を待っている` : '' },
    late ? h('i', { class: 'late-dot', 'aria-label': `${BRIEF_LATE_DAYS}日を過ぎている` }) : null, l.person, days !== null ? h('small', { text: days ? ` ${days}日` : ' 今日' }) : null) : null;
  const links = [
    ...ref.items.map((x) => briefJump(x, ref.items.length > 1)),
    l.link || l.slack ? h('a', { class: 'bl-link', href: l.link || l.slack, target: '_blank', rel: 'noopener', text: l.channel === 'mail' ? 'メールで開く' : 'Slack で開く' }) : null, // link・channel の無い古いまとめは slack
    l.draft ? h('a', { class: 'bl-link draft', href: l.draft, target: '_blank', rel: 'noopener', text: '下書きを開く' }) : null,
    l.from ? h('span', { class: 'bl-carried', title: `前のまとめ（${l.from.split('/')[0]}）で「あとで」にした行`, text: '前回のあとで' }) : null,
    l.todo ? h('span', { class: 'bl-todo', title: `TODO の行「${l.todo.title || l.todo.id}」に紐づいている（済・要らないで、その行も済になる）`, text: '☑ TODO' }) : null,
    (() => { // 「対応する」（押すとモーダル。送った後は「対応に回した」。もう一度押すと続けて書ける）
      const a = lineActs(item, l);
      const unread = a.some((m) => m.status === 'open');
      return h('button', { class: `bl-go${a.length ? ' has' : ''}`, type: 'button', 'aria-label': `この行に対応する: ${l.text}${a.length ? `（対応に回した ${a.length} 件）` : ''}`, title: a.length ? `この行は「対応する」に回した${unread ? '（CoS は未読）' : '（CoS が読んだ）'}。押すと続けて頼める` : 'この行に対応したい（CoS が TODO に足す・作業セッションを立てる・やることにする のどれかで受ける）', onclick: () => openBriefAct(item, l) },
        a.length ? '→ 対応に回した' : '対応する', unread ? h('span', { class: 'bl-fb-unread', 'aria-hidden': 'true' }) : null);
    })(),
    (() => { // FB の吹き出し（送った件数）。片付けた行にも出す
      const n = lineFbs(item, l);
      const unread = n.some((m) => m.status === 'open');
      return h('button', { class: `bl-fb${n.length ? ' has' : ''}`, type: 'button', 'aria-label': `この行について CoS に伝える: ${l.text}${n.length ? `（送った FB ${n.length} 件）` : ''}`, title: n.length ? `この行に FB を ${n.length} 件送った${unread ? '（CoS は未読あり）' : ''}。押すと続けて書ける` : 'この行について CoS に伝える（その場で書いて送る）', onclick: () => openBriefFb(item, l) },
        h('i', { class: 'bubble', 'aria-hidden': 'true' }), n.length ? h('b', { text: String(n.length) }) : 'FB', unread ? h('span', { class: 'bl-fb-unread', 'aria-hidden': 'true' }) : null);
    })(),
  ].filter(Boolean);
  const draft = l.draftText ? h('details', { class: 'bl-draft' },
    h('summary', { text: '下書きの文を見る' }),
    h('p', { class: 'bl-draft-text', text: l.draftText }),
    h('button', { class: 'btn small', type: 'button', text: 'コピー', onclick: (e) => { navigator.clipboard?.writeText(l.draftText).then(() => { e.target.textContent = 'コピーしました'; }, () => showError('コピーできませんでした')); } })) : null;
  const acts = r
    ? h('div', { class: 'bl-acts is-resolved' },
      h('span', { class: 'bl-res', 'data-choice': r.choice, text: BRIEF_RESULT[r.choice] || r.choice, title: r.todoDone ? 'TODO の行も済にした' : '' }),
      l.carriedTo ? null : h('button', { class: 'bl-undo', type: 'button', text: '戻す', disabled: busy, title: '片付けを取り消す', onclick: () => briefAct(item, l, 'undo') }))
    : h('div', { class: 'bl-acts', role: 'group', 'aria-label': '片付ける' }, BRIEF_ACTS.map((a) => h('button', {
      class: `bl-act act-${a.choice}`, type: 'button', title: a.title, 'aria-label': `${a.label}: ${l.text}`, disabled: busy, onclick: () => briefAct(item, l, a.choice),
    }, h('span', { class: 'bl-icon', 'aria-hidden': 'true', text: a.icon }), h('span', { class: 'bl-alabel', text: a.label }))));
  return h('li', { class: 'bl', 'data-result': r ? r.choice : '', 'data-acting': lineActs(item, l).length ? '1' : null, 'aria-busy': busy ? 'true' : null },
    h('div', { class: 'bl-main' },
      h('p', { class: 'bl-text' }, person, h('span', {}, inline(l.text, null))),
      ref.text ? h('p', { class: 'bl-note' }, inline(ref.text, null)) : null,
      links.length ? h('p', { class: 'bl-links' }, links) : null,
      draft),
    acts);
}

// 1つの段。片付けていない行を先に（CoS の書いた順）、片付けた行を後に（片付けた順）。BRIEF_SHOW を超えたら残りを畳む
function briefSection(item, s) {
  const open = s.lines.filter((l) => !l.result);
  const done = s.lines.filter((l) => l.result).sort((a, b) => String(a.result.at).localeCompare(String(b.result.at)));
  const all = [...open, ...done];
  const shown = all.length > BRIEF_SHOW ? all.slice(0, BRIEF_SHOW - 1) : all;
  const rest = all.slice(shown.length);
  const key = `${item.id}/${s.key}`;
  const more = rest.length ? h('details', { class: 'bs-more', open: morningUi.openMore.has(key) },
    h('summary', { text: `ほか ${rest.length} 件${rest.every((l) => l.result) ? '（片付け済み）' : ''}` }),
    h('ul', { class: 'bl-list' }, rest.map((l) => briefLineEl(item, l)))) : null;
  if (more) more.addEventListener('toggle', () => { if (more.open) morningUi.openMore.add(key); else morningUi.openMore.delete(key); });
  return h('section', { class: 'bs', 'data-key': s.key },
    h('h3', { class: 'bs-title' }, s.title, h('span', { class: 'bs-n', text: s.lines.length ? `${s.lines.length - open.length}/${s.lines.length}` : '' })),
    all.length ? h('ul', { class: 'bl-list' }, shown.map((l) => briefLineEl(item, l))) : h('p', { class: 'bs-none', text: 'なし' }),
    more);
}

function briefCounts(item) {
  const lines = (item.brief.sections || []).flatMap((s) => s.lines);
  const by = { done: 0, later: 0, drop: 0 };
  for (const l of lines) if (l.result) by[l.result.choice] = (by[l.result.choice] || 0) + 1;
  return { total: lines.length, done: lines.filter((l) => l.result).length, by };
}

function briefHead(item, c, today) {
  const day = item.brief.day || today;
  return [
    h('h2', { class: 'mc-title' }, '今朝のまとめ ', h('small', { text: mdJa(day) }),
      item.brief.weekend ? h('span', { class: 'mc-weekend', title: '月曜の朝は、金曜の夜からのぶん', text: '週末のぶん' }) : null,
      h('span', { class: 'mc-from' }, chiefTag(item.chief.name), h('small', { text: ` ${ago(item.createdAt)}` }))),
    c.total ? h('div', { class: 'mc-prog', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(c.total), 'aria-valuenow': String(c.done), 'aria-label': '片付けた行' },
      h('span', { class: 'mc-prog-text' }, `${c.total}件中 `, h('b', { text: `${c.done}件` }), ' 片付け'),
      h('span', { class: 'mc-bar' }, h('i', { style: `width:${Math.round((c.done / c.total) * 100)}%` }))) : null,
  ];
}

// まとめの中身（要約と3つの段）。一番上のカードと「済んだもの」の1行（app.js の row）が使う。済んだものの中では .morning の見た目を借りる
function briefBody(item, inCard = false) {
  const parts = [
    item.brief.summary ? h('p', { class: 'mc-summary' }, inline(item.brief.summary, null)) : null,
    h('div', { class: 'bs-grid' }, item.brief.sections.map((s) => briefSection(item, s))),
  ];
  return inCard ? parts : h('div', { class: 'morning brief-row' }, ...parts);
}

// 片付けの内訳（「済 5・あとで 2」）。行が無いまとめは「出すものなし」
function briefDoneText(item) {
  const c = briefCounts(item);
  if (!c.total) return '出すものなし';
  return [c.by.done ? `済 ${c.by.done}` : null, c.by.later ? `あとで ${c.by.later}` : null, c.by.drop ? `要らない ${c.by.drop}` : null].filter(Boolean).join('・') || `${c.done}/${c.total}`;
}

function briefCard(item, today) {
  const c = briefCounts(item);
  const body = briefBody(item, true);
  if (c.done < c.total) {
    morningUi.doneOpen = false; // 片付け終えたときの1行は、いつも閉じて出す
    return h('div', { class: 'mc mc-brief' }, h('header', { class: 'mc-head' }, ...briefHead(item, c, today)), ...body);
  }
  // 全部片付けた: 1行に縮める（押すと中身・戻すもできる）。薄くなってから消える（fade.js。消えたら「済んだもの」へ）
  const d = h('details', { class: 'mc mc-done', id: `item-${item.id}`, open: morningUi.doneOpen },
    h('summary', {}, h('span', { class: 'mc-check', 'aria-hidden': 'true', text: '✓' }), h('b', { text: '今朝の分は終わり' }),
      h('small', { text: c.total ? ` ${mdJa(item.brief.day || today)}・${c.total}件（${briefDoneText(item)}）` : ` ${mdJa(item.brief.day || today)}・今朝は出すものがありませんでした` }),
      h('span', { class: 'state' })),
    h('div', { class: 'mc-done-body' }, ...body));
  d.addEventListener('toggle', () => {
    morningUi.doneOpen = d.open;
    // 開いた: 読んでいる（ゆっくり薄くなる）・閉じた: そこから速めに薄くなって消える（読むだけの行と同じ）
    if (d.open && fader.has(item.id)) fader.read(item.id);
    else if (!d.open) fader.away(item.id);
  });
  return d;
}

const MORNING_FROM_HOUR = 5; // 「おはよう」のカードを出し始める時刻

function helloCard(target, today) {
  const hour = new Date().getHours();
  const early = hour < 9;
  const monday = new Date(`${today}T12:00:00`).getDay() === 1;
  const sel = h('select', { class: 'mc-to', 'aria-label': '「おはよう」を送る CoS', onchange: () => { save(MORNING_TO_KEY, sel.value); paintMorning(true); } },
    target ? null : h('option', { value: '', text: '宛先を選ぶ…' }),
    state.chiefs.map((c) => h('option', { value: c.name, text: c.name, selected: target && c.name === target.name })));
  const sleeping = target && !(target.watch && target.watch.alive);
  return h('div', { class: 'mc mc-hello' },
    h('div', { class: 'mc-sun', 'aria-hidden': 'true' }),
    h('div', { class: 'mc-text' },
      h('h2', { class: 'mc-title', text: early ? 'おはようございます' : '今朝のまとめが、まだです' }),
      h('p', { class: 'mc-sub', text: `${monday ? '金曜の夜から（週末のぶん）' : '昨晩から'}の Slack を ${target ? target.name : 'CoS'} が見て、今日やること・読んでおくとよいこと・返事の様子を1枚にまとめます。` }),
      sleeping ? h('p', { class: 'mc-warn', text: `${target.name} は見張り（cos watch）を張っていません。次に見張りを張ったときに届きます。` }) : null),
    h('button', { class: 'btn primary mc-go', type: 'button', disabled: !target || morningUi.sending, onclick: () => sayMorning(target), text: morningUi.sending ? '送っています…' : early ? 'おはよう' : '今朝のまとめを頼む' }),
    h('p', { class: 'mc-foot' }, '宛先 ', sel, ' ・ ',
      h('button', { class: 'mc-skip', type: 'button', text: '今日は出さない', title: 'このカードを今日は隠す（明日の朝にまた出る）', onclick: () => { save(MORNING_SKIP_KEY, today); paintMorning(true); } })));
}

function waitCard(m) {
  const target = state.chiefs.find((c) => c.dir === m.chief.dir) || null;
  const sleeping = target && !(target.watch && target.watch.alive);
  const text = m.status === 'open' ? `${m.chief.name} はまだ読んでいません（${ago(m.createdAt) === 'たった今' ? 'いま送った' : `${ago(m.createdAt)}に送った`}）` : `${m.chief.name} が読みました。Slack を見ています（${ago(m.readAt || m.createdAt)}に読んだ）`;
  return h('div', { class: 'mc mc-wait', 'aria-live': 'polite' },
    h('span', { class: 'mc-spin', 'aria-hidden': 'true' }),
    h('div', { class: 'mc-text' },
      h('h2', { class: 'mc-title', text: 'まとめています…' }),
      h('p', { class: 'mc-sub', text }),
      sleeping && m.status === 'open' ? h('p', { class: 'mc-warn', text: `${m.chief.name} は見張り（cos watch）を張っていません。次に見張りを張ったときに届きます。` }) : null));
}

// 描く。force でなければ、中身が変わったときだけ作り直す（畳みの開閉・フォーカスを保つ）
function paintMorning(force = false) {
  const el = document.getElementById('sec-morning');
  if (!el) return;
  const today = morningToday();
  const { brief, asked } = morningNow(today);
  const target = morningTarget();
  const skipped = load(MORNING_SKIP_KEY) === today && !brief && !asked;
  // 全部片付けて、薄くなって消えたまとめ（または読み込んだときにもう片付いていたもの）。「済んだもの」に出るので、ここには何も出さない（「おはよう」も出し直さない）
  const gone = Boolean(brief) && brief.status === 'read' && !state.kept.has(brief.id);
  // 夜中（0〜5 時）はまだ「朝」ではないので、「おはよう」を出さない（まとめ・送った「おはよう」があれば出す）
  const night = new Date().getHours() < MORNING_FROM_HOUR && !brief && !asked;
  const hide = Boolean(state.kind) || skipped || night || (!state.chiefs.length && !brief) || (gone && !asked);
  const minute = Math.floor(Date.now() / 60000);
  const fbSig = brief ? state.items.filter((m) => m.kind === 'message' && m.briefLine && m.briefLine.item === brief.id).map((m) => [m.id, m.status, m.intent]) : null;
  const sig = JSON.stringify([hide, today, brief && [brief.id, brief.status, brief.brief, state.kept.has(brief.id)], fbSig, asked && [asked.id, asked.status], target && [target.name, target.watch && target.watch.alive], state.chiefs.map((c) => c.name), morningUi.sending, [...state.busy].filter((k) => k.includes('/')), new Date().getHours() < 9, minute]);
  if (!force && sig === morningUi.sig) return;
  morningUi.sig = sig;
  el.hidden = hide;
  if (hide) { el.replaceChildren(); return; }
  const card = brief && !gone ? briefCard(brief, today) : asked ? waitCard(asked) : helloCard(target, today);
  // 作り直しで、押したボタンのフォーカスを失わないように（同じ行の同じボタンへ戻す）
  const a = document.activeElement;
  const focusKey = a && el.contains(a) ? a.getAttribute('aria-label') || a.textContent : null;
  el.replaceChildren(card);
  if (card.matches('details.mc-done')) fader.paintEl(card, brief.id); // 薄くなっている途中なら、その濃さから続ける（fade.js）
  if (focusKey) {
    const back = [...el.querySelectorAll('button, select, a')].find((b) => (b.getAttribute('aria-label') || b.textContent) === focusKey);
    if (back) back.focus({ preventScroll: true });
  }
}
