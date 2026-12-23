#!/usr/bin/env node
// cos metrics — 週ごとの「仕事量の目安」。会話の中身は残さず、数と種類だけを数える。
//   成果: マージした PR・閉じた issue・コミット・受け箱で片付けた数
//   手間: 打った発言の数・手を動かしていた時間・並列度
//   トークンと文脈: 入力換算・出力・キャッシュ・セッションの最大文脈・自動要約・/clear・キャッシュの書き直し
//   つまずきと待ち: ツールのエラー・断った／止められたツール・中断・訂正らしい発言・ターンの長さ・待つ間に別で手を動かしたか
//   道具: ツール・MCP サーバー・スキル・スラッシュコマンド・サブエージェント・モデルごとの回数
// cos retro collect が振り返りの下書きに入れる。単体でも動く:
//
//   cos metrics [--weeks N(既定 8)] [--since ISO] [--until ISO] [--no-github] [--no-save] [--json]
//
// 材料（どれも読むだけ）:
//   - Claude Code の会話ログ ~/.claude/projects/*/*.jsonl（サブエージェントは */*/subagents/*.jsonl）
//       トークン: assistant の usage（同じ message.id は1回）。入力換算＝新規 + 5分書き×1.25 + 1時間書き×2 + 読み×0.1
//       発言: user の行のうち人が打ったもの（isMeta・ツールの結果・コマンドの出力を除く）。作業用 worktree
//       （フォルダ名に worktrees-cos- を含む）のセッションは除く＝そこへの入力はほぼ CoS の cos send だから。
//       ターン: Claude Code が書く system の turn_duration。自動要約: compact_boundary。
//   - 受け箱 ~/.cos/inbox/*.json（COS_INBOX_DIR）: 答えた項目（answer.at）・今朝のまとめで片付けた行（result.at）・画面からの指示（createdAt）
//   - GitHub（gh）: 自分が作ってマージされた PR・自分が作って閉じた issue
//   - 手元の git（ghq list -p・いまいるリポジトリ・COS_METRICS_REPOS＝コロン区切りのパス）: 自分のメールアドレスのコミット（全ブランチ・同じハッシュは1回）
//
// 会話ログは cleanupPeriodDays（既定 30 日）で消える。終わった週の集計を ~/.cos/metrics/<月曜の日付>.json
// （COS_METRICS_DIR）に残し、ログが消えた週はその記録で埋める。記録にも会話の中身は入れない。
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const ACTIVE_GAP = 10 * MIN;
const SLOT = 10 * MIN;
const REBUILD = 20000; // これより多くキャッシュに書いた呼び出しを「書き直し」と数える
const BIG_CTX = 200000;
const LONG_TURN = 10 * MIN;

// 週の始まり（ローカルの月曜 0 時）
export function weekStart(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

function day(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// 大きいファイル（数百 MB）を1行ずつ読む。needle を含む行だけ fn に渡す。
function eachLine(file, needles, fn) {
  const fd = openSync(file, 'r');
  const buf = Buffer.alloc(4 * 1024 * 1024);
  let rest = '';
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      const s = rest + buf.toString('utf8', 0, n);
      const lines = s.split('\n');
      rest = lines.pop();
      for (const l of lines) if (needles.some((x) => l.includes(x))) fn(l);
    }
    if (rest && needles.some((x) => rest.includes(x))) fn(rest);
  } finally {
    closeSync(fd);
  }
}

// 人が打った発言か。Claude Code が足す行（isMeta・ツールの結果・コマンドの出力・中断の印）を除く。
export function isHumanEntry(d) {
  // isCompactSummary は要約のあとに Claude Code が入れる行（origin が無い）。数えると、要約の多い週ほど発言と訂正が増えて見える
  if (d.type !== 'user' || d.isMeta || d.isSidechain || d.isCompactSummary) return false;
  if (d.origin && d.origin.kind && d.origin.kind !== 'human') return false;
  const c = d.message?.content;
  let text;
  if (typeof c === 'string') text = c;
  else if (Array.isArray(c)) {
    if (c.some((b) => b.type === 'tool_result')) return false;
    text = c.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  } else return false;
  text = text.trim();
  if (!text) return false;
  if (/^<(local-command-stdout|local-command-stderr|bash-stdout|bash-stderr|system-reminder|task-notification)/.test(text)) return false;
  if (text.startsWith('Caveat:') || text.startsWith('[Request interrupted')) return false;
  return true;
}


// 人が打った発言の時刻（cos day が工数の目安に使う）。会話の中身は返さない。
// 返すのは [{ t, project（~/.claude/projects のフォルダ名）, session, worker（作業用 worktree のセッション＝ほぼ cos send）}]（時刻順）。
export function humanPrompts({ home = homedir(), sinceMs, untilMs }) {
  const root = join(home, '.claude', 'projects');
  const out = [];
  if (!existsSync(root)) return out;
  for (const proj of readdirSync(root)) {
    const pdir = join(root, proj);
    let st;
    try { st = statSync(pdir); } catch { continue; }
    if (!st.isDirectory()) continue;
    for (const f of readdirSync(pdir)) {
      if (!f.endsWith('.jsonl')) continue;
      const p = join(pdir, f);
      try { if (statSync(p).mtimeMs < sinceMs) continue; } catch { continue; }
      eachLine(p, ['"type":"user"'], (line) => {
        let d;
        try { d = JSON.parse(line); } catch { return; }
        const t = Date.parse(d.timestamp);
        if (!(t >= sinceMs && t < untilMs) || !isHumanEntry(d)) return;
        out.push({ t, project: proj, session: d.sessionId ?? f.replace(/\.jsonl$/, ''), worker: proj.includes('worktrees-cos-') });
      });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

// 時刻の並びを、gapMs 以内の間を続けた「手を動かしていたまとまり」にする。
// 返すのは { spans: [{ from, to, count }], activeMs（まとまりの長さの合計。1つだけの発言は 0）}。
export function activeSpans(times, gapMs = ACTIVE_GAP) {
  const ts = [...times].sort((a, b) => a - b);
  const spans = [];
  for (const t of ts) {
    const last = spans[spans.length - 1];
    if (last && t - last.to <= gapMs) { last.to = t; last.count++; }
    else spans.push({ from: t, to: t, count: 1 });
  }
  return { spans, activeMs: spans.reduce((a, x) => a + (x.to - x.from), 0) };
}

function emptyWeek(start) {
  return {
    start,
    // 成果
    prs: 0, issues: 0, commits: 0, lines: 0, inbox: 0,
    // 手間
    messages: 0, inboxActs: 0, activeMs: 0,
    // トークン
    calls: 0, inp: 0, w5: 0, w1h: 0, read: 0, out: 0,
    // つまずき
    toolCalls: 0, toolErrors: 0, rejected: 0, denied: 0, hookBlocked: 0, interrupts: 0, pushback: 0,
    // 文脈
    compactAuto: 0, compactManual: 0, clears: 0, rebuilds: 0, rebuildTokens: 0, rebuildsAfterIdle: 0,
    // 道具
    tools: {}, mcp: {}, skills: {}, commands: {}, agents: {}, models: {},
    // 集計の途中だけ使う（記録には残さない）
    _slots: new Map(), _turns: [], _ctx: new Map(),
  };
}

const bump = (o, k, n = 1) => { o[k] = (o[k] ?? 0) + n; };

function blockText(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => (typeof b === 'string' ? b : b?.text ?? '')).join('\n');
  return '';
}

// ツールの結果のエラーを、断った（ユーザー）・止められた（権限のルール・auto mode）・フック・その他に分ける。
export function errorKind(text) {
  const t = String(text).trimStart();
  if (t.startsWith("The user doesn't want to proceed")) return 'rejected';
  if (/^Permission (for this action was denied|to use .* has been denied)/.test(t) || t.startsWith('The server-side auto mode classifier')) return 'denied';
  if (/^(PreToolUse|PostToolUse)[^\n]*hook/.test(t) || /hook (error|blocked)/i.test(t.slice(0, 120))) return 'hook';
  return 'error';
}

function claudeLogs(home, sinceMs, untilMs, weekOf, humanEv, notes, pushback) {
  const root = join(home, '.claude', 'projects');
  if (!existsSync(root)) {
    notes.push(`Claude Code の会話ログがありません（${root}）`);
    return;
  }
  let files = 0;
  let bad = 0;
  for (const proj of readdirSync(root)) {
    const pdir = join(root, proj);
    let st;
    try { st = statSync(pdir); } catch { continue; }
    if (!st.isDirectory()) continue;
    const worker = proj.includes('worktrees-cos-');
    const list = [];
    for (const f of readdirSync(pdir)) {
      const p = join(pdir, f);
      if (f.endsWith('.jsonl')) list.push({ p, sub: false });
      else {
        const sd = join(p, 'subagents');
        if (existsSync(sd)) for (const g of readdirSync(sd)) if (g.endsWith('.jsonl')) list.push({ p: join(sd, g), sub: true });
      }
    }
    for (const { p, sub } of list) {
      if (statSync(p).mtimeMs < sinceMs) continue;
      files++;
      const seen = new Set();
      const seenTool = new Set();
      let lastCall = null;
      const face = !sub && !worker; // ユーザーと話すセッション
      eachLine(p, ['"usage"', '"type":"user"', '"type":"system"'], (line) => {
        let d;
        try { d = JSON.parse(line); } catch { bad++; return; }
        const t = Date.parse(d.timestamp);
        if (!(t >= sinceMs && t < untilMs)) return;
        const w = weekOf(t);
        const sid = `${proj}/${d.sessionId ?? p}`;
        if (d.type === 'assistant' && d.message) {
          // 1つの応答は内容のブロックごとに行が分かれ、どの行にも同じ usage が付く。ツールはブロックの id で、usage は message.id で1回。
          for (const b of Array.isArray(d.message.content) ? d.message.content : []) {
            if (b?.type !== 'tool_use' || !b.name || seenTool.has(b.id)) continue;
            seenTool.add(b.id);
            w.toolCalls++;
            bump(w.tools, b.name);
            if (b.name.startsWith('mcp__')) bump(w.mcp, b.name.split('__')[1]);
            if (b.name === 'Skill' && b.input?.skill) bump(w.skills, String(b.input.skill));
            if ((b.name === 'Agent' || b.name === 'Task')) bump(w.agents, String(b.input?.subagent_type || 'general-purpose'));
          }
          const u = d.message.usage;
          if (!u) return;
          const key = d.message.id ?? d.requestId;
          if (key && seen.has(key)) return;
          seen.add(key);
          if (d.message.model === '<synthetic>') return;
          const cc = u.cache_creation ?? {};
          const wAll = u.cache_creation_input_tokens ?? 0;
          const w1 = cc.ephemeral_1h_input_tokens ?? 0;
          const w5 = cc.ephemeral_5m_input_tokens ?? (cc.ephemeral_1h_input_tokens === undefined ? wAll : 0);
          const inp = u.input_tokens ?? 0;
          const rd = u.cache_read_input_tokens ?? 0;
          w.calls++;
          w.inp += inp;
          w.w5 += w5;
          w.w1h += w1;
          w.read += rd;
          w.out += u.output_tokens ?? 0;
          bump(w.models, d.message.model ?? '?');
          if (w5 + w1 > REBUILD) {
            w.rebuilds++;
            w.rebuildTokens += w5 + w1;
            if (lastCall !== null && t - lastCall > 60 * MIN) w.rebuildsAfterIdle++;
          }
          lastCall = t;
          if (!sub) {
            const s = Math.floor(t / SLOT);
            if (!w._slots.has(s)) w._slots.set(s, new Set());
            w._slots.get(s).add(sid);
            w._ctx.set(sid, Math.max(w._ctx.get(sid) ?? 0, inp + w5 + w1 + rd));
          }
        } else if (d.type === 'user') {
          const c = d.message?.content;
          if (Array.isArray(c)) {
            for (const b of c) {
              if (b?.type !== 'tool_result' || !b.is_error) continue;
              const k = errorKind(blockText(b.content));
              if (k === 'rejected') w.rejected++;
              else if (k === 'denied') w.denied++;
              else if (k === 'hook') w.hookBlocked++;
              else w.toolErrors++;
            }
          }
          if (sub) return;
          const text = blockText(c).trim();
          if (text.startsWith('[Request interrupted by user')) {
            w.interrupts++;
            return;
          }
          if (!face || !isHumanEntry(d)) return;
          w.messages++;
          humanEv.push({ t, sid });
          const cmd = /<command-name>\/?([^<\s]+)<\/command-name>/.exec(text);
          if (cmd) {
            bump(w.commands, cmd[1]);
            if (cmd[1] === 'clear') w.clears++;
          } else if (pushback && pushback(text)) w.pushback++;
        } else if (d.type === 'system' && !sub) {
          if (d.subtype === 'compact_boundary') {
            if (d.compactMetadata?.trigger === 'manual') w.compactManual++;
            else w.compactAuto++;
          } else if (d.subtype === 'turn_duration' && face && Number(d.durationMs) > 0) {
            w._turns.push({ end: t, ms: Number(d.durationMs), sid });
          }
        }
      });
    }
  }
  if (bad) notes.push(`会話ログの読めない行 ${bad}（書きかけの最終行など）`);
  notes.push(`会話ログ ${files} 本を読みました`);
}

function inboxItems(sinceMs, untilMs, weekOf, humanEv, notes) {
  const dir = process.env.COS_INBOX_DIR || join(homedir(), '.cos', 'inbox');
  if (!existsSync(dir)) {
    notes.push(`受け箱がありません（${dir}）`);
    return;
  }
  const inRange = (iso) => {
    const t = Date.parse(iso);
    return t >= sinceMs && t < untilMs ? t : null;
  };
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    let x;
    try { x = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { continue; }
    if (x.status === 'answered' && x.answer?.at) {
      const t = inRange(x.answer.at);
      if (t !== null) { const w = weekOf(t); w.inbox++; w.inboxActs++; humanEv.push({ t, sid: 'inbox' }); }
    }
    if (x.kind === 'message' && x.createdAt) {
      const t = inRange(x.createdAt);
      if (t !== null) { weekOf(t).inboxActs++; humanEv.push({ t, sid: 'inbox' }); }
    }
    if (x.kind === 'brief' && x.status !== 'withdrawn') {
      for (const s of x.brief?.sections ?? []) for (const l of s.lines ?? []) {
        if (!l.result?.at) continue;
        const t = inRange(l.result.at);
        if (t !== null) { const w = weekOf(t); w.inbox++; w.inboxActs++; humanEv.push({ t, sid: 'inbox' }); }
      }
    }
  }
}

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 });
}

// 検索は 1 回 1000 件まで・短い間に打ちすぎると二次の回数制限にかかる。期間をまとめて引き、
// 1000 件に届いたときだけ期間を半分に割って引き直す。週への振り分けは closedAt（マージした PR ではマージの時刻）。
function ghSearch(kind, fromDay, toDay) {
  const args = kind === 'pr'
    ? ['search', 'prs', '--author=@me', '--merged', `--merged-at=${fromDay}..${toDay}`]
    : ['search', 'issues', '--author=@me', `--closed=${fromDay}..${toDay}`];
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
  const got = JSON.parse(gh([...args, '--limit', '1000', '--json', 'closedAt']));
  if (got.length < 1000) return got;
  const a = Date.parse(`${fromDay}T12:00:00`);
  const b = Date.parse(`${toDay}T12:00:00`);
  if (b - a < DAY) throw new Error(`${fromDay} の1日だけで 1000 件を超えました`);
  const mid = a + Math.floor((b - a) / DAY / 2) * DAY;
  return [...ghSearch(kind, fromDay, day(mid)), ...ghSearch(kind, day(mid + DAY), toDay)];
}

function github(sinceMs, untilMs, weekOf, notes) {
  const a = day(sinceMs);
  const b = day(untilMs - 1);
  const count = { pr: 0, issue: 0 };
  try {
    for (const kind of ['pr', 'issue']) {
      for (const x of ghSearch(kind, a, b)) {
        const t = Date.parse(x.closedAt);
        if (!(t >= sinceMs && t < untilMs)) continue;
        weekOf(t)[kind === 'pr' ? 'prs' : 'issues']++;
        count[kind]++;
      }
    }
  } catch (e) {
    notes.push(`GitHub を読めませんでした（${String(e.stderr || e.message).trim().split('\n')[0].slice(0, 160)}）。PR と issue は数えていません`);
    return false;
  }
  notes.push(`GitHub: マージした PR ${count.pr}・閉じた issue ${count.issue}（自分が作ったもの）`);
  return true;
}

function gitRepos(notes, extra = [], useGhq = true) {
  const set = new Set(extra);
  if (useGhq) try {
    for (const p of execFileSync('ghq', ['list', '-p'], { encoding: 'utf8' }).split('\n')) if (p.trim()) set.add(p.trim());
  } catch {
    notes.push('ghq が使えないので、手元の git は COS_METRICS_REPOS のリポジトリだけ数えます');
  }
  for (const p of String(process.env.COS_METRICS_REPOS ?? '').split(':')) if (p.trim()) set.add(p.trim());
  return [...set].filter((p) => existsSync(join(p, '.git')));
}

function git(repo, args) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 });
}

function localCommits(sinceMs, untilMs, weekOf, notes, extraRepos, useGhq) {
  const repos = gitRepos(notes, extraRepos, useGhq);
  const seen = new Set();
  let n = 0;
  for (const repo of repos) {
    let email;
    try { email = git(repo, ['config', 'user.email']).trim(); } catch { continue; }
    if (!email) continue;
    let out;
    try {
      out = git(repo, ['log', '--all', '--no-merges', `--author=${email}`, `--since=${new Date(sinceMs).toISOString()}`, `--until=${new Date(untilMs).toISOString()}`, '--format=@%H %at', '--shortstat']);
    } catch { continue; }
    let cur = null;
    for (const l of out.split('\n')) {
      if (l.startsWith('@')) {
        const [h, at] = l.slice(1).split(' ');
        cur = null;
        if (seen.has(h)) continue;
        seen.add(h);
        const t = Number(at) * 1000;
        if (!(t >= sinceMs && t < untilMs)) continue;
        cur = weekOf(t);
        cur.commits++;
        n++;
      } else if (cur && l.includes('changed')) {
        const ins = /(\d+) insertion/.exec(l);
        const del = /(\d+) deletion/.exec(l);
        cur.lines += (ins ? Number(ins[1]) : 0) + (del ? Number(del[1]) : 0);
      }
    }
  }
  notes.push(`手元の git: ${repos.length} リポジトリ・コミット ${n}（全ブランチ・マージコミットを除く・各リポジトリの user.email）`);
}

// 会話ログが途切れずに残っている最初の日の目安: ログの最終更新日を今日から遡り、5 日続けて1本も無くなる手前の日。
function oldestLog(home) {
  const root = join(home, '.claude', 'projects');
  if (!existsSync(root)) return null;
  const days = new Set();
  for (const proj of readdirSync(root)) {
    const pdir = join(root, proj);
    try {
      for (const f of readdirSync(pdir)) if (f.endsWith('.jsonl')) days.add(day(statSync(join(pdir, f)).mtimeMs));
    } catch { /* フォルダでないもの */ }
  }
  let last = null;
  let miss = 0;
  for (let t = Date.now(); t > Date.now() - 400 * DAY && miss < 5; t -= DAY) {
    if (days.has(day(t))) { last = t; miss = 0; } else miss++;
  }
  if (last === null) return null;
  const d = new Date(last);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}


export function metricsDir() {
  return process.env.COS_METRICS_DIR || join(homedir(), '.cos', 'metrics');
}

const median = (xs) => {
  const v = [...xs].sort((a, b) => a - b);
  if (!v.length) return null;
  return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
};

// 並べた時刻のうち (a, b) にあって、sid が違うものがあるか（二分探索）
function otherBetween(ev, a, b, sid) {
  let lo = 0;
  let hi = ev.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (ev[m].t <= a) lo = m + 1;
    else hi = m;
  }
  for (let i = lo; i < ev.length && ev[i].t < b; i++) if (ev[i].sid !== sid) return true;
  return false;
}

export function collectMetrics({ sinceMs, untilMs, home = homedir(), github: useGithub = true, ghq = true, extraRepos = [], pushback = null, save = true, dir = metricsDir() } = {}) {
  const notes = [];
  const weeks = [];
  for (let s = weekStart(sinceMs); s < untilMs; s = weekStart(s + 8 * DAY)) weeks.push(emptyWeek(s));
  const weekOf = (t) => {
    const s = weekStart(t);
    return weeks.find((w) => w.start === s);
  };
  const humanEv = [];
  claudeLogs(home, sinceMs, untilMs, weekOf, humanEv, notes, pushback);
  inboxItems(sinceMs, untilMs, weekOf, humanEv, notes);
  const githubOk = useGithub && github(sinceMs, untilMs, weekOf, notes);
  if (!useGithub) notes.push('GitHub は読んでいません（--no-github）');
  localCommits(sinceMs, untilMs, weekOf, notes, extraRepos, ghq);

  humanEv.sort((a, b) => a.t - b.t);
  for (let i = 1; i < humanEv.length; i++) {
    const gap = humanEv[i].t - humanEv[i - 1].t;
    if (gap <= ACTIVE_GAP) weekOf(humanEv[i].t).activeMs += gap;
  }
  for (const w of weeks) {
    const sizes = [...w._slots.values()].map((s) => s.size);
    w.parallel = sizes.length ? sizes.reduce((a, b) => a + b, 0) / sizes.length : 0;
    w.parallelMax = sizes.length ? Math.max(...sizes) : 0;
    const ctx = [...w._ctx.values()];
    w.sessions = ctx.length;
    w.ctxMedian = median(ctx);
    w.ctxMax = ctx.length ? Math.max(...ctx) : null;
    w.ctxOver200k = ctx.filter((x) => x > BIG_CTX).length;
    w.turns = w._turns.length;
    w.turnMsTotal = w._turns.reduce((a, x) => a + x.ms, 0);
    w.turnMsMedian = median(w._turns.map((x) => x.ms));
    w.turnsLong = w._turns.filter((x) => x.ms > LONG_TURN).length;
    // 待つ間に別で手を動かした＝ターンの最中に、別のセッション（受け箱を含む）で人の操作があった
    w.turnsOverlap = w._turns.filter((x) => otherBetween(humanEv, x.end - x.ms, x.end, x.sid)).length;
    delete w._slots;
    delete w._ctx;
    delete w._turns;
    w.inputEq = w.inp + 1.25 * w.w5 + 2 * w.w1h + 0.1 * w.read;
    const all = w.inp + w.w5 + w.w1h + w.read;
    w.cacheRead = all ? w.read / all : null;
    w.partial = w.start < sinceMs || w.start + 7 * DAY > untilMs;
  }

  // ログが消えた週は記録で埋める・ログが揃っている終わった週は記録に残す
  const oldest = oldestLog(home);
  let filled = 0;
  let saved = 0;
  for (let i = 0; i < weeks.length; i++) {
    const w = weeks[i];
    const file = join(dir, `${day(w.start)}.json`);
    const covered = oldest !== null && w.start >= oldest;
    const ended = w.start + 7 * DAY <= Math.min(untilMs, Date.now());
    const old = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
    if (!covered && old) {
      // 会話ログ由来の数は記録から。GitHub と git は今も読めるので今回の数（GitHub が読めなかったら記録の数）。
      weeks[i] = { ...emptyWeekPlain(w.start), ...old, commits: w.commits, lines: w.lines, ...(githubOk ? { prs: w.prs, issues: w.issues } : {}), partial: w.partial, fromRecord: true };
      filled++;
      continue;
    }
    if (!githubOk && old) Object.assign(w, { prs: old.prs, issues: old.issues });
    if (save && covered && ended && !w.partial) {
      mkdirSync(dir, { recursive: true });
      const { partial, ...rec } = w;
      writeFileSync(`${file}.tmp`, `${JSON.stringify({ v: 1, savedAt: new Date().toISOString(), ...rec }, null, 2)}\n`);
      renameSync(`${file}.tmp`, file);
      saved++;
    }
  }
  if (oldest !== null && oldest > sinceMs) notes.push(`会話ログは ${day(oldest)} より前がほぼ残っていません（Claude Code の cleanupPeriodDays）。それより前の週は、記録（${dir}）があればそれで埋め、無ければ発言・時間・トークン・つまずきが 0 に見えます`);
  if (filled || saved) notes.push(`記録: ${saved} 週を書き、${filled} 週を記録から埋めました（${dir}）`);
  return { sinceMs, untilMs, weeks, notes, githubOk };
}

function emptyWeekPlain(start) {
  const w = emptyWeek(start);
  delete w._slots;
  delete w._ctx;
  delete w._turns;
  return w;
}


const f1 = (x) => (x === null || x === undefined || !Number.isFinite(x) ? '-' : x.toFixed(1));
const M = (x) => (x === null || x === undefined ? '-' : (x / 1e6).toFixed(1));
const K = (x) => (x === null || x === undefined ? '-' : `${Math.round(x / 1000)}k`);
const H = (ms) => (ms / 3600000).toFixed(1);
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '-');
const n = (x) => (x === undefined || x === null ? '-' : String(x));
const dur = (ms) => (ms === null || ms === undefined ? '-' : ms < MIN ? `${Math.round(ms / 1000)}秒` : `${f1(ms / MIN)}分`);

function top(o, k = 8, prev = null) {
  const e = Object.entries(o ?? {}).sort((a, b) => b[1] - a[1]).slice(0, k);
  if (!e.length) return 'なし';
  return e.map(([name, v]) => `${name} ${v}${prev ? `（前週 ${prev[name] ?? 0}）` : ''}`).join('・');
}

export function metricsMarkdown({ weeks, notes }) {
  const L = [];
  const label = (w) => `${day(w.start)}${w.partial ? '（途中）' : ''}${w.fromRecord ? '＊' : ''}`;
  L.push('#### 成果と手間', '');
  L.push('| 週（月曜から） | マージした PR | 閉じた issue | コミット | 変更行 | 受け箱で片付け | 発言 | 受け箱の操作 | 手を動かした時間 | 並列度（平均/最大） | PR/手を動かした1時間 |');
  L.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const w of weeks) {
    const h = w.activeMs / 3600000;
    L.push(`| ${label(w)} | ${w.prs} | ${w.issues} | ${w.commits} | ${w.lines} | ${w.inbox} | ${w.messages} | ${w.inboxActs} | ${H(w.activeMs)}h | ${f1(w.parallel)}/${n(w.parallelMax)} | ${h ? f1(w.prs / h) : '-'} |`);
  }
  L.push('', '#### つまずきと待ち', '');
  L.push('| 週 | ツール呼び出し | エラー | あなたが断った | ルール・auto mode で止め | フックで止め | 中断 | 訂正らしい発言 | ターン | ターンの中央値 | 10分超 | 待つ間に別で手を動かした |');
  L.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const w of weeks) {
    L.push(`| ${label(w)} | ${n(w.toolCalls)} | ${n(w.toolErrors)}（${pct(w.toolErrors, w.toolCalls)}） | ${n(w.rejected)} | ${n(w.denied)} | ${n(w.hookBlocked)} | ${n(w.interrupts)} | ${n(w.pushback)}（${pct(w.pushback, w.messages)}） | ${n(w.turns)} | ${dur(w.turnMsMedian)} | ${n(w.turnsLong)} | ${n(w.turnsOverlap)}（${pct(w.turnsOverlap, w.turns)}） |`);
  }
  L.push('', '#### トークンと文脈', '');
  L.push('| 週 | API 呼び出し | 入力換算 | 出力 | キャッシュ読み | 入力換算/PR | セッション | 最大文脈（中央/最大） | 200k 超 | 自動要約/手動 | /clear | 書き直し（回・量・1時間超の後） |');
  L.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const w of weeks) {
    L.push(`| ${label(w)} | ${w.calls} | ${M(w.inputEq)}M | ${M(w.out)}M | ${w.cacheRead === null || w.cacheRead === undefined ? '-' : `${(w.cacheRead * 100).toFixed(1)}%`} | ${w.prs ? `${M(w.inputEq / w.prs)}M` : '-'} | ${n(w.sessions)} | ${K(w.ctxMedian)}/${K(w.ctxMax)} | ${n(w.ctxOver200k)} | ${n(w.compactAuto)}/${n(w.compactManual)} | ${n(w.clears)} | ${n(w.rebuilds)}・${M(w.rebuildTokens)}M・${n(w.rebuildsAfterIdle)} |`);
  }
  // 道具は、最後の終わった週を前の週と並べる
  const done = weeks.filter((w) => !w.partial);
  const last = done[done.length - 1];
  const prev = done[done.length - 2];
  if (last) {
    L.push('', `#### 道具（${day(last.start)} の週${prev ? `・括弧は前週 ${day(prev.start)}` : ''}）`, '');
    L.push(`- ツール: ${top(last.tools, 10, prev?.tools)}`);
    L.push(`- MCP サーバー: ${top(last.mcp, 8, prev?.mcp)}`);
    L.push(`- スキル: ${top(last.skills, 8, prev?.skills)}`);
    L.push(`- スラッシュコマンド: ${top(last.commands, 8, prev?.commands)}`);
    L.push(`- サブエージェント: ${top(last.agents, 8, prev?.agents)}`);
    L.push(`- モデル（API 呼び出し）: ${top(last.models, 6, prev?.models)}`);
  }
  L.push('');
  L.push('- 成果: マージした PR・閉じた issue は GitHub で自分が作ったもの。コミットは手元の git の自分のメールアドレスのもの（全ブランチ）。受け箱で片付け＝答えた項目＋今朝のまとめで片付けた行。');
  L.push('- 手間: 発言＝会話で打ったもの（作業用 worktree のセッションは除く）。手を動かした時間＝発言と受け箱の操作の間が 10 分以内ならその間を足したもの。並列度＝メインのセッションが動いていた 10 分の枠ごとのセッション数。');
  L.push('- つまずき: エラー＝ツールの結果がエラーのもの（断った・止められたを除く）。訂正らしい発言＝振り返りの ★ と同じ判定。待つ間に別で手を動かした＝ターンの最中に別のセッションか受け箱で操作したターン。');
  L.push(`- 文脈: 最大文脈＝セッションごとの1回の呼び出しの入力の最大。書き直し＝1回で ${REBUILD / 1000}k を超えてキャッシュに書いた呼び出し。入力換算＝新規 + 5分書き×1.25 + 1時間書き×2 + キャッシュ読み×0.1（API の料金比）。`);
  L.push('- ＊＝会話ログが消えた週で、記録から埋めたもの。');
  for (const x of notes) L.push(`- ${x}`);
  return L;
}

function gitTop(cwd) {
  try {
    return [execFileSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()];
  } catch {
    return [];
  }
}

// cos metrics。cos.mjs から呼ぶときは pushback（訂正らしい発言の判定）と足すリポジトリを渡す。
export function main(argv, { pushback = null, extraRepos = [] } = {}) {
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opt.json = true;
    else if (a === '--no-github') opt.noGithub = true;
    else if (a === '--no-save') opt.noSave = true;
    else if (['--weeks', '--since', '--until'].includes(a)) opt[a.slice(2)] = argv[++i];
    else {
      console.error('使い方: cos metrics [--weeks N(既定 8)] [--since ISO] [--until ISO] [--no-github] [--no-save] [--json]');
      process.exit(2);
    }
  }
  const untilMs = opt.until ? Date.parse(opt.until) : Date.now();
  const sinceMs = opt.since ? Date.parse(opt.since) : weekStart(untilMs) - (Number(opt.weeks ?? 8) - 1) * 7 * DAY;
  if (!(sinceMs < untilMs)) {
    console.error('期間の始まりが終わりより後です');
    process.exit(2);
  }
  const r = collectMetrics({ sinceMs, untilMs, github: !opt.noGithub, save: !opt.noSave, pushback, extraRepos: [...gitTop(process.cwd()), ...extraRepos] });
  if (opt.json) console.log(JSON.stringify(r, null, 2));
  else console.log(metricsMarkdown(r).join('\n'));
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));

// cos self-test から呼ぶ。偽の会話ログ・受け箱・記録で数え方を確かめる（GitHub と ghq は使わない）。
export function selfTestMetrics(assert, { mkdtempSync, rmSync, mkdirSync: mk, writeFileSync: wf, tmpdir }) {
  const tmp = mkdtempSync(join(tmpdir(), 'cos-metrics-selftest-'));
  const saved = process.env.COS_INBOX_DIR;
  try {
    const mon = new Date(2026, 11, 7, 0, 0).getTime(); // 月曜
    assert(weekStart(new Date(2026, 11, 13, 23, 0).getTime()) === mon && weekStart(mon) === mon, 'metrics: 週は月曜 0 時から');
    assert(errorKind("The user doesn't want to proceed with this tool use.") === 'rejected' && errorKind('Permission for this action was denied by the auto mode classifier') === 'denied'
      && errorKind('Permission to use Bash with command ls has been denied.') === 'denied' && errorKind('PreToolUse:Bash hook error: blocked') === 'hook' && errorKind('Exit code 1') === 'error', 'metrics: エラーの分け方');
    const T = (d, h, m = 0, s = 0) => new Date(2026, 11, d, h, m, s).toISOString();
    const human = (t, text, sid = 's1') => JSON.stringify({ type: 'user', timestamp: t, sessionId: sid, origin: { kind: 'human' }, message: { role: 'user', content: text } });
    const call = (t, id, sid, u, content = []) => JSON.stringify({ type: 'assistant', timestamp: t, sessionId: sid, message: { id, model: 'm', usage: u, content } });
    const result = (t, text, err) => JSON.stringify({ type: 'user', timestamp: t, sessionId: 's1', message: { role: 'user', content: [{ type: 'tool_result', content: text, is_error: err }] } });
    const sys = (t, x) => JSON.stringify({ type: 'system', timestamp: t, sessionId: 's1', ...x });
    const U = { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 50, cache_creation: { ephemeral_1h_input_tokens: 100, ephemeral_5m_input_tokens: 0 } };
    const BIG = { input_tokens: 0, cache_creation_input_tokens: 30000, cache_read_input_tokens: 0, output_tokens: 1, cache_creation: { ephemeral_1h_input_tokens: 30000, ephemeral_5m_input_tokens: 0 } };
    const proj = join(tmp, '.claude', 'projects', 'p');
    mk(proj, { recursive: true });
    wf(join(proj, 's1.jsonl'), [
      human(T(8, 10, 0), 'はじめ'),
      human(T(8, 10, 5), 'いや、そうじゃなくて'), // 5 分後 → 手を動かした時間に 5 分。訂正らしい
      human(T(8, 11, 0), '<command-name>/clear</command-name>'), // 55 分後 → 足さない
      JSON.stringify({ type: 'user', timestamp: T(8, 11, 1), isMeta: true, message: { role: 'user', content: 'meta' } }),
      JSON.stringify({ type: 'user', timestamp: T(8, 11, 1), isCompactSummary: true, message: { role: 'user', content: 'なぜ' } }),
      result(T(8, 11, 2), 'Exit code 1', true),
      result(T(8, 11, 2), "The user doesn't want to proceed with this tool use.", true),
      result(T(8, 11, 2), 'Permission for this action was denied by the auto mode classifier', true),
      result(T(8, 11, 2), 'ok', false),
      human(T(8, 11, 3), '[Request interrupted by user]'),
      human(T(8, 11, 4), '<local-command-stdout>x</local-command-stdout>'),
      call(T(8, 10, 1), 'a', 's1', U, [{ type: 'tool_use', id: 't1', name: 'Bash' }]),
      call(T(8, 10, 1), 'a', 's1', U, [{ type: 'tool_use', id: 't2', name: 'mcp__notes__search' }]), // 同じ応答の2つ目のブロック
      call(T(8, 10, 2), 'b', 's1', U, [{ type: 'tool_use', id: 't3', name: 'Skill', input: { skill: 'review' } }]),
      call(T(8, 12, 0), 'd', 's1', BIG), // 2 時間近く空いて書き直し
      sys(T(8, 10, 2), { subtype: 'turn_duration', durationMs: 120000 }), // 10:00〜10:02。その間に s9 で発言
      sys(T(8, 12, 0), { subtype: 'turn_duration', durationMs: 11 * 60000 }), // 10 分超
      sys(T(8, 12, 1), { subtype: 'compact_boundary', compactMetadata: { trigger: 'auto' } }),
      '{"type":"user","timestamp":"書きかけ',
    ].join('\n'));
    wf(join(proj, 's2.jsonl'), call(T(8, 10, 3), 'c', 's2', U));
    wf(join(proj, 's9.jsonl'), human(T(8, 10, 1), 'べつのセッション', 's9'));
    const wproj = join(tmp, '.claude', 'projects', 'x--claude-worktrees-cos-job');
    mk(wproj, { recursive: true });
    wf(join(wproj, 'w.jsonl'), human(T(8, 10, 4), '依頼書 …'));
    const inbox = join(tmp, 'inbox');
    mk(inbox, { recursive: true });
    wf(join(inbox, 'a.json'), JSON.stringify({ kind: 'ask', status: 'answered', answer: { at: T(8, 11, 8) } }));
    process.env.COS_INBOX_DIR = inbox;
    const rec = join(tmp, 'rec');
    const r = collectMetrics({ sinceMs: mon, untilMs: mon + 7 * DAY, home: tmp, github: false, ghq: false, pushback: (x) => /そうじゃなく/.test(x), dir: rec });
    const w = r.weeks[0];
    assert(r.weeks.length === 1, `metrics: 1 週 ${r.weeks.length}`);
    assert(w.messages === 4, `metrics: 人の発言だけ・作業用 worktree は除く ${w.messages}`);
    assert(w.calls === 4 && w.w1h === 30300 && w.read === 3000, `metrics: 同じ message.id は1回 ${JSON.stringify(w)}`);
    assert(w.toolCalls === 3 && w.tools.Bash === 1 && w.mcp.notes === 1 && w.skills.review === 1, `metrics: ツールはブロックごとに1回 ${JSON.stringify(w.tools)}`);
    assert(w.toolErrors === 1 && w.rejected === 1 && w.denied === 1 && w.hookBlocked === 0 && w.interrupts === 1 && w.pushback === 1, `metrics: つまずき ${JSON.stringify(w)}`);
    assert(w.clears === 1 && w.commands.clear === 1 && w.compactAuto === 1, 'metrics: /clear と自動要約');
    assert(w.rebuilds === 1 && w.rebuildsAfterIdle === 1 && w.ctxMax === 30000, `metrics: 書き直しと最大文脈 ${w.rebuilds} ${w.rebuildsAfterIdle} ${w.ctxMax}`);
    assert(w.turns === 2 && w.turnsLong === 1 && w.turnsOverlap === 1, `metrics: ターン・10 分超・待つ間の操作 ${w.turns} ${w.turnsLong} ${w.turnsOverlap}`);
    assert(w.activeMs === 13 * MIN, `metrics: 手を動かした時間 ${w.activeMs / MIN}`);
    assert(w.inbox === 1 && w.inboxActs === 1, 'metrics: 受け箱の答え');
    assert(w.parallel === 1.5 && w.parallelMax === 2, `metrics: 並列度 ${w.parallel}`);
    assert(r.notes.some((x) => x.includes('読めない行 1')), 'metrics: 読めない行を数える');
    const md = metricsMarkdown(r).join('\n');
    assert(md.includes('| 2026-12-07 |') && md.includes('#### 道具') && md.includes('Bash 1'), `metrics: 表 ${md}`);
    assert(!JSON.stringify(r).includes('そうじゃなく'), 'metrics: 発言の本文を持たない');
    // 記録: ログの揃っていない週は記録で埋める
    mk(rec, { recursive: true });
    const old = new Date(2025, 0, 6).getTime();
    wf(join(rec, `${day(old)}.json`), JSON.stringify({ v: 1, start: old, messages: 42, activeMs: 3600000, tools: { Read: 9 } }));
    const r2 = collectMetrics({ sinceMs: old, untilMs: old + 7 * DAY, home: tmp, github: false, ghq: false, save: false, dir: rec });
    assert(r2.weeks[0].fromRecord && r2.weeks[0].messages === 42, `metrics: 記録で埋める ${JSON.stringify(r2.weeks[0])}`);
    assert(metricsMarkdown(r2).join('\n').includes('2025-01-06＊'), 'metrics: 記録から埋めた週の印');
  } finally {
    if (saved === undefined) delete process.env.COS_INBOX_DIR;
    else process.env.COS_INBOX_DIR = saved;
    rmSync(tmp, { recursive: true, force: true });
  }
}
