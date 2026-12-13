// CoS の「課題リスト」「タスクリスト」（cos.json の issueLists・taskLists）。cos.mjs の `cos issue` / `cos task` と、
// `cos spawn` の関所（能動的な仕事は課題に紐づける）が使う。
//
// リストの形（issueLists・taskLists の1要素。共通）:
//   { id, type: "local-md" | "notion" | "github" | "roadmap", description, fields: [...], notes?, rules?,
//     local-md: file
//     roadmap:  file（ROADMAP.md。読むだけ・fields は持たない。書式は下の「ROADMAP.md」）
//     notion:   database（ID か URL）か dataSource（データソースの ID）・tokenCommand か tokenEnv・filter?・closed?
//     github:   repo（owner/name）・labels? }
// fields の1要素: { name, type, required?, options?, default?, property?（notion の列の名前・既定は name）, as?, description? }
//   type: title text select multi_select status date number checkbox url email people relation
//   as: local-md は "due"（期日に入れる）か "note"（既定）・github は "body"（既定）・"label"・"assignee"
// filter: { <fields の name>: 値 | [値...] }。同じ DB を絞り込んだリスト（例: プロジェクトの列が X の行だけ）。
//   list はこの値で絞り込み、add はこの値を必ず入れる（違う値を --field で渡すと書かずに止まる）。
// closed: { field: <fields の name>, values: [...] }（notion）。list --open で外す行。
// rules: このリストの使い分け（何を課題にし何をタスクにするか・状態の意味など）を決めた、関係者で共有するドキュメント。
//   URL（チームの Notion のページなど）か、ファイルのパス（~ 可・相対なら cos.json のあるディレクトリから）。
//   同じ DB でもプロジェクト・チームで使い分けが違うので、正はそこに置き、description は要約にとどめる。
//
// 秘密: notion のトークンは tokenCommand（例 `op read op://…`）の標準出力か、tokenEnv の環境変数から読み、変数に持つだけ。
// 標準出力・ログ・エラー文に出さない（このファイルの関数はトークンを返さず、エラーにも含めない）。
//
// 外との通信（fetch・gh・トークンのコマンド）は io を通す。self-test は io を差し替える。
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import {
  TodoError, addTodoToFile, dueState, findTodo, readTodoFile, resolveTodoPath, sortTodos, todoLine,
} from './todofile.mjs';

export const LIST_TYPES = ['local-md', 'notion', 'github', 'roadmap'];
export const FIELD_TYPES = ['title', 'text', 'select', 'multi_select', 'status', 'date', 'number', 'checkbox', 'url', 'email', 'people', 'relation'];
const MULTI = new Set(['multi_select', 'people', 'relation']);
const qj = (a) => a.map((x) => `「${x}」`).join(' '); // 選択肢の名前に「・」があっても紛れないよう、1つずつ「」で囲む
const CHOICE = new Set(['select', 'multi_select', 'status']);
const AS_BY_TYPE = { 'local-md': ['due', 'note'], github: ['body', 'label', 'assignee'], notion: [], roadmap: [] };
const NOTION_VERSION = '2025-09-03';
const COUNT_CAP = 1000; // 画面の件数を数える上限（notion は 100 件ずつ引くので 10 回まで）。超えたら「1000+」
const KIND_WORD = { issue: '課題', task: 'タスク' };
const CFG_KEY = { issue: 'issueLists', task: 'taskLists' };

export class ListError extends Error {}

// ───────── 設定の形（純関数・repoCtx が読むときに通す＝形が違えば cos のコマンドが止まる） ─────────

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,40}$/;
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);

// Notion の ID（32 桁の16進）を URL・ハイフン付きから取り出す。無ければ null。URL は最後に出てくるものを取る。
export function notionId(s) {
  const hits = String(s ?? '').replaceAll('-', '').match(/[0-9a-f]{32}/gi);
  if (!hits) return null;
  const h = hits.at(-1).toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function parseField(f, list, where) {
  if (!isObj(f)) throw new Error(`${where}: fields の要素がオブジェクトではありません: ${JSON.stringify(f)}`);
  const w = `${where} の fields「${f.name}」`;
  if (typeof f.name !== 'string' || !f.name.trim()) throw new Error(`${where}: fields の要素に name がありません: ${JSON.stringify(f)}`);
  if (f.type === 'rich_text') f.type = 'text'; // Notion の型名でも受ける（DB の型と同じ名前で書けるように）
  if (!FIELD_TYPES.includes(f.type)) throw new Error(`${w}: type は ${FIELD_TYPES.join(' ')} のどれか（いま ${JSON.stringify(f.type)}）`);
  if (f.type === 'title' && list.type !== 'notion') throw new Error(`${w}: type title は notion だけ（題は --title で渡す）`);
  if (f.options != null && (!Array.isArray(f.options) || f.options.some((o) => typeof o !== 'string' || !o))) throw new Error(`${w}: options は文字列の配列`);
  if (f.options != null && !CHOICE.has(f.type) && !(list.type === 'github' && f.as === 'label')) throw new Error(`${w}: options を持てるのは select・multi_select・status（github の as: "label" も）`);
  if (f.as != null && !AS_BY_TYPE[list.type].includes(f.as)) throw new Error(`${w}: as は ${list.type} では ${AS_BY_TYPE[list.type].join('・') || '使えません'}`);
  if (f.property != null && (list.type !== 'notion' || typeof f.property !== 'string' || !f.property)) throw new Error(`${w}: property は notion の列の名前（文字列）`);
  if (f.required != null && typeof f.required !== 'boolean') throw new Error(`${w}: required は true か false`);
  return {
    name: f.name, type: f.type, required: f.required === true, options: f.options ?? null, default: f.default ?? null,
    property: f.property ?? f.name, as: f.as ?? (list.type === 'github' ? 'body' : list.type === 'local-md' ? 'note' : null),
    description: typeof f.description === 'string' ? f.description : '',
  };
}

const DEFAULT_LOCAL_FIELDS = [{ name: 'due', type: 'text', as: 'due', description: '期日（11/28・2026-12-01・11/28 以降・いつでも。無ければ いつでも）' }];

// 1つのリストを読む。base は cos.json のあるディレクトリ（local-md の file の基準）。
function parseList(raw, kind, { base, home }) {
  const key = CFG_KEY[kind];
  if (!isObj(raw)) throw new Error(`${key} の要素がオブジェクトではありません: ${JSON.stringify(raw)}`);
  const where = `${key} の「${raw.id}」`;
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) throw new Error(`${key} の ${JSON.stringify(raw).slice(0, 80)}: id は英小文字・数字・. _ - の 1〜41 文字`);
  if (!LIST_TYPES.includes(raw.type)) throw new Error(`${where}: type は ${LIST_TYPES.join(' ')} のどれか（いま ${JSON.stringify(raw.type)}）`);
  if (typeof raw.description !== 'string' || !raw.description.trim()) throw new Error(`${where}: description（何を載せるリストか・載せないものは何か）が要ります。リストを選ぶ手がかりになります`);
  if (raw.fields != null && !Array.isArray(raw.fields)) throw new Error(`${where}: fields は配列`);
  const list = { id: raw.id, kind, type: raw.type, description: raw.description.trim(), notes: typeof raw.notes === 'string' ? raw.notes : '' };
  // url: 受け箱の画面で「開く」の行き先（Notion の絞り込みのビューなど）。無ければ type ごとに作る。count: false で画面に件数を出さない。
  if (raw.url != null && (typeof raw.url !== 'string' || !/^https?:\/\/\S+$/.test(raw.url))) throw new Error(`${where}: url は http:// か https:// の URL（画面の「開く」の行き先）`);
  if (raw.count != null && typeof raw.count !== 'boolean') throw new Error(`${where}: count は true か false（画面に件数を出すか）`);
  list.url = raw.url ?? null;
  list.count = raw.count !== false;
  if (raw.rules != null && (typeof raw.rules !== 'string' || !raw.rules.trim())) throw new Error(`${where}: rules は文字列（使い分けを決めた共有ドキュメントの URL かファイルのパス）`);
  list.rules = raw.rules == null ? null : /^https?:\/\//.test(raw.rules.trim()) ? raw.rules.trim() : resolveTodoPath(raw.rules.trim(), base, home);
  if (raw.type === 'roadmap') {
    if (typeof raw.file !== 'string' || !raw.file) throw new Error(`${where}: roadmap には file（ROADMAP.md のパス）が要ります`);
    if (raw.fields != null) throw new Error(`${where}: roadmap は読むだけなので fields は書けません（足すのはリポジトリの手順で。rules に書く）`);
    list.file = resolveTodoPath(raw.file, base, home);
    list.fileText = raw.file;
  } else if (raw.type === 'local-md') {
    if (typeof raw.file !== 'string' || !raw.file) throw new Error(`${where}: local-md には file（Markdown のファイル）が要ります`);
    list.file = resolveTodoPath(raw.file, base, home);
    list.fileText = raw.file;
  } else if (raw.type === 'notion') {
    const db = raw.database != null ? notionId(raw.database) : null;
    const ds = raw.dataSource != null ? notionId(raw.dataSource) : null;
    if (raw.database != null && !db) throw new Error(`${where}: database が Notion の ID・URL として読めません`);
    if (raw.dataSource != null && !ds) throw new Error(`${where}: dataSource が Notion の ID として読めません`);
    if (!db && !ds) throw new Error(`${where}: notion には database（DB の ID か URL）か dataSource（データソースの ID）が要ります`);
    const hasCmd = typeof raw.tokenCommand === 'string' && raw.tokenCommand.trim();
    const hasEnv = typeof raw.tokenEnv === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(raw.tokenEnv);
    if (!hasCmd === !hasEnv) throw new Error(`${where}: notion には tokenCommand（トークンを標準出力に出すコマンド。例 "op read op://…"）か tokenEnv（環境変数の名前）のどちらか1つが要ります（トークンの値そのものは書かない）`);
    if (raw.token != null) throw new Error(`${where}: token は書けません（トークンの値を cos.json に置かない。tokenCommand か tokenEnv で）`);
    Object.assign(list, { database: db, dataSource: ds, tokenCommand: hasCmd ? raw.tokenCommand : null, tokenEnv: hasEnv ? raw.tokenEnv : null });
  } else {
    if (typeof raw.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(raw.repo)) throw new Error(`${where}: github には repo（owner/name）が要ります`);
    if (raw.labels != null && (!Array.isArray(raw.labels) || raw.labels.some((l) => typeof l !== 'string' || !l))) throw new Error(`${where}: labels は文字列の配列`);
    Object.assign(list, { repo: raw.repo, labels: raw.labels ?? [] });
  }
  const rawFields = raw.fields ?? (raw.type === 'local-md' ? DEFAULT_LOCAL_FIELDS : []);
  list.fields = rawFields.map((f) => parseField(f, list, where));
  const names = new Set();
  for (const f of list.fields) {
    if (names.has(f.name)) throw new Error(`${where}: fields の name「${f.name}」が重なっています`);
    names.add(f.name);
  }
  if (list.type === 'notion' && list.fields.filter((f) => f.type === 'title').length > 1) throw new Error(`${where}: type title の fields は1つまで`);
  if (list.type === 'local-md' && list.fields.filter((f) => f.as === 'due').length > 1) throw new Error(`${where}: as: "due" の fields は1つまで`);
  // 既定値は、その型として正しいこと（書く前の検査と同じ関数で見る）
  for (const f of list.fields) {
    if (f.default == null) continue;
    const r = normalizeValue(f, Array.isArray(f.default) ? f.default.map(String) : [String(f.default)]);
    if (r.error) throw new Error(`${where} の fields「${f.name}」の default: ${r.error}`);
  }
  list.filter = {};
  if (raw.filter != null) {
    if (list.type !== 'notion') throw new Error(`${where}: filter は notion だけ（github は labels で絞る）`);
    if (!isObj(raw.filter)) throw new Error(`${where}: filter は { 項目の name: 値 } のオブジェクト`);
    for (const [k, v] of Object.entries(raw.filter)) {
      const f = list.fields.find((x) => x.name === k);
      if (!f) throw new Error(`${where}: filter の「${k}」が fields にありません（filter に使う項目も fields に書く。型が要るため）`);
      if (f.type === 'title' || f.type === 'date') throw new Error(`${where}: filter に ${f.type} の項目は使えません（「${k}」）`);
      const r = normalizeValue(f, Array.isArray(v) ? v.map(String) : [String(v)]);
      if (r.error) throw new Error(`${where}: filter の「${k}」: ${r.error}`);
      list.filter[k] = r.value;
    }
  }
  list.closed = null;
  if (raw.closed != null) {
    if (list.type !== 'notion') throw new Error(`${where}: closed は notion だけ（local-md はチェック・github は state で決まる）`);
    const f = isObj(raw.closed) ? list.fields.find((x) => x.name === raw.closed.field) : null;
    if (!f || !['select', 'status', 'checkbox'].includes(f.type)) throw new Error(`${where}: closed は { field: <fields の select・status・checkbox の name>, values: [...] }`);
    if (f.type !== 'checkbox' && (!Array.isArray(raw.closed.values) || !raw.closed.values.length || raw.closed.values.some((x) => typeof x !== 'string'))) throw new Error(`${where}: closed.values は文字列の配列（済んだとみなす値）`);
    list.closed = { field: f.name, values: f.type === 'checkbox' ? [true] : raw.closed.values };
  }
  return list;
}

// cos.json の issueLists / taskLists を読む。形が違えば Error（repoCtx が die にする）。
// kind が task のときは todoFiles も local-md のタスクリストとして足す（id は "todo"・複数なら "todo-<ファイル名>"。
// taskLists に同じファイルの local-md があればそちらを使う）。
export function parseItemLists(raw, kind, { base, home, todoFiles = [] } = {}) {
  const key = CFG_KEY[kind];
  if (raw != null && !Array.isArray(raw)) throw new Error(`${key} が配列ではありません: ${JSON.stringify(raw).slice(0, 80)}`);
  const out = (raw ?? []).map((x) => parseList(x, kind, { base, home }));
  const ids = new Set();
  for (const l of out) {
    if (ids.has(l.id)) throw new Error(`${key} の id「${l.id}」が重なっています`);
    ids.add(l.id);
  }
  if (kind === 'task') {
    const files = [...new Set((Array.isArray(todoFiles) ? todoFiles : []).filter((f) => typeof f === 'string' && f))];
    for (const f of files) {
      const abs = resolveTodoPath(f, base, home);
      if (out.some((l) => l.type === 'local-md' && l.file === abs)) continue;
      let id = files.length === 1 ? 'todo' : `todo-${basename(f).replace(/\.[^.]*$/, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'file'}`;
      while (ids.has(id)) id += '-x';
      ids.add(id);
      out.push({ ...parseList({ id, type: 'local-md', file: f, description: `todoFiles の ${f}（ユーザーの TODO・後で確かめる約束）` }, 'task', { base, home }), fromTodoFiles: true });
    }
  }
  return out;
}

// ───────── 書く前の検査（純関数） ─────────

const TRUE_WORDS = ['true', 'yes', 'y', '1', 'はい', 'on'];
const FALSE_WORDS = ['false', 'no', 'n', '0', 'いいえ', 'off'];

// 1つの項目の値（文字列の配列）を型に合わせて正す。{ value } か { error }。
export function normalizeValue(f, raws) {
  const vals = raws.flatMap((v) => (MULTI.has(f.type) ? String(v).split(/[,、]/) : [String(v)])).map((v) => v.trim()).filter((v) => v !== '');
  if (!vals.length) return { value: null };
  if (!MULTI.has(f.type) && vals.length > 1) return { error: `1つだけ（${f.type}）。いま ${vals.length} つ: ${qj(vals)}` };
  const opts = f.options;
  const bad = [];
  const out = [];
  for (const v of vals) {
    switch (f.type) {
      case 'number':
        if (!/^-?\d+(\.\d+)?$/.test(v)) bad.push(`数ではありません: ${v}`);
        else out.push(Number(v));
        break;
      case 'checkbox':
        if (TRUE_WORDS.includes(v.toLowerCase())) out.push(true);
        else if (FALSE_WORDS.includes(v.toLowerCase())) out.push(false);
        else bad.push(`true か false: ${v}`);
        break;
      case 'date':
        if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})?)?$/.test(v) || Number.isNaN(Date.parse(v.slice(0, 10)))) bad.push(`日付は 2026-12-01（時刻つきなら 2026-12-01T10:00+09:00）: ${v}`);
        else out.push(v);
        break;
      case 'url':
        if (!/^https?:\/\/\S+$/.test(v)) bad.push(`URL（http:// か https://）: ${v}`);
        else out.push(v);
        break;
      case 'email':
        if (!/^[^\s@]+@[^\s@]+$/.test(v)) bad.push(`メールアドレス: ${v}`);
        else out.push(v);
        break;
      case 'relation': {
        const id = notionId(v);
        if (!id) bad.push(`Notion のページの ID か URL: ${v}`);
        else out.push(id);
        break;
      }
      case 'people': {
        const id = v.replace(/^user:\/\//, '');
        if (!/^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(id) && !/^[A-Za-z0-9-]+$/.test(id)) bad.push(`ユーザーの ID: ${v}`);
        else out.push(id);
        break;
      }
      default:
        if (opts && !opts.includes(v)) bad.push(`選択肢にありません: ${v}（選べるのは ${qj(opts)}）`);
        else out.push(v);
    }
  }
  if (bad.length) return { error: bad.join('・') };
  return { value: MULTI.has(f.type) ? out : out[0] };
}

function fieldHint(f) {
  return `${f.name}（${f.type}${f.required ? '・必須' : ''}${f.options ? `・${f.options.join('/')}` : ''}${f.default != null ? `・既定 ${[].concat(f.default).join(',')}` : ''}）`;
}

// cos issue add の入力を fields に照らす。pairs は --field 名=値 の [名, 値] の並び（同じ名前を繰り返せる）。
// 返すもの: { title, body, values: { name: value }, errors: [...] }。errors が空でなければ書かない。
export function validateInput(list, { title, body = '', pairs = [] }) {
  const errors = [];
  const t = String(title ?? '').replace(/\s*\r?\n\s*/g, ' ').trim();
  if (!t) errors.push('--title（題）がありません');
  const given = new Map();
  for (const [k, v] of pairs) {
    const f = list.fields.find((x) => x.name === k);
    if (!f) {
      errors.push(`「${k}」は ${list.id} の fields にありません（書ける項目: ${list.fields.filter((x) => x.type !== 'title').map((x) => x.name).join('・') || 'なし'}）`);
      continue;
    }
    if (f.type === 'title') {
      errors.push(`「${k}」は題です。--title で渡す`);
      continue;
    }
    if (!given.has(k)) given.set(k, []);
    given.get(k).push(v);
  }
  const values = {};
  for (const f of list.fields) {
    if (f.type === 'title') continue;
    const fixed = list.filter?.[f.name];
    let raw = given.get(f.name);
    if (raw == null && fixed != null) {
      values[f.name] = fixed;
      continue;
    }
    if (raw == null && f.default != null) raw = [].concat(f.default).map(String);
    if (raw == null) {
      if (f.required) errors.push(`必須の項目がありません: ${fieldHint(f)}${f.description ? ` — ${f.description}` : ''}`);
      continue;
    }
    const r = normalizeValue(f, raw);
    if (r.error) {
      errors.push(`「${f.name}」: ${r.error}`);
      continue;
    }
    if (r.value == null) {
      if (f.required) errors.push(`必須の項目が空です: ${fieldHint(f)}`);
      continue;
    }
    if (fixed != null && JSON.stringify([].concat(fixed).sort()) !== JSON.stringify([].concat(r.value).sort())) {
      errors.push(`「${f.name}」はこのリスト（${list.id}）の絞り込みで ${[].concat(fixed).join(',')} に決まっています（違う値なら別のリストを選ぶ。cos ${list.kind} lists）`);
      continue;
    }
    values[f.name] = r.value;
  }
  return { title: t, body: String(body ?? '').trim(), values, errors };
}

// ref の形を見る（通信しない）。{ ref } か { error }。ref は正した形（notion はハイフン付きの ID・github は番号）。
export function parseRef(list, ref) {
  const s = String(ref ?? '').trim();
  if (!s) return { error: 'ref（どの項目か）がありません' };
  if (list.type === 'notion') {
    const id = notionId(s);
    return id ? { ref: id } : { error: `Notion のページの ID か URL ではありません: ${s}` };
  }
  if (list.type === 'roadmap') {
    const m = s.match(/^m(\d+)-(\d+)$/i);
    return m ? { ref: `M${m[1]}-${m[2]}` } : { error: `ROADMAP の ID（例 M12-269）ではありません: ${s}` };
  }
  if (list.type === 'github') {
    const m = s.match(/^#?(\d+)$/) ?? s.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)/);
    if (!m) return { error: `GitHub の issue の番号か URL ではありません: ${s}` };
    if (m.length === 3 && m[1].toLowerCase() !== list.repo.toLowerCase()) return { error: `${s} は ${list.repo} の issue ではありません` };
    return { ref: m.at(-1) };
  }
  if (!/^[0-9a-f]{4,}(-\d+)?$|^#?\d{1,4}$/.test(s)) return { error: `TODO の行の id（8 桁）か番号ではありません: ${s}` };
  return { ref: s.replace(/^#/, '') };
}

// ───────── cos spawn の関所（純関数） ─────────
// issueLists がある CoS では、--issue <listId>:<ref> か --reactive "<理由>" のどちらかが要る。
// 返すもの: { link: null }（関所なし）・{ link: { issue: { list, ref } } }・{ link: { reactive } }・{ error }。
// exists(list, ref) は local-md・roadmap の行があるかを見る（通信の要らないものだけ）。返すのは null（ある）・文（無い＝止める）・
// { warning }（あるが閉じている＝立てて注意を返す）。cos.mjs は refProblem を渡す。
export function spawnGate(issueLists, opt, { exists = null } = {}) {
  const hasIssue = opt.issue != null;
  const hasReactive = opt.reactive != null;
  if (hasIssue && hasReactive) return { error: '--issue と --reactive は一緒に使えません（課題に紐づく仕事か、受け身の仕事か、どちらか）' };
  if (!issueLists.length) {
    if (hasIssue) return { error: '--issue を使うには cos.json に issueLists が要ります' };
    return { link: hasReactive ? { reactive: String(opt.reactive) } : null };
  }
  if (hasReactive) {
    const r = String(opt.reactive === true ? '' : opt.reactive).trim();
    if (r.length < 4) return { error: '--reactive には理由を書く（例: --reactive "ユーザーの直接の依頼: ○○の調査"・"問い合わせ対応: ○○さんから"）' };
    return { link: { reactive: r } };
  }
  const lines = issueLists.map((l) => `  ${l.id}（${l.type}）: ${l.description}${l.rules ? `\n    使い分け: ${l.rules}` : ''}`).join('\n');
  if (!hasIssue) {
    return {
      error: `この CoS は課題リストを持っています。能動的な仕事は課題に紐づけて立てる: --issue <リストの id>:<ref>\n`
        + `  課題に載っていなければ、先に cos issue add <リストの id> --title … で足してから（出力の ref を --issue に渡す）。\n`
        + `  問い合わせ対応・ユーザーの直接の依頼など受け身の仕事なら --reactive "<理由>"。\n課題リスト:\n${lines}`,
    };
  }
  const s = String(opt.issue);
  const i = s.indexOf(':');
  if (i <= 0) return { error: `--issue は <リストの id>:<ref> の形（例 --issue ${issueLists[0].id}:<ref>）。課題リスト:\n${lines}` };
  const listId = s.slice(0, i);
  const list = issueLists.find((l) => l.id === listId);
  if (!list) return { error: `課題リスト「${listId}」はありません。課題リスト:\n${lines}` };
  const r = parseRef(list, s.slice(i + 1));
  if (r.error) return { error: `--issue ${s}: ${r.error}` };
  let warning;
  if (exists && (list.type === 'local-md' || list.type === 'roadmap')) {
    const e = exists(list, r.ref);
    if (typeof e === 'string' && e) return { error: `--issue ${s}: ${e}（cos issue list ${list.id} で見直す）` };
    if (e?.warning) warning = `--issue ${s}: ${e.warning}`;
  }
  return { link: { issue: { list: list.id, type: list.type, ref: r.ref } }, ...(warning ? { warning } : {}) };
}

// 台帳の1件の紐づけを1語で（cos status・cos retro collect）。
export function linkLabel(w) {
  if (w.issue) return `課題 ${w.issue.list}:${w.issue.type === 'notion' ? w.issue.ref.replaceAll('-', '').slice(0, 8) : w.issue.ref}`;
  if (w.reactive) return `受け身: ${w.reactive}`;
  return null;
}

// ───────── ROADMAP.md（type: roadmap・読むだけ） ─────────
// 書式（リポジトリの check-roadmap が守らせているもの）:
//   項目の行: `- [S] M<数>-<数> 本文`。S は ' ' 未着手・'~' 進行中・'?' 確認待ち・'x' 完了。
//   続く字下げの行（`  進捗: …`・`  待ち: …` など）はその項目の補足。字下げの無い行・空行で終わる。
//   `## Now` / `## Next` / `## Later` / `## Done` がセクション（見出しの最初の語で見る）。`### ` はその中の小見出し（マイルストーン）。
//   閉じたもの = [x] か、## Done の下の項目。

const RM_ITEM = /^- \[([ ~?xX])\] (M\d+-\d+)(?:\s+(.*))?$/;
const RM_STATUS = { ' ': '未着手', '~': '進行中', '?': '確認待ち', x: '完了' };

// 純関数（文字列から）。返すもの: { items: [{ id, status, title, section, sub, notes, raw, lineNo, closed }], sections, dups, bad }
export function parseRoadmap(text) {
  const items = [];
  const sections = [];
  const bad = [];
  let section = null;
  let sub = null;
  let cur = null;
  String(text ?? '').split(/\r?\n/).forEach((line, i) => {
    const h2 = line.match(/^## +(.+)$/);
    if (h2) {
      section = h2[1].trim().split(/[\s（(:：]/)[0];
      sections.push(section);
      sub = null;
      cur = null;
      return;
    }
    const h3 = line.match(/^### +(.+)$/);
    if (h3) {
      sub = h3[1].trim();
      cur = null;
      return;
    }
    const m = line.match(RM_ITEM);
    if (m) {
      const status = m[1] === 'X' ? 'x' : m[1];
      cur = { id: m[2], status, title: (m[3] ?? '').trim(), section, sub, notes: [], raw: line, lineNo: i + 1, closed: status === 'x' || section === 'Done' };
      items.push(cur);
      return;
    }
    if (/^- \[/.test(line)) {
      bad.push({ lineNo: i + 1, line });
      cur = null;
      return;
    }
    if (cur && /^\s+\S/.test(line)) cur.notes.push(line);
    else cur = null;
  });
  const seen = new Set();
  const dups = [];
  for (const t of items) {
    if (seen.has(t.id) && !dups.includes(t.id)) dups.push(t.id);
    seen.add(t.id);
  }
  // 同じ ID が重なったら最初の行を使う（find が最初を返す）
  return { items, sections, dups, bad };
}

export function readRoadmap(file, read = (f) => readFileSync(f, 'utf8')) {
  return parseRoadmap(read(file));
}

function roadmapGuard(list, fn) {
  try {
    return fn();
  } catch (e) {
    if (e?.code) throw new ListError(`${list.id}: ${list.file} が読めません（${e.code}）`);
    throw e;
  }
}

function roadmapItem(t) {
  const note = t.notes.map((n) => n.trim()).join(' ');
  return {
    ref: t.id, key: t.id, title: t.title, closed: t.closed, state: RM_STATUS[t.status], due: null,
    section: t.section ?? null, milestone: t.sub ?? null, note: note || null, line: t.lineNo, fields: roadmapFields(t),
  };
}

function roadmapFields(t) {
  return { state: RM_STATUS[t.status], section: t.section ?? '', milestone: t.sub ?? '', note: t.notes.map((n) => n.trim()).join(' ') };
}

// 画面の「開く」で出す中身（純関数）: 閉じていない項目だけを、セクションごとに補足つきで。
export function roadmapOpenText(rm, name = 'ROADMAP.md') {
  const open = rm.items.filter((t) => !t.closed);
  const L = [`# ${name} の閉じていない項目（${open.length} 件・全 ${rm.items.length} 件）`, '', '閉じた項目（[x]・## Done の下）は出していません。全部はファイルで見る。'];
  let sec;
  let sub;
  for (const t of open) {
    if (t.section !== sec) {
      L.push('', `## ${t.section ?? '（見出しなし）'}`);
      sec = t.section;
      sub = undefined;
    }
    if (t.sub && t.sub !== sub) L.push('', `### ${t.sub}`);
    sub = t.sub;
    L.push(t.raw, ...t.notes);
  }
  return `${L.join('\n')}\n`;
}

// ───────── 外との通信 ─────────

export function defaultIo() {
  return {
    env: process.env,
    fetch: (url, init) => fetch(url, init),
    run: (cmd, args, { input } = {}) => {
      const r = spawnSync(cmd, args, { encoding: 'utf8', input, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'], maxBuffer: 64 << 20 });
      if (r.error) return { status: 127, stdout: '', stderr: r.error.code === 'ENOENT' ? `${cmd} が見つかりません` : r.error.message };
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    },
    // 受け箱の画面のサーバーが使う（サーバーを止めないため非同期）
    runAsync: (cmd, args) => new Promise((done) => {
      execFile(cmd, args, { encoding: 'utf8', timeout: 60_000, maxBuffer: 16 << 20 }, (err, stdout, stderr) => {
        done({ status: err ? (typeof err.code === 'number' ? err.code : 127) : 0, stdout: stdout ?? '', stderr: stderr || (err && typeof err.code !== 'number' ? err.message : '') });
      });
    }),
    sh: (command) => {
      const r = spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      return { status: r.error ? 127 : r.status, stdout: r.stdout ?? '', stderr: r.error ? r.error.message : r.stderr ?? '' };
    },
    today: null,
  };
}

const tokenCache = new Map();
// トークンを読む（値は返り値だけ・どこにも出さない）。失敗の文にはコマンドの終了コードと標準エラーの1行目だけを入れる。
function notionToken(list, io) {
  const key = list.tokenCommand ? `cmd:${list.tokenCommand}` : `env:${list.tokenEnv}`;
  if (tokenCache.has(key) && !io.noCache) return tokenCache.get(key);
  let tok;
  if (list.tokenEnv) {
    tok = String(io.env?.[list.tokenEnv] ?? '').trim();
    if (!tok) throw new ListError(`${list.id}: 環境変数 ${list.tokenEnv} が空です（Notion のトークン）`);
  } else {
    const r = io.sh(list.tokenCommand);
    tok = String(r.stdout ?? '').trim();
    if (r.status !== 0 || !tok) {
      const err = String(r.stderr ?? '').trim().split('\n')[0].slice(0, 200);
      throw new ListError(`${list.id}: トークンを出すコマンド（tokenCommand）が失敗しました（終了コード ${r.status}${tok ? '' : '・出力が空'}${err ? `: ${err}` : ''}）`);
    }
  }
  if (/\s/.test(tok)) throw new ListError(`${list.id}: トークンに空白が入っています（tokenCommand・tokenEnv の出力が1つの値か確かめる。値は出しません）`);
  tokenCache.set(key, tok);
  return tok;
}

async function notionApi(list, io, method, path, body) {
  const tok = notionToken(list, io);
  let res;
  try {
    res = await io.fetch(`https://api.notion.com/v1/${path}`, {
      method,
      headers: { Authorization: `Bearer ${tok}`, 'Notion-Version': NOTION_VERSION, 'Content-Type': 'application/json' },
      body: body == null ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    throw new ListError(`${list.id}: Notion に届きません（${e.cause?.code ?? e.message}）`);
  }
  let j = null;
  try {
    j = await res.json();
  } catch {
    j = null;
  }
  if (!res.ok) {
    const hint = res.status === 404 || j?.code === 'object_not_found' ? '（ID が違うか、トークンのインテグレーションにその DB が共有されていない）' : res.status === 401 ? '（トークンが無効）' : '';
    throw new ListError(`${list.id}: Notion API ${method} ${path.split('?')[0]} が ${res.status}: ${j?.code ?? ''} ${String(j?.message ?? '').slice(0, 300)}${hint}`);
  }
  return j;
}

// データソースの ID（dataSource が無ければ database から引く。DB にデータソースが複数あれば dataSource を書かせる）。
async function dataSourceOf(list, io) {
  if (list.dataSource) return list.dataSource;
  const db = await notionApi(list, io, 'GET', `databases/${list.database}`);
  const ds = db.data_sources ?? [];
  if (ds.length !== 1) throw new ListError(`${list.id}: DB のデータソースが ${ds.length} 個あります。cos.json に dataSource を書く（${ds.map((d) => `${d.id} ${d.name ?? ''}`).join('・')}）`);
  list.dataSource = notionId(ds[0].id);
  return list.dataSource;
}

const NOTION_TYPE = { text: 'rich_text' };
const notionType = (t) => NOTION_TYPE[t] ?? t;
const rich = (s) => [{ type: 'text', text: { content: String(s).slice(0, 2000) } }];

export function notionPropValue(type, v) {
  switch (type) {
    case 'title': return { title: rich(v) };
    case 'text': return { rich_text: rich(v) };
    case 'select': return { select: { name: v } };
    case 'status': return { status: { name: v } };
    case 'multi_select': return { multi_select: v.map((name) => ({ name })) };
    case 'date': return { date: { start: v } };
    case 'number': return { number: v };
    case 'checkbox': return { checkbox: v };
    case 'url': return { url: v };
    case 'email': return { email: v };
    case 'people': return { people: v.map((id) => ({ id })) };
    case 'relation': return { relation: v.map((id) => ({ id })) };
    default: throw new ListError(`書けない型: ${type}`);
  }
}

// Notion のページを作る本文（純関数）。titleProp は題を入れる列の名前。
export function notionCreateBody(list, dataSource, titleProp, input) {
  const properties = { [titleProp]: notionPropValue('title', input.title) };
  for (const f of list.fields) {
    if (f.type === 'title' || input.values[f.name] == null) continue;
    properties[f.property] = notionPropValue(f.type, input.values[f.name]);
  }
  const children = input.body
    ? input.body.split(/\r?\n/).flatMap((l) => {
      const parts = [];
      for (let i = 0; i < Math.max(l.length, 1); i += 2000) parts.push(l.slice(i, i + 2000));
      return parts.map((p) => ({ object: 'block', type: 'paragraph', paragraph: { rich_text: p ? rich(p) : [] } }));
    }).slice(0, 100)
    : undefined;
  return { parent: { type: 'data_source_id', data_source_id: dataSource }, properties, ...(children ? { children } : {}) };
}

// 絞り込み（filter・--open の closed）を Notion の filter に（純関数）。
export function notionQueryFilter(list, { open = false } = {}) {
  const and = [];
  for (const [name, v] of Object.entries(list.filter ?? {})) {
    const f = list.fields.find((x) => x.name === name);
    const p = f.property;
    const t = notionType(f.type);
    if (MULTI.has(f.type)) for (const x of v) and.push({ property: p, [t]: { contains: x } });
    else and.push({ property: p, [t]: { equals: v } });
  }
  if (open && list.closed) {
    const f = list.fields.find((x) => x.name === list.closed.field);
    if (f.type === 'checkbox') and.push({ property: f.property, checkbox: { equals: false } });
    else for (const v of list.closed.values) and.push({ property: f.property, [f.type]: { does_not_equal: v } });
  }
  return and.length ? { and } : undefined;
}

// Notion のプロパティを1行の文字に。
export function notionPropText(p) {
  if (!p) return '';
  const txt = (a) => (a ?? []).map((x) => x.plain_text ?? x.text?.content ?? '').join('');
  switch (p.type) {
    case 'title': return txt(p.title);
    case 'rich_text': return txt(p.rich_text);
    case 'select': return p.select?.name ?? '';
    case 'status': return p.status?.name ?? '';
    case 'multi_select': return (p.multi_select ?? []).map((x) => x.name).join(',');
    case 'date': return p.date ? `${p.date.start}${p.date.end ? `〜${p.date.end}` : ''}` : '';
    case 'number': return p.number == null ? '' : String(p.number);
    case 'checkbox': return p.checkbox ? 'true' : 'false';
    case 'url': return p.url ?? '';
    case 'email': return p.email ?? '';
    case 'phone_number': return p.phone_number ?? '';
    case 'people': return (p.people ?? []).map((x) => x.name ?? x.id).join(',');
    case 'relation': return (p.relation ?? []).map((x) => x.id.replaceAll('-', '').slice(0, 8)).join(',');
    case 'formula': {
      const v = p.formula?.[p.formula?.type];
      return v == null ? '' : p.formula.type === 'date' ? notionPropText({ type: 'date', date: v }) : String(v);
    }
    case 'rollup': {
      const r = p.rollup;
      if (!r) return '';
      if (r.type === 'array') return (r.array ?? []).map(notionPropText).filter(Boolean).join(',');
      return r.type === 'date' ? notionPropText({ type: 'date', date: r.date }) : r[r.type] == null ? '' : String(r[r.type]);
    }
    case 'unique_id': return p.unique_id ? `${p.unique_id.prefix ? `${p.unique_id.prefix}-` : ''}${p.unique_id.number}` : '';
    case 'created_time': return p.created_time ?? '';
    case 'last_edited_time': return p.last_edited_time ?? '';
    case 'created_by': return p.created_by?.name ?? '';
    case 'last_edited_by': return p.last_edited_by?.name ?? '';
    default: return '';
  }
}

// Notion のプロパティを型どおりの値に（list --json・画面の一覧）。空は null（multi_select・people・relation は空の配列）。
//   title・rich_text・select・status・url・email → 文字・multi_select → 文字の配列・date → { start, end }・number → 数・checkbox → 真偽・
//   people → [{ id, name }]（メールは持たない）・relation → [ページの ID]・formula・rollup → 中の型の値（読めなければ文字）
export function notionPropRead(p) {
  if (!p) return null;
  const s = (x) => (x == null || x === '' ? null : x);
  switch (p.type) {
    case 'title': case 'rich_text': return s(notionPropText(p));
    case 'select': return p.select?.name ?? null;
    case 'status': return p.status?.name ?? null;
    case 'multi_select': return (p.multi_select ?? []).map((x) => x.name);
    case 'date': return p.date ? { start: p.date.start, end: p.date.end ?? null } : null;
    case 'number': return p.number ?? null;
    case 'checkbox': return Boolean(p.checkbox);
    case 'url': return s(p.url);
    case 'email': return s(p.email);
    case 'phone_number': return s(p.phone_number);
    case 'people': return (p.people ?? []).map((x) => ({ id: x.id, name: x.name ?? null }));
    case 'relation': return (p.relation ?? []).map((x) => x.id);
    case 'formula': {
      const t = p.formula?.type;
      const v = p.formula?.[t];
      return v == null ? null : t === 'date' ? { start: v.start, end: v.end ?? null } : v;
    }
    case 'created_time': case 'last_edited_time': return s(p[p.type]);
    case 'created_by': case 'last_edited_by': return p[p.type] ? { id: p[p.type].id, name: p[p.type].name ?? null } : null;
    default: return s(notionPropText(p));
  }
}

const OTHER_MAX = 30; // fields に無いプロパティを持つ数の上限（画面では折りたたむ）
const OTHER_TEXT_MAX = 120;

// Notion のページを1件に（list・show・画面の一覧）。
//   fields: { fields の name: 1行の文字 }（今までどおり・CLI の表示）
//   props: [{ name, property, type, value（型どおり）, text, role? }]（fields に書いた項目。role は state・due・filter）
//   other: [{ name, type, text }]（fields に無いプロパティで、値のあるもの）
//   state: 状態（closed の項目か、fields の最初の status の値）・due: 期日（fields の最初の date の start）・updatedAt: 最後に変えた時刻
function notionItem(list, page) {
  const props = page.properties ?? {};
  const titleEntry = Object.entries(props).find(([, v]) => v.type === 'title');
  const fields = {};
  for (const f of list.fields) if (f.type !== 'title') fields[f.name] = notionPropText(props[f.property]);
  let closed = false;
  if (list.closed) closed = list.closed.values.map(String).includes(fields[list.closed.field]);
  const stateF = list.closed ? list.fields.find((f) => f.name === list.closed.field && f.type !== 'checkbox') : list.fields.find((f) => f.type === 'status');
  const dueF = list.fields.find((f) => f.type === 'date');
  const known = new Set(list.fields.map((f) => f.property));
  const meta = list.fields.filter((f) => f.type !== 'title').map((f) => {
    const p = props[f.property];
    const role = f === stateF ? 'state' : f === dueF ? 'due' : list.filter?.[f.name] != null ? 'filter' : undefined;
    return { name: f.name, property: f.property, type: p?.type ?? notionType(f.type), value: notionPropRead(p), text: notionPropText(p), ...(role ? { role } : {}) };
  });
  const other = [];
  for (const [k, v] of Object.entries(props)) {
    if (known.has(k) || v.type === 'title' || other.length >= OTHER_MAX) continue;
    const text = notionPropText(v);
    if (text === '' || (v.type === 'checkbox' && !v.checkbox)) continue;
    other.push({ name: k, type: v.type, text: text.length > OTHER_TEXT_MAX ? `${text.slice(0, OTHER_TEXT_MAX)}…` : text });
  }
  const st = stateF ? fields[stateF.name] : notionPropText(Object.values(props).find((v) => v.type === 'status'));
  const due = dueF ? notionPropRead(props[dueF.property])?.start ?? null : null;
  return {
    ref: page.id, url: page.url, title: titleEntry ? notionPropText(titleEntry[1]) : '', closed, state: st || null, due, updatedAt: page.last_edited_time ?? null,
    fields, props: meta, other, raw: props,
  };
}

// DB の実物と fields のずれ（純関数）。schema は data_sources の properties（{ 名前: { type, select: { options } … } }）。
// 返すもの: { errors: [...], warnings: [...], titleProp }。
export function notionCompare(list, properties) {
  const errors = [];
  const warnings = [];
  const entries = Object.entries(properties ?? {});
  const titleProp = entries.find(([, v]) => v.type === 'title')?.[0] ?? null;
  if (!titleProp) errors.push('DB に title の列が見つかりません');
  for (const f of list.fields) {
    const p = properties[f.property];
    if (!p) {
      errors.push(`fields「${f.name}」の列「${f.property}」が DB にありません（DB の列: ${entries.map(([k]) => k).join('・')}）`);
      continue;
    }
    if (p.type !== notionType(f.type)) {
      errors.push(`fields「${f.name}」の型が違います: fields は ${f.type}・DB の「${f.property}」は ${p.type}${FIELD_TYPES.includes(p.type) || p.type === 'rich_text' ? `（fields には type: "${p.type === 'rich_text' ? 'text' : p.type}" と書く）` : ''}${['formula', 'rollup', 'created_time', 'created_by', 'last_edited_time', 'last_edited_by', 'unique_id'].includes(p.type) ? '（自動で決まる列なので書けません。fields から外す）' : ''}`);
      continue;
    }
    if (CHOICE.has(f.type)) {
      const actual = (p[p.type]?.options ?? []).map((o) => o.name);
      if (f.options) {
        const missing = f.options.filter((o) => !actual.includes(o));
        if (missing.length) errors.push(`fields「${f.name}」の選択肢が DB にありません: ${qj(missing)}（DB の選択肢: ${qj(actual)}）`);
        const extra = actual.filter((o) => !f.options.includes(o));
        if (extra.length) warnings.push(`fields「${f.name}」: DB にある選択肢のうち fields に無いもの: ${qj(extra)}（使わないなら そのままでよい）`);
      } else if (actual.length && f.type !== 'multi_select') {
        warnings.push(`fields「${f.name}」に options が無いので、書く前に選択肢を検査できません（DB の選択肢: ${qj(actual)}）`);
      }
      const check = (vals, what) => {
        const bad = [].concat(vals).filter((v) => !actual.includes(v));
        if (bad.length) errors.push(`${what}「${f.name}」の値が DB の選択肢にありません: ${qj(bad)}`);
      };
      if (f.default != null) check(f.default, 'default の');
      if (list.filter?.[f.name] != null) check(list.filter[f.name], 'filter の');
    }
  }
  const titleField = list.fields.find((f) => f.type === 'title');
  if (titleField && titleProp && titleField.property !== titleProp) errors.push(`fields「${titleField.name}」（title）の列「${titleField.property}」は DB の題の列ではありません（題の列は「${titleProp}」）`);
  return { errors, warnings, titleProp };
}

function gh(io, args, what) {
  const r = io.run('gh', args);
  if (r.status !== 0) throw new ListError(`${what}: gh ${args.slice(0, 2).join(' ')} が失敗しました: ${String(r.stderr || r.stdout).trim().split('\n')[0].slice(0, 300)}`);
  return r.stdout;
}

function todayOf(io) {
  if (io.today) return io.today;
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function localInput(list, input) {
  const dueField = list.fields.find((f) => f.as === 'due');
  const due = dueField ? input.values[dueField.name] ?? null : null;
  const notes = [];
  if (input.body) notes.push(input.body.replace(/\s*\r?\n\s*/g, ' '));
  for (const f of list.fields) {
    if (f === dueField || input.values[f.name] == null) continue;
    notes.push(`${f.name}: ${[].concat(input.values[f.name]).join(',')}`);
  }
  return { title: input.title, due: due == null ? null : String(due), note: notes.join('・') || null };
}

function todoGuard(fn) {
  try {
    return fn();
  } catch (e) {
    if (e instanceof TodoError) throw new ListError(e.message);
    throw e;
  }
}

// ───────── リストの操作（type ごと） ─────────

// 1件の形（list --json・画面の一覧の行。共通部分は ITEM_SOURCES の上。type ごとに足すもの）:
//   github: number・state（open／closed）・labels [{ name, color }]・assignees [login]・milestone・updatedAt・createdAt
//   notion: state（closed の項目か status の値）・due（最初の date の start）・updatedAt・props・other（notionItem）
//   local-md: state（done か todofile の dueState: overdue today startable future noted anytime unreadable）・due（書いてある期日の文字）・
//     dueDate（読めた期日 YYYY-MM-DD）・note（補足）
//   roadmap: key（ID・画面の行の頭に出す）・state（未着手・進行中・確認待ち・完了）・section（Now など）・milestone（### の小見出し）・
//     note（字下げの補足を1行に）・line（ファイルの何行目か）
function githubItem(x) {
  return {
    ref: String(x.number), number: x.number, url: x.url, title: x.title, closed: x.state !== 'OPEN', state: String(x.state ?? '').toLowerCase() || null, due: null,
    labels: (x.labels ?? []).map((l) => ({ name: l.name, color: l.color ?? null })), assignees: (x.assignees ?? []).map((a) => a.login),
    milestone: x.milestone?.title ?? null, updatedAt: x.updatedAt ?? null, createdAt: x.createdAt ?? null,
    fields: { state: x.state, labels: (x.labels ?? []).map((l) => l.name).join(','), assignees: (x.assignees ?? []).map((a) => a.login).join(',') },
  };
}

function localItem(t, today) {
  const state = t.done ? 'done' : dueState(t, today);
  return {
    ref: t.id, title: t.title, closed: t.done, state, due: t.readable ? t.dueText : null, dueDate: t.due ?? null, note: t.note || null,
    fields: { due: t.readable ? t.dueText : '', state, note: t.note },
  };
}

// 並び（notion・github）: 期日のあるものを先に期日の近い順（過ぎたものが先頭）、次に更新の新しい順。local-md は todofile の sortTodos。
export function sortListItems(items) {
  return [...items].sort((a, b) => {
    const da = a.due ? String(a.due).slice(0, 10) : null;
    const db = b.due ? String(b.due).slice(0, 10) : null;
    if (da !== db) return da == null ? 1 : db == null ? -1 : da.localeCompare(db);
    return String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''));
  });
}

async function ghAsync(io, args, what) {
  const r = io.runAsync ? await io.runAsync('gh', args) : io.run('gh', args);
  if (r.status !== 0) throw new ListError(`${what}: gh ${args.slice(0, 2).join(' ')} が失敗しました: ${String(r.stderr || r.stdout).trim().split('\n')[0].slice(0, 300)}`);
  return r.stdout;
}

// 種類ごとの一覧の取り出し方（list・--json・画面の一覧が使う）。新しい種類は、ここに1つ足す:
//   page(list, { open, limit }, io) → Promise<{ items: [1件の形], more（limit より多いか）, total?（未完了の件数が分かるなら）}>
//   1件の形の共通部分（画面の行が使う）: ref・url?・key?（行の頭に出す短い ID）・title・closed・state（状態の1語か null）・due（期日・無ければ null）・
//   updatedAt?・fields（{ 名前: 1行の文字 }。CLI の表示）。種類だけのもの（labels・assignees・milestone・number・props・other・note など）は
//   足してよい。画面（inbox-ui/lists.js の lpRow）は、あるものだけを出す。
//   並びは種類の側で決める（期日の近い順→更新の新しい順なら sortListItems）。open: true なら未完了だけ。
const ITEM_SOURCES = {
  'local-md': {
    async page(list, { open, limit }, io) {
      const today = todayOf(io);
      const all = todoGuard(() => sortTodos(readTodoFile(list.file, today), today)).filter((t) => !open || !t.done);
      return { items: all.slice(0, limit).map((t) => localItem(t, today)), more: all.length > limit, total: all.length };
    },
  },
  github: {
    async page(list, { open, limit }, io) {
      // 更新の新しい順で limit + 1 件（多いかどうかを知るため）
      const args = ['issue', 'list', '-R', list.repo, '--state', open ? 'open' : 'all', '--limit', String(limit + 1), '--search', 'sort:updated-desc',
        '--json', 'number,title,state,url,labels,assignees,milestone,updatedAt,createdAt'];
      for (const l of list.labels) args.push('--label', l);
      const got = JSON.parse(await ghAsync(io, args, list.id)).map(githubItem);
      return { items: sortListItems(got.slice(0, limit)), more: got.length > limit };
    },
  },
  roadmap: {
    // ファイルの順（Now が先頭）。閉じたもの（[x]・## Done の下）は open で外す
    async page(list, { open, limit }) {
      const all = roadmapGuard(list, () => readRoadmap(list.file)).items.filter((t) => !open || !t.closed);
      return { items: all.slice(0, limit).map(roadmapItem), more: all.length > limit, total: all.length };
    },
  },
  notion: {
    async page(list, { open, limit }, io) {
      const ds = await dataSourceOf(list, io);
      // 期日（fields の最初の date）の近い順、次に更新の新しい順。期日の空の行は Notion が後ろに並べる
      const dueF = list.fields.find((f) => f.type === 'date');
      const sorts = [...(dueF ? [{ property: dueF.property, direction: 'ascending' }] : []), { timestamp: 'last_edited_time', direction: 'descending' }];
      const out = [];
      let cursor;
      do {
        const j = await notionApi(list, io, 'POST', `data_sources/${ds}/query`, {
          page_size: Math.min(100, limit + 1 - out.length), filter: notionQueryFilter(list, { open }), start_cursor: cursor, sorts,
        });
        for (const p of j.results ?? []) out.push(notionItem(list, p));
        cursor = j.has_more ? j.next_cursor : null;
      } while (cursor && out.length <= limit);
      return { items: out.slice(0, limit), more: out.length > limit || Boolean(cursor) };
    },
  },
};

// 項目の一覧と、limit より多いか（more）。返すもの: { items: [1件の形], more, total? }。
export async function listItemsPage(list, { open = false, limit = 50 } = {}, io = defaultIo()) {
  const src = ITEM_SOURCES[list.type];
  if (!src) throw new ListError(`${list.id}: 種類 ${list.type} は一覧を出せません`);
  return src.page(list, { open, limit }, io);
}

// 項目の一覧（cos issue list）。返すもの: [1件の形]
export async function listItems(list, opts = {}, io = defaultIo()) {
  return (await listItemsPage(list, opts, io)).items;
}

export async function showItem(list, ref, io = defaultIo()) {
  const r = parseRef(list, ref);
  if (r.error) throw new ListError(r.error);
  if (list.type === 'roadmap') {
    const t = roadmapGuard(list, () => readRoadmap(list.file)).items.find((x) => x.id === r.ref);
    if (!t) throw new ListError(`${list.id}: ${r.ref} は ${basename(list.file)} にありません`);
    return { ref: t.id, title: t.title, closed: t.closed, fields: { ...roadmapFields(t), note: '', line: `${basename(list.file)}:${t.lineNo}` }, body: [t.raw, ...t.notes].join('\n') };
  }
  if (list.type === 'local-md') {
    const today = todayOf(io);
    const t = todoGuard(() => findTodo(readTodoFile(list.file, today), r.ref));
    const it = localItem(t, today);
    return { ...it, fields: { ...it.fields, line: t.raw } };
  }
  if (list.type === 'github') {
    const x = JSON.parse(gh(io, ['issue', 'view', r.ref, '-R', list.repo, '--json', 'number,title,state,url,body,labels,assignees,milestone,updatedAt,createdAt'], list.id));
    return { ...githubItem(x), body: x.body };
  }
  const page = await notionApi(list, io, 'GET', `pages/${r.ref}`);
  const it = notionItem(list, page);
  const all = {};
  for (const [k, v] of Object.entries(page.properties ?? {})) all[k] = notionPropText(v);
  return { ...it, raw: undefined, properties: all };
}

// 書く前に通信の要らない検査を済ませてから書く。errors があれば ListError（書かない）。返すもの: { ref, url?, title }。
export async function addItem(list, { title, body, pairs }, { dryRun = false, commit = true } = {}, io = defaultIo()) {
  if (list.type === 'roadmap') throw new ListError(`${list.id} には書けません（roadmap は読むだけ）。${basename(list.file)} への追加はリポジトリの手順で${list.rules ? `（${list.rules}）` : ''}`);
  const input = validateInput(list, { title, body, pairs });
  if (list.type === 'local-md') {
    try {
      todoLine(localInput(list, input), todayOf(io));
    } catch (e) {
      if (e instanceof TodoError) input.errors.push(e.message);
      else throw e;
    }
  }
  if (input.errors.length) {
    const e = new ListError(`${list.id} に書きませんでした:\n${input.errors.map((x) => `  - ${x}`).join('\n')}\n  （項目の一覧: cos ${list.kind} fields ${list.id}）`);
    e.errors = input.errors;
    throw e;
  }
  if (list.type === 'local-md') {
    if (dryRun) return { dryRun: true, line: todoLine(localInput(list, input), todayOf(io)) };
    const r = todoGuard(() => addTodoToFile(list.file, localInput(list, input), { today: todayOf(io), commit }));
    return { ref: r.todo.id, title: r.todo.title, commit: r.commit };
  }
  if (list.type === 'github') {
    const labels = [...list.labels];
    const assignees = [];
    const lines = [];
    for (const f of list.fields) {
      const v = input.values[f.name];
      if (v == null) continue;
      if (f.as === 'label') labels.push(...[].concat(v));
      else if (f.as === 'assignee') assignees.push(...[].concat(v));
      else lines.push(`- ${f.name}: ${[].concat(v).join(', ')}`);
    }
    const bodyText = [input.body, lines.join('\n')].filter(Boolean).join('\n\n');
    const args = ['issue', 'create', '-R', list.repo, '--title', input.title, '--body', bodyText || ' '];
    for (const l of [...new Set(labels)]) args.push('--label', l);
    for (const a of [...new Set(assignees)]) args.push('--assignee', a);
    if (dryRun) return { dryRun: true, gh: args };
    const out = gh(io, args, list.id).trim().split('\n').at(-1);
    return { ref: out, url: out, title: input.title };
  }
  let titleProp = list.fields.find((f) => f.type === 'title')?.property;
  const ds = await dataSourceOf(list, io);
  if (!titleProp) {
    const src = await notionApi(list, io, 'GET', `data_sources/${ds}`);
    titleProp = Object.entries(src.properties ?? {}).find(([, v]) => v.type === 'title')?.[0];
    if (!titleProp) throw new ListError(`${list.id}: DB に題の列が見つかりません`);
  }
  const reqBody = notionCreateBody(list, ds, titleProp, input);
  if (dryRun) return { dryRun: true, notion: reqBody };
  const page = await notionApi(list, io, 'POST', 'pages', reqBody);
  return { ref: page.url ?? page.id, url: page.url, id: page.id, title: input.title };
}

// 設定の自己検証の、届くか・実物と合うかの部分（形は parseItemLists で済んでいる）。返すもの: { errors, warnings, info }。
export async function checkList(list, io = defaultIo()) {
  const errors = [];
  const warnings = [];
  const info = [];
  if (list.rules && !/^https?:\/\//.test(list.rules) && !existsSync(list.rules)) errors.push(`rules（使い分けのドキュメント）のファイルがありません: ${list.rules}`);
  try {
    if (list.type === 'roadmap') {
      if (!existsSync(list.file)) errors.push(`ファイルがありません: ${list.file}`);
      else {
        const rm = roadmapGuard(list, () => readRoadmap(list.file));
        const open = rm.items.filter((t) => !t.closed);
        const by = (st) => open.filter((t) => t.status === st).length;
        info.push(`${list.file}・項目 ${rm.items.length}（未完了 ${open.length}: 未着手 ${by(' ')}・進行中 ${by('~')}・確認待ち ${by('?')}）`);
        if (!rm.items.length) errors.push('項目の行（- [ ] M1-1 …）が1つも読めません（書式か file を確かめる）');
        for (const sec of ['Now', 'Next', 'Later']) if (!rm.sections.includes(sec)) warnings.push(`## ${sec} の見出しがありません`);
        if (rm.dups.length) warnings.push(`ID が重なっています: ${rm.dups.slice(0, 10).join('・')}${rm.dups.length > 10 ? ` ほか ${rm.dups.length - 10}` : ''}（show・spawn は最初の行を使う）`);
        if (rm.bad.length) warnings.push(`項目の形で読めない行が ${rm.bad.length} 行あります（${rm.bad.slice(0, 3).map((b) => `${b.lineNo} 行目`).join('・')}。- [ ] M1-1 本文 の形）`);
      }
    } else if (list.type === 'local-md') {
      if (!existsSync(list.file)) errors.push(`ファイルがありません: ${list.file}`);
      else {
        const todos = todoGuard(() => readTodoFile(list.file, todayOf(io)));
        const bad = todos.filter((t) => !t.readable).length;
        info.push(`${list.file}・行 ${todos.length}（未完了 ${todos.filter((t) => !t.done).length}）`);
        if (bad) warnings.push(`期日の読めない行が ${bad} 行あります（cos ${list.kind} list ${list.id} で見る）`);
      }
    } else if (list.type === 'github') {
      const repo = JSON.parse(gh(io, ['repo', 'view', list.repo, '--json', 'nameWithOwner,hasIssuesEnabled'], list.id));
      if (repo.hasIssuesEnabled === false) errors.push(`${list.repo} は Issues が無効です`);
      const labels = JSON.parse(gh(io, ['label', 'list', '-R', list.repo, '--json', 'name', '--limit', '1000'], list.id)).map((l) => l.name);
      const missing = list.labels.filter((l) => !labels.includes(l));
      if (missing.length) errors.push(`ラベルが ${list.repo} にありません: ${qj(missing)}`);
      for (const f of list.fields.filter((x) => x.as === 'label')) {
        const m = (f.options ?? []).filter((o) => !labels.includes(o));
        if (m.length) errors.push(`fields「${f.name}」（as: label）の選択肢がラベルにありません: ${qj(m)}`);
      }
      info.push(`${repo.nameWithOwner}・ラベル ${list.labels.join(',') || '（絞らない）'}`);
    } else {
      const ds = await dataSourceOf(list, io);
      const src = await notionApi(list, io, 'GET', `data_sources/${ds}`);
      const c = notionCompare(list, src.properties);
      errors.push(...c.errors);
      warnings.push(...c.warnings);
      const name = notionPropText({ type: 'title', title: src.title }) || src.name || '';
      info.push(`データソース ${ds}${name ? `「${name}」` : ''}・題の列「${c.titleProp ?? '?'}」${Object.keys(list.filter).length ? `・絞り込み ${Object.entries(list.filter).map(([k, v]) => `${k}=${[].concat(v).join(',')}`).join(' ')}` : ''}`);
      if (!c.errors.length) {
        // 絞り込みで1件以上引けるか（0件なら値の取り違えかもしれない）
        const j = await notionApi(list, io, 'POST', `data_sources/${ds}/query`, { page_size: 1, filter: notionQueryFilter(list) });
        if (!(j.results ?? []).length) warnings.push('このリストの絞り込みで引ける行が0件です（filter の値か、まだ空のリストか確かめる）');
      }
    }
  } catch (e) {
    if (e instanceof ListError || e instanceof SyntaxError) errors.push(e.message);
    else throw e;
  }
  return { errors, warnings, info };
}

// ───────── 受け箱の画面に出すリンクとサマリ ─────────
// 画面は CoS ごとのリストをチップ（リンクとサマリ）として出し、押すと未完了の一覧（openListItems）を出す。
// 件数は外の API を画面のたびに叩かないよう、サーバーの中でリストごとに COUNT_TTL_MS だけ覚え、古くなったら裏で数え直す
// （数え直しのあいだは前の数を出す・失敗したら数を出さずにリンクだけ）。トークン・tokenCommand は出さない。

const COUNT_TTL_MS = 10 * 60_000;

// 「開く」の行き先（純関数）。local-md・roadmap は画面の API（/api/lists/file）で中身を出すので、ここでは null。
export function listLink(list) {
  if (list.url) return list.url;
  if (list.type === 'github') {
    const q = ['is:issue', 'is:open', ...list.labels.map((l) => `label:"${l}"`)].join(' ');
    return `https://github.com/${list.repo}/issues?q=${encodeURIComponent(q)}`;
  }
  if (list.type === 'notion' && list.database) return `https://www.notion.so/${list.database.replaceAll('-', '')}`;
  return null;
}

async function countOpen(list, io) {
  if (list.type === 'roadmap') return { n: roadmapGuard(list, () => readRoadmap(list.file)).items.filter((t) => !t.closed).length, open: true };
  if (list.type === 'local-md') {
    return { n: readTodoFile(list.file, todayOf(io)).filter((t) => !t.done).length, open: true };
  }
  if (list.type === 'github') {
    const q = [`repo:${list.repo}`, 'is:issue', 'is:open', ...list.labels.map((l) => `label:"${l}"`)].join(' ');
    const r = await io.runAsync('gh', ['api', '-X', 'GET', 'search/issues', '-f', `q=${q}`, '-f', 'per_page=1', '--jq', '.total_count']);
    const n = Number(String(r.stdout).trim());
    if (r.status !== 0 || !Number.isInteger(n)) throw new ListError(`gh で数えられません: ${String(r.stderr || r.stdout).trim().split('\n')[0].slice(0, 200)}`);
    return { n, open: true };
  }
  const ds = await dataSourceOf(list, io);
  let n = 0;
  let cursor;
  do {
    const j = await notionApi(list, io, 'POST', `data_sources/${ds}/query`, { page_size: 100, filter: notionQueryFilter(list, { open: true }), start_cursor: cursor });
    n += (j.results ?? []).length;
    cursor = j.has_more ? j.next_cursor : null;
  } while (cursor && n < COUNT_CAP);
  return { n, more: Boolean(cursor), open: Boolean(list.closed) };
}

// 覚えのキー（リストの中身ごと＝設定を変えたら取り直す）
const listCacheKey = (list) => JSON.stringify([list.kind, list.id, list.type, list.file, list.database, list.dataSource, list.repo, list.labels, list.filter, list.closed, list.fields.map((f) => [f.name, f.type, f.property]), list.tokenCommand, list.tokenEnv]);

// 件数の覚え。
export function makeCountCache({ ttlMs = COUNT_TTL_MS } = {}) {
  const m = new Map();
  return {
    // 数え終わった値があれば返す（数え直しは始めない。一覧の「ほか n 件」用）
    peek(list) {
      return m.get(listCacheKey(list))?.value ?? null;
    },
    // いま出せる数（無ければ null）を返し、古ければ裏で数え直しを始める。onDone は数え直しが終わったとき（試験用）。
    get(list, io, nowMs = Date.now(), onDone = null) {
      const key = listCacheKey(list);
      let e = m.get(key);
      if (!e) m.set(key, (e = { at: 0, value: null, error: null, pending: null }));
      if (!e.pending && nowMs - e.at >= ttlMs) {
        e.pending = countOpen(list, io)
          .then((v) => Object.assign(e, { value: v, error: null }))
          .catch((err) => Object.assign(e, { value: null, error: err instanceof ListError ? err.message : `数えられません: ${err.message}` }))
          .finally(() => {
            e.at = Date.now();
            e.pending = null;
            onDone?.(e);
          });
      }
      return { value: e.value, error: e.error, at: e.at ? new Date(e.at).toISOString() : null, counting: Boolean(e.pending) };
    },
  };
}

const TYPE_MARK = { notion: 'Notion', github: 'GitHub', 'local-md': 'Markdown', roadmap: 'ROADMAP' };

// その CoS の課題リスト・タスクリストを、画面に出す形で（GET /api/chiefs の lists）。
// 設定が無ければ空・読めなければ { error }。local-md はファイルの名前だけ（中身は /api/lists/file）。
function chiefLists(chiefDir, { home, read = (f) => readFileSync(f, 'utf8') } = {}) {
  let cfg;
  try {
    cfg = JSON.parse(read(join(chiefDir, '.claude', 'cos.json')));
  } catch {
    return { lists: [] };
  }
  try {
    return {
      lists: [
        ...parseItemLists(cfg.issueLists, 'issue', { base: chiefDir, home }),
        ...parseItemLists(cfg.taskLists, 'task', { base: chiefDir, home, todoFiles: cfg.todoFiles }),
      ],
    };
  } catch (e) {
    return { lists: [], error: `cos.json の ${e.message}` };
  }
}

export function publicLists(chiefDir, { home, io = defaultIo(), cache = null, nowMs = Date.now(), read = (f) => readFileSync(f, 'utf8') } = {}) {
  const got = chiefLists(chiefDir, { home, read });
  if (got.error) return { lists: [], error: got.error };
  const { lists } = got;
  return {
    lists: lists.map((l) => {
      const out = {
        kind: l.kind, id: l.id, type: l.type, typeLabel: TYPE_MARK[l.type], description: l.description, url: listLink(l),
        filter: Object.keys(l.filter ?? {}).map((k) => l.fields.find((f) => f.name === k)?.property ?? k),
      };
      if (l.type === 'local-md' || l.type === 'roadmap') out.file = basename(l.file);
      if (l.type === 'github') out.where = `${l.repo}${l.labels.length ? ` ・ ${l.labels.join(', ')}` : ''}`;
      if (l.fromTodoFiles) out.fromTodoFiles = true;
      if (l.count && cache) {
        const c = cache.get(l, io, nowMs);
        if (c.value) Object.assign(out, { count: c.value.n, countMore: c.value.more || undefined, countOpen: c.value.open, countAt: c.at });
        else if (c.error) out.countError = c.error;
      }
      return out;
    }),
  };
}

// ───────── 受け箱の画面の一覧（チップを押すと出るポップオーバー・GET /api/lists/items） ─────────
// 開いたときに取る（件数のように裏で回し続けない）。同じリストを ITEMS_TTL_MS のあいだは覚えたものを返し、取っている途中なら同じ取得を待つ。
// 取るのは未完了の上から ITEMS_LIMIT 件だけ（notion は1回の問い合わせ・github は1回の gh）。重い DB・count: false のリストも、
// 押したときに同じ1回だけ取る（件数を数えないので「ほか n 件」の n は出さず「ほかにもあります」）。
// 読むだけ（書き換えない）。トークン・tokenCommand・手元のパスは出さない。
export const ITEMS_LIMIT = 50;
const ITEMS_TTL_MS = 60_000;

export function makeItemsCache({ ttlMs = ITEMS_TTL_MS } = {}) {
  const m = new Map();
  return {
    // fetch は () => Promise<値>。失敗は覚えない（次に開いたときに取り直す）
    get(list, fetch, nowMs = Date.now(), { fresh = false } = {}) {
      const key = listCacheKey(list);
      const e = m.get(key);
      if (e?.pending) return e.pending;
      if (e && !fresh && nowMs - e.at < ttlMs) return Promise.resolve(e.value);
      const pending = fetch().then((v) => {
        m.set(key, { at: Date.now(), value: v, pending: null });
        return v;
      }, (err) => {
        m.delete(key);
        throw err;
      });
      m.set(key, { ...(e ?? {}), pending });
      return pending;
    },
  };
}

// 1件を画面に出す形に（raw を外す）
const publicItem = ({ raw, ...x }) => x;

// その CoS のリスト1つの未完了の一覧。listKey は "<kind>:<id>"。返すもの: { status, json }。
//   json: { list: { kind, id, type, typeLabel, url, open }, items, shown, total?, more, at, error? }
//   open: 未完了だけに絞れたか（notion は closed があるときだけ）・total: 未完了の件数が分かれば（local-md は数える・ほかは件数の覚え）
export async function openListItems(chiefDir, listKey, { home, io = defaultIo(), cache = null, counts = null, read = (f) => readFileSync(f, 'utf8'), limit = ITEMS_LIMIT, fresh = false } = {}) {
  const got = chiefLists(chiefDir, { home, read });
  if (got.error) return { status: 400, json: { error: got.error } };
  const [kind, ...rest] = String(listKey ?? '').split(':');
  const id = rest.join(':');
  const l = got.lists.find((x) => x.kind === kind && x.id === id);
  if (!l) return { status: 404, json: { error: `その CoS に「${listKey}」のリストはありません` } };
  const open = l.type !== 'notion' || Boolean(l.closed);
  const head = { kind: l.kind, id: l.id, type: l.type, typeLabel: TYPE_MARK[l.type], description: l.description, url: listLink(l), open };
  const fetchIt = async () => ({ ...(await listItemsPage(l, { open: true, limit }, io)), at: new Date().toISOString() });
  // 件数の覚えは取る前に引く（notion は取ると l.dataSource が埋まり、覚えのキーが変わる）
  const counted = l.count ? counts?.peek(l) ?? null : null;
  try {
    const page = await (cache ? cache.get(l, fetchIt, Date.now(), { fresh }) : fetchIt());
    let total = page.total ?? null;
    const c = total == null ? counted : null;
    if (c && !c.more && open && c.n >= page.items.length) total = c.n;
    return { status: 200, json: { list: head, items: page.items.map(publicItem), shown: page.items.length, total, more: page.more || (total != null && total > page.items.length), at: page.at } };
  } catch (e) {
    const msg = e instanceof ListError || e instanceof SyntaxError || e instanceof TodoError ? e.message : `取れません: ${e.message}`;
    return { status: 200, json: { list: head, items: [], shown: 0, more: false, error: msg } };
  }
}

// 画面の「開く」で中身を出してよい local-md のファイル（その CoS の設定にあるものだけ）。listKey は "<kind>:<id>"。
// 返すのはファイルのパス（中身をそのまま出す）か、roadmap なら { text }（未完了の項目だけ。全部は数千行あるので軽くする）か null。
export function listFileFor(chiefDir, listKey, { home, read = (f) => readFileSync(f, 'utf8') } = {}) {
  try {
    const cfg = JSON.parse(read(join(chiefDir, '.claude', 'cos.json')));
    const [kind, id] = String(listKey ?? '').split(':');
    if (!['issue', 'task'].includes(kind)) return null;
    const lists = parseItemLists(kind === 'issue' ? cfg.issueLists : cfg.taskLists, kind, { base: chiefDir, home, todoFiles: cfg.todoFiles });
    const l = lists.find((x) => x.id === id && (x.type === 'local-md' || x.type === 'roadmap'));
    if (l?.type === 'roadmap') return { text: roadmapOpenText(readRoadmap(l.file, read), basename(l.file)) };
    return l ? l.file : null;
  } catch {
    return null;
  }
}

// --issue の行があるか（cos spawn の関所の exists・通信なし）。local-md と roadmap だけ見る（ほかは null）。
// 無ければ文・閉じた roadmap の項目なら { warning }・あれば null。
export function refProblem(list, ref, today) {
  if (list.type === 'local-md') return localRefMissing(list, ref, today);
  if (list.type !== 'roadmap') return null;
  let rm;
  try {
    rm = readRoadmap(list.file);
  } catch (e) {
    return `${basename(list.file)} が読めません（${e.code ?? e.message}）`;
  }
  const t = rm.items.find((x) => x.id === ref);
  if (!t) return `${ref} は ${basename(list.file)} にありません`;
  if (t.closed) return { warning: `${ref} は閉じた項目です（[${t.status}]・${t.section ?? '見出しなし'}）。続きの仕事なら新しい ID を足すかを確かめる` };
  return null;
}

// local-md の行があるか（cos spawn の関所用・通信なし）。無ければ文・あれば null。
export function localRefMissing(list, ref, today) {
  try {
    findTodo(readTodoFile(list.file, today), ref);
    return null;
  } catch (e) {
    return e.message;
  }
}

export function fieldsText(list) {
  const L = [`${list.id}（${KIND_WORD[list.kind]}・${list.type}）: ${list.description}`];
  if (list.rules) L.push(`  使い分け: ${list.rules}（載せる前に読む。description より優先）`);
  if (list.type === 'local-md') L.push(`  ファイル: ${list.file}`);
  if (list.type === 'roadmap') {
    L.push(`  ファイル: ${list.file}（読むだけ。cos ${list.kind} add では足せない＝リポジトリの手順で足す）`);
    L.push(`  ref: 項目の ID（例 M12-269）。状態は [ ] 未着手・[~] 進行中・[?] 確認待ち・[x] 完了（## Done の下と [x] は閉じたもの）`);
    return L.join('\n');
  }
  if (list.type === 'github') L.push(`  リポジトリ: ${list.repo}${list.labels.length ? `・ラベル ${list.labels.join(',')}（add で付く）` : ''}`);
  if (list.type === 'notion') L.push(`  Notion: ${list.dataSource ? `データソース ${list.dataSource}` : `DB ${list.database}`}`);
  for (const [k, v] of Object.entries(list.filter ?? {})) L.push(`  絞り込み: ${k} = ${[].concat(v).join(',')}（add で必ず入る）`);
  if (list.closed) L.push(`  済とみなす: ${list.closed.field} が ${qj(list.closed.values)}`);
  L.push('  題: --title（必須）・本文: --body / --body-file');
  for (const f of list.fields) {
    if (f.type === 'title') continue;
    const fixed = list.filter?.[f.name] != null;
    L.push(`  --field ${f.name}=…  ${f.type}${f.required ? '・必須' : ''}${fixed ? '・絞り込みで固定' : ''}${f.options ? `・${f.options.join('/')}` : ''}${f.default != null ? `・既定 ${[].concat(f.default).join(',')}` : ''}${f.as && f.as !== 'note' && f.as !== 'body' ? `・${f.as}` : ''}${f.description ? ` — ${f.description}` : ''}`);
  }
  if (list.notes) L.push(`  補足: ${list.notes}`);
  return L.join('\n');
}

// ───────── self-test ─────────

export async function selfTestIssueLists(assert) {
  const base = '/nonexistent/cos';
  const home = '/nonexistent/home';
  const throws = (fn, re, m) => {
    try {
      fn();
    } catch (e) {
      assert(re.test(e.message), `${m}（${e.message}）`);
      return;
    }
    assert(false, `${m}（止まらなかった）`);
  };
  const P = (raw, kind = 'issue', extra = {}) => parseItemLists(raw, kind, { base, home, ...extra });
  const notionRaw = (o = {}) => ({
    id: 'corp', type: 'notion', database: 'https://www.notion.so/x/Foo-0123456789abcdef0123456789abcdef?v=1', tokenEnv: 'NOTION_TOKEN', description: '社内の課題',
    fields: [
      { name: '題', type: 'title', property: '課題名' },
      { name: 'status', type: 'status', property: 'ステータス', options: ['Inbox', '対応中', '完了'], default: 'Inbox' },
      { name: 'team', type: 'relation', property: 'チーム' },
      { name: 'kind', type: 'multi_select', property: '種別', options: ['セキュリティ', 'IT'], required: true },
      { name: 'due', type: 'date', property: '期限' },
      { name: 'pt', type: 'number', property: '点' },
    ],
    filter: { team: 'https://www.notion.so/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
    closed: { field: 'status', values: ['完了'] },
    ...o,
  });

  // 形の検査
  assert(P(undefined).length === 0 && P([]).length === 0, 'lists: 無ければ空');
  throws(() => P({}), /配列ではありません/, 'lists: 配列でなければ止める');
  throws(() => P([{ type: 'local-md', file: 'a.md', description: 'x' }]), /id は/, 'lists: id が無ければ止める');
  throws(() => P([{ id: 'a', type: 'jira', description: 'x' }]), /type は/, 'lists: 知らない type は止める');
  throws(() => P([{ id: 'a', type: 'local-md', file: 'a.md' }]), /description/, 'lists: description が無ければ止める（選ぶ手がかり）');
  throws(() => P([{ id: 'a', type: 'local-md', file: 'a.md', description: 'x' }, { id: 'a', type: 'local-md', file: 'b.md', description: 'y' }]), /重なって/, 'lists: id の重なりは止める');
  throws(() => P([notionRaw({ tokenEnv: undefined })]), /tokenCommand/, 'lists: notion はトークンの出し方が要る');
  throws(() => P([notionRaw({ token: 'secret_xxx' })]), /token は書けません/, 'lists: トークンの値を書いたら止める');
  throws(() => P([notionRaw({ database: 'abc' })]), /database が Notion/, 'lists: 読めない database は止める');
  throws(() => P([notionRaw({ filter: { nope: 'x' } })]), /fields にありません/, 'lists: filter は fields の項目だけ');
  throws(() => P([notionRaw({ fields: [{ name: 's', type: 'select', options: ['a'], default: 'b' }] })]), /default.*選択肢にありません/, 'lists: 選択肢外の default は止める');
  throws(() => P([{ id: 'g', type: 'github', repo: 'o/n', description: 'x', fields: [{ name: 'f', type: 'text', as: 'due' }] }]), /as は github/, 'lists: type に合わない as は止める');
  throws(() => P([{ id: 'g', type: 'github', repo: 'nope', description: 'x' }]), /owner\/name/, 'lists: github は repo が要る');
  const [corp] = P([notionRaw()]);
  assert(corp.database === '01234567-89ab-cdef-0123-456789abcdef' && corp.filter.team[0] === 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'lists: notion の ID を URL から取り出す・filter を正す');
  // 同じ DB を絞り込み違いで2つのリストにできる
  const two = P([notionRaw(), notionRaw({ id: 'proj-x', description: 'プロジェクト X の課題', filter: { team: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' } })]);
  assert(two.length === 2 && two[0].database === two[1].database, 'lists: 同じ DB を指す複数のリストを許す');
  // rules: 使い分けを決めた共有ドキュメント（URL かパス）。fields と関所の一覧に出る
  const ruled = P([notionRaw({ rules: 'https://www.notion.so/x/Team-rules-1' }), notionRaw({ id: 'loc', rules: 'docs/rules.md' })]);
  assert(ruled[0].rules === 'https://www.notion.so/x/Team-rules-1' && ruled[1].rules === `${base}/docs/rules.md` && corp.rules === null, `lists: rules は URL のまま・パスは cos.json から ${JSON.stringify(ruled.map((l) => l.rules))}`);
  throws(() => P([notionRaw({ rules: 3 })]), /rules は文字列/, 'lists: rules が文字列でなければ止める');
  assert(/使い分け: https:\/\/www\.notion\.so\/x\/Team-rules-1/.test(fieldsText(ruled[0])) && !/使い分け/.test(fieldsText(corp)), 'fields: rules があれば使い分けの行を出す');
  assert(/使い分け: https/.test(spawnGate([ruled[0]], {}).error), 'gate: 課題リストの一覧に使い分けを出す');
  // todoFiles はタスクリストの local-md として読める
  const tasks = P([], 'task', { todoFiles: ['TODO.md'] });
  assert(tasks.length === 1 && tasks[0].id === 'todo' && tasks[0].file === `${base}/TODO.md` && tasks[0].fields[0].as === 'due', `lists: todoFiles は local-md のタスクリスト「todo」になる ${JSON.stringify(tasks[0])}`);
  assert(P([{ id: 'mine', type: 'local-md', file: 'TODO.md', description: 'x' }], 'task', { todoFiles: ['TODO.md'] }).length === 1, 'lists: taskLists に同じファイルがあれば todoFiles の分は足さない');
  assert(P([], 'task', { todoFiles: ['a/TODO.md', 'b/Later.md'] }).map((l) => l.id).join(',') === 'todo-todo,todo-later', 'lists: todoFiles が複数ならファイル名で分ける');
  assert(P([], 'issue', { todoFiles: ['TODO.md'] }).length === 0, 'lists: todoFiles は課題リストには入らない');

  // 書く前の検査
  const ok = validateInput(corp, { title: '題', pairs: [['kind', 'セキュリティ,IT'], ['due', '2026-12-20'], ['pt', '3']] });
  assert(!ok.errors.length && ok.values.status === 'Inbox' && ok.values.team[0].startsWith('aaaaaaaa') && ok.values.kind.length === 2 && ok.values.pt === 3, `validate: 既定値・絞り込みの値が入る ${JSON.stringify(ok)}`);
  const miss = validateInput(corp, { title: '題', pairs: [] });
  assert(miss.errors.length === 1 && /必須の項目がありません: kind/.test(miss.errors[0]), `validate: 必須の欠け ${miss.errors}`);
  const opt = validateInput(corp, { title: '題', pairs: [['kind', 'セキュリティ'], ['status', 'やる']] });
  assert(opt.errors.some((e) => /選択肢にありません: やる/.test(e)), 'validate: 選択肢外');
  const typ = validateInput(corp, { title: '題', pairs: [['kind', 'IT'], ['due', '12/20'], ['pt', 'たくさん']] });
  assert(typ.errors.some((e) => /日付は/.test(e)) && typ.errors.some((e) => /数ではありません/.test(e)), `validate: 型違い ${typ.errors}`);
  const unk = validateInput(corp, { title: '', pairs: [['kind', 'IT'], ['謎', 'x']] });
  assert(unk.errors.some((e) => /--title/.test(e)) && unk.errors.some((e) => /「謎」は corp の fields にありません/.test(e)), 'validate: 題の欠け・知らない項目');
  const fixed = validateInput(corp, { title: '題', pairs: [['kind', 'IT'], ['team', 'cccccccccccccccccccccccccccccccc']] });
  assert(fixed.errors.some((e) => /絞り込みで.*決まっています/.test(e)), 'validate: 絞り込みと違う値は止める（別のリストを選ぶ）');
  const cb = normalizeValue({ type: 'checkbox' }, ['はい']);
  assert(cb.value === true && normalizeValue({ type: 'checkbox' }, ['たぶん']).error, 'validate: checkbox');

  // ref と関所
  assert(parseRef(corp, 'https://www.notion.so/p/x-dddddddddddddddddddddddddddddddd').ref.startsWith('dddddddd') && parseRef(corp, '123').error, 'ref: notion');
  const [ghl] = P([{ id: 'gh', type: 'github', repo: 'Own/Repo', labels: ['triage'], description: 'x', fields: [{ name: 'app', type: 'select', as: 'label', options: ['app-a'] }, { name: 'who', type: 'text', as: 'assignee' }, { name: 'env', type: 'text' }] }]);
  assert(parseRef(ghl, '#12').ref === '12' && parseRef(ghl, 'https://github.com/own/repo/issues/5').ref === '5' && parseRef(ghl, 'https://github.com/x/y/issues/5').error, 'ref: github');
  assert(spawnGate([], {}).link === null && spawnGate([], { reactive: 'x' }).link.reactive === 'x', 'gate: issueLists が無ければ今までどおり');
  assert(/issueLists が要ります/.test(spawnGate([], { issue: 'a:1' }).error), 'gate: issueLists が無いのに --issue');
  const none = spawnGate([corp, ghl], {});
  assert(none.error && none.error.includes('cos issue add') && none.error.includes('--reactive') && none.error.includes('corp（notion）: 社内の課題'), `gate: どちらも無ければ止めて案内する ${none.error}`);
  assert(/理由を書く/.test(spawnGate([corp], { reactive: true }).error) && spawnGate([corp], { reactive: '問い合わせ対応: 経理から' }).link.reactive, 'gate: --reactive は理由が要る');
  assert(/一緒に使えません/.test(spawnGate([corp], { issue: 'corp:x', reactive: 'abcd' }).error), 'gate: 両方は止める');
  assert(/「nope」はありません/.test(spawnGate([corp], { issue: 'nope:1' }).error) && /形/.test(spawnGate([corp], { issue: 'corp' }).error), 'gate: 知らないリスト・形違い');
  const g = spawnGate([corp, ghl], { issue: 'gh:#7' });
  assert(g.link.issue.list === 'gh' && g.link.issue.ref === '7' && linkLabel(g.link) === '課題 gh:7', 'gate: 紐づけを返す');
  assert(linkLabel({ issue: { list: 'corp', type: 'notion', ref: 'dddddddd-dddd-dddd-dddd-dddddddddddd' } }) === '課題 corp:dddddddd' && linkLabel({}) === null, 'gate: 台帳の1語');

  // Notion（通信を差し替える）
  const calls = [];
  // 応答の見本（架空の値）。fields にある列（状態・期日・種別・チーム・点）と、無い列（メモ・担当・番号）
  const notionPage = {
    id: 'p1', url: 'https://notion.so/p1', last_edited_time: '2026-12-10T03:00:00.000Z',
    properties: {
      課題名: { type: 'title', title: [{ plain_text: '一つ目' }] }, ステータス: { type: 'status', status: { name: '対応中' } },
      期限: { type: 'date', date: { start: '2026-12-20', end: null } }, 種別: { type: 'multi_select', multi_select: [{ name: 'IT' }, { name: 'セキュリティ' }] },
      チーム: { type: 'relation', relation: [{ id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }] }, 点: { type: 'number', number: 3 },
      メモ: { type: 'rich_text', rich_text: [{ plain_text: '補足の文' }] }, 担当: { type: 'people', people: [{ id: 'u1', name: '架空 太郎', person: { email: 'x@example.com' } }] },
      番号: { type: 'unique_id', unique_id: { prefix: 'T', number: 12 } }, 空の列: { type: 'rich_text', rich_text: [] }, 済: { type: 'checkbox', checkbox: false },
    },
  };
  const schema = {
    課題名: { type: 'title' }, ステータス: { type: 'status', status: { options: [{ name: 'Inbox' }, { name: '対応中' }, { name: '完了' }] } },
    チーム: { type: 'relation' }, 種別: { type: 'multi_select', multi_select: { options: [{ name: 'セキュリティ' }, { name: 'IT' }] } }, 期限: { type: 'date' }, 点: { type: 'number' },
  };
  const io = {
    env: { NOTION_TOKEN: 'secret_TOKENVALUE' }, today: '2026-12-12', noCache: true,
    fetch: async (url, init) => {
      calls.push({ url, init });
      const ok = (j) => ({ ok: true, status: 200, json: async () => j });
      if (url.endsWith('/databases/01234567-89ab-cdef-0123-456789abcdef')) return ok({ data_sources: [{ id: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee' }] });
      if (url.endsWith('/data_sources/eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee')) return ok({ properties: schema, title: [{ plain_text: '課題一覧' }] });
      if (url.endsWith('/query')) return ok({ results: [notionPage], has_more: false });
      if (url.endsWith('/pages')) return ok({ id: 'new', url: 'https://www.notion.so/new' });
      return { ok: false, status: 404, json: async () => ({ code: 'object_not_found', message: 'nope' }) };
    },
  };
  const ck = await checkList(corp, io);
  assert(!ck.errors.length && ck.info[0].includes('題の列「課題名」'), `notion: check が通る ${JSON.stringify(ck)}`);
  const drift = notionCompare({ ...corp, fields: [...corp.fields.slice(0, 3), { ...corp.fields[3], options: ['セキュリティ', '総務'] }, { ...corp.fields[4], type: 'text' }, { name: 'x', type: 'text', property: '無い列', options: null }] }, schema);
  assert(drift.errors.some((e) => /選択肢が DB にありません: 「総務」/.test(e)) && drift.errors.some((e) => /型が違います/.test(e)) && drift.errors.some((e) => /「無い列」が DB にありません/.test(e)), `notion: ずれを一覧にする ${drift.errors}`);
  calls.length = 0;
  const made = await addItem(corp, { title: '新しい課題', body: '背景\n詳細', pairs: [['kind', 'IT']] }, {}, io);
  const post = calls.find((c) => c.url.endsWith('/pages'));
  const sent = JSON.parse(post.init.body);
  assert(made.ref === 'https://www.notion.so/new' && sent.parent.data_source_id === 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee' && sent.properties.課題名.title[0].text.content === '新しい課題'
    && sent.properties.チーム.relation[0].id.startsWith('aaaaaaaa') && sent.properties.ステータス.status.name === 'Inbox' && sent.children.length === 2, `notion: add の中身 ${post.init.body}`);
  assert(post.init.headers.Authorization === 'Bearer secret_TOKENVALUE' && !JSON.stringify(made).includes('TOKENVALUE'), 'notion: トークンはヘッダーにだけ');
  calls.length = 0;
  let refused = null;
  try {
    await addItem(corp, { title: '題', pairs: [['status', 'やる']] }, {}, io);
  } catch (e) {
    refused = e;
  }
  assert(refused instanceof ListError && refused.errors.length === 2 && calls.length === 0, 'notion: 検査に落ちたら通信もしない（書かない）');
  const q = notionQueryFilter(corp, { open: true });
  assert(q.and.length === 2 && q.and[0].property === 'チーム' && q.and[0].relation.contains && q.and[1].status.does_not_equal === '完了', `notion: 絞り込み ${JSON.stringify(q)}`);
  const items = await listItems(corp, { open: true }, io);
  assert(items.length === 1 && items[0].title === '一つ目' && items[0].fields.status === '対応中', 'notion: list');
  // 一覧のメタデータ（型どおりの値・役割・fields に無い列）
  const ni = items[0];
  const pv = Object.fromEntries(ni.props.map((x) => [x.name, x]));
  assert(ni.state === '対応中' && ni.due === '2026-12-20' && ni.updatedAt === '2026-12-10T03:00:00.000Z' && ni.url === 'https://notion.so/p1', `notion: 状態・期日・更新日時 ${JSON.stringify(ni)}`);
  assert(pv.status.role === 'state' && pv.due.role === 'due' && pv.team.role === 'filter' && pv.kind.role === undefined
    && JSON.stringify(pv.kind.value) === '["IT","セキュリティ"]' && pv.kind.text === 'IT,セキュリティ' && pv.pt.value === 3 && pv.due.value.start === '2026-12-20'
    && pv.team.value[0] === 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' && pv.status.property === 'ステータス', `notion: fields の値は型どおり ${JSON.stringify(ni.props)}`);
  const ov = Object.fromEntries(ni.other.map((x) => [x.name, x.text]));
  assert(ov.メモ === '補足の文' && ov.担当 === '架空 太郎' && ov.番号 === 'T-12' && !('空の列' in ov) && !('済' in ov) && !('課題名' in ov) && !JSON.stringify(ni.other).includes('example.com'), `notion: fields に無い列は名前と短い文字（空・メールは出さない） ${JSON.stringify(ni.other)}`);
  assert(JSON.stringify(notionPropRead(notionPage.properties.担当)) === '[{"id":"u1","name":"架空 太郎"}]' && notionPropRead(notionPage.properties.済) === false && notionPropRead(notionPage.properties.空の列) === null
    && notionPropRead({ type: 'formula', formula: { type: 'number', number: 5 } }) === 5 && notionPropRead({ type: 'select', select: null }) === null, 'notion: notionPropRead');
  const qBody = JSON.parse(calls.filter((c) => c.url.endsWith('/query')).at(-1).init.body);
  assert(JSON.stringify(qBody.sorts) === JSON.stringify([{ property: '期限', direction: 'ascending' }, { timestamp: 'last_edited_time', direction: 'descending' }]) && qBody.page_size === 51, `notion: 期日の近い順→更新の新しい順で limit + 1 件 ${JSON.stringify(qBody)}`);
  const srt = sortListItems([{ title: 'a', due: null, updatedAt: '2026-12-11' }, { title: 'b', due: '2026-12-30', updatedAt: '2026-12-01' }, { title: 'c', due: '2026-12-02T10:00', updatedAt: '2026-12-01' }, { title: 'd', due: null, updatedAt: '2026-12-12' }]);
  assert(srt.map((x) => x.title).join('') === 'cbda', 'list: 期日のあるものを近い順に、次に更新の新しい順');
  const fail = await checkList({ ...corp, dataSource: null, database: '99999999-9999-9999-9999-999999999999' }, io);
  assert(fail.errors.length === 1 && /404/.test(fail.errors[0]) && !fail.errors[0].includes('TOKENVALUE'), `notion: 届かなければずれとして出す ${fail.errors}`);
  const badTok = await checkList({ ...corp, tokenEnv: null, tokenCommand: 'op read x' }, { ...io, sh: () => ({ status: 1, stdout: 'secret_LEAK', stderr: '[ERROR] not signed in' }) });
  assert(badTok.errors.length === 1 && /終了コード 1: \[ERROR\] not signed in/.test(badTok.errors[0]) && !badTok.errors[0].includes('LEAK'), `notion: トークンのコマンドの失敗に出力を含めない ${badTok.errors}`);

  // GitHub（gh を差し替える）
  const ghCalls = [];
  const ghIo = {
    run: (cmd, args) => {
      ghCalls.push(args);
      if (args[0] === 'issue' && args[1] === 'create') return { status: 0, stdout: 'https://github.com/Own/Repo/issues/9\n', stderr: '' };
      if (args[0] === 'repo') return { status: 0, stdout: '{"nameWithOwner":"Own/Repo","hasIssuesEnabled":true}', stderr: '' };
      if (args[0] === 'label') return { status: 0, stdout: '[{"name":"triage"}]', stderr: '' };
      return { status: 1, stdout: '', stderr: 'unknown' };
    },
  };
  const gmade = await addItem(ghl, { title: 'T', body: 'B', pairs: [['app', 'app-a'], ['who', 'someone'], ['env', 'prod']] }, {}, ghIo);
  const ca = ghCalls.at(-1);
  assert(gmade.ref === 'https://github.com/Own/Repo/issues/9' && ca.join(' ').includes('--label triage --label app-a --assignee someone') && ca[ca.indexOf('--body') + 1] === 'B\n\n- env: prod', `github: add ${ca.join(' ')}`);
  // gh issue list の応答の見本（架空の値）
  const ghIssues = [
    { number: 3, title: '古い', state: 'OPEN', url: 'https://github.com/Own/Repo/issues/3', labels: [{ name: 'triage', color: 'ededed' }], assignees: [], milestone: null, updatedAt: '2026-12-01T00:00:00Z', createdAt: '2026-11-01T00:00:00Z' },
    { number: 8, title: '新しい', state: 'OPEN', url: 'https://github.com/Own/Repo/issues/8', labels: [{ name: 'triage', color: 'ededed' }, { name: 'bug', color: 'd73a4a' }], assignees: [{ login: 'someone' }], milestone: { title: 'v1' }, updatedAt: '2026-12-11T00:00:00Z', createdAt: '2026-12-10T00:00:00Z' },
    { number: 9, title: '三つ目', state: 'OPEN', url: 'https://github.com/Own/Repo/issues/9', labels: [], assignees: [], milestone: null, updatedAt: '2026-12-05T00:00:00Z', createdAt: '2026-12-05T00:00:00Z' },
  ];
  const ghListIo = { run: (cmd, args) => { ghCalls.push(args); return { status: 0, stdout: JSON.stringify(ghIssues), stderr: '' }; } };
  const gp = await listItemsPage(ghl, { open: true, limit: 2 }, ghListIo);
  const ga = ghCalls.at(-1).join(' ');
  assert(gp.more === true && gp.items.length === 2 && gp.items[0].number === 8 && gp.items[0].state === 'open' && gp.items[0].labels[1].name === 'bug' && gp.items[0].labels[1].color === 'd73a4a'
    && gp.items[0].assignees[0] === 'someone' && gp.items[0].milestone === 'v1' && gp.items[0].updatedAt === '2026-12-11T00:00:00Z' && gp.items[0].url.endsWith('/8') && gp.items[0].fields.labels === 'triage,bug',
  `github: 一覧のメタデータ（ラベル・担当・状態・更新日時・番号と URL）・limit より多ければ more ${JSON.stringify(gp)}`);
  assert(ga.includes('--state open --limit 3 --search sort:updated-desc') && ga.includes('updatedAt') && ga.includes('--label triage'), `github: 更新の新しい順で limit + 1 件 ${ga}`);
  const gck = await checkList(ghl, ghIo);
  assert(gck.errors.length === 1 && /選択肢がラベルにありません: 「app-a」/.test(gck.errors[0]), `github: check がラベルの欠けを出す ${gck.errors}`);

  // local-md（本物のファイル）
  const dir = mkdtempSync(join(tmpdir(), 'cos-issue-'));
  try {
    const file = join(dir, 'issues.md');
    writeFileSync(file, '# 課題\n\n## 未完了\n\n- [ ] **いつでも: 既存の課題**\n');
    const [loc] = parseItemLists([{ id: 'mine', type: 'local-md', file, description: '細かい課題', fields: [{ name: 'due', type: 'text', as: 'due' }, { name: 'area', type: 'select', options: ['家', '仕事'], required: true }] }], 'issue', { base: dir, home });
    const lio = { today: '2026-12-12' };
    let le = null;
    try {
      await addItem(loc, { title: '新しい', pairs: [['due', '12/20']] }, { commit: false }, lio);
    } catch (e) {
      le = e;
    }
    assert(le && /必須の項目がありません: area/.test(le.message) && !readFileSync(file, 'utf8').includes('新しい'), 'local-md: 必須の欠けは書かない');
    let be = null;
    try {
      await addItem(loc, { title: '新しい', pairs: [['due', 'そのうち'], ['area', '家']] }, { commit: false }, lio);
    } catch (e) {
      be = e;
    }
    assert(be && /期日が読めません/.test(be.message), `local-md: 読めない期日は書かない ${be?.message}`);
    const lm = await addItem(loc, { title: '新しい', body: 'メモ', pairs: [['due', '12/20'], ['area', '家']] }, { commit: false }, lio);
    assert(/^[0-9a-f]{8}$/.test(lm.ref) && readFileSync(file, 'utf8').includes('- [ ] **12/20: 新しい**（メモ・area: 家）'), `local-md: add ${readFileSync(file, 'utf8')}`);
    const ll = await listItems(loc, { open: true }, lio);
    assert(ll.length === 2 && ll[0].ref === lm.ref, 'local-md: list');
    assert(ll[0].due === '12/20' && ll[0].dueDate === '2026-12-20' && ll[0].state === 'future' && ll[0].note === '（メモ・area: 家）' && ll[1].due === 'いつでも' && ll[1].state === 'anytime' && ll[1].note === null, `local-md: 期日・補足 ${JSON.stringify(ll)}`);
    assert(spawnGate([loc], { issue: `mine:${lm.ref}` }, { exists: (l, r) => localRefMissing(l, r, '2026-12-12') }).link.issue.ref === lm.ref, 'gate: local-md の行があれば通す');
    assert(/その行はありません/.test(spawnGate([loc], { issue: 'mine:ffffffff' }, { exists: (l, r) => localRefMissing(l, r, '2026-12-12') }).error), 'gate: local-md の行が無ければ止める');
    const lck = await checkList(loc, lio);
    assert(!lck.errors.length && !lck.warnings.length, `local-md: check ${JSON.stringify(lck)}`);
    assert(fieldsText(loc).includes('--field area=…  select・必須・家/仕事'), 'fields: 一覧');

    // 受け箱の画面に出すリンクとサマリ
    const cfgText = JSON.stringify({
      todoFiles: ['TODO.md'],
      issueLists: [
        { ...notionRaw(), tokenCommand: 'op read op://v/i/credential', tokenEnv: undefined },
        { ...notionRaw({ id: 'view', description: 'ビューで開く', url: 'https://www.notion.so/v/abc?v=1', count: false }) },
        { id: 'gh', type: 'github', repo: 'own/repo', labels: ['triage', 'app a'], description: 'アプリ' },
        { id: 'mine', type: 'local-md', file, description: '細かい課題' },
      ],
    });
    writeFileSync(join(dir, 'TODO.md'), '- [ ] **いつでも: a**\n- [x] **いつでも: b**（済 2026-12-01）\n');
    const read = (f) => (f.endsWith('cos.json') ? cfgText : readFileSync(f, 'utf8'));
    assert(listLink(ghl) === `https://github.com/Own/Repo/issues?q=${encodeURIComponent('is:issue is:open label:"triage"')}` && listLink(corp) === 'https://www.notion.so/0123456789abcdef0123456789abcdef' && listLink(loc) === null, 'ui: 開く行き先');
    const cache = makeCountCache({ ttlMs: 60_000 });
    let doneN = 0;
    const done = () => new Promise((ok) => { const t = setInterval(() => { if (doneN >= 4) { clearInterval(t); ok(); } }, 5); });
    const countIo = {
      ...io, today: '2026-12-12',
      sh: () => ({ status: 0, stdout: 'secret_TOKENVALUE\n', stderr: '' }),
      runAsync: async (cmd, args) => ({ status: 0, stdout: args.join(' ').includes('label:"app a"') ? '7\n' : 'x', stderr: '' }),
    };
    const wrap = { get: (l, i, n) => cache.get(l, i, n, () => doneN++) };
    const p1 = publicLists(dir, { home, io: countIo, cache: wrap, read });
    assert(p1.lists.length === 5 && p1.lists.every((l) => l.count == null), `ui: 初めは数を出さず、裏で数える ${JSON.stringify(p1)}`);
    await done();
    const p2 = publicLists(dir, { home, io: countIo, cache: wrap, read });
    const by = Object.fromEntries(p2.lists.map((l) => [`${l.kind}:${l.id}`, l]));
    assert(by['issue:corp'].count === 1 && by['issue:corp'].countOpen === true && by['issue:corp'].filter.join() === 'チーム', `ui: notion は絞り込みでの未完了の件数 ${JSON.stringify(by['issue:corp'])}`);
    assert(by['issue:view'].url === 'https://www.notion.so/v/abc?v=1' && by['issue:view'].count == null && by['issue:view'].countError == null, 'ui: url を書けばそこを開く・count: false なら数えない');
    assert(by['issue:gh'].count === 7 && by['issue:gh'].where === 'own/repo ・ triage, app a', `ui: github は検索の件数 ${JSON.stringify(by['issue:gh'])}`);
    assert(by['issue:mine'].count === 2 && by['issue:mine'].file === 'issues.md' && by['task:todo'].count === 1 && by['task:todo'].fromTodoFiles, `ui: local-md は未完了の行の数・todoFiles も並ぶ ${JSON.stringify(by['task:todo'])}`);
    const pub = JSON.stringify(p2);
    assert(!pub.includes('TOKENVALUE') && !pub.includes('op read') && !pub.includes('tokenCommand') && !pub.includes(dir), 'ui: トークン・コマンド・手元のパスを出さない');
    // 数えられなければ数を出さずに理由だけ（リンクは残る）
    const badCache = makeCountCache();
    let bd = 0;
    publicLists(dir, { home, io: { ...countIo, runAsync: async () => ({ status: 1, stdout: '', stderr: 'HTTP 403' }) }, cache: { get: (l, i, n) => badCache.get(l, i, n, () => bd++) }, read });
    await new Promise((ok) => { const t = setInterval(() => { if (bd >= 4) { clearInterval(t); ok(); } }, 5); });
    const p3 = publicLists(dir, { home, io: countIo, cache: badCache, read });
    const g3 = p3.lists.find((l) => l.id === 'gh');
    assert(g3.count == null && /HTTP 403/.test(g3.countError) && g3.url, `ui: 数えられなければリンクだけ ${JSON.stringify(g3)}`);
    assert(publicLists('/nonexistent/x', { home }).lists.length === 0, 'ui: 設定の無い CoS は何も出さない');
    assert(/token は書けません/.test(publicLists(dir, { home, read: () => JSON.stringify({ issueLists: [{ ...notionRaw(), token: 'x' }] }) }).error), 'ui: 設定が読めなければ error だけ');
    // チップの一覧（GET /api/lists/items の中身）
    const itemsCache = makeItemsCache({ ttlMs: 60_000 });
    calls.length = 0;
    const o1 = await openListItems(dir, 'issue:corp', { home, io: countIo, cache: itemsCache, counts: cache, read });
    const nq = calls.filter((c) => c.url.endsWith('/query')).length;
    assert(o1.status === 200 && o1.json.list.id === 'corp' && o1.json.list.open === true && o1.json.list.url === 'https://www.notion.so/0123456789abcdef0123456789abcdef'
      && o1.json.items.length === 1 && o1.json.items[0].props.length === 5 && !('raw' in o1.json.items[0]) && o1.json.total === 1 && o1.json.more === false && o1.json.shown === 1 && o1.json.at,
    `api: 一覧の形（list・items・shown・total・more・at） ${JSON.stringify(o1)}`);
    await openListItems(dir, 'issue:corp', { home, io: countIo, cache: itemsCache, read });
    assert(calls.filter((c) => c.url.endsWith('/query')).length === nq, 'api: 少しのあいだは覚えたものを返す');
    await openListItems(dir, 'issue:corp', { home, io: countIo, cache: itemsCache, read, fresh: true });
    assert(calls.filter((c) => c.url.endsWith('/query')).length === nq + 1, 'api: fresh で取り直す');
    const ov2 = await openListItems(dir, 'issue:view', { home, io: countIo, read });
    assert(ov2.status === 200 && ov2.json.items.length === 1 && ov2.json.total === null && ov2.json.list.url === 'https://www.notion.so/v/abc?v=1', `api: count: false のリストも押したときに取る（件数は出さない） ${JSON.stringify(ov2.json.total)}`);
    const ol = await openListItems(dir, 'task:todo', { home, io: countIo, read, limit: 1 });
    assert(ol.json.list.type === 'local-md' && ol.json.list.url === null && ol.json.items.length === 1 && ol.json.items[0].title === 'a' && ol.json.total === 1 && !ol.json.more, `api: local-md は未完了だけ・数える ${JSON.stringify(ol.json)}`);
    const og = await openListItems(dir, 'issue:gh', { home, io: { ...countIo, runAsync: async () => ({ status: 0, stdout: JSON.stringify(ghIssues), stderr: '' }) }, counts: cache, read, limit: 2 });
    assert(og.json.items.length === 2 && og.json.total === 7 && og.json.more === true, `api: github は件数の覚えから「ほか n 件」 ${JSON.stringify([og.json.total, og.json.more])}`);
    const oe = await openListItems(dir, 'issue:gh', { home, io: { ...countIo, runAsync: async () => ({ status: 1, stdout: '', stderr: 'HTTP 403' }) }, read });
    assert(oe.status === 200 && /HTTP 403/.test(oe.json.error) && oe.json.list.url && oe.json.items.length === 0, `api: 取れなければ理由とリンク ${JSON.stringify(oe.json)}`);
    assert((await openListItems(dir, 'issue:nope', { home, read })).status === 404 && (await openListItems(dir, 'corp', { home, read })).status === 404, 'api: 無いリストは 404');
    const allPub = JSON.stringify([o1, ov2, ol, og, oe]);
    assert(!allPub.includes('TOKENVALUE') && !allPub.includes('op read') && !allPub.includes(dir), 'api: トークン・コマンド・手元のパスを出さない');
    // roadmap（ROADMAP.md を読むだけの課題リスト）
    const rmFile = join(dir, 'ROADMAP.md');
    writeFileSync(rmFile, [
      '# ROADMAP', '', '## 記法', '', '- 各タスクは1行: `- [STATUS] ID タイトル`', '',
      '## Now（直近）', '- [~] M12-269 一覧の画面の作り直し', '  進捗: 段1', '  待ち: ユーザー', '- [x] M23-89 済んだもの', '- [?] M4-63 開始前の通知', '  待ち: 本番',
      '', '## Next', '- [ ] M8-408 画像の表示', '- [ ] bad line', '', '## Later（将来）', '### M10 — 版の管理', '- [ ] M10-1 版を残す', '',
      '## Done（完了）', '- [x] M10-91 取り込みの直し', '- [ ] M1-5 Done に残った未チェック', '- [ ] M8-408 重なり', '',
    ].join('\n'));
    writeFileSync(join(dir, 'CLAUDE.md'), '# 決まり\n');
    const [rm] = P([{ id: 'roadmap', type: 'roadmap', file: 'ROADMAP.md', description: 'ROADMAP', rules: 'CLAUDE.md' }], 'issue', { base: dir });
    assert(rm.file === rmFile && rm.fields.length === 0, `roadmap: file は cos.json から ${rm.file}`);
    throws(() => P([{ id: 'r', type: 'roadmap', description: 'x' }]), /roadmap には file/, 'roadmap: file が要る');
    throws(() => P([{ id: 'r', type: 'roadmap', file: 'R.md', description: 'x', fields: [] }]), /fields は書けません/, 'roadmap: fields は書けない（読むだけ）');
    const prm = parseRoadmap(readFileSync(rmFile, 'utf8'));
    assert(prm.items.length === 8 && prm.sections.join() === '記法,Now,Next,Later,Done' && prm.dups.join() === 'M8-408' && prm.bad.length === 1, `roadmap: 読む ${JSON.stringify({ n: prm.items.length, s: prm.sections, d: prm.dups, b: prm.bad })}`);
    const it269 = prm.items[0];
    assert(it269.id === 'M12-269' && it269.status === '~' && it269.section === 'Now' && it269.notes.length === 2 && !it269.closed, `roadmap: 項目と補足 ${JSON.stringify(it269)}`);
    assert(prm.items.find((t) => t.id === 'M10-1').sub === 'M10 — 版の管理' && prm.items.find((t) => t.id === 'M1-5').closed && prm.items.find((t) => t.id === 'M23-89').closed, 'roadmap: 小見出し・Done の下と [x] は閉じたもの');
    assert(parseRef(rm, 'm12-269').ref === 'M12-269' && parseRef(rm, '#3').error && parseRef(rm, 'M12').error, 'roadmap: ref は ID（小文字も受ける）');
    const rl = await listItems(rm, { open: true }, lio);
    assert(rl.map((t) => t.ref).join() === 'M12-269,M4-63,M8-408,M10-1' && rl[1].fields.state === '確認待ち', `roadmap: list --open ${rl.map((t) => t.ref)}`);
    assert((await listItems(rm, {}, lio)).length === 8, 'roadmap: list は全部');
    const rs = await showItem(rm, 'M12-269', lio);
    assert(rs.title === '一覧の画面の作り直し' && rs.fields.line === 'ROADMAP.md:8' && rs.body === '- [~] M12-269 一覧の画面の作り直し\n  進捗: 段1\n  待ち: ユーザー' && !rs.closed, `roadmap: show は行と補足 ${JSON.stringify(rs)}`);
    let rmShow = null;
    try { await showItem(rm, 'M99-1', lio); } catch (e) { rmShow = e; }
    assert(rmShow instanceof ListError && /M99-1 は ROADMAP.md にありません/.test(rmShow.message), 'roadmap: 無い ID は止める');
    const rmBefore = readFileSync(rmFile, 'utf8');
    let rmAdd = null;
    try { await addItem(rm, { title: 'x', pairs: [] }, {}, lio); } catch (e) { rmAdd = e; }
    assert(rmAdd instanceof ListError && /読むだけ/.test(rmAdd.message) && /CLAUDE\.md/.test(rmAdd.message) && readFileSync(rmFile, 'utf8') === rmBefore, `roadmap: add は断って書かない（rules を案内）${rmAdd?.message}`);
    const rex = (l, r) => refProblem(l, r, '2026-12-12');
    const rg = spawnGate([rm], { issue: 'roadmap:m12-269' }, { exists: rex });
    assert(rg.link.issue.ref === 'M12-269' && rg.link.issue.type === 'roadmap' && !rg.warning && linkLabel(rg.link) === '課題 roadmap:M12-269', `gate: roadmap の ID があれば通す ${JSON.stringify(rg)}`);
    assert(/M99-1 は ROADMAP.md にありません/.test(spawnGate([rm], { issue: 'roadmap:M99-1' }, { exists: rex }).error), 'gate: roadmap に無い ID は止める');
    const rgc = spawnGate([rm], { issue: 'roadmap:M10-91' }, { exists: rex });
    assert(rgc.link && /閉じた項目/.test(rgc.warning), `gate: 閉じた項目は通して注意 ${JSON.stringify(rgc)}`);
    assert(refProblem(ghl, '1', '2026-12-12') === null && /その行はありません/.test(refProblem(loc, 'ffffffff', '2026-12-12')), 'gate: refProblem は local-md も見る・github は見ない');
    const rck = await checkList(rm, lio);
    assert(!rck.errors.length && /項目 8（未完了 4: 未着手 2・進行中 1・確認待ち 1）/.test(rck.info[0]) && rck.warnings.some((w) => /M8-408/.test(w)) && rck.warnings.some((w) => /読めない行が 1 行/.test(w)), `roadmap: check ${JSON.stringify(rck)}`);
    const rck2 = await checkList({ ...rm, file: join(dir, 'none.md'), rules: null }, lio);
    assert(rck2.errors.length === 1 && /ファイルがありません/.test(rck2.errors[0]), 'roadmap: check はファイルの欠けを出す');
    const rck3 = await checkList({ ...rm, file: join(dir, 'TODO.md'), rules: null }, lio);
    assert(rck3.errors.some((e) => /1つも読めません/.test(e)), 'roadmap: check は項目が読めなければずれ');
    const rmCfg = JSON.stringify({ issueLists: [{ id: 'roadmap', type: 'roadmap', file: 'ROADMAP.md', description: 'ROADMAP' }] });
    const rread = (f) => (f.endsWith('cos.json') ? rmCfg : readFileSync(f, 'utf8'));
    const rcache = makeCountCache();
    let rd = 0;
    publicLists(dir, { home, io: lio, cache: { get: (l, i, n) => rcache.get(l, i, n, () => rd++) }, read: rread });
    await new Promise((ok) => { const t = setInterval(() => { if (rd >= 1) { clearInterval(t); ok(); } }, 5); });
    const rpub = publicLists(dir, { home, io: lio, cache: rcache, read: rread }).lists[0];
    assert(rpub.type === 'roadmap' && rpub.typeLabel === 'ROADMAP' && rpub.file === 'ROADMAP.md' && rpub.count === 4 && rpub.countOpen && rpub.url === null, `ui: roadmap は閉じていない項目の数 ${JSON.stringify(rpub)}`);
    const rtext = listFileFor(dir, 'issue:roadmap', { home, read: rread });
    assert(rtext && typeof rtext.text === 'string' && rtext.text.includes('- [~] M12-269 一覧の画面の作り直し\n  進捗: 段1') && rtext.text.includes('### M10 — 版の管理') && !rtext.text.includes('M10-91') && !rtext.text.includes('M23-89') && /閉じていない項目（4 件・全 8 件）/.test(rtext.text), `ui: roadmap を開くと閉じていない項目だけ ${rtext?.text}`);
    assert(/読むだけ/.test(fieldsText(rm)) && /M12-269/.test(fieldsText(rm)), 'fields: roadmap は読むだけと ref の形を出す');
    const rpage = await listItemsPage(rm, { open: true, limit: 2 }, lio);
    assert(rpage.items.length === 2 && rpage.more && rpage.total === 4 && rpage.items[0].key === 'M12-269' && rpage.items[0].state === '進行中' && rpage.items[0].section === 'Now'
      && rpage.items[0].note === '進捗: 段1 待ち: ユーザー' && rpage.items[0].due === null && rpage.items[0].line === 8, `roadmap: 一覧の1件の形（ITEM_SOURCES） ${JSON.stringify(rpage)}`);
    const ro = await openListItems(dir, 'issue:roadmap', { home, io: lio, read: rread });
    assert(ro.status === 200 && ro.json.list.type === 'roadmap' && ro.json.list.typeLabel === 'ROADMAP' && ro.json.list.open && ro.json.total === 4 && ro.json.items.map((x) => x.key).join() === 'M12-269,M4-63,M8-408,M10-1'
      && ro.json.items[3].milestone === 'M10 — 版の管理' && !JSON.stringify(ro.json).includes(dir), `api: roadmap は閉じていない項目をファイルの順に ${JSON.stringify(ro.json)}`);
    assert(listFileFor(dir, 'issue:mine', { home, read }) === file && listFileFor(dir, 'task:todo', { home, read }) === join(dir, 'TODO.md') && listFileFor(dir, 'issue:corp', { home, read }) === null && listFileFor(dir, 'issue:../x', { home, read }) === null, 'ui: 中身を出してよいのはその CoS の local-md のファイルだけ');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
