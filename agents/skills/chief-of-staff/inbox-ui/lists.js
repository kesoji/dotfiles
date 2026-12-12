// 構成図の下の「課題リスト・タスクリスト」の面（#chief-lists）。CoS ごとに、cos.json の issueLists・taskLists（todoFiles の todo も）を
// リンクとサマリで並べる。項目の1件ずつは出さない（中身は Notion・GitHub・ファイルで見る）。
//   1つのリスト: 種類のしるし（Notion／GitHub／Markdown）・id・課題かタスクか・件数（サーバーが間を置いて数えたもの。
//   数えられなければ出さない）・description・置き場所（絞り込みの列・リポジトリとラベル・ファイル名）。押すと開く。
// データは GET /api/chiefs の chiefs[].lists（・listsError）。リストを持つ CoS が1つも無ければ面ごと隠す（今の画面を変えない）。
// app.js の関数（h・chiefTag・ago）を使う。
'use strict';

const CL_KIND = { issue: '課題', task: 'タスク' };

function clCount(l) {
  if (l.count == null) return null;
  const n = `${l.count}${l.countMore ? '+' : ''}`;
  return h('span', {
    class: 'cl-count',
    title: `${l.countOpen ? '未完了' : '全部'}の件数（${l.countAt ? `${ago(l.countAt)}に数えた` : ''}・10 分ごとに数え直す）`,
  }, l.countOpen ? '未完了 ' : '', h('b', { text: n }), l.countOpen ? '' : ' 件');
}

function clWhere(l) {
  if (l.type === 'local-md') return l.file ? `ファイル ${l.file}${l.fromTodoFiles ? '（todoFiles）' : ''}` : '';
  if (l.type === 'github') return l.where || '';
  return l.filter && l.filter.length ? `絞り込み: ${l.filter.join('・')}` : '';
}

function clCard(c, l) {
  const url = l.type === 'local-md' ? `/api/lists/file?to=${encodeURIComponent(c.dir)}&list=${encodeURIComponent(`${l.kind}:${l.id}`)}` : l.url;
  const where = clWhere(l);
  const kids = [
    h('div', { class: 'cl-top' },
      h('span', { class: 'cl-type', 'data-type': l.type, text: l.typeLabel || l.type }),
      h('b', { class: 'cl-id', text: l.id }),
      h('span', { class: 'cl-kind', 'data-kind': l.kind, text: CL_KIND[l.kind] || l.kind }),
      clCount(l)),
    h('p', { class: 'cl-desc', text: l.description, title: l.description }),
    where || l.countError ? h('p', { class: 'cl-where' }, where, l.countError ? h('span', { class: 'cl-nocount', title: l.countError, text: where ? ' ・件数なし' : '件数なし' }) : null) : null,
  ];
  return url
    ? h('a', { class: 'cl-card', href: url, target: '_blank', rel: 'noopener', title: `${l.id} を開く` }, ...kids)
    : h('div', { class: 'cl-card', title: 'リンクがありません（cos.json の url か database を書く）' }, ...kids);
}

// chiefs は表示中の CoS（絞り込みに合わせたもの）。
function paintChiefLists(slot, chiefs) {
  if (!slot) return;
  const withLists = chiefs.filter((c) => (c.lists && c.lists.length) || c.listsError);
  const sig = JSON.stringify(withLists.map((c) => [c.name, c.dir, c.lists, c.listsError, chiefs.length > 1]));
  if (slot.dataset.sig === sig) return;
  slot.dataset.sig = sig;
  slot.hidden = !withLists.length;
  slot.replaceChildren(...withLists.map((c) => {
    const ls = c.lists || [];
    const n = (k) => ls.filter((l) => l.kind === k).length;
    return h('section', { class: 'cl-group', 'aria-label': `${c.name} の課題リスト・タスクリスト` },
      h('div', { class: 'cl-head' },
        chiefTag(c.name),
        h('span', { class: 'cl-sum', text: [n('issue') ? `課題リスト ${n('issue')}` : '', n('task') ? `タスクリスト ${n('task')}` : ''].filter(Boolean).join('・') })),
      c.listsError ? h('p', { class: 'hint warn', text: `リストの設定が読めません: ${c.listsError}` }) : null,
      ls.length ? h('div', { class: 'cl-grid' }, ...ls.map((l) => clCard(c, l))) : null);
  }));
}
