// 構成図の右の「あなたの番」の面（#yt）。3つの段:
//   1. 今日やること   期日が今日か過ぎた TODO の行と、受け箱の要返事・やること（カードへ飛ぶ）
//   2. 返事待ち     経路（GET /api/todos の channel: slack・mail）がある未完了の TODO の行。依頼してきた人ごとにまとめ、待たせている日数の長い人から。
//                   人ごとに経路のラベル（Slack・メール）を出し、開くボタンは経路で文言を変える（CH_JA）
//   3. ほかの TODO     期日の近い順。畳める（開閉は localStorage に覚える）。済んだものはその中にさらに畳む。
//                   着手日がまだ来ていない行（app.js の tfIsFar）は末尾の「着手日がまだ n 件」に畳み、件数に数えない（開閉はこのページを開いている間だけ覚える）
// 1つの TODO の行は、上の段に入ったら下の段には出さない（今日 → 返事待ち → ほか の順で先に入る）。
// 済のチェックは todoAct、「話す」は compose.talkAbout、吹き出しは jumpToTalk（下の TODO の欄と同じ関数）。
// 待たせている日数は、リンクから読めた投稿の時刻（Slack の p の数字）が先、読めなければ TODO に足した時刻（GET /api/todos の addedAt）。
// 色・幅は style.css の --yt-* で差し替える。広い幅では構成図の右、狭い幅では図の下（style.css の @container chiefs）。
// app.js の関数（h・todoRows・todoAct・dueNote・jumpToItem・jumpToTalk・chiefTag・inline・ago・load・save・state・compose）を使う。
'use strict';

const YT_FOLD_KEY = 'cos-inbox-yt-other'; // ほかの TODO の開閉
const YT_DONE_KEY = 'cos-inbox-yt-done';
let ytFarOpen = false; // 「着手日がまだ」の開閉。面は中身が変わるたびに作り直すので、ここに持つ（ブラウザには残さない）
const DAY = 86400000;
// 経路の表示名と開くボタンの文言（経路を足すときは、ここと todofile.mjs の CHANNELS に足す）
const CH_JA = { slack: { label: 'Slack', open: 'Slack で開く' }, mail: { label: 'メール', open: 'メールで開く' } };
const chJa = (c) => CH_JA[c] || { label: c, open: '開く' };
// 行の経路とリンク。channel・links の無い古いサーバーなら、Slack のリンクから読む
const rowChannel = (t) => t.channel !== undefined ? t.channel : (t.slack || []).length ? 'slack' : null;
const rowLinks = (t) => t.links || (t.slack || []).map((s) => ({ ...s, channel: 'slack' }));

// 待たせている時刻と、その出どころ
function waitSince(t) {
  const sl = rowLinks(t).map((s) => s.at).filter(Boolean).sort()[0];
  if (sl) return { at: sl, from: 'slack' };
  return t.addedAt ? { at: t.addedAt, from: t.addedBy === 'git' ? 'git' : 'seen' } : null;
}
function waitDays(iso) { return Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / DAY)); }
const mdShort = (iso) => { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()}`; };
function waitChip(t) {
  const w = waitSince(t);
  if (!w) return null;
  const d = waitDays(w.at);
  const level = d >= (state.staleAskDays || 3) ? 'late' : d >= 1 ? 'days' : 'new';
  const src = { slack: 'Slack の投稿', git: 'TODO に足した日（git）', seen: '受け箱が初めて見た日' }[w.from];
  const also = w.from === 'slack' && t.addedAt ? `・TODO に足したのは ${mdShort(t.addedAt)}` : '';
  return h('span', { class: 'yt-wait', 'data-age': level, title: `待たせている日数: ${src} ${mdShort(w.at)} から${also}` },
    h('i', { 'aria-hidden': 'true' }), d ? `${d}日` : '今日');
}
// 補足から、表に出したもの（リンク・経路の印・「〇〇さんから」）を外した残り
function noteRest(t) {
  let s = String(t.note || '');
  for (const r of [...rowLinks(t), ...(t.slack || [])]) s = s.split(r.url).join('');
  s = s.replace(/経路\s*[:：]\s*[^\s、。・,，（(）)「」『』]+/g, '');
  if (t.from) s = s.replace(`${t.from}から`, '');
  s = s.replace(/[（(]\s*[）)]/g, '').replace(/^[\s（(）)・、]+|[\s（(）)・、]+$/g, '').replace(/\s{2,}/g, ' ');
  return s;
}

// TODO の行1つのカード。opt.from: 依頼者を出す（返事待ちの段では人の見出しに出すので出さない）
function ytTodo(r, opt = {}) {
  const t = r.t;
  const box = h('input', { type: 'checkbox', checked: t.done, 'aria-label': t.done ? `未完了に戻す: ${t.title}` : `済にする: ${t.title}`, title: t.done ? '未完了に戻す' : '済にする', onchange: () => todoAct(r, box.checked, box) });
  const note = dueNote(t);
  const due = t.done ? (t.doneOn ? h('span', { class: 'yt-chip', text: `済 ${t.doneOn.slice(5).replace('-', '/')}` }) : null)
    : t.dueText && t.dueText !== 'いつでも' ? h('span', { class: 'yt-chip yt-due', 'data-state': t.state, title: t.dueKind ? DUE_KIND_JA[t.dueKind] : '' }, t.dueText, note && note !== t.dueText ? h('b', { text: note }) : null)
      : null;
  const rest = noteRest(t);
  const talks = (t.talks || []).filter((id) => state.items.some((x) => x.id === id));
  const ch = rowChannel(t);
  const link = rowLinks(t)[0];
  const linked = (t.items || []).filter((id) => state.items.some((x) => x.id === id && x.status === 'open'));
  return h('div', { class: 'yt-card yt-todo', 'data-state': t.state },
    h('label', { class: 'yt-box' }, box),
    h('div', { class: 'yt-main' },
      h('div', { class: 'yt-title' }, inline(t.title && t.title !== t.dueText ? t.title : t.dueText || t.title, null)),
      h('div', { class: 'yt-meta' },
        due,
        opt.from && t.from ? h('span', { class: 'yt-chip yt-from', text: t.from }) : null,
        ch ? waitChip(t) : null,
        state.todos.length > 1 && !state.filter ? chiefTag(r.chief) : null,
        rest ? h('span', { class: 'yt-note', title: t.note }, inline(rest, null)) : null)),
    h('div', { class: 'yt-acts' },
      link ? h('a', { class: 'yt-btn yt-slack', 'data-ch': link.channel, href: link.url, target: '_blank', rel: 'noopener', title: `${chJa(link.channel).open}（${link.url}）`, 'aria-label': `${chJa(link.channel).open}: ${t.title}` }, h('i', { class: 'yt-slack-mark', 'aria-hidden': 'true' }), chJa(link.channel).open) : null,
      linked.length ? h('button', { class: 'yt-btn', type: 'button', text: '↓', title: 'この行から CoS が出した「やること」へ移る', 'aria-label': 'やることへ移る', onclick: () => jumpToItem(linked[0]) }) : null,
      talks.length ? h('button', { class: 'talks', type: 'button', title: `この行について話した指示 ${talks.length} 件（押すと最新へ）`, 'aria-label': `この行について話した指示 ${talks.length} 件。最新へ移る`, onclick: () => jumpToTalk(talks[talks.length - 1]) }, h('i', { class: 'bubble', 'aria-hidden': 'true' }), String(talks.length)) : null,
      t.done ? null : h('button', { class: 'yt-btn talk', type: 'button', text: '話す', title: 'この TODO について CoS と話す（指示の入力欄に、この行が入る）', onclick: () => compose.talkAbout(r) })));
}

// 受け箱の項目（要返事・やること）1つのカード。押すとそのカードへ（指示から続くものは構成図のあなたの番の指示の下、それ以外は下の列）
function ytItem(x) {
  const go = () => jumpToItem(x.id);
  return h('button', { class: `yt-card yt-item k-${x.kind}${isStale(x) ? ' stale' : ''}`, type: 'button', title: `${KIND_JA[x.kind]}: ${x.title}（押すとカードへ）`, onclick: go },
    h('span', { class: 'yt-kind', text: KIND_JA[x.kind] }),
    h('span', { class: 'yt-main' },
      h('span', { class: 'yt-title', text: x.title }),
      h('span', { class: 'yt-meta' }, state.chiefs.length > 1 && !state.filter ? chiefTag(x.chief.name) : null, h('span', { class: 'yt-age', text: ago(x.createdAt) }))),
    h('span', { class: 'yt-go', 'aria-hidden': 'true', text: '↓' }));
}

const ytHead = (cls, title, n, sub) => h('h3', { class: `yt-h ${cls}` }, h('i', { class: 'yt-dot', 'aria-hidden': 'true' }), title, h('span', { class: 'yt-n', text: String(n) }), sub ? h('small', { text: sub }) : null);

// 依頼者ごとのまとまり（古い順）。人の並びは、いちばん長く待たせている人から
function slackGroups(rows) {
  const by = new Map();
  for (const r of rows) {
    const k = r.t.from || '';
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  const since = (r) => (waitSince(r.t) || { at: '9999' }).at;
  return [...by.entries()].map(([who, list]) => { list.sort((a, b) => since(a).localeCompare(since(b))); return { who, list, oldest: since(list[0]) }; })
    .sort((a, b) => (a.who ? 0 : 1) - (b.who ? 0 : 1) || a.oldest.localeCompare(b.oldest));
}

function foldBox(key, cls, summary, kids, openDefault = false) {
  const stored = load(key);
  const d = h('details', { class: `yt-fold ${cls}`, open: stored === null ? openDefault : stored === '1' }, h('summary', {}, ...summary), ...kids);
  d.addEventListener('toggle', () => save(key, d.open ? '1' : '0'));
  return d;
}

// 面を描く。中身が変わらないなら作り直さない（チェックやボタンのフォーカスを失わない）
function paintYourTurn(slot, { boards, items: allItems }) {
  let items = allItems;
  const rows = todoRows(boards);
  const open = rows.filter((r) => !r.t.done);
  const done = rows.filter((r) => r.t.done).slice(0, 20);
  const isToday = (r) => r.t.state === 'overdue' || r.t.state === 'today';
  const today = open.filter(isToday);
  // 今日の TODO の行から CoS が出した「やること」は、その行（↓ で移れる）に任せて、受け箱の項目としては数えない（同じ用事を2つに数えない）
  const viaToday = new Set(today.flatMap((r) => r.t.items || []));
  items = items.filter((x) => !viaToday.has(x.id));
  const slack = open.filter((r) => !isToday(r) && rowChannel(r.t)); // 返事待ち（経路のある行）
  const rest = open.filter((r) => !isToday(r) && !rowChannel(r.t));
  const other = rest.filter((r) => !tfIsFar(r.t));
  const far = rest.filter((r) => tfIsFar(r.t)); // 着手日がまだ: ほかの TODO の末尾に畳む
  const show = Boolean(boards.length || items.length);
  slot.hidden = !show;
  if (!show) { slot.replaceChildren(); slot.ytSig = ''; return false; }
  const sig = JSON.stringify([rows.map((r) => [r.id, r.t]), items.map((x) => [x.id, x.title, x.createdAt, x.replyTo, document.getElementById(`item-${x.id}`) ? 1 : 0]), state.filter, state.todos.length, state.chiefs.length, state.today, Math.floor(Date.now() / 600000)]);
  if (slot.ytSig === sig) return true;
  slot.ytSig = sig;
  const focusKey = slot.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;

  const groups = slackGroups(slack);
  const sTodayN = today.length + items.length;
  const head = h('div', { class: 'yt-top' },
    h('h2', { class: 'yt-title-h' }, 'あなたの番'),
    h('span', { class: 'yt-sum' },
      h('span', { class: 'yt-sum-i s-today', title: '期日が今日か過ぎた TODO と、要返事・やること' }, '今日 ', h('b', { text: String(sTodayN) })),
      h('span', { class: 'yt-sum-i s-slack', title: '返事待ち（経路の印か Slack のリンクがある TODO）' }, '返事 ', h('b', { text: String(slack.length) })),
      h('span', { class: 'yt-sum-i s-other', title: 'ほかの未完了の TODO' }, 'ほか ', h('b', { text: String(other.length) }))));

  const secToday = h('section', { class: 'yt-sec yt-today' },
    ytHead('h-today', '今日やること', sTodayN, today.length && items.length ? `期日 ${today.length}・受け箱 ${items.length}` : ''),
    sTodayN ? h('div', { class: 'yt-list' }, today.map((r) => ytTodo(r, { from: true })), items.map(ytItem))
      : h('p', { class: 'yt-none', text: '今日の分はありません' }));

  const secSlack = slack.length || boards.length ? h('section', { class: 'yt-sec yt-slack-sec' },
    ytHead('h-slack', '返事待ち', slack.length, groups.length > 1 ? `${groups.length} 人` : ''),
    slack.length ? h('div', { class: 'yt-people' }, groups.map((g) => {
      const d = waitDays(g.oldest === '9999' ? new Date().toISOString() : g.oldest);
      return h('div', { class: 'yt-person' },
        h('div', { class: 'yt-ph' },
          h('span', { class: 'yt-av', 'aria-hidden': 'true', text: g.who ? g.who.slice(0, 1) : '?' }),
          h('b', { class: 'yt-who', text: g.who || '誰からか書いていない' }),
          h('span', { class: 'yt-n', text: `${g.list.length}件` }),
          ...[...new Set(g.list.map((r) => rowChannel(r.t)))].map((c) => h('span', { class: 'yt-ch', 'data-ch': c, text: chJa(c).label })),
          g.oldest !== '9999' ? h('span', { class: 'yt-wait', 'data-age': d >= (state.staleAskDays || 3) ? 'late' : d >= 1 ? 'days' : 'new', title: 'いちばん長く待たせている日数' }, h('i', { 'aria-hidden': 'true' }), d ? `最長 ${d}日` : '今日') : null),
        h('div', { class: 'yt-list' }, g.list.map((r) => ytTodo(r))));
    })) : h('p', { class: 'yt-none', text: '返事待ちはありません' })) : null;

  const farBox = far.length ? h('details', { class: 'yt-fold yt-done-fold yt-far-fold', open: ytFarOpen, ontoggle: (e) => { ytFarOpen = e.currentTarget.open; } },
    h('summary', {}, h('span', { class: 'yt-done-h', text: `着手日がまだ ${far.length} 件` })),
    h('div', { class: 'yt-list yt-compact' }, far.map((r) => ytTodo(r, { from: true })))) : null;
  const secOther = rest.length || done.length ? h('section', { class: 'yt-sec yt-other' },
    foldBox(YT_FOLD_KEY, 'yt-other-fold', [ytHead('h-other', 'ほかの TODO', other.length, '期日の近い順')],
      [other.length ? h('div', { class: 'yt-list yt-compact' }, other.map((r) => ytTodo(r, { from: true }))) : null,
        farBox,
        done.length ? foldBox(YT_DONE_KEY, 'yt-done-fold', [h('span', { class: 'yt-done-h', text: `済んだもの（${done.length} 件）` })], [h('div', { class: 'yt-list yt-compact' }, done.map((r) => ytTodo(r)))]) : null],
      other.length <= 6)) : null;

  slot.replaceChildren(...[head, secToday, secSlack, secOther].filter(Boolean)); // replaceChildren は null を「null」という文字にする
  if (focusKey) { const el = [...slot.querySelectorAll('[aria-label]')].find((e) => e.getAttribute('aria-label') === focusKey); if (el) el.focus({ preventScroll: true }); }
  return true;
}
