// 承認待ち（Claude Code が権限の確認の画面で止まっている）を受け箱に出し、画面から返事する。
//
// 流れ:
//   1. フック PermissionRequest（cos approval-hook）: 要るツール名と入力の全文を <受け箱>/.web/approvals/<セッション>.req.json に控える。
//      まだ受け箱には出さない（すぐ許される承認で鳴らさない）。
//   2. フック Notification（matcher permission_prompt・承認の画面のまま約 6 秒たつと来る）: 控えとペインの画面（herdr pane read）から
//      承認待ち <セッション>.json を作り、terminal-notifier で通知を出す（受け箱の画面が開いていてもいなくても。押すと ?approval=<id> でカードが開く）。
//      Web Notifications では出さない（PWA の通知は macOS で「Google Chrome」の扱いになり、承認待ちだけを消えない通知にできないため。
//      terminal-notifier の通知のスタイルを「持続的」にすれば、承認待ちだけが押すまで残る）。terminal-notifier が無ければ osascript で出す（消せない・押してもカードは開かない）。
//   3. 受け箱のサーバーは .web/approvals/ が変わったら画面に change を送り、画面は GET /api/approvals でカードを出す。
//   4. ユーザーがカードで選ぶと、POST /api/approvals/<id>/choose。サーバーは、いまもそのペインが同じ承認の画面かを
//      確かめてから、選んだ番号のキーだけを herdr pane send-keys で送る。違えば送らずに「もう済んでいる」と返す。
//   5. フック PostToolUse・PostToolUseFailure・UserPromptSubmit・Stop・SessionEnd: そのセッションの承認待ちと控えを消す（通知も閉じる）。
//      消すのは、フックが始まった時刻より前に書かれたものだけ（非同期のフックが、後から来た次の承認待ちを消さないように）。
//
// CoS や作業セッションが自分で選ぶ道は作らない（CLI に選ぶコマンドは無い・API は画面からの要求だけを受ける）。
// フックは失敗しても Claude Code を止めない（いつも終了コード 0・失敗は標準エラーに1行）。
'use strict';

import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';

export const APPROVAL_REQ_TTL_MS = 30 * 60_000; // 控えを使うのは、この時間のうちに書いたものだけ
export const APPROVAL_TTL_MS = 24 * 3600_000; // ペインの分からない承認待ちは、この時間で捨てる
const CLEAR_EVENTS = new Set(['PostToolUse', 'PostToolUseFailure', 'UserPromptSubmit', 'Stop', 'SessionEnd']);
const MAX_INPUT_CHARS = 20_000; // 長い入力（Write の content など）は欄ごとにここまで

export const approvalsDir = (inbox) => join(inbox, '.web', 'approvals');
// セッション ID をファイル名にする（UUID のほかは要約して使う）
export function approvalId(sessionId) {
  const s = String(sessionId ?? '');
  return /^[A-Za-z0-9-]{1,80}$/.test(s) ? s : `h${createHash('sha256').update(s).digest('hex').slice(0, 24)}`;
}
const fileOf = (inbox, id) => join(approvalsDir(inbox), `${id}.json`);
const reqFileOf = (inbox, id) => join(approvalsDir(inbox), `${id}.req.json`);

function writeJson(f, j) {
  mkdirSync(dirname(f), { recursive: true });
  const tmp = `${f}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(j)}\n`);
  renameSync(tmp, f);
}
function readJson(f) {
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

// ───────── 承認の画面を読む ─────────
// herdr pane read の画面の下のほうから、番号の付いた選択肢（「❯ 1. Yes」「  2. No」）のまとまりを探す。
// 返すのは { question, body, options: [{ key, label }], fingerprint }。見つからなければ null。
//   body         選択肢より上の、承認の枠（横線 ─ の行より下）の本文（点線 ╌ の行は除く）
//   question     選択肢のすぐ上の行（「Do you want to proceed?」など）
//   fingerprint  本文と選択肢から空白をすべて除いて要約したもの（ペインの幅が変わって折り返しが変わっても同じ。カーソル ❯ の位置も見ない）
const OPT_RE = /^\s*(?:[❯›>]\s*)?(\d{1,2})\.\s+(.*\S)\s*$/;
export function parseApprovalScreen(text) {
  const lines = String(text ?? '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split('\n').map((l) => l.replace(/\s+$/, ''));
  // 下から、番号 1 の選択肢の行を探す（その下に 2. が続くもの）
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = OPT_RE.exec(lines[i]);
    if (!m || m[1] !== '1') continue;
    const options = [{ key: '1', label: m[2] }];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const l = lines[j];
      if (!l.trim()) break;
      const n = OPT_RE.exec(l);
      if (n && Number(n[1]) === options.length + 1) {
        options.push({ key: n[1], label: n[2] });
      } else if (/^\s{3,}\S/.test(l) && !n) {
        options[options.length - 1].label += ` ${l.trim()}`; // 折り返した続き
      } else {
        break;
      }
    }
    if (options.length < 2) continue;
    let k = i - 1;
    while (k >= 0 && !lines[k].trim()) k--;
    const question = k >= 0 ? lines[k].trim() : '';
    let top = k;
    while (top >= 0 && !/^\s*[─━]{8,}\s*$/.test(lines[top])) top--;
    const body = lines.slice(top + 1, k).filter((l) => !/^\s*[╌┄]{8,}\s*$/.test(l)).map((l) => l.replace(/^ /, '')).join('\n').replace(/^\n+|\n+$/g, '');
    const norm = (s) => String(s).replace(/[\s❯›]/g, '');
    const fingerprint = createHash('sha256').update(`${norm(body)}\u0000${options.map((o) => `${o.key}:${norm(o.label)}`).join('\u0000')}`).digest('hex').slice(0, 16);
    return { question, body, options, fingerprint };
  }
  return null;
}

// ───────── フック ─────────

// 入力の長い欄を切る（コマンド・パスはふつう短いので全文のまま）
export function trimToolInput(input) {
  if (input === null || typeof input !== 'object') return input ?? null;
  const out = Array.isArray(input) ? [] : {};
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === 'string' && v.length > MAX_INPUT_CHARS) out[k] = `${v.slice(0, MAX_INPUT_CHARS)}…（残り ${v.length - MAX_INPUT_CHARS} 字を省きました）`;
    else if (v && typeof v === 'object') out[k] = trimToolInput(v);
    else out[k] = v;
  }
  return out;
}

// どこのセッションか（リポジトリ名・役目）。cwd だけから決める（git を呼ばない＝速い）。
//   role   CoS（COS_CHIEF=1）・作業セッション（.claude/worktrees/cos-<ID> の中）・セッション
export function sessionPlace(cwd, env = {}, exists = existsSync) {
  const c = String(cwd || '');
  const wt = /^(.*?)\/\.claude\/worktrees\/([^/]+)/.exec(c);
  let repoDir = wt ? wt[1] : null;
  if (!repoDir) {
    for (let d = c; d && d !== '/' && d !== '.'; d = dirname(d)) {
      if (exists(join(d, '.git'))) {
        repoDir = d;
        break;
      }
    }
  }
  const worker = wt && /^cos-/.test(wt[2]) ? wt[2].slice(4) : null;
  const role = env.COS_CHIEF === '1' ? 'CoS' : worker ? `作業セッション ${worker}` : wt ? `worktree ${wt[2]}` : 'セッション';
  return { repo: repoDir ? basename(repoDir) : basename(c) || c, role, worker };
}

// 承認待ちの一行（通知の本文・カードの見出し）
export function approvalSummary(a) {
  const t = a.tool?.input;
  const what = !a.tool ? (a.screen?.question || a.message || '承認待ち')
    : typeof t?.command === 'string' ? `${a.tool.name}: ${t.command}`
      : typeof t?.file_path === 'string' ? `${a.tool.name}: ${t.file_path}`
        : typeof t?.url === 'string' ? `${a.tool.name}: ${t.url}`
          : a.tool.name;
  return what.replace(/\s+/g, ' ').trim();
}
export const approvalTitle = (a) => `承認待ち（${a.repo} · ${a.label || a.role}）`;

// フックの本体。input はフックの入力 JSON。副作用は deps で差し替えられる（自己テスト）。
//   deps.inbox      受け箱のディレクトリ
//   deps.env        環境変数（HERDR_PANE_ID・HERDR_BIN_PATH・HERDR_SOCKET_PATH・COS_CHIEF）
//   deps.herdr      (args) => 標準出力の文字列（herdr を呼ぶ。失敗は throw）
//   deps.notify     (approval) => 通知を出す（terminal-notifier）。出したら消すときの group の名前を返す（消せない通知なら null）
//   deps.unnotify   (group) => 通知を消す
//   deps.startMs    フックが始まった時刻（消すときに、これより前に書かれたものだけを消す）
// 返すのは何をしたか（'req'・'approval'・'cleared'・'none'）。標準出力には何も出さない（Claude Code に渡す決定は無い）。
export function approvalHook(input, deps) {
  const { inbox, env = {}, now = () => Date.now(), startMs = now() } = deps;
  const ev = input?.hook_event_name;
  const sid = input?.session_id;
  if (!sid || !ev) return 'none';
  const id = approvalId(sid);
  if (ev === 'PermissionRequest') {
    writeJson(reqFileOf(inbox, id), {
      at: new Date(now()).toISOString(), tool: { name: String(input.tool_name ?? ''), input: trimToolInput(input.tool_input ?? null), mcpServer: input.mcp_server ?? null },
    });
    return 'req';
  }
  if (ev === 'Notification') {
    if (input.notification_type !== 'permission_prompt') return 'none';
    const req = readJson(reqFileOf(inbox, id));
    const tool = req && now() - Date.parse(req.at) < APPROVAL_REQ_TTL_MS ? req.tool : null;
    const pane = env.HERDR_PANE_ID || null;
    let screen = null;
    let label = null;
    let agentSession = null;
    if (pane && deps.herdr) {
      try {
        screen = parseApprovalScreen(deps.herdr(['pane', 'read', pane, '--source', 'visible', '--lines', '80']));
      } catch (e) {
        process.stderr.write(`cos approval-hook: 画面を読めませんでした（${String(e.message).split('\n')[0]}）\n`);
      }
      try {
        const a = JSON.parse(deps.herdr(['agent', 'get', pane])).result?.agent ?? {};
        label = a.terminal_title_stripped || null;
        agentSession = a.agent_session?.value ?? null;
      } catch {
        // 名前が分からなくても出す
      }
    }
    const place = sessionPlace(input.cwd, env);
    const herdrBin = env.HERDR_BIN_PATH && isAbsolute(env.HERDR_BIN_PATH) && basename(env.HERDR_BIN_PATH) === 'herdr' ? env.HERDR_BIN_PATH : null;
    const a = {
      v: 1, id, sessionId: String(sid), at: new Date(now()).toISOString(), cwd: input.cwd ?? null, ...place, label,
      pane, workspace: env.HERDR_WORKSPACE_ID || null, agentSession, herdr: pane ? { bin: herdrBin, socket: env.HERDR_SOCKET_PATH || null } : null,
      message: input.message ?? null, permissionMode: input.permission_mode ?? null, tool, screen, tnGroup: null,
    };
    writeJson(fileOf(inbox, a.id), a);
    if (deps.notify) {
      try {
        a.tnGroup = deps.notify(a) || null;
        if (a.tnGroup) writeJson(fileOf(inbox, a.id), a);
      } catch (e) {
        process.stderr.write(`cos approval-hook: 通知を出せませんでした（${String(e.message).split('\n')[0]}）\n`);
      }
    }
    return 'approval';
  }
  if (CLEAR_EVENTS.has(ev)) return clearApproval(inbox, id, { beforeMs: startMs, unnotify: deps.unnotify }) ? 'cleared' : 'none';
  return 'none';
}

// そのセッションの承認待ちと控えを消す。beforeMs があれば、それより前に書かれたものだけ。消したら true。
export function clearApproval(inbox, id, { beforeMs = Infinity, unnotify = null } = {}) {
  let did = false;
  for (const f of [fileOf(inbox, id), reqFileOf(inbox, id)]) {
    const j = readJson(f);
    if (!j && !existsSync(f)) continue;
    if (j && Date.parse(j.at) >= beforeMs) continue;
    rmSync(f, { force: true });
    if (j?.tnGroup && unnotify) {
      try {
        unnotify(j.tnGroup);
      } catch {
        // 消せなくても進める
      }
    }
    did = true;
  }
  return did;
}

// ───────── 受け箱のサーバーの側 ─────────

// 承認待ちの一覧（古い順）。画面に出す形。
export function listApprovals(inbox, { nowMs = Date.now() } = {}) {
  let names = [];
  try {
    names = readdirSync(approvalsDir(inbox));
  } catch {
    return [];
  }
  const out = [];
  for (const n of names) {
    if (!/^[A-Za-z0-9-]+\.json$/.test(n) || n.endsWith('.req.json')) continue;
    const a = readJson(join(approvalsDir(inbox), n));
    if (!a || a.v !== 1) continue;
    if (!a.pane && nowMs - Date.parse(a.at) > APPROVAL_TTL_MS) continue;
    out.push(publicApproval(a));
  }
  return out.sort((x, y) => String(x.at).localeCompare(String(y.at)));
}
export function publicApproval(a) {
  return {
    id: a.id, at: a.at, repo: a.repo, role: a.role, worker: a.worker ?? null, label: a.label ?? null, cwd: a.cwd, pane: a.pane, workspace: a.workspace,
    message: a.message, tool: a.tool, screen: a.screen, title: approvalTitle(a), summary: approvalSummary(a), canAnswer: Boolean(a.pane && a.screen?.options?.length),
  };
}
// .web/approvals/ が変わったか（サーバーが 1 秒ごとに見る）
export function approvalsStamp(inbox) {
  try {
    return readdirSync(approvalsDir(inbox)).filter((n) => n.endsWith('.json') && !n.endsWith('.req.json'))
      .map((n) => `${n}:${statSync(join(approvalsDir(inbox), n)).mtimeMs}`).sort().join('|');
  } catch {
    return '';
  }
}

// herdr を呼ぶ関数（サーバーの側。launchd から動くと PATH に herdr が無いことがあるので、フックが控えた bin とソケットを使う）
export function herdrRunner(a, { execFileImpl = execFile } = {}) {
  const bin = a.herdr?.bin && existsSync(a.herdr.bin) ? a.herdr.bin : 'herdr';
  const env = { ...process.env, ...(a.herdr?.socket ? { HERDR_SOCKET_PATH: a.herdr.socket } : {}) };
  return (args) => new Promise((res, rej) => {
    execFileImpl(bin, args, { encoding: 'utf8', env, timeout: 10_000, maxBuffer: 16 << 20 }, (err, stdout) => (err ? rej(err) : res(String(stdout))));
  });
}

// いまもそのペインが同じ承認の画面か。{ state: 'same' | 'changed' | 'gone', screen }
export async function checkApprovalPane(a, herdr) {
  let agent = null;
  try {
    agent = JSON.parse(await herdr(['agent', 'get', a.pane])).result?.agent ?? null;
  } catch {
    return { state: 'gone', screen: null }; // ペインが無い
  }
  if (!agent || agent.agent_status !== 'blocked') return { state: 'gone', screen: null };
  if (a.agentSession && agent.agent_session?.value && agent.agent_session.value !== a.agentSession) return { state: 'gone', screen: null };
  const screen = parseApprovalScreen(await herdr(['pane', 'read', a.pane, '--source', 'visible', '--lines', '80']));
  if (!screen) return { state: 'gone', screen: null };
  return { state: screen.fingerprint === a.screen?.fingerprint ? 'same' : 'changed', screen };
}

// 画面で選んだ番号を送る。返すのは { status, json }（HTTP の形）。
//   body: { key, fingerprint }（画面に出ていた選択肢の印。違えば送らない）
//   deps.herdrFor(a) → herdr を呼ぶ関数（自己テストで差し替える）。deps.unnotify(group)
export async function chooseApproval(inbox, id, body, { herdrFor = herdrRunner, unnotify = null } = {}) {
  if (!/^[A-Za-z0-9-]{1,80}$/.test(String(id))) return { status: 404, json: { error: '承認待ちがありません' } };
  const a = readJson(fileOf(inbox, id));
  if (!a) return { status: 409, json: { gone: true, error: 'もう済んでいます（承認待ちがありません）' } };
  const key = String(body?.key ?? '');
  if (!a.pane || !a.screen) return { status: 400, json: { error: 'このセッションは herdr の外か、画面から選択肢を読めなかったので、ここからは返事できません' } };
  if (!a.screen.options.some((o) => o.key === key)) return { status: 400, json: { error: `選択肢にない番号です: ${key}` } };
  if (body?.fingerprint !== a.screen.fingerprint) return { status: 409, json: { changed: true, approval: publicApproval(a), error: '選択肢が変わりました。選び直してください' } };
  const herdr = herdrFor(a);
  let st;
  try {
    st = await checkApprovalPane(a, herdr);
  } catch (e) {
    return { status: 502, json: { error: `ペインを読めませんでした（${String(e.message).split('\n')[0]}）` } };
  }
  if (st.state === 'gone') {
    clearApproval(inbox, id, { unnotify });
    return { status: 409, json: { gone: true, error: 'もう済んでいます（ペインはもう承認の画面ではありません）。何も送っていません' } };
  }
  if (st.state === 'changed') {
    const b = { ...a, screen: st.screen };
    writeJson(fileOf(inbox, id), b);
    return { status: 409, json: { changed: true, approval: publicApproval(b), error: 'ペインの承認の画面が変わりました。何も送っていません。選び直してください' } };
  }
  try {
    await herdr(['pane', 'send-keys', a.pane, key]);
  } catch (e) {
    return { status: 502, json: { error: `ペインに送れませんでした（${String(e.message).split('\n')[0]}）` } };
  }
  clearApproval(inbox, id, { unnotify });
  return { status: 200, json: { sent: key, label: a.screen.options.find((o) => o.key === key).label } };
}

// 承認待ちのうち、ペインがもう承認の画面でないもの（ターミナルで直接答えた・Esc で止めたなど）を消す。消した数を返す。
export async function sweepApprovals(inbox, { herdrFor = herdrRunner, unnotify = null, nowMs = Date.now() } = {}) {
  let n = 0;
  let names = [];
  try {
    names = readdirSync(approvalsDir(inbox));
  } catch {
    return 0;
  }
  for (const name of names) {
    if (!/^[A-Za-z0-9-]+\.json$/.test(name) || name.endsWith('.req.json')) continue;
    const id = name.slice(0, -5);
    const a = readJson(join(approvalsDir(inbox), name));
    if (!a) continue;
    if (!a.pane) {
      if (nowMs - Date.parse(a.at) > APPROVAL_TTL_MS && clearApproval(inbox, id, { unnotify })) n++;
      continue;
    }
    let st;
    try {
      st = await checkApprovalPane(a, herdrFor(a));
    } catch {
      continue; // 読めなければ残す
    }
    if (st.state === 'gone' && clearApproval(inbox, id, { beforeMs: Date.parse(a.at) + 1, unnotify })) n++;
  }
  return n;
}

// 画面からの要求か（API を画面からの操作専用にする）。ブラウザの fetch は Origin と Sec-Fetch-Site を付ける。
// curl などでも付けられるので守りではなく決まりの印。CoS・作業セッションは呼ばない（SKILL.md）。
export function fromBrowser(headers, allowedHosts) {
  const origin = headers.origin;
  return Boolean(origin && allowedHosts.has(String(origin).replace(/^https?:\/\//, '')) && headers['sec-fetch-site'] === 'same-origin');
}

// ───────── 通知（terminal-notifier） ─────────
// 承認待ちの通知を出すコマンド。bin（terminal-notifier）が無ければ osascript（group は null＝あとで消せない）。
export function approvalNotifyCommand(bin, a, url) {
  const title = `CoS 受け箱: ${approvalTitle(a)}`;
  const body = approvalSummary(a).slice(0, 200) || '承認待ち';
  if (!bin) {
    const q = (s) => JSON.stringify(String(s));
    return { group: null, cmd: ['osascript', ['-e', `display notification ${q(body)} with title ${q(title)} sound name "Glass"`]] };
  }
  const group = `cos-approval-${a.id}`;
  return { group, cmd: [bin, ['-title', title, '-message', body, '-open', url, '-group', group, '-sound', 'Glass']] };
}

// ───────── 自己テスト ─────────
export async function selfTestApproval(assert, { mkdtempSync, tmpdir }) {
  const SCREEN = [
    '❯ Run exactly this bash command: touch hello.txt && echo ok',
    '',
    '  ⎿  $ touch hello.txt && echo ok',
    '',
    '────────────────────────────────────────────────────────',
    ' Bash command',
    ' Create hello.txt and print ok',
    '',
    '╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
    ' touch hello.txt && echo ok',
    '╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
    '',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. Yes, and always allow access to /private/tmp/x/apt',
    '      from this project',
    '   3. Yes, and switch to auto mode · auto mode handles these prompts for you',
    '   4. No',
    '',
    ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel',
  ].join('\n');
  const s = parseApprovalScreen(SCREEN);
  assert(s && s.options.map((o) => o.key).join() === '1,2,3,4' && s.options[0].label === 'Yes' && s.options[3].label === 'No', `approval: 選択肢を読む ${JSON.stringify(s?.options)}`);
  assert(s.options[1].label === 'Yes, and always allow access to /private/tmp/x/apt from this project', `approval: 折り返した選択肢をつなぐ ${s.options[1].label}`);
  assert(s.question === 'Do you want to proceed?' && s.body.includes('Bash command') && s.body.includes('touch hello.txt && echo ok') && !s.body.includes('╌') && !s.body.includes('⎿'), `approval: 問いと本文 ${JSON.stringify(s)}`);
  const moved = SCREEN.replace(' ❯ 1. Yes', '   1. Yes').replace('   2. Yes, and always', ' ❯ 2. Yes, and always').replace('/private/tmp/x/apt\n      from', '/private/tmp/x/apt from');
  assert(parseApprovalScreen(moved).fingerprint === s.fingerprint, 'approval: カーソルの位置と折り返しが変わっても印は同じ');
  assert(parseApprovalScreen(SCREEN.replace('touch hello.txt && echo ok\n╌', 'rm -rf x\n╌')).fingerprint !== s.fingerprint, 'approval: 本文が違えば印も違う');
  assert(parseApprovalScreen('❯ \n  Haiku │ ctx\n') === null && parseApprovalScreen(' 1. 一つだけ\n') === null && parseApprovalScreen('') === null, 'approval: 承認の画面でなければ null');
  assert(approvalId('59e4a90c-119f-405d-8339-aa21583131b3') === '59e4a90c-119f-405d-8339-aa21583131b3' && /^h[0-9a-f]{24}$/.test(approvalId('../x')), 'approval: セッション ID をファイル名に');
  const pl = sessionPlace('/r/dot/.claude/worktrees/cos-fix-a/sub', {}, () => false);
  assert(pl.repo === 'dot' && pl.role === '作業セッション fix-a' && pl.worker === 'fix-a', `approval: 作業セッションの場所 ${JSON.stringify(pl)}`);
  const pc = sessionPlace('/r/hub/src', { COS_CHIEF: '1' }, (p) => p === '/r/hub/.git');
  assert(pc.repo === 'hub' && pc.role === 'CoS', `approval: CoS の場所 ${JSON.stringify(pc)}`);
  assert(trimToolInput({ content: 'x'.repeat(MAX_INPUT_CHARS + 5), command: 'ls' }).content.endsWith('残り 5 字を省きました）') && trimToolInput({ command: 'ls' }).command === 'ls', 'approval: 長い欄だけ切る');

  const inbox = mkdtempSync(join(tmpdir(), 'cos-approval-'));
  try {
    let T = Date.parse('2026-12-12T10:00:00Z');
    const now = () => T;
    const sid = '11111111-2222-3333-4444-555555555555';
    const calls = [];
    const notified = [];
    const removed = [];
    let agent = { agent_status: 'blocked', agent_session: { value: sid }, terminal_title_stripped: 'CoS hub' };
    let screenText = SCREEN;
    const fakeHerdr = (args) => {
      calls.push(args.join(' '));
      if (args[0] === 'pane' && args[1] === 'read') return screenText;
      if (args[0] === 'agent' && args[1] === 'get') return JSON.stringify({ result: { agent } });
      if (args[0] === 'pane' && args[1] === 'send-keys') return '';
      throw new Error(`知らない呼び出し ${args.join(' ')}`);
    };
    const deps = (extra = {}) => ({
      inbox, now, env: { HERDR_PANE_ID: 'w1:p3', HERDR_WORKSPACE_ID: 'w1', HERDR_BIN_PATH: '/bin/herdr', COS_CHIEF: '1' }, herdr: fakeHerdr,
      notify: (a) => { notified.push(a.id); return `cos-approval-${a.id}`; }, unnotify: (g) => removed.push(g), ...extra,
    });
    const base = { session_id: sid, cwd: '/r/hub', transcript_path: '/t', permission_mode: 'default' };
    assert(approvalHook({ ...base, hook_event_name: 'PostToolUse' }, deps()) === 'none' && !existsSync(approvalsDir(inbox)), 'approval: 承認待ちが無ければ消すフックは何もしない');
    assert(approvalHook({ ...base, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'touch hello.txt && echo ok', description: 'x' } }, deps()) === 'req', 'approval: PermissionRequest は控える');
    assert(listApprovals(inbox, { nowMs: T }).length === 0, 'approval: 控えだけでは受け箱に出さない');
    assert(approvalHook({ ...base, hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'x' }, deps()) === 'none', 'approval: permission_prompt 以外の Notification は見ない');
    T += 6000;
    const stamp0 = approvalsStamp(inbox);
    assert(approvalHook({ ...base, hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' }, deps()) === 'approval', 'approval: permission_prompt で出す');
    let list = listApprovals(inbox, { nowMs: T });
    assert(list.length === 1 && list[0].tool.name === 'Bash' && list[0].tool.input.command === 'touch hello.txt && echo ok' && list[0].screen.options.length === 4 && list[0].canAnswer
      && list[0].pane === 'w1:p3' && list[0].label === 'CoS hub' && list[0].role === 'CoS' && list[0].title === '承認待ち（hub · CoS hub）' && list[0].summary === 'Bash: touch hello.txt && echo ok', `approval: 承認待ちの中身 ${JSON.stringify(list[0])}`);
    assert(approvalsStamp(inbox) !== stamp0, 'approval: 出したら stamp が変わる（サーバーが画面に知らせる）');
    assert(notified.length === 1 && readJson(fileOf(inbox, sid)).tnGroup === `cos-approval-${sid}`, 'approval: 承認待ちは terminal-notifier で知らせる');
    // 返事: 送る関数を差し替えて確かめる
    const herdrFor = () => fakeHerdr;
    const fp = list[0].screen.fingerprint;
    assert((await chooseApproval(inbox, sid, { key: '9', fingerprint: fp }, { herdrFor })).status === 400, 'approval: 無い番号は断る');
    assert((await chooseApproval(inbox, sid, { key: '1', fingerprint: 'old' }, { herdrFor })).json.changed, 'approval: 古い選択肢から選んだら選び直し');
    assert((await chooseApproval(inbox, '../x', { key: '1', fingerprint: fp }, { herdrFor })).status === 404, 'approval: id の形が違えば 404');
    screenText = SCREEN.replace('touch hello.txt && echo ok\n╌', 'rm -rf x\n╌');
    calls.length = 0;
    const ch = await chooseApproval(inbox, sid, { key: '1', fingerprint: fp }, { herdrFor });
    assert(ch.status === 409 && ch.json.changed && ch.json.approval.screen.fingerprint !== fp && !calls.some((c) => c.includes('send-keys')), 'approval: ペインの承認の画面が変わっていたら送らず、新しい選択肢を返す');
    screenText = SCREEN;
    writeJson(fileOf(inbox, sid), { ...readJson(fileOf(inbox, sid)), screen: parseApprovalScreen(SCREEN) });
    agent = { ...agent, agent_status: 'working' };
    calls.length = 0;
    const gone = await chooseApproval(inbox, sid, { key: '1', fingerprint: fp }, { herdrFor, unnotify: (g) => removed.push(g) });
    assert(gone.status === 409 && gone.json.gone && !calls.some((c) => c.includes('send-keys')) && listApprovals(inbox, { nowMs: T }).length === 0 && removed.includes(`cos-approval-${sid}`), 'approval: もう承認の画面でなければ送らずに消す（予備の通知も消す）');
    // もう一度出して、今度は送る
    agent = { ...agent, agent_status: 'blocked' };
    approvalHook({ ...base, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'touch hello.txt && echo ok' } }, deps());
    notified.length = 0;
    approvalHook({ ...base, hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'm' }, deps());
    assert(notified.length === 1, 'approval: 出し直しても terminal-notifier で知らせる');
    agent = { ...agent, agent_session: { value: 'other' } };
    assert((await chooseApproval(inbox, sid, { key: '1', fingerprint: fp }, { herdrFor })).json.gone, 'approval: ペインのセッションが別のものに変わっていたら送らない');
    agent = { ...agent, agent_session: { value: sid } };
    approvalHook({ ...base, hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'm' }, deps());
    calls.length = 0;
    const ok = await chooseApproval(inbox, sid, { key: '4', fingerprint: fp }, { herdrFor });
    assert(ok.status === 200 && ok.json.sent === '4' && ok.json.label === 'No' && calls.includes('pane send-keys w1:p3 4') && listApprovals(inbox, { nowMs: T }).length === 0, `approval: 選んだ番号だけをそのペインに送る ${JSON.stringify([ok, calls])}`);
    // 消すフック
    approvalHook({ ...base, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' } }, deps());
    approvalHook({ ...base, hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'm' }, deps());
    assert(approvalHook({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash' }, deps({ startMs: T - 1 })) === 'none' && listApprovals(inbox, { nowMs: T }).length === 1, 'approval: フックが始まった時刻より後に書かれた承認待ちは消さない');
    T += 1000;
    assert(approvalHook({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash' }, deps()) === 'cleared' && listApprovals(inbox, { nowMs: T }).length === 0 && !existsSync(reqFileOf(inbox, sid)), 'approval: PostToolUse で消える（控えも）');
    for (const e of ['UserPromptSubmit', 'Stop', 'SessionEnd', 'PostToolUseFailure']) {
      approvalHook({ ...base, hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'm' }, deps());
      T += 1000;
      assert(approvalHook({ ...base, hook_event_name: e }, deps()) === 'cleared' && listApprovals(inbox, { nowMs: T }).length === 0, `approval: ${e} で消える`);
    }
    approvalHook({ ...base, session_id: 'other-session', hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'm' }, deps());
    T += 1000;
    approvalHook({ ...base, hook_event_name: 'Stop' }, deps());
    assert(listApprovals(inbox, { nowMs: T }).length === 1, 'approval: 別のセッションの承認待ちは消さない');
    // herdr の外のセッション: 出すが返事はできない
    const out = { ...deps(), env: {}, herdr: null };
    approvalHook({ ...base, session_id: 'nopane', hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission' }, out);
    const np = listApprovals(inbox, { nowMs: T }).find((x) => x.id === 'nopane');
    assert(np && !np.canAnswer && np.summary === 'Claude needs your permission' && (await chooseApproval(inbox, 'nopane', { key: '1' }, { herdrFor })).status === 400, 'approval: herdr の外のセッションは出すが返事できない');
    // 見回り: ペインがもう承認の画面でないものを消す
    agent = { ...agent, agent_session: { value: 'other-session' }, agent_status: 'idle' };
    assert(await sweepApprovals(inbox, { herdrFor, nowMs: T }) === 1 && listApprovals(inbox, { nowMs: T }).map((x) => x.id).join() === 'nopane', 'approval: 見回りで済んだものを消す（ペインの無いものは残す）');
    assert(await sweepApprovals(inbox, { herdrFor, nowMs: T + APPROVAL_TTL_MS + 1 }) === 1 && listApprovals(inbox, { nowMs: T }).length === 0, 'approval: ペインの無いものは 1 日で捨てる');
    // 画面からの要求か
    const hosts = new Set(['127.0.0.1:7788']);
    assert(fromBrowser({ origin: 'http://127.0.0.1:7788', 'sec-fetch-site': 'same-origin' }, hosts) && !fromBrowser({}, hosts) && !fromBrowser({ origin: 'http://127.0.0.1:7788' }, hosts) && !fromBrowser({ origin: 'http://evil', 'sec-fetch-site': 'same-origin' }, hosts), 'approval: 画面（同じ origin の fetch）からの要求だけを受ける');
    const apx = { id: 'abc', repo: 'hub', role: 'CoS', tool: { name: 'Bash', input: { command: 'ls "x"' } } };
    const tn = approvalNotifyCommand('/opt/homebrew/bin/terminal-notifier', apx, 'http://127.0.0.1:7788/?approval=abc');
    assert(tn.group === 'cos-approval-abc' && tn.cmd[1].join(' ').includes('-open http://127.0.0.1:7788/?approval=abc') && tn.cmd[1].includes('Bash: ls "x"') && tn.cmd[1].join(' ').includes('-group cos-approval-abc'), 'approval: 通知は押すとそのカードを開く');
    const os = approvalNotifyCommand(null, apx, 'http://x/');
    assert(os.group === null && os.cmd[0] === 'osascript' && os.cmd[1][1].includes('"Bash: ls \\"x\\""'), `approval: terminal-notifier が無ければ osascript ${JSON.stringify(os)}`);
    // フックの入口: 偽の terminal-notifier で出す・消す（画面が開いているかは見ない）
    {
      const runs = [];
      const execImpl = (bin, args) => { runs.push([bin, ...args].join(' ')); return ''; };
      const hin = mkdtempSync(join(tmpdir(), 'cos-approval-run-'));
      try {
        const env = { HERDR_PANE_ID: '', COS_CHIEF: '1' };
        const run = (j) => runApprovalHook({ inbox: hin, stdin: JSON.stringify({ ...base, session_id: 'run-1', ...j }), env, tnBin: '/x/terminal-notifier', baseUrl: 'http://127.0.0.1:7788/', platform: 'darwin', execImpl });
        run({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission' });
        assert(runs.length === 1 && runs[0].startsWith('/x/terminal-notifier -title ') && runs[0].includes('-open http://127.0.0.1:7788/?approval=run-1') && readJson(fileOf(hin, 'run-1')).tnGroup === 'cos-approval-run-1', `approval run: terminal-notifier で出す ${JSON.stringify(runs)}`);
        await new Promise((r) => setTimeout(r, 5)); // 消すのはフックが始まった時刻より前に書かれたものだけ
        run({ hook_event_name: 'Stop' });
        assert(runs[1] === '/x/terminal-notifier -remove cos-approval-run-1' && !existsSync(fileOf(hin, 'run-1')), `approval run: 消えたら terminal-notifier の通知も消す ${JSON.stringify(runs)}`);
        runs.length = 0;
        runApprovalHook({ inbox: hin, stdin: JSON.stringify({ ...base, session_id: 'run-2', hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'm' }), env, tnBin: null, baseUrl: 'http://x/', platform: 'darwin', execImpl, warn: () => runs.push('warn') });
        assert(runs[0] === 'warn' && runs[1].startsWith('osascript -e display notification') && readJson(fileOf(hin, 'run-2')).tnGroup === null, `approval run: terminal-notifier が無ければ1行出して osascript ${JSON.stringify(runs)}`);
        runs.length = 0;
        runApprovalHook({ inbox: hin, stdin: JSON.stringify({ ...base, session_id: 'run-3', hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'm' }), env, tnBin: null, baseUrl: 'http://x/', platform: 'linux', execImpl });
        assert(runs.length === 0 && existsSync(fileOf(hin, 'run-3')), 'approval run: macOS の外では通知を出さない（カードは出す）');
      } finally {
        rmSync(hin, { recursive: true, force: true });
      }
    }

    // 受け箱のサーバー越し: GET /api/approvals・POST /api/approvals/<id>/choose（画面からだけ）・出たら change
    const { serveInbox } = await import('./inbox.mjs');
    agent = { agent_status: 'blocked', agent_session: { value: sid }, terminal_title_stripped: 'CoS hub' };
    calls.length = 0;
    const server = serveInbox({ dir: inbox, port: 0, uiDir: inbox, chiefs: () => [], approvalDeps: { herdrFor }, sweepMs: 3_600_000 });
    await new Promise((r) => server.once('listening', r));
    try {
      const origin = `http://127.0.0.1:${server.address().port}`;
      const changes = [];
      const ctl = new AbortController();
      const sse = await fetch(`${origin}/api/events`, { signal: ctl.signal });
      const reader = sse.body.getReader();
      (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; if (String(Buffer.from(value)).includes('event: change')) changes.push(1); } } catch { /* 止めた */ } })();
      approvalHook({ ...base, hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'm' }, deps());
      for (let i = 0; i < 30 && !changes.length; i++) await new Promise((r) => setTimeout(r, 100));
      assert(changes.length > 0, 'approval serve: 承認待ちが出たら画面に change を送る');
      const g = await (await fetch(`${origin}/api/approvals`)).json();
      assert(g.approvals.length === 1 && g.approvals[0].id === sid, `approval serve: GET /api/approvals ${JSON.stringify(g)}`);
      const post = (headers) => fetch(`${origin}/api/approvals/${sid}/choose`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ key: '1', fingerprint: g.approvals[0].screen.fingerprint }) });
      assert((await post({})).status === 403 && (await post({ origin })).status === 403 && !calls.some((c) => c.includes('send-keys')), 'approval serve: 画面（同じ origin の fetch）でない要求は断り、何も送らない');
      const r = await post({ origin, 'sec-fetch-site': 'same-origin' });
      assert(r.status === 200 && (await r.json()).sent === '1' && calls.includes('pane send-keys w1:p3 1') && (await (await fetch(`${origin}/api/approvals`)).json()).approvals.length === 0, 'approval serve: 画面から選ぶと送って消える');
      ctl.abort();
    } finally {
      await new Promise((r) => server.close(r));
    }
  } finally {
    rmSync(inbox, { recursive: true, force: true });
  }
}

// フックの入口（cos approval-hook）。標準入力の JSON を読んで approvalHook を呼ぶ。いつも終了コード 0。
// 通知は macOS でだけ、受け箱の画面が開いていてもいつも terminal-notifier で出す（無ければ標準エラーに1行出して osascript）。
//   execImpl・warn は自己テストで差し替える。
export function runApprovalHook({
  inbox, stdin, env = process.env, tnBin, baseUrl, platform = process.platform, execImpl = execFileSync,
  warn = (s) => process.stderr.write(`${s}\n`),
}) {
  const startMs = Date.now();
  try {
    const input = JSON.parse(stdin || '{}');
    const herdrBin = env.HERDR_BIN_PATH && existsSync(env.HERDR_BIN_PATH) ? env.HERDR_BIN_PATH : 'herdr';
    const mac = platform === 'darwin';
    approvalHook(input, {
      inbox, env, startMs,
      herdr: env.HERDR_PANE_ID ? (args) => execFileSync(herdrBin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000 }) : null,
      notify: mac ? (a) => {
        if (!tnBin) warn('cos approval-hook: terminal-notifier が PATH に無いので、承認待ちを osascript で知らせます（消えない通知にするには brew install terminal-notifier）');
        const { group, cmd } = approvalNotifyCommand(tnBin, a, `${baseUrl}?approval=${encodeURIComponent(a.id)}`);
        execImpl(cmd[0], cmd[1], { stdio: 'ignore', timeout: 5000 });
        return group;
      } : null,
      unnotify: mac && tnBin ? (group) => execImpl(tnBin, ['-remove', group], { stdio: 'ignore', timeout: 5000 }) : null,
    });
  } catch (e) {
    process.stderr.write(`cos approval-hook: ${String(e?.message ?? e).split('\n')[0]}\n`);
  }
}
