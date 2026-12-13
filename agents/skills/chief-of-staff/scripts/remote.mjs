// 別の Mac の受け箱を、手元の受け箱の画面に並べる（取り込みと中継）。
// 設定（remotes.json）に並べた受け箱の API を手元のサーバーが取りに行き、手元の項目・CoS・TODO と混ぜて画面に返す。
// 画面からの操作（答え・既読・指示・TODO の済）は、項目や宛先に付けた印（@<名前>:）を見て、その受け箱の同じ API へ中継する。
// 中継先は設定に書いた URL だけ（要求の中身から URL を作らない）。承認待ち（/api/approvals）は取り込まない・中継しない。
// つなぎ方（Tailscale の Serve・SSH のトンネル）と認証はこの外（つなぎ方の側で守る）。
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const REMOTE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
export const REMOTE_TIMEOUT_MS = 2500; // 一覧（items・chiefs・todos）を取りに行って諦めるまで
export const REMOTE_FORWARD_TIMEOUT_MS = 20_000; // 中継（画像つきの答え・ファイルの中身）を諦めるまで
export const REMOTE_RETRY_MS = 10_000; // 取りに行けなかった後、この間は取りに行かずに「つながらない」と返す
const SSE_IDLE_MS = 50_000; // 押し出しが何も届かない（向こうは 20 秒ごとに ping を打つ）まま、この間たったらつなぎ直す
const SSE_RETRY_MAX_MS = 30_000;

// 設定の置き場所。COS_REMOTES_FILE、受け箱を差し替えているとき（COS_INBOX_DIR＝試験）は <受け箱>/.remotes.json、ふだんは ~/.cos/remotes.json
export function remotesFile(env = process.env) {
  if (env.COS_REMOTES_FILE) return resolve(env.COS_REMOTES_FILE);
  return env.COS_INBOX_DIR ? join(resolve(env.COS_INBOX_DIR), '.remotes.json') : join(homedir(), '.cos', 'remotes.json');
}

// [{ "name": "home-mac", "url": "http://127.0.0.1:17788" }] を読む。形が違えば Error（どこが違うかの文）。
export function parseRemotes(text) {
  const j = JSON.parse(text);
  if (!Array.isArray(j)) throw new Error('remotes.json は [{ "name", "url" }] の配列にしてください');
  const seen = new Set();
  return j.map((r, i) => {
    const name = r?.name;
    if (typeof name !== 'string' || !REMOTE_NAME_RE.test(name)) throw new Error(`${i + 1} 件目の name は英数字・-・_ の 32 字までにしてください: ${JSON.stringify(name)}`);
    if (seen.has(name)) throw new Error(`name が重なっています: ${name}`);
    seen.add(name);
    let u;
    try {
      u = new URL(String(r.url ?? ''));
    } catch {
      throw new Error(`${name} の url が読めません: ${JSON.stringify(r.url)}`);
    }
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) {
      throw new Error(`${name} の url は http(s)://<ホスト>:<ポート> だけにしてください（パス・クエリ・利用者名は書かない）: ${r.url}`);
    }
    return { name, url: u.origin };
  });
}

// 無ければ空。読めなければ { remotes: [], error }。
export function readRemotes(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return { remotes: [], error: null };
  }
  try {
    return { remotes: parseRemotes(text), error: null };
  } catch (e) {
    return { remotes: [], error: `${file}: ${e.message}` };
  }
}

// ───────── 印（@<名前>:）。項目の id・CoS の dir に付けて、手元のものと分ける ─────────
// 手元の id は英数字で始まり、dir は絶対パスなので、@ で始まるものは別の Mac のもの。

export const remoteKey = (name, s) => `@${name}:${s}`;
export function splitRemote(s) {
  const m = /^@([A-Za-z0-9][A-Za-z0-9_-]{0,31}):([\s\S]+)$/.exec(typeof s === 'string' ? s : '');
  return m ? { name: m[1], key: m[2] } : null;
}
// 画面に出す CoS の名前。手元の CoS と同じ名前でも分かれ、絞り込み（名前で選ぶ）と色も分かれる
export const remoteChiefName = (remote, name) => `${name}@${remote}`;

// ───────── 向こうの API の応答 → 手元の画面の形（純関数） ─────────

const ITEM_REF_KEYS = ['replyTo', 'inReplyTo', 'supersedes', 'supersededBy', 'derivedFrom'];

function relink(url, id) {
  return typeof url === 'string' && url.startsWith('/api/items/') ? url.replace(/^\/api\/items\/[^/]+\//, `/api/items/${encodeURIComponent(id)}/`) : url;
}

export function remoteItem(remote, it) {
  const k = (v) => (v ? remoteKey(remote, v) : v);
  const id = k(it.id);
  const out = { ...it, id, remote };
  if (it.chief) out.chief = { ...it.chief, name: remoteChiefName(remote, it.chief.name), dir: k(it.chief.dir) };
  for (const key of ITEM_REF_KEYS) if (key in it) out[key] = k(it[key]);
  if (it.briefLine) out.briefLine = { ...it.briefLine, item: k(it.briefLine.item) };
  if (it.brief?.sections) {
    out.brief = { ...it.brief, sections: it.brief.sections.map((s) => ({ ...s, lines: (s.lines ?? []).map((l) => ('carriedTo' in l ? { ...l, carriedTo: k(l.carriedTo) } : l)) })) };
  }
  if (Array.isArray(it.links)) out.links = it.links.map((l) => ({ ...l, url: relink(l.url, id) }));
  if (Array.isArray(it.images)) out.images = it.images.map((x) => ({ ...x, url: relink(x.url, id) }));
  if (Array.isArray(it.answer?.images)) out.answer = { ...it.answer, images: it.answer.images.map((x) => ({ ...x, url: relink(x.url, id) })) };
  return out;
}

export function remoteChief(remote, c, { seenAt = null, down = false, error = null } = {}) {
  const k = (v) => (v ? remoteKey(remote, v) : v);
  return {
    ...c,
    name: remoteChiefName(remote, c.name),
    dir: k(c.dir),
    workers: down ? [] : (c.workers ?? []).map((w) => ({ ...w, replyTo: k(w.replyTo ?? null) })),
    unread: down ? 0 : c.unread ?? 0,
    remote: { name: remote, down, seenAt, error },
  };
}

function remoteTodo(remote, t) {
  const k = (v) => remoteKey(remote, v);
  return { ...t, items: (t.items ?? []).map(k), ...(t.talks ? { talks: t.talks.map(k) } : {}) };
}

export function remoteBoard(remote, b) {
  return { ...b, name: remoteChiefName(remote, b.name), dir: remoteKey(remote, b.dir), remote, files: (b.files ?? []).map((f) => ({ ...f, todos: (f.todos ?? []).map((t) => remoteTodo(remote, t)) })) };
}

// 中継した応答を手元の形に。経路ごとに中身が違う
export function remoteResponse(remote, kind, json) {
  if (!json || typeof json !== 'object' || 'error' in json) return json && typeof json.error === 'string' ? { ...json, error: `${remote}: ${json.error}` } : json;
  if (kind === 'item') return remoteItem(remote, json);
  if (kind === 'todo') return { ...json, todo: json.todo ? remoteTodo(remote, json.todo) : json.todo };
  return json;
}

// ───────── 混ぜる ─────────

const KIND_ORDER = { ask: 0, review: 1, todo: 2, tell: 3, brief: 4, message: 5 };
const closedAt = (x) => x.answer?.at ?? x.readAt ?? x.withdrawnAt ?? x.createdAt;

// parts: [{ remote, json }]（json が null＝取れなかった）
export function mergeItems(local, parts) {
  const ok = parts.filter((p) => p.json && Array.isArray(p.json.items));
  if (!ok.length) return local;
  const all = [...local.items, ...ok.flatMap((p) => p.json.items.map((x) => remoteItem(p.remote, x)))];
  const open = all.filter((x) => x.status === 'open').sort((a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) || String(a.createdAt).localeCompare(String(b.createdAt)));
  const closed = all.filter((x) => x.status !== 'open').sort((a, b) => String(closedAt(b)).localeCompare(String(closedAt(a))));
  const counts = { ...local.counts };
  for (const p of ok) for (const [k, v] of Object.entries(p.json.counts ?? {})) counts[k] = (counts[k] ?? 0) + (Number(v) || 0);
  const sum = (key) => (Number(local[key]) || 0) + ok.reduce((a, p) => a + (Number(p.json[key]) || 0), 0);
  return {
    ...local,
    counts,
    waiting: sum('waiting'),
    unreadMessages: sum('unreadMessages'),
    skipped: sum('skipped'),
    chiefs: [...new Set([...(local.chiefs ?? []), ...ok.flatMap((p) => (p.json.chiefs ?? []).map((n) => remoteChiefName(p.remote, n)))])].sort(),
    items: [...open, ...closed],
  };
}

// parts: [{ remote, json, seenAt, error, last }]。取れなかった Mac は、最後に見えた CoS を「つながらない」で出す（一度も見えていなければ Mac の名前の1件）
export function mergeChiefs(local, parts) {
  const out = [...local.chiefs];
  for (const p of parts) {
    if (p.json && Array.isArray(p.json.chiefs)) {
      out.push(...p.json.chiefs.map((c) => remoteChief(p.remote, c, { seenAt: p.seenAt })));
      continue;
    }
    const last = p.last?.length ? p.last : [{ name: '', dir: '/', watch: null, seenAt: null, retro: null, error: null }];
    out.push(...last.map((c) => {
      const r = remoteChief(p.remote, c, { seenAt: p.seenAt, down: true, error: p.error });
      return c.name ? r : { ...r, name: `@${p.remote}` };
    }));
  }
  return { ...local, chiefs: out };
}

export function mergeTodos(local, parts) {
  return { ...local, chiefs: [...local.chiefs, ...parts.filter((p) => p.json && Array.isArray(p.json.chiefs)).flatMap((p) => p.json.chiefs.map((b) => remoteBoard(p.remote, b)))] };
}

// ───────── 中継の行き先（純関数） ─────────
// 画面からの要求が別の Mac 宛てなら { remote, method, path, query, body, kind }、手元のものなら null。
// 形が違えば { error, status }。path・query は決まった形に組み直す（要求の文字をそのまま URL にしない）。
export function planForward(method, pathname, query, body) {
  let seg;
  try {
    seg = pathname.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  if (seg[0] !== 'api') return null;
  const enc = encodeURIComponent;
  const bad = (status, error) => ({ status, error });
  // 項目: GET /api/items/:id[/links|images|answer-images/:n]・POST /api/items/:id/answer|read|unlink|lines/:lineId
  if (seg[1] === 'items' && seg.length >= 3) {
    const r = splitRemote(seg[2]);
    if (!r) return null;
    const rest = seg.slice(3);
    const okGet = method === 'GET' && (rest.length === 0 || (rest.length === 2 && ['links', 'images', 'answer-images'].includes(rest[0]) && /^\d{1,3}$/.test(rest[1])));
    const okPost = method === 'POST' && ((rest.length === 1 && ['answer', 'read', 'unlink'].includes(rest[0])) || (rest.length === 2 && rest[0] === 'lines'));
    if (!okGet && !okPost) return bad(404, 'そういう API はありません（別の Mac の項目）');
    return { remote: r.name, method, path: `/api/items/${[r.key, ...rest].map(enc).join('/')}`, query: null, body: method === 'POST' ? body ?? {} : null, kind: rest.length === 0 || method === 'POST' ? 'item' : 'raw' };
  }
  // 報告書・リストのファイル: ?to=<dir>
  if (method === 'GET' && seg.length === 3 && ((seg[1] === 'chiefs' && seg[2] === 'report') || (seg[1] === 'lists' && (seg[2] === 'file' || seg[2] === 'items')))) {
    const r = splitRemote(query.get('to'));
    if (!r) return null;
    const q = new URLSearchParams({ to: r.key });
    const extra = seg[1] === 'chiefs' ? 'worker' : 'list';
    if (query.has(extra)) q.set(extra, query.get(extra));
    if (seg[2] === 'items' && query.get('fresh') === '1') q.set('fresh', '1');
    return { remote: r.name, method, path: `/api/${seg[1]}/${seg[2]}`, query: q, body: null, kind: 'raw' };
  }
  // 指示・TODO: 本文の to
  const isMsg = seg[1] === 'messages' && seg.length === 2;
  const isTodo = seg[1] === 'todos' && (seg.length === 2 || (seg.length === 3 && seg[2] === 'done'));
  if (method === 'POST' && (isMsg || isTodo)) {
    const r = splitRemote(body?.to);
    if (!r) return null;
    const b = { ...body, to: r.key };
    if (isMsg) {
      // 返事の相手・まとめの行・派生元は、同じ Mac の項目だけ（手元の項目を向こうの CoS へは送れない）
      for (const [get, set] of [[() => b.replyTo, (v) => { b.replyTo = v; }], [() => b.briefLine?.item, (v) => { b.briefLine = { ...b.briefLine, item: v }; }], [() => b.derivedFrom, (v) => { b.derivedFrom = v; }]]) {
        const v = get();
        if (!v) continue;
        const x = splitRemote(v);
        if (!x || x.name !== r.name) return bad(400, `別の Mac（${r.name}）の CoS へは、その Mac の項目にだけ返事できます: ${v}`);
        set(x.key);
      }
    }
    return { remote: r.name, method, path: `/api/${seg.slice(1).map(enc).join('/')}`, query: null, body: b, kind: isMsg ? 'item' : 'todo' };
  }
  return null;
}

// ───────── 取りに行く・中継する・押し出しをつなぐ（状態を持つ） ─────────
// list: () => { remotes, error }。onChange: 向こうが変わった・つながった・切れたときに呼ぶ（手元の画面に change を流す）。
export function remoteHub({ list, onChange = () => {}, fetchImpl = fetch, timeoutMs = REMOTE_TIMEOUT_MS, forwardTimeoutMs = REMOTE_FORWARD_TIMEOUT_MS, retryMs = REMOTE_RETRY_MS, sse = true, log = (s) => process.stderr.write(`${s}\n`), syncMs = 5000 }) {
  const st = new Map(); // name → { url, up, seenAt, failAt, error, last（最後に見えた CoS）, stop }
  let lastErr = null;
  const conf = () => {
    const { remotes, error } = list();
    if (error && error !== lastErr) log(`cos inbox: 別の Mac の設定を読めません: ${error}`);
    lastErr = error;
    return remotes;
  };
  const stateOf = (r) => {
    let s = st.get(r.name);
    if (!s || s.url !== r.url) {
      s?.stop?.();
      s = { url: r.url, up: null, seenAt: null, failAt: 0, error: null, last: null, stop: null };
      st.set(r.name, s);
      if (sse) s.stop = listen(r.name, s);
    }
    return s;
  };
  const mark = (s, ok, error = null) => {
    const was = s.up;
    if (ok) {
      s.up = true;
      s.seenAt = new Date().toISOString();
      s.error = null;
    } else {
      s.up = false;
      s.failAt = Date.now();
      s.error = error;
    }
    if (was !== s.up && was !== null) onChange();
  };
  const why = (e) => {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return '時間内に返事がありません';
    const code = e?.cause?.code ?? e?.code;
    return { ECONNREFUSED: '受け箱のサーバーが動いていません', UND_ERR_SOCKET: 'つなぎが切れました', ENOTFOUND: 'ホストが見つかりません', EHOSTUNREACH: 'ホストに届きません', ECONNRESET: 'つなぎが切れました' }[code] ?? String(code ?? e?.message ?? e);
  };

  async function call(name, s, method, path, query, body, ms) {
    const url = `${s.url}${path}${query && [...query].length ? `?${query}` : ''}`;
    const res = await fetchImpl(url, {
      method,
      headers: method === 'POST' ? { 'content-type': 'application/json' } : {},
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
      signal: AbortSignal.timeout(ms),
      redirect: 'error',
    });
    return res;
  }

  // 一覧を全部の Mac から取る。つながらないと分かっている Mac には行かない（画面の読み込みを待たせない）
  async function getAll(path, query) {
    const rs = conf();
    return Promise.all(rs.map(async (r) => {
      const s = stateOf(r);
      const base = { remote: r.name };
      if (s.up === false && Date.now() - s.failAt < retryMs) return { ...base, json: null, seenAt: s.seenAt, error: s.error, last: s.last };
      try {
        const res = await call(r.name, s, 'GET', path, query, null, timeoutMs);
        const json = await res.json().catch(() => null);
        if (!res.ok || !json) throw new Error(json?.error ?? `HTTP ${res.status}`);
        mark(s, true);
        if (path === '/api/chiefs' && Array.isArray(json.chiefs)) s.last = json.chiefs.map((c) => ({ name: c.name, dir: c.dir, seenAt: c.seenAt, watch: c.watch, retro: c.retro ?? null, lists: c.lists }));
        return { ...base, json, seenAt: s.seenAt };
      } catch (e) {
        mark(s, false, why(e));
        return { ...base, json: null, seenAt: s.seenAt, error: s.error, last: s.last };
      }
    }));
  }

  async function merged(pathname, query, local) {
    if (!conf().length) return local;
    // 未対応だけ（?status=open）のほかのクエリは向こうへ渡さない
    const q = pathname === '/api/items' && query.get('status') === 'open' ? new URLSearchParams({ status: 'open' }) : null;
    const parts = await getAll(pathname, q);
    if (pathname === '/api/items') return mergeItems(local, parts);
    if (pathname === '/api/chiefs') return mergeChiefs(local, parts);
    if (pathname === '/api/todos') return mergeTodos(local, parts);
    return local;
  }

  // 1件を中継する。返すのは { status, json } か { status, body, type, headers }
  async function forward(plan) {
    const r = conf().find((x) => x.name === plan.remote);
    if (!r) return { status: 404, json: { error: `別の Mac「${plan.remote}」は remotes.json にありません` } };
    const s = stateOf(r);
    try {
      const res = await call(r.name, s, plan.method, plan.path, plan.query, plan.body, forwardTimeoutMs);
      mark(s, true);
      const type = res.headers.get('content-type') ?? 'application/octet-stream';
      if (/^application\/json\b/i.test(type)) {
        const json = await res.json().catch(() => ({ error: '応答が読めません' }));
        return { status: res.status, json: remoteResponse(r.name, plan.kind, json) };
      }
      const headers = {};
      const csp = res.headers.get('content-security-policy');
      if (csp) headers['Content-Security-Policy'] = csp;
      return { status: res.status, body: Buffer.from(await res.arrayBuffer()), type, headers };
    } catch (e) {
      mark(s, false, why(e));
      return { status: 502, json: { error: `${r.name} につながりません（${s.error}）` } };
    }
  }

  // 向こうの押し出し（/api/events）をつなぎっぱなしにし、change が来たら手元の画面へ。つながった・切れたも知らせる
  function listen(name, s) {
    let stopped = false;
    let ctl = null;
    let wait = 1000;
    let timer = null;
    const loop = async () => {
      while (!stopped) {
        ctl = new AbortController();
        let idle = null;
        const kick = () => {
          clearTimeout(idle);
          idle = setTimeout(() => ctl.abort(), SSE_IDLE_MS);
        };
        const connectTimer = setTimeout(() => ctl.abort(), timeoutMs);
        try {
          const res = await fetchImpl(`${s.url}/api/events`, { signal: ctl.signal, redirect: 'error' });
          clearTimeout(connectTimer);
          if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`);
          kick();
          const reader = res.body.getReader();
          let buf = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            kick();
            buf += Buffer.from(value).toString('utf8');
            let i;
            while ((i = buf.indexOf('\n\n')) >= 0) {
              const block = buf.slice(0, i);
              buf = buf.slice(i + 2);
              const ev = /^event: (\S+)/m.exec(block)?.[1];
              if (ev === 'hello') {
                wait = 1000;
                const was = s.up;
                mark(s, true); // 切れていたのが戻ったら mark が知らせる
                if (was === null) onChange(); // 初めてつながったら画面に取り直させる
              } else if (ev === 'change') {
                mark(s, true);
                onChange();
              } else {
                s.seenAt = new Date().toISOString();
              }
            }
          }
          throw new Error('押し出しが切れました');
        } catch (e) {
          clearTimeout(connectTimer);
          if (stopped) break;
          mark(s, false, why(e));
        } finally {
          clearTimeout(idle);
        }
        await new Promise((r) => { timer = setTimeout(r, wait); });
        wait = Math.min(wait * 2, SSE_RETRY_MAX_MS);
      }
    };
    loop();
    return () => {
      stopped = true;
      clearTimeout(timer);
      ctl?.abort();
    };
  }

  // 設定の変更（足した・消した・URL を変えた）に押し出しのつなぎを合わせる
  const sync = () => {
    const rs = conf();
    for (const r of rs) stateOf(r);
    for (const [name, s] of st) {
      if (!rs.some((r) => r.name === name)) {
        s.stop?.();
        st.delete(name);
      }
    }
  };
  sync();
  const syncTimer = setInterval(sync, syncMs);
  syncTimer.unref?.();
  return {
    active: () => conf().length > 0,
    merged,
    forward,
    state: (name) => st.get(name) ?? null,
    close() {
      clearInterval(syncTimer);
      for (const s of st.values()) s.stop?.();
      st.clear();
    },
  };
}

// ───────── 自己テスト（cos self-test から呼ぶ） ─────────
// 純関数のほか、受け箱のサーバーを2つ（手元・別の Mac に見立てたもの）立てて、取り込み・中継・押し出し・切れたときを試す。
export async function selfTestRemote(assert, { mkdtempSync, rmSync, writeFileSync, tmpdir }) {
  const throwsMsg = (fn) => {
    try {
      fn();
      return null;
    } catch (e) {
      return e.message;
    }
  };
  // 設定
  assert(JSON.stringify(parseRemotes('[{"name":"home-mac","url":"http://127.0.0.1:17788/"}]')) === '[{"name":"home-mac","url":"http://127.0.0.1:17788"}]', 'remote: 設定を読む（末尾の / は落とす）');
  assert(throwsMsg(() => parseRemotes('{}')) && throwsMsg(() => parseRemotes('[{"name":"../x","url":"http://a"}]')) && throwsMsg(() => parseRemotes('[{"name":"a","url":"file:///x"}]'))
    && throwsMsg(() => parseRemotes('[{"name":"a","url":"http://a/api"}]')) && throwsMsg(() => parseRemotes('[{"name":"a","url":"http://u:p@a"}]'))
    && throwsMsg(() => parseRemotes('[{"name":"a","url":"http://a"},{"name":"a","url":"http://b"}]')), 'remote: 名前・URL の形が違う・重なる設定は断る');
  const tmp = mkdtempSync(join(tmpdir(), 'cos-remote-'));
  try {
    assert(readRemotes(join(tmp, 'none.json')).remotes.length === 0 && readRemotes(join(tmp, 'none.json')).error === null, 'remote: 設定が無ければ何もしない');
    writeFileSync(join(tmp, 'bad.json'), '[{');
    assert(readRemotes(join(tmp, 'bad.json')).error?.includes('bad.json'), 'remote: 読めない設定は理由を返す');
    assert(remotesFile({ COS_REMOTES_FILE: '/x/r.json' }) === '/x/r.json' && remotesFile({ COS_INBOX_DIR: '/x/inbox' }) === '/x/inbox/.remotes.json' && remotesFile({}).endsWith('/.cos/remotes.json'), 'remote: 設定の置き場所');

    // 印と書き換え
    assert(JSON.stringify(splitRemote('@home-mac:20261212-0101-hub-a1b')) === '{"name":"home-mac","key":"20261212-0101-hub-a1b"}' && splitRemote('/Users/x') === null && splitRemote('20261212-x') === null && splitRemote(null) === null && splitRemote('@../x:y') === null, 'remote: 印を読む');
    const it = remoteItem('home-mac', { id: 'i1', kind: 'tell', chief: { name: 'hub', dir: '/d' }, replyTo: 'm1', links: [{ href: 'file:///a.md', url: '/api/items/i1/links/0' }, { href: 'https://x', url: 'https://x' }], images: [{ url: '/api/items/i1/images/0' }], answer: { images: [{ url: '/api/items/i1/answer-images/0' }] } });
    assert(it.id === '@home-mac:i1' && it.remote === 'home-mac' && it.chief.name === 'hub@home-mac' && it.chief.dir === '@home-mac:/d' && it.replyTo === '@home-mac:m1' && !('inReplyTo' in it)
      && it.links[0].url === '/api/items/%40home-mac%3Ai1/links/0' && it.links[1].url === 'https://x' && it.images[0].url === '/api/items/%40home-mac%3Ai1/images/0' && it.answer.images[0].url === '/api/items/%40home-mac%3Ai1/answer-images/0', `remote: 項目の id・CoS・つながり・URL に印を付ける ${JSON.stringify(it)}`);

    // 中継の行き先
    const q = new URLSearchParams();
    assert(planForward('GET', '/api/items/i1', q, null) === null && planForward('POST', '/api/messages', q, { to: '/d' }) === null && planForward('GET', '/api/approvals', q, null) === null, 'remote: 手元のものは中継しない');
    const pa = planForward('POST', '/api/items/%40home-mac%3Ai1/answer', q, { choice: 'a' });
    assert(pa.remote === 'home-mac' && pa.path === '/api/items/i1/answer' && pa.kind === 'item', `remote: 答えは向こうの同じ API へ ${JSON.stringify(pa)}`);
    assert(planForward('POST', '/api/items/%40home-mac%3Ai1/withdraw', q, {}).status === 404 && planForward('GET', '/api/items/%40home-mac%3Ai1/links/..%2F..', q, null).status === 404, 'remote: 決まった形でない呼び出しは中継しない');
    const pm = planForward('POST', '/api/messages', q, { to: '@home-mac:/d', text: 'x', replyTo: '@home-mac:m1', briefLine: { item: '@home-mac:b1', line: 'read-1' } });
    assert(pm.body.to === '/d' && pm.body.replyTo === 'm1' && pm.body.briefLine.item === 'b1' && pm.path === '/api/messages', 'remote: 指示の宛先・返事の相手の印を外す');
    const pd = planForward('POST', '/api/messages', q, { to: '@home-mac:/d', text: 'x', derivedFrom: '@home-mac:m1' });
    assert(pd.body.derivedFrom === 'm1' && planForward('POST', '/api/messages', q, { to: '@home-mac:/d', text: 'x', derivedFrom: 'local-1' }).status === 400, 'remote: 派生元も同じ Mac の指示だけ・印を外して中継する');
    assert(remoteItem('home-mac', { id: 'd1', kind: 'message', derivedFrom: 'm1', derivedBy: 'chief' }).derivedFrom === '@home-mac:m1' && planForward('POST', '/api/items/%40home-mac%3Ad1/unlink', q, {}).path === '/api/items/d1/unlink', 'remote: 派生元に印を付ける・外すは向こうへ中継する');
    assert(planForward('POST', '/api/messages', q, { to: '@home-mac:/d', text: 'x', replyTo: 'local-1' }).status === 400 && planForward('POST', '/api/messages', q, { to: '@home-mac:/d', text: 'x', replyTo: '@other:m1' }).status === 400, 'remote: 手元・別の Mac の項目への返事を向こうの CoS へは送らない');
    const pr = planForward('GET', '/api/chiefs/report', new URLSearchParams({ to: '@home-mac:/d', worker: 'w1', extra: 'http://evil' }), null);
    assert(pr.path === '/api/chiefs/report' && String(pr.query) === 'to=%2Fd&worker=w1', 'remote: 報告書は to・worker だけを渡す');
    const pli = planForward('GET', '/api/lists/items', new URLSearchParams({ to: '@home-mac:/d', list: 'issue:gh', fresh: '1', extra: 'x' }), null);
    assert(pli.path === '/api/lists/items' && String(pli.query) === 'to=%2Fd&list=issue%3Agh&fresh=1' && pli.kind === 'raw', `remote: リストの一覧は to・list・fresh だけを渡す ${String(pli.query)}`);
    assert(planForward('POST', '/api/todos/done', q, { to: '@home-mac:/d', file: '/d/TODO.md', id: 'x', done: true }).body.to === '/d', 'remote: TODO の済も中継する');

    // 2つのサーバー
    const { serveInbox, createItem, getItem, listItems } = await import('./inbox.mjs');
    const { mkdirSync, readFileSync: rf } = await import('node:fs');
    const rDir = join(tmp, 'remote-inbox');
    const lDir = join(tmp, 'local-inbox');
    const cDir = join(tmp, 'remote-hub');
    mkdirSync(join(cDir, '.claude'), { recursive: true });
    writeFileSync(join(cDir, '.claude', 'cos.json'), JSON.stringify({ todoFiles: ['TODO.md'] }));
    writeFileSync(join(cDir, 'TODO.md'), '- [ ] **いつでも: 机を片付ける**\n');
    writeFileSync(join(cDir, 'report.md'), '# 報告\n');
    const H = { name: 'hub', dir: cDir };
    const listen = (s) => new Promise((r) => s.once('listening', r));
    let remote = serveInbox({ dir: rDir, port: 0, uiDir: rDir, chiefs: () => [H] });
    await listen(remote);
    const rPort = remote.address().port;
    const conf = { remotes: [{ name: 'home-mac', url: `http://127.0.0.1:${rPort}` }], error: null };
    const local = serveInbox({ dir: lDir, port: 0, uiDir: lDir, chiefs: () => [], remotes: () => conf, remoteOpts: { timeoutMs: 800, retryMs: 300, log: () => {} } });
    await listen(local);
    const origin = `http://127.0.0.1:${local.address().port}`;
    const get = async (p) => {
      const r = await fetch(`${origin}${p}`);
      return { status: r.status, json: /json/.test(r.headers.get('content-type')) ? await r.json() : null, text: /json/.test(r.headers.get('content-type')) ? null : await r.text(), type: r.headers.get('content-type') };
    };
    const post = async (p, body) => {
      const r = await fetch(`${origin}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: r.status, json: await r.json() };
    };
    const changes = [];
    const ctl = new AbortController();
    try {
      const sse = await fetch(`${origin}/api/events`, { signal: ctl.signal });
      const reader = sse.body.getReader();
      (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; if (String(Buffer.from(value)).includes('event: change')) changes.push(1); } } catch { /* 止めた */ } })();
      const until = async (f, n = 40) => { for (let i = 0; i < n && !f(); i++) await new Promise((r) => setTimeout(r, 100)); return f(); };

      const ask = createItem(rDir, { kind: 'ask', chief: H, title: 'どちらにする？', options: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }], links: [{ label: '報告書', href: `file://${join(cDir, 'report.md')}` }] });
      assert(await until(() => changes.length > 0), 'remote serve: 向こうの受け箱が変わったら手元の画面に change が届く');
      const items = (await get('/api/items')).json;
      const ri = items.items.find((x) => x.id === `@home-mac:${ask.id}`);
      assert(ri && ri.chief.name === 'hub@home-mac' && ri.chief.dir === `@home-mac:${cDir}` && items.counts.ask === 1 && items.waiting === 1 && items.chiefs.includes('hub@home-mac'), `remote serve: 向こうの項目が印つきで出る・件数に入る ${JSON.stringify(items).slice(0, 400)}`);
      const ch = (await get('/api/chiefs')).json.chiefs;
      assert(ch.length === 1 && ch[0].name === 'hub@home-mac' && ch[0].remote.name === 'home-mac' && ch[0].remote.down === false && ch[0].remote.seenAt, `remote serve: 向こうの CoS が印つきで出る ${JSON.stringify(ch)}`);
      const td = (await get('/api/todos')).json.chiefs;
      assert(td.length === 1 && td[0].dir === `@home-mac:${cDir}` && td[0].files[0].todos.length === 1, 'remote serve: 向こうの TODO が出る');
      const link = await get(ri.links[0].url);
      assert(link.status === 200 && link.text === '# 報告\n', `remote serve: 向こうの項目のファイルのリンクを向こうのサーバー経由で開ける ${JSON.stringify(link)}`);

      // 答え・指示（画像つき）・TODO の済
      const an = await post(ri.links[0].url.replace(/links\/0$/, 'answer'), { choice: 'b', text: 'B で' });
      assert(an.status === 200 && an.json.id === ri.id && getItem(rDir, ask.id).answer?.choice === 'b' && getItem(rDir, ask.id).answer.text === 'B で', `remote serve: 向こうの項目に答えると向こうのファイルに入る ${JSON.stringify(an)}`);
      assert((await post(`/api/items/${encodeURIComponent(ri.id)}/answer`, { choice: 'a' })).json.error.startsWith('home-mac: '), 'remote serve: 向こうの断りは Mac の名前を付けて返す');
      const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4500000000049454e44ae426082', 'hex');
      const msg = await post('/api/messages', { to: `@home-mac:${cDir}`, text: '向こうへの指示', images: [{ name: 'a.png', data: png.toString('base64') }] });
      const rm = listItems(rDir).items.find((x) => x.kind === 'message');
      assert(msg.status === 200 && msg.json.id === `@home-mac:${rm?.id}` && rm.chief.dir === cDir && rm.images?.length === 1 && listItems(lDir).items.length === 0, `remote serve: 向こうの CoS 宛ての指示（画像つき）は向こうの受け箱に入り、手元には書かない ${JSON.stringify(msg)}`);
      const img = await fetch(`${origin}${msg.json.images[0].url}`);
      assert(img.status === 200 && img.headers.get('content-type') === 'image/png', 'remote serve: 向こうの指示の画像も開ける');
      const tdone = await post('/api/todos/done', { to: `@home-mac:${cDir}`, file: join(cDir, 'TODO.md'), id: td[0].files[0].todos[0].id, done: true });
      assert(tdone.status === 200 && rf(join(cDir, 'TODO.md'), 'utf8').startsWith('- [x]'), `remote serve: 向こうの TODO を済にできる ${JSON.stringify(tdone)}`);
      assert((await post('/api/messages', { to: '@nowhere:/d', text: 'x' })).status === 404, 'remote serve: 設定に無い Mac へは中継しない');

      // 向こうを止める → つながらない（最後に見えた時刻）。手元はほかは普通に動く
      await new Promise((r) => { remote.close(r); remote.closeAllConnections?.(); });
      const t0 = Date.now();
      const items2 = await get('/api/items');
      const ch2 = (await get('/api/chiefs')).json.chiefs;
      assert(items2.status === 200 && items2.json.items.length === 0 && ch2[0].remote.down === true && ch2[0].name === 'hub@home-mac' && ch2[0].remote.seenAt && Date.now() - t0 < 3000, `remote serve: 向こうが止まると CoS を「つながらない」で出し、手元は待たずに返す ${JSON.stringify(ch2)}`);
      assert((await post('/api/messages', { to: `@home-mac:${cDir}`, text: 'x' })).status === 502, 'remote serve: つながらない Mac への中継は 502');
      // 戻ったら、押し出しがつなぎ直して画面に知らせる
      remote = serveInbox({ dir: rDir, port: rPort, uiDir: rDir, chiefs: () => [H] });
      await listen(remote);
      const n0 = changes.length;
      assert(await until(() => changes.length > n0, 80), 'remote serve: 向こうが戻ったら change が届く');
      assert((await get('/api/chiefs')).json.chiefs[0].remote.down === false && (await get('/api/items')).json.items.length === 2, 'remote serve: 戻ったらまた出る');
    } finally {
      ctl.abort();
      await new Promise((r) => { local.close(r); local.closeAllConnections?.(); });
      await new Promise((r) => { remote.close(r); remote.closeAllConnections?.(); });
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
