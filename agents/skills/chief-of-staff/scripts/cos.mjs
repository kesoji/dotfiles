#!/usr/bin/env node
// cos — chief of staff（CoS）が herdr の上で作業セッション（別の Claude Code など）を立て、
// 依頼書を渡し、状態の変化を見張り、終わったら片付けるための CLI。依存は node・git・herdr だけ。
//
//   cos spawn <ID> --brief <file> --label <短い名前> [--title T] [--model M] [--kind claude] [--base REF]
//                  [--repo <名前|パス>] [--no-worktree] [--no-setup] [--setup] [--force] [--reply-to <指示の id>]
//                  [--success "<何がどう変われば成功か>" [--check-on <日付>]] [-- <エージェントへの引数>]
//   cos rename <ID> <短い名前>
//   cos direct <ID> [--off]   ユーザーが作業セッションと直接やり取り中の印（見張りがターンの終わりで CoS を起こさない）
//   cos outcome <ID> worked|failed|unknown "<何を見てそう言えるか>"   成功の条件を確かめた結果（片付けた依頼にも書ける）
//   cos send <ID> (<text> | --file <file> | --first) [--seen]
//   cos watch [--timeout 秒(既定 3000)] [--interval 秒(既定 5)]
//   cos watch --stream [--interval 秒]   終わらずに、起こすたびに1行の JSON を出し続ける（cos-watch の mod が読む・時間切れなし）
//     どちらも、自分のコード（scripts/*.mjs・inbox-ui/thread.js）が更新されたら出来事を拾う前に終わる（reload。張り直すと新しいコードで動く）
//   cos deploy-watch <repo> <sha> [--workflow W] [--label 名前] [--event E,...] | --cancel <ID>
//   cos status [--all] [--json]
//   cos report <ID>
//   cos read <ID> [--lines N]
//   cos check <ID>
//   cos land <ID>
//   cos close <ID> [--force] [--keep-branch] [--carried "<移した先>|none:理由"]
//   cos retro status | collect [--since ISO] [--until ISO] [--session ID,...] [--out F] [--force] | done [--file F]
//   cos metrics [--weeks N] [--since ISO] [--until ISO] [--no-github] [--no-save] [--json]   週ごとの仕事量の目安（成果・手間・つまずき・待ち・文脈・道具。metrics.mjs）
//   cos periodic status | done <name> [--at ISO] | run <name> [--dry] [--force]   定期の見回り（cos.json の periodic）の前回と次回・実施の記録・裏の見回り（run）を1回
//   cos reorient [--hook]   （フック用）起動時は振り返りの期限を、要約・/clear のあとは CoS の立て直しの手順を文脈に戻す
//   cos reorient --hook --known-only   （ユーザー全体の設定のフック用）chief.json にあるセッションを `cos chief` 無しで再開したときだけ戻す
//   cos alert "<件>" "<一言>" [--level urgent|info] [--window 分]
//   cos spawn … [--reply-to <指示の id>]   ユーザーの指示（受け箱の message）から立てた依頼。以後 --worker <ID> の項目がその指示を継ぐ
//   cos ask --title T (--body-file F | --body TEXT) [--option key:ラベル[:説明] ...] [--recommend key] [--worker ID] [--link 名前=URL ...] [--supersedes ID] [--no-supersede] [--reply-to ID] [--no-free-text] [--looked "<探した所>"]
//   cos review --title T (--body-file F | --body TEXT) [--link ...] [--worker ID] [--supersedes ID] [--reply-to ID]
//   cos todo --title T (--body-file F | --body TEXT) [--link ...] [--worker ID] [--supersedes ID] [--reply-to ID]
//   cos tell --title T (--body-file F | --body TEXT) [--link ...] [--worker ID] [--supersedes ID] [--reply-to ID] [--closes] [--force]
//   cos brief --file F [--reply-to ID] [--title T] [--supersedes ID] [--no-supersede] | carry [--json]   今朝のまとめ（kind: brief）を出す・あとでにした行
//   cos evening --file F [--reply-to ID] [--title T] [--supersedes ID] [--no-supersede]   今日のまとめ（kind: evening）を出す
//   cos day [--date YYYY-MM-DD] [--json] [--no-logs]   その日の材料（受け箱・済にした TODO・作業セッション・人が打った時刻から出す稼働の目安）
//   cos inbox [--all] [--mine] [--json] | show <id> | read <id> | ack <id> [--force] | pending-hook | serve [--port 7788] [--ui-dir DIR]
//   cos inbox service install [--port 7788] | uninstall | status | plist     画面を launchd で常に動かす（macOS）
//   cos answer <id> <choice> [テキスト]      受け箱の項目に CLI で返す（cos answer add / read / list / hook は回答の記録）
//   cos withdraw <id> [--force]
//   cos issue lists | fields <リスト> | list <リスト> [--open] | show <リスト> <ref> | add <リスト> --title T [--field 名=値 ...] | check   課題リスト（cos.json の issueLists）。本体は issuelist.mjs
//   cos task …               タスクリスト（taskLists と todoFiles）で同じ
//   cos self-test
//   cos chief               CoS のセッションを起動する（bin/cos が scripts/chief.sh へ渡す）
//   cos root [--sub]        この場所の CoS のディレクトリ（chief.sh 用）
//   cos is-chief [--session SID]   このセッションが CoS か（cos-watch の mod 用。CoS なら 0）
//
// 状態の正本（git 管理外・worktree をまたいで1つ）:
//   <git-common-dir>/cos/ledger.json    作業セッションの台帳
//   <git-common-dir>/cos/events.jsonl   見張りが拾った出来事
//   <git-common-dir>/cos/archive/       片付けた依頼の依頼書・報告書の控え
//   <git-common-dir>/cos/retro.json     週1回の振り返りの期限（since＝今の期間の始まり・知らせた日・履歴）
//   <git-common-dir>/cos/retros/        振り返りの記録（材料の下書き＋CoS の判断＋改善案の採否）
//   <git-common-dir>/cos/chief.json     CoS だったセッションの記録（振り返りで会話ログを読むため）
//   <git-common-dir>/cos/alerts.json    急ぎの知らせを最後に鳴らした時刻（同じ件を短い間に二度鳴らさない）
//   <git-common-dir>/cos/deploys.json   見張り中のデプロイ（cos deploy-watch で登録・cos watch が出来事を出したら消す）
//   <git-common-dir>/cos/watch.lock     動いている cos watch の pid（CoS ごとに1本だけ。終わるときに消す）
//   <git-common-dir>/cos/periodic.json  定期の見回り（cos.json の periodic）の前回の実施と、見張りが最後に出した時刻・最後の裏の実行
//   <git-common-dir>/cos/periodic-runs/ 裏の見回り（periodic の run）の結果（<name>/<時刻>.md・runs.jsonl）と、CoS を起こす分（wake/）
// 受け箱（全 CoS 共通・リポジトリの外）: ~/.cos/inbox/<id>.json（COS_INBOX_DIR で差し替えられる）。本体は inbox.mjs・形は inbox-schema.md。
// CoS の記録（全 CoS 共通・リポジトリの外）: ~/.cos/chiefs/<鍵>.json（受け箱の画面が CoS の一覧と状況を出すため。COS_CHIEFS_DIR で差し替えられる）。
// 依頼書と報告書は作業セッションの作業ツリーの `.cos/<slug>/` に置く（info/exclude で git から外す）。
// 環境変数 COS_DIR で状態の置き場所を差し替えられる（試験用＝本物の台帳を触らずに watch などを試す）。
//
// 設定は `.claude/cos.json`（無くてもよい）。項目は SKILL.md を参照。cwd から git の最上位まで上へ探し、
// 最初に見つかったものを使う（どこにも無ければ最上位の CoS）。サブディレクトリ <sub> で見つかったら、
// そのサブディレクトリ専用の CoS＝状態は <git-common-dir>/cos/sub/<encodeURIComponent(sub)>/ に分ける
// （最上位の CoS の置き場所は今までと同じ）。COS_ROOT が設定されていれば cwd の代わりにそこから探す
// （`cos chief` が入れる＝CoS が cd しても同じ CoS のまま）。COS_DIR があればそれが最優先。
//
// --repo: 作業ツリーを CoS のリポジトリ（ハブ）ではなく別のリポジトリ（対象）に作る。台帳・依頼書の決まり・
// 見張りはハブに置いたまま、worktree・ブランチ・準備・マージ済みの判定・片付けは対象のリポジトリで行う。
// 作業セッションは対象の worktree で起動する＝対象の .claude/（フック・権限）がそのまま効く。
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  closeSync,
  readSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  INBOX_DEFAULT_PORT, InboxError, KIND_LABEL, SERVICE_LABEL, STALE_ASK_DAYS,
  ackItem, answerItem, answerLabel, cliPromptSkip, createCliMessage, createMessage, linkDerived, unlinkDerived, handleApi, duplicateOpen, replyTarget, threadHint, isStaleItem, tellMisuse, answeredEvent, answeredFor, chiefsDir, clearServerInfo, createItem, getItem, inboxDir, inboxStamp, listItems, markDelivered,
  messageEvent, messagesFor, nodeOnPath, noteChief, notifyNew, openCounts, overLimit, githubRepoFromUrl, parseLink, parseOption, readItem, sameDir, selfTestInbox, selfTestReveal, serveInbox, threadsWaitingCos, serverInfo, sortInbox, unclosedAfterClose, unclosedNoticeLine, unclosedThread, unclosedThreads, UNCLOSED_NOTICE_RE,
  servicePlist, staleReviewTargets, unackedFor, withdrawItem, writeServerInfo, closeTodoLine, todoLineRef, selfTestTodoApi, WAITING_KINDS,
  briefCarry, briefInput, briefLines, BRIEF_SECTIONS, selfTestBrief, eveningInput, EVENING_SECTIONS, selfTestEvening,
  binOnPath, clearWebNotify, macNotifyCommand, postWebAlert, webNotifyActive,
} from './inbox.mjs';
import {
  TodoError, addTodoToFile, dueState, findTodo, parseTodos, readTodoFile, resolveTodoPath, setTodoDoneInFile, selfTestTodoFile, sortTodos, todoFilesOf,
} from './todofile.mjs';
import { runApprovalHook, selfTestApproval } from './approval.mjs';
import { readRemotes, remotesFile, selfTestRemote } from './remote.mjs';
import { activeSpans, collectMetrics, humanPrompts, metricsMarkdown, weekStart, main as metricsMain, selfTestMetrics } from './metrics.mjs';
import {
  ListError, addItem, checkList, fieldsText, listFileFor, makeCountCache, makeItemsCache, openListItems, publicLists, linkLabel, listItems as listListItems, refProblem, parseItemLists, selfTestIssueLists, showItem, spawnGate,
} from './issuelist.mjs';
export { resolveTodoPath };

const ALERT_KINDS_DEFAULT = ['blocked', 'start-blocked', 'deploy-failed', 'stalled', 'gone', 'question'];
const SKILL_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SETTLED = new Set(['idle', 'done', 'blocked']);
// 見張りの対象にする台帳の状態。setup-failed は人が見るまで動かないので見張らない。
// start-failed は、最初の指示が届いたか分からないまま止めたもの。そのときの状態（lastSeen）を残してあれば見張る＝
// あとで動き出したら（人が Enter を押した等）、ターンの終わりを出来事として拾う（拾えずに cos status で見つけたことがあった）。
const WATCHED = new Set(['running', 'start-blocked']);
export function isWatched(w) {
  return WATCHED.has(w.state) || (w.state === 'start-failed' && Boolean(w.lastSeen));
}
const DEFAULT_CFG = {
  worktreeDir: '.claude/worktrees',
  branchPrefix: 'cos/',
  agentPrefix: '',
  setup: '',
  setupTimeoutSec: 1200,
  // cos close（と見張りの auto-closed）: worktree を消す前に、その worktree を cwd にして流す後始末（setup の対。空なら流さない）。
  // 環境変数は setup と同じ（COS_WORKER_ID・COS_WORKER_REPORT・COS_WORKER_MODE・COS_REPO_MAIN）。失敗・時間切れでも片付けは続ける。
  teardown: '',
  teardownTimeoutSec: 300,
  workerRules: '',
  chiefRules: '',
  maxWorkers: 3,
  // --base を付けなかったときの土台（例 "origin/staging"）。空なら CoS のツリーの HEAD。<リモート>/<ブランチ> なら立てる前に fetch する。
  defaultBase: '',
  // herdr のサイドバーで読める幅（半角＝1・全角＝2）。ワークスペースの名前はこの幅に収める。
  labelWidth: 10,
  // 週1回の振り返りの間隔（日）。前回の振り返りを終えてからこの日数で期限になる。
  retroIntervalDays: 7,
  // cos check: 報告書の「検証」に必ず要る語・残っていてはいけない語・実行したコマンドとみなす書き出し。
  requireInReport: [],
  forbidInReport: [],
  reportCommands: ['pnpm ', 'npm ', 'yarn ', 'go test', 'make ', 'cargo ', 'pytest', 'node --test'],
  // cos check: ブランチの土台が defaultBase の最新からこのコミット数以上遅れていたら警告する。
  baseLagWarn: 30,
  // cos deploy-watch: GitHub Actions に問い合わせる間隔（秒。cos watch の --interval の方が長ければそちら）と、
  // 登録から run が1つも見つからないまま deploy-missing を出すまでの秒数。
  deployPollSec: 20,
  deployMissingSec: 300,
  // cos watch: ターンが終わったのに報告書が「進行中」のまま、この分数動かない作業セッションを stalled として出す
  // （API の接続切れなどで応答の途中で止まり、入力待ちのまま放置されるのを拾うため）。
  stallMin: 20,
  // cos watch: 音と通知で知らせる出来事の種類（ALERT_KINDS のうち。[] で鳴らさない）と、同じ件を二度鳴らさない分数。
  alertOn: ALERT_KINDS_DEFAULT,
  alertWindowMin: 10,
  // cos reorient: 期日の来た確認を文脈に戻す TODO のファイル（`~` 可・相対なら cos.json のあるディレクトリから）。
  todoFiles: [],
  // cos watch: macOS で動いている作業セッションがいるあいだ `caffeinate -i -w <watch の pid>` を抱えてスリープを止める。
  keepAwake: true,
  // cos status・cos spawn: 報告書が「完了」になってからこの時間（h）たっても片付いていない作業セッションを「取り込み待ち」として目立たせる。
  // cos watch も、その作業セッションごとに stale-done を出して CoS を起こす（残っていれば 24 時間ごとにもう一度。0 で出さない）。
  staleDoneHours: 24,
  // cos watch・受け箱の画面: 報告書が「完了」になってからこの分数たっても、CoS がその作業セッションの項目（--worker）を受け箱に出していなければ
  // 「CoS の報告待ち」として、画面の構成図とポップアップに出し、cos watch が report-pending を1回出す（0 で見ない）。
  reportPendingMin: 15,
  // cos watch: 指示のスレッドが「CoS の番」のまま、そのスレッドに閉じていない作業セッションも未対応の要返事・確認依頼・やることも無い状態が
  // この時間（h）続いたら、unclosed を1スレッドにつき1回出す（締め忘れ・続きの出し忘れ。音は鳴らさない。0 で見ない）。
  unclosedHours: 2,
  // 受け箱: この CoS の返事待ち（open な ask＋review＋todo）がこの件数を超えたら cos spawn が警告する（0 で見ない）。
  // 全 CoS の件数は cos status に参考として出すだけ（ほかのリポジトリの件数で注意を出さない）。
  inboxMaxOpen: 10,
  // 受け箱: cos ask で聞いてよい種類（戻せないもの）。空でなければ、cos ask に --category <この中のどれか> が要る。
  // 空なら制限しない（今までどおり）。戻せる判断は CoS が決めて「決めたこと」で報告する。
  askCategories: [],
  // 受け箱: 報告書が「完了」のままこの日数たっても片付いていない作業セッションに、cos watch が確認依頼（review）を出す（0 で出さない）。
  staleDoneReviewDays: 3,
  landRequiresReview: false,
  // cos spawn: true なら --success "<何がどう変われば成功か>"（か "none:<理由>"）が要る。false（既定）なら書かなくてもよい。
  requireSuccess: false,
  // cos ask: true なら --looked "<探した所と、見つからなかったこと>"（か "none:<理由>"）が要る。false（既定）なら書かなくてもよい。
  askRequiresLooked: false,
  // cos send: 同じ作業セッションへの追加の指示がこの回数を超えたら、区切って取り込むよう注意する（止めない・0 で出さない）。
  sendWarnAt: 8,
  // cos spawn: 依頼書に出てくるパスに触る、対象のリポジトリの開いている PR を知らせる（gh を1回呼ぶ・止めない。false で見ない）。
  openPrCheck: true,
  // 受け箱: 画面に出す CoS の名前（空ならリポジトリの名前。サブディレクトリの CoS は <名前>/<sub>）。
  chiefName: '',
  // cos spawn: 道具が作業ツリーに残す作業ファイルの置き場所。対象のリポジトリの info/exclude に足す（未コミットで land・close が止まらないように）。
  ignoredToolDirs: ['.playwright-mcp/'],
  // cos watch: 定期の見回り（[{ name, everyMin, hours?: "09:00-20:00", days?: "mon-fri" }]）。時間帯の中で everyMin を過ぎたら periodic を出す。
  periodic: [],
  // 課題リスト・タスクリスト（issuelist.mjs の先頭に形）。issueLists があれば、cos spawn に --issue か --reactive が要る。
  issueLists: [],
  taskLists: [],
};
const DAY_MS = 86_400_000;
// 確認依頼を出し済みの作業セッションの自動の片付けを、見張りが試し直す間隔（1時間）。
const AUTO_CLOSE_RETRY_MS = 3_600_000;

// ───────── 純関数（self-test の対象） ─────────

// `cos reorient --known-only` で文脈を戻すか。ユーザー全体の設定のフックから全セッションで呼ばれるので、
// chief.json に CoS として記録済みのセッションを `cos chief` を通らずに開いたときだけ 'emit' にする。
// - 作業セッション（COS_WORKER_ID）: 戻さない。
// - `cos chief` で起動（COS_CHIEF=1）: chief-settings.json のフックが同じ文脈を戻すので、二重に出さない。
//   2つのフックは並んで走るので、印のファイルでは前後が決まらない。環境変数なら必ず判定できる。
// - 記録に無いセッション: 戻さず、登録もしない（普通のセッションを CoS にしない）。
export function knownOnlyDecision({ env = {}, sid, sessions }) {
  if (env.COS_WORKER_ID) return 'worker';
  if (env.COS_CHIEF === '1') return 'chief';
  if (!sid) return 'no-session';
  if (!sessions || !Object.hasOwn(sessions, sid)) return 'unknown';
  return 'emit';
}

// cos.json を探す: rel（git の最上位から cwd への相対・'/' 区切り・'' は最上位）から上へ、
// hasCfg(dir) が真になる最初のディレクトリ（最上位からの相対）。どこにも無ければ ''（最上位）。
export function findCosSub(rel, hasCfg) {
  const parts = rel ? rel.split('/').filter((x) => x && x !== '.') : [];
  for (let n = parts.length; n > 0; n--) {
    const r = parts.slice(0, n).join('/');
    if (hasCfg(r)) return r;
  }
  return '';
}

// 状態の置き場所。COS_DIR → サブディレクトリの CoS は cos/sub/<sub を1段に符号化> → 最上位は cos/（今までと同じ）。
// sub を1段にするのは、入れ子のサブディレクトリ（a と a/archive）が互いの archive/・retros/ とぶつからないため。
export function stateDirFor(common, sub, envDir) {
  if (envDir) return resolve(envDir);
  return sub ? join(common, 'cos', 'sub', encodeURIComponent(sub)) : join(common, 'cos');
}

export function slug(id) {
  return id.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
}

// herdr のエージェント名は [a-z][a-z0-9_-]{0,31}。
export function agentName(prefix, s) {
  let n = `${prefix}${s}`.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  if (!/^[a-z]/.test(n)) n = `w-${n}`;
  return n.slice(0, 32);
}

export function checkId(id) {
  if (!id || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/.test(id)) {
    throw new UsageError(`ID が不正です: ${id ?? '(なし)'}（英数字・. _ - の 1〜41 文字）`);
  }
  return id;
}

export function reportState(text) {
  const m = text.match(/^状態:\s*(\S+)/m);
  return m ? m[1] : null;
}

// 報告書に残っている、ユーザーの番か期日のある行（cos close の関所）。片付けると報告書は控えに移って読まれなくなるため、移し忘れを止める。
// 見る節: 見出しに「頼みたいこと」「積み残し」「残り」「見つけたこと」「この後」を含むもの（同じ深さか浅い見出しまで）。
// コードの囲み（PR の本文の下書きなど）と、【済】・[x]・取り消し線で始まる行は見ない。
export function leftoverLines(text) {
  if (!text) return [];
  const section = /頼みたいこと|積み残し|残り|残って|見つけたこと|この後/;
  const user = /ユーザー(?:さん)?(?:に|が|の(?:判断|番|操作|承認|作業|返事|確認))/;
  const due = /期日|期限|\d{1,2}\/\d{1,2}[^、。]{0,6}(?:以降|まで|の朝|の昼|の夜|に(?:確|見|消|や|行|切|反))/;
  const settled = /^\s*(?:[-*]|\d+[.)])?\s*(?:【済|\[x\]|~~|済[:：み。])/i;
  const out = [];
  let depth = 0;
  let fence = null;
  for (const l of text.replace(/<!--[\s\S]*?-->/g, '').split('\n')) {
    const f = l.match(/^\s*(`{3,}|~{3,})/);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      continue;
    }
    if (fence) continue;
    const h = l.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      if (depth && h[1].length <= depth) depth = 0;
      if (!depth && section.test(h[2]) && !/【済/.test(h[2])) depth = h[1].length;
      continue;
    }
    if (!depth || settled.test(l)) continue;
    if (user.test(l) || due.test(l)) out.push(l.trim().slice(0, 160));
  }
  return out;
}

// cos close を止める文。止めなければ null。carried は --carried の値。
export function carriedGate(text, carried) {
  const left = leftoverLines(text);
  if (!left.length || String(carried ?? '').trim()) return null;
  return `報告書に、ユーザーの番か期日のある行が ${left.length} 件残っています。片付けると読まれなくなるので、受け箱・TODO・Issue に移してから、移した先を --carried "<受け箱の id・TODO の日付・#番号>" で書いてください（済んでいる・移すものが無いなら --carried "none:理由"）:\n${left.map((l) => `  ${l}`).join('\n')}`;
}

// 報告書の質問の部分（画面の自動の質問カード用。GET /api/chiefs の workers[].question）。
// 「## 質問」か「## 聞きたいこと」の節（次の同じ深さか浅い見出しまで）。見つからない・空なら、題と「状態:」の行を除いた頭の数行。
// HTML のコメントは除く。max 字を超えたら切って「…」を付ける。何も無ければ null。
export function reportQuestion(text, { max = 2000, headLines = 12 } = {}) {
  if (!text) return null;
  const lines = text.replace(/<!--[\s\S]*?-->/g, '').split('\n');
  let out = '';
  const at = lines.findIndex((l) => /^#{1,6}\s*(質問|聞きたいこと)\s*$/.test(l.trim()));
  if (at >= 0) {
    const depth = lines[at].trim().match(/^#+/)[0].length;
    const body = [];
    for (const l of lines.slice(at + 1)) {
      const m = l.match(/^(#{1,6})\s/);
      if (m && m[1].length <= depth) break;
      body.push(l);
    }
    out = body.join('\n').trim();
  }
  if (!out) {
    out = lines.filter((l) => !/^#\s/.test(l) && !/^状態:/.test(l)).join('\n').trim().split('\n').slice(0, headLines).join('\n').trim();
  }
  if (!out) return null;
  return [...out].length > max ? `${[...out].slice(0, max).join('').trimEnd()}…` : out;
}

// 報告書の要約（画面の構成図のポップアップ用。GET /api/chiefs の workers[].summary）。
// 「完了」「中断」「質問」は「## 要約」の節（空なら題と「状態:」の行を除いた頭の数行）。「進行中」は「## 進捗」の最後の数行。ほかは null。
// HTML のコメントは除く。max 字を超えたら切って「…」を付ける。
export function reportSummary(text, state, { max = 3000, headLines = 12, progressLines = 4 } = {}) {
  if (!text) return null;
  let out = '';
  if (state === '進行中') {
    const p = recordSection(text, '進捗');
    out = p ? p.split('\n').filter((l) => l.trim()).slice(-progressLines).join('\n') : '';
  } else if (state === '完了' || state === '中断' || state === '質問') {
    out = recordSection(text, '要約') || '';
    if (!out) {
      out = text.replace(/<!--[\s\S]*?-->/g, '').split('\n').filter((l) => !/^#\s/.test(l) && !/^状態:/.test(l)).join('\n').trim()
        .split('\n').slice(0, headLines).join('\n').trim();
    }
  }
  if (!out) return null;
  return [...out].length > max ? `${[...out].slice(0, max).join('').trimEnd()}…` : out;
}

// 報告書の「## 進捗」の最後の1件（画面のポップアップ用。GET /api/chiefs の workers[].progress）。
// 最後の箇条書きの行から終わりまで（折り返した続きの行は1行につなぐ）。箇条書きが無ければ最後の1行。節が無い・空なら null。
export function reportProgressLast(text, { max = 300 } = {}) {
  const lines = (recordSection(text ?? '', '進捗') ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  const bullet = /^(?:[-*+]|\d+[.)])\s+/;
  const at = lines.findLastIndex((l) => bullet.test(l));
  const out = lines.slice(at < 0 ? -1 : at).join(' ').replace(bullet, '');
  return [...out].length > max ? `${[...out].slice(0, max).join('').trimEnd()}…` : out;
}

// 見張りが、いまの止まり（lastSeen.seq）で stalled を出したか（台帳の stallNotified）。detectStalled の判定をやり直さず、出した印だけを見る。
// ユーザーが直接やり取りしている作業セッション（direct）は、見張りも知らせないので数えない。
export function stallMarked(w) {
  const ls = w.lastSeen;
  return Boolean(ls && !w.direct && (ls.status === 'idle' || ls.status === 'done') && w.stallNotified === String(ls.seq));
}

// CoS の報告待ち＝報告書が「完了」になってから min 分以上たち、その CoS が受け箱にこの作業セッションの項目（--worker）を
// 完了の後（1分の余裕を見る）に出していない。たっていれば経過（ms）、でなければ null。取り下げた項目は数えない。
export function reportPendingMs({ report, doneMs, nowMs, min, items, chiefDir, worker }) {
  if (report !== '完了' || doneMs === null || doneMs === undefined || !(min > 0)) return null;
  const ms = nowMs - doneMs;
  if (ms < min * 60_000) return null;
  const norm = (d) => String(d || '').replace(/\/+$/, '');
  const posted = (items ?? []).some((x) => x.chief && norm(x.chief.dir) === norm(chiefDir) && x.worker === worker
    && x.status !== 'withdrawn' && Date.parse(x.createdAt) >= doneMs - 60_000);
  return posted ? null : ms;
}

// cos watch: CoS の報告待ちになった作業セッション（reportPendingMs）を、完了1回につき一度だけ出来事にする。
// direct（ユーザーが直接やり取り中）は除く。同じ完了で出し済み（台帳の reportPendingNotified が完了の時刻）なら出さない。
export function detectReportPending(workers, { nowMs, min, items, chiefDir, reportOf, doneMsOf }) {
  const out = [];
  if (!(min > 0)) return out;
  for (const w of workers) {
    if (w.direct) continue;
    const rep = reportOf(w);
    if (rep.state !== '完了') continue;
    const doneMs = doneMsOf(w, rep);
    if (doneMs == null || w.reportPendingNotified === new Date(doneMs).toISOString()) continue;
    const ms = reportPendingMs({ report: rep.state, doneMs, nowMs, min, items, chiefDir, worker: w.id });
    if (ms == null) continue;
    out.push({ event: 'report-pending', id: w.id, agent: w.agent, title: w.title ?? w.id, doneAt: new Date(doneMs).toISOString(), min: Math.floor(ms / 60_000) });
  }
  return out;
}

// cos watch: 取り込み待ち（完了から hours 時間以上）の作業セッションを出来事にして CoS を起こす。片付くまで 24 時間ごとにもう一度出す。
// 除くもの: direct（ユーザーが直接やり取り中）・その作業セッションの要返事／確認依頼／やることが未対応（ユーザーの番）。
export function detectStaleDone(workers, { nowMs, hours, items, chiefDir, reportOf, doneMsOf }) {
  const out = [];
  if (!(hours > 0)) return out;
  const norm = (d) => String(d || '').replace(/\/+$/, '');
  for (const w of workers) {
    if (w.direct) continue;
    const rep = reportOf(w);
    if (rep.state !== '完了') continue;
    const doneMs = doneMsOf(w, rep);
    const ms = staleDoneMs({ report: rep.state, doneMs, nowMs, hours });
    if (ms == null) continue;
    const last = Date.parse(w.staleDoneNotifiedAt ?? '');
    if (last >= doneMs && nowMs - last < DAY_MS) continue;
    const users = (items ?? []).some((x) => x.status === 'open' && ['ask', 'review', 'todo'].includes(x.kind)
      && x.worker === w.id && x.chief && norm(x.chief.dir) === norm(chiefDir));
    if (users) continue;
    out.push({ event: 'stale-done', id: w.id, agent: w.agent, title: w.title ?? w.id, doneAt: new Date(doneMs).toISOString(), hours: Math.floor(ms / 3_600_000) });
  }
  return out;
}

// 前に渡した「完了」の繰り返しか（渡さなくてよい）。報告書の更新時刻が渡したときと同じで、そのあと追加の指示も送っておらず、
// ブランチが取り込み済みのときだけ true。prev は台帳の doneNotified（{ mtime, at }）。
export function repeatedDone({ status, report, mtime, prev, lastSendAt, merged }) {
  if ((status !== 'idle' && status !== 'done') || report !== '完了' || !mtime || !prev || prev.mtime !== mtime || !merged) return false;
  return !lastSendAt || Date.parse(lastSendAt) <= Date.parse(prev.at);
}

// 台帳の作業セッションと herdr のエージェント一覧から「CoS が対応すべき出来事」を拾う。
// 出来事 = ターンが終わった（idle/done）・承認や質問の画面で止まった（blocked）・エージェントがいなくなった（gone）。
// 同じ状態（status と state_change_seq）は二度出さない。working への変化は記録するだけ。
export function detectEvents(workers, agents) {
  const events = [];
  const seen = {};
  for (const w of workers) {
    const a =
      agents.find((x) => x.name === w.agent) ??
      agents.find((x) => x.pane_id === w.pane && x.agent === w.kind);
    const cur = a ? { status: a.agent_status, seq: a.state_change_seq ?? null } : { status: 'gone', seq: null };
    const prev = w.lastSeen;
    if (prev && prev.status === cur.status && prev.seq === cur.seq) continue;
    seen[w.id] = cur;
    if (SETTLED.has(cur.status) || cur.status === 'gone') {
      events.push({ id: w.id, agent: w.agent, status: cur.status, seq: cur.seq });
    }
  }
  return { events, seen };
}

// 最初の指示が、送られずに入力欄に残っているか（herdr の agent prompt が agent_prompt_stalled を返したとき）。
// 入力欄は画面の最後の2本の横線のあいだ（Claude Code）。横線が無ければ画面の最後の 12 行を見る。
// 折り返し・枠・行頭の「❯」を除いて、指示の頭か尻尾（24 字）があれば残っているとみなす。長い貼り付けの印でもよい。
const INPUT_RULE_RE = /^\s*[╭╰]?[─━]{10,}[╮╯]?\s*$/;
export function promptLeftInInput(screen, prompt) {
  const lines = String(screen ?? '').split(/\r?\n/);
  const rules = lines.map((l, i) => (INPUT_RULE_RE.test(l) ? i : -1)).filter((i) => i >= 0);
  const box = (rules.length >= 2 ? lines.slice(rules[rules.length - 2] + 1, rules[rules.length - 1]) : lines.slice(-12)).join('\n');
  if (/\[Pasted text/.test(box)) return true;
  const squash = (t) => String(t).replace(/[\s│|❯>]/g, '');
  const got = squash(box);
  const want = squash(prompt);
  if (!got || !want) return false;
  const n = Math.min(24, want.length);
  return got.includes(want.slice(0, n)) || got.includes(want.slice(-n));
}

// 画面の末尾に API のエラーが出ているか（応答の途中で切れて、入力待ちのまま止まった印）。
export const API_ERROR_RE = /API Error|Connection lost mid-response|Request timed out|overloaded_error|Internal server error/i;
export function screenShowsApiError(text) {
  return API_ERROR_RE.test(text ?? '');
}

// ターンが終わった（idle/done）まま stallMs 以上動かない作業セッション＝止まった疑い。次の2つを拾う。
// - 報告書が「進行中」のまま（CoS が「途中経過」と読んで張り直すと、そのまま誰も気づかない）
// - 報告書が「質問」のまま、止まってから CoS が cos send していない（質問を誰も拾わずに放置した）
// 同じ止まり（lastSeen.seq）では一度だけ出す。lastSeenAt が無い（前の版の台帳）ときは startedAt から数える。
export function detectStalled(workers, nowMs, stallMs, reportStateOf) {
  const out = [];
  for (const w of workers) {
    const ls = w.lastSeen;
    if (!ls || (ls.status !== 'idle' && ls.status !== 'done')) continue;
    const since = Date.parse(w.lastSeenAt ?? w.startedAt ?? '');
    if (!Number.isFinite(since) || nowMs - since < stallMs) continue;
    if (w.stallNotified === String(ls.seq)) continue;
    const state = reportStateOf(w);
    const unanswered = state === '質問' && !(Date.parse(w.lastSendAt ?? '') >= since);
    if (state !== '進行中' && !unanswered) continue;
    out.push({ id: w.id, agent: w.agent, status: 'stalled', seq: ls.seq, report: state });
  }
  return out;
}

// ユーザーが直接やり取りしている作業セッション（台帳の direct: true＝cos direct <ID>）の出来事を CoS に渡すか。
// ターンの終わり（idle・done）は報告書が「完了」「進行中」「質問」のどれでも渡さない（ユーザーがその場で見ている）。
// stalled は画面に API のエラーがあるときだけ渡す。blocked（start-blocked を含む）・gone は今までどおり渡す。
export function keepDirectEvent(ev) {
  if (ev.status === 'idle' || ev.status === 'done') return false;
  if (ev.status === 'stalled') return Boolean(ev.apiError);
  return true;
}

// cos watch の時間切れの自動の秒数を決めるときに数える作業セッション（見張りの対象で、direct でないもの）。
export function countsForTimeout(w) {
  return isWatched(w) && !w.direct;
}

// ───── 急ぎの知らせ（cos alert） ─────

// 見張りの出来事のうち、ユーザーの手が要るので音と通知で知らせる種類（cos.json の alertOn の既定）。
// start-blocked＝起動時の承認・質問の画面。stalled は画面に API のエラーがあれば urgent・無ければ info・gone は報告書が完了以外のときだけ・
// question は done/idle で報告書が「質問」になったとき（info の音）。timeout・deploy-done・完了は鳴らさない。
export const ALERT_KINDS = ALERT_KINDS_DEFAULT;

// 見張りの出来事1つ → 鳴らす知らせ（{ kind, level, title, body }）か null。
// title は通知の件名で、重複の抑え（alertThrottle）の鍵にもなる。ev は cmdWatch が report・startBlocked・apiError を足したもの。
export function alertFor(ev, alertOn = ALERT_KINDS) {
  const on = new Set(alertOn ?? []);
  const who = `${ev.id}${ev.agent && ev.agent !== ev.id ? `（${ev.agent}）` : ''}`;
  let a = null;
  if (ev.event === 'deploy-failed') {
    const wf = (ev.failed ?? []).map((r) => r.workflow).join('・');
    a = { kind: 'deploy-failed', level: 'urgent', title: `デプロイ失敗 ${ev.id}`, body: `${ev.repo ?? ''} ${String(ev.sha ?? '').slice(0, 7)}${wf ? `: ${wf}` : ''}`.trim() };
  } else if (ev.event) {
    return null; // deploy-done・deploy-missing・retro-due・timeout
  } else if (ev.status === 'blocked') {
    a = ev.startBlocked
      ? { kind: 'start-blocked', level: 'urgent', title: `${ev.id} 起動時に承認待ち`, body: `${who}が起動の画面で止まっています（片付けたら cos send --first）` }
      : { kind: 'blocked', level: 'urgent', title: `${ev.id} 承認待ち`, body: `${who}が承認・質問の画面で止まっています` };
  } else if (ev.status === 'stalled') {
    a = ev.apiError
      ? { kind: 'stalled', level: 'urgent', title: `${ev.id} API エラーで停止`, body: `${who}が API のエラーで止まったままです` }
      : ev.report === '質問'
        ? { kind: 'stalled', level: 'info', title: `${ev.id} 質問が放置`, body: `${who}の質問に誰も答えないまま止まっています` }
        : { kind: 'stalled', level: 'info', title: `${ev.id} 止まった疑い`, body: `${who}が報告書「${ev.report ?? '読めない'}」のまま動いていません` };
  } else if (ev.status === 'gone') {
    if (ev.report !== '完了') a = { kind: 'gone', level: 'urgent', title: `${ev.id} 途中で終了`, body: `${who}がいなくなりました（報告書「${ev.report ?? '読めない'}」）` };
  } else if (ev.status === 'idle' || ev.status === 'done') {
    if (ev.report === '質問') a = { kind: 'question', level: 'info', title: `${ev.id} 質問`, body: `${who}の報告書が「質問」です` };
  }
  return a && on.has(a.kind) ? a : null;
}

// 同じ件（title）を windowMs のうちに二度鳴らさない。last は { [title]: 最後に鳴らした ISO }。
// 返す next は窓を過ぎた古い記録を捨てたもの（鳴らすなら title を今に更新済み）。
export function alertThrottle(last, title, nowMs, windowMs) {
  const next = {};
  for (const [k, at] of Object.entries(last ?? {})) {
    const t = Date.parse(at);
    if (Number.isFinite(t) && nowMs - t < windowMs) next[k] = at;
  }
  const fire = !Object.hasOwn(next, title);
  if (fire) next[title] = new Date(nowMs).toISOString();
  return { fire, next };
}

// 知らせの出し方。urgent は request の音・info は done の音。herdr が無いときの予備に macOS の通知。
// web（受け箱の画面が通知を出せる）なら macOS の予備は出さない（画面が SSE の alert で出す。osascript の通知は押すとスクリプトエディタが開くため）。
// tn（{ bin, url }）があれば、予備は osascript の代わりに terminal-notifier（押すと受け箱の画面が開く）。
export function alertCommands(level, title, body, platform, { web = false, tn = null } = {}) {
  const sound = level === 'info' ? 'done' : 'request';
  const cmds = [['herdr', ['notification', 'show', title, '--body', body, '--sound', sound]]];
  if (platform === 'darwin' && !web) cmds.push(macNotifyCommand(title, body, { tn, sound: level === 'info' ? 'Glass' : 'Sosumi' }));
  return cmds;
}

export function renderTemplate(tpl, vars) {
  return tpl.replace(/\{\{(\w+)\}\}/g, (m, k) => {
    if (!(k in vars)) throw new Error(`テンプレートの変数 ${k} がありません`);
    return vars[k];
  });
}

// 表示幅（半角1・全角2）。herdr のサイドバーは幅で切れるので、文字数でなく幅で数える。
export function displayWidth(str) {
  let w = 0;
  for (const ch of str) w += isWide(ch) ? 2 : 1;
  return w;
}

function isWide(ch) {
  const c = ch.codePointAt(0);
  return (
    (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff) || (c >= 0x20000 && c <= 0x3fffd)
  );
}

// 幅に収める（はみ出したら切る）。切ったかどうかも返す＝黙って切らずに知らせるため。
export function fitLabel(label, width) {
  const t = label.trim().replace(/\s+/g, ' ');
  if (displayWidth(t) <= width) return { label: t, cut: false };
  let out = '';
  for (const ch of t) {
    if (displayWidth(out + ch) > width) break;
    out += ch;
  }
  return { label: out, cut: true };
}

export function shq(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

// 作業セッションの herdr 上の置き場所。worktree の依頼も、ブランチを作らない依頼（where: detached）も
// 1本につき1つのワークスペース（サイドバーでリポジトリの下に字下げして出る）。
// where: shared（本体の作業ツリーを共有する前の版の --no-worktree）と where: tab（さらに前の版、
// CoS のワークスペースの中のタブ）は、台帳に残っている分を片付けられるように読むだけ。
export function herdrPlace(w) {
  if (w.where === 'worktree' || w.where === 'detached' || w.where === 'shared') return { kind: 'workspace', id: w.workspace };
  if (w.where === 'tab') return { kind: 'tab', id: w.tab };
  throw new Error(`台帳の where が分かりません: ${w.where}`);
}

// git の worktree を持つ依頼か（片付けで worktree を消す・status で未コミットを数える）。
export function hasOwnWorktree(w) {
  return w.where === 'worktree' || w.where === 'detached';
}

// cos close で worktree を消すときに --force を付けるか。ユーザーの --force に加え、マージ済みで未コミットが無い
// （dirty が '' ＝確かめて空だった）なら付ける＝サブモジュールを持つ worktree は git が --force 無しでは消さないため。
// dirty が null（作業ツリーが無く確かめられない）なら付けない。
export function worktreeRemoveForce({ userForce, merged, pushed = null, dirty }) {
  return Boolean(userForce) || ((merged === true || Boolean(pushed)) && dirty === '');
}

// 見張りが取り込み待ちの作業セッションを、確認依頼を出さずに片付けてよいか。'merged' | 'pushed' | null（null は今までどおり確認依頼）。
// 自分の worktree とブランチを持つ依頼（where worktree）だけが対象。--no-worktree（detached）・引き継ぎ（shared）・tab は対象外。
// ブランチが無い（消された）ものも対象外（何が取り込まれたか確かめられない）。未コミットは確かめて空（''）のときだけ片付ける。
export function autoCloseVia({ where, hasBranch, merged, pushed, dirty }) {
  if (where !== 'worktree' || !hasBranch || dirty !== '') return null;
  if (merged) return 'merged';
  if (pushed) return 'pushed';
  return null;
}

// 題（title）の「PR #N」の N（無ければ null）。引き継ぎ（shared）・--no-worktree（detached）の依頼の自動の片付けに使う。
export function prNumberInTitle(title) {
  const m = /PR #(\d+)/.exec(String(title ?? ''));
  return m ? Number(m[1]) : null;
}

// 見張りが自動の片付けを試す依頼か: 自分の worktree とブランチを持つ依頼（autoCloseVia）と、
// 題に「PR #N」がある引き継ぎ（shared）・--no-worktree（detached）の依頼（prAutoCloseVia）。
export function canAutoClose(w) {
  if (w?.where === 'worktree') return true;
  return (w?.where === 'shared' || w?.where === 'detached') && prNumberInTitle(w.title) !== null;
}

// 引き継ぎ（shared）・--no-worktree（detached）の依頼を、確認依頼を出さずに片付けてよいか。'pr-merged' | 'pr-closed' | null。
// 題に「PR #N」があり、その PR が MERGED か CLOSED（prState は gh pr view N --json state の state。gh が失敗したら null）で、
// 報告書が「完了」のときだけ。detached は自分の worktree を消すので、未コミットが確かめて空（''）で、
// どこにも無いコミット（stranded: HEAD が本体の HEAD にもリモートのブランチにも含まれない）が無いときだけ。
export function prAutoCloseVia({ where, title, report, prState, dirty = null, stranded = false }) {
  if (where !== 'shared' && where !== 'detached') return null;
  if (prNumberInTitle(title) === null || report !== '完了') return null;
  if (where === 'detached' && (dirty !== '' || stranded)) return null;
  if (prState === 'MERGED') return 'pr-merged';
  if (prState === 'CLOSED') return 'pr-closed';
  return null;
}

// 依頼書の本文から、リポジトリの中のパスらしいもの（cos spawn の開いている PR の注意に使う）を拾う。
// 誤検知より取りこぼしを許す: 2段以上（a/b…）で、最後が拡張子つきのファイルか「/」で終わるディレクトリのものだけ。
// 絶対パス・~/・URL・「..」を含むものは拾わない（手元の場所の話で、リポジトリのパスではないことが多い）。
export function briefPaths(text) {
  const out = new Set();
  const re = /(?<![\w./~:@-])(?:\.\/)?((?:[A-Za-z0-9_.@-]+\/)+(?:[A-Za-z0-9_@-][A-Za-z0-9_.@-]*\.[A-Za-z0-9]{1,10}(?![\w/])|(?=[^A-Za-z0-9_.@/-]|$)))/g;
  for (const m of String(text ?? '').matchAll(re)) {
    const path = m[1];
    if (path.split('/').filter(Boolean).length < 2) continue;
    if (path.split('/').some((x) => x === '..' || x === '.')) continue;
    if (/^[\d.]+\//.test(path)) continue; // 1.2/ のような版や日付
    out.add(path);
  }
  return [...out];
}

// 依頼書の中で `#123` と名指ししている PR の番号（その PR 自体の作業なら、注意に出さない）。
export function briefPrRefs(text) {
  return new Set([...String(text ?? '').matchAll(/(?<![\w&])#(\d{1,7})(?!\d)/g)].map((m) => Number(m[1])));
}

// 開いている PR（gh pr list --json number,title,files）のうち、paths と重なるもの。
// ファイルのパスは同じファイル、ディレクトリ（「/」で終わる）はその下のファイルで重なりとみなす。skip は出さない PR の番号。
export function overlappingPrs(paths, prs, skip = new Set()) {
  const out = [];
  for (const pr of prs ?? []) {
    if (skip.has(Number(pr.number))) continue;
    const files = (pr.files ?? []).map((f) => (typeof f === 'string' ? f : f?.path)).filter(Boolean);
    const hit = paths.filter((p) => (p.endsWith('/') ? files.some((f) => f.startsWith(p)) : files.includes(p)));
    if (hit.length) out.push({ number: pr.number, title: pr.title ?? '', paths: hit });
  }
  return out;
}

export function overlapLine(o) {
  return `開いている PR が同じファイルを触っています: #${o.number} ${o.title}（${o.paths.join('、')}）`;
}

// 見張りが取り込み待ちの作業セッションごとに何をするか（autoStaleReviews の段取り）。
// stale は [{ id, ms }]、notYet は確認依頼をまだ出していない id の Set（staleReviewTargets）。
// 返すのは [{ id, ms, tryClose, review }]: tryClose＝自動の片付けを試す、review＝片付かなければ確認依頼を出す。
// 確認依頼を出し済みのもの（review false）も、自分の worktree を持つ依頼なら片付けを試す（push 済みのまま何週間も残っていた）。
// ただし前に試してから retryMs たっていなければ飛ばす（10分ごとに fetch しない）。tried は id → 最後に試した時刻（ms）。
export function autoClosePlan(stale, notYet, workers, { tried = new Map(), nowMs = Date.now(), retryMs = AUTO_CLOSE_RETRY_MS } = {}) {
  const out = [];
  for (const s of stale) {
    const w = workers[s.id];
    const review = notYet.has(s.id);
    const canClose = canAutoClose(w);
    if (!review && (!canClose || nowMs - (tried.get(s.id) ?? -Infinity) < retryMs)) continue;
    out.push({ ...s, tryClose: canClose, review });
  }
  return out;
}

// 自動で片付けた作業セッションの、この CoS の未対応の確認依頼（取り下げる対象）。
export function openReviewsOf(items, chiefDir, id) {
  return items.filter((x) => x.kind === 'review' && x.status === 'open' && x.worker === id && sameDir(x.chief?.dir, chiefDir));
}

// 見張りが自動で片付けた件を CoS に渡す1行（会話でユーザーに一言伝える材料）。
export function autoClosedLine(ev) {
  const why = {
    merged: `${ev.branch} が HEAD にマージ済みで未コミットも無い`,
    pushed: `${ev.branch} が push 済み（${ev.remote}）で未コミットも無い`,
    'pr-merged': `PR #${ev.pr} がマージ済み`,
    'pr-closed': `PR #${ev.pr} がマージされずに閉じられている`,
  }[ev.via] ?? ev.via;
  const wd = ev.withdrawn?.length ? `。未対応だった確認依頼 ${ev.withdrawn.join('・')} は取り下げた` : '';
  const td = ev.teardown && ev.teardown.result !== 'ok' ? `。${ev.teardown.line}` : '';
  const uc = ev.unclosed ? `\n${unclosedNoticeLine(ev.unclosed)}` : '';
  return `${ev.id}${ev.title && ev.title !== ev.id ? `（${ev.title}）` : ''}: 完了のまま残っていたが、${why}ので、聞かずに片付けた（cos close と同じ・控え ${ev.archive}）${wd}${td}。ユーザーに一言伝える${uc}`;
}

// 見張りの unclosed（締め忘れ・続きの出し忘れ）を CoS に渡す1行。音は鳴らさない。
const UNCLOSED_WHY = { answer: 'ユーザーの答えのあと', followup: 'ユーザーの続きの指示のあと', tell: '締めでない読むだけのあと', none: '読んでから CoS の項目が1つも無いまま' };
export function unclosedLine(ev) {
  return `指示 ${ev.id}「${ev.title}」: 「CoS の番」のまま ${ev.hours} 時間（${UNCLOSED_WHY[ev.why] ?? ev.why}）。動いている作業セッションも未対応の項目も無い＝締め忘れか、続きの出し忘れ。終わったなら cos tell --reply-to ${ev.id} --closes、続くなら続きを出す（cos ask・todo・spawn --reply-to ${ev.id}）、止めている理由があるならそれを cos tell --reply-to ${ev.id} で伝える`;
}

// 片付けた作業セッション w の元の指示がまだ締まっていなければ { id, title, … }（unclosedAfterClose）。
// 受け箱・台帳が読めなければ null（知らせを出せないだけで、片付けは止めない）。items を渡せば受け箱を読み直さない。
function unclosedFor(ctx, w, items = null) {
  if (!w?.replyTo) return null;
  try {
    return unclosedAfterClose(items ?? listItems(inboxDir()).items, Object.values(readLedger(ctx).workers), w);
  } catch {
    return null;
  }
}

// `gh pr list --head <branch> --state merged --json number,headRefOid` の出力から、先頭が sha と同じ PR を
// 「PR #N（マージ済み）」の形で返す。無ければ null。
export function mergedPrFor(out, sha) {
  let list;
  try {
    list = JSON.parse(String(out ?? ''));
  } catch {
    return null;
  }
  const pr = Array.isArray(list) ? list.find((p) => p && p.headRefOid === sha) : null;
  return pr ? `PR #${pr.number}（マージ済み）` : null;
}

// `git branch -r --contains <sha>` の出力から、そのコミットを含むリモートのブランチ名を返す（`origin/HEAD -> origin/main` の行は除く）。
// 1つ以上あれば、ブランチの中身は push 済み＝cos close はマージ済みと同じに片付けてよい。
export function remoteBranchesContaining(out) {
  return String(out ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.includes(' -> '));
}

// 報告書が「完了」になった時刻（ms）。見張りの出来事（events.jsonl の kind 'event'＝ターンの終わりと報告書の状態）のうち、
// 立ててから（createdAt）のこの依頼のもので、最後まで「完了」が続いている並びの最初のターンの終わり。
// 見張りが記録していない（最後の出来事が「完了」でない・出来事が無い）なら報告書の更新時刻（reportMtimeMs）。
export function doneSinceMs({ id, createdAt, events, reportMtimeMs }) {
  const t0 = createdAt ? Date.parse(createdAt) - 1000 : -Infinity;
  let start = null;
  for (const e of events) {
    if (e.kind !== 'event' || e.id !== id || !(Date.parse(e.at) >= t0)) continue;
    start = e.report === '完了' ? (start ?? Date.parse(e.at)) : null;
  }
  return start ?? reportMtimeMs ?? null;
}

// 取り込み待ち＝報告書が「完了」になってから hours 時間以上たち、まだ片付いていない。たっていれば経過（ms）、でなければ null。
export function staleDoneMs({ report, doneMs, nowMs, hours }) {
  if (report !== '完了' || doneMs === null || doneMs === undefined || !(hours >= 0)) return null;
  const ms = nowMs - doneMs;
  return ms >= hours * 3_600_000 ? ms : null;
}

// 取り込み待ちの経過の書き方。2日未満は時間、それ以上は日（切り捨て）。
export function staleLabel(ms) {
  const h = Math.floor(ms / 3_600_000);
  return `← 取り込み待ち（完了から ${h < 48 ? `${h} 時間` : `${Math.floor(h / 24)} 日`}）`;
}

// cos land の判断。止まる理由（reason）か、すること（action: 'ff'＝そのまま ff・'rebase'＝載せ直してから ff・'already'＝取り込み済み）。
// agentStatus: herdr のエージェントの状態（いなければ null）。dirty: 作業ツリーの git status --porcelain（作業ツリーが無ければ null）。
// headInBranch: CoS のツリーの HEAD をブランチが含む。branchInHead: ブランチが HEAD に含まれる（＝取り込み済み）。
// landRequiresReview: その作業セッションの --worker の確認依頼に、この CoS の承認が付いているか。
export function hasApprovedReview(items, chiefDir, id) {
  return items.some((x) => x.kind === 'review' && x.worker === id && x.chief?.dir === chiefDir && x.status === 'answered' && x.answer?.choice === 'approve');
}

export function landPlan({ where, agentStatus, reportState: rs, dirty, headInBranch, branchInHead }) {
  if (where !== 'worktree') return { reason: 'ブランチのある依頼（worktree）ではありません' };
  if (agentStatus === 'working') return { reason: '作業セッションがまだ作業中です（ターンが終わってから）' };
  if (rs !== '完了') return { reason: `報告書の状態が「${rs ?? '読めない'}」です（「完了」のときだけ取り込む）` };
  if (dirty === null) return { reason: '作業ツリーがありません' };
  if (dirty !== '') return { reason: `作業ツリーに未コミットの変更があります:\n${dirty}` };
  if (branchInHead) return { action: 'already' };
  return { action: headInBranch ? 'ff' : 'rebase' };
}

// cos watch がスリープを止める caffeinate をどうするか。'start'・'stop'・null（そのまま）。macOS だけ・keepAwake が false なら何もしない
// （切ったときに走っていれば止める）。active＝動いている作業セッションの数・running＝caffeinate が生きているか。
export function keepAwakeAction({ platform, enabled, active, running }) {
  const want = platform === 'darwin' && enabled !== false && active > 0;
  if (want && !running) return 'start';
  if (!want && running) return 'stop';
  return null;
}

// 作業セッションを立てる前に流す準備（cos.json の setup）。worktree の依頼は既定で流し（--no-setup で止める）、
// ブランチを作らない調査・レビューの依頼は既定で流さない（依存を入れないことが多い＝速さを取る。--setup で流す）。
export function setupFor(where, opt, cfgSetup) {
  if (!cfgSetup) return null;
  if (where === 'worktree') return opt['no-setup'] ? null : cfgSetup;
  if (where === 'detached') return opt.setup && !opt['no-setup'] ? cfgSetup : null;
  return null;
}

// 片付けで worktree を消す前に流す後始末（cos.json の teardown）と時間切れ（秒）。無ければ null。
// setup と同じ選び方: CoS のリポジトリの依頼はその cos.json（hubCfg）、--repo の依頼は repos の項目（repoEnt）の teardown →
// 対象の cos.json（targetCfg）の teardown。自分の worktree を持たない依頼（shared・tab）では流さない。
export function teardownFor(w, { hubCfg, repoEnt = null, targetCfg = null }) {
  if (!hasOwnWorktree(w)) return null;
  const cfg = w.repo ? targetCfg : hubCfg;
  const cmd = w.repo ? (repoEnt && typeof repoEnt === 'object' && repoEnt.teardown) || targetCfg?.teardown : hubCfg?.teardown;
  if (!cmd) return null;
  const sec = Number(cfg?.teardownTimeoutSec);
  return { cmd, timeoutSec: sec > 0 ? sec : DEFAULT_CFG.teardownTimeoutSec };
}

// 後始末を流す（sh -c・cwd は worktree）。投げない。{ result: 'ok' | 'failed' | 'timeout', line: 出力の最後に出す1行 }。
export function runTeardown({ cmd, timeoutSec }, { cwd, env = process.env }) {
  const t0 = Date.now();
  const r = spawnSync('sh', ['-c', cmd], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutSec * 1000, maxBuffer: 16 * 1024 * 1024 });
  const last = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.split('\n').map((l) => l.trim()).filter(Boolean).pop();
  if (r.error?.code === 'ETIMEDOUT') return { result: 'timeout', line: `後始末（teardown）が ${timeoutSec} 秒で終わらないので止めた（片付けは続けた）` };
  if (r.error) return { result: 'failed', line: `後始末（teardown）を流せなかった: ${r.error.message}（片付けは続けた）` };
  if (r.status !== 0) return { result: 'failed', line: `後始末（teardown）が失敗した（終了コード ${r.status ?? r.signal}${last ? `: ${last.slice(0, 200)}` : ''}）。片付けは続けた` };
  return { result: 'ok', line: `後始末（teardown）を流した（${Math.round((Date.now() - t0) / 1000)} 秒）` };
}

// ── 週1回の振り返り ──

// ローカル時刻の日付（YYYY-MM-DD）。「同じ日に二度知らせない」の判定に使う。
export function localDay(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// TODO の行の期日（YYYY-MM-DD）。未完了の行（`- [ ]`）の頭の太字が日付で始まるときだけ読む。
// 「2026-11-22」「11/22」「11/22 16:30 以降」「11/21(金) 以降」など。読めなければ null。
// 行の読み方・年の扱い・期日の種類は todofile.mjs の parseTodos（cos todo-file・受け箱の画面と同じ関数）。
// 太字の途中の日付（「…は 11/4 本番済み」のような経緯）は期日でないので読まない。
// 起きた日（「11/4 見つかった」「11/9 確認済み」＝dueKind since）は約束ではないので null。
export function todoDueDay(line, today) {
  const t = parseTodos(String(line), today).todos[0];
  return t && !t.done && t.readable && t.due && t.dueKind !== 'since' ? t.due : null;
}

// TODO の本文から「期日の来た」未完了の行を返す（行の頭から最大 width 文字）: 締切が today（YYYY-MM-DD）か過ぎたもの（dueState の
// overdue・today）と、着手日が来たもの（startable。後で確かめる約束は着手日で書くため）。起きた日（noted）・先のもの・いつでもは出さない。
// 期日が今日のものを先に、そのあと過ぎたものを、それぞれファイルの順で。
export function dueTodos(text, today, width = 200) {
  const now = [];
  const past = [];
  for (const t of parseTodos(String(text), today).todos) {
    if (t.done || !['overdue', 'today', 'startable'].includes(dueState(t, today))) continue;
    const line = t.raw.trim();
    (t.due === today ? now : past).push(line.length > width ? `${line.slice(0, width)}…` : line);
  }
  return [...now, ...past];
}

// 振り返りの期限。since（今の期間の始まり＝前回の振り返りを終えた時）から intervalDays 日。
// notify＝見張りが retro-due を出すか。期限を過ぎていても、同じ日（ローカル）にもう知らせていれば出さない。
export function retroDue(retro, intervalDays, nowMs) {
  const dueAt = Date.parse(retro.since) + intervalDays * DAY_MS;
  const due = nowMs >= dueAt;
  const notify = due && (!retro.notifiedAt || localDay(Date.parse(retro.notifiedAt)) !== localDay(nowMs));
  return { dueAt, due, notify };
}

// 見張りの1周の判断。作業セッションが0本でも終わらない（期限の知らせを待つ＝起動しっぱなしの CoS でも週1回起こす）。
// 作業セッションの出来事を先に出す（急ぐ）。定期の見回り（periodic）・振り返りは次の見張りで拾える。
export function watchStep({ events, periodic = [], retroNotify, timedOut }) {
  if (events.length > 0) return 'events';
  if (periodic.length > 0) return 'periodic';
  if (retroNotify) return 'retro-due';
  if (timedOut) return 'timeout';
  return 'wait';
}

// ───── 見張りの入れ替え（reload） ─────
// node は起動時にモジュールを読むので、走っている見張りはスキルを更新しても古いコードのまま動く。
// 見張りは1周ごとに自分のコード（scripts/*.mjs と、画面と共用の inbox-ui/thread.js。symlink を解いた実体）の
// 更新時刻を見て、起動時から変わっていたら、出来事を拾う前に終わる（出来事は渡し済みにしないので、次の見張りが出す）。

// 見張りのコードのファイル（symlink を解いた実体の絶対パス）。
export function watchCodeFiles(scriptDir = dirname(realpathSync(fileURLToPath(import.meta.url)))) {
  const files = readdirSync(scriptDir).filter((f) => f.endsWith('.mjs')).map((f) => join(scriptDir, f));
  const thread = join(scriptDir, '..', 'inbox-ui', 'thread.js');
  if (existsSync(thread)) files.push(resolve(thread));
  return files.sort();
}

// ファイル → 更新時刻（ms。読めなければ null）。
export function codeStamp(files) {
  const out = {};
  for (const f of files) {
    try {
      out[f] = statSync(f).mtimeMs;
    } catch {
      out[f] = null;
    }
  }
  return out;
}

// 入れ替えるかの判断（純関数）。base: 起動時の codeStamp。cur: 今の codeStamp。startMs: プロセスが起動した時刻
// （起動してから base を取るまでに変わったファイルも数える）。st: 周をまたぐ状態 { sig, since, failedSig }（書き換える）。
// 変わったファイルの組（と時刻）が settleMs のあいだ動かず、最後の更新からも settleMs たっていれば 'ready'（編集の途中で読み込まない）。
// 前に確かめて読めなかった組（failedSig）と同じなら 'none'（読めないコードで終わり続けない。組が変われば確かめ直す）。
// 消えたファイル・先の時刻（時計のずれ）のファイルは数えない。返すのは { action: 'none'|'settling'|'ready', changed, sig }。
export function reloadStep({ base, cur, startMs, nowMs, settleMs = 3000, st }) {
  const changed = Object.keys(cur)
    .filter((f) => cur[f] != null && cur[f] <= nowMs + 60_000 && (cur[f] !== base[f] || cur[f] > startMs))
    .sort();
  if (!changed.length) {
    Object.assign(st, { sig: null, since: null });
    return { action: 'none', changed, sig: null };
  }
  const sig = JSON.stringify(changed.map((f) => [f, cur[f]]));
  if (sig === st.failedSig) return { action: 'none', changed, sig };
  if (sig !== st.sig) Object.assign(st, { sig, since: nowMs });
  const latest = Math.max(...changed.map((f) => cur[f]));
  const settled = nowMs - st.since >= settleMs && nowMs - latest >= settleMs;
  return { action: settled ? 'ready' : 'settling', changed, sig };
}

// 新しいコードが読み込めるか。変わったファイルを node --check にかけ、cos.mjs を読み込んで help を出させる
// （import の食い違い・読み込み時のエラーも拾う）。読めれば null、読めなければ理由の文。
export function checkNewCode(changed, cosPath = realpathSync(fileURLToPath(import.meta.url))) {
  const run = (args) => spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 30_000 });
  for (const f of changed) {
    const r = run(['--check', f]);
    if (r.status !== 0) return `${basename(f)}: ${(r.stderr || r.error?.message || `終了コード ${r.status}`).trim().split('\n').slice(0, 5).join(' ／ ')}`;
  }
  const r = run([cosPath, 'help']);
  if (r.status !== 0) return `cos.mjs を読み込めない: ${(r.stderr || r.error?.message || `終了コード ${r.status}`).trim().split('\n').slice(-3).join(' ／ ')}`;
  return null;
}

// ───── 定期の見回り（cos.json の periodic） ─────
// 例 { "name": "slack-check", "everyMin": 30, "hours": "09:00-20:00", "days": "mon-fri" }。
// hours・days は省略でき、省略したら常に対象。時刻はローカル時刻で判定する（hours の終わりは含まない）。
// 決まった時刻に1日1回なら everyMin・hours の代わりに at: "19:30"（その日の at から 24:00 までに1回。寝ていて逃したら起きたときに出す）。
// skipIfToday: "evening"（か "brief"）を書くと、この CoS のその日のまとめが受け箱にもうあれば走らせず、実施したことにする（ボタンで先に出した日）。
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const PERIODIC_SKIP_KINDS = ['evening', 'brief'];

// cos.json の periodic を読む。形が違えば Error（repoCtx が die にする）。
// 返すのは [{ name, everyMin, hours: { from, to }（0:00 からの分）| null, days: Set<0..6> | null, hoursText, daysText, at（分）| null, skipIfToday, run }]。
// at のあるものは everyMin を 1440、hours を at〜24:00 として持つ（判定は periodicDue・periodicNextAt が at で分ける）。
export function parsePeriodic(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw new Error(`periodic が配列ではありません: ${JSON.stringify(list)}`);
  const out = [];
  for (const p of list) {
    const where = `periodic の ${JSON.stringify(p)}`;
    if (!p || typeof p !== 'object') throw new Error(`${where} がオブジェクトではありません`);
    if (typeof p.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/.test(p.name)) throw new Error(`${where}: name が不正です（英数字・. _ - の 1〜41 文字）`);
    if (out.some((x) => x.name === p.name)) throw new Error(`periodic の name「${p.name}」が重なっています`);
    let at = null;
    if (p.at != null && p.at !== '') {
      const m = String(p.at).match(/^(\d{1,2}):(\d{2})$/);
      at = m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
      if (!m || Number(m[2]) > 59 || !(at >= 0 && at < 1440)) throw new Error(`${where}: at は "19:30" の形（00:00〜23:59）`);
      if (p.everyMin != null || (p.hours != null && p.hours !== '')) throw new Error(`${where}: at（決まった時刻に1日1回）と everyMin・hours は一緒に書けません`);
    }
    const everyMin = at !== null ? 1440 : Number(p.everyMin);
    if (!(everyMin > 0)) throw new Error(`${where}: everyMin が正の数ではありません（決まった時刻に1日1回なら at: "19:30"）`);
    if (p.skipIfToday != null && !PERIODIC_SKIP_KINDS.includes(p.skipIfToday)) throw new Error(`${where}: skipIfToday は ${PERIODIC_SKIP_KINDS.join('・')} のどれか（その日のまとめが受け箱にあれば走らせない）`);
    let hours = at !== null ? { from: at, to: 1440 } : null;
    if (at === null && p.hours != null && p.hours !== '') {
      const m = String(p.hours).match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
      const from = m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
      const to = m ? Number(m[3]) * 60 + Number(m[4]) : NaN;
      if (!m || Number(m[2]) > 59 || Number(m[4]) > 59 || !(from >= 0 && from < to && to <= 1440)) {
        throw new Error(`${where}: hours は "09:00-20:00" の形で、始まりが終わりより前（日をまたがない・終わりは 24:00 まで）`);
      }
      hours = { from, to };
    }
    let days = null;
    if (p.days != null && p.days !== '') {
      days = new Set();
      for (const part of String(p.days).toLowerCase().split(',').map((s) => s.trim())) {
        const [a, b] = part.split('-').map((s) => WEEKDAYS.indexOf(s.trim()));
        if (a < 0 || (part.includes('-') && !(b >= 0)) || part.split('-').length > 2) throw new Error(`${where}: days は "mon-fri"・"mon,wed,fri"・"sat-sun" の形（sun mon tue wed thu fri sat）`);
        if (!part.includes('-')) days.add(a);
        else for (let d = a; ; d = (d + 1) % 7) {
          days.add(d);
          if (d === b) break;
        }
      }
    }
    out.push({ name: p.name, everyMin, hours, days, hoursText: at !== null ? null : hours ? String(p.hours) : null, daysText: days ? String(p.days) : null, at, atText: at !== null ? String(p.at).padStart(5, '0') : null, skipIfToday: p.skipIfToday ?? null, run: parsePeriodicRun(p.run, where) });
  }
  return out;
}

// periodic の1件の run（裏で claude -p に見回らせる）。無ければ null（今までどおり CoS を起こす）。
// { prompt: 指示のファイル（cos.json のあるディレクトリから・~ と絶対パスも可）, model?, apply?: 反映まで, timeoutSec?: 既定 900,
//   allowedTools?: 許す道具, disallowedTools?: 禁じる道具, wakeAfterFailures?: 何回続けて失敗したら CoS を起こすか（既定 2） }
const STR_LIST = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim());
export function parsePeriodicRun(r, where = 'run') {
  if (r == null || r === false) return null;
  if (typeof r !== 'object' || Array.isArray(r)) throw new Error(`${where}: run がオブジェクトではありません`);
  if (typeof r.prompt !== 'string' || !r.prompt.trim()) throw new Error(`${where}: run.prompt（指示のファイル）がありません`);
  if (r.model != null && (typeof r.model !== 'string' || !r.model.trim())) throw new Error(`${where}: run.model は文字列`);
  if (r.apply != null && typeof r.apply !== 'boolean') throw new Error(`${where}: run.apply は true か false`);
  const timeoutSec = r.timeoutSec == null ? 900 : Number(r.timeoutSec);
  if (!(timeoutSec > 0)) throw new Error(`${where}: run.timeoutSec は正の数`);
  const wakeAfterFailures = r.wakeAfterFailures == null ? 2 : Number(r.wakeAfterFailures);
  if (!(Number.isInteger(wakeAfterFailures) && wakeAfterFailures >= 1)) throw new Error(`${where}: run.wakeAfterFailures は 1 以上の整数`);
  for (const k of ['allowedTools', 'disallowedTools']) if (r[k] != null && !STR_LIST(r[k])) throw new Error(`${where}: run.${k} は空でない文字列の配列`);
  return { prompt: r.prompt.trim(), model: r.model?.trim() || null, apply: r.apply === true, timeoutSec, wakeAfterFailures, allowedTools: r.allowedTools ?? [], disallowedTools: r.disallowedTools ?? [] };
}

// ms 以降で最初に時間帯の中にいる時刻（ms が時間帯の中なら ms）。見つからなければ null。
export function periodicWindowFrom(p, ms) {
  for (let i = 0; i <= 8; i++) {
    const day = new Date(ms);
    day.setHours(0, 0, 0, 0);
    day.setDate(day.getDate() + i);
    if (p.days && !p.days.has(day.getDay())) continue;
    if (!p.hours) return i === 0 ? ms : day.getTime();
    const start = new Date(day);
    start.setHours(Math.floor(p.hours.from / 60), p.hours.from % 60, 0, 0);
    const end = new Date(day);
    end.setHours(Math.floor(p.hours.to / 60), p.hours.to % 60, 0, 0);
    if (ms < start.getTime()) return start.getTime();
    if (ms < end.getTime()) return ms;
  }
  return null;
}

export function inPeriodicWindow(p, ms) {
  return periodicWindowFrom(p, ms) === ms;
}

// 今日の時間帯の始まり（dueSince の下限）。hours が無ければ、days があれば今日の 0:00・どちらも無ければ null。
function periodicTodayStart(p, ms) {
  if (!p.hours && !p.days) return null;
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  if (p.hours) d.setHours(Math.floor(p.hours.from / 60), p.hours.from % 60, 0, 0);
  return d.getTime();
}

// periodic の1件が、いま出す時か。st は periodic.json の1件（{ lastDone, lastEmitted }・無ければ {}）。
// 前回の実施（done）からも、前回出した時刻からも everyMin を過ぎ、いまが時間帯の中なら due。
// dueSince は出すべきになった時刻（前回の実施 + everyMin と今日の時間帯の始まりの遅い方。実施の記録が無ければ時間帯の始まり）。
// at のあるもの: いまが今日の at〜24:00 の中で、前回の実施・出した時刻が今日の at より前なら due（dueSince は今日の at）。
export function periodicDue(p, st = {}, nowMs) {
  const every = p.everyMin * 60_000;
  const done = st.lastDone ? Date.parse(st.lastDone) : null;
  const emitted = st.lastEmitted ? Date.parse(st.lastEmitted) : null;
  const base = Math.max(done ?? -Infinity, emitted ?? -Infinity);
  const inWindow = inPeriodicWindow(p, nowMs);
  if (p.at != null) {
    const todayAt = periodicTodayStart(p, nowMs);
    const due = inWindow && base < todayAt;
    return { due, inWindow, dueSince: due ? todayAt : null };
  }
  const due = inWindow && (base === -Infinity || nowMs - base >= every);
  let dueSince = null;
  if (due) {
    const today = periodicTodayStart(p, nowMs);
    const fromDone = done === null ? null : done + every;
    dueSince = Math.max(fromDone ?? -Infinity, today ?? -Infinity);
    if (dueSince === -Infinity || dueSince > nowMs) dueSince = nowMs;
  }
  return { due, inWindow, dueSince };
}

// 次に出す時刻（いま出す時ならいま）。base（前回の実施か出した時刻の遅い方）+ everyMin 以降で最初の時間帯の中。
export function periodicNextAt(p, st = {}, nowMs) {
  const done = st.lastDone ? Date.parse(st.lastDone) : null;
  const emitted = st.lastEmitted ? Date.parse(st.lastEmitted) : null;
  const base = Math.max(done ?? -Infinity, emitted ?? -Infinity);
  if (p.at != null) {
    // 今日の分を済ませていれば明日の 0:00 から探す（at〜24:00 の時間帯の始まり＝次の at）
    if (base < periodicTodayStart(p, nowMs)) return periodicWindowFrom(p, nowMs);
    const next = new Date(nowMs);
    next.setHours(0, 0, 0, 0);
    next.setDate(next.getDate() + 1);
    return periodicWindowFrom(p, next.getTime());
  }
  const t0 = base === -Infinity ? nowMs : Math.max(base + p.everyMin * 60_000, nowMs);
  return periodicWindowFrom(p, t0);
}

// 見張りの自動の時間切れ（秒）を、次にどれかの periodic を出す時刻（periodicNextAt）より前に来ないように延ばす。
// 夜のあいだに時間切れ（10800 秒）で見張りが終わり、張り直されないまま、朝の periodic が CoS の起きるまで出なかったため。
// 見張りは1周ごとに periodic を見るので、次の periodic が既定より近ければ既定のままでよい（その時刻に periodic を出して終わる）。
// 余裕（PERIODIC_TIMEOUT_MARGIN_SEC）は、periodic の時刻と時間切れが同じ周に重ならないため。
// items は periodic.json の items（{ name: { lastDone, lastEmitted } }）。読めなければ {} を渡す（記録が無い＝時間帯の始まりで出す、として数える）。
const PERIODIC_TIMEOUT_MARGIN_SEC = 60;
export function periodicTimeoutSec(autoSec, periodic, nowMs, items = {}) {
  const next = periodic.map((p) => periodicNextAt(p, items[p.name] ?? {}, nowMs)).filter((x) => x != null);
  if (!next.length) return autoSec;
  return Math.max(autoSec, Math.ceil((Math.min(...next) - nowMs) / 1000) + PERIODIC_TIMEOUT_MARGIN_SEC);
}

export function periodicRule(p) {
  return [p.at != null ? `毎日 ${p.atText} に1回` : `${p.everyMin} 分ごと`, p.hoursText, p.daysText, p.skipIfToday ? `その日の${KIND_LABEL[p.skipIfToday] ?? p.skipIfToday}があれば走らない` : null, p.run ? '裏で実行' : null].filter(Boolean).join('・');
}

// ───── 裏の見回り（periodic の run） ─────
// 見張りは時刻になったら CoS を起こす代わりに `cos periodic run <name>` を切り離して起こす。それが claude -p に
// 指示のファイルを渡し、最後の1行 COS-RESULT を読んで、done・結果の記録・CoS を起こすかを決める。
// CoS を起こすのは URGENT・見回り役が CoS の判断を求めた・失敗が wakeAfterFailures 回続いた、のときだけ
// （<状態の置き場所>/periodic-runs/wake/ に置き、見張りが出来事 periodic-run として出す）。

// ローカル時刻の 'YYYY-MM-DD HH:MM +09:00'。
export function fmtLocalStamp(ms) {
  const d = new Date(ms);
  const p2 = (n) => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const tz = `${off >= 0 ? '+' : '-'}${p2(Math.floor(Math.abs(off) / 60))}:${p2(Math.abs(off) % 60)}`;
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())} ${tz}`;
}

// sinceMs〜untilMs にかかるローカルの日ごとの 'on:YYYY-MM-DD'（空白区切り）。
export function periodicRunDates(sinceMs, untilMs) {
  const out = [];
  const d = new Date(Math.min(sinceMs, untilMs));
  d.setHours(0, 0, 0, 0);
  for (let i = 0; i < 60 && d.getTime() <= untilMs; i++) {
    out.push(`on:${fmtLocalStamp(d.getTime()).slice(0, 10)}`);
    d.setDate(d.getDate() + 1);
  }
  return out.join(' ');
}

export const RUN_RESULT_MARK = 'COS-RESULT';
// 指示のファイルに範囲を埋め、反映の可否と、返し方の決まり（最後の1行）を足す。
export function periodicRunPrompt(template, { sinceMs, untilMs, apply }) {
  const body = template
    .replaceAll('{{SINCE}}', fmtLocalStamp(sinceMs))
    .replaceAll('{{UNTIL}}', fmtLocalStamp(untilMs))
    .replaceAll('{{DATES}}', periodicRunDates(sinceMs, untilMs))
    .replaceAll('{{DAY}}', fmtLocalStamp(untilMs).slice(0, 10));
  return `${body.trimEnd()}

---
（起動する側＝cos からの指示）
- ${apply ? '反映まで行う。' : '反映はしない（返すだけ。TODO・受け箱には書かない）。'}
- 返しの最後の行に、次の形の JSON を1行で必ず書く（前に何も付けず、この行のあとに何も書かない）:
${RUN_RESULT_MARK} {"seenUntil":"<確かめられた最新の時刻 ISO 8601>","unconfirmed":"<未確認の範囲。無ければ空文字>","urgent":<URGENT の件数>,"needsCos":<CoS（右腕）の判断が要るなら true>,"summary":"<結果の1行の要約>"}
`;
}

// 返しの最後の COS-RESULT 行を読む（無い・読めなければ null）。
export function parseRunResult(text) {
  const lines = String(text ?? '').split('\n').map((l) => l.trim().replace(/^`+|`+$/g, '')).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith(RUN_RESULT_MARK)) continue;
    try {
      const o = JSON.parse(lines[i].slice(RUN_RESULT_MARK.length).trim());
      return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
    } catch {
      return null;
    }
  }
  return null;
}

// 1回の裏の実行の判定（純関数）。run: { code, timedOut, isError, text, error }。
// startedAtMs＝見回りの「いま」（UNTIL）。lastDoneMs＝前回の実施。failStreak＝続いた失敗の数（partial も数える）。
// 返すのは { status: 'ok'|'partial'|'fail', doneAt: ISO|null, failStreak, wake: [理由], summary, result }。
export function periodicRunOutcome(run, { startedAtMs, lastDoneMs = null, failStreak = 0, wakeAfterFailures = 2 }) {
  const wake = [];
  let status;
  let doneAt = null;
  let summary;
  const result = run.code === 0 && !run.timedOut && !run.isError ? parseRunResult(run.text) : null;
  if (run.timedOut) summary = '時間切れで止めた';
  else if (run.code !== 0 || run.isError) summary = `失敗（${run.error || `終了コード ${run.code}`}）`;
  else if (!result) summary = `返しの最後に ${RUN_RESULT_MARK} の行が無い`;
  if (!result) status = 'fail';
  else {
    summary = String(result.summary ?? '').trim() || '（要約なし）';
    const unconfirmed = String(result.unconfirmed ?? '').trim();
    if (!unconfirmed || /^(なし|無し|none)$/i.test(unconfirmed)) {
      status = 'ok';
      doneAt = new Date(startedAtMs).toISOString();
    } else {
      status = 'partial';
      summary = `${summary}（未確認: ${unconfirmed}）`;
      const seen = Date.parse(result.seenUntil ?? '');
      // 見えた最新の時刻まで進める（前回より後・いまより前のときだけ）
      if (seen > (lastDoneMs ?? -Infinity) && seen <= startedAtMs) doneAt = new Date(seen).toISOString();
    }
    if (Number(result.urgent) > 0) wake.push(`URGENT ${Number(result.urgent)} 件`);
    if (result.needsCos === true) wake.push('見回り役が CoS の判断を求めた');
  }
  const streak = status === 'ok' ? 0 : failStreak + 1;
  if (streak > 0 && streak % wakeAfterFailures === 0) wake.push(`${status === 'fail' ? '失敗' : '未確認'}が ${streak} 回続いた`);
  return { status, doneAt, failStreak: streak, wake, summary, result };
}

// 裏の claude -p に渡す引数（指示は標準入力から）。投稿などの道具は disallowedTools で消し、許していないものは聞かずに断る。
export function periodicRunArgs(run) {
  const args = ['-p', '--output-format', 'json', '--permission-mode', 'dontAsk', '--permission-prompts', 'none'];
  if (run.model) args.push('--model', run.model);
  if (run.allowedTools.length) args.push('--allowedTools', ...run.allowedTools);
  if (run.disallowedTools.length) args.push('--disallowedTools', ...run.disallowedTools);
  return args;
}

// 裏の claude -p の環境。herdr のペインや CoS のセッションの印を外す（CoS のペインの状態を書き換えない・CoS と見なされない）。
export function periodicRunEnv(env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (!/^(HERDR_|CLAUDECODE$|CLAUDE_CODE_SESSION|CLAUDE_CODE_ENTRYPOINT$|COS_WORKER)/.test(k)) out[k] = v;
  out.COS_PERIODIC_RUN = '1';
  return out;
}

// 依頼書のうち CoS が書いた部分（前置き・リポジトリの決まりを除く）。renderBrief が最初の「## 依頼」の後ろに置く。
export function briefBody(rendered) {
  const mark = '\n## 依頼\n\n';
  const i = rendered.indexOf(mark);
  return i < 0 ? null : rendered.slice(i + mark.length).trim();
}

// cos send の注意。追加の指示が limit 回を超えたら、区切って取り込む・残りは別の依頼で立てる、を促す文を返す（無ければ null）。
// 1つの作業セッションに感想を送り足し続けると、どこで何が決まったか追えなくなり、取り込みも遅れる。
export function sendWarning(id, count, limit) {
  const n = Number(limit);
  if (!(n > 0) || count <= n) return null;
  return `注意: ${id} への追加の指示はこれで ${count} 回目です（sendWarnAt ${n}）。いったん区切って取り込み、残りの直しは別の項目で立てることを考えてください。`;
}

// 台帳の1件と出来事の記録から、振り返りの数字を出す。
// 同じ ID を立て直したときに前の回の出来事を数えないよう、台帳の createdAt より前は捨てる
// （spawned の出来事は台帳を書いた直後に記録されるので 1 秒の幅を持たせる）。
export function requestStats(w, events) {
  const t0 = Date.parse(w.createdAt) - 1000;
  const mine = events.filter((e) => e.id === w.id && Date.parse(e.at) >= t0);
  const turns = mine.filter((e) => e.kind === 'event');
  const closed = mine.find((e) => e.kind === 'closed');
  return {
    sends: mine.filter((e) => e.kind === 'sent').length,
    questions: new Set(turns.filter((e) => e.report === '質問').map((e) => e.seq)).size,
    blocked: turns.filter((e) => e.status === 'blocked').length,
    doneAt: turns.find((e) => e.report === '完了')?.at ?? null,
    forced: w.forced ?? closed?.forced ?? null,
  };
}

// CoS の会話ログ（Claude Code の jsonl を1行ずつ JSON にしたもの）から、ユーザーが打った発言だけを拾う。
// 打った発言＝type:user で origin.kind が human のもの・ターンの途中で届いた発言（attachment の queued_command で
// origin.kind が human）。ツールの結果・スキルの本文（isMeta）・要約・スラッシュコマンド・他のセッションからの
// メッセージ・バックグラウンドの通知は入れない。同じ文が 2 分以内に二重に記録されていれば1つにする。
const NOT_TYPED = /^\s*<(command-message|command-name|command-args|local-command-|task-notification|cross-session-message|agent-message|system-reminder)/;
export function humanUtterances(entries, sinceMs, untilMs) {
  const out = [];
  for (const o of entries) {
    let content;
    let at;
    if (o.type === 'user' && o.origin?.kind === 'human' && !o.isMeta && !o.isCompactSummary) {
      content = o.message?.content;
      at = o.timestamp;
    } else if (o.type === 'attachment' && o.attachment?.type === 'queued_command' && o.attachment.origin?.kind === 'human') {
      content = o.attachment.prompt;
      at = o.attachment.timestamp ?? o.timestamp;
    } else continue;
    const text = textOf(content).trim();
    if (!text || NOT_TYPED.test(text)) continue;
    const t = Date.parse(at);
    if (!(t >= sinceMs && t < untilMs)) continue;
    if (out.some((u) => u.text === text && Math.abs(u.t - t) < 120_000)) continue;
    out.push({ t, text });
  }
  return out.sort((a, b) => a.t - b.t);
}

function textOf(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.filter((x) => x?.type === 'text').map((x) => x.text).join('\n');
  return '';
}

// 作業セッションの会話ログの行（entries）から、sinceMs より後にユーザーがペインに直接打った発言だけを返す（{ t, text }・古い順）。
// cos send・cos spawn が入れた文も会話ログではユーザーの発言と同じ形になるので、台帳の側と照らして外す:
// - own: CoS が入れたと文だけで分かるもの（最初の指示・msg-NN.md を読ませる一文。どちらも依頼ごとのパスが入る）
// - sends: 出来事の記録の kind 'sent'（{ at, text }）。1件につき、同じ文の発言を1つだけ外す（順番待ちに入ると、読まれるまで
//   時刻がずれるので1時間まで見る）。text の無い古い記録は、送った時刻から2秒以内のいちばん近い発言を1つだけ外す。
// 貼り付けの印（<pasted_content>）は、複数行の cos send にも付くので、外してから比べる。
export function directUtterances(entries, { sinceMs, own = [], sends = [] }) {
  const flat = (t) => t.replace(/<\/?pasted_content[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const ownSet = new Set(own.map(flat));
  let us = humanUtterances(entries.filter((o) => o && !o.isSidechain), 0, Infinity)
    .map((u) => ({ t: u.t, text: flat(u.text) }))
    .filter((u) => u.text && !ownSet.has(u.text));
  // 本文のある記録を先に照らす（古い記録の時刻だけの照合に、別の記録の文を取らせない）
  for (const s of [...sends].sort((a, b) => Boolean(b.text) - Boolean(a.text))) {
    const at = Date.parse(s.at);
    const hit = us
      .filter((u) => (s.text ? u.text === flat(s.text) && u.t > at - 60_000 && u.t < at + 3600_000 : Math.abs(u.t - at) < 2000))
      .sort((a, b) => Math.abs(a.t - at) - Math.abs(b.t - at))[0];
    if (hit) us = us.filter((u) => u !== hit);
  }
  return us.filter((u) => u.t > sinceMs);
}

// 直接の発言があるときの注意の1行（無ければ null）。最後の1件を先頭 60 字で出す。
export function directSpeechLine(id, us) {
  if (!us.length) return null;
  const u = us.at(-1);
  const chars = [...u.text];
  const d = new Date(u.t);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `${id} にユーザーが直接書いています: 『${chars.slice(0, 60).join('')}${chars.length > 60 ? '…' : ''}』（${hm}${us.length > 1 ? `・ほかに ${us.length - 1} 件` : ''}）。もう答えていないか確かめて`;
}

// 訂正・問い直しらしい発言（下書きで ★ を付けて目立たせるだけ。判断は CoS がする）。
const PUSHBACK = /違う|ちがう|訂正|じゃなくて|ではなく|そうじゃ|べきなの|べき[？?]|べきでは|てない[？?]|のでは[？?]|なの[？?]|なんで|なぜ|どうして|おかしい|やめて|戻して|勝手に|聞いてない|言ったのに|確認[:：]/;
export function looksLikePushback(text) {
  return PUSHBACK.test(text);
}

// 振り返りの記録の見出しごとの本文（HTML コメントは除く＝下書きの書き方の説明を中身と数えない）。
export function recordSection(text, heading) {
  const body = text.replace(/<!--[\s\S]*?-->/g, '');
  const re = new RegExp(`^## ${heading}\\s*$`, 'm');
  const m = re.exec(body);
  if (!m) return null;
  const rest = body.slice(m.index + m[0].length);
  const next = rest.search(/^## /m);
  return (next < 0 ? rest : rest.slice(0, next)).trim();
}

// 改善案の採否の行。「- [採用] …」と、見出しで書いた「### 案1 [採用] …」「### [採用] …」の両方を読む。
const PROPOSAL = /^\s*(?:[-*]|#{3,6}\s*(?:案\s*[0-9０-９]+)?\s*[:：.．]?)\s*\[(採用|却下|保留)\]\s*(.*)$/;

// 改善案の節から、採否の行を { verdict, text } で拾う。コードの囲み（差分）の中は見ない。
// 見出しに採否だけを書いて中身を下の行に書いた案は、次の空でない行を中身にする。
function proposalsIn(plan) {
  const lines = plan.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, '').split('\n');
  const out = [];
  lines.forEach((l, i) => {
    const m = l.match(PROPOSAL);
    if (!m) return;
    const next = m[2].trim() ? null : lines.slice(i + 1).find((x) => x.trim());
    out.push({ verdict: m[1], text: m[2].trim() || (next && !PROPOSAL.test(next) ? next.trim().replace(/^[-*]\s+/, '') : '（中身の行なし）') });
  });
  return out;
}

// 前に採用した案の効き（cos retro collect が [未確認] で並べ、CoS が書き換える）。
const EFFECT_HEADING = '前に採用した案の効き';
const EFFECTS = ['効いた', '効かない', '分からない'];

// 効きの節の検査。expected は、下書きに並べた件数（分からなければ 0）。
// 節の無い記録（この節ができる前に作った下書き）は、expected が 0 なら通す。
function checkEffects(text, expected) {
  const sec = recordSection(text, EFFECT_HEADING) ?? '';
  const items = [];
  for (const l of sec.split('\n')) {
    const m = l.match(/^[-*]\s*\[([^\]]*)\]\s*(.*)$/);
    if (m) items.push({ mark: m[1].trim(), text: m[2], why: '' });
    else if (items.length) {
      const y = l.match(/^\s+[-*]\s*根拠\s*[:：]\s*(.*)$/);
      if (y) items.at(-1).why = y[1].trim();
      else if (/^\s+\S/.test(l) && !items.at(-1).why) items.at(-1).why = l.trim(); // 根拠を次の行から書いた
    }
  }
  const how = `「- [${EFFECTS.join('／')}] …」に書き換え、その下の「  - 根拠: 」に何を見てそう言えるかを書く`;
  const bad = items.find((x) => !EFFECTS.includes(x.mark) || !x.why);
  if (bad) return { reason: `「## ${EFFECT_HEADING}」に、${EFFECTS.includes(bad.mark) ? '根拠の無い案' : `[${bad.mark}] の案`}が残っています: ${bad.text.slice(0, 80)}\n  ${how}` };
  if (items.length < expected) return { reason: `「## ${EFFECT_HEADING}」の案が ${items.length} 件しか読めません（下書きに並べたのは ${expected} 件）。${how}` };
  return { effects: Object.fromEntries(EFFECTS.map((e) => [e, items.filter((x) => x.mark === e).length])) };
}

// cos retro done の前の検査。振り返りが書かれていて、改善案に [未定] が残っておらず、前に採用した案の効きが書かれていること。
export function checkRecord(text, { effects: expected = 0 } = {}) {
  const look = recordSection(text, '振り返り');
  const plan = recordSection(text, '改善案');
  if (!look) return { ok: false, reason: '「## 振り返り」が空です（良かったこと・悪かったことを書く）' };
  if (plan === null) return { ok: false, reason: '「## 改善案」の見出しがありません' };
  if (!plan) return { ok: false, reason: '「## 改善案」が空です（案が無ければ「- なし」と書く）' };
  if (/\[未定\]/.test(plan)) return { ok: false, reason: '改善案に [未定] が残っています（ユーザーに見せて [採用]／[却下]／[保留] に書き換える）' };
  const tally = { 採用: 0, 却下: 0, 保留: 0 };
  for (const p of proposalsIn(plan)) tally[p.verdict]++;
  if (!Object.values(tally).some(Boolean) && !/^(?:[-*]\s*)?なし/m.test(plan)) {
    return { ok: false, reason: '「## 改善案」から採否を1つも読み取れません。「- [採用] <対象>: <一言>」か「### 案1 [採用] <対象>: <一言>」の形で書く（[却下]・[保留] も同じ。案が無ければ「- なし」）' };
  }
  const eff = checkEffects(text, expected);
  if (eff.reason) return { ok: false, reason: eff.reason };
  return { ok: true, tally, effects: eff.effects };
}

// 過去の記録から改善案の行（採否つき）を拾う＝次の振り返りで同じ案を繰り返さないため。
export function pastProposals(text) {
  return proposalsIn(recordSection(text, '改善案') ?? '').map((p) => `- [${p.verdict}] ${p.text}`);
}

// ───── cos check（取り込み前の機械検査）の判定 ─────

// 禁止語を含む行が「片付いた」と書いているか。数えないのは、語の直後が「無い」（例「`[停止]` なし」「[停止]: 0 件」）
// の行と、直したと書いた行（例「直したもの: `[停止]` …」「[停止] … → 修正済み」）。
// ただし「未解消」「解消していない」「修正済みではない」のように打ち消していれば残っているとみなす。
function settledLine(line, term) {
  if (/未(解消|修正|対応)|(直|解消|修正済み?)(して)?(い)?ない|(解消|修正済み?)(では|じゃ)ない/.test(line)) return false;
  if (/直した|修正した|修正済|解消/.test(line)) return true;
  const i = line.indexOf(term);
  return /^[\s`'"」）):：]*(は|が|も)?\s*(なし|無し|ない|無い|0\s*件|ゼロ)/.test(line.slice(i + term.length));
}

// 報告書の検査。返すのは警告（1件1行）。code はブランチを持つ依頼（コードを変える依頼）か＝検証の記録まで見るか。
// 依頼書にユーザーの言葉の見出し（「## ユーザーの言葉」など）があるか。
export function briefQuotesUser(brief) {
  return typeof brief === 'string' && /^#{1,6}\s*ユーザーの(言葉|発言|問い)/m.test(brief);
}

export function checkReportText(text, cfg, { code = true, brief = null } = {}) {
  if (text === null) return ['報告書が読めません'];
  const warns = [];
  const state = reportState(text);
  if (state !== '完了') warns.push(`報告書の状態が「${state ?? 'なし'}」（完了ではない）`);
  if (briefQuotesUser(brief) && !recordSection(text, '依頼の言葉への対応')) {
    warns.push('依頼書にユーザーの言葉があるのに、報告書の「## 依頼の言葉への対応」が空です（言葉の一つ一つに 済／未（理由）／別項目（ID）で答える）');
  }
  if (!code) return warns;
  const v = recordSection(text, '検証');
  if (!v) return [...warns, '報告書の「## 検証」が空です'];
  for (const term of cfg.requireInReport ?? []) {
    if (!v.includes(term)) warns.push(`「検証」に「${term}」がありません`);
  }
  for (const term of cfg.forbidInReport ?? []) {
    const lines = v.split('\n').filter((l) => l.includes(term) && !settledLine(l, term));
    if (lines.length) warns.push(`「検証」に「${term}」が残っています: ${lines[0].trim().slice(0, 80)}`);
  }
  const cmds = cfg.reportCommands ?? [];
  if (cmds.length && !cmds.some((c) => v.includes(c))) {
    warns.push(`「検証」に実行したコマンドの行がありません（${cmds.map((c) => `「${c.trim()}」`).join('')}を探しました）`);
  }
  return warns;
}

// Claude-Session の値（URL か ID）を session_… の形にそろえる。
export function sessionKey(v) {
  return /session_[A-Za-z0-9]+/.exec(v)?.[0] ?? v.trim();
}

// `git log --format=%H%x00%s%x00%(trailers:key=Claude-Session,valueonly,separator=%x2C)%x1e` の出力を分ける。
export function parseSessionLog(out) {
  return out
    .split('\x1e')
    .map((r) => r.replace(/^\n+/, ''))
    .filter(Boolean)
    .map((r) => {
      const [sha, subject, trailers = ''] = r.split('\x00');
      return { sha, subject, sessions: [...new Set(trailers.split(',').map((s) => s.trim()).filter(Boolean).map(sessionKey))] };
    });
}

// Claude Code の会話ログ（jsonl の生の文字列）から、そのセッション自身の Claude-Session を拾う。
// 帰属の指示（「End git commit messages with: … Claude-Session: <URL>」）の中だけを見る
// （git log の出力など、会話に出てきた他のセッションの値を拾わないため）。
export function ownSessionsInTranscript(raw) {
  const re = /End git commit messages with:(?:\\n|\n)[^"]{0,300}?Claude-Session: https:\/\/claude\.ai\/code\/(session_[A-Za-z0-9]+)/g;
  return new Set([...raw.matchAll(re)].map((m) => m[1]));
}

// コミットの Claude-Session を作業セッションのもの（own）と照らす。own が空＝特定できなかった。
export function sessionFindings(commits, own) {
  const warns = [];
  const info = [];
  const fmt = (c) => `${c.sha.slice(0, 9)} ${c.subject.slice(0, 50)}${c.sessions.length ? `（${c.sessions.join(',')}）` : ''}`;
  const list = (cs) => cs.slice(0, 10).map(fmt).join(' / ') + (cs.length > 10 ? ` ほか ${cs.length - 10} 件` : '');
  const none = commits.filter((c) => !c.sessions.length);
  if (none.length) warns.push(`Claude-Session の無いコミットが ${none.length} 件: ${list(none)}`);
  const all = [...new Set(commits.flatMap((c) => c.sessions))];
  if (own.size) {
    const foreign = commits.filter((c) => c.sessions.some((s) => !own.has(s)));
    if (foreign.length) warns.push(`この作業セッション（${[...own].join(',')}）以外の Claude-Session のコミットが ${foreign.length} 件: ${list(foreign)}`);
    else if (commits.length) info.push(`Claude-Session: どのコミットもこの作業セッション（${[...own].join(',')}）のもの`);
  } else if (all.length > 1) {
    warns.push(`作業セッションの Claude-Session を特定できず、コミットに ${all.length} 種類が混ざっています: ${all.join(', ')}`);
  } else if (all.length === 1) {
    info.push(`Claude-Session は ${all[0]} の1種類（作業セッションのものかは照合できませんでした）`);
  }
  return { warns, info };
}

// ───── デプロイの見張り（cos deploy-watch）の判定 ─────

// 成功とみなす run の結論。cancelled・failure・timed_out・action_required などは失敗として知らせる
// （同じブランチへの次の push で取り消された run も、CoS が見て判断できるよう失敗に入れる）。
const DEPLOY_OK = new Set(['success', 'skipped', 'neutral']);
// 既定で数える run の event。既定ブランチのコミットには schedule・issues・issue_comment などの run も付き、
// 後から増え続ける＝数えるといつまでも終わらず、関係ない失敗も拾う。push と、それに続く workflow_run だけを見る。
export const DEPLOY_EVENTS = ['push', 'workflow_run'];

// 見張り中のデプロイの ID（cos status と --cancel で使う）。
export function deployId(repo, sha, workflow) {
  return `${repo.split('/').pop()}@${sha.slice(0, 7)}${workflow ? `:${workflow}` : ''}`;
}

// git の origin の URL から GitHub の owner/name を引く。GitHub でなければ null。
export function parseGithubRemote(url) {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(String(url).trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

// そのコミットの run の一覧（`gh run list --json …` の配列）から、見張りの次の手を決める。
// - error: gh が失敗した（ネットワーク・認証）。最後に問い合わせられた時から missingMs たっていれば missing。
// - run が無い: 登録から missingMs たっていれば missing（path のフィルタで走らなかった・workflow 名の違い）。
// - 1つでも終わっていなければ wait。
// - 全部終わった: 前の問い合わせでも同じ顔ぶれで全部終わっていたら done / failed。初めてなら settling
//   （workflow_run で続けて起動する workflow があると、前の run が終わった直後にはまだ一覧に出ていないため）。
// 数える run は event が entry.events（無ければ DEPLOY_EVENTS）のものだけ。
// cos ask の --category の検査（cos.json の askCategories）。通すなら null、止めるなら理由の文。
// categories が空（書いていない）なら何も見ない（後方互換）。
export function askCategoryError(categories, value) {
  if (!Array.isArray(categories) || categories.length === 0) return null;
  const list = categories.join('・');
  const head = value == null || value === true || value === ''
    ? 'cos ask を止めました（出していません）。--category がありません。'
    : categories.includes(value)
      ? null
      : `cos ask を止めました（出していません）。--category ${value} は cos.json の askCategories にありません。`;
  if (head === null) return null;
  return `${head}
このリポジトリでユーザーに聞いてよいのは、戻せないもの（askCategories: ${list}）だけです。
  当てはまるなら --category <${categories.join('|')}> を付けて出し直す。
  戻せる判断は CoS が決めて「決めたこと」で報告する（ユーザーに聞かない）。`;
}

// cos ask の --looked（聞く前に探した所）の検査。required は cos.json の askRequiresLooked。返すのは { error } か { text }（書いていなければ null）。
export function lookedGate(required, value) {
  const s = String(value ?? '').trim();
  if (!s) {
    if (!required) return { text: null };
    return {
      error: 'cos ask を止めました（出していません）。聞く前にどこを探したかが要ります（cos.json の askRequiresLooked）。\n'
        + '  前の作業と記録（memory・受け箱の過去の項目・片付けた依頼の控え・git log）を探し、答えが無いと確かめてから\n'
        + '  --looked "<探した所と、見つからなかったこと>" を付けて出し直す。探して見つかったなら聞かない。\n'
        + '  毎朝の一問一答など、探しても答えの無い問いなら --looked "none:<理由>"。',
    };
  }
  const reason = noneReason(s);
  if (reason === '') return { error: '--looked none には理由を書く（例: --looked "none:毎朝の一問一答"）' };
  return { text: reason === null ? s : `none:${reason}` };
}

// ───── 成功の条件（cos spawn --success / --check-on） ─────

// 'none:<理由>'（全角のコロンも可）の理由。none で始まる形でなければ null・理由が無ければ ''。
export function noneReason(value) {
  const m = String(value).trim().match(/^none(?:\s*[:：]\s*([\s\S]*))?$/i);
  return m ? (m[1] ?? '').trim() : null;
}

// 確かめる日を省いたときの日数
const CHECK_AFTER_DAYS = 7;

// cos spawn の成功の条件の検査。required は cos.json の requireSuccess。
// 返すのは { error } か { text, checkOn }（書いていなければ両方 null。none:<理由> は text だけで、確かめる日は持たない）。
export function successGate(required, success, checkOn, nowMs) {
  const s = String(success ?? '').trim();
  if (!s) {
    if (checkOn != null) return { error: '--check-on（確かめる日）には --success "<何がどう変われば成功か>" が要ります' };
    if (!required) return { text: null, checkOn: null };
    return {
      error: 'この CoS では、依頼ごとに成功の条件が要ります（cos.json の requireSuccess）。立てていません。\n'
        + '  --success "<何がどう変われば成功か>"（例: --success "スマホでも一覧の下まで読める"）。確かめる日は --check-on <YYYY-MM-DD>（省くと 7 日後）。\n'
        + '  効果を確かめる必要の無い依頼なら --success "none:<理由>"。',
    };
  }
  const reason = noneReason(s);
  if (reason !== null) {
    if (!reason) return { error: '--success none には理由を書く（例: --success "none:調べて報告するだけ"）' };
    if (checkOn != null) return { error: '--success "none:<理由>" と --check-on は一緒に使えません（確かめない依頼に、確かめる日は要らない）' };
    return { text: `none:${reason}`, checkOn: null };
  }
  const d = new Date(nowMs);
  if (checkOn == null) {
    d.setDate(d.getDate() + CHECK_AFTER_DAYS);
    return { text: s, checkOn: localDay(d.getTime()) };
  }
  const m = String(checkOn).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  // 無い日付（2/30 など）は、作り直すと別の日になる
  if (!m || localDay(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime()) !== checkOn) return { error: `--check-on は YYYY-MM-DD の日付です: ${checkOn}` };
  if (checkOn < localDay(nowMs)) return { error: `--check-on ${checkOn} は過ぎた日付です` };
  return { text: s, checkOn };
}

// 確かめた結果（cos outcome）の種類と、振り返りの表に出す言葉
export const OUTCOMES = { worked: '効いた', failed: '効かない', unknown: '分からない' };

// cos watch: 確かめる日（checkOn）が来たのに、結果（cos outcome）が無い依頼。結果が付くまで1日1回（ローカルの日付で数える）。
// 確かめる日はふつう片付けたあとに来るので、片付けた依頼も見る。
export function dueChecks(workers, nowMs) {
  const today = localDay(nowMs);
  return workers
    .filter((w) => w.checkOn && !w.outcome && w.checkOn <= today && !(w.checkNotifiedAt && localDay(Date.parse(w.checkNotifiedAt)) === today))
    .map((w) => ({ event: 'check-due', id: w.id, title: w.title ?? w.id, success: w.success ?? null, checkOn: w.checkOn, closed: w.state === 'closed' }));
}

// cos watch の check-due の1行（CoS への指示）。
export function checkDueLine(ev) {
  return `${ev.id}（${ev.title}）: 成功の条件を確かめる日（${ev.checkOn}）が来ました${ev.closed ? '' : '（まだ片付いていません）'}。成功の条件「${ev.success}」。実物や記録を見て cos outcome ${ev.id} worked|failed|unknown "<何を見てそう言えるか>" で結果を書く（使っている人にしか分からなければ cos ask で聞く）。結果を書くまで1日1回出ます`;
}

// 振り返りの依頼の表に出す「成功の条件」と「結果」。
export function goalCells(w) {
  const reason = w.success ? noneReason(w.success) : null;
  const goal = !w.success ? '-' : reason !== null ? `確かめない（${reason}）` : w.success;
  const result = w.outcome ? `${OUTCOMES[w.outcome.result] ?? w.outcome.result}: ${w.outcome.why}` : w.checkOn ? `未確認（確かめる日 ${w.checkOn}）` : '-';
  return { goal, result };
}

// 期間 [sinceMs, untilMs) より前に片付けた依頼のうち、期間中に結果を書いたか、期間の終わりまでに確かめる日が来て結果が無いもの。
// 確かめる日はふつう片付けた次の週に来るので、依頼の表（期間に重なる依頼）だけでは結果がどの振り返りにも出ない。
export function lateOutcomes(workers, sinceMs, untilMs) {
  return workers.filter((w) => {
    if (!w.closedAt || Date.parse(w.closedAt) >= sinceMs) return false;
    if (w.outcome) return Date.parse(w.outcome.at) >= sinceMs && Date.parse(w.outcome.at) < untilMs;
    return Boolean(w.checkOn) && w.checkOn <= localDay(untilMs);
  });
}

// cos spawn の返事待ちの注意。数えるのはこの CoS（chiefDir）の未対応の要返事＋確認依頼＋やることだけ。
// ほかの CoS の件数で注意を出さない（全 CoS の件数は cos status に参考として出す）。超えていなければ null。
export function spawnInboxNotice(items, chiefDir, max) {
  const { n, over } = overLimit(items.filter((x) => sameDir(x.chief?.dir, chiefDir)), max);
  if (!over) return null;
  return `注意: 受け箱のこの CoS の返事待ち（要返事＋確認依頼＋やること）が ${n} 件あります（上限 ${max}）。ユーザーが答えきれていません。この依頼を立てたことと、返事待ちが溜まっていることをユーザーに一言伝えてください（一覧は cos inbox --mine）。`;
}

export function deployDecision({ runs, error = null, entry, nowMs, missingMs }) {
  const created = Date.parse(entry.createdAt);
  if (error) {
    const okAt = entry.lastOkAt ? Date.parse(entry.lastOkAt) : created;
    return nowMs - okAt >= missingMs ? { state: 'missing', error } : { state: 'wait', error };
  }
  const events = entry.events?.length ? entry.events : DEPLOY_EVENTS;
  const rs = runs.filter((r) => events.includes(r.event));
  const total = rs.length;
  const done = rs.filter((r) => r.status === 'completed').length;
  if (!total) return nowMs - created >= missingMs ? { state: 'missing', total, done } : { state: 'wait', total, done };
  if (done < total) return { state: 'wait', total, done };
  const ids = rs.map((r) => String(r.databaseId)).sort().join(',');
  if (entry.settleIds !== ids) return { state: 'settling', ids, total, done };
  const brief = (r) => ({ workflow: r.workflowName || r.name, conclusion: r.conclusion, url: r.url });
  const failed = rs.filter((r) => !DEPLOY_OK.has(r.conclusion)).map(brief);
  return { state: failed.length ? 'failed' : 'done', total, done, runs: rs.map(brief), failed };
}

// ───────── 下回り ─────────

class UsageError extends Error {}
class HerdrError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function die(msg, code = 1) {
  console.error(`cos: ${msg}`);
  process.exit(code);
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function now() {
  return new Date().toISOString();
}

function ago(iso) {
  if (!iso) return '?';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 90) return `${s}秒前`;
  if (s < 5400) return `${Math.round(s / 60)}分前`;
  if (s < 129600) return `${Math.round(s / 3600)}時間前`;
  return `${Math.round(s / 86400)}日前`;
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function gitOk(args, cwd) {
  try {
    execFileSync('git', args, { cwd, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function herdr(args, { json = true } = {}) {
  let out;
  try {
    out = execFileSync('herdr', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });
  } catch (e) {
    if (e.code === 'ENOENT') throw new HerdrError('not_installed', 'herdr が見つかりません');
    const err = String(e.stderr ?? '').trim();
    let code = 'error';
    let message = err || e.message;
    try {
      const j = JSON.parse(err);
      code = j.error?.code ?? j.code ?? code;
      message = j.error?.message ?? j.message ?? message;
    } catch {
      // JSON でない stderr（構文エラー等）はそのまま出す
    }
    throw new HerdrError(code, message);
  }
  return json ? JSON.parse(out) : out;
}

function requireHerdr() {
  if (process.env.HERDR_ENV !== '1' || !process.env.HERDR_WORKSPACE_ID) {
    die('herdr のペインの中で実行してください（HERDR_ENV=1 と HERDR_WORKSPACE_ID が要ります）');
  }
}

function writeAtomic(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

// cos のコマンドが CoS の場所として見るディレクトリ。`cos chief` は COS_ROOT を入れる（CoS が cd しても変わらない）。
function startDir() {
  const r = process.env.COS_ROOT;
  if (!r) return process.cwd();
  if (!existsSync(r)) die(`COS_ROOT（${r}）がありません`);
  return r;
}

// git の最上位・共有の git ディレクトリ・CoS のサブディレクトリ（cos.json を上へ探す）・状態の置き場所。
// envDir は COS_DIR（ハブが別のリポジトリの台帳を読むときは渡さない）。
function locate(cwd, envDir) {
  const top = git(['rev-parse', '--show-toplevel'], cwd);
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], top);
  let rel = relative(realpathSync(top), realpathSync(cwd));
  if (rel.startsWith('..') || isAbsolute(rel)) rel = '';
  const sub = findCosSub(rel.split(sep).join('/'), (r) => existsSync(join(top, r, '.claude', 'cos.json')));
  return { top, common, sub, root: sub ? join(top, sub) : top, dir: stateDirFor(common, sub, envDir) };
}

function repoCtx(cwd = startDir()) {
  let loc;
  try {
    loc = locate(cwd, process.env.COS_DIR);
  } catch {
    die('git リポジトリの中で実行してください');
  }
  const { top, common, sub, root, dir } = loc;
  const main = git(['worktree', 'list', '--porcelain'], top)
    .split('\n')
    .find((l) => l.startsWith('worktree '))
    .slice('worktree '.length);
  const cfgFile = join(root, '.claude', 'cos.json');
  let user = {};
  if (existsSync(cfgFile)) {
    try {
      user = JSON.parse(readFileSync(cfgFile, 'utf8'));
    } catch (e) {
      die(`${cfgFile} が読めません: ${e.message}`);
    }
  }
  const cfg = { ...DEFAULT_CFG, ...user };
  if (!Array.isArray(cfg.askCategories) || cfg.askCategories.some((x) => typeof x !== 'string' || !x)) die(`${cfgFile} の askCategories が文字列の配列ではありません: ${JSON.stringify(cfg.askCategories)}`);
  if (!(Number(cfg.retroIntervalDays) > 0)) die(`${cfgFile} の retroIntervalDays が正の数ではありません: ${cfg.retroIntervalDays}`);
  cfg.retroIntervalDays = Number(cfg.retroIntervalDays);
  try {
    cfg.periodic = parsePeriodic(cfg.periodic);
    cfg.issueLists = parseItemLists(user.issueLists, 'issue', { base: root, home: homedir() });
    cfg.taskLists = parseItemLists(user.taskLists, 'task', { base: root, home: homedir(), todoFiles: cfg.todoFiles });
  } catch (e) {
    die(`${cfgFile} の ${e.message}`);
  }
  return {
    // root: cos.json のあるディレクトリ（workerRules・chiefRules の基準）。sub: 最上位からの相対（'' は最上位の CoS）。
    // worktreeDir は最上位（本体）の基準のまま（worktree はリポジトリ全体の写しなので）。
    top, common, main, cfg, dir, sub, root, cfgFile,
    ledgerFile: join(dir, 'ledger.json'),
    eventsFile: join(dir, 'events.jsonl'),
    retroFile: join(dir, 'retro.json'),
    retrosDir: join(dir, 'retros'),
    chiefFile: join(dir, 'chief.json'),
    deploysFile: join(dir, 'deploys.json'),
    answersFile: join(dir, 'answers.json'),
    alertsFile: join(dir, 'alerts.json'),
    periodicFile: join(dir, 'periodic.json'),
    periodicRunsDir: join(dir, 'periodic-runs'),
  };
}

function readLedger(ctx) {
  if (!existsSync(ctx.ledgerFile)) return { version: 1, workers: {} };
  // 壊れていたら止める（黙って空にすると、動いている作業セッションを見失う）。
  return JSON.parse(readFileSync(ctx.ledgerFile, 'utf8'));
}

function withLock(ctx, fn) {
  mkdirSync(ctx.dir, { recursive: true });
  const lock = join(ctx.dir, 'ledger.lock');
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
        continue; // 消えた直後
      }
      if (Date.now() - t0 > 10_000) throw new Error(`台帳のロックが取れません: ${lock}`);
      sleep(50);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

function updateLedger(ctx, fn) {
  return withLock(ctx, () => {
    const l = readLedger(ctx);
    const r = fn(l);
    writeAtomic(ctx.ledgerFile, `${JSON.stringify(l, null, 2)}\n`);
    return r;
  });
}

function setWorker(ctx, id, patch) {
  updateLedger(ctx, (l) => {
    if (l.workers[id]) Object.assign(l.workers[id], patch);
  });
}

function logEvent(ctx, ev) {
  mkdirSync(ctx.dir, { recursive: true });
  appendFileSync(ctx.eventsFile, `${JSON.stringify({ at: now(), ...ev })}\n`);
}

function readEvents(ctx) {
  if (!existsSync(ctx.eventsFile)) return [];
  return readFileSync(ctx.eventsFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l, i) => {
      try {
        return JSON.parse(l);
      } catch {
        throw new Error(`${ctx.eventsFile} の ${i + 1} 行目が読めません`);
      }
    });
}

// ── 見張り中のデプロイ（deploys.json） ──

function readDeploys(ctx) {
  if (!existsSync(ctx.deploysFile)) return { version: 1, deploys: {} };
  return JSON.parse(readFileSync(ctx.deploysFile, 'utf8')); // 壊れていたら止める（黙って空にすると見張りを失う）
}

function updateDeploys(ctx, fn) {
  return withLock(ctx, () => {
    const d = readDeploys(ctx);
    const r = fn(d);
    writeAtomic(ctx.deploysFile, `${JSON.stringify(d, null, 2)}\n`);
    return r;
  });
}

function gh(args) {
  try {
    return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000, maxBuffer: 16 << 20 });
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error('gh が見つかりません');
    throw new Error(String(e.stderr || e.message).trim().split('\n')[0] || 'gh が失敗しました');
  }
}

// cos spawn: 依頼書のパスに触る開いている PR を標準エラーに知らせる（止めない）。
// gh pr list に files を付けると、開いている PR が 200 件ある大きなリポジトリで 13 秒ほどかかった。spawn の初めに裏で gh を走らせ、
// worktree の作成・エージェントの起動と重ねて、最後に結果を読む（startOpenPrCheck → 返した関数を spawn の最後に呼ぶ）。
// gh が無い・失敗・時間切れ（OPEN_PR_TIMEOUT_MS。spawn の初めから数える）・パスが拾えないときは黙って飛ばす。
const OPEN_PR_TIMEOUT_MS = 20_000;
export function startOpenPrCheck(brief, cwd) {
  const paths = briefPaths(brief);
  if (paths.length === 0) return null;
  let child;
  const done = new Promise((res) => {
    try {
      child = execFile('gh', ['pr', 'list', '--state', 'open', '--json', 'number,title,files', '--limit', '200'], {
        cwd, encoding: 'utf8', timeout: OPEN_PR_TIMEOUT_MS, maxBuffer: 32 << 20,
      }, (err, out) => {
        if (err) return res(null);
        try {
          res(JSON.parse(out));
        } catch {
          res(null);
        }
      });
      child.on('error', () => res(null));
    } catch {
      res(null);
    }
  });
  // spawn が途中で止まった（die）ときに gh を残さない
  const kill = () => child?.kill();
  process.once('exit', kill);
  return async () => {
    const prs = await done;
    process.removeListener('exit', kill);
    if (!Array.isArray(prs)) return [];
    const hits = overlappingPrs(paths, prs, briefPrRefs(brief));
    for (const o of hits) console.error(overlapLine(o));
    if (hits.length) console.error('  同じところを作り替える PR でないか確かめ、必要なら依頼書を直して cos send で伝えてください（止めてはいません）。');
    return hits;
  };
}

// そのコミットの workflow run の一覧（gh を1回呼ぶ）。
function ghRuns(d) {
  const args = ['run', 'list', '-R', d.repo, '--commit', d.sha, '--limit', '50', '--json', 'databaseId,name,workflowName,status,conclusion,url,event,createdAt'];
  if (d.workflow) args.push('--workflow', d.workflow);
  return JSON.parse(gh(args));
}

// <repo> を GitHub の owner/name にする。cos.json の repos の名前 → 手元のパス（origin から引く） → owner/name の順。
function resolveGhRepo(ctx, spec) {
  const ent = ctx.cfg.repos?.[spec];
  const raw = typeof ent === 'string' ? ent : ent?.path ?? spec;
  const abs = resolve(raw.replace(/^~(?=\/|$)/, homedir()));
  if (ent || existsSync(abs)) {
    if (!existsSync(abs)) die(`${spec}: ${abs} がありません`);
    let url;
    try {
      url = git(['remote', 'get-url', 'origin'], abs);
    } catch {
      die(`${abs} に origin がありません（owner/name で指定してください）`);
    }
    const repo = parseGithubRemote(url);
    if (!repo) die(`${abs} の origin（${url}）が GitHub ではありません`);
    return { repo, local: abs };
  }
  if (/^[\w.-]+\/[\w.-]+$/.test(spec)) return { repo: spec, local: null };
  die(`リポジトリが分かりません: ${spec}（owner/name・cos.json の repos の名前・手元のパス のどれか）`);
}

// <sha> を 40 桁にする（gh run list --commit は 40 桁でないと一致しない）。手元のパスならブランチ名・HEAD も可。
function resolveSha(repo, local, spec) {
  if (local && gitOk(['rev-parse', '--verify', '--quiet', `${spec}^{commit}`], local)) return git(['rev-parse', `${spec}^{commit}`], local);
  if (/^[0-9a-f]{40}$/i.test(spec)) return spec.toLowerCase();
  try {
    return gh(['api', `repos/${repo}/commits/${spec}`, '--jq', '.sha']).trim();
  } catch (e) {
    die(`${repo} のコミット ${spec} が見つかりません（${e.message}）`);
  }
}

function deploySummary(dec) {
  if (dec.error) return `問い合わせ失敗: ${dec.error}`;
  if (!dec.total) return 'run はまだありません';
  return `${dec.done}/${dec.total} 件が終了${dec.state === 'settling' ? '（続く run が無いか確かめ中）' : ''}`;
}

// 見張りの1周で、問い合わせ時期の来たデプロイを gh で見て、終わったものの出来事を返す（台帳からは消す）。
// 見張りが2本走っていても、出来事を出すのはロックの中で台帳から消せた方だけ（同じ出来事を二度出さない）。
function pollDeploys(ctx, { pollMs, missingMs }) {
  if (!existsSync(ctx.deploysFile)) return [];
  const due = Object.values(readDeploys(ctx).deploys).filter((d) => !d.checkedAt || Date.now() - Date.parse(d.checkedAt) >= pollMs);
  if (!due.length) return [];
  const results = due.map((d) => {
    try {
      return { id: d.id, runs: ghRuns(d), error: null };
    } catch (e) {
      return { id: d.id, runs: null, error: e.message };
    }
  });
  return updateDeploys(ctx, (x) => {
    const out = [];
    for (const r of results) {
      const d = x.deploys[r.id];
      if (!d) continue; // 別の見張りが出した・--cancel で消された
      const nowMs = Date.now();
      const dec = deployDecision({ runs: r.runs, error: r.error, entry: d, nowMs, missingMs });
      const at = new Date(nowMs).toISOString();
      d.checkedAt = at;
      if (!r.error) d.lastOkAt = at;
      d.lastError = r.error;
      d.summary = deploySummary(dec);
      if (dec.state === 'settling') d.settleIds = dec.ids;
      if (dec.state === 'done' || dec.state === 'failed' || dec.state === 'missing') {
        delete x.deploys[r.id];
        out.push({
          event: `deploy-${dec.state}`, id: d.id, repo: d.repo, sha: d.sha, workflow: d.workflow ?? undefined, label: d.label ?? undefined,
          ...(dec.state === 'missing'
            ? { afterSec: Math.round((nowMs - Date.parse(d.createdAt)) / 1000), error: dec.error ?? undefined }
            : { runs: dec.runs, failed: dec.failed.length ? dec.failed : undefined }),
        });
      }
    }
    return out;
  });
}

// cos watch の report-pending の1行（CoS への指示）。
export function reportPendingLine(ev) {
  return `${ev.id}（${ev.title}）: 報告書が「完了」になって ${ev.min} 分、受け箱にこの作業セッションの項目がありません（画面の構成図に「CoS の報告待ち」と出ています）。報告書を読み、取り込むか判断して、結果を cos tell --worker ${ev.id}（判断が要れば cos ask・cos review --worker ${ev.id}）で受け箱に出す`;
}

// cos watch の stale-done の1行（CoS への指示）。
export function staleDoneLine(ev) {
  return `${ev.id}（${ev.title}）: 報告書が「完了」になって ${ev.hours} 時間、取り込みも片付けもされていません（CoS の番）。取り込んで片付ける（cos land・cos close）か、続きを進める。まだ残すなら、何を待っているかを cos tell --worker ${ev.id} で伝える（ユーザーの判断が要れば cos ask・cos review --worker ${ev.id}）。残っていれば 24 時間後にもう一度出ます`;
}

function deployLine(ev) {
  const name = `デプロイ ${ev.id}${ev.label ? `「${ev.label}」` : ''}（${ev.repo} ${ev.sha.slice(0, 7)}）`;
  if (ev.event === 'deploy-done') return `${name}: 成功（${ev.runs.map((r) => r.workflow).join('・')}）`;
  if (ev.event === 'deploy-failed') return `${name}: 失敗 — ${ev.failed.map((r) => `${r.workflow}（${r.conclusion}） ${r.url}`).join(' / ')}`;
  if (ev.error) return `${name}: ${Math.round(ev.afterSec / 60)} 分 gh に問い合わせられません（${ev.error}）。見張りをやめました`;
  return `${name}: 登録から ${Math.round(ev.afterSec / 60)} 分たっても run が見つかりません（path のフィルタで走らなかった・workflow 名の違い・まだ push していない など）。見張りをやめました`;
}

// ── 振り返りの期限の記録（retro.json） ──

// 初めての記録の期間の始まりは台帳の最初の依頼（無ければ今）＝それまでの働きも最初の振り返りに入れる。
function initialRetro(ctx) {
  const first = Object.values(readLedger(ctx).workers).map((w) => w.createdAt).sort()[0];
  return { version: 1, since: first ?? now(), notifiedAt: null, draft: null, history: [] };
}

// 読むだけ（無ければ書かずに初期値を返す）。cos status・reorient 用。
function peekRetro(ctx) {
  if (existsSync(ctx.retroFile)) return { ...JSON.parse(readFileSync(ctx.retroFile, 'utf8')), stored: true };
  return { ...initialRetro(ctx), stored: false };
}

// 書き換える（無ければ初期値で作る）。壊れていれば止める（黙って作り直すと期限と履歴を失う）。
function updateRetro(ctx, fn) {
  return withLock(ctx, () => {
    const r = existsSync(ctx.retroFile) ? JSON.parse(readFileSync(ctx.retroFile, 'utf8')) : initialRetro(ctx);
    const out = fn(r);
    writeAtomic(ctx.retroFile, `${JSON.stringify(r, null, 2)}\n`);
    return out;
  });
}

function fmtWhen(ms) {
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function fmtDur(ms) {
  if (!(ms >= 0)) return '?';
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}分`;
  if (m < 2880) return `${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ''}`;
  return `${Math.round(m / 1440)}日`;
}

// cos status・reorient・起動時に出す1行。
function retroLine(ctx) {
  const r = peekRetro(ctx);
  const { dueAt, due } = retroDue(r, ctx.cfg.retroIntervalDays, Date.now());
  const last = r.history?.length ? `前回 ${fmtWhen(Date.parse(r.history.at(-1).to))}` : '前回 なし';
  const draft = r.draft ? `・書きかけの記録 ${r.draft}` : '';
  if (due) {
    return `振り返り: 期限を過ぎています（期限 ${fmtWhen(dueAt)}・${ctx.cfg.retroIntervalDays}日ごと・${last}${draft}）→ chief-of-staff スキルの「週1回の振り返り」`;
  }
  return `振り返り: 次は ${fmtWhen(dueAt)}（あと ${fmtDur(dueAt - Date.now())}・${ctx.cfg.retroIntervalDays}日ごと・${last}${draft}）`;
}

// ───── 定期の見回り（periodic）の記録: <状態の置き場所>/periodic.json ─────
// { "version": 1, "items": { "<name>": { "lastDone": ISO|null, "lastEmitted": ISO|null } } }
function readPeriodic(ctx) {
  if (!existsSync(ctx.periodicFile)) return { version: 1, items: {} };
  const x = JSON.parse(readFileSync(ctx.periodicFile, 'utf8'));
  return { version: 1, ...x, items: x.items ?? {} };
}

function updatePeriodic(ctx, fn) {
  return withLock(ctx, () => {
    const st = readPeriodic(ctx);
    const out = fn(st);
    writeAtomic(ctx.periodicFile, `${JSON.stringify(st, null, 2)}\n`);
    return out;
  });
}

// 見張りの1周: 出す時の periodic を拾い、出した時刻を記録する（同じ periodic を done まで何度も出さない）。
// 見張りが2本走っていても1本だけが出すよう、ロックの中で確かめ直す。periodic が無ければファイルを読まない。
function claimPeriodic(ctx, nowMs = Date.now()) {
  const ps = ctx.cfg.periodic;
  if (!ps.length) return [];
  const st0 = readPeriodic(ctx);
  if (!ps.some((p) => periodicDue(p, st0.items[p.name], nowMs).due)) return [];
  return updatePeriodic(ctx, (st) => {
    const evs = [];
    for (const p of ps) {
      const cur = st.items[p.name] ?? {};
      const d = periodicDue(p, cur, nowMs);
      if (!d.due) continue;
      // 裏の見回りが走っているあいだは重ねて起こさない（出した印も付けない＝終わったあとの周で拾う）
      if (p.run && periodicRunning(ctx, p.name)) continue;
      // その日のまとめがもうある（ボタンで先に出した日）: 出さずに実施したことにする
      const skip = periodicSkipItem(ctx, p, nowMs);
      if (skip) {
        st.items[p.name] = { ...cur, lastDone: new Date(nowMs).toISOString() };
        logEvent(ctx, { kind: 'periodic-done', name: p.name, at: new Date(nowMs).toISOString(), by: 'skip', item: skip.id });
        continue;
      }
      evs.push({ event: 'periodic', name: p.name, last: cur.lastDone ?? null, dueSince: new Date(d.dueSince).toISOString(), ...(p.run ? { run: true } : {}) });
      st.items[p.name] = { ...cur, lastEmitted: new Date(nowMs).toISOString() };
    }
    return evs;
  });
}

// 裏の見回りの置き場所: periodic-runs/<name>/（結果 <時刻>.md・runs.jsonl・running.json）と periodic-runs/wake/（CoS を起こす分）。
function periodicRunFiles(ctx, name) {
  const dir = join(ctx.periodicRunsDir, name);
  return { dir, running: join(dir, 'running.json'), log: join(dir, 'runs.jsonl'), wakeDir: join(ctx.periodicRunsDir, 'wake') };
}

// 走っている裏の見回り（{ pid, startedAt }）。pid が死んでいれば null。
function periodicRunning(ctx, name) {
  const f = periodicRunFiles(ctx, name).running;
  if (!existsSync(f)) return null;
  try {
    const r = JSON.parse(readFileSync(f, 'utf8'));
    return r && Number(r.pid) > 0 && pidAlive(Number(r.pid)) ? r : null;
  } catch {
    return null;
  }
}

// 見張りから: 裏の見回りを切り離して起こす（見張りが入れ替わっても続く）。起こせなければ理由の文。
function spawnPeriodicRun(ctx, name) {
  try {
    const child = spawn(process.execPath, [realpathSync(fileURLToPath(import.meta.url)), 'periodic', 'run', name], {
      cwd: ctx.root, detached: true, stdio: 'ignore', env: process.env,
    });
    child.on('error', () => {});
    child.unref();
    return null;
  } catch (e) {
    return e.message;
  }
}

// CoS を起こす分（periodic-runs/wake/*.json）を読む。古い順。
function readPeriodicWakes(ctx) {
  const dir = join(ctx.periodicRunsDir, 'wake');
  if (!existsSync(dir)) return [];
  const out = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    try {
      out.push({ ...JSON.parse(readFileSync(join(dir, f), 'utf8')), wakeFile: join(dir, f) });
    } catch {
      // 書きかけ（writeAtomic なので通常は無い）は次の周で
    }
  }
  return out;
}

function periodicRunEventLine(ev) {
  return `裏の見回り「${ev.name}」が CoS を呼んでいます（${(ev.wake ?? []).join('・')}）: ${ev.summary ?? ''}。結果 ${ev.file}${ev.status !== 'ok' ? `。done は ${ev.doneAt ? `${fmtWhen(Date.parse(ev.doneAt))} まで記録済み` : '打っていない（次の時刻にまた裏で走る）'}` : ''}。URGENT ならユーザーに知らせる（cos alert / cos todo）。失敗が続くなら結果のファイルと cos periodic status を見て直す`;
}

function periodicEventLine(ctx, ev) {
  const p = ctx.cfg.periodic.find((x) => x.name === ev.name);
  const rule = p ? periodicRule(p) : '';
  const last = ev.last ? `前回の実施 ${fmtWhen(Date.parse(ev.last))}` : '前回の実施の記録なし';
  return `定期の見回り「${ev.name}」の時刻です（${rule}・${last}・${fmtWhen(Date.parse(ev.dueSince))} から）。このリポジトリの決まり（chiefRules や CLAUDE.md）の手順で行い、終わったら cos periodic done ${ev.name}（done まで、${p?.everyMin ?? '?'} 分ごとにもう一度出ます）`;
}

// cos status・cos reorient に出す1行（periodic が無ければ null）。
function periodicLine(ctx, nowMs = Date.now()) {
  const ps = ctx.cfg.periodic;
  if (!ps.length) return null;
  let st;
  try {
    st = readPeriodic(ctx);
  } catch (e) {
    return `定期の見回り: （記録が読めません: ${ctx.periodicFile}: ${e.message}）`;
  }
  const parts = ps.map((p) => {
    const cur = st.items[p.name] ?? {};
    const doneMs = cur.lastDone ? Date.parse(cur.lastDone) : null;
    const lastDone = doneMs === null ? '前回 なし' : `前回 ${fmtWhen(doneMs)}`;
    // 出したのにまだ done が無い＝見回りの途中か、打ち忘れ
    const pending = !p.run && cur.lastEmitted && (doneMs === null || Date.parse(cur.lastEmitted) > doneMs) ? `・${fmtWhen(Date.parse(cur.lastEmitted))} に出して done 待ち` : '';
    const due = periodicDue(p, { lastDone: cur.lastDone }, nowMs);
    const next = due.due ? 'いま（期限を過ぎている）' : (() => {
      const t = periodicNextAt(p, { lastDone: cur.lastDone }, nowMs);
      return t === null ? 'なし' : fmtWhen(t);
    })();
    const lr = cur.lastRun ? `・裏 ${fmtWhen(Date.parse(cur.lastRun.at))} ${runStatusText(cur.lastRun.status)}` : '';
    return `${p.name} 次 ${next}（${lastDone}${pending}${lr}）`;
  });
  return `定期の見回り: ${parts.join('・')}`;
}

function cmdPeriodic(argv) {
  const [sub, ...rest] = argv;
  const ctx = repoCtx();
  if (sub === 'status') {
    if (!ctx.cfg.periodic.length) {
      console.log(`定期の見回りはありません（${ctx.cfgFile} の periodic）`);
      return;
    }
    const st = readPeriodic(ctx);
    const nowMs = Date.now();
    for (const p of ctx.cfg.periodic) {
      const cur = st.items[p.name] ?? {};
      const due = periodicDue(p, { lastDone: cur.lastDone }, nowMs);
      const nextMs = periodicNextAt(p, { lastDone: cur.lastDone }, nowMs);
      const next = due.due ? `いま（${fmtWhen(due.dueSince)} から）` : nextMs === null ? 'なし' : `${fmtWhen(nextMs)}（あと ${fmtDur(nextMs - nowMs)}）`;
      console.log(`${p.name}  ${periodicRule(p)}  前回 ${cur.lastDone ? fmtWhen(Date.parse(cur.lastDone)) : 'なし'}  次 ${next}${cur.lastEmitted ? `  最後に出した ${fmtWhen(Date.parse(cur.lastEmitted))}` : ''}`);
      if (p.run) {
        const lr = cur.lastRun;
        const running = periodicRunning(ctx, p.name);
        console.log(`  裏の実行: ${lr ? `最後 ${fmtWhen(Date.parse(lr.at))} ${runStatusText(lr.status)}・${Math.round((lr.durationMs ?? 0) / 1000)} 秒${lr.tokens != null ? `・${lr.tokens} トークン` : ''}${lr.costUsd != null ? `・$${lr.costUsd.toFixed(3)}` : ''}${cur.failStreak ? `・続けて失敗 ${cur.failStreak}` : ''}・${lr.summary}` : 'まだなし'}${running ? `（いま実行中 pid ${running.pid}・${fmtWhen(Date.parse(running.startedAt))} から）` : ''}`);
        if (lr?.file) console.log(`  結果 ${lr.file}`);
      }
    }
    console.log(`記録 ${ctx.periodicFile}`);
    return;
  }
  if (sub === 'done') {
    const { pos, opt } = parseArgs(rest, []);
    const name = pos[0];
    if (!name) throw new UsageError('cos periodic done <name> [--at ISO]');
    const p = ctx.cfg.periodic.find((x) => x.name === name);
    if (!p) die(`periodic に「${name}」がありません（${ctx.cfgFile}。あるもの: ${ctx.cfg.periodic.map((x) => x.name).join(', ') || 'なし'}）`);
    const at = opt.at ? new Date(parseTime(opt.at, 'at')).toISOString() : now();
    updatePeriodic(ctx, (st) => {
      st.items[name] = { ...(st.items[name] ?? {}), lastDone: at };
    });
    logEvent(ctx, { kind: 'periodic-done', name, at });
    const nextMs = periodicNextAt(p, { lastDone: at }, Date.now());
    console.log(`${name} の実施を記録しました（${fmtWhen(Date.parse(at))}）。次は ${nextMs === null ? 'なし' : fmtWhen(nextMs)}`);
    return;
  }
  if (sub === 'run') {
    const { pos, opt } = parseArgs(rest, ['dry', 'force']);
    const name = pos[0];
    if (!name) throw new UsageError('cos periodic run <name> [--dry] [--force]');
    const p = ctx.cfg.periodic.find((x) => x.name === name);
    if (!p) die(`periodic に「${name}」がありません（${ctx.cfgFile}）`);
    if (!p.run) die(`periodic の「${name}」に run がありません（裏では走らせない。CoS が見回る）`);
    runPeriodic(ctx, p, { dry: Boolean(opt.dry), force: Boolean(opt.force) });
    return;
  }
  throw new UsageError('cos periodic status | done <name> [--at ISO] | run <name> [--dry] [--force]');
}

function runStatusText(s) {
  return { ok: '成功', partial: '一部未確認', fail: '失敗' }[s] ?? s;
}

// 裏の見回りの範囲の始まり。at のあるもの（1日1回）はその日の 0:00（夜のまとめはその日のぶん）。ほかは前回の実施（無ければ everyMin 前）。
export function periodicRunSince(p, lastDoneMs, startedAtMs) {
  if (p.at != null) {
    const d = new Date(startedAtMs);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }
  return lastDoneMs ?? startedAtMs - p.everyMin * 60_000;
}

// skipIfToday の periodic: この CoS のその日のまとめ（kind）が受け箱にもうあれば、その項目（無ければ null）。受け箱が読めなければ null（走らせる）。
function periodicSkipItem(ctx, p, nowMs = Date.now()) {
  if (!p.skipIfToday) return null;
  try {
    return todaysItemOf(listItems(inboxDir()).items, chiefOf(ctx).dir, p.skipIfToday, nowMs);
  } catch {
    return null;
  }
}

// 裏の見回りを1回走らせる（見張りが切り離して起こす。手でも打てる）。
// 環境変数 COS_PERIODIC_CLAUDE で claude の代わりのコマンドを使える（試験用）。
function runPeriodic(ctx, p, { dry = false, force = false } = {}) {
  const files = periodicRunFiles(ctx, p.name);
  const startedAtMs = Date.now();
  const skip = dry || force ? null : periodicSkipItem(ctx, p, startedAtMs);
  if (skip) {
    const at = new Date(startedAtMs).toISOString();
    updatePeriodic(ctx, (st) => {
      st.items[p.name] = { ...(st.items[p.name] ?? {}), lastDone: at };
    });
    logEvent(ctx, { kind: 'periodic-done', name: p.name, at, by: 'skip', item: skip.id });
    console.log(`${p.name}: この CoS の${KIND_LABEL[p.skipIfToday] ?? p.skipIfToday}（${skip.id}）が今日もうあるので走らせません（実施したことにしました）。出し直すなら --force`);
    return;
  }
  const promptFile = resolve(ctx.root, p.run.prompt.replace(/^~(?=\/|$)/, homedir()));
  if (!existsSync(promptFile)) die(`run.prompt のファイルがありません: ${promptFile}`);
  const st0 = readPeriodic(ctx).items[p.name] ?? {};
  const lastDoneMs = st0.lastDone ? Date.parse(st0.lastDone) : null;
  const sinceMs = periodicRunSince(p, lastDoneMs, startedAtMs);
  const prompt = periodicRunPrompt(readFileSync(promptFile, 'utf8'), { sinceMs, untilMs: startedAtMs, apply: p.run.apply });
  const bin = process.env.COS_PERIODIC_CLAUDE || 'claude';
  const args = periodicRunArgs(p.run);
  if (dry) {
    console.log(`${bin} ${args.map((a) => (/[\s"'*()]/.test(a) ? JSON.stringify(a) : a)).join(' ')}  （cwd ${ctx.root}・指示は標準入力）\n`);
    console.log(prompt);
    return;
  }
  mkdirSync(files.dir, { recursive: true });
  const claimed = withLock(ctx, () => {
    const r = periodicRunning(ctx, p.name);
    if (r && r.pid !== process.pid) return r;
    writeAtomic(files.running, `${JSON.stringify({ pid: process.pid, startedAt: new Date(startedAtMs).toISOString() })}\n`);
    return null;
  });
  if (claimed) die(`「${p.name}」は走っています（pid ${claimed.pid}・${claimed.startedAt} から）`);
  try {
    logEvent(ctx, { kind: 'periodic-run-start', name: p.name, since: new Date(sinceMs).toISOString() });
    const r = spawnSync(bin, args, {
      cwd: ctx.root, input: prompt, encoding: 'utf8', env: periodicRunEnv(process.env),
      timeout: p.run.timeoutSec * 1000, killSignal: 'SIGTERM', maxBuffer: 64 * 1024 * 1024,
    });
    const durationMs = Date.now() - startedAtMs;
    let out = null;
    try {
      out = JSON.parse(r.stdout);
    } catch {
      // json で返らなかった（落ちた・時間切れ）
    }
    const timedOut = r.error?.code === 'ETIMEDOUT' || (r.signal === 'SIGTERM' && durationMs >= p.run.timeoutSec * 1000 - 1000);
    const text = out?.result ?? '';
    const run = { code: r.status ?? -1, timedOut, isError: out ? out.is_error === true : r.status === 0, text, error: r.error?.message || (out ? null : (r.stderr || '').trim().split('\n').slice(-2).join(' ／ ') || 'claude の返しが JSON でない') };
    const st1 = readPeriodic(ctx).items[p.name] ?? {};
    // at のもの（1日1回）は、失敗するとその日はもう走らないので、1回目の失敗で CoS を起こす
    const oc = periodicRunOutcome(run, { startedAtMs, lastDoneMs, failStreak: st1.failStreak ?? 0, wakeAfterFailures: p.at != null ? 1 : p.run.wakeAfterFailures });
    const u = out?.usage ?? {};
    const tokens = out?.usage ? ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens'].reduce((a, k) => a + (Number(u[k]) || 0), 0) : null;
    const stamp = new Date(startedAtMs).toISOString().replace(/[:.]/g, '-');
    const file = join(files.dir, `${stamp}.md`);
    const rec = {
      at: new Date(startedAtMs).toISOString(), finishedAt: now(), name: p.name, status: oc.status, durationMs, since: new Date(sinceMs).toISOString(),
      doneAt: oc.doneAt, wake: oc.wake, summary: oc.summary, file, exitCode: run.code, timedOut, turns: out?.num_turns ?? null,
      costUsd: typeof out?.total_cost_usd === 'number' ? out.total_cost_usd : null, tokens, usage: out?.usage ?? null,
      permissionDenials: Array.isArray(out?.permission_denials) ? out.permission_denials.map((d) => d.tool_name) : null, apply: p.run.apply, model: p.run.model,
    };
    writeAtomic(file, [
      `# 裏の見回り ${p.name}（${fmtLocalStamp(startedAtMs)}）`,
      '',
      `- 結果: ${runStatusText(oc.status)}・${oc.summary}`,
      `- 範囲: ${fmtLocalStamp(sinceMs)} 〜 ${fmtLocalStamp(startedAtMs)}${p.run.apply ? '・反映まで' : '・返すだけ'}`,
      `- done: ${oc.doneAt ? fmtLocalStamp(Date.parse(oc.doneAt)) : '打っていない'}${oc.wake.length ? `・CoS を起こす（${oc.wake.join('・')}）` : '・CoS は起こさない'}`,
      `- 所要: ${Math.round(durationMs / 1000)} 秒・${rec.turns ?? '?'} ターン・${tokens ?? '?'} トークン${rec.costUsd != null ? `・$${rec.costUsd.toFixed(3)}` : ''}${rec.permissionDenials?.length ? `・断った道具 ${rec.permissionDenials.join(', ')}` : ''}`,
      ...(run.error && oc.status === 'fail' ? [`- エラー: ${run.error}`] : []),
      // 断った道具の呼び出し（allowedTools を直す手がかり）
      ...(Array.isArray(out?.permission_denials) ? out.permission_denials.map((d) => `- 断った呼び出し: ${d.tool_name} ${JSON.stringify(d.tool_input ?? {}).slice(0, 300)}`) : []),
      '',
      '## 見回り役の返し',
      '',
      text || '（なし）',
      '',
    ].join('\n'));
    appendFileSync(files.log, `${JSON.stringify(rec)}\n`);
    updatePeriodic(ctx, (st) => {
      const cur = st.items[p.name] ?? {};
      const advance = oc.doneAt && (!cur.lastDone || Date.parse(oc.doneAt) > Date.parse(cur.lastDone));
      st.items[p.name] = {
        ...cur, ...(advance ? { lastDone: oc.doneAt } : {}), failStreak: oc.failStreak,
        lastRun: { at: rec.at, status: oc.status, durationMs, summary: oc.summary, file, tokens, costUsd: rec.costUsd },
      };
    });
    if (oc.doneAt) logEvent(ctx, { kind: 'periodic-done', name: p.name, at: oc.doneAt, by: 'run' });
    logEvent(ctx, { kind: 'periodic-run', name: p.name, status: oc.status, durationMs, tokens, costUsd: rec.costUsd, wake: oc.wake.length ? oc.wake : undefined, file });
    if (oc.wake.length) {
      mkdirSync(files.wakeDir, { recursive: true });
      writeAtomic(join(files.wakeDir, `${stamp}-${p.name}.json`), `${JSON.stringify({ event: 'periodic-run', name: p.name, at: rec.at, status: oc.status, wake: oc.wake, summary: oc.summary, file, doneAt: oc.doneAt, urgent: Number(oc.result?.urgent) || 0, needsCos: oc.result?.needsCos === true })}\n`);
    }
    console.log(`${p.name}: ${runStatusText(oc.status)}・${oc.summary}（${Math.round(durationMs / 1000)} 秒・${tokens ?? '?'} トークン）${oc.wake.length ? `・CoS を起こす: ${oc.wake.join('・')}` : ''}\n結果 ${file}`);
  } finally {
    try {
      const r = JSON.parse(readFileSync(files.running, 'utf8'));
      if (r.pid === process.pid) rmSync(files.running, { force: true });
    } catch {
      // 無ければよい
    }
  }
}

// ── CoS だったセッションの記録（chief.json） ──
// 振り返りで CoS の会話ログ（ユーザーの発言）を読むために、どのセッションが CoS だったかを観測で残す。
// 記録するのは `cos chief` の起動フック（session_id と transcript_path が来る）と、CoS だけが打つコマンド
// （spawn / send / watch / close）を打ったセッション（Claude Code が Bash に渡す CLAUDE_CODE_SESSION_ID）。
// 作業セッション（COS_WORKER_ID がある）は記録しない。
function noteChiefSession(ctx, sid, via, transcript = null) {
  if (!sid) return;
  withLock(ctx, () => {
    const c = existsSync(ctx.chiefFile) ? JSON.parse(readFileSync(ctx.chiefFile, 'utf8')) : { version: 1, sessions: {} };
    const s = (c.sessions[sid] ??= { firstSeen: now(), via: [] });
    s.lastSeen = now();
    if (transcript) s.transcript = transcript;
    if (!s.via.includes(via)) s.via.push(via);
    writeAtomic(ctx.chiefFile, `${JSON.stringify(c, null, 2)}\n`);
  });
}

function chiefSessionFromEnv() {
  return process.env.COS_WORKER_ID ? null : process.env.CLAUDE_CODE_SESSION_ID || null;
}

function ensureExcluded(common, pattern, note = '依頼書・報告書') {
  const file = join(common, 'info', 'exclude');
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (text.split('\n').some((l) => l.trim() === pattern)) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}# cos（chief of staff）の${note}\n${pattern}\n`);
}

// 作業ツリーを作るリポジトリ。--repo が無ければ CoS のリポジトリ（ハブ）自身。
// sub はそのリポジトリの CoS のサブディレクトリ（作業セッションは worktree の中の同じサブディレクトリで起動する）。
// --repo はハブの cos.json の repos にある名前か、パス（~ 可）。repos の値はパスか {path, setup}。
// 対象の準備は repos の setup → 対象の cos.json の setup の順で選ぶ。worktree の置き場所は対象の cos.json の worktreeDir（既定 .claude/worktrees）。
function repoFor(ctx, spec) {
  const toolDirs = toolDirsOf(ctx.cfg, ctx.cfgFile);
  const self = { name: null, top: ctx.top, main: ctx.main, common: ctx.common, sub: ctx.sub, worktreeDir: ctx.cfg.worktreeDir, setup: ctx.cfg.setup, defaultBase: ctx.cfg.defaultBase, toolDirs };
  if (!spec) return self;
  const ent = ctx.cfg.repos?.[spec];
  const raw = typeof ent === 'string' ? ent : ent?.path ?? spec;
  const abs = resolve(raw.replace(/^~(?=\/|$)/, homedir()));
  if (!existsSync(abs)) die(`--repo ${spec}: ${abs} がありません${ent ? '' : `（cos.json の repos にもありません: ${Object.keys(ctx.cfg.repos ?? {}).join(', ') || 'なし'}）`}`);
  const t = repoCtx(abs);
  if (realpathSync(t.main) === realpathSync(ctx.main)) return self;
  return {
    name: ent ? spec : basename(t.main), top: t.main, main: t.main, common: t.common, sub: t.sub,
    worktreeDir: t.cfg.worktreeDir, setup: (typeof ent === 'object' && ent?.setup) || t.cfg.setup || '',
    defaultBase: t.cfg.defaultBase,
    // 道具の作業ファイル: ハブの cos.json と対象の cos.json の両方の分
    toolDirs: [...new Set([...toolDirs, ...toolDirsOf(t.cfg, t.cfgFile)])],
  };
}

// 土台のコミット。--base → cos.json の defaultBase → HEAD の順。<リモート>/<ブランチ> の形なら先に fetch して最新を使う
// （本体の作業ツリーのブランチは古いことがあり、古い土台から立てると入っているはずの変更が無い）。
function resolveBase(R, optBase) {
  const ref = optBase || R.defaultBase || 'HEAD';
  const m = /^([^/]+)\/(.+)$/.exec(ref);
  if (m && gitOk(['remote', 'get-url', m[1]], R.top)) {
    if (!gitOk(['fetch', '--quiet', m[1], m[2]], R.top)) die(`git fetch ${m[1]} ${m[2]} に失敗しました（土台 ${ref}）`);
  }
  return git(['rev-parse', '--verify', `${ref}^{commit}`], R.top);
}

// 対象のリポジトリで worktree の置き場所が git 管理外になっていなければ info/exclude に足す
// （ハブは cos.json の worktreeDir を自分で .gitignore に入れる前提。対象とサブディレクトリの CoS はそうとは限らない）。
function ensureIgnored(R) {
  if (gitOk(['check-ignore', '-q', join(R.worktreeDir, 'x')], R.main)) return;
  ensureExcluded(R.common, `/${R.worktreeDir.replace(/^\/+|\/+$/g, '')}/`, '作業 worktree の置き場所');
}

// 道具（Playwright の MCP など）が作業ツリーに書く作業ファイルの置き場所を、対象のリポジトリの info/exclude に足す
// （未コミットとして残ると cos land・cos close が止まる）。dirs は cos.json の ignoredToolDirs。
export function ensureToolDirsExcluded(common, dirs) {
  for (const d of dirs) ensureExcluded(common, d, '道具の作業ファイル');
}

// cos.json の ignoredToolDirs を確かめて返す（文字列の配列でなければ止める）。
export function toolDirsOf(cfg, file = 'cos.json') {
  const v = cfg.ignoredToolDirs ?? DEFAULT_CFG.ignoredToolDirs;
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x.trim())) die(`${file} の ignoredToolDirs は空でない文字列の配列にしてください: ${JSON.stringify(v)}`);
  return v.map((x) => x.trim());
}

// 生きているプロセスか（別のユーザーのプロセス＝EPERM も生きている）。
export function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// 見張りの lock（CoS ごとに1本だけ）。file に自分の pid を書く。生きている別の pid が書かれていれば { ok: false, pid }。
// 死んだ pid・読めない中身なら上書きする。取り合いは呼ぶ側が台帳のロックの中で呼んで防ぐ。
export function acquireWatchLock(file, pid = process.pid, alive = pidAlive) {
  mkdirSync(dirname(file), { recursive: true });
  for (let i = 0; i < 3; i++) {
    try {
      writeFileSync(file, `${pid}\n`, { flag: 'wx' });
      return { ok: true };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    let other = NaN;
    try {
      other = Number.parseInt(readFileSync(file, 'utf8'), 10);
    } catch {
      continue; // 消えた直後
    }
    if (other === pid) return { ok: true };
    if (Number.isInteger(other) && other > 0 && alive(other)) return { ok: false, pid: other };
    rmSync(file, { force: true }); // 死んだ見張りの残り
  }
  throw new Error(`見張りの lock が取れません: ${file}`);
}

// 自分の pid が書かれているときだけ消す（あとから立った見張りの lock を消さない）。
export function releaseWatchLock(file, pid = process.pid) {
  try {
    if (Number.parseInt(readFileSync(file, 'utf8'), 10) === pid) rmSync(file, { force: true });
  } catch {
    // 無ければよい
  }
}

// cos watch の時間切れ（秒）。--timeout が無ければ、動いている作業セッションが0本なら 10800・いれば 3000。
// running は countsForTimeout で数えた本数（direct の作業セッションは数えない）。
export function watchTimeoutSec(optTimeout, running) {
  if (optTimeout != null && optTimeout !== true) return Number(optTimeout);
  return running > 0 ? 3000 : 10800;
}

// 台帳のエージェント名が herdr から外れているとき、付け直す先のエージェント（無ければ null）。
// 会話のセッション ID（台帳の agentSession）で探し、無ければ台帳のペインで同じ種類のエージェントを探す。
// 別の名前が付いているエージェントは他の依頼のものかもしれないので付け直さない。
export function relinkTarget(w, agents) {
  if (!w.agent || agents.some((x) => x.name === w.agent)) return null;
  const a = (w.agentSession && agents.find((x) => x.agent_session?.value === w.agentSession))
    || agents.find((x) => x.pane_id === w.pane && x.agent === w.kind);
  if (!a || (a.name && a.name !== w.agent)) return null;
  return a;
}

// 名前が外れていれば herdr agent rename で付け直し、直したことを1行出す。付け直したら true。
function relinkAgent(w, agents) {
  const a = relinkTarget(w, agents);
  if (!a) return false;
  try {
    herdr(['agent', 'rename', a.pane_id, w.agent]);
  } catch (e) {
    console.error(`cos: ${w.id} のエージェント名 ${w.agent} が herdr から外れています。ペイン ${a.pane_id} に付け直せませんでした（${e.code}: ${e.message}）`);
    return false;
  }
  a.name = w.agent;
  console.error(`cos: ${w.id} のエージェント名 ${w.agent} が herdr から外れていたので、ペイン ${a.pane_id} に付け直しました`);
  return true;
}

// herdr のエージェント名を使う操作。agent_not_found なら名前を付け直してから1回だけやり直す。
function withAgentName(w, fn) {
  try {
    return fn();
  } catch (e) {
    if (e.code !== 'agent_not_found' || !relinkAgent(w, herdr(['agent', 'list']).result.agents)) throw e;
    return fn();
  }
}

// 台帳の依頼の git 操作をするツリー（--repo の依頼は対象の本体・それ以外は CoS のツリー）。
function gitDirOf(ctx, w) {
  return w.repo ?? ctx.top;
}

function readReport(w) {
  try {
    const text = readFileSync(w.report, 'utf8');
    return { text, state: reportState(text), mtime: statSync(w.report).mtime.toISOString() };
  } catch {
    return { text: null, state: null, mtime: null };
  }
}

function getWorker(ctx, id, { allowClosed = false } = {}) {
  const w = readLedger(ctx).workers[id];
  if (!w) die(`${id} は台帳にありません（cos status で一覧）`);
  if (!allowClosed && w.state === 'closed') die(`${id} は片付け済みです（控え: ${w.archive ?? '?'}）`);
  return w;
}

function findAgent(w, agents) {
  return agents.find((x) => x.name === w.agent) ?? agents.find((x) => x.pane_id === w.pane && x.agent === w.kind) ?? null;
}

function parseArgs(argv, booleans = []) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      opt._rest = argv.slice(i + 1);
      break;
    }
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (booleans.includes(k)) opt[k] = true;
      else {
        const v = argv[++i];
        if (v === undefined) throw new UsageError(`--${k} に値がありません`);
        opt[k] = v;
      }
    } else pos.push(a);
  }
  return { pos, opt };
}

function reportTemplate(id) {
  return `# 報告書 ${id}

状態: 着手前
<!-- 状態は 着手前／進行中／質問／完了／中断 のどれか1語。CoS はこの行を読んで次の手を決める。 -->

## 要約

## 質問

## 依頼の言葉への対応
<!-- 依頼書の「ユーザーの言葉」の一つ一つに、1行ずつ「済」「未（理由）」「別項目（ID）」で答える。 -->

## 進捗

## 検証

## コミット

## CoS に頼みたいこと

## 見つけたこと（依頼の範囲外）
`;
}

function renderBrief(ctx, v) {
  const tpl = readFileSync(join(SKILL_DIR, 'worker-preamble.md'), 'utf8');
  const branchRule =
    v.where === 'worktree'
      ? `6. **コミットは自分のブランチ \`${v.branch}\` にする。** main へのマージ・ブランチの削除・作業ツリーの片付けはしない（CoS がする）。`
      : '6. **追跡されているファイルを変更せず、コミットしない**（調査・レビューの依頼＝ブランチの無い作業ツリー。片付けると消える）。成果は報告書に書く。';
  let text = renderTemplate(tpl, {
    ID: v.id,
    TITLE: v.title,
    CWD: v.cwd,
    WHERE: (v.repo ? `リポジトリ ${v.repo} の、` : '') + (v.where === 'worktree'
      ? `この依頼専用の git worktree・ブランチ \`${v.branch}\``
      : `この依頼専用の git worktree（ブランチなし・${v.repo ? 'そのリポジトリ' : 'CoS のツリー'}の ${v.base.slice(0, 10)} を detached で見る）`),
    REPORT: v.reportFile,
    BRANCH_RULE: branchRule,
  });
  if (ctx.cfg.workerRules) {
    const f = join(ctx.root, ctx.cfg.workerRules);
    if (!existsSync(f)) die(`cos.json の workerRules（${f}）がありません`);
    text += `\n## このリポジトリの決まり\n\n${readFileSync(f, 'utf8').trim()}\n`;
  }
  text += `\n## 依頼\n\n${v.brief}\n`;
  return text;
}

function firstPrompt(w) {
  return `依頼書 ${w.brief} を読み、その決まりと依頼に従って進めてください。報告書は ${w.report} です。`;
}

// ───────── コマンド ─────────

function cmdSpawn(argv) {
  const { pos, opt } = parseArgs(argv, ['no-worktree', 'no-setup', 'setup', 'force']);
  const id = checkId(pos[0]);
  if (!opt.brief) throw new UsageError('--brief <依頼書のファイル> が要ります');
  const brief = readFileSync(opt.brief, 'utf8').trim();
  if (!brief) die('依頼書が空です');
  requireHerdr();
  const ctx = repoCtx();
  // 能動的な仕事の関所: issueLists のある CoS では、課題に紐づける（--issue）か、受け身の仕事の理由（--reactive）が要る。
  const gate = spawnGate(ctx.cfg.issueLists, opt, { exists: (l, ref) => refProblem(l, ref, localDay(Date.now())) });
  if (gate.error) die(gate.error);
  if (gate.warning) console.error(`注意: ${gate.warning}`);
  // 成功の条件: requireSuccess: true の CoS では --success が要る
  const goal = successGate(ctx.cfg.requireSuccess, opt.success, opt['check-on'], Date.now());
  if (goal.error) die(goal.error);
  const R = repoFor(ctx, opt.repo);
  // 開いている PR との重なりは裏で調べ始め、最後に知らせる（cos.json の openPrCheck: false で見ない）
  const openPr = ctx.cfg.openPrCheck !== false ? startOpenPrCheck(brief, R.main) : null;
  // herdr でどこに worktree を作るか: ハブなら CoS のワークスペースの下（サイドバーで字下げ）、対象なら対象のリポジトリ。
  const herdrWhere = R.name ? ['--cwd', R.main] : ['--workspace', process.env.HERDR_WORKSPACE_ID];
  const herdrHint = R.name ? `対象のリポジトリ ${R.main}` : `CoS のワークスペース ${process.env.HERDR_WORKSPACE_ID} の場所`;
  const kind = opt.kind ?? 'claude';
  // --no-worktree は「ブランチを作らない」の意味（調査・レビュー用・コミットしない前提）。作業ツリーは
  // detached の linked worktree（CoS のツリーの HEAD か --base）。本体を共有しないのは、herdr のサイドバーが
  // linked worktree のワークスペースしかリポジトリの下に字下げしてまとめないため（本体は1つのワークスペースしか持てない）。
  const where = opt['no-worktree'] ? 'detached' : 'worktree';
  const s = slug(id);
  const agent = agentName(ctx.cfg.agentPrefix, s);
  const title = opt.title ?? id;
  // サイドバーに出るのはワークスペースの名前＝ID ではなく中身が分かる短い名前にする。
  // ID はワークスペースの中のタブの名前と台帳・エージェント名に残る。
  if (!opt.label) throw new UsageError(`--label <サイドバーに出す短い名前（幅 ${ctx.cfg.labelWidth} まで・全角は2）> が要ります。中身が分かる名前に（例: 通知の既読・CSV出力）`);
  const fitted = fitLabel(opt.label, ctx.cfg.labelWidth);
  const label = fitted.label;

  const led = readLedger(ctx);
  const prev = led.workers[id];
  if (prev && prev.state !== 'closed') die(`${id} はすでに台帳にあります（状態 ${prev.state}）。cos status で確かめてください`);
  if (prev?.checkOn && !prev.outcome) console.error(`注意: 前の ${id} は成功の条件（${prev.success}）の結果がまだです。立て直すと台帳から消えるので、先に cos outcome ${id} で書くか、別の ID で立ててください`);
  const active = Object.values(led.workers).filter((w) => w.state !== 'closed');
  if (active.length >= ctx.cfg.maxWorkers && !opt.force) {
    const stale = staleWorkers(ctx, active).map((x) => x.id);
    die(`同時に動かす作業セッションは ${ctx.cfg.maxWorkers} 本まで（いま ${active.length} 本）。超えるなら --force${stale.length ? `\n片付けの候補: ${stale.join(', ')}（報告書が「完了」のまま ${ctx.cfg.staleDoneHours} 時間以上。取り込んで cos close）` : ''}`);
  }
  // --reply-to <指示の id>: この依頼が、ユーザーが画面から出した指示の続きであることを台帳に残す。
  // 以後、cos ask / review / todo / tell --worker <ID> は、その指示を replyTo として自動で継ぐ（画面で1つのスレッドになる）。
  const replyMsg = opt['reply-to'] ? inboxGuard(() => replyTarget(inboxDir(), opt['reply-to'], chiefOf(ctx).dir)) : null;
  // 返事待ちが溜まっているときは、新しい依頼を立てる前にユーザーに一言断る（止めはしない）。
  try {
    const inboxItems = listItems(inboxDir()).items;
    if (!replyMsg) {
      const hint = threadHint(inboxItems, chiefOf(ctx).dir, 'この作業セッション');
      if (hint) console.error(`${hint}\n  このまま立てた後でも、cos ask / review / todo / tell --worker ${id} --reply-to <指示の id> を1回出せば、その指示がこの作業セッションに記録されます。`);
    }
    const notice = spawnInboxNotice(inboxItems, chiefOf(ctx).dir, ctx.cfg.inboxMaxOpen);
    if (notice) console.error(notice);
  } catch {
    // 受け箱が読めなくても依頼は立てる
  }
  if (herdr(['agent', 'list']).result.agents.some((a) => a.name === agent)) {
    die(`herdr にすでに ${agent} という名前のエージェントがいます（別のリポジトリの作業セッションかもしれません。cos.json の agentPrefix で分けられます）`);
  }

  let cwd;
  let branch = null;
  let base = null;
  let r;
  if (where === 'worktree') {
    branch = `${ctx.cfg.branchPrefix}${s}`;
    if (gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], R.top)) die(`ブランチ ${branch} がすでにあります${R.name ? `（${R.name}）` : ''}`);
    base = resolveBase(R, opt.base);
    cwd = join(R.main, R.worktreeDir, `cos-${s}`);
    if (existsSync(cwd)) die(`${cwd} がすでにあります`);
    if (R.name || R.sub) ensureIgnored(R);
    r = herdr([
      'worktree', 'create', ...herdrWhere,
      '--branch', branch, '--base', base, '--path', cwd, '--label', label, '--no-focus',
    ]).result;
    const root = r.workspace?.worktree?.repo_root;
    if (!root || realpathSync(root) !== realpathSync(R.main)) {
      die(`herdr が別のリポジトリ（${root}）に worktree を作りました。${herdrHint}を確かめてください（作られたワークスペース: ${r.workspace?.workspace_id}）`);
    }
  } else {
    // herdr の worktree create は必ずブランチを作る＝detached は git で作ってから herdr で開く（開くとグループの子になる）。
    base = resolveBase(R, opt.base);
    cwd = join(R.main, R.worktreeDir, `cos-${s}`);
    if (existsSync(cwd)) die(`${cwd} がすでにあります`);
    if (R.name || R.sub) ensureIgnored(R);
    git(['worktree', 'add', '--detach', cwd, base], R.top);
    try {
      r = herdr([
        'worktree', 'open', ...herdrWhere,
        '--path', cwd, '--label', label, '--no-focus',
      ]).result;
    } catch (e) {
      git(['worktree', 'remove', '--force', cwd], R.top);
      die(`herdr で worktree を開けませんでした（${e.code}: ${e.message}）。作った worktree は消しました`);
    }
    const root = r.workspace?.worktree?.repo_root;
    if (!root || realpathSync(root) !== realpathSync(R.main)) {
      die(`herdr が別のリポジトリ（${root}）の worktree として開きました。${herdrHint}を確かめてください（ワークスペース: ${r.workspace?.workspace_id}・worktree: ${cwd}）`);
    }
  }
  const pane = r.root_pane.pane_id;
  const workspace = r.root_pane.workspace_id ?? r.tab.workspace_id;
  const tab = r.tab.tab_id;
  herdr(['tab', 'rename', tab, id]); // ワークスペースの中のタブには ID を出す

  // サブディレクトリの CoS の作業セッションは、worktree の中の同じサブディレクトリで起動する
  // （そこの CLAUDE.md・.claude/ が効く）。土台にそのサブディレクトリが無ければ worktree の最上位。
  const startCwd = R.sub && existsSync(join(cwd, R.sub)) ? join(cwd, R.sub) : cwd;
  const mbox = join(cwd, '.cos', s);
  mkdirSync(mbox, { recursive: true });
  ensureExcluded(R.common, '.cos/');
  ensureToolDirsExcluded(R.common, R.toolDirs);
  const briefFile = join(mbox, 'brief.md');
  const reportFile = join(mbox, 'report.md');
  writeFileSync(briefFile, renderBrief(ctx, { id, title, where, cwd: startCwd, branch, base, reportFile, brief, repo: R.name ? R.main : null }));
  if (!existsSync(reportFile)) writeFileSync(reportFile, reportTemplate(id));

  const chiefSession = chiefSessionFromEnv();
  const entry = {
    id, title, label, agent, kind, model: opt.model ?? null, where, cwd, branch, base,
    sub: startCwd === cwd ? null : R.sub, // 起動したサブディレクトリ（cwd は worktree の最上位のまま＝git の操作と片付けの基準）
    repo: R.name ? R.main : null, // --repo の依頼: worktree・ブランチは対象のリポジトリにある
    workspace, tab, pane, brief: briefFile, report: reportFile,
    // 振り返りの材料: CoS が書いた依頼書の長さ・どの CoS のセッションが立てたか
    briefChars: [...brief].length, briefLines: brief.split('\n').length, chiefSession,
    createdAt: now(), state: 'starting', lastSeen: null,
  };
  if (replyMsg) entry.replyTo = replyMsg.id; // この依頼の元の指示（受け箱の message の id）
  if (gate.link?.issue) entry.issue = gate.link.issue; // 紐づけた課題（{ list, type, ref }）
  if (gate.link?.reactive) entry.reactive = gate.link.reactive; // 受け身の仕事の理由
  if (goal.text) entry.success = goal.text; // 何がどう変われば成功か（確かめない依頼は 'none:<理由>'）
  if (goal.checkOn) entry.checkOn = goal.checkOn; // 確かめる日（YYYY-MM-DD）
  updateLedger(ctx, (l) => {
    l.workers[id] = entry;
  });
  logEvent(ctx, { id, kind: 'spawned', where, agent, pane, replyTo: replyMsg?.id, issue: entry.issue, reactive: entry.reactive, success: entry.success, checkOn: entry.checkOn });
  if (replyMsg?.status === 'open') {
    try {
      ackItem(inboxDir(), replyMsg.id, { chiefDir: chiefOf(ctx).dir }); // 指示を受けて立てた＝読んだ
    } catch {
      // 既読にできなくても依頼は立てる
    }
  }
  noteChiefSession(ctx, chiefSession, 'spawn');
  registerChief(ctx, 'spawn');

  // 作業セッションの印（環境変数）。リポジトリのフックはこれで「作業セッションには禁止」を判定できる。
  // 準備（setup）はエージェントを起動する前に同じシェルで流す＝失敗を CoS がその場で知れる。
  const nonce = Math.random().toString(36).slice(2, 8).toUpperCase();
  // COS_REPO_MAIN は worktree の元のリポジトリの本体＝準備で git 管理外の設定（.dev.vars など）を写すのに使う。
  const exportsLine = `export COS_WORKER_ID=${shq(id)} COS_WORKER_REPORT=${shq(reportFile)} COS_WORKER_MODE=${where} COS_REPO_MAIN=${shq(R.main)}`;
  const setup = setupFor(where, opt, R.setup) ?? 'true';
  // 打った行がそのまま画面に出ても一致しないよう、目印は printf で組み立てる。
  // pane run は受け付けたことしか返さない（JSON も無い）＝結果は下の wait-output で見る。
  const cdLine = startCwd === cwd ? '' : `cd ${shq(startCwd)} && `;
  herdr(['pane', 'run', pane, `${cdLine}${exportsLine}; ${setup} && printf 'COS_${nonce}_%s\\n' OK || printf 'COS_${nonce}_%s\\n' NG`], { json: false });
  let matched;
  try {
    matched = herdr([
      'pane', 'wait-output', pane, '--regex', `COS_${nonce}_(OK|NG)`,
      '--source', 'recent-unwrapped', '--lines', '400', '--timeout', String(ctx.cfg.setupTimeoutSec * 1000),
    ]).result.matched_line;
  } catch (e) {
    setWorker(ctx, id, { state: 'setup-failed' });
    die(`準備（${setup}）が終わりませんでした（${e.code}: ${e.message}）。画面: herdr pane read ${pane} --source recent-unwrapped --lines 80`);
  }
  if (/_NG$/.test(matched)) {
    setWorker(ctx, id, { state: 'setup-failed' });
    die(`準備（${setup}）が失敗しました。画面: herdr pane read ${pane} --source recent-unwrapped --lines 80`);
  }

  const agentArgs = [...(opt.model ? ['--model', opt.model] : []), ...(opt._rest ?? [])];
  try {
    herdr(['agent', 'start', agent, '--kind', kind, '--pane', pane, '--timeout', '90000', ...(agentArgs.length ? ['--', ...agentArgs] : [])]);
  } catch (e) {
    if (e.code === 'agent_not_ready') {
      setWorker(ctx, id, { state: 'start-blocked' });
      die(`${agent} は起動時の確認画面で止まっています。ユーザーに見てもらい、片付いたら cos send ${id} --first で依頼を渡してください（画面: cos read ${id}）`, 3);
    }
    setWorker(ctx, id, { state: 'start-failed' });
    die(`${agent} を起動できませんでした（${e.code}: ${e.message}）`);
  }

  sendFirst(ctx, { ...entry, state: 'starting' });

  console.log(`立てました: ${id} → エージェント ${agent}（ワークスペース「${label}」${fitted.cut ? `＝幅 ${ctx.cfg.labelWidth} に切りました（cos rename で付け直せます）` : ''}・ワークスペース ${workspace}・タブ ${tab}・ペイン ${pane}）`);
  if (R.name) console.log(`  リポジトリ: ${R.name}（${R.main}）`);
  if (gate.link) console.log(`  ${linkLabel(gate.link)}`);
  if (goal.text) console.log(`  成功の条件: ${goal.text}${goal.checkOn ? `（確かめる日 ${goal.checkOn}）` : ''}`);
  if (replyMsg) console.log(`  元の指示: ${replyMsg.id}「${replyMsg.title}」（この作業セッションの件を --worker ${id} で受け箱に出すと、同じスレッドにつながります）`);
  if (startCwd !== cwd) console.log(`  起動した場所: ${startCwd}（サブディレクトリの CoS）`);
  if (where === 'worktree') console.log(`  作業ツリー: ${cwd}（ブランチ ${branch}・base ${base.slice(0, 10)}）`);
  else console.log(`  作業ツリー: ${cwd}（ブランチなし・detached ${base.slice(0, 10)}・準備 ${setup === 'true' ? 'なし' : setup}）`);
  console.log(`  依頼書: ${briefFile}\n  報告書: ${reportFile}`);
  console.log('見張りがまだなら cos watch を裏で走らせてください（ステータスラインに「[CoS] 見張り ● mod」と出ていれば張らない）。');
  if (openPr) return openPr();
}

// 最初の指示を送り、エージェントが動き出したことを確かめて running にする。
function sendFirst(ctx, w) {
  let stalled = null;
  try {
    withAgentName(w, () => herdr(['agent', 'prompt', w.agent, firstPrompt(w), '--wait', '--timeout', '20000']));
  } catch (e) {
    // timeout = まだ動いている（良い知らせ）。agent_prompt_stalled = 入れた指示で動き出さなかった（Enter が効かずに
    // 入力欄に残ったことが2回あった）＝下で入力欄を見て Enter を送り直す。それ以外は届いたか分からない＝二重送信を避けて人に見せる。
    if (e.code === 'agent_prompt_stalled') stalled = e;
    else if (e.code !== 'timeout') failFirst(ctx, w, `最初の指示が届いたか確かめられませんでした（${e.code}: ${e.message}）。もう一度送る前に cos read ${w.id} で画面を見てください`);
  }
  if (stalled) {
    const r = resubmitFirst(w);
    logEvent(ctx, { id: w.id, kind: 'first-resubmit', ok: r.ok, enters: r.enters, why: r.why });
    if (!r.ok) {
      failFirst(ctx, w, `最初の指示が届いたか確かめられませんでした（${stalled.code}: ${stalled.message}）。${r.why === 'not-in-input'
        ? '入力欄に指示が見当たらないので Enter は送っていません'
        : `入力欄に残っていた指示に Enter を ${r.enters} 回送りましたが動き出しませんでした`}。cos read ${w.id} で画面を見てください（あとで動き出せば見張りが拾います）`);
    }
    console.error(`cos: ${w.id} の最初の指示が入力欄に残っていたので、Enter を送り直しました（${r.enters} 回目で動き出しました）`);
  }
  const a = withAgentName(w, () => herdr(['agent', 'get', w.agent])).result.agent;
  // すでにターンが終わっていた（速い・承認待ち）なら lastSeen を空けておく＝見張りが出来事として拾う。
  const lastSeen = a.agent_status === 'working' ? { status: a.agent_status, seq: a.state_change_seq ?? null } : null;
  // 会話のセッション ID は、エージェント名が herdr から外れたときに付け直す先を探すのに使う（relinkTarget）。
  setWorker(ctx, w.id, { state: 'running', lastSeen, startedAt: now(), agentSession: a.agent_session?.value ?? w.agentSession ?? null });
}

// 最初の指示が入力欄に残って動かないとき、残っているのを確かめてから Enter を送り直す（tries 回まで）。
// 入力欄が空なら送らない（Enter だけでは何も起きないが、届いたかどうか分からないものを人に見せる）。
// 返すのは { ok, enters, why }。ok = working か blocked になった（blocked は承認の画面＝見張りが拾う）。
function resubmitFirst(w, { tries = 3, waitMs = 8000 } = {}) {
  let enters = 0;
  for (let i = 0; i < tries; i++) {
    let status = null;
    try { status = withAgentName(w, () => herdr(['agent', 'get', w.agent])).result.agent.agent_status; } catch { /* 下で画面を見る */ }
    if (status === 'working' || status === 'blocked') return { ok: true, enters, why: null };
    let screen = '';
    try { screen = herdr(['pane', 'read', w.pane, '--source', 'visible', '--lines', '60'], { json: false }); } catch { /* 空の画面＝送らない */ }
    if (!promptLeftInInput(screen, firstPrompt(w))) return { ok: false, enters, why: 'not-in-input' };
    try {
      herdr(['pane', 'send-keys', w.pane, 'Enter'], { json: false });
      enters++;
    } catch {
      return { ok: false, enters, why: 'send-keys-failed' };
    }
    try {
      withAgentName(w, () => herdr(['agent', 'wait', w.agent, '--until', 'working', '--until', 'blocked', '--timeout', String(waitMs)]));
      return { ok: true, enters, why: null };
    } catch {
      // まだ動かない＝もう一度画面を見る
    }
  }
  return { ok: false, enters, why: 'still-idle' };
}

// 最初の指示が届いたか分からないまま止める。そのときのエージェントの状態を lastSeen に残す＝
// 見張り（isWatched）が、あとで状態が変わったら出来事として拾い、動き出していれば running に戻す。
function failFirst(ctx, w, msg) {
  let lastSeen = null;
  try {
    const a = withAgentName(w, () => herdr(['agent', 'get', w.agent])).result.agent;
    lastSeen = { status: a.agent_status, seq: a.state_change_seq ?? null };
  } catch {
    // 状態が読めなければ見張らない（従来どおり人が見る）
  }
  setWorker(ctx, w.id, { state: 'start-failed', lastSeen, lastSeenAt: lastSeen ? now() : undefined });
  die(msg);
}

// cos send の注意。長く続いた作業セッション（コミットが STAGE_WARN_COMMITS 以上）に次の段の依頼を送ったとき、
// 新しく立てるほうが文脈が軽い、と知らせる文を返す（無ければ null）。段の依頼かは、本文の最初の行の「段2」「段A」で見る。
const STAGE_WARN_COMMITS = 15;
export function stageWarning(id, commits, body) {
  const head = String(body ?? '').split(/\r?\n/).find((l) => l.trim()) ?? '';
  if (!(commits >= STAGE_WARN_COMMITS) || !/段\s*[0-9０-９A-ZＡ-Ｚ]/.test(head)) return null;
  return `注意: ${id} はコミットが ${commits} 件あります。次の段は、取り込んで cos close したあと cos spawn で新しく立てると文脈が軽くなります。`;
}

function cmdSend(argv) {
  const { pos, opt } = parseArgs(argv, ['first', 'seen']);
  const id = checkId(pos[0]);
  requireHerdr();
  const ctx = repoCtx();
  const w = getWorker(ctx, id);
  // 作業中の作業セッションへ向きを変える指示を、画面を見ずに送らない（報告書は古いことがある＝実際に進んでいた操作を止めた事故）。
  // working のときは画面の最後を出して止まる。見てから送るなら --seen。
  if (!opt.first && !opt.seen) {
    const agents = herdr(['agent', 'list']).result.agents;
    relinkAgent(w, agents);
    const a = findAgent(w, agents);
    if (a && !SETTLED.has(a.agent_status)) {
      let tail = '';
      try {
        tail = herdr(['agent', 'read', a.pane_id, '--source', 'recent-unwrapped', '--lines', '20'], { json: false });
      } catch (e) {
        tail = `（画面を読めませんでした: ${e.message}）`;
      }
      process.stdout.write(tail);
      die(`${w.agent} はいま作業中（${a.agent_status}）です。上の画面で、何をしている最中か・報告書より先に進んでいないかを確かめてください。それでも送るなら cos send ${id} --seen …（ユーザーの「かも」程度の訂正なら、送る前に画面の事実を伝えて確かめ直す）`);
    }
  }
  if (opt.first) {
    sendFirst(ctx, w);
    console.log(`${id}（${w.agent}）に依頼書を渡しました`);
    return;
  }
  let text;
  if (opt.file) {
    // 長い指示はファイルにして作業セッションの受け箱に置き、短い一文で読ませる（入力欄に長文を流さない・控えが残る）。
    const dir = dirname(w.report);
    const n = readdirSync(dir).filter((f) => /^msg-\d+\.md$/.test(f)).length + 1;
    const dst = join(dir, `msg-${String(n).padStart(2, '0')}.md`);
    copyFileSync(opt.file, dst);
    text = `CoS からの追加の指示です。${dst} を読んで続けてください（報告書は ${w.report}）。`;
  } else {
    text = pos.slice(1).join(' ').trim();
    if (!text) throw new UsageError('送る文（または --file / --first）が要ります');
  }
  try {
    withAgentName(w, () => herdr(['agent', 'prompt', w.agent, text]));
  } catch (e) {
    if (e.code === 'agent_blocked') die(`${w.agent} は承認や質問の画面で止まっています。cos read ${id} で内容を見て、ユーザーに伝えてください（CoS は答えない）`);
    throw e;
  }
  // text は、会話ログの発言から CoS の送った文を外すのに使う（directUtterances）
  logEvent(ctx, { id, kind: 'sent', ...(opt.file ? { file: text } : { text }) });
  // 「質問」のまま放置された作業セッションの検出（detectStalled）が、答えを送ったかを見る
  setWorker(ctx, id, { lastSendAt: now() });
  noteChiefSession(ctx, chiefSessionFromEnv(), 'send');
  console.log(`${id}（${w.agent}）に送りました`);
  const warn = sendWarning(id, requestStats(w, readEvents(ctx)).sends, ctx.cfg.sendWarnAt);
  if (warn) console.error(warn);
  if (w.where === 'worktree' && w.base) {
    const gdir = gitDirOf(ctx, w);
    const range = `${w.base}..${w.branch}`;
    const commits = gitOk(['rev-parse', '--verify', '--quiet', w.branch], gdir) ? Number(git(['rev-list', '--count', range], gdir)) : 0;
    const stage = stageWarning(id, commits, opt.file ? readFileSync(opt.file, 'utf8') : text);
    if (stage) console.error(stage);
  }
}

async function cmdWatch(argv) {
  const { opt } = parseArgs(argv, ['stream']);
  const intervalMs = Number(opt.interval ?? 5) * 1000;
  // --stream: 終わらずに出し続ける（cos-watch の mod が子プロセスとして読む）。1回の起こし（出来事のまとまり）を
  // 1行の JSON { stream, at, events, text } で出す。text は今の watch の出力と同じ「出来事の JSON ＋案内文」
  // （張り直しの案内の代わりに「張り直さない」）。時間切れは無い。起動して lock を取ったら { stream: 'ready' } を出す。
  const stream = Boolean(opt.stream);
  let buf = [];
  const say = (s = '') => (stream ? buf.push(s) : console.log(s));
  const again = stream ? '見張りは cos-watch の mod が続けています（cos watch を張り直さない）。' : '対応したら cos watch を張り直してください。';
  // 1行を書き、パイプが受け取ってから返る。読み手がいない（EPIPE など）なら false＝渡し済みの印を付けずに終わる。
  if (stream) process.stdout.on('error', () => {});
  const emit = (kind, events = [], extra = {}) => {
    const line = `${JSON.stringify({ stream: kind, at: now(), pid: process.pid, ...extra, events, text: buf.join('\n') })}\n`;
    buf = [];
    return new Promise((res) => process.stdout.write(line, (err) => res(!err)));
  };
  requireHerdr();
  const ctx = repoCtx();
  // 見張りは CoS ごとに1本だけ。2本目は出来事を1つも渡さずに終わる（受け箱の答えを「渡し済み」にしたまま消える見張りを作らない）。
  const lockFile = join(ctx.dir, 'watch.lock');
  const lock = withLock(ctx, () => acquireWatchLock(lockFile));
  if (!lock.ok) die(`この CoS の見張りはもう動いています（pid ${lock.pid}・${lockFile}）。2本目は張りません。自分が張った見張りが無いなら、その pid を確かめてください`);
  process.on('exit', () => releaseWatchLock(lockFile));
  // シグナルでも exit の後始末（lock・見張りの印）を走らせる
  for (const [sig, n] of [['SIGINT', 2], ['SIGTERM', 15], ['SIGHUP', 1]]) process.on(sig, () => process.exit(128 + n));
  // 時間切れ: --timeout が無ければ、動いている作業セッションが0本なら長く待つ（何も起きない起床を減らす）
  // direct（ユーザーが直接やり取り中）の作業セッションは数えない＝それだけなら夜のあいだも長く待つ
  // periodic があれば、自動の時間切れを次の periodic の時刻より前に来ないように延ばす（periodicTimeoutSec）。
  const autoTimeout = opt.timeout == null || opt.timeout === true;
  const baseTimeoutSec = watchTimeoutSec(opt.timeout, Object.values(readLedger(ctx).workers).filter(countsForTimeout).length);
  const periodicItems = (() => { if (!ctx.cfg.periodic.length) return {}; try { return readPeriodic(ctx).items; } catch { return {}; } })();
  const timeoutMs = (autoTimeout ? periodicTimeoutSec(baseTimeoutSec, ctx.cfg.periodic, Date.now(), periodicItems) : baseTimeoutSec) * 1000;
  const interval = ctx.cfg.retroIntervalDays;
  noteChiefSession(ctx, chiefSessionFromEnv(), 'watch');
  if (stream && !(await emit('ready'))) process.exit(1);
  // 期限の記録が無ければここで作る（期間の始まり＝台帳の最初の依頼）。
  if (!existsSync(ctx.retroFile)) updateRetro(ctx, () => {});
  const t0 = Date.now();
  // 見張りの入れ替え: 起動時のコードの更新時刻。変わって落ち着いたら、出来事を拾う前に終わる（reloadStep）。
  // COS_WATCH_RELOAD=0 で見ない。COS_WATCH_RELOAD_SETTLE_MS は試験用（既定 3000）。
  const reloadOn = process.env.COS_WATCH_RELOAD !== '0';
  const codeFiles = reloadOn ? watchCodeFiles() : [];
  const codeBase = codeStamp(codeFiles);
  const reloadSt = { sig: null, since: null, failedSig: null };
  const settleMs = Number(process.env.COS_WATCH_RELOAD_SETTLE_MS ?? 3000);
  let relinkTried = new Set();
  // 出し続ける型で、1回起こしたあと: 1本ずつの watch を張り直したのと同じ状態に戻す（付け直しを試し直す・警告をまた出す）
  const rearm = () => {
    relinkTried = new Set();
    inbox.stamp = null; // 渡した印を付けた受け箱を読み直す
    inbox.warned = false;
    inbox.periodicWarned = false;
  };
  let awake = null;
  // autoCloseTried: 確認依頼を出し済みの作業セッションの自動の片付けを最後に試した時刻（id → ms）。毎周 fetch しないため
  const inbox = { dir: inboxDir(), stamp: null, answered: [], messages: [], staleCheckedAt: 0, pendingCheckedAt: 0, unclosedCheckedAt: 0, autoClosed: [], autoCloseTried: new Map() };
  // 受け箱の画面に「見張りが動いている」と出すための印（~/.cos/chiefs/）。30 秒ごとに打ち直し、終わるときに外す。
  const startedAt = now();
  let beatAt = 0;
  const beat = () => {
    if (Date.now() - beatAt < 30_000) return;
    beatAt = Date.now();
    registerChief(ctx, 'watch', { watch: { pid: process.pid, startedAt, beatAt: now() } });
  };
  process.on('exit', () => {
    registerChief(ctx, 'watch', (r) => (r.watch?.pid === process.pid ? { ...r, watch: null, watchEndedAt: now() } : r));
  });
  for (;;) {
    beat();
    if (reloadOn) {
      const r = reloadStep({ base: codeBase, cur: codeStamp(codeFiles), startMs: performance.timeOrigin, nowMs: Date.now(), settleMs, st: reloadSt });
      if (r.action === 'ready') {
        const err = checkNewCode(r.changed);
        const names = r.changed.map((f) => basename(f));
        if (err) {
          // 読めないコードには入れ替えない（古いコードのまま見張りを続ける）。同じ組では二度知らせない
          reloadSt.failedSig = r.sig;
          logEvent(ctx, { kind: 'watch-reload-failed', files: names, error: err });
          console.error(`cos watch: 見張りのコードが新しくなったが読み込めないので、入れ替えずに古いコードで続けます: ${err}`);
          if (stream && !(await emit('reload-failed', [], { files: names, error: err }))) process.exit(1);
        } else {
          logEvent(ctx, { kind: 'watch-reload', files: names, stream });
          if (stream) {
            // mod は「落ちた」と数えずに、新しいコードの見張りを起こし直す
            await emit('reload', [], { files: names });
            process.exit(0);
          }
          console.log(JSON.stringify({ event: 'reload', files: names }));
          console.log(`\n見張りのコード（${names.join('・')}）が新しくなったので、見張りを終えました（出来事はまだ渡していません。次の見張りが出します）。`);
          console.log('cos watch を張り直してください（新しいコードで動きます）。');
          return;
        }
      }
    }
    const led = readLedger(ctx);
    const ws = Object.values(led.workers).filter(isWatched);
    // 作業セッションが0本なら herdr に問い合わせない（0本でも見張りは終わらない＝振り返りの期限を待つ）。
    const agents = ws.length > 0 ? herdr(['agent', 'list']).result.agents : [];
    // エージェント名が herdr から外れた作業セッションは付け直す（付け直せなかったものはこの見張りでは試し直さない）
    for (const w of ws) {
      if (relinkTried.has(w.id) || !relinkTarget(w, agents)) continue;
      relinkTried.add(w.id);
      relinkAgent(w, agents);
    }
    // Mac のスリープで作業セッションが止まらないように（動いている作業セッションがいるあいだだけ）
    awake = keepAwake(awake, ctx.cfg.keepAwake, ws.filter((w) => findAgent(w, agents)).length);
    const { events, seen } = ws.length > 0 ? detectEvents(ws, agents) : { events: [], seen: {} };
    if (Object.keys(seen).length > 0) {
      updateLedger(ctx, (l) => {
        for (const [id, st] of Object.entries(seen)) {
          const x = l.workers[id];
          if (!x) continue;
          Object.assign(x, { lastSeen: st, lastSeenAt: now() });
          // start-failed のまま状態が変わった＝最初の指示のあと動き出した。running に戻す（いなくなったものは戻さない）。
          if (x.state === 'start-failed' && st.status !== 'gone') {
            Object.assign(x, { state: 'running', startedAt: x.startedAt ?? now(), recoveredAt: now() });
            logEvent(ctx, { id, kind: 'start-recovered', status: st.status });
          }
        }
      });
    }
    // 終わったまま「進行中」で動かない・「質問」が放置された作業セッション（同じ周で出来事が出ている作業セッションは除く）
    for (const ev of detectStalled(ws, Date.now(), ctx.cfg.stallMin * 60_000, (w) => readReport(w).state)) {
      if (!seen[ev.id]) events.push(ev);
    }
    // ユーザーが直接やり取りしている作業セッション（cos direct）の出来事を絞る（keepDirectEvent）。
    // stalled は画面に API のエラーがあるときだけ残す。渡さない stalled にも印を付ける（同じ止まりで画面を読み直さない）。
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i];
      const w = led.workers[ev.id];
      if (!w?.direct) continue;
      if (ev.status === 'stalled') {
        const a = findAgent(w, agents);
        try {
          if (a) ev.apiError = screenShowsApiError(herdr(['agent', 'read', a.pane_id, '--source', 'recent-unwrapped', '--lines', '15'], { json: false })) || undefined;
        } catch {
          // 画面が読めなければ API のエラーは無いとみなす
        }
      }
      if (keepDirectEvent(ev)) continue;
      events.splice(i, 1);
      if (ev.status === 'stalled') {
        updateLedger(ctx, (l) => {
          if (l.workers[ev.id]) l.workers[ev.id].stallNotified = String(ev.seq);
        });
      }
      logEvent(ctx, { kind: 'direct-quiet', id: ev.id, status: ev.status, seq: ev.seq });
    }
    // 取り込み済みで、報告書も変わらない「完了」の繰り返しでは起こさない（repeatedDone）
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i];
      const w = led.workers[ev.id];
      if (!w?.doneNotified || w.where !== 'worktree') continue;
      const { state: report, mtime } = readReport(w);
      const q = { status: ev.status, report, mtime, prev: w.doneNotified, lastSendAt: w.lastSendAt };
      if (!repeatedDone({ ...q, merged: true })) continue;
      if (!gitOk(['merge-base', '--is-ancestor', w.branch, 'HEAD'], gitDirOf(ctx, w))) continue;
      events.splice(i, 1);
      logEvent(ctx, { kind: 'repeat-quiet', id: ev.id, status: ev.status, seq: ev.seq });
    }
    // 見張り中のデプロイ（登録が無ければ gh を呼ばない・問い合わせは deployPollSec ごと）
    const deployEvents = pollDeploys(ctx, { pollMs: Math.max(ctx.cfg.deployPollSec * 1000, intervalMs), missingMs: ctx.cfg.deployMissingSec * 1000 });
    // 受け箱: 取り込み待ちが長い作業セッションに確認依頼を出し（10 分に1回見る）、この CoS の項目に付いた答えを拾う。
    // 受け箱が変わっていなければ読み直さない（更新時刻で見る）。読めなくても見張りは止めない。
    try {
      if (Date.now() - inbox.staleCheckedAt > 600_000) {
        inbox.staleCheckedAt = Date.now();
        const r = autoStaleReviews(ctx, led, { tried: inbox.autoCloseTried });
        for (const it of r.reviews) logEvent(ctx, { kind: 'inbox-stale-review', worker: it.worker, item: it.id });
        inbox.autoClosed.push(...r.closed);
      }
      const stamp = inboxStamp(inbox.dir);
      if (stamp !== inbox.stamp) {
        const { items } = listItems(inbox.dir);
        inbox.answered = answeredFor(items, ctx.root);
        inbox.messages = messagesFor(items, ctx.root);
        inbox.items = items; // 続きの指示の出来事に、元の指示と相手の項目の題を添えるため
        inbox.stamp = stamp;
      }
    } catch (e) {
      if (!inbox.warned) console.error(`cos watch: 受け箱（${inbox.dir}）を読めません: ${e.message}`);
      inbox.warned = true;
    }
    // 完了したのに CoS が受け箱に何も出していない作業セッション（reportPendingMin 分。1分に1回見る・完了1回につき一度だけ）
    let pendingEvents = [];
    let staleEvents = []; // 取り込み待ち（staleDoneHours。片付くまで 24 時間ごと）
    try {
      if (Date.now() - inbox.pendingCheckedAt > 60_000) {
        inbox.pendingCheckedAt = Date.now();
        const evs = readEventsSoft(ctx);
        const look = {
          nowMs: Date.now(), items: listItems(inbox.dir).items, chiefDir: chiefOf(ctx).dir,
          reportOf: readReport,
          doneMsOf: (w, rep) => doneSinceMs({ id: w.id, createdAt: w.createdAt, events: evs, reportMtimeMs: rep.mtime ? Date.parse(rep.mtime) : null }),
        };
        pendingEvents = detectReportPending(ws, { ...look, min: Number(ctx.cfg.reportPendingMin) });
        // 台帳の片付いていない件を全部見る（エージェントがいなくなって見張りの対象から外れた件も、台帳に残っていれば取り込み待ち）。
        // この周で片付けた件（auto-closed）と、報告待ちを出す件は除く
        const skip = new Set([...pendingEvents, ...inbox.autoClosed].map((e) => e.id));
        staleEvents = detectStaleDone(Object.values(led.workers).filter((w) => w.state !== 'closed' && !skip.has(w.id)), { ...look, hours: Number(ctx.cfg.staleDoneHours) });
      }
    } catch (e) {
      if (!inbox.pendingWarned) console.error(`cos watch: CoS の報告待ちを確かめられません: ${e.message}`);
      inbox.pendingWarned = true;
    }
    // 締め忘れ（unclosedHours。1分に1回見る・1スレッドにつき1回）。印は渡したあとで付ける
    let unclosedEvents = [];
    try {
      if (Number(ctx.cfg.unclosedHours) > 0 && Date.now() - inbox.unclosedCheckedAt > 60_000) {
        inbox.unclosedCheckedAt = Date.now();
        unclosedEvents = unclosedThreads(listItems(inbox.dir).items, chiefOf(ctx).dir, {
          hours: Number(ctx.cfg.unclosedHours), workers: withDoneAt(Object.values(led.workers), readEventsSoft(ctx)), notified: readUnclosedState(ctx).notified,
        });
      }
    } catch (e) {
      if (!inbox.unclosedWarned) console.error(`cos watch: 締め忘れを確かめられません: ${e.message}`);
      inbox.unclosedWarned = true;
    }
    // 成功の条件を確かめる日が来て、結果の無い依頼（片付けた依頼も。1日1回）。印は渡したあとで付ける
    const checkEvents = dueChecks(Object.values(led.workers), Date.now());
    // answered（この CoS の項目への答え）と message（この CoS 宛ての指示）。どちらも他の CoS の分では起きない。
    const answeredEvents = [...inbox.answered.map(answeredEvent), ...inbox.messages.map((m) => messageEvent(m, inbox.items))];
    // 見張りが聞かずに片付けた件（autoStaleReviews）。鳴らさず、CoS が会話で一言伝える。
    const autoClosedEvents = inbox.autoClosed;
    // 裏の見回り（periodic の run）が CoS を呼んだ分。出したあとでファイルを消す
    let runEvents = [];
    if (ctx.cfg.periodic.some((p) => p.run)) {
      try {
        runEvents = readPeriodicWakes(ctx);
      } catch (e) {
        if (!inbox.runWarned) console.error(`cos watch: 裏の見回りの知らせ（${ctx.periodicRunsDir}/wake）が読めません: ${e.message}`);
        inbox.runWarned = true;
      }
    }
    const others = events.length + deployEvents.length + pendingEvents.length + staleEvents.length + answeredEvents.length + autoClosedEvents.length + unclosedEvents.length + checkEvents.length + runEvents.length;
    // 定期の見回り（ほかの出来事が無い周だけ。拾ったら出した時刻を記録する＝出さずに終わる周では記録しない）
    // run のあるものは CoS を起こさず、ここで裏の見回りを起こす（結果は periodic-runs/・CoS を呼ぶときは wake/ 経由）
    let periodicEvents = [];
    if (others === 0) {
      try {
        periodicEvents = claimPeriodic(ctx);
      } catch (e) {
        if (!inbox.periodicWarned) console.error(`cos watch: 定期の見回りの記録（${ctx.periodicFile}）を扱えません: ${e.message}`);
        inbox.periodicWarned = true;
      }
      for (const ev of periodicEvents.filter((x) => x.run)) {
        const err = spawnPeriodicRun(ctx, ev.name);
        logEvent(ctx, { kind: 'periodic-run-spawn', name: ev.name, last: ev.last, dueSince: ev.dueSince, error: err ?? undefined });
        if (err) console.error(`cos watch: 裏の見回り「${ev.name}」を起こせません: ${err}`);
      }
      periodicEvents = periodicEvents.filter((x) => !x.run);
    }
    let retroNotify = false;
    if (others === 0 && periodicEvents.length === 0 && retroDue(peekRetro(ctx), interval, Date.now()).notify) {
      // 同じ日に二度出さない。見張りが2本走っていても1本だけが出すよう、ロックの中で確かめ直して印を付ける。
      retroNotify = updateRetro(ctx, (r) => {
        if (!retroDue(r, interval, Date.now()).notify) return false;
        r.notifiedAt = now();
        return true;
      });
    }
    const step = watchStep({ events: [...events, ...deployEvents, ...pendingEvents, ...staleEvents, ...answeredEvents, ...autoClosedEvents, ...unclosedEvents, ...checkEvents, ...runEvents], periodic: periodicEvents, retroNotify, timedOut: !stream && Date.now() - t0 > timeoutMs });
    if (step === 'periodic') {
      // 音は鳴らさない（alertOn の対象外。決まった時刻の仕事で、ユーザーの手は要らない）
      for (const ev of periodicEvents) {
        logEvent(ctx, { kind: 'periodic', name: ev.name, last: ev.last, dueSince: ev.dueSince });
        say(JSON.stringify(ev));
      }
      say('');
      for (const ev of periodicEvents) say(periodicEventLine(ctx, ev));
      say(`\n${again}`);
      if (!stream) return;
      if (!(await emit('periodic', periodicEvents))) process.exit(1);
      rearm();
      continue;
    }
    if (step === 'retro-due') {
      const r = peekRetro(ctx);
      const { dueAt } = retroDue(r, interval, Date.now());
      const ev = { event: 'retro-due', since: r.since, dueAt: new Date(dueAt).toISOString(), intervalDays: interval };
      logEvent(ctx, { kind: 'retro-due', since: r.since });
      say(JSON.stringify(ev));
      say(`\n週1回の振り返りの期限です（${fmtWhen(Date.parse(r.since))} から ${interval} 日・期限 ${fmtWhen(dueAt)}）。`);
      say('chief-of-staff スキルの「週1回の振り返り」に沿って cos retro collect から始めてください（ユーザーとの話の途中なら区切りで）。今日はもう知らせません。');
      say(`\n${again}`);
      if (!stream) return;
      if (!(await emit('retro-due', [ev]))) process.exit(1);
      rearm();
      continue;
    }
    if (step === 'events') {
      for (const ev of events) {
        const w = led.workers[ev.id];
        const rep = readReport(w);
        ev.report = rep.state;
        if ((ev.status === 'idle' || ev.status === 'done') && rep.state === '完了' && rep.mtime) {
          updateLedger(ctx, (l) => {
            if (l.workers[ev.id]) l.workers[ev.id].doneNotified = { mtime: rep.mtime, at: now() };
          });
        }
        ev.startBlocked = w.state === 'start-blocked' || undefined;
        ev.startFailed = (w.state === 'start-failed' && ev.status !== 'gone') || undefined; // 最初の指示が止まったあと動き出した
        if ((ev.status === 'idle' || ev.status === 'done' || ev.status === 'stalled') && ev.apiError === undefined) {
          const a = findAgent(w, agents);
          try {
            if (a) ev.apiError = screenShowsApiError(herdr(['agent', 'read', a.pane_id, '--source', 'recent-unwrapped', '--lines', '15'], { json: false })) || undefined;
          } catch {
            // 画面が読めなくても出来事は出す
          }
        }
        if (ev.status === 'stalled') {
          updateLedger(ctx, (l) => {
            if (l.workers[ev.id]) l.workers[ev.id].stallNotified = String(ev.seq);
          });
        }
        logEvent(ctx, { kind: 'event', ...ev });
        say(JSON.stringify(ev));
      }
      for (const ev of deployEvents) {
        logEvent(ctx, { kind: ev.event, id: ev.id, repo: ev.repo, sha: ev.sha });
        say(JSON.stringify(ev));
      }
      // 出した印（完了の時刻）を台帳に付ける＝同じ完了では二度出さない
      if (pendingEvents.length) {
        updateLedger(ctx, (l) => {
          for (const ev of pendingEvents) if (l.workers[ev.id]) l.workers[ev.id].reportPendingNotified = ev.doneAt;
        });
      }
      for (const ev of pendingEvents) {
        logEvent(ctx, { kind: 'report-pending', id: ev.id, doneAt: ev.doneAt, min: ev.min });
        say(JSON.stringify(ev));
      }
      if (staleEvents.length) {
        updateLedger(ctx, (l) => {
          for (const ev of staleEvents) if (l.workers[ev.id]) l.workers[ev.id].staleDoneNotifiedAt = now();
        });
      }
      for (const ev of staleEvents) {
        logEvent(ctx, { kind: 'stale-done', id: ev.id, doneAt: ev.doneAt, hours: ev.hours });
        say(JSON.stringify(ev));
      }
      for (const ev of answeredEvents) {
        logEvent(ctx, ev.event === 'message' ? { kind: 'message', item: ev.id } : { kind: 'answered', item: ev.id, itemKind: ev.kind, worker: ev.worker, choice: ev.choice });
        say(JSON.stringify(ev));
      }
      for (const ev of autoClosedEvents) say(JSON.stringify(ev)); // 記録は closeWorker が closed（auto 付き）で残し済み
      inbox.autoClosed = [];
      for (const ev of unclosedEvents) {
        logEvent(ctx, { kind: 'unclosed', item: ev.id, why: ev.why, since: ev.since });
        say(JSON.stringify(ev));
      }
      for (const ev of runEvents) {
        const { wakeFile, ...rest } = ev;
        logEvent(ctx, { kind: 'periodic-run-wake', name: ev.name, status: ev.status, wake: ev.wake });
        say(JSON.stringify(rest));
      }
      // 出した印＝ファイルを消す（出し続ける型では1行を書けたあと）
      const dropWakes = () => {
        for (const ev of runEvents) rmSync(ev.wakeFile, { force: true });
      };
      if (!stream) dropWakes();
      // 出した印（since）を付ける＝同じ状態のスレッドでは二度出さない。古い印は捨てる（大きくしない）
      const markUnclosed = () => {
        if (!unclosedEvents.length) return;
        try {
          updateUnclosedState(ctx, (st) => {
            for (const ev of unclosedEvents) st.notified[ev.id] = ev.since;
            for (const [id, at] of Object.entries(st.notified)) if (Date.now() - Date.parse(at) > 30 * DAY_MS) delete st.notified[id];
          });
        } catch (e) {
          console.error(`cos watch: 締め忘れの印を付けられません（次の周でもう一度出ます）: ${e.message}`);
        }
      };
      for (const ev of checkEvents) {
        logEvent(ctx, { kind: 'check-due', id: ev.id, checkOn: ev.checkOn });
        say(JSON.stringify(ev));
      }
      const markChecks = () => {
        if (!checkEvents.length) return;
        updateLedger(ctx, (l) => {
          for (const ev of checkEvents) if (l.workers[ev.id]) l.workers[ev.id].checkNotifiedAt = now();
        });
      };
      if (!stream) {
        markUnclosed();
        markChecks();
      }
      // 渡した印を付ける（同じ答えで二度起こさない）。付けられなくても出来事は出す。
      // 出し続ける型では、1行を書けたあとで付ける（読み手がいなければ付けない＝次の見張りでもう一度出る）。
      const deliver = () => {
        try {
          markDelivered(inbox.dir, answeredEvents.map((ev) => ev.id));
          return true;
        } catch (e) {
          console.error(`cos watch: 受け箱に「渡した」の印を付けられません（次の見張りでもう一度出ます）: ${e.message}`);
          return false;
        }
      };
      if (!stream) deliver();
      say('');
      for (const ev of events) {
        const what = {
          idle: 'ターンが終わった',
          done: 'ターンが終わった',
          blocked: '承認や質問の画面で止まっている',
          gone: 'エージェントがいなくなった',
          stalled: ev.report === '質問'
            ? `報告書が「質問」のまま ${ctx.cfg.stallMin} 分以上、誰も答えていない（ユーザーに伝えたか確かめ、答えが出ていれば cos send で渡す）`
            : `ターンが終わったまま ${ctx.cfg.stallMin} 分以上動いていない（止まった疑い。cos read で画面を見る）`,
        }[ev.status];
        say(`${ev.id}（${ev.agent}）: ${what}・報告書の状態「${ev.report ?? '読めない'}」${ev.startBlocked ? '・まだ依頼書を渡していない（片付いたら cos send --first）' : ''}${ev.startFailed ? '・最初の指示が止まっていたが、そのあと動き出した（running に戻しました）' : ''}${ev.apiError ? `・画面に API のエラー（応答の途中で切れて止まった。cos send ${ev.id} --seen で続きを促す）` : ''}`);
      }
      for (const ev of deployEvents) say(deployLine(ev));
      for (const ev of pendingEvents) say(reportPendingLine(ev));
      for (const ev of staleEvents) say(staleDoneLine(ev));
      for (const ev of answeredEvents) say(ev.event === 'message' ? (stream ? messageStreamLines(ev, ctx.cfg.periodic) : messageLine(ev, ctx.cfg.periodic)) : answeredLine(ev));
      for (const ev of autoClosedEvents) say(autoClosedLine(ev));
      for (const ev of unclosedEvents) say(unclosedLine(ev));
      for (const ev of checkEvents) say(checkDueLine(ev));
      for (const ev of runEvents) say(periodicRunEventLine(ev));
      // 急ぐ種類は音と通知で知らせる（ユーザーが CoS の画面を見ていなくても気づけるように）
      const rang = [];
      // cos close で片付けた直後の作業セッションは gone として拾われるが、CoS が自分で終わらせたので鳴らさない
      const closedNow = new Set(Object.values(readLedger(ctx).workers).filter((w) => !isWatched(w)).map((w) => w.id));
      for (const ev of [...events, ...deployEvents]) {
        if (ev.status === 'gone' && closedNow.has(ev.id)) continue;
        const a = alertFor(ev, ctx.cfg.alertOn);
        if (!a) continue;
        const r = sendAlert(ctx, { title: a.title, body: a.body, level: a.level, source: 'watch', windowMs: ctx.cfg.alertWindowMin * 60_000, kind: a.kind, worker: ev.event ? null : ev.id, chiefDir: chiefOf(ctx).dir });
        rang.push(`${a.title}（${r.suppressed ? '同じ件を鳴らし済み' : r.fired ? a.level : '鳴らせなかった'}）`);
      }
      if (rang.length) say(`\n音と通知: ${rang.join('・')}。同じ件で cos alert を打ち直さなくてよい`);
      say(`\n${again}`);
      if (!stream) return;
      if (!(await emit('events', [...events, ...deployEvents, ...pendingEvents, ...staleEvents, ...answeredEvents, ...autoClosedEvents, ...unclosedEvents, ...checkEvents, ...runEvents.map(({ wakeFile, ...rest }) => rest)]))) process.exit(1);
      markUnclosed();
      markChecks();
      dropWakes();
      // 印を付けられなかった答えは次の周でもう一度出る。5 秒ごとに起こし続けないよう、少し待ってから回る
      if (!deliver()) await new Promise((r) => setTimeout(r, 60_000));
      rearm();
      continue;
    }
    if (step === 'timeout') {
      console.log(JSON.stringify({ event: 'timeout' }));
      console.log('何も起きないまま時間切れ。cos watch を張り直してください。');
      return;
    }
    // シグナルを受け取れるよう、待つあいだはイベントループを回す
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

// 締め忘れの見張り（unclosedThreads）に渡す作業セッション。報告書が「完了」でターンが終わった（idle・done）か
// いなくなった（gone）まま片付けていないものに doneAt（完了になった時刻＝doneSinceMs）を付ける。
// unclosedThreads はそれを「動いている」に数えず、片付け待ちも CoS の番として doneAt から数える。
function withDoneAt(workers, events) {
  return workers.map((w) => {
    if (!w || w.state === 'closed' || !w.replyTo || !['idle', 'done', 'gone'].includes(w.lastSeen?.status)) return w;
    const rep = readReport(w);
    if (rep.state !== '完了') return w;
    const ms = doneSinceMs({ id: w.id, createdAt: w.createdAt, events, reportMtimeMs: rep.mtime ? Date.parse(rep.mtime) : null });
    return ms == null ? w : { ...w, doneAt: new Date(ms).toISOString() };
  });
}

// caffeinate を起こす・止める。返すのは今の状態（{ child } か、起動に失敗したら { failed: true }＝この見張りでは試し直さない・null）。
// -w <watch の pid> なので、watch が終われば caffeinate も終わる（unref＝watch の終わりを caffeinate が待たせない）。
function keepAwake(cur, enabled, active) {
  if (cur?.failed) return cur;
  const act = keepAwakeAction({ platform: process.platform, enabled, active, running: Boolean(cur) });
  if (act === 'start') {
    try {
      const child = spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
      child.on('error', () => {}); // 見つからない等は投げない（見張りを止めない）
      if (!child.pid) return { failed: true };
      child.unref();
      return { child };
    } catch {
      return { failed: true };
    }
  }
  if (act === 'stop') {
    try {
      cur.child.kill();
    } catch {
      // 既に終わっていれば何もしない
    }
    return null;
  }
  return cur;
}

// 急ぎの知らせを鳴らす。失敗しても投げない（見張りや監視のスクリプトを止めない）。
// ctx が null（git の外）なら重複の抑えと記録は飛ばす。返すのは { fired, via, suppressed }。
function sendAlert(ctx, { title, body = '', level = 'urgent', source = 'cli', windowMs, kind = null, worker = null, chiefDir = null }) {
  let fire = true;
  if (ctx) {
    try {
      fire = withLock(ctx, () => {
        let last = {};
        try {
          if (existsSync(ctx.alertsFile)) last = JSON.parse(readFileSync(ctx.alertsFile, 'utf8')).last ?? {};
        } catch {
          // 壊れた記録は捨てて鳴らす（鳴らし損ねる方が悪い）
        }
        const r = alertThrottle(last, title, Date.now(), windowMs);
        writeAtomic(ctx.alertsFile, `${JSON.stringify({ version: 1, last: r.next }, null, 2)}\n`);
        return r.fire;
      });
    } catch (e) {
      console.error(`cos alert: 重複の記録を読めないまま鳴らします（${e.message}）`);
    }
  }
  let via = null;
  const errs = [];
  if (fire) {
    // 受け箱の画面が通知を出せるなら、画面にも渡す（macOS の予備は出さない）。渡せたら web も知らせた先に数える。
    let web = false;
    const idir = inboxDir();
    if (process.platform === 'darwin' && webNotifyActive(idir)) web = postWebAlert(idir, { title, body, level, kind, worker, chiefDir });
    const tnBin = process.platform === 'darwin' && !web ? binOnPath('terminal-notifier') : null;
    const tn = tnBin ? { bin: tnBin, url: serverInfo(idir)?.url ?? `http://127.0.0.1:${INBOX_DEFAULT_PORT}/` } : null;
    for (const [bin, args] of alertCommands(level, title, body, process.platform, { web, tn })) {
      try {
        execFileSync(bin, args, { stdio: ['ignore', 'ignore', 'pipe'], timeout: 10_000 });
        via = basename(bin);
        break;
      } catch (e) {
        const msg = e.code === 'ENOENT' ? '見つかりません' : String(e.stderr ?? '').trim().split('\n')[0] || `終了コード ${e.status ?? e.signal ?? '?'}`;
        errs.push(`${bin}: ${msg}`);
      }
    }
    if (web) via = via ? `${via}＋web` : 'web';
    if (!via) {
      console.error(`cos alert: 知らせを出せませんでした（${errs.join(' / ')}）`);
      // 鳴らせなかった件は重複の記録から外す（次に打ったときは鳴らす）
      if (ctx) {
        try {
          withLock(ctx, () => {
            const j = JSON.parse(readFileSync(ctx.alertsFile, 'utf8'));
            delete j.last?.[title];
            writeAtomic(ctx.alertsFile, `${JSON.stringify(j, null, 2)}\n`);
          });
        } catch {
          // 外せなくても止めない
        }
      }
    }
  }
  if (ctx) {
    try {
      logEvent(ctx, { kind: 'alert', title, body, level, source, via: via ?? undefined, suppressed: fire ? undefined : true, failed: fire && !via ? true : undefined });
    } catch {
      // 記録できなくても止めない
    }
  }
  return { fired: Boolean(via), via, suppressed: !fire };
}

// Claude Code のフック（PermissionRequest・Notification の permission_prompt・PostToolUse など）から呼ぶ。
// 承認待ちを受け箱に出し、済んだら消す（本体は approval.mjs）。いつも終了コード 0・標準出力には何も出さない。
function cmdApprovalHook() {
  let stdin = '';
  try {
    stdin = readFileSync(0, 'utf8');
  } catch {
    // 入力が無ければ何もしない
  }
  const idir = inboxDir();
  const tnBin = process.platform === 'darwin' ? binOnPath('terminal-notifier') ?? (existsSync('/opt/homebrew/bin/terminal-notifier') ? '/opt/homebrew/bin/terminal-notifier' : null) : null;
  // 承認待ちの通知は、受け箱の画面が開いていてもいつも terminal-notifier で出す（画面の Web Notifications では出さない）
  runApprovalHook({
    inbox: idir, stdin, tnBin,
    baseUrl: serverInfo(idir)?.url ?? `http://127.0.0.1:${INBOX_DEFAULT_PORT}/`,
  });
}

function cmdAlert(argv) {
  const { pos, opt } = parseArgs(argv, []);
  const [title, body = ''] = pos;
  if (!title) throw new UsageError('cos alert "<件>" "<一言>" [--level urgent|info] [--window 分]');
  const level = opt.level ?? 'urgent';
  if (level !== 'urgent' && level !== 'info') throw new UsageError(`--level は urgent か info です: ${level}`);
  let ctx = null;
  try {
    ctx = repoCtxSoft();
  } catch (e) {
    console.error(`cos alert: CoS の状態の置き場所が分からないので、重複の抑えと記録をしません（${String(e.message).split('\n').find((l) => l.startsWith('fatal:')) ?? String(e.message).split('\n')[0]}）`);
  }
  const min = Number(opt.window ?? ctx?.cfg.alertWindowMin ?? 10);
  const r = sendAlert(ctx, { title, body, level, source: 'cli', windowMs: (Number.isFinite(min) ? min : 10) * 60_000 });
  if (r.suppressed) console.log(`鳴らしませんでした（同じ件「${title}」を ${min} 分のうちに鳴らし済み）`);
  else if (r.fired) console.log(`知らせました（${r.via}・${level}）: ${title}`);
}

// repoCtx の die しない版（cos alert は git の外や cos.json が壊れていても鳴らす）。
function repoCtxSoft() {
  const cwd = process.env.COS_ROOT && existsSync(process.env.COS_ROOT) ? process.env.COS_ROOT : process.cwd();
  const { root, dir } = locate(cwd, process.env.COS_DIR);
  let user = {};
  try {
    const f = join(root, '.claude', 'cos.json');
    if (existsSync(f)) user = JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    // 設定が読めなくても既定値で鳴らす
  }
  return { cfg: { ...DEFAULT_CFG, ...user }, dir, eventsFile: join(dir, 'events.jsonl'), alertsFile: join(dir, 'alerts.json') };
}

function cmdDeployWatch(argv) {
  const { pos, opt } = parseArgs(argv, []);
  const ctx = repoCtx();
  if (opt.cancel) {
    const gone = updateDeploys(ctx, (x) => {
      const had = Boolean(x.deploys[opt.cancel]);
      delete x.deploys[opt.cancel];
      return had;
    });
    if (!gone) die(`${opt.cancel} は見張っていません（cos status で一覧）`);
    logEvent(ctx, { kind: 'deploy-cancel', id: opt.cancel });
    console.log(`見張りをやめました: ${opt.cancel}`);
    return;
  }
  if (pos.length !== 2) throw new UsageError('cos deploy-watch <repo> <sha> [--workflow W] [--label 名前] [--event E,...] | --cancel <ID>');
  const { repo, local } = resolveGhRepo(ctx, pos[0]);
  const sha = resolveSha(repo, local, pos[1]);
  const workflow = opt.workflow ?? null;
  const id = deployId(repo, sha, workflow);
  if (readDeploys(ctx).deploys[id]) {
    console.log(`すでに見張っています: ${id}`);
    return;
  }
  // 最初に1回問い合わせる＝リポジトリ・認証・workflow の名前の誤りをここで知らせる（見張りの中で黙って失敗させない）。
  let runs;
  try {
    runs = ghRuns({ repo, sha, workflow });
  } catch (e) {
    die(`gh run list が失敗しました（${repo} ${sha.slice(0, 7)}${workflow ? ` --workflow ${workflow}` : ''}）: ${e.message}`);
  }
  const at = now();
  const entry = {
    id, repo, sha, workflow, label: opt.label ?? null,
    events: opt.event ? opt.event.split(',').map((x) => x.trim()).filter(Boolean) : null,
    createdAt: at, checkedAt: at, lastOkAt: at, lastError: null, settleIds: null, summary: null,
  };
  const dec = deployDecision({ runs, entry, nowMs: Date.parse(at), missingMs: ctx.cfg.deployMissingSec * 1000 });
  if (dec.state === 'settling') entry.settleIds = dec.ids;
  entry.summary = deploySummary(dec);
  updateDeploys(ctx, (x) => {
    x.deploys[id] = entry;
  });
  logEvent(ctx, { kind: 'deploy-watch', id, repo, sha, workflow: workflow ?? undefined });
  noteChiefSession(ctx, chiefSessionFromEnv(), 'deploy-watch');
  console.log(`見張りに足しました: ${id}（${repo} ${sha.slice(0, 10)}${workflow ? `・workflow ${workflow}` : ''}）・いま ${entry.summary}`);
  console.log(`終わったら cos watch が deploy-done / deploy-failed を出します（${ctx.cfg.deployMissingSec} 秒 run が無ければ deploy-missing）。cos watch が裏で動いていなければ張ってください。`);
}

// 片付いていない依頼のうち、取り込み待ち（報告書が「完了」になってから staleDoneHours 以上）のもの。古い順。
function staleWorkers(ctx, workers, events = readEventsSoft(ctx)) {
  const nowMs = Date.now();
  return workers
    .filter((w) => w.state !== 'closed')
    .map((w) => {
      const rep = readReport(w);
      const doneMs = rep.state === '完了'
        ? doneSinceMs({ id: w.id, createdAt: w.createdAt, events, reportMtimeMs: rep.mtime ? Date.parse(rep.mtime) : null })
        : null;
      return { id: w.id, ms: staleDoneMs({ report: rep.state, doneMs, nowMs, hours: ctx.cfg.staleDoneHours }) };
    })
    .filter((x) => x.ms !== null)
    .sort((a, b) => b.ms - a.ms);
}

// 出来事を読む（壊れた行があっても status・spawn を止めない＝報告書の更新時刻で判定する）。
function readEventsSoft(ctx) {
  try {
    return readEvents(ctx);
  } catch {
    return [];
  }
}

// 台帳の依頼を cos status の行にする。ctx は台帳を持つ CoS のリポジトリ（top＝--repo の無い依頼の git 操作をするツリー）。
// events・staleHours があれば取り込み待ち（staleDone＝完了からの経過 ms）も出す（無ければ報告書の更新時刻で判定）。
function statusRows(ctx, led, agents, all, headOf, { events = [], staleHours = DEFAULT_CFG.staleDoneHours } = {}) {
  const nowMs = Date.now();
  return Object.values(led.workers)
    .filter((w) => all || w.state !== 'closed')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((w) => {
      const a = w.state === 'closed' ? null : findAgent(w, agents);
      const rep = w.state === 'closed' ? { state: null, mtime: null } : readReport(w);
      const row = {
        id: w.id, title: w.title, label: w.label ?? null, agent: w.agent, state: w.state, where: w.where,
        status: a ? a.agent_status : w.state === 'closed' ? '-' : 'gone',
        nameLost: Boolean(a && relinkTarget(w, agents)) || undefined,
        report: rep.state, reportUpdated: rep.mtime, workspace: w.workspace, pane: w.pane,
        branch: w.branch, cwd: w.cwd, repo: w.repo ?? null,
        direct: (w.state !== 'closed' && w.direct) || undefined,
        link: linkLabel(w) ?? (ctx.cfg?.issueLists?.length && w.state !== 'closed' ? '課題なし' : null),
      };
      if (w.state !== 'closed' && rep.state === '完了') {
        const doneMs = doneSinceMs({ id: w.id, createdAt: w.createdAt, events, reportMtimeMs: rep.mtime ? Date.parse(rep.mtime) : null });
        row.staleDone = staleDoneMs({ report: rep.state, doneMs, nowMs, hours: staleHours });
      }
      if (w.where === 'detached' && w.state !== 'closed' && existsSync(w.cwd)) {
        row.dirty = git(['status', '--porcelain'], w.cwd).split('\n').filter(Boolean).length;
      }
      if (w.where === 'worktree' && w.state !== 'closed' && existsSync(w.cwd)) {
        const gdir = gitDirOf(ctx, w);
        row.commits = Number(git(['rev-list', '--count', `${w.base}..${w.branch}`], gdir));
        row.merged = gitOk(['merge-base', '--is-ancestor', w.branch, headOf(gdir)], gdir);
        row.dirty = git(['status', '--porcelain'], w.cwd).split('\n').filter(Boolean).length;
      }
      return row;
    });
}

// ハブの cos.json の repos に並べた各リポジトリの CoS の台帳（ハブから --repo で立てた依頼はハブの台帳にあるので別物）。
// 読むだけ。対象の cos.json は読まない（壊れていてもハブの status を止めない）。COS_DIR はハブにだけ効く。
// 台帳の無いリポジトリは返さない。同じ台帳は1回だけ。パスがサブディレクトリなら、そこから上へ cos.json を探した CoS の台帳。
function otherLedgers(ctx, agents, all, headOf) {
  const real = (d) => (existsSync(d) ? realpathSync(d) : resolve(d));
  const seen = new Set([real(ctx.dir)]);
  const out = [];
  for (const [name, ent] of Object.entries(ctx.cfg.repos ?? {})) {
    const raw = typeof ent === 'string' ? ent : ent?.path;
    const abs = raw ? resolve(raw.replace(/^~(?=\/|$)/, homedir())) : null;
    const r = { name, path: abs, ledger: null, workers: [], error: null };
    try {
      if (!abs) throw new Error('パスがありません');
      if (!existsSync(abs)) throw new Error(`${abs} がありません`);
      const loc = locate(abs, null);
      const key = real(loc.dir);
      if (seen.has(key)) continue;
      seen.add(key);
      const main = git(['worktree', 'list', '--porcelain'], abs).split('\n').find((l) => l.startsWith('worktree ')).slice('worktree '.length);
      r.ledger = join(loc.dir, 'ledger.json');
      if (!existsSync(r.ledger)) continue;
      const evFile = join(loc.dir, 'events.jsonl');
      r.workers = statusRows({ top: main }, JSON.parse(readFileSync(r.ledger, 'utf8')), agents, all, headOf, {
        events: readEventsSoft({ eventsFile: evFile }), staleHours: ctx.cfg.staleDoneHours,
      });
    } catch (e) {
      r.error = String(e.stderr || e.message).trim().split('\n')[0];
    }
    out.push(r);
  }
  return out;
}

function printRows(rows) {
  if (rows.length === 0) console.log('  （なし）');
  for (const r of rows) {
    const rep = r.report ? `報告「${r.report}」${r.reportUpdated ? `（${ago(r.reportUpdated)}）` : ''}` : '報告なし';
    const st = r.state === 'running' ? r.status : `${r.state}${r.status !== '-' ? `／${r.status}` : ''}`;
    const stale = r.staleDone != null ? `  ${staleLabel(r.staleDone)}` : '';
    console.log(`  ${r.id}「${r.label ?? '-'}」${r.repo ? ` [${basename(r.repo)}]` : ''}${r.direct ? '  [直接]' : ''}${r.link ? `  [${r.link}]` : ''}  ${r.agent}${r.nameLost ? '（名前なし・cos send で直る）' : ''}  ${st}  ${rep}  ${r.title !== r.id ? r.title : ''}${stale}`);
    if (r.where === 'worktree' && r.commits !== undefined) {
      console.log(`      ${r.branch}  コミット ${r.commits}${r.commits ? (r.merged ? '（マージ済み）' : '（未マージ）') : ''}・未コミット ${r.dirty}  ワークスペース ${r.workspace}・ペイン ${r.pane}`);
    } else if (r.where === 'detached' && r.dirty !== undefined) {
      console.log(`      ${r.cwd}（ブランチなし）・未コミット ${r.dirty}  ワークスペース ${r.workspace}・ペイン ${r.pane}`);
    } else if (r.state !== 'closed') {
      const place = r.where === 'tab' ? '本体の作業ツリー（共有）・CoS のワークスペースのタブ' : r.where === 'shared' ? '本体の作業ツリー（共有）' : r.cwd;
      console.log(`      ${place}  ワークスペース ${r.workspace}・ペイン ${r.pane}`);
    }
  }
}

// 見張りの生死（cos status --json）。lock の pid が生きているか、出し続ける型（--stream＝mod の子プロセス）か。
function watchState(ctx) {
  const file = join(ctx.dir, 'watch.lock');
  let pid = null;
  try {
    pid = Number.parseInt(readFileSync(file, 'utf8'), 10) || null;
  } catch {
    return { pid: null, alive: false, stream: false };
  }
  const alive = pid !== null && pidAlive(pid);
  let stream = false;
  if (alive) {
    try {
      stream = /\swatch\b.*\s--stream\b/.test(execFileSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8' }));
    } catch {
      // ps が無くても生死は出す
    }
  }
  return { pid, alive, stream };
}

// この CoS の受け箱の未対応の数（cos status --json）。読めなければ { error }。
function inboxCounts(ctx) {
  try {
    const { items } = listItems(inboxDir());
    const own = items.filter((x) => sameDir(x.chief?.dir, ctx.root));
    return { ...openCounts(own), unacked: unackedFor(items, ctx.root).length, undelivered: answeredFor(items, ctx.root).length };
  } catch (e) {
    return { error: e.message };
  }
}

function cmdStatus(argv) {
  const { opt } = parseArgs(argv, ['all', 'json']);
  const ctx = repoCtx();
  const led = readLedger(ctx);
  let agents = [];
  let herdrErr = null;
  try {
    agents = herdr(['agent', 'list']).result.agents;
  } catch (e) {
    herdrErr = e.message;
  }
  const heads = new Map(); // git 操作をするツリー → その HEAD（--repo の依頼は対象の本体の HEAD でマージ済みを見る）
  const headOf = (dir) => {
    if (!heads.has(dir)) heads.set(dir, git(['rev-parse', 'HEAD'], dir));
    return heads.get(dir);
  };
  const rows = statusRows(ctx, led, agents, opt.all, headOf, { events: readEventsSoft(ctx), staleHours: ctx.cfg.staleDoneHours });
  const repos = otherLedgers(ctx, agents, opt.all, headOf);
  if (opt.json) {
    const r = peekRetro(ctx);
    const { dueAt, due } = retroDue(r, ctx.cfg.retroIntervalDays, Date.now());
    const retro = { since: r.since, dueAt: new Date(dueAt).toISOString(), due, notifiedAt: r.notifiedAt, draft: r.draft, stored: r.stored };
    const periodic = ctx.cfg.periodic.length ? (() => {
      const st = readPeriodic(ctx);
      return ctx.cfg.periodic.map((p) => {
        const cur = st.items[p.name] ?? {};
        const nextMs = periodicNextAt(p, { lastDone: cur.lastDone }, Date.now());
        return { name: p.name, everyMin: p.everyMin, hours: p.hoursText, days: p.daysText, lastDone: cur.lastDone ?? null, lastEmitted: cur.lastEmitted ?? null, next: nextMs === null ? null : new Date(nextMs).toISOString(), ...(p.run ? { run: true, lastRun: cur.lastRun ?? null, failStreak: cur.failStreak ?? 0 } : {}) };
      });
    })() : undefined;
    console.log(JSON.stringify({ workers: rows, herdrError: herdrErr, retro, periodic, repos, deploys: Object.values(readDeploys(ctx).deploys), watch: watchState(ctx), inbox: inboxCounts(ctx) }, null, 2));
    return;
  }
  if (herdrErr) console.log(`（herdr に問い合わせられません: ${herdrErr}）`);
  const live = rows.filter((r) => r.state !== 'closed').length;
  if (ctx.sub) console.log(`サブディレクトリ ${ctx.sub}/ の CoS（設定 ${ctx.cfgFile}）`);
  console.log(`作業セッション ${live} 本（上限 ${ctx.cfg.maxWorkers}）・台帳 ${ctx.ledgerFile}`);
  printRows(rows);
  for (const o of repos) {
    if (o.error) {
      console.log(`[${o.name}] の台帳を読めません: ${o.error}`);
      continue;
    }
    console.log(`[${o.name}] の CoS: 作業セッション ${o.workers.filter((r) => r.state !== 'closed').length} 本・台帳 ${o.ledger}`);
    printRows(o.workers);
  }
  const deploys = Object.values(readDeploys(ctx).deploys).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  if (deploys.length) {
    console.log(`見張り中のデプロイ ${deploys.length} 件・台帳 ${ctx.deploysFile}`);
    for (const d of deploys) {
      console.log(`  ${d.id}${d.label ? `「${d.label}」` : ''}  ${d.repo} ${d.sha.slice(0, 7)}${d.workflow ? `  workflow ${d.workflow}` : ''}  ${d.summary ?? '-'}・登録 ${ago(d.createdAt)}・確認 ${ago(d.checkedAt)}`);
    }
  }
  console.log(retroLine(ctx));
  { const pl = periodicLine(ctx); if (pl) console.log(pl); }
  { const al = answersLine(ctx); if (al) console.log(al); }
  { const il = inboxLine(ctx); if (il) console.log(il); }
}

// cos direct <ID> [--off]: ユーザーがその作業セッションと直接やり取りしている印を付ける・外す。
// 印のあいだ cos watch はターンの終わり（idle・done）と API のエラーの無い stalled を出さず、時間切れの本数にも数えず、
// 完了のままの自動の確認依頼・自動の片付けもしない。blocked・start-blocked・gone・API のエラーは今までどおり出す。cos close で印も消える。
function cmdDirect(argv) {
  const { pos, opt } = parseArgs(argv, ['off']);
  const id = checkId(pos[0]);
  const ctx = repoCtx();
  const w = getWorker(ctx, id);
  const on = !opt.off;
  if (Boolean(w.direct) === on) {
    console.log(`${id} は${on ? 'もう直接やり取り中の印が付いています' : '直接やり取り中の印が付いていません'}`);
    return;
  }
  setWorker(ctx, id, on ? { direct: true, directAt: now() } : { direct: undefined, directAt: undefined });
  logEvent(ctx, { id, kind: on ? 'direct-on' : 'direct-off' });
  console.log(on
    ? `${id} に直接やり取り中の印を付けました。cos watch はこの作業セッションのターンの終わりで起こしません（承認待ち・いなくなった・API のエラーは出します）。CoS に戻すなら cos direct ${id} --off、終わったら cos close ${id}`
    : `${id} の直接やり取り中の印を外しました。次のターンの終わりから cos watch がまた出します`);
}

// 成功の条件（cos spawn --success）を確かめた結果を台帳に残す。片付けた依頼・成功の条件を書かずに立てた依頼にも書ける。書き直せば上書き。
function cmdOutcome(argv) {
  const { pos, opt } = parseArgs(argv, []);
  const id = checkId(pos[0]);
  const [, result] = pos;
  const why = pos.slice(2).join(' ').trim();
  const usage = 'cos outcome <ID> worked|failed|unknown "<何を見てそう言えるか>"';
  if (Object.keys(opt).length || !Object.hasOwn(OUTCOMES, result ?? '')) throw new UsageError(usage);
  if (!why) throw new UsageError(`結果の根拠が要ります（unknown なら、何を見ても分からなかったか）\n${usage}`);
  const ctx = repoCtx();
  const w = getWorker(ctx, id, { allowClosed: true });
  setWorker(ctx, id, { outcome: { result, why, at: now() } });
  logEvent(ctx, { kind: 'outcome', id, result });
  console.log(`${id}（${w.title}）の結果を記録しました: ${OUTCOMES[result]}${w.outcome ? `（前の結果「${OUTCOMES[w.outcome.result] ?? w.outcome.result}」を書き直し）` : ''}\n  成功の条件: ${w.success ?? '（書いていない）'}\n  根拠: ${why}`);
}

function cmdRename(argv) {
  const { pos } = parseArgs(argv, []);
  const id = checkId(pos[0]);
  const want = pos.slice(1).join(' ');
  if (!want.trim()) throw new UsageError('新しい名前が要ります');
  requireHerdr();
  const ctx = repoCtx();
  const w = getWorker(ctx, id);
  const { label, cut } = fitLabel(want, ctx.cfg.labelWidth);
  const place = herdrPlace(w);
  herdr([place.kind, 'rename', place.id, label]);
  setWorker(ctx, id, { label });
  console.log(`${id} の名前を「${label}」にしました${cut ? `（幅 ${ctx.cfg.labelWidth} に切りました）` : ''}`);
}

function cmdReport(argv) {
  const { pos } = parseArgs(argv, []);
  const id = checkId(pos[0]);
  const ctx = repoCtx();
  const w = getWorker(ctx, id, { allowClosed: true });
  const file = w.state === 'closed' ? join(w.archive, 'report.md') : w.report;
  if (!existsSync(file)) die(`報告書がありません: ${file}`);
  console.log(`# ${file}\n`);
  process.stdout.write(readFileSync(file, 'utf8'));
}

function cmdRead(argv) {
  const { pos, opt } = parseArgs(argv, []);
  const id = checkId(pos[0]);
  requireHerdr();
  const ctx = repoCtx();
  const w = getWorker(ctx, id);
  const lines = String(opt.lines ?? 60);
  const agents = herdr(['agent', 'list']).result.agents;
  relinkAgent(w, agents);
  const a = findAgent(w, agents);
  const out = a
    ? herdr(['agent', 'read', a.pane_id, '--source', 'recent-unwrapped', '--lines', lines], { json: false })
    : herdr(['pane', 'read', w.pane, '--source', 'recent-unwrapped', '--lines', lines], { json: false });
  process.stdout.write(out);
}

// 作業セッションを穏やかに終わらせる（SessionEnd のフックを走らせるため）。承認待ちなどで届かなければそのまま。
function stopAgent(w) {
  let a;
  try {
    a = findAgent(w, herdr(['agent', 'list']).result.agents);
  } catch {
    return;
  }
  if (!a || a.agent_status === 'blocked') return;
  try {
    herdr(['agent', 'prompt', a.pane_id, '/exit']);
  } catch {
    return;
  }
  for (let i = 0; i < 30; i++) {
    sleep(500);
    try {
      if (!findAgent(w, herdr(['agent', 'list']).result.agents)) return;
    } catch {
      return;
    }
  }
}

function workspaceExists(id) {
  try {
    herdr(['workspace', 'get', id]);
    return true;
  } catch {
    return false;
  }
}

function tabExists(id) {
  try {
    herdr(['tab', 'get', id]);
    return true;
  } catch {
    return false;
  }
}

// Claude Code の設定の置き場所（会話ログ・セッションの記録）。
function claudeHome() {
  return process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
}

// cwd で動いた Claude Code の会話ログのファイル（/clear などで複数になりうる）。
function transcriptsIn(cwd) {
  const pdir = join(claudeHome(), 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  return (existsSync(pdir) ? readdirSync(pdir) : []).filter((f) => f.endsWith('.jsonl')).map((f) => join(pdir, f));
}

// 作業セッション（Claude Code）自身の Claude-Session。動いているあいだは ~/.claude/sessions/*.json の
// bridgeSessionId（cwd が作業ツリーのもの）、終わっていても作業ツリーの会話ログの帰属の指示から拾う。
function workerSessions(w) {
  const own = new Set();
  if (w.kind !== 'claude' || !w.cwd) return own;
  const home = claudeHome();
  const sdir = join(home, 'sessions');
  for (const f of existsSync(sdir) ? readdirSync(sdir) : []) {
    if (!f.endsWith('.json')) continue;
    try {
      const j = JSON.parse(readFileSync(join(sdir, f), 'utf8'));
      if (j.cwd === w.cwd && j.bridgeSessionId) own.add(sessionKey(j.bridgeSessionId));
    } catch {
      // 書きかけ・別の形のファイルは飛ばす
    }
  }
  for (const f of transcriptsIn(w.cwd)) {
    for (const s of ownSessionsInTranscript(readFileSync(f, 'utf8'))) own.add(s);
  }
  return own;
}

// cos ask / review / todo --worker: 報告書の最後の更新より後に、ユーザーが作業セッションのペインに直接書いていれば、注意の1行を返す。
// 気づくための添え物なので、会話ログが無い・読めないときは黙って null（項目の作成を止めない）。
function directSpeechNotice(ctx, w) {
  try {
    const sinceMs = Date.parse(readReport(w).mtime ?? '');
    if (w.kind !== 'claude' || !w.cwd || Number.isNaN(sinceMs)) return null;
    // 報告書より後に書かれていないログは開かない。サブディレクトリで起動した作業セッションのログは、その場所の名前で置かれる。
    const files = transcriptsIn(w.sub ? join(w.cwd, w.sub) : w.cwd).filter((f) => statSync(f).mtimeMs > sinceMs);
    const entries = files.flatMap((f) => {
      try {
        return readHumanEntries(f).entries;
      } catch {
        return [];
      }
    });
    if (!entries.length) return null;
    const sent = readEventsSoft(ctx).filter((e) => e.id === w.id && e.kind === 'sent');
    const own = [firstPrompt(w), ...sent.map((e) => e.file).filter(Boolean)];
    return directSpeechLine(w.id, directUtterances(entries, { sinceMs, own, sends: sent.filter((e) => !e.file) }));
  } catch {
    return null;
  }
}

// cos check の本体。返すのは { warns, info }。台帳・作業ツリーは変えない（defaultBase の fetch だけする）。
function runCheck(ctx, w) {
  const code = w.where === 'worktree';
  const briefFile = w.state === 'closed' && w.archive ? join(w.archive, 'brief.md') : w.brief;
  const brief = briefFile && existsSync(briefFile) ? readFileSync(briefFile, 'utf8') : null;
  const warns = checkReportText(readReport(w).text, ctx.cfg, { code, brief });
  const info = [];
  if (!code) return { warns, info: ['ブランチの無い依頼（コミットと土台は見ていません）'] };
  const gdir = gitDirOf(ctx, w);
  if (!gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${w.branch}`], gdir)) {
    return { warns: [...warns, `ブランチ ${w.branch} がありません`], info };
  }
  const upstream = repoFor(ctx, w.repo ?? undefined).defaultBase;
  let from = w.base;
  if (upstream) {
    const m = /^([^/]+)\/(.+)$/.exec(upstream);
    if (m && gitOk(['remote', 'get-url', m[1]], gdir) && !gitOk(['fetch', '--quiet', m[1], m[2]], gdir)) {
      warns.push(`git fetch ${m[1]} ${m[2]} に失敗しました（手元の ${upstream} で数えています）`);
    }
    if (gitOk(['rev-parse', '--verify', '--quiet', `${upstream}^{commit}`], gdir)) {
      from = upstream;
      const behind = Number(git(['rev-list', '--count', `${w.branch}..${upstream}`], gdir));
      info.push(`土台: ${upstream} の最新から ${behind} コミット遅れ`);
      if (behind >= Number(ctx.cfg.baseLagWarn)) warns.push(`ブランチの土台が ${upstream} の最新から ${behind} コミット遅れています（取り込みでぶつからないか見る）`);
    } else warns.push(`defaultBase の ${upstream} が見つかりません`);
  } else info.push('土台: defaultBase が無いので遅れは数えていません');
  if (!from) return { warns, info };
  // マージ済みの土台の変更（作業セッションが upstream を取り込んだもの）は数えない＝upstream に無いコミットだけ見る。
  // 取り込み先（gdir の HEAD）にあるコミットも数えない。作業セッションが手元の main を取り込むと、CoS のコミットを混入と誤って警告していた。
  const commits = parseSessionLog(git(['log', '--no-merges', '--format=%H%x00%s%x00%(trailers:key=Claude-Session,valueonly,separator=%x2C)%x1e', w.branch, `^${from}`, '^HEAD'], gdir));
  info.push(`コミット: ${commits.length} 件（${from.length === 40 ? from.slice(0, 9) : from}..${w.branch}・マージと取り込み先の HEAD にあるものを除く）`);
  const s = sessionFindings(commits, workerSessions(w));
  return { warns: [...warns, ...s.warns], info: [...info, ...s.info] };
}

function printCheck(id, r) {
  console.log(`cos check ${id}: ${r.warns.length ? `警告 ${r.warns.length} 件` : 'OK'}`);
  for (const x of r.warns) console.log(`  ! ${x}`);
  for (const x of r.info) console.log(`  - ${x}`);
}

function cmdCheck(argv) {
  const { pos } = parseArgs(argv);
  const id = checkId(pos[0]);
  const ctx = repoCtx();
  const r = runCheck(ctx, getWorker(ctx, id));
  printCheck(id, r);
  if (r.warns.length) process.exitCode = 1;
}

// 作業セッションの git の状態（cos close と、見張りの自動の片付けで共有）。
// dirty: 自分の worktree の git status --porcelain（作業ツリーが無く確かめられなければ null）。
// hasBranch・merged・pushed は where が worktree のときだけ意味がある（ほかは hasBranch false・merged true・pushed null）。
// merged: ブランチが HEAD にマージ済み（ブランチが無ければ true）。cherry: ハッシュは違うが中身（パッチ）が全部 HEAD に入っている
// （取り込んだあと main を載せ直してハッシュが変わったとき。git cherry の行が全部「-」。merged も true にする）。pushed: マージされていないが中身を含むリモートのブランチ名。
// GitHub でマージする PR（cos land で取り込まないもの）は、中身がリモートにあればマージ済みと同じに片付けてよい。
// fetched: 渡すと、同じ git ディレクトリでは fetch を1回だけにする（見張りが一度に何件も試すとき）。
function workerGitState(ctx, w, { log = console.log, fetched = null } = {}) {
  let hasBranch = false;
  let merged = true;
  let pushed = null;
  let cherry = false;
  let dirty = null;
  if (hasOwnWorktree(w) && existsSync(w.cwd)) dirty = git(['status', '--porcelain'], w.cwd);
  if (w.where === 'worktree') {
    const gdir = gitDirOf(ctx, w);
    hasBranch = gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${w.branch}`], gdir);
    merged = !hasBranch || gitOk(['merge-base', '--is-ancestor', w.branch, 'HEAD'], gdir);
    if (!merged) {
      // 取り込んだあとに HEAD を載せ直す（push の前に origin の上へ rebase する）と、ハッシュが変わって ancestor では見つからない。
      // パッチが全部 HEAD にあれば（git cherry が「-」だけ）マージ済みと同じ。
      // 空のコミットどうしは git cherry で同じとみなされるので、分かれ目からの差分が空のブランチはここでは片付けない。
      const c = gitTry(['cherry', 'HEAD', w.branch], gdir);
      const lines = c.ok ? c.out.split('\n').filter(Boolean) : [];
      const hasDiff = !gitOk(['diff', '--quiet', `HEAD...${w.branch}`], gdir);
      if (hasDiff && lines.length && lines.every((l) => l.startsWith('-'))) {
        merged = true;
        cherry = true;
      }
    }
    if (!merged) {
      if (!fetched?.has(gdir)) {
        fetched?.add(gdir);
        const f = gitTry(['fetch', '--all', '--quiet'], gdir);
        if (!f.ok) log(`git fetch できませんでした（手元のリモートの記録で判定します）: ${f.out.split('\n')[0]}`);
      }
      const sha = git(['rev-parse', w.branch], gdir);
      const r = gitTry(['branch', '-r', '--contains', sha], gdir);
      pushed = r.ok ? (remoteBranchesContaining(r.out)[0] ?? null) : null;
      // GitHub で squash マージし、ブランチを自動で消したとき: リモートのブランチは無いが、PR は MERGED。
      // PR の先頭が手元のブランチの先頭と同じときだけマージ済みと同じに扱う（後から足したコミットを捨てない）。
      if (!pushed) {
        try {
          const out = execFileSync('gh', ['pr', 'list', '--head', w.branch, '--state', 'merged', '--json', 'number,headRefOid'], { cwd: gdir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 });
          pushed = mergedPrFor(out, sha);
        } catch {
          // gh が無い・認証切れ・通信の失敗は、今までどおり未マージとして断る
        }
      }
    }
  }
  return { hasBranch, merged, pushed, cherry, dirty };
}

// その依頼の後始末（teardownFor）。--repo の依頼は、ハブの cos.json の repos のうち同じ本体を指す項目と、対象の cos.json を読む
// （repoCtx は読めないと die する＝見張りを落とさないよう、ここでは自分で読む。読めなければ無いものとして扱う）。
function workerTeardown(ctx, w) {
  let repoEnt = null;
  let targetCfg = null;
  if (w.repo) {
    const same = (a, b) => {
      try {
        return realpathSync(a) === realpathSync(b);
      } catch {
        return false;
      }
    };
    for (const ent of Object.values(ctx.cfg.repos ?? {})) {
      const raw = typeof ent === 'string' ? ent : ent?.path;
      if (raw && same(resolve(raw.replace(/^~(?=\/|$)/, homedir())), w.repo)) {
        repoEnt = ent;
        break;
      }
    }
    try {
      targetCfg = JSON.parse(readFileSync(join(w.repo, '.claude', 'cos.json'), 'utf8'));
    } catch {
      targetCfg = null;
    }
  }
  return teardownFor(w, { hubCfg: ctx.cfg, repoEnt, targetCfg });
}

// cos close の片付けの本体（判定は済んでいる前提）。cmdClose と見張りの自動の片付け（autoStaleReviews）が呼ぶ。
// 控えを archive に取り、エージェントを止め、worktree（とブランチ）か、ワークスペース・受け箱を片付けて台帳に残す。
// auto: 見張りが聞かずに片付けたとき 'merged' | 'pushed' | 'pr-merged' | 'pr-closed'（台帳と出来事の記録に残す）。投げることがある（呼ぶ側が受ける）。
// 自分の worktree を持つ依頼は、消す前に cos.json の teardown を流す（失敗・時間切れでも続ける）。返す teardown は { result, line } か null。
function closeWorker(ctx, w, { merged, pushed, dirty, force = false, keepBranch = false, auto = null }) {
  const { id } = w;
  const gdir = gitDirOf(ctx, w);
  // 控えを先に取る（worktree を消すと依頼書・報告書も消える）。
  const archive = join(ctx.dir, 'archive', `${slug(id)}-${now().replace(/[:.]/g, '').slice(0, 15)}`);
  mkdirSync(archive, { recursive: true });
  const mbox = dirname(w.report);
  // 作業セッションが受け箱の下にフォルダ（スクリーンショット等）を作ることがある＝丸ごと写す。
  if (existsSync(mbox)) cpSync(mbox, archive, { recursive: true });

  // エージェントを止める前に見張りの対象から外す。止めてから closed を書くまでの間に cos watch が gone を拾い、誤って急ぎの知らせを鳴らしていた
  setWorker(ctx, id, { state: 'closing' });
  stopAgent(w);
  let teardown = null;
  if (hasOwnWorktree(w)) {
    // 後始末（docker compose のコンテナ・ネットワークなど、worktree を消しても残るもの）。エージェントを止めてから、worktree を消す前に流す。
    const td = existsSync(w.cwd) ? workerTeardown(ctx, w) : null;
    if (td) {
      const env = { ...process.env, COS_WORKER_ID: id, COS_WORKER_REPORT: w.report ?? '', COS_WORKER_MODE: w.where, COS_REPO_MAIN: w.repo ?? ctx.main };
      teardown = runTeardown(td, { cwd: w.cwd, env });
    }
    // マージ済み・未コミット無しなら worktree の削除にだけ --force を付ける（サブモジュールを持つ worktree は git が消さない）。
    // 台帳の forced はユーザーが --force を付けたときだけ（振り返りの数字を濁さない）。
    const rmForce = worktreeRemoveForce({ userForce: force, merged, pushed, dirty }) ? ['--force'] : [];
    if (workspaceExists(w.workspace)) {
      herdr(['worktree', 'remove', '--workspace', w.workspace, ...rmForce]);
    } else if (existsSync(w.cwd)) {
      // ワークスペースはユーザーが閉じ済み。worktree だけ残っている。
      git(['worktree', 'remove', ...rmForce, w.cwd], gdir);
    }
    if (w.where === 'worktree' && !keepBranch && gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${w.branch}`], gdir)) {
      // push 済みで片付けるときは -D（HEAD にマージされていないので -d は断る。中身はリモートにある）。
      git(['branch', merged ? '-d' : '-D', w.branch], gdir);
    }
  } else {
    // 前の版の作業ツリーを分けない依頼（shared・tab）: そのワークスペース（tab はタブ）を閉じ、受け箱を消す（控えは取ってある）。
    const place = herdrPlace(w);
    const exists = place.kind === 'workspace' ? workspaceExists(place.id) : tabExists(place.id);
    if (exists) herdr([place.kind, 'close', place.id]); // 無ければユーザーが閉じ済み
    rmSync(mbox, { recursive: true, force: true });
  }
  // 片付け方も残す（振り返りの材料）。merged は worktree のときだけ意味がある（作業ツリーを分けない依頼は null）。
  setWorker(ctx, id, {
    state: 'closed', closedAt: now(), archive, direct: undefined,
    forced: Boolean(force), merged: w.where === 'worktree' ? merged : null,
    ...(pushed ? { pushed } : {}),
    ...(auto ? { autoClosed: auto } : {}),
  });
  logEvent(ctx, { id, kind: 'closed', forced: Boolean(force), auto: auto ?? undefined, teardown: teardown?.result });
  return { archive, teardown };
}

function cmdClose(argv) {
  const { pos, opt } = parseArgs(argv, ['force', 'keep-branch']); // --carried は値をとる
  const id = checkId(pos[0]);
  requireHerdr();
  const ctx = repoCtx();
  const w = getWorker(ctx, id);
  // 片付ける前に検査の結果を残す（警告があっても止めない＝取り込みの判断は済んでいる）。
  try {
    printCheck(id, runCheck(ctx, w));
  } catch (e) {
    console.log(`cos check ${id}: 検査できませんでした（${e.message}）`);
  }

  const st = workerGitState(ctx, w);
  if (st.dirty && !opt.force) die(`未コミットの変更があります（捨ててよければ --force）:\n${st.dirty}`);
  if (w.where === 'worktree' && !st.merged && !st.pushed && !opt.force) die(`${w.branch} は${w.repo ? ` ${w.repo} の` : 'このツリーの'} HEAD にマージされておらず、push もされていません（捨ててよければ --force）`);
  // --force では通さない（普段の片付けにも --force を使うため）
  const gate = carriedGate(readReport(w).text, opt.carried);
  if (gate) die(gate);
  if (opt.carried) setWorker(ctx, id, { carried: String(opt.carried) });
  const { archive, teardown } = closeWorker(ctx, w, { ...st, force: Boolean(opt.force), keepBranch: Boolean(opt['keep-branch']) });
  const { pushed } = st;
  noteChiefSession(ctx, chiefSessionFromEnv(), 'close');
  if (pushed) console.log(`push 済み（${pushed}）なので片付けました`);
  if (st.cherry) console.log('中身は HEAD に入っている（載せ直しでハッシュが違うだけ）ので片付けました');
  console.log(`片付けました: ${id}（控え ${archive}）`);
  // 後始末の結果は片付けの出力の最後に1行（締め忘れの知らせはその後＝いつも最後）
  if (teardown) console.log(teardown.line);
  // 締め忘れの知らせは出力の最後に（Stop フックがこの行を会話ログから拾い、ターンの終わりまでに締めか続きが無ければ止める）
  const uc = unclosedFor(ctx, w);
  if (uc) console.log(`\n${unclosedNoticeLine(uc)}`);
}

// git を走らせ、失敗しても投げずに出力を返す（rebase・merge の失敗の理由を出すため）。
function gitTry(args, cwd) {
  try {
    return { ok: true, out: execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() };
  } catch (e) {
    return { ok: false, out: `${String(e.stdout ?? '')}${String(e.stderr ?? '')}`.trim() || e.message };
  }
}

// cos land <ID>: 完了した作業セッションのブランチを CoS のツリー（--repo なら対象）に取り込む。
// HEAD を含んでいればそのまま ff、含んでいなければ作業セッションの worktree で HEAD の上に載せ直してから ff。
// 衝突したら載せ直しをやめて終了コード 1（作業セッションに頼む）。マージの後の検証はしない（chiefRules・CoS の仕事）。
function cmdLand(argv) {
  const { pos, opt } = parseArgs(argv, ['force']);
  const id = checkId(pos[0]);
  requireHerdr();
  const ctx = repoCtx();
  const w = getWorker(ctx, id);
  const gdir = gitDirOf(ctx, w);
  const a = findAgent(w, herdr(['agent', 'list']).result.agents);
  const dirty = w.where === 'worktree' && existsSync(w.cwd) ? git(['status', '--porcelain'], w.cwd) : null;
  const hasBranch = w.where === 'worktree' && gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${w.branch}`], gdir);
  if (w.where === 'worktree' && !hasBranch) die(`ブランチ ${w.branch} がありません`);
  const head = git(['rev-parse', 'HEAD'], gdir);
  const plan = landPlan({
    where: w.where,
    agentStatus: a?.agent_status ?? null,
    reportState: readReport(w).state,
    dirty,
    headInBranch: hasBranch && gitOk(['merge-base', '--is-ancestor', head, w.branch], gdir),
    branchInHead: hasBranch && gitOk(['merge-base', '--is-ancestor', w.branch, 'HEAD'], gdir),
  });
  if (plan.reason) die(`${id} は取り込めません: ${plan.reason}`);
  if (ctx.cfg.landRequiresReview && !opt.force && plan.action !== 'already' && !hasApprovedReview(listItems(inboxDir()).items, chiefOf(ctx).dir, id)) {
    die(`${id} は取り込めません: 確認依頼（cos review --worker ${id}）に承認がまだありません（cos.json の landRequiresReview）。承認をもらうか、ユーザーに確かめてから --force`);
  }
  // 取り込む前に検査の結果を出す（警告があっても止めない＝close と同じ）。
  try {
    printCheck(id, runCheck(ctx, w));
  } catch (e) {
    console.log(`cos check ${id}: 検査できませんでした（${e.message}）`);
  }
  const where = w.repo ? `${w.repo} の HEAD` : 'このツリーの HEAD';
  if (plan.action === 'already') {
    console.log(`${w.branch} は${where} に取り込み済みです（cos close ${id} で片付ける）`);
    const uc = unclosedFor(ctx, w);
    if (uc) console.log(`\n${unclosedNoticeLine(uc)}`);
    return;
  }
  const short = (sha) => sha.slice(0, 9);
  let rebased = false;
  if (plan.action === 'rebase') {
    const before = git(['rev-parse', w.branch], gdir);
    const r = gitTry(['rebase', head], w.cwd);
    if (!r.ok) {
      const ab = gitTry(['rebase', '--abort'], w.cwd);
      console.log(r.out);
      die(`${w.branch} を ${short(head)}（${where}）の上に載せ直せませんでした（衝突など）。${ab.ok ? '載せ直しはやめて元に戻しました。' : `rebase --abort にも失敗しました（${ab.out}）。作業ツリー ${w.cwd} を見てください。`}作業セッションに載せ直しを頼んでください（cos send ${id} "…"）`);
    }
    rebased = true;
    const after = git(['rev-parse', w.branch], gdir);
    // 作業セッションが後で知れるように、受け箱に知らせを置く（報告書は作業セッションが書き直すので、そこには書かない）。
    const mbox = dirname(w.report);
    const n = readdirSync(mbox).filter((f) => /^msg-\d+\.md$/.test(f)).length + 1;
    const note = join(mbox, `msg-${String(n).padStart(2, '0')}.md`);
    writeFileSync(note, `# CoS からの知らせ（${now()}）\n\nCoS が \`cos land\` で、ブランチ \`${w.branch}\` を ${where}（${short(head)}）の上に載せ直してから取り込みました。\nブランチの履歴が書き換わっています（前 ${short(before)} → 後 ${short(after)}）。続きの作業をするときは \`git log\` で今の履歴を確かめてから進めてください。\n`);
    console.log(`載せ直しました: ${w.branch} ${short(before)} → ${short(after)}（土台 ${short(head)}・作業セッションへの知らせ ${note}）`);
  }
  const m = gitTry(['merge', '--ff-only', w.branch], gdir);
  if (!m.ok) {
    console.log(m.out);
    die(`${where} に ${w.branch} を ff でマージできませんでした${rebased ? '（載せ直しは済んでいます）' : ''}。${gdir} の作業ツリーの状態を見てください`);
  }
  const landed = git(['rev-parse', 'HEAD'], gdir);
  setWorker(ctx, id, { landedAt: now(), landedRange: `${head}..${landed}`, rebased });
  logEvent(ctx, { id, kind: 'landed', from: head, to: landed, rebased });
  noteChiefSession(ctx, chiefSessionFromEnv(), 'land');
  console.log(`取り込んだ範囲 ${short(head)}..${short(landed)}（${w.repo ? `${w.repo}・` : ''}${git(['rev-list', '--count', `${head}..${landed}`], gdir)} コミット${rebased ? '・載せ直しあり' : ''}）`);
  console.log(`検証はリポジトリの決まり（chiefRules）に従う。終わったら cos close ${id}`);
  const uc = unclosedFor(ctx, w);
  if (uc) console.log(`\n${unclosedNoticeLine(uc)}`);
}

// SessionStart のフック。`cos chief` で起動した CoS のセッションだけで動く（chief-settings.json）。
// - どの起動でも、このセッションを CoS として chief.json に記録する（振り返りで会話ログを読むため）。
// - startup / resume: 振り返りの期限を1行だけ戻す（手順は /chief-of-staff で読み込まれる）。
// - compact / clear（と手で打ったとき）: 会話が要約・消去されると、CoS であること・リポジトリの決まり・
//   見張りのことが抜けうる＝手順と今の一覧（振り返りの期限を含む）を戻す。
// フックの出力は JSON 1個だけ。一覧が取れなくても手順は戻す（取れなかったことも書く）。
//
// --known-only: ユーザー全体の設定（matcher resume|compact|clear）から全セッションで呼ばれる。
// `claude --resume` で `cos chief` を通らずに開くと chief-settings.json のフックも自動要約の設定も効かないので、
// chief.json に記録済みのセッションだけ、上の compact / clear と同じ文脈と「`cos chief --resume` で開き直す」注意を戻す。
// それ以外（判定は knownOnlyDecision）・git の外・chief.json が無い／読めないときは、何も出さず何も書かずに終わる。
function cmdReorient(argv = []) {
  const { opt } = parseArgs(argv, ['hook', 'known-only']);
  let input = {};
  let inputErr = null;
  if (opt.hook) {
    // フックは標準入力に JSON（session_id・transcript_path・source）を渡して閉じる。手で打つときは --hook を付けない。
    try {
      input = JSON.parse(readFileSync(0, 'utf8') || '{}');
    } catch (e) {
      inputErr = e.message;
    }
  }
  if (opt['known-only']) return reorientKnownOnly(input);
  const source = input.source ?? 'manual';
  const inRepo = gitOk(['rev-parse', '--git-dir'], startDir());
  let ctx = null;
  if (inRepo) {
    ctx = repoCtx();
    if (input.session_id) noteChiefSession(ctx, input.session_id, `hook:${source}`, input.transcript_path ?? null);
    // cos chief で起動した CoS を、受け箱の画面の宛先に出す
    if (opt.hook && process.env.COS_CHIEF === '1') registerChief(ctx, 'chief');
  }
  const { retro, retroIsDue } = retroInfo(ctx);
  if (source === 'startup' || source === 'resume') {
    emitHookContext([`[chief of staff] ${retro}`, ctx ? periodicLine(ctx) : '', ...dueTodoNotes(ctx), inputErr ? `（フックの入力が読めませんでした: ${inputErr}）` : ''].filter(Boolean).join('\n'));
    return;
  }
  emitHookContext(reorientText(ctx, {
    header: '[chief of staff] このセッションは CoS（chief of staff）です（`cos chief` で起動）。会話が要約または消去されたので、続ける前に次を行ってください。',
    retroIsDue,
    inputErr,
  }));
}

// cos.json の todoFiles から、期日が今日か過去の未完了の確認を文脈に戻す行。設定が無ければ空。
// 要約で会話から抜けた「今日 16:30 に確かめる」を忘れないため（要約のあとに TODO を読み直さないと抜けたままになる）。
function dueTodoNotes(ctx, nowMs = Date.now()) {
  if (!ctx) return [];
  return dueTodoNotesFrom(ctx.cfg.todoFiles, { root: ctx.root, home: homedir(), today: localDay(nowMs), read: (f) => readFileSync(f, 'utf8') });
}

// dueTodoNotes の中身（読み込みを引数で受ける純関数）。files が無い・空なら空。読めないファイルは1行で知らせる。
export function dueTodoNotesFrom(files, { root, home, today, read }) {
  if (!Array.isArray(files) || files.length === 0) return [];
  const lines = [];
  for (const f of files) {
    const abs = resolveTodoPath(String(f), root, home);
    try {
      lines.push(...dueTodos(read(abs), today).map((t) => `  ${t}（${abs}）`));
    } catch (e) {
      lines.push(`  （TODO が読めません: ${abs}: ${e.code || e.message}）`);
    }
  }
  if (lines.length === 0) return [];
  const MAX = 20;
  if (lines.length > MAX) lines.splice(MAX, lines.length, `  ほか ${lines.length - MAX} 件（ファイルを読む）`);
  return [`期日の来た確認（${today} まで・cos.json の todoFiles の未完了の行）。ユーザーとの話の区切りで手を付けるか声をかける:`, ...lines];
}

function emitHookContext(text, hookEventName = 'SessionStart') {
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: text } }));
}

function retroInfo(ctx) {
  try {
    return {
      retro: ctx ? retroLine(ctx) : '振り返り: （git リポジトリの外なので分かりません）',
      retroIsDue: ctx ? retroDue(peekRetro(ctx), ctx.cfg.retroIntervalDays, Date.now()).due : false,
    };
  } catch (e) {
    return { retro: `振り返り: （期限の記録が読めません: ${e.message}）`, retroIsDue: false };
  }
}

// CoS を立て直す手順と今の一覧（振り返りの期限を含む）。
function reorientText(ctx, { header, notes = [], retroIsDue, inputErr }) {
  let status;
  try {
    status = execFileSync(process.execPath, [fileURLToPath(import.meta.url), 'status'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (e) {
    status = `（cos status が失敗しました: ${String(e.stderr || e.message).trim()}）`;
  }
  // git の外なら決まりの場所は分からない（手順だけ戻す）。
  const rules = ctx?.cfg.chiefRules ? join(ctx.root, ctx.cfg.chiefRules) : '';
  return [
    header,
    ...notes,
    ...dueTodoNotes(ctx),
    '1. chief-of-staff スキル（~/.claude/skills/chief-of-staff/SKILL.md）を読み直す。',
    rules ? `2. このリポジトリの CoS の決まり（${rules}）を読み直す。` : '2. リポジトリに .claude/cos.json の chiefRules があれば読み直す。',
    '3. 下の一覧で依頼中の作業セッションを確かめ、`cos watch` が裏で動いていなければ run_in_background で張り直す（作業セッションが0本でも張る＝振り返りの期限も見張っている）。ステータスラインに「[CoS] 見張り ● mod」か「◐」と出ていれば、cos-watch の mod が見張っているので張らない。',
    '4. ユーザーとの決定は ROADMAP などの耐久層に残っているので、要約に無いことは推測せずそこから引く。',
    ...(retroIsDue ? ['5. 週1回の振り返りの期限を過ぎています。ユーザーとの話の区切りで、スキルの「週1回の振り返り」に沿って進める。'] : []),
    ...(inputErr ? [`（フックの入力が読めませんでした: ${inputErr}）`] : []),
    '',
    status,
  ].join('\n');
}

function reorientKnownOnly(input) {
  const sid = input.session_id;
  const env = process.env;
  let sessions = null;
  try {
    const cwd = env.COS_ROOT || process.cwd();
    if (gitOk(['rev-parse', '--git-dir'], cwd)) {
      const chiefFile = join(locate(cwd, env.COS_DIR).dir, 'chief.json');
      if (existsSync(chiefFile)) sessions = JSON.parse(readFileSync(chiefFile, 'utf8')).sessions;
    }
  } catch {
    // 読めなければ CoS かどうか分からない＝記録に無いのと同じく何もしない
  }
  if (knownOnlyDecision({ env, sid, sessions }) !== 'emit') return;
  // ここから先は CoS のセッション（.claude/cos.json が壊れていれば、通常の reorient と同じく止めて知らせる）。
  const ctx = repoCtx();
  const source = input.source ?? 'resume';
  noteChiefSession(ctx, sid, `known:${source}`, input.transcript_path ?? null);
  const { retroIsDue } = retroInfo(ctx);
  const what = source === 'resume' ? '再開された' : '会話が要約または消去された';
  const missing = env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE
    ? '起動の設定（chief-settings.json のフック）'
    : '起動の設定（chief-settings.json のフック）と自動要約（CLAUDE_AUTOCOMPACT_PCT_OVERRIDE）';
  emitHookContext(reorientText(ctx, {
    header: `[chief of staff] このセッションは CoS（chief of staff）です（chief.json に記録あり）。${what}ので、続ける前に次を行ってください。`,
    notes: [
      `注意: \`cos chief\` を通らずに開いているので、${missing}が入っていません。ユーザーとの話の区切りで「このペインの claude を終了して \`cos chief --resume ${sid}\` で立ち上げ直すと入る」と伝える。`,
    ],
    retroIsDue,
  }));
}

// ───────── 週1回の振り返り ─────────
// 材料を機械的に集めて下書きにするまでが cos の仕事。何が良くて何が悪かったか・改善案は CoS が書き、
// 改善案はユーザーが承認したものだけ反映する（手順は SKILL.md の「週1回の振り返り」）。

function cmdRetro(argv) {
  const [sub, ...rest] = argv;
  if (sub === 'status') return retroStatus();
  if (sub === 'collect') return retroCollect(rest);
  if (sub === 'done') return retroDone(rest);
  throw new UsageError('cos retro status | collect [--since ISO] [--until ISO] [--session ID,...] [--out F] [--force] | done [--file F]');
}

function retroStatus() {
  const ctx = repoCtx();
  const r = peekRetro(ctx);
  console.log(retroLine(ctx));
  console.log(`  期間の始まり ${fmtWhen(Date.parse(r.since))}（${r.since}）${r.stored ? '' : '・記録はまだありません（最初の cos watch か cos retro collect で作られます）'}`);
  if (r.notifiedAt) console.log(`  最後に知らせた ${fmtWhen(Date.parse(r.notifiedAt))}`);
  for (const h of (r.history ?? []).slice(-5)) {
    const t = h.tally ? `  採用 ${h.tally.採用}・却下 ${h.tally.却下}・保留 ${h.tally.保留}` : '';
    console.log(`  済 ${fmtWhen(Date.parse(h.from))} 〜 ${fmtWhen(Date.parse(h.to))}  ${h.file}${t}`);
  }
  console.log(`  期限の記録 ${ctx.retroFile}`);
}

function parseTime(s, name) {
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw new UsageError(`--${name} が日時として読めません: ${s}`);
  return t;
}

// セッションの会話ログを探す。フックが渡した transcript_path があればそれ、無ければ Claude Code の projects の下を ID で探す。
function findTranscript(sid, known) {
  if (known && existsSync(known)) return known;
  const base = join(claudeHome(), 'projects');
  if (!existsSync(base)) return null;
  for (const d of readdirSync(base)) {
    const f = join(base, d, `${sid}.jsonl`);
    if (existsSync(f)) return f;
  }
  return null;
}

// ファイルを chunk バイトずつ読んで行に切る。会話ログは 512MB（Node の文字列の上限）を超えることがあり、
// readFileSync で丸ごと読むと ERR_STRING_TOO_LONG で落ちる（2026-12-14 の振り返りで 629MB のログが落ちた）。
// 行の途中で切れた分は次の塊につなぐ。UTF-8 の文字の途中で切れないよう、行の区切り（0x0a）までをバイトで切ってから文字にする。
export function* readLinesSync(file, chunk = 64 * 1024 * 1024) {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(chunk);
    let rest = Buffer.alloc(0);
    for (;;) {
      const n = readSync(fd, buf, 0, chunk, null);
      if (n === 0) break;
      let data = Buffer.concat([rest, buf.subarray(0, n)]);
      let start = 0;
      for (let i = data.indexOf(0x0a, start); i !== -1; i = data.indexOf(0x0a, start)) {
        yield data.subarray(start, i).toString('utf8');
        start = i + 1;
      }
      rest = Buffer.from(data.subarray(start));
    }
    if (rest.length) yield rest.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

// 会話ログは大きい（100MB を超え、512MB を超えることもある）ので、少しずつ読み、
// 人の発言を含みうる行（"human" を含む行）だけを JSON として読む。
// 読めない行（書きかけの最終行など）は数えて下書きに出す（黙って捨てない）。
function readHumanEntries(file) {
  const entries = [];
  let bad = 0;
  for (const line of readLinesSync(file)) {
    if (!line.includes('"human"')) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      bad++;
    }
  }
  return { entries, bad };
}

function cell(s) {
  return String(s ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
}

// 発言を下書きのリストの1項目にする。長いものは切る。続きの行は字下げして、発言の中の「## 」や
// HTML コメントが記録の見出し・説明として読まれないようにする。
function utterItem(u, star) {
  const MAX = 700;
  const chars = [...u.text];
  let t = chars.length > MAX ? `${chars.slice(0, MAX).join('')}…（全 ${chars.length} 字）` : u.text;
  t = t.replace(/<!--/g, '＜!--').replace(/-->/g, '--＞');
  const [first, ...more] = t.split('\n');
  return [`- ${star ? '★ ' : ''}${fmtWhen(u.t)} ${utterTag(u)} ${first}`, ...more.map((l) => `  ${l}`)].join('\n');
}

// 発言の出どころの印。会話は [セッション ID の頭 8 桁]、受け箱の指示は [受け箱]（画像の数・TODO の行を添える）、
// 受け箱の答えは [受け箱 要返事「題」→ 選んだもの]。
function utterTag(u) {
  if (u.src === 'inbox') {
    const extra = [u.images ? `画像 ${u.images} 枚` : '', u.todoLine ? `TODO の行「${u.todoLine.title ?? u.todoLine.id}」` : ''].filter(Boolean);
    return `[受け箱${extra.length ? `・${extra.join('・')}` : ''}]`;
  }
  if (u.src === 'answer') {
    return `[受け箱 ${KIND_LABEL[u.kind] ?? u.kind}「${cell(u.title)}」${u.label ? `→ ${cell(u.label)}` : ''}]`;
  }
  return `[${u.sid.slice(0, 8)}]`;
}

// 振り返りの材料のうち受け箱の分。期間 [sinceMs, untilMs) の、この CoS（chiefDir）の項目だけ（他の CoS の分は入れない）。
// messages: ユーザーが画面から書いた指示（kind: "message"・時刻は createdAt）。
// answers: この CoS が出した要返事・確認依頼・やることへの答えのうち、一言（answer.text）があるもの（時刻は answer.at）。
export function inboxRetroItems(items, chiefDir, sinceMs, untilMs) {
  const inRange = (iso) => {
    const t = Date.parse(iso);
    return t >= sinceMs && t < untilMs ? t : null;
  };
  const mine = items.filter((x) => sameDir(x.chief?.dir, chiefDir));
  const messages = [];
  const answers = [];
  for (const x of mine) {
    if (x.kind === 'message') {
      const t = inRange(x.createdAt);
      if (t === null) continue;
      messages.push({ t, text: String(x.body ?? x.title ?? ''), id: x.id, images: x.images?.length ?? 0, todoLine: x.todoLine ?? null });
    } else if (['ask', 'review', 'todo'].includes(x.kind) && x.answer && String(x.answer.text ?? '').trim()) {
      const t = inRange(x.answer.at);
      if (t === null) continue;
      answers.push({ t, text: String(x.answer.text).trim(), id: x.id, kind: x.kind, title: x.title, label: answerLabel(x), looked: x.looked ?? null });
    }
  }
  return { messages: messages.sort((a, b) => a.t - b.t), answers: answers.sort((a, b) => a.t - b.t) };
}

function median(xs) {
  const v = xs.filter((x) => x !== null).sort((a, b) => a - b);
  if (!v.length) return null;
  return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
}

// cos metrics で数えるリポジトリ: この場所の CoS の cos.json の repos と metricsRepos（CoS の外で打てば無し）
function metricsReposHere() {
  try {
    locate(startDir(), process.env.COS_DIR); // git の外なら投げる（repoCtx は終了してしまう）
    const ctx = repoCtx();
    const home = (p) => String(p).replace(/^~(?=$|\/)/, homedir());
    return [ctx.main, ...Object.values(ctx.cfg.repos ?? {}), ...(ctx.cfg.metricsRepos ?? [])].map(home);
  } catch {
    return [];
  }
}

function retroCollect(argv) {
  const { opt } = parseArgs(argv, ['force']);
  const ctx = repoCtx();
  const r = peekRetro(ctx);
  const sinceMs = opt.since ? parseTime(opt.since, 'since') : Date.parse(r.since);
  const untilMs = opt.until ? parseTime(opt.until, 'until') : Date.now();
  if (!(sinceMs < untilMs)) throw new UsageError('期間の始まりが終わりより後です');
  const out = opt.out ? resolve(opt.out) : join(ctx.retrosDir, `${localDay(untilMs)}.md`);
  if (existsSync(out) && !opt.force) die(`${out} がすでにあります（書きかけの振り返りかもしれません。読み直すか、作り直すなら --force）`);

  // 依頼ごとの数字（期間に重なる依頼＝期間中に立てた・動いていた・片付けたもの）
  const led = readLedger(ctx);
  const events = readEvents(ctx);
  const rows = Object.values(led.workers)
    .filter((w) => Date.parse(w.createdAt) < untilMs && (w.closedAt ? Date.parse(w.closedAt) : Date.now()) >= sinceMs)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((w) => {
      const st = requestStats(w, events);
      let chars = w.briefChars ?? null;
      let lines = w.briefLines ?? null;
      if (chars === null) {
        // 台帳に長さが無い（この記録を足す前の依頼）→ 依頼書（片付け済みなら控え）から CoS が書いた部分を測る
        const f = w.state === 'closed' && w.archive ? join(w.archive, 'brief.md') : w.brief;
        const body = f && existsSync(f) ? briefBody(readFileSync(f, 'utf8')) : null;
        if (body !== null) {
          chars = [...body].length;
          lines = body.split('\n').length;
        }
      }
      let how;
      if (w.state !== 'closed') how = `未完（${w.state}）`;
      else if (st.forced) how = w.merged === false ? '--force（未マージ）' : '--force';
      else how = w.where === 'worktree' ? 'マージ済み' : '片付け（調査）';
      const t0 = Date.parse(w.createdAt);
      return {
        w, st, chars, lines, how,
        toDone: st.doneAt ? Date.parse(st.doneAt) - t0 : null,
        toClose: w.closedAt ? Date.parse(w.closedAt) - t0 : null,
      };
    });

  // CoS の会話ログからユーザーの発言
  const chief = existsSync(ctx.chiefFile) ? JSON.parse(readFileSync(ctx.chiefFile, 'utf8')) : { sessions: {} };
  const sids = new Map(Object.entries(chief.sessions).map(([id, s]) => [id, s.transcript ?? null]));
  for (const id of String(opt.session ?? '').split(',').map((s) => s.trim()).filter(Boolean)) if (!sids.has(id)) sids.set(id, null);
  const sessions = [];
  const utter = [];
  for (const [sid, known] of sids) {
    const f = findTranscript(sid, known);
    if (!f) {
      sessions.push({ sid, file: null, n: 0, bad: 0 });
      continue;
    }
    if (statSync(f).mtimeMs < sinceMs) {
      sessions.push({ sid, file: f, n: 0, bad: 0, old: true }); // 期間より前に終わったログは読まない
      continue;
    }
    const { entries, bad } = readHumanEntries(f);
    const us = humanUtterances(entries, sinceMs, untilMs);
    sessions.push({ sid, file: f, n: us.length, bad });
    for (const u of us) utter.push({ ...u, sid });
  }
  const talkN = utter.length;
  const talkStars = utter.filter((u) => looksLikePushback(u.text)).length;
  // 受け箱: 画面からの指示（message）を発言に足し、この CoS が出した項目への答えの一言を「ユーザーの答え」に集める。
  let inboxMsgs = [];
  let inboxAnswers = [];
  let inboxErr = null;
  try {
    ({ messages: inboxMsgs, answers: inboxAnswers } = inboxRetroItems(listItems(inboxDir()).items, ctx.root, sinceMs, untilMs));
  } catch (e) {
    inboxErr = e.message;
  }
  for (const m of inboxMsgs) utter.push({ ...m, src: 'inbox' });
  utter.sort((a, b) => a.t - b.t);
  const stars = utter.filter((u) => looksLikePushback(u.text)).length;
  const inboxStars = inboxMsgs.filter((u) => looksLikePushback(u.text)).length;
  const answerStars = inboxAnswers.filter((u) => looksLikePushback(u.text)).length;

  // これまでの改善案
  const past = [];
  for (const h of r.history ?? []) {
    if (h.file && existsSync(h.file)) {
      for (const l of pastProposals(readFileSync(h.file, 'utf8'))) past.push(`- ${localDay(Date.parse(h.to))} ${l.replace(/^[-*]\s*/, '')}`);
    } else past.push(`- ${h.file ?? '?'}: 記録が見つかりません`);
  }
  // 前回の振り返りで採用した案（効いたかを今回書く）。前回の記録が無い・読めないなら並べない＝締めるのを止めない
  const last = (r.history ?? []).at(-1);
  const adopted = last?.file && existsSync(last.file)
    ? pastProposals(readFileSync(last.file, 'utf8')).filter((l) => l.startsWith('- [採用]')).map((l) => `${localDay(Date.parse(last.to))} ${l.replace(/^- \[採用\]\s*/, '')}`)
    : [];

  // モデル別
  const byModel = new Map();
  for (const x of rows) {
    const k = x.w.model ?? '既定';
    if (!byModel.has(k)) byModel.set(k, []);
    byModel.get(k).push(x);
  }
  const sum = (xs, f) => xs.reduce((a, x) => a + f(x), 0);

  // 仕事量の目安: 期間を含む直近 8 週。会話ログは 30 日ほどで消えるので、毎週ここに残すのが記録になる。
  // COS_METRICS=0 で入れない（自己試験・GitHub に出られないとき）。
  let metrics = null;
  if (process.env.COS_METRICS !== '0') {
    try {
      const home = (p) => String(p).replace(/^~(?=$|\/)/, homedir());
      const extraRepos = [ctx.main, ...Object.values(ctx.cfg.repos ?? {}), ...(ctx.cfg.metricsRepos ?? [])].map(home);
      metrics = collectMetrics({ sinceMs: Math.min(sinceMs, weekStart(untilMs) - 7 * 7 * DAY_MS), untilMs, extraRepos, pushback: looksLikePushback });
    } catch (e) {
      metrics = { error: e.message };
    }
  }

  const L = [];
  L.push(`# CoS の振り返り ${localDay(untilMs)}`, '');
  L.push(`- 期間: ${fmtWhen(sinceMs)} 〜 ${fmtWhen(untilMs)}（${fmtDur(untilMs - sinceMs)}）`);
  L.push(`- リポジトリ: ${ctx.main}${ctx.sub ? `（サブディレクトリ ${ctx.sub}/ の CoS）` : ''}`);
  L.push(`- 下書きを作った時刻: ${fmtWhen(Date.now())}（cos retro collect）`, '');
  L.push('<!-- 「材料」は cos retro collect が機械的に集めたもの（判断は入っていない）。「振り返り」と「改善案」を CoS が書き、', '改善案はユーザーに差分で見せて採否をもらう。終わったら cos retro done。 -->', '');
  L.push('## 材料', '', `### 依頼（${rows.length} 件）`, '');
  if (rows.length) {
    L.push('| ID | 題 | 課題 | モデル | 場所 | 依頼書 | 追加の指示 | 質問で停止 | 承認待ち | 完了まで | 片付けまで | 片付け方 | 成功の条件 | 結果 |');
    L.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const x of rows) {
      const g = goalCells(x.w);
      L.push(`| ${cell(x.w.id)} | ${cell(x.w.title)} | ${cell(linkLabel(x.w) ?? 'なし')} | ${cell(x.w.model ?? '既定')} | ${x.w.where} | ${x.chars === null ? '?' : `${x.chars}字/${x.lines}行`} | ${x.st.sends} | ${x.st.questions} | ${x.st.blocked} | ${x.toDone === null ? '-' : fmtDur(x.toDone)} | ${x.toClose === null ? '-' : fmtDur(x.toClose)} | ${x.how} | ${cell(g.goal)} | ${cell(g.result)} |`);
    }
    L.push('');
    {
      const linked = rows.filter((x) => x.w.issue).length;
      const reactive = rows.filter((x) => !x.w.issue && x.w.reactive).length;
      L.push(`- 課題: 課題に紐づけた ${linked} 件・受け身（--reactive）${reactive} 件・課題なしで始めた ${rows.length - linked - reactive} 件${ctx.cfg.issueLists.length ? '' : '（この CoS には issueLists が無い＝関所なし）'}。`);
      L.push('  - 課題なし＝関所（issueLists）が無かったときに立てた依頼。CoS が作業セッションを立てずに自分でした能動的な仕事はここに出ない＝会話から拾う。');
    }
    L.push('- 依頼書＝CoS が書いた部分（前置き・リポジトリの決まりを除く）。追加の指示＝`cos send` の回数（質問への答えも含む）。');
    L.push('- 質問で停止＝報告書が「質問」の状態でターンが終わった回数。承認待ち＝承認や質問の画面で止まった回数。');
    L.push('- 完了まで＝立ててから、報告書が初めて「完了」でターンを終えるまで。片付けまで＝立ててから `cos close` まで。');
    L.push('');
    for (const [k, xs] of byModel) {
      const md = median(xs.map((x) => x.toDone));
      L.push(`- モデル ${k}: ${xs.length} 件・追加の指示 計 ${sum(xs, (x) => x.st.sends)}・質問で停止 計 ${sum(xs, (x) => x.st.questions)}・完了まで 中央値 ${md === null ? '-' : fmtDur(md)}`);
    }
  } else L.push('- なし');
  const late = lateOutcomes(Object.values(led.workers), sinceMs, untilMs);
  if (late.length) {
    L.push('', `### 前に片付けた依頼の結果（${late.length} 件）`, '');
    L.push('<!-- 期間より前に片付けた依頼のうち、期間中に結果（cos outcome）を書いたか、確かめる日が来て結果がまだのもの。上の件数と数字には入れていない。 -->');
    L.push('| ID | 題 | 成功の条件 | 結果 |', '| --- | --- | --- | --- |');
    for (const w of late) {
      const g = goalCells(w);
      L.push(`| ${cell(w.id)} | ${cell(w.title)} | ${cell(g.goal)} | ${cell(g.result)} |`);
    }
  }
  L.push('', '### 仕事量の目安（週ごと・cos metrics）', '');
  L.push('<!-- 成果（PR・issue・コミット・受け箱で片付け）・ユーザーの手間（発言・手を動かした時間）・並列度・トークン。比は目安で、PR の数はリポジトリの段階で大きく揺れる。 -->');
  if (!metrics) L.push('- 入れていません（COS_METRICS=0）');
  else if (metrics.error) L.push(`- 集められませんでした: ${metrics.error}`);
  else L.push(...metricsMarkdown(metrics));
  L.push('', '### これまでの改善案（同じ案を繰り返さない）', '');
  L.push(...(past.length ? past : ['- なし（最初の振り返り）']));
  L.push('', `### ユーザーの発言（${utter.length} 件＝CoS の会話 ${talkN}・受け箱の指示 ${inboxMsgs.length}・★ は訂正や問い直しらしいもの ${stars} 件＝会話 ${talkStars}・受け箱 ${inboxStars}）`, '');
  L.push('<!-- ユーザーが打った発言だけ（ツールの出力・作業セッションの画面・他のセッションからのメッセージは入れていない）。[受け箱] は受け箱の画面からこの CoS 宛てに書いた指示。 -->');
  for (const s of sessions) {
    const what = !s.file ? '会話ログが見つかりません' : s.old ? '期間より前のログ（読んでいない）' : `${s.n} 件${s.bad ? `・読めない行 ${s.bad}` : ''}`;
    L.push(`- 会話 ${s.sid}: ${what}`);
  }
  if (!sessions.length) L.push('- CoS のセッションの記録がありません（cos chief の起動フックか、cos watch/spawn を打ったセッションが記録されます。--session で足せます）');
  L.push(`- 受け箱: ${inboxErr ? `読めません（${inboxErr}）` : `指示 ${inboxMsgs.length} 件・答え ${inboxAnswers.length} 件`}（${inboxDir()}）`);
  L.push('');
  for (const u of utter) L.push(utterItem(u, looksLikePushback(u.text)));
  L.push('', `### ユーザーの答え（受け箱・${inboxAnswers.length} 件・★ ${answerStars} 件）`, '');
  L.push('<!-- この CoS が出した要返事・確認依頼・やることに、ユーザーが一言を付けて答えたもの（選んだ選択肢は → の後）。 -->');
  if (inboxAnswers.length) {
    for (const u of inboxAnswers) {
      L.push(utterItem({ ...u, src: 'answer' }, looksLikePushback(u.text)));
      if (u.looked) L.push(`  - 聞く前に探した所: ${u.looked.replace(/\s*\n\s*/g, ' ').replace(/<!--/g, '＜!--').replace(/-->/g, '--＞')}`);
    }
  }
  else L.push('- なし');
  L.push('', `## ${EFFECT_HEADING}`, '');
  L.push(`<!-- 前回の振り返りで採用した案。[未確認] を ${EFFECTS.map((e) => `[${e}]`).join('／')} に書き換え、根拠（何を見てそう言えるか）を書く。`);
  L.push('[未確認] や根拠の無い案が残っていると cos retro done は断る。 -->');
  if (adopted.length) for (const l of adopted) L.push(`- [未確認] ${l}`, '  - 根拠: ');
  else L.push('- なし（前回に採用した案は無い）');
  L.push('', '## 振り返り', '');
  L.push('<!-- 良かったこと・悪かったこと。材料のどの数字・どの発言からそう言えるかを添える。観点:');
  L.push('- 依頼書: 長さと手戻り（追加の指示）・質問の回数。質問の中身は依頼書で先に決められたか。');
  L.push('- 聞く／聞かない: ★の発言はどの判断の結果か（聞かずに進めた・聞きすぎた・推測で書いた）。');
  L.push('- 自分でやる／投げる: CoS が自分で調べ込んで文脈を使った場面・投げるのが遅れた場面（一次トリアージの線引き）。');
  L.push('- モデルの割り振り: モデルごとの往復・手戻り・所要。軽いモデルに回せた依頼・回して手戻りした依頼。');
  L.push('-->', '', '## 改善案', '');
  L.push('<!-- 1案ずつ次の形で書く（ユーザーに見せる前は [未定]）:');
  L.push('- [未定] <対象のファイル>: <何を変えるか一言>');
  L.push('  - 材料: <どの数字・どの発言から>');
  L.push('  - 差分: ```diff で');
  L.push('ユーザーの答えで [採用]／[却下]／[保留] に書き換え、却下・保留は同じ行の末尾に「— 理由」を足す。');
  L.push('「これまでの改善案」で却下・保留になった案は、状況が変わったと言えるときだけ出し直す（何が変わったかを書く）。');
  L.push('案が無ければ「- なし」と書く。[未定] が残っていると cos retro done は断る。 -->', '');

  mkdirSync(dirname(out), { recursive: true });
  writeAtomic(out, `${L.join('\n')}\n`);
  updateRetro(ctx, (x) => {
    x.draft = out;
    x.draftEffects = adopted.length; // cos retro done が、効きの節から案が消えていないかを見る
  });
  logEvent(ctx, { kind: 'retro-collect', file: out, requests: rows.length, utterances: utter.length, inboxMessages: inboxMsgs.length, inboxAnswers: inboxAnswers.length });

  console.log(`振り返りの下書きを作りました: ${out}`);
  console.log(`  期間 ${fmtWhen(sinceMs)} 〜 ${fmtWhen(untilMs)}`);
  console.log(`  依頼 ${rows.length} 件（追加の指示 計 ${sum(rows, (x) => x.st.sends)}・質問で停止 計 ${sum(rows, (x) => x.st.questions)}）`);
  console.log(`  ユーザーの発言 ${utter.length} 件（★ ${stars} 件）＝会話 ${talkN} 件（★ ${talkStars}）・受け箱の指示 ${inboxMsgs.length} 件（★ ${inboxStars}）・CoS の会話 ${sessions.length} 本（見つからない ${sessions.filter((s) => !s.file).length} 本）`);
  console.log(`  ユーザーの答え（受け箱・一言つき）${inboxAnswers.length} 件（★ ${answerStars} 件）${inboxErr ? `・受け箱が読めません: ${inboxErr}` : ''}`);
  console.log(`  これまでの改善案 ${past.length} 件・効いたかを書く案（前回に採用）${adopted.length} 件`);
  console.log('中身（会話の本文を含む）はファイルで読んでください。会話に貼り込まない。');
}

function retroDone(argv) {
  const { opt } = parseArgs(argv, []);
  const ctx = repoCtx();
  const r = peekRetro(ctx);
  const file = opt.file ? resolve(opt.file) : r.draft;
  if (!file) die('書きかけの振り返りがありません（cos retro collect で下書きを作るか、--file で記録を指す）');
  if (!existsSync(file)) die(`記録がありません: ${file}`);
  const chk = checkRecord(readFileSync(file, 'utf8'), { effects: file === r.draft ? r.draftEffects ?? 0 : 0 });
  if (!chk.ok) die(`${file}: ${chk.reason}`);
  const to = now();
  updateRetro(ctx, (x) => {
    x.history = [...(x.history ?? []), { from: x.since, to, file, tally: chk.tally, effects: chk.effects }];
    x.since = to;
    x.notifiedAt = null;
    x.draft = null;
    delete x.draftEffects;
  });
  logEvent(ctx, { kind: 'retro-done', file, tally: chk.tally, effects: chk.effects });
  console.log(`振り返りを締めました（採用 ${chk.tally.採用}・却下 ${chk.tally.却下}・保留 ${chk.tally.保留}${Object.values(chk.effects).some(Boolean) ? `／前に採用した案: ${EFFECTS.map((e) => `${e} ${chk.effects[e]}`).join('・')}` : ''}）。次の期限は ${fmtWhen(Date.parse(to) + ctx.cfg.retroIntervalDays * DAY_MS)}。`);
}

// `cos root`: この場所の CoS のディレクトリ（cos.json のあるディレクトリ・無ければ git の最上位）を出す。
// --sub は最上位からの相対（最上位の CoS なら空行）。chief.sh が起動する場所と名前を決めるのに使う。
// ---- ユーザーの質問への回答を、読んだと確かめるまで追う（cos answer）----
// 途中で答えた回答は、そのあとの報告に押し流されてユーザーの目に入らないことがある。
// CoS が答えたら `cos answer add` で登録し、ユーザーが読んだと言うまで「読んでほしい回答」に並べる。
// Stop フック（`cos answer hook`）が、報告（「読んでほしい回答」か「返事を待っているもの」の見出しがある）の「読んでほしい回答」に未確認の回答の ID が
// 載っていなければ1回だけ止める＝文章の決まりでなく機械で忘れを止める。
function readAnswers(ctx) {
  if (!existsSync(ctx.answersFile)) return { version: 1, next: 1, items: [] };
  return JSON.parse(readFileSync(ctx.answersFile, 'utf8'));
}

function updateAnswers(ctx, fn) {
  return withLock(ctx, () => {
    const a = readAnswers(ctx);
    const out = fn(a);
    writeAtomic(ctx.answersFile, `${JSON.stringify(a, null, 2)}\n`);
    return out;
  });
}

// 締め忘れの印（<状態の置き場所>/unclosed.json）。notified: 見張りが unclosed を出した指示（id → 出した時の since）、
// hookBlocked: Stop フックが締め忘れで止めた指示（id → 時刻）。壊れていたら空とみなす（知らせが1回多く出るだけ）。
function readUnclosedState(ctx) {
  const file = join(ctx.dir, 'unclosed.json');
  let st = {};
  try { if (existsSync(file)) st = JSON.parse(readFileSync(file, 'utf8')) || {}; } catch { st = {}; }
  return { notified: st.notified && typeof st.notified === 'object' ? st.notified : {}, hookBlocked: st.hookBlocked && typeof st.hookBlocked === 'object' ? st.hookBlocked : {} };
}

function updateUnclosedState(ctx, fn) {
  return withLock(ctx, () => {
    const st = readUnclosedState(ctx);
    const out = fn(st);
    writeAtomic(join(ctx.dir, 'unclosed.json'), `${JSON.stringify(st, null, 2)}\n`);
    return out;
  });
}

function pendingAnswers(ctx) {
  return readAnswers(ctx).items.filter((x) => !x.readAt);
}

function answersLine(ctx) {
  const p = pendingAnswers(ctx);
  if (p.length === 0) return null;
  return `読んだか確かめていない回答: ${p.length} 件（${p.map((x) => `[${x.id}] ${x.question}`).join('／')}）＝報告の「読んでほしい回答」に並べ、読んだと言われたら cos answer read <ID>`;
}

// 最後のユーザーの発言（ツールの結果・差し込みを除く）より後の、assistant の文を全部つなぐ。
function lastTurnAssistantText(lines) {
  return lastTurnAssistantTexts(lines).join('\n');
}

// 同じく、assistant の記録ごとの文の並び（空の記録は除く）。最後の要素が、そのターンで最後に出した文。
// ターンの区切り: promptId（Stop フックの入力の prompt_id）があれば、user の記録の promptId が同じあいだの assistant の文だけ。
// 無い・会話ログに見つからない（前の版の Claude Code）ときは、人の発言か、ターンを始めた記録（turnPromptId がある＝
// 裏のコマンドの終わりの知らせ <task-notification> など）で区切る。人の発言だけで区切ると、知らせで始まったターンに
// 前のターンの文が残り、前のターンの「進めているもの」を読んで止めた（12/5〜12/6 に3回）。
export function lastTurnAssistantTexts(lines, promptId = null) {
  const recs = [];
  for (const line of lines) {
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (rec && !rec.isSidechain) recs.push(rec);
  }
  const byPrompt = promptId && recs.some((r) => r.type === 'user' && r.promptId === promptId);
  let texts = [];
  let cur = null;
  for (const rec of recs) {
    const content = rec.message?.content;
    if (rec.type === 'user') {
      if (byPrompt) {
        if (rec.promptId) cur = rec.promptId;
        continue;
      }
      if (rec.isMeta) continue;
      const isHuman = typeof content === 'string'
        ? !content.startsWith('<')
        : Array.isArray(content) && !content.some((c) => c?.type === 'tool_result')
          && content.some((c) => c?.type === 'text' && !String(c.text).startsWith('<'));
      if (isHuman || rec.turnPromptId) texts = [];
      continue;
    }
    if (byPrompt && cur !== promptId) continue;
    if (rec.type === 'assistant' && Array.isArray(content)) {
      const t = content.filter((c) => c?.type === 'text' && c.text).map((c) => c.text);
      if (t.some((x) => x.trim())) texts.push(t.join('\n'));
    }
  }
  return texts;
}

// Stop フックの入力の last_assistant_message（このターンの最後の文）を、会話ログから読んだ文の並びの最後に足す。
// フックが走る時点では、最後の文がまだ会話ログに書き込まれていないことがある（12/5 の記録: 最後の文の行は、
// フックの止めた記録より前の時刻なのに、フックは一つ前の文を読んでいた）。同じ文がもう最後にあれば足さない。
export function withLastMessage(texts, lastMessage) {
  if (typeof lastMessage !== 'string' || !lastMessage.trim()) return texts;
  if (texts.length && texts[texts.length - 1].trim() === lastMessage.trim()) return texts;
  return [...texts, lastMessage];
}

// ---- 「進めているもの」の各項目に、実際に動いているものの印を求める（同じ Stop フックで見る）----
// ある CoS が一度も始めていない確認を、報告のたびに3時間「進めているもの」に書き写し続けた。誰も動いていない
// 項目を、ユーザーは進んでいると受け取る。報告の最後の文に「進めているもの」の見出しがあれば、その下の箇条書きを
// 1項目ずつ見て、次の印のどれも無い項目があれば止める。
// - 動いている裏のコマンドの ID（b＋英数字8文字。tasks/<ID>.output があり、終わっても止められてもいない）
// - 台帳にある、閉じていない作業セッションの ID
// - #番号（PR / Issue。CI 待ちなどは GitHub と見張りが動いているので、ここまでは確かめない）
// - ユーザー以外のほかの人が動いている印（「〇〇さんから」「〇〇さんの返事」「〇〇さん待ち」）。名前が出るだけでは通さない
// - 受け箱にまだ未対応で出ている項目（要返事・確認依頼・やること）の id（20261126-1332-main-a3f の形）
// ユーザーの番の項目（ユーザーの操作・返事・判断を待っている）は、ほかの印があっても止める。受け箱が「あなたの番は無い」と
// 言うのに、会話の「進めているもの」が「あなたを待っている」と言うと、ユーザーはどちらを信じればよいか分からない。
// ユーザーの番は受け箱（cos todo / cos ask）に出して、「進めているもの」からは消す。
// 報告の見出しの行（「## 〇〇」「**〇〇**」「**〇〇：**」「### 📌 〇〇」「〇〇（2件）：」など）。見出しでない行の中の語は読まない。
const headingRe = (word) => new RegExp(`^\\s*(?:#{1,6}\\s*|\\*\\*)?(?:\\p{Extended_Pictographic}\\uFE0F?\\s*)?${word}(?:[（(][^）)]*[）)])?\\s*[:：]?\\s*(?:\\*\\*)?\\s*[:：]?\\s*$`, 'u');
const PROGRESS_HEADING = headingRe('進めているもの');
const PENDING_HEADING = headingRe('返事を待っているもの');
const ANSWER_HEADING = headingRe('読んでほしい回答');
const REPORT_HEADINGS = [PROGRESS_HEADING, PENDING_HEADING, ANSWER_HEADING];
const PROGRESS_BULLET = /^(?:[-*+・]|\d+[.)])\s+/;
const BG_ID_RE = /(?<![0-9A-Za-z])(b[0-9a-z]{8})(?![0-9A-Za-z])/g;
const ISSUE_RE = /(?<![0-9A-Za-z&])#\d+(?![0-9A-Za-z])/;
const PERSON_RE = /([々〇一-龥ァ-ヶー]{1,8})さん(?:が|から|の返事|の作業|の確認|待ち|に[^。\n]{0,30}?(?:もら|いただ|頼|お願い))/g;
const INBOX_ID_RE = /(?<![0-9A-Za-z-])(\d{8}-\d{4}-[a-z0-9](?:[a-z0-9-]*[a-z0-9])?-[0-9a-f]{3})(?![0-9A-Za-z-])/g;
// ユーザー本人を名指しして待つ言い回し（ほかの人の名前があっても止める）。
const USER_TURN_RES = [
  /(?:ユーザー|ご自身|ご本人)(?:さん|様)?(?:が|から)[^。\n]{0,40}?(?:待|たら|れば|次第|しだい)/,
  /(?:ユーザー|ご自身|ご本人)(?:さん|様)?に[^。\n]{0,40}?(?:もら|いただ|頼|お願い)/,
  /(?:ユーザー|ご自身|ご本人)(?:さん|様)?の(?:返事|返答|回答|判断|確認|操作|作業|承認|了承|許可|OK|ok|入力|実行|手|決定|指示|選択|ログイン|解錠)[^。\n]{0,10}?(?:待|次第|しだい)/,
  /あなた(?:が|の|に|から|を)/,
  /(?:^|[^0-9A-Za-z])`?[!！]`?\s*(?:で|から)\s*(?:実行|打|叩|流|走)/,
  /`[!！]\s*[^`\n]+`\s*(?:で|を|と)/,
];
// 誰かに頼む言い回し。頼む相手が書いていなければユーザーとみなす（「〇〇さんに」「先方に」があれば通す）。
const ASK_TURN_RES = [
  /[てで](?:もらう|いただく)(?:の|こと)?(?:を|が)?待/,
  /[てで](?:もらえ|いただけ)(?:れば|たら|次第|しだい)/,
  /[てで](?:もら|いただ)い?次第/,
  /ご(?:返事|返答|回答|判断|確認|承認|対応)(?:を|が)?(?:待|いただ|ください|お願い)/,
  /[てで]ください|お願いします/,
];
const OTHER_PARTY_RE = /先方|相手方|レビュアー|チーム|担当者|ほかの人|他の人/;

// 「進めているもの」の見出しの下の箇条書きを、子の行も含めて1項目ずつ返す。
// 次の見出しか、箇条書きでない段落で終わる。続けて別の「進めているもの」があれば読み直す。
export function progressItems(text) {
  const items = [];
  let cur = null;
  let inside = false;
  for (const line of String(text).split(/\r?\n/)) {
    if (!inside) {
      if (PROGRESS_HEADING.test(line)) inside = true;
      continue;
    }
    if (!line.trim()) continue;
    if (PROGRESS_BULLET.test(line)) {
      cur = [line.trim()];
      items.push(cur);
    } else if ((line[0] === ' ' || line[0] === '\t') && cur) {
      cur.push(line.trim());
    } else {
      inside = PROGRESS_HEADING.test(line);
      cur = null;
    }
  }
  return items.map((i) => i.join('\n'));
}

// ユーザー以外の人（「〇〇さん」。「ユーザーさん」は除く・先方・チームなど）が書いてあるか。
function otherPartyIn(item) {
  if (OTHER_PARTY_RE.test(item)) return true;
  return [...item.matchAll(/([\u3005\u3007\u4e00-\u9fa5\u30a1-\u30f6\u30fc]{1,8})さん/g)].some((m) => !m[1].endsWith('ユーザー'));
}

// 項目がユーザーの番（ユーザーの操作・返事・判断を待っている）と読めたら、当たった言い回しを返す。読めなければ null。
export function userTurnPhrase(item) {
  for (const re of USER_TURN_RES) {
    const m = item.match(re);
    if (m) return m[0].trim();
  }
  if (otherPartyIn(item)) return null;
  for (const re of ASK_TURN_RES) {
    const m = item.match(re);
    if (m) return m[0];
  }
  return null;
}

// 項目に印があるか。isLiveBg(ID) は裏のコマンドがまだ動いているか、workers は閉じていない作業セッションの ID。
export function hasProgressAnchor(item, isLiveBg, workers) {
  if (ISSUE_RE.test(item)) return true;
  if ([...item.matchAll(PERSON_RE)].some((m) => !m[1].endsWith('ユーザー'))) return true;
  for (const m of item.matchAll(BG_ID_RE)) if (isLiveBg(m[1])) return true;
  return workers.some((w) => w && idMentioned(item, w));
}

// 項目の判定。{ kind: 'user'（ユーザーの番）| 'none'（印が無い）, phrase, stale（未対応で見つからない受け箱の id） } か、通すなら null。
// 受け箱に未対応で出ている項目の id があれば通す（ユーザーには受け箱で見えている＝食い違わない）。
// isOpenInbox(id) は、この CoS の受け箱に未対応の要返事・確認依頼・やることとしてあるか。
export function progressItemProblem(item, isLiveBg, workers, isOpenInbox = () => false) {
  const ids = [...new Set([...item.matchAll(INBOX_ID_RE)].map((m) => m[1]))];
  if (ids.some((id) => isOpenInbox(id))) return null;
  const phrase = userTurnPhrase(item);
  if (phrase) return { kind: 'user', phrase, stale: ids };
  if (!hasProgressAnchor(item, isLiveBg, workers)) return { kind: 'none', phrase: null, stale: ids };
  return null;
}

// 見張り（cos watch）の項目か。見張りは常に張っているので「進めているもの」に書くものではなく、印の検査もしない
// （ユーザーの番の書き方の検査はする）。
// 「見張り」を含む項目か、この会話で cos watch を裏で走らせた ID（watchIds）を含む項目。張り直した見張りが、
// 溜まっていた出来事を拾ってすぐ終わると、ターンの終わりにはもう動いていない ID になり、それで止めていた。
export function isWatchItem(item, watchIds = new Set()) {
  if (item.includes('見張り')) return true;
  return [...item.matchAll(BG_ID_RE)].some((m) => watchIds.has(m[1]));
}

// 会話ログ（JSONL の行）から、cos watch を run_in_background で走らせた裏のコマンドの ID を集める。
export function watchBgIds(lines) {
  const uses = new Set();
  const ids = new Set();
  const watchCmd = /(?:^|[\s;&|/"'])cos(?:\.mjs)?["']?\s+watch(?![\w-])/;
  for (const line of lines) {
    if (!line.includes('watch') && !line.includes('in background')) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    const content = rec?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const c of content) {
      if (c?.type === 'tool_use' && c.input?.run_in_background && watchCmd.test(String(c.input.command ?? ''))) uses.add(c.id);
      if (c?.type === 'tool_result' && uses.has(c.tool_use_id)) {
        const t = typeof c.content === 'string' ? c.content : (Array.isArray(c.content) ? c.content.map((x) => x?.text ?? '').join('\n') : '');
        const m = t.match(/\bID:\s*(b[0-9a-z]{8})\b/);
        if (m) ids.add(m[1]);
      }
    }
  }
  return ids;
}

// 判定だけの純関数。止めるなら理由の文、通すなら null。watchIds は見張りの ID（isWatchItem。見張りの項目は見ない）。
export function progressHookDecision(text, isLiveBg, workers, isOpenInbox = () => false, watchIds = new Set()) {
  // 見張りの項目は印の検査だけ外す（ユーザーの番に読める書き方なら、見張りの項目でも止める）
  const probs = progressItems(text).map((i) => [i, progressItemProblem(i, isLiveBg, workers, isOpenInbox)])
    .filter(([i, p]) => p && !(p.kind === 'none' && isWatchItem(i, watchIds)));
  if (probs.length === 0) return null;
  const quote = (i, p) => `- 「${i.split('\n')[0].slice(0, 200)}」${p.phrase ? `（「${p.phrase}」がユーザーの番に読めます）` : ''}`
    + (p.stale.length ? `（受け箱の ${p.stale.join('・')} は、未対応の項目として見つかりません）` : '');
  const out = [];
  const user = probs.filter(([, p]) => p.kind === 'user');
  const none = probs.filter(([, p]) => p.kind === 'none');
  if (user.length) {
    out.push(
      '「進めているもの」に、ユーザーの番の項目（ユーザーの操作・返事・判断を待っているもの）があります。',
      ...user.map(([i, p]) => quote(i, p)),
      'ユーザーにしてほしい作業は `cos todo`、決めてほしいことは `cos ask` で受け箱に出し、「進めているもの」からは消してください'
        + '（同じ項目に動いている裏のコマンドや作業セッションがあれば、その部分だけ残す）。受け箱にもう出しているなら、その id（例 20261126-1332-main-a3f）を書けば通します。',
      'なぜ駄目か: 受け箱は「あなたの番は無い」と言い、会話は「あなたを待っている」と言うことになり、ユーザーはどちらを信じればよいか分かりません。',
    );
  }
  if (none.length) {
    if (out.length) out.push('');
    out.push(
      '「進めているもの」に、実際に動いているものの印が無い項目があります。',
      ...none.map(([i, p]) => quote(i, p)),
      '各項目は、実際に始めて裏のコマンドの ID を書く・作業セッションを立てる・ユーザーの番なら受け箱に出す（cos todo / cos ask）・消す、のどれかにしてください。'
        + '印として認めるのは、動いている裏のコマンドの ID（b＋英数字8文字）・台帳にある閉じていない作業セッションの ID・#番号・'
        + '「〇〇さんから」のようにユーザー以外のほかの人が動いている書き方・受け箱に未対応で出ている項目の id です。',
      'なぜ駄目か: 書き写しているだけで誰も動いていない項目を、ユーザーが進んでいると誤解します（一度も始めていない確認を、3時間載せ続けたことがある）。',
    );
  }
  return out.join('\n');
}

// ---- 未確認の回答は「読んでほしい回答」に並べる（cos answer hook）----
// 回答は、ユーザーの判断・作業が要る「返事を待っているもの」とは別の見出しに並べる。返事の要らない回答が
// 返事待ちに混ざると、ユーザーは自分の番なのかどうかを読み分けられない（「返事を待ってるのか、待ってないのか」）。

// 節を終える行か。# の見出し・報告の見出し・太字だけの行（「**補足**」）。ただし太字だけの行でも、
// 番号か [ で始まるもの（「**86. 設計**」「**[A1] …**」）は項目とみなして節を終えない。
function endsSection(line) {
  if (/^\s*#{1,6}\s/.test(line) || REPORT_HEADINGS.some((h) => h.test(line))) return true;
  const m = line.match(/^\s*\*\*([^*]+)\*\*\s*[:：]?\s*$/);
  return Boolean(m) && !/^\s*(?:\d|\[)/.test(m[1]);
}

// 見出し（headingRe に合う行）の下の本文を、次の見出し（endsSection）まで返す。見出しが何度あれば全部つなぐ。
export function sectionText(text, heading) {
  const out = [];
  let inside = false;
  for (const line of String(text).split(/\r?\n/)) {
    if (heading.test(line)) { inside = true; continue; }
    if (endsSection(line)) { inside = false; continue; }
    if (inside) out.push(line);
  }
  return out.join('\n');
}

// 判定だけの純関数（自己テスト用）。止めるなら理由の文、通すなら null。
// texts はターンの assistant の文を記録ごとに並べたもの（文字列1つでもよい）。報告（「読んでほしい回答」か
// 「返事を待っているもの」の見出しがある文）のうち最後のものだけを見る＝前の文に並べても、最後の報告から落ちたら止める。
// 報告の無いターン（張り直しだけ等）は止めない。
const isReport = (t) => String(t).split(/\r?\n/).some((l) => ANSWER_HEADING.test(l) || PENDING_HEADING.test(l));
function answerHookDecision(texts, pending) {
  if (pending.length === 0) return null;
  const report = [].concat(texts).filter(isReport).at(-1);
  if (report === undefined) return null;
  const listed = sectionText(report, ANSWER_HEADING);
  const missing = pending.filter((x) => !listed.includes(`[${x.id}]`));
  if (missing.length === 0) return null;
  return [
    'ユーザーが読んだと確かめていない回答があります。「読んでほしい回答」の見出しの下に、次の回答を ID 付きで並べ直してください（答えの要点を1〜2行）。「返事を待っているもの」には入れません（ユーザーの判断・作業が要る項目だけの見出しです）。',
    ...missing.map((x) => `- [${x.id}] ${x.question}${x.answer ? `（答え: ${x.answer}）` : ''}`),
    'ユーザーが読んだと言ったら `cos answer read <ID>`。もう要らない回答なら `cos answer read <ID> --note 理由`。',
  ].join('\n');
}

// ---- 「返事を待っているもの」に作業中の項目を並べない（同じ Stop フックで見る）----
// 作業セッションや裏のコマンドが動いている項目を返事待ちに並べると、ユーザーは自分の番だと受け取る（2回あった）。
// 項目は箇条書きか、行頭の太字（「**86. 設計**」「**設計:** …」）で始まる。続きは、字下げした行か、空行を挟まずに続く行。
// 空行のあとの、項目の始まりでも字下げでもない段落（「cos watch を張り直しました」）で一覧は終わる。
const PENDING_ITEM_START = /^(?:[-*+・]|\d+[.)])\s+|^\*\*/;
export function pendingItems(text) {
  const items = [];
  let cur = null;
  let blank = false;
  for (const line of sectionText(text, PENDING_HEADING).split('\n')) {
    if (!line.trim()) { blank = true; continue; }
    if (PENDING_ITEM_START.test(line)) {
      cur = [line.trim()];
      items.push(cur);
    } else if (cur && (!blank || line[0] === ' ' || line[0] === '\t')) {
      cur.push(line.trim());
    } else {
      cur = null;
    }
    blank = false;
  }
  return items.map((i) => i.join('\n'));
}

// 項目に、動いているものの印（動いている裏のコマンドの ID・作業中の作業セッションの ID）があれば、その印を返す。
// moving は作業中の作業セッションの ID（報告書が「質問」「完了」「中断」のものは入れない＝その質問を返事待ちに載せるのは正しい）。
export function liveAnchorIn(item, isLiveBg, moving) {
  for (const m of item.matchAll(BG_ID_RE)) if (isLiveBg(m[1])) return m[1];
  for (const w of moving) if (w && idMentioned(item, w)) return w;
  return null;
}

function idMentioned(item, id) {
  const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![0-9A-Za-z_-])${esc}(?![0-9A-Za-z_-])`).test(item);
}

// 判定だけの純関数。止めるなら理由の文、通すなら null。
export function pendingHookDecision(text, isLiveBg, moving) {
  const bad = pendingItems(text).map((i) => [i, liveAnchorIn(i, isLiveBg, moving)]).filter(([, a]) => a);
  if (bad.length === 0) return null;
  return [
    '「返事を待っているもの」に、作業中の項目があります。「進めているもの」へ移してください（ユーザーの判断・作業が要る項目だけを返事待ちに残す）。',
    ...bad.map(([i, a]) => `- 「${i.split('\n')[0].slice(0, 200)}」（${a} が動いています）`),
    'なぜ駄目か: 作業中の項目が返事待ちにあると、ユーザーは自分の番だと受け取り、返事を待っているのかいないのか読み分けられません（2回あった）。',
  ].join('\n');
}

// 検査の理由を1つにまとめる（両方 null なら null）。
export function stopHookReason(...reasons) {
  const r = reasons.filter(Boolean);
  return r.length ? r.join('\n\n') : null;
}

// ---- 片付けたのに元の指示を締めていない（同じ Stop フックで見る）----
// cos close・cos land・見張りの auto-closed は、片付けた作業セッションの元の指示が締まっていなければ、出力の最後に
// unclosedNoticeLine の1行を出す。そのターンの記録（ツールの結果・ターンを始めた知らせ）にこの行があるのに、ターンの終わりまでに
// そのスレッドが締まらず、続き（ask・review・todo・tell・brief の項目か、閉じていない作業セッション）も出ていなければ1回止める。
// 文章の約束（「片付けと同じターンで締めます」）では再発した（「CoS の番」8件のうち6件が締め忘れだった）。

// 最後のターンの記録（user・assistant とも。ターンを始めた記録を含む）。区切り方は lastTurnAssistantTexts と同じ。
export function lastTurnRecords(lines, promptId = null) {
  const recs = [];
  for (const line of lines) {
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (rec && !rec.isSidechain) recs.push(rec);
  }
  const byPrompt = promptId && recs.some((r) => r.type === 'user' && r.promptId === promptId);
  let out = [];
  let cur = null;
  for (const rec of recs) {
    const content = rec.message?.content;
    if (rec.type === 'user') {
      if (byPrompt) {
        if (rec.promptId) cur = rec.promptId;
        if (cur === promptId) out.push(rec);
        continue;
      }
      if (!rec.isMeta) {
        const isHuman = typeof content === 'string'
          ? !content.startsWith('<')
          : Array.isArray(content) && !content.some((c) => c?.type === 'tool_result')
            && content.some((c) => c?.type === 'text' && !String(c.text).startsWith('<'));
        if (isHuman || rec.turnPromptId) out = [];
      }
      out.push(rec);
      continue;
    }
    if (byPrompt && cur !== promptId) continue;
    out.push(rec);
  }
  return out;
}

// ターンの user の記録（ツールの結果・ターンを始めた知らせ）にある締め忘れの知らせの指示 id（重複なし・出た順）。assistant の文は見ない。
export function turnUnclosedNotices(recs) {
  const strs = [];
  const walk = (x) => {
    if (typeof x === 'string') strs.push(x);
    else if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') Object.values(x).forEach(walk);
  };
  for (const r of recs) if (r.type === 'user') walk(r.message?.content);
  const ids = [];
  for (const t of strs) for (const m of t.matchAll(UNCLOSED_NOTICE_RE)) if (!ids.includes(m[1])) ids.push(m[1]);
  return ids;
}

// ターンの始まりの時刻（最初の記録の timestamp）。分からなければ null。
export function turnStartMs(recs) {
  const t = Date.parse(recs.find((r) => r.timestamp)?.timestamp ?? '');
  return Number.isFinite(t) ? t : null;
}

const CONTINUE_KINDS = ['ask', 'review', 'todo', 'tell', 'brief', 'evening'];
// 判定だけの純関数。ids は知らせの出た指示、items は受け箱の全項目、workers は台帳の作業セッション（配列）、
// sinceMs はターンの始まり（null なら 0＝スレッドに CoS の項目が1つでもあれば通す）、blocked はこのフックで止め済みの指示（id → 時刻）。
// 止めるなら { reason, ids }、通すなら null。
export function unclosedHookDecision({ ids, items, workers, sinceMs = null, blocked = {} }) {
  const since = sinceMs ?? 0;
  const left = [];
  for (const id of ids) {
    if (blocked[id]) continue; // 同じスレッドで二度止めない
    const t = unclosedThread(items, id);
    if (!t) continue; // 締まった（締めの報告・今朝のまとめ）か、未対応の項目がある
    if (blocked[t.id]) continue;
    const moved = items.some((x) => x.replyTo === t.id && CONTINUE_KINDS.includes(x.kind) && x.status !== 'withdrawn' && Date.parse(x.createdAt) >= since)
      || workers.some((w) => w && w.replyTo === t.id && w.state !== 'closed');
    if (!moved && !left.some((x) => x.id === t.id)) left.push(t);
  }
  if (left.length === 0) return null;
  return {
    ids: left.map((t) => t.id),
    reason: [
      'このターンで片付けた作業セッションの元の指示が、まだ締まっていません:',
      ...left.map((t) => `- 指示 ${t.id}「${t.title}」`),
      '終わったなら `cos tell --reply-to <id> --closes` で締めの報告を出す。続くなら続き（cos ask・review・todo・tell --reply-to <id>、cos spawn --reply-to <id>）を出す。止めている理由があるなら、それを `cos tell --reply-to <id>` で伝える。',
      'なぜ: 締めの報告が無いと、受け箱の画面はそのスレッドを「CoS の番」のまま出し続け、ユーザーは CoS が止めていると受け取ります（「CoS の番」8件のうち6件が締め忘れだった）。このスレッドではもう止めません。',
    ].join('\n'),
  };
}

// 「進めているもの」「返事を待っているもの」の検査をするセッションか。`cos chief` で起動した CoS だけ（作業セッション・普通のセッションは止めない）。
export function progressCheckApplies(env) {
  return env.COS_CHIEF === '1' && !env.COS_WORKER_ID;
}

// Stop フックの判定（配線ごと純関数）。止めるなら block の理由の文、通すなら null。
// texts はターンの assistant の文を記録ごとに並べたもの。未確認の回答はターン全体の文から、「進めているもの」
// 「返事を待っているもの」は最後の文から探す。pending・isLiveBg・workers・moving は読めなかったら null（その検査だけ飛ばす）。
// workers は閉じていない作業セッション、moving はそのうち作業中のもの（movingWorkerIds）。
// isOpenInbox はこの CoS の受け箱に未対応で出ている項目か（読めなかったら null＝受け箱の id では通さない）。
// watchIds はこの会話で cos watch を裏で走らせた ID（watchBgIds）。
// unclosedReason は締め忘れの検査（unclosedHookDecision）の理由（無ければ null）。
export function stopHookDecision({ env, input, texts, pending, isLiveBg, workers, moving, isOpenInbox = null, watchIds = new Set(), unclosedReason = null }) {
  if (input.stop_hook_active) return null; // このフックで止めた続きの Stop＝1ターンに1回まで
  const answerReason = pending?.length ? answerHookDecision(texts, pending) : null;
  const progressReason = progressCheckApplies(env) && texts.length && isLiveBg && workers
    ? progressHookDecision(texts[texts.length - 1], isLiveBg, workers, isOpenInbox ?? (() => false), watchIds)
    : null;
  const pendingReason = progressCheckApplies(env) && texts.length && isLiveBg && moving
    ? pendingHookDecision(texts[texts.length - 1], isLiveBg, moving)
    : null;
  const reason = stopHookReason(answerReason, progressReason, pendingReason, progressCheckApplies(env) ? unclosedReason : null);
  return reason ? `${reason}\n（この Stop フックは同じターンで1回だけ止めます）` : null;
}

// 裏のコマンドの出力の置き場所（<tmp>/claude-<uid>/<project>/<session>/tasks）。
// 会話ログの置き場所と tmp 側のプロジェクト名が違うことがあるので、見つからなければセッションで探す。
export function bgTasksDirs(transcript, session, env = process.env, uid = process.getuid?.() ?? 0) {
  const root = join(env.CLAUDE_CODE_TMPDIR || '/tmp', `claude-${uid}`);
  const first = join(root, basename(dirname(transcript)), session, 'tasks');
  if (existsSync(first)) return [first];
  try {
    return readdirSync(root).map((p) => join(root, p, session, 'tasks')).filter((d) => existsSync(d));
  } catch {
    return [];
  }
}

// 裏のコマンドがまだ動いているか。終わると最後の行が「[exited with code N]」、止める（KillShell）と「[killed]」になる。
// sinceMs（今の Claude Code のプロセスが起動した時刻）より前に作られた出力は、動いていないとみなす。
// `claude --resume` は同じセッション ID を使うので、前のプロセスと一緒に死んで終わりの印を残さなかった
// 出力が同じ tasks に残り、印が無いまま「動いている」に見えるため。sinceMs が null なら作られた時刻は見ない。
export function liveBgIn(dirs, sinceMs = null) {
  return (id) => {
    for (const d of dirs) {
      const p = join(d, `${id}.output`);
      if (!existsSync(p)) continue;
      if (sinceMs != null) {
        const st = statSync(p);
        if ((st.birthtimeMs || st.mtimeMs) < sinceMs) return false;
      }
      const out = readFileSync(p, 'utf8');
      // 最後の行だけを見る（動き続けるコマンドが途中に子の「exited with code」を書いても死んだことにしない）
      const last = out.trimEnd().split('\n').pop();
      return !/^\[exited with code -?\d+\]$/.test(last) && last !== '[killed]';
    }
    return false;
  };
}

// このフックを呼んだ Claude Code のプロセスが起動した時刻（ミリ秒）。親をたどって claude を探す。分からなければ null。
// ps の lstart は秒までなので、同じ秒に作られた出力を落とさないよう秒の頭に切り下げたまま使う。
function claudeStartMs() {
  try {
    let pid = process.ppid;
    for (let i = 0; i < 8 && pid > 1; i++) {
      const line = execFileSync('ps', ['-o', 'ppid=,lstart=,comm=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim();
      const m = line.match(/^(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/);
      if (!m) return null;
      if (/(^|\/)claude$/.test(m[3].trim())) {
        const t = Date.parse(m[2]);
        return Number.isFinite(t) ? t : null;
      }
      pid = Number(m[1]);
    }
  } catch { /* 分からなければ作られた時刻は見ない */ }
  return null;
}

// 台帳のうち閉じていない作業セッションの ID。
export function openWorkerIds(ledger) {
  return Object.entries(ledger?.workers || {})
    .filter(([, w]) => (w || {}).state !== 'closed')
    .map(([k, w]) => w?.id || k);
}

// 作業中の作業セッション（台帳で起動中・動いている、かつ報告書が「質問」「完了」「中断」でない）。
// 起動の画面で止まった・起動に失敗した・片付け中のもの、見張りが最後に承認・質問の画面（blocked）で見たものは入れない
// （その承認を返事待ちに載せるのは正しい）。reportStateOf(w) は報告書の状態。
export function movingWorkerIds(ledger, reportStateOf) {
  return Object.entries(ledger?.workers || {})
    .filter(([, w]) => w && (w.state === 'running' || w.state === 'starting'))
    .filter(([, w]) => w.lastSeen?.status !== 'blocked')
    .filter(([, w]) => !['質問', '完了', '中断'].includes(reportStateOf(w)))
    .map(([k, w]) => w.id || k);
}

function cmdAnswer(argv) {
  const [sub, ...rest] = argv;
  if (sub === 'hook') return answerHook();
  // add / read / list 以外は受け箱の項目の id＝CLI で返事をする（cos answer <id> <choice> [テキスト]）
  if (sub !== undefined && !['add', 'read', 'list'].includes(sub) && !sub.startsWith('--')) return inboxGuard(() => cmdInboxAnswer(argv));
  const ctx = repoCtx();
  if (sub === 'add') {
    const { pos, opt } = parseArgs(rest);
    const question = pos.join(' ').trim();
    if (!question) throw new UsageError('cos answer add "<質問の要約>" [--answer "<答えの要点>"]');
    const id = updateAnswers(ctx, (s) => {
      const id = `A${s.next++}`;
      s.items.push({ id, question, answer: opt.answer ?? null, answeredAt: now(), readAt: null });
      return id;
    });
    console.log(`登録しました: [${id}] ${question}＝読んだと言われるまで報告の「読んでほしい回答」に [${id}] 付きで並べる（「返事を待っているもの」には入れない・Stop フックが確かめる）`);
    return;
  }
  if (sub === 'read') {
    const { pos, opt } = parseArgs(rest, ['all']);
    const ids = opt.all ? pendingAnswers(ctx).map((x) => x.id) : pos;
    if (ids.length === 0) throw new UsageError('cos answer read <ID...> | --all [--note 理由]');
    const done = updateAnswers(ctx, (s) => {
      const hit = [];
      for (const id of ids) {
        const x = s.items.find((y) => y.id === id);
        if (!x) die(`回答 ${id} がありません（cos answer list）`);
        if (!x.readAt) { x.readAt = now(); if (opt.note) x.note = opt.note; hit.push(id); }
      }
      return hit;
    });
    console.log(done.length ? `読んだことにしました: ${done.join(' ')}` : '変わったものはありません');
    return;
  }
  if (sub === 'list' || sub === undefined) {
    const { opt } = parseArgs(rest, ['all', 'json']);
    const items = opt.all ? readAnswers(ctx).items : pendingAnswers(ctx);
    if (opt.json) { console.log(JSON.stringify(items, null, 2)); return; }
    if (items.length === 0) { console.log('読んだか確かめていない回答はありません'); return; }
    for (const x of items) console.log(`[${x.id}] ${x.readAt ? '読んだ' : '未確認'}  ${x.question}${x.answer ? `\n      答え: ${x.answer}` : ''}  （${ago(x.answeredAt)}）`);
    return;
  }
  throw new UsageError('cos answer (add|read|list|hook) ／ 受け箱に返すなら cos answer <id> <choice> [テキスト]');
}

// CoS の Stop フック（`cos answer hook`）。未確認の回答・「進めているもの」の印・「返事を待っているもの」の作業中の項目を見て、
// 止めたい理由があれば1つにまとめて1回だけ止める。壊れていても止めない（例外は通す）。
// stop_hook_active（このフックで止めた続きの Stop）なら止めない＝1ターンに1回まで。
function answerHook() {
  try {
    let input = {};
    try { input = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { input = {}; }
    if (input.stop_hook_active) return;
    const hasLog = Boolean(input.transcript_path) && existsSync(input.transcript_path);
    if (!hasLog && !input.last_assistant_message) return;
    let ctx;
    try { ctx = repoCtx(input.cwd || startDir()); } catch { return; }
    const env = process.env;
    const logLines = hasLog ? readFileSync(input.transcript_path, 'utf8').split('\n') : [];
    const logTexts = hasLog ? lastTurnAssistantTexts(logLines, input.prompt_id ?? null) : [];
    const texts = withLastMessage(logTexts, input.last_assistant_message);
    // 片方の材料が読めなくても、もう片方は見る
    let pending = null;
    try { pending = pendingAnswers(ctx); } catch { /* 回答の検査だけ飛ばす */ }
    let isLiveBg = null;
    let workers = null;
    let moving = null;
    let isOpenInbox = null;
    let watchIds = new Set();
    if (progressCheckApplies(env)) {
      try { watchIds = watchBgIds(logLines); } catch { /* 「見張り」の語だけで見分ける */ }
      try { isLiveBg = liveBgIn(bgTasksDirs(input.transcript_path, input.session_id || 'unknown', env), claudeStartMs()); } catch { /* 印の検査だけ飛ばす */ }
      try { workers = openWorkerIds(readLedger(ctx)); } catch { workers = []; }
      try { moving = movingWorkerIds(readLedger(ctx), (w) => readReport(w).state); } catch { moving = null; }
      try {
        const dir = chiefOf(ctx).dir;
        const open = new Set(listItems(inboxDir()).items
          .filter((x) => x.status === 'open' && WAITING_KINDS.includes(x.kind) && sameDir(x.chief?.dir, dir)).map((x) => x.id));
        isOpenInbox = (id) => open.has(id);
      } catch { isOpenInbox = null; }
    }
    // 締め忘れ: このターンに片付けの知らせ（unclosedNoticeLine）が出ていれば、ターンの終わりの受け箱と台帳で確かめ直す
    let unclosed = null;
    if (progressCheckApplies(env) && hasLog) {
      try {
        const recs = lastTurnRecords(logLines, input.prompt_id ?? null);
        const ids = turnUnclosedNotices(recs);
        if (ids.length) {
          unclosed = unclosedHookDecision({
            ids, items: listItems(inboxDir()).items, workers: Object.values(readLedger(ctx).workers),
            sinceMs: turnStartMs(recs), blocked: readUnclosedState(ctx).hookBlocked,
          });
        }
      } catch { unclosed = null; }
    }
    const reason = stopHookDecision({ env, input, texts, pending, isLiveBg, workers, moving, isOpenInbox, watchIds, unclosedReason: unclosed?.reason ?? null });
    if (reason) {
      process.stdout.write(JSON.stringify({ decision: 'block', reason }));
      if (unclosed) {
        try { updateUnclosedState(ctx, (st) => { for (const id of unclosed.ids) st.hookBlocked[id] = now(); }); } catch { /* 印を付けられなくても止める */ }
      }
    }
  } catch {
    // 壊れていても CoS を止めない
  }
}

// ───────── 受け箱（cos ask / review / todo / tell / inbox / answer <id> / withdraw） ─────────
// 本体は inbox.mjs（画面の API と同じ関数を呼ぶ）。ここは引数の読み取りと、どの CoS の項目かの決定だけ。

// 受け箱の誤り（InboxError）を cos のエラーの出し方に合わせる。
function inboxGuard(fn) {
  try {
    return fn();
  } catch (e) {
    if (e instanceof InboxError) die(e.message);
    throw e;
  }
}

// 何度も書ける引数（--option・--link）を先に抜き出す。
function takeMulti(argv, names) {
  const multi = Object.fromEntries(names.map((n) => [n, []]));
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].startsWith('--') ? argv[i].slice(2) : null;
    if (k && names.includes(k)) {
      if (argv[i + 1] === undefined) throw new UsageError(`--${k} に値がありません`);
      multi[k].push(argv[++i]);
    } else rest.push(argv[i]);
  }
  return { multi, rest };
}

// この CoS（受け箱の項目の chief）。dir は cos.json のあるディレクトリ＝cos watch が「自分の項目か」を見る鍵。
function chiefOf(ctx) {
  const name = ctx.cfg.chiefName || `${basename(ctx.main)}${ctx.sub ? `/${ctx.sub}` : ''}`;
  return { name, dir: realpathSync(ctx.root), session: process.env.CLAUDE_CODE_SESSION_ID || null };
}

// 受け箱の画面に出す CoS の記録（~/.cos/chiefs/）を書き足す。CoS だけが打つコマンドから呼ぶ（作業セッションは記録しない）。
function registerChief(ctx, via, patch = {}) {
  if (process.env.COS_WORKER_ID) return;
  const base = { stateDir: ctx.dir, retroIntervalDays: ctx.cfg.retroIntervalDays, via };
  noteChief(chiefsDir(), chiefOf(ctx), typeof patch === 'function' ? (r) => patch({ ...r, ...base }) : { ...base, ...patch });
}

// 画面に出す課題リスト・タスクリストの件数の覚え（cos inbox serve のプロセスに1つ）。
const listCounts = makeCountCache();
// チップのポップオーバーに出す一覧の覚え（開いたときに取る・少しのあいだ覚える）。
const listItemsCache = makeItemsCache();

// 記録されている CoS 1件の課題リスト・タスクリスト（画面の GET /api/chiefs の lists）。リンクとサマリだけ。設定が無ければ出さない。
function chiefListsFor(c) {
  const r = publicLists(c.dir, { home: homedir(), cache: listCounts });
  return { ...(r.lists.length ? { lists: r.lists } : {}), ...(r.error ? { listsError: r.error } : {}) };
}

// 記録されている CoS 1件の今の状況（画面の GET /api/chiefs 用）。その CoS の台帳・報告書・振り返りの期限を読むだけ（書かない）。
// items（受け箱の項目）があれば、CoS の報告待ち（reportPending＝完了からの経過 ms）も出す。
function chiefStatusFor(c, { items = [] } = {}) {
  if (!c.stateDir) return { error: '状態の置き場所が記録されていません（その CoS で cos watch を張ると記録されます）', ...chiefListsFor(c) };
  const mini = { ledgerFile: join(c.stateDir, 'ledger.json'), retroFile: join(c.stateDir, 'retro.json'), eventsFile: join(c.stateDir, 'events.jsonl') };
  const led = readLedger(mini);
  const events = readEventsSoft(mini);
  const nowMs = Date.now();
  const workers = Object.values(led.workers)
    .filter((w) => w.state !== 'closed')
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
    .map((w) => {
      const rep = readReport(w);
      const row = {
        id: w.id, label: w.label ?? null, title: w.title && w.title !== w.id ? w.title : null, state: w.state,
        status: w.lastSeen?.status ?? null, statusAt: w.lastSeenAt ?? null, report: rep.state, reportUpdated: rep.mtime, createdAt: w.createdAt ?? null,
        replyTo: w.replyTo ?? null, // 元の指示（画面が、送った指示の段階に「作業中」を出す）
        direct: w.direct || undefined, // ユーザーが直接やり取り中（cos direct）
      };
      if (rep.state === '質問') row.question = reportQuestion(rep.text); // 画面が、CoS が受け箱に出していない質問をカードで出す
      // 画面のポップアップが、CoS の報告を待たずに結果を読めるように（全文は GET /api/chiefs/report）
      const summary = reportSummary(rep.text, rep.state);
      if (summary) row.summary = summary;
      if (rep.state === '進行中') {
        row.progress = reportProgressLast(rep.text);
        if (stallMarked(w)) row.stalled = true;
      }
      if (rep.text != null) row.reportPath = w.report;
      if (rep.state === '完了') {
        const doneMs = doneSinceMs({ id: w.id, createdAt: w.createdAt, events, reportMtimeMs: rep.mtime ? Date.parse(rep.mtime) : null });
        if (doneMs != null) row.doneAt = new Date(doneMs).toISOString();
        const ms = staleDoneMs({ report: rep.state, doneMs, nowMs, hours: DEFAULT_CFG.staleDoneHours });
        if (ms != null) row.staleDone = ms;
        const pend = w.direct ? null : reportPendingMs({ report: rep.state, doneMs, nowMs, min: DEFAULT_CFG.reportPendingMin, items, chiefDir: c.dir, worker: w.id });
        if (pend != null) row.reportPending = pend;
      }
      return row;
    });
  const days = Number(c.retroIntervalDays) > 0 ? Number(c.retroIntervalDays) : DEFAULT_CFG.retroIntervalDays;
  const r = peekRetro(mini);
  const { dueAt, due } = retroDue(r, days, nowMs);
  return { workers, retro: { dueAt: new Date(dueAt).toISOString(), due, intervalDays: days }, ...chiefListsFor(c) };
}

// 記録されている CoS 1件の、片付いていない作業セッション id の報告書のパス（画面の GET /api/chiefs/report）。台帳に無ければ null。
function reportFileFor(c, id) {
  if (!c.stateDir || !id) return null;
  const w = readLedger({ ledgerFile: join(c.stateDir, 'ledger.json') }).workers[id];
  return w && w.state !== 'closed' && w.report ? w.report : null;
}

// 受け箱の項目に持たせる GitHub のリポジトリ（owner/name）。作業セッションの件ならその対象のリポジトリ（--repo で立てたなら対象側）、
// CoS 自身の件なら CoS のリポジトリ。git の origin が github.com のときだけ。取れなければ null。
function githubRepoFor(ctx, w = null) {
  try {
    return githubRepoFromUrl(git(['remote', 'get-url', 'origin'], w ? gitDirOf(ctx, w) : ctx.top));
  } catch {
    return null;
  }
}

// 作業セッションに記録された元の指示（cos spawn --reply-to）のうち、いまも --reply-to に書けるもの。無い・書けなければ null（継ぐのを黙ってやめる）。
function workerReplyTo(dir, w, chiefDir) {
  if (!w?.replyTo) return null;
  try {
    return replyTarget(dir, w.replyTo, chiefDir).id;
  } catch {
    return null;
  }
}

function inboxUrlHint(dir) {
  const sv = serverInfo(dir);
  return sv ? `画面: ${sv.url}` : '画面は起動していません（cos inbox service install で常駐させる。確かめるのは cos inbox service status）';
}

function cmdInboxCreate(kind, argv) {
  const usage = `cos ${kind} --title T (--body-file F | --body TEXT)${kind === 'ask' ? ' [--category C] [--option key:ラベル[:説明] ...] [--recommend key] [--no-free-text] [--looked "<探した所>"]' : ''} [--link 名前=URL ...] [--worker ID] [--supersedes ID] [--no-supersede] [--reply-to ID] [--repo owner/name]${kind === 'tell' ? ' [--closes] [--force]' : ''}${kind === 'todo' ? ' [--todo-line <TODO の行の id>]' : ''}`;
  const { multi, rest } = takeMulti(argv, ['option', 'link']);
  const { pos, opt } = parseArgs(rest, ['no-free-text', 'force', 'no-supersede', 'closes']);
  if (pos.length || !opt.title) throw new UsageError(usage);
  if (process.env.COS_WORKER_ID) die(`受け箱に出せるのは CoS だけです（ここは作業セッション ${process.env.COS_WORKER_ID}。CoS への連絡は報告書で）`);
  if (kind !== 'ask' && (multi.option.length || opt.recommend || opt['no-free-text'])) throw new UsageError(`選択肢を持てるのは cos ask だけです\n${usage}`);
  if (opt.force && kind !== 'tell') throw new UsageError(`--force は cos tell だけです\n${usage}`);
  if (opt.closes && kind !== 'tell') throw new UsageError(`--closes（締めの報告）は cos tell だけです\n${usage}`);
  if (opt.category !== undefined && kind !== 'ask') throw new UsageError(`--category は cos ask だけです\n${usage}`);
  if (opt.looked !== undefined && kind !== 'ask') throw new UsageError(`--looked は cos ask だけです\n${usage}`);
  if (opt['todo-line'] && kind !== 'todo') throw new UsageError(`--todo-line は cos todo だけです\n${usage}`);
  let body = opt.body ?? '';
  if (opt['body-file']) {
    try {
      body = readFileSync(opt['body-file'], 'utf8').trim();
    } catch (e) {
      die(`--body-file が読めません: ${e.message}`);
    }
  }
  if (!body.trim()) throw new UsageError(`本文（--body-file か --body）が要ります。前の会話を見なくても答えられるように書く\n${usage}`);
  // 読むだけ（tell）は、開いた時点で済んだ扱いになり、CoS も起きない。ユーザーに作業や返事を求める言い回しがあれば出さずに止める。
  if (kind === 'tell') {
    const hits = tellMisuse(opt.title, body);
    const hard = hits.filter((h) => !h.soft);
    const show = (hs) => hs.map((h) => `  ・${h.phrase}: ${h.line.length > 100 ? `${h.line.slice(0, 100)}…` : h.line}`).join('\n');
    if (hard.length && !opt.force) {
      die(`cos tell を止めました（出していません）。ユーザーに作業や返事を求める言い回しがあります:
${show(hits)}
読むだけ（tell）は開いた時点で済んだ扱いになり、ユーザーがやったか・どう決めたかを誰も追えません（CoS も起きません）。
  ユーザーの作業なら cos todo、判断なら cos ask、出来たものの確認なら cos review で出し直す。
  ユーザーが選ぶ行動を並べているなら、選択肢付きの cos ask にする（例: --option 1:担当に聞く --option 2:パスワードを変える --option none:何もしない --recommend 1）。
  本当に読むだけ（返事も作業も要らない）なら --force を付ける。`);
    }
    if (hits.length && !hard.length) console.error(`注意: cos tell の本文に、ユーザーの行動に見える並びがあります（出します）。ユーザーが選ぶ・やるものなら、cos withdraw して cos ask（選択肢付き）か cos todo で出し直す:\n${show(hits)}`);
  }
  const ctx = repoCtx();
  // 聞いてよいのは戻せないものだけ（cos.json の askCategories。--worker の質問も同じ）。
  if (kind === 'ask') {
    const err = askCategoryError(ctx.cfg.askCategories, opt.category);
    if (err) die(err);
  }
  // 聞く前に探した所（cos.json の askRequiresLooked。--worker の質問も同じ）
  const looked = kind === 'ask' ? lookedGate(ctx.cfg.askRequiresLooked, opt.looked) : { text: null };
  if (looked.error) die(looked.error);
  const dir = inboxDir();
  inboxGuard(() => {
    const chief = chiefOf(ctx);
    const w = opt.worker ? readLedger(ctx).workers[opt.worker] ?? null : null;
    const direct = w && kind !== 'tell' ? directSpeechNotice(ctx, w) : null;
    if (direct) console.error(direct);
    const before = listItems(dir).items;
    // 元の指示（スレッド）: 明示（--reply-to）が先。無ければ、作業セッションに記録された指示（cos spawn --reply-to）を継ぐ。
    let replyTo = opt['reply-to'] ?? null;
    let inherited = false;
    if (!replyTo) {
      replyTo = workerReplyTo(dir, w, chief.dir);
      inherited = Boolean(replyTo);
    }
    if (opt.closes && !replyTo) die('--closes（締めの報告）には元の指示が要ります。--reply-to <指示の id> を付ける（--worker の作業セッションに記録された指示があれば継ぎます）');
    if (!replyTo) {
      const hint = threadHint(before, chief.dir, 'この項目');
      if (hint) console.error(`${hint}\n  付け忘れて出したときは、cos withdraw <出た id> で引っ込めて出し直す。`);
    }
    // 同じ題の未対応の項目（同じ種類・同じ作業セッション）がもうあれば、前を置き換える（--supersedes の付け忘れで同じ項目が2つ並ばないように）。
    let supersedes = opt.supersedes ?? null;
    let autoSuperseded = false;
    if (!supersedes && !opt['no-supersede']) {
      supersedes = duplicateOpen(before, { chiefDir: chief.dir, kind, title: opt.title, worker: opt.worker ?? null })?.id ?? null;
      autoSuperseded = Boolean(supersedes);
    }
    const item = createItem(dir, {
      kind,
      chief,
      worker: opt.worker ?? null,
      title: opt.title,
      body,
      options: multi.option.map(parseOption),
      recommend: opt.recommend ?? null,
      freeText: !opt['no-free-text'],
      looked: looked.text,
      links: multi.link.map((l) => parseLink(l, process.cwd())),
      supersedes,
      replyTo,
      closes: Boolean(opt.closes),
      repo: opt.repo ?? githubRepoFor(ctx, w),
      todoLine: opt['todo-line'] ? todoLineRef(todoFilesOf(ctx.root, homedir()), opt['todo-line'], localDay(Date.now())) : null,
    });
    // --worker と --reply-to の両方を付けて出したら、その指示を作業セッションに覚える（spawn で付け忘れても、次からは自動で継ぐ）。
    let remembered = false;
    if (w && item.replyTo && !w.replyTo && w.state !== 'closed') {
      setWorker(ctx, w.id, { replyTo: item.replyTo });
      remembered = true;
    }
    noteChiefSession(ctx, chiefSessionFromEnv(), kind);
    registerChief(ctx, kind);
    logEvent(ctx, { kind: 'inbox', item: item.id, itemKind: kind, category: kind === 'ask' && opt.category ? opt.category : undefined, worker: item.worker ?? undefined, supersedes: item.supersedes ?? undefined, replyTo: item.replyTo ?? undefined });
    const via = notifyNew(item);
    console.log(item.id);
    const c = openCounts(listItems(dir).items);
    console.error(`受け箱に出しました（${KIND_LABEL[kind]}）: ${item.title}${item.supersedes ? `・${item.supersedes} を置き換え${autoSuperseded ? '（同じ題の未対応の項目があったため。別の件として両方残すなら、cos withdraw して題を変えるか --no-supersede で出し直す）' : ''}` : ''}${item.replyTo ? `・指示 ${item.replyTo} への${item.closes ? '締めの報告（画面でこの指示が「完了」になる）' : '返事'}${inherited ? `（作業セッション ${w.id} の元の指示を継いだ）` : ''}${remembered ? `（以後、--worker ${w.id} の項目はこの指示を継ぐ）` : ''}` : ''}${via.length ? `・知らせ ${via.join('＋')}` : ''}`);
    console.error(`全 CoS の未対応: 要返事 ${c.ask}・確認 ${c.review}・やること ${c.todo}・読むだけ ${c.tell}。${inboxUrlHint(dir)}`);
    if (kind === 'todo') console.error('ユーザーが「やった」「できない」を押すと cos watch が answered（choice: done / cannot）で終わります（張っていなければ張る）。会話には「受け箱に n 件出しました」の1行だけを書く。');
    else if (kind !== 'tell') console.error('答えが付くと cos watch が answered で終わります（張っていなければ張る）。会話には「受け箱に n 件出しました」の1行だけを書く。');
  });
}

// 今朝のまとめの題（「今朝のまとめ 12/11(金)」）。曜日は Intl で出す（推測しない）。
export function briefTitle(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const wd = new Intl.DateTimeFormat('ja-JP', { weekday: 'short' }).format(d);
  return `今朝のまとめ ${d.getMonth() + 1}/${d.getDate()}(${wd})`;
}

// 今日のこの CoS 宛ての「おはよう」の指示（intent: morning）のうち、まだ今朝のまとめを返していない新しいもの（無ければ null）。
export function pendingMorning(items, chiefDir, nowMs = Date.now()) {
  const today = localDay(nowMs);
  return items
    .filter((m) => m.kind === 'message' && m.intent === 'morning' && m.status !== 'withdrawn' && sameDir(m.chief?.dir, chiefDir) && localDay(Date.parse(m.createdAt)) === today)
    .filter((m) => !items.some((x) => x.kind === 'brief' && x.replyTo === m.id && x.status !== 'withdrawn'))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] ?? null;
}

// cos brief --file F … / cos brief carry [--json]
function cmdBrief(argv) {
  const usage = 'cos brief --file <JSON> [--reply-to ID] [--title T] [--supersedes ID] [--no-supersede] | cos brief carry [--json]';
  if (process.env.COS_WORKER_ID) die(`受け箱に出せるのは CoS だけです（ここは作業セッション ${process.env.COS_WORKER_ID}。CoS への連絡は報告書で）`);
  const dir = inboxDir();
  if (argv[0] === 'carry') {
    const { pos, opt } = parseArgs(argv.slice(1), ['json']);
    if (pos.length) throw new UsageError(usage);
    const me = realpathSync(repoCtx().root);
    const rows = briefCarry(listItems(dir).items, me);
    if (opt.json) {
      console.log(JSON.stringify(rows, null, 2));
      return;
    }
    if (!rows.length) {
      console.log('（あとでにした行はありません）');
      return;
    }
    const sec = Object.fromEntries(BRIEF_SECTIONS.map((x) => [x.key, x.title]));
    for (const r of rows) console.log(`${r.from}  [${sec[r.section]}] ${r.person ? `${r.person}: ` : ''}${r.text}${r.link || r.slack ? `  ${r.link || r.slack}` : ''}（${r.briefDay} にあとで）`);
    console.log('次のまとめに入れるなら、cos brief carry --json の配列を JSON の "carry" に入れる（入れた行は元のまとめで持ち越し済みになる）');
    return;
  }
  const { pos, opt } = parseArgs(argv, ['no-supersede']);
  if (pos.length || !opt.file) throw new UsageError(usage);
  let json;
  try {
    json = JSON.parse(readFileSync(opt.file, 'utf8'));
  } catch (e) {
    die(`--file が読めません（JSON）: ${e.message}`);
  }
  const ctx = repoCtx();
  inboxGuard(() => {
    const chief = chiefOf(ctx);
    const nowMs = Date.now();
    const before = listItems(dir).items;
    const input = briefInput(json, { files: todoFilesOf(ctx.root, homedir()), today: localDay(nowMs) });
    let replyTo = opt['reply-to'] ?? null;
    let auto = false;
    if (!replyTo) {
      replyTo = pendingMorning(before, chief.dir, nowMs)?.id ?? null;
      auto = Boolean(replyTo);
    }
    const title = opt.title ?? briefTitle(nowMs);
    let supersedes = opt.supersedes ?? null;
    if (!supersedes && !opt['no-supersede']) supersedes = duplicateOpen(before, { chiefDir: chief.dir, kind: 'brief', title, worker: null })?.id ?? null;
    const item = createItem(dir, { kind: 'brief', chief, title, body: '', brief: input, replyTo, supersedes });
    noteChiefSession(ctx, chiefSessionFromEnv(), 'brief');
    registerChief(ctx, 'brief');
    logEvent(ctx, { kind: 'inbox', item: item.id, itemKind: 'brief', replyTo: item.replyTo ?? undefined, supersedes: item.supersedes ?? undefined });
    const via = notifyNew(item);
    console.log(item.id);
    const n = Object.fromEntries(item.brief.sections.map((x) => [x.key, x.lines.length]));
    const carried = briefLines(item).filter((l) => l.from).length;
    console.error(`受け箱に出しました（今朝のまとめ）: ${item.title}・今日やること ${n.todo}・読んでおくとよいこと ${n.read}・返事 ${n.reply}${carried ? `・前回のあとで ${carried} 件を持ち越し` : ''}${item.brief.weekend ? '・週末のぶん' : ''}${item.replyTo ? `・指示 ${item.replyTo} への返事${auto ? '（今日の「おはよう」に自動でつないだ）' : ''}` : '・つなぐ「おはよう」の指示はなし'}${item.supersedes ? `・${item.supersedes} を置き換え` : ''}${via.length ? `・知らせ ${via.join('＋')}` : ''}`);
    const dropped = input.carryDropped ?? [];
    for (const [reason, why] of [['done', 'TODO が済なので'], ['dup', '同じ TODO の行が新しくあるので']]) {
      const ds = dropped.filter((d) => d.reason === reason);
      if (ds.length) console.error(`持ち越し ${ds.length} 件は${why}外しました: ${ds.map((d) => d.text).join('、')}`);
    }
    console.error(`画面の「おはよう」のカードが今朝のまとめに入れ替わります。${inboxUrlHint(dir)}`);
  });
}

// 今日のまとめの題（「今日のまとめ 12/18(金)」）。曜日は Intl で出す（推測しない）。
export function eveningTitle(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const wd = new Intl.DateTimeFormat('ja-JP', { weekday: 'short' }).format(d);
  return `今日のまとめ ${d.getMonth() + 1}/${d.getDate()}(${wd})`;
}

// 今日のこの CoS 宛ての「おつかれ」の指示（intent: evening）のうち、まだ今日のまとめを返していない新しいもの（無ければ null）。
export function pendingEvening(items, chiefDir, nowMs = Date.now()) {
  const today = localDay(nowMs);
  return items
    .filter((m) => m.kind === 'message' && m.intent === 'evening' && m.status !== 'withdrawn' && sameDir(m.chief?.dir, chiefDir) && localDay(Date.parse(m.createdAt)) === today)
    .filter((m) => !items.some((x) => x.kind === 'evening' && x.replyTo === m.id && x.status !== 'withdrawn'))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] ?? null;
}

// この CoS の今日の「今日のまとめ」（取り下げを除く・新しいもの。無ければ null）。periodic の skipIfToday と画面の「おつかれ」が見る。
export function todaysItemOf(items, chiefDir, kind, nowMs = Date.now()) {
  const today = localDay(nowMs);
  const dayOfItem = (x) => x[kind]?.day ?? localDay(Date.parse(x.createdAt));
  return items.filter((x) => x.kind === kind && x.status !== 'withdrawn' && sameDir(x.chief?.dir, chiefDir) && dayOfItem(x) === today)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] ?? null;
}

// cos evening --file F …
function cmdEvening(argv) {
  const usage = 'cos evening --file <JSON> [--reply-to ID] [--title T] [--supersedes ID] [--no-supersede]';
  if (process.env.COS_WORKER_ID) die(`受け箱に出せるのは CoS だけです（ここは作業セッション ${process.env.COS_WORKER_ID}。CoS への連絡は報告書で）`);
  const dir = inboxDir();
  const { pos, opt } = parseArgs(argv, ['no-supersede']);
  if (pos.length || !opt.file) throw new UsageError(usage);
  let json;
  try {
    json = JSON.parse(readFileSync(opt.file, 'utf8'));
  } catch (e) {
    die(`--file が読めません（JSON）: ${e.message}`);
  }
  const ctx = repoCtx();
  inboxGuard(() => {
    const chief = chiefOf(ctx);
    const nowMs = Date.now();
    const before = listItems(dir).items;
    const input = eveningInput(json, { files: todoFilesOf(ctx.root, homedir()), today: localDay(nowMs) });
    let replyTo = opt['reply-to'] ?? null;
    let auto = false;
    if (!replyTo) {
      replyTo = pendingEvening(before, chief.dir, nowMs)?.id ?? null;
      auto = Boolean(replyTo);
    }
    const title = opt.title ?? eveningTitle(nowMs);
    let supersedes = opt.supersedes ?? null;
    if (!supersedes && !opt['no-supersede']) supersedes = duplicateOpen(before, { chiefDir: chief.dir, kind: 'evening', title, worker: null })?.id ?? null;
    const item = createItem(dir, { kind: 'evening', chief, title, body: '', evening: input, replyTo, supersedes });
    noteChiefSession(ctx, chiefSessionFromEnv(), 'evening');
    registerChief(ctx, 'evening');
    logEvent(ctx, { kind: 'inbox', item: item.id, itemKind: 'evening', replyTo: item.replyTo ?? undefined, supersedes: item.supersedes ?? undefined });
    const via = notifyNew(item);
    console.log(item.id);
    const st = item.evening.stats;
    const n = Object.fromEntries(item.evening.sections.map((x) => [x.key, x.lines.length]));
    console.error(`受け箱に出しました（今日のまとめ）: ${item.title}・やったこと ${n.done}（突発 ${st.adhoc}${st.hours !== null ? `・工数の目安 ${st.hours}h` : ''}）・明日に持ち越す ${n.tomorrow}${item.evening.praise ? '' : '・一言（praise）なし'}${item.replyTo ? `・指示 ${item.replyTo} への返事${auto ? '（今日の「おつかれ」に自動でつないだ）' : ''}` : '・つなぐ「おつかれ」の指示はなし'}${item.supersedes ? `・${item.supersedes} を置き換え` : ''}${via.length ? `・知らせ ${via.join('＋')}` : ''}`);
    console.error(`画面の「おつかれ」のカードが今日のまとめに入れ替わります。${inboxUrlHint(dir)}`);
  });
}

// ───── cos day: その日の材料（夜のまとめ・工数の目安のため） ─────
// 受け箱（この CoS の分）・TODO ファイル（その日に済にした行）・作業セッション（台帳）・Claude Code の会話ログ（人が打った時刻だけ。中身は読まない）。
// 純関数: 受け箱の項目・TODO・台帳の作業セッション・発言の時刻から、その日の材料を作る。
const DAY_GAP_MIN = 15; // 発言の間がこれ以内なら、続けて手を動かしていたとみなす（工数の目安）
export function dayMaterial({ items = [], chiefDir, todos = [], workers = [], prompts = [], sinceMs, untilMs, day, gapMin = DAY_GAP_MIN }) {
  const inRange = (iso) => {
    const t = Date.parse(iso ?? '');
    return Number.isFinite(t) && t >= sinceMs && t < untilMs;
  };
  const mine = items.filter((x) => sameDir(x.chief?.dir, chiefDir) && x.status !== 'withdrawn');
  const posted = {};
  for (const x of mine) if (x.kind !== 'message' && inRange(x.createdAt)) posted[x.kind] = (posted[x.kind] ?? 0) + 1;
  const answered = mine.filter((x) => x.answer?.at && inRange(x.answer.at))
    .map((x) => ({ id: x.id, kind: x.kind, title: x.title, choice: x.answer.choice ?? null, at: x.answer.at, ...(x.worker ? { worker: x.worker } : {}) }));
  const messages = mine.filter((x) => x.kind === 'message' && inRange(x.createdAt))
    .map((x) => ({ id: x.id, title: x.title, at: x.createdAt, ...(x.intent ? { intent: x.intent } : {}), ...(x.replyTo ? { replyTo: x.replyTo } : {}), ...(x.source ? { source: x.source } : {}) }));
  const briefLines = [];
  for (const b of mine.filter((x) => x.kind === 'brief' && x.brief)) {
    for (const s of b.brief.sections) for (const l of s.lines) {
      if (l.result?.at && inRange(l.result.at)) briefLines.push({ item: b.id, line: l.id, section: s.key, text: l.text, choice: l.result.choice, at: l.result.at, ...(l.todo ? { todo: l.todo.id } : {}) });
    }
  }
  const todoDone = todos.filter((t) => t.done && t.doneOn === day).map((t) => ({ file: t.file, id: t.id, title: t.title, ...(t.note ? { note: t.note } : {}), ...(t.doneNote ? { doneNote: t.doneNote } : {}) }));
  const ws = workers.filter((w) => inRange(w.createdAt) || inRange(w.closedAt) || (Date.parse(w.createdAt ?? '') < untilMs && (!w.closedAt || Date.parse(w.closedAt) >= sinceMs)))
    .map((w) => {
      const a = Date.parse(w.createdAt ?? '');
      const z = w.closedAt ? Date.parse(w.closedAt) : null;
      return { id: w.id, title: w.title ?? w.id, state: w.state, createdAt: w.createdAt ?? null, closedAt: w.closedAt ?? null, ...(Number.isFinite(a) && z ? { minutes: Math.round((z - a) / 60000) } : {}) };
    });
  // 人が打った時刻（CoS の画面・作業セッションに直接打った文・受け箱の操作）。作業用 worktree のセッションは cos send がほとんどなので別に数える
  const human = prompts.filter((x) => !x.worker && x.t >= sinceMs && x.t < untilMs);
  const inboxTimes = [...answered.map((x) => Date.parse(x.at)), ...messages.filter((m) => m.source !== 'cli').map((m) => Date.parse(m.at)), ...briefLines.map((l) => Date.parse(l.at))];
  const all = activeSpans([...human.map((x) => x.t), ...inboxTimes], gapMin * 60000);
  const byProject = new Map();
  for (const x of human) {
    const cur = byProject.get(x.project) ?? { project: x.project, times: [] };
    cur.times.push(x.t);
    byProject.set(x.project, cur);
  }
  const iso = (t) => new Date(t).toISOString();
  const hrs = (ms) => Math.round((ms / 3600000) * 100) / 100;
  return {
    day,
    since: iso(sinceMs),
    until: iso(untilMs),
    todo: { done: todoDone },
    inbox: { posted, answered, messages, briefLines },
    workers: ws,
    activity: {
      gapMin,
      prompts: human.length,
      inboxActs: inboxTimes.length,
      first: all.spans.length ? iso(all.spans[0].from) : null,
      last: all.spans.length ? iso(all.spans[all.spans.length - 1].to) : null,
      activeHours: hrs(all.activeMs),
      spans: all.spans.map((x) => ({ from: iso(x.from), to: iso(x.to), count: x.count })),
      byProject: [...byProject.values()].map((p) => ({ project: p.project, prompts: p.times.length, first: iso(p.times[0]), last: iso(p.times[p.times.length - 1]), activeHours: hrs(activeSpans(p.times, gapMin * 60000).activeMs) }))
        .sort((a, b) => b.prompts - a.prompts),
      workerPrompts: prompts.filter((x) => x.worker && x.t >= sinceMs && x.t < untilMs).length,
    },
    // 前の日の今日のまとめ（比べる相手。新しい順に7つまで）
    previous: mine.filter((x) => x.kind === 'evening' && x.evening && x.evening.day < day)
      .sort((a, b) => String(b.evening.day).localeCompare(String(a.evening.day))).slice(0, 7)
      .map((x) => ({ day: x.evening.day, count: x.evening.stats.count, adhoc: x.evening.stats.adhoc, hours: x.evening.stats.hours, ...(x.evening.stats.activeHours != null ? { activeHours: x.evening.stats.activeHours } : {}) })),
  };
}

// cos day [--date YYYY-MM-DD] [--json] [--no-logs]
function cmdDay(argv) {
  const { pos, opt } = parseArgs(argv, ['json', 'no-logs']);
  if (pos.length) throw new UsageError('cos day [--date YYYY-MM-DD] [--json] [--no-logs]');
  const ctx = repoCtx();
  const nowMs = Date.now();
  const day = opt.date ?? localDay(nowMs);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) die(`--date は YYYY-MM-DD: ${day}`);
  const d0 = new Date(`${day}T00:00:00`);
  const sinceMs = d0.getTime();
  const untilMs = Math.min(nowMs, new Date(d0.getFullYear(), d0.getMonth(), d0.getDate() + 1).getTime());
  if (!(sinceMs < untilMs)) die(`${day} はまだ来ていません`);
  const chief = chiefOf(ctx);
  const todos = [];
  for (const f of todoFilesOf(ctx.root, homedir())) {
    try {
      for (const t of readTodoFile(f, day)) todos.push({ ...t, file: f });
    } catch {
      // 読めない TODO ファイルは飛ばす
    }
  }
  const m = dayMaterial({
    items: listItems(inboxDir()).items, chiefDir: chief.dir, todos, workers: Object.values(readLedger(ctx).workers ?? {}),
    prompts: opt['no-logs'] ? [] : humanPrompts({ sinceMs, untilMs }), sinceMs, untilMs, day,
  });
  m.chief = { name: chief.name, dir: chief.dir };
  if (opt.json) {
    console.log(JSON.stringify(m, null, 2));
    return;
  }
  const hm = (iso) => (iso ? fmtLocalStamp(Date.parse(iso)).slice(11, 16) : '-');
  const a = m.activity;
  console.log(`${day} の材料（${chief.name}）`);
  console.log(`手を動かしていた目安: ${a.activeHours}h（発言 ${a.prompts}・受け箱の操作 ${a.inboxActs}・${hm(a.first)}〜${hm(a.last)}・間 ${a.gapMin} 分以内を続けて数える）`);
  for (const sp of a.spans.filter((x) => x.count > 1)) console.log(`  ${hm(sp.from)}〜${hm(sp.to)}  ${sp.count} 回`);
  for (const p of a.byProject.slice(0, 8)) console.log(`  ${p.project}: 発言 ${p.prompts}・${hm(p.first)}〜${hm(p.last)}・${p.activeHours}h`);
  console.log(`TODO を済にした: ${m.todo.done.length}${m.todo.done.length ? `（${m.todo.done.map((t) => t.title).join('、')}）` : ''}`);
  console.log(`受け箱: 答えた ${m.inbox.answered.length}・指示 ${m.inbox.messages.length}・朝のまとめの行を片付けた ${m.inbox.briefLines.length}・CoS が出した ${Object.entries(m.inbox.posted).map(([k, n]) => `${KIND_LABEL[k] ?? k} ${n}`).join('・') || '0'}`);
  console.log(`作業セッション: ${m.workers.length}${m.workers.length ? `（${m.workers.map((w) => `${w.id}${w.minutes != null ? ` ${w.minutes} 分` : ''}`).join('、')}）` : ''}`);
  if (m.previous.length) console.log(`前の今日のまとめ: ${m.previous.map((x) => `${x.day} ${x.count} 件${x.hours != null ? `・${x.hours}h` : ''}`).join(' ／ ')}`);
  console.log('全部は --json');
}

function answerText(x) {
  if (!x.answer) return '';
  const label = answerLabel(x);
  return [x.answer.choice ? `${x.answer.choice}${label ? `（${label}）` : ''}` : null, x.answer.text ? `「${x.answer.text}」` : null].filter(Boolean).join(' ');
}

function answeredLine(ev) {
  const what = [ev.choice ? `${ev.choice}${ev.label ? `（${ev.label}）` : ''}` : null, ev.text ? `「${ev.text}」` : null].filter(Boolean).join(' ');
  const imgs = ev.images?.length ? `。答えに画像 ${ev.images.length} 枚が付いている（Read ツールで読む: ${ev.images.join(' ')}）` : '';
  return `受け箱 ${ev.id}（${KIND_LABEL[ev.kind] ?? ev.kind}${ev.worker ? `・${ev.worker}` : ''}）「${ev.title}」にユーザーが答えた: ${what || '（画像だけ）'}${imgs}`;
}

// 続きの指示（スレッドへの返事）の案内: どの指示の続きか・相手の項目（1行）と、元の指示の本文の引用（CoS が前の文脈を探さなくて済むように）
// スレッドに属さない項目への返事（replyTo なし・inReplyTo だけ）は、どの項目への返事・質問か（未対応なら、項目は答えを待っていること）を出す
const WAIT_ITEM_KINDS = ['ask', 'review', 'todo'];
function inReplyToHead(ev) {
  const what = `${ev.inReplyToKind ? `${KIND_LABEL[ev.inReplyToKind] ?? ev.inReplyToKind} ` : '項目 '}${ev.inReplyTo}${ev.inReplyToTitle ? `「${ev.inReplyToTitle}」` : ''}`;
  const waiting = WAIT_ITEM_KINDS.includes(ev.inReplyToKind) && ev.inReplyToStatus === 'open';
  return `${what}への${waiting ? '質問（ユーザーはこの項目にまだ答えていない。項目は未対応のまま答えを待つので、取り下げや出し直しはしない）' : '返事'}`;
}
// 派生した指示（derivedFrom）の案内: どの指示から派生したか。元の件とは別のスレッドとして進める
function derivedHead(ev) {
  if (!ev.derivedFrom) return '';
  const who = ev.derivedBy === 'chief' ? 'CoS がつないだ' : 'ユーザーが「派生させる」で送った';
  return `（指示 ${ev.derivedFrom}${ev.derivedFromTitle ? `「${ev.derivedFromTitle}」` : ''}から派生した新しい件・${who}。元のスレッドとは別に進め、返事は --reply-to ${ev.id}、締めも別に出す。元の件の文脈は cos inbox show ${ev.derivedFrom}）`;
}
function followupHead(ev) {
  if (ev.derivedFrom) return derivedHead(ev);
  if (!ev.replyTo) return ev.inReplyTo ? `（${inReplyToHead(ev)}。答えは --reply-to ${ev.id} で、この指示を頭にした新しいスレッドになる。項目の本文は cos inbox show ${ev.inReplyTo}）` : '';
  if (WAIT_ITEM_KINDS.includes(ev.inReplyToKind) && ev.inReplyToStatus === 'open') return `（指示 ${ev.replyTo}${ev.replyToTitle ? `「${ev.replyToTitle}」` : ''} のスレッドの、${inReplyToHead(ev)}。答えは --reply-to ${ev.replyTo} で、元のスレッドにつながる）`;
  const target = ev.inReplyTo ? `・返事した相手は ${ev.inReplyToKind ? `${KIND_LABEL[ev.inReplyToKind] ?? ev.inReplyToKind} ` : ''}${ev.inReplyToTitle ? `「${ev.inReplyToTitle}」` : ''}（${ev.inReplyTo}）` : '';
  return `（指示 ${ev.replyTo}${ev.replyToTitle ? `「${ev.replyToTitle}」` : ''} の続き（スレッドへの返事）${target}。返事は --reply-to ${ev.replyTo} で、元のスレッドにつながる）`;
}
function followupQuote(ev) {
  if (ev.derivedFrom && ev.derivedFromText) return `\n派生元の指示の本文:\n${String(ev.derivedFromText).split('\n').map((l) => `> ${l}`).join('\n')}`;
  if (!ev.replyTo || !ev.replyToText) return '';
  return `\n元の指示の本文:\n${String(ev.replyToText).split('\n').map((l) => `> ${l}`).join('\n')}`;
}

// 朝のまとめの依頼（intent: morning＝画面の「おはよう」ボタン）の案内。月曜は範囲が金曜の夜からになる。
export function morningHint(ev) {
  if (ev.intent !== 'morning') return '';
  const t = Date.parse(ev.at);
  const monday = Number.isFinite(t) && new Date(t).getDay() === 1;
  return `\n朝のまとめの依頼（受け箱の「おはよう」ボタン）: CoS の CLAUDE.md の「朝の「おはよう」」の手順で見回り、cos brief --reply-to ${ev.id} --file <JSON> で返す（3つの段 todo・read・reply。形は inbox-schema.md の「今朝のまとめ」。前回の「あとで」は cos brief carry --json）${monday ? '。今日は月曜なので、範囲は金曜の夜から（週末のぶん）' : ''}`;
}

// 今日のまとめの依頼（intent: evening＝画面の「おつかれ」ボタン）の案内。cos.json の periodic に run のある evening があれば、それを裏で走らせる。
export function eveningHint(ev, periodic = []) {
  if (ev.intent !== 'evening') return '';
  const p = periodic.find((x) => x.run && x.skipIfToday === 'evening') ?? periodic.find((x) => x.run && x.name === 'evening');
  const how = p
    ? `cos inbox ack ${ev.id} のあと、cos periodic run ${p.name} を裏で走らせる（Bash の run_in_background。CoS の文脈を使わずに、決まった指示で材料を集めて cos evening で返す。今日の「おつかれ」には自動でつながる）。終わったら cos periodic status ${p.name} で成否を見て、失敗なら結果のファイルを読んで直す`
    : `CoS の CLAUDE.md の「夜のまとめ」の手順で材料を集め（cos day --json）、cos evening --reply-to ${ev.id} --file <JSON> で返す（段 done・tomorrow と stats・praise。形は inbox-schema.md の「今日のまとめ」）。裏で走らせるなら cos.json の periodic に at と run のある evening を書く`;
  return `\n今日のまとめの依頼（受け箱の「おつかれ」ボタン）: ${how}`;
}

// 今朝のまとめの行への FB（画面のまとめの行の吹き出し）の案内
export function briefLineHint(ev) {
  const b = ev.briefLine;
  if (!b) return '';
  const sec = (b.of === 'evening' ? EVENING_SECTIONS : BRIEF_SECTIONS).find((x) => x.key === b.section)?.title ?? b.section;
  const where = `${b.of === 'evening' ? '今日' : '今朝'}のまとめ ${b.item} の行 ${b.line}（${sec}「${b.text}」${b.link || b.slack ? `・${b.link || b.slack}` : ''}）`;
  if (ev.intent === 'act') return `\n${where}への対応の依頼（FB ではない。ユーザーが「この件に対応したい」と押した）: ack して、TODO に足す（cos todo-file add）・作業セッションを立てる（cos spawn）・やることにする（cos todo）のどれかで受け、cos tell --reply-to ${ev.id} で何で受けたかを返す`;
  return `\n${where}への FB。朝のまとめの選び方（何を拾う・拾わない・段・書き方）への FB なら、CoS の CLAUDE.md の「朝の「おはよう」」の節に反映する`;
}

// 極端に短い指示（1語・動詞なし）への注意。命令よりも「送り間違い・途中で送られた」ほうが確率が高い
// （`node.js` の5文字を依頼として扱い、51 秒後に本文が続いた）。本当に1語の指示もあるので止めず、案内に1行足すだけ。
// 出どころがはっきりしているもの（朝のまとめ・TODO の行・項目への返事・スレッドの続き・派生・画像つき）には出さない。
const SHORT_MESSAGE_CHARS = 15;
export function shortMessageHint(ev) {
  if (ev.intent || ev.todoLine || ev.briefLine || ev.inReplyTo || ev.replyTo || ev.derivedFrom || ev.images?.length) return '';
  const body = String(ev.text ?? '').trim();
  // ひらがなが1文字でもあれば日本語の文（「番頭を見て」のような短い依頼）なので出さない。当てるのは `node.js` のような語だけの本文
  if (!body || body.length >= SHORT_MESSAGE_CHARS || /[\n。]/.test(body) || /[ぁ-ゟ]/.test(body)) return '';
  return `\n注意: 本文が短すぎます（送り間違い・続きが来る途中かもしれない）。動く前に cos inbox ack ${ev.id} だけ打って次の指示を少し待つか、受け取りを cos tell --reply-to ${ev.id} で返す。本当にこれだけの指示なら、そのまま進めてよい。`;
}

// 出し続ける型（mod が CoS を起こす文）の指示: 本文と画像のパスまで入れる（cos inbox show を打たなくてよい）。ack は今までどおり CoS が打つ。
function messageStreamLines(ev, periodic = []) {
  const imgs = ev.images?.length ? `\n画像 ${ev.images.length} 枚（Read ツールで読む）:\n${ev.images.map((p) => `  ${p}`).join('\n')}` : '';
  const tl = ev.todoLine ? `\nTODO の行「${ev.todoLine.title}」（id ${ev.todoLine.id}・${ev.todoLine.file}）について話したいという指示（cos todo-file で行を見る）` : '';
  const body = String(ev.text ?? '').split('\n').map((l) => `> ${l}`).join('\n');
  return `受け箱 ${ev.id}: ユーザーからの指示「${ev.title}」が届いた${followupHead(ev)}。本文は下のとおり（cos inbox show は要らない）。読んだら cos inbox ack ${ev.id} で既読にして、普通の依頼として扱う（返事は cos ask / review / todo / tell --reply-to ${ev.id}）${tl}${imgs}${followupQuote(ev)}${morningHint(ev)}${eveningHint(ev, periodic)}${briefLineHint(ev)}${shortMessageHint(ev)}\n${body}`;
}

function messageLine(ev, periodic = []) {
  const imgs = ev.images?.length ? `。画像 ${ev.images.length} 枚が付いている（Read ツールで読む: ${ev.images.join(' ')}）` : '';
  const tl = ev.todoLine ? `。TODO の行「${ev.todoLine.title}」（id ${ev.todoLine.id}・${ev.todoLine.file}）について話したいという指示（cos todo-file で行を見る）` : '';
  return `受け箱 ${ev.id}: ユーザーからの指示「${ev.title}」が届いた${followupHead(ev)} → cos inbox show ${ev.id} で読み、cos inbox ack ${ev.id} で既読にして、普通の依頼として扱う（返事は cos ask / review / todo / tell --reply-to ${ev.id}）${tl}${imgs}${followupQuote(ev)}${morningHint(ev)}${eveningHint(ev, periodic)}${briefLineHint(ev)}${shortMessageHint(ev)}`;
}

// git の外でも動く（一覧・返事・画面）。自分の CoS が分かれば印を付ける。
function chiefDirSoft() {
  try {
    const cwd = process.env.COS_ROOT && existsSync(process.env.COS_ROOT) ? process.env.COS_ROOT : process.cwd();
    return realpathSync(locate(cwd, process.env.COS_DIR).root);
  } catch {
    return null;
  }
}

// UserPromptSubmit のフックに出す文。この CoS の項目で、答えが付いたのに見張りがまだ渡していないもの（answeredFor＝cos watch の
// answered と同じ判定）。無ければ null。見張りが切れているあいだに付いた答えを、ユーザーが話しかけたときに拾うため。
export function pendingHookText(items, chiefDir, maxTitles = 5) {
  const xs = answeredFor(items, chiefDir);
  if (xs.length === 0) return null;
  const lines = xs.slice(0, maxTitles).map((x) => `- ${x.id}「${x.title}」`);
  if (xs.length > maxTitles) lines.push(`- ほか ${xs.length - maxTitles} 件`);
  return [`受け箱に答えが付いて未読の項目が ${xs.length} 件あります（cos inbox）。cos watch を張って受け取ってください（run_in_background で。動いていれば張らなくてよい。ステータスラインに「[CoS] 見張り ● mod」と出ていれば mod が渡すので張らない）。`, ...lines].join('\n');
}

// CoS のペインで打った文を受け箱に置いたことを CoS に戻す文（UserPromptSubmit の additionalContext）。
export function cliPromptHookText(item) {
  return `この依頼は受け箱の指示 ${item.id}「${item.title}」として置いた（画面の構成図に「CLI」の印で出る。既読・渡し済みなので ack は要らない）。`
    + `返事・途中の知らせ・締めの報告は --reply-to ${item.id} で出す（cos tell --reply-to ${item.id} --closes など）。相づちや前の件への返事なら、この id は使わなくてよい。`;
}

// フックで使う CoS（受け箱の項目の chief）。repoCtx と違い、設定が壊れていても止まらない（die しない）。
function chiefForHook(loc) {
  let user = {};
  try {
    const f = join(loc.root, '.claude', 'cos.json');
    if (existsSync(f)) user = JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    user = {};
  }
  const main = git(['worktree', 'list', '--porcelain'], loc.top).split('\n').find((l) => l.startsWith('worktree '))?.slice('worktree '.length) ?? loc.top;
  const name = (typeof user.chiefName === 'string' && user.chiefName) || `${basename(main)}${loc.sub ? `/${loc.sub}` : ''}`;
  return { name, dir: realpathSync(loc.root), session: null };
}

// CoS のペインで打った文を指示として置く（cos is-chief と同じ判定で CoS のときだけ）。置いたら CoS に戻す文、置かなければ（置いてあったときも）null。
function cliPromptToInbox(input, loc, env = process.env) {
  if (typeof input.prompt !== 'string' || cliPromptSkip(input.prompt)) return null;
  const sid = typeof input.session_id === 'string' ? input.session_id : env.CLAUDE_CODE_SESSION_ID;
  let sessions;
  try {
    const file = join(loc.dir, 'chief.json');
    sessions = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).sessions : undefined;
  } catch {
    sessions = undefined;
  }
  const d = knownOnlyDecision({ env, sid, sessions });
  if (d !== 'chief' && d !== 'emit') return null;
  const { item, created } = createCliMessage(inboxDir(), { chief: chiefForHook(loc), text: input.prompt, promptId: input.prompt_id ?? null, session: sid ?? null });
  // 二度目（同じ prompt_id）は置かず、文も出さない（同じ案内を二度足さない）
  return created ? cliPromptHookText(item) : null;
}

// cos inbox pending-hook: chief-settings.json の UserPromptSubmit から呼ぶ。どの CoS かは COS_ROOT（cos chief が入れる）、
// 無ければフックの入力の cwd から cos.json を探して決める（chiefDirSoft と同じ）。何が起きても終了コード 0・壊れていれば何も出さない。
// 1. CoS のペインで打った文を受け箱の指示として置き（cliPromptToInbox）、その id を戻す。
// 2. この CoS の、答えが付いて見張りが未配達の項目があれば知らせる。
function inboxPendingHook() {
  try {
    let input = {};
    try { input = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { input = {}; }
    if (!input || typeof input !== 'object') input = {};
    if (process.env.COS_WORKER_ID) return;
    const env = process.env;
    const cwd = env.COS_ROOT && existsSync(env.COS_ROOT) ? env.COS_ROOT : input.cwd && existsSync(input.cwd) ? input.cwd : process.cwd();
    const loc = locate(cwd, env.COS_DIR);
    const me = realpathSync(loc.root);
    const out = [];
    try {
      const t = cliPromptToInbox(input, loc, env);
      if (t) out.push(t);
    } catch {
      // 置けなくても答えの知らせは出す
    }
    const text = pendingHookText(listItems(inboxDir()).items, me);
    if (text) out.push(text);
    if (out.length) emitHookContext(out.join('\n\n'), 'UserPromptSubmit');
  } catch {
    // ユーザーの入力を止めない
  }
}

function cmdInbox(argv) {
  const dir = inboxDir();
  const [sub, ...rest] = argv;
  if (sub === 'pending-hook') return inboxPendingHook();
  if (sub === 'serve') return cmdInboxServe(rest);
  if (sub === 'service') return cmdInboxService(rest);
  if (sub === 'show') {
    if (!rest[0]) throw new UsageError('cos inbox show <id>');
    return inboxGuard(() => {
      const x = getItem(dir, rest[0]);
      console.log(JSON.stringify(x, null, 2));
      if (x.images?.length) console.error(`画像 ${x.images.length} 枚（Read ツールで読む）:\n${x.images.map((i) => `  ${i.path}`).join('\n')}`);
      if (x.answer?.images?.length) console.error(`答えに添えた画像 ${x.answer.images.length} 枚（Read ツールで読む）:\n${x.answer.images.map((i) => `  ${i.path}`).join('\n')}`);
    });
  }
  if (sub === 'read') {
    if (!rest[0]) throw new UsageError('cos inbox read <id>');
    return inboxGuard(() => {
      const x = readItem(dir, rest[0]);
      console.log(`既読にしました: ${x.id}「${x.title}」`);
    });
  }
  if (sub === 'ack') {
    const { pos, opt } = parseArgs(rest, ['force']);
    if (!pos[0]) throw new UsageError('cos inbox ack <id> [--force]');
    if (process.env.COS_WORKER_ID) die(`指示を既読にできるのは CoS だけです（ここは作業セッション ${process.env.COS_WORKER_ID}）`);
    return inboxGuard(() => {
      const x = ackItem(dir, pos[0], { chiefDir: opt.force ? null : chiefDirSoft() ?? '/' });
      try {
        const ctx = repoCtx();
        registerChief(ctx, 'ack');
        logEvent(ctx, { kind: 'message-ack', item: x.id });
      } catch {
        // 記録できなくても既読は付いている
      }
      console.log(`既読にしました: ${x.id}「${x.title}」（画面に「CoS が読んだ」と出ます。返事は cos ask / review / todo / tell --reply-to ${x.id}）`);
    });
  }
  if (sub === 'link' || sub === 'unlink') {
    // 指示の派生（derivedFrom）: 続きの指示や新しい指示が、別の指示の「ついで」だったときに、その指示から派生したものとしてつなぐ・外す。この CoS 宛ての指示だけ
    const { pos, opt } = parseArgs(rest, []);
    if (!pos[0] || pos.length > 1 || (sub === 'unlink' && opt['derived-from'])) throw new UsageError(sub === 'link' ? 'cos inbox link <指示の id> [--derived-from <元の指示の id>]（続きの指示なら --derived-from を省くと元のスレッドの頭）' : 'cos inbox unlink <指示の id>');
    if (process.env.COS_WORKER_ID) die(`指示をつなげるのは CoS だけです（ここは作業セッション ${process.env.COS_WORKER_ID}）`);
    if ([pos[0], opt['derived-from']].some((v) => String(v ?? '').startsWith('@'))) die('別の Mac の指示はつなげません・外せません（その Mac の CoS が cos inbox link / unlink を打つ）');
    return inboxGuard(() => {
      const me = chiefDirSoft() ?? '/';
      if (sub === 'unlink') {
        const before = getItem(dir, pos[0]);
        const x = unlinkDerived(dir, pos[0], { chiefDir: me });
        console.log(`派生のつながりを外しました: ${x.id}「${x.title}」（派生元だった ${before.derivedFrom}）${x.replyTo ? `。元のスレッド ${x.replyTo} の続きに戻しました` : ''}`);
        return;
      }
      const before = getItem(dir, pos[0]);
      const x = linkDerived(dir, pos[0], opt['derived-from'] ?? null, { chiefDir: me });
      const src = getItem(dir, x.derivedFrom);
      console.log(`つなぎました: ${x.id}「${x.title}」は ${src.id}「${src.title}」から派生した指示です${before.replyTo ? `（スレッド ${before.replyTo} の続きから外し、新しいスレッドの頭にしました。返事は --reply-to ${x.id}。戻すなら cos inbox unlink ${x.id}）` : ''}。画面に「CoS がつないだ」と出て、ユーザーが外せます`);
    });
  }
  const { pos, opt } = parseArgs(argv, ['all', 'mine', 'json']);
  if (pos.length) throw new UsageError('cos inbox [--all] [--mine] [--json] | show <id> | read <id> | ack <id> [--force] | link <id> [--derived-from <id>] | unlink <id> | pending-hook | serve [--port N] [--ui-dir DIR] | service (install [--port N]|uninstall|status|plist [--port N])');
  const me = chiefDirSoft();
  const { items, skipped } = listItems(dir);
  let rows = sortInbox(items.filter((x) => opt.all || x.status === 'open'));
  if (opt.mine) rows = rows.filter((x) => sameDir(x.chief?.dir, me));
  if (opt.json) {
    console.log(JSON.stringify(rows, null, 2));
    return undefined;
  }
  const c = openCounts(items);
  console.log(`受け箱 ${dir}・未対応: 要返事 ${c.ask}・確認 ${c.review}・やること ${c.todo}・読むだけ ${c.tell}。${inboxUrlHint(dir)}`);
  for (const x of rows) {
    const mine = sameDir(x.chief?.dir, me) ? '★' : ' ';
    const old = isStaleItem(x) ? `・${STALE_ASK_DAYS}日以上` : '';
    const st = x.status === 'open' ? (x.kind === 'message' ? `  → CoS は未読${x.deliveredAt ? '（見張りは渡し済み）' : ''}` : '') : x.kind === 'message' ? `  → ${x.status === 'read' ? 'CoS が読んだ' : x.status}` : `  → ${{ answered: `返事 ${answerText(x)}${x.deliveredAt ? '' : '（CoS に未配達）'}`, read: '既読', withdrawn: `取り下げ${x.supersededBy ? `（${x.supersededBy} に置き換え）` : ''}` }[x.status] ?? x.status}`;
    console.log(`${mine}[${KIND_LABEL[x.kind] ?? x.kind}] ${x.id}  ${x.kind === 'message' ? 'ユーザー → ' : ''}${x.chief?.name}${x.worker ? ` / ${x.worker}` : ''}・${ago(x.createdAt)}${old}  ${x.title}${x.derivedFrom ? `（${x.derivedFrom} から派生${x.derivedBy === 'chief' ? '・CoS がつないだ' : ''}）` : ''}${st}`);
  }
  if (rows.length === 0) console.log(opt.all ? '（項目はありません）' : '（未対応の項目はありません）');
  if (skipped.length) console.log(`読めないファイル ${skipped.length} 件: ${skipped.map((s) => `${s.file}（${s.reason}）`).join('・')}`);
  if (me) console.log('★＝この CoS の項目');
  // 別の Mac の受け箱（remotes.json）を混ぜているのは画面のサーバーだけ。CLI の一覧を「全部」と読み違えないように1行出す
  const rmt = readRemotes(remotesFile()).remotes;
  if (rmt.length) console.log(`（別の Mac の受け箱 ${rmt.map((r) => r.name).join('・')} の項目はここに出ません。混ぜているのは画面だけ＝${inboxUrlHint(dir)}）`);
  return undefined;
}

function cmdInboxAnswer(argv) {
  const [id, choice, ...text] = argv;
  if (!id || choice === undefined) throw new UsageError('cos answer <id> <choice> [テキスト]（ask は選択肢の key・文章だけなら -。review は approve / reject。todo は done / cannot）');
  const x = answerItem(inboxDir(), id, { choice, text: text.join(' ') || null, via: 'cli' });
  if (closeTodoLine(x)?.changed) console.log(`もとの TODO の行も済にしました: ${x.todoLine.title}（${x.todoLine.file}）`);
  console.log(`返事を付けました: ${x.id}「${x.title}」→ ${answerText(x)}（${x.chief?.name} の cos watch が answered で拾います）`);
}

function cmdWithdraw(argv) {
  const { pos, opt } = parseArgs(argv, ['force']);
  if (!pos[0]) throw new UsageError('cos withdraw <id> [--force]');
  inboxGuard(() => {
    const x = withdrawItem(inboxDir(), pos[0], { chiefDir: opt.force ? null : chiefDirSoft() ?? '/' });
    console.log(`取り下げました: ${x.id}「${x.title}」`);
  });
}

// 画面を出す（127.0.0.1 だけ）。画面のファイルは --ui-dir（既定はスキルの inbox-ui/）＝ディレクトリを差し替えれば作り直せる。
function cmdInboxServe(argv) {
  const { opt } = parseArgs(argv, []);
  const port = Number(opt.port ?? process.env.COS_INBOX_PORT ?? INBOX_DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new UsageError(`--port が数ではありません: ${opt.port}`);
  const uiDir = resolve(opt['ui-dir'] ?? join(SKILL_DIR, 'inbox-ui'));
  if (!existsSync(join(uiDir, 'index.html'))) die(`画面のディレクトリに index.html がありません: ${uiDir}`);
  const dir = inboxDir();
  mkdirSync(dir, { recursive: true });
  // 承認待ちに画面から返事した・見回りで済んだと分かったら、terminal-notifier の通知も消す
  const tnBin = process.platform === 'darwin' ? binOnPath('terminal-notifier') ?? (existsSync('/opt/homebrew/bin/terminal-notifier') ? '/opt/homebrew/bin/terminal-notifier' : null) : null;
  const approvalDeps = tnBin ? { unnotify: (group) => execFileSync(tnBin, ['-remove', group], { stdio: 'ignore', timeout: 5000 }) } : {};
  // 別の Mac の受け箱（~/.cos/remotes.json）。毎回読み直す＝書き換えればサーバーを再起動しなくても効く
  const rfile = remotesFile();
  const server = serveInbox({ dir, port, uiDir, chiefStatus: chiefStatusFor, listFile: (c, key) => listFileFor(c.dir, key, { home: homedir() }), listItems: (c, key, o) => openListItems(c.dir, key, { home: homedir(), cache: listItemsCache, counts: listCounts, fresh: o?.fresh }), reportFile: reportFileFor, approvalDeps, remotes: () => readRemotes(rfile) });
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      const sv = serverInfo(dir);
      die(`ポート ${port} は使われています${sv?.port === port ? `（受け箱の画面がもう動いています: ${sv.url}・pid ${sv.pid}）` : `（${portOwner(port) || '別のプロセス'}。別のポートなら --port）`}`);
    }
    die(`画面を出せません: ${e.message}`);
  });
  server.on('listening', () => {
    const url = `http://127.0.0.1:${server.address().port}/`;
    // 同じ受け箱に画面がもう動いていれば、その記録は書き換えない（cos ask などが案内する画面は先に動いていたほう）
    const other = serverInfo(dir);
    // 記録が古い（その pid は生きているが、そのポートで誰も聞いていない＝pid の使い回し）なら書き換える
    if (other && other.pid !== process.pid && !portFree(other.port)) console.log(`（同じ受け箱の画面がもう動いています: ${other.url}・pid ${other.pid}。案内に出るのはそちらです）`);
    else writeServerInfo(dir, { pid: process.pid, port: server.address().port, url, uiDir, startedAt: now() });
    console.log(`CoS 受け箱: ${url}`);
    console.log(`受け箱 ${dir}・画面 ${uiDir}（止めるには Ctrl-C）`);
    const rm = readRemotes(rfile);
    if (rm.remotes.length) console.log(`別の Mac の受け箱も出します: ${rm.remotes.map((r) => `${r.name}（${r.url}）`).join('・')}（${rfile}）`);
    if (rm.error) console.log(`別の Mac の設定を読めません: ${rm.error}`);
  });
  const stop = () => {
    clearServerInfo(dir, process.pid);
    if (server.listening) clearWebNotify(dir, { port: server.address().port });
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

// ── 画面を launchd で常に動かす（cos inbox service install | uninstall | status | plist） ──
// install は ~/Library/LaunchAgents/<label>.plist を書いて launchctl bootstrap gui/<uid> で読み込む（入っていれば入れ直す）。
// plist は書く中身を標準出力に出すだけ（何も変えない）。

function serviceCtx(opt = {}) {
  const home = homedir();
  const port = Number(opt.port ?? INBOX_DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UsageError(`--port が数ではありません: ${opt.port}`);
  return {
    home, port,
    uid: process.getuid(),
    plist: join(home, 'Library', 'LaunchAgents', `${SERVICE_LABEL}.plist`),
    log: join(home, 'Library', 'Logs', 'cos-inbox.log'),
    // symlink のまま書く（たどらない）
    script: join(home, '.claude', 'skills', 'chief-of-staff', 'scripts', 'cos.mjs'),
    node: nodeOnPath(process.env.PATH) ?? process.execPath,
    inboxDir: process.env.COS_INBOX_DIR ? inboxDir() : null,
    pathEnv: process.env.PATH,
  };
}

function launchctl(args) {
  try {
    return { ok: true, out: execFileSync('launchctl', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
  } catch (e) {
    return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}`.trim() || e.message };
  }
}

function serviceLoaded(S) {
  const r = launchctl(['print', `gui/${S.uid}/${SERVICE_LABEL}`]);
  if (!r.ok) return null;
  return { pid: Number(/^\s*pid = (\d+)/m.exec(r.out)?.[1]) || null, state: /^\s*state = (.+)$/m.exec(r.out)?.[1] ?? '?', lastExit: /^\s*last exit code = (.+)$/m.exec(r.out)?.[1] ?? null };
}

function serviceBootout(S) {
  if (!serviceLoaded(S)) return false;
  launchctl(['bootout', `gui/${S.uid}/${SERVICE_LABEL}`]);
  for (let i = 0; i < 50 && serviceLoaded(S); i++) sleep(100); // 止まり切るまで待つ（すぐ bootstrap すると失敗する）
  if (serviceLoaded(S)) die(`サービス ${SERVICE_LABEL} を止められません（launchctl bootout gui/${S.uid}/${SERVICE_LABEL}）`);
  return true;
}

// 127.0.0.1:<port> が空いているか（別のプロセスで試しに listen する）。
function portFree(port) {
  try {
    execFileSync(process.execPath, ['-e', `const s=require('net').createServer();s.once('error',()=>process.exit(1));s.listen(${port},'127.0.0.1',()=>s.close(()=>process.exit(0)));`], { stdio: 'ignore', timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

function portOwner(port) {
  try {
    return execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').slice(1).map((l) => l.split(/\s+/).slice(0, 2).join(' pid ')).join('・');
  } catch {
    return '';
  }
}

function logTail(S, n = 5) {
  try {
    return readFileSync(S.log, 'utf8').trim().split('\n').slice(-n).join('\n');
  } catch {
    return '';
  }
}

function cmdInboxService(argv) {
  const [sub, ...rest] = argv;
  const usage = 'cos inbox service (install [--port N] | uninstall | status | plist [--port N])';
  if (!['install', 'uninstall', 'status', 'plist'].includes(sub)) throw new UsageError(usage);
  const { opt } = parseArgs(rest, []);
  const S = serviceCtx(opt);
  const xml = servicePlist({ node: S.node, script: S.script, port: S.port, log: S.log, home: S.home, inboxDir: S.inboxDir, pathEnv: S.pathEnv });
  if (sub === 'plist') {
    process.stdout.write(xml);
    return;
  }
  if (process.platform !== 'darwin') die('cos inbox service は macOS（launchd）だけです。ほかでは cos inbox serve を自分で常駐させてください');
  if (sub === 'status') {
    const l = serviceLoaded(S);
    const sv = serverInfo(inboxDir());
    console.log(`plist: ${existsSync(S.plist) ? S.plist : 'ありません（cos inbox service install）'}`);
    console.log(`launchd: ${l ? `読み込み済み（${l.state}${l.pid ? `・pid ${l.pid}` : ''}${l.lastExit ? `・前回の終了 ${l.lastExit}` : ''}）` : '読み込まれていません'}`);
    console.log(`画面: ${sv ? `${sv.url}（pid ${sv.pid}${l?.pid && l.pid !== sv.pid ? '＝launchd の外で起動したもの' : ''}）` : '動いていません'}`);
    console.log(`ログ: ${S.log}`);
    if (l && !l.pid) {
      const t = logTail(S);
      if (t) console.log(`ログの最後:\n${t}`);
    }
    if (!l || !sv) process.exitCode = 1;
    return;
  }
  if (sub === 'uninstall') {
    const was = serviceBootout(S);
    const had = existsSync(S.plist);
    rmSync(S.plist, { force: true });
    console.log(was || had ? `外しました: ${SERVICE_LABEL}（${S.plist}）` : `入っていません: ${SERVICE_LABEL}`);
    return;
  }
  // install（入っていれば入れ直す）
  if (!existsSync(S.script)) die(`${S.script} がありません（スキルの symlink ~/.claude/skills/chief-of-staff を確かめてください）`);
  if (!existsSync(S.node)) die(`node が見つかりません: ${S.node}`);
  const again = serviceBootout(S);
  if (!portFree(S.port)) {
    const who = portOwner(S.port);
    die(`ポート ${S.port} は使われています${who ? `（${who}）` : ''}。手で起動した cos inbox serve なら止めてから、もう一度 install してください（別のポートなら --port）。${again ? '前のサービスは止めたままです。' : 'サービスは入れていません。'}`);
  }
  mkdirSync(dirname(S.plist), { recursive: true });
  mkdirSync(dirname(S.log), { recursive: true });
  writeAtomic(S.plist, xml);
  const r = launchctl(['bootstrap', `gui/${S.uid}`, S.plist]);
  if (!r.ok) die(`launchctl bootstrap に失敗しました: ${r.out}\nplist: ${S.plist}`);
  // 起動して画面が応えるまで待つ（応えなければ、ログの最後を出して失敗にする）
  const dir = inboxDir();
  let sv = null;
  for (let i = 0; i < 50; i++) {
    sv = serverInfo(dir);
    if (sv && sv.port === S.port && sv.pid === serviceLoaded(S)?.pid) break;
    sv = null;
    sleep(200);
  }
  if (!sv) die(`サービスは読み込みましたが、画面が起動していません。ログ ${S.log} の最後:\n${logTail(S) || '（空）'}`);
  console.log(`${again ? '入れ直しました' : '入れました'}: ${SERVICE_LABEL}（${S.plist}）`);
  console.log(`画面: ${sv.url}（pid ${sv.pid}・ログイン時に起動し、落ちたら起こし直します）・ログ: ${S.log}`);
  console.log('dotfiles を更新したら、もう一度 cos inbox service install で新しい版に入れ替わります。');
}

// cos status の1行（この CoS の未対応と、全 CoS の返事待ち）。
function inboxLine(ctx) {
  try {
    const dir = inboxDir();
    const { items } = listItems(dir);
    if (items.length === 0) return null;
    const own = items.filter((x) => sameDir(x.chief?.dir, ctx.root));
    const mine = openCounts(own);
    const { n: myN, over } = overLimit(own, ctx.cfg.inboxMaxOpen);
    const { n } = overLimit(items, 0);
    const undelivered = answeredFor(items, ctx.root).length;
    const unacked = unackedFor(items, ctx.root);
    const waiting = threadsWaitingCos(items, ctx.root);
    const waitLine = waiting.length ? `\n受け箱: ユーザーが答えたまま CoS の続きが出ていない指示 ${waiting.length} 件（画面に「CoS の番」と出ています。続きか、終わったなら cos tell --reply-to <id> --closes で締めの報告を出す）:\n${waiting.map((x) => `  ・指示 ${x.id} の続きの報告がまだ（最後の答え ${fmtWhen(Date.parse(x.at))}「${x.item.title}」）「${x.title}」`).join('\n')}` : '';
    return `受け箱: この CoS の未対応 要返事 ${mine.ask}・確認 ${mine.review}・やること ${mine.todo}・読むだけ ${mine.tell}${undelivered ? `・答えが付いて未読 ${undelivered} 件（cos watch が answered で出す）` : ''}${unacked.length ? `・ユーザーからの指示で未読 ${unacked.length} 件（${unacked.map((x) => x.id).join('・')}。cos inbox show <id> で読み、cos inbox ack <id>）` : ''}・この CoS の返事待ち ${myN} 件（上限 ${ctx.cfg.inboxMaxOpen}${over ? '＝超えています。新しい依頼を立てる前にユーザーに一言断る' : ''}）／全 CoS の返事待ち ${n} 件（参考）。${inboxUrlHint(dir)}${waitLine}`;
  } catch (e) {
    return `受け箱を読めません: ${e.message}`;
  }
}

// 報告書が「完了」のまま staleDoneReviewDays 日たっても片付いていない作業セッションに、確認依頼を1回だけ出す。
// ただしブランチがマージ済みか push 済みで未コミットも無ければ（autoCloseVia）、聞かずに cos close と同じ片付けをする。
// 引き継ぎ（shared）・--no-worktree（detached）は、題の「PR #N」が MERGED・CLOSED なら同じく片付ける（prAutoCloseVia・gh は対象のリポジトリで）。
// 確認依頼を出し済みでも同じ条件で片付け、未対応のまま残っている確認依頼は取り下げる（試すのは1時間に1回・autoClosePlan）。
// { reviews: 出した項目, closed: 片付けた件の出来事（event 'auto-closed'） } を返す。cos watch が10分に1回呼ぶ（LLM を起こさずに、取り込み待ちをユーザーの画面に出す）。
// --no-worktree（detached）の worktree の HEAD に、どこにも無いコミットがあるか（本体の HEAD にもリモートのブランチにも含まれない）。
// 確かめられなければ true（消すと失うかもしれないものは片付けない）。
function strandedHead(ctx, w) {
  if (!existsSync(w.cwd ?? '')) return false; // worktree が無ければ失うものも無い
  const head = gitTry(['rev-parse', 'HEAD'], w.cwd);
  if (!head.ok) return true;
  if (gitOk(['merge-base', '--is-ancestor', head.out, 'HEAD'], gitDirOf(ctx, w))) return false;
  const r = gitTry(['branch', '-r', '--contains', head.out], w.cwd);
  return !(r.ok && remoteBranchesContaining(r.out).length > 0);
}

function autoStaleReviews(ctx, led, { tried = new Map() } = {}) {
  const none = { reviews: [], closed: [] };
  const days = Number(ctx.cfg.staleDoneReviewDays);
  if (!(days > 0)) return none;
  // direct（ユーザーが直接やり取り中）の作業セッションには出さない・自動でも片付けない
  const open = Object.values(led.workers).filter((w) => w.state !== 'closed' && !w.direct);
  if (open.length === 0) return none;
  const stale = staleWorkers({ ...ctx, cfg: { ...ctx.cfg, staleDoneHours: days * 24 } }, open);
  if (stale.length === 0) return none;
  const dir = inboxDir();
  const out = [];
  const closed = [];
  const items = listItems(dir).items;
  const notYet = new Set(staleReviewTargets(stale, items, ctx.root, led.workers).map((s) => s.id));
  const fetched = new Set(); // fetch は git ディレクトリごとに1回
  for (const s of autoClosePlan(stale, notYet, led.workers, { tried })) {
    const w = led.workers[s.id];
    if (s.tryClose) {
      tried.set(w.id, Date.now());
      try {
        const st = workerGitState(ctx, w, { log: () => {}, fetched });
        let via;
        let pr = null;
        if (w.where === 'worktree') {
          via = autoCloseVia({ where: w.where, ...st });
        } else {
          pr = prNumberInTitle(w.title);
          const report = readReport(w).state;
          let prState = null;
          if (report === '完了') {
            try {
              prState = execFileSync('gh', ['pr', 'view', String(pr), '--json', 'state', '-q', '.state'], { cwd: gitDirOf(ctx, w), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 }).trim();
            } catch {
              // gh が無い・認証切れ・通信の失敗は、今までどおり確認依頼
            }
          }
          via = prAutoCloseVia({ where: w.where, title: w.title, report, prState, dirty: w.where === 'detached' && !existsSync(w.cwd ?? '') ? '' : st.dirty, stranded: w.where === 'detached' && strandedHead(ctx, w) });
        }
        if (via) {
          const { archive, teardown } = closeWorker(ctx, w, { ...st, auto: via });
          // 出してあった確認依頼が未対応で残っていれば取り下げる（片付いたものをユーザーに聞き続けない）
          const withdrawn = [];
          for (const x of openReviewsOf(items, ctx.root, w.id)) {
            try {
              withdrawItem(dir, x.id, { chiefDir: ctx.root });
              withdrawn.push(x.id);
            } catch (e) {
              console.error(`cos watch: ${w.id} の確認依頼 ${x.id} を取り下げられませんでした: ${e.message}`);
            }
          }
          // 元の指示がまだ締まっていなければ出来事に添える（autoClosedLine が知らせの1行を足す）。取り下げた確認依頼は数えない
          const uc = unclosedFor(ctx, w, items.map((x) => (withdrawn.includes(x.id) ? { ...x, status: 'withdrawn' } : x)));
          closed.push({ event: 'auto-closed', id: w.id, title: w.title ?? w.id, via, ...(pr ? { pr } : { branch: w.branch }), ...(via === 'pushed' ? { remote: st.pushed } : {}), archive, ...(withdrawn.length ? { withdrawn } : {}), ...(teardown ? { teardown } : {}), ...(uc ? { unclosed: { id: uc.id, title: uc.title } } : {}) });
          continue;
        }
      } catch (e) {
        // 片付けられなければ今までどおり確認依頼を出す（ユーザーの承認の後に CoS が cos close で片付ける）
        console.error(`cos watch: ${w.id} を自動で片付けられませんでした${s.review ? '（確認依頼を出します）' : ''}: ${e.message}`);
      }
    }
    if (!s.review) continue; // 確認依頼は出し済み
    const rep = readReport(w);
    const summary = rep.text ? recordSection(rep.text, '要約') : null;
    const item = createItem(dir, {
      kind: 'review',
      chief: chiefOf(ctx),
      worker: w.id,
      tag: `stale-done:${w.id}`,
      replyTo: workerReplyTo(dir, w, chiefOf(ctx).dir),
      title: `${w.id}${w.title && w.title !== w.id ? `（${w.title}）` : ''}: 完了から ${Math.floor(s.ms / DAY_MS)} 日、取り込まれていません`,
      body: [
        `作業セッション **${w.id}** の報告書が「完了」になってから ${Math.floor(s.ms / DAY_MS)} 日たちましたが、取り込み（マージ・片付け）が済んでいません。`,
        '',
        '- **承認** → CoS が取り込んで片付けます。',
        '- **差し戻し** → コメントに「捨てる」か、直してほしい点を書いてください。',
        ...(summary ? ['', '### 報告書の要約', '', summary.split('\n').slice(0, 40).join('\n')] : []),
      ].join('\n'),
      links: existsSync(w.report ?? '') ? [{ label: '報告書', href: pathToFileURL(w.report).href }] : [],
      repo: githubRepoFor(ctx, w),
    });
    notifyNew(item);
    out.push(item);
  }
  return { reviews: out, closed };
}

// ───────── TODO ファイル（cos todo-file list / add / done / undo） ─────────
// cos.json の todoFiles（Markdown）を、手で書き換えずにコマンドで触る。本体は todofile.mjs（受け箱の画面の /api/todos と同じ関数）。
// 受け箱の「やること」（cos todo）とは別物: こちらはユーザーの TODO の行で、足しても済にしても CoS も見張りも起こさない。

const TODO_FILE_USAGE = `cos todo-file list [--due] [--all] [--json] [--file F]
cos todo-file add "<やること>" [--due 11/28|2026-12-01|いつでも] [--note 補足] [--channel slack|mail] [--from 〇〇さん] [--link URL] [--file F] [--no-commit]
cos todo-file done <id か番号> [--note 一言] [--file F] [--no-commit]
cos todo-file undo <id か番号> [--file F] [--no-commit]`;

function todoGuard(fn) {
  try {
    return fn();
  } catch (e) {
    if (e instanceof TodoError) die(e.message);
    throw e;
  }
}

// この CoS の TODO ファイル（絶対パス）。--file があればその1つ（todoFiles にあるものだけ。名前だけでもよい）。
function todoFilesFor(ctx, pick = null) {
  const files = todoFilesOf(ctx.root, homedir());
  if (files.length === 0) die(`この CoS に TODO ファイルがありません（${ctx.cfgFile} の todoFiles に書く。例: "todoFiles": ["TODO.md"]）`);
  if (!pick) return files;
  const abs = resolveTodoPath(pick, process.cwd(), homedir());
  const hit = files.filter((f) => f === abs || sameDir(f, abs) || basename(f) === pick || relative(ctx.root, f) === pick);
  if (hit.length !== 1) die(`--file ${pick} は、この CoS の TODO ファイルではありません（${files.join('・')}）`);
  return hit;
}

export function todoRowText(t, today) {
  const st = dueState(t, today);
  const mark = t.done ? '' : { overdue: '過ぎた', today: '今日', startable: '着手できる', future: '', noted: '', anytime: '', unreadable: '読めない行' }[st];
  const due = t.readable ? t.dueText : '';
  return `${String(`#${t.n}`).padEnd(4)} ${t.id.padEnd(8)}  ${t.done ? '[x]' : '[ ]'} ${mark ? `【${mark}】` : ''}${due ? `${due}: ` : ''}${t.title}${t.note ? ` ${t.note}` : ''}${t.doneOn ? `（済 ${t.doneOn}${t.doneNote ? `: ${t.doneNote}` : ''}）` : ''}`;
}

function cmdTodoFile(argv) {
  const [sub = 'list', ...rest] = argv;
  const today = localDay(Date.now());
  if (sub === 'list' || sub === 'ls') {
    // list の --due は「期日の来たものだけ」（値を取らない）。締切が今日か過ぎたものと、着手日が来たもの（後で確かめる約束は着手日で書くため）
    const { pos, opt } = parseArgs(rest, ['due', 'all', 'json']);
    if (pos.length) throw new UsageError(TODO_FILE_USAGE);
    const ctx = repoCtx();
    const files = todoFilesFor(ctx, opt.file ?? null);
    registerChief(ctx, 'todo-file');
    const out = files.map((file) => {
      let todos = [];
      let error = null;
      try {
        todos = sortTodos(readTodoFile(file, today), today);
      } catch (e) {
        error = e.code || e.message;
      }
      if (!opt.all) todos = todos.filter((t) => !t.done);
      if (opt.due) todos = todos.filter((t) => !t.done && ['overdue', 'today', 'startable'].includes(dueState(t, today)));
      return { file, error, todos: todos.map((t) => ({ ...t, state: t.done ? 'done' : dueState(t, today) })) };
    });
    if (opt.json) return console.log(JSON.stringify({ today, files: out }, null, 2));
    for (const f of out) {
      console.log(`${f.file}${f.error ? `（読めません: ${f.error}）` : `・${opt.due ? '期日の来た' : opt.all ? '全部で' : '未完了'} ${f.todos.length} 件`}`);
      for (const t of f.todos) console.log(`  ${todoRowText(t, today)}`);
    }
    console.log('（済にする: cos todo-file done <id か #番号>・足す: cos todo-file add "<やること>" --due 11/28。番号は行を足す・消すとずれるので、直前の list のものを使う）');
    return undefined;
  }
  if (!['add', 'done', 'undo'].includes(sub)) throw new UsageError(TODO_FILE_USAGE);
  const { pos, opt } = parseArgs(rest, ['no-commit']);
  if (process.env.COS_WORKER_ID) die(`TODO ファイルを書き換えられるのは CoS だけです（ここは作業セッション ${process.env.COS_WORKER_ID}）`);
  const ctx = repoCtx();
  const files = todoFilesFor(ctx, opt.file ?? null);
  registerChief(ctx, 'todo-file');
  const commit = !opt['no-commit'];
  const tail = (r, file) => `${file}${r.commit.committed ? `・コミット ${r.commit.sha}` : r.commit.reason ? `・コミットできませんでした（書き換えは残っています）: ${r.commit.reason}` : ''}`;
  return todoGuard(() => {
    if (sub === 'add') {
      if (pos.length !== 1) throw new UsageError(TODO_FILE_USAGE);
      if (files.length > 1) die(`TODO ファイルが複数あります。--file で選んでください（${files.join('・')}）`);
      // 返事待ちの行: --channel（経路の印 `経路: mail`）・--from（〇〇さんから）・--link（その経路で開くリンク）を補足に書く
      const r = addTodoToFile(files[0], { title: pos[0], due: opt.due ?? null, note: opt.note ?? null, channel: opt.channel ?? null, from: opt.from ?? null, link: opt.link ?? null }, { today, commit });
      console.log(r.todo.id);
      console.error(`TODO に足しました: ${r.todo.dueText}: ${r.todo.title}（${tail(r, files[0])}）`);
      return undefined;
    }
    if (pos.length !== 1) throw new UsageError(TODO_FILE_USAGE);
    // どのファイルの行か: 1つに決まるファイルを探す（番号は、ファイルが複数あるなら --file が要る）
    let file = files[0];
    if (files.length > 1) {
      if (/^#?\d{1,4}$/.test(pos[0])) die(`TODO ファイルが複数あるときは、番号ではなく id を使うか --file で選んでください（${files.join('・')}）`);
      const hit = files.filter((f) => {
        try {
          findTodo(readTodoFile(f, today), pos[0]);
          return true;
        } catch {
          return false;
        }
      });
      if (hit.length !== 1) die(hit.length ? `${pos[0]} は複数のファイルにあります。--file で選んでください（${hit.join('・')}）` : `その行はありません: ${pos[0]}（cos todo-file list で見直す）`);
      file = hit[0];
    }
    const done = sub === 'done';
    const r = setTodoDoneInFile(file, pos[0], done, { today, note: done ? opt.note ?? null : null, commit });
    console.log(r.todo.id);
    console.error(r.changed ? `${done ? '済にしました' : '未完了に戻しました'}: ${r.todo.title}（${tail(r, file)}）` : `もう${done ? '済' : '未完了'}です: ${r.todo.title}（${file}）`);
    return undefined;
  });
}

// ───────── 課題リスト・タスクリスト（cos issue / cos task）。本体は issuelist.mjs ─────────

const ISSUE_USAGE = (k) => `cos ${k} lists [--json]
cos ${k} fields <リストの id>
cos ${k} list <リストの id> [--open] [--limit N] [--json]
cos ${k} show <リストの id> <ref> [--json]
cos ${k} add <リストの id> --title T [--field 名=値 ...] [--body TEXT | --body-file F] [--dry-run] [--no-commit]
cos ${k} check [<リストの id>]`;

async function cmdIssue(kind, argv) {
  const [sub = 'lists', ...rest0] = argv;
  const { multi, rest } = takeMulti(rest0, ['field']);
  const { pos, opt } = parseArgs(rest, ['open', 'json', 'dry-run', 'no-commit']);
  const ctx = repoCtx();
  const key = kind === 'issue' ? 'issueLists' : 'taskLists';
  const word = kind === 'issue' ? '課題' : 'タスク';
  const lists = ctx.cfg[key];
  const pick = (id) => {
    if (!id) throw new UsageError(ISSUE_USAGE(kind));
    const l = lists.find((x) => x.id === id);
    if (!l) die(`${word}リスト「${id}」はありません（${lists.map((x) => x.id).join('・') || `${ctx.cfgFile} の ${key} が空`}）`);
    return l;
  };
  const run = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ListError) die(e.message);
      throw e;
    }
  };
  if (sub === 'lists') {
    if (opt.json) return console.log(JSON.stringify(lists.map((l) => ({ id: l.id, type: l.type, description: l.description, rules: l.rules || undefined, fromTodoFiles: l.fromTodoFiles || undefined })), null, 2));
    if (!lists.length) return console.log(`${word}リストはありません（${ctx.cfgFile} の ${key}）`);
    console.log(`${word}リスト（${lists.length}）:`);
    for (const l of lists) console.log(`  ${l.id.padEnd(16)} ${l.type.padEnd(8)} ${l.description}${l.rules ? `\n  ${''.padEnd(25)}使い分け: ${l.rules}` : ''}`);
    console.log(`（使い分けのドキュメントがあるリストは、載せる前にそれを読む。description・使い分けを読んでも決まらなければユーザーに聞く。項目: cos ${kind} fields <id>）`);
    return undefined;
  }
  if (sub === 'fields') return console.log(fieldsText(pick(pos[0])));
  if (sub === 'list' || sub === 'ls') {
    const l = pick(pos[0]);
    const items = await run(() => listListItems(l, { open: Boolean(opt.open), limit: Number(opt.limit ?? 50) }));
    if (opt.json) return console.log(JSON.stringify(items.map(({ raw, ...x }) => x), null, 2));
    console.log(`${l.id}・${opt.open ? '未完了' : '全部'} ${items.length} 件${items.length >= Number(opt.limit ?? 50) ? '（--limit で増やせる）' : ''}`);
    for (const it of items) {
      const f = Object.entries(it.fields).filter(([k, v]) => v !== '' && k !== 'note').map(([k, v]) => `${k}=${v}`).join(' ');
      console.log(`  ${it.closed ? '[済] ' : ''}${it.title}${f ? `  (${f})` : ''}\n      ref: ${it.url ?? it.ref}`);
    }
    return undefined;
  }
  if (sub === 'show') {
    const l = pick(pos[0]);
    if (!pos[1]) throw new UsageError(ISSUE_USAGE(kind));
    const it = await run(() => showItem(l, pos[1]));
    if (opt.json) return console.log(JSON.stringify(it, null, 2));
    console.log(`${it.closed ? '[済] ' : ''}${it.title}\n  ref: ${it.url ?? it.ref}`);
    for (const [k, v] of Object.entries(it.properties ?? it.fields)) if (v !== '') console.log(`  ${k}: ${v}`);
    if (it.body) console.log(`\n${it.body}`);
    return undefined;
  }
  if (sub === 'add') {
    const l = pick(pos[0]);
    if (pos.length !== 1) throw new UsageError(ISSUE_USAGE(kind));
    const pairs = multi.field.map((x) => {
      const i = x.indexOf('=');
      if (i <= 0) throw new UsageError(`--field は 名=値 の形: ${x}`);
      return [x.slice(0, i).trim(), x.slice(i + 1)];
    });
    const body = opt['body-file'] ? readFileSync(opt['body-file'], 'utf8') : opt.body ?? '';
    if (l.type === 'local-md' && !opt['dry-run'] && process.env.COS_WORKER_ID && l.fromTodoFiles) die(`TODO ファイルに足せるのは CoS だけです（ここは作業セッション ${process.env.COS_WORKER_ID}）`);
    const r = await run(() => addItem(l, { title: opt.title, body, pairs }, { dryRun: Boolean(opt['dry-run']), commit: !opt['no-commit'] }));
    if (r.dryRun) {
      console.error(`（--dry-run: 書いていません。検査は通りました）`);
      return console.log(JSON.stringify(r.line ?? r.gh ?? r.notion, null, 2));
    }
    console.log(r.ref);
    console.error(`${l.id} に足しました: ${r.title}${r.commit?.committed ? `（コミット ${r.commit.sha}）` : r.commit?.reason ? `（コミットできませんでした: ${r.commit.reason}）` : ''}${kind === 'issue' ? `\n  この課題で作業セッションを立てるなら: cos spawn … --issue ${l.id}:${r.ref}` : ''}`);
    return undefined;
  }
  if (sub === 'check') {
    // 形は repoCtx で済んでいる（違えばここまで来ない）。届くか・実物と合うかを両方のリストで見る。
    const targets = [...ctx.cfg.issueLists, ...ctx.cfg.taskLists].filter((l) => !pos[0] || l.id === pos[0]);
    if (pos[0] && !targets.length) die(`リスト「${pos[0]}」はありません`);
    console.log(`${ctx.cfgFile}: 形 OK（課題リスト ${ctx.cfg.issueLists.length}・タスクリスト ${ctx.cfg.taskLists.length}）`);
    let bad = 0;
    for (const l of targets) {
      const r = await checkList(l);
      bad += r.errors.length;
      console.log(`${r.errors.length ? 'NG' : 'OK'} ${l.kind === 'issue' ? '課題' : 'タスク'} ${l.id}（${l.type}）${r.info.length ? `  ${r.info.join('・')}` : ''}`);
      for (const e of r.errors) console.log(`    ずれ: ${e}`);
      for (const w of r.warnings) console.log(`    注意: ${w}`);
    }
    if (!ctx.cfg.issueLists.length) console.log('（issueLists が無いので cos spawn の関所はありません）');
    if (bad) {
      console.log(`ずれ ${bad} 件`);
      process.exitCode = 1;
    }
    return undefined;
  }
  throw new UsageError(ISSUE_USAGE(kind));
}

// cos is-chief [--session SID]: このセッションが CoS か（cos-watch の mod が、CoS のセッションでだけ動くために呼ぶ）。
// COS_CHIEF=1（cos chief で起動）か、chief.json に記録されたセッションなら 0 で終わり、判定の語を出す。それ以外は 1。
function cmdIsChief(argv) {
  const { opt } = parseArgs(argv, []);
  const sid = typeof opt.session === 'string' ? opt.session : process.env.CLAUDE_CODE_SESSION_ID;
  let sessions;
  try {
    const cwd = process.env.COS_ROOT && existsSync(process.env.COS_ROOT) ? process.env.COS_ROOT : process.cwd();
    const file = join(locate(cwd, process.env.COS_DIR).dir, 'chief.json');
    sessions = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).sessions : undefined;
  } catch {
    sessions = undefined;
  }
  const d = knownOnlyDecision({ env: process.env, sid, sessions });
  console.log(d);
  if (d !== 'chief' && d !== 'emit') process.exitCode = 1;
}

function cmdRoot(argv) {
  const { opt } = parseArgs(argv, ['sub']);
  const ctx = repoCtx();
  console.log(opt.sub ? ctx.sub : ctx.root);
}

function selfTestStall(assert) {
  const T = Date.parse('2026-11-21T10:00:00Z');
  const w = (o) => ({ id: 'A', agent: 'a', lastSeen: { status: 'idle', seq: 3 }, lastSeenAt: '2026-11-21T09:00:00Z', ...o });
  const prog = () => '進行中';
  assert(detectStalled([w()], T, 20 * 60_000, prog).length === 1, '1時間「進行中」のまま idle なら stalled');
  assert(detectStalled([w({ lastSeenAt: '2026-11-21T09:50:00Z' })], T, 20 * 60_000, prog).length === 0, '10分なら出さない');
  assert(detectStalled([w()], T, 20 * 60_000, () => '完了').length === 0, '完了なら出さない');
  assert(detectStalled([w({ lastSeen: { status: 'working', seq: 3 } })], T, 20 * 60_000, prog).length === 0, '作業中なら出さない');
  assert(detectStalled([w({ stallNotified: '3' })], T, 20 * 60_000, prog).length === 0, '同じ止まりは一度だけ');
  assert(detectStalled([w({ stallNotified: '2' })], T, 20 * 60_000, prog).length === 1, '別の止まりはまた出す');
  assert(detectStalled([w({ lastSeenAt: undefined, startedAt: '2026-11-21T08:00:00Z' })], T, 20 * 60_000, prog).length === 1, 'lastSeenAt が無ければ startedAt');
  // 「質問」のまま放置
  const q = () => '質問';
  const sq = detectStalled([w()], T, 20 * 60_000, q);
  assert(sq.length === 1 && sq[0].report === '質問', '「質問」のまま 20 分を過ぎ cos send が無ければ stalled');
  assert(detectStalled([w({ lastSendAt: '2026-11-21T08:30:00Z' })], T, 20 * 60_000, q).length === 1, '止まるより前の cos send は答えに数えない');
  assert(detectStalled([w({ lastSendAt: '2026-11-21T09:30:00Z' })], T, 20 * 60_000, q).length === 0, '止まってから cos send していれば出さない');
  assert(detectStalled([w({ lastSendAt: 'こわれた' })], T, 20 * 60_000, q).length === 1, '読めない lastSendAt は送っていないとみなす');
  assert(detectStalled([w({ lastSeenAt: '2026-11-21T09:50:00Z' })], T, 20 * 60_000, q).length === 0, '「質問」でも 10 分なら出さない');
  assert(detectStalled([w()], T, 20 * 60_000, () => '中断').length === 0 && detectStalled([w()], T, 20 * 60_000, () => null).length === 0, '中断・読めない報告書は出さない');
  assert(screenShowsApiError('⏺ API Error: Connection lost mid-response.'), 'API Error を見つける');
  assert(!screenShowsApiError('ラベルをつなぎました'), '普通の画面は API エラーでない');
}

function selfTestAlert(assert) {
  const kind = (ev, on) => alertFor(ev, on)?.kind ?? null;
  const lvl = (ev) => alertFor(ev)?.level ?? null;
  // 鳴らす
  assert(kind({ id: 'A', status: 'blocked' }) === 'blocked' && lvl({ id: 'A', status: 'blocked' }) === 'urgent', 'alert: 承認待ちは urgent');
  assert(kind({ id: 'A', status: 'blocked', startBlocked: true }) === 'start-blocked', 'alert: 起動時の承認待ち');
  assert(kind({ event: 'deploy-failed', id: 'app@1', repo: 'o/r', sha: 'abcdef123', failed: [{ workflow: 'deploy' }] }) === 'deploy-failed', 'alert: デプロイ失敗');
  assert(kind({ id: 'A', status: 'stalled', apiError: true }) === 'stalled' && lvl({ id: 'A', status: 'stalled', apiError: true }) === 'urgent', 'alert: API エラーで止まったのは urgent');
  assert(kind({ id: 'A', status: 'stalled', report: '進行中' }) === 'stalled' && lvl({ id: 'A', status: 'stalled', report: '進行中' }) === 'info', 'alert: API エラーの無い stalled は info');
  const sq = alertFor({ id: 'A', status: 'stalled', report: '質問' });
  assert(sq?.level === 'info' && sq.title === 'A 質問が放置', `alert: 「質問」の放置は info で別の件名: ${sq?.title}`);
  assert(alertFor({ id: 'A', status: 'stalled', report: '進行中' }).title !== alertFor({ id: 'A', status: 'stalled', apiError: true }).title, 'alert: API エラーとそれ以外は件名を分ける（重複の抑えを別にする）');
  assert(kind({ id: 'A', status: 'gone', report: '進行中' }) === 'gone', 'alert: 途中でいなくなった');
  assert(kind({ id: 'A', status: 'gone', report: null }) === 'gone', 'alert: 報告書が読めずいなくなった');
  assert(lvl({ id: 'A', status: 'done', report: '質問' }) === 'info' && lvl({ id: 'A', status: 'idle', report: '質問' }) === 'info', 'alert: 質問は info');
  // 鳴らさない
  assert(kind({ id: 'A', status: 'stalled', report: '進行中' }, ['blocked']) === null, 'alert: alertOn に stalled が無ければ info でも鳴らさない');
  assert(kind({ id: 'A', status: 'gone', report: '完了' }) === null, 'alert: 完了していなくなったのは鳴らさない');
  assert(kind({ id: 'A', status: 'done', report: '完了' }) === null && kind({ id: 'A', status: 'idle', report: '進行中' }) === null, 'alert: 完了・進行中のターン終わりは鳴らさない');
  assert(kind({ event: 'deploy-done', id: 'x', repo: 'o/r', sha: 'a', runs: [] }) === null, 'alert: deploy-done は鳴らさない');
  assert(kind({ event: 'deploy-missing', id: 'x', repo: 'o/r', sha: 'a' }) === null && kind({ event: 'timeout' }) === null && kind({ event: 'retro-due' }) === null, 'alert: missing・timeout・retro-due は鳴らさない');
  // alertOn で切る
  assert(kind({ id: 'A', status: 'blocked' }, ['deploy-failed']) === null, 'alert: alertOn に無い種類は鳴らさない');
  assert(kind({ id: 'A', status: 'blocked' }, []) === null, 'alert: alertOn が空なら鳴らさない');
  assert(kind({ id: 'A', status: 'blocked' }, ['blocked']) === 'blocked', 'alert: alertOn にあれば鳴らす');
  // 重複の抑え
  const T = Date.parse('2026-11-22T10:00:00Z');
  const W = 10 * 60_000;
  let r = alertThrottle({}, 'X', T, W);
  assert(r.fire && r.next.X === new Date(T).toISOString(), 'alert: 初めては鳴らす');
  r = alertThrottle(r.next, 'X', T + 5 * 60_000, W);
  assert(!r.fire && r.next.X === new Date(T).toISOString(), 'alert: 10 分のうちの同じ件は鳴らさない（時刻も延ばさない）');
  assert(alertThrottle(r.next, 'Y', T + 5 * 60_000, W).fire, 'alert: 別の件は鳴らす');
  r = alertThrottle(r.next, 'X', T + 11 * 60_000, W);
  assert(r.fire, 'alert: 10 分を過ぎたらまた鳴らす');
  assert(!Object.hasOwn(alertThrottle({ Z: new Date(T - 60 * 60_000).toISOString() }, 'X', T, W).next, 'Z'), 'alert: 古い記録は捨てる');
  assert(alertThrottle({ X: 'こわれた' }, 'X', T, W).fire, 'alert: 読めない時刻は鳴らす');
  // 出し方
  const c = alertCommands('urgent', 'T', 'B', 'darwin');
  assert(c[0][0] === 'herdr' && c[0][1].join(' ') === 'notification show T --body B --sound request', 'alert: urgent は request の音');
  assert(alertCommands('info', 'T', 'B', 'linux')[0][1].at(-1) === 'done' && alertCommands('info', 'T', 'B', 'linux').length === 1, 'alert: info は done の音・macOS 以外は予備なし');
  assert(c[1][0] === 'osascript' && c[1][1][1].includes('with title "T"'), 'alert: macOS の予備');
  assert(alertCommands('urgent', 'a"b', 'c\\d', 'darwin')[1][1][1].startsWith('display notification "c\\\\d" with title "a\\"b"'), 'alert: osascript の引用');
  assert(alertCommands('urgent', 'T', 'B', 'darwin', { web: true }).length === 1, 'alert: 受け箱の画面が通知を出せるあいだは macOS の予備を出さない');
  { const t = alertCommands('info', 'T', 'B', 'darwin', { tn: { bin: '/x/terminal-notifier', url: 'http://127.0.0.1:7788/' } })[1]; assert(t[0] === '/x/terminal-notifier' && t[1].join(' ') === '-title T -message B -open http://127.0.0.1:7788/ -sound Glass', `alert: terminal-notifier の予備 ${JSON.stringify(t)}`); }
}

// cos direct: ユーザーが直接やり取りしている作業セッションでは、ターンの終わりで CoS を起こさない
function selfTestDirect(assert) {
  for (const status of ['idle', 'done']) {
    for (const report of ['完了', '進行中', '質問']) {
      assert(!keepDirectEvent({ id: 'D', status, report }), `direct: ${status}（報告書「${report}」）は出さない`);
    }
  }
  assert(keepDirectEvent({ id: 'D', status: 'blocked' }) && keepDirectEvent({ id: 'D', status: 'blocked', startBlocked: true }), 'direct: blocked・start-blocked は出す');
  assert(keepDirectEvent({ id: 'D', status: 'gone', report: '進行中' }), 'direct: gone は出す');
  assert(keepDirectEvent({ id: 'D', status: 'stalled', apiError: true }) && !keepDirectEvent({ id: 'D', status: 'stalled', report: '進行中' }), 'direct: stalled は API のエラーのときだけ出す');
  assert(alertFor({ id: 'D', status: 'blocked' })?.level === 'urgent' && alertFor({ id: 'D', status: 'stalled', apiError: true })?.level === 'urgent', 'direct: 残した出来事の音と通知は今までどおり');
  // 見張りと同じ順で: detectEvents → keepDirectEvent で絞る
  const workers = [
    { id: 'D', agent: 'd', pane: 'pd', kind: 'claude', state: 'running', direct: true, lastSeen: { status: 'working', seq: 1 } },
    { id: 'N', agent: 'n', pane: 'pn', kind: 'claude', state: 'running', lastSeen: { status: 'working', seq: 1 } },
  ];
  const pass = (agents) => detectEvents(workers, agents).events.filter((ev) => !workers.find((w) => w.id === ev.id).direct || keepDirectEvent(ev)).map((ev) => `${ev.id}:${ev.status}`).join();
  assert(pass([{ name: 'd', pane_id: 'pd', agent: 'claude', agent_status: 'done', state_change_seq: 2 }, { name: 'n', pane_id: 'pn', agent: 'claude', agent_status: 'done', state_change_seq: 2 }]) === 'N:done', 'direct: direct の done は落とし、他の作業セッションの done は出す');
  assert(pass([{ name: 'd', pane_id: 'pd', agent: 'claude', agent_status: 'blocked', state_change_seq: 2 }, { name: 'n', pane_id: 'pn', agent: 'claude', agent_status: 'working', state_change_seq: 1 }]) === 'D:blocked', 'direct: direct でも blocked は出す');
  assert(pass([{ name: 'n', pane_id: 'pn', agent: 'claude', agent_status: 'working', state_change_seq: 1 }]) === 'D:gone', 'direct: direct でも gone は出す');
  // 時間切れの本数
  const n = (ws) => ws.filter(countsForTimeout).length;
  assert(n([workers[0]]) === 0 && watchTimeoutSec(undefined, n([workers[0]])) === 10800, 'direct: direct だけなら時間切れは 10800（本数に数えない）');
  assert(n(workers) === 1 && watchTimeoutSec(undefined, n(workers)) === 3000, 'direct: 他に動いている作業セッションがいれば 3000');
  assert(n([{ id: 'C', state: 'closed', direct: true }]) === 0, 'direct: 片付けたものは数えない');
}

function selfTestLand(assert) {
  // cos close の worktree の削除の --force
  assert(worktreeRemoveForce({ userForce: false, merged: true, dirty: '' }), 'close: マージ済み・未コミット無しなら --force');
  assert(!worktreeRemoveForce({ userForce: false, merged: true, dirty: null }), 'close: 作業ツリーが確かめられなければ付けない');
  assert(!worktreeRemoveForce({ userForce: false, merged: false, dirty: '' }), 'close: マージされていなければ付けない');
  assert(!worktreeRemoveForce({ userForce: false, merged: true, dirty: ' M a' }), 'close: 未コミットがあれば付けない');
  assert(worktreeRemoveForce({ userForce: true, merged: false, dirty: ' M a' }), 'close: ユーザーの --force はそのまま');
  assert(worktreeRemoveForce({ userForce: false, merged: false, pushed: 'origin/cos/x', dirty: '' }), 'close: push 済み・未コミット無しなら --force');
  assert(!worktreeRemoveForce({ userForce: false, merged: false, pushed: 'origin/cos/x', dirty: ' M a' }), 'close: push 済みでも未コミットがあれば付けない');
  // cos close の push 済みの判定（git branch -r --contains の出力）
  assert(mergedPrFor('[{"number":7,"headRefOid":"abc"}]', 'abc') === 'PR #7（マージ済み）', 'close: squash マージ済みの PR は片付けてよい');
  assert(mergedPrFor('[{"number":7,"headRefOid":"abc"}]', 'def') === null, 'close: PR の後にコミットを足したブランチは片付けない');
  assert(mergedPrFor('[]', 'abc') === null && mergedPrFor('not json', 'abc') === null && mergedPrFor(null, 'abc') === null, 'close: PR が無い・読めなければ片付けない');
  assert(remoteBranchesContaining('').length === 0 && remoteBranchesContaining(null).length === 0, 'close: どのリモートにも無ければ push されていない');
  assert(remoteBranchesContaining('  origin/cos/x\n').join() === 'origin/cos/x', 'close: 1行あれば push 済み');
  assert(remoteBranchesContaining('  origin/HEAD -> origin/main\n  origin/main\n  up/feat\n').join() === 'origin/main,up/feat', 'close: HEAD の別名は除く');
  // 見張りの自動の片付け（autoStaleReviews）の判定
  const wt = { where: 'worktree', hasBranch: true, merged: false, pushed: null, dirty: '' };
  assert(autoCloseVia({ ...wt, merged: true }) === 'merged', 'auto-close: マージ済み・未コミット無しなら片付ける');
  assert(autoCloseVia({ ...wt, pushed: 'origin/cos/x' }) === 'pushed', 'auto-close: push 済み・未コミット無しなら片付ける');
  assert(autoCloseVia({ ...wt, merged: true, dirty: ' M a' }) === null, 'auto-close: 未コミットがあれば確認依頼のまま');
  assert(autoCloseVia({ ...wt, merged: true, dirty: null }) === null, 'auto-close: 作業ツリーが確かめられなければ確認依頼のまま');
  assert(autoCloseVia(wt) === null, 'auto-close: マージも push もされていなければ確認依頼のまま');
  assert(autoCloseVia({ ...wt, where: 'detached', merged: true }) === null, 'auto-close: --no-worktree（detached）は確認依頼のまま');
  assert(autoCloseVia({ where: 'shared', hasBranch: false, merged: true, pushed: null, dirty: null }) === null, 'auto-close: 引き継ぎ（shared）はブランチの判定では片付けない（PR の判定は prAutoCloseVia）');
  assert(autoCloseVia({ ...wt, hasBranch: false, merged: true }) === null, 'auto-close: ブランチが無ければ確認依頼のまま');
  assert(autoClosedLine({ id: 'p2', title: '片付け', via: 'pushed', branch: 'cos/p2', remote: 'origin/cos/p2', archive: '/a' }).includes('cos/p2 が push 済み（origin/cos/p2）'), 'auto-close: 知らせの1行');
  assert(autoClosedLine({ id: 'p2', via: 'merged', branch: 'cos/p2', archive: '/a', withdrawn: ['i1'] }).includes('確認依頼 i1 は取り下げた'), 'auto-close: 取り下げた確認依頼も1行に');
  // 段取り（autoClosePlan）: 確認依頼を出し済みでも worktree なら試す・1時間に1回
  {
    const W = { a: { where: 'worktree' }, b: { where: 'worktree' }, c: { where: 'detached' }, d: { where: 'shared' } };
    const st = ['a', 'b', 'c', 'd'].map((id) => ({ id, ms: 1 }));
    const plan = (notYet, o) => autoClosePlan(st, new Set(notYet), W, { nowMs: 10 * 3_600_000, ...o }).map((x) => `${x.id}:${x.tryClose ? 'T' : '-'}${x.review ? 'R' : '-'}`).join(' ');
    assert(plan(['a', 'c']) === 'a:TR b:T- c:-R', `auto-close plan: 未依頼は試して確認依頼・出し済みの worktree は試すだけ・出し済みの worktree 以外は何もしない ${plan(['a', 'c'])}`);
    const tried = new Map([['b', 10 * 3_600_000 - 60_000]]);
    assert(plan([], { tried }) === 'a:T-', `auto-close plan: 出し済みは1時間たつまで試し直さない ${plan([], { tried })}`);
    assert(plan([], { tried: new Map([['b', 8 * 3_600_000]]) }) === 'a:T- b:T-', 'auto-close plan: 1時間たてば試し直す');
    assert(plan(['b'], { tried }) === 'a:T- b:TR', 'auto-close plan: 確認依頼をまだ出していなければ間隔に関係なく試す');
  }
  // 引き継ぎ（shared）・--no-worktree（detached）: 題の PR #N が MERGED・CLOSED なら片付ける（prAutoCloseVia）
  {
    assert(prNumberInTitle('PR #123 のレビュー対応') === 123 && prNumberInTitle('PR#9') === null && prNumberInTitle(null) === null, 'auto-close pr: 題の PR 番号');
    const sh = { where: 'shared', title: 'PR #42 の引き継ぎ', report: '完了', prState: 'MERGED' };
    assert(prAutoCloseVia(sh) === 'pr-merged', 'auto-close pr: 引き継ぎで PR がマージ済みなら片付ける');
    assert(prAutoCloseVia({ ...sh, prState: 'CLOSED' }) === 'pr-closed', 'auto-close pr: PR が閉じていれば片付ける');
    assert(prAutoCloseVia({ ...sh, prState: 'OPEN' }) === null && prAutoCloseVia({ ...sh, prState: null }) === null, 'auto-close pr: PR が開いている・gh が失敗したら確認依頼のまま');
    assert(prAutoCloseVia({ ...sh, report: '進行中' }) === null, 'auto-close pr: 報告書が「完了」でなければ片付けない');
    assert(prAutoCloseVia({ ...sh, title: '引き継ぎ' }) === null, 'auto-close pr: 題に PR 番号が無ければ確認依頼のまま');
    assert(prAutoCloseVia({ ...sh, where: 'worktree' }) === null && prAutoCloseVia({ ...sh, where: 'tab' }) === null, 'auto-close pr: worktree（ブランチの判定）と tab は対象外');
    const dt = { ...sh, where: 'detached', dirty: '' };
    assert(prAutoCloseVia(dt) === 'pr-merged', 'auto-close pr: detached も未コミット無しなら片付ける');
    assert(prAutoCloseVia({ ...dt, dirty: ' M a' }) === null && prAutoCloseVia({ ...dt, dirty: null }) === null, 'auto-close pr: detached に未コミットがある・確かめられなければ確認依頼のまま');
    assert(prAutoCloseVia({ ...dt, stranded: true }) === null, 'auto-close pr: detached にどこにも無いコミットがあれば確認依頼のまま');
    assert(canAutoClose({ where: 'worktree' }) && canAutoClose({ where: 'shared', title: 'PR #1' }) && canAutoClose({ where: 'detached', title: 'x PR #1' }), 'auto-close pr: 試す対象');
    assert(!canAutoClose({ where: 'shared', title: 'x' }) && !canAutoClose({ where: 'tab', title: 'PR #1' }) && !canAutoClose(undefined), 'auto-close pr: PR 番号の無い引き継ぎ・tab は試さない');
    // 段取り: PR 番号のある引き継ぎは、確認依頼を出し済みでも1時間に1回試す（gh を10分ごとに呼ばない）
    const W = { s: { where: 'shared', title: 'PR #5' }, n: { where: 'shared', title: 'x' } };
    const st2 = [{ id: 's', ms: 1 }, { id: 'n', ms: 1 }];
    const plan = (notYet, o) => autoClosePlan(st2, new Set(notYet), W, { nowMs: 10 * 3_600_000, ...o }).map((x) => `${x.id}:${x.tryClose ? 'T' : '-'}${x.review ? 'R' : '-'}`).join(' ');
    assert(plan(['s', 'n']) === 's:TR n:-R', `auto-close pr plan: 未依頼の引き継ぎ ${plan(['s', 'n'])}`);
    assert(plan([]) === 's:T-' && plan([], { tried: new Map([['s', 10 * 3_600_000 - 60_000]]) }) === '', 'auto-close pr plan: 出し済みは1時間に1回');
    const l = autoClosedLine({ id: 'h1', title: 'PR #5 の引き継ぎ', via: 'pr-merged', pr: 5, archive: '/a', withdrawn: ['i9'] });
    assert(l.includes('PR #5 がマージ済み') && l.includes('確認依頼 i9 は取り下げた') && !l.includes('undefined'), `auto-close pr: 知らせの1行 ${l}`);
    assert(autoClosedLine({ id: 'h1', via: 'pr-closed', pr: 5, archive: '/a' }).includes('PR #5 がマージされずに閉じられている'), 'auto-close pr: 閉じた PR の1行');
  }
  // 後始末（teardown）: 選び方と流し方
  {
    const hub = { teardown: 'hub-td', teardownTimeoutSec: 10 };
    assert(teardownFor({ where: 'worktree' }, { hubCfg: hub })?.cmd === 'hub-td' && teardownFor({ where: 'worktree' }, { hubCfg: hub }).timeoutSec === 10, 'teardown: ハブの依頼はハブの cos.json');
    assert(teardownFor({ where: 'detached' }, { hubCfg: hub })?.cmd === 'hub-td', 'teardown: detached も worktree を持つので流す');
    assert(teardownFor({ where: 'shared' }, { hubCfg: hub }) === null && teardownFor({ where: 'tab' }, { hubCfg: hub }) === null, 'teardown: worktree を持たない依頼では流さない');
    assert(teardownFor({ where: 'worktree' }, { hubCfg: { teardown: '' } }) === null, 'teardown: 空なら流さない');
    assert(teardownFor({ where: 'worktree' }, { hubCfg: { teardown: 'x' } }).timeoutSec === 300, 'teardown: 時間切れの既定は 300 秒');
    const rw = { where: 'worktree', repo: '/r' };
    assert(teardownFor(rw, { hubCfg: hub, targetCfg: { teardown: 'tgt' } })?.cmd === 'tgt', 'teardown: --repo の依頼は対象の cos.json（ハブのものは使わない）');
    assert(teardownFor(rw, { hubCfg: hub, repoEnt: { path: '/r', teardown: 'ent' }, targetCfg: { teardown: 'tgt' } })?.cmd === 'ent', 'teardown: --repo は repos の項目の teardown を先に');
    assert(teardownFor(rw, { hubCfg: hub, repoEnt: '/r', targetCfg: null }) === null, 'teardown: 対象の cos.json が無ければ流さない');
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cos-teardown-selftest-')));
    try {
      const env = { ...process.env, COS_WORKER_ID: 'w1', COS_REPO_MAIN: '/main' };
      const ok = runTeardown({ cmd: 'printf "%s %s %s" "$COS_WORKER_ID" "$COS_REPO_MAIN" "$(pwd -P)" > out.txt', timeoutSec: 10 }, { cwd: tmp, env });
      assert(ok.result === 'ok' && readFileSync(join(tmp, 'out.txt'), 'utf8') === `w1 /main ${tmp}`, `teardown: worktree を cwd に、setup と同じ環境変数で流す ${ok.line}`);
      const ng = runTeardown({ cmd: 'echo だめ >&2; exit 3', timeoutSec: 10 }, { cwd: tmp, env });
      assert(ng.result === 'failed' && ng.line.includes('終了コード 3') && ng.line.includes('だめ') && ng.line.includes('片付けは続けた'), `teardown: 失敗は1行に ${ng.line}`);
      const to = runTeardown({ cmd: 'sleep 5', timeoutSec: 0.3 }, { cwd: tmp, env });
      assert(to.result === 'timeout' && to.line.includes('片付けは続けた'), `teardown: 時間切れ ${to.line}`);
      assert(autoClosedLine({ id: 'w', via: 'merged', branch: 'cos/w', archive: '/a', teardown: ng }).includes('終了コード 3') && !autoClosedLine({ id: 'w', via: 'merged', branch: 'cos/w', archive: '/a', teardown: ok }).includes('teardown'), 'teardown: auto-closed の1行には失敗だけ添える');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  // 一時リポジトリで git の状態の判定を通しで（マージ済み・push 済み・未コミットあり）
  {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cos-autoclose-selftest-')));
    try {
      const top = join(tmp, 'main');
      const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd, stdio: 'ignore' });
      g(tmp, 'init', '-q', '--bare', join(tmp, 'remote.git'));
      mkdirSync(top);
      g(top, 'init', '-q');
      g(top, 'commit', '-q', '--allow-empty', '-m', 'base');
      g(top, 'remote', 'add', 'origin', join(tmp, 'remote.git'));
      const mk = (name) => {
        const cwd = join(tmp, name);
        g(top, 'worktree', 'add', '-q', '-b', `cos/${name}`, cwd);
        g(cwd, 'commit', '-q', '--allow-empty', '-m', name);
        return { id: name, where: 'worktree', branch: `cos/${name}`, cwd };
      };
      const ctx = { top };
      const quiet = { log: () => {} };
      const m = mk('m');
      g(top, 'merge', '-q', '--ff-only', 'cos/m');
      const p = mk('p');
      g(p.cwd, 'push', '-q', 'origin', 'cos/p');
      const d = mk('d');
      g(top, 'merge', '-q', '--ff-only', 'cos/d');
      writeFileSync(join(d.cwd, 'x.txt'), 'x');
      const n = mk('n');
      const via = (w) => autoCloseVia({ where: w.where, ...workerGitState(ctx, w, quiet) });
      assert(via(m) === 'merged', 'auto-close: 一時リポジトリでマージ済みを片付ける');
      assert(via(p) === 'pushed' && workerGitState(ctx, p, quiet).pushed === 'origin/cos/p', 'auto-close: 一時リポジトリで push 済みを片付ける');
      assert(via(d) === null && workerGitState(ctx, d, quiet).dirty.includes('x.txt'), 'auto-close: 一時リポジトリで未コミットありは確認依頼のまま');
      assert(via(n) === null, 'auto-close: 一時リポジトリでマージも push もされていなければ確認依頼のまま');
      {
        const c = join(tmp, 'c');
        g(top, 'worktree', 'add', '-q', '-b', 'cos/c', c);
        writeFileSync(join(c, 'c.txt'), 'c');
        g(c, 'add', 'c.txt');
        g(c, 'commit', '-q', '-m', 'c');
        g(top, 'commit', '-q', '--allow-empty', '-m', 'other');
        g(top, 'cherry-pick', 'cos/c');
        const st = workerGitState(ctx, { id: 'c', where: 'worktree', branch: 'cos/c', cwd: c }, quiet);
        assert(st.merged && st.cherry && !st.pushed, 'close: 載せ直しでハッシュが違っても、パッチが HEAD にあればマージ済み');
      }
      assert(via({ ...m, where: 'detached' }) === null, 'auto-close: 一時リポジトリで detached は確認依頼のまま');
      // 確認依頼を出し済みの作業セッション: push 済みなら片付けの対象で、未対応の確認依頼を取り下げる／未コミットありは残す
      {
        const inbox = join(tmp, 'inbox');
        mkdirSync(inbox);
        const me = join(tmp, 'chief');
        const rv = (worker, title) => createItem(inbox, { kind: 'review', chief: { name: 'selftest', dir: me }, worker, tag: `stale-done:${worker}`, title });
        const rp = rv('p', 'p の確認');
        const rd = rv('d', 'd の確認');
        const ro = createItem(inbox, { kind: 'review', chief: { name: 'other', dir: join(tmp, 'other') }, worker: 'p', title: '他の CoS' });
        const items = listItems(inbox).items;
        const workers = { p: { ...p, createdAt: '2026-01-01T00:00:00Z' }, d: { ...d, createdAt: '2026-01-01T00:00:00Z' } };
        const stale = [{ id: 'p', ms: 1 }, { id: 'd', ms: 1 }];
        const notYet = new Set(staleReviewTargets(stale, items, me, workers).map((s) => s.id));
        assert(notYet.size === 0, 'auto-close: 確認依頼を出し済みなら staleReviewTargets には出ない');
        const plan = autoClosePlan(stale, notYet, workers);
        assert(plan.map((x) => `${x.id}:${x.tryClose}:${x.review}`).join() === 'p:true:false,d:true:false', 'auto-close: 出し済みでも片付けを試す');
        const fetched = new Set();
        assert(via(workers.p) === 'pushed', 'auto-close: 出し済み＋push 済みは片付く');
        assert(via(workers.d) === null, 'auto-close: 出し済み＋未コミットありは残す');
        workerGitState(ctx, n, { ...quiet, fetched });
        workerGitState(ctx, mk('n2'), { ...quiet, fetched });
        assert(fetched.size === 1, 'auto-close: 同じリポジトリの fetch は1回にまとめる');
        const ors = openReviewsOf(items, me, 'p');
        assert(ors.map((x) => x.id).join() === rp.id, 'auto-close: 取り下げるのはこの CoS のその作業セッションの未対応の確認依頼だけ');
        for (const x of ors) withdrawItem(inbox, x.id, { chiefDir: me });
        assert(getItem(inbox, rp.id).status === 'withdrawn' && getItem(inbox, rd.id).status === 'open' && getItem(inbox, ro.id).status === 'open', 'auto-close: 片付けた分の確認依頼が取り下がり、ほかは残る');
        assert(openReviewsOf(listItems(inbox).items, me, 'p').length === 0, 'auto-close: 取り下げた後はもう出ない');
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  // 取り込み待ちの判定
  const H = 3_600_000;
  const T = Date.parse('2026-11-23T12:00:00Z');
  const ev = (at, report, id = 'A') => ({ at, id, kind: 'event', status: 'idle', report });
  const D = (events, o = {}) => doneSinceMs({ id: 'A', createdAt: '2026-11-20T00:00:00Z', events, reportMtimeMs: T - H, ...o });
  assert(D([]) === T - H, 'stale: 出来事が無ければ報告書の更新時刻');
  assert(D([ev('2026-11-21T00:00:00Z', '完了'), ev('2026-11-21T05:00:00Z', '完了')]) === Date.parse('2026-11-21T00:00:00Z'), 'stale: 続いている「完了」の最初のターン');
  assert(D([ev('2026-11-21T00:00:00Z', '完了'), ev('2026-11-21T03:00:00Z', '進行中'), ev('2026-11-22T00:00:00Z', '完了')]) === Date.parse('2026-11-22T00:00:00Z'), 'stale: 途中で戻ったら戻った後の「完了」から');
  assert(D([ev('2026-11-21T00:00:00Z', '完了'), ev('2026-11-21T03:00:00Z', '進行中')]) === T - H, 'stale: 最後の出来事が「完了」でなければ報告書の更新時刻');
  assert(D([ev('2026-11-19T00:00:00Z', '完了'), ev('2026-11-21T00:00:00Z', '完了', 'B'), { ...ev('2026-11-21T00:00:00Z', '完了'), kind: 'sent' }]) === T - H, 'stale: 立てる前・別の依頼・ターン以外は見ない');
  assert(D([], { reportMtimeMs: null }) === null, 'stale: 何も無ければ null');
  const S = (o) => staleDoneMs({ report: '完了', doneMs: T - 24 * H, nowMs: T, hours: 24, ...o });
  assert(S({}) === 24 * H, 'stale: ちょうど staleDoneHours で取り込み待ち');
  assert(S({ doneMs: T - 23 * H }) === null, 'stale: 足りなければ出さない');
  assert(S({ report: '進行中' }) === null && S({ report: '質問' }) === null, 'stale: 完了でなければ出さない');
  assert(S({ doneMs: null }) === null, 'stale: 完了の時刻が取れなければ出さない');
  assert(S({ hours: 0, doneMs: T }) === 0, 'stale: 0 時間ならすぐ出す');
  assert(staleLabel(30 * H + 59 * 60_000) === '← 取り込み待ち（完了から 30 時間）', 'stale: 2日未満は時間');
  assert(staleLabel(73 * H) === '← 取り込み待ち（完了から 3 日）', 'stale: 2日以上は日');
  // cos land の判断
  {
    const R = (o) => ({ kind: 'review', worker: 'w1', chief: { dir: '/c' }, status: 'answered', answer: { choice: 'approve' }, ...o });
    assert(hasApprovedReview([R({})], '/c', 'w1') && !hasApprovedReview([R({ answer: { choice: 'reject', text: 'x' } })], '/c', 'w1') && !hasApprovedReview([R({ status: 'open', answer: null })], '/c', 'w1') && !hasApprovedReview([R({ worker: 'w2' })], '/c', 'w1') && !hasApprovedReview([R({ chief: { dir: '/d' } })], '/c', 'w1') && !hasApprovedReview([R({ kind: 'ask' })], '/c', 'w1'), 'land: 承認の付いた確認依頼だけを数える');
  }
  const P = (o) => landPlan({ where: 'worktree', agentStatus: 'idle', reportState: '完了', dirty: '', headInBranch: true, branchInHead: false, ...o });
  assert(P({}).action === 'ff', 'land: HEAD を含めば ff');
  assert(P({ headInBranch: false }).action === 'rebase', 'land: 含まなければ載せ直す');
  assert(P({ branchInHead: true }).action === 'already', 'land: 取り込み済み');
  assert(P({ agentStatus: null }).action === 'ff' && P({ agentStatus: 'done' }).action === 'ff', 'land: エージェントがいない・done でも動く');
  assert(P({ agentStatus: 'working' }).reason?.includes('作業中'), 'land: 作業中なら止まる');
  assert(P({ reportState: '進行中' }).reason?.includes('「進行中」'), 'land: 完了でなければ止まる');
  assert(P({ reportState: null }).reason?.includes('読めない'), 'land: 報告書が読めなければ止まる');
  assert(P({ dirty: '?? x' }).reason?.includes('未コミット'), 'land: 未コミットがあれば止まる');
  assert(P({ dirty: null }).reason?.includes('作業ツリーがありません'), 'land: 作業ツリーが無ければ止まる');
  assert(P({ where: 'detached' }).reason?.includes('worktree'), 'land: ブランチの無い依頼は止まる');
  assert(P({ agentStatus: 'working', branchInHead: true }).reason, 'land: 取り込み済みでも作業中なら先に止まる');
  // cos watch の caffeinate
  const K = (o) => keepAwakeAction({ platform: 'darwin', enabled: true, active: 1, running: false, ...o });
  assert(K({}) === 'start', 'keepAwake: 作業セッションがいれば起こす');
  assert(K({ running: true }) === null, 'keepAwake: 起きていればそのまま');
  assert(K({ active: 0 }) === null && K({ active: 0, running: true }) === 'stop', 'keepAwake: 0 本なら止める');
  assert(K({ platform: 'linux' }) === null && K({ platform: 'linux', running: true }) === 'stop', 'keepAwake: macOS 以外は何もしない');
  assert(K({ enabled: false }) === null && K({ enabled: false, running: true }) === 'stop', 'keepAwake: keepAwake: false なら起こさない');
  assert(K({ enabled: undefined }) === 'start', 'keepAwake: 既定は起こす');
}

// 振り返り 2026-11-30 の採用案: 見張りの lock・エージェント名の付け直し・道具の作業ファイルの除外・見張りの既定の時間切れ。
function selfTestWatchGuards(assert) {
  const tmp = mkdtempSync(join(tmpdir(), 'cos-watch-selftest-'));
  try {
    // 案1: lock の取り合い
    const lf = join(tmp, 'state', 'watch.lock');
    const live = new Set([111]);
    const alive = (p) => live.has(p);
    assert(acquireWatchLock(lf, 111, alive).ok && readFileSync(lf, 'utf8').trim() === '111', 'watch lock: 無ければ取れる');
    const r2 = acquireWatchLock(lf, 222, alive);
    assert(!r2.ok && r2.pid === 111 && readFileSync(lf, 'utf8').trim() === '111', 'watch lock: 生きている別の pid があれば取れない');
    assert(acquireWatchLock(lf, 111, alive).ok, 'watch lock: 自分の pid なら取れる');
    live.delete(111);
    assert(acquireWatchLock(lf, 222, alive).ok && readFileSync(lf, 'utf8').trim() === '222', 'watch lock: 死んだ pid は上書き');
    releaseWatchLock(lf, 111);
    assert(existsSync(lf), 'watch lock: 他の pid の lock は消さない');
    releaseWatchLock(lf, 222);
    assert(!existsSync(lf), 'watch lock: 自分の lock は消す');
    writeFileSync(lf, 'こわれた\n');
    assert(acquireWatchLock(lf, 333, alive).ok && readFileSync(lf, 'utf8').trim() === '333', 'watch lock: 読めない中身は上書き');
    rmSync(lf);
    assert(pidAlive(process.pid) && !pidAlive(spawnSync(process.execPath, ['-e', '']).pid), 'pidAlive: 自分は生きている・終わったプロセスは死んでいる');

    // 案1: 本物の cos watch で、2本目は受け箱の答えを渡さない（渡し済みにしない）・死んだ pid なら上書きして渡す・シグナルで lock を消す
    const inbox = join(tmp, 'inbox');
    const env = { ...process.env, COS_DIR: join(tmp, 'state'), COS_INBOX_DIR: inbox, COS_INBOX_NOTIFY: '0', HERDR_ENV: '1', HERDR_WORKSPACE_ID: 'selftest' };
    delete env.COS_WORKER_ID;
    delete env.CLAUDE_CODE_SESSION_ID;
    delete env.COS_ROOT;
    const chiefDir = realpathSync(locate(SKILL_DIR, env.COS_DIR).root);
    const q = createItem(inbox, { kind: 'ask', chief: { name: 'selftest', dir: chiefDir }, title: 'lock の試験', options: [{ key: 'y', label: 'はい' }] });
    answerItem(inbox, q.id, { choice: 'y' });
    const watch = (o = {}) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'watch', '--timeout', '30', '--interval', '1'], { cwd: SKILL_DIR, env, encoding: 'utf8', timeout: 20_000, ...o });
    writeFileSync(lf, `${process.pid}\n`);
    const w1 = watch();
    assert(w1.status === 1 && w1.stderr.includes(`pid ${process.pid}`) && !w1.stdout.includes(q.id), `watch lock: 2本目は終了コード 1 で pid を出す ${JSON.stringify([w1.status, w1.stderr])}`);
    assert(!getItem(inbox, q.id).deliveredAt && readFileSync(lf, 'utf8').trim() === String(process.pid), 'watch lock: 2本目は答えを渡し済みにしない・lock を消さない');
    writeFileSync(lf, `${spawnSync(process.execPath, ['-e', '']).pid}\n`);
    const w2 = watch();
    assert(w2.status === 0 && w2.stdout.includes(q.id) && getItem(inbox, q.id).deliveredAt, `watch lock: 死んだ pid は上書きして答えを渡す ${JSON.stringify([w2.status, w2.stderr])}`);
    assert(!existsSync(lf), 'watch lock: 終わるときに消す');
    const w3 = watch({ timeout: 3000, killSignal: 'SIGTERM' });
    assert(w3.signal === null && w3.status === 143 && !existsSync(lf), `watch lock: SIGTERM でも消す ${JSON.stringify([w3.status, w3.signal, w3.stderr])}`);

    // cos watch --stream: 終わらずに出し続ける・timeout を出さない・1行ごとに渡し済みにする・読み手がいなければ渡し済みにしない
    {
      const inboxUrl = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), 'inbox.mjs')).href;
      // 見張りが動いているあいだに、別のプロセスが時間をおいて答えと指示を足す（spawnSync で待つ間も進むように）
      const later = (ms, code) => {
        const c = spawn(process.execPath, ['--input-type=module', '-e', `import * as I from ${JSON.stringify(inboxUrl)}; setTimeout(() => { ${code} }, ${ms});`], { env, stdio: 'ignore', detached: true });
        c.unref();
      };
      const ask = (title) => createItem(inbox, { kind: 'ask', chief: { name: 'selftest', dir: chiefDir }, title, options: [{ key: 'y', label: 'はい' }] });
      const s1 = ask('stream の試験 1');
      answerItem(inbox, s1.id, { choice: 'y' });
      const s2 = ask('stream の試験 2');
      const C = JSON.stringify({ name: 'selftest', dir: chiefDir });
      later(2500, `I.answerItem(${JSON.stringify(inbox)}, ${JSON.stringify(s2.id)}, { choice: 'y' }); I.createMessage(${JSON.stringify(inbox)}, { chief: ${C}, text: 'stream の指示\\n二行目' });`);
      const ws = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'watch', '--stream', '--timeout', '1', '--interval', '1'], { cwd: SKILL_DIR, env, encoding: 'utf8', timeout: 7000, killSignal: 'SIGTERM' });
      const lines = ws.stdout.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return { bad: l }; } });
      const evLines = lines.filter((l) => l.stream === 'events');
      const ids = evLines.flatMap((l) => l.events.map((e) => e.id));
      assert(ws.status === 143 && lines[0]?.stream === 'ready' && !lines.some((l) => l.bad), `watch --stream: 自分では終わらない（時間切れなし）・最初に ready・どの行も1行の JSON ${JSON.stringify([ws.status, ws.stderr, ws.stdout.slice(0, 300)])}`);
      assert(!ws.stdout.includes('"timeout"') && !ws.stdout.includes('張り直してください'), 'watch --stream: timeout を出さない・張り直しの案内を出さない');
      assert(evLines.length >= 2 && ids.filter((i) => i === s1.id).length === 1 && ids.filter((i) => i === s2.id).length === 1, `watch --stream: 1つ目を出したあとも出し続け、同じ答えを二度出さない ${JSON.stringify(ids)}`);
      const msg = evLines.flatMap((l) => l.events).find((e) => e.event === 'message');
      const msgLine = evLines.find((l) => l.events.some((e) => e.event === 'message'));
      assert(msg && msgLine.text.includes('> stream の指示') && msgLine.text.includes('> 二行目') && msgLine.text.includes(`cos inbox ack ${msg.id}`) && msgLine.text.includes(JSON.stringify(msg)), 'watch --stream: 指示は本文まで文に入れ、ack は CoS に任せる（出来事の JSON も入れる）');
      assert(getItem(inbox, s1.id).deliveredAt && getItem(inbox, s2.id).deliveredAt && getItem(inbox, msg.id).deliveredAt && getItem(inbox, msg.id).status === 'open', 'watch --stream: 出した答え・指示を渡し済みにする（指示は未読のまま）');
      assert(!existsSync(lf), 'watch --stream: 止められたら lock を消す');
      // 読み手が最初の1行で去ったあとに来た答えは、渡し済みにしない（次の見張りでもう一度出る）
      const s3 = ask('stream の試験 3');
      later(2000, `I.answerItem(${JSON.stringify(inbox)}, ${JSON.stringify(s3.id)}, { choice: 'y' });`);
      const cosPath = fileURLToPath(import.meta.url).replace(/'/g, `'\\''`);
      const gone = spawnSync('sh', ['-c', `'${process.execPath}' '${cosPath}' watch --stream --interval 1 | head -n 1`], { cwd: SKILL_DIR, env, encoding: 'utf8', timeout: 8000, killSignal: 'SIGTERM' });
      assert(gone.status === 0 && JSON.parse(gone.stdout).stream === 'ready', `watch --stream: 読み手が去ったら見張りも終わる ${JSON.stringify([gone.status, gone.signal, gone.stderr])}`);
      assert(getItem(inbox, s3.id).status === 'answered' && !getItem(inbox, s3.id).deliveredAt && !existsSync(lf), 'watch --stream: 書けなかった答えは渡し済みにしない・lock を消す');
      // 2本目（lock が取られている）は ready を出さずに終わる
      writeFileSync(lf, `${process.pid}\n`);
      const w4 = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'watch', '--stream', '--interval', '1'], { cwd: SKILL_DIR, env, encoding: 'utf8', timeout: 5000 });
      assert(w4.status === 1 && w4.stdout === '' && w4.stderr.includes('もう動いています'), `watch --stream: lock があれば ready を出さずに終了コード 1 ${JSON.stringify([w4.status, w4.stdout])}`);
      rmSync(lf, { force: true });
    }

    // 見張りの入れ替え（reload）: 判断（純関数）
    {
      const st = { sig: null, since: null, failedSig: null };
      const R = (cur, nowMs, o = {}) => reloadStep({ base: { a: 100, b: 100 }, cur, startMs: 500, nowMs, settleMs: 3000, st, ...o });
      assert(R({ a: 100, b: 100 }, 10_000).action === 'none', 'reload: 変わっていなければ none');
      assert(R({ a: 9_000, b: 100 }, 10_000).action === 'settling' && R({ a: 9_000, b: 100 }, 12_000).action === 'settling' && R({ a: 9_000, b: 100 }, 13_000).action === 'ready', 'reload: 最後の更新から settleMs たつまで待つ');
      assert(R({ a: 12_500, b: 100 }, 13_000).action === 'settling' && R({ a: 12_500, b: 100 }, 15_000).action === 'settling' && R({ a: 12_500, b: 100 }, 16_000).action === 'ready', 'reload: 組が変わったら数え直す（編集の途中で読み込まない）');
      st.failedSig = R({ a: 12_500, b: 100 }, 16_000).sig;
      assert(R({ a: 12_500, b: 100 }, 20_000).action === 'none' && R({ a: 12_500, b: 30_000 }, 40_000).action === 'settling', 'reload: 読めなかった組では入れ替えない・組が変われば確かめ直す');
      Object.assign(st, { sig: null, since: null, failedSig: null });
      assert(R({ a: 100, b: null }, 10_000).action === 'none' && R({ a: 200_000, b: 100 }, 10_000).action === 'none', 'reload: 消えたファイル・先の時刻のファイルは数えない');
      assert(R({ a: 600, b: 100 }, 10_000, { base: { a: 600, b: 100 } }).changed.join() === 'a', 'reload: 起動してから base を取るまでに変わったファイルも数える');
      const files = watchCodeFiles();
      assert(files.some((f) => f.endsWith(`${sep}scripts${sep}cos.mjs`)) && files.some((f) => f.endsWith(`${sep}inbox-ui${sep}thread.js`)) && files.every(isAbsolute), `reload: 見張りのコードは scripts/*.mjs と thread.js ${files.map((f) => basename(f))}`);
    }
    // 見張りの入れ替え: スクリプトの写しで本物の watch を動かし、更新で reload を出して終わる・読めないコードには入れ替えない
    {
      const copy = join(tmp, 'skill');
      mkdirSync(join(copy, 'inbox-ui'), { recursive: true });
      cpSync(dirname(fileURLToPath(import.meta.url)), join(copy, 'scripts'), { recursive: true });
      copyFileSync(join(SKILL_DIR, 'inbox-ui', 'thread.js'), join(copy, 'inbox-ui', 'thread.js'));
      const copyCos = join(copy, 'scripts', 'cos.mjs');
      const renv = { ...env, COS_WATCH_RELOAD_SETTLE_MS: '500' };
      const touchLater = (ms, file, append = '') => {
        const c = spawn(process.execPath, ['-e', `setTimeout(() => { const fs = require('fs'); const f = ${JSON.stringify(file)}; if (${JSON.stringify(append)}) fs.appendFileSync(f, ${JSON.stringify(append)}); const t = new Date(); fs.utimesSync(f, t, t); }, ${ms});`], { stdio: 'ignore', detached: true });
        c.unref();
      };
      const parse = (out) => out.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return { bad: l }; } });
      touchLater(1500, join(copy, 'scripts', 'inbox.mjs'));
      const r1 = spawnSync(process.execPath, [copyCos, 'watch', '--stream', '--interval', '1'], { cwd: SKILL_DIR, env: renv, encoding: 'utf8', timeout: 15_000, killSignal: 'SIGTERM' });
      const l1 = parse(r1.stdout);
      assert(r1.status === 0 && l1[0]?.stream === 'ready' && l1.at(-1)?.stream === 'reload' && l1.at(-1).files.join() === 'inbox.mjs' && !l1.at(-1).text, `watch --stream reload: スクリプトの更新で reload を出して終了コード 0 ${JSON.stringify([r1.status, r1.stderr, r1.stdout.slice(0, 400)])}`);
      assert(!existsSync(lf), 'watch --stream reload: lock を外して終わる');
      touchLater(1500, join(copy, 'scripts', 'issuelist.mjs'), '\n}}} こわれた\n');
      const r2 = spawnSync(process.execPath, [copyCos, 'watch', '--stream', '--interval', '1'], { cwd: SKILL_DIR, env: renv, encoding: 'utf8', timeout: 7000, killSignal: 'SIGTERM' });
      const l2 = parse(r2.stdout);
      const bad = l2.find((l) => l.stream === 'reload-failed');
      assert(r2.status === 143 && bad?.files.join() === 'issuelist.mjs' && bad.error.includes('issuelist.mjs') && !l2.some((l) => l.stream === 'reload') && l2.filter((l) => l.stream === 'reload-failed').length === 1, `watch --stream reload: 読めないコードには入れ替えず、1回だけ知らせて続ける ${JSON.stringify([r2.status, r2.stdout.slice(0, 400)])}`);
      cpSync(join(dirname(fileURLToPath(import.meta.url)), 'issuelist.mjs'), join(copy, 'scripts', 'issuelist.mjs'));
      touchLater(1500, join(copy, 'scripts', 'cos.mjs'));
      const r3 = spawnSync(process.execPath, [copyCos, 'watch', '--timeout', '30', '--interval', '1'], { cwd: SKILL_DIR, env: renv, encoding: 'utf8', timeout: 15_000, killSignal: 'SIGTERM' });
      assert(r3.status === 0 && r3.stdout.includes('{"event":"reload","files":["cos.mjs"]}') && r3.stdout.includes('cos watch を張り直してください') && !existsSync(lf), `watch reload: 1本ずつの見張りは出来事 reload で終わる ${JSON.stringify([r3.status, r3.stderr, r3.stdout.slice(0, 400)])}`);
    }

    // 案2: 名前の付け直し先
    const W = { id: 'x1', agent: 'x1', kind: 'claude', pane: 'w1:p1', agentSession: 'S1' };
    const ag = (o) => ({ agent: 'claude', pane_id: 'w1:p1', agent_session: { value: 'S1' }, ...o });
    assert(relinkTarget(W, [ag({ name: 'x1' })]) === null, 'relink: 名前で見つかれば付け直さない');
    assert(relinkTarget(W, [ag({})])?.pane_id === 'w1:p1', 'relink: 名前が外れていればペインのエージェント');
    assert(relinkTarget(W, [ag({ pane_id: 'w9:p2' })])?.pane_id === 'w9:p2', 'relink: ペインが変わっても会話のセッション ID で見つける');
    assert(relinkTarget({ ...W, agentSession: undefined }, [ag({ pane_id: 'w9:p2' })]) === null, 'relink: セッション ID が無くペインも違えば見つからない');
    assert(relinkTarget(W, [ag({ name: 'other' })]) === null, 'relink: 別の名前のエージェントは付け直さない');
    assert(relinkTarget({ ...W, agentSession: undefined }, [ag({ agent: 'codex', agent_session: null })]) === null, 'relink: 種類が違えば付け直さない');
    assert(relinkTarget(W, []) === null, 'relink: 誰もいなければ null');

    // 案3: 道具の作業ファイルを info/exclude に足す
    const repo = join(tmp, 'repo');
    mkdirSync(repo);
    git(['init', '-q'], repo);
    const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], repo);
    const dirs = toolDirsOf({});
    assert(dirs.join() === '.playwright-mcp/' && toolDirsOf({ ignoredToolDirs: ['.a/', ' .b/ '] }).join() === '.a/,.b/', 'toolDirs: 既定と cos.json の値');
    ensureToolDirsExcluded(common, dirs);
    ensureToolDirsExcluded(common, dirs);
    const ex = readFileSync(join(common, 'info', 'exclude'), 'utf8');
    assert(ex.split('\n').filter((l) => l.trim() === '.playwright-mcp/').length === 1, 'toolDirs: exclude に1回だけ足す');
    mkdirSync(join(repo, '.playwright-mcp'));
    writeFileSync(join(repo, '.playwright-mcp', 'page.yml'), 'x');
    assert(git(['status', '--porcelain'], repo) === '', 'toolDirs: 道具の作業ファイルは未コミットに出ない');

    // 案4: 見張りの既定の時間切れ
    assert(watchTimeoutSec(undefined, 0) === 10800 && watchTimeoutSec(undefined, 1) === 3000 && watchTimeoutSec(undefined, 3) === 3000, 'watch timeout: 0本なら 10800・いれば 3000');
    assert(watchTimeoutSec('60', 0) === 60 && watchTimeoutSec('7200', 2) === 7200, 'watch timeout: --timeout があればそれ');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// 最初の指示が入力欄に残ったか（cos spawn の Enter の送り直し）と、start-failed を見張るか。
function selfTestFirstPrompt(assert) {
  const w = { brief: '/r/.cos/x/brief.md', report: '/r/.cos/x/report.md' };
  const P = firstPrompt(w);
  const rule = '─'.repeat(60);
  const screen = (box) => ['', '✻ Welcome', '', rule, ...box, rule, '  ⏵⏵ auto mode on'].join('\n');
  // 折り返して入力欄に残っている
  const half = Math.floor(P.length / 2);
  assert(promptLeftInInput(screen([`❯ ${P.slice(0, half)}`, `  ${P.slice(half)}`]), P), 'first: 折り返して入力欄に残った指示を見つける');
  assert(promptLeftInInput(screen([`❯ ${P}`]), P), 'first: 1行で残った指示を見つける');
  assert(!promptLeftInInput(screen(['❯ ']), P), 'first: 入力欄が空なら残っていない');
  // 送った指示が上の会話に出ていても、入力欄が空なら残っていない
  assert(!promptLeftInInput([`> ${P}`, '', '⏺ 読みます', rule, '❯ ', rule, 'x'].join('\n'), P), 'first: 会話の中の指示は数えない');
  assert(!promptLeftInInput(screen(['❯ 別の文']), P), 'first: 別の文なら残っていない');
  assert(promptLeftInInput(screen(['❯ [Pasted text #1 +3 lines]']), P), 'first: 長い貼り付けの印');
  // 枠の角がある入力欄（前の版の Claude Code）・横線の無い画面
  assert(promptLeftInInput([`╭${'─'.repeat(40)}╮`, `│ > ${P.slice(0, 30)} │`, `│ ${P.slice(30)} │`, `╰${'─'.repeat(40)}╯`].join('\n'), P), 'first: 角のある枠');
  assert(promptLeftInInput(`xx\n> ${P}\n`, P) && !promptLeftInInput('', P) && !promptLeftInInput(null, P), 'first: 横線が無ければ最後の行を見る・空の画面');
  // 見張りの対象: start-failed は止めたときの状態が残っていれば見張る
  assert(isWatched({ state: 'running' }) && isWatched({ state: 'start-blocked' }), 'first: running / start-blocked は見張る');
  assert(isWatched({ state: 'start-failed', lastSeen: { status: 'idle', seq: 4 } }), 'first: 状態を残した start-failed は見張る');
  assert(!isWatched({ state: 'start-failed', lastSeen: null }) && !isWatched({ state: 'setup-failed' }) && !isWatched({ state: 'closed' }), 'first: 状態の無い start-failed・setup-failed・closed は見張らない');
  // 止めたときの状態（idle の seq 4）から変わったら、出来事として拾う（人が Enter を押してターンが終わった）
  const sf = { id: 'S', agent: 's', state: 'start-failed', lastSeen: { status: 'idle', seq: 4 } };
  assert(detectEvents([sf], [{ name: 's', agent_status: 'idle', state_change_seq: 4 }]).events.length === 0, 'first: 止めたときのままなら出さない');
  const moved = detectEvents([sf], [{ name: 's', agent_status: 'idle', state_change_seq: 6 }]);
  assert(moved.events.length === 1 && moved.events[0].status === 'idle', 'first: 動いて終わったら idle を拾う');
  const working = detectEvents([sf], [{ name: 's', agent_status: 'working', state_change_seq: 5 }]);
  assert(working.events.length === 0 && working.seen.S?.status === 'working', 'first: 動き出したことは記録する（running に戻す材料）');
}

// Stop フックが読むのは今のターンの文だけ（裏のコマンドの知らせで始まったターン・最後の文が会話ログにまだ無いとき）。
// 12/5 の再現: ターン A の最後の文に「見張り bdead0001」（今は終わっている）、ターン B は知らせで始まり、
// 見張りを張り直して「見張り blive0001」だけを書いた。会話ログに B の最後の文がまだ無くても止めない。
function selfTestStopHookTurn(assert) {
  const J = (o) => JSON.stringify(o);
  // 見張りの項目（振り返り 2026-12-09 の案3）
  {
    const W = new Set(['bwatch001']);
    assert(isWatchItem('- b1234abcd：作業セッションの見張り') && isWatchItem('- bwatch001：張り番', W) && !isWatchItem('- b1234abcd：CI の確認', W), 'watch item: 「見張り」の語か見張りの ID');
    const D = (t) => progressHookDecision(t, () => false, [], () => false, W);
    assert(D('## 進めているもの\n- b1234abcd：作業セッションの見張り\n- bwatch001') === null, 'watch item: 見張りの行だけなら、動いていない ID でも通す');
    assert(D('## 進めているもの\n- b1234abcd：作業セッションの見張り\n- 一覧の確認') !== null, 'watch item: ほかの項目は今までどおり検査する');
    assert(D('## 進めているもの\n- 見張り: ユーザーがログインしたら張り直します') !== null, 'watch item: 見張りの項目でもユーザーの番の書き方なら止める');
    const log = [
      J({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'u1', name: 'Bash', input: { command: 'node "$HOME/.agents/skills/chief-of-staff/scripts/cos.mjs" watch --timeout 600', run_in_background: true } }] } }),
      J({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'u1', content: [{ type: 'text', text: 'Command running in background with ID: bwatch002.' }] }] } }),
      J({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'u2', name: 'Bash', input: { command: 'cos deploy-watch 123', run_in_background: true } }] } }),
      J({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'u2', content: 'Command running in background with ID: bdeploy01.' }] } }),
      J({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'u3', name: 'Bash', input: { command: 'cos watch' } }] } }),
      J({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'u3', content: 'ID: bfore0001' }] } }),
    ];
    assert([...watchBgIds(log)].join() === 'bwatch002', `watch item: 会話ログから cos watch を裏で走らせた ID だけを集める ${[...watchBgIds(log)].join()}`);
  }
  const A = '## 進めているもの\n- 見張り bdead0001';
  const B = '張り直しました。\n\n**進めているもの**\n- 見張り blive0001';
  const turnA = [
    J({ type: 'user', promptId: 'pA', turnPromptId: 'pA', message: { content: '様子は？' } }),
    J({ type: 'assistant', message: { content: [{ type: 'text', text: A }] } }),
  ];
  const turnB = [
    J({ type: 'user', promptId: 'pB', turnPromptId: 'pB', promptSource: 'system', message: { content: '<task-notification>\n<task-id>bdead0001</task-id>\n</task-notification>' } }),
    J({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } }),
    J({ type: 'user', promptId: 'pB', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'running in background with ID: blive0001' }] } }),
  ];
  const finalB = J({ type: 'assistant', message: { content: [{ type: 'text', text: B }] } });
  const noLast = [...turnA, ...turnB];
  // ターンの区切り
  assert(lastTurnAssistantTexts(noLast, 'pB').length === 0, 'turn: prompt_id のターンの文だけ（A の文を持ち込まない）');
  assert(lastTurnAssistantTexts(noLast).length === 0, 'turn: prompt_id が無くても、知らせで始まったターンで区切る');
  assert(JSON.stringify(lastTurnAssistantTexts([...noLast, finalB], 'pB')) === JSON.stringify([B]), 'turn: 書き込まれていれば B の最後の文');
  assert(JSON.stringify(lastTurnAssistantTexts(noLast, 'pA')) === JSON.stringify([A]), 'turn: prompt_id で前のターンも選べる');
  assert(JSON.stringify(lastTurnAssistantTexts(turnA, 'pZ')) === JSON.stringify([A]), 'turn: 会話ログに無い prompt_id なら従来の区切り');
  // フックで止めた続き（isMeta の user・同じ promptId）は同じターン
  const cont = [...noLast, finalB, J({ type: 'user', isMeta: true, promptId: 'pB', message: { content: 'Stop hook feedback: …' } }), J({ type: 'assistant', message: { content: [{ type: 'text', text: '直しました' }] } })];
  assert(lastTurnAssistantTexts(cont, 'pB').length === 2 && lastTurnAssistantTexts(cont).length === 2, 'turn: フックの続きは同じターン');
  // last_assistant_message を最後に足す（同じ文は二重にしない）
  assert(JSON.stringify(withLastMessage([], B)) === JSON.stringify([B]) && withLastMessage([B], `${B}\n`).length === 1, 'turn: 最後の文を足す・同じなら足さない');
  assert(withLastMessage(['x'], undefined).length === 1 && withLastMessage(['x'], '  ').length === 1, 'turn: 最後の文が無ければそのまま');
  // フックを実際に動かす（会話ログに B の最後の文が無く、入力の last_assistant_message にだけある）
  const tmp = mkdtempSync(join(tmpdir(), 'cos-stop-turn-selftest-'));
  try {
    const sid = 'sess-turn';
    const proj = join(tmp, 'projects', 'proj');
    mkdirSync(proj, { recursive: true });
    const transcript = join(proj, `${sid}.jsonl`);
    writeFileSync(transcript, `${noLast.join('\n')}\n`);
    const tasks = join(tmp, `claude-${process.getuid?.() ?? 0}`, 'proj', sid, 'tasks');
    mkdirSync(tasks, { recursive: true });
    writeFileSync(join(tasks, 'bdead0001.output'), '{"event":"timeout"}\n[exited with code 0]\n');
    writeFileSync(join(tasks, 'blive0001.output'), '');
    const env = { ...process.env, COS_CHIEF: '1', COS_DIR: join(tmp, 'state'), CLAUDE_CODE_TMPDIR: tmp, COS_INBOX_DIR: join(tmp, 'inbox'), COS_INBOX_NOTIFY: '0' };
    delete env.COS_WORKER_ID;
    delete env.COS_ROOT;
    const hook = (input) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'answer', 'hook'], { cwd: SKILL_DIR, env, input: JSON.stringify({ cwd: SKILL_DIR, transcript_path: transcript, session_id: sid, ...input }), encoding: 'utf8', timeout: 20_000 });
    const ok = hook({ prompt_id: 'pB', last_assistant_message: B });
    assert(ok.status === 0 && ok.stdout === '', `turn: 張り直した見張りだけなら止めない（12/5 の再現） ${JSON.stringify([ok.stdout, ok.stderr])}`);
    const old = hook({ last_assistant_message: B });
    assert(old.status === 0 && old.stdout === '', `turn: prompt_id が無くても止めない ${JSON.stringify(old.stdout)}`);
    // 終わった裏のコマンドを書いたなら止める（検査そのものは効いている）。見張りの行は検査しない
    const bad = hook({ prompt_id: 'pB', last_assistant_message: '## 進めているもの\n- 確認 bdead0001' });
    assert(bad.status === 0 && bad.stdout.includes('"block"') && bad.stdout.includes('bdead0001'), `turn: 終わった裏のコマンドを書けば止める ${JSON.stringify(bad.stdout)}`);
    const watchLine = hook({ prompt_id: 'pB', last_assistant_message: A });
    assert(watchLine.status === 0 && watchLine.stdout === '', `turn: 終わった見張りの行でも止めない ${JSON.stringify(watchLine.stdout)}`);
    // 「見張り」の語が無くても、この会話で cos watch を裏で走らせた ID なら見張りの行として通す
    const watchLog = [...noLast,
      J({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tw', name: 'Bash', input: { command: 'cos watch', run_in_background: true } }] } }),
      J({ type: 'user', promptId: 'pB', message: { content: [{ type: 'tool_result', tool_use_id: 'tw', content: 'Command running in background with ID: bwatch001. Output is being written to: x' }] } }),
    ];
    writeFileSync(transcript, `${watchLog.join('\n')}\n`);
    writeFileSync(join(tasks, 'bwatch001.output'), '{"event":"answered"}\n[exited with code 0]\n');
    const quick = hook({ prompt_id: 'pB', last_assistant_message: '## 進めているもの\n- bwatch001：作業セッションの張り番' });
    assert(quick.status === 0 && quick.stdout === '', `turn: すぐ終わった cos watch の ID の行は止めない ${JSON.stringify(quick.stdout)}`);
    // 締め忘れ: このターンの cos close の出力に知らせがあり、締めも続きも無ければ止める。同じスレッドでは二度止めない
    const inboxD = join(tmp, 'inbox');
    mkdirSync(inboxD, { recursive: true });
    const mid = '20261213-0900-x-abc';
    writeFileSync(join(inboxD, `${mid}.json`), JSON.stringify({ v: 1, id: mid, kind: 'message', title: '直して', body: '直して', status: 'read', chief: { name: 'x', dir: SKILL_DIR }, createdAt: '2026-12-13T00:00:00.000Z', readAt: '2026-12-13T00:01:00.000Z' }));
    const closeLog = [
      J({ type: 'user', promptId: 'pC', timestamp: new Date().toISOString(), message: { content: '片付けて' } }),
      J({ type: 'user', promptId: 'pC', message: { content: [{ type: 'tool_result', tool_use_id: 'tc', content: `片付けました: w1\n\n${unclosedNoticeLine({ id: mid, title: '直して' })}` }] } }),
    ];
    writeFileSync(transcript, `${closeLog.join('\n')}\n`);
    const uc1 = hook({ prompt_id: 'pC', last_assistant_message: '片付けました' });
    assert(uc1.status === 0 && uc1.stdout.includes('"block"') && uc1.stdout.includes(mid), `unclosed hook: 片付けたのに締めていなければ止める ${JSON.stringify([uc1.stdout, uc1.stderr])}`);
    const uc2 = hook({ prompt_id: 'pC', last_assistant_message: '片付けました' });
    assert(uc2.status === 0 && uc2.stdout === '', `unclosed hook: 同じスレッドでは二度止めない ${JSON.stringify(uc2.stdout)}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// cos inbox pending-hook: 答えあり未配達→出る／配達済み→出ない／他の CoS 宛て→出ない／壊れていても終了コード 0。
// 定期の見回り（periodic）: 時間帯の判定（曜日・境目）・everyMin・done の記録・時間帯の外での時間切れの縮め方。
// 日時はローカル時刻で作る（2026-12-07 は月曜・12-12 は土曜）。
// 振り返り 2026-12-09 の案2: cos spawn の開いている PR の注意（パスの拾い方と重なりの判定）
function selfTestOpenPr(assert) {
  const t = [
    '`app/models/user.rb` と vue3/src/components/ を直す。src/a.ts:12 も見る。app/views/を参照。.github/workflows/ci.yml も。',
    '/Users/x/repo/app/b.rb、~/dotfiles/c/d.md、https://example.com/e/f.html、../g/h.js、./i/j.ts は手元の話。',
    'merged/pushed・ask/review・1.2/3.4/・v2/api・docs/README・foo.rb は拾わない。#123 と (#45) の続き。',
  ].join('\n');
  const ps = briefPaths(t);
  assert(ps.join() === 'app/models/user.rb,vue3/src/components/,src/a.ts,app/views/,.github/workflows/ci.yml,i/j.ts', `open-pr: パスの拾い方 ${ps.join()}`);
  assert(briefPaths('').length === 0 && briefPaths(null).length === 0, 'open-pr: 空なら何も拾わない');
  assert([...briefPrRefs(t)].join() === '123,45' && briefPrRefs('色 &#123; と a#1').size === 0, 'open-pr: 名指しの PR 番号');
  const prs = [
    { number: 10, title: '別の作業', files: [{ path: 'app/models/user.rb' }, { path: 'README.md' }] },
    { number: 11, title: 'コンポーネント', files: [{ path: 'vue3/src/components/Badge.vue' }] },
    { number: 12, title: '関係ない', files: [{ path: 'app/models/user_spec.rb' }, { path: 'vue3/src/componentsX/a.vue' }] },
    { number: 123, title: '名指しの PR', files: [{ path: 'src/a.ts' }] },
    { number: 13, title: 'files 無し' },
  ];
  const o = overlappingPrs(ps, prs, briefPrRefs(t));
  assert(o.map((x) => `${x.number}:${x.paths.join('+')}`).join() === '10:app/models/user.rb,11:vue3/src/components/', `open-pr: 重なりの判定（同じファイル・ディレクトリの下・名指しは除く） ${JSON.stringify(o)}`);
  assert(overlapLine(o[0]) === '開いている PR が同じファイルを触っています: #10 別の作業（app/models/user.rb）', `open-pr: 注意の1行 ${overlapLine(o[0])}`);
  assert(overlappingPrs([], prs).length === 0 && overlappingPrs(ps, null).length === 0, 'open-pr: パスか PR が無ければ出さない');
  // 偽の gh で通しで（裏で走らせて最後に知らせる・gh が失敗すれば黙る・パスが無ければ gh を呼ばない）
  const tmp = mkdtempSync(join(tmpdir(), 'cos-openpr-selftest-'));
  try {
    const bin = join(tmp, 'bin');
    mkdirSync(bin);
    const called = join(tmp, 'called');
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho x >> '${called}'\n[ -n "$GH_FAIL" ] && exit 1\necho '${JSON.stringify(prs.slice(0, 2))}'\n`, { mode: 0o755 });
    const run = (brief, env = {}) => spawnSync(process.execPath, ['--input-type=module', '-e',
      `import { startOpenPrCheck } from ${JSON.stringify(import.meta.url)}; const f = startOpenPrCheck(process.env.BRIEF, process.cwd()); if (f) await f();`,
    ], { cwd: tmp, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, BRIEF: brief, ...env }, encoding: 'utf8', timeout: 30_000 });
    const r1 = run('app/models/user.rb を直す');
    assert(r1.status === 0 && r1.stderr.includes('#10 別の作業（app/models/user.rb）') && !r1.stderr.includes('#11'), `open-pr: 偽の gh で注意が出る ${r1.stderr}`);
    const r2 = run('app/models/user.rb を直す', { GH_FAIL: '1' });
    assert(r2.status === 0 && r2.stderr === '', `open-pr: gh が失敗したら黙る ${r2.stderr}`);
    const n = readFileSync(called, 'utf8').split('\n').filter(Boolean).length;
    const r3 = run('パスの無い依頼');
    assert(r3.status === 0 && r3.stderr === '' && readFileSync(called, 'utf8').split('\n').filter(Boolean).length === n, 'open-pr: パスが無ければ gh を呼ばない');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function selfTestPeriodic(assert) {
  const at = (d, h, m = 0, s = 0) => new Date(2026, 11, d, h, m, s).getTime();
  const iso = (ms) => new Date(ms).toISOString();
  assert(parsePeriodic(undefined).length === 0 && parsePeriodic([]).length === 0, 'periodic: 無ければ空');
  const [p] = parsePeriodic([{ name: 'slack-check', everyMin: 30, hours: '09:00-20:00', days: 'mon-fri' }]);
  assert([...p.days].sort().join() === '1,2,3,4,5' && p.hours.from === 540 && p.hours.to === 1200, 'periodic: mon-fri と 09:00-20:00 を読む');
  assert([...parsePeriodic([{ name: 'w', everyMin: 1, days: 'fri-mon' }])[0].days].sort().join() === '0,1,5,6', 'periodic: 曜日の範囲は週をまたげる');
  assert([...parsePeriodic([{ name: 'w', everyMin: 1, days: 'mon, wed,FRI' }])[0].days].sort().join() === '1,3,5', 'periodic: 曜日の並び');
  for (const bad of [
    [{ name: 'x', everyMin: 0 }], [{ name: 'x', everyMin: 30, hours: '20:00-09:00' }], [{ name: 'x', everyMin: 30, hours: '9-20' }],
    [{ name: 'x', everyMin: 30, days: 'weekday' }], [{ name: 'x', everyMin: 30 }, { name: 'x', everyMin: 10 }], [{ name: '', everyMin: 30 }], { name: 'x' },
  ]) {
    let threw = false;
    try {
      parsePeriodic(bad);
    } catch {
      threw = true;
    }
    assert(threw, `periodic: 形が違えば止める ${JSON.stringify(bad)}`);
  }
  // 時間帯の境目と曜日
  assert(!inPeriodicWindow(p, at(7, 8, 59, 59)) && inPeriodicWindow(p, at(7, 9)) && inPeriodicWindow(p, at(7, 19, 59, 59)) && !inPeriodicWindow(p, at(7, 20)), 'periodic: 始まりは含み、終わりは含まない');
  assert(!inPeriodicWindow(p, at(12, 10)) && !inPeriodicWindow(p, at(13, 10)) && inPeriodicWindow(p, at(11, 10)), 'periodic: 土日は外・金曜は中');
  assert(periodicWindowFrom(p, at(7, 20, 30)) === at(8, 9) && periodicWindowFrom(p, at(11, 20)) === at(14, 9) && periodicWindowFrom(p, at(12, 10)) === at(14, 9) && periodicWindowFrom(p, at(7, 6)) === at(7, 9), 'periodic: 次に時間帯に入る時刻（夜・金曜の夜・土曜・朝）');
  const [always] = parsePeriodic([{ name: 'a', everyMin: 15 }]);
  assert(inPeriodicWindow(always, at(12, 3)) && periodicWindowFrom(always, at(12, 3)) === at(12, 3), 'periodic: hours・days が無ければ常に対象');
  const [weekend] = parsePeriodic([{ name: 'we', everyMin: 60, days: 'sat-sun' }]);
  assert(inPeriodicWindow(weekend, at(12, 0)) && !inPeriodicWindow(weekend, at(11, 23, 59)) && periodicWindowFrom(weekend, at(11, 10)) === at(12, 0), 'periodic: days だけなら 0:00 から');
  // everyMin・出した時刻・done
  let d = periodicDue(p, {}, at(7, 9, 5));
  assert(d.due && d.dueSince === at(7, 9), 'periodic: 記録が無ければ時間帯に入ったら出す（時間帯の始まりから）');
  assert(!periodicDue(p, {}, at(7, 8, 30)).due && !periodicDue(p, {}, at(12, 10)).due, 'periodic: 時間帯の外では出さない');
  assert(!periodicDue(p, { lastDone: iso(at(7, 9, 10)) }, at(7, 9, 39)).due, 'periodic: everyMin の前は出さない');
  d = periodicDue(p, { lastDone: iso(at(7, 9, 10)) }, at(7, 9, 41));
  assert(d.due && d.dueSince === at(7, 9, 40), 'periodic: everyMin を過ぎたら出す（前回 + everyMin から）');
  assert(!periodicDue(p, { lastDone: iso(at(7, 9, 10)), lastEmitted: iso(at(7, 9, 41)) }, at(7, 10, 0)).due, 'periodic: 出したら done が無くても everyMin の間は出さない');
  assert(periodicDue(p, { lastDone: iso(at(7, 9, 10)), lastEmitted: iso(at(7, 9, 41)) }, at(7, 10, 11)).due, 'periodic: done が無いまま everyMin たてば、もう一度出す');
  assert(!periodicDue(p, { lastDone: iso(at(7, 9, 50)), lastEmitted: iso(at(7, 9, 41)) }, at(7, 10, 15)).due && periodicDue(p, { lastDone: iso(at(7, 9, 50)), lastEmitted: iso(at(7, 9, 41)) }, at(7, 10, 20)).due, 'periodic: done の後は done から everyMin');
  d = periodicDue(p, { lastDone: iso(at(11, 19, 50)) }, at(14, 9, 1));
  assert(d.due && d.dueSince === at(14, 9), 'periodic: 週末をはさむと月曜の時間帯の始まりから');
  assert(periodicNextAt(p, { lastDone: iso(at(7, 19, 45)) }, at(7, 19, 50)) === at(8, 9) && periodicNextAt(p, { lastDone: iso(at(7, 10)) }, at(7, 10, 5)) === at(7, 10, 30), 'periodic: 次回（時間帯の外にかかれば翌日の始まり）');
  // 見張りの時間切れは、次の periodic の時刻（+60 秒）より前に来ない
  assert(periodicTimeoutSec(10800, [p], at(7, 21)) === 12 * 3600 + 60, 'periodic: 夜（21:00）に張ったら、時間切れは翌朝 9:00 の periodic より後（10800 で夜中に終わらない）');
  assert(periodicTimeoutSec(10800, [p], at(11, 21)) === (2 * 24 + 12) * 3600 + 60 && periodicTimeoutSec(3000, [p], at(12, 10)) === (24 + 23) * 3600 + 60, 'periodic: 金曜の夜・土曜は月曜 9:00 の periodic まで');
  assert(periodicTimeoutSec(10800, [p], at(7, 19, 50), { [p.name]: { lastDone: iso(at(7, 19, 45)) } }) === (13 * 3600 + 10 * 60) + 60, 'periodic: 夕方に done した後も、翌朝の periodic まで');
  assert(periodicTimeoutSec(10800, [p], at(7, 8)) === 10800 && periodicTimeoutSec(3000, [p], at(7, 8, 58, 30)) === 3000, 'periodic: 次の periodic が既定より近ければ既定のまま（見張りが1周ごとに periodic を出す）');
  assert(periodicTimeoutSec(3000, [p], at(7, 10), { [p.name]: { lastDone: iso(at(7, 9, 50)) } }) === 3000, 'periodic: 時間帯の中で次が近ければ既定のまま');
  assert(periodicTimeoutSec(10800, [], at(7, 21)) === 10800, 'periodic: periodic が無ければ今までどおり');
  assert(watchStep({ events: [], periodic: [{ event: 'periodic' }], retroNotify: true, timedOut: true }) === 'periodic' && watchStep({ events: [{ id: 'x' }], periodic: [{ event: 'periodic' }], retroNotify: false, timedOut: false }) === 'events', 'periodic: 作業セッションの出来事の次・振り返りと時間切れより先');
  assert(alertFor({ event: 'periodic', name: 'slack-check' }) === null, 'periodic: 音は鳴らさない');
  // 記録（periodic.json）: 出した時刻を覚えて二度出さない・done の後は everyMin まで出さない
  const tmp = mkdtempSync(join(tmpdir(), 'cos-periodic-selftest-'));
  try {
    const ctx = { dir: tmp, periodicFile: join(tmp, 'periodic.json'), cfg: { periodic: [p] } };
    assert(claimPeriodic({ ...ctx, cfg: { periodic: [] } }, at(7, 9, 5)).length === 0 && !existsSync(ctx.periodicFile), 'periodic: 設定が無ければ記録を作らない');
    assert(claimPeriodic(ctx, at(7, 8)).length === 0, 'periodic: 時間帯の前は出さない');
    const e1 = claimPeriodic(ctx, at(7, 9, 5));
    assert(e1.length === 1 && e1[0].event === 'periodic' && e1[0].name === 'slack-check' && e1[0].last === null && e1[0].dueSince === iso(at(7, 9)), `periodic: 出来事の形 ${JSON.stringify(e1)}`);
    assert(claimPeriodic(ctx, at(7, 9, 6)).length === 0 && claimPeriodic(ctx, at(7, 9, 34)).length === 0, 'periodic: 出した後は done まで everyMin の間は出さない');
    updatePeriodic(ctx, (st) => {
      st.items['slack-check'].lastDone = iso(at(7, 9, 20));
    });
    assert(claimPeriodic(ctx, at(7, 9, 45)).length === 0, 'periodic: done から everyMin の前は出さない');
    const e2 = claimPeriodic(ctx, at(7, 9, 50));
    assert(e2.length === 1 && e2[0].last === iso(at(7, 9, 20)) && e2[0].dueSince === iso(at(7, 9, 50)), `periodic: done から everyMin で出す ${JSON.stringify(e2)}`);
    assert(periodicLine(ctx, at(7, 9, 55)).includes('slack-check 次') && periodicLine(ctx, at(7, 9, 55)).includes('done 待ち'), `periodic: status の行 ${periodicLine(ctx, at(7, 9, 55))}`);
    assert(periodicLine({ ...ctx, cfg: { periodic: [] } }) === null, 'periodic: 設定が無ければ status に出さない');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  selfTestPeriodicRun(assert, at, iso);
}

// 決まった時刻に1回（at）・その日のまとめがあれば走らない（skipIfToday）・今日のまとめ（cos evening）・その日の材料（cos day）
function selfTestEveningCos(assert) {
  const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime(); // 12/18 は金曜
  const iso = (ms) => new Date(ms).toISOString();
  const [p] = parsePeriodic([{ name: 'evening', at: '19:30', days: 'mon-fri', skipIfToday: 'evening', run: { prompt: 'evening.md' } }]);
  assert(p.at === 19 * 60 + 30 && p.everyMin === 1440 && p.skipIfToday === 'evening' && periodicRule(p).includes('毎日 19:30 に1回') && periodicRule(p).includes('今日のまとめがあれば走らない'), `at: 形 ${periodicRule(p)}`);
  for (const [bad, why] of [[{ name: 'x', at: '25:00' }, '時刻'], [{ name: 'x', at: '19:30', everyMin: 30 }, 'everyMin と一緒'], [{ name: 'x', at: '19:30', hours: '09:00-10:00' }, 'hours と一緒'], [{ name: 'x', everyMin: 5, skipIfToday: 'tell' }, 'skipIfToday']]) {
    let e = null;
    try { parsePeriodic([bad]); } catch (x) { e = x; }
    assert(e instanceof Error, `at: 形の違いは止める（${why}）`);
  }
  assert(!periodicDue(p, {}, at(18, 19, 29)).due && periodicDue(p, {}, at(18, 19, 30)).due && periodicDue(p, {}, at(18, 23, 50)).dueSince === at(18, 19, 30), 'at: その日の at から出す（寝ていて逃したら起きたときに）');
  assert(!periodicDue(p, { lastDone: iso(at(18, 19, 31)) }, at(18, 22)).due && !periodicDue(p, { lastEmitted: iso(at(18, 19, 30)) }, at(18, 21)).due, 'at: 1日1回（done か出した後はその日はもう出さない）');
  assert(periodicDue(p, { lastDone: iso(at(18, 18)) }, at(18, 19, 30)).due, 'at: at より前に済ませても（ボタンで先に出した）、at で一度は見る（skipIfToday が止める）');
  assert(!periodicDue(p, { lastDone: iso(at(18, 19, 31)) }, at(19, 19, 40)).due && periodicDue(p, { lastDone: iso(at(18, 19, 31)) }, at(21, 19, 30)).due, 'at: 週末は出さず、月曜の at に出す');
  assert(periodicNextAt(p, { lastDone: iso(at(17, 19, 31)) }, at(18, 10)) === at(18, 19, 30) && periodicNextAt(p, { lastDone: iso(at(18, 19, 31)) }, at(18, 20)) === at(21, 19, 30), 'at: 次回（今日の分を済ませたら次の平日の at）');
  assert(periodicTimeoutSec(10800, [p], at(18, 20), { evening: { lastDone: iso(at(18, 19, 31)) } }) > 10800, 'at: 見張りの時間切れを次の at の後まで延ばす');
  assert(periodicRunSince(p, at(17, 19, 31), at(18, 19, 30)) === at(18, 0) && periodicRunSince(parsePeriodic([{ name: 'e', everyMin: 30 }])[0], null, at(18, 10)) === at(18, 9, 30), 'at: 裏の実行の範囲はその日の 0:00 から');
  assert(periodicRunPrompt('{{DAY}} {{SINCE}}', { sinceMs: at(18, 0), untilMs: at(18, 19, 30), apply: true }).startsWith('2026-12-18 2026-12-18 00:00'), 'at: 指示に {{DAY}}');
  // 案内: おつかれ（intent: evening）。run のある evening があれば cos periodic run を勧める
  const ev = { id: 'm1', intent: 'evening', at: iso(at(18, 17)) };
  assert(eveningHint(ev, [p]).includes('cos periodic run evening') && eveningHint(ev, []).includes('cos evening --reply-to m1') && eveningHint({ id: 'x' }, [p]) === '' && messageLine({ ...ev, title: 'おつかれ' }, [p]).includes('今日のまとめの依頼'), 'evening: おつかれの案内');
  // pendingEvening・todaysItemOf
  const d = '/r/hub';
  const items = [
    { id: 'a', kind: 'message', intent: 'evening', createdAt: iso(at(18, 17)), status: 'open', chief: { dir: d } },
    { id: 'b', kind: 'message', intent: 'evening', createdAt: iso(at(18, 18)), status: 'open', chief: { dir: d } },
    { id: 'e', kind: 'evening', replyTo: 'b', createdAt: iso(at(18, 18, 30)), status: 'open', chief: { dir: d }, evening: { day: '2026-12-18', stats: { count: 2, adhoc: 1, hours: 1 } } },
  ];
  assert(pendingEvening(items, d, at(18, 19))?.id === 'a' && pendingEvening(items, '/r/other', at(18, 19)) === null && pendingEvening(items, d, at(19, 9)) === null, 'evening: まだ返していない今日のおつかれ');
  assert(todaysItemOf(items, d, 'evening', at(18, 20))?.id === 'e' && todaysItemOf(items, d, 'evening', at(21, 20)) === null && todaysItemOf(items, d, 'brief', at(18, 20)) === null, 'evening: 今日のまとめ');
  // dayMaterial（純関数）
  const prompts = [10, 12, 14, 40, 41].map((m) => ({ t: at(18, 10, m), project: 'p1', worker: false })).concat([{ t: at(18, 11), project: 'w', worker: true }, { t: at(17, 23), project: 'p1', worker: false }]);
  const mat = dayMaterial({
    items: [...items, { id: 'q', kind: 'ask', createdAt: iso(at(18, 9)), status: 'answered', answer: { choice: 'a', at: iso(at(18, 10, 20)) }, chief: { dir: d }, title: 'どちら？' },
      { id: 'old', kind: 'evening', createdAt: iso(at(17, 19)), status: 'read', chief: { dir: d }, evening: { day: '2026-12-17', stats: { count: 4, adhoc: 2, hours: 3 } } }],
    chiefDir: d, day: '2026-12-18', sinceMs: at(18, 0), untilMs: at(18, 23),
    todos: [{ file: '/t', id: 't1', title: '請求書', done: true, doneOn: '2026-12-18' }, { file: '/t', id: 't2', title: '昨日の', done: true, doneOn: '2026-12-17' }],
    workers: [{ id: 'w1', title: '直す', state: 'closed', createdAt: iso(at(18, 9)), closedAt: iso(at(18, 10, 30)) }, { id: 'w0', title: '古い', state: 'closed', createdAt: iso(at(10, 9)), closedAt: iso(at(11, 9)) }],
    prompts,
  });
  assert(mat.todo.done.length === 1 && mat.todo.done[0].id === 't1' && mat.workers.length === 1 && mat.workers[0].minutes === 90 && mat.inbox.answered.length === 1 && mat.inbox.messages.length === 2 && mat.inbox.posted.evening === 1, `day: 材料 ${JSON.stringify(mat)}`);
  assert(mat.activity.prompts === 5 && mat.activity.workerPrompts === 1 && mat.activity.inboxActs === 3 && mat.activity.activeHours === 0.18 && mat.activity.spans.length === 4 && mat.activity.spans[0].count === 4 && mat.previous.length === 1 && mat.previous[0].hours === 3, `day: 稼働の目安（間 15 分以内を続ける） ${JSON.stringify(mat.activity)}`);
  assert(activeSpans([0, 60000, 3600000], 600000).activeMs === 60000, 'day: activeSpans');

  // 通し: claimPeriodic が skipIfToday で走らせない・cos evening がおつかれにつなぐ・cos periodic run が skip・cos day
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cos-evening-selftest-')));
  const saved = process.env.COS_INBOX_DIR;
  try {
    const inbox = join(tmp, 'inbox');
    mkdirSync(inbox, { recursive: true });
    const repo = join(tmp, 'repo');
    mkdirSync(join(repo, '.claude'), { recursive: true });
    spawnSync('git', ['init', '-q'], { cwd: repo });
    writeFileSync(join(repo, 'evening.md'), '{{DAY}} のまとめ\n');
    const TD = localDay(Date.now());
    writeFileSync(join(repo, 'TODO.md'), `- [x] **いつでも: 請求書を出す**（済 ${TD}）\n`);
    writeFileSync(join(repo, '.claude', 'cos.json'), JSON.stringify({ chiefName: 'hub', todoFiles: ['TODO.md'], periodic: [{ name: 'evening', at: '00:00', skipIfToday: 'evening', run: { prompt: 'evening.md', timeoutSec: 20 } }] }));
    const env = { ...process.env, COS_DIR: join(tmp, 'state'), COS_INBOX_DIR: inbox, COS_INBOX_NOTIFY: '0', COS_CHIEFS_DIR: join(tmp, 'chiefs'), COS_PERIODIC_CLAUDE: '/bin/false' };
    delete env.COS_WORKER_ID;
    delete env.COS_ROOT;
    const cos = (...a) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...a], { cwd: repo, env, encoding: 'utf8', timeout: 30_000 });
    const m = createMessage(inbox, { chief: { name: 'hub', dir: repo }, text: 'おつかれ', intent: 'evening' });
    const jf = join(tmp, 'e.json');
    writeFileSync(jf, JSON.stringify({ done: [{ text: '障害の一次対応', kind: '突発', hours: 1 }, { text: '請求書を出す', kind: '予定', todo: parseTodos(readFileSync(join(repo, 'TODO.md'), 'utf8'), TD).todos[0].id }], praise: 'よく止めた' }));
    let x = cos('evening', '--file', jf);
    const eid = x.stdout.trim();
    const e = getItem(inbox, eid);
    assert(x.status === 0 && e.kind === 'evening' && e.replyTo === m.id && x.stderr.includes('自動でつないだ') && getItem(inbox, m.id).status === 'read' && e.evening.sections[0].lines[1].todo.title === '請求書を出す' && /^今日のまとめ \d+\/\d+\(.\)$/.test(e.title), `cos evening: おつかれにつなぐ ${JSON.stringify([x.status, x.stderr, e])}`);
    x = cos('evening', '--file', jf);
    assert(x.status === 0 && getItem(inbox, e.id).status === 'withdrawn', 'cos evening: 同じ日に出し直すと置き換える');
    x = cos('periodic', 'run', 'evening');
    const pj = JSON.parse(readFileSync(join(tmp, 'state', 'periodic.json'), 'utf8')).items.evening;
    assert(x.status === 0 && x.stdout.includes('走らせません') && pj.lastDone && !pj.lastRun, `cos periodic run: 今日のまとめがあれば走らせない ${x.stdout}${x.stderr}`);
    x = cos('periodic', 'run', 'evening', '--force');
    assert(x.status === 0 && x.stdout.includes('失敗'), `cos periodic run --force: 走らせる ${x.stdout}${x.stderr}`);
    // 見張り: skipIfToday で出さずに済ませる
    process.env.COS_INBOX_DIR = inbox;
    const ctx = { dir: join(tmp, 'st2'), periodicFile: join(tmp, 'st2', 'periodic.json'), periodicRunsDir: join(tmp, 'st2', 'runs'), eventsFile: join(tmp, 'st2', 'events.jsonl'), root: repo, main: repo, sub: '', cfg: { chiefName: 'hub', periodic: [parsePeriodic([{ name: 'evening', at: '00:00', skipIfToday: 'evening', run: { prompt: 'evening.md' } }])[0]] } };
    assert(claimPeriodic(ctx).length === 0 && readPeriodic(ctx).items.evening.lastDone, 'claimPeriodic: 今日のまとめがあれば出さずに実施にする');
    const ctx2 = { ...ctx, dir: join(tmp, 'st3'), periodicFile: join(tmp, 'st3', 'periodic.json'), eventsFile: join(tmp, 'st3', 'events.jsonl'), cfg: { ...ctx.cfg, periodic: [parsePeriodic([{ name: 'm', at: '00:00', skipIfToday: 'brief', run: { prompt: 'x.md' } }])[0]] } };
    const c2 = claimPeriodic(ctx2);
    assert(c2.length === 1 && c2[0].run === true, `claimPeriodic: まとめが無ければ出す ${JSON.stringify(c2)}`);
    x = cos('day', '--json', '--no-logs');
    const dj = JSON.parse(x.stdout);
    assert(x.status === 0 && dj.todo.done.length === 1 && dj.inbox.messages.length === 1 && dj.inbox.posted.evening === 1 && dj.chief.name === 'hub', `cos day --json ${x.stdout}${x.stderr}`);
    assert(cos('day', '--no-logs').stdout.includes('手を動かしていた目安'), 'cos day: 人向けの出力');
  } finally {
    if (saved === undefined) delete process.env.COS_INBOX_DIR;
    else process.env.COS_INBOX_DIR = saved;
    rmSync(tmp, { recursive: true, force: true });
  }
}

// 裏の見回り（periodic の run）: 設定・指示の埋め込み・結果の判定・見張りの取り合い・cos periodic run（偽の claude で通し）。
function selfTestPeriodicRun(assert, at, iso) {
  const [r] = parsePeriodic([{ name: 'r', everyMin: 30, run: { prompt: 'patrol.md', model: 'sonnet', apply: true, allowedTools: ['Read'], disallowedTools: ['X'] } }]);
  assert(r.run.prompt === 'patrol.md' && r.run.model === 'sonnet' && r.run.apply === true && r.run.timeoutSec === 900 && r.run.wakeAfterFailures === 2, `periodic run: 読む ${JSON.stringify(r.run)}`);
  assert(parsePeriodic([{ name: 'n', everyMin: 30 }])[0].run === null && periodicRule(r).includes('裏で実行'), 'periodic run: 無ければ null（今までどおり CoS を起こす）・規則に出す');
  for (const bad of [{ prompt: '' }, { prompt: 'x', apply: 'yes' }, { prompt: 'x', timeoutSec: 0 }, { prompt: 'x', allowedTools: 'Read' }, { prompt: 'x', wakeAfterFailures: 0 }, ['x']]) {
    let threw = false;
    try {
      parsePeriodic([{ name: 'b', everyMin: 1, run: bad }]);
    } catch {
      threw = true;
    }
    assert(threw, `periodic run: 形が違えば止める ${JSON.stringify(bad)}`);
  }
  // 埋め込み（夜をまたぐと日ごとに on: を並べる）
  assert(periodicRunDates(at(11, 19, 30), at(14, 9, 0)) === 'on:2026-12-11 on:2026-12-12 on:2026-12-13 on:2026-12-14' && periodicRunDates(at(7, 9), at(7, 9, 30)) === 'on:2026-12-07', `periodic run: DATES ${periodicRunDates(at(11, 19, 30), at(14, 9, 0))}`);
  assert(/^2026-12-07 09:05 [+-]\d\d:\d\d$/.test(fmtLocalStamp(at(7, 9, 5))), `periodic run: 時刻の形 ${fmtLocalStamp(at(7, 9, 5))}`);
  const pr = periodicRunPrompt('範囲 {{SINCE}} 〜 {{UNTIL}}・{{DATES}}・{{SINCE}}', { sinceMs: at(7, 9), untilMs: at(7, 9, 30), apply: false });
  assert(!pr.includes('{{') && pr.includes('on:2026-12-07') && pr.includes('反映はしない') && pr.includes(RUN_RESULT_MARK) && periodicRunPrompt('x', { sinceMs: 0, untilMs: 1, apply: true }).includes('反映まで行う'), 'periodic run: 指示に範囲と反映の可否と返し方を入れる');
  // 返しの最後の行
  assert(parseRunResult(`本文\n${RUN_RESULT_MARK} {"urgent":1,"summary":"s"}\n`)?.urgent === 1 && parseRunResult(`\`${RUN_RESULT_MARK} {"urgent":0}\``)?.urgent === 0, 'periodic run: COS-RESULT を読む（` で囲まれていても）');
  assert(parseRunResult('本文だけ') === null && parseRunResult(`${RUN_RESULT_MARK} {こわれた`) === null, 'periodic run: 無い・読めなければ null');
  // 判定
  const R = (o) => `本文\n${RUN_RESULT_MARK} ${JSON.stringify({ seenUntil: iso(at(7, 9, 25)), unconfirmed: '', urgent: 0, needsCos: false, summary: '何も無し', ...o })}`;
  const base = { startedAtMs: at(7, 9, 30), lastDoneMs: at(7, 9), failStreak: 0, wakeAfterFailures: 2 };
  let oc = periodicRunOutcome({ code: 0, text: R({}) }, base);
  assert(oc.status === 'ok' && oc.doneAt === iso(at(7, 9, 30)) && oc.wake.length === 0 && oc.failStreak === 0 && oc.summary === '何も無し', `periodic run: 成功は始めた時刻で done・起こさない ${JSON.stringify(oc)}`);
  oc = periodicRunOutcome({ code: 0, text: R({ unconfirmed: 'なし' }) }, base);
  assert(oc.status === 'ok', 'periodic run: 未確認「なし」は成功');
  oc = periodicRunOutcome({ code: 0, text: R({ urgent: 2 }) }, base);
  assert(oc.status === 'ok' && oc.doneAt && oc.wake.some((w) => w.includes('URGENT 2')), `periodic run: URGENT は done しつつ起こす ${JSON.stringify(oc.wake)}`);
  oc = periodicRunOutcome({ code: 0, text: R({ needsCos: true }) }, base);
  assert(oc.wake.some((w) => w.includes('判断')), 'periodic run: CoS の判断を求めたら起こす');
  oc = periodicRunOutcome({ code: 0, text: R({ unconfirmed: '9:10 以降の検索が失敗' }) }, base);
  assert(oc.status === 'partial' && oc.doneAt === iso(at(7, 9, 25)) && oc.failStreak === 1 && oc.wake.length === 0 && oc.summary.includes('未確認'), `periodic run: 未確認があれば見えた時刻まで done・1回目は起こさない ${JSON.stringify(oc)}`);
  oc = periodicRunOutcome({ code: 0, text: R({ unconfirmed: 'x', seenUntil: iso(at(7, 8)) }) }, base);
  assert(oc.status === 'partial' && oc.doneAt === null, 'periodic run: 見えた時刻が前回より前なら done しない');
  oc = periodicRunOutcome({ code: 1, text: '', error: 'boom' }, base);
  assert(oc.status === 'fail' && oc.doneAt === null && oc.failStreak === 1 && oc.wake.length === 0 && oc.summary.includes('boom'), `periodic run: 失敗の1回目は起こさない ${JSON.stringify(oc)}`);
  oc = periodicRunOutcome({ code: 0, timedOut: true, text: '' }, { ...base, failStreak: 1 });
  assert(oc.status === 'fail' && oc.failStreak === 2 && oc.wake.some((w) => w.includes('2 回続いた')) && oc.summary.includes('時間切れ'), `periodic run: 続けて 2 回で起こす ${JSON.stringify(oc)}`);
  assert(periodicRunOutcome({ code: 1, text: '' }, { ...base, failStreak: 2 }).wake.length === 0 && periodicRunOutcome({ code: 1, text: '' }, { ...base, failStreak: 3 }).wake.length === 1, 'periodic run: そのあとは wakeAfterFailures 回ごと');
  assert(periodicRunOutcome({ code: 0, text: '返しだけ' }, base).status === 'fail' && periodicRunOutcome({ code: 0, isError: true, text: R({}) }, base).status === 'fail', 'periodic run: COS-RESULT が無い・is_error は失敗');
  assert(periodicRunOutcome({ code: 0, text: R({}) }, { ...base, failStreak: 5 }).failStreak === 0, 'periodic run: 成功で続いた失敗を戻す');
  // 引数と環境
  const args = periodicRunArgs(r.run);
  assert(args.includes('-p') && args.join(' ').includes('--permission-mode dontAsk') && args.join(' ').includes('--permission-prompts none') && args.join(' ').includes('--model sonnet') && args.join(' ').includes('--allowedTools Read') && args.join(' ').includes('--disallowedTools X'), `periodic run: 引数 ${args.join(' ')}`);
  const env = periodicRunEnv({ PATH: '/bin', HERDR_ENV: '1', HERDR_PANE_ID: 'p', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's', COS_WORKER_ID: 'w', COS_DIR: '/d' });
  assert(env.PATH === '/bin' && env.COS_DIR === '/d' && env.COS_PERIODIC_RUN === '1' && !('HERDR_ENV' in env) && !('HERDR_PANE_ID' in env) && !('CLAUDECODE' in env) && !('CLAUDE_CODE_SESSION_ID' in env) && !('COS_WORKER_ID' in env), `periodic run: herdr と CoS の印を外す ${JSON.stringify(env)}`);

  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cos-periodic-run-selftest-')));
  try {
    // 見張りの取り合い: run のあるものは run: true で拾う・走っているあいだは拾わない
    const [p] = parsePeriodic([{ name: 'r', everyMin: 30, run: { prompt: 'p.md' } }]);
    const ctx = { dir: tmp, periodicFile: join(tmp, 'periodic.json'), periodicRunsDir: join(tmp, 'periodic-runs'), cfg: { periodic: [p] } };
    mkdirSync(join(ctx.periodicRunsDir, 'r'), { recursive: true });
    writeFileSync(join(ctx.periodicRunsDir, 'r', 'running.json'), JSON.stringify({ pid: process.pid, startedAt: iso(at(7, 8)) }));
    assert(claimPeriodic(ctx, at(7, 9, 5)).length === 0 && !readPeriodic(ctx).items.r?.lastEmitted, 'periodic run: 走っているあいだは重ねて起こさない（出した印も付けない）');
    writeFileSync(join(ctx.periodicRunsDir, 'r', 'running.json'), JSON.stringify({ pid: spawnSync(process.execPath, ['-e', '']).pid, startedAt: iso(at(7, 8)) }));
    const e = claimPeriodic(ctx, at(7, 9, 5));
    assert(e.length === 1 && e[0].run === true, `periodic run: 終わった pid なら拾う ${JSON.stringify(e)}`);
    mkdirSync(join(ctx.periodicRunsDir, 'wake'), { recursive: true });
    writeFileSync(join(ctx.periodicRunsDir, 'wake', 'a.json'), JSON.stringify({ event: 'periodic-run', name: 'r', wake: ['URGENT 1 件'], summary: 's', file: '/f' }));
    const wk = readPeriodicWakes(ctx);
    assert(wk.length === 1 && wk[0].event === 'periodic-run' && wk[0].wakeFile.endsWith('a.json') && periodicRunEventLine(wk[0]).includes('URGENT 1 件'), `periodic run: 起こす分を読む ${JSON.stringify(wk)}`);

    // cos periodic run を偽の claude で通す（試験用の git リポジトリ・COS_DIR）
    const repo = join(tmp, 'repo');
    mkdirSync(join(repo, '.claude'), { recursive: true });
    spawnSync('git', ['init', '-q'], { cwd: repo });
    writeFileSync(join(repo, 'patrol.md'), '範囲 {{SINCE}} 〜 {{UNTIL}}（{{DATES}}）\n');
    writeFileSync(join(repo, '.claude', 'cos.json'), JSON.stringify({ periodic: [{ name: 'chk', everyMin: 30, run: { prompt: 'patrol.md', model: 'sonnet', timeoutSec: 20, allowedTools: ['Read'] } }] }));
    const fake = join(tmp, 'fake-claude.sh');
    writeFileSync(fake, `#!/bin/sh\necho "$@" > "${tmp}/args.txt"\ncat > "${tmp}/prompt.txt"\nenv > "${tmp}/env.txt"\ncat "${tmp}/out.json"\nexit "$(cat "${tmp}/code" 2>/dev/null || echo 0)"\n`, { mode: 0o755 });
    const out = (text, o = {}) => writeFileSync(join(tmp, 'out.json'), JSON.stringify({ type: 'result', is_error: false, result: text, num_turns: 3, total_cost_usd: 0.05, usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 20 }, permission_denials: [], ...o }));
    const state = join(tmp, 'state');
    const runEnv = { ...process.env, COS_DIR: state, COS_PERIODIC_CLAUDE: fake, HERDR_ENV: '1', HERDR_PANE_ID: 'selftest' };
    delete runEnv.COS_WORKER_ID;
    delete runEnv.COS_ROOT; // CoS の中で打つと COS_ROOT が試験のリポジトリより先に効くため
    const run = () => spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'periodic', 'run', 'chk'], { cwd: repo, env: runEnv, encoding: 'utf8', timeout: 30_000 });
    const pj = () => JSON.parse(readFileSync(join(state, 'periodic.json'), 'utf8')).items.chk;
    const wakes = () => (existsSync(join(state, 'periodic-runs', 'wake')) ? readdirSync(join(state, 'periodic-runs', 'wake')) : []);
    out(`何も無し\n${RUN_RESULT_MARK} {"seenUntil":"","unconfirmed":"","urgent":0,"needsCos":false,"summary":"新しいものなし"}`);
    const t0 = Date.now();
    let x = run();
    assert(x.status === 0 && x.stdout.includes('成功'), `periodic run: 成功 ${JSON.stringify([x.status, x.stdout, x.stderr])}`);
    let it = pj();
    assert(it.lastDone && Date.parse(it.lastDone) >= t0 - 1000 && it.lastRun.status === 'ok' && it.lastRun.tokens === 1130 && it.failStreak === 0 && wakes().length === 0, `periodic run: done を打ち・CoS は起こさない ${JSON.stringify(it)}`);
    assert(existsSync(it.lastRun.file) && readFileSync(it.lastRun.file, 'utf8').includes('新しいものなし') && readFileSync(join(state, 'periodic-runs', 'chk', 'runs.jsonl'), 'utf8').includes('"status":"ok"'), 'periodic run: 結果のファイルと runs.jsonl を残す');
    const prompt = readFileSync(join(tmp, 'prompt.txt'), 'utf8');
    const argsTxt = readFileSync(join(tmp, 'args.txt'), 'utf8');
    const envTxt = readFileSync(join(tmp, 'env.txt'), 'utf8');
    assert(!prompt.includes('{{') && /on:\d{4}-\d\d-\d\d/.test(prompt) && prompt.includes('反映はしない') && argsTxt.includes('--permission-mode dontAsk') && argsTxt.includes('--model sonnet') && !/^HERDR_/m.test(envTxt) && envTxt.includes('COS_PERIODIC_RUN=1'), `periodic run: 指示・引数・環境 ${argsTxt}`);
    assert(!existsSync(join(state, 'periodic-runs', 'chk', 'running.json')), 'periodic run: 終わったら running.json を消す');
    // URGENT: done しつつ CoS を起こす分を置く
    out(`急ぎあり\n${RUN_RESULT_MARK} {"unconfirmed":"","urgent":1,"needsCos":false,"summary":"障害の連絡 1 件"}`);
    x = run();
    const w = wakes();
    assert(x.status === 0 && w.length === 1 && JSON.parse(readFileSync(join(state, 'periodic-runs', 'wake', w[0]), 'utf8')).urgent === 1 && x.stdout.includes('CoS を起こす'), `periodic run: URGENT で起こす分を置く ${JSON.stringify([w, x.stdout])}`);
    rmSync(join(state, 'periodic-runs', 'wake'), { recursive: true });
    // 失敗: 1回目は起こさず done も進めない・2回目で起こす
    const before = pj().lastDone;
    writeFileSync(join(tmp, 'code'), '1');
    out('', { is_error: true, result: 'API Error' });
    x = run();
    it = pj();
    assert(x.status === 0 && it.lastDone === before && it.lastRun.status === 'fail' && it.failStreak === 1 && wakes().length === 0, `periodic run: 失敗の1回目 ${JSON.stringify(it)}`);
    x = run();
    assert(pj().failStreak === 2 && wakes().length === 1, 'periodic run: 失敗が 2 回続いたら起こす');
    // 走っているものがあれば2本目は止まる
    writeFileSync(join(state, 'periodic-runs', 'chk', 'running.json'), JSON.stringify({ pid: process.pid, startedAt: now() }));
    x = run();
    assert(x.status !== 0 && x.stderr.includes('走っています'), `periodic run: 2本目は止まる ${x.stderr}`);
    const st = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'periodic', 'status'], { cwd: repo, env: runEnv, encoding: 'utf8' });
    assert(st.status === 0 && st.stdout.includes('裏の実行: 最後') && st.stdout.includes('失敗') && st.stdout.includes('いま実行中'), `periodic run: status に最後の裏の実行 ${st.stdout}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// cos retro collect の受け箱の分: 期間の内外・他の CoS の指示が混ざらないこと（試験用の受け箱＝COS_INBOX_DIR で通しで試す）。
function selfTestReadLines(assert) {
  const d = mkdtempSync(join(tmpdir(), 'cos-lines-'));
  try {
    const f = join(d, 'log.jsonl');
    // 小さな塊（7 バイト）で、行が塊をまたぐ・多バイト文字が塊の境目にかかる・最後に改行が無い、を通す
    writeFileSync(f, 'あいう\n{"human":1}\n\nえお');
    const got = [...readLinesSync(f, 7)];
    assert(JSON.stringify(got) === JSON.stringify(['あいう', '{"human":1}', '', 'えお']), `readLinesSync: 塊をまたぐ行と多バイト文字 ${JSON.stringify(got)}`);
    writeFileSync(f, 'a\n');
    assert(JSON.stringify([...readLinesSync(f, 1)]) === JSON.stringify(['a']), 'readLinesSync: 最後の改行のあとに空の行を出さない');
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
}

// cos ask / review / todo --worker の「直接書いています」: 数える発言・数えない文・文面・会話ログの読み取り（文はすべて作り物）。
function selfTestDirectSpeech(assert) {
  const T = Date.parse('2026-11-08T12:00:00.000Z');
  const iso = (sec) => new Date(T + sec * 1000).toISOString();
  const say = (sec, content, more = {}) => ({ type: 'user', origin: { kind: 'human' }, timestamp: iso(sec), message: { content }, ...more });
  const queued = (sec, prompt) => ({ type: 'attachment', timestamp: iso(sec), attachment: { type: 'queued_command', origin: { kind: 'human' }, timestamp: iso(sec), prompt } });
  const got = (entries, o = {}) => directUtterances(entries, { sinceMs: T, ...o }).map((u) => u.text).join('|');
  assert(got([say(-10, '前の発言'), say(10, '青に\nする'), queued(20, '途中の発言')]) === '青に する|途中の発言', 'direct-speech: 報告書の更新より後の発言だけ');
  assert(got([
    say(1, [{ type: 'tool_result', content: '出力' }]),
    say(2, 'フックの文', { isMeta: true, origin: undefined }),
    say(3, '<task-notification>x</task-notification>'),
    say(4, '<command-name>/x</command-name>'),
    say(5, '要約の続き', { isCompactSummary: true }),
    say(6, 'サブエージェントの文', { isSidechain: true }),
    say(7, '別のセッションの文', { origin: { kind: 'peer' } }),
    null,
  ]) === '', 'direct-speech: ツールの結果・フック・差し込み・要約・サブエージェントは数えない');
  const own = ['依頼書 /x/brief.md を読む', '/x/msg-01.md を読む'];
  assert(got([say(1, own[0]), queued(2, own[1]), say(3, '本物')], { own }) === '本物', 'direct-speech: 最初の指示と msg-NN の一文は外す');
  const sends = [{ at: iso(10), text: '緑で\n進めて' }];
  assert(got([say(9.9, '<pasted_content id="a1">\n緑で\n進めて\n</pasted_content id="a1">')], { sends }) === '', 'direct-speech: 貼り付けの印が付いた cos send も外す');
  assert(got([say(9.9, '緑で 進めて'), say(10.5, 'やっぱり赤')], { sends }) === 'やっぱり赤', 'direct-speech: cos send の直後の本物は残す');
  assert(got([queued(900, '緑で 進めて')], { sends }) === '', 'direct-speech: 順番待ちで遅れて読まれた cos send も外す');
  assert(got([say(9.9, '緑で 進めて'), say(600, '緑で 進めて')], { sends }) === '緑で 進めて', 'direct-speech: 送信1件で外すのは1つだけ');
  const old = [{ at: iso(10) }];
  assert(got([say(9.95, '古い記録の送信'), say(11, '本物')], { sends: old }) === '本物', 'direct-speech: 本文の無い古い記録は、いちばん近い1つだけ外す');
  assert(got([say(15, '本物')], { sends: old }) === '本物', 'direct-speech: 古い記録でも、離れた発言は外さない');
  const hm = `${String(new Date(T).getHours()).padStart(2, '0')}:${String(new Date(T).getMinutes()).padStart(2, '0')}`;
  assert(directSpeechLine('w1', []) === null, 'direct-speech: 発言が無ければ出さない');
  assert(directSpeechLine('w1', [{ t: T, text: '𠮷'.repeat(60) }]) === `w1 にユーザーが直接書いています: 『${'𠮷'.repeat(60)}』（${hm}）。もう答えていないか確かめて`, 'direct-speech: 60 字ちょうどは切らない');
  assert(directSpeechLine('w1', [{ t: T - 1, text: '前' }, { t: T, text: 'あ'.repeat(61) }]) === `w1 にユーザーが直接書いています: 『${'あ'.repeat(60)}…』（${hm}・ほかに 1 件）。もう答えていないか確かめて`, 'direct-speech: 60 字で切り、最後の1件と件数を出す');
  const tmp = mkdtempSync(join(tmpdir(), 'cos-direct-'));
  const prev = process.env.CLAUDE_CONFIG_DIR;
  try {
    process.env.CLAUDE_CONFIG_DIR = tmp;
    const w = { id: 'w1', kind: 'claude', cwd: '/x/w1', sub: 'a', brief: '/x/brief.md', report: join(tmp, 'report.md') };
    const ctx = { eventsFile: join(tmp, 'events.jsonl') };
    assert(directSpeechNotice(ctx, w) === null, 'direct-speech: 報告書が無ければ何も出さない');
    writeFileSync(w.report, '状態: 質問\n');
    utimesSync(w.report, new Date(T), new Date(T));
    assert(directSpeechNotice(ctx, w) === null, 'direct-speech: 会話ログが無ければ何も出さない');
    const pdir = join(tmp, 'projects', '-x-w1-a');
    mkdirSync(pdir, { recursive: true });
    writeFileSync(join(pdir, 's1.jsonl'), '{"origin":{"kind":"human"}\n壊れた "human" の行\n');
    assert(directSpeechNotice(ctx, w) === null, 'direct-speech: 壊れた行だけなら何も出さない');
    appendFileSync(join(pdir, 's1.jsonl'), `${JSON.stringify(say(5, '青にする'))}\n{"human"`);
    assert(directSpeechNotice(ctx, w)?.includes('『青にする』'), 'direct-speech: 壊れた行を飛ばして読む（サブディレクトリで起動した分）');
  } finally {
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prev;
    rmSync(tmp, { recursive: true, force: true });
  }
}

function selfTestRetroInbox(assert) {
  const tmp = mkdtempSync(join(tmpdir(), 'cos-retro-inbox-selftest-'));
  try {
    const inbox = join(tmp, 'inbox');
    mkdirSync(inbox, { recursive: true });
    const env = { ...process.env, COS_DIR: join(tmp, 'state'), COS_INBOX_DIR: inbox, COS_INBOX_NOTIFY: '0', COS_METRICS: '0' };
    delete env.COS_WORKER_ID;
    delete env.COS_ROOT;
    const me = realpathSync(locate(SKILL_DIR, env.COS_DIR).root);
    const other = realpathSync(tmp);
    const T = (h, m = 0) => new Date(2026, 11, 7, h, m).toISOString();
    let n = 0;
    const put = (x) => {
      const id = `20261207-0000-t-${String(++n).padStart(3, '0')}`;
      writeFileSync(join(inbox, `${id}.json`), JSON.stringify({ v: 1, id, worker: null, options: null, links: [], status: 'open', answer: null, supersedes: null, ...x }));
      return id;
    };
    put({ kind: 'message', chief: { name: 'me', dir: me }, title: '見回りして', body: '見回りして\nSlack を', createdAt: T(10) });
    put({ kind: 'message', chief: { name: 'me', dir: me }, title: '（画像 2 枚）', body: 'あれ？なんで止まってるの？', createdAt: T(11), status: 'read', images: [{ path: '/x/1.png' }, { path: '/x/2.png' }], todoLine: { file: '/x/TODO.md', id: 'cc1d6ee3', title: '請求書を出す' } });
    put({ kind: 'message', chief: { name: 'me', dir: me }, title: '期間の前', body: '期間の前の指示', createdAt: T(8) });
    put({ kind: 'message', chief: { name: 'me', dir: me }, title: '期間の後', body: '期間の後の指示', createdAt: T(21) });
    put({ kind: 'message', chief: { name: 'other', dir: other }, title: '他の CoS', body: '他の CoS 宛ての指示', createdAt: T(12) });
    put({ kind: 'ask', chief: { name: 'me', dir: me }, title: 'どちらで進める？', options: [{ key: 'a', label: '案 A' }], createdAt: T(9), status: 'answered', answer: { choice: 'a', text: 'A で。ただし B じゃなくて', at: T(13), via: 'ui' } });
    put({ kind: 'review', chief: { name: 'me', dir: me }, title: '一言なしの承認', createdAt: T(9), status: 'answered', answer: { choice: 'approve', text: null, at: T(14), via: 'ui' } });
    put({ kind: 'todo', chief: { name: 'other', dir: other }, title: '他の CoS のやること', createdAt: T(9), status: 'answered', answer: { choice: 'cannot', text: '他の CoS への答え', at: T(14), via: 'ui' } });
    put({ kind: 'review', chief: { name: 'me', dir: me }, title: '期間の外の答え', createdAt: T(9), status: 'answered', answer: { choice: 'reject', text: '期間の外の答え', at: T(22), via: 'ui' } });
    const r = inboxRetroItems(listItems(inbox).items, me, Date.parse(T(9)), Date.parse(T(20)));
    assert(r.messages.map((x) => x.text).join('|') === '見回りして\nSlack を|あれ？なんで止まってるの？', `retro inbox: この CoS・期間の中の指示だけ ${JSON.stringify(r.messages.map((x) => x.text))}`);
    assert(r.messages[1].images === 2 && r.messages[1].todoLine.title === '請求書を出す', 'retro inbox: 画像の数と TODO の行');
    assert(r.answers.length === 1 && r.answers[0].label === '案 A' && r.answers[0].text === 'A で。ただし B じゃなくて', `retro inbox: 一言のある、この CoS・期間の中の答えだけ ${JSON.stringify(r.answers)}`);
    const out = join(tmp, 'retro.md');
    const res = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'retro', 'collect', '--since', T(9), '--until', T(20), '--out', out], { cwd: SKILL_DIR, env, encoding: 'utf8', timeout: 30_000 });
    assert(res.status === 0, `retro inbox: collect が通る ${res.stderr}`);
    const md = readFileSync(out, 'utf8');
    assert(md.includes('[受け箱] 見回りして') && md.includes('★ 12/7 11:00 [受け箱・画像 2 枚・TODO の行「請求書を出す」] あれ？なんで止まってるの？'), `retro inbox: 発言に [受け箱] の印・画像・TODO の行・★ ${md}`);
    assert(!md.includes('期間の前の指示') && !md.includes('期間の後の指示') && !md.includes('他の CoS 宛ての指示') && !md.includes('他の CoS への答え') && !md.includes('期間の外の答え'), 'retro inbox: 期間の外・他の CoS の分は入れない');
    assert(md.includes('### ユーザーの答え（受け箱・1 件・★ 1 件）') && md.includes('[受け箱 要返事「どちらで進める？」→ 案 A] A で。ただし B じゃなくて'), 'retro inbox: ユーザーの答えの節（選んだラベル・★）');
    assert(/### ユーザーの発言（2 件＝CoS の会話 0・受け箱の指示 2・★ は訂正や問い直しらしいもの 1 件＝会話 0・受け箱 1）/.test(md), 'retro inbox: 発言の見出しに受け箱の内訳');
    assert(res.stdout.includes('受け箱の指示 2 件（★ 1）') && res.stdout.includes('ユーザーの答え（受け箱・一言つき）1 件（★ 1 件）'), `retro inbox: 件数の行に受け箱の内訳 ${res.stdout}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function selfTestPendingHook(assert) {
  const tmp = mkdtempSync(join(tmpdir(), 'cos-pending-hook-selftest-'));
  try {
    const inbox = join(tmp, 'inbox');
    const env = { ...process.env, COS_DIR: join(tmp, 'state'), COS_INBOX_DIR: inbox, COS_INBOX_NOTIFY: '0' };
    delete env.COS_WORKER_ID;
    delete env.COS_ROOT;
    delete env.COS_CHIEF;
    const me = realpathSync(locate(SKILL_DIR, env.COS_DIR).root);
    const other = realpathSync(tmp);
    const hook = (input = { cwd: SKILL_DIR }, e = env) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'inbox', 'pending-hook'], { cwd: SKILL_DIR, env: e, input: JSON.stringify(input), encoding: 'utf8', timeout: 20_000 });
    const h0 = hook();
    assert(h0.status === 0 && h0.stdout === '', `pending-hook: 受け箱が空なら何も出さない ${JSON.stringify([h0.status, h0.stdout, h0.stderr])}`);
    const a = createItem(inbox, { kind: 'ask', chief: { name: 'selftest', dir: me }, title: '答えた問い', options: [{ key: 'y', label: 'はい' }] });
    const b = createItem(inbox, { kind: 'ask', chief: { name: 'other', dir: other }, title: '他の CoS の問い', options: [{ key: 'y', label: 'はい' }] });
    createItem(inbox, { kind: 'ask', chief: { name: 'selftest', dir: me }, title: 'まだ答えていない問い', options: [{ key: 'y', label: 'はい' }] });
    answerItem(inbox, b.id, { choice: 'y' });
    const h1 = hook();
    assert(h1.status === 0 && h1.stdout === '', `pending-hook: 他の CoS の答えと答えていない問いでは出さない ${JSON.stringify(h1.stdout)}`);
    answerItem(inbox, a.id, { choice: 'y' });
    const h2 = hook();
    let out = null;
    try { out = JSON.parse(h2.stdout).hookSpecificOutput; } catch { /* 下で落とす */ }
    assert(h2.status === 0 && out?.hookEventName === 'UserPromptSubmit' && out.additionalContext.includes('未読の項目が 1 件') && out.additionalContext.includes(a.id) && !out.additionalContext.includes(b.id),
      `pending-hook: この CoS の答えあり未配達は出す ${JSON.stringify(h2.stdout)}`);
    assert(hook({ cwd: '/' }, { ...env, COS_ROOT: SKILL_DIR }).stdout === h2.stdout, 'pending-hook: COS_ROOT があればフックの cwd より優先');
    markDelivered(inbox, [a.id]);
    const h3 = hook();
    assert(h3.status === 0 && h3.stdout === '', `pending-hook: 見張りが渡した答えでは出さない ${JSON.stringify(h3.stdout)}`);
    const { COS_DIR: _d, ...noDir } = env;
    const h4 = hook({ cwd: '/' }, noDir);
    assert(h4.status === 0 && h4.stdout === '', `pending-hook: git の外でも終了コード 0・何も出さない ${JSON.stringify([h4.status, h4.stdout])}`);
    // 純関数: 件名は maxTitles まで
    const items = [1, 2, 3].map((i) => ({ id: `q${i}`, title: `題${i}`, status: 'answered', chief: { dir: me }, answer: { at: `T${i}` } }));
    const t = pendingHookText(items, me, 2);
    assert(t.includes('3 件') && t.includes('q1「題1」') && t.includes('q2') && !t.includes('q3') && t.includes('ほか 1 件'), `pending-hook: 件名は上限まで ${t}`);
    assert(pendingHookText(items, other) === null, 'pending-hook: 他の CoS なら null');
    // CoS のペインで打った文を受け箱の指示として置く（COS_CHIEF=1 か chief.json に記録されたセッションだけ）
    const ctxOf = (r) => { try { return JSON.parse(r.stdout).hookSpecificOutput.additionalContext; } catch { return ''; } };
    const cliItems = () => listItems(inbox).items.filter((x) => x.source === 'cli');
    const P = (o) => ({ cwd: SKILL_DIR, session_id: 'sess-1', prompt_id: 'pr-1', hook_event_name: 'UserPromptSubmit', prompt: 'ログイン画面の文言を直して\n細かいことは任せる', ...o });
    const c1 = hook(P(), { ...env, COS_CHIEF: '1' });
    const made = cliItems();
    const m = made[0];
    assert(c1.status === 0 && made.length === 1 && m.kind === 'message' && m.status === 'read' && m.readAt && m.deliveredAt && m.source === 'cli' && m.cli?.promptId === 'pr-1' && m.chief.dir === me && m.title === 'ログイン画面の文言を直して' && m.body.includes('細かいことは任せる'),
      `cli-prompt: CoS の文は既読・渡し済み・source cli の指示になる ${JSON.stringify(made)}`);
    assert(ctxOf(c1).includes(m.id) && ctxOf(c1).includes(`--reply-to ${m.id}`), `cli-prompt: additionalContext に id を出す ${c1.stdout}`);
    assert(messagesFor(listItems(inbox).items, me).length === 0 && unackedFor(listItems(inbox).items, me).length === 0, 'cli-prompt: 見張りの message で起こさない・未読に数えない');
    const c2 = hook(P(), { ...env, COS_CHIEF: '1' });
    assert(c2.status === 0 && c2.stdout === '' && cliItems().length === 1, `cli-prompt: 同じ prompt_id は一度だけ置く・二度目は何も出さない ${c2.stdout}`);
    const quiet = [
      ['作業セッション', P({ prompt_id: 'pr-w' }), { ...env, COS_CHIEF: '1', COS_WORKER_ID: 'w1' }],
      ['ふつうの claude', P({ prompt_id: 'pr-n', session_id: 'sess-x' }), env],
      ['スラッシュコマンド', P({ prompt_id: 'pr-s', prompt: '/clear' }), { ...env, COS_CHIEF: '1' }],
      ['cos-watch の差し込み', P({ prompt_id: 'pr-m', prompt: '[cos-watch] 見張りの出来事です（cos-watch の mod が起こしました）。\n{}' }), { ...env, COS_CHIEF: '1' }],
      ['裏のコマンドの知らせ', P({ prompt_id: 'pr-t', prompt: '<task-notification>\n<task-id>x</task-id>' }), { ...env, COS_CHIEF: '1' }],
      ['空の文', P({ prompt_id: 'pr-e', prompt: '  \n ' }), { ...env, COS_CHIEF: '1' }],
    ];
    for (const [what, input, e] of quiet) {
      const r = hook(input, e);
      assert(r.status === 0 && r.stdout === '' && cliItems().length === 1, `cli-prompt: ${what}では何もしない ${JSON.stringify([r.status, r.stdout])}`);
    }
    // chief.json に記録されたセッション（cos chief を使わずに CoS になった）も CoS とみなす（cos is-chief と同じ）
    mkdirSync(env.COS_DIR, { recursive: true });
    writeFileSync(join(env.COS_DIR, 'chief.json'), JSON.stringify({ sessions: { 'sess-k': { at: 'T' } } }));
    const c3 = hook(P({ prompt_id: 'pr-k', session_id: 'sess-k', prompt: 'はい' }), env);
    assert(c3.status === 0 && cliItems().length === 2 && ctxOf(c3).includes(cliItems().find((x) => x.cli.promptId === 'pr-k')?.id), `cli-prompt: chief.json のセッションも置く（相づちも置く） ${c3.stdout}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// 聞く前に探した所の関所（cos ask --looked）・項目に残す・振り返りに出す。
function selfTestLooked(assert) {
  assert(lookedGate(false).text === null && lookedGate(undefined, ' ').text === null && lookedGate(false, 'memory').text === 'memory', 'looked: 設定が無ければ書かなくても通る・書けば残る');
  assert(lookedGate(true).error?.includes('--looked') && lookedGate(true, ' ').error && lookedGate(true, 'none').error && lookedGate(true, 'none：').error, 'looked: 無い・空・none の理由なしは止める');
  assert(lookedGate(true, 'none： 毎朝の一問一答').text === 'none:毎朝の一問一答' && lookedGate(true, 'git log に無い').text === 'git log に無い', 'looked: 探した所か none:<理由> で通る');
  const tmp = mkdtempSync(join(tmpdir(), 'cos-looked-selftest-'));
  try {
    git(['init', '-q'], tmp);
    mkdirSync(join(tmp, '.claude'));
    const inbox = join(tmp, 'inbox');
    const env = { ...process.env, COS_DIR: join(tmp, 'state'), COS_INBOX_DIR: inbox, COS_CHIEFS_DIR: join(tmp, 'chiefs'), COS_INBOX_NOTIFY: '0', COS_METRICS: '0' };
    delete env.COS_WORKER_ID;
    delete env.COS_ROOT;
    delete env.CLAUDE_CODE_SESSION_ID;
    const cos = (...a) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...a], { cwd: tmp, env, encoding: 'utf8', timeout: 20_000 });
    const cfg = (o) => writeFileSync(join(tmp, '.claude', 'cos.json'), JSON.stringify(o));
    const ask = (title, ...a) => cos('ask', '--title', title, '--body', '本文', ...a);
    cfg({});
    const a0 = ask('設定なし');
    assert(a0.status === 0 && !('looked' in getItem(inbox, a0.stdout.trim())), `looked: 設定が無い CoS は今までどおり ${a0.stderr}`);
    cfg({ askRequiresLooked: true });
    const n = listItems(inbox).items.length;
    const a1 = ask('関所');
    assert(a1.status === 1 && a1.stderr.includes('askRequiresLooked') && listItems(inbox).items.length === n, `looked: 無ければ出さずに終了コード 1 ${JSON.stringify([a1.status, a1.stderr])}`);
    const a2 = ask('探した', '--looked', 'memory と git log\nどちらにも無い <!-- x -->');
    const a3 = ask('毎朝', '--looked', 'none:毎朝の一問一答');
    const id = a2.stdout.trim();
    assert(a2.status === 0 && getItem(inbox, id).looked.startsWith('memory と git log') && getItem(inbox, a3.stdout.trim()).looked === 'none:毎朝の一問一答', `looked: 項目に残す ${a2.stderr}${a3.stderr}`);
    assert(cos('review', '--title', 't', '--body', 'b', '--looked', 'x').status === 2 && cos('review', '--title', 't', '--body', 'b').status === 0, 'looked: ask のほかには付けられない・ask のほかは関所を通らない');
    answerItem(inbox, id, { choice: null, text: 'もう話した' });
    const out = join(tmp, 'retro.md');
    const r = cos('retro', 'collect', '--since', new Date(Date.now() - DAY_MS).toISOString(), '--out', out);
    assert(r.status === 0 && readFileSync(out, 'utf8').includes('もう話した\n  - 聞く前に探した所: memory と git log どちらにも無い ＜!-- x --＞\n'), `looked: 振り返りの「ユーザーの答え」に並べる ${r.stderr}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// 前に採用した案の効き（cos retro collect が並べ、cos retro done が見る）と、改善案の書き方の読み取り。
function selfTestRetroEffects(assert) {
  const rec = (plan, eff = null) => `# x\n\n${eff === null ? '' : `## 前に採用した案の効き\n\n<!-- [未確認] を書き換える -->\n${eff}\n\n`}## 振り返り\n\n良かった\n\n## 改善案\n\n<!-- 書き方:\n- [採用] 雛形の行\n### 案1 [採用] 雛形の見出し\n-->\n${plan}\n`;
  const P = (plan) => pastProposals(rec(plan)).join('|');
  assert(P('### 案1 [採用] a: b\n- 材料: x\n### 案 ２ [却下] c — 理由\n#### 案3: [保留] d\n### [採用] e\n* [採用] f') === '- [採用] a: b|- [却下] c — 理由|- [保留] d|- [採用] e|- [採用] f', `改善案: 見出しの書き方も読む ${P('### 案1 [採用] a')}`);
  assert(P('### 案1 [採用]\n\n- 対象: スキル\n- 何を: x\n### 案2 [採用]') === '- [採用] 対象: スキル|- [採用] （中身の行なし）', '改善案: 見出しが採否だけなら次の行を中身にする');
  assert(P('- [採用] a\n  - 差分:\n    ```diff\n    - [却下] 差分の中\n    ```\n- [保留] b\n採用した [採用] は文の中') === '- [採用] a|- [保留] b', '改善案: 雛形のコメント・差分の囲み・文の中は数えない');
  const C = (plan, eff, o) => checkRecord(rec(plan, eff), o);
  assert(C('### 案1 [採用] a\n### 案2 [保留] b').tally.採用 === 1 && C('### 案1 [採用] a\n### 案2 [保留] b').tally.保留 === 1, 'retro done: 見出しの案を数える');
  assert(C('### 案1（採用） a').reason?.includes('採否を1つも') && C('- 採用: a').reason?.includes('採否を1つも') && C('- なし（材料が足りない）').ok && C('なし').ok, 'retro done: 採否が1つも読めなければ断る・「なし」は通す');
  assert(!C('### 案1 [未定] a').ok, 'retro done: 見出しの [未定] も断る');
  assert(C('- なし').ok && C('- なし', '- なし（前回に採用した案は無い）').ok, 'retro done: 効きの節が無い記録・案が無い節は通す');
  assert(C('- なし', '- [未確認] a\n  - 根拠: ').reason?.includes('[未確認]') && C('- なし', '- [効いた] a — b\n  - 根拠: ').reason?.includes('根拠の無い') && C('- なし', '- [効いた] a').reason?.includes('根拠の無い') && C('- なし', '- [たぶん] a\n  - 根拠: x').reason?.includes('[たぶん]'), 'retro done: 未確認・根拠なし・決まりに無い言葉は断る');
  const okEff = C('- なし', '- [効いた] a\n  - 根拠: 0 件になった\n- [分からない] b\n  - 根拠:\n    まだ使っていない');
  assert(okEff.ok && okEff.effects.効いた === 1 && okEff.effects.分からない === 1 && okEff.effects.効かない === 0, `retro done: 効きと根拠があれば通し、数える ${JSON.stringify(okEff)}`);
  assert(C('- なし', '- [効いた] a\n  - 根拠: x', { effects: 2 }).reason?.includes('1 件しか') && C('- なし', null, { effects: 1 }).reason?.includes('0 件しか'), 'retro done: 下書きに並べた案を消したら断る');

  const tmp = mkdtempSync(join(tmpdir(), 'cos-retro-effects-selftest-'));
  try {
    const state = join(tmp, 'state');
    const retro = join(state, 'retro.json');
    mkdirSync(state, { recursive: true });
    const env = { ...process.env, COS_DIR: state, COS_INBOX_DIR: join(tmp, 'inbox'), COS_METRICS: '0' };
    delete env.COS_ROOT;
    const run = (...a) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'retro', ...a], { cwd: SKILL_DIR, env, encoding: 'utf8', timeout: 20_000 });
    const days = (n) => new Date(Date.now() + n * DAY_MS).toISOString();
    const out = join(tmp, 'new.md');
    const start = (history) => {
      writeFileSync(retro, JSON.stringify({ version: 1, since: days(-7), notifiedAt: null, draft: null, history }));
      const r = run('collect', '--out', out, '--force');
      assert(r.status === 0, `effects: collect ${r.stderr}`);
      return readFileSync(out, 'utf8');
    };
    const write = (md) => writeFileSync(out, md.replace('## 振り返り\n', '## 振り返り\n\n良かった\n').replace(/\s*$/, '\n\n- なし\n'));
    // 記録が無い・前回の記録のファイルが無い・前の回だけ採用があるとき: 止まらずに締められる
    const old = join(tmp, 'old.md');
    const older = join(tmp, 'older.md');
    writeFileSync(older, rec('- [採用] 前の前の案'));
    writeFileSync(old, rec('- なし'));
    const H = (file, d) => ({ from: days(d - 7), to: days(d), file, tally: { 採用: 0, 却下: 0, 保留: 0 } });
    for (const h of [[], [H(join(tmp, 'nai.md'), -7)], [H(older, -14), H(old, -7)]]) {
      const md = start(h);
      assert(!md.includes('- [未確認]') && md.includes('- なし（前回に採用した案は無い）'), 'effects: 前回の採用が無ければ並べない');
      write(md);
      const d = run('done');
      assert(d.status === 0, `effects: 古い記録・記録なしでも締められる ${d.stderr}`);
    }
    // 前回が見出しの書き方（いまの節が無い記録）でも、採用した案だけを並べる
    writeFileSync(old, rec('### 案1 [採用] CHIEF.md: 既定を書く\n### 案2 [却下] やめた案'));
    const md = start([H(old, -7)]);
    assert(md.includes(`- [未確認] ${localDay(Date.now() - 7 * DAY_MS)} CHIEF.md: 既定を書く`) && !/\[未確認\].*やめた案/.test(md) && /\d [[]却下[\]] やめた案/.test(md), 'effects: 見出しで書いた採用の案を [未確認] で並べる・これまでの改善案にも出る');
    write(md);
    const d1 = run('done');
    assert(d1.status === 1 && d1.stderr.includes('[未確認]') && JSON.parse(readFileSync(retro, 'utf8')).draft === out, `effects: 未確認なら締めない ${JSON.stringify([d1.status, d1.stderr])}`);
    const filled = readFileSync(out, 'utf8').replace('- [未確認]', '- [効いた]');
    writeFileSync(out, filled);
    assert(run('done').status === 1, 'effects: 根拠が無ければ締めない');
    writeFileSync(out, filled.replace(/^- \[効いた\].*\n {2}- 根拠: \n/m, ''));
    assert(run('done').stderr.includes('0 件しか'), 'effects: 案を消したら締めない');
    writeFileSync(out, filled.replace('  - 根拠: ', '  - 根拠: 書き出しの直しが 0 件'));
    const d2 = run('done');
    const after = JSON.parse(readFileSync(retro, 'utf8'));
    assert(d2.status === 0 && d2.stdout.includes('効いた 1') && after.history.at(-1).effects.効いた === 1 && !('draftEffects' in after), `effects: 効きと根拠を書けば締められる ${JSON.stringify([d2.status, d2.stderr])}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// 確かめる日の出来事（check-due）・結果の記録（cos outcome）・振り返りの表。
function selfTestOutcome(assert) {
  const T = new Date(2026, 11, 29, 0, 0).getTime();
  const w = { id: 'c1', title: '一覧', state: 'closed', success: '下まで読める', checkOn: '2026-12-29' };
  const D = (o = {}, t = T) => dueChecks([{ ...w, ...o }], t);
  assert(D().length === 1 && D()[0].event === 'check-due' && D()[0].closed === true && D({}, T - 1).length === 0, 'check-due: 確かめる日の 0 時から出す（片付けた依頼も）・前の日は出さない');
  assert(D({ outcome: { result: 'unknown', why: 'x' } }).length === 0 && D({ checkOn: undefined }).length === 0, 'check-due: 結果があるもの・確かめる日の無いものは出さない');
  const noon = new Date(2026, 11, 29, 12, 0).toISOString();
  assert(D({ checkNotifiedAt: noon }, new Date(2026, 11, 29, 23, 59).getTime()).length === 0 && D({ checkNotifiedAt: noon }, new Date(2026, 11, 30, 0, 0).getTime()).length === 1, 'check-due: 同じ日は1回・翌日にもう一度');
  assert(alertFor(D()[0]) === null && watchStep({ events: D(), timedOut: false }) === 'events' && checkDueLine(D()[0]).includes('cos outcome c1 worked|failed|unknown'), 'check-due: 音は鳴らさず CoS を起こす');
  assert(goalCells({}).goal === '-' && goalCells({}).result === '-' && goalCells({ success: 'none:調査' }).goal === '確かめない（調査）' && goalCells(w).result === '未確認（確かめる日 2026-12-29）', 'goalCells: 書いていない・確かめない・未確認');
  const S0 = Date.parse(noon);
  const L = (o) => lateOutcomes([{ ...w, closedAt: new Date(S0 - DAY_MS).toISOString(), ...o }], S0, S0 + 7 * DAY_MS).length;
  const at = (d) => ({ outcome: { result: 'worked', why: 'x', at: new Date(S0 + d * DAY_MS).toISOString() } });
  assert(L({}) === 1 && L(at(1)) === 1 && L(at(-0.5)) === 0 && L(at(8)) === 0, 'lateOutcomes: 期間の前に片付けた依頼の、期間中の結果か未確認');
  assert(L({ checkOn: '2027-03-01' }) === 0 && L({ checkOn: undefined }) === 0 && L({ closedAt: new Date(S0 + 1).toISOString() }) === 0 && L({ closedAt: undefined }) === 0, 'lateOutcomes: 確かめる日が先・期間に重なる依頼（上の表に出る）は入れない');

  const tmp = mkdtempSync(join(tmpdir(), 'cos-outcome-selftest-'));
  try {
    const state = join(tmp, 'state');
    const ledger = join(state, 'ledger.json');
    mkdirSync(state, { recursive: true });
    const env = { ...process.env, COS_DIR: state, COS_INBOX_DIR: join(tmp, 'inbox'), COS_CHIEFS_DIR: join(tmp, 'chiefs'), COS_INBOX_NOTIFY: '0', COS_METRICS: '0', HERDR_ENV: '1', HERDR_WORKSPACE_ID: 'selftest' };
    delete env.COS_WORKER_ID;
    delete env.COS_ROOT;
    delete env.CLAUDE_CODE_SESSION_ID;
    const days = (n) => new Date(Date.now() + n * DAY_MS).toISOString();
    const base = { state: 'closed', where: 'worktree', merged: true, forced: false, briefChars: 1, briefLines: 1 };
    const put = () => writeFileSync(ledger, JSON.stringify({ version: 1, workers: {
      old: { ...base, id: 'old', title: '前の週の依頼', success: '下まで|読める', checkOn: localDay(Date.now()), createdAt: days(-9), closedAt: days(-8) },
      new: { ...base, id: 'new', title: '今週の依頼', success: 'none:調べるだけ', createdAt: days(-2), closedAt: days(-1) },
      later: { ...base, id: 'later', title: '先の依頼', success: '速い', checkOn: localDay(Date.now() + 5 * DAY_MS), createdAt: days(-2), closedAt: days(-1) },
    } }));
    const args = [fileURLToPath(import.meta.url)];
    const run = (a, o = {}) => spawnSync(process.execPath, [...args, ...a], { cwd: SKILL_DIR, env, encoding: 'utf8', timeout: 20_000, killSignal: 'SIGTERM', ...o });
    const read = () => JSON.parse(readFileSync(ledger, 'utf8')).workers;
    put();
    const w1 = run(['watch', '--timeout', '30', '--interval', '1']);
    assert(w1.status === 0 && w1.stdout.includes('"event":"check-due","id":"old"') && !w1.stdout.includes('"id":"later"') && !w1.stdout.includes('音と通知') && read().old.checkNotifiedAt && !read().later.checkNotifiedAt, `check-due: 見張りが片付けた依頼で起こし、印を付ける ${JSON.stringify([w1.status, w1.stderr, w1.stdout.slice(0, 400)])}`);
    put();
    const w2 = run(['watch', '--stream', '--interval', '1'], { timeout: 8000 });
    const evs = w2.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.stream === 'events');
    assert(evs.length === 1 && evs[0].events.length === 1 && evs[0].events[0].event === 'check-due' && evs[0].text.includes('cos outcome old') && !evs[0].text.includes('音と通知') && read().old.checkNotifiedAt, `check-due: 出し続ける見張り（mod）でも同じ出来事を1日1回・音なし ${JSON.stringify([w2.status, w2.stderr, w2.stdout.slice(0, 400)])}`);

    assert(run(['outcome', 'old', 'maybe', 'x']).status === 2 && run(['outcome', 'old', 'worked']).status === 2 && run(['outcome', 'old', 'worked', ' ']).status === 2 && run(['outcome', 'nai', 'worked', 'x']).status === 1 && !read().old.outcome, 'outcome: 結果の種類・根拠・台帳に無い ID を断る');
    const o1 = run(['outcome', 'old', 'worked', '画面で確かめた']);
    assert(o1.status === 0 && read().old.outcome.result === 'worked' && read().old.outcome.why === '画面で確かめた' && read().old.state === 'closed', `outcome: 片付けた依頼に結果を書く ${o1.stderr}`);
    const out = join(tmp, 'retro.md');
    const c = run(['retro', 'collect', '--since', days(-7), '--out', out]);
    const md = c.status === 0 ? readFileSync(out, 'utf8') : '';
    assert(md.includes('### 依頼（2 件）') && /\| new \|.*\| 確かめない（調べるだけ） \| - \|/.test(md) && /\| later \|.*\| 速い \| 未確認（確かめる日 /.test(md), `outcome: 依頼の表に成功の条件と結果 ${c.stderr}`);
    assert(md.includes('### 前に片付けた依頼の結果（1 件）') && md.includes('| old | 前の週の依頼 | 下まで\\|読める | 効いた: 画面で確かめた |'), 'outcome: 期間の前に片付けた依頼の結果も出す');
    const table = md.split('\n').filter((l) => /^\| (ID \| 題 \| 課題|new|later) /.test(l)).map((l) => l.split(/(?<!\\)\|/).length);
    assert(table.length === 3 && new Set(table).size === 1, `outcome: 表の列の数がそろう ${table}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// 成功の条件の関所（cos spawn --success / --check-on）。本物の作業セッションは立てない（関所のあとの --label の検査で止める）。
function selfTestSuccessGate(assert) {
  const t = new Date(2026, 11, 28, 23, 30).getTime();
  const G = (req, s, d) => successGate(req, s, d, t);
  assert(JSON.stringify(G(false)) === '{"text":null,"checkOn":null}' && JSON.stringify(G(undefined, '  ')) === '{"text":null,"checkOn":null}', 'success: requireSuccess が無ければ、書かなくても通る');
  assert(G(true).error?.includes('--success') && G(true, ' ').error, 'success: requireSuccess なら、無い・空は止める');
  assert(G(true, '下まで読める').checkOn === '2027-01-04' && G(false, '下まで読める').text === '下まで読める', 'success: 確かめる日の既定は 7 日後（年またぎ）・設定が無くても書けば残る');
  assert(G(true, 'x', '2026-12-28').checkOn === '2026-12-28' && G(true, 'x', '2026-12-27').error?.includes('過ぎた'), 'success: 確かめる日は今日から先');
  assert(['12/29', '2027-02-30', '2027-13-01', ''].every((d) => G(true, 'x', d).error?.includes('YYYY-MM-DD')), 'success: 日付の形・無い日付は止める');
  const none = G(true, 'none：調べるだけ');
  assert(none.text === 'none:調べるだけ' && none.checkOn === null, 'success: none:<理由> は通り、確かめる日を持たない');
  assert(G(true, 'none').error && G(true, 'none: ').error && G(true, 'none:x', '2027-01-01').error && G(false, undefined, '2027-01-01').error, 'success: none の理由なし・none に日付・日付だけは止める');
  assert(G(true, 'nonexistent なページが 0 件').text === 'nonexistent なページが 0 件', 'success: none で始まるだけの文は条件とみなす');

  const tmp = mkdtempSync(join(tmpdir(), 'cos-success-selftest-'));
  try {
    git(['init', '-q'], tmp);
    mkdirSync(join(tmp, '.claude'));
    writeFileSync(join(tmp, 'brief.md'), '依頼');
    const env = { ...process.env, COS_DIR: join(tmp, 'state'), COS_INBOX_DIR: join(tmp, 'inbox'), HERDR_ENV: '1', HERDR_WORKSPACE_ID: 'selftest' };
    delete env.COS_ROOT;
    const run = (cfg, ...a) => {
      writeFileSync(join(tmp, '.claude', 'cos.json'), JSON.stringify({ openPrCheck: false, ...cfg }));
      return spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'spawn', 't1', '--brief', 'brief.md', ...a], { cwd: tmp, env, encoding: 'utf8', timeout: 20_000 });
    };
    const past = (r) => r.status === 2 && r.stderr.includes('--label <サイドバーに出す短い名前'); // 関所を抜けて、次の検査まで進んだ
    const no = run({ requireSuccess: true });
    assert(no.status === 1 && no.stderr.includes('requireSuccess') && !existsSync(join(tmp, 'state', 'ledger.json')), `success: spawn は立てずに終了コード 1 ${JSON.stringify([no.status, no.stderr.slice(0, 300)])}`);
    assert(past(run({ requireSuccess: true }, '--success', 'none:調べるだけ')) && past(run({ requireSuccess: true }, '--success', '下まで読める')), 'success: 書けば spawn の関所を抜ける');
    assert(past(run({})), 'success: 設定が無い CoS の spawn は今までどおり');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function selfTest() {
  const assert = (c, m) => {
    if (!c) throw new Error(`self-test 失敗: ${m}`);
  };
  selfTestStall(assert);
  selfTestAlert(assert);
  selfTestLand(assert);
  selfTestDirect(assert);
  selfTestWatchGuards(assert);
  selfTestFirstPrompt(assert);
  selfTestStopHookTurn(assert);
  selfTestPendingHook(assert);
  selfTestPeriodic(assert);
  selfTestReadLines(assert);
  selfTestDirectSpeech(assert);
  selfTestRetroInbox(assert);
  selfTestSuccessGate(assert);
  selfTestOutcome(assert);
  selfTestRetroEffects(assert);
  selfTestLooked(assert);
  selfTestMetrics(assert, { mkdtempSync, rmSync, mkdirSync, writeFileSync, tmpdir });
  selfTestOpenPr(assert);
  selfTestInbox(assert);
  await selfTestReveal(assert);
  selfTestTodoFile(assert);
  selfTestTodoApi(assert);
  selfTestBrief(assert);
  selfTestEvening(assert);
  selfTestEveningCos(assert);
  await selfTestApproval(assert, { mkdtempSync, tmpdir });
  await selfTestIssueLists(assert);
  await selfTestRemote(assert, { mkdtempSync, rmSync, writeFileSync, tmpdir });
  {
    // 受け箱の画面の GET /api/lists/file: その CoS の local-md のファイルだけを出す
    const d = mkdtempSync(join(tmpdir(), 'cos-lf-'));
    try {
      writeFileSync(join(d, 'a.md'), '- [ ] **いつでも: x**\n');
      const chiefs = () => [{ name: 'a', dir: d }];
      const listFile = (c, key) => (key === 'issue:mine' ? join(c.dir, 'a.md') : null);
      const q = (s) => ({ chiefs, listFile, query: new URLSearchParams(s) });
      const ok = handleApi(d, 'GET', '/api/lists/file', q(`to=${encodeURIComponent(d)}&list=issue:mine`));
      assert(ok.status === 200 && ok.text.includes('いつでも: x') && ok.type.startsWith('text/plain'), 'lists api: local-md の中身を出す');
      assert(handleApi(d, 'GET', '/api/lists/file', q(`to=${encodeURIComponent(d)}&list=issue:other`)).status === 404
        && handleApi(d, 'GET', '/api/lists/file', q('to=/nowhere&list=issue:mine')).status === 404
        && handleApi(d, 'GET', '/api/lists/file', { chiefs, query: new URLSearchParams(`to=${encodeURIComponent(d)}&list=issue:mine`) }).status === 404
        && handleApi(d, 'POST', '/api/lists/file', q('')).status === 405, 'lists api: 設定に無いもの・知らない CoS は出さない');
      const rq = { chiefs, listFile: (c, key) => (key === 'issue:roadmap' ? { text: '# 未完了だけ\n' } : null), query: new URLSearchParams(`to=${encodeURIComponent(d)}&list=issue:roadmap`) };
      const rr = handleApi(d, 'GET', '/api/lists/file', rq);
      assert(rr.status === 200 && rr.text === '# 未完了だけ\n' && rr.type.startsWith('text/plain'), 'lists api: roadmap は listFile が渡す中身（未完了だけ）を出す');
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  }
  {
    // 「おはよう」の指示の案内（cos watch・mod）と、cos brief が自動でつなぐ指示・題
    const at = new Date(2026, 11, 14, 8, 0).toISOString(); // 月曜
    const mev = messageEvent({ id: 'mm1', kind: 'message', title: 'おはよう', body: 'おはよう', createdAt: at, intent: 'morning' });
    assert(mev.intent === 'morning' && messageLine(mev).includes('cos brief --reply-to mm1 --file') && messageStreamLines(mev).includes('朝のまとめの依頼') && messageLine(mev).includes('金曜の夜から'), `brief: おはようの指示の案内に cos brief ${messageLine(mev)}`);
    const tue = messageEvent({ id: 'mm2', kind: 'message', title: 'おはよう', body: 'おはよう', createdAt: new Date(2026, 11, 15, 8).toISOString(), intent: 'morning' });
    assert(!messageLine(tue).includes('金曜') && !messageLine(messageEvent({ id: 'x', title: 't', body: 't', createdAt: at })).includes('朝のまとめ'), 'brief: 月曜でなければ週末の一言は出さない・ふつうの指示には出さない');
    const nowMs = new Date(2026, 11, 14, 9, 0).getTime();
    const d = '/tmp/cos-hub-x';
    const msg = (id, h, extra = {}) => ({ id, kind: 'message', intent: 'morning', status: 'read', chief: { dir: d }, createdAt: new Date(2026, 11, 14, h).toISOString(), ...extra });
    const items = [msg('a', 7), msg('b', 8), msg('old', 8, { createdAt: new Date(2026, 11, 13, 8).toISOString() }), msg('w', 8, { status: 'withdrawn' }), { id: 'br', kind: 'brief', replyTo: 'b', status: 'open', chief: { dir: d } }];
    assert(pendingMorning(items, d, nowMs)?.id === 'a' && pendingMorning(items.slice(0, 1), '/tmp/elsewhere', nowMs) === null, 'brief: cos brief がつなぐのは、今日のまだまとめを返していない「おはよう」');
    const fbev = messageEvent({ id: 'fb1', kind: 'message', title: 't', body: 't', createdAt: at, briefLine: { item: 'b1', line: 'read-2', section: 'read', text: '障害の告知' } });
    assert(messageLine(fbev).includes('今朝のまとめ b1 の行 read-2（読んでおくとよいこと「障害の告知」）への FB') && messageStreamLines(fbev).includes('「朝の「おはよう」」の節に反映する') && !messageLine(mev).includes('への FB'), `brief fb: 行への FB の案内 ${messageLine(fbev)}`);
    const actev = messageEvent({ id: 'ac1', kind: 'message', title: 't', body: 't', createdAt: at, intent: 'act', briefLine: { item: 'b1', line: 'read-2', section: 'read', text: '障害の告知' } });
    assert(messageLine(actev).includes('への対応の依頼（FB ではない') && messageLine(actev).includes('TODO に足す') && messageStreamLines(actev).includes('cos tell --reply-to ac1') && !messageLine(actev).includes('への FB。') && !messageLine(actev).includes('選び方'), `brief act: 対応の依頼の案内 ${messageLine(actev)}`);
    assert(/^今朝のまとめ 12\/14\(月\)$/.test(briefTitle(nowMs)), `brief: 題に日付と曜日 ${briefTitle(nowMs)}`);
    // 極端に短い指示には注意を足す（送り間違い・続きの可能性）。出どころのはっきりしたものには足さない
    const shortEv = messageEvent({ id: 's1', kind: 'message', title: 'node.js', body: 'node.js', createdAt: at });
    const longEv = messageEvent({ id: 's2', kind: 'message', title: 'ログイン画面の文言を直して', body: 'ログイン画面の文言を直して', createdAt: at });
    assert(messageLine(shortEv).includes('本文が短すぎます') && messageStreamLines(shortEv).includes('cos inbox ack s1'), `short: 短い指示の注意 ${messageLine(shortEv)}`);
    assert(!messageLine(longEv).includes('本文が短すぎます') && !messageLine(mev).includes('本文が短すぎます') && !messageLine(fbev).includes('本文が短すぎます'), '短い指示の注意: 長い指示・おはよう・行への FB には出さない');
    assert(shortMessageHint({ id: 'x', text: '番頭を見て' }) === '' && shortMessageHint({ id: 'x', text: 'ok', replyTo: 'm1' }) === '' && shortMessageHint({ id: 'x', text: 'Tailscale' }) !== '', '短い指示の注意: 日本語の短い依頼・スレッドの続きには出さず、語だけの本文に出す');
  }
  {
    // 締め忘れ（終わった件に cos tell --closes を出し忘れる）を機械で拾う: 片付けの知らせ・Stop フック・見張りの unclosed
    const d = '/tmp/cos-unclosed-x';
    const T = (h, m = 0) => new Date(Date.UTC(2026, 11, 13, h, m)).toISOString();
    const root = { id: 'm1', kind: 'message', title: '直して', status: 'read', chief: { dir: d }, createdAt: T(1), readAt: T(1, 1) };
    const tell = { id: 't1', kind: 'tell', title: '始めました', status: 'read', replyTo: 'm1', chief: { dir: d }, createdAt: T(1, 5) };
    const closesT = { id: 'c1', kind: 'tell', title: '終わりました', status: 'read', replyTo: 'm1', closes: true, chief: { dir: d }, createdAt: T(3) };
    const askOpen = { id: 'q1', kind: 'ask', title: 'どれ？', status: 'open', replyTo: 'm1', chief: { dir: d }, createdAt: T(2) };
    const w1 = { id: 'w1', replyTo: 'm1', state: 'closed', closedAt: T(2) };
    const w2 = { id: 'w2', replyTo: 'm1', state: 'running' };
    // 1. 片付けの時点で知らせる
    assert(unclosedAfterClose([root, tell], [w1], w1)?.id === 'm1', 'unclosed: 締めでない tell だけのスレッドは、片付けで知らせる');
    assert(unclosedAfterClose([root], [w1], w1)?.why === 'none', 'unclosed: 項目が1つも無いスレッドも知らせる');
    assert(unclosedAfterClose([root, tell, closesT], [w1], w1) === null, 'unclosed: 締めの報告があれば知らせない');
    assert(unclosedAfterClose([root, tell, askOpen], [w1], w1) === null, 'unclosed: 未対応の要返事があれば知らせない（続きが出ている）');
    assert(unclosedAfterClose([root, tell], [w1, w2], w1) === null, 'unclosed: 同じ指示のほかの作業セッションが動いていれば知らせない');
    assert(unclosedAfterClose([root, tell], [w1], { id: 'w3', state: 'closed' }) === null, 'unclosed: 元の指示の無い作業セッションでは知らせない');
    const f1 = { id: 'f1', kind: 'message', title: '続き', status: 'read', replyTo: 'm1', chief: { dir: d }, createdAt: T(4) };
    assert(unclosedAfterClose([root, closesT, f1], [], { id: 'w4', replyTo: 'f1', state: 'closed' })?.id === 'm1', 'unclosed: 続きの指示を元にした作業セッションは、スレッドの頭の指示で知らせる（締めた後の続きの指示で番が戻る）');
    const line = unclosedNoticeLine({ id: 'm1', title: '直して' });
    assert(line.includes('指示 m1「直して」がまだ締まっていない') && line.includes('cos tell --reply-to m1 --closes') && [...line.matchAll(UNCLOSED_NOTICE_RE)].map((m) => m[1]).join() === 'm1', `unclosed: 知らせの1行と、それを拾う形 ${line}`);
    const acl = autoClosedLine({ id: 'w1', via: 'merged', branch: 'cos/w1', archive: '/a', unclosed: { id: 'm1', title: '直して' } });
    assert(acl.includes('聞かずに片付けた') && acl.includes('指示 m1「直して」がまだ締まっていない') && !autoClosedLine({ id: 'w1', via: 'merged', branch: 'cos/w1', archive: '/a' }).includes('締まっていない'), 'unclosed: auto-closed の出来事の文に知らせを入れる');
    // 2. Stop フック: ターンの記録から知らせを拾い、ターンの終わりまでに締めも続きも無ければ1回止める
    const rec = (type, content, ts, extra = {}) => JSON.stringify({ type, timestamp: ts, message: { content }, ...extra });
    const lines = [
      rec('user', '前のターン', T(0)),
      rec('user', [{ type: 'tool_result', content: [{ type: 'text', text: '注意: 指示 m0「前」がまだ締まっていない。' }] }], T(0, 1)),
      rec('user', '片付けて', T(5)),
      rec('assistant', [{ type: 'text', text: '片付けます' }], T(5, 1)),
      rec('user', [{ type: 'tool_result', content: `片付けました: w1\n\n${line}` }], T(5, 2)),
      rec('assistant', [{ type: 'text', text: '指示 x9「y」がまだ締まっていない（引用）' }], T(5, 3)),
    ];
    const recs = lastTurnRecords(lines);
    assert(turnUnclosedNotices(recs).join() === 'm1' && turnStartMs(recs) === Date.parse(T(5)), `unclosed hook: このターンの user の記録の知らせだけ拾う ${turnUnclosedNotices(recs)}`);
    const H = (o) => unclosedHookDecision({ ids: ['m1'], items: [root, tell], workers: [w1], sinceMs: Date.parse(T(5)), ...o });
    const h1 = H({});
    assert(h1 && h1.ids.join() === 'm1' && h1.reason.includes('指示 m1「直して」') && h1.reason.includes('--closes'), 'unclosed hook: 締めも続きも無ければ止める');
    assert(H({ items: [root, tell, { ...closesT, createdAt: T(5, 4) }] }) === null, 'unclosed hook: ターンの中で締めの報告を出せば通す');
    assert(H({ items: [root, tell, { ...tell, id: 't2', title: '続けます', createdAt: T(5, 4) }] }) === null, 'unclosed hook: ターンの中で続きの tell を出せば通す');
    assert(H({ items: [root, { ...askOpen, status: 'answered', answer: { at: T(4) } }, { ...askOpen, id: 'q2', kind: 'todo', status: 'answered', answer: { at: T(5, 5) }, createdAt: T(5, 4) }] }) === null, 'unclosed hook: ターンの中で出したやること（答え済みでも）は続きとみなす');
    assert(H({ workers: [w1, { id: 'w5', replyTo: 'm1', state: 'starting' }] }) === null, 'unclosed hook: 新しい spawn --reply-to（閉じていない作業セッション）があれば通す');
    assert(H({ items: [root, { ...tell, createdAt: T(4) }] })?.ids.join() === 'm1', 'unclosed hook: ターンより前の tell は続きに数えない');
    assert(H({ blocked: { m1: T(4) } }) === null, 'unclosed hook: 同じスレッドで二度止めない');
    const base = { env: { COS_CHIEF: '1' }, input: {}, texts: ['終わり'], pending: [], isLiveBg: () => false, workers: [], moving: [] };
    assert(stopHookDecision({ ...base, unclosedReason: h1.reason })?.includes('指示 m1') && stopHookDecision({ ...base, env: {}, unclosedReason: h1.reason }) === null && stopHookDecision({ ...base, input: { stop_hook_active: true }, unclosedReason: h1.reason }) === null, 'unclosed hook: CoS のセッションだけ・1ターンに1回');
    // 3. 見張りの unclosed: CoS の番のまま、動いている作業セッションも未対応の項目も無い状態が hours 時間続いたら1回
    const U = (items, o = {}) => unclosedThreads(items, d, { nowMs: Date.parse(T(9)), hours: 2, ...o });
    assert(U([root, tell], { workers: [w1] }).map((x) => `${x.id}:${x.why}:${x.since}`).join() === `m1:tell:${T(2)}`, `unclosed watch: 締めでない tell のスレッドは、最後に片付けた時刻から数えて出す ${JSON.stringify(U([root, tell], { workers: [w1] }))}`);
    assert(U([root, tell], { workers: [w1, w2] }).length === 0 && U([root, tell, askOpen]).length === 0 && U([root, tell, closesT]).length === 0, 'unclosed watch: 動いている作業セッション・未対応の項目・締めの報告があれば出さない');
    assert(U([root, { ...tell, createdAt: T(8) }]).length === 0 && U([root, tell], { hours: 0 }).length === 0, 'unclosed watch: hours に満たなければ出さない・0 で見ない');
    // 報告書が「完了」でターンが終わったまま片付けていない作業セッション（doneAt）は動いているに数えず、完了の時刻から数える
    const w2done = { ...w2, doneAt: T(5) };
    assert(U([root, tell], { workers: [w1, w2done] }).map((x) => `${x.id}:${x.since}`).join() === `m1:${T(5)}`, `unclosed watch: 完了のまま片付けていない作業セッションは、片付け待ちも CoS の番として完了の時刻から数える ${JSON.stringify(U([root, tell], { workers: [w1, w2done] }))}`);
    assert(U([root, tell], { workers: [{ ...w2, doneAt: T(8) }] }).length === 0 && U([root, tell], { workers: [w2done, { id: 'w6', replyTo: 'm1', state: 'running' }] }).length === 0, 'unclosed watch: 完了から hours に満たない・同じ指示のほかの作業セッションが動いていれば出さない');
    assert(U([root, tell], { nowMs: Date.parse(T(1, 5)) + 73 * 3600000 }).length === 0 && U([root, tell], { nowMs: Date.parse(T(1, 5)) + 30 * 3600000 }).length === 1, 'unclosed watch: 72 時間より古いものは出さない（古い tell の quiet の時間帯も出す）');
    assert(U([root, tell], { notified: { m1: tell.createdAt } }).length === 0 && U([root, tell, { ...tell, id: 't3', createdAt: T(5) }], { notified: { m1: tell.createdAt } }).length === 1, 'unclosed watch: 1スレッドにつき1回・新しい項目が出たら数え直す');
    assert(U([{ ...root, chief: { dir: '/tmp/elsewhere' } }, tell]).length === 0, 'unclosed watch: ほかの CoS のスレッドは出さない');
    // CoS のペインで打った文の指示（source: cli）: 何もつながっていなければ鳴らさない（相づちも置くため）。作業セッションがつながっていれば今までどおり
    const cliRoot = { ...root, source: 'cli', status: 'read', readAt: root.createdAt };
    assert(U([cliRoot]).length === 0 && U([cliRoot], { workers: [w1] }).map((x) => x.why).join() === 'cli' && unclosedThread([cliRoot], 'm1')?.why === 'cli' && U([cliRoot, tell], { workers: [w1] }).map((x) => x.why).join() === 'tell',
      `unclosed watch: CLI の指示は何もつながっていなければ出さず、作業セッションがつながれば出す ${JSON.stringify(U([cliRoot], { workers: [w1] }))}`);
    const ul = unclosedLine(U([root, tell])[0]);
    assert(ul.includes('指示 m1「直して」') && ul.includes('--closes') && !/がまだ締まっていない/.test(ul) && alertFor({ event: 'unclosed', id: 'm1' }) === null, `unclosed watch: 案内の1行（Stop フックの拾う形ではない）・鳴らさない ${ul}`);
  }
  assert(watchStep({ events: [answeredEvent({ id: 'i1', kind: 'ask', title: 't', options: [], answer: { choice: null, text: 'はい', at: 'T' } })], retroNotify: false, timedOut: false }) === 'events', 'inbox: 答えが付いたら見張りが終わる');
  assert(watchStep({ events: [answeredEvent({ id: 'i2', kind: 'todo', title: 't', options: null, answer: { choice: 'cannot', text: '権限が無い', at: 'T' } })], retroNotify: false, timedOut: false }) === 'events' && answeredLine(answeredEvent({ id: 'i2', kind: 'todo', title: 't', options: null, answer: { choice: 'done', text: null, at: 'T' } })).includes('（やること）「t」にユーザーが答えた: done（やった）'), 'inbox: やることに答えが付いたら見張りが終わる');
  assert(alertFor(answeredEvent({ id: 'i1', kind: 'ask', title: 't', options: [], answer: { choice: null, text: 'はい', at: 'T' } })) === null, 'inbox: answered は鳴らさない（ユーザーが自分で答えた）');
  {
    const aev = answeredEvent({ id: 'i3', kind: 'todo', title: 't', options: null, answer: { choice: 'done', text: '合ってる？', at: 'T', images: [{ path: '/x/files/i3/answer-1.png', type: 'image/png', size: 3 }] } });
    const only = answeredLine(answeredEvent({ id: 'i4', kind: 'ask', title: 't', options: [], answer: { choice: null, text: null, at: 'T', images: [{ path: '/x/files/i4/answer-1.png' }] } }));
    assert(aev.images.join() === '/x/files/i3/answer-1.png' && answeredLine(aev).includes('答えに画像 1 枚') && answeredLine(aev).includes('/x/files/i3/answer-1.png') && only.includes('（画像だけ）') && !answeredLine(answeredEvent({ id: 'i5', kind: 'todo', title: 't', options: null, answer: { choice: 'done', text: null, at: 'T' } })).includes('画像'), 'inbox: 画像付きの答えは、出来事と案内に絶対パスを出す');
  }
  {
    const mev = messageEvent({ id: 'm1', title: '題', body: '題\n本文', createdAt: 'T' });
    const dev = messageEvent({ id: 'd1', kind: 'message', title: 'ついで', body: 'ついで', createdAt: 'T', derivedFrom: 'm1', derivedBy: 'chief' }, [{ id: 'm1', kind: 'message', title: '元の件', body: '元の件\n詳しく' }]);
    assert(messageLine(dev).includes('指示 m1「元の件」から派生') && messageLine(dev).includes('CoS がつないだ') && messageLine(dev).includes('--reply-to d1') && messageLine(dev).includes('> 詳しく') && messageStreamLines(dev).includes('から派生'), `inbox: 派生した指示の案内に派生元が出る ${messageLine(dev)}`);
    assert(watchStep({ events: [mev], retroNotify: false, timedOut: false }) === 'events' && alertFor(mev) === null, 'inbox: 指示が届いたら見張りが終わる・鳴らさない');
    assert(messageLine(mev).includes('cos inbox ack m1') && messageLine(mev).includes('--reply-to m1') && !mev.images && !messageLine(mev).includes('画像'), 'inbox: 指示の出来事の案内');
    const root = { id: 'r1', kind: 'message', title: '元の題', body: '元の題\n元の本文' };
    const tgt = { id: 't1', kind: 'tell', title: '足しました', replyTo: 'r1' };
    const fev = messageEvent({ id: 'f1', kind: 'message', title: '返事', body: '返事\nです', createdAt: 'T', replyTo: 'r1', inReplyTo: 't1' }, [root, tgt]);
    assert(fev.replyTo === 'r1' && fev.inReplyTo === 't1' && fev.inReplyToTitle === '足しました' && fev.replyToText === root.body, 'inbox: 続きの指示の出来事は replyTo と相手の項目を持つ');
    const fl = messageStreamLines(fev);
    assert(fl.includes('指示 r1「元の題」 の続き（スレッドへの返事）') && fl.includes('「足しました」（t1）') && fl.includes('> 元の本文') && fl.includes('> 返事') && fl.includes('--reply-to r1') && messageLine(fev).includes('指示 r1') && !messageStreamLines(mev).includes('続き'), `inbox: 続きの指示の案内に元の指示と相手の項目の引用 ${fl}`);
    const lt = { id: 'td1', kind: 'todo', title: 'MCP を試す', status: 'open' };
    const qev = messageEvent({ id: 'q1', kind: 'message', title: 'main に入ってる？', body: 'main に入ってる？', createdAt: 'T', inReplyTo: 'td1' }, [lt]);
    const ql = messageStreamLines(qev);
    assert(!qev.replyTo && qev.inReplyToStatus === 'open' && ql.includes('やること td1「MCP を試す」への質問') && ql.includes('未対応のまま') && ql.includes('--reply-to q1') && messageLine(qev).includes('cos inbox show td1'), `inbox: スレッドに属さない項目への質問の案内 ${ql}`);
    const rl = messageLine(messageEvent({ id: 'q2', kind: 'message', title: 'x', body: 'x', createdAt: 'T', inReplyTo: 't9' }, [{ id: 't9', kind: 'tell', title: '知らせ', status: 'read' }]));
    assert(rl.includes('読むだけ t9「知らせ」への返事') && !rl.includes('未対応のまま'), `inbox: 読むだけへの返事の案内 ${rl}`);
    const tql = messageLine(messageEvent({ id: 'q3', kind: 'message', title: 'x', body: 'x', createdAt: 'T', replyTo: 'r1', inReplyTo: 'td1' }, [root, lt]));
    assert(tql.includes('指示 r1「元の題」 のスレッドの、やること td1「MCP を試す」への質問') && tql.includes('--reply-to r1'), `inbox: スレッドの中の項目への質問の案内 ${tql}`);
    const iev = messageEvent({ id: 'm2', title: '題', body: '題', createdAt: 'T', images: [{ path: '/x/files/m2/1.png', type: 'image/png', size: 3 }] });
    assert(iev.images.join() === '/x/files/m2/1.png' && messageLine(iev).includes('画像 1 枚') && messageLine(iev).includes('/x/files/m2/1.png'), 'inbox: 画像付きの指示は、出来事と案内に絶対パスを出す');
  }
  assert(slug('T-42') === 't-42', 'slug');
  assert(agentName('', 't-42') === 't-42', 'agentName 素');
  assert(agentName('ab-', 't-42') === 'ab-t-42', 'agentName 接頭辞');
  assert(agentName('', '42') === 'w-42', 'agentName 数字始まり');
  assert(agentName('', 'a'.repeat(40)).length === 32, 'agentName 長さ');
  assert(reportState('# x\n\n状態: 完了\n') === '完了', 'reportState');
  assert(reportState('# x\n') === null, 'reportState 無し');
  {
    const rep1 = '# 報告書\n状態: 完了\n\n## 要約\nユーザーに伝えた\n\n## CoS に頼みたいこと\n\n- push と PR の作成\n```\nユーザーに聞く\n```\n- 【済】ユーザーに聞く\n### 補足\n1. ユーザーの承認の後に apply\n- 12/21 以降に消す\n\n## 背景\n- ユーザーの判断で決めた\n';
    assert(JSON.stringify(leftoverLines(rep1)) === JSON.stringify(['1. ユーザーの承認の後に apply', '- 12/21 以降に消す']), 'leftoverLines: 残りの節の、ユーザーの番と期日の行だけ（コードの囲み・済・ほかの節は見ない）');
    assert(leftoverLines(null).length === 0 && leftoverLines('## CoS に頼みたいこと\n- push と PR\n').length === 0, 'leftoverLines: 報告書が無い・残りが無いなら空');
    assert(carriedGate(rep1, undefined)?.includes('2 件') && carriedGate(rep1, '  ') !== null, 'carriedGate: 移した先が無ければ止める');
    assert(carriedGate(rep1, 'none:済んだ') === null && carriedGate('## 要約\nok\n', undefined) === null, 'carriedGate: 移した先があるか、残りが無ければ通す');
    const q = reportQuestion('# 報告書 w1\n\n状態: 質問\n<!-- 説明 -->\n\n## 要約\n\n途中\n\n## 質問\n\n- A にする？B にする？（推奨 A）\n### 補足\n細かい話\n\n## 進捗\n\n- 1\n');
    assert(q === '- A にする？B にする？（推奨 A）\n### 補足\n細かい話', 'reportQuestion: 「## 質問」の節（深い見出しは含め、同じ深さの見出しで止める）');
    assert(reportQuestion('# 報告書\n状態: 質問\n\n## 聞きたいこと\nどっち？\n') === 'どっち？', 'reportQuestion: 「聞きたいこと」の節');
    assert(reportQuestion('# 報告書\n状態: 質問\n\n## 質問\n\n## 要約\n色を決めたい\n') === '## 質問\n\n## 要約\n色を決めたい', 'reportQuestion: 節が空なら頭の数行（題と状態の行を除く）');
    assert(reportQuestion(`## 質問\n${'あ'.repeat(30)}`, { max: 10 }) === `${'あ'.repeat(10)}…`, 'reportQuestion: 長ければ切る');
    assert(reportQuestion('') === null && reportQuestion('# 報告書\n状態: 質問\n') === null, 'reportQuestion: 何も無ければ null');
  }
  {
    const rpt = (st) => `# 報告書 w1\n\n状態: ${st}\n<!-- 説明 -->\n\n## 要約\n\n- 直した\n- 試した\n\n## 進捗\n\n- 1\n- 2\n- 3\n- 4\n- 5\n\n## 検証\n\nok\n`;
    for (const st of ['完了', '中断', '質問']) assert(reportSummary(rpt(st), st) === '- 直した\n- 試した', `reportSummary: ${st}は「## 要約」の節`);
    assert(reportSummary(rpt('進行中'), '進行中') === '- 2\n- 3\n- 4\n- 5', 'reportSummary: 進行中は「## 進捗」の最後の4行');
    assert(reportSummary('# 報告書\n状態: 完了\n\n## 要約\n\n## 検証\nok\n', '完了') === '## 要約\n\n## 検証\nok', 'reportSummary: 要約が空なら頭の数行');
    assert(reportSummary(rpt('着手前'), '着手前') === null && reportSummary(null, '完了') === null && reportSummary('# x\n状態: 進行中\n', '進行中') === null, 'reportSummary: 着手前・読めない・進捗なしは null');
    assert(reportSummary(`## 要約\n${'あ'.repeat(30)}`, '完了', { max: 10 }) === `${'あ'.repeat(10)}…`, 'reportSummary: 長ければ切る');
    assert(reportProgressLast(rpt('進行中')) === '5', 'reportProgressLast: 進捗の最後の1件（記号は除く）');
    assert(reportProgressLast('## 進捗\n- 1\n- 変換を始めた。\n  残り 3 本\n\n## 検証\nok\n') === '変換を始めた。 残り 3 本' && reportProgressLast('## 進捗\n始めた\n変換中\n') === '変換中', 'reportProgressLast: 続きの行はつなぐ・箇条書きでなければ最後の1行');
    assert(reportProgressLast('# x\n状態: 進行中\n') === null && reportProgressLast('## 進捗\n\n## 検証\nok\n') === null && reportProgressLast(null) === null, 'reportProgressLast: 進捗の節が無い・空・読めないは null');
    assert(reportProgressLast(`## 進捗\n- ${'あ'.repeat(30)}`, { max: 10 }) === `${'あ'.repeat(10)}…`, 'reportProgressLast: 長ければ切る');
    // 作業セッションの種別（inbox-ui/wkind.js。画面と同じ関数を読んで試す）
    const workerKind = new Function(`${readFileSync(join(SKILL_DIR, 'inbox-ui', 'wkind.js'), 'utf8')}\nreturn workerKind;`)();
    const K = (o) => workerKind({ state: 'running', status: 'done', report: '進行中', ...o });
    assert(K({ status: 'working' }) === 'work' && K({ status: 'working', stalled: true }) === 'work', 'workerKind: 作業中');
    assert(K({}) === 'turn' && K({ status: 'idle', progress: null }) === 'turn', 'workerKind: ターン終了で進行中（進捗の節が無くても同じ）');
    assert(K({ stalled: true }) === 'stall', 'workerKind: 見張りが止まった疑いを出していれば、そちらを優先');
    assert(K({ report: '質問', stalled: true }) === 'wait' && K({ status: 'blocked' }) === 'wait', 'workerKind: 質問・承認待ち');
    assert(K({ report: '完了' }) === 'done' && K({ report: '完了', staleDone: 1 }) === 'stale', 'workerKind: 完了・放置');
    assert(K({ report: '着手前' }) === '' && K({ report: null }) === '' && K({ report: '中断' }) === '' && K({ status: 'gone' }) === '' && K({ state: 'start-failed' }) === '', 'workerKind: 待機');
    const S = (o) => stallMarked({ lastSeen: { status: 'done', seq: 4 }, stallNotified: '4', ...o });
    assert(S({}) && !S({ stallNotified: '3' }) && !S({ stallNotified: undefined }) && !S({ direct: true }) && !S({ lastSeen: { status: 'working', seq: 4 } }) && !S({ lastSeen: null }), 'stallMarked: いまの止まりに見張りの印があるときだけ');
    const T = Date.parse('2026-12-12T10:00:00Z');
    const done = T - 20 * 60_000;
    const it = (o) => ({ chief: { dir: '/c/' }, worker: 'w1', status: 'open', createdAt: new Date(done + 60_000).toISOString(), ...o });
    const P = (o) => reportPendingMs({ report: '完了', doneMs: done, nowMs: T, min: 15, items: [], chiefDir: '/c', worker: 'w1', ...o });
    assert(P({}) === 20 * 60_000, 'reportPending: 完了から 15 分を過ぎて項目が無ければ経過');
    assert(P({ nowMs: done + 14 * 60_000 }) === null && P({ report: '進行中' }) === null && P({ doneMs: null }) === null && P({ min: 0 }) === null, 'reportPending: 15 分前・完了でない・時刻なし・0 分は null');
    assert(P({ items: [it({})] }) === null && P({ items: [it({ kind: 'tell', status: 'read' })] }) === null, 'reportPending: 完了の後にその作業セッションの項目（済んだものも）があれば null');
    assert(P({ items: [it({ worker: 'w2' })] }) === 20 * 60_000 && P({ items: [it({ chief: { dir: '/other' } })] }) === 20 * 60_000
      && P({ items: [it({ status: 'withdrawn' })] }) === 20 * 60_000 && P({ items: [it({ createdAt: new Date(done - 2 * 3_600_000).toISOString() })] }) === 20 * 60_000,
    'reportPending: 別の作業セッション・別の CoS・取り下げ・完了より前の項目は数えない');
    const ws = [{ id: 'w1', agent: 'a1', title: '色決め' }, { id: 'w2', direct: true }, { id: 'w3' }, { id: 'w4', reportPendingNotified: new Date(done).toISOString() }];
    const D = (o = {}) => detectReportPending(ws, { nowMs: T, min: 15, items: [], chiefDir: '/c', reportOf: (w) => ({ state: w.id === 'w3' ? '進行中' : '完了' }), doneMsOf: () => done, ...o });
    const d = D();
    assert(d.length === 1 && d[0].event === 'report-pending' && d[0].id === 'w1' && d[0].min === 20 && d[0].doneAt === new Date(done).toISOString() && d[0].title === '色決め', `detectReportPending: direct・進行中・同じ完了で出し済みは除く ${JSON.stringify(d)}`);
    assert(D({ min: 0 }).length === 0 && D({ items: [it({})] }).length === 0, 'detectReportPending: 0 分なら見ない・項目があれば出さない');
    assert(D({ doneMsOf: () => done - 60_000 }).some((e) => e.id === 'w4'), 'detectReportPending: 新しい完了ならもう一度出す');
    assert(reportPendingLine(d[0]).includes('cos tell --worker w1') && reportPendingLine(d[0]).includes('20 分'), 'reportPendingLine');
    assert(alertFor(d[0]) === null && watchStep({ events: d, timedOut: false }) === 'events', 'report-pending: 音は鳴らさず、出来事として CoS を起こす');
    const H1 = 3_600_000;
    const ago = (h) => new Date(T - h * H1).toISOString();
    const SD = (w = {}, o = {}) => detectStaleDone([{ id: 'w1', agent: 'a1', title: '色決め', ...w }], { nowMs: T, hours: 24, items: [], chiefDir: '/c', reportOf: () => ({ state: '完了' }), doneMsOf: () => T - 50 * H1, ...o });
    const s1 = SD();
    assert(s1.length === 1 && s1[0].event === 'stale-done' && s1[0].hours === 50 && s1[0].doneAt === ago(50), `detectStaleDone: 24 時間を過ぎたら出す ${JSON.stringify(s1)}`);
    assert(SD({}, { doneMsOf: () => T - 23 * H1 }).length === 0 && SD({}, { reportOf: () => ({ state: '質問' }) }).length === 0 && SD({ direct: true }).length === 0 && SD({}, { hours: 0 }).length === 0 && SD({}, { doneMsOf: () => null }).length === 0, 'detectStaleDone: 24 時間前・完了でない・direct・0 時間・時刻なしは出さない');
    assert(SD({ staleDoneNotifiedAt: ago(23) }).length === 0 && SD({ staleDoneNotifiedAt: ago(24) }).length === 1, 'detectStaleDone: 出してから 24 時間は出さず、残っていればもう一度');
    assert(SD({ staleDoneNotifiedAt: ago(20) }, { doneMsOf: () => T - 24 * H1 }).length === 0 && SD({ staleDoneNotifiedAt: ago(60) }).length === 1, 'detectStaleDone: 前の完了で出した印では止めない');
    assert(SD({}, { items: [it({ kind: 'review' })] }).length === 0 && SD({}, { items: [it({ kind: 'review', status: 'answered' })] }).length === 1
      && SD({}, { items: [it({ kind: 'tell' })] }).length === 1 && SD({}, { items: [it({ kind: 'ask', chief: { dir: '/other' } })] }).length === 1, 'detectStaleDone: ユーザーの番（未対応の要返事・確認依頼・やること）のあいだだけ出さない');
    assert(staleDoneLine(s1[0]).includes('50 時間') && staleDoneLine(s1[0]).includes('cos close') && alertFor(s1[0]) === null && watchStep({ events: s1, timedOut: false }) === 'events', 'stale-done: 音は鳴らさず CoS を起こす');
  }
  let threw = false;
  try {
    checkId('../x');
  } catch {
    threw = true;
  }
  assert(threw, 'checkId 不正');
  assert(shq("a'b") === `'a'\\''b'`, 'shq');
  assert(displayWidth('通知の既読') === 10 && displayWidth('CSV出力') === 7, 'displayWidth');
  assert(fitLabel('通知の既読', 10).cut === false, 'fitLabel 収まる');
  const f = fitLabel('検索の画面を作り直す', 10);
  assert(f.label === '検索の画面' && f.cut, 'fitLabel 全角で切る');
  assert(fitLabel('abcdefghijkl', 10).label === 'abcdefghij', 'fitLabel 半角で切る');

  const w = (o) => ({ id: 'A', agent: 'a', pane: 'w1:p1', kind: 'claude', lastSeen: null, ...o });
  const ag = (o) => ({ name: 'a', pane_id: 'w1:p1', agent: 'claude', agent_status: 'working', state_change_seq: 1, ...o });
  // 起動直後の working は記録だけ
  let r = detectEvents([w()], [ag()]);
  assert(r.events.length === 0 && r.seen.A.status === 'working', 'working は出来事にしない');
  // working → done は出来事
  r = detectEvents([w({ lastSeen: { status: 'working', seq: 1 } })], [ag({ agent_status: 'done', state_change_seq: 2 })]);
  assert(r.events.length === 1 && r.events[0].status === 'done', 'done を拾う');
  // 同じ done は二度出さない
  r = detectEvents([w({ lastSeen: { status: 'done', seq: 2 } })], [ag({ agent_status: 'done', state_change_seq: 2 })]);
  assert(r.events.length === 0, '同じ状態は出さない');
  // 次のターンが終わって seq が進めば再び出す
  r = detectEvents([w({ lastSeen: { status: 'done', seq: 2 } })], [ag({ agent_status: 'done', state_change_seq: 4 })]);
  assert(r.events.length === 1, 'seq が進んだ done は出す');
  // 承認待ち
  r = detectEvents([w({ lastSeen: { status: 'working', seq: 1 } })], [ag({ agent_status: 'blocked', state_change_seq: 2 })]);
  assert(r.events[0]?.status === 'blocked', 'blocked を拾う');
  // いなくなった → 1回だけ
  r = detectEvents([w({ lastSeen: { status: 'working', seq: 1 } })], []);
  assert(r.events[0]?.status === 'gone', 'gone を拾う');
  r = detectEvents([w({ lastSeen: { status: 'gone', seq: null } })], []);
  assert(r.events.length === 0, 'gone は二度出さない');
  // 名前が外れても同じペインの同じ種類なら同じ作業セッション（ユーザーが入れ直した等）
  r = detectEvents([w({ lastSeen: { status: 'working', seq: 1 } })], [ag({ name: undefined, agent_status: 'idle', state_change_seq: 9 })]);
  assert(r.events[0]?.status === 'idle', 'ペインで突き合わせる');
  // 起動直後にもう終わっていた（lastSeen が空）なら拾う
  r = detectEvents([w()], [ag({ agent_status: 'done', state_change_seq: 3 })]);
  assert(r.events.length === 1, 'lastSeen なしの done は拾う');
  let missing = false;
  try {
    renderTemplate('{{X}}', {});
  } catch {
    missing = true;
  }
  assert(missing, 'テンプレートの変数不足は止める');
  // herdr の置き場所: 作業ツリーを分けない依頼もワークスペース・古い形のタブも閉じられる
  assert(herdrPlace({ where: 'worktree', workspace: 'wA', tab: 'wA:t1' }).kind === 'workspace', 'worktree はワークスペース');
  const sp = herdrPlace({ where: 'shared', workspace: 'wB', tab: 'wB:t1' });
  assert(sp.kind === 'workspace' && sp.id === 'wB', '共有の依頼もワークスペース');
  const tp = herdrPlace({ where: 'tab', workspace: 'w4', tab: 'w4:t3' });
  assert(tp.kind === 'tab' && tp.id === 'w4:t3', '古い形はタブ（CoS のワークスペースは閉じない）');
  assert(herdrPlace({ where: 'detached', workspace: 'wC', tab: 'wC:t1' }).id === 'wC', 'ブランチなしの依頼もワークスペース');
  assert(hasOwnWorktree({ where: 'detached' }) && hasOwnWorktree({ where: 'worktree' }), 'detached も worktree を片付ける');
  assert(!hasOwnWorktree({ where: 'shared' }) && !hasOwnWorktree({ where: 'tab' }), '前の版の共有の依頼は worktree を消さない');
  assert(setupFor('worktree', {}, 'make') === 'make' && setupFor('worktree', { 'no-setup': true }, 'make') === null, 'worktree は既定で準備を流す');
  assert(setupFor('detached', {}, 'make') === null && setupFor('detached', { setup: true }, 'make') === 'make', 'detached は --setup のときだけ');
  assert(setupFor('worktree', {}, undefined) === null, 'setup が無ければ流さない');

  // 振り返りの期限（ローカル時刻で組む＝タイムゾーンに依らない）
  const day = (d, h, m = 0) => new Date(2026, 10, d, h, m).getTime();
  const iso = (ms) => new Date(ms).toISOString();
  const rb = { since: iso(day(8, 15)), notifiedAt: null };
  let rd = retroDue(rb, 7, day(15, 14, 59));
  assert(!rd.due && !rd.notify, '期限前は出さない');
  rd = retroDue(rb, 7, day(15, 15));
  assert(rd.due && rd.notify, '期限になったら出す');
  rd = retroDue({ ...rb, notifiedAt: iso(day(15, 15, 1)) }, 7, day(15, 23, 59));
  assert(rd.due && !rd.notify, '同じ日には二度出さない');
  rd = retroDue({ ...rb, notifiedAt: iso(day(15, 23, 59)) }, 7, day(16, 0, 1));
  assert(rd.notify, '日が変われば また出す');
  assert(retroDue(rb, 3, day(11, 15)).due && !retroDue(rb, 3, day(11, 14)).due, '間隔を変えられる');
  // 見張りの1周: 作業セッションが0本（出来事なし）でも終わらずに待つ
  assert(watchStep({ events: [], retroNotify: false, timedOut: false }) === 'wait', '0本でも見張りは待つ');
  assert(watchStep({ events: [], retroNotify: true, timedOut: false }) === 'retro-due', '期限なら retro-due');
  assert(watchStep({ events: [{}], retroNotify: true, timedOut: false }) === 'events', '作業セッションの出来事が先');
  assert(watchStep({ events: [], retroNotify: false, timedOut: true }) === 'timeout', '時間切れ');
  // 依頼書のうち CoS が書いた部分
  assert(briefBody('# 依頼書\n\n## 作業セッションの決まり\n\nx\n\n## 依頼\n\n本文\n## 依頼\n\n2\n') === '本文\n## 依頼\n\n2', 'briefBody は最初の「## 依頼」から');
  assert(briefBody('# x\n') === null, 'briefBody 無し');
  // 依頼ごとの数字（同じ ID の前の回は数えない）
  const evs = [
    { at: '2026-11-08T06:34:26Z', id: 'P', kind: 'spawned' },
    { at: '2026-11-08T06:34:40Z', id: 'P', kind: 'sent' },
    { at: '2026-11-08T06:35:23.418Z', id: 'P', kind: 'spawned' },
    { at: '2026-11-08T07:00:00Z', id: 'P', kind: 'event', status: 'done', seq: 5, report: '質問' },
    { at: '2026-11-08T07:01:00Z', id: 'P', kind: 'sent' },
    { at: '2026-11-08T07:30:00Z', id: 'P', kind: 'event', status: 'blocked', seq: 7, report: '進行中' },
    { at: '2026-11-08T07:40:00Z', id: 'P', kind: 'event', status: 'done', seq: 8, report: '質問' },
    { at: '2026-11-08T08:00:00Z', id: 'P', kind: 'event', status: 'done', seq: 9, report: '完了' },
    { at: '2026-11-08T08:00:00Z', id: 'Q', kind: 'sent' },
    { at: '2026-11-08T08:05:00Z', id: 'P', kind: 'closed', forced: false },
  ];
  const rs = requestStats({ id: 'P', createdAt: '2026-11-08T06:35:23.415Z' }, evs);
  assert(rs.sends === 1 && rs.questions === 2 && rs.blocked === 1, 'requestStats 回数');
  assert(sendWarning('x', 8, 8) === null && sendWarning('x', 9, 8)?.includes('9 回目') && sendWarning('x', 99, 0) === null, 'sendWarning');
  assert(stageWarning('x', 15, '\n# X-1 段2: 続き')?.includes('15 件') && stageWarning('x', 14, '# X-1 段2') === null && stageWarning('x', 50, '# 直し\n段2 の件') === null && stageWarning('x', 50, '# 値段の表示') === null, 'stageWarning');
  const repDone = (o) => repeatedDone({ status: 'idle', report: '完了', mtime: 'm1', prev: { mtime: 'm1', at: '2026-11-08T08:00:00Z' }, lastSendAt: '2026-11-08T07:00:00Z', merged: true, ...o });
  assert(repDone({}) && repDone({ lastSendAt: undefined }), 'repeatedDone: 同じ完了は渡さない');
  assert(!repDone({ mtime: 'm2' }) && !repDone({ merged: false }) && !repDone({ prev: undefined }) && !repDone({ report: '質問' }) && !repDone({ status: 'blocked' }) && !repDone({ status: 'gone' }) && !repDone({ lastSendAt: '2026-11-08T09:00:00Z' }), 'repeatedDone: 変わったもの・指示のあと・未取り込みは渡す');
  assert(rs.doneAt === '2026-11-08T08:00:00Z' && rs.forced === false, 'requestStats 完了と片付け方');
  // 会話ログからユーザーが打った発言だけを拾う
  const at = (hms) => `2026-11-08T12:${hms}.000Z`;
  const ents = [
    { type: 'user', origin: { kind: 'human' }, timestamp: at('01:00'), message: { content: 'これは違う' } },
    { type: 'user', origin: { kind: 'human' }, timestamp: at('02:00'), message: { content: '<command-message>chief-of-staff</command-message>\n<command-name>/chief-of-staff</command-name>' } },
    { type: 'user', isMeta: true, timestamp: at('03:00'), message: { content: [{ type: 'text', text: 'スキルの本文' }] } },
    { type: 'user', timestamp: at('04:00'), message: { content: [{ type: 'tool_result', content: 'ツールの出力' }] } },
    { type: 'attachment', timestamp: at('05:00'), attachment: { type: 'queued_command', origin: { kind: 'human' }, timestamp: at('05:00'), prompt: [{ type: 'text', text: '途中で打った' }, { type: 'image' }] } },
    { type: 'attachment', timestamp: at('05:10'), attachment: { type: 'queued_command', origin: { kind: 'task-notification' }, prompt: '<task-notification>x' } },
    { type: 'user', origin: { kind: 'peer' }, timestamp: at('05:20'), message: { content: '他のセッションから' } },
    { type: 'user', origin: { kind: 'human' }, timestamp: at('05:30'), message: { content: '途中で打った' } },
    { type: 'user', origin: { kind: 'human' }, timestamp: at('30:00'), message: { content: '期間の外' } },
  ];
  const hu = humanUtterances(ents, Date.parse(at('00:00')), Date.parse(at('20:00')));
  assert(hu.map((u) => u.text).join('|') === 'これは違う|途中で打った', `humanUtterances: ${hu.map((u) => u.text).join('|')}`);
  assert(looksLikePushback('それだと夜のあいだは動かないのでは？'), 'pushback のでは？');
  assert(looksLikePushback('それは先に確かめるべきなの？'), 'pushback べきなの');
  assert(looksLikePushback('これは誰に聞くべき？'), 'pushback べき？');
  assert(!looksLikePushback('出して下さい'), 'pushback でないもの');
  // 振り返りの記録を締める前の検査
  const rec = (look, plan) => `# x\n\n## 材料\n\n- a\n  ## 振り返り（発言の中の見出しは字下げされている）\n\n## 振り返り\n\n<!-- 観点 -->\n${look}\n\n## 改善案\n\n<!-- 書き方: - [未定] 対象: 一言 -->\n${plan}\n`;
  assert(!checkRecord(rec('', '- [採用] a')).ok, '振り返りが空なら締めない');
  assert(!checkRecord(rec('良かった', '- [未定] a')).ok, '[未定] が残れば締めない');
  assert(!checkRecord(rec('良かった', '')).ok, '改善案が空なら締めない');
  const ck = checkRecord(rec('良かった', '- [採用] a\n- [却下] b — 理由\n- [保留] c'));
  assert(ck.ok && ck.tally.採用 === 1 && ck.tally.却下 === 1 && ck.tally.保留 === 1, 'コメントの中の [未定] は数えない・採否を数える');
  assert(checkRecord(rec('良かった', '- なし')).ok, '案が無くても締められる');
  assert(pastProposals(rec('x', '- [採用] a\n  - 差分\n- [却下] b — 理由')).join('|') === '- [採用] a|- [却下] b — 理由', 'pastProposals');
  // --known-only の判定（ユーザー全体の設定のフック）
  const ss = { 'cos-1': { via: ['hook:startup'] } };
  assert(knownOnlyDecision({ env: {}, sid: 'cos-1', sessions: ss }) === 'emit', 'known-only 記録あり');
  assert(knownOnlyDecision({ env: {}, sid: 'other', sessions: ss }) === 'unknown', 'known-only 記録に無い');
  assert(knownOnlyDecision({ env: {}, sid: 'toString', sessions: ss }) === 'unknown', 'known-only 継承したキーは無いとみなす');
  assert(knownOnlyDecision({ env: {}, sid: 'cos-1', sessions: undefined }) === 'unknown', 'known-only chief.json の形が違う');
  assert(knownOnlyDecision({ env: {}, sid: undefined, sessions: ss }) === 'no-session', 'known-only session_id 無し');
  assert(knownOnlyDecision({ env: { COS_WORKER_ID: 'x' }, sid: 'cos-1', sessions: ss }) === 'worker', 'known-only 作業セッション');
  assert(knownOnlyDecision({ env: { COS_CHIEF: '1' }, sid: 'cos-1', sessions: ss }) === 'chief', 'known-only cos chief で起動＝二重に出さない');
  assert(knownOnlyDecision({ env: { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '60' }, sid: 'cos-1', sessions: ss }) === 'emit', 'known-only 自動要約だけでは cos chief とみなさない');
  // cos check: 報告書の検査
  const ckCfg = { requireInReport: ['決裁書'], forbidInReport: ['[停止]'], reportCommands: ['pnpm ', 'go test', 'make '] };
  const rpt = (state, verify) => `# 報告書 x\n\n状態: ${state}\n<!-- 状態は 着手前／進行中 -->\n\n## 要約\n\n## 検証\n\n${verify}\n\n## コミット\n\n- abc\n`;
  assert(checkReportText(rpt('完了', '- `pnpm typecheck` 通過\n- 決裁書: 全員 OK・`[停止]` なし'), ckCfg).length === 0, 'check 揃っていれば警告なし（「[停止] なし」は残りと数えない）');
  assert(checkReportText(rpt('完了', '- 決裁書: [停止] は0件\n- make lint 通過'), ckCfg).length === 0, 'check 「[停止] は0件」も数えない');
  assert(checkReportText(rpt('完了', '- 決裁書\n  - `[停止]`: なし\n  - 直したもの: `[QA][停止]` テストが無い → abc で足した\n- pnpm test'), ckCfg).length === 0, 'check 「[停止]: なし」「直したもの」は数えない');
  for (const left of ['`[停止]` 1件 未解消', '`[停止]` 修正済みではない', '`[停止]` 解消していない', '`[停止]` まだ直していない', '`[停止]` 1件']) {
    const lw = checkReportText(rpt('完了', `- 決裁書: ${left}\n- pnpm test`), ckCfg);
    assert(lw.length === 1 && /\[停止\]/.test(lw[0]), `check 残っている [停止] を数える: ${left}`);
  }
  let cw = checkReportText(rpt('進行中', '- 決裁書: QA [停止] テストが無い\n- pnpm test'), ckCfg);
  assert(cw.length === 2 && /進行中/.test(cw[0]) && /\[停止\]/.test(cw[1]), `check 状態と [停止]: ${cw.join('|')}`);
  cw = checkReportText(rpt('完了', '- 画面で確かめた'), ckCfg);
  assert(cw.length === 2 && /決裁書/.test(cw[0]) && /コマンド/.test(cw[1]), `check 決裁書とコマンドが無い: ${cw.join('|')}`);
  assert(/空/.test(checkReportText(rpt('完了', '<!-- 書き方 -->'), ckCfg)[0]), 'check 検証が空');
  assert(checkReportText(rpt('完了', ''), ckCfg, { code: false }).length === 0, 'check ブランチの無い依頼は状態だけ');
  {
    const qb = '# 依頼\n\n## ユーザーの言葉（2026-11-22）\n「〜してほしい」\n';
    const qw = checkReportText(rpt('完了', ''), ckCfg, { code: false, brief: qb });
    assert(qw.length === 1 && /依頼の言葉への対応/.test(qw[0]), 'check 依頼書にユーザーの言葉があり対応が空なら警告');
    const ok = rpt('完了', '').replace('## 検証', '## 依頼の言葉への対応\n- 「〜してほしい」→ 済\n\n## 検証');
    assert(checkReportText(ok, ckCfg, { code: false, brief: qb }).length === 0, 'check 対応が書いてあれば警告なし');
    assert(checkReportText(rpt('完了', ''), ckCfg, { code: false, brief: '# 依頼\n## 目的\n' }).length === 0, 'check ユーザーの言葉が無い依頼書は見ない');
  }
  assert(checkReportText(null, ckCfg).length === 1, 'check 報告書が読めない');
  // cos check: コミットの Claude-Session
  assert(sessionKey('https://claude.ai/code/session_01AbC') === 'session_01AbC' && sessionKey(' x ') === 'x', 'sessionKey');
  const slog = 'a1\x00one\x00https://claude.ai/code/session_A\n\x1e\nb2\x00two\x00\x1e\nc3\x00three\x00https://claude.ai/code/session_B,https://claude.ai/code/session_A\n\x1e';
  const cs = parseSessionLog(slog);
  assert(cs.length === 3 && cs[0].sessions.join() === 'session_A' && cs[1].sessions.length === 0 && cs[2].sessions.join() === 'session_B,session_A', `parseSessionLog: ${JSON.stringify(cs)}`);
  let sf = sessionFindings(cs, new Set(['session_A']));
  assert(sf.warns.length === 2 && /無い/.test(sf.warns[0]) && /c3 three/.test(sf.warns[1]) && !/a1/.test(sf.warns[1]), `sessionFindings 混ざり: ${sf.warns.join('|')}`);
  sf = sessionFindings([cs[0], cs[2]], new Set());
  assert(sf.warns.length === 1 && /2 種類/.test(sf.warns[0]), 'sessionFindings 特定できず複数');
  sf = sessionFindings([cs[0]], new Set());
  assert(sf.warns.length === 0 && sf.info.length === 1, 'sessionFindings 特定できず1種類');
  assert(sessionFindings([cs[0]], new Set(['session_A'])).warns.length === 0, 'sessionFindings 自分のだけ');
  const tr = '{"content":"- End git commit messages with:\\nCo-Authored-By: X <n@e.com>\\nClaude-Session: https://claude.ai/code/session_Own1\\n- End pull"}\n{"content":"commit abc\\n    Claude-Session: https://claude.ai/code/session_Other"}';
  assert([...ownSessionsInTranscript(tr)].join() === 'session_Own1', 'ownSessionsInTranscript は帰属の指示だけ');
  // デプロイの見張り: run の一覧 → 出来事
  assert(deployId('o/app', 'abcdef0123456789', null) === 'app@abcdef0' && deployId('o/app', 'abcdef0123', 'deploy.yml') === 'app@abcdef0:deploy.yml', 'deployId');
  assert(parseGithubRemote('git@github.com:o/n.git') === 'o/n' && parseGithubRemote('https://github.com/o/n') === 'o/n' && parseGithubRemote('https://github.com/o/n.git/') === 'o/n', 'parseGithubRemote');
  assert(parseGithubRemote('ssh://git@github.com/o/n.git') === 'o/n' && parseGithubRemote('https://gitlab.com/o/n.git') === null, 'parseGithubRemote ssh・GitHub 以外');
  const T0 = Date.parse('2026-11-20T00:00:00Z');
  const de = (o = {}) => ({ createdAt: new Date(T0).toISOString(), lastOkAt: null, settleIds: null, events: null, ...o });
  const run = (id, status, conclusion = '', o = {}) => ({ databaseId: id, name: `wf${id}`, workflowName: `wf${id}`, status, conclusion, url: `https://example.invalid/runs/${id}`, event: 'push', ...o });
  const MISS = 300_000;
  const dd = (runs, entry = de(), nowMs = T0 + 60_000, error = null) => deployDecision({ runs, error, entry, nowMs, missingMs: MISS });
  assert(dd([]).state === 'wait', 'deploy run がまだ無い→待つ');
  assert(dd([], de(), T0 + MISS).state === 'missing', 'deploy run が現れないまま時間切れ→missing');
  assert(dd([run(1, 'completed', 'success', { event: 'schedule' }), run(2, 'in_progress', '', { event: 'issues' })], de(), T0 + MISS).state === 'missing', 'deploy 定期実行・issues の run は数えない');
  assert(dd([run(1, 'completed', 'success'), run(2, 'completed', 'success', { event: 'workflow_run' })], de({ settleIds: '1,2' })).state === 'done', 'deploy 続く workflow_run は数える');
  let dz = dd([run(1, 'completed', 'success'), run(2, 'in_progress')]);
  assert(dz.state === 'wait' && dz.done === 1 && dz.total === 2, 'deploy 終わっていない run があれば待つ');
  assert(dd([run(1, 'queued')], de(), T0 + MISS * 3).state === 'wait', 'deploy run があれば missing にしない');
  dz = dd([run(2, 'completed', 'success'), run(1, 'completed', 'skipped')]);
  assert(dz.state === 'settling' && dz.ids === '1,2', 'deploy 全部終わった初回は確かめ中');
  dz = dd([run(1, 'completed', 'skipped'), run(2, 'completed', 'success')], de({ settleIds: '1,2' }));
  assert(dz.state === 'done' && dz.runs.length === 2 && !dz.failed.length, 'deploy 同じ顔ぶれで2回終わっていれば done（skipped は成功）');
  assert(dd([run(1, 'completed', 'success'), run(2, 'completed', 'success'), run(3, 'completed', 'success')], de({ settleIds: '1,2' })).state === 'settling', 'deploy 続く run が増えたら確かめ直す');
  dz = dd([run(1, 'completed', 'success'), run(2, 'completed', 'failure')], de({ settleIds: '1,2' }));
  assert(dz.state === 'failed' && dz.failed.length === 1 && dz.failed[0].workflow === 'wf2' && /runs\/2$/.test(dz.failed[0].url), 'deploy 失敗した workflow と URL');
  assert(dd([run(1, 'completed', 'cancelled')], de({ settleIds: '1' })).state === 'failed', 'deploy 取り消しも失敗として知らせる');
  assert(dd([run(1, 'completed', 'success'), run(2, 'in_progress', '', { event: 'workflow_run' })], de({ settleIds: '1', events: ['push'] })).state === 'done', 'deploy --event で絞る');
  assert(dd([run(1, 'completed', 'success', { event: 'workflow_dispatch' })], de({ settleIds: '1', events: ['workflow_dispatch'] })).state === 'done', 'deploy --event で足す');
  dz = dd(null, de(), T0 + 60_000, 'HTTP 502');
  assert(dz.state === 'wait' && dz.error === 'HTTP 502', 'deploy gh の失敗は待つ');
  assert(dd(null, de({ lastOkAt: new Date(T0 + 10_000).toISOString() }), T0 + 10_000 + MISS, 'x').state === 'missing', 'deploy gh の失敗が続けば missing');
  // cos.json を cwd から上へ探す（最上位・サブディレクトリ・両方・COS_DIR 優先）
  const has = (...dirs) => (r) => dirs.includes(r);
  assert(findCosSub('', has('')) === '' && findCosSub('a/b', has()) === '', 'findCosSub 無し・最上位は今と同じ');
  assert(findCosSub('a/b', has('')) === '', 'findCosSub 最上位だけ');
  assert(findCosSub('a/b', has('a')) === 'a' && findCosSub('a', has('a')) === 'a', 'findCosSub サブディレクトリ');
  assert(findCosSub('a/b', has('', 'a')) === 'a' && findCosSub('c', has('', 'a')) === '', 'findCosSub 両方＝近い方');
  assert(findCosSub('a/b/c', has('a', 'a/b')) === 'a/b', 'findCosSub 入れ子');
  assert(stateDirFor('/g', '', null) === '/g/cos', 'stateDirFor 最上位');
  assert(stateDirFor('/g', 'a/b', null) === '/g/cos/sub/a%2Fb', 'stateDirFor サブディレクトリは1段');
  assert(stateDirFor('/g', 'a/archive', null) !== join(stateDirFor('/g', 'a', null), 'archive'), 'stateDirFor 入れ子が archive/ とぶつからない');
  assert(stateDirFor('/g', 'a', '/x/y') === '/x/y' && stateDirFor('/g', '', '/x/y') === '/x/y', 'stateDirFor COS_DIR 優先');
  // 一時リポジトリで locate を通しで（git の最上位・サブディレクトリ・worktree の中）
  const tmp = realpathSync(execFileSync('mktemp', ['-d', join(process.env.TMPDIR || '/tmp', 'cos-selftest.XXXXXX')], { encoding: 'utf8' }).trim());
  try {
    const g = (...a) => execFileSync('git', a, { cwd: tmp, stdio: 'ignore' });
    g('init', '-q');
    mkdirSync(join(tmp, 'app', 'src', '.claude'), { recursive: true });
    mkdirSync(join(tmp, 'other'), { recursive: true });
    const common = join(tmp, '.git');
    let l = locate(join(tmp, 'app', 'src'), null);
    assert(l.sub === '' && l.dir === join(common, 'cos') && l.root === tmp, `locate cos.json 無し: ${JSON.stringify(l)}`);
    mkdirSync(join(tmp, '.claude'));
    writeFileSync(join(tmp, '.claude', 'cos.json'), '{}');
    l = locate(join(tmp, 'app', 'src'), null);
    assert(l.sub === '' && l.dir === join(common, 'cos'), 'locate 最上位の cos.json');
    mkdirSync(join(tmp, 'app', '.claude'));
    writeFileSync(join(tmp, 'app', '.claude', 'cos.json'), '{}');
    l = locate(join(tmp, 'app', 'src'), null);
    assert(l.sub === 'app' && l.root === join(tmp, 'app') && l.dir === join(common, 'cos', 'sub', 'app'), `locate 両方＝サブディレクトリ: ${JSON.stringify(l)}`);
    l = locate(join(tmp, 'other'), null);
    assert(l.sub === '' && l.dir === join(common, 'cos'), 'locate 別のサブディレクトリは最上位');
    assert(locate(join(tmp, 'app'), join(tmp, 'x')).dir === join(tmp, 'x'), 'locate COS_DIR 優先');
    // 作業セッションの worktree の中（サブディレクトリに cos.json がコミットされている）でも同じ台帳
    g('add', '-A');
    g('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'x');
    g('worktree', 'add', '-q', '--detach', join(tmp, '.claude', 'worktrees', 'w'));
    l = locate(join(tmp, '.claude', 'worktrees', 'w', 'app'), null);
    assert(l.sub === 'app' && realpathSync(l.common) === realpathSync(common) && l.dir === join(l.common, 'cos', 'sub', 'app'), `locate worktree の中: ${JSON.stringify(l)}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  // cos answer の判定
  {
    const P = [{ id: 'A1', question: 'q1' }, { id: 'A2', question: 'q2' }];
    assert(answerHookDecision('ただの張り直し', P) === null, 'answer: 報告でないターンは止めない');
    assert(answerHookDecision('x\n**読んでほしい回答**\n1. [A1] q1\n2. [A2] q2', P) === null, 'answer: 「読んでほしい回答」に全部あれば通す');
    const r = answerHookDecision('[A2] 本文で触れた\n**読んでほしい回答**\n1. [A1] q1', P);
    assert(r && r.includes('[A2]') && !r.includes('[A1] q1'), 'answer: 一覧に無いものだけ挙げる');
    assert(answerHookDecision('返事を待っているもの', []) === null, 'answer: 未確認0件は止めない');
    const old = answerHookDecision('x\n## 返事を待っているもの\n1. [A1] q1\n2. [A2] q2', P);
    assert(old && old.includes('[A1]') && old.includes('[A2]') && old.includes('読んでほしい回答') && old.includes('には入れません'), `answer: 返事待ちに並べただけでは通さない（読んでほしい回答へ）: ${old}`);
    assert(answerHookDecision('## 読んでほしい回答\n- [A1] q1\n\n## 返事を待っているもの\n- [A2] q2', P)?.includes('[A2]'), 'answer: 読んでほしい回答の節は次の見出しで終わる');
    assert(answerHookDecision('## 読んでほしい回答（2件）\n- [A1] q1\n- [A2] q2\n\n## 返事を待っているもの\n- なし', P) === null, 'answer: 件数付きの見出しも読む');
    assert(answerHookDecision('## 返事を待っているもの\n- なし\n\n**読んでほしい回答**\n\n**[A1]** q1\n答え: x\n\n**[A2]** q2', P) === null, 'answer: 太字の段落で並べても数える');
    assert(answerHookDecision('[A1] と [A2] は「読んでほしい回答」に載せました', P) === null, 'answer: 見出しの無いターンは止めない');
    assert(sectionText('## 読んでほしい回答\n- a\n### 次\n- b\n**読んでほしい回答**\n- c', ANSWER_HEADING) === '- a\n- c', 'answer: 節は見出しごとに読み、つなぐ');
    assert(answerHookDecision('**読んでほしい回答**\n- なし\n\n**メモ**\n[A1] [A2] は後で', P) !== null, 'answer: 太字だけの別の見出しで節は終わる');
    assert(answerHookDecision('**読んでほしい回答**\n**[A1] q1**\n**2. [A2] q2**', P) === null, 'answer: 番号か [ で始まる太字の行は項目として読む');
    for (const h of ['**返事を待っているもの：**', '### 📌 返事を待っているもの', '**返事を待っているもの**：']) {
      assert(answerHookDecision(`${h}\n- 設計 A/B`, P) !== null, `answer: 見出しの書き方 ${h} でも報告とみなす`);
    }
    assert(answerHookDecision('## 返事を待っているもの\n- 設計\n\n**読んでほしい回答：**\n- [A1] q1\n- [A2] q2', P) === null, 'answer: 「：」を太字の中に入れた見出しも読む');
    assert(answerHookDecision(['## 読んでほしい回答\n- [A1] q1\n- [A2] q2', '## 返事を待っているもの\n- 設計'], P) !== null, 'answer: 前の文に並べても、最後の報告から落ちたら止める');
    assert(answerHookDecision(['## 読んでほしい回答\n- [A1] q1\n- [A2] q2', 'cos watch を張り直しました'], P) === null, 'answer: 最後の文が報告でなければ、最後の報告を見る');
    const lines = [
      JSON.stringify({ type: 'user', message: { content: '前の質問' } }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '古い' }] } }),
      JSON.stringify({ type: 'user', message: { content: '新しい質問' } }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'A' }] } }),
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'B' }] } }),
    ];
    assert(lastTurnAssistantText(lines) === 'A\nB', 'answer: 最後のターンの文だけ');
  }
  // 「返事を待っているもの」の作業中の項目
  {
    const lb = (id) => id === 'blive0001';
    const M = ['fix-login'];
    const D = (t) => pendingHookDecision(t, lb, M);
    const r = D('報告です。\n\n## 返事を待っているもの\n\n1. **ログイン直し:** fix-login で直しています。\n2. **設計:** A か B か（推奨 A）\n\n## 読んでほしい回答\n- [A1] fix-login の件');
    assert(r && r.includes('ログイン直し') && r.includes('fix-login が動いています') && !r.includes('設計') && r.includes('進めているもの'), `pending: 作業中の作業セッションの ID がある項目だけ止める: ${r}`);
    assert(D('## 返事を待っているもの\n\n**86. 確認**\n見守り（blive0001）が動いています。\n\n**87. 設計**\nA か B か') ?.includes('86. 確認'), 'pending: 太字で始まる項目の続きの行の、動いている裏の ID で止める');
    assert(D('## 返事を待っているもの\n- 見守り（bdead0001）は終わりました。マージしてよいですか') === null, 'pending: 終わった裏の ID は止めない');
    assert(D('## 返事を待っているもの\n- **設計:** A か B か\n- **PR #12:** マージしてよいですか') === null, 'pending: ユーザーへの質問だけなら通る');
    assert(D('## 返事を待っているもの\n- **設計:** fix-login-2 の件') === null && D('## 返事を待っているもの\n- **設計:** prefix-login の件') === null, 'pending: ID の一部が重なるだけでは止めない');
    assert(D('## 進めているもの\n- fix-login が直しています\n\n## 返事を待っているもの\n- **設計:** A か B か') === null, 'pending: 進めているものの節は見ない');
    assert(D('fix-login は返事を待っているもので伝えます') === null, 'pending: 見出しの無い文は見ない');
    assert(pendingHookDecision('## 返事を待っているもの\n- fix-login の質問: A か B か', lb, []) === null, 'pending: 質問中の作業セッション（moving に無い）の質問は返事待ちに載せてよい');
    assert(D('## 返事を待っているもの\n- **設計:** A か B か\n\ncos watch を張り直しました（blive0001）') === null, 'pending: 空行のあとの段落は項目に入れない');
    assert(D('## 返事を待っているもの\n- **設計:** A か B か\n\n**補足**\nfix-login は作業中') === null, 'pending: 太字だけの別の見出しで一覧は終わる');
    assert(D('## 返事を待っているもの\n- **設計:** A か B か\n\n  fix-login の結果しだい') !== null, 'pending: 空行のあとでも字下げした行は項目の続き');
    const led = { workers: {
      run: { id: 'run', state: 'running' }, q: { id: 'q', state: 'running' }, done: { id: 'done', state: 'running' },
      sb: { id: 'sb', state: 'start-blocked' }, st: { id: 'st', state: 'starting' }, cl: { id: 'cl', state: 'closed' }, x: null,
      bl: { id: 'bl', state: 'running', lastSeen: { status: 'blocked', seq: 2 } },
    } };
    const mv = movingWorkerIds(led, (w) => ({ q: '質問', done: '完了', st: '着手前' })[w.id] ?? '進行中');
    assert(JSON.stringify(mv) === '["run","st"]', `pending: 作業中の作業セッションだけ ${mv}`);
    assert(movingWorkerIds(null, () => null).length === 0, 'pending: 台帳が空');
  }
  // 「進めているもの」の印の判定
  {
    const live = new Set(['bd20j5n0z', 'bk3m9q2xa']);
    const isLive = (id) => live.has(id);
    const W = ['dep-fix'];
    const D = (t) => progressHookDecision(t, isLive, W);
    const failed = '- **app@2026-01-01.1:** 一覧画面の表示を、これから確かめます。';
    const r = D(`PR をマージしました。\n\n## 進めているもの\n\n${failed}\n- **PR #123:** CI が走っています。\n\n## 返事を待っているもの\n\n**86. 設計**`);
    assert(r && r.includes('一覧画面') && !r.includes('PR #123') && r.includes('受け箱に出す') && r.includes('誤解'), `progress: 印の無い項目だけを引用し、直し方と理由を書く: ${r}`);
    for (const good of [
      '- **端末の見守り:** 5分ごとに確認しています（bd20j5n0z）。',
      '- **Dependabot（dep-fix）:** 作業セッションが直しています。',
      '- **dep-fix**: 作業セッションが直しています。',
      '- **PR #123:** CI が走っています。',
      '- **先方への依頼:** 〇〇さんから先方に頼んでいただいています。',
      '- **確認:** 甲々さんの返事を待っています。',
    ]) assert(D(`## 進めているもの\n\n${good}`) === null, `progress: 印があれば通る: ${good}`);
    for (const bad of [
      '- **端末の見守り:** 確認しています（b0b8dj5bs）。',
      '- **端末の見守り:** 確認しています（bzzzzzzzz）。',
      '- **old-work:** 作業セッションが直しています。',
      '- **dep-fixer:** 作業セッションが直しています。',
      '- **画面:** ユーザーに見せる画面を確かめます。',
      '- **cos-chief.md の PR:** まだ作っていません。',
    ]) assert(D(`## 進めているもの\n\n${bad}`) !== null, `progress: 印にならないものは止める: ${bad}`);
    assert(D('**進めているもの**\n- **PR #123:** CI が走っています。\n  - 子の行: 通ったらマージを聞きます\n- **リリースの確認**\n  - 子の行: 見守りは bd20j5n0z で動いています') === null, 'progress: 太字の見出しでも読み、子の行の印も数える');
    assert(D('## 進めているもの\n\n- **PR #123:** CI が走っています。\n次の段落: これは項目ではありません。\n- 段落のあとの箇条書きは別の一覧') === null, 'progress: 箇条書きでない段落で一覧は終わる');
    assert(D('## 進めているもの（2件）\n\n- **PR #123:** CI が走っています。\n- **一覧:** これから確かめます。') !== null, 'progress: 見出しに件数が付いていても読む');
    assert(D(`## 進めているもの\n\n- **PR #123:** CI が走っています。\n\n## 進めているもの\n\n${failed}`) !== null, 'progress: 見出しが2回あれば2つ目も読む');
    assert(D('PR をマージしました。一覧画面はこれから確かめます。') === null, 'progress: 見出しが無ければ通る');
    assert(D('1. 進めているもの は下のとおり') === null, 'progress: 見出しでない行の「進めているもの」は読まない');
    assert(progressItems('### 進めているもの：\n1. a #1\n2) b').length === 2, 'progress: 番号付きの箇条書きと「：」付きの見出し');
    // ユーザーの番の項目は、ほかの印があっても止めて、受け箱へ案内する（例は架空）
    for (const bad of [
      '- **nightly-job:** ユーザーが流すのを待っています。',
      '- **PR #123 の本番 apply:** ユーザーが ! で実行するか、会話で「apply して」と書いてもらうのを待っています',
      '- **見張り:** cos watch（bd20j5n0z）は動いています。通知の見張りは、パスワード管理を開いてもらえれば張り直します。',
      '- **設定の切り替え（dep-fix）:** ユーザーの判断待ち',
      '- **鍵の更新:** ログインしてもらえたら続けます。',
      '- **移行:** `! make migrate` で実行してください（bd20j5n0z）',
      '- **公開:** あなたが OK を出したら進めます。',
      '- **画面の確認:** ユーザーに見てもらってから #123 をマージします',
      '- **料金の確認:** ご判断をいただき次第、進めます。',
    ]) {
      const r2 = D(`## 進めているもの\n\n${bad}`);
      assert(r2 && r2.includes('ユーザーの番') && r2.includes('cos todo') && r2.includes('cos ask') && r2.includes('消して') && !r2.includes('印が無い'), `progress: ユーザーの番は止めて受け箱へ案内する: ${bad} → ${r2}`);
    }
    for (const good of [
      '- **先方への依頼:** 〇〇さんに見てもらうのを待っています。',
      '- **契約:** 先方のご確認をいただき次第、進めます（#123）。',
      '- **レビュー:** 甲々さんから返事待ち。',
      '- **不具合（dep-fix）:** ユーザーが報告した不具合を作業セッションが直しています。',
      '- **通知（bd20j5n0z）:** ユーザー向けの通知を送る準備をしています。',
      '- **PR #123:** CI が走っています。',
    ]) assert(D(`## 進めているもの\n\n${good}`) === null, `progress: ユーザー以外を待つ項目・ユーザーの語が出るだけの項目は通す: ${good}`);
    assert(userTurnPhrase('ユーザーさんが流すのを待っています') && !hasProgressAnchor('ユーザーさんから返事待ち', () => false, []), 'progress: 「ユーザーさん」はユーザー本人');
    // 受け箱に未対応で出ている項目の id があれば通す。無い・済んだ id なら止める
    {
      const open = new Set(['20261126-1332-main-a3f']);
      const DI = (t) => progressHookDecision(t, isLive, W, (id) => open.has(id));
      assert(DI('## 進めているもの\n- **本番 apply:** 受け箱 20261126-1332-main-a3f の返事待ち') === null, 'progress: 受け箱の未対応の項目の id は通す');
      assert(DI('## 進めているもの\n- **本番 apply:** ユーザーが実行するのを待っています（受け箱 20261126-1332-main-a3f）') === null, 'progress: 受け箱にあるユーザーの番は通す');
      const r3 = DI('## 進めているもの\n- **本番 apply:** ユーザーが実行するのを待っています（受け箱 20261126-1200-main-0bc）');
      assert(r3 && r3.includes('ユーザーの番') && r3.includes('20261126-1200-main-0bc は、未対応の項目として見つかりません'), `progress: 受け箱に無い id では通さない: ${r3}`);
      const r4 = DI('## 進めているもの\n- **本番 apply:** 受け箱 20261126-1200-main-0bc の返事待ち');
      assert(r4 && r4.includes('印が無い') && r4.includes('見つかりません'), `progress: 済んだ受け箱の id だけでは印にならない: ${r4}`);
      assert(D('## 進めているもの\n- **本番 apply:** 受け箱 20261126-1332-main-a3f の返事待ち') !== null, 'progress: 受け箱が読めなければ id では通さない');
      const both2 = DI('## 進めているもの\n- **鍵:** 開いてもらえれば張り直します。\n- **一覧:** これから確かめます。');
      assert(both2 && both2.includes('ユーザーの番') && both2.includes('印が無い') && both2.indexOf('開いてもらえれば') < both2.indexOf('一覧'), `progress: 2種類の理由を分けて書く: ${both2}`);
    }
    // 裏のコマンドの出力の読み方（動いている／終わった／止めた／無い）
    const tmp = join(homedir(), '.cache', `cos-selftest-${process.pid}`);
    try {
      mkdirSync(join(tmp, 'tasks'), { recursive: true });
      writeFileSync(join(tmp, 'tasks', 'bd20j5n0z.output'), 'watching...\n');
      writeFileSync(join(tmp, 'tasks', 'b0b8dj5bs.output'), 'done\n[exited with code 0]\n');
      writeFileSync(join(tmp, 'tasks', 'bk1lled00.output'), 'watching...\n[killed]\n');
      const lb = liveBgIn([join(tmp, 'nope'), join(tmp, 'tasks')]);
      assert(lb('bd20j5n0z') && !lb('b0b8dj5bs') && !lb('bk1lled00') && !lb('bzzzzzzzz'), 'progress: 裏のコマンドの生死');
      assert(liveBgIn([join(tmp, 'tasks')], 0)('bd20j5n0z'), 'progress: 今のプロセスの起動より後に作られた出力は動いている');
      assert(!liveBgIn([join(tmp, 'tasks')], Date.now() + 60_000)('bd20j5n0z'), 'progress: 今のプロセスの起動より前に作られた出力は（resume の前に死んだもの）動いていない');
      assert(progressHookDecision('## 進めているもの\n- 見守り（bk1lled00）', lb, []) !== null, 'progress: 止めた裏の ID は印にならない');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
    // 会話ログから、ターンの最後の文だけを読む（途中の文・前のターンの一覧は見ない）
    const lines = [
      JSON.stringify({ type: 'user', message: { content: '前のターン' } }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '## 進めているもの\n\n- 前のターンの印の無い項目' }] } }),
      JSON.stringify({ type: 'user', message: { content: 'もう3時間くらいやってませんか？' } }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '途中のテキスト' }, { type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } }),
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } }),
      JSON.stringify({ type: 'user', message: { content: '<system-reminder>差し込み</system-reminder>' } }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: {} }] } }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '最後の報告' }] } }),
    ];
    const ts = lastTurnAssistantTexts(lines);
    assert(ts.length === 2 && ts[1] === '最後の報告', `progress: ターンの最後の文: ${JSON.stringify(ts)}`);
    // 生死は最後の行だけで見る（途中に子の「exited with code」があっても動いている）
    {
      const tmp2 = join(homedir(), '.cache', `cos-selftest-b-${process.pid}`);
      try {
        mkdirSync(join(tmp2, 'tasks'), { recursive: true });
        writeFileSync(join(tmp2, 'tasks', 'bloop0001.output'), 'child [exited with code 1]\n[exited with code 1]\nretrying...\n');
        writeFileSync(join(tmp2, 'tasks', 'bneg00001.output'), 'x\n[exited with code -1]\n');
        const lb2 = liveBgIn([join(tmp2, 'tasks')]);
        assert(lb2('bloop0001') && !lb2('bneg00001'), 'progress: 生死は最後の行だけで見る');
        // 出力の置き場所: <CLAUDE_CODE_TMPDIR>/claude-<uid>/<会話ログの親ディレクトリ名>/<session>/tasks、無ければセッションで探す
        const env = { CLAUDE_CODE_TMPDIR: tmp2 };
        mkdirSync(join(tmp2, 'claude-7', 'proj', 's1', 'tasks'), { recursive: true });
        mkdirSync(join(tmp2, 'claude-7', 'other', 's2', 'tasks'), { recursive: true });
        const d1 = bgTasksDirs('/x/projects/proj/s1.jsonl', 's1', env, 7);
        assert(d1.length === 1 && d1[0] === join(tmp2, 'claude-7', 'proj', 's1', 'tasks'), `progress: tasks の置き場所 ${d1}`);
        const d2 = bgTasksDirs('/x/projects/proj/s2.jsonl', 's2', env, 7);
        assert(d2.length === 1 && d2[0] === join(tmp2, 'claude-7', 'other', 's2', 'tasks'), `progress: プロジェクト名が違ってもセッションで探す ${d2}`);
        assert(bgTasksDirs('/x/p/s9.jsonl', 's9', env, 7).length === 0 && bgTasksDirs('/x/p/s1.jsonl', 's1', env, 8).length === 0, 'progress: 無ければ空');
      } finally {
        rmSync(tmp2, { recursive: true, force: true });
      }
    }
    // 台帳のうち閉じていないものだけ
    const ow = openWorkerIds({ workers: { a: { id: 'a', state: 'running' }, b: { id: 'b', state: 'closed' }, c: { state: 'idle' }, d: null } });
    assert(JSON.stringify(ow) === '["a","c","d"]', `progress: 閉じた作業セッションは外す ${ow}`);
    assert(openWorkerIds(null).length === 0 && openWorkerIds({}).length === 0, 'progress: 台帳が空');
    // Stop フックの配線
    {
      const CHIEF = { COS_CHIEF: '1' };
      const T = ['途中', '## 進めているもの\n- **確認:** これから。'];
      const base = { env: CHIEF, input: {}, texts: T, pending: [], isLiveBg: () => false, workers: [] };
      const S = (o) => stopHookDecision({ ...base, ...o });
      assert(S({})?.includes('印が無い'), 'stop: CoS では印の検査をする');
      assert(S({ env: {} }) === null, 'stop: COS_CHIEF が無ければ印の検査はしない');
      assert(S({ env: { COS_CHIEF: '1', COS_WORKER_ID: 'x' } }) === null, 'stop: 作業セッションでは印の検査はしない');
      assert(S({ input: { stop_hook_active: true } }) === null, 'stop: stop_hook_active なら止めない');
      assert(S({ texts: ['## 進めているもの\n- **確認:** これから。', '最後の報告（一覧なし）'] }) === null, 'stop: 印の検査は最後の文だけ');
      assert(S({ isLiveBg: null }) === null && S({ workers: null }) === null, 'stop: 材料が読めなければ印の検査は飛ばす');
      const UT = ['## 進めているもの\n- **apply:** ユーザーが実行するのを待っています（20261126-1332-main-a3f）'];
      assert(S({ texts: UT })?.includes('ユーザーの番') && S({ texts: UT, isOpenInbox: (id) => id === '20261126-1332-main-a3f' }) === null, 'stop: 受け箱の id を確かめる関数を渡す');
      const P = [{ id: 'A1', question: 'q1' }];
      const both = S({ texts: ['[A1] 本文で触れた', '## 進めているもの\n- **確認:** これから。\n\n## 返事を待っているもの\n- なし'], pending: P });
      assert(both && both.includes('[A1] q1') && both.includes('印が無い') && both.split('1回だけ止めます').length === 2, `stop: 2つの理由は1つにまとめる ${both}`);
      assert(S({ env: {}, pending: P, texts: ['返事を待っているもの\n- なし'] })?.includes('[A1]'), 'stop: 回答の検査は COS_CHIEF に関係なく今までどおり');
      assert(S({ env: {}, pending: null, texts: ['返事を待っているもの'] }) === null, 'stop: 回答が読めなければ回答の検査は飛ばす');
      const PT = ['## 返事を待っているもの\n- **直し:** w1 が作業中'];
      assert(S({ texts: PT, moving: ['w1'] })?.includes('作業中の項目'), 'stop: CoS では返事待ちの作業中の項目を止める');
      assert(S({ texts: PT, moving: ['w1'], env: {} }) === null && S({ texts: PT, moving: ['w1'], env: { COS_CHIEF: '1', COS_WORKER_ID: 'x' } }) === null, 'stop: CoS 以外では返事待ちの検査はしない');
      assert(S({ texts: PT, moving: null }) === null && S({ texts: PT, moving: ['w1'], isLiveBg: null }) === null, 'stop: 材料が読めなければ返事待ちの検査は飛ばす');
      assert(S({ texts: [PT[0], '最後の報告（一覧なし）'], moving: ['w1'] }) === null, 'stop: 返事待ちの検査は最後の文だけ');
      const three = S({ texts: ['## 進めているもの\n- **確認:** これから。\n\n## 返事を待っているもの\n- **直し:** w1 が作業中'], moving: ['w1'], pending: P });
      assert(three && three.includes('[A1] q1') && three.includes('印が無い') && three.includes('作業中の項目') && three.split('1回だけ止めます').length === 2, `stop: 3つの理由は1つにまとめる ${three}`);
    }
    // 2つの検査の理由は1つにまとめる
    assert(stopHookReason(null, null) === null, 'stop: どちらも無ければ通す');
    assert(stopHookReason('A', null) === 'A' && stopHookReason(null, 'B') === 'B', 'stop: 片方だけ');
    assert(stopHookReason('A', 'B') === 'A\n\nB', 'stop: 両方は1つにまとめる');
  }
  // 期日の来た確認（todoFiles）
  {
    assert(todoDueDay('- [ ] **11/22 16:30 以降: 定時実行を確かめる**: 本文', '2026-11-22') === '2026-11-22', 'todo: 時刻付き');
    assert(todoDueDay('- [ ] **2026-11-22 の確認**', '2025-06-01') === '2026-11-22', 'todo: 年付きは年を使う');
    assert(todoDueDay('- [ ] **11/21(金) 以降**: x', '2026-11-22') === '2026-11-21', 'todo: 曜日付き');
    assert(todoDueDay('- [ ] **11/6〜 リリース後**: x', '2026-11-22') === '2026-11-06', 'todo: 一桁と〜');
    assert(todoDueDay('- [ ] **PR #1 の残り**: 11/22 に見る', '2026-11-22') === null, 'todo: 太字の外の日付は読まない');
    assert(todoDueDay('- [ ] **問い合わせ: 本番化は 11/4 済み**', '2026-11-22') === null, 'todo: 太字の途中の日付（経緯）は読まない');
    assert(todoDueDay('- [ ] ** 11/22: 空白から**', '2026-11-22') === '2026-11-22', 'todo: 太字の頭の空白は飛ばす');
    assert(todoDueDay('- [ ] **10/29〜11/5 の平日**', '2026-11-22') === '2026-10-29', 'todo: 範囲は始まりの日');
    assert(todoDueDay('- [ ] **12:30 に見る**', '2026-11-22') === null, 'todo: 時刻だけは日付にしない');
    assert(todoDueDay('- [x] **11/22: 済み**', '2026-11-22') === null, 'todo: 完了の行は出さない');
    assert(todoDueDay('- [ ] 11/22 の確認（太字なし）', '2026-11-22') === null, 'todo: 頭に太字が無ければ読まない');
    assert(todoDueDay('- [ ] **11月初め: 請求を見る**', '2026-11-22') === null, 'todo: 読めない日付は出さない');
    assert(todoDueDay('- [ ] **13/40 の何か**', '2026-11-22') === null, 'todo: ありえない日付は出さない');
    assert(todoDueDay('- [ ] **1/2/3 の比率**', '2026-11-22') === null, 'todo: 分数の並びは日付にしない');
    assert(todoDueDay('  - [ ] **12/1: 子の行**', '2026-11-22') === '2026-12-01', 'todo: 字下げした行も読む');
    const text = [
      '# TODO',
      '- [ ] **11/22 16:30 以降: 今日の確認**: 本文',
      '- [ ] **11/21: きのうの確認**',
      '- [ ] **11/23: あしたの確認**',
      '- [ ] **2025-12-31: 去年の確認**',
      '- [x] **11/22: 済んだ確認**',
      '- [ ] 期日の無い作業',
    ].join('\n');
    const due = dueTodos(text, '2026-11-22');
    assert(due.length === 3 && due[0].includes('今日') && due[1].includes('きのう') && due[2].includes('去年'), `todo: 今日と過去だけ ${JSON.stringify(due)}`);
    // 年の境目
    assert(todoDueDay('- [ ] **12/30: 年末の確認**', '2027-01-02') === '2026-12-30', 'todo: 1月に読む12月は去年');
    assert(todoDueDay('- [ ] **1/5: 年明けの確認**', '2026-12-20') === '2027-01-05', 'todo: 12月に読む1月は来年');
    assert(todoDueDay('- [ ] **5/1: 春の確認**', '2026-11-22') === '2026-05-01' && todoDueDay('- [ ] **2/1: x**', '2026-11-22') === '2026-02-01', 'todo: 期日を大きく過ぎた古い約束も今年（消さない）');
    assert(dueTodos('- [ ] **12/30: 年末**\n- [ ] **1/5: 年明け**', '2027-01-02').join() === '- [ ] **12/30: 年末**', 'todo: 年をまたいでも過ぎたものは出し、先のものは出さない');
    assert(dueTodos('- [ ] **1/5: 年明け**', '2026-12-20').length === 0, 'todo: 12月に来年1月の確認は出さない');
    // 文脈に戻す行（設定・読めないファイル・件数の上限）
    const files = { '/r/a.md': '- [ ] **11/22: 今日**\n- [ ] **11/30: 先**', '/h/b.md': Array.from({ length: 25 }, (_, i) => `- [ ] **11/${i + 1}: 確認${i + 1}**`).join('\n') };
    const read = (f) => { if (!(f in files)) { const e = new Error('nope'); e.code = 'ENOENT'; throw e; } return files[f]; };
    const N = (fs) => dueTodoNotesFrom(fs, { root: '/r', home: '/h', today: '2026-11-22', read });
    assert(N(undefined).length === 0 && N([]).length === 0 && N('a.md').length === 0, 'todo: 設定が無い・空なら出さない');
    const n1 = N(['a.md', 'x.md']);
    assert(n1.length === 3 && n1[0].startsWith('期日の来た確認') && n1[1].includes('今日') && n1[1].includes('/r/a.md') && n1[2].includes('TODO が読めません') && n1[2].includes('ENOENT'), `todo: 読めないファイルは知らせる ${JSON.stringify(n1)}`);
    assert(N(['x.md'])[1]?.includes('TODO が読めません'), 'todo: 読めないファイルだけでも知らせる');
    assert(N(['a.md'].slice(0, 0).concat(['/r/a.md'])).length === 2, 'todo: 絶対パス');
    const n2 = N(['~/b.md']);
    assert(n2.length === 22 && n2[21] === '  ほか 2 件（ファイルを読む）' && n2[1].includes('確認22'), `todo: 20 件を超えたら切る ${n2.length}`);
    assert(N(['/r/none.md'].slice(1)).length === 0, 'todo: 空');
    const order = dueTodos('- [ ] **11/1: 古い**\n- [ ] **11/22: 今日**', '2026-11-22');
    assert(order[0].includes('今日') && order[1].includes('古い'), 'todo: 今日が期日のものを先に');
    assert(dueTodos(`- [ ] **11/22: ${'あ'.repeat(300)}**`, '2026-11-22')[0].length === 201, 'todo: 長い行は切る');
    assert(dueTodos('', '2026-11-22').length === 0, 'todo: 空');
    // 期日の種類（todofile.mjs の dueKind と同じ）: 起きた日は出さない・着手日の来たものは出す・まだ先の着手日は出さない
    assert(todoDueDay('- [ ] **11/4 見つかった: 表示の崩れ**', '2026-11-22') === null && todoDueDay('- [ ] **11/9 確認済み: 古い通知**', '2026-11-22') === null, 'todo: 起きた日は期日にしない');
    const kinds = dueTodos([
      '- [ ] **11/4 見つかった: 表示の崩れ**',
      '- [ ] **11/6〜 公開後: 様子を見る**',
      '- [ ] **11/20 以降: 古い設定を消す**',
      '- [ ] **11/22 以降: 今日から**',
      '- [ ] **11/25 以降: まだ先**',
      '- [ ] **11/21 まで: 書類**',
      '- [ ] **いつでも: 机**',
    ].join('\n'), '2026-11-22');
    assert(kinds.join('|') === '- [ ] **11/22 以降: 今日から**|- [ ] **11/6〜 公開後: 様子を見る**|- [ ] **11/20 以降: 古い設定を消す**|- [ ] **11/21 まで: 書類**', `todo: 起きた日・先の着手日・いつでもは出さず、着手日の来たものと締切を過ぎたものを出す ${JSON.stringify(kinds)}`);
    assert(resolveTodoPath('~/m/todo.md', '/r', '/h') === '/h/m/todo.md' && resolveTodoPath('/a/t.md', '/r', '/h') === '/a/t.md'
      && resolveTodoPath('memo/t.md', '/r', '/h') === '/r/memo/t.md', 'todo: パスの解決');
  }
  {
    // askCategories: 書いていなければ今までどおり。書いてあれば --category が一覧のどれかのときだけ通す。
    assert(askCategoryError([], undefined) === null && askCategoryError(undefined, 'x') === null, 'ask: askCategories が無ければ --category 無しで通る');
    const cats = ['irreversible', 'external'];
    assert(askCategoryError(cats, 'external') === null, 'ask: 一覧にある --category は通る');
    const none = askCategoryError(cats, undefined);
    assert(none && none.includes('--category がありません') && none.includes('戻せる判断は CoS が決めて「決めたこと」で報告する'), 'ask: --category が無ければ止める');
    assert(askCategoryError(cats, true)?.includes('--category がありません'), 'ask: --category に値が無ければ止める');
    const bad = askCategoryError(cats, 'naming');
    assert(bad && bad.includes('naming は cos.json の askCategories にありません') && bad.includes('irreversible・external'), 'ask: 一覧に無い --category は止める');
    // cos spawn の注意: この CoS の分だけで数える。
    const it = (kind, dir, status = 'open') => ({ kind, status, chief: { dir } });
    const others = Array.from({ length: 12 }, () => it('ask', '/nonexistent/other'));
    assert(spawnInboxNotice(others, '/nonexistent/me', 10) === null, 'spawn: ほかの CoS の返事待ちだけなら注意しない');
    const mineItems = [...others, it('ask', '/nonexistent/me'), it('review', '/nonexistent/me'), it('todo', '/nonexistent/me'), it('tell', '/nonexistent/me'), it('ask', '/nonexistent/me', 'answered')];
    assert(spawnInboxNotice(mineItems, '/nonexistent/me', 3) === null, 'spawn: この CoS の返事待ちが上限ちょうどなら注意しない（読むだけ・済みは数えない）');
    const note = spawnInboxNotice(mineItems, '/nonexistent/me', 2);
    assert(note && note.includes('この CoS の返事待ち') && note.includes('3 件') && note.includes('上限 2'), 'spawn: この CoS の返事待ちが上限を超えたら注意する');
    assert(spawnInboxNotice(mineItems, '/nonexistent/me', 0) === null, 'spawn: inboxMaxOpen 0 なら見ない');
  }
  console.log('cos self-test: ok');
}

const HELP = `cos — chief of staff の作業セッション管理（herdr）
  cos spawn <ID> --brief <file> --label <短い名前> [--title T] [--model M] [--kind claude] [--base REF] [--repo <名前|パス>] [--no-worktree] [--no-setup] [--setup] [--force] [--reply-to <指示の id>] [--issue <リスト>:<ref> | --reactive "<理由>"] [--success "<成功の条件>" [--check-on <日付>]] [-- 引数]
                                            --issue / --reactive: cos.json に issueLists がある CoS ではどちらかが要る（能動的な仕事は課題に紐づける。無ければ立てずに終了コード 1）
                                            --success / --check-on: 何がどう変われば成功か・確かめる日（YYYY-MM-DD。省くと 7 日後）。cos.json の requireSuccess: true の CoS では --success が要る（確かめない依頼は "none:<理由>"。無ければ立てずに終了コード 1）
                                            --repo: 作業ツリーを別のリポジトリに作る（台帳はこのリポジトリ・cos.json の repos で名前を付けられる）
  cos rename <ID> <短い名前>                サイドバーの名前を付け直す
  cos direct <ID> [--off]                   ユーザーがその作業セッションと直接やり取り中の印（cos status に「直接」）。印のあいだ cos watch は
                                            ターンの終わり（done・idle、報告書が質問でも）と API のエラーの無い stalled を出さず、時間切れの本数に数えず、
                                            完了のままの自動の確認依頼・自動の片付けもしない。blocked・gone・API のエラーは今までどおり出す。--off で外す・cos close で消える
  cos outcome <ID> worked|failed|unknown "<何を見てそう言えるか>"
                                            成功の条件（cos spawn --success）を確かめた結果を台帳に残す（片付けた依頼にも書ける・書き直せる）。確かめる日を過ぎて結果が無ければ cos watch が check-due を1日1回出す
  cos send <ID> (<text> | --file <file> | --first) [--seen]   作業中の相手には画面を出して止まる（見たら --seen）
  cos watch [--timeout 秒] [--interval 秒]     出来事か振り返りの期限まで待つ（作業セッション0本でも待つ・CoS は裏で走らせる・CoS ごとに1本だけ・--timeout の既定は0本なら 10800・いれば 3000）
  cos watch --stream [--interval 秒]         終わらずに、CoS を起こすたびに1行の JSON（{stream, events, text}）を出し続ける（cos-watch の mod が子プロセスとして読む・時間切れなし）
                                            cos.json の periodic があれば、時間帯の中で everyMin を過ぎたら periodic を出す（時間帯の外で起動したら、既定の時間切れを次に時間帯に入る時刻までに縮める）
  cos deploy-watch <repo> <sha> [--workflow W] [--label 名前] [--event E,...]
                                            push のあとに打つ（--event の既定は push,workflow_run）。そのコミットの workflow run を cos watch が見て deploy-done / deploy-failed / deploy-missing を出す
                                            repo は owner/name・cos.json の repos の名前・手元のパス。sha は手元のパスならブランチ名・HEAD も可
  cos deploy-watch --cancel <ID>            デプロイの見張りをやめる（ID は cos status に出る）
  cos status [--all] [--json]               一覧（報告書が「完了」のまま staleDoneHours 以上の作業セッションに「取り込み待ち」を添える）
  cos report <ID>
  cos read <ID> [--lines N]
  cos check <ID>                            取り込み前の機械検査（報告書の状態と検証の記録・他のセッションのコミット・土台の遅れ）。PR を作る前に打つ
  cos land <ID>                             完了した作業セッションのブランチを HEAD に取り込む（HEAD を含まなければ作業セッションの worktree で載せ直してから ff。衝突したら戻して終了コード 1）
  cos close <ID> [--force] [--keep-branch] [--carried "<移した先>"]  （報告書にユーザーの番か期日のある行が残っていれば、--carried が無いと止まる。先に cos check の結果を出す。警告があっても止めない。HEAD にマージされていなくても push 済みなら片付ける。マージ済みか push 済みで未コミット無しなら worktree の削除に --force を自動で付ける。cos.json の teardown を worktree を消す前に流す）
  cos retro status                          週1回の振り返りの期限・前回
  cos retro collect [--since ISO] [--until ISO] [--session ID,...] [--out F] [--force]
                                            期間の材料（依頼ごとの数字・CoS の会話と受け箱の指示のユーザーの発言・受け箱の答えの一言）を集めて記録の下書きを作る
  cos retro done [--file F]                 振り返りを締めて期限を進める（[未定] の改善案・採否の読めない改善案・効いたかと根拠を書いていない「前に採用した案の効き」があると断る）
  cos metrics [--weeks N] [--since ISO] [--until ISO] [--no-github] [--no-save] [--json]
                                            週ごとの仕事量の目安（成果・ユーザーの手間・並列度・トークン）。cos retro collect も下書きに入れる
  cos periodic status                       定期の見回り（cos.json の periodic）の前回と次回
  cos periodic done <name> [--at ISO]       定期の見回りを実施した時刻を記録する（見張りの periodic に対応したら打つ）
  cos periodic run <name> [--dry] [--force]  run のある periodic を1回裏で走らせる。skipIfToday のまとめが今日もうあれば走らせない（--force で走らせる）
  cos reorient [--hook]                     （フック用）起動時・要約や /clear のあとに文脈を戻す
  cos reorient --hook --known-only          （ユーザー全体の設定のフック用）記録済みの CoS を cos chief 無しで再開したときだけ戻す
  cos chief [claude への引数]                CoS のセッションをいまのペインで起動する（60% で自動要約）
  cos answer add "<質問の要約>" [--answer "<答えの要点>"]   ユーザーの質問に答えたら登録（読んだと言われるまで報告に並べる）
  cos answer read <ID...> | --all [--note 理由]   ユーザーが読んだ
  cos answer list [--all] [--json]
  cos answer hook                           （CoS の Stop フック用）報告に未確認の回答が載っていない・「進めているもの」に印の無い項目・片付けた件の元の指示の締め忘れがあれば1回止める
  cos alert "<件>" "<一言>" [--level urgent|info] [--window 分]
  cos approval-hook                         Claude Code のフックから呼ぶ（標準入力のフックの JSON）: 承認待ちを受け箱に出す・済んだら消す。選ぶのは受け箱の画面でユーザーだけ
                                            ユーザーの手が要る急ぎの件を音と通知で知らせる（同じ件は既定 10 分に1回・失敗しても終了コード 0）
  cos ask --title T (--body-file F | --body TEXT) [--option key:ラベル[:説明] ...] [--recommend key] [--no-free-text] [--looked "<探した所>"] [--link 名前=URL ...] [--worker ID] [--supersedes ID] [--reply-to ID]
                                            --looked: 聞く前に探した所と、見つからなかったこと。cos.json の askRequiresLooked: true の CoS では要る（探しても答えの無い問いは "none:<理由>"。無ければ出さずに終了コード 1）
                                            受け箱に「要返事」を出す（id を標準出力に出す）。答えが付くと cos watch が answered で終わる
  cos review --title T (--body-file F | --body TEXT) [--link 名前=URL ...] [--worker ID] [--supersedes ID] [--reply-to ID]
                                            受け箱に「確認依頼」を出す（ユーザーは承認か、コメント付きの差し戻し）
  cos todo --title T (--body-file F | --body TEXT) [--link ...] [--worker ID] [--supersedes ID] [--reply-to ID]
                                            受け箱に「やること」を出す（ユーザーが手を動かす作業。「やった」か、コメント付きの「できない」で answered＝choice: done / cannot）
                                            --todo-line <id か番号>: TODO ファイルの行から出すとき（画面で行とつながり、「やった」でその行も済になる）
  cos brief --file F [--reply-to ID] [--title T] [--supersedes ID] [--no-supersede]
                                            受け箱に「今朝のまとめ」を出す（画面の「おはよう」のカードに、3つの段で出る。見張りは起こさない）
                                            F は JSON: { "todo": [...], "read": [...], "reply": [...], "since"?, "weekend"?, "summary"?, "carry"? }（行の形は inbox-schema.md の brief）
                                            行の todo に TODO の行の id を書くと、画面の「済」「要らない」でその行も済になる
                                            --reply-to を書かなければ、今日のこの CoS 宛ての「おはよう」の指示（intent: morning）でまだまとめを返していないものに返す
  cos brief carry [--json]                  この CoS のまとめで「あとで」にして、まだ次のまとめに持ち越していない行。--json の配列を、次のまとめの JSON の "carry" にそのまま入れる
  cos evening --file F [--reply-to ID] [--title T] [--supersedes ID] [--no-supersede]
                                            今日のまとめ（kind: evening）を出す。JSON は { done: [...], tomorrow: [...], stats?, praise?, summary? }（inbox-schema.md）。
                                            --reply-to が無ければ、今日のこの CoS 宛ての「おつかれ」でまだ返していないものにつなぐ。同じ日に出し直すと置き換える
  cos day [--date YYYY-MM-DD] [--json] [--no-logs]   その日の材料: 受け箱（答えた・指示・朝のまとめの片付け）・済にした TODO・作業セッション・
                                            人が打った時刻（Claude Code の会話ログ。中身は読まない）から出す稼働の目安・前の今日のまとめ
  cos tell --title T (--body-file F | --body TEXT) [--link ...] [--worker ID] [--supersedes ID] [--reply-to ID] [--force]
                                            受け箱に「読むだけ」を出す（開いたら既読・見張りは起こさない）
                                            題や本文にユーザーへの作業・返事の求めがあれば、出さずに終了コード 1（todo / ask / review で出し直す。本当に読むだけなら --force）
                                            --reply-to: ユーザーからの指示（画面で書かれた message）への返事。元の指示が未読なら既読にする
                                            　　--worker <ID> の作業セッションが cos spawn --reply-to で立っていれば、書かなくてもその指示を継ぐ（画面で1つのスレッドになる）
                                            　　同じ指示への前の「読むだけ」は、続きを出した時点で既読になる
                                            同じ題の未対応の項目（同じ種類・同じ --worker）がもうあれば、前を置き換える（両方残すなら --no-supersede）
                                            --repo owner/name: その件の GitHub のリポジトリ（画面が #123・コミットをリンクにする宛先）。付けなければ git の origin から入れる（--worker の件はその対象のリポジトリ）
  cos inbox [--all] [--mine] [--json]       受け箱の一覧（全 CoS。★＝この CoS の項目）
  cos inbox show <id> | read <id>           項目の JSON を出す／読むだけの項目を既読にする
  cos inbox ack <id> [--force]              ユーザーからの指示（cos watch の message）を読んだ印を付ける（この CoS 宛てだけ。画面に「CoS が読んだ」と出る）
  cos inbox link <id> [--derived-from <id>] 指示を、別の指示から派生した件としてつなぐ（この CoS の指示だけ。続きの指示はスレッドから外して派生にし、--derived-from を省けば元のスレッドの頭から）。画面に「CoS がつないだ」と出て、ユーザーが外せる
  cos inbox unlink <id>                     派生のつながりを外す（スレッドから外した続きの指示は元のスレッドに戻る）
  cos inbox pending-hook                    UserPromptSubmit のフック用: CoS のペインで打った文を受け箱の指示（source: cli・既読・渡し済み）として置いて id を出し、この CoS の、答えが付いて見張りが未配達の項目があれば知らせる文を出す（無ければ何も出さない）
  cos inbox serve [--port 7788] [--ui-dir DIR]   受け箱の画面を 127.0.0.1 に出す（1つだけ動かす。画面のファイルは --ui-dir で差し替えられる）
  cos inbox service install [--port 7788] | uninstall | status | plist
                                            画面を macOS の launchd で常に動かす（LaunchAgent。install は入っていれば入れ直す・plist は書く中身を出すだけ）
  cos answer <id> <choice> [テキスト]         受け箱の項目に CLI で返す（ask は選択肢の key・文章だけなら -。review は approve / reject。todo は done / cannot）
  cos withdraw <id> [--force]               受け箱に出した項目を取り下げる（この CoS の未対応の項目だけ）
  cos todo-file list [--due] [--all] [--json] [--file F]
                                            この CoS の TODO ファイル（cos.json の todoFiles）の行。既定は未完了（期日の近い順）・--due は期日の来たもの（締切が今日か過ぎた・着手日が来た）だけ・--all は済も
  cos todo-file add "<やること>" [--due 11/28|2026-12-01|いつでも] [--note 補足] [--channel slack|mail] [--from 〇〇さん] [--link URL] [--file F] [--no-commit]
                                            TODO に1行足す（id を標準出力に出す）。--due が無ければ文頭の期日（「11/28 …」「明日 …」）を拾い、無ければ いつでも
                                            返事待ちの行は --channel（補足に「経路: mail」の印）・--from（「〇〇さんから」）・--link（その経路で開く URL）
  cos todo-file done <id か番号> [--note 一言] | undo <id か番号>   [--file F] [--no-commit]
                                            済にする（- [x] と（済 日付））・未完了に戻す。書き換えたら、git が追っているファイルならそのファイルだけをコミットする（push はしない）
                                            受け箱の「やること」（cos todo）とは別物。CoS も見張りも起こさない。画面（受け箱の「TODO」の欄）にはすぐ出る
  cos issue lists [--json]                  この CoS の課題リスト（cos.json の issueLists）の id・type・何を載せるか。cos task … はタスクリスト（taskLists と todoFiles）で同じ
  cos issue fields <リスト>                 そのリストに書く項目（型・必須・選択肢・既定値・絞り込みで固定の値）
  cos issue list <リスト> [--open] [--limit N] [--json]   項目の一覧（ref つき）
  cos issue show <リスト> <ref> [--json]     1件の中身（ref は URL・ID・番号・TODO の行の id・ROADMAP の ID）
  cos issue add <リスト> --title T [--field 名=値 ...] [--body TEXT | --body-file F] [--dry-run] [--no-commit]
                                            足す。fields に照らして必須・型・選択肢を書く前に検査し、足りなければ書かずに終了コード 1。出力は作った項目の ref（roadmap のリストは読むだけで足せない）
  cos issue check [<リスト>]                設定の自己検証（課題とタスクの両方）: 形・置き場所に届くか・notion は DB の実物の列と fields が合うか。ずれがあれば終了コード 1
  cos task lists | fields | list | show | add | check   タスクリストで同じ
  cos root [--sub]                          この場所の CoS のディレクトリ（cos.json を上へ探す）。--sub は最上位からの相対
  cos is-chief [--session SID]              このセッションが CoS か（COS_CHIEF=1 か chief.json の記録。CoS なら終了コード 0）
  cos self-test`;

const isMain = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  const table = {
    spawn: cmdSpawn, send: cmdSend, watch: cmdWatch, 'deploy-watch': cmdDeployWatch, status: cmdStatus, ls: cmdStatus,
    report: cmdReport, read: cmdRead, check: cmdCheck, land: cmdLand, close: cmdClose, rename: cmdRename, direct: cmdDirect, outcome: cmdOutcome, reorient: cmdReorient, retro: cmdRetro, root: cmdRoot, 'is-chief': cmdIsChief, answer: cmdAnswer,
    'self-test': selfTest, alert: cmdAlert, 'approval-hook': cmdApprovalHook,
    ask: (a) => cmdInboxCreate('ask', a), review: (a) => cmdInboxCreate('review', a), todo: (a) => cmdInboxCreate('todo', a), tell: (a) => cmdInboxCreate('tell', a), brief: cmdBrief, evening: cmdEvening, day: cmdDay,
    inbox: cmdInbox, withdraw: cmdWithdraw, 'todo-file': cmdTodoFile, periodic: cmdPeriodic, metrics: (a) => metricsMain(a, { pushback: looksLikePushback, extraRepos: metricsReposHere() }),
    issue: (a) => cmdIssue('issue', a), task: (a) => cmdIssue('task', a),
  };
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(HELP);
  } else if (!table[cmd]) {
    console.error(HELP);
    process.exit(2);
  } else {
    const fail = (e) => {
      if (e instanceof UsageError) {
        console.error(`cos: ${e.message}\n\n${HELP}`);
        process.exit(2);
      }
      if (e instanceof HerdrError) die(`herdr: ${e.code}: ${e.message}`);
      throw e;
    };
    try {
      const r = table[cmd](rest);
      if (r && typeof r.then === 'function') r.catch(fail); // cos watch（シグナルを受けるため非同期）
    } catch (e) {
      fail(e);
    }
  }
}
