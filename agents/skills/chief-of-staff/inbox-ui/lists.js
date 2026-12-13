// 「CoS の状況と指示」の見出しの右の、課題リスト・タスクリストのチップ（#chief-lists）。CoS を1つに絞ったとき（?cos=名前）だけ、
// その CoS の cos.json の issueLists・taskLists（todoFiles の todo も）をリンクとサマリで並べる。「全部」のときは出さない。
// 項目の1件ずつは出さない（中身は Notion・GitHub・ファイルで見る）。
//   1つのチップ: 種類のしるし（Notion／GitHub／Markdown）・id・課題かタスクか・未完了の件数（サーバーが間を置いて数えたもの。
//   数えられなければ出さない）。description・置き場所・件数を数えた時刻はホバーで出す。押すと開く。
// データは GET /api/chiefs の chiefs[].lists（・listsError）。リストの無い CoS に絞ったときは隠す。
// app.js の関数（h・ago）を使う。
'use strict';

const CL_KIND = { issue: '課題', task: 'タスク' };

function clWhere(l) {
  if (l.type === 'local-md') return l.file ? `ファイル ${l.file}${l.fromTodoFiles ? '（todoFiles）' : ''}` : '';
  if (l.type === 'github') return l.where || '';
  return l.filter && l.filter.length ? `絞り込み: ${l.filter.join('・')}` : '';
}

function clCount(l) {
  if (l.count == null) return null;
  const n = `${l.count}${l.countMore ? '+' : ''}`;
  return h('span', { class: 'cl-count' }, l.countOpen ? '未完了 ' : '', h('b', { text: n }), l.countOpen ? '' : ' 件');
}

// ホバーで出す説明（description・置き場所・件数のこと）
function clTitle(l, url) {
  const count = l.count == null
    ? (l.countError ? `件数なし（${l.countError}）` : '')
    : `${l.countOpen ? '未完了' : '全部'}の件数${l.countAt ? `・${ago(l.countAt)}に数えた` : ''}（10 分ごとに数え直す）`;
  return [l.description, clWhere(l), count, url ? '' : 'リンクがありません（cos.json の url か database を書く）'].filter(Boolean).join('\n');
}

function clChip(c, l) {
  const url = l.type === 'local-md' ? `/api/lists/file?to=${encodeURIComponent(c.dir)}&list=${encodeURIComponent(`${l.kind}:${l.id}`)}` : l.url;
  const kids = [
    h('span', { class: 'cl-type', 'data-type': l.type, text: l.typeLabel || l.type }),
    h('b', { class: 'cl-id', text: l.id }),
    h('span', { class: 'cl-kind', text: CL_KIND[l.kind] || l.kind }),
    clCount(l),
  ];
  const title = clTitle(l, url);
  return url
    ? h('a', { class: 'cl-chip', href: url, target: '_blank', rel: 'noopener', title }, ...kids)
    : h('span', { class: 'cl-chip', title }, ...kids);
}

// chief は絞り込んだ CoS（「全部」のときは null）。
function paintChiefLists(slot, chief) {
  if (!slot) return;
  const ls = (chief && chief.lists) || [];
  const err = chief && chief.listsError;
  const sig = JSON.stringify(chief ? [chief.name, chief.dir, ls, err] : null);
  if (slot.dataset.sig === sig) return;
  slot.dataset.sig = sig;
  slot.hidden = !ls.length && !err;
  slot.replaceChildren(
    ...ls.map((l) => clChip(chief, l)),
    ...(err ? [h('span', { class: 'cl-chip cl-err', title: err, text: 'リストの設定が読めません' })] : []));
}
