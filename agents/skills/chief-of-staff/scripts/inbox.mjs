// CoS の受け箱 — 全 CoS からユーザーへの「要返事（ask）」「確認依頼（review）」「やること（todo）」「読むだけ（tell）」と、
// ユーザーから CoS への「指示（message）」を1か所に置く。
//
// 項目は1件1ファイル（<受け箱>/<id>.json）。置き場所は ~/.cos/inbox（環境変数 COS_INBOX_DIR で差し替える＝試験用）。
// 項目の形の説明は ../inbox-schema.md（形を変えるときはそこと upgradeItem を直す）。
//
// このファイルの関数を、CLI（cos.mjs の cos ask / review / todo / tell / inbox / answer / withdraw）と
// 画面の API（cos inbox serve の /api/…）の両方が呼ぶ。画面（../inbox-ui/）は API だけに依存する。
// CoS の一覧（どこにどの CoS がいるか）は ~/.cos/chiefs/ に記録する（noteChief・listChiefs）。
// 依存は node の標準だけ。
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, watch, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { basename, extname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { approvalsStamp, chooseApproval, fromBrowser, listApprovals, sweepApprovals } from './approval.mjs';
import { planForward, remoteHub } from './remote.mjs';
import { CHANNELS, TodoError, addTodoToFile, blameLineTimes, dueState, findTodo, parseTodos, replyChannel, requesterOf, setTodoDoneInFile, slackRefs, sortTodos, todoFilesOf, watchTodoFiles } from './todofile.mjs';

export const INBOX_V = 1;
export const INBOX_DEFAULT_PORT = 7788;
// 答えていない要返事・終わっていないやることを赤く出すまでの日数（画面と cos inbox の一覧）。
export const STALE_ASK_DAYS = 3;
export const KIND_LABEL = { ask: '要返事', review: '確認依頼', todo: 'やること', tell: '読むだけ', brief: '今朝のまとめ', evening: '今日のまとめ', message: '指示' };
// CoS がユーザーに出す種類（cos ask / review / todo / tell / brief / evening）。message はユーザーが CoS に出す（画面の API だけが作る）。
const KIND_ORDER = { ask: 0, review: 1, todo: 2, tell: 3, brief: 4, evening: 5 };
const SORT_ORDER = { ...KIND_ORDER, message: 6 };
// ユーザーの返事を待つ種類（返事待ちの件数・通知・answered の出来事の対象）。tell は入らない（開いたら既読で終わる）。
export const WAITING_KINDS = ['ask', 'review', 'todo'];
// 指示の長さの上限（画面は短い指示向け。長いやり取りは herdr のペインで）。
export const MAX_MESSAGE_CHARS = 4000;
// 見張りの印（~/.cos/chiefs/ の watch.beatAt）がこの秒数より古ければ、見張りは動いていないとみなす。
export const WATCH_BEAT_STALE_SEC = 120;
// 指示が届いてからこの時間のあいだ、続きに見える項目・作業セッションを --reply-to 無しで出すと注意する（threadHint）。
export const THREAD_HINT_HOURS = 24;
const STATUS_LABEL = { open: '未対応', answered: '返事済み', read: '既読', withdrawn: '取り下げ' };
const REVIEW_CHOICES = { approve: 'approve', ok: 'approve', 承認: 'approve', reject: 'reject', ng: 'reject', 差し戻し: 'reject', 差戻し: 'reject' };
export const REVIEW_LABEL = { approve: '承認', reject: '差し戻し' };
const TODO_CHOICES = { done: 'done', やった: 'done', 済: 'done', 済み: 'done', cannot: 'cannot', cant: 'cannot', できない: 'cannot' };
export const TODO_LABEL = { done: 'やった', cannot: 'できない' };

// cos tell の誤用（読むだけの項目で、ユーザーに作業や返事を求めている）を見つけるための言い回し。
// 足し引きはここだけでする。[見つける形, 止めたときに出す名前]。引用（> の行・「」『』の中）とコード（``` と ` の中）は見ない（tellMisuse）。
export const TELL_REQUEST_PHRASES = [
  [/(?:ください|下さい)/, '〜ください'],
  [/お願い(?:します|いたします|致します|したい|できます|です)/, 'お願いします'],
  [/(?:て|で)(?:ほしい|欲しい)/, '〜してほしい'],
  [/あなた(?:が|の)(?:すること|やること|作業|番)/, 'あなたがすること'],
  [/(?:試す|使う|進める|始める)前に/, '〜する前に'],
  [/(?:試して|やって|確認して|確かめて|見て)(?:みて|おいて)/, '〜してみて'],
  [/(?:知らせて|教えて|連絡して|返信して|返事して)(?!もら|くれ|いただ|頂)/, '知らせて・教えて'],
  [/(?:たら|れば|次第)[^。\n]{0,16}(?:知らせ|教え|連絡|返信|返事)/, '〜したら知らせて'],
  [/(?:どうしますか|どちらに(?:しますか|しましょうか)|(?:ますか|でしょうか|ましょうか|(?:よい|いい|良い|よろしい)ですか)\s*[？?])/, '〜しますか？'],
  [/(?:(?<!いく)[うくぐすつぬぶむる]か|ますか)\s*[。？?]?\s*$/, '〜するか・〜しますか で終わる問い'],
  [/頼みたいことがあれば|一言(?:ください|下さい|もらえ|いただけ)/, '頼みたいことがあれば・一言ください'],
  // 見出しや行頭（#・箇条書き・太字・【 の後ろ）に置いた、ユーザーの行動や判断を促す語
  [/^\s*(?:#{1,6}\s*|[-*・■▼◆]\s*|\*\*|__|【|\[)*(?:(?:推奨|おすすめ|お勧め|次の一手|やること|判断)\s*(?:$|[:：（(）)】\]*＊_、])|決めて|選んで)/, '行頭の 推奨・おすすめ・次の一手・やること・判断・決めて・選んで'],
];
// 番号付きの行動の並び（行頭が 1. 2. … で、動詞の終止形で終わる行）。CoS 自身の予定の列挙でも当たるので、止めずに注意だけ出す（soft）。
const TELL_NUMBERED_ACTION = /^\s*\d+\s*[.．)）、]\s*\S.*[うくぐすつぬぶむる]$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/;
const KEY_RE = /^[A-Za-z0-9_-]{1,32}$/;
const LINK_SCHEMES = new Set(['http:', 'https:', 'file:']);
// GitHub のリポジトリ（owner/name）。項目の repo と、画面が作るリンクの宛先に使う。
const REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const MAX_BODY = 1 << 20; // API に送れる本文（1MB）
const LINK_IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const MAX_LINK_FILE = 5 << 20; // リンクのファイルを画面に出す上限（5MB）
// 指示に貼る画像（画面で Cmd+V・ドラッグ＆ドロップ）。種類は中身の先頭のバイトで確かめる（名前や申告の type は信じない）。
// 置き場所は <受け箱>/files/<指示の id>/<n>.<拡張子>。項目の images[].path に絶対パスを持たせる（CoS は Read ツールで読む）。
export const IMAGE_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
export const MAX_IMAGE_BYTES = 10 << 20; // 1枚 10MB
export const MAX_IMAGES = 5; // 1件 5枚まで
// POST /api/messages だけは画像を base64 で載せるので本文の上限を広げる（5枚 × 10MB × 4/3 ＋ 指示の文）。
const MAX_MESSAGE_BODY = Math.ceil((MAX_IMAGES * MAX_IMAGE_BYTES * 4) / 3) + MAX_BODY;
// 手元の HTML のリンクを HTML として出すときに付ける CSP。allow-same-origin を付けない＝その文書のオリジンは受け箱と別（null）になり、
// 図のための JS は動くが、受け箱の API は読めず（別オリジンの応答は読めない）、POST も Origin の検査で断られる。
export const LINK_HTML_CSP = 'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox';

// ───────── 手元のファイルのリンクを Finder で見せる ─────────
// 画面の「Finder で開く」（POST /api/items/:id/links/:n/reveal）。サーバーの Mac で `open -R <パス>` を打つ＝Finder でその場所を開き、
// ファイル（フォルダ）を選んだ状態にするだけ。既定のアプリで開く `open <パス>` は作らない（.app・.command・スクリプトを動かせてしまう）。
// パスは画面から受け取らない。受け箱にある項目の id と links の何番目かを受け取り、項目に書かれた file: のリンクからサーバーが引く。

// 項目のリンク（href）→ 手元のパス。file: でなければ null。先頭の ~ は家に展開する。
export function localLinkPath(href, home = homedir()) {
  if (!String(href ?? '').startsWith('file:')) return null;
  let p;
  try {
    p = fileURLToPath(href);
  } catch {
    return null;
  }
  return p.replace(/^\/?~(?=\/|$)/, home); // file:///~/x は /~/x になる
}

// 手元のファイルのリンクの様子。画面はこれで「開く」を出すか（ok）、大きすぎる（big）・フォルダ（dir）・無い（missing）と案内するかを決める。
export function linkFileInfo(href, home = homedir()) {
  const p = localLinkPath(href, home);
  if (!p) return null;
  try {
    const st = statSync(p);
    if (st.isDirectory()) return { view: 'dir' };
    if (!st.isFile()) return { view: 'other' };
    return { view: st.size > MAX_LINK_FILE ? 'big' : 'ok', size: st.size };
  } catch {
    return { view: 'missing' };
  }
}

// Finder で見せるパス。受け箱にある項目の links の n 番目が手元のファイル・フォルダで、実在するときだけ（なければ InboxError）。
export function revealLinkPath(dir, id, n, home = homedir()) {
  if (!/^\d{1,3}$/.test(String(n))) throw new InboxError(404, 'そのリンクはありません');
  const link = getItem(dir, id).links?.[Number(n)];
  const p = link ? localLinkPath(link.href, home) : null;
  if (!p) throw new InboxError(404, 'そのリンクは手元のファイルではありません');
  if (!existsSync(p)) throw new InboxError(404, `ファイルがありません: ${p}`);
  return p;
}

// Finder で見せるのに使う open。macOS で /usr/bin/open があるときだけ（PATH は見ない）。無ければ null＝画面に押しボタンを出さない。
export function revealOpener(platform = process.platform, exists = existsSync) {
  return platform === 'darwin' && exists('/usr/bin/open') ? '/usr/bin/open' : null;
}

// この受け箱の画面から来た要求か。Origin（無ければ Referer）のホストが許すホスト（127.0.0.1・localhost のこのポートと .allowed-hosts）にあるときだけ true。
// どちらも無い・"null"（sandbox の中の文書）・読めないものは false（curl など画面でないものも通さない）。
export function sameOriginRequest(headers, allowedHosts) {
  const from = headers.origin ?? headers.referer;
  if (!from) return false;
  try {
    const u = new URL(from);
    return (u.protocol === 'http:' || u.protocol === 'https:') && allowedHosts.has(u.host);
  } catch {
    return false;
  }
}

// status は API が返す HTTP の状態（400 入力が違う・404 無い・409 もう済んでいる）。CLI は文だけ使う。
export class InboxError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function inboxDir(env = process.env) {
  return env.COS_INBOX_DIR ? resolve(env.COS_INBOX_DIR) : join(homedir(), '.cos', 'inbox');
}

// CoS の記録の置き場所。~/.cos/chiefs（COS_CHIEFS_DIR で差し替える）。
// 受け箱を差し替えているとき（COS_INBOX_DIR＝試験）は、その中の .chiefs＝本物の記録を汚さない。
export function chiefsDir(env = process.env) {
  if (env.COS_CHIEFS_DIR) return resolve(env.COS_CHIEFS_DIR);
  return env.COS_INBOX_DIR ? join(resolve(env.COS_INBOX_DIR), '.chiefs') : join(homedir(), '.cos', 'chiefs');
}

// ───────── 純関数（self-test の対象） ─────────

// `key:ラベル[:説明]` → { key, label, detail }
export function parseOption(s) {
  const i = String(s).indexOf(':');
  if (i <= 0) throw new InboxError(400, `--option は key:ラベル[:説明] の形です: ${s}`);
  const key = s.slice(0, i);
  if (!KEY_RE.test(key)) throw new InboxError(400, `--option の key は英数字・-・_ です: ${key}`);
  const rest = s.slice(i + 1);
  const j = rest.indexOf(':');
  const label = (j < 0 ? rest : rest.slice(0, j)).trim();
  if (!label) throw new InboxError(400, `--option にラベルがありません: ${s}`);
  const detail = j < 0 ? '' : rest.slice(j + 1).trim();
  return detail ? { key, label, detail } : { key, label };
}

// `名前=URL` か `名前=パス` → { label, href }。パスは cwd から絶対にして file:// にする。名前が無ければ末尾の名前。
export function parseLink(s, cwd) {
  const str = String(s);
  const i = str.indexOf('=');
  const hasLabel = i > 0 && !/^[a-z][a-z0-9+.-]*:\/\//i.test(str.slice(0, i + 1) + 'x') && !str.slice(0, i).includes('/');
  const target = hasLabel ? str.slice(i + 1).trim() : str.trim();
  if (!target) throw new InboxError(400, `--link は 名前=URL（かパス）の形です: ${s}`);
  let href;
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !isAbsolute(target)) {
    let u;
    try {
      u = new URL(target);
    } catch {
      throw new InboxError(400, `--link の URL が読めません: ${target}`);
    }
    if (!LINK_SCHEMES.has(u.protocol)) throw new InboxError(400, `--link は http・https・file かパスだけです: ${target}`);
    href = u.href;
  } else {
    href = pathToFileURL(resolve(cwd, target.replace(/^~(?=\/|$)/, homedir()))).href;
  }
  const label = hasLabel ? str.slice(0, i).trim() : href.startsWith('file:') ? basename(fileURLToPath(href)) : href;
  return { label, href };
}

// git のリモートの URL → GitHub の owner/name（github.com のときだけ。それ以外・読めなければ null）。
//   https://github.com/o/n(.git)・git@github.com:o/n(.git)・ssh://git@github.com/o/n(.git)
export function githubRepoFromUrl(url) {
  const m = /^(?:https?:\/\/(?:[^@/\s]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/]|git:\/\/github\.com\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(String(url ?? '').trim());
  if (!m) return null;
  const repo = `${m[1]}/${m[2]}`;
  return REPO_RE.test(repo) ? repo : null;
}

// CoS の名前 → id に入れる短い名前（英小文字と数字。先頭の cos- は落とす。日本語だけなら cos）。
export function chiefSlug(name) {
  const s = String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return (s.replace(/^cos-(?=.)/, '').slice(0, 12).replace(/-+$/, '')) || 'cos';
}

// 項目を作った時刻・答えた時刻に使う時計。同じプロセスの中では、前に配った時刻より必ず 1 ミリ秒以上あとを返す。
// スレッドの並び（inbox-ui/thread.js の threadLog・threadState。画面も同じ関数）は createdAt と answer.at で決まり、
// 同じミリ秒に続けて作ると並びがファイル名（id の乱数）しだいで揺れるため。nowMs を渡した呼び出し（自己テストの固定時刻）は使わない。
let lastStampMs = 0;
export function stampMs(nowMs = Date.now()) {
  lastStampMs = Math.max(nowMs, lastStampMs + 1);
  return lastStampMs;
}

// 20261125-1612-main-a3f（ローカルの日時・CoS の短い名前・乱数3桁）
export function makeId(nowMs, chiefName, rand = Math.random) {
  const d = new Date(nowMs);
  const p = (n) => String(n).padStart(2, '0');
  const hex = Math.floor(rand() * 0x1000).toString(16).padStart(3, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}-${chiefSlug(chiefName)}-${hex}`;
}

// 入力を確かめて項目にする（書き込まない）。
export function buildItem(input, { nowMs = stampMs(), rand = Math.random } = {}) {
  const kind = input.kind;
  if (!Object.hasOwn(KIND_ORDER, kind)) throw new InboxError(400, `kind は ask・review・todo・tell・brief のどれかです（今日のまとめは evening）: ${kind}`);
  const title = String(input.title ?? '').trim();
  if (!title) throw new InboxError(400, '題（--title）がありません');
  const chief = input.chief ?? {};
  if (!chief.dir || !chief.name) throw new InboxError(400, 'どの CoS の項目か（chief.name・chief.dir）がありません');
  let options = null;
  let recommend = null;
  let freeText = null;
  if (kind === 'ask') {
    options = (input.options ?? []).map((o) => {
      if (!o || !KEY_RE.test(String(o.key ?? '')) || !String(o.label ?? '').trim()) throw new InboxError(400, `選択肢の形が違います: ${JSON.stringify(o)}`);
      return o.detail ? { key: o.key, label: String(o.label).trim(), detail: String(o.detail) } : { key: o.key, label: String(o.label).trim() };
    });
    const keys = options.map((o) => o.key);
    if (new Set(keys).size !== keys.length) throw new InboxError(400, `選択肢の key が重なっています: ${keys.join(', ')}`);
    freeText = input.freeText !== false;
    if (options.length === 0 && !freeText) throw new InboxError(400, '選択肢が無いなら自由記述を止められません');
    recommend = input.recommend ?? null;
    if (recommend !== null && !keys.includes(recommend)) throw new InboxError(400, `--recommend ${recommend} は選択肢にありません（${keys.join(', ') || 'なし'}）`);
  } else if (input.options?.length || input.recommend) {
    throw new InboxError(400, `選択肢を持てるのは ask だけです（${kind}）`);
  }
  const links = (input.links ?? []).map((l) => {
    if (!l?.href || !l?.label) throw new InboxError(400, `リンクの形が違います: ${JSON.stringify(l)}`);
    return { label: String(l.label), href: String(l.href) };
  });
  const item = {
    v: INBOX_V,
    id: input.id ?? makeId(nowMs, chief.name, rand),
    kind,
    chief: { name: String(chief.name), dir: String(chief.dir), session: chief.session ?? null },
    worker: input.worker ?? null,
    title,
    body: String(input.body ?? ''),
    options,
    recommend,
    freeText,
    links,
    createdAt: new Date(nowMs).toISOString(),
    status: 'open',
    answer: null,
    supersedes: input.supersedes ?? null,
  };
  if (input.tag) item.tag = String(input.tag);
  // 聞く前に探した所と、見つからなかったこと（cos ask --looked。探さずに聞くものは none:<理由>）。振り返りの「ユーザーの答え」に出す。
  if (input.looked) {
    if (kind !== 'ask') throw new InboxError(400, `探した所（looked）を持てるのは ask だけです（${kind}）`);
    item.looked = String(input.looked);
  }
  if (input.replyTo) item.replyTo = String(input.replyTo);
  // 締めの報告（cos tell --closes）: 指示の件が終わったことを知らせる tell。画面はスレッドを「完了」にする。
  if (input.closes) {
    if (kind !== 'tell') throw new InboxError(400, `締めの印（closes）を付けられるのは tell だけです（${kind}）`);
    if (!item.replyTo) throw new InboxError(400, '締めの報告（--closes）には元の指示（--reply-to）が要ります');
    item.closes = true;
  }
  // もとになった TODO ファイルの行（cos todo --todo-line）。画面が TODO の行とこの項目をつないで出し、「やった」でその行も済にする。
  if (input.todoLine) {
    const t = input.todoLine;
    if (!t.file || !t.id) throw new InboxError(400, `todoLine の形が違います: ${JSON.stringify(t)}`);
    item.todoLine = { file: String(t.file), id: String(t.id), title: String(t.title ?? '') };
  }
  // その件の GitHub のリポジトリ（画面が #123 やコミットをリンクにする宛先）。分からなければ持たない。
  if (input.repo) {
    if (!REPO_RE.test(String(input.repo))) throw new InboxError(400, `--repo は GitHub の owner/name の形です: ${input.repo}`);
    item.repo = String(input.repo);
  }
  // 今朝のまとめ（cos brief）: 3つの段と行を brief に持つ。本文が無ければ、段と行から Markdown を作る（古い画面・cos inbox show でも読める）。
  // 行が1つも無ければ、作った時点で片付いている（read）。
  if (kind === 'brief') {
    item.brief = buildBrief(input.brief, { nowMs });
    if (!item.body.trim()) item.body = briefBody(item.brief);
    if (briefLines(item).length === 0) Object.assign(item, { status: 'read', readAt: item.createdAt });
  } else if (input.brief) {
    throw new InboxError(400, `まとめ（brief）を持てるのは kind: brief だけです（${kind}）`);
  }
  // 今日のまとめ（cos evening）: 今日やったこと・数字（目安）・一言・明日に持ち越すもの。行は読むだけ（片付けは無い）。
  // 画面の一番上のカードで読み、「読んだ」で read になる（読むだけと同じ）。
  if (kind === 'evening') {
    item.evening = buildEvening(input.evening, { nowMs });
    if (!item.body.trim()) item.body = eveningBody(item.evening);
  } else if (input.evening) {
    throw new InboxError(400, `今日のまとめ（evening）を持てるのは kind: evening だけです（${kind}）`);
  }
  return item;
}

// ───── 今日のまとめ（kind: "evening"） ─────
// 段は2つ（今日やったこと・明日に持ち越す）。行は今朝のまとめの行の形（text・note・channel・link・todo …）に、
// やったことの行だけの欄（kind: 突発／予定・category・hours（目安）・via・task）を足したもの。
export const EVENING_SECTIONS = [
  { key: 'done', title: '今日やったこと' },
  { key: 'tomorrow', title: '明日に持ち越す' },
];
const EVENING_META = new Set(['since', 'summary', 'stats', 'praise', 'sections']);
// 行の kind: adhoc＝突発（その日に入ってきた）・planned＝予定（朝のまとめや TODO にあった）
export const EVENING_LINE_KINDS = { adhoc: '突発', planned: '予定' };
const EVENING_KIND_ALIAS = { 突発: 'adhoc', 予定: 'planned', adhoc: 'adhoc', planned: 'planned' };
const roundH = (n) => Math.round(n * 100) / 100;

function hoursOf(v, what) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 24) throw new InboxError(400, `${what} は 0〜24 の数（時間）です: ${v}`);
  return roundH(n);
}

function eveningLine(l, id, section) {
  const base = briefLine(l, id);
  if (typeof l === 'string' || section !== 'done') return base;
  if (l.kind !== undefined && l.kind !== null && l.kind !== '') {
    const k = EVENING_KIND_ALIAS[String(l.kind)];
    if (!k) throw new InboxError(400, `やったことの行の kind は 突発（adhoc）か 予定（planned）です: ${l.kind}`);
    base.kind = k;
  }
  if (l.category) base.category = String(l.category).trim();
  const h = hoursOf(l.hours, `「${base.text}」の hours`);
  if (h !== null) base.hours = h;
  if (l.via) base.via = String(l.via);
  // task: タスク DB に載せた行（cos task add が返した ref か URL）
  if (l.task) base.task = String(l.task);
  return base;
}

// 数字（目安）。件数・突発・工数・分類ごとは行から数える。CoS が書けるのは、比べる相手（prevDay・weekAvg）・
// 推定した稼働（activeHours）・合計の上書き（hours）・一言（note）。
function eveningStats(lines, s = {}) {
  if (s === null || typeof s !== 'object' || Array.isArray(s)) throw new InboxError(400, 'stats はオブジェクトです');
  const known = new Set(['hours', 'activeHours', 'prevDay', 'weekAvg', 'note', 'count', 'adhoc', 'adhocRatio', 'byCategory']);
  const bad = Object.keys(s).filter((k) => !known.has(k));
  if (bad.length) throw new InboxError(400, `stats に知らない欄があります: ${bad.join(', ')}（書けるのは hours・activeHours・prevDay・weekAvg・note）`);
  const byCategory = {};
  let sum = 0;
  let withHours = 0;
  for (const l of lines) {
    const c = l.category || 'その他';
    byCategory[c] ??= { count: 0, hours: 0 };
    byCategory[c].count++;
    if (typeof l.hours === 'number') {
      byCategory[c].hours = roundH(byCategory[c].hours + l.hours);
      sum += l.hours;
      withHours++;
    }
  }
  const adhoc = lines.filter((l) => l.kind === 'adhoc').length;
  const cmp = (v, what) => {
    if (v === undefined || v === null) return null;
    if (typeof v !== 'object' || Array.isArray(v)) throw new InboxError(400, `stats.${what} は { count?, hours?, adhoc? } です`);
    const o = {};
    for (const k of ['count', 'hours', 'adhoc']) {
      if (v[k] === undefined || v[k] === null) continue;
      const n = Number(v[k]);
      if (!Number.isFinite(n) || n < 0) throw new InboxError(400, `stats.${what}.${k} は 0 以上の数です: ${v[k]}`);
      o[k] = roundH(n);
    }
    return Object.keys(o).length ? o : null;
  };
  const out = {
    count: lines.length,
    adhoc,
    adhocRatio: lines.length ? roundH(adhoc / lines.length) : null,
    hours: hoursOf(s.hours, 'stats.hours') ?? (withHours ? roundH(sum) : null),
    byCategory,
  };
  const active = hoursOf(s.activeHours, 'stats.activeHours');
  if (active !== null) out.activeHours = active;
  for (const k of ['prevDay', 'weekAvg']) {
    const c = cmp(s[k], k);
    if (c) out[k] = c;
  }
  if (s.note) out.note = String(s.note);
  return out;
}

// CoS が書いた JSON（{ done: [...], tomorrow?: [...], stats?, praise?, summary?, since? }）→ 項目の evening。
export function buildEvening(input, { nowMs = stampMs() } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new InboxError(400, '今日のまとめ（evening）は JSON のオブジェクトです（{ "done": [...], "tomorrow": [...], "praise": "…" }）');
  const nested = input.sections && typeof input.sections === 'object' && !Array.isArray(input.sections);
  const src = nested ? input.sections : input;
  const keys = new Set(EVENING_SECTIONS.map((x) => x.key));
  const bad = [...Object.keys(src).filter((k) => !keys.has(k) && (nested || !EVENING_META.has(k))), ...(nested ? Object.keys(input).filter((k) => !EVENING_META.has(k)) : [])];
  if (bad.length) throw new InboxError(400, `今日のまとめに知らない欄があります: ${bad.join(', ')}（段は done・tomorrow、ほかは stats・praise・summary・since）`);
  const sections = EVENING_SECTIONS.map(({ key, title }) => {
    const list = src[key] ?? [];
    if (!Array.isArray(list)) throw new InboxError(400, `今日のまとめの段 ${key} は配列です`);
    return { key, title, lines: list.map((l, i) => eveningLine(l, `${key}-${i + 1}`, key)) };
  });
  if (input.since && Number.isNaN(Date.parse(input.since))) throw new InboxError(400, `since は時刻（ISO）です: ${input.since}`);
  return {
    day: localDay(nowMs),
    since: input.since ? String(input.since) : null,
    summary: input.summary ? String(input.summary) : null,
    praise: input.praise ? String(input.praise).trim() : null,
    stats: eveningStats(sections[0].lines, input.stats ?? {}),
    sections,
  };
}

const fmtH = (n) => `${Number.isInteger(n) ? n : n.toFixed(n * 10 === Math.round(n * 10) ? 1 : 2)}h`;

// 古い画面・cos inbox show のための本文（Markdown）。工数は「目安」と分かるように書く
export function eveningBody(e) {
  const out = [];
  if (e.summary) out.push(e.summary, '');
  const s = e.stats;
  const nums = [`${s.count} 件`, s.count ? `突発 ${s.adhoc}` : null, s.hours !== null ? `工数の目安 ${fmtH(s.hours)}` : null, s.activeHours != null ? `稼働の目安 ${fmtH(s.activeHours)}` : null].filter(Boolean);
  out.push(nums.join('・'), '');
  for (const sec of e.sections) {
    if (!sec.lines.length) continue;
    out.push(`### ${sec.title}`);
    for (const l of sec.lines) {
      const tag = [l.kind ? EVENING_LINE_KINDS[l.kind] : null, l.category, typeof l.hours === 'number' ? `目安 ${fmtH(l.hours)}` : null].filter(Boolean).join('・');
      const links = [l.link ? `[${l.channel === 'mail' ? 'メール' : 'Slack'}](${l.link})` : null, l.task && /^https?:/.test(l.task) ? `[タスク](${l.task})` : null].filter(Boolean).join(' ');
      out.push(`- ${l.text}${tag ? `（${tag}）` : ''}${l.note ? ` ${l.note}` : ''}${links ? ` ${links}` : ''}`);
    }
    out.push('');
  }
  if (e.praise) out.push(`> ${e.praise}`);
  return out.join('\n').trim();
}

// 今日のまとめと今朝のまとめの、段のある中身（行への FB・「対応する」が使う）
export function summaryOf(item) {
  if (item?.kind === 'brief') return item.brief ?? null;
  if (item?.kind === 'evening') return item.evening ?? null;
  return null;
}

// ───── 今朝のまとめ（kind: "brief"） ─────
// 段は3つで固定（画面はこの順に描く）。行の片付けは done（済）・later（あとで＝次の朝にもう一度）・drop（要らない）。
export const BRIEF_SECTIONS = [
  { key: 'todo', title: '今日やること' },
  { key: 'read', title: '読んでおくとよいこと' },
  { key: 'reply', title: '返事が来た／まだ来ない' },
];
export const BRIEF_CHOICES = { done: '済', later: 'あとで', drop: '要らない' };
export const BRIEF_DROP_NOTE = '要らない'; // 「要らない」で TODO の行を済にするときの一言
const BRIEF_META = new Set(['since', 'weekend', 'summary', 'sections']);
const BRIEF_URL_SCHEMES = new Set(['http:', 'https:', 'slack:']);
const BRIEF_FROM_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}\/[A-Za-z0-9_-]{1,40}$/;

function briefUrl(v, what) {
  if (v === undefined || v === null || v === '') return null;
  let u;
  try {
    u = new URL(String(v));
  } catch {
    throw new InboxError(400, `${what} が URL ではありません: ${v}`);
  }
  if (!BRIEF_URL_SCHEMES.has(u.protocol)) throw new InboxError(400, `${what} は http:・https:・slack: の URL です: ${v}`);
  return String(v);
}

function briefLine(l, id) {
  if (typeof l === 'string') l = { text: l };
  if (!l || typeof l !== 'object' || Array.isArray(l)) throw new InboxError(400, `まとめの行の形が違います（文字か { text, … }）: ${JSON.stringify(l)}`);
  const text = String(l.text ?? '').trim();
  if (!text) throw new InboxError(400, `まとめの行に text がありません: ${JSON.stringify(l)}`);
  const out = { id, text };
  if (l.note) out.note = String(l.note);
  const slack = briefUrl(l.slack, 'slack');
  if (slack) out.slack = slack;
  // channel: 返事の経路（slack・mail）。link: その経路で開くリンク。slack だけの行は channel=slack・link=slack とみなす（互換）
  if (l.channel !== undefined && l.channel !== null && l.channel !== '' && !CHANNELS.includes(String(l.channel))) throw new InboxError(400, `channel は ${CHANNELS.join('・')} のどれかです: ${l.channel}`);
  const channel = l.channel ? String(l.channel) : slack ? 'slack' : null;
  const link = briefUrl(l.link, 'link') ?? (channel === 'slack' ? slack : null);
  if (link && !channel) throw new InboxError(400, `link には channel（${CHANNELS.join('・')}）が要ります: ${text}`);
  if (channel) out.channel = channel;
  if (link) out.link = link;
  if (channel === 'slack' && link && !slack) out.slack = link; // 古い画面のために
  // draft: 下書きを開く URL。true なら「その経路のスレッドに下書きがある」（link で開く）
  if (l.draft === true) {
    if (!link) throw new InboxError(400, `draft: true（下書きあり）には link か slack のリンクが要ります: ${text}`);
    out.draft = link;
  } else {
    const d = briefUrl(l.draft, 'draft');
    if (d) out.draft = d;
  }
  if (l.draftText) out.draftText = String(l.draftText);
  if (l.person) out.person = String(l.person);
  if (l.waitDays !== undefined && l.waitDays !== null) {
    const n = Number(l.waitDays);
    if (!Number.isFinite(n) || n < 0) throw new InboxError(400, `waitDays は 0 以上の数です: ${l.waitDays}`);
    out.waitDays = Math.floor(n);
  }
  if (l.waitSince) {
    if (Number.isNaN(Date.parse(l.waitSince))) throw new InboxError(400, `waitSince は時刻（ISO）です: ${l.waitSince}`);
    out.waitSince = String(l.waitSince);
  }
  // todo: TODO ファイルの行（{ file, id, title }）。cos brief が CoS の todoFiles から行の id を探して入れる
  if (l.todo) {
    if (typeof l.todo !== 'object' || !l.todo.file || !l.todo.id) throw new InboxError(400, `まとめの行の todo は { file, id }（cos brief が行の id から入れる）: ${JSON.stringify(l.todo)}`);
    out.todo = { file: String(l.todo.file), id: String(l.todo.id), title: String(l.todo.title ?? '') };
  }
  // from: 前のまとめで「あとで」にした行（<まとめの id>/<行の id>）。cos brief carry が出す
  if (l.from) {
    if (!BRIEF_FROM_RE.test(String(l.from))) throw new InboxError(400, `from は <まとめの id>/<行の id> です: ${l.from}`);
    out.from = String(l.from);
  }
  return out;
}

// CoS が書いた JSON（{ todo: [...], read: [...], reply: [...], since?, weekend?, summary? }。段は sections: { … } の中でもよい）→ 項目の brief。
export function buildBrief(input, { nowMs = stampMs() } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new InboxError(400, 'まとめ（brief）は JSON のオブジェクトです（{ "todo": [...], "read": [...], "reply": [...] }）');
  const nested = input.sections && typeof input.sections === 'object' && !Array.isArray(input.sections);
  const src = nested ? input.sections : input;
  const keys = new Set(BRIEF_SECTIONS.map((x) => x.key));
  const bad = [...Object.keys(src).filter((k) => !keys.has(k) && (nested || !BRIEF_META.has(k))), ...(nested ? Object.keys(input).filter((k) => !BRIEF_META.has(k)) : [])];
  if (bad.length) throw new InboxError(400, `まとめに知らない欄があります: ${bad.join(', ')}（段は ${[...keys].join('・')}、ほかは since・weekend・summary）`);
  const sections = BRIEF_SECTIONS.map(({ key, title }) => {
    const list = src[key] ?? [];
    if (!Array.isArray(list)) throw new InboxError(400, `まとめの段 ${key} は配列です`);
    return { key, title, lines: list.map((l, i) => briefLine(l, `${key}-${i + 1}`)) };
  });
  if (input.since && Number.isNaN(Date.parse(input.since))) throw new InboxError(400, `since は時刻（ISO）です: ${input.since}`);
  return {
    day: localDay(nowMs),
    since: input.since ? String(input.since) : null,
    // 週末のぶん（月曜の朝は範囲が金曜の夜から）。書かなければ、月曜に作ったものを週末のぶんとする
    weekend: typeof input.weekend === 'boolean' ? input.weekend : new Date(nowMs).getDay() === 1,
    summary: input.summary ? String(input.summary) : null,
    sections,
  };
}

// まとめの行をすべて（段の順）
export function briefLines(item) {
  return (item?.brief?.sections ?? []).flatMap((s) => s.lines ?? []);
}

// 古い画面・cos inbox show のための本文（Markdown）
export function briefBody(b) {
  const out = [];
  if (b.summary) out.push(b.summary, '');
  for (const s of b.sections) {
    if (!s.lines.length) continue;
    out.push(`### ${s.title}`);
    for (const l of s.lines) {
      const who = l.person ? `${l.person}: ` : '';
      const links = [l.link ? `[${l.channel === 'mail' ? 'メール' : 'Slack'}](${l.link})` : null, l.draft ? `[下書き](${l.draft})` : null].filter(Boolean).join(' ');
      out.push(`- ${who}${l.text}${l.note ? `（${l.note}）` : ''}${links ? ` ${links}` : ''}`);
    }
    out.push('');
  }
  return out.join('\n').trim() || '（今朝は出すものがありません）';
}

// 行を片付ける（choice は done・later・drop）・戻す（undo）。全部の行が片付いたら read（readAt）、戻したら open に戻す。
export function applyBriefLine(item, lineId, choice, nowIso = new Date().toISOString()) {
  if (item.kind !== 'brief') throw new InboxError(400, `${item.id} は${KIND_LABEL[item.kind] ?? item.kind}の項目です（行を片付けられるのは今朝のまとめ）`);
  if (item.status === 'withdrawn') throw new InboxError(409, `${item.id} は取り下げられています`);
  const undo = choice === 'undo' || choice === null;
  if (!undo && !Object.hasOwn(BRIEF_CHOICES, choice)) throw new InboxError(400, `行の片付けは done（済）・later（あとで）・drop（要らない）・undo（戻す）のどれかです: ${choice}`);
  const cur = briefLines(item).find((l) => l.id === lineId);
  if (!cur) throw new InboxError(404, `${item.id} に行 ${lineId} はありません`);
  if (!undo && cur.result) throw new InboxError(409, `行 ${lineId} はもう「${BRIEF_CHOICES[cur.result.choice] ?? cur.result.choice}」です（戻すなら undo）`);
  if (undo && !cur.result) return item;
  if (undo && cur.carriedTo) throw new InboxError(409, `行 ${lineId} はもう次のまとめ（${cur.carriedTo}）に持ち越しています`);
  const next = { ...item, brief: { ...item.brief, sections: item.brief.sections.map((s) => ({ ...s, lines: s.lines.map((l) => {
    if (l.id !== lineId) return l;
    const { result: _r, ...rest } = l;
    return undo ? rest : { ...rest, result: { choice, at: nowIso } };
  }) })) } };
  const left = briefLines(next).filter((l) => !l.result).length;
  if (left === 0) return { ...next, status: 'read', readAt: nowIso };
  const { readAt: _a, ...open } = next;
  return { ...open, status: 'open' };
}

// まとめの行1つを書き換える（片付けの結果に TODO の行の扱いを書き足すため）
function patchBriefLine(item, lineId, fn) {
  return { ...item, brief: { ...item.brief, sections: item.brief.sections.map((s) => ({ ...s, lines: s.lines.map((l) => (l.id === lineId ? fn(l) : l)) })) } };
}

// 行の片付け（画面の POST /api/items/:id/lines/:lineId）。TODO の行に紐づく行なら、済・要らないでその行も済にし（要らないは一言「要らない」）、
// 戻すと、この片付けで済にした TODO の行を未完了に戻す。TODO の書き換えに失敗しても片付けは残し、result.todoError に理由を書く。
export function resolveBriefLine(dir, id, lineId, choice, { today = localDay(Date.now()), commit = true } = {}) {
  return withInboxLock(dir, () => {
    const cur = getItem(dir, id);
    let next = applyBriefLine(cur, lineId, choice);
    if (next === cur) return cur;
    const before = briefLines(cur).find((l) => l.id === lineId);
    const line = briefLines(next).find((l) => l.id === lineId);
    if (line.todo) {
      try {
        if (line.result && line.result.choice !== 'later') {
          const r = setTodoDoneInFile(line.todo.file, line.todo.id, true, { today, note: line.result.choice === 'drop' ? BRIEF_DROP_NOTE : null, commit });
          next = patchBriefLine(next, lineId, (l) => ({ ...l, result: { ...l.result, todoDone: r.changed } }));
        } else if (!line.result && before.result?.todoDone) {
          setTodoDoneInFile(line.todo.file, line.todo.id, false, { today, commit });
        }
      } catch (e) {
        if (line.result) next = patchBriefLine(next, lineId, (l) => ({ ...l, result: { ...l.result, todoError: String(e.message ?? e) } }));
      }
    }
    writeItem(dir, next);
    return next;
  });
}

// cos brief carry: この CoS のまとめで「あとで」にして、まだ次のまとめに持ち越していない行（古い順）。
// 次のまとめの JSON の段にそのまま入れられる形（section・from を付け、片付けの結果は外す）。from を付けた行を cos brief で出すと、元の行に carriedTo が付き、ここに出なくなる。
export function briefCarry(items, chiefDir) {
  const out = [];
  for (const b of items) {
    if (b.kind !== 'brief' || b.status === 'withdrawn' || !b.brief || !sameDir(b.chief?.dir, chiefDir)) continue;
    for (const s of b.brief.sections) {
      for (const l of s.lines) {
        if (l.result?.choice !== 'later' || l.carriedTo) continue;
        const { id, result, from: _f, ...rest } = l;
        out.push({ section: s.key, ...rest, from: `${b.id}/${id}`, laterAt: result.at, briefDay: b.brief.day });
      }
    }
  }
  return out.sort((a, b) => String(a.laterAt).localeCompare(String(b.laterAt)));
}

// cos brief の JSON の行の todo（TODO の行の id か { file, id }）を、その CoS の TODO ファイルの行（{ file, id, title }）にする。
// carry の行（section 付き）も段に振り分ける。resolve は (files, key) → { file, id, title }（todoLineRef）。
// 済の TODO の carry 行は外し、input.carryDropped（[{ from, text, todo, reason: 'done' | 'dup' }]）に残す。同じ todo.id の行（新しい行どうし・持ち越しとの重なり）も後のほうを外して残す（createItem が元の行に carriedTo を付ける。brief には入らない）。
// cos evening の JSON の行の todo（TODO の行の id か { file, id }）を、その CoS の TODO ファイルの行（{ file, id, title }）にする。
// 今日のまとめは片付けも持ち越しも無いので、行の id を探すだけ（済の行も指せる）。
export function eveningInput(json, { files = [], today, resolve = (fs, key) => todoLineRef(fs, key, today) } = {}) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new InboxError(400, '今日のまとめの JSON はオブジェクトです（{ "done": [...], "tomorrow": [...], "praise": "…" }）');
  const nested = json.sections && typeof json.sections === 'object' && !Array.isArray(json.sections);
  const src = { ...(nested ? json.sections : json) };
  const mapLine = (l) => {
    if (!l || typeof l !== 'object' || !l.todo) return l;
    const key = typeof l.todo === 'object' ? String(l.todo.id ?? '') : String(l.todo);
    const fs = typeof l.todo === 'object' && l.todo.file ? files.filter((f) => f === l.todo.file) : files;
    if (!fs.length) throw new InboxError(400, `この CoS の TODO ファイルではありません: ${l.todo.file ?? '(TODO ファイルが無い)'}`);
    return { ...l, todo: resolve(fs, key) };
  };
  for (const { key } of EVENING_SECTIONS) if (Array.isArray(src[key])) src[key] = src[key].map(mapLine);
  return nested ? { ...json, sections: src } : src;
}

export function briefInput(json, { files = [], today, resolve = (fs, key) => todoLineRef(fs, key, today), isDone = (fs, key) => todoLineDone(fs, key, today) } = {}) {
  const resolveState = isDone;
  const dropped = [];
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new InboxError(400, 'まとめの JSON はオブジェクトです（{ "todo": [...], "read": [...], "reply": [...] }）');
  const nested = json.sections && typeof json.sections === 'object' && !Array.isArray(json.sections);
  const src = { ...(nested ? json.sections : json) };
  const mapLine = (l) => {
    if (!l || typeof l !== 'object' || !l.todo) return l;
    const key2 = typeof l.todo === 'object' ? String(l.todo.id ?? '') : String(l.todo);
    const fs = typeof l.todo === 'object' && l.todo.file ? files.filter((f) => f === l.todo.file) : files;
    if (!fs.length) throw new InboxError(400, `この CoS の TODO ファイルではありません: ${l.todo.file ?? '(TODO ファイルが無い)'}`);
    return { ...l, todo: resolve(fs, key2) };
  };
  for (const { key } of BRIEF_SECTIONS) {
    if (Array.isArray(src[key])) src[key] = src[key].map(mapLine);
  }
  // 同じ TODO（todo.id と、あれば file）を指す行は1つだけ入れる。todo の無い行は見ない（文で重複を推測しない）
  const seen = [];
  const isSeen = (t) => seen.some((x) => String(x.id) === String(t.id) && (!x.file || !t.file || x.file === t.file));
  for (const { key } of BRIEF_SECTIONS) {
    if (!Array.isArray(src[key])) continue;
    src[key] = src[key].filter((l) => {
      if (!l || typeof l !== 'object' || !l.todo || typeof l.todo !== 'object' || !l.todo.id) return true;
      if (isSeen(l.todo)) { dropped.push({ from: l.from ?? null, text: l.text, todo: l.todo, reason: 'dup' }); return false; }
      seen.push(l.todo);
      return true;
    });
  }
  // carry: [...]（cos brief carry の出力をそのまま貼ったもの）は、各行の section の段の後ろに足す
  const carry = Array.isArray(json.carry) ? json.carry : [];
  for (const c of carry) {
    const key = c?.section;
    if (!BRIEF_SECTIONS.some((x) => x.key === key)) throw new InboxError(400, `carry の行の section が段ではありません: ${JSON.stringify(c)}`);
    const { section: _s, laterAt: _l, briefDay: _d, carriedTo: _c, ...line } = c;
    // TODO の行がもう済なら、次のまとめには入れない（元の行には持ち越し済みの印を付けたいので from を dropped に残す）。行が読めないときは今までどおり持ち越す（リンクは外す）
    if (line.todo && typeof line.todo === 'object' && line.todo.id) {
      const fs = line.todo.file ? files.filter((f) => f === line.todo.file) : files;
      let cur = null;
      try { cur = fs.length ? resolveState(fs, String(line.todo.id)) : null; } catch { cur = null; }
      if (cur?.done && line.from) { dropped.push({ from: line.from, text: line.text, todo: line.todo, reason: 'done' }); continue; }
      if (!cur) delete line.todo;
    }
    // 同じまとめの新しい行・先に入れた行が同じ TODO を指していれば、この行は外す（TODO が未完了でも）
    if (line.todo && typeof line.todo === 'object' && line.todo.id) {
      if (isSeen(line.todo) && line.from) { dropped.push({ from: line.from, text: line.text, todo: line.todo, reason: 'dup' }); continue; }
      seen.push(line.todo);
    }
    src[key] = [...(Array.isArray(src[key]) ? src[key] : []), mapLine(line)];
  }
  const { carry: _c, sections: _s, ...meta } = json;
  const out = nested ? { ...meta, sections: src } : { ...meta, ...Object.fromEntries(Object.entries(src).filter(([k]) => k !== 'carry')) };
  if (dropped.length) Object.defineProperty(out, 'carryDropped', { value: dropped, enumerable: false });
  return out;
}

// 画像の種類を中身の先頭から決める（png・jpeg・gif・webp）。どれでもなければ null。
export function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(buf.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

// 画面から届いた画像（[{ name?, data }]。data は base64 か data: URL）を確かめて、バイト列にする。書き込まない。
// 上限（MAX_IMAGES 枚・1枚 MAX_IMAGE_BYTES）と種類（IMAGE_EXT）を外れたら 400。
export function decodeImages(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw new InboxError(400, 'images は配列で送ってください');
  if (list.length > MAX_IMAGES) throw new InboxError(400, `画像は ${MAX_IMAGES} 枚までです（${list.length} 枚）`);
  return list.map((x, i) => {
    const raw = String(x?.data ?? '').replace(/^data:[^,]*;base64,/, '');
    if (!raw || !/^[A-Za-z0-9+/=\s]+$/.test(raw)) throw new InboxError(400, `${i + 1} 枚目の画像が base64 ではありません`);
    const buf = Buffer.from(raw, 'base64');
    if (buf.length > MAX_IMAGE_BYTES) throw new InboxError(400, `${i + 1} 枚目の画像が大きすぎます（${(buf.length / 1048576).toFixed(1)}MB。1枚 ${MAX_IMAGE_BYTES >> 20}MB まで）`);
    const type = sniffImage(buf);
    if (!type) throw new InboxError(400, `${i + 1} 枚目は使える画像ではありません（png・jpg・gif・webp だけ）`);
    const name = String(x?.name ?? '').replace(/[\u0000-\u001f/\\]/g, '').slice(0, 120) || null;
    return { buf, type, name };
  });
}

// 指示の題（1行目を縮めたもの。一覧と見張りの出来事に出す）。
export function messageTitle(text, max = 60) {
  const first = String(text ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  const cps = [...first];
  return cps.length > max ? `${cps.slice(0, max).join('')}…` : first;
}

// ユーザーから CoS への指示（kind: "message"）。chief は宛先の CoS。書き込まない。
// worker を付けると、その作業セッションの質問への答え（画面の自動の質問カードから送ったもの）。本文の先頭に「作業セッション <ID> の質問への答え: 」を付ける
// （CoS が cos send <ID> で渡せばよいと分かるように。cos watch の動きは変えない）。
export const workerAnswerPrefix = (worker) => `作業セッション ${worker} の質問への答え: `;
// imageCount は貼った画像の枚数。画像があれば文が空でも送れる（本文は「（画像 N 枚）」）。
// todoLine は、TODO の行から「話す」で書いた指示のときの、その行（{ file, id, title }。todoLineRef の形）。
// intent は指示の種類の印（'morning'＝朝のまとめの依頼＝画面の「おはよう」ボタン・'evening'＝今日のまとめの依頼＝画面の「おつかれ」ボタン・
// 'act'＝今朝（今日）のまとめの行への「対応する」。briefLine が要り、一言は任意）。
export const MESSAGE_INTENTS = ['morning', 'evening', 'act'];
// briefLine は、今朝のまとめの行から FB を送ったときの、その行（{ item, line, section, text, slack? }。briefLineRef の形）。本文の頭に briefLinePrefix が付く。
// of: 'evening' なら今日のまとめの行（無ければ今朝のまとめ）。
export const briefLinePrefix = (b, intent = null) => `${b.of === 'evening' ? '今日' : '今朝'}のまとめ「${b.text}」（${(b.of === 'evening' ? EVENING_SECTIONS : BRIEF_SECTIONS).find((x) => x.key === b.section)?.title ?? b.section}）${intent === 'act' ? 'に対応したい' : 'について'}: `;
// derivedFrom は、ある指示の途中から派生させた指示のときの、派生元の指示（スレッドの頭）の id。derivedBy は誰が決めたか（'user'＝画面の「派生させる」・'chief'＝cos inbox link）。
// 派生した指示はそれ自体が新しいスレッドの頭（replyTo は持たない）。
export const DERIVED_BY = ['user', 'chief'];
export function buildMessage({ chief, text, worker = null, id = null, imageCount = 0, todoLine = null, replyTo = null, inReplyTo = null, intent = null, briefLine = null, derivedFrom = null, derivedBy = null }, { nowMs = stampMs(), rand = Math.random } = {}) {
  if (derivedFrom && replyTo) throw new InboxError(400, '続きの指示（replyTo）は派生（derivedFrom）にできません（派生は新しいスレッドの頭）');
  if (derivedFrom && !DERIVED_BY.includes(derivedBy)) throw new InboxError(400, `派生を決めた人（derivedBy）が違います: ${derivedBy}`);
  if (!chief?.dir || !chief?.name) throw new InboxError(400, '宛先の CoS（chief.name・chief.dir）がありません');
  if (intent != null && !MESSAGE_INTENTS.includes(intent)) throw new InboxError(400, `指示の印（intent）が違います: ${intent}（${MESSAGE_INTENTS.join('・')}）`);
  if (worker != null && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/.test(String(worker))) throw new InboxError(400, `作業セッションの ID が不正です: ${worker}`);
  if (!String(text ?? '').trim() && imageCount > 0) text = `（画像 ${imageCount} 枚）`;
  if (worker != null && String(text ?? '').trim()) text = `${workerAnswerPrefix(worker)}${String(text).trim()}`;
  if (intent === 'act' && !briefLine) throw new InboxError(400, '「対応する」（intent: act）は今朝（今日）のまとめの行（briefLine）から送ります');
  if (briefLine && (String(text ?? '').trim() || intent === 'act')) text = `${briefLinePrefix(briefLine, intent)}${String(text ?? '').trim()}`;
  const body = String(text ?? '').trim();
  if (!body) throw new InboxError(400, '指示が空です');
  if ([...body].length > MAX_MESSAGE_CHARS) throw new InboxError(400, `指示が長すぎます（${MAX_MESSAGE_CHARS} 字まで。長いやり取りは herdr のペインで）`);
  return {
    v: INBOX_V,
    id: id ?? makeId(nowMs, chief.name, rand),
    kind: 'message',
    chief: { name: String(chief.name), dir: String(chief.dir), session: null },
    worker: worker != null ? String(worker) : null,
    title: messageTitle(body),
    body,
    options: null,
    recommend: null,
    freeText: null,
    links: [],
    createdAt: new Date(nowMs).toISOString(),
    status: 'open',
    answer: null,
    supersedes: null,
    ...(todoLine ? { todoLine: { file: String(todoLine.file), id: String(todoLine.id), title: String(todoLine.title ?? '') } } : {}),
    // スレッドへの返事（続きの指示）: replyTo は元の指示（スレッドの頭）の id、inReplyTo は返事した相手の項目の id（頭と同じなら持たない）。
    // スレッドに属さない項目への返事（カードからの質問・読むだけへの返事）は replyTo を持たず inReplyTo だけを持つ（この指示が新しいスレッドの頭になる）
    ...(replyTo ? { replyTo: String(replyTo) } : {}),
    ...(inReplyTo && inReplyTo !== replyTo ? { inReplyTo: String(inReplyTo) } : {}),
    ...(derivedFrom ? { derivedFrom: String(derivedFrom), derivedBy } : {}),
    ...(intent ? { intent } : {}),
    ...(briefLine ? { briefLine: { item: String(briefLine.item), line: String(briefLine.line), section: String(briefLine.section), text: String(briefLine.text), ...(briefLine.of === 'evening' ? { of: 'evening' } : {}), ...(briefLine.slack ? { slack: String(briefLine.slack) } : {}), ...(briefLine.channel ? { channel: String(briefLine.channel) } : {}), ...(briefLine.link ? { link: String(briefLine.link) } : {}) } } : {}),
  };
}

// 画面の「今朝のまとめの行への FB」: { item: まとめの id, line: 行の id } を、受け箱のまとめの行（{ item, line, section, text, slack? }）にする。
// まとめでない・行が無い・形が違うは 400、まとめが無いは 404。宛先は、そのまとめを出した CoS だけ（chiefDir を渡すと確かめる）。
export function briefLineRef(dir, ref, chiefDir = null) {
  if (!ref || typeof ref !== 'object' || Array.isArray(ref) || !ref.item || !ref.line) throw new InboxError(400, `briefLine は { item: まとめの id, line: 行の id } です: ${JSON.stringify(ref)}`);
  const b = getItem(dir, String(ref.item));
  const data = summaryOf(b);
  if (!data) throw new InboxError(400, `${b.id} は今朝（今日）のまとめではありません`);
  if (chiefDir && !sameDir(b.chief?.dir, chiefDir)) throw new InboxError(400, `${b.id} は別の CoS（${b.chief?.name}）のまとめです（FB はまとめを出した CoS に送る）`);
  const sec = data.sections.find((x) => x.lines.some((l) => l.id === String(ref.line)));
  if (!sec) throw new InboxError(400, `${b.id} に行 ${ref.line} はありません`);
  const l = sec.lines.find((x) => x.id === String(ref.line));
  return { item: b.id, line: l.id, section: sec.key, text: l.text, ...(b.kind === 'evening' ? { of: 'evening' } : {}), ...(l.slack ? { slack: l.slack } : {}), ...(l.channel ? { channel: l.channel } : {}), ...(l.link ? { link: l.link } : {}) };
}

// CoS が指示を読んだ印（message）。もう読んでいれば何も変えない。
export function applyAck(item, nowIso = new Date().toISOString()) {
  if (item.kind !== 'message') throw new InboxError(400, `${item.id} は${KIND_LABEL[item.kind] ?? item.kind}の項目です（ack できるのはユーザーからの指示）`);
  if (item.status === 'read') return item;
  if (item.status !== 'open') throw new InboxError(409, `${item.id} はもう「${STATUS_LABEL[item.status] ?? item.status}」です`);
  return { ...item, status: 'read', readAt: nowIso };
}

// 返事を付ける（ask・review・todo）。choice は ask なら選択肢の key（自由記述だけなら null）、review なら approve / reject、todo なら done / cannot。
// imageCount は答えに添えた画像の枚数（ファイルは answerItem が書く）。自由記述の要返事は、文が無くても画像があれば返せる。差し戻し・できないには、画像があっても文が要る。
export function applyAnswer(item, { choice = null, text = null, via = 'cli', imageCount = 0 } = {}, nowIso = new Date(stampMs()).toISOString()) {
  if (item.kind === 'message') throw new InboxError(400, `${item.id} はユーザーからの指示です（CoS は cos inbox ack で既読にし、返事は cos ask / tell --reply-to で出す）`);
  if (item.kind === 'tell') throw new InboxError(400, `${item.id} は読むだけの項目です（返事はできません。既読にします）`);
  if (item.status !== 'open') throw new InboxError(409, `${item.id} はもう「${STATUS_LABEL[item.status] ?? item.status}」です`);
  const t = String(text ?? '').trim() || null;
  let c = choice === '' || choice === '-' || choice === undefined ? null : choice;
  if (item.kind === 'review') {
    c = REVIEW_CHOICES[String(c ?? '').toLowerCase()] ?? null;
    if (!c) throw new InboxError(400, '確認依頼への返事は approve（承認）か reject（差し戻し）です');
    if (c === 'reject' && !t) throw new InboxError(400, '差し戻しにはコメントが要ります');
  } else if (item.kind === 'todo') {
    c = Object.hasOwn(TODO_CHOICES, String(c ?? '').toLowerCase()) ? TODO_CHOICES[String(c).toLowerCase()] : null;
    if (!c) throw new InboxError(400, 'やることへの返事は done（やった）か cannot（できない）です');
    if (c === 'cannot' && !t) throw new InboxError(400, '「できない」にはコメント（理由・どこで止まったか）が要ります');
  } else if (c === null) {
    if (!item.freeText) throw new InboxError(400, `${item.id} は選択肢から選びます（${item.options.map((o) => o.key).join(', ')}）`);
    if (!t && !imageCount) throw new InboxError(400, '選択肢を選ぶか、文章で返してください');
  } else if (!item.options.some((o) => o.key === c)) {
    throw new InboxError(400, `選択肢に ${c} はありません（${item.options.map((o) => o.key).join(', ') || 'なし＝文章で返す'}）`);
  }
  return { ...item, status: 'answered', answer: { choice: c, text: t, at: nowIso, via } };
}

// 既読にする（tell・今日のまとめ＝evening）。もう既読なら何も変えない。
export function applyRead(item, nowIso = new Date().toISOString()) {
  if (item.kind !== 'tell' && item.kind !== 'evening') throw new InboxError(400, `${item.id} は${KIND_LABEL[item.kind]}の項目です（既読にできるのは読むだけの項目${item.kind === 'message' ? '。指示は cos inbox ack' : ''}）`);
  if (item.status === 'read') return item;
  if (item.status !== 'open') throw new InboxError(409, `${item.id} はもう「${STATUS_LABEL[item.status] ?? item.status}」です`);
  return { ...item, status: 'read', readAt: nowIso };
}

// 取り下げる（CoS が出した項目を引っ込める・supersedes で置き換えられた）。
export function applyWithdraw(item, nowIso = new Date().toISOString(), { supersededBy = null } = {}) {
  if (item.status !== 'open') throw new InboxError(409, `${item.id} はもう「${STATUS_LABEL[item.status] ?? item.status}」です`);
  const out = { ...item, status: 'withdrawn', withdrawnAt: nowIso };
  if (supersededBy) out.supersededBy = supersededBy;
  return out;
}

export function sameDir(a, b) {
  if (!a || !b) return false;
  const real = (p) => {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p);
    }
  };
  return real(a) === real(b);
}

// この CoS（chiefDir）の項目のうち、答えが付いていて、まだ見張りが CoS に渡していないもの。
// 他の CoS の項目は入れない（他の CoS の答えで起こさない）。
export function answeredFor(items, chiefDir) {
  return items
    .filter((x) => x.status === 'answered' && !x.deliveredAt && sameDir(x.chief?.dir, chiefDir))
    .sort((a, b) => String(a.answer?.at).localeCompare(String(b.answer?.at)));
}

// この CoS（chiefDir）宛ての指示のうち、まだ読まれておらず、見張りが CoS に渡していないもの。
// 他の CoS 宛ての指示は入れない（宛先でない CoS は起こさない）。
export function messagesFor(items, chiefDir) {
  return items
    .filter((x) => x.kind === 'message' && x.status === 'open' && !x.deliveredAt && sameDir(x.chief?.dir, chiefDir))
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

// この CoS 宛ての、まだ ack していない指示（渡したかどうかは問わない）。
export function unackedFor(items, chiefDir) {
  return items.filter((x) => x.kind === 'message' && x.status === 'open' && sameDir(x.chief?.dir, chiefDir));
}

// 見張りの出来事（指示が届いた）。
// 画像を貼った指示なら images に絶対パスを並べる（CoS は Read ツールで読む）。
// 続きの指示（replyTo 付き）には、元の指示（replyTo・replyToTitle・replyToText）を添える。返事した相手の項目（inReplyTo・inReplyToTitle・inReplyToKind・inReplyToStatus）は、
// スレッドに属さない項目への返事（replyTo なし）でも添える
// （CoS が前の文脈を探さなくて済むように）。相手の項目を引くため、受け箱の全項目 items を渡す。
export function messageEvent(item, items = null) {
  const ev = { event: 'message', id: item.id, title: item.title, text: item.body, at: item.createdAt };
  if (item.images?.length) ev.images = item.images.map((x) => x.path);
  if (item.todoLine) ev.todoLine = item.todoLine;
  if (item.intent) ev.intent = item.intent;
  if (item.briefLine) ev.briefLine = item.briefLine;
  if (item.replyTo) {
    ev.replyTo = item.replyTo;
    const byId = (id) => (items || []).find((x) => x.id === id);
    const root = byId(item.replyTo);
    if (root) { ev.replyToTitle = root.title; ev.replyToText = root.body; }
  }
  if (item.inReplyTo) {
    ev.inReplyTo = item.inReplyTo;
    const t = (items || []).find((x) => x.id === item.inReplyTo);
    if (t) { ev.inReplyToTitle = t.title; ev.inReplyToKind = t.kind; ev.inReplyToStatus = t.status; }
  }
  // 派生した指示（derivedFrom 付き）には、派生元の指示の題と本文を添える（元の件とは別のスレッドとして進めるため）
  if (item.derivedFrom) {
    ev.derivedFrom = item.derivedFrom;
    ev.derivedBy = item.derivedBy ?? null;
    const src = (items || []).find((x) => x.id === item.derivedFrom);
    if (src) { ev.derivedFromTitle = src.title; ev.derivedFromText = src.body; }
  }
  return ev;
}

// 返事の choice の、人が読む名前（承認・差し戻し／やった・できない／選択肢のラベル）。無ければ null。
export function answerLabel(item) {
  const c = item.answer?.choice ?? null;
  if (c === null) return null;
  if (item.kind === 'review') return REVIEW_LABEL[c] ?? c;
  if (item.kind === 'todo') return TODO_LABEL[c] ?? c;
  return item.options?.find((o) => o.key === c)?.label ?? null;
}

// 項目が古くなっているか（未対応の要返事・やることが STALE_ASK_DAYS 日以上残っている＝赤く出す）。
export function isStaleItem(item, nowMs = Date.now(), days = STALE_ASK_DAYS) {
  return (item.kind === 'ask' || item.kind === 'todo') && item.status === 'open' && nowMs - Date.parse(item.createdAt) >= days * 86400000;
}

// cos tell の題と本文に、ユーザーに作業や返事を求める言い回しがあるか。見つけたものを [{ phrase, line, soft? }] で返す（無ければ空）。
// soft が付いたもの（番号付きの行動の並び）は誤検知が多いので、cos tell は止めずに注意だけ出す。
// 引用（> で始まる行・「」『』の中）とコード（``` の囲みと ` の中）は見ない。
export function tellMisuse(title, body) {
  const hits = [];
  const numbered = [];
  let fence = false;
  for (const raw of `${title ?? ''}\n${body ?? ''}`.split('\n')) {
    if (/^\s*(?:```|~~~)/.test(raw)) {
      fence = !fence;
      continue;
    }
    if (fence || /^\s*>/.test(raw)) continue;
    const line = raw.replace(/`[^`]*`/g, ' ').replace(/「[^」]*」|『[^』]*』/g, ' ');
    if (TELL_NUMBERED_ACTION.test(line.replace(/[。.\s]+$/, '').replace(/(?:（[^（）]*）|\([^()]*\))$/, '').trimEnd())) numbered.push(raw.trim());
    for (const [re, phrase] of TELL_REQUEST_PHRASES) {
      if (re.test(line)) {
        hits.push({ phrase, line: raw.trim() });
        break;
      }
    }
  }
  if (numbered.length >= 2) hits.push({ phrase: '番号付きの行動の並び', line: numbered.join(' ／ '), soft: true });
  return hits;
}

// 見張りの出来事（cos watch が出す1行）。
export function answeredEvent(item) {
  const c = item.answer?.choice ?? null;
  const label = answerLabel(item);
  const ev = { event: 'answered', id: item.id, kind: item.kind, worker: item.worker ?? undefined, title: item.title, choice: c, label: label ?? undefined, text: item.answer?.text ?? undefined, at: item.answer?.at };
  // 答えに添えた画像は、指示（messageEvent）と同じく絶対パスを並べる（CoS は Read ツールで読む）
  if (item.answer?.images?.length) ev.images = item.answer.images.map((x) => x.path);
  return ev;
}

// ───── スレッド（1つの指示から続く項目のつながり） ─────

// この CoS 宛ての指示のうち、続きがまだ出そうなもの（新しい順）:
// CoS が読んでいて（ack 済み）、届いてから hours 時間以内で、返事がまだ無いか「受け取りました・始めました」の tell だけのもの。
// 要返事・確認依頼・やることが --reply-to 付きで出ていれば、その指示は結果まで届いているとみなして入れない。取り下げた返事は数えない。
export function pendingThreads(items, chiefDir, nowMs = Date.now(), hours = THREAD_HINT_HOURS) {
  return items
    .filter((m) => m.kind === 'message' && !m.replyTo && m.status === 'read' && nowMs - Date.parse(m.createdAt) < hours * 3600000 && sameDir(m.chief?.dir, chiefDir))
    .filter((m) => items.every((x) => x.replyTo !== m.id || x.status === 'withdrawn' || x.kind === 'tell'))
    // CoS のペインで打った文の指示（source: cli）は、まだ何もつながっていなければ入れない（相づちも置くので、画面の指示の注意を押し出さない。id はフックがそのターンに渡している）
    .filter((m) => m.source !== 'cli' || items.some((x) => x.replyTo === m.id && x.status !== 'withdrawn'))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

// --reply-to を付け忘れていそうなときの注意の文（無ければ null）。what は「この項目」「この作業セッション」など。
export function threadHint(items, chiefDir, what, nowMs = Date.now()) {
  const ms = pendingThreads(items, chiefDir, nowMs);
  if (ms.length === 0) return null;
  const list = ms.slice(0, 3).map((m) => `  ・${m.id}「${m.title}」`).join('\n');
  return `注意: ${what}が次の指示の続きなら、--reply-to <指示の id> を付けてください（付けないと、画面で元の指示とつながらず、別々の項目に見えます）:\n${list}${ms.length > 3 ? `\n  ほか ${ms.length - 3} 件` : ''}`;
}

// 画面のスレッドの関数（inbox-ui/thread.js）を読む。画面と同じ判定を CLI でも使うため。
let threadLib = null;
export function threadFns() {
  if (!threadLib) threadLib = new Function(`${readFileSync(fileURLToPath(new URL('../inbox-ui/thread.js', import.meta.url)), 'utf8')}\nreturn { buildThreads, threadLog, answerText, threadState, deriveForest, forestSince };`)();
  return threadLib;
}

// この CoS 宛ての指示のうち、ユーザーが答えてから minMin 分以上たっても CoS の次の項目（続き・締めの報告）が出ていないもの（古い順）。
// 答えから maxHours 時間を過ぎたものは入れない（締めの印ができる前の古いスレッドで鳴り続けないように）。cos status が出す。
export function threadsWaitingCos(items, chiefDir, nowMs = Date.now(), { minMin = 30, maxHours = 72 } = {}) {
  const { threadLog, threadState } = threadFns();
  const out = [];
  for (const m of items) {
    if (m.kind !== 'message' || m.replyTo || m.status === 'withdrawn' || !sameDir(m.chief?.dir, chiefDir)) continue;
    const s = threadState(m, threadLog(items, m.id), nowMs);
    if (s.turn !== 'cos' || (s.why !== 'answer' && s.why !== 'followup')) continue;
    const age = nowMs - Date.parse(s.at);
    if (age >= minMin * 60000 && age < maxHours * 3600000) out.push({ id: m.id, title: m.title, at: s.at, item: s.item });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

// ───── 締め忘れ（終わった件に cos tell --closes を出し忘れる）を機械で拾う ─────
// 「締まっていない」＝スレッドの番が 'cos'（threadState）。古い読むだけ（quiet）も 'cos' に数えるため nowMs は渡さない。
// 'done'（締めの報告・今朝のまとめ）は締まっている。'you'（未対応の要返事・確認依頼・やることがある）は続きが出ているので数えない。
// rootId は指示の id（続きの指示の id ならスレッドの頭に寄せる）。締まっていなければ { id, title, why, at }、でなければ null。
export function unclosedThread(items, rootId) {
  const { threadLog, threadState } = threadFns();
  let root = items.find((x) => x.id === rootId);
  if (root?.kind === 'message' && root.replyTo) root = items.find((x) => x.id === root.replyTo);
  if (!root || root.kind !== 'message' || root.replyTo || root.status === 'withdrawn') return null;
  const s = threadState(root, threadLog(items, root.id));
  // CoS のペインで打った文（why 'cli'）も、ここに来る＝作業セッションなどでつながった依頼なので締まっていないと数える
  return s.turn === 'cos' || s.why === 'cli' ? { id: root.id, title: root.title, why: s.why, at: s.at } : null;
}

// 作業セッション w を片付けた（cos close・cos land・見張りの auto-closed）ときに知らせる、締まっていない元の指示。
// w に元の指示（replyTo）があり、そのスレッドが締まっておらず、同じ指示のほかの作業セッションが閉じていなければ、
// unclosedThread の結果を返す（でなければ null）。workers は台帳の作業セッション（配列）。
export function unclosedAfterClose(items, workers, w) {
  if (!w?.replyTo) return null;
  const t = unclosedThread(items, w.replyTo);
  if (!t) return null;
  const others = workers.some((x) => x && x.id !== w.id && x.state !== 'closed' && (x.replyTo === t.id || x.replyTo === w.replyTo));
  return others ? null : t;
}

// 片付けの出力の最後に出す1行（Stop フックはこの形の行を会話ログから拾う＝UNCLOSED_NOTICE_RE と組で変える）。
export function unclosedNoticeLine(t) {
  return `注意: 指示 ${t.id}「${t.title}」がまだ締まっていない。終わったなら cos tell --reply-to ${t.id} --closes、続くなら続きを出す（cos ask・review・todo・tell --reply-to ${t.id}、cos spawn --reply-to ${t.id}）`;
}
export const UNCLOSED_NOTICE_RE = /指示 ([0-9A-Za-z_-]+)「[^」\n]*」がまだ締まっていない/g;

// cos watch の unclosed: この CoS 宛てのスレッドのうち「CoS の番」のまま、そのスレッドに動いている作業セッションも
// 未対応の要返事・確認依頼・やることも無い状態が hours 時間以上続いているもの（古い順）。
// 報告書が「完了」でターンが終わったまま片付けていない作業セッション（doneAt が付いたもの。cos.mjs の withDoneAt）は
// 「動いている」に数えない＝取り込み・片付け待ちも CoS の番。
// 続いている時間の起点 since は、スレッドの最後の出来事（threadState の at）と、そのスレッドの作業セッションを最後に片付けた時刻・
// 完了になった時刻（doneAt）の遅い方。
// since から maxHours 時間を過ぎたものは入れない（入れた直後に古いスレッドがまとめて鳴らないように）。
// notified（id → 出した時の since）と since が同じなら出し済み＝1スレッドにつき1回。新しい項目・答え・片付けで since が変われば数え直す。
// hours が 0 以下なら見ない。workers は台帳の作業セッション（配列）。
export function unclosedThreads(items, chiefDir, { nowMs = Date.now(), hours = 2, maxHours = 72, workers = [], notified = {} } = {}) {
  if (!(Number(hours) > 0)) return [];
  const { threadLog, threadState } = threadFns();
  const out = [];
  for (const m of items) {
    if (m.kind !== 'message' || m.replyTo || m.status === 'withdrawn' || !sameDir(m.chief?.dir, chiefDir)) continue;
    const mine = workers.filter((w) => w && w.replyTo === m.id);
    if (mine.some((w) => w.state !== 'closed' && !w.doneAt)) continue;
    const s = threadState(m, threadLog(items, m.id));
    // CoS のペインで打った文（why 'cli'）は、作業セッションがつながっていれば依頼として数える（何もつながっていなければ相づちかもしれないので鳴らさない）
    if ((s.turn !== 'cos' && !(s.why === 'cli' && mine.length)) || !s.at) continue;
    const since = [s.at, ...mine.map((w) => (w.state === 'closed' ? w.closedAt : w.doneAt)).filter(Boolean)].map(String).sort().at(-1);
    const age = nowMs - Date.parse(since);
    if (!(age >= hours * 3600000 && age < maxHours * 3600000)) continue;
    if (notified[m.id] === since) continue;
    out.push({ event: 'unclosed', id: m.id, title: m.title, why: s.why, since, hours: Math.floor(age / 3600000) });
  }
  return out.sort((a, b) => a.since.localeCompare(b.since));
}

// 同じ CoS が、同じ種類・同じ題・同じ作業セッションで出した未対応の項目（いちばん新しいもの。無ければ null）。
// cos ask などが、--supersedes の付け忘れで同じ問いが2つ並ぶのを防ぐために使う。
export function duplicateOpen(items, { chiefDir, kind, title, worker = null }) {
  const t = String(title ?? '').trim();
  return items
    .filter((x) => x.status === 'open' && x.kind === kind && x.title === t && (x.worker ?? null) === (worker ?? null) && sameDir(x.chief?.dir, chiefDir))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] ?? null;
}

// --reply-to に書ける指示か確かめて返す（この CoS 宛ての message だけ）。
// 続きの指示（replyTo 付きの message）の id を渡したときは、その元の指示（スレッドの頭）を返す。
export function replyTarget(dir, id, chiefDir) {
  let msg = getItem(dir, id);
  if (msg.kind === 'message' && msg.replyTo) msg = getItem(dir, msg.replyTo);
  if (msg.kind !== 'message') throw new InboxError(400, `${msg.id} はユーザーからの指示ではありません（--reply-to は指示の id）`);
  if (!sameDir(msg.chief?.dir, chiefDir)) throw new InboxError(400, `${msg.id} は別の CoS（${msg.chief?.name}）宛ての指示です`);
  return msg;
}

// 並び: 要返事 → 確認依頼 → やること → 読むだけ。各群の中は古い順（待たせている順）。
export function sortInbox(items) {
  return [...items].sort((a, b) => (SORT_ORDER[a.kind] ?? 9) - (SORT_ORDER[b.kind] ?? 9) || String(a.createdAt).localeCompare(String(b.createdAt)));
}

export function openCounts(items) {
  const c = { ask: 0, review: 0, todo: 0, tell: 0 };
  for (const x of items) if (x.status === 'open' && Object.hasOwn(c, x.kind)) c[x.kind]++;
  return c;
}

// 返事待ち（open な ask・review・todo）が上限を超えているか（cos spawn の警告）。
export function overLimit(items, max) {
  const c = openCounts(items);
  const n = WAITING_KINDS.reduce((a, k) => a + c[k], 0);
  return { n, over: Number(max) > 0 && n > Number(max) };
}

// 完了のまま取り込まれていない作業セッションのうち、確認依頼をまだ出していないもの。
// stale は [{ id, ms }]、workers は台帳の作業セッション（id → { createdAt }）。同じ作業セッション（立て直しは別）に一度だけ出す。
export function staleReviewTargets(stale, items, chiefDir, workers) {
  return stale.filter((s) => {
    const since = Date.parse(workers[s.id]?.createdAt ?? '') || 0;
    return !items.some((x) => x.tag === `stale-done:${s.id}` && sameDir(x.chief?.dir, chiefDir) && Date.parse(x.createdAt) >= since);
  });
}

// 項目の形を読み分ける。形を変えたら v を上げ、ここで古い形を新しい形に直す。
// kind "message"・"todo" と replyTo・repo・derivedFrom は足しただけ（前からある項目の読み方は変わらない）ので v は 1 のまま。
// v を上げるのは、前からある項目の読み方が変わるときだけ（上げると、古い版は新しい項目を全部読み飛ばす）。
export function upgradeItem(j) {
  if (!j || typeof j !== 'object') throw new InboxError(400, '項目が JSON のオブジェクトではありません');
  switch (j.v) {
    case 1:
      return j;
    default:
      throw new InboxError(400, `この版では読めない形です（v: ${JSON.stringify(j.v)}）`);
  }
}

// 新しい要返事・確認依頼・やることを知らせるコマンド（herdr の通知と macOS の通知）。
// macOS の通知は、osascript だと送り主が「スクリプトエディタ」になり、押すとスクリプトエディタが開く。そこで:
//   web: 受け箱の画面が開いていて通知を出せる（webNotifyActive）なら、macOS の通知は画面（Web Notifications）に任せて出さない。
//   tn:  terminal-notifier があれば（{ bin, url }）、osascript の代わりにそれで出す（押すと url＝受け箱の画面のその項目が開く）。
export function notifyCommands(item, platform, { web = false, tn = null } = {}) {
  const title = `${KIND_LABEL[item.kind]}（${item.chief.name}）`;
  const cmds = [['herdr', ['notification', 'show', title, '--body', item.title, '--sound', 'request']]];
  if (platform === 'darwin' && !web) cmds.push(macNotifyCommand(`CoS 受け箱: ${title}`, item.title, { tn, group: item.id }));
  return cmds;
}

// macOS の通知1つを出すコマンド。tn（{ bin, url }）があれば terminal-notifier、無ければ osascript。sound は osascript の音の名前（無ければ鳴らさない）。
export function macNotifyCommand(title, body, { tn = null, sound = null, group = null } = {}) {
  if (tn?.bin) {
    return [tn.bin, ['-title', String(title), '-message', String(body || ' '), ...(tn.url ? ['-open', tn.url] : []), ...(group ? ['-group', `cos-${group}`] : []), ...(sound ? ['-sound', sound] : [])]];
  }
  const q = (s) => `"${String(s).replace(/[\\"]/g, '\\$&')}"`;
  return ['osascript', ['-e', `display notification ${q(body)} with title ${q(title)}${sound ? ` sound name ${q(sound)}` : ''}`]];
}

// PATH の上の実行ファイル（terminal-notifier を探す）。無ければ null。
export function binOnPath(name, pathEnv = process.env.PATH, exists = existsSync) {
  for (const d of String(pathEnv ?? '').split(':')) {
    if (d && isAbsolute(d) && exists(join(d, name))) return join(d, name);
  }
  return null;
}

// ───────── 画面の通知（Web Notifications） ─────────
// 画面（inbox-ui/notify.js）は、ユーザーが通知を許可して入にしていると、/api/events に ?notify=1 を付けてつなぐ。
// サーバーはその数を <受け箱>/.web/notify-<pid>-<port>.json に書き（つなぐ・切れるたびと、20 秒ごとの脈）、
// CLI（cos ask など・cos alert）はそれを読んで、画面が通知を出せるあいだは osascript の通知を出さない。
// サーバーが落ちた（pid が無い）・脈が古い・読めないときは「出せない」とみなす＝今までどおり osascript で出す。
// 置き場所を下のディレクトリ（.web）にするのは、脈で受け箱のディレクトリの更新時刻を変えない（watchInbox が画面に change を送らない）ため。
export const WEB_NOTIFY_STALE_SEC = 90;
const webDir = (dir) => join(dir, '.web');
const webNotifyFile = (dir, pid, port) => join(webDir(dir), `notify-${pid}-${port}.json`);

export function writeWebNotify(dir, { pid = process.pid, port, clients, nowMs = Date.now() }) {
  try {
    const f = webNotifyFile(dir, pid, port);
    mkdirSync(webDir(dir), { recursive: true });
    writeFileSync(`${f}.tmp`, `${JSON.stringify({ pid, port, clients, beatAt: new Date(nowMs).toISOString() })}\n`);
    renameSync(`${f}.tmp`, f);
  } catch {
    // 書けなければ CLI は osascript に倒れる
  }
}

export function clearWebNotify(dir, { pid = process.pid, port }) {
  rmSync(webNotifyFile(dir, pid, port), { force: true });
}

// 通知を出せる画面の数（動いているサーバーぶんの合計）。
export function webNotifyClients(dir, { nowMs = Date.now(), alive = pidAlive } = {}) {
  let n = 0;
  let names = [];
  try {
    names = readdirSync(webDir(dir));
  } catch {
    return 0;
  }
  for (const name of names) {
    if (!/^notify-\d+-\d+\.json$/.test(name)) continue;
    try {
      const j = JSON.parse(readFileSync(join(webDir(dir), name), 'utf8'));
      if (!alive(j.pid) || !(nowMs - Date.parse(j.beatAt) < WEB_NOTIFY_STALE_SEC * 1000)) continue;
      n += Math.max(0, Number(j.clients) || 0);
    } catch {
      // 読めないものは数えない
    }
  }
  return n;
}
export const webNotifyActive = (dir, opts) => webNotifyClients(dir, opts) > 0;

// 急ぎの知らせ（cos alert・cos watch の音と通知）を画面に渡す。<受け箱>/.web/alerts/<時刻>-<乱数>.json に1件1ファイルで置き、
// サーバーが拾って SSE の alert で画面に送る（送ったら消す）。{ title, body, level, kind?, worker?, chiefDir? }。置けたら true。
// kind は cos watch の知らせの種類（question なら画面は作業セッションの質問のカードと同じ通知として扱う）。
export const WEB_ALERT_TTL_SEC = 120;
export function postWebAlert(dir, alert, { nowMs = Date.now(), rand = Math.random } = {}) {
  try {
    const d = join(webDir(dir), 'alerts');
    mkdirSync(d, { recursive: true });
    const id = `${nowMs}-${Math.floor(rand() * 1e9).toString(36)}`;
    const f = join(d, `${id}.json`);
    writeFileSync(`${f}.tmp`, `${JSON.stringify({ id, at: new Date(nowMs).toISOString(), title: String(alert.title), body: String(alert.body ?? ''), level: alert.level === 'info' ? 'info' : 'urgent', kind: alert.kind ?? null, worker: alert.worker ?? null, chiefDir: alert.chiefDir ?? null })}\n`);
    renameSync(`${f}.tmp`, f);
    return true;
  } catch {
    return false;
  }
}

// 置かれた急ぎの知らせを取り出して消す。古すぎるもの（WEB_ALERT_TTL_SEC より前）は送らずに消す。
export function takeWebAlerts(dir, { nowMs = Date.now() } = {}) {
  const d = join(webDir(dir), 'alerts');
  let names = [];
  try {
    names = readdirSync(d);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names.filter((x) => x.endsWith('.json')).sort()) {
    const f = join(d, name);
    try {
      const j = JSON.parse(readFileSync(f, 'utf8'));
      if (nowMs - Date.parse(j.at) < WEB_ALERT_TTL_SEC * 1000) out.push(j);
    } catch {
      // 読めないものは捨てる
    }
    rmSync(f, { force: true });
  }
  return out;
}

// ───────── 置き場所の読み書き ─────────

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withInboxLock(dir, fn) {
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, '.lock');
  const t0 = Date.now();
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 30_000) {
          rmSync(lock, { recursive: true, force: true }); // 落ちたプロセスの残骸
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() - t0 > 10_000) throw new Error(`受け箱のロックが取れません: ${lock}`);
      sleep(25);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

function itemFile(dir, id) {
  if (!ID_RE.test(String(id))) throw new InboxError(404, `受け箱に ${id} はありません`);
  return join(dir, `${id}.json`);
}

function writeItem(dir, item) {
  mkdirSync(dir, { recursive: true });
  const file = itemFile(dir, item.id);
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(item, null, 2)}\n`);
  renameSync(tmp, file);
}

export function getItem(dir, id) {
  const file = itemFile(dir, id);
  if (!existsSync(file)) throw new InboxError(404, `受け箱に ${id} はありません`);
  return upgradeItem(JSON.parse(readFileSync(file, 'utf8')));
}

// 全部の項目。読めないファイルは飛ばして skipped に理由を残す（1件壊れても受け箱を止めない）。
export function listItems(dir) {
  const items = [];
  const skipped = [];
  let names = [];
  try {
    names = readdirSync(dir);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  for (const name of names) {
    if (name.startsWith('.') || !name.endsWith('.json')) continue;
    try {
      items.push(upgradeItem(JSON.parse(readFileSync(join(dir, name), 'utf8'))));
    } catch (e) {
      skipped.push({ file: name, reason: e.message });
    }
  }
  return { items, skipped };
}

// 項目を作る。supersedes があれば、前の項目（同じ CoS の未対応のもの）を取り下げにして置き換える。
export function createItem(dir, input, opts = {}) {
  return withInboxLock(dir, () => {
    let item = buildItem(input, opts);
    for (let i = 0; existsSync(join(dir, `${item.id}.json`)); i++) {
      if (input.id || i > 20) throw new InboxError(409, `受け箱に ${item.id} がもうあります`);
      item = buildItem(input, { ...opts, rand: Math.random });
    }
    // 返事の元の指示（--reply-to）: この CoS 宛ての指示だけ。まだ既読でなければ、返事を出した時点で既読にする。
    const msg = item.replyTo ? replyTarget(dir, item.replyTo, item.chief.dir) : null;
    // 続きの指示の id が渡されたら、元の指示（スレッドの頭）に寄せる。渡された続きの指示も、返事が出た時点で既読にする。
    if (msg && item.replyTo !== msg.id) {
      const given = getItem(dir, item.replyTo);
      if (given.status === 'open') writeItem(dir, applyAck(given, item.createdAt));
      item.replyTo = msg.id;
    }
    if (item.supersedes) {
      const old = getItem(dir, item.supersedes);
      if (!sameDir(old.chief?.dir, item.chief.dir)) throw new InboxError(400, `${old.id} は別の CoS（${old.chief?.name}）の項目なので置き換えられません`);
      writeItem(dir, applyWithdraw(old, item.createdAt, { supersededBy: item.id }));
    }
    if (msg?.status === 'open') writeItem(dir, applyAck(msg, item.createdAt));
    // 今朝のまとめの持ち越し（行の from）: 元のまとめの行に carriedTo を付ける（cos brief carry に二度は出さない）
    if (item.kind === 'brief') {
      const marks = new Map();
      const fromList = [...briefLines(item).filter((x) => x.from).map((x) => x.from), ...(Array.isArray(input.brief?.carryDropped) ? input.brief.carryDropped.map((x) => x.from).filter(Boolean) : [])];
      for (const from of fromList) {
        const l = { from };
        const [bid, lid] = l.from.split('/');
        const src = marks.get(bid) ?? getItem(dir, bid);
        if (src.kind !== 'brief' || !sameDir(src.chief?.dir, item.chief.dir)) throw new InboxError(400, `${l.from} はこの CoS の今朝のまとめの行ではありません`);
        if (!briefLines(src).some((x) => x.id === lid)) throw new InboxError(400, `${bid} に行 ${lid} はありません（from: ${l.from}）`);
        marks.set(bid, patchBriefLine(src, lid, (x) => ({ ...x, carriedTo: item.id })));
      }
      for (const src of marks.values()) writeItem(dir, src);
    }
    // 同じ指示への前の「読むだけ」（受け取りました・始めました）は、続きが出た時点で既読にする（画面ではスレッドの中に小さく残る）。
    if (msg) {
      for (const x of listItems(dir).items) {
        if (x.replyTo === msg.id && x.kind === 'tell' && x.status === 'open' && x.id !== item.supersedes) writeItem(dir, { ...applyRead(x, item.createdAt), readVia: 'thread' });
      }
    }
    writeItem(dir, item);
    return item;
  });
}

// 指示を作る（画面の API から）。chief は宛先の CoS（listChiefs の1件）。
// images は画面から届いた画像（decodeImages の入力の形）。<受け箱>/files/<id>/ に書き、項目の images に { path, type, size, name } を持たせる。
// replyTo は、スレッドの中の項目の id（元の指示でも、その返事の項目でも）。元の指示（頭）に寄せて replyTo、相手の項目を inReplyTo に持つ。
// 元の指示は、同じ CoS 宛てのものだけ。
// スレッドに属さない CoS の項目（要返事・確認依頼・やること・読むだけ。取り下げたものは除く）の id なら、replyTo は持たず inReplyTo だけを持つ
// （答えずに送る質問・読むだけへの返事。この指示が新しいスレッドの頭になる）。相手の項目は、同じ CoS が出したものだけ。答えの扱い（status）は変えない。
const LOOSE_REPLY_KINDS = ['ask', 'review', 'todo', 'tell'];
export function createMessage(dir, { chief, text, worker = null, images = null, todoLine = null, replyTo = null, intent = null, briefLine = null, derivedFrom = null }, opts = {}) {
  const imgs = decodeImages(images);
  if (replyTo && derivedFrom) throw new InboxError(400, '返事（replyTo）と派生（derivedFrom）は一緒に使えません（派生は新しいスレッドの頭）');
  return withInboxLock(dir, () => {
    let root = null;
    let inReplyTo = null;
    // 派生（画面の「派生させる」）: 派生元はスレッドの中の指示（頭でも続きの指示でも。頭に寄せる）で、宛先と同じ CoS のものだけ
    const src = derivedFrom ? deriveSource(dir, String(derivedFrom), chief.dir) : null;
    if (replyTo) {
      const target = getItem(dir, String(replyTo));
      root = target.kind === 'message' ? (target.replyTo ? getItem(dir, target.replyTo) : target) : (target.replyTo ? getItem(dir, target.replyTo) : null);
      if (!root && LOOSE_REPLY_KINDS.includes(target.kind)) {
        if (target.status === 'withdrawn') throw new InboxError(400, `${target.id} は取り下げられた項目です`);
        if (!sameDir(target.chief?.dir, chief.dir)) throw new InboxError(400, `${target.id} は別の CoS（${target.chief?.name}）が出した項目です`);
      } else {
        if (!root || root.kind !== 'message') throw new InboxError(400, `${target.id} には返事できません（返事できるのは、元の指示につながる項目と、CoS が出した要返事・確認依頼・やること・読むだけ）`);
        if (!sameDir(root.chief?.dir, chief.dir)) throw new InboxError(400, `${root.id} は別の CoS（${root.chief?.name}）宛ての指示です`);
      }
      inReplyTo = target.id;
    }
    const bl = briefLine ? briefLineRef(dir, briefLine, chief.dir) : null;
    const mk = (o) => buildMessage({ chief, text, worker, imageCount: imgs.length, todoLine, replyTo: root?.id ?? null, inReplyTo, intent, briefLine: bl, derivedFrom: src?.id ?? null, derivedBy: src ? 'user' : null }, o);
    let item = mk(opts);
    for (let i = 0; existsSync(join(dir, `${item.id}.json`)); i++) {
      if (i > 20) throw new InboxError(409, `受け箱に ${item.id} がもうあります`);
      item = mk({ ...opts, rand: Math.random });
    }
    if (imgs.length) {
      const fdir = join(resolve(dir), 'files', item.id);
      mkdirSync(fdir, { recursive: true });
      item.images = imgs.map((x, n) => {
        const path = join(fdir, `${n + 1}.${IMAGE_EXT[x.type]}`);
        writeFileSync(path, x.buf);
        return { path, type: x.type, size: x.buf.length, name: x.name };
      });
    }
    writeItem(dir, item);
    return item;
  });
}

// CoS のペイン（Claude Code の CLI）でユーザーが打った文のうち、受け箱に指示として置かないものの理由（置くなら null）。
// フックの入力には出どころ（人が打ったか・mod が差し込んだか）が無いので、本文の頭で見分ける。
//   空の文・スラッシュコマンド（/ で始まる）・mod の差し込み（[cos-watch] で始まる）・裏のコマンドの知らせなど Claude Code が差し込む文（<task-notification> などのタグで始まる）。
// 短い相づち（「はい」「ok」）や前の件への返事も置く（どれが依頼かを本文から決めない。CoS が --reply-to でつなぐ）。
const CLI_INJECTED = /^<(command-message|command-name|command-args|local-command-|task-notification|cross-session-message|agent-message|system-reminder|bash-input|bash-stdout|bash-stderr)/;
export function cliPromptSkip(text) {
  const t = String(text ?? '').trim();
  if (!unwrapPasted(t)) return 'empty';
  if (t.startsWith('/')) return 'slash';
  if (/^\[cos-watch\]/.test(t)) return 'mod';
  if (CLI_INJECTED.test(t)) return 'injected';
  return null;
}

// Claude Code は貼り付けた文を <pasted_content id="xxxx"> … </pasted_content id="xxxx"> で包んでフックに渡すので、タグの行を外して中身だけにする。
// 同じ id の開きと閉じがそろったものだけを外す（文の中でタグの名前に触れただけのもの・中身に含まれる別の id のタグは残す）。前後の文はそのまま。
const PASTED = /\n?<pasted_content id="([^"\n]*)">\n?([\s\S]*?)\n?<\/pasted_content id="\1">\n?/g;
export function unwrapPasted(text) {
  return String(text ?? '').replace(PASTED, '\n$2\n').trim();
}

// CoS のペインで打った文を、宛先がその CoS の指示（kind: "message"・source: "cli"）として置く。CoS は同じターンで読んでいるので、
// 最初から既読（status: read）・渡し済み（deliveredAt）にする（cos watch の message で起こさない・知らせない）。
// cli は { promptId, session }（フックの入力の prompt_id・session_id）。同じ promptId の項目がもうあれば置かずにそれを返す（フックの二重起動への備え）。
// promptId が無ければ、同じセッション・同じ本文で 60 秒以内の項目を同じものとみなす。貼り付けを包むタグは外し（unwrapPasted）、長すぎる文は MAX_MESSAGE_CHARS までで切る。
// 戻り値は { item, created }。
export function createCliMessage(dir, { chief, text, promptId = null, session = null }, opts = {}) {
  let body = unwrapPasted(text);
  if ([...body].length > MAX_MESSAGE_CHARS) body = `${[...body].slice(0, MAX_MESSAGE_CHARS - 20).join('')}…（長いので途中まで）`;
  return withInboxLock(dir, () => {
    const nowMs = opts.nowMs ?? stampMs();
    const same = listItems(dir).items.find((x) => x.kind === 'message' && x.source === 'cli' && sameDir(x.chief?.dir, chief?.dir)
      && (promptId ? x.cli?.promptId === String(promptId)
        : x.body === body && (x.cli?.session ?? null) === (session ?? null) && Math.abs(Date.parse(x.createdAt) - nowMs) < 60_000));
    if (same) return { item: same, created: false };
    const mk = (o) => buildMessage({ chief, text: body }, { nowMs, ...o });
    let item = mk(opts);
    for (let i = 0; existsSync(join(dir, `${item.id}.json`)); i++) {
      if (i > 20) throw new InboxError(409, `受け箱に ${item.id} がもうあります`);
      item = mk({ ...opts, rand: Math.random });
    }
    item = {
      ...item,
      chief: { ...item.chief, session: session ? String(session) : null },
      source: 'cli',
      cli: { promptId: promptId ? String(promptId) : null, session: session ? String(session) : null },
      status: 'read',
      readAt: item.createdAt,
      deliveredAt: item.createdAt,
    };
    writeItem(dir, item);
    return { item, created: true };
  });
}

// CoS が指示を読んだ印を付ける。chiefDir を渡すと、その CoS 宛てでなければ断る。
export function ackItem(dir, id, { chiefDir = null } = {}) {
  return mutate(dir, id, (x) => {
    if (chiefDir && !sameDir(x.chief?.dir, chiefDir)) throw new InboxError(400, `${x.id} は別の CoS（${x.chief?.name}）宛てです（それでも既読にするなら --force）`);
    return applyAck(x);
  });
}

// ───── 指示の派生（derivedFrom）: 指示どうしを、派生元 → 派生した指示 の木（森）につなぐ ─────

// 派生元にできる指示を返す（スレッドの頭の message。続きの指示の id なら頭に寄せる）。宛先（chiefDir）と同じ CoS のものだけ。
export function deriveSource(dir, id, chiefDir) {
  if (splitRemoteId(id)) throw new InboxError(400, `${id} は別の Mac の指示です（派生元にできるのは、この受け箱の指示だけ）`);
  let src = getItem(dir, id);
  if (src.kind === 'message' && src.replyTo) src = getItem(dir, src.replyTo);
  if (src.kind !== 'message') throw new InboxError(400, `${src.id} は指示ではありません（派生元にできるのはユーザーの指示だけ）`);
  if (chiefDir && !sameDir(src.chief?.dir, chiefDir)) throw new InboxError(400, `${src.id} は別の CoS（${src.chief?.name}）宛ての指示です（派生元は同じ CoS の指示だけ）`);
  return src;
}
const splitRemoteId = (id) => /^@/.test(String(id ?? ''));

// child を from につないだら輪になるか（from から派生元をたどって child に着く）。items は受け箱の全項目。
export function deriveLoops(items, childId, fromId) {
  const byId = new Map(items.map((x) => [x.id, x]));
  const seen = new Set();
  for (let cur = fromId; cur; cur = byId.get(cur)?.derivedFrom) {
    if (cur === childId) return true;
    if (seen.has(cur)) return true; // 前からある輪（手で書き換えたなど）にもつながせない
    seen.add(cur);
  }
  return false;
}

// CoS が派生につなぐ（cos inbox link <id> --derived-from <元の id>）。chiefDir を渡すと、その CoS 宛ての指示だけ。
// 続きの指示（replyTo 付き）なら、元のスレッドから外して派生にする（外す前の replyTo・inReplyTo を movedFrom に残し、unlink で戻す）。
// その場合 fromId を省くと、元のスレッドの頭を派生元にする。輪になるつなぎ方は 400。
export function linkDerived(dir, id, fromId = null, { chiefDir = null, nowIso = new Date().toISOString() } = {}) {
  if (splitRemoteId(id) || splitRemoteId(fromId)) throw new InboxError(400, '別の Mac の指示はつなげません（その Mac の CoS がつなぐ）');
  return withInboxLock(dir, () => {
    const cur = getItem(dir, id);
    if (cur.kind !== 'message') throw new InboxError(400, `${cur.id} は指示ではありません（つなげるのはユーザーの指示だけ）`);
    if (chiefDir && !sameDir(cur.chief?.dir, chiefDir)) throw new InboxError(400, `${cur.id} は別の CoS（${cur.chief?.name}）宛ての指示です`);
    const from = fromId ?? cur.replyTo ?? null;
    if (!from) throw new InboxError(400, '派生元（--derived-from <指示の id>）が要ります');
    const src = deriveSource(dir, String(from), cur.chief?.dir);
    if (src.id === cur.id) throw new InboxError(400, '自分自身からは派生できません');
    if (deriveLoops(listItems(dir).items, cur.id, src.id)) throw new InboxError(400, `${src.id} は ${cur.id} から派生した指示です（輪になるのでつなげません）`);
    const next = { ...cur, derivedFrom: src.id, derivedBy: 'chief', derivedAt: nowIso };
    if (cur.replyTo) {
      next.movedFrom = { replyTo: cur.replyTo, ...(cur.inReplyTo ? { inReplyTo: cur.inReplyTo } : {}) };
      delete next.replyTo;
      delete next.inReplyTo;
    }
    writeItem(dir, next);
    return next;
  });
}

// 派生のつながりを外す（画面の「外す」・cos inbox unlink）。スレッドから外して派生にした続きの指示は、元のスレッドに戻す（元の頭がもう無ければ戻さない）。
// chiefDir を渡すと、その CoS 宛ての指示だけ。派生でない指示は 400。
export function unlinkDerived(dir, id, { chiefDir = null } = {}) {
  if (splitRemoteId(id)) throw new InboxError(400, '別の Mac の指示のつながりは、ここでは外せません');
  return mutate(dir, id, (cur) => {
    if (cur.kind !== 'message' || !cur.derivedFrom) throw new InboxError(400, `${cur.id} は派生した指示ではありません`);
    if (chiefDir && !sameDir(cur.chief?.dir, chiefDir)) throw new InboxError(400, `${cur.id} は別の CoS（${cur.chief?.name}）宛ての指示です`);
    const next = { ...cur };
    delete next.derivedFrom;
    delete next.derivedBy;
    delete next.derivedAt;
    if (cur.movedFrom) {
      delete next.movedFrom;
      if (existsSync(itemFile(dir, cur.movedFrom.replyTo))) {
        next.replyTo = cur.movedFrom.replyTo;
        if (cur.movedFrom.inReplyTo) next.inReplyTo = cur.movedFrom.inReplyTo;
      }
    }
    return next;
  });
}

function mutate(dir, id, fn) {
  return withInboxLock(dir, () => {
    const cur = getItem(dir, id);
    const next = fn(cur);
    if (next !== cur) writeItem(dir, next);
    return next;
  });
}

// ans.images は画面から届いた画像（decodeImages の入力の形）。答えが通ったら <受け箱>/files/<項目の id>/answer-<n>.<拡張子> に書き、
// answer.images に { path, type, size, name } を持たせる（指示の images と同じ形）。答えが断られたら書かない。
export function answerItem(dir, id, { images = null, ...ans } = {}) {
  const imgs = decodeImages(images);
  return mutate(dir, id, (x) => {
    const next = applyAnswer(x, { ...ans, imageCount: imgs.length });
    if (!imgs.length) return next;
    const fdir = join(resolve(dir), 'files', x.id);
    mkdirSync(fdir, { recursive: true });
    const saved = imgs.map((m, n) => {
      const path = join(fdir, `answer-${n + 1}.${IMAGE_EXT[m.type]}`);
      writeFileSync(path, m.buf);
      return { path, type: m.type, size: m.buf.length, name: m.name };
    });
    return { ...next, answer: { ...next.answer, images: saved } };
  });
}

export function readItem(dir, id) {
  return mutate(dir, id, (x) => applyRead(x));
}

// chiefDir を渡すと、その CoS の項目でなければ断る（他の CoS の問いを引っ込めない）。
export function withdrawItem(dir, id, { chiefDir = null } = {}) {
  return mutate(dir, id, (x) => {
    if (chiefDir && !sameDir(x.chief?.dir, chiefDir)) throw new InboxError(400, `${x.id} は別の CoS（${x.chief?.name}）の項目です（それでも取り下げるなら --force）`);
    return applyWithdraw(x);
  });
}

// 見張りが CoS に渡した印（同じ答えで二度起こさない）。
export function markDelivered(dir, ids) {
  const at = new Date().toISOString();
  for (const id of ids) mutate(dir, id, (x) => (x.deliveredAt ? x : { ...x, deliveredAt: at }));
}

// 置き場所が変わったか（項目の書き込みは rename なので、ディレクトリの更新時刻が変わる）。見張りが毎周ぜんぶ読まないために使う。
export function inboxStamp(dir) {
  try {
    return statSync(dir).mtimeMs;
  } catch {
    return 0;
  }
}

// 新しい要返事・確認依頼・やることを知らせる。失敗しても投げない。COS_INBOX_NOTIFY=0 で出さない（試験用）。
// 受け箱の画面が通知を出せるあいだは、macOS の通知は画面に任せる（返す via に web）。画面は項目が増えたのを SSE で知って自分で出す。
export function notifyNew(item, env = process.env, { dir = inboxDir(env), platform = process.platform } = {}) {
  if (env.COS_INBOX_NOTIFY === '0' || !(WAITING_KINDS.includes(item.kind) || item.kind === 'brief' || item.kind === 'evening')) return [];
  const web = platform === 'darwin' && webNotifyActive(dir);
  const tnBin = platform === 'darwin' && !web ? binOnPath('terminal-notifier', env.PATH) : null;
  const tn = tnBin ? { bin: tnBin, url: `${serverInfo(dir)?.url ?? `http://127.0.0.1:${INBOX_DEFAULT_PORT}/`}?item=${encodeURIComponent(item.id)}` } : null;
  const via = web ? ['web'] : [];
  for (const [bin, args] of notifyCommands(item, platform, { web, tn })) {
    try {
      execFileSync(bin, args, { stdio: 'ignore', timeout: 10_000 });
      via.push(basename(bin));
    } catch {
      // 片方が出せなくても、もう片方は出す
    }
  }
  return via;
}

// ───────── CoS の記録（~/.cos/chiefs/<鍵>.json） ─────────
// 画面が「どの CoS がどこにいるか」を知るための記録。CoS だけが打つコマンド（cos watch・ask / review / todo / tell・inbox ack・spawn）と
// cos chief の起動フックが書く。サーバーは読むだけ。1つの CoS に1ファイル（鍵は CoS のディレクトリのハッシュ）。
//   { v, name, dir, stateDir, retroIntervalDays, seenAt, via, watch: { pid, startedAt, beatAt } | null, watchEndedAt }

function realDir(p) {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

export function chiefKey(dir) {
  return createHash('sha1').update(realDir(dir)).digest('hex').slice(0, 16);
}

function chiefFile(cdir, dir) {
  return join(cdir, `${chiefKey(dir)}.json`);
}

// 記録を書き足す。patch は関数（今の記録 → 新しい記録）でもよい。失敗しても投げない（記録のせいでコマンドを止めない）。
export function noteChief(cdir, chief, patch = {}) {
  try {
    mkdirSync(cdir, { recursive: true });
    const file = chiefFile(cdir, chief.dir);
    let cur = {};
    try {
      cur = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      // 無い・壊れているなら作り直す
    }
    const base = { ...cur, v: 1, name: String(chief.name), dir: realDir(chief.dir), seenAt: new Date().toISOString() };
    const next = typeof patch === 'function' ? patch(base) : { ...base, ...patch };
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(tmp, file);
    return next;
  } catch {
    return null;
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// 見張りが動いているか（pid が生きていて、印が新しい）。
export function watchAlive(rec, nowMs = Date.now(), alive = pidAlive) {
  const w = rec?.watch;
  if (!w?.pid || !w.beatAt) return false;
  return nowMs - Date.parse(w.beatAt) < WATCH_BEAT_STALE_SEC * 1000 && alive(w.pid);
}

// 記録されている CoS（ディレクトリが残っているものだけ・名前順）。
export function listChiefs(cdir, { nowMs = Date.now(), alive = pidAlive, exists = existsSync } = {}) {
  let names = [];
  try {
    names = readdirSync(cdir);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const out = [];
  for (const n of names) {
    if (n.startsWith('.') || !n.endsWith('.json')) continue;
    try {
      const j = JSON.parse(readFileSync(join(cdir, n), 'utf8'));
      if (!j?.name || !j?.dir || !exists(j.dir)) continue;
      const on = watchAlive(j, nowMs, alive);
      out.push({
        name: j.name, dir: j.dir, stateDir: j.stateDir ?? null, retroIntervalDays: j.retroIntervalDays ?? null, seenAt: j.seenAt ?? null,
        watch: { alive: on, since: on ? j.watch.startedAt ?? null : null, lastAt: on ? j.watch.beatAt : j.watchEndedAt ?? j.watch?.beatAt ?? null },
      });
    } catch {
      // 読めない記録は飛ばす
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.dir.localeCompare(b.dir));
}

// ───────── 画面の API（localhost の JSON over HTTP） ─────────

// 画面に渡す形。file:// のリンクはブラウザから開けないので、API 経由で読める url を足す。貼った画像にも url を足す。
export function publicItem(item) {
  const out = {
    ...item,
    links: (item.links ?? []).map((l, i) => (l.href.startsWith('file:') ? { ...l, url: `/api/items/${item.id}/links/${i}`, file: linkFileInfo(l.href) } : { ...l, url: l.href })),
  };
  if (item.images?.length) out.images = item.images.map((x, i) => ({ ...x, url: `/api/items/${item.id}/images/${i}` }));
  if (item.answer?.images?.length) out.answer = { ...item.answer, images: item.answer.images.map((x, i) => ({ ...x, url: `/api/items/${item.id}/answer-images/${i}` })) };
  return out;
}

function closedAt(x) {
  return x.answer?.at ?? x.readAt ?? x.withdrawnAt ?? x.createdAt;
}

// API の1回の呼び出し。返すのは { status, json } か { status, text, type, headers? }。ネットワークを通さず試せるように http から切り離してある。
//   GET  /api/items[?status=open]         全部（未対応を並び順で先に、済んだものは新しい順）
//   GET  /api/items/:id
//   GET  /api/items/:id/links/:n          項目のリンクが指す手元のファイルの中身（項目に書かれたファイルだけ。.html は sandbox 付きの HTML、写真は画像、ほかはテキスト）
//   POST /api/items/:id/answer  { choice, text, images? }   ask は選択肢の key、review は approve / reject、todo は done / cannot。images は POST /api/messages と同じ形
//   POST /api/items/:id/read
//   POST /api/items/:id/unlink            派生した指示のつながり（derivedFrom）を外す（CoS がつないだもの・ユーザーが派生させたもの）
//   POST /api/items/:id/links/:n/reveal  {}   項目のリンクが指す手元のファイル・フォルダを Finder で見せる（open -R。serveInbox が受ける。この受け箱の Origin か Referer が要る）
//   POST /api/items/:id/lines/:lineId  { choice }   今朝のまとめの行を片付ける（done・later・drop）・戻す（undo）。TODO の行に紐づけば、その行も済にする／戻す
//   GET  /api/chiefs                      記録されている CoS と今の状況（作業セッション・見張り・振り返りの期限・未読の指示・課題リストとタスクリストのリンクとサマリ＝lists）
//   GET  /api/chiefs/report?to=<dir>&worker=<ID>   作業セッションの報告書の中身（その CoS の台帳にある、片付いていない作業セッションの報告書だけ＝reportFile が決める）
//   GET  /api/lists/file?to=<dir>&list=<kind>:<id>   課題リスト・タスクリストの local-md の中身（その CoS の cos.json にあるファイルだけ）
//   GET  /api/lists/items?to=<dir>&list=<kind>:<id>[&fresh=1]   （serveInbox が受ける・非同期）そのリストの未完了の一覧とメタデータ（チップのポップオーバー。読むだけ）。
//                                         issuelist.mjs の openListItems。fresh=1 で覚えを使わず取り直す
//   GET  /api/items/:id/images/:n         指示に貼った画像（<受け箱>/files/ の中のものだけ）
//   GET  /api/items/:id/answer-images/:n  答えに添えた画像（同じく <受け箱>/files/ の中のものだけ）
//   POST /api/messages  { to, text, worker?, images?, replyTo?, intent?, briefLine?, derivedFrom? }   derivedFrom＝派生元の指示の id（「派生させる」。replyTo とは一緒に使えない）   intent: 'morning'＝朝のまとめの依頼（「おはよう」ボタン）・'evening'＝今日のまとめの依頼（「おつかれ」ボタン）・'act'＝まとめの行への「対応する」（briefLine が要る。一言は任意）。briefLine: { item, line }＝今朝（今日）のまとめの行への FB   CoS 宛ての指示を作る（replyTo＝スレッドの中の項目の id なら、その元の指示への続きの指示。スレッドに属さない CoS の項目の id なら、その項目への返事（inReplyTo だけを持つ新しいスレッドの頭）。to は元の指示・項目と同じ CoS）（to は GET /api/chiefs の dir。worker は作業セッションの質問への答えのとき。
//                                         images は [{ name, data }]（data は base64）。png・jpg・gif・webp、1枚 10MB・5枚まで。
//                                         todoLine は { file, id }＝TODO の行から話し始めたとき。その CoS の todoFiles の行だけ。項目には { file, id, title } で持たせる）
//   GET  /api/todos                       TODO ファイル（cos.json の todoFiles）を持つ CoS と、その行（未完了は期日の近い順・済は最後）。
//                                         行には、足した時刻（addedAt・addedBy）と補足の中の Slack のリンク（slack）・依頼者（from）も付ける（todoAddedAt・slackRefs・requesterOf）
//   POST /api/todos  { to, text, due?, note?, file? }      TODO に1行足す（to は GET /api/chiefs の dir。期日は due か、text の文頭から拾う）
//   POST /api/todos/done  { to, file, id, done, note? }    行を済にする（done: true）・未完了に戻す（false）
//   GET  /api/events                      （serveInbox が出す）押し出し。SSE で、受け箱か TODO ファイルが変わるたびに `change` が届く
// chiefs は記録されている CoS を返す関数（既定は listChiefs）。chiefStatus は CoS 1件 → 状況（cos.mjs が台帳を読んで作る。無ければ状況なし）。
// chiefStatus は (CoS 1件, { items }) で呼ぶ（items＝受け箱の項目。CoS の報告待ちを決めるのに使う）。reportFile は (CoS 1件, 作業セッションの ID) → 報告書のパスか null。
// todoFiles は CoS 1件 → TODO ファイルの絶対パス（既定はその CoS の .claude/cos.json の todoFiles）。today はローカルの今日（YYYY-MM-DD）。
export function handleApi(dir, method, pathname, {
  query = new URLSearchParams(), body = null, chiefs = () => listChiefs(chiefsDir()), chiefStatus = null,
  todoFiles = (c) => todoFilesOf(c.dir, homedir()), today = localDay(Date.now()), commit = true, addedAt = todoAddedAtFor(dir), listFile = null, reportFile = null, reveal = false,
} = {}) {
  try {
    const seg = pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (seg[0] === 'api' && seg[1] === 'chiefs' && seg[2] === 'report' && seg.length === 3) {
      // 作業セッションの報告書の全文（構成図のポップアップの「報告書の全文」）。その CoS の台帳にある報告書だけ（reportFile が決める）。
      if (method !== 'GET') throw new InboxError(405, 'そういう API はありません');
      const chief = chiefs().find((c) => sameDir(c.dir, query.get('to')));
      const file = chief && reportFile ? reportFile(chief, query.get('worker')) : null;
      if (!file) throw new InboxError(404, 'その作業セッションの報告書はありません');
      let text;
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        throw new InboxError(404, `報告書が読めません: ${basename(file)}`);
      }
      return { status: 200, text, type: 'text/plain; charset=utf-8' };
    }
    if (seg[0] === 'api' && seg[1] === 'approvals' && seg.length === 2) {
      // 承認待ち（approval.mjs）。選ぶ POST /api/approvals/<id>/choose はサーバー（serveInbox）が受ける（ペインを確かめるのに非同期で herdr を呼ぶため）
      if (method !== 'GET') throw new InboxError(405, 'そういう API はありません');
      return { status: 200, json: { approvals: listApprovals(dir) } };
    }
    if (seg[0] === 'api' && seg[1] === 'lists' && seg[2] === 'file' && seg.length === 3) {
      // 課題リスト・タスクリストの local-md の中身（画面の「開く」）。その CoS の cos.json にあるファイルだけ（listFile が決める）。
      if (method !== 'GET') throw new InboxError(405, 'そういう API はありません');
      const chief = chiefs().find((c) => sameDir(c.dir, query.get('to')));
      const file = chief && listFile ? listFile(chief, query.get('list')) : null;
      if (!file) throw new InboxError(404, 'そのリストのファイルはありません');
      // roadmap は listFile が中身（未完了の項目だけ）を { text } で渡す
      if (typeof file === 'object' && typeof file.text === 'string') return { status: 200, text: file.text, type: 'text/plain; charset=utf-8' };
      let text;
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        throw new InboxError(404, `ファイルが読めません: ${basename(file)}`);
      }
      return { status: 200, text, type: 'text/plain; charset=utf-8' };
    }
    if (seg[0] === 'api' && seg[1] === 'todos') {
      if (seg.length === 2 && method === 'GET') {
        const { items } = listItems(dir);
        return { status: 200, json: { v: INBOX_V, now: new Date().toISOString(), today, chiefs: todoBoards(chiefs(), todoFiles, today, items, undefined, addedAt) } };
      }
      if (method !== 'POST' || seg.length > 3 || (seg.length === 3 && seg[2] !== 'done')) throw new InboxError(seg.length > 3 ? 404 : 405, 'そういう API はありません');
      const chief = chiefs().find((c) => sameDir(c.dir, body?.to));
      if (!chief) throw new InboxError(400, `CoS が見つかりません（to は GET /api/todos の dir）: ${body?.to ?? '(なし)'}`);
      const files = todoFiles(chief);
      if (files.length === 0) throw new InboxError(400, `${chief.name} には TODO ファイルがありません（.claude/cos.json の todoFiles）`);
      // 書き換えられるのは、その CoS の todoFiles に書かれたファイルだけ
      const file = body?.file ? files.find((f) => f === body.file) : files[0];
      if (!file) throw new InboxError(400, `${chief.name} の TODO ファイルではありません: ${body.file}`);
      const r = seg.length === 2
        ? addTodoToFile(file, { title: body?.text, due: body?.due ?? null, note: body?.note ?? null }, { today, commit })
        : setTodoDoneInFile(file, body?.id, body?.done !== false, { today, note: body?.note ?? null, commit });
      return { status: 200, json: { file, changed: r.changed, commit: r.commit, todo: publicTodo(r.todo, today) } };
    }
    if (seg[0] === 'api' && seg[1] === 'chiefs' && seg.length === 2) {
      if (method !== 'GET') throw new InboxError(405, 'そういう API はありません');
      const { items } = listItems(dir);
      return {
        status: 200,
        json: {
          v: INBOX_V,
          now: new Date().toISOString(),
          chiefs: chiefs().map((c) => {
            let st = {};
            try {
              st = chiefStatus ? chiefStatus(c, { items }) : {};
            } catch (e) {
              st = { error: String(e.message ?? e) };
            }
            return { name: c.name, dir: c.dir, seenAt: c.seenAt, watch: c.watch, unread: unackedFor(items, c.dir).length, workers: [], retro: null, error: null, ...st };
          }),
        },
      };
    }
    if (seg[0] === 'api' && seg[1] === 'messages' && seg.length === 2) {
      if (method !== 'POST') throw new InboxError(405, 'そういう API はありません');
      const chief = chiefs().find((c) => sameDir(c.dir, body?.to));
      if (!chief) throw new InboxError(400, `宛先の CoS が見つかりません（to は GET /api/chiefs の dir）: ${body?.to ?? '(なし)'}`);
      let todoLine = null;
      if (body?.todoLine) {
        const file = todoFiles(chief).find((f) => f === body.todoLine.file);
        if (!file) throw new InboxError(400, `${chief.name} の TODO ファイルではありません: ${body.todoLine.file ?? '(なし)'}`);
        todoLine = todoLineRef([file], String(body.todoLine.id ?? ''), today);
      }
      return { status: 200, json: publicItem(createMessage(dir, { chief, text: body?.text, worker: body?.worker || null, images: body?.images ?? null, todoLine, replyTo: body?.replyTo || null, intent: body?.intent || null, briefLine: body?.briefLine ?? null, derivedFrom: body?.derivedFrom || null })) };
    }
    if (seg[0] !== 'api' || seg[1] !== 'items') throw new InboxError(404, 'そういう API はありません');
    if (seg.length === 2 && method === 'GET') {
      const { items, skipped } = listItems(dir);
      const open = sortInbox(items.filter((x) => x.status === 'open'));
      const closed = query.get('status') === 'open' ? [] : items.filter((x) => x.status !== 'open').sort((a, b) => String(closedAt(b)).localeCompare(String(closedAt(a))));
      return {
        status: 200,
        json: {
          v: INBOX_V,
          now: new Date().toISOString(),
          staleAskDays: STALE_ASK_DAYS,
          reveal: Boolean(reveal), // 手元のファイルのリンクに「Finder で開く」を出せるか（サーバーが macOS で open があるとき）
          counts: openCounts(items),
          waiting: overLimit(items, 0).n,
          unreadMessages: items.filter((x) => x.kind === 'message' && x.status === 'open').length,
          chiefs: [...new Set(items.map((x) => x.chief?.name).filter(Boolean))].sort(),
          items: [...open, ...closed].map(publicItem),
          skipped: skipped.length,
        },
      };
    }
    const id = seg[2];
    if (seg.length === 3 && method === 'GET') return { status: 200, json: publicItem(getItem(dir, id)) };
    if (seg.length === 5 && seg[3] === 'lines' && method === 'POST') {
      return { status: 200, json: publicItem(resolveBriefLine(dir, id, seg[4], body?.choice ?? null, { today, commit })) };
    }
    if (seg.length === 5 && (seg[3] === 'images' || seg[3] === 'answer-images') && method === 'GET') {
      const it = getItem(dir, id);
      const img = (seg[3] === 'images' ? it.images : it.answer?.images)?.[Number(seg[4])];
      const root = join(resolve(dir), 'files') + sep;
      if (!img || !String(img.path).startsWith(root) || !IMAGE_EXT[img.type]) throw new InboxError(404, 'その画像はありません');
      try {
        return { status: 200, text: readFileSync(img.path), type: img.type };
      } catch {
        throw new InboxError(404, `画像のファイルがありません: ${img.path}`);
      }
    }
    if (seg.length === 5 && seg[3] === 'links' && method === 'GET') {
      const link = getItem(dir, id).links?.[Number(seg[4])];
      if (!link || !link.href.startsWith('file:')) throw new InboxError(404, 'そのリンクは手元のファイルではありません');
      const file = fileURLToPath(link.href);
      let st;
      try {
        st = statSync(file);
      } catch {
        throw new InboxError(404, `ファイルがありません: ${file}`);
      }
      if (!st.isFile()) throw new InboxError(400, `ファイルではありません: ${file}`);
      if (st.size > MAX_LINK_FILE) throw new InboxError(400, `大きすぎて出せません（${st.size} バイト）: ${file}`);
      // .html / .htm は HTML として出す（sandbox 付き＝受け箱のオリジンでは動かさない）。ほかはテキスト。
      if (/\.html?$/i.test(file)) return { status: 200, text: readFileSync(file, 'utf8'), type: 'text/html; charset=utf-8', headers: { 'Content-Security-Policy': LINK_HTML_CSP } };
      // 写真（.png / .jpg / .jpeg / .gif / .webp）は画像のまま出す（テキストにすると文字化けしたバイナリが出る）。.svg はスクリプトを持てるのでテキストのまま。
      const imageType = LINK_IMAGE_TYPES[extname(file).toLowerCase()];
      if (imageType) return { status: 200, text: readFileSync(file), type: imageType };
      return { status: 200, text: readFileSync(file, 'utf8'), type: 'text/plain; charset=utf-8' };
    }
    if (seg.length === 4 && method === 'POST' && seg[3] === 'answer') {
      const done = answerItem(dir, id, { choice: body?.choice ?? null, text: body?.text ?? null, via: 'ui', images: body?.images ?? null });
      closeTodoLine(done, { today, commit });
      return { status: 200, json: publicItem(done) };
    }
    if (seg.length === 4 && method === 'POST' && seg[3] === 'read') return { status: 200, json: publicItem(readItem(dir, id)) };
    if (seg.length === 4 && method === 'POST' && seg[3] === 'unlink') return { status: 200, json: publicItem(unlinkDerived(dir, id)) };
    throw new InboxError(seg.length >= 3 ? 405 : 404, 'そういう API はありません');
  } catch (e) {
    if (e instanceof InboxError || e instanceof TodoError) return { status: e.status, json: { error: e.message } };
    return { status: 500, json: { error: String(e.message ?? e) } };
  }
}

// ───────── TODO ファイル（cos.json の todoFiles） ─────────
// 本体は todofile.mjs（cos todo-file と同じ関数）。ここは、どの CoS がどのファイルを持つかと、画面に渡す形だけ。

function localDay(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// 画面に渡す行。state は overdue（締切を過ぎた）・today（締切が今日）・startable（着手日が来た）・future・noted（起きた日だけ）・
// anytime・unreadable（読めない行）・done。dueKind は after（着手日）・deadline（締切）・since（起きた日）・null。
export function publicTodo(t, today) {
  return {
    id: t.id, n: t.n, done: t.done, state: t.done ? 'done' : dueState(t, today), due: t.due, dueKind: t.dueKind, dueText: t.dueText, title: t.title, note: t.note,
    doneOn: t.doneOn, doneNote: t.doneNote, items: [],
    slack: slackRefs(`${t.title} ${t.note}`), from: requesterOf(t.note, t.title),
    ...replyChannel(`${t.title} ${t.note}`), // channel（slack・mail・null）と links（[{ url, at, channel }]）。返事待ちの欄はこちらを読む（slack は互換で残す）
  };
}

// 受け箱ごとに1つ（blame の使い回しを呼び出しをまたいで効かせる）
const addedAtByDir = new Map();
function todoAddedAtFor(dir) {
  if (!addedAtByDir.has(dir)) addedAtByDir.set(dir, todoAddedAt(dir));
  return addedAtByDir.get(dir);
}

// TODO の行を足した時刻（ISO）を返す関数を作る。画面の「返事待ち」の経過日数に使う（読むだけ。TODO ファイルは書き換えない）。
//   1. git blame で、その行を最後に書き換えたコミットの時刻（cos todo-file add は足すたびにコミットする）
//   2. コミットしていない行・git の外のファイルは、受け箱のサーバーがその行を初めて見た時刻（<受け箱>/.todo-seen.json に覚える。
//      キーはファイルと行の id。id は行の中身から作るので、行を書き換えたら見た時刻もそこから数え直す。今のファイルに無い行は消す）
// blame はファイルの更新時刻と大きさが変わらない間は 60 秒まで使い回す（コミットだけでは更新時刻が変わらないので、時間でも切る）。
// addedBy は 'git' か 'seen'。
export function todoAddedAt(dir, { now = () => Date.now(), blame = blameLineTimes, ttlMs = 60_000 } = {}) {
  const cache = new Map();
  const seenFile = join(dir, '.todo-seen.json');
  let seen = null;
  const loadSeen = () => {
    if (seen) return seen;
    try {
      const j = JSON.parse(readFileSync(seenFile, 'utf8'));
      seen = j && typeof j === 'object' && !Array.isArray(j) ? j : {};
    } catch {
      seen = {};
    }
    return seen;
  };
  const times = (file) => {
    let key = '';
    try {
      const st = statSync(file);
      key = `${st.mtimeMs}:${st.size}`;
    } catch {
      return null;
    }
    const c = cache.get(file);
    if (c && c.key === key && now() - c.at < ttlMs) return c.times;
    const t = blame(file);
    cache.set(file, { key, at: now(), times: t });
    return t;
  };
  // 1ファイルぶんの行（parseTodos の todos）→ id → { addedAt, addedBy }
  return (file, todos) => {
    const lt = times(file);
    const s = loadSeen();
    const out = new Map();
    let dirty = false;
    const live = new Set();
    for (const t of todos) {
      const k = `${file}\n${t.id}`;
      live.add(k);
      const at = lt ? lt[t.line] : null;
      if (at) {
        out.set(t.id, { addedAt: new Date(at).toISOString(), addedBy: 'git' });
        continue;
      }
      if (!s[k]) {
        s[k] = new Date(now()).toISOString();
        dirty = true;
      }
      out.set(t.id, { addedAt: s[k], addedBy: 'seen' });
    }
    for (const k of Object.keys(s)) {
      if (k.startsWith(`${file}\n`) && !live.has(k)) {
        delete s[k];
        dirty = true;
      }
    }
    if (dirty) {
      try {
        mkdirSync(dir, { recursive: true });
        writeFileSync(seenFile, `${JSON.stringify(s, null, 1)}\n`); // 置き換え（rename）にしない: 受け箱の見張りはディレクトリの更新時刻も見る
      } catch {
        // 覚えられなくても、今回の時刻は返す
      }
    }
    return out;
  };
}

// TODO ファイルを持つ CoS と、その行。items は受け箱の項目（todoLine でその行から出た、未対応の「やること」などをつなぐ）。
// 読めないファイルは error を入れて出す（消えた・権限が無い）。
export function todoBoards(chiefList, todoFiles, today, items = [], read = (f) => readFileSync(f, 'utf8'), addedAt = null) {
  const out = [];
  for (const c of chiefList) {
    const files = todoFiles(c);
    if (files.length === 0) continue;
    const linked = items.filter((x) => x.todoLine && x.kind !== 'message' && x.status === 'open' && sameDir(x.chief?.dir, c.dir));
    // その行から「話す」で送った指示（取り下げたものを除く・古い順）。画面が行に吹き出しと件数を出す
    const talks = items.filter((x) => x.todoLine && x.kind === 'message' && x.status !== 'withdrawn' && sameDir(x.chief?.dir, c.dir))
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    out.push({
      name: c.name,
      dir: c.dir,
      files: files.map((path) => {
        const label = path.startsWith(c.dir + sep) ? path.slice(c.dir.length + 1) : basename(path);
        try {
          const parsed = parseTodos(read(path), today).todos;
          const added = addedAt ? addedAt(path, parsed) : new Map();
          const todos = sortTodos(parsed, today).map((t) => ({
            ...publicTodo(t, today),
            addedAt: added.get(t.id)?.addedAt ?? null,
            addedBy: added.get(t.id)?.addedBy ?? null,
            items: linked.filter((x) => x.todoLine.id === t.id && x.todoLine.file === path).map((x) => x.id),
            talks: talks.filter((x) => x.todoLine.id === t.id && x.todoLine.file === path).map((x) => x.id),
          }));
          return { path, label, error: null, todos };
        } catch (e) {
          return { path, label, error: String(e.code || e.message), todos: [] };
        }
      }),
    });
  }
  return out;
}

// 「やること」に「やった」と返したら、もとになった TODO の行（todoLine）も済にする。できなくても返事は付いている（投げない）。
export function closeTodoLine(item, { today = localDay(Date.now()), commit = true } = {}) {
  if (item?.kind !== 'todo' || item.answer?.choice !== 'done' || !item.todoLine) return null;
  try {
    return setTodoDoneInFile(item.todoLine.file, item.todoLine.id, true, { today, note: item.answer.text ?? null, commit });
  } catch {
    return null;
  }
}

// cos todo --todo-line <id か番号>: その CoS の TODO ファイルから行を探して、項目に持たせる形にする。
export function todoLineRef(files, key, today, read = (f) => readFileSync(f, 'utf8')) {
  const hits = [];
  for (const file of files) {
    try {
      const t = findTodo(parseTodos(read(file), today).todos, key);
      hits.push({ file, id: t.id, title: t.title });
    } catch {
      // このファイルには無い
    }
  }
  if (hits.length !== 1) throw new InboxError(400, hits.length ? `--todo-line ${key} は複数の TODO ファイルにあります（id で指す）` : `--todo-line ${key} の行が TODO ファイルにありません（cos todo-file list で見直す）`);
  return hits[0];
}

// TODO の行（id）が、files のどれかで済（[x]）かを返す。{ done } か、行が見つからない・読めないとき null。
export function todoLineDone(files, key, today, read = (f) => readFileSync(f, 'utf8')) {
  for (const file of files) {
    try {
      const t = findTodo(parseTodos(read(file), today).todos, key);
      return { done: Boolean(t.done) };
    } catch {
      // このファイルには無い
    }
  }
  return null;
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
};

// 画面のファイル（uiDir の中だけ・隠しファイルは出さない）。
export function staticFile(uiDir, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (parts.some((p) => p.startsWith('.') || p.includes('\\'))) return null;
  const root = resolve(uiDir);
  const file = resolve(root, ...parts);
  if (file !== root && !file.startsWith(root + sep)) return null;
  try {
    if (!statSync(file).isFile()) return null;
  } catch {
    return null;
  }
  return { file, type: MIME[extname(file).toLowerCase()] ?? 'application/octet-stream' };
}

// 受け箱の変更を拾う。どこから変えても（CLI・API・別の画面）項目のファイルが書き換わるので、ディレクトリを見ていれば足りる。
// fs.watch を主に、取りこぼしに備えて更新時刻も pollMs ごとに見る。短い間の続けての変更は1回にまとめる。止める関数を返す。
export function watchInbox(dir, onChange, { debounceMs = 40, pollMs = 2000 } = {}) {
  mkdirSync(dir, { recursive: true });
  let timer = null;
  let stamp = inboxStamp(dir);
  const fire = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      stamp = inboxStamp(dir);
      onChange();
    }, debounceMs);
  };
  let w = null;
  try {
    // 項目のファイル（<id>.json）だけを見る。ロックや書きかけ（.lock・*.tmp-*）では知らせない。
    w = watch(dir, (_ev, name) => {
      if (name == null || (String(name).endsWith('.json') && !String(name).startsWith('.'))) fire();
    });
    w.on('error', () => {});
  } catch {
    // fs.watch が使えなければ更新時刻だけで見る
  }
  const poll = setInterval(() => {
    if (inboxStamp(dir) !== stamp) fire();
  }, pollMs);
  return () => {
    clearInterval(poll);
    if (timer) clearTimeout(timer);
    try {
      w?.close();
    } catch {
      // 閉じられなくても止める
    }
  };
}

// 画面と API を出す。127.0.0.1 にだけ bind する（認証は無い）。ほかのサイトのページから叩かれないように、
// Host が自分でない要求と、JSON でない POST・よその Origin の POST は断る。
// 127.0.0.1 のほかに許す Host を、受け箱のディレクトリの `.allowed-hosts`（1行1つ・# から後は無視）から読む。
// 例: `tailscale serve` で自分の端末だけに出すときの `<マシン>.<tailnet>.ts.net`（ポート無し＝443 で受ける）。
// 名前はリポジトリやスキルに書かない（公開リポジトリ）。ファイルが無ければ今までどおり 127.0.0.1 と localhost だけ。
export function readAllowedHosts(dir) {
  try {
    return readFileSync(join(dir, '.allowed-hosts'), 'utf8').split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean);
  } catch {
    return [];
  }
}

// approvalDeps: 承認待ちに返事するときの herdr（{ herdrFor, unnotify }。自己テスト・試験で送る関数を差し替える）。sweepMs: 済んだ承認待ちを見回る間隔
// remotes: 別の Mac の受け箱（() => { remotes: [{ name, url }], error }。remote.mjs の readRemotes）。あれば、その項目・CoS・TODO を混ぜて返し、
//   印（@<名前>:）の付いた項目・宛先への操作をその受け箱へ中継する（remote.mjs）。remoteOpts は remoteHub への差し替え（自己テスト）。
// revealBin: 「Finder で開く」に使う open（既定は revealOpener＝macOS の /usr/bin/open。null なら画面に出さない）。runReveal・revealLog は自己テストの差し替え。
export function serveInbox({ dir, port = INBOX_DEFAULT_PORT, uiDir, host = '127.0.0.1', chiefs = undefined, chiefStatus = null, listFile = null, listItems = null, reportFile = null, approvalDeps = {}, sweepMs = 5000, remotes = null, remoteOpts = {}, revealBin = revealOpener(), runReveal = null, revealLog = (s) => console.log(s) }) {
  const allowed = () => new Set([`127.0.0.1:${server.address().port}`, `localhost:${server.address().port}`, ...readAllowedHosts(dir)]);
  const send = (res, status, body, type, headers = {}) => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
    res.end(body);
  };
  const sendJson = (res, status, json) => send(res, status, JSON.stringify(json), 'application/json; charset=utf-8');
  // 押し出し（SSE）。つないでいる画面の全部に、受け箱が変わるたびに change を送る。画面は受け取ったら全件を取り直す。
  const clients = new Set();
  let rev = 0;
  const push = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const changed = () => {
    rev++;
    for (const res of clients) push(res, 'change', { rev });
  };
  // 通知を出せる画面（?notify=1 でつないだもの）の数を、CLI が読む記録に書く（webNotifyClients）
  const notifyCount = () => [...clients].filter((r) => r.cosNotify).length;
  const beatNotify = () => {
    if (server.listening) writeWebNotify(dir, { port: server.address().port, clients: notifyCount() });
  };
  // 急ぎの知らせ（cos alert が <受け箱>/.web/alerts/ に置く）を拾って、つないでいる画面に alert で送る
  // 承認待ち（<受け箱>/.web/approvals/）が増えた・消えたら、画面に change を送る（画面は GET /api/approvals を取り直す）
  let apStamp = approvalsStamp(dir);
  let sweeping = false;
  let lastSweep = 0;
  const alertPoll = setInterval(() => {
    const st = approvalsStamp(dir);
    if (st !== apStamp) {
      apStamp = st;
      changed();
    }
    // ターミナルで直接答えた・Esc で止めたなど、フックで消えなかった承認待ちを見回って消す
    if (st && !sweeping && Date.now() - lastSweep >= sweepMs) {
      sweeping = true;
      lastSweep = Date.now();
      sweepApprovals(dir, approvalDeps).catch(() => 0).finally(() => { sweeping = false; });
    }
    if (!clients.size) return;
    for (const a of takeWebAlerts(dir)) for (const res of clients) push(res, 'alert', a);
  }, 1000);
  const stopWatch = watchInbox(dir, changed);
  // 別の Mac の受け箱。向こうの押し出しの change・つながった・切れたも、手元の画面への change にする
  const hub = remotes ? remoteHub({ list: remotes, onChange: changed, ...remoteOpts }) : null;
  const sendForward = (res, r) => (r.json ? sendJson(res, r.status, r.json) : send(res, r.status, r.body, r.type, r.headers));
  const forwardOr500 = (res, p) => p.then((r) => sendForward(res, r), (e) => sendJson(res, 500, { error: String(e?.message ?? e) }));
  // TODO ファイル（CoS がコマンドで・ユーザーが手で書き換える）の変更も同じ change で知らせる
  const stopTodoWatch = watchTodoFiles(() => (chiefs ?? (() => listChiefs(chiefsDir())))().flatMap((c) => todoFilesOf(c.dir, homedir())), changed);
  const beat = setInterval(() => {
    for (const res of clients) res.write(': ping\n\n');
    beatNotify();
  }, 20_000);
  const server = createServer((req, res) => {
    const ok = allowed();
    if (!ok.has(req.headers.host ?? '')) return sendJson(res, 403, { error: 'この受け箱は 127.0.0.1 からだけ使えます' });
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      if (url.pathname === '/api/events' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        res.write('retry: 1000\n\n');
        push(res, 'hello', { rev });
        res.cosNotify = url.searchParams.get('notify') === '1';
        clients.add(res);
        if (res.cosNotify) beatNotify();
        req.on('close', () => {
          clients.delete(res);
          if (res.cosNotify) beatNotify();
        });
        return undefined;
      }
      if (req.method === 'GET') {
        if (hub) {
          const plan = planForward('GET', url.pathname, url.searchParams, null);
          if (plan?.error) return sendJson(res, plan.status, { error: plan.error });
          if (plan) return forwardOr500(res, hub.forward(plan));
        }
        if (url.pathname === '/api/lists/items') {
          // 課題リスト・タスクリストの未完了の一覧（外の API を待つので非同期。listItems は (CoS 1件, "<kind>:<id>", { fresh }) → Promise<{ status, json }>）
          const chief = listItems ? (chiefs ?? (() => listChiefs(chiefsDir())))().find((c) => sameDir(c.dir, url.searchParams.get('to'))) : null;
          if (!chief) return sendJson(res, 404, { error: 'そのリストはありません' });
          return listItems(chief, url.searchParams.get('list'), { fresh: url.searchParams.get('fresh') === '1' })
            .then((r) => sendJson(res, r.status, r.json), (e) => sendJson(res, 500, { error: String(e?.message ?? e) }));
        }
        const r = handleApi(dir, 'GET', url.pathname, { query: url.searchParams, chiefs, chiefStatus, listFile, reportFile, reveal: Boolean(revealBin) });
        if (hub && r.status === 200 && r.json && ['/api/items', '/api/chiefs', '/api/todos'].includes(url.pathname) && hub.active()) {
          return hub.merged(url.pathname, url.searchParams, r.json).then((j) => sendJson(res, 200, j), () => sendJson(res, 200, r.json));
        }
        return r.json ? sendJson(res, r.status, r.json) : send(res, r.status, r.text, r.type, r.headers);
      }
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'GET か POST だけです' });
      const origin = req.headers.origin;
      if (origin && !ok.has(origin.replace(/^https?:\/\//, ''))) return sendJson(res, 403, { error: 'よそのページからは使えません' });
      const choose = /^\/api\/approvals\/([^/]+)\/choose$/.exec(url.pathname);
      // 承認待ちに返事するのは、画面でユーザーが押したときだけ（CoS・作業セッションは呼ばない）
      if (choose && !fromBrowser(req.headers, ok)) return sendJson(res, 403, { error: '承認待ちへの返事は受け箱の画面からだけです' });
      // Finder で見せる（open -R）。手元の項目だけ（別の Mac の項目は中継しない）。Origin か Referer がこの受け箱でなければ断る（無いものも断る）
      const reveal = /^\/api\/items\/([^/]+)\/links\/(\d{1,3})\/reveal$/.exec(url.pathname);
      if (reveal && !sameOriginRequest(req.headers, ok)) return sendJson(res, 403, { error: 'Finder で開くのは受け箱の画面からだけです' });
      if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return sendJson(res, 415, { error: 'Content-Type: application/json で送ってください' });
      const chunks = [];
      let size = 0;
      const limit = url.pathname === '/api/messages' || /^\/api\/items\/[^/]+\/answer$/.test(url.pathname) ? MAX_MESSAGE_BODY : MAX_BODY; // 指示と答えは画像を載せられる
      req.on('data', (c) => {
        size += c.length;
        if (size <= limit) chunks.push(c);
        else chunks.length = 0; // 上限を超えたら捨てながら読み切り、終わってから 413 を返す
      });
      req.on('end', () => {
        if (size > limit) return sendJson(res, 413, { error: `送る中身が大きすぎます（${Math.round(limit / 1048576)}MB まで）` });
        let body = null;
        try {
          const raw = Buffer.concat(chunks).toString('utf8');
          body = raw.trim() ? JSON.parse(raw) : {};
        } catch {
          return sendJson(res, 400, { error: 'JSON が読めません' });
        }
        if (choose) {
          let id = '';
          try { id = decodeURIComponent(choose[1]); } catch { /* 形の違う id は 404 */ }
          return chooseApproval(dir, id, body, approvalDeps).then((r) => {
            sendJson(res, r.status, r.json);
            apStamp = approvalsStamp(dir);
            changed();
          }, (e) => sendJson(res, 500, { error: String(e?.message ?? e) }));
        }
        if (reveal) {
          if (!revealBin) return sendJson(res, 404, { error: 'この受け箱のサーバーでは Finder で開けません（macOS の open が要ります）' });
          let file;
          try {
            file = revealLinkPath(dir, decodeURIComponent(reveal[1]), reveal[2]);
          } catch (e) {
            return sendJson(res, e instanceof InboxError ? e.status : 404, { error: String(e?.message ?? e) });
          }
          const run = runReveal ?? ((f, cb) => execFile(revealBin, ['-R', f], { timeout: 10_000 }, cb)); // シェルを通さない
          return run(file, (err) => {
            if (err) return sendJson(res, 500, { error: `Finder で開けませんでした: ${err.message}` });
            revealLog(`[cos inbox] Finder で見せた: ${file}`);
            return sendJson(res, 200, { ok: true, path: file });
          });
        }
        if (hub) {
          const plan = planForward('POST', url.pathname, url.searchParams, body);
          if (plan?.error) return sendJson(res, plan.status, { error: plan.error });
          if (plan) return forwardOr500(res, hub.forward(plan));
        }
        const r = handleApi(dir, 'POST', url.pathname, { body, chiefs, chiefStatus });
        sendJson(res, r.status, r.json);
      });
      return undefined;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'GET だけです' });
    const f = staticFile(uiDir, url.pathname);
    if (!f) return send(res, 404, 'not found', 'text/plain; charset=utf-8');
    return send(res, 200, req.method === 'HEAD' ? '' : readFileSync(f.file), f.type);
  });
  server.on('close', () => {
    stopWatch();
    hub?.close();
    stopTodoWatch();
    clearInterval(beat);
    clearInterval(alertPoll);
    for (const res of clients) res.end();
    try {
      clearWebNotify(dir, { port: listenPort });
    } catch {
      // 消せなくても、脈が古くなれば CLI は数えない
    }
  });
  let listenPort = port;
  server.on('listening', () => {
    listenPort = server.address().port;
  });
  server.listen(port, host);
  return server;
}

// 動いている画面の記録（<受け箱>/.server.json）。cos ask などが「画面はここ」と出すために使う。
export function serverInfo(dir) {
  try {
    const j = JSON.parse(readFileSync(join(dir, '.server.json'), 'utf8'));
    process.kill(j.pid, 0);
    return j;
  } catch {
    return null;
  }
}

export function writeServerInfo(dir, info) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '.server.json'), `${JSON.stringify(info, null, 2)}\n`);
}

export function clearServerInfo(dir, pid) {
  try {
    const f = join(dir, '.server.json');
    if (JSON.parse(readFileSync(f, 'utf8')).pid === pid) rmSync(f, { force: true });
  } catch {
    // 無ければ何もしない
  }
}

// ───────── 画面を launchd で常に動かす（macOS） ─────────

export const SERVICE_LABEL = 'local.cos-inbox';

// LaunchAgent の plist。node と cos.mjs は渡されたパスのまま書く（symlink 経由＝dotfiles を更新したら、サービスを再起動すれば新しい版になる）。
// RunAtLoad でログイン時に起動し、KeepAlive で落ちても起こし直す（ポートが使われているときは ThrottleInterval ごとに試し直し、理由がログに残る）。
// launchd の既定の PATH は /usr/bin:/bin:/usr/sbin:/sbin だけで、サーバーが呼ぶ gh や tokenCommand の op が見つからないので、pathEnv（install したシェルの PATH）を書く。
export function servicePlist({ label = SERVICE_LABEL, node, script, port = INBOX_DEFAULT_PORT, log, home, inboxDir: dir = null, pathEnv = null }) {
  const x = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const str = (s) => `<string>${x(s)}</string>`;
  const vars = [['PATH', servicePath(pathEnv)], ['COS_INBOX_DIR', dir]].filter(([, v]) => v);
  const env = vars.length ? `  <key>EnvironmentVariables</key>\n  <dict>\n${vars.map(([k, v]) => `    <key>${k}</key>\n    ${str(v)}\n`).join('')}  </dict>\n` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${str(label)}
  <key>ProgramArguments</key>
  <array>
    ${[node, script, 'inbox', 'serve', '--port', String(port)].map(str).join('\n    ')}
  </array>
${env}  <key>WorkingDirectory</key>
  ${str(home)}
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  ${str(log)}
  <key>StandardErrorPath</key>
  ${str(log)}
</dict>
</plist>
`;
}

// plist に書く PATH。絶対パスの要素だけを、順番を保って重複なく残す（相対の要素はサーバーの作業ディレクトリ次第で別の場所を指すので落とす）。
export function servicePath(pathEnv) {
  return [...new Set(String(pathEnv ?? '').split(':').filter((d) => isAbsolute(d)))].join(':');
}

// PATH の最初の node（symlink をたどらない＝node を上げても plist を書き直さなくてよい）。無ければ null。
export function nodeOnPath(pathEnv, exists = existsSync) {
  for (const d of String(pathEnv ?? '').split(':')) {
    if (d && isAbsolute(d) && exists(join(d, 'node'))) return join(d, 'node');
  }
  return null;
}

// ───────── 自己テスト（cos self-test から呼ぶ） ─────────

// 「Finder で開く」の自己テスト: リンクの様子・項目からのパスの引き方・オリジンの検査・サーバー越しの断り方（open は打たない＝runReveal を差し替える）
export async function selfTestReveal(assert) {
  const dir = mkdtempSync(join(tmpdir(), 'cos-reveal-'));
  try {
    const home = join(dir, 'home');
    mkdirSync(join(home, 'sub'), { recursive: true });
    writeFileSync(join(home, 'memo.md'), '# メモ');
    writeFileSync(join(dir, 'big.mp4'), Buffer.alloc(MAX_LINK_FILE + 1));
    const C = { name: 'cos-r', dir: '/r/x', session: null };
    const it = createItem(dir, { kind: 'tell', chief: C, title: 'R', links: [
      { label: 'メモ', href: pathToFileURL(join(home, 'memo.md')).href },
      { label: '動画', href: pathToFileURL(join(dir, 'big.mp4')).href },
      { label: 'フォルダ', href: pathToFileURL(join(home, 'sub')).href },
      { label: 'PR', href: 'https://example.com/1' },
      { label: '消えた', href: pathToFileURL(join(dir, 'gone.txt')).href },
      { label: '家', href: 'file:///~/memo.md' },
    ] });
    // リンクの様子（画面が「開く」か案内かを決める）
    const pl = publicItem(it).links;
    assert(pl[0].file.view === 'ok' && pl[1].file.view === 'big' && pl[1].file.size === MAX_LINK_FILE + 1 && pl[2].file.view === 'dir' && pl[3].file === undefined && pl[4].file.view === 'missing', `reveal: リンクの様子 ${JSON.stringify(pl.map((l) => l.file))}`);
    assert(localLinkPath('file:///~/memo.md', home) === join(home, 'memo.md') && localLinkPath('https://example.com/', home) === null && localLinkPath('/etc/passwd', home) === null, 'reveal: file: のリンクだけを手元のパスにし、~ を展開する');
    // 項目からパスを引く（links にある手元のもので、実在するものだけ）
    const rp = (id, n) => { try { return revealLinkPath(dir, id, n, home); } catch (e) { return e instanceof InboxError ? e.status : e; } };
    assert(rp(it.id, 0) === join(home, 'memo.md') && rp(it.id, '1') === join(dir, 'big.mp4') && rp(it.id, 2) === join(home, 'sub') && rp(it.id, 5) === join(home, 'memo.md'), 'reveal: 項目の links からパスを引く（~ も）');
    assert(rp(it.id, 3) === 404 && rp(it.id, 4) === 404 && rp(it.id, 9) === 404 && rp(it.id, '-1') === 404 && rp(it.id, '0x1') === 404 && rp('nope', 0) === 404 && rp('../x', 0) === 404, 'reveal: URL のリンク・無いファイル・links に無い番号・無い項目は断る');
    // open があるか（macOS の /usr/bin/open だけ）
    assert(revealOpener('darwin', () => true) === '/usr/bin/open' && revealOpener('darwin', () => false) === null && revealOpener('linux', () => true) === null, 'reveal: macOS で open があるときだけ');
    // オリジンの検査
    const okHosts = new Set(['127.0.0.1:7788', 'localhost:7788']);
    assert(sameOriginRequest({ origin: 'http://127.0.0.1:7788' }, okHosts) && sameOriginRequest({ origin: 'http://localhost:7788' }, okHosts) && sameOriginRequest({ referer: 'http://127.0.0.1:7788/?item=x' }, okHosts), 'reveal: この受け箱の Origin・Referer は通す');
    assert(!sameOriginRequest({}, okHosts) && !sameOriginRequest({ origin: 'null' }, okHosts) && !sameOriginRequest({ origin: 'http://evil.example' }, okHosts) && !sameOriginRequest({ origin: 'http://127.0.0.1:7789' }, okHosts)
      && !sameOriginRequest({ origin: 'http://evil.example', referer: 'http://127.0.0.1:7788/' }, okHosts) && !sameOriginRequest({ referer: 'file:///127.0.0.1:7788' }, okHosts) && !sameOriginRequest({ referer: 'garbage' }, okHosts), 'reveal: Origin・Referer が無い・null・よそ・別のポートは断る（Origin があればそれで決める）');
    // サーバー越し
    const ran = [];
    for (const [bin, flag] of [['/usr/bin/open', true], [null, false]]) {
      const server = serveInbox({ dir, port: 0, uiDir: dir, chiefs: () => [], sweepMs: 3_600_000, revealBin: bin, runReveal: (f, cb) => { ran.push(f); cb(null); }, revealLog: () => {} });
      await new Promise((r) => server.once('listening', r));
      try {
        const origin = `http://127.0.0.1:${server.address().port}`;
        const g = await (await fetch(`${origin}/api/items`)).json();
        assert(g.reveal === flag, `reveal serve: GET /api/items の reveal は ${flag}`);
        const post = (path, headers = { origin, 'content-type': 'application/json' }) => fetch(`${origin}${path}`, { method: 'POST', headers, body: '{}' }).then((r) => r.status);
        const p0 = `/api/items/${encodeURIComponent(it.id)}/links/0/reveal`;
        if (!flag) {
          assert((await post(p0)) === 404 && ran.length === 1, 'reveal serve: open の無いサーバーは断る');
          continue;
        }
        assert((await post(p0)) === 200 && ran[0] === join(home, 'memo.md'), 'reveal serve: 画面からなら項目のパスで open -R を打つ');
        ran.length = 0;
        const st = [
          await post(p0, { 'content-type': 'application/json' }),
          await post(p0, { origin: 'http://evil.example', 'content-type': 'application/json' }),
          await post(p0, { origin: 'null', 'content-type': 'application/json' }),
          await post(p0, { origin, 'content-type': 'text/plain' }),
          await post(p0, { origin, 'content-type': 'application/x-www-form-urlencoded' }),
          await post(`/api/items/${encodeURIComponent(it.id)}/links/3/reveal`),
          await post(`/api/items/${encodeURIComponent(it.id)}/links/9/reveal`),
          await post('/api/items/nope/links/0/reveal'),
          await post('/api/items/%40m%3Ax/links/0/reveal'),
          (await fetch(`${origin}${p0}`)).status,
        ];
        assert(JSON.stringify(st) === JSON.stringify([403, 403, 403, 415, 415, 404, 404, 404, 404, 405]) && ran.length === 0, `reveal serve: Origin なし・よそ・null は 403、JSON でなければ 415、links に無い・URL・無い項目は 404、GET は断る ${JSON.stringify(st)}`);
        ran.push('x'); // 次の周（open の無いサーバー）で増えないことを見る
      } finally {
        await new Promise((r) => server.close(r));
      }
    }
    // 課題リスト・タスクリストの一覧（GET /api/lists/items は serveInbox が非同期で受ける）
    {
      const seen = [];
      const C = { name: 'a', dir: '/nonexistent/chief-a' };
      const listItems = async (c, key, o) => {
        seen.push([c.dir, key, o.fresh]);
        if (key === 'issue:boom') throw new Error('こわれた');
        return { status: key === 'issue:none' ? 404 : 200, json: key === 'issue:none' ? { error: 'ない' } : { list: { id: key }, items: [{ title: 'x' }] } };
      };
      const server = serveInbox({ dir, port: 0, uiDir: dir, chiefs: () => [C], listItems, sweepMs: 3_600_000, revealBin: null });
      await new Promise((r) => server.once('listening', r));
      try {
        const origin = `http://127.0.0.1:${server.address().port}`;
        const get = async (q) => { const r = await fetch(`${origin}/api/lists/items?${q}`); return [r.status, await r.json()]; };
        const [s1, j1] = await get(`to=${encodeURIComponent(`${C.dir}/`)}&list=issue%3Agh`);
        assert(s1 === 200 && j1.items[0].title === 'x' && JSON.stringify(seen[0]) === JSON.stringify([C.dir, 'issue:gh', false]), `lists/items serve: その CoS のリストを渡して返す ${JSON.stringify([s1, j1, seen])}`);
        await get(`to=${encodeURIComponent(C.dir)}&list=task%3Atodo&fresh=1`);
        assert(seen[1][2] === true, 'lists/items serve: fresh=1 で取り直す');
        const st = [(await get('to=%2Fother&list=issue%3Agh'))[0], (await get(`to=${encodeURIComponent(C.dir)}&list=issue%3Anone`))[0], (await get(`to=${encodeURIComponent(C.dir)}&list=issue%3Aboom`))[0]];
        assert(JSON.stringify(st) === '[404,404,500]' && seen.length === 4, `lists/items serve: 知らない CoS は 404（listItems を呼ばない）・無いリストは 404・失敗は 500 ${JSON.stringify(st)}`);
      } finally {
        await new Promise((r) => server.close(r));
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function selfTestInbox(assert) {
  const throws = (fn, status) => {
    try {
      fn();
    } catch (e) {
      return e instanceof InboxError && (status === undefined || e.status === status);
    }
    return false;
  };
  const T0 = Date.parse('2026-11-25T07:12:00Z');
  const A = { name: 'cos-main', dir: '/r/main', session: 's1' };
  const B = { name: '経理IT', dir: '/r/it', session: null };
  // CoS のペイン（CLI）で打った文の指示
  {
    const skip = (t) => cliPromptSkip(t);
    assert(skip('') === 'empty' && skip(' \n ') === 'empty' && skip('/clear') === 'slash' && skip('  /chief-of-staff 動いて') === 'slash' && skip('[cos-watch] 見張りの出来事です') === 'mod'
      && skip('<task-notification>\n<task-id>x</task-id>') === 'injected' && skip('<command-name>/x</command-name>') === 'injected' && skip('はい') === null && skip('この /path を見て') === null && skip('[メモ] 直して') === null,
      'inbox cli: 置かない文（空・スラッシュコマンド・mod の差し込み・Claude Code が差し込むタグ）と置く文');
    const cdir = mkdtempSync(join(tmpdir(), 'cos-inbox-cli-selftest-'));
    try {
      const r1 = createCliMessage(cdir, { chief: A, text: '  依頼の1行目\n2行目 ', promptId: 'p1', session: 'sx' }, { nowMs: T0 });
      const r2 = createCliMessage(cdir, { chief: A, text: '依頼の1行目\n2行目', promptId: 'p1', session: 'sx' }, { nowMs: T0 + 5000 });
      assert(r1.created && !r2.created && r2.item.id === r1.item.id && listItems(cdir).items.length === 1 && r1.item.title === '依頼の1行目' && r1.item.status === 'read' && r1.item.readAt === r1.item.createdAt && r1.item.deliveredAt === r1.item.createdAt && r1.item.chief.session === 'sx',
        `inbox cli: 既読・渡し済みで置き、同じ promptId は二度置かない ${JSON.stringify(r1.item)}`);
      assert(createCliMessage(cdir, { chief: B, text: '依頼の1行目\n2行目', promptId: 'p1' }, { nowMs: T0 }).created, 'inbox cli: 宛先の CoS が違えば別の項目');
      const n1 = createCliMessage(cdir, { chief: A, text: 'id なし', session: 'sx' }, { nowMs: T0 });
      assert(n1.created && !createCliMessage(cdir, { chief: A, text: 'id なし', session: 'sx' }, { nowMs: T0 + 30_000 }).created && createCliMessage(cdir, { chief: A, text: 'id なし', session: 'sx' }, { nowMs: T0 + 61_000 }).created && createCliMessage(cdir, { chief: A, text: 'id なし', session: 'sy' }, { nowMs: T0 + 1000 }).created,
        'inbox cli: promptId が無ければ、同じセッション・同じ本文で 60 秒以内を同じものとみなす');
      const long = createCliMessage(cdir, { chief: A, text: 'あ'.repeat(MAX_MESSAGE_CHARS + 50), promptId: 'p-long' }, { nowMs: T0 });
      assert(long.created && [...long.item.body].length <= MAX_MESSAGE_CHARS && long.item.body.endsWith('（長いので途中まで）'), 'inbox cli: 長すぎる文は切って置く（断らない）');
      assert(pendingThreads(listItems(cdir).items, '/r/main', T0 + 60_000).length === 0, 'inbox cli: 何もつながっていない CLI の指示は --reply-to の付け忘れの注意に出さない');
      assert(messagesFor(listItems(cdir).items, '/r/main').length === 0 && unackedFor(listItems(cdir).items, '/r/main').length === 0 && notifyNew(r1.item, {}).length === 0, 'inbox cli: 見張りの message・未読・知らせに出ない');
      const { threadState } = threadFns();
      const cs = threadState(r1.item, []);
      assert(cs.turn === 'quiet' && cs.why === 'cli' && threadState({ ...r1.item, source: undefined }, []).why === 'none', `inbox cli: 続きがまだ無い CLI の指示は番を出さない ${JSON.stringify(cs)}`);
      const tl = createItem(cdir, { kind: 'tell', chief: A, title: '始めました', replyTo: r1.item.id });
      assert(threadState(r1.item, [tl]).turn === 'cos' && createItem(cdir, { kind: 'tell', chief: A, title: '終わりました', replyTo: r1.item.id, closes: true }).replyTo === r1.item.id, 'inbox cli: --reply-to でつなげば今までの指示と同じ（締めの報告も出せる）');
    } finally {
      rmSync(cdir, { recursive: true, force: true });
    }
  }

  // CoS のペインで貼り付けた文: 包むタグ（<pasted_content id=…>）を外して置く
  {
    const paste = (s, id = 'e7c5') => `<pasted_content id="${id}">\n${s}\n</pasted_content id="${id}">`;
    const cdir = mkdtempSync(join(tmpdir(), 'cos-inbox-paste-selftest-'));
    try {
      const put = (text, promptId) => createCliMessage(cdir, { chief: A, text, promptId }, { nowMs: T0 }).item;
      const only = put(paste('貼り付けの1行目\n\n3行目'), 'q1');
      assert(only.title === '貼り付けの1行目' && only.body === '貼り付けの1行目\n\n3行目', `inbox paste: 貼り付けだけならタグを外して中身だけ ${JSON.stringify(only)}`);
      const mixed = put(`これを見て\n\n${paste('一つ目', 'aaaa')}\n${paste('二つ目', 'bbbb')}\nお願い`, 'q2');
      assert(mixed.title === 'これを見て' && mixed.body === 'これを見て\n\n一つ目\n\n二つ目\nお願い', `inbox paste: 前後の文は残してタグだけ外す ${JSON.stringify(mixed.body)}`);
      assert(unwrapPasted(`前${paste('中')}後`) === '前\n中\n後', 'inbox paste: 行の途中のタグでも前後の文とくっつけない');
      assert(cliPromptSkip(paste('')) === 'empty' && cliPromptSkip(paste(' \n ')) === 'empty' && cliPromptSkip(`${paste('')}\n直して`) === null, 'inbox paste: 空の貼り付けだけなら置かない');
      assert(cliPromptSkip(paste('/usr/bin のログ')) === null, 'inbox paste: 貼り付けの中身が / で始まっても置く');
      const literal = '<pasted_content id="e7c5"> というタグが題に入る';
      assert(unwrapPasted(literal) === literal && unwrapPasted(paste(paste('内', 'bbbb'), 'aaaa')) === paste('内', 'bbbb'), 'inbox paste: 対になっていないタグと、貼り付けの中身のタグは残す');
    } finally {
      rmSync(cdir, { recursive: true, force: true });
    }
  }

  // 選択肢・リンク・id
  assert(JSON.stringify(parseOption('rec:おすすめどおり:B1〜B3: 全部')) === JSON.stringify({ key: 'rec', label: 'おすすめどおり', detail: 'B1〜B3: 全部' }), 'inbox: 選択肢 説明つき');
  assert(JSON.stringify(parseOption('all:全部')) === JSON.stringify({ key: 'all', label: '全部' }), 'inbox: 選択肢 説明なし');
  assert(throws(() => parseOption('全部'), 400) && throws(() => parseOption('a b:x'), 400) && throws(() => parseOption('a:'), 400), 'inbox: 選択肢の形が違えば断る');
  const l1 = parseLink('報告書=notes/report.md', '/w');
  assert(l1.label === '報告書' && l1.href === 'file:///w/notes/report.md', `inbox: リンク 相対パス ${JSON.stringify(l1)}`);
  const l2 = parseLink('PR=https://example.com/pull/1?a=b', '/w');
  assert(l2.label === 'PR' && l2.href === 'https://example.com/pull/1?a=b', `inbox: リンク URL ${JSON.stringify(l2)}`);
  const l3 = parseLink('https://example.com/x?a=b', '/w');
  assert(l3.href === 'https://example.com/x?a=b' && l3.label === l3.href, `inbox: 名前なしの URL ${JSON.stringify(l3)}`);
  assert(parseLink('/a/b.md', '/w').label === 'b.md', 'inbox: 名前なしのパス');
  assert(throws(() => parseLink('x=javascript:alert(1)', '/w'), 400), 'inbox: http・https・file 以外のリンクは断る');
  assert(chiefSlug('cos-main') === 'main' && chiefSlug('my-app') === 'my-app' && chiefSlug('経理IT') === 'it' && chiefSlug('受付') === 'cos' && chiefSlug('cos') === 'cos', 'inbox: CoS の短い名前');
  assert(/^\d{8}-\d{4}-main-0ff$/.test(makeId(T0, 'cos-main', () => 0xff / 0x1000)), `inbox: id ${makeId(T0, 'cos-main', () => 0xff / 0x1000)}`);

  // 項目を作る
  const ask = buildItem({ kind: 'ask', chief: A, worker: 'w1', title: ' どれにするか ', body: 'b', options: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B', detail: 'd' }], recommend: 'a' }, { nowMs: T0 });
  assert(ask.v === 1 && ask.status === 'open' && ask.answer === null && ask.title === 'どれにするか' && ask.freeText === true && ask.supersedes === null && ask.createdAt === '2026-11-25T07:12:00.000Z', 'inbox: ask の形');
  assert(throws(() => buildItem({ kind: 'ask', chief: A, title: 'x', options: [{ key: 'a', label: 'A' }], recommend: 'z' }), 400), 'inbox: おすすめが選択肢に無い');
  assert(throws(() => buildItem({ kind: 'ask', chief: A, title: 'x', options: [{ key: 'a', label: 'A' }, { key: 'a', label: 'B' }] }), 400), 'inbox: key が重なる');
  assert(throws(() => buildItem({ kind: 'ask', chief: A, title: 'x', freeText: false }), 400), 'inbox: 選択肢も自由記述も無い ask');
  assert(throws(() => buildItem({ kind: 'tell', chief: A, title: '' }), 400) && throws(() => buildItem({ kind: 'memo', chief: A, title: 'x' }), 400) && throws(() => buildItem({ kind: 'tell', title: 'x' }), 400), 'inbox: 題・種類・CoS が要る');
  assert(throws(() => buildItem({ kind: 'review', chief: A, title: 'x', options: [{ key: 'a', label: 'A' }] }), 400), 'inbox: 選択肢は ask だけ');
  const review = buildItem({ kind: 'review', chief: A, title: 'PR を見て' }, { nowMs: T0 + 1000 });
  const tell = buildItem({ kind: 'tell', chief: B, title: '終わりました' }, { nowMs: T0 + 2000 });
  assert(review.options === null && review.freeText === null && tell.options === null, 'inbox: review・tell は選択肢を持たない');

  // 返事
  const a1 = applyAnswer(ask, { choice: 'b', text: ' 一言 ', via: 'ui' }, 'T');
  assert(a1.status === 'answered' && a1.answer.choice === 'b' && a1.answer.text === '一言' && a1.answer.at === 'T' && a1.answer.via === 'ui' && ask.status === 'open', 'inbox: 選んで返す（元は変えない）');
  assert(applyAnswer(ask, { choice: '-', text: '別の案で' }).answer.choice === null, 'inbox: 自由記述だけで返す');
  assert(throws(() => applyAnswer(ask, { choice: 'z' }), 400) && throws(() => applyAnswer(ask, {}), 400), 'inbox: 選択肢に無い・何も無い返事は断る');
  assert(throws(() => applyAnswer({ ...ask, freeText: false }, { text: '文章' }), 400), 'inbox: 自由記述を止めた ask は選ぶだけ');
  assert(throws(() => applyAnswer(a1, { choice: 'a' }), 409), 'inbox: 返事済みには返せない');
  assert(applyAnswer(review, { choice: '承認' }).answer.choice === 'approve' && applyAnswer(review, { choice: 'reject', text: 'ここを直して' }).answer.choice === 'reject', 'inbox: 承認・差し戻し');
  assert(applyAnswer(review, { choice: 'approve', text: ' よさそう ' }).answer.text === 'よさそう', 'inbox: 承認にも一言を付けられる');
  assert(throws(() => applyAnswer(review, { choice: 'reject' }), 400) && throws(() => applyAnswer(review, { choice: 'maybe' }), 400), 'inbox: 差し戻しはコメント必須');
  assert(throws(() => applyAnswer(tell, { choice: 'a' }), 400), 'inbox: 読むだけには返事できない');

  // やること（todo）: やった（一言は任意）・できない（コメント必須）
  const todo = buildItem({ kind: 'todo', chief: A, worker: 'w1', title: 'API を有効にして試す', body: 'b' }, { nowMs: T0 + 1500 });
  assert(todo.kind === 'todo' && todo.v === 1 && todo.status === 'open' && todo.options === null && todo.recommend === null && todo.freeText === null, 'inbox: todo の形（選択肢を持たない）');
  assert(throws(() => buildItem({ kind: 'todo', chief: A, title: 'x', options: [{ key: 'a', label: 'A' }] }), 400) && throws(() => buildItem({ kind: 'toString', chief: A, title: 'x' }), 400), 'inbox: todo は選択肢を持てない・知らない種類は断る');
  const t1 = applyAnswer(todo, { choice: 'done', via: 'ui' }, 'T');
  const t2 = applyAnswer(todo, { choice: 'やった', text: ' 動きました ' }, 'T');
  assert(t1.status === 'answered' && t1.answer.choice === 'done' && t1.answer.text === null && t2.answer.choice === 'done' && t2.answer.text === '動きました' && todo.status === 'open', 'inbox: やった（一言は任意）');
  const t3 = applyAnswer(todo, { choice: 'cannot', text: '権限が無い' }, 'T');
  assert(t3.answer.choice === 'cannot' && t3.answer.text === '権限が無い' && applyAnswer(todo, { choice: 'できない', text: 'x' }).answer.choice === 'cannot', 'inbox: できない（コメント付き）');
  assert(throws(() => applyAnswer(todo, { choice: 'cannot' }), 400) && throws(() => applyAnswer(todo, { choice: 'cannot', text: '  ' }), 400), 'inbox: できないはコメント必須');
  assert(throws(() => applyAnswer(todo, {}), 400) && throws(() => applyAnswer(todo, { text: '文章だけ' }), 400) && throws(() => applyAnswer(todo, { choice: 'approve' }), 400) && throws(() => applyAnswer(todo, { choice: 'constructor' }), 400), 'inbox: todo への返事は done か cannot だけ');
  assert(throws(() => applyAnswer(t1, { choice: 'done' }), 409) && throws(() => applyRead(todo), 400) && throws(() => applyAck(todo), 400), 'inbox: 返事済みの todo には返せない・既読／ack では終わらない');
  const te = answeredEvent(t3);
  assert(te.event === 'answered' && te.kind === 'todo' && te.choice === 'cannot' && te.label === 'できない' && te.text === '権限が無い' && te.worker === 'w1' && answeredEvent(t1).label === 'やった' && answeredEvent(t1).text === undefined, `inbox: todo の出来事 ${JSON.stringify(te)}`);
  assert(answeredFor([t1, todo], '/r/main').map((x) => x.id).join() === t1.id && answeredFor([t1], '/r/it').length === 0 && answeredFor([{ ...t1, deliveredAt: 'T' }], '/r/main').length === 0, 'inbox: todo の答えは出した CoS だけを起こす・一度だけ');
  const DAY = 86400000;
  assert(isStaleItem(todo, T0 + 1500 + 3 * DAY) && isStaleItem(ask, T0 + 3 * DAY) && !isStaleItem(todo, T0 + 2 * DAY) && !isStaleItem(t1, T0 + 9 * DAY) && !isStaleItem(review, T0 + 9 * DAY) && !isStaleItem(tell, T0 + 9 * DAY), 'inbox: 何日も残った要返事・やることは赤くする');

  // cos tell の誤用（ユーザーに作業や返事を求める言い回し）: 止める・引用とコードは見ない
  const mis = (b, t = '題') => tellMisuse(t, b).filter((h) => !h.soft).length;
  const soft = (b) => tellMisuse('題', b).filter((h) => h.soft).length;
  // 実際にあった誤用の形: 「推奨」の見出しの下にユーザーが選ぶ行動が番号付きで並び、「一言ください」で締める（お願いします・してください は無い）
  const picks = '調べた結果、外からのログインは見つかりませんでした。\n\n## 推奨（急ぎではない）\n\n1. 担当の方に一言聞く\n2. 気になるならパスワードを変える\n3. 運用を担当者と決める\n\n何か頼みたいことがあれば、画面から CoS に一言ください';
  assert(mis(picks) === 2 && soft(picks) === 1 && tellMisuse('題', picks).find((h) => h.soft).line.includes('パスワードを変える'), `inbox tell: 推奨の見出し＋番号付きの行動＋一言ください は止める ${JSON.stringify(tellMisuse('題', picks))}`);
  assert(mis('推奨: 案 A') === 1 && mis('**おすすめ**\n案 B') === 1 && mis('### 次の一手') === 1 && mis('- やること: 鍵を作り直す') === 1 && mis('【判断】残すか消すか') === 1 && mis('決めてもらうこと: 期日') === 1 && mis('選んでもらう案は2つ') === 1, 'inbox tell: 行頭の 推奨・おすすめ・次の一手・やること・判断・決めて・選んで');
  assert(mis('前回の推奨どおりに直しました') === 0 && mis('やることは全部終わりました') === 0 && mis('判断の根拠は報告書にあります') === 0 && mis('3つの案から A を選んで実装しました') === 0, 'inbox tell: 行頭でない・見出しでない語は止めない');
  assert(mis('このまま残すか') === 1 && mis('- 先に B を直しますか') === 1 && mis('どちらにするか。') === 1 && mis('どうするかは来週決めます') === 0 && mis('頼みたいことがあれば画面からどうぞ') === 1 && mis('一言もらえれば進めます') === 1, 'inbox tell: 〜するか・〜しますか で終わる問い／頼みたいことがあれば・一言');
  assert(soft('1. 鍵を作り直す\n2. 設定を書き換える（5分）\n3. 再起動する。') === 1 && mis('1. 鍵を作り直す\n2. 設定を書き換える') === 0 && soft('1. 鍵を作り直す') === 0 && soft('1. 鍵を作り直した\n2. 設定を書き換えた') === 0 && soft('1. 3件\n2. 5件') === 0, 'inbox tell: 番号付きの行動の並びは注意だけ（soft）・過去形や名詞の並びは当てない');
  assert(mis('People API を有効にしてください') === 1 && mis('有効にしたら知らせて。') === 1 && mis('あなたがすること: コンソールで有効にする') === 1 && mis('試す前に API を有効にする必要があります') === 1, 'inbox tell: 作業を求める言い回しを見つける');
  assert(mis('確認をお願いします') === 1 && mis('結果を教えてください') === 1 && mis('ご確認ください') === 1 && mis('この方針で進めますか？') === 1 && mis('一度試してみて') === 1 && mis('見てほしい点が2つあります') === 1 && mis('本文', '設定をお願いします') === 1, 'inbox tell: 返事を求める言い回し・題も見る');
  assert(mis('マージしました。テストは全部通っています。\n次は B に着手します。') === 0 && mis('利用者に教えてもらった手順で直しました') === 0 && mis('3件を取り込みました（PR #12）') === 0, 'inbox tell: 普通の報告は止めない');
  assert(mis('> People API を有効にしてください\n\nと依頼されたので、有効にしました。') === 0 && mis('  > 教えてください\nに答えます') === 0, 'inbox tell: 引用（> の行）は見ない');
  assert(mis('文言を `保存してください` に変えました') === 0 && mis('```\necho "入力してください"\n```\n上のとおり直しました') === 0 && mis('~~~\nお願いします\n~~~') === 0, 'inbox tell: コードの中は見ない');
  assert(mis('ユーザーの「有効にしてください」という指示に応えました') === 0 && mis('『お願いします』の表記を直した') === 0 && mis('ボタン「保存」を押してください') === 1, 'inbox tell: 「」『』の中は見ない（外は見る）');
  assert(mis('```\nコード\n```\nこのあと確認してください\n> 引用\nもう一度お願いします') === 2 && tellMisuse('題', '有効にしてください')[0].line === '有効にしてください' && typeof tellMisuse('題', '有効にしてください')[0].phrase === 'string', 'inbox tell: 見つけた行と言い回しを返す');
  assert(TELL_REQUEST_PHRASES.every(([re, name]) => re instanceof RegExp && !re.global && typeof name === 'string'), 'inbox tell: 言い回しの一覧の形');

  // 既読・取り下げ
  const r1 = applyRead(tell, 'T');
  assert(r1.status === 'read' && r1.readAt === 'T' && applyRead(r1) === r1 && throws(() => applyRead(ask), 400), 'inbox: 既読は tell だけ・二度目は変えない');
  const w1 = applyWithdraw(ask, 'T', { supersededBy: 'n' });
  assert(w1.status === 'withdrawn' && w1.supersededBy === 'n' && throws(() => applyWithdraw(a1), 409) && throws(() => applyAnswer(w1, { choice: 'a' }), 409) && throws(() => applyRead(applyWithdraw(tell)), 409), 'inbox: 取り下げ');

  // answered の出来事: 自分の CoS の、まだ渡していない答えだけ
  const other = applyAnswer(buildItem({ kind: 'ask', chief: B, title: '他の CoS' }, { nowMs: T0 }), { text: 'はい' }, 'T2');
  const mine = [a1, other, review, { ...a1, id: 'done', deliveredAt: 'T' }, w1];
  assert(answeredFor(mine, '/r/main').map((x) => x.id).join() === a1.id, 'inbox: answered は自分の CoS の未配達の答えだけ');
  assert(answeredFor(mine, '/r/it').map((x) => x.id).join() === other.id && answeredFor(mine, '/r/none').length === 0 && answeredFor(mine, null).length === 0, 'inbox: 他の CoS の項目では起きない');
  const ev = answeredEvent(a1);
  assert(ev.event === 'answered' && ev.id === a1.id && ev.choice === 'b' && ev.label === 'B' && ev.text === '一言' && ev.worker === 'w1', `inbox: 出来事の形 ${JSON.stringify(ev)}`);
  assert(answeredEvent(applyAnswer(review, { choice: 'ng', text: 'x' })).label === '差し戻し', 'inbox: 確認依頼の出来事');

  // 並びと件数
  const old = buildItem({ kind: 'ask', chief: B, title: '古い' }, { nowMs: T0 - 5000 });
  assert(sortInbox([tell, todo, review, ask, old]).map((x) => x.title).join() === '古い,どれにするか,PR を見て,API を有効にして試す,終わりました', 'inbox: 要返事 → 確認 → やること → 読むだけ・古い順');
  assert(JSON.stringify(openCounts([ask, old, review, tell, a1, r1, todo, t1])) === JSON.stringify({ ask: 2, review: 1, todo: 1, tell: 1 }), 'inbox: 件数は未対応だけ');
  assert(overLimit([ask, old, review, tell], 3).over === false && overLimit([ask, old, review, tell], 2).over === true && overLimit([ask, old, review], 0).over === false && overLimit([ask, old, review, tell], 2).n === 3, 'inbox: 上限は ask+review+todo・0 なら見ない');
  assert(overLimit([ask, review, todo, tell], 2).n === 3 && overLimit([ask, review, todo, tell], 2).over === true && overLimit([ask, review, t1, tell], 2).n === 2, 'inbox: 終わっていない todo は返事待ちに数える');

  // 取り込み待ちの確認依頼は、同じ作業セッションに一度だけ
  const sr = { ...review, tag: 'stale-done:w1' };
  const workers = { w1: { createdAt: '2026-11-20T00:00:00Z' }, w2: { createdAt: '2026-11-20T00:00:00Z' } };
  const stale = [{ id: 'w1', ms: 1 }, { id: 'w2', ms: 1 }];
  assert(staleReviewTargets(stale, [sr], '/r/main', workers).map((x) => x.id).join() === 'w2', 'inbox: 出し済みの取り込み待ちは出さない');
  assert(staleReviewTargets(stale, [applyAnswer(sr, { choice: 'approve' })], '/r/main', workers).map((x) => x.id).join() === 'w2', 'inbox: 答えが付いた後も出し直さない');
  assert(staleReviewTargets(stale, [sr], '/r/it', workers).length === 2, 'inbox: 他の CoS が出した分は数えない');
  assert(staleReviewTargets(stale, [sr], '/r/main', { ...workers, w1: { createdAt: '2026-11-26T00:00:00Z' } }).length === 2, 'inbox: 同じ ID を立て直したら出し直す');

  // ユーザーからの指示（message）: 宛先の CoS だけ起きる・ack・読んだら二度出ない
  const m1 = buildMessage({ chief: A, text: ' デプロイの状況を教えて \n細かいことは後で ' }, { nowMs: T0 + 3000 });
  assert(m1.kind === 'message' && m1.status === 'open' && m1.title === 'デプロイの状況を教えて' && m1.body === 'デプロイの状況を教えて \n細かいことは後で' && m1.chief.dir === '/r/main' && m1.chief.session === null && m1.v === 1, `inbox: 指示の形 ${JSON.stringify(m1)}`);
  assert(messageTitle('あ'.repeat(80)).length === 61 && messageTitle('\n\n 二行目 \n') === '二行目', 'inbox: 指示の題は最初の行を縮める');
  assert(throws(() => buildMessage({ chief: A, text: '  ' }), 400) && throws(() => buildMessage({ chief: {}, text: 'x' }), 400) && throws(() => buildMessage({ chief: A, text: 'x'.repeat(MAX_MESSAGE_CHARS + 1) }), 400), 'inbox: 空・宛先なし・長すぎる指示は断る');
  const m2 = buildMessage({ chief: B, text: '経理IT 宛て' }, { nowMs: T0 + 4000 });
  assert(messagesFor([m1, m2, ask, a1], '/r/main').map((x) => x.id).join() === m1.id && messagesFor([m1, m2], '/r/it').map((x) => x.id).join() === m2.id && messagesFor([m1, m2], '/r/none').length === 0, 'inbox: message は宛先の CoS だけ起こす');
  assert(messagesFor([{ ...m1, deliveredAt: 'T' }], '/r/main').length === 0 && unackedFor([{ ...m1, deliveredAt: 'T' }, m2], '/r/main').length === 1, 'inbox: 渡した指示は二度出ない（未読としては数える）');
  const k1 = applyAck(m1, 'T');
  assert(k1.status === 'read' && k1.readAt === 'T' && applyAck(k1) === k1 && m1.status === 'open' && messagesFor([k1], '/r/main').length === 0 && unackedFor([k1], '/r/main').length === 0, 'inbox: ack で既読・二度目は変えない');
  assert(throws(() => applyAck(ask), 400) && throws(() => applyAck(tell), 400) && throws(() => applyAnswer(m1, { text: 'x' }), 400) && throws(() => applyRead(m1), 400), 'inbox: ack は指示だけ・指示には返事／既読（read）できない');
  const me = messageEvent(m1);
  assert(me.event === 'message' && me.id === m1.id && me.title === m1.title && me.text === m1.body && me.at === m1.createdAt, `inbox: 指示の出来事 ${JSON.stringify(me)}`);
  assert(answeredFor([m1, k1], '/r/main').length === 0 && JSON.stringify(openCounts([m1, ask])) === JSON.stringify({ ask: 1, review: 0, todo: 0, tell: 0 }) && overLimit([m1, m2], 1).n === 0, 'inbox: 指示は answered・ユーザーの未対応の件数に入らない');
  assert(sortInbox([m1, tell, todo, ask]).map((x) => x.kind).join() === 'ask,todo,tell,message', 'inbox: 指示は並びの最後');
  assert(buildItem({ kind: 'tell', chief: A, title: 'x', replyTo: 'm' }).replyTo === 'm' && !('replyTo' in tell), 'inbox: replyTo は付けたときだけ');

  // GitHub のリポジトリ（項目の repo）
  assert(githubRepoFromUrl('https://github.com/o-1/n.x.git') === 'o-1/n.x' && githubRepoFromUrl('git@github.com:o/n.git') === 'o/n' && githubRepoFromUrl('ssh://git@github.com/o/n') === 'o/n' && githubRepoFromUrl('https://user@github.com/o/n/') === 'o/n', 'inbox: origin の URL から owner/name');
  assert(githubRepoFromUrl('https://gitlab.com/o/n.git') === null && githubRepoFromUrl('git@example.com:o/n.git') === null && githubRepoFromUrl('https://github.com/o') === null && githubRepoFromUrl('https://github.com/o/n/x') === null && githubRepoFromUrl('') === null && githubRepoFromUrl(null) === null && githubRepoFromUrl('/local/path') === null, 'inbox: github.com 以外・読めない URL は null');
  assert(buildItem({ kind: 'tell', chief: A, title: 'x', repo: 'o/n' }).repo === 'o/n' && !('repo' in tell) && !('repo' in buildItem({ kind: 'tell', chief: A, title: 'x', repo: null })), 'inbox: repo は分かるときだけ持つ');
  assert(throws(() => buildItem({ kind: 'tell', chief: A, title: 'x', repo: 'o/n/x' }), 400) && throws(() => buildItem({ kind: 'tell', chief: A, title: 'x', repo: 'https://github.com/o/n' }), 400) && throws(() => buildItem({ kind: 'tell', chief: A, title: 'x', repo: 'o' }), 400), 'inbox: owner/name でない repo は断る');

  // CoS の記録と見張りの印
  const nowMs = Date.parse('2026-11-25T08:00:00Z');
  const rec = (sec, pid = 1) => ({ watch: { pid, startedAt: 'S', beatAt: new Date(nowMs - sec * 1000).toISOString() } });
  assert(watchAlive(rec(10), nowMs, () => true) && !watchAlive(rec(10), nowMs, () => false) && !watchAlive(rec(WATCH_BEAT_STALE_SEC + 1), nowMs, () => true) && !watchAlive({ watch: null }, nowMs, () => true) && !watchAlive({}, nowMs, () => true), 'inbox: 見張りは pid が生きていて印が新しいときだけ動いている');
  assert(chiefKey('/r/main') === chiefKey('/r/main') && chiefKey('/r/main') !== chiefKey('/r/it') && /^[0-9a-f]{16}$/.test(chiefKey('/r/main')), 'inbox: CoS の記録の鍵');
  assert(chiefsDir({ COS_CHIEFS_DIR: '/x/c' }) === '/x/c' && chiefsDir({ COS_INBOX_DIR: '/x/inbox' }) === '/x/inbox/.chiefs' && chiefsDir({}).endsWith('/.cos/chiefs'), 'inbox: CoS の記録の置き場所（受け箱を差し替えたらその中）');

  // 形の読み分け
  assert(upgradeItem(ask) === ask && throws(() => upgradeItem({ ...ask, v: 2 }), 400) && throws(() => upgradeItem({ id: 'x' }), 400) && throws(() => upgradeItem(null), 400), 'inbox: v が違う項目は読まない');

  // 知らせ
  const nc = notifyCommands(ask, 'darwin');
  assert(nc.length === 2 && nc[0][0] === 'herdr' && nc[0][1].join(' ') === 'notification show 要返事（cos-main） --body どれにするか --sound request' && nc[1][0] === 'osascript', `inbox: 知らせ ${JSON.stringify(nc)}`);
  assert(notifyCommands(review, 'linux').length === 1 && notifyNew(tell, {}).length === 0 && notifyNew(ask, { COS_INBOX_NOTIFY: '0' }).length === 0 && notifyNew(todo, { COS_INBOX_NOTIFY: '0' }).length === 0, 'inbox: tell は知らせない・止められる');
  assert(notifyCommands(todo, 'linux')[0][1].join(' ') === 'notification show やること（cos-main） --body API を有効にして試す --sound request', 'inbox: やることの知らせ');
  assert(notifyCommands({ ...ask, title: 'a"b\\c' }, 'darwin')[1][1][1].includes('"a\\"b\\\\c"'), 'inbox: 通知の文のエスケープ');
  // 受け箱の画面が通知を出せるあいだは macOS の通知を出さない・terminal-notifier があれば押すと画面のその項目が開く
  assert(notifyCommands(ask, 'darwin', { web: true }).length === 1 && notifyCommands(ask, 'darwin', { web: true })[0][0] === 'herdr', 'inbox: 画面が通知を出せるあいだは osascript を出さない');
  {
    const tnc = notifyCommands(ask, 'darwin', { tn: { bin: '/x/terminal-notifier', url: 'http://127.0.0.1:7788/?item=i1' } })[1];
    assert(tnc[0] === '/x/terminal-notifier' && tnc[1].join(' ').includes('-open http://127.0.0.1:7788/?item=i1') && tnc[1].includes('-title'), `inbox: terminal-notifier の知らせ ${JSON.stringify(tnc)}`);
    assert(binOnPath('terminal-notifier', '/a:/b', (f) => f === '/b/terminal-notifier') === '/b/terminal-notifier' && binOnPath('terminal-notifier', 'rel:/a', () => false) === null, 'inbox: PATH から探す');
    const wd = mkdtempSync(join(tmpdir(), 'cos-webnotify-'));
    try {
      const T = Date.parse('2026-12-11T10:00:00Z');
      assert(webNotifyClients(wd) === 0 && webNotifyClients(join(wd, 'none')) === 0, 'inbox: 記録が無ければ画面は通知を出せない');
      writeWebNotify(wd, { pid: 111, port: 7788, clients: 2, nowMs: T });
      writeWebNotify(wd, { pid: 222, port: 7799, clients: 1, nowMs: T });
      writeWebNotify(wd, { pid: 333, port: 7800, clients: 5, nowMs: T });
      const alive = (pid) => pid !== 333;
      assert(webNotifyClients(wd, { nowMs: T + 1000, alive }) === 3, 'inbox: 動いているサーバーぶんの、通知を出せる画面の数');
      assert(webNotifyClients(wd, { nowMs: T + (WEB_NOTIFY_STALE_SEC + 1) * 1000, alive }) === 0, 'inbox: 脈が古ければ数えない（osascript に倒す）');
      writeWebNotify(wd, { pid: 111, port: 7788, clients: 0, nowMs: T });
      clearWebNotify(wd, { pid: 222, port: 7799 });
      assert(!webNotifyActive(wd, { nowMs: T + 1000, alive }), 'inbox: 画面が閉じた・サーバーが止まった');
      writeFileSync(join(wd, '.web', 'notify-9-9.json'), 'こわれた');
      assert(webNotifyClients(wd, { nowMs: T + 1000, alive }) === 0, 'inbox: 読めない記録は数えない');
      assert(listItems(wd).items.length === 0 && listItems(wd).skipped.length === 0, 'inbox: 画面の通知の記録は項目として読まない');
      assert(postWebAlert(wd, { title: 'w1 質問', body: 'b', level: 'info', kind: 'question', worker: 'w1', chiefDir: '/c' }, { nowMs: T }) && postWebAlert(wd, { title: '古い', level: 'x' }, { nowMs: T - (WEB_ALERT_TTL_SEC + 1) * 1000 }), 'inbox: 急ぎの知らせを置く');
      const got = takeWebAlerts(wd, { nowMs: T + 500 });
      assert(got.length === 1 && got[0].title === 'w1 質問' && got[0].level === 'info' && got[0].worker === 'w1' && got[0].kind === 'question' && got[0].chiefDir === '/c', `inbox: 置いた知らせを取り出す・古いものは送らない ${JSON.stringify(got)}`);
      assert(takeWebAlerts(wd, { nowMs: T + 600 }).length === 0 && readdirSync(join(wd, '.web', 'alerts')).length === 0, 'inbox: 取り出したら消す');
    } finally {
      rmSync(wd, { recursive: true, force: true });
    }
  }

  // launchd の plist
  const pl = servicePlist({ node: '/n/bin/node', script: '/h/.claude/skills/chief-of-staff/scripts/cos.mjs', port: 7788, log: '/h/Library/Logs/cos-inbox.log', home: '/h' });
  assert(pl.includes('<string>local.cos-inbox</string>') && pl.includes('<string>/n/bin/node</string>\n    <string>/h/.claude/skills/chief-of-staff/scripts/cos.mjs</string>\n    <string>inbox</string>\n    <string>serve</string>\n    <string>--port</string>\n    <string>7788</string>'), 'inbox service: plist の起動の引数');
  assert(/<key>RunAtLoad<\/key>\s*<true\/>/.test(pl) && /<key>KeepAlive<\/key>\s*<true\/>/.test(pl) && pl.split('/h/Library/Logs/cos-inbox.log').length === 3 && !pl.includes('EnvironmentVariables'), 'inbox service: RunAtLoad・KeepAlive・ログ');
  const pl2 = servicePlist({ node: '/n/a&b/node', script: '/s', log: '/l', home: '/h', inboxDir: '/tmp/<x>' });
  assert(pl2.includes('/n/a&amp;b/node') && pl2.includes('<key>COS_INBOX_DIR</key>\n    <string>/tmp/&lt;x&gt;</string>'), 'inbox service: XML のエスケープ・受け箱の差し替え');
  assert(servicePath('/a:rel::.:/b&c:/a') === '/a:/b&c' && servicePath('') === '' && servicePath(undefined) === '', 'inbox service: PATH は絶対パスだけ・重複なし');
  const pl3 = servicePlist({ node: '/n', script: '/s', log: '/l', home: '/h', pathEnv: '/a:rel:/b&c:/a' });
  assert(pl3.includes('<key>EnvironmentVariables</key>\n  <dict>\n    <key>PATH</key>\n    <string>/a:/b&amp;c</string>\n  </dict>') && !pl3.includes('COS_INBOX_DIR'), 'inbox service: PATH を入れる');
  const pl4 = servicePlist({ node: '/n', script: '/s', log: '/l', home: '/h', pathEnv: '/a', inboxDir: '/x' });
  assert(pl4.includes('<dict>\n    <key>PATH</key>\n    <string>/a</string>\n    <key>COS_INBOX_DIR</key>\n    <string>/x</string>\n  </dict>'), 'inbox service: PATH と受け箱の差し替えを両方入れる');
  assert(nodeOnPath('rel:/a:/b', (f) => f === '/b/node') === '/b/node' && nodeOnPath('/a', () => false) === null && nodeOnPath('', () => true) === null, 'inbox service: PATH の node');

  // 置き場所（一時ディレクトリ）: 作る・置き換える・答える・既読・取り下げ・API
  const dir = mkdtempSync(join(tmpdir(), 'cos-inbox-selftest-'));
  assert(readAllowedHosts(dir).length === 0, 'inbox: .allowed-hosts が無ければ 127.0.0.1 と localhost だけ');
  writeFileSync(join(dir, '.allowed-hosts'), '# コメント\nmac.example.ts.net  # 末尾のコメント\n\n');
  assert(JSON.stringify(readAllowedHosts(dir)) === '["mac.example.ts.net"]', 'inbox: .allowed-hosts は1行1つ・# から後と空行を無視');
  rmSync(join(dir, '.allowed-hosts'));
  try {
    const q1 = createItem(dir, { kind: 'ask', chief: { ...A, dir }, title: 'Q1', options: [{ key: 'y', label: 'はい' }, { key: 'n', label: 'いいえ' }] });
    const q2 = createItem(dir, { kind: 'ask', chief: { ...A, dir }, title: 'Q1 改', options: [{ key: 'y', label: 'はい' }], supersedes: q1.id });
    assert(getItem(dir, q1.id).status === 'withdrawn' && getItem(dir, q1.id).supersededBy === q2.id && getItem(dir, q2.id).supersedes === q1.id, 'inbox: supersedes で前の項目は取り下げ');
    assert(throws(() => createItem(dir, { kind: 'ask', chief: { ...A, dir }, title: 'x', supersedes: q1.id }), 409), 'inbox: 済んだ項目は置き換えられない');
    assert(throws(() => createItem(dir, { kind: 'ask', chief: B, title: 'x', supersedes: q2.id }), 400) && getItem(dir, q2.id).status === 'open', 'inbox: 他の CoS の項目は置き換えられない');
    assert(throws(() => createItem(dir, { kind: 'ask', chief: A, title: 'x', supersedes: 'nope' }), 404), 'inbox: 無い項目は置き換えられない');
    assert(listItems(dir).items.length === 2, 'inbox: 失敗した作成は何も残さない');
    const rv = createItem(dir, { kind: 'review', chief: { ...A, dir }, title: 'R1', links: [{ label: 'メモ', href: pathToFileURL(join(dir, 'memo.txt')).href }, { label: 'PR', href: 'https://example.com/1' }] });
    const tl = createItem(dir, { kind: 'tell', chief: B, title: 'T1' });
    const ot = createItem(dir, { kind: 'ask', chief: B, title: '他の CoS の問い' });
    writeFileSync(join(dir, 'memo.txt'), 'メモの中身');
    writeFileSync(join(dir, 'fig.HTML'), '<!doctype html><p>図</p>');
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x80, 0xfe]);
    writeFileSync(join(dir, 'shot.JPG'), jpg);
    const hv = createItem(dir, { kind: 'tell', chief: B, title: 'H1', links: [{ label: '説明', href: pathToFileURL(join(dir, 'fig.HTML')).href }, { label: 'メモ', href: pathToFileURL(join(dir, 'memo.txt')).href }, { label: '写真', href: pathToFileURL(join(dir, 'shot.JPG')).href }] });
    const hr = handleApi(dir, 'GET', `/api/items/${hv.id}/links/0`);
    const hp = handleApi(dir, 'GET', `/api/items/${hv.id}/links/1`);
    assert(hr.status === 200 && hr.type.startsWith('text/html') && hr.text.includes('<p>図</p>') && hr.headers['Content-Security-Policy'] === LINK_HTML_CSP && /^sandbox /.test(LINK_HTML_CSP) && LINK_HTML_CSP.includes('allow-scripts') && !LINK_HTML_CSP.includes('allow-same-origin'), 'inbox API: 手元の .html は sandbox 付きの HTML で出す（受け箱のオリジンでは動かさない）');
    assert(hp.type.startsWith('text/plain') && hp.headers === undefined, 'inbox API: .html 以外のファイルはテキストのまま');
    const ir = handleApi(dir, 'GET', `/api/items/${hv.id}/links/2`);
    assert(ir.status === 200 && ir.type === 'image/jpeg' && Buffer.isBuffer(ir.text) && ir.text.equals(jpg), 'inbox API: 手元の写真はバイナリのまま画像として出す');
    withdrawItem(dir, hv.id);
    writeFileSync(join(dir, 'broken.json'), '{');
    writeFileSync(join(dir, 'future.json'), JSON.stringify({ v: 99, id: 'future' }));
    const ls = listItems(dir);
    assert(ls.items.length === 6 && ls.skipped.length === 2, `inbox: 壊れた・読めない版のファイルは飛ばす ${ls.items.length}/${ls.skipped.length}`);
    assert(throws(() => getItem(dir, '../x'), 404) && throws(() => getItem(dir, 'nope'), 404), 'inbox: 無い id');

    const api = (m, p, o) => handleApi(dir, m, p, o);
    const all = api('GET', '/api/items').json;
    assert(all.v === 1 && all.items.length === 6 && all.skipped === 2 && JSON.stringify(all.counts) === JSON.stringify({ ask: 2, review: 1, todo: 0, tell: 1 }) && all.waiting === 3 && all.staleAskDays === 3, `inbox API: 一覧 ${JSON.stringify(all.counts)}`);
    assert(all.items.map((x) => x.status).join() === 'open,open,open,open,withdrawn,withdrawn' && all.items[0].kind === 'ask' && all.items[2].kind === 'review' && all.items[3].kind === 'tell', 'inbox API: 未対応を並び順で先に');
    assert(all.chiefs.join() === 'cos-main,経理IT' && api('GET', '/api/items', { query: new URLSearchParams('status=open') }).json.items.length === 4, 'inbox API: CoS の名前・未対応だけ');
    const pv = api('GET', `/api/items/${rv.id}`).json;
    assert(pv.links[0].url === `/api/items/${rv.id}/links/0` && pv.links[1].url === 'https://example.com/1', 'inbox API: 手元のファイルのリンクは API 経由');
    assert(api('GET', `/api/items/${rv.id}/links/0`).text === 'メモの中身' && api('GET', `/api/items/${rv.id}/links/1`).status === 404 && api('GET', `/api/items/${rv.id}/links/9`).status === 404, 'inbox API: リンクのファイル');
    assert(api('POST', `/api/items/${q2.id}/answer`, { body: { choice: 'zzz' } }).status === 400 && getItem(dir, q2.id).status === 'open', 'inbox API: 選択肢に無い返事は 400');
    const ans = api('POST', `/api/items/${q2.id}/answer`, { body: { choice: 'y', text: 'お願いします' } });
    assert(ans.status === 200 && ans.json.status === 'answered' && ans.json.answer.via === 'ui' && getItem(dir, q2.id).answer.choice === 'y', 'inbox API: 返事');
    assert(api('POST', `/api/items/${q2.id}/answer`, { body: { choice: 'y' } }).status === 409, 'inbox API: 二度目の返事は 409');
    assert(api('POST', `/api/items/${rv.id}/answer`, { body: { choice: 'reject' } }).status === 400 && api('POST', `/api/items/${rv.id}/answer`, { body: { choice: 'reject', text: '直して' } }).json.answer.choice === 'reject', 'inbox API: 差し戻し');
    assert(api('POST', `/api/items/${tl.id}/read`).json.status === 'read' && api('POST', `/api/items/${tl.id}/read`).status === 200 && api('POST', `/api/items/${ot.id}/read`).status === 400, 'inbox API: 既読');
    assert(api('GET', '/api/items/nope').status === 404 && api('GET', '/api/nope').status === 404 && api('DELETE', `/api/items/${ot.id}`).status === 405 && api('POST', '/api/items/nope/answer', { body: {} }).status === 404, 'inbox API: 無いもの');

    // 見張りが拾う答え: 自分の CoS の分だけ・渡したら二度出ない
    answerItem(dir, ot.id, { text: '他の CoS への返事' });
    const got = answeredFor(listItems(dir).items, dir).map((x) => x.id).sort().join();
    assert(got === [q2.id, rv.id].sort().join(), `inbox: 見張りが拾うのは自分の CoS の答え ${got}`);
    markDelivered(dir, [q2.id, rv.id]);
    assert(answeredFor(listItems(dir).items, dir).length === 0 && answeredFor(listItems(dir).items, '/r/it').length === 1, 'inbox: 渡した答えは二度出ない・他の CoS の答えは残る');
    assert(throws(() => withdrawItem(dir, q2.id), 409), 'inbox: 返事済みは取り下げられない');
    const w2 = createItem(dir, { kind: 'ask', chief: { ...A, dir }, title: '取り下げる問い' });
    assert(throws(() => withdrawItem(dir, w2.id, { chiefDir: '/r/it' }), 400) && withdrawItem(dir, w2.id, { chiefDir: dir }).status === 'withdrawn', 'inbox: 取り下げは自分の CoS の項目だけ');
    assert(api('POST', `/api/items/${w2.id}/answer`, { body: { text: 'x' } }).status === 409, 'inbox API: 取り下げた項目には返せない');

    // やること（todo）: 一覧の並びと件数・画面の API で返す・出した CoS の見張りだけが拾う
    const td1 = createItem(dir, { kind: 'todo', chief: { ...A, dir }, title: 'やること1' });
    const td2 = createItem(dir, { kind: 'todo', chief: B, title: '他の CoS のやること' });
    const tl2 = createItem(dir, { kind: 'tell', chief: B, title: 'T2' });
    const lt = api('GET', '/api/items').json;
    assert(lt.counts.todo === 2 && lt.counts.tell === 1 && lt.waiting === 2 && lt.items.filter((x) => x.status === 'open').map((x) => x.kind).join() === 'todo,todo,tell', `inbox API: やることは読むだけの前・返事待ちに数える ${JSON.stringify(lt.counts)}`);
    assert(api('POST', `/api/items/${td1.id}/read`).status === 400 && getItem(dir, td1.id).status === 'open', 'inbox API: やることは既読では終わらない');
    assert(api('POST', `/api/items/${td1.id}/answer`, { body: { choice: 'cannot' } }).status === 400 && api('POST', `/api/items/${td1.id}/answer`, { body: { text: '文章だけ' } }).status === 400 && api('POST', `/api/items/${td1.id}/answer`, { body: { choice: 'approve' } }).status === 400 && getItem(dir, td1.id).status === 'open', 'inbox API: できないはコメント必須・done か cannot だけ');
    const ta = api('POST', `/api/items/${td1.id}/answer`, { body: { choice: 'done', text: '有効にして、取得できた' } });
    assert(ta.status === 200 && ta.json.status === 'answered' && ta.json.answer.choice === 'done' && ta.json.answer.text === '有効にして、取得できた' && ta.json.answer.via === 'ui' && api('POST', `/api/items/${td1.id}/answer`, { body: { choice: 'done' } }).status === 409, 'inbox API: やった（一言つき）・二度目は 409');
    assert(answeredFor(listItems(dir).items, dir).map((x) => x.id).join() === td1.id && !answeredFor(listItems(dir).items, '/r/it').some((x) => x.id === td1.id), 'inbox: やることの答えは出した CoS の見張りだけが拾う');
    assert(answerItem(dir, td2.id, { choice: 'cannot', text: '権限が無い', via: 'cli' }).answer.choice === 'cannot' && answeredFor(listItems(dir).items, '/r/it').some((x) => x.id === td2.id) && !answeredFor(listItems(dir).items, dir).some((x) => x.id === td2.id), 'inbox: 他の CoS のやることでは起きない');
    markDelivered(dir, [td1.id]);
    assert(answeredFor(listItems(dir).items, dir).length === 0 && api('GET', '/api/items').json.waiting === 0, 'inbox: 渡したやることの答えは二度出ない・終われば返事待ちから外れる');
    readItem(dir, tl2.id);

    // CoS の記録（一時ディレクトリ）: 書く・書き足す・見張りの印・消えたディレクトリは出さない
    const cdir = join(dir, '.chiefs');
    const dA = join(dir, 'repo-a');
    const dB = join(dir, 'repo-b');
    mkdirSync(dA);
    mkdirSync(dB);
    noteChief(cdir, { name: 'cos-a', dir: dA }, { stateDir: '/s/a', retroIntervalDays: 7, via: 'ask' });
    noteChief(cdir, { name: 'cos-b', dir: dB }, { stateDir: '/s/b', watch: { pid: process.pid, startedAt: 'S', beatAt: new Date().toISOString() } });
    noteChief(cdir, { name: 'gone', dir: join(dir, 'no-such') }, {});
    noteChief(cdir, { name: 'cos-a', dir: dA }, { via: 'watch' });
    writeFileSync(join(cdir, 'broken.json'), '{');
    const cs = listChiefs(cdir);
    assert(cs.map((c) => c.name).join() === 'cos-a,cos-b' && cs[0].stateDir === '/s/a' && cs[0].retroIntervalDays === 7 && cs[0].watch.alive === false && cs[1].watch.alive === true && cs[1].watch.since === 'S', `inbox: CoS の記録 ${JSON.stringify(cs)}`);
    noteChief(cdir, { name: 'cos-b', dir: dB }, (r) => ({ ...r, watch: null, watchEndedAt: 'E' }));
    assert(listChiefs(cdir)[1].watch.alive === false && listChiefs(cdir)[1].watch.lastAt === 'E' && listChiefs(join(dir, 'none')).length === 0, 'inbox: 見張りが終わった印');
    assert(noteChief(join(dir, 'memo.txt', 'x'), { name: 'n', dir: dA }) === null, 'inbox: 記録に失敗しても投げない');

    // 指示の API: 作る → 宛先の CoS の見張りだけが拾う → ack → 返事（reply-to）
    const capi = (m, p, o = {}) => handleApi(dir, m, p, { ...o, chiefs: () => listChiefs(cdir), chiefStatus: (c) => (c.name === 'cos-b' ? (() => { throw new Error('台帳が壊れている'); })() : { workers: [{ id: 'w1' }], retro: { due: false } }) });
    assert(capi('POST', '/api/messages', { body: { to: '/nope', text: 'x' } }).status === 400 && capi('POST', '/api/messages', { body: { to: dA, text: ' ' } }).status === 400 && capi('POST', '/api/messages', { body: {} }).status === 400 && capi('GET', '/api/messages').status === 405, 'inbox API: 宛先が無い・空の指示は断る');
    const before = listItems(dir).items.length;
    const pm = capi('POST', '/api/messages', { body: { to: dA, text: 'A への指示\n2行目' } });
    assert(pm.status === 200 && pm.json.kind === 'message' && pm.json.chief.name === 'cos-a' && pm.json.status === 'open' && pm.json.title === 'A への指示' && listItems(dir).items.length === before + 1, `inbox API: 指示を作る ${JSON.stringify(pm.json)}`);
    const mid = pm.json.id;
    assert(messagesFor(listItems(dir).items, dA).map((x) => x.id).join() === mid && messagesFor(listItems(dir).items, dB).length === 0 && messagesFor(listItems(dir).items, dir).length === 0, 'inbox: 指示は宛先の CoS の見張りだけが拾う');
    const ch = capi('GET', '/api/chiefs').json;
    assert(ch.chiefs.length === 2 && ch.chiefs[0].unread === 1 && ch.chiefs[1].unread === 0 && ch.chiefs[0].workers[0].id === 'w1' && ch.chiefs[0].error === null && ch.chiefs[1].error === '台帳が壊れている' && ch.chiefs[1].workers.length === 0 && !('stateDir' in ch.chiefs[0]), `inbox API: CoS の状況 ${JSON.stringify(ch)}`);
    assert(handleApi(dir, 'GET', '/api/chiefs', { chiefs: () => listChiefs(cdir) }).json.chiefs[0].retro === null, 'inbox API: 状況を作る関数が無ければ名前と見張りだけ');
    {
      // 状況を作る関数には受け箱の項目を渡す（CoS の報告待ちを決めるため）
      let got = null;
      handleApi(dir, 'GET', '/api/chiefs', { chiefs: () => listChiefs(cdir), chiefStatus: (c, o) => { got = o; return {}; } });
      assert(Array.isArray(got?.items) && got.items.length === listItems(dir).items.length, 'inbox API: 状況を作る関数に受け箱の項目を渡す');
      // 報告書の全文: reportFile が返すファイルだけ
      const rf = join(dir, 'report-w1.md');
      writeFileSync(rf, '# 報告書 w1\n\n状態: 完了\n');
      const ropt = { chiefs: () => listChiefs(cdir), reportFile: (c, id) => (sameDir(c.dir, dA) && id === 'w1' ? rf : null) };
      const rget = (q) => handleApi(dir, 'GET', '/api/chiefs/report', { ...ropt, query: new URLSearchParams(q) });
      const ok = rget({ to: dA, worker: 'w1' });
      assert(ok.status === 200 && ok.text.includes('状態: 完了') && ok.type.startsWith('text/plain'), 'inbox API: 作業セッションの報告書の全文');
      assert(rget({ to: dA, worker: 'w2' }).status === 404 && rget({ to: dB, worker: 'w1' }).status === 404 && rget({ to: '/nope', worker: 'w1' }).status === 404
        && handleApi(dir, 'GET', '/api/chiefs/report', { chiefs: () => listChiefs(cdir), query: new URLSearchParams({ to: dA, worker: 'w1' }) }).status === 404
        && handleApi(dir, 'POST', '/api/chiefs/report', { ...ropt, query: new URLSearchParams({ to: dA, worker: 'w1' }) }).status === 405, 'inbox API: 台帳に無い報告書・知らない CoS・reportFile なしは 404、POST は 405');
    }
    assert(api('GET', '/api/items').json.unreadMessages === 1 && JSON.stringify(api('GET', '/api/items').json.counts) === JSON.stringify(openCounts(listItems(dir).items)), 'inbox API: 未読の指示の件数');
    markDelivered(dir, [mid]);
    assert(messagesFor(listItems(dir).items, dA).length === 0 && getItem(dir, mid).status === 'open', 'inbox: 渡した指示は二度出ない（既読は ack まで付かない）');
    assert(api('POST', `/api/items/${mid}/answer`, { body: { text: 'x' } }).status === 400 && api('POST', `/api/items/${mid}/read`).status === 400, 'inbox API: 指示には画面から返事・既読できない');
    assert(throws(() => ackItem(dir, mid, { chiefDir: dB }), 400) && getItem(dir, mid).status === 'open', 'inbox: 他の CoS 宛ての指示は ack できない');
    assert(ackItem(dir, mid, { chiefDir: dA }).status === 'read' && ackItem(dir, mid).status === 'read' && capi('GET', '/api/chiefs').json.chiefs[0].unread === 0 && throws(() => ackItem(dir, q2.id), 400), 'inbox: ack（二度目も通る・指示でなければ断る）');
    const rp = createItem(dir, { kind: 'tell', chief: { name: 'cos-a', dir: dA }, title: '返事', replyTo: mid });
    assert(getItem(dir, rp.id).replyTo === mid && api('GET', `/api/items/${rp.id}`).json.replyTo === mid, 'inbox: 返事から元の指示をたどれる');
    assert(throws(() => createItem(dir, { kind: 'tell', chief: { name: 'cos-b', dir: dB }, title: 'x', replyTo: mid }), 400) && throws(() => createItem(dir, { kind: 'tell', chief: { name: 'cos-a', dir: dA }, title: 'x', replyTo: q2.id }), 400) && throws(() => createItem(dir, { kind: 'tell', chief: { name: 'cos-a', dir: dA }, title: 'x', replyTo: 'nope' }), 404), 'inbox: reply-to は自分宛ての指示だけ');
    const pm2 = capi('POST', '/api/messages', { body: { to: dA, text: '未読のまま返事される指示' } }).json;
    createItem(dir, { kind: 'ask', chief: { name: 'cos-a', dir: dA }, title: '聞き返し', replyTo: pm2.id });
    assert(getItem(dir, pm2.id).status === 'read', 'inbox: 返事を出したら元の指示は既読になる');

    // 画像を貼った指示: 中身で種類を確かめ、<受け箱>/files/<id>/ に書き、項目に絶対パスを持たせる
    {
      const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16, 1)]);
      const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(8)]);
      assert(sniffImage(png) === 'image/png' && sniffImage(webp) === 'image/webp' && sniffImage(Buffer.from('GIF89a......')) === 'image/gif' && sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])) === 'image/jpeg' && sniffImage(Buffer.from('<svg xmlns="x"></svg>')) === null, 'inbox 画像: 中身で種類を決める（svg は通さない）');
      const im = capi('POST', '/api/messages', { body: { to: dA, text: 'この画面を見て', images: [{ name: 'a.png', data: `data:image/png;base64,${png.toString('base64')}` }, { name: 'b', data: webp.toString('base64') }] } });
      const ip = im.json.images || [];
      assert(im.status === 200 && ip.length === 2 && ip[0].path === join(resolve(dir), 'files', im.json.id, '1.png') && ip[1].path.endsWith('/2.webp') && ip[0].type === 'image/png' && ip[0].size === png.length && ip[0].name === 'a.png' && readFileSync(ip[0].path).equals(png) && ip[0].url === `/api/items/${im.json.id}/images/0`, `inbox 画像: 指示に付けて保存する ${JSON.stringify(ip)}`);
      assert(getItem(dir, im.json.id).images[0].path === ip[0].path && messageEvent(getItem(dir, im.json.id)).images.join() === ip.map((x) => x.path).join(), 'inbox 画像: 項目と見張りの出来事に絶対パス');
      const g = api('GET', `/api/items/${im.json.id}/images/1`);
      assert(g.status === 200 && g.type === 'image/webp' && Buffer.from(g.text).equals(webp) && api('GET', `/api/items/${im.json.id}/images/5`).status === 404 && api('GET', `/api/items/${mid}/images/0`).status === 404, 'inbox 画像: API で画像を出す（無いものは 404）');
      const only = capi('POST', '/api/messages', { body: { to: dA, text: ' ', images: [{ data: png.toString('base64') }] } });
      assert(only.status === 200 && only.json.body === '（画像 1 枚）' && only.json.images.length === 1, 'inbox 画像: 画像だけでも送れる');
      const n0 = listItems(dir).items.length;
      const bad = (images) => capi('POST', '/api/messages', { body: { to: dA, text: 'x', images } }).status;
      assert(bad([{ data: Buffer.from('<svg></svg>xxxxxx').toString('base64') }]) === 400 && bad(Array(MAX_IMAGES + 1).fill({ data: png.toString('base64') })) === 400 && bad([{ data: '!!' }]) === 400 && bad('x') === 400 && listItems(dir).items.length === n0, 'inbox 画像: 種類・枚数・形が違えば断る（項目を作らない）');
      assert(throws(() => decodeImages([{ data: Buffer.concat([png, Buffer.alloc(MAX_IMAGE_BYTES)]).toString('base64') }]), 400), 'inbox 画像: 1枚の大きさの上限');
      // 置き場所の外を指す images は出さない（項目を手で書き換えられても）
      writeItem(dir, { ...getItem(dir, im.json.id), images: [{ path: join(dir, '..', 'secret.png'), type: 'image/png' }] });
      assert(api('GET', `/api/items/${im.json.id}/images/0`).status === 404, 'inbox 画像: files の外のパスは出さない');
      // 答えに添えた画像: <受け箱>/files/<項目の id>/answer-<n>.<拡張子>。answer.images と answered の出来事に絶対パス
      const at1 = createItem(dir, { kind: 'todo', chief: { name: 'cos-a', dir: dA }, title: '設定を変える' });
      const aa = api('POST', `/api/items/${at1.id}/answer`, { body: { choice: 'done', text: 'これで合ってる？', images: [{ name: 'shot.png', data: `data:image/png;base64,${png.toString('base64')}` }] } });
      const ai = aa.json.answer?.images || [];
      assert(aa.status === 200 && ai.length === 1 && ai[0].path === join(resolve(dir), 'files', at1.id, 'answer-1.png') && readFileSync(ai[0].path).equals(png) && ai[0].name === 'shot.png' && ai[0].url === `/api/items/${at1.id}/answer-images/0` && !getItem(dir, at1.id).answer.images[0].url, `inbox 答えの画像: 保存して answer.images に持たせる ${JSON.stringify(ai)}`);
      assert(answeredEvent(getItem(dir, at1.id)).images.join() === ai[0].path && !answeredEvent(getItem(dir, q2.id)).images, 'inbox 答えの画像: answered の出来事に絶対パス（画像の無い答えには付けない）');
      const ag = api('GET', `/api/items/${at1.id}/answer-images/0`);
      assert(ag.status === 200 && ag.type === 'image/png' && Buffer.from(ag.text).equals(png) && api('GET', `/api/items/${at1.id}/answer-images/1`).status === 404 && api('GET', `/api/items/${at1.id}/images/0`).status === 404, 'inbox 答えの画像: API で出す（指示の画像とは別の道）');
      // 自由記述の要返事は画像だけでも返せる。断られた答え（差し戻しに文なし・種類違い）は画像を書かない
      const af = createItem(dir, { kind: 'ask', chief: { name: 'cos-a', dir: dA }, title: 'どう見える？', freeText: true });
      const afa = api('POST', `/api/items/${af.id}/answer`, { body: { text: ' ', images: [{ data: webp.toString('base64') }] } });
      assert(afa.status === 200 && afa.json.answer.text === null && afa.json.answer.images[0].path.endsWith(`/${af.id}/answer-1.webp`), 'inbox 答えの画像: 自由記述の要返事は画像だけで返せる');
      const ar = createItem(dir, { kind: 'review', chief: { name: 'cos-a', dir: dA }, title: '見て' });
      assert(api('POST', `/api/items/${ar.id}/answer`, { body: { choice: 'reject', images: [{ data: png.toString('base64') }] } }).status === 400 && api('POST', `/api/items/${ar.id}/answer`, { body: { choice: 'approve', images: [{ data: Buffer.from('<svg></svg>xxxxxx').toString('base64') }] } }).status === 400 && getItem(dir, ar.id).status === 'open' && !existsSync(join(dir, 'files', ar.id)), 'inbox 答えの画像: 差し戻しは画像があっても文が要る・断られたら書かない');
    }

    // 作業セッションの質問のカード（inbox-ui/wq.js。画面と同じ関数を読んで試す）: 出る → 答えを送る → CoS が ask を出したら消える
    {
      const workerQuestions = new Function(`${readFileSync(fileURLToPath(new URL('../inbox-ui/wq.js', import.meta.url)), 'utf8')}\nreturn workerQuestions;`)();
      const t0 = new Date(Date.now() - 60000).toISOString();
      const [rA, rB] = ['cos-a', 'cos-b'].map((n) => listChiefs(cdir).find((c) => c.name === n).dir); // GET /api/chiefs と同じ dir（項目の chief.dir もこれ）
      const chs = (since = t0) => [
        { name: 'cos-a', dir: `${rA}/`, workers: [{ id: 'wq1', label: '色決め', report: '質問', reportUpdated: since, question: '青か緑か（推奨 青）' }, { id: 'wq2', report: '進行中' }, { id: 'wq3', report: '完了' }] },
        { name: 'cos-b', dir: rB, workers: [{ id: 'wq1', report: '質問', reportUpdated: since, question: null }] },
      ];
      const wqOf = (since) => workerQuestions(chs(since), listItems(dir).items);
      let q = wqOf();
      assert(q.map((x) => `${x.chief.name}/${x.worker.id}`).join() === 'cos-a/wq1,cos-b/wq1' && q[0].question === '青か緑か（推奨 青）' && q[0].since === t0 && !q[0].answered && q[0].answers.length === 0 && q[0].id !== q[1].id, `inbox wq: 報告書が「質問」で、CoS が受け箱に出していなければカードを出す ${JSON.stringify(q.map((x) => x.id))}`);
      assert(capi('POST', '/api/messages', { body: { to: dA, text: '青で', worker: '../x' } }).status === 400, 'inbox wq: 作業セッションの ID が不正なら断る');
      const ans = capi('POST', '/api/messages', { body: { to: dA, text: ' 青で \n理由は見やすさ', worker: 'wq1' } });
      assert(ans.status === 200 && ans.json.kind === 'message' && ans.json.worker === 'wq1' && ans.json.body === '作業セッション wq1 の質問への答え: 青で \n理由は見やすさ' && ans.json.title.startsWith('作業セッション wq1 の質問への答え: 青で') && messagesFor(listItems(dir).items, dA).some((x) => x.id === ans.json.id), `inbox wq: 答えは worker 付きの指示（本文の先頭に誰の質問への答えか）として CoS に届く ${JSON.stringify(ans.json)}`);
      q = wqOf();
      assert(q[0].answered && q[0].answers.map((x) => x.id).join() === ans.json.id && q[0].answers[0].status === 'open' && !q[1].answered, 'inbox wq: 答えを送ったら、その CoS のカードだけ「送った」（別の CoS の同じ ID は別）');
      ackItem(dir, ans.json.id, { chiefDir: dA });
      assert(wqOf()[0].answers[0].status === 'read', 'inbox wq: CoS が読んだら answers の状態が read');
      assert(!wqOf(new Date(Date.now() + 60000).toISOString())[0].answered, 'inbox wq: 前の質問（止まった時刻より前）への答えは数えない');
      createItem(dir, { kind: 'tell', chief: { name: 'cos-a', dir: rA }, worker: 'wq1', title: '進めています' });
      assert(wqOf().length === 2, 'inbox wq: 読むだけの項目では消えない');
      const ca = createItem(dir, { kind: 'ask', chief: { name: 'cos-a', dir: rA }, worker: 'wq1', title: '色は青か緑か', options: [{ key: 'b', label: '青' }, { key: 'g', label: '緑' }] });
      q = wqOf();
      assert(q.map((x) => `${x.chief.name}/${x.worker.id}`).join() === 'cos-b/wq1', 'inbox wq: CoS が cos ask --worker で出したら、自動のカードは消える（二重にしない）');
      answerItem(dir, ca.id, { choice: 'b', text: null });
      assert(wqOf().length === 1 && wqOf(new Date(Date.now() + 60000).toISOString()).length === 2, 'inbox wq: CoS の要返事に答えた後も、同じ質問のカードは戻らない（次の質問では出る）');
      assert(workerQuestions([{ name: 'cos-a', dir: rA, workers: [{ id: 'wq9', report: '質問' }] }], []).length === 1 && workerQuestions(null, null).length === 0, 'inbox wq: 止まった時刻が無くても出す・状況が無ければ空');
    }

    // スレッド: 指示 → tell（開始）→ 作業セッションの件として ask。前の tell は既読になり、画面の組み立てで1つにまとまる
    {
      const cA = { name: 'cos-a', dir: dA };
      const tm = capi('POST', '/api/messages', { body: { to: dA, text: 'ここ1ヶ月の動きも調べられる？' } }).json;
      const now0 = Date.parse(tm.createdAt);
      assert(pendingThreads(listItems(dir).items, dA, now0).every((m) => m.id !== tm.id), 'inbox thread: 未読の指示は注意の対象にしない（まだ読んでいない）');
      ackItem(dir, tm.id, { chiefDir: dA });
      assert(pendingThreads(listItems(dir).items, dA, now0)[0].id === tm.id && pendingThreads(listItems(dir).items, dB, now0).length === 0, 'inbox thread: ack 済みで返事の無い指示は続きが出そう（宛先の CoS だけ）');
      const st = createItem(dir, { kind: 'tell', chief: cA, title: '調査を始めました', replyTo: tm.id });
      assert(pendingThreads(listItems(dir).items, dA, now0)[0].id === tm.id, 'inbox thread: 返事が tell だけならまだ続きが出そう');
      const hint = threadHint(listItems(dir).items, dA, 'この項目', now0);
      assert(hint.includes(tm.id) && hint.includes('--reply-to') && hint.includes('ここ1ヶ月の動きも調べられる？') && threadHint(listItems(dir).items, dB, 'この項目', now0) === null, `inbox thread: 付け忘れの注意 ${hint}`);
      assert(pendingThreads(listItems(dir).items, dA, now0 + THREAD_HINT_HOURS * 3600000 + 1).every((m) => m.id !== tm.id), 'inbox thread: 24 時間を過ぎた指示は注意しない');
      assert(replyTarget(dir, tm.id, dA).id === tm.id && throws(() => replyTarget(dir, tm.id, dB), 400) && throws(() => replyTarget(dir, st.id, dA), 400) && throws(() => replyTarget(dir, 'nope', dA), 404), 'inbox thread: reply-to に書けるのは自分宛ての指示だけ');
      const res = createItem(dir, { kind: 'ask', chief: cA, worker: 'w9', title: '調査結果', replyTo: tm.id, options: [{ key: 'a', label: 'A' }] });
      const st2 = getItem(dir, st.id);
      assert(st2.status === 'read' && st2.readVia === 'thread' && st2.readAt === res.createdAt, 'inbox thread: 続きが出たら、同じ指示への前の tell は既読になる');
      assert(pendingThreads(listItems(dir).items, dA, now0).every((m) => m.id !== tm.id), 'inbox thread: 要返事が reply-to 付きで出たら注意しない');
      // 同じ題の未対応の項目
      const li = listItems(dir).items;
      assert(duplicateOpen(li, { chiefDir: dA, kind: 'ask', title: ' 調査結果 ', worker: 'w9' })?.id === res.id, 'inbox thread: 同じ CoS・種類・題・作業セッションの未対応の項目を見つける');
      assert(duplicateOpen(li, { chiefDir: dA, kind: 'ask', title: '調査結果' }) === null && duplicateOpen(li, { chiefDir: dA, kind: 'review', title: '調査結果', worker: 'w9' }) === null && duplicateOpen(li, { chiefDir: dB, kind: 'ask', title: '調査結果', worker: 'w9' }) === null && duplicateOpen(li, { chiefDir: dA, kind: 'ask', title: '別の題', worker: 'w9' }) === null, 'inbox thread: 作業セッション・種類・CoS・題のどれかが違えば別の項目');
      assert(duplicateOpen(li.map((x) => (x.id === res.id ? { ...x, status: 'answered' } : x)), { chiefDir: dA, kind: 'ask', title: '調査結果', worker: 'w9' }) === null, 'inbox thread: 済んだ項目は置き換えの対象にしない');

      // 画面の組み立て（inbox-ui/thread.js。画面と同じ関数を読んで試す）
      const { buildThreads, threadLog, answerText, threadState } = threadFns();
      const loose = createItem(dir, { kind: 'tell', chief: cA, title: '指示と関係ない知らせ' });
      const T1 = buildThreads(listItems(dir).items);
      const th = T1.threads.find((t) => t.id === tm.id);
      assert(th && th.focus.map((x) => x.id).join() === res.id && th.prev.map((x) => x.id).join() === st.id && th.unread.length === 0 && th.items.length === 2 && th.at === res.createdAt, `inbox thread: 要返事は指示の行のカード・前の tell（既読）は時系列の側 ${JSON.stringify(th && [th.focus.length, th.unread.length, th.prev.length])}`);
      assert(T1.inThread.has(st.id) && T1.inThread.has(res.id) && !T1.inThread.has(loose.id) && !T1.inThread.has(tm.id), 'inbox thread: スレッドの項目は列に二重に出さない（つながっていない項目はそのまま）');
      assert(T1.byRoot.get(tm.id) === th && T1.byRoot.get(mid).unread.map((x) => x.id).join() === rp.id && T1.inThread.has(rp.id), 'inbox thread: 未読の tell は指示の行の中に出す（列には出さない）');
      readItem(dir, rp.id);
      assert(buildThreads(listItems(dir).items).byRoot.get(mid).unread.length === 0 && buildThreads(listItems(dir).items).inThread.has(rp.id), 'inbox thread: 読んだ tell は時系列だけ（済んだものの列にも出さない）');
      // tell だけのスレッド: 未読は指示の行に1行で。この画面で開いて既読にした直後（kept）も残す
      const m3 = capi('POST', '/api/messages', { body: { to: dA, text: '状況を教えて' } }).json;
      const t3a = createItem(dir, { kind: 'tell', chief: cA, title: '受け取りました', replyTo: m3.id });
      const t3b = createItem(dir, { kind: 'tell', chief: cA, title: '答えです', replyTo: m3.id });
      const T2 = buildThreads(listItems(dir).items).byRoot.get(m3.id);
      assert(T2.focus.length === 0 && T2.unread.map((x) => x.id).join() === t3b.id && T2.prev.map((x) => x.id).join() === t3a.id && getItem(dir, t3a.id).status === 'read' && T2.at === t3b.createdAt, 'inbox thread: tell だけのスレッドは、最後の未読だけを指示の行に（前の tell は既読）');
      readItem(dir, t3b.id);
      assert(buildThreads(listItems(dir).items).byRoot.get(m3.id).unread.length === 0 && buildThreads(listItems(dir).items, { kept: new Set([t3b.id]) }).byRoot.get(m3.id).unread.length === 1, 'inbox thread: 読み終えたら行の外から外す（開いている最中は残す）');
      // 答えたら手が要る項目から外れる（列には出ない）。取り下げた項目は数えないが列にも出さない。元の指示が無い項目は列へ
      answerItem(dir, res.id, { choice: 'a' });
      const T3 = buildThreads(listItems(dir).items);
      assert(T3.byRoot.get(tm.id).focus.length === 0 && T3.inThread.has(res.id), 'inbox thread: 要返事に答えたら手が要る項目から外れ、時系列にだけ残る');
      const rv2 = createItem(dir, { kind: 'review', chief: cA, title: '直しました', replyTo: tm.id });
      const td3 = createItem(dir, { kind: 'todo', chief: cA, title: '試す', replyTo: tm.id });
      const T4 = buildThreads(listItems(dir).items).byRoot.get(tm.id);
      assert(T4.focus.map((x) => x.kind).join() === 'review,todo' && T4.prev.map((x) => x.id).join() === [st.id, res.id].join() && T4.at === rv2.createdAt, 'inbox thread: 手が要る項目が複数あれば、どれも指示の行のカード');
      withdrawItem(dir, rv2.id);
      withdrawItem(dir, td3.id);
      const orphan = { ...loose, id: 'orphan', replyTo: 'no-such-message' };
      const T5 = buildThreads([...listItems(dir).items, orphan]);
      assert(T5.byRoot.get(tm.id).items.length === 2 && T5.byRoot.get(tm.id).focus.length === 0 && T5.inThread.has(rv2.id) && !T5.inThread.has('orphan') && T5.threads.every((t) => t.root.kind === 'message'), 'inbox thread: 取り下げた項目はスレッドに数えず列にも出さない・元の指示が見つからない項目は列へ');
      withdrawItem(dir, loose.id);

      // いまどうなったか（threadLog・answerText・threadState）: 時系列・答え・番
      const m4 = capi('POST', '/api/messages', { body: { to: dA, text: '内部向けを既定にしたい' } }).json;
      const nowA = Date.now();
      const a4 = createItem(dir, { kind: 'ask', chief: cA, title: '進め方', replyTo: m4.id, options: [{ key: 'rec', label: '推しのとおり' }] });
      assert(threadState(m4, threadLog(listItems(dir).items, m4.id)).turn === 'you' && threadState(m4, threadLog(listItems(dir).items, m4.id)).item.id === a4.id, 'inbox thread: 未対応の要返事があれば「あなたの番」');
      answerItem(dir, a4.id, { choice: 'rec', text: 'チャンネルを作る' });
      const w4 = createItem(dir, { kind: 'todo', chief: cA, title: '取り下げる作業', replyTo: m4.id });
      withdrawItem(dir, w4.id);
      const r4 = createItem(dir, { kind: 'review', chief: cA, title: 'push してよいか', replyTo: m4.id });
      answerItem(dir, r4.id, { choice: 'approve' });
      const d4 = createItem(dir, { kind: 'todo', chief: cA, title: 'チャンネルを作る', replyTo: m4.id });
      answerItem(dir, d4.id, { choice: 'done', text: 'C0123' });
      const log4 = threadLog(listItems(dir).items, m4.id);
      assert(log4.map((x) => x.id).join() === [a4.id, w4.id, r4.id, d4.id].join(), `inbox thread: 時系列（古い順・取り下げも含む） ${log4.map((x) => x.title)}`);
      assert(log4.map(answerText).join('|') === '選んだ: 推しのとおり（チャンネルを作る）|取り下げ|✓ 承認|✓ やった: C0123', `inbox thread: 答えの文 ${log4.map(answerText).join('|')}`);
      assert(answerText({ kind: 'review', status: 'answered', answer: { choice: 'reject', text: '直す' } }) === '✗ 差し戻し: 直す' && answerText({ kind: 'todo', status: 'answered', answer: { choice: 'cannot', text: '権限なし' } }) === '✗ できない: 権限なし' && answerText({ kind: 'ask', status: 'answered', options: [], answer: { choice: null, text: '文章だけ' } }) === '答え: 文章だけ' && answerText({ kind: 'tell', status: 'read' }) === '' && answerText({ kind: 'ask', status: 'open' }) === '', 'inbox thread: 差し戻し・できない・文章だけ・答えの無いもの');
      assert(answerText({ kind: 'ask', status: 'answered', options: [], answer: { choice: null, text: null, images: [{}] } }) === '答え: （画像 1 枚）' && answerText({ kind: 'todo', status: 'answered', answer: { choice: 'done', text: '見て', images: [{}, {}] } }) === '✓ やった: 見て （画像 2 枚）', 'inbox thread: 答えに画像が付いていれば枚数を出す');
      const s4 = threadState(m4, log4);
      assert(s4.turn === 'cos' && s4.why === 'answer' && s4.item.id === d4.id && s4.at === getItem(dir, d4.id).answer.at, `inbox thread: 最後がユーザーの答えなら「CoS の番」 ${JSON.stringify(s4)}`);
      const later = Date.parse(s4.at) + 31 * 60000;
      assert(threadsWaitingCos(listItems(dir).items, dA, later).some((x) => x.id === m4.id) && !threadsWaitingCos(listItems(dir).items, dA, Date.parse(s4.at) + 60000).some((x) => x.id === m4.id) && !threadsWaitingCos(listItems(dir).items, dB, later).some((x) => x.id === m4.id) && !threadsWaitingCos(listItems(dir).items, dA, Date.parse(s4.at) + 73 * 3600000).some((x) => x.id === m4.id), 'inbox thread: 答えから 30 分たっても続きが無ければ cos status で知らせる（宛先の CoS だけ・72 時間まで）');
      const t4 = createItem(dir, { kind: 'tell', chief: cA, title: '途中の知らせ', replyTo: m4.id });
      assert(threadState(m4, threadLog(listItems(dir).items, m4.id)).why === 'tell' && !threadsWaitingCos(listItems(dir).items, dA, later).some((x) => x.id === m4.id), 'inbox thread: 締めでない tell の後は「CoS の番（締めの報告なし）」・注意は止む');
      // 古いスレッド: 最後が締めでない tell で 24 時間より前なら番を出さない（quiet）。最後がユーザーの答えなら古くても CoS の番のまま
      const t4at = Date.parse(getItem(dir, t4.id).createdAt);
      const q1 = threadState(m4, threadLog(listItems(dir).items, m4.id), t4at + 23 * 3600000);
      const q2 = threadState(m4, threadLog(listItems(dir).items, m4.id), t4at + 25 * 3600000);
      assert(q1.turn === 'cos' && q1.why === 'tell' && q2.turn === 'quiet' && q2.why === 'old-tell' && q2.item.id === t4.id, `inbox thread: 最後の tell が 24 時間より前なら quiet ${JSON.stringify([q1.turn, q2.turn])}`);
      const old4 = threadLog(listItems(dir).items, m4.id).filter((x) => x.id !== t4.id);
      const q3 = threadState(m4, old4, Date.parse(s4.at) + 30 * 86400000);
      assert(q3.turn === 'cos' && q3.why === 'answer', 'inbox thread: 最後がユーザーの答えなら、古くても「CoS の番（まだ報告なし）」のまま');
      readItem(dir, t4.id);
      assert(throws(() => createItem(dir, { kind: 'ask', chief: cA, title: 'x', replyTo: m4.id, closes: true }), 400) && throws(() => createItem(dir, { kind: 'tell', chief: cA, title: 'x', closes: true }), 400), 'inbox thread: 締めの印は tell だけ・元の指示が要る');
      const c4 = createItem(dir, { kind: 'tell', chief: cA, title: '終わりました: 第1段', replyTo: m4.id, closes: true });
      const s5 = threadState(m4, threadLog(listItems(dir).items, m4.id));
      assert(getItem(dir, c4.id).closes === true && !('closes' in getItem(dir, t4.id)) && s5.turn === 'done' && s5.item.id === c4.id, 'inbox thread: 締めの報告で「完了」');
      const a5 = createItem(dir, { kind: 'ask', chief: cA, title: '続きの相談', replyTo: m4.id, options: [] });
      assert(threadState(m4, threadLog(listItems(dir).items, m4.id)).turn === 'you', 'inbox thread: 締めの後に新しい要返事が出たら、また「あなたの番」');
      withdrawItem(dir, a5.id);
      assert(threadState(m4, []).turn === 'cos' && threadState(m4, []).why === 'none' && nowA > 0, 'inbox thread: 続きがまだ無ければ「CoS の番」（まだ返事なし）');
      readItem(dir, c4.id);

      // スレッドへの返事（続きの指示）: replyTo＝元の指示・inReplyTo＝相手の項目。完了したスレッドも CoS の番に戻る。--reply-to は元のスレッドに寄る。
      {
        const itemsNow = () => listItems(dir).items;
        const f1r = capi('POST', '/api/messages', { body: { to: dA, text: '締めの内容に追加で\nこの件も', replyTo: c4.id } });
        const f1 = f1r.json;
        assert(f1r.status === 200 && f1.kind === 'message' && f1.replyTo === m4.id && f1.inReplyTo === c4.id && sameDir(f1.chief.dir, dA) && f1.status === 'open', `inbox followup: 続きの指示（相手の項目に返事） ${JSON.stringify(f1)}`);
        const f2 = capi('POST', '/api/messages', { body: { to: dA, text: '指示そのものへの返事', replyTo: m4.id } }).json;
        assert(f2.replyTo === m4.id && !('inReplyTo' in f2), 'inbox followup: 元の指示への返事は inReplyTo を持たない');
        const f3 = capi('POST', '/api/messages', { body: { to: dA, text: '続きの指示への返事', replyTo: f2.id } }).json;
        assert(f3.replyTo === m4.id && f3.inReplyTo === f2.id, 'inbox followup: 続きの指示への返事も元の指示（頭）に寄る');
        assert(capi('POST', '/api/messages', { body: { to: dB, text: 'x', replyTo: c4.id } }).status === 400 && capi('POST', '/api/messages', { body: { to: dA, text: 'x', replyTo: 'nope' } }).status === 404 && capi('POST', '/api/messages', { body: { to: dA, text: 'x', replyTo: orphan.id } }).status === 404, 'inbox followup: 別の CoS 宛て・無い項目は断る');
        const st = threadState(m4, threadLog(itemsNow(), m4.id), Date.parse(f3.createdAt) + 1000);
        assert(st.turn === 'cos' && st.why === 'followup' && st.item.id === f3.id, `inbox followup: 完了していたスレッドも「CoS の番」に戻る ${JSON.stringify(st)}`);
        const T6 = buildThreads(itemsNow(), {});
        assert(T6.inThread.has(f1.id) && T6.byRoot.get(m4.id).items.some((x) => x.id === f1.id) && !T6.byRoot.get(m4.id).focus.some((x) => x.kind === 'message') && !T6.byRoot.get(m4.id).unread.some((x) => x.kind === 'message'), 'inbox followup: 続きの指示はスレッドの時系列に入り、手が要る項目・未読の読むだけには数えない');
        assert(pendingThreads(itemsNow(), dA, Date.parse(f3.createdAt) + 1000).every((m) => !m.replyTo), 'inbox followup: 続きの指示は「返信の付け忘れ」の注意の元にしない');
        assert(threadsWaitingCos(itemsNow(), dA, Date.parse(f3.createdAt) + 31 * 60000).some((x) => x.id === m4.id && x.item.id === f3.id), 'inbox followup: 続きの指示が読まれないまま30分たてば cos status が出す');
        const ev = messageEvent(getItem(dir, f1.id), itemsNow());
        assert(ev.event === 'message' && ev.replyTo === m4.id && ev.replyToTitle === m4.title && ev.replyToText === m4.body && ev.inReplyTo === c4.id && ev.inReplyToTitle === c4.title && ev.text === f1.body, `inbox followup: message の出来事に replyTo・相手の項目 ${JSON.stringify(ev)}`);
        assert(!('replyTo' in messageEvent(m4, itemsNow())) && messagesFor(itemsNow(), dA).some((x) => x.id === f1.id), 'inbox followup: 通常の指示の出来事は変わらず、続きの指示は見張りが拾う');
        const rr = createItem(dir, { kind: 'tell', chief: cA, title: '続きへの返事', replyTo: f1.id });
        assert(rr.replyTo === m4.id && getItem(dir, f1.id).status === 'read' && getItem(dir, f2.id).status === 'open', 'inbox followup: --reply-to に続きの指示の id を渡すと元のスレッドに寄り、その続きの指示は既読になる');
        // スレッドに属さない項目への返事（読むだけへの返事・答えずに送る質問）: replyTo は持たず inReplyTo だけ。項目はそのまま。新しいスレッドの頭になる
        const lo = createItem(dir, { kind: 'tell', chief: cA, title: '指示につながらない知らせ' });
        const lr = capi('POST', '/api/messages', { body: { to: dA, text: 'これは何の話？', replyTo: lo.id } });
        assert(lr.status === 200 && lr.json.kind === 'message' && !('replyTo' in lr.json) && lr.json.inReplyTo === lo.id && getItem(dir, lo.id).status === 'open', `inbox followup: スレッドに属さない読むだけへの返事は inReplyTo だけ ${JSON.stringify(lr.json)}`);
        const lt = createItem(dir, { kind: 'todo', chief: cA, title: 'つながらないやること' });
        const lq = capi('POST', '/api/messages', { body: { to: dA, text: 'main に入ってるんじゃないの？', replyTo: lt.id } }).json;
        assert(lq.inReplyTo === lt.id && !('replyTo' in lq) && getItem(dir, lt.id).status === 'open' && getItem(dir, lt.id).answer === null, 'inbox followup: やることに答えずに質問を送っても、項目は未対応のまま');
        const lqe = messageEvent(getItem(dir, lq.id), itemsNow());
        assert(lqe.inReplyTo === lt.id && lqe.inReplyToTitle === lt.title && lqe.inReplyToKind === 'todo' && lqe.inReplyToStatus === 'open' && !('replyTo' in lqe), `inbox followup: スレッドに属さない項目への返事の出来事にも相手の項目 ${JSON.stringify(lqe)}`);
        const la = createItem(dir, { kind: 'tell', chief: cA, title: '質問への答え', replyTo: lq.id });
        assert(la.replyTo === lq.id && getItem(dir, lq.id).status === 'read' && buildThreads(itemsNow(), {}).byRoot.get(lq.id)?.items.some((x) => x.id === la.id), 'inbox followup: その返事に --reply-to で答えると、返事を頭にしたスレッドになる');
        const td4 = d4; // スレッドの中のやること（m4 につながる）
        const tq = capi('POST', '/api/messages', { body: { to: dA, text: 'これは前の件と同じ？', replyTo: td4.id } }).json;
        assert(tq.replyTo === m4.id && tq.inReplyTo === td4.id, 'inbox followup: スレッドの中の項目への質問は、そのスレッドの続きの指示になる');
        assert(capi('POST', '/api/messages', { body: { to: dB, text: 'x', replyTo: lo.id } }).status === 400, 'inbox followup: 別の CoS が出した項目には、その CoS 以外へ返事できない');
        const lw = createItem(dir, { kind: 'tell', chief: cA, title: '取り下げる知らせ' });
        withdrawItem(dir, lw.id);
        assert(capi('POST', '/api/messages', { body: { to: dA, text: 'x', replyTo: lw.id } }).status === 400, 'inbox followup: 取り下げた項目には返事できない');
        assert(replyTarget(dir, f3.id, dA).id === m4.id, 'inbox followup: replyTarget は頭の指示を返す');
        for (const x of [f1, f2, f3]) ackItem(dir, x.id);
        readItem(dir, rr.id);

        // 指示の派生（derivedFrom）: 画面の「派生させる」で作る・CoS が link でつなぐ（続きの指示はスレッドから外す）・unlink で外す（戻す）・輪は断る
        const { deriveForest, forestSince } = threadFns();
        const g0 = capi('POST', '/api/messages', { body: { to: dA, text: '検索を速くしたい' } }).json;
        const g1r = capi('POST', '/api/messages', { body: { to: dA, text: 'ついでに索引の掃除も', derivedFrom: g0.id } });
        const g1 = g1r.json;
        assert(g1r.status === 200 && g1.derivedFrom === g0.id && g1.derivedBy === 'user' && !('replyTo' in g1) && g1.status === 'open', `derive: 「派生させる」は派生元を持つ新しいスレッドの頭になる ${JSON.stringify(g1)}`);
        const gf = capi('POST', '/api/messages', { body: { to: dA, text: '速さの目標は 100ms', replyTo: g0.id } }).json;
        const g2 = capi('POST', '/api/messages', { body: { to: dA, text: '派生の派生', derivedFrom: gf.id } }).json;
        assert(g2.derivedFrom === g0.id, 'derive: 続きの指示から派生させても、派生元はスレッドの頭に寄る');
        const g3 = capi('POST', '/api/messages', { body: { to: dA, text: '派生の派生の派生', derivedFrom: g1.id } }).json;
        assert(g3.derivedFrom === g1.id && !buildThreads(itemsNow(), {}).inThread.has(g1.id) && !threadLog(itemsNow(), g0.id).some((x) => x.id === g1.id), 'derive: 派生した指示は元のスレッドに入らない（状態・締めは別）');
        assert(capi('POST', '/api/messages', { body: { to: dB, text: 'x', derivedFrom: g0.id } }).status === 400
          && capi('POST', '/api/messages', { body: { to: dA, text: 'x', derivedFrom: g0.id, replyTo: g0.id } }).status === 400
          && capi('POST', '/api/messages', { body: { to: dA, text: 'x', derivedFrom: lo.id } }).status === 400
          && capi('POST', '/api/messages', { body: { to: dA, text: 'x', derivedFrom: 'zzz-none' } }).status === 404
          && capi('POST', '/api/messages', { body: { to: dA, text: 'x', derivedFrom: '@home:m1' } }).status === 400, 'derive: 別の CoS 宛て・返事と一緒・指示でない・無い・別の Mac の派生元は断る');
        const gev = messageEvent(getItem(dir, g1.id), itemsNow());
        assert(gev.derivedFrom === g0.id && gev.derivedBy === 'user' && gev.derivedFromTitle === g0.title && gev.derivedFromText === g0.body && !('replyTo' in gev), `derive: 見張りの出来事に派生元が付く ${JSON.stringify(gev)}`);
        assert(!('derivedFrom' in messageEvent(g0, itemsNow())), 'derive: 派生でない指示の出来事は変わらない');
        // CoS がつなぐ: 続きの指示（gf）は元のスレッドから外して派生に。--derived-from を省けば元のスレッドの頭
        const gl = linkDerived(dir, gf.id, null, { chiefDir: dA });
        assert(gl.derivedFrom === g0.id && gl.derivedBy === 'chief' && gl.derivedAt && !('replyTo' in gl) && gl.movedFrom?.replyTo === g0.id && !threadLog(itemsNow(), g0.id).some((x) => x.id === gf.id), `derive link: 続きの指示をスレッドから外して派生にする ${JSON.stringify(gl)}`);
        assert(replyTarget(dir, gf.id, dA).id === gf.id, 'derive link: 外した指示への --reply-to は、その指示を頭にした新しいスレッドになる');
        const gn = capi('POST', '/api/messages', { body: { to: dA, text: '関係ない思いつき' } }).json;
        assert(linkDerived(dir, gn.id, g3.id, { chiefDir: dA }).derivedFrom === g3.id, 'derive link: 新しい指示を、派生の派生の下につなぐ');
        assert(throws(() => linkDerived(dir, g0.id, gn.id, { chiefDir: dA }), 400) && throws(() => linkDerived(dir, g1.id, g1.id, { chiefDir: dA }), 400), 'derive link: 輪になる・自分自身へのつなぎ方は断る');
        assert(deriveLoops(itemsNow(), g0.id, gn.id) && !deriveLoops(itemsNow(), gn.id, g0.id), 'derive: 輪の判定');
        assert(throws(() => linkDerived(dir, gn.id, g0.id, { chiefDir: dB }), 400) && throws(() => linkDerived(dir, gn.id, null, { chiefDir: dA }), 400) && throws(() => linkDerived(dir, rr.id, g0.id, { chiefDir: dA }), 400)
          && throws(() => linkDerived(dir, '@home:m1', g0.id, {}), 400), 'derive link: 別の CoS の指示・派生元なし・指示でない・別の Mac の指示は断る');
        const gx = capi('POST', '/api/messages', { body: { to: dB, text: 'B への指示' } }).json;
        assert(throws(() => linkDerived(dir, gn.id, gx.id, { chiefDir: dA }), 400), 'derive link: 派生元は同じ CoS の指示だけ');
        // 森: g0 → g1 → g3 → gn、g0 → g2、g0 → gf
        const F = deriveForest(itemsNow());
        assert(F.parentOf.get(g1.id) === g0.id && F.children.get(g0.id).map((x) => x.id).sort().join() === [g1.id, g2.id, gf.id].sort().join() && F.children.get(g3.id)[0].id === gn.id && F.roots.some((x) => x.id === g0.id) && !F.roots.some((x) => x.id === g1.id) && !F.nodes.some((x) => x.replyTo), `derive forest: 派生元 → 派生した指示の木 ${JSON.stringify([...F.parentOf])}`);
        const cyc = [{ id: 'c1', kind: 'message', createdAt: '1', derivedFrom: 'c2' }, { id: 'c2', kind: 'message', createdAt: '2', derivedFrom: 'c1' }, { id: 'c3', kind: 'message', createdAt: '3', derivedFrom: 'nope' }, { id: 'c4', kind: 'tell', createdAt: '4' }];
        const FC = deriveForest(cyc);
        assert(FC.roots.map((x) => x.id).join() === 'c1,c3' && FC.parentOf.get('c2') === 'c1' && FC.nodes.length === 3, `derive forest: 輪・無い派生元でも崩れない ${JSON.stringify(FC.roots.map((x) => x.id))}`);
        const old = [{ id: 'o1', kind: 'message', createdAt: '2026-01-01T00:00:00Z' }, { id: 'o2', kind: 'message', createdAt: '2026-01-09T00:00:00Z', derivedFrom: 'o1' }, { id: 'o3', kind: 'message', createdAt: '2026-01-02T00:00:00Z' }];
        assert(forestSince(deriveForest(old), Date.parse('2026-01-08T00:00:00Z')).map((x) => x.id).join() === 'o1', 'derive forest: 期間の中に派生がある木は、古い根から丸ごと出す');
        // 外す: CoS がつないだもの（API・ユーザーの「外す」）。スレッドから外した続きの指示は元のスレッドに戻る
        const ur = capi('POST', `/api/items/${gf.id}/unlink`, {});
        assert(ur.status === 200 && !('derivedFrom' in ur.json) && !('derivedBy' in ur.json) && !('movedFrom' in ur.json) && ur.json.replyTo === g0.id && threadLog(itemsNow(), g0.id).some((x) => x.id === gf.id), `derive unlink: 外すと元のスレッドの続きに戻る ${JSON.stringify(ur.json)}`);
        assert(!('derivedFrom' in unlinkDerived(dir, g1.id, { chiefDir: dA })) && capi('POST', `/api/items/${g1.id}/unlink`, {}).status === 400 && throws(() => unlinkDerived(dir, gn.id, { chiefDir: dB }), 400), 'derive unlink: ユーザーが派生させたものも外せる・派生でない指示・別の CoS は断る');
        assert(F.nodes.length > 0 && deriveForest(itemsNow()).roots.some((x) => x.id === g1.id), 'derive unlink: 外した指示は根になる');
      }

      // Markdown（inbox-ui/md.js。最小の DOM の代わりを用意して、画面と同じ関数を読んで試す）
      class FakeEl {
        constructor(tag) { this.tagName = tag.toUpperCase(); this.kids = []; this.attrs = {}; this.className = ''; this.textContent = ''; }
        append(...ks) { this.kids.push(...ks); }
        get lastChild() { return this.kids[this.kids.length - 1] || null; }
        setAttribute(k, v) { this.attrs[k] = v; }
        addEventListener() {}
        html() {
          const t = this.tagName.toLowerCase();
          const inner = (this.textContent || '') + this.kids.map((k) => (typeof k === 'string' ? k : k.html())).join('');
          if (t === '#frag') return inner;
          const at = Object.entries(this.attrs).map(([k, v]) => ` ${k}="${v}"`).join('');
          return ['br', 'hr'].includes(t) ? `<${t}>` : `<${t}${at}>${inner}</${t}>`;
        }
      }
      const fakeDoc = { createElement: (t) => new FakeEl(t), createDocumentFragment: () => new FakeEl('#frag') };
      const mdOf = new Function('document', `${readFileSync(fileURLToPath(new URL('../inbox-ui/md.js', import.meta.url)), 'utf8')}\nreturn (s) => markdown(s).html();`)(fakeDoc);
      const nested = mdOf('1. **赤**\n   - デプロイは\n   - **決めること:**\n     - どちら\n     - 次\n2. **手段**\n   - 中\n3. **テナント**');
      assert(nested === '<ol><li><strong>赤</strong><ul><li>デプロイは</li><li><strong>決めること:</strong><ul><li>どちら</li><li>次</li></ul></li></ul></li><li><strong>手段</strong><ul><li>中</li></ul></li><li><strong>テナント</strong></li></ol>', `md: 入れ子のリストで番号が続く ${nested}`);
      assert(mdOf('3. a\n4. b') === '<ol start="3"><li>a</li><li>b</li></ol>' && mdOf('1. a') === '<ol><li>a</li></ol>', 'md: 番号付きリストは最初の番号を start に入れる');
      assert(mdOf('- a\n\tb\n\t- c') === '<ul><li>a<br>b<ul><li>c</li></ul></li></ul>', 'md: タブの字下げで入れ子・項目の続きの行はその項目の中');
      assert(mdOf('- a\n\n- b') === '<ul><li>a</li><li>b</li></ul>' && mdOf('- a\n1. b') === '<ul><li>a</li></ul><ol><li>b</li></ol>', 'md: 項目間の空行ではリストを続ける・同じ階層で種類が変われば別のリスト');
      assert(['---', '***', '___', '- - -', '  ----'].every((x) => mdOf(`a\n\n${x}\n\nb`) === '<p>a</p><hr><p>b</p>'), 'md: ---・***・___ だけの行は横線');
      assert(!mdOf('| a | b |\n|---|---|\n| 1 | 2 |').includes('<hr>') && mdOf('| a | b |\n|---|---|\n| 1 | 2 |').includes('<th>'), 'md: 表の区切りの行は横線にしない');
      assert(mdOf('> 引用\n> 二行目\n\n本文') === '<blockquote><p>引用<br>二行目</p></blockquote><p>本文</p>', 'md: > は引用');
      const bare = (s) => s.replace(/<button[\s\S]*?<\/button>/g, '').replace(/<[^>]+>/g, '');
      const codes = [['', 'cd terraform\ngit log -1 --oneline\nA=1 terraform plan > "$HOME/a b" # 見る'], ['json', '{"a": [1, true, "x"]}'], ['diff', '--- a\n+++ b\n@@ -1 +1 @@\n-x\n+y'], ['sql', "select count(*) from t where a = 'b' -- c"], ['ts', 'const a = f(1); // x'], ['yaml', 'a: 1\nb: "c"'], ['', '山田様\nお世話になっております'], ['nolang', 'if x']];
      assert(codes.every(([l, c]) => bare(mdOf(`\`\`\`${l}\n${c}\n\`\`\``)) === c), 'md: コードの色分けは文字を変えない');
      assert(/<span>cd<\/span> terraform\n<span>git<\/span>/.test(mdOf(`\`\`\`\n${codes[0][1]}\n\`\`\``)) && !mdOf(`\`\`\`\n${codes[6][1]}\n\`\`\``).includes('<span'), 'md: 言語の指定が無くても、シェルと分かれば色を付け、文章には付けない');

      // 既読の読むだけを薄くしてから消す（inbox-ui/fade.js の fadeTrack。画面と同じ関数を読んで試す）
      const { FADE, fadeTrack, fadeFrames } = new Function(`${readFileSync(fileURLToPath(new URL('../inbox-ui/fade.js', import.meta.url)), 'utf8')}\nreturn { FADE, fadeTrack, fadeFrames };`)();
      const near = (a, b) => Math.abs(a - b) < 1e-9;
      const r0 = fadeTrack({ phase: 'reading', at: 0 }, 0);
      const rHalf = fadeTrack({ phase: 'reading', at: 0 }, FADE.readMs / 2);
      const rLong = fadeTrack({ phase: 'reading', at: 0 }, FADE.readMs * 10);
      assert(r0.opacity === 1 && near(rHalf.opacity, 1 - (1 - FADE.readMin) / 2) && rLong.opacity === FADE.readMin && rLong.ms === 0 && !rLong.done, `fade: 読んでいるあいだは readMin までゆっくり薄くなり、消えない ${JSON.stringify([r0, rHalf, rLong])}`);
      const aMid = fadeTrack({ phase: 'away', at: 0, from: 0.8 }, FADE.awayMs / 2);
      const aEnd = fadeTrack({ phase: 'away', at: 0, from: 0.8 }, FADE.awayMs);
      assert(near(aMid.opacity, 0.4) && !aMid.done && near(aMid.ms, FADE.awayMs / 2) && aEnd.opacity === 0 && aEnd.done, `fade: 焦点が外れたら、その時の濃さから awayMs で 0 になって消える ${JSON.stringify([aMid, aEnd])}`);
      assert(fadeTrack({ phase: 'away', at: 0 }, 0).opacity === 1, 'fade: 開かずに既読になったもの（from なし）は濃さ 1 から');
      const rr0 = fadeTrack({ phase: 'reading', at: 0 }, 0, true);
      const ra = fadeTrack({ phase: 'away', at: 0, from: 1 }, FADE.awayMs / 2, true);
      assert(rr0.opacity === FADE.readMin && rr0.ms === 0 && ra.opacity === FADE.awayDim && !ra.done && fadeTrack({ phase: 'away', at: 0 }, FADE.awayMs, true).done, 'fade: 動かさない設定では、薄い濃さのまま置いてから消す');
      // コマの offset が 0〜1 を外れると el.animate が投げて画面が描けなくなる（読み終わりの残り 0ms・1ms 未満で 200 になっていた）
      const offs = [0, 0.4, 1, FADE.readMs].flatMap((ms) => [0.6, 1].map((cur) => fadeFrames({ opacity: 0.6, to: 0.6, ms }, cur)));
      assert(offs.every((x) => x.total >= 1 && x.frames.every((f) => f.offset === undefined || (f.offset >= 0 && f.offset <= 1))), `fade: コマの offset は 0〜1 ${JSON.stringify(offs)}`);
      assert(FADE.readMin >= 0.5 && FADE.awayMs >= 20000 && FADE.awayMs <= 30000, 'fade: 読んでいるあいだは読めないほど薄くしない・外れてから 20〜30 秒で消える');
    }

    // 画面のファイルは uiDir の中だけ
    mkdirSync(join(dir, 'ui'));
    writeFileSync(join(dir, 'ui', 'index.html'), '<p>x</p>');
    writeFileSync(join(dir, 'ui', '.secret'), 'x');
    assert(staticFile(join(dir, 'ui'), '/')?.type.startsWith('text/html') && staticFile(join(dir, 'ui'), '/index.html') !== null, 'inbox: 画面の入口');
    assert(staticFile(join(dir, 'ui'), '/../memo.txt') === null && staticFile(join(dir, 'ui'), '/%2e%2e/memo.txt') === null && staticFile(join(dir, 'ui'), '/.secret') === null && staticFile(join(dir, 'ui'), '/none.js') === null, 'inbox: uiDir の外・隠しファイルは出さない');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// TODO ファイルの API（/api/todos）と、受け箱の項目とのつながり（todoLine）。cos self-test から呼ぶ。
// 今朝のまとめ（kind: brief）と「おはよう」の指示（intent: morning）の試験
export function selfTestBrief(assert) {
  const D = '2026-12-14';
  const root = mkdtempSync(join(tmpdir(), 'cos-brief-'));
  try {
    const dir = join(root, 'inbox');
    const hub = join(root, 'hub');
    mkdirSync(join(hub, '.claude'), { recursive: true });
    const file = join(hub, 'TODO.md');
    writeFileSync(join(hub, '.claude', 'cos.json'), JSON.stringify({ todoFiles: ['TODO.md'] }));
    writeFileSync(file, '- [ ] **12/14: 請求書を出す**\n- [ ] **いつでも: 机を片付ける**\n');
    const files = todoFilesOf(hub, homedir());
    const [t1, t2] = parseTodos(readFileSync(file, 'utf8'), D).todos;
    const H = { name: 'hub', dir: hub };
    const api = (m, p, body = null) => handleApi(dir, m, p, { body, chiefs: () => [H], today: D, commit: false });
    const monday = new Date(2026, 11, 14, 8, 0).getTime();

    // 「おはよう」の指示: intent: morning を持ち、見張りの出来事にも付く。知らない intent は 400
    const mr = api('POST', '/api/messages', { to: hub, text: 'おはよう', intent: 'morning' });
    const m = mr.json;
    assert(mr.status === 200 && m.kind === 'message' && m.intent === 'morning' && m.title === 'おはよう' && messageEvent(m).intent === 'morning', `brief: おはようの指示は intent: morning ${JSON.stringify(m)}`);
    assert(api('POST', '/api/messages', { to: hub, text: 'x', intent: 'night' }).status === 400 && !('intent' in api('POST', '/api/messages', { to: hub, text: 'ふつう' }).json), 'brief: 知らない intent は 400・ふつうの指示は intent を持たない');

    // cos brief の JSON: 行の todo（行の id）を TODO ファイルの行にする。無い行は 400
    const json = {
      summary: '週末は静か',
      todo: [{ text: '請求書を出す', todo: t1.id, slack: 'https://x.slack.com/archives/C1/p1' }, { text: '机', todo: t2.id }, '電話をかける'],
      read: [{ text: '障害の振り返り', slack: 'https://x.slack.com/archives/C2/p2' }],
      reply: [{ text: '見積もりの返事', person: '山田さん', waitDays: 4, slack: 'https://x.slack.com/archives/C3/p3', draft: true, draftText: 'お世話になっております' }],
    };
    const input = briefInput(json, { files, today: D });
    assert(input.todo[0].todo.file === file && input.todo[0].todo.id === t1.id && input.todo[0].todo.title === '請求書を出す' && input.todo[2] === '電話をかける', `brief: todo の行の id を TODO の行にする ${JSON.stringify(input.todo[0])}`);
    let threw = null;
    try { briefInput({ todo: [{ text: 'x', todo: 'zzzzzz' }] }, { files, today: D }); } catch (e) { threw = e; }
    assert(threw instanceof InboxError && threw.status === 400, 'brief: TODO に無い行は 400');
    for (const [bad, why] of [[{ todo: [{ text: '' }] }, 'text が空'], [{ todo: 'x' }, '段が配列でない'], [{ todos: [] }, '知らない欄'], [{ todo: [{ text: 'x', slack: 'javascript:alert(1)' }] }, 'slack が http(s)・slack: でない'], [{ todo: [{ text: 'x', draft: true }] }, 'draft: true で slack が無い'], [{ todo: [{ text: 'x', waitDays: -1 }] }, 'waitDays が負'], [[], '配列'], [{ reply: [{ text: 'x', channel: 'fax', link: 'https://x' }] }, '知らない経路'], [{ reply: [{ text: 'x', link: 'https://mail.google.com/mail/u/0/#all/1' }] }, 'link に channel が無い'], [{ reply: [{ text: 'x', channel: 'mail', link: 'javascript:alert(1)' }] }, 'link が http(s) でない']]) {
      let e2 = null;
      try { buildBrief(bad); } catch (e) { e2 = e; }
      assert(e2 instanceof InboxError && e2.status === 400, `brief: 形の違うまとめは 400（${why}）`);
    }
    // 返事の経路: reply の行に channel と link。slack だけの行は channel=slack・link=slack（互換）。mail の下書きは link を開く
    const ML = 'https://mail.google.com/mail/u/0/#all/18f0abc';
    const rb = buildBrief({ reply: [{ text: 'メールの返事', person: '佐藤さん', channel: 'mail', link: ML, draft: true }, { text: '古い形', slack: 'https://x.slack.com/archives/C3/p3' }, { text: '新しい形', channel: 'slack', link: 'https://x.slack.com/archives/C4/p4' }, { text: '経路だけ', channel: 'mail' }] });
    const [rl1, rl2, rl3, rl4] = rb.sections[2].lines;
    assert(rl1.channel === 'mail' && rl1.link === ML && rl1.draft === ML && !rl1.slack, `brief: mail の行は channel・link（slack は無い） ${JSON.stringify(rl1)}`);
    assert(rl2.channel === 'slack' && rl2.link === rl2.slack && rl3.channel === 'slack' && rl3.slack === rl3.link && rl4.channel === 'mail' && !rl4.link, `brief: slack だけの行は channel=slack・link を足す。slack の link は slack にも入れる ${JSON.stringify([rl2, rl3, rl4])}`);
    assert(briefBody(rb).includes(`[メール](${ML})`) && briefBody(rb).includes('[Slack](https://x.slack.com/archives/C3/p3)'), `brief: 本文のリンクの名前は経路で変える ${briefBody(rb)}`);
    assert(buildBrief({ sections: { todo: ['a'] }, since: '2026-12-11T18:00:00+09:00' }, { nowMs: monday }).sections[0].lines[0].text === 'a', 'brief: 段は sections の中でもよい');

    // まとめを出す: おはようの指示が既読になり、スレッドは「完了」。行に id が付き、月曜は週末のぶん。本文は段と行の Markdown
    const cH = { name: 'hub', dir: hub };
    const b = createItem(dir, { kind: 'brief', chief: cH, title: '今朝のまとめ 12/14(月)', body: '', brief: input, replyTo: m.id }, { nowMs: monday });
    const lines = briefLines(b);
    assert(b.kind === 'brief' && b.status === 'open' && b.replyTo === m.id && getItem(dir, m.id).status === 'read', 'brief: まとめは open で出て、おはようの指示を既読にする');
    assert(b.brief.day === D && b.brief.weekend === true && b.brief.sections.map((x) => `${x.key}:${x.lines.length}`).join() === 'todo:3,read:1,reply:1' && lines.map((l) => l.id).join() === 'todo-1,todo-2,todo-3,read-1,reply-1', `brief: 3つの段と行の id・月曜は週末のぶん ${JSON.stringify(b.brief).slice(0, 300)}`);
    assert(lines[4].draft === lines[4].slack && lines[4].person === '山田さん' && lines[4].waitDays === 4 && b.body.includes('### 今日やること') && b.body.includes('山田さん: 見積もりの返事') && b.body.startsWith('週末は静か'), `brief: 下書き（draft: true は slack のリンク）・相手・本文 ${b.body}`);
    assert(buildBrief({}, { nowMs: new Date(2026, 11, 15, 8).getTime() }).weekend === false && buildBrief({ weekend: true }, { nowMs: new Date(2026, 11, 15, 8).getTime() }).weekend === true, 'brief: 月曜でなければ週末のぶんにしない（weekend で上書きできる）');
    const { threadState: tState, threadLog: tLog, buildThreads: tBuild } = threadFns();
    const itemsNow = () => listItems(dir).items;
    assert(tState(getItem(dir, m.id), tLog(itemsNow(), m.id), Date.now()).turn === 'done' && tBuild(itemsNow(), {}).byRoot.get(m.id).focus.length === 0, 'brief: まとめを返したスレッドは「完了」・手が要る項目には数えない');
    assert(openCounts(itemsNow()).tell === 0 && !Object.hasOwn(openCounts(itemsNow()), 'brief') && answeredFor(itemsNow(), hub).length === 0, 'brief: 未対応の件数・見張りの answered には入れない');

    // 行を片付ける: 済は TODO の行も済、要らないは補足「要らない」で済、あとでは TODO に触らない。戻すと TODO も戻る
    const P = (lid, choice) => api('POST', `/api/items/${b.id}/lines/${lid}`, { choice });
    const r1 = P('todo-1', 'done');
    const l1 = briefLines(r1.json).find((l) => l.id === 'todo-1');
    assert(r1.status === 200 && l1.result.choice === 'done' && l1.result.todoDone === true && r1.json.status === 'open' && readFileSync(file, 'utf8').startsWith('- [x] **12/14: 請求書を出す**（済 2026-12-14）'), `brief: 済で TODO の行も済 ${JSON.stringify(l1)} ${readFileSync(file, 'utf8')}`);
    const r2 = P('todo-2', 'drop');
    assert(r2.status === 200 && readFileSync(file, 'utf8').includes('- [x] **いつでも: 机を片付ける**（済 2026-12-14: 要らない）'), `brief: 要らないで TODO の行を「要らない」で済 ${readFileSync(file, 'utf8')}`);
    assert(P('todo-1', 'later').status === 409 && P('todo-9', 'done').status === 404 && P('todo-3', 'maybe').status === 400 && api('POST', `/api/items/${m.id}/lines/todo-1`, { choice: 'done' }).status === 400, 'brief: 片付け済み 409・無い行 404・知らない choice 400・まとめでない項目 400');
    const u1 = P('todo-1', 'undo');
    assert(u1.status === 200 && !briefLines(u1.json).find((l) => l.id === 'todo-1').result && readFileSync(file, 'utf8').startsWith('- [ ] **12/14: 請求書を出す**\n'), `brief: 戻すと TODO の行も未完了に戻る ${readFileSync(file, 'utf8')}`);
    assert(P('read-1', 'later').status === 200 && P('reply-1', 'done').status === 200 && P('todo-3', 'done').status === 200, 'brief: あとで・済（TODO に紐づかない行）');
    const last = P('todo-1', 'done').json;
    assert(last.status === 'read' && typeof last.readAt === 'string' && briefLines(last).every((l) => l.result), 'brief: 全部の行を片付けたら read');
    const reopened = P('todo-3', 'undo').json;
    assert(reopened.status === 'open' && !('readAt' in reopened), 'brief: 戻したら open に戻る');
    P('todo-3', 'done');

    // あとでの持ち越し: cos brief carry の形で、次のまとめに from で入れると、元の行に carriedTo が付いて二度は出ない
    const carry = briefCarry(itemsNow(), hub);
    assert(carry.length === 1 && carry[0].from === `${b.id}/read-1` && carry[0].section === 'read' && carry[0].text === '障害の振り返り' && !('result' in carry[0]) && carry[0].briefDay === D, `brief: あとでにした行が carry に出る ${JSON.stringify(carry)}`);
    assert(briefCarry(itemsNow(), join(root, 'other')).length === 0, 'brief: 別の CoS のまとめの行は出さない');
    const in2 = briefInput({ todo: ['新しい件'], carry }, { files, today: D });
    assert(in2.read.length === 1 && in2.read[0].from === `${b.id}/read-1` && !('section' in in2.read[0]) && !('carry' in in2), `brief: carry は section の段の後ろに入る ${JSON.stringify(in2)}`);
    const b2 = createItem(dir, { kind: 'brief', chief: cH, title: '今朝のまとめ 12/15(火)', body: '', brief: in2 }, { nowMs: monday + 86400000 });
    assert(briefLines(b2).find((l) => l.section === undefined && l.from)?.from === `${b.id}/read-1` && briefLines(getItem(dir, b.id)).find((l) => l.id === 'read-1').carriedTo === b2.id && briefCarry(listItems(dir).items, hub).length === 0, 'brief: 持ち越した行は元のまとめで carriedTo・carry に二度は出ない');
    assert(P('read-1', 'undo').status === 409, 'brief: 持ち越した行は戻せない');
    let e3 = null;
    try { createItem(dir, { kind: 'brief', chief: cH, title: 'x', body: '', brief: { read: [{ text: 'y', from: `${m.id}/read-1` }] } }); } catch (e) { e3 = e; }
    assert(e3 instanceof InboxError && e3.status === 400, 'brief: from がまとめの行でなければ 400');

    // 持ち越しの行の TODO がもう済なら、次のまとめには入れず、元の行には carriedTo を付ける（静かに捨てる）。未完了は今までどおり入る
    {
      const tf = join(root, 'carry-todo.md');
      writeFileSync(tf, '- [ ] **12/14: 持ち越す件**\n- [ ] **12/14: 済になる件**\n');
      const tfs = [tf];
      const [k1, k2] = parseTodos(readFileSync(tf, 'utf8'), D).todos;
      const cb = createItem(dir, { kind: 'brief', chief: cH, title: '持ち越し試験', body: '', brief: briefInput({ todo: [{ text: '持ち越す件', todo: k1.id }, { text: '済になる件', todo: k2.id }, '消えた件'] }, { files: tfs, today: D }) }, { nowMs: monday + 2 * 86400000 });
      for (const lid of ['todo-1', 'todo-2', 'todo-3']) api('POST', `/api/items/${cb.id}/lines/${lid}`, { choice: 'later' });
      writeFileSync(tf, `- [ ] **12/14: 持ち越す件**\n- [x] **12/14: 済になる件**（済 ${D}）\n`);
      const cc = briefCarry(itemsNow(), hub).filter((r) => r.from.startsWith(`${cb.id}/`));
      const ci = briefInput({ carry: cc }, { files: tfs, today: D });
      assert(ci.todo.length === 2 && ci.todo.map((l) => l.text).join() === '持ち越す件,消えた件' && ci.carryDropped.length === 1 && ci.carryDropped[0].text === '済になる件', `brief: 済の TODO の carry 行は入らない・未完了と TODO の無い行は入る ${JSON.stringify(ci)}`);
      const cb2 = createItem(dir, { kind: 'brief', chief: cH, title: '持ち越し試験 2', body: '', brief: ci }, { nowMs: monday + 3 * 86400000 });
      const srcNow = briefLines(getItem(dir, cb.id));
      assert(briefLines(cb2).length === 2 && srcNow.every((l) => l.carriedTo === cb2.id) && briefCarry(itemsNow(), hub).filter((r) => r.from.startsWith(`${cb.id}/`)).length === 0, 'brief: 外した行も元の行は carriedTo が付き、carry に二度は出ない');
      // 行の TODO が読めない（ファイルから消えた）ときは今までどおり持ち越す
      writeFileSync(tf, '');
      const gone = briefInput({ carry: [{ section: 'todo', text: '消えた TODO', todo: { file: tf, id: k1.id, title: 'x' }, from: `${cb.id}/todo-1` }] }, { files: tfs, today: D });
      assert(gone.todo.length === 1 && !gone.carryDropped, 'brief: TODO の行が見つからない carry 行は今までどおり入る');
      // 新しい行と同じ todo.id の carry 行は、TODO が未完了でも外れ、元の行に carriedTo が付く。todo の無い carry 行は入る。重なりは後のほうを外す
      writeFileSync(tf, '- [ ] **12/14: 持ち越す件**\n- [ ] **12/14: 別の件**\n');
      const db = createItem(dir, { kind: 'brief', chief: cH, title: '重なり試験', body: '', brief: briefInput({ todo: [{ text: '重なる件', todo: k1.id }, '文だけの件'] }, { files: tfs, today: D }) }, { nowMs: monday + 4 * 86400000 });
      for (const lid of ['todo-1', 'todo-2']) api('POST', `/api/items/${db.id}/lines/${lid}`, { choice: 'later' });
      const dc = briefCarry(itemsNow(), hub).filter((r) => r.from.startsWith(`${db.id}/`));
      const dup = briefInput({ reply: [{ text: '返事が来た', todo: k1.id }], carry: [...dc, { ...dc[0], from: `${db.id}/todo-1`, text: '二重の持ち越し' }] }, { files: tfs, today: D });
      assert(dup.reply.length === 1 && dup.todo.length === 1 && dup.todo[0].text === '文だけの件' && dup.carryDropped.length === 2 && dup.carryDropped.every((x) => x.reason === 'dup'), `brief: 新しい行と同じ todo.id の carry 行は外れ、todo の無い行は入る ${JSON.stringify(dup)}`);
      const nn = briefInput({ todo: [{ text: 'a', todo: k1.id }], read: [{ text: 'b', todo: k1.id }, 'c', 'c'] }, { files: tfs, today: D });
      assert(nn.todo.length === 1 && nn.read.length === 2 && nn.carryDropped.length === 1 && nn.carryDropped[0].text === 'b', 'brief: 新しい行どうしの同じ todo.id は後のほうを外す（文の重複は見ない）');
      const db2 = createItem(dir, { kind: 'brief', chief: cH, title: '重なり試験 2', body: '', brief: dup }, { nowMs: monday + 5 * 86400000 });
      assert(briefLines(getItem(dir, db.id)).every((l) => l.carriedTo === db2.id), 'brief: 外した carry 行の元の行に carriedTo が付く');
    }

    // 行への FB（briefLine）: まとめを出した CoS への指示。本文の頭に行の text と段。出来事にも付く。行の片付け・まとめの状態は変えない
    {
      const before = JSON.stringify(getItem(dir, b.id));
      const f = api('POST', '/api/messages', { to: hub, text: 'この種類は要らない\n次から外して', briefLine: { item: b.id, line: 'read-1' } });
      assert(f.status === 200 && f.json.kind === 'message' && f.json.status === 'open' && JSON.stringify(f.json.briefLine) === JSON.stringify({ item: b.id, line: 'read-1', section: 'read', text: '障害の振り返り', slack: 'https://x.slack.com/archives/C2/p2', channel: 'slack', link: 'https://x.slack.com/archives/C2/p2' }), `brief fb: 指示に briefLine ${JSON.stringify(f.json)}`);
      assert(f.json.body === '今朝のまとめ「障害の振り返り」（読んでおくとよいこと）について: この種類は要らない\n次から外して' && f.json.title.startsWith('今朝のまとめ「障害の振り返り」'), `brief fb: 本文の頭 ${f.json.body}`);
      const ev = messageEvent(f.json);
      assert(ev.briefLine.item === b.id && ev.briefLine.line === 'read-1' && ev.briefLine.section === 'read', 'brief fb: 見張りの出来事に briefLine');
      assert(JSON.stringify(getItem(dir, b.id)) === before, 'brief fb: まとめ（行の片付け・状態）は変えない');
      // 対応する（intent: act）: briefLine が要る・一言は任意・本文の頭が違う・行の片付けは変えない
      const ac = api('POST', '/api/messages', { to: hub, text: '', intent: 'act', briefLine: { item: b.id, line: 'read-1' } });
      assert(ac.status === 200 && ac.json.intent === 'act' && ac.json.body === '今朝のまとめ「障害の振り返り」（読んでおくとよいこと）に対応したい:' && ac.json.briefLine.line === 'read-1', `brief act: 一言なしでも送れる ${JSON.stringify(ac.json)}`);
      const ac2 = api('POST', '/api/messages', { to: hub, text: '案を作って', intent: 'act', briefLine: { item: b.id, line: 'read-1' } }).json;
      assert(ac2.body.endsWith('に対応したい: 案を作って') && messageEvent(ac2).intent === 'act', 'brief act: 一言つき・出来事に intent');
      assert(api('POST', '/api/messages', { to: hub, text: 'x', intent: 'act' }).status === 400, 'brief act: briefLine なしは 400');
      const t2 = api('POST', '/api/messages', { to: hub, text: 'x', briefLine: { item: b.id, line: 'todo-1' } }).json;
      assert(t2.briefLine.slack === 'https://x.slack.com/archives/C1/p1' && t2.briefLine.section === 'todo', 'brief fb: 片付けた行にも送れる');
      const other = join(root, 'other');
      mkdirSync(other, { recursive: true });
      const api2 = (body) => handleApi(dir, 'POST', '/api/messages', { body, chiefs: () => [H, { name: 'other', dir: other }], today: D, commit: false });
      assert(api('POST', '/api/messages', { to: hub, text: 'x', briefLine: { item: b.id, line: 'nope-9' } }).status === 400
        && api('POST', '/api/messages', { to: hub, text: 'x', briefLine: { item: b.id } }).status === 400
        && api('POST', '/api/messages', { to: hub, text: 'x', briefLine: 'read-1' }).status === 400
        && api('POST', '/api/messages', { to: hub, text: 'x', briefLine: { item: m.id, line: 'read-1' } }).status === 400
        && api('POST', '/api/messages', { to: hub, text: 'x', briefLine: { item: 'zzz-none', line: 'read-1' } }).status === 404
        && api2({ to: other, text: 'x', briefLine: { item: b.id, line: 'read-1' } }).status === 400
        && api('POST', '/api/messages', { to: hub, text: ' ', briefLine: { item: b.id, line: 'read-1' } }).status === 400, 'brief fb: 無い行・形の違い・まとめでない・別の CoS 宛て・空は断る（無いまとめは 404）');
      for (const x of [f.json, t2]) ackItem(dir, x.id);
    }

    // 行の無いまとめは、出した時点で片付いている
    const empty = createItem(dir, { kind: 'brief', chief: cH, title: '今朝のまとめ 空', body: '', brief: {} });
    assert(empty.status === 'read' && empty.body === '（今朝は出すものがありません）', 'brief: 行が無いまとめは read で出る');
    let e4 = null;
    try { createItem(dir, { kind: 'tell', chief: cH, title: 'x', body: 'y', brief: {} }); } catch (e) { e4 = e; }
    assert(e4 instanceof InboxError && e4.status === 400 && applyBriefLine.length >= 3, 'brief: brief を持てるのは kind: brief だけ');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function selfTestTodoApi(assert) {
  const D = '2026-11-25';
  const root = mkdtempSync(join(tmpdir(), 'cos-todoapi-'));
  try {
    const dir = join(root, 'inbox');
    const hub = join(root, 'hub');
    const other = join(root, 'other');
    mkdirSync(join(hub, '.claude'), { recursive: true });
    mkdirSync(other, { recursive: true });
    const file = join(hub, 'TODO.md');
    const file2 = join(hub, 'notes', 'T2.md');
    mkdirSync(join(hub, 'notes'));
    writeFileSync(join(hub, '.claude', 'cos.json'), JSON.stringify({ todoFiles: ['TODO.md', 'notes/T2.md', 'none.md'] }));
    writeFileSync(file, '## 未完了\n\n- [ ] **いつでも: 机**\n- [ ] **11/20: 請求書**（封筒）\n- [ ] **11/25: 今日の分**\n- [ ] 読めない行\n- [x] **11/1: 済んだ**（済 2026-11-02）\n');
    writeFileSync(file2, '- [ ] **12/1: 二つ目**\n- [ ] **11/6〜 公開後: 様子を見る**\n- [ ] **11/4 見つかった: 表示の崩れ**\n- [ ] **12/3 以降: 古い設定を消す**\n- [ ] **11/22 まで: 書類**\n');
    const H = { name: 'hub', dir: hub };
    const O = { name: 'other', dir: other };
    const opts = (body = null) => ({ body, chiefs: () => [H, O], today: D, commit: false });
    const get = () => handleApi(dir, 'GET', '/api/todos', opts());
    const g0 = get();
    assert(g0.status === 200 && g0.json.today === D && g0.json.chiefs.length === 1 && g0.json.chiefs[0].name === 'hub', `todo api: TODO ファイルを持つ CoS だけを返す ${JSON.stringify(g0.json).slice(0, 200)}`);
    const [f1, f2, f3] = g0.json.chiefs[0].files;
    assert(f1.label === 'TODO.md' && f2.label === 'notes/T2.md' && f3.error === 'ENOENT' && f3.todos.length === 0, `todo api: ファイルごと・読めないファイルは error ${JSON.stringify([f1.label, f2.label, f3.error])}`);
    assert(f1.todos.map((t) => t.state).join() === 'overdue,today,anytime,unreadable,done' && f1.todos[0].title === '請求書' && f1.todos[0].note === '（封筒）' && f1.todos[4].doneOn === '2026-11-02', `todo api: 期日の近い順・state ${f1.todos.map((t) => t.state)}`);
    // 期日の種類: 着手日（以降・〜）は来ても赤くしない（startable）、締切は過ぎたら overdue、起きた日は noted。並びは 過ぎた → 着手できる → 先 → 起きた日
    assert(f2.todos.map((t) => `${t.state}:${t.dueKind}`).join() === 'overdue:deadline,startable:after,future:deadline,future:after,noted:since', `todo api: dueKind と state ${f2.todos.map((t) => `${t.state}:${t.dueKind}`)}`);
    assert(f1.todos[2].dueKind === null && f1.todos[3].dueKind === null, 'todo api: いつでも・読めない行の dueKind は null');
    // 足した時刻: git の外なので、初めて見た時刻を <受け箱>/.todo-seen.json に覚え、次も同じ時刻を返す。行の中身が変われば数え直す
    {
      assert(f1.todos.every((t) => t.addedBy === 'seen' && typeof t.addedAt === 'string') && f1.todos[0].slack.length === 0 && f1.todos[0].from === null, `todo api: addedAt・slack・from ${JSON.stringify(f1.todos[0])}`);
      const seen0 = JSON.parse(readFileSync(join(dir, '.todo-seen.json'), 'utf8'));
      assert(Object.keys(seen0).length === 10 && Object.keys(seen0).every((k) => k.startsWith(`${file}\n`) || k.startsWith(`${file2}\n`)), `todo api: 見た時刻を行ごとに覚える ${Object.keys(seen0).length}`);
      let t = Date.parse('2026-11-30T00:00:00Z');
      const fixed = todoAddedAt(dir, { now: () => t, blame: () => null });
      const tf = join(root, 'slack.md');
      writeFileSync(tf, '- [ ] **いつでも: 返事**（山田さんから https://x.slack.com/archives/C1/p1796372731883119）\n');
      const r1 = fixed(tf, parseTodos(readFileSync(tf, 'utf8'), D).todos);
      t += 86400000;
      const r2 = fixed(tf, parseTodos(readFileSync(tf, 'utf8'), D).todos);
      assert([...r1.values()][0].addedAt === '2026-11-30T00:00:00.000Z' && [...r2.values()][0].addedAt === '2026-11-30T00:00:00.000Z', 'todo api: 見た時刻は次に読んでも変えない');
      writeFileSync(tf, '- [ ] **いつでも: 返事2**\n');
      const r3 = fixed(tf, parseTodos(readFileSync(tf, 'utf8'), D).todos);
      assert([...r3.values()][0].addedAt === '2026-12-01T00:00:00.000Z' && Object.keys(JSON.parse(readFileSync(join(dir, '.todo-seen.json'), 'utf8'))).filter((k) => k.startsWith(`${tf}\n`)).length === 1, 'todo api: 消えた行の見た時刻は捨てる');
      const gitAt = todoAddedAt(dir, { blame: () => [Date.parse('2026-11-01T09:00:00Z')] })(tf, parseTodos(readFileSync(tf, 'utf8'), D).todos);
      assert([...gitAt.values()][0].addedBy === 'git' && [...gitAt.values()][0].addedAt === '2026-11-01T09:00:00.000Z', 'todo api: git の時刻があればそれを使う');
      const pt = publicTodo(parseTodos('- [ ] **いつでも: 返事**（山田さんから https://x.slack.com/archives/C1/p1796372731883119）\n', D).todos[0], D);
      assert(pt.from === '山田さん' && pt.slack.length === 1 && pt.slack[0].url === 'https://x.slack.com/archives/C1/p1796372731883119', `todo api: 行に Slack のリンクと依頼者 ${JSON.stringify(pt)}`);
      assert(pt.channel === 'slack' && pt.links.length === 1 && pt.links[0].channel === 'slack' && pt.links[0].at === pt.slack[0].at, `todo api: 印の無い Slack の行は channel=slack（互換） ${JSON.stringify(pt)}`);
      const pm = publicTodo(parseTodos('- [ ] **いつでも: 返事**（佐藤さんから、経路: mail https://mail.google.com/mail/u/0/#all/18f0abc）\n', D).todos[0], D);
      assert(pm.from === '佐藤さん' && pm.channel === 'mail' && pm.slack.length === 0 && JSON.stringify(pm.links) === JSON.stringify([{ url: 'https://mail.google.com/mail/u/0/#all/18f0abc', at: null, channel: 'mail' }]), `todo api: 経路の印のある行は channel と links ${JSON.stringify(pm)}`);
      assert(f1.todos[0].channel === null && f1.todos[0].links.length === 0, 'todo api: 経路の無い行は channel: null・links: []');
    }
    writeFileSync(file2, '- [ ] **12/1: 二つ目**\n');
    // 足す
    const a1 = handleApi(dir, 'POST', '/api/todos', opts({ to: hub, text: '11/28 銀行に行く' }));
    assert(a1.status === 200 && a1.json.file === file && a1.json.todo.due === '2026-11-28' && a1.json.todo.state === 'future' && readFileSync(file, 'utf8').includes('- [ ] **11/28: 銀行に行く**\n'), `todo api: 足す（文頭の期日） ${JSON.stringify(a1.json)}`);
    const a2 = handleApi(dir, 'POST', '/api/todos', opts({ to: hub, file: file2, text: '靴', due: '12/2', note: '黒' }));
    assert(a2.status === 200 && readFileSync(file2, 'utf8') === '- [ ] **12/1: 二つ目**\n- [ ] **12/2: 靴**（黒）\n', 'todo api: ファイルを選んで足す');
    assert(handleApi(dir, 'POST', '/api/todos', opts({ to: hub, text: ' ' })).status === 400 && handleApi(dir, 'POST', '/api/todos', opts({ to: hub, text: 'x', due: '来週' })).status === 400, 'todo api: 空・読めない期日は 400');
    assert(handleApi(dir, 'POST', '/api/todos', opts({ to: other, text: 'x' })).status === 400 && handleApi(dir, 'POST', '/api/todos', opts({ to: '/nowhere', text: 'x' })).status === 400, 'todo api: TODO ファイルの無い CoS・知らない CoS には足せない');
    writeFileSync(join(root, 'secret.md'), '- [ ] **いつでも: x**\n');
    assert(handleApi(dir, 'POST', '/api/todos', opts({ to: hub, file: join(root, 'secret.md'), text: 'x' })).status === 400 && handleApi(dir, 'POST', '/api/todos/done', opts({ to: hub, file: join(root, 'secret.md'), id: '1', done: true })).status === 400 && readFileSync(join(root, 'secret.md'), 'utf8') === '- [ ] **いつでも: x**\n', 'todo api: todoFiles に無いファイルは書き換えない');
    // 済にする・戻す
    const id = f1.todos[0].id;
    const d1 = handleApi(dir, 'POST', '/api/todos/done', opts({ to: hub, file, id, done: true }));
    assert(d1.status === 200 && d1.json.changed && d1.json.todo.state === 'done' && d1.json.todo.doneOn === D && readFileSync(file, 'utf8').includes('- [x] **11/20: 請求書**（封筒）（済 2026-11-25）\n'), `todo api: 済にする ${JSON.stringify(d1.json)}`);
    const d2 = handleApi(dir, 'POST', '/api/todos/done', opts({ to: hub, file, id, done: false }));
    assert(d2.status === 200 && d2.json.todo.state === 'overdue' && readFileSync(file, 'utf8').includes('- [ ] **11/20: 請求書**（封筒）\n'), 'todo api: 戻す');
    assert(handleApi(dir, 'POST', '/api/todos/done', opts({ to: hub, file, id: 'zzzzzz', done: true })).status === 404 && handleApi(dir, 'GET', '/api/todos/done', opts()).status === 405 && handleApi(dir, 'POST', '/api/todos/x/y', opts({})).status === 404, 'todo api: 無い行は 404・形の違う呼び出しは断る');
    assert(listItems(dir).items.length === 0, 'todo api: TODO を足しても済にしても、受け箱の項目（＝CoS を起こすもの）は作らない');
    // 受け箱の「やること」とのつながり（cos todo --todo-line）
    const ref = todoLineRef([file, file2], id.slice(0, 5), D);
    assert(ref.file === file && ref.id === id && ref.title === '請求書', `todo api: --todo-line は行を探して持たせる ${JSON.stringify(ref)}`);
    let bad = null;
    try {
      todoLineRef([file, file2], 'zzzzzz', D);
    } catch (e) {
      bad = e;
    }
    assert(bad instanceof InboxError && bad.status === 400, 'todo api: --todo-line の行が無ければ断る');
    const it = createItem(dir, { kind: 'todo', chief: { ...H, session: null }, title: '請求書を郵送する', body: 'b', todoLine: ref });
    const it2 = createItem(dir, { kind: 'todo', chief: { ...H, session: null }, title: '別の件', body: 'b' });
    assert(it.todoLine.id === id && it2.todoLine === undefined, 'todo api: 項目に todoLine を持たせる（無ければ持たない）');
    assert(get().json.chiefs[0].files[0].todos.find((t) => t.id === id).items.join() === it.id, 'todo api: 行に、そこから出た未対応の項目をつなぐ');
    // TODO の行から「話す」: 指示に todoLine を持たせ、行に talks で返す
    {
      const tk = handleApi(dir, 'POST', '/api/messages', opts({ to: hub, text: 'TODO「請求書」について: いつ出す？', todoLine: { file, id } }));
      assert(tk.status === 200 && tk.json.kind === 'message' && tk.json.todoLine.id === id && tk.json.todoLine.file === file && tk.json.todoLine.title === '請求書' && messageEvent(tk.json).todoLine.id === id, `todo api: 話した指示は todoLine を持つ ${JSON.stringify(tk.json)}`);
      const row = get().json.chiefs[0].files[0].todos.find((t) => t.id === id);
      assert(row.talks.join() === tk.json.id && row.items.join() === it.id, 'todo api: 行に、その行で話した指示（talks）をつなぐ（items とは別）');
      assert(handleApi(dir, 'POST', '/api/messages', opts({ to: hub, text: 'x', todoLine: { file: join(root, 'secret.md'), id: '1' } })).status === 400 && handleApi(dir, 'POST', '/api/messages', opts({ to: hub, text: 'x', todoLine: { file, id: 'zzzzzz' } })).status === 400, 'todo api: よそのファイル・無い行の todoLine は断る');
      withdrawItem(dir, tk.json.id);
    }
    const no = handleApi(dir, 'POST', `/api/items/${it.id}/answer`, opts({ choice: 'cannot', text: '切手が無い' }));
    assert(no.status === 200 && !readFileSync(file, 'utf8').includes('[x] **11/20'), 'todo api: 「できない」では TODO の行は済にしない');
    const it3 = createItem(dir, { kind: 'todo', chief: { ...H, session: null }, title: '請求書を郵送する（もう一度）', body: 'b', todoLine: ref });
    const yes = handleApi(dir, 'POST', `/api/items/${it3.id}/answer`, opts({ choice: 'done', text: '郵送した' }));
    assert(yes.status === 200 && readFileSync(file, 'utf8').includes('- [x] **11/20: 請求書**（封筒）（済 2026-11-25: 郵送した）\n'), `todo api: 「やった」で、もとの TODO の行も済にする ${readFileSync(file, 'utf8')}`);
    assert(get().json.chiefs[0].files[0].todos.find((t) => t.id === id).items.length === 0, 'todo api: 済んだ項目はつながない');
    assert(closeTodoLine({ kind: 'todo', answer: { choice: 'done' }, todoLine: { file: join(root, 'gone.md'), id: 'x' } }) === null && closeTodoLine(it2) === null, 'todo api: もとの行が無くても投げない');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// 今日のまとめ（kind: evening）と「おつかれ」の指示（intent: evening）の試験
export function selfTestEvening(assert) {
  const D = '2026-12-18';
  const root = mkdtempSync(join(tmpdir(), 'cos-evening-'));
  try {
    const dir = join(root, 'inbox');
    const hub = join(root, 'hub');
    mkdirSync(join(hub, '.claude'), { recursive: true });
    const file = join(hub, 'TODO.md');
    writeFileSync(join(hub, '.claude', 'cos.json'), JSON.stringify({ todoFiles: ['TODO.md'] }));
    writeFileSync(file, '- [x] **12/18: 請求書を出す**（済 2026-12-18）\n- [ ] **12/19: 見積もりを返す**\n');
    const files = todoFilesOf(hub, homedir());
    const [t1, t2] = parseTodos(readFileSync(file, 'utf8'), D).todos;
    const H = { name: 'hub', dir: hub };
    const cH = { name: 'hub', dir: hub };
    const api = (m, p, body = null) => handleApi(dir, m, p, { body, chiefs: () => [H], today: D, commit: false });
    const fri = new Date(2026, 11, 18, 19, 30).getTime();

    // 「おつかれ」の指示: intent: evening を持ち、見張りの出来事にも付く
    const mr = api('POST', '/api/messages', { to: hub, text: 'おつかれ', intent: 'evening' });
    const m = mr.json;
    assert(mr.status === 200 && m.intent === 'evening' && messageEvent(m).intent === 'evening', `evening: おつかれの指示は intent: evening ${JSON.stringify(m)}`);

    // JSON: 行の todo（行の id）を TODO の行にする（済の行も指せる）
    const json = {
      summary: '突発の多い日',
      done: [
        { text: '障害の一次対応', kind: '突発', category: '運用', hours: 1.5, via: 'Slack', link: 'https://x.slack.com/archives/C1/p1', channel: 'slack', task: 'https://www.notion.so/abc' },
        { text: '請求書を出す', kind: 'planned', category: '事務', hours: 0.25, todo: t1.id },
        { text: '相談に乗った', kind: 'adhoc', category: '運用' },
      ],
      tomorrow: [{ text: '見積もりを返す', todo: t2.id }],
      stats: { activeHours: 6.5, prevDay: { count: 3, hours: 2 }, weekAvg: { count: 4.2, hours: 3.1 } },
      praise: '障害に30分で気づいて止めた',
    };
    const input = eveningInput(json, { files, today: D });
    assert(input.done[1].todo.id === t1.id && input.done[1].todo.title === '請求書を出す' && input.tomorrow[0].todo.id === t2.id, `evening: todo の行の id を TODO の行にする ${JSON.stringify(input)}`);
    const ev = buildEvening(input, { nowMs: fri });
    const st = ev.stats;
    assert(ev.day === D && ev.praise === '障害に30分で気づいて止めた' && ev.sections.map((x) => `${x.key}:${x.lines.length}`).join() === 'done:3,tomorrow:1', `evening: 段と一言 ${JSON.stringify(ev)}`);
    assert(st.count === 3 && st.adhoc === 2 && st.adhocRatio === 0.67 && st.hours === 1.75 && st.activeHours === 6.5 && st.byCategory['運用'].count === 2 && st.byCategory['運用'].hours === 1.5 && st.prevDay.hours === 2 && st.weekAvg.count === 4.2, `evening: 数字は行から数える ${JSON.stringify(st)}`);
    const l0 = ev.sections[0].lines[0];
    assert(l0.kind === 'adhoc' && l0.category === '運用' && l0.hours === 1.5 && l0.via === 'Slack' && l0.task === 'https://www.notion.so/abc' && l0.link && l0.id === 'done-1', `evening: やったことの行の欄 ${JSON.stringify(l0)}`);
    assert(eveningBody(ev).includes('工数の目安 1.75h') && eveningBody(ev).includes('（突発・運用・目安 1.5h）') && eveningBody(ev).includes('> 障害に30分で気づいて止めた'), `evening: 本文は工数を目安と書く ${eveningBody(ev)}`);
    assert(buildEvening({ stats: { hours: 3 } }, { nowMs: fri }).stats.hours === 3 && buildEvening({}, { nowMs: fri }).stats.hours === null, 'evening: 合計は上書きでき、行に hours が無ければ null');
    for (const [bad, why] of [[{ done: [{ text: 'x', kind: 'たまたま' }] }, 'kind'], [{ done: [{ text: 'x', hours: 30 }] }, 'hours'], [{ todo: [] }, '知らない段'], [{ stats: { foo: 1 } }, '知らない stats'], [{ stats: { prevDay: { hours: -1 } } }, '負の数'], [[], '配列']]) {
      let e = null;
      try { buildEvening(bad, { nowMs: fri }); } catch (x) { e = x; }
      assert(e instanceof InboxError && e.status === 400, `evening: 形の違う今日のまとめは 400（${why}）`);
    }

    // 項目にする: おつかれの指示を既読にし、スレッドは「完了」。未対応の件数・見張りの answered には入れない
    const itemsNow = () => listItems(dir).items;
    const e1 = createItem(dir, { kind: 'evening', chief: cH, title: '今日のまとめ 12/18(金)', body: '', evening: input, replyTo: m.id }, { nowMs: fri });
    assert(e1.kind === 'evening' && e1.status === 'open' && e1.evening.day === D && getItem(dir, m.id).status === 'read' && e1.body.includes('今日やったこと'), 'evening: open で出て、おつかれの指示を既読にする');
    const { threadState: tState, threadLog: tLog } = threadFns();
    assert(tState(getItem(dir, m.id), tLog(itemsNow(), m.id), Date.now()).turn === 'done' && answeredFor(itemsNow(), hub).length === 0 && !Object.hasOwn(openCounts(itemsNow()), 'evening'), 'evening: 返したスレッドは「完了」・件数と answered には入れない');
    let e5 = null;
    try { createItem(dir, { kind: 'tell', chief: cH, title: 'x', body: 'y', evening: {} }); } catch (e) { e5 = e; }
    assert(e5 instanceof InboxError && e5.status === 400, 'evening: evening を持てるのは kind: evening だけ');

    // 行への FB・「対応する」: 今日のまとめの行でも送れる（briefLine に of: evening）。本文の頭は「今日のまとめ「…」」
    const fb = api('POST', '/api/messages', { to: hub, text: 'これは 2h くらい', briefLine: { item: e1.id, line: 'done-1' } });
    assert(fb.status === 200 && fb.json.briefLine.of === 'evening' && fb.json.briefLine.section === 'done' && fb.json.body.startsWith('今日のまとめ「障害の一次対応」（今日やったこと）について: '), `evening fb: 行への FB ${JSON.stringify(fb.json)}`);
    const act = api('POST', '/api/messages', { to: hub, text: '', intent: 'act', briefLine: { item: e1.id, line: 'tomorrow-1' } });
    assert(act.status === 200 && act.json.body.startsWith('今日のまとめ「見積もりを返す」（明日に持ち越す）に対応したい') && api('POST', '/api/messages', { to: hub, text: 'x', briefLine: { item: e1.id, line: 'done-9' } }).status === 400, `evening act: 対応する ${JSON.stringify(act.json)}`);

    // 読んだ: POST /api/items/:id/read で read（読むだけと同じ）。二度目も通る
    const r1 = api('POST', `/api/items/${e1.id}/read`);
    assert(r1.status === 200 && r1.json.status === 'read' && api('POST', `/api/items/${e1.id}/read`).status === 200, 'evening: 読んだら read');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
