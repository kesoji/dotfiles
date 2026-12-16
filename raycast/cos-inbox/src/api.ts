// 受け箱のサーバー（cos inbox serve）との通信。Raycast に依存しない（scripts/check.mjs が node から同じ関数で実物に送る）。
// サーバーは Origin ヘッダーの付いた POST をよそのページとして断るが、Node の fetch は Origin を付けないので通る。

export type Chief = {
  name: string;
  dir: string;
  unread: number;
  watching: boolean;
  remote: boolean;
};
export type SentMessage = {
  id: string;
  title: string;
  chief: { name: string; dir: string };
};

export class InboxDownError extends Error {
  constructor(base: string) {
    super(
      `受け箱のサーバー（${base}）につながりません。\`cos inbox service status\` で動いているか確かめてください。`,
    );
    this.name = "InboxDownError";
  }
}

function trimBase(base: string): string {
  return (base || "http://127.0.0.1:7788").replace(/\/+$/, "");
}

async function call(
  base: string,
  path: string,
  init?: RequestInit,
): Promise<unknown> {
  const b = trimBase(base);
  let res: Response;
  try {
    res = await fetch(`${b}${path}`, {
      ...init,
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new InboxDownError(b);
  }
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // JSON でない応答はそのまま誤りの文に使う
  }
  if (!res.ok) {
    const error =
      (json as { error?: string } | null)?.error ??
      (text.slice(0, 200) || res.statusText);
    throw new Error(`受け箱が断りました（${res.status}）: ${error}`);
  }
  return json;
}

// 記録されている CoS（名前順）。別の Mac の CoS で、つながっていないものは外す。
export async function listChiefs(base: string): Promise<Chief[]> {
  const j = (await call(base, "/api/chiefs")) as {
    chiefs?: {
      name: string;
      dir: string;
      unread?: number;
      watch?: { alive?: boolean };
      remote?: { down?: boolean };
    }[];
  };
  return (j?.chiefs ?? [])
    .filter((c) => c && typeof c.dir === "string" && !c.remote?.down)
    .map((c) => ({
      name: c.name,
      dir: c.dir,
      unread: c.unread ?? 0,
      watching: Boolean(c.watch?.alive),
      remote: Boolean(c.remote),
    }));
}

// 指示（kind: "message"）を1件作る。to は GET /api/chiefs の dir。
export async function sendMessage(
  base: string,
  to: string,
  text: string,
): Promise<SentMessage> {
  return (await call(base, "/api/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to, text }),
  })) as SentMessage;
}

// 受け箱の画面で、その指示を開く URL
export function itemUrl(base: string, id: string): string {
  return `${trimBase(base)}/?item=${encodeURIComponent(id)}`;
}

// 最初に選ぶ宛先: 最後に選んだもの → 既定の名前 → 先頭
export function pickChief(
  chiefs: Chief[],
  lastDir: string | undefined,
  defaultName: string,
): Chief | undefined {
  return (
    chiefs.find((c) => c.dir === lastDir) ??
    chiefs.find((c) => c.name === defaultName) ??
    chiefs[0]
  );
}

// ───── あなたの番（受け箱の画面の「返事待ち」と同じ範囲。読むだけ） ─────
// 画面（inbox-ui/app.js の render）の waiting = 未対応の ask・review・todo ＋ 答えを送っていない作業セッションの質問（inbox-ui/wq.js）＋ 承認待ち。

export type PendingKind = "approval" | "ask" | "review" | "todo" | "question";
export const PENDING_KINDS: PendingKind[] = [
  "approval",
  "ask",
  "review",
  "todo",
  "question",
];
export const KIND_JA: Record<PendingKind, string> = {
  approval: "承認待ち",
  ask: "要返事",
  review: "確認依頼",
  todo: "やること",
  question: "作業セッションの質問",
};

export type Pending = {
  id: string;
  kind: PendingKind;
  title: string;
  body: string;
  chief: string; // CoS の名前（承認待ちはリポジトリかペイン）
  at: string | null; // 待たせ始めた時刻（ISO）
  stale: boolean; // 画面と同じ: 未対応の要返事・やることが staleAskDays 日を過ぎた
  url: string; // 受け箱の画面のその項目
  options: { key: string; label: string; detail?: string }[];
  recommend: string | null;
  links: { label: string; url: string }[];
  repo: string | null;
  worker: string | null;
};

export type PendingList = {
  items: Pending[];
  counts: Record<PendingKind, number>;
  total: number;
  staleAskDays: number;
};

type RawItem = {
  id: string;
  kind: string;
  status: string;
  chief?: { name?: string; dir?: string };
  worker?: string | null;
  title?: string;
  body?: string;
  options?: { key: string; label: string; detail?: string }[] | null;
  recommend?: string | null;
  links?: { label?: string; url?: string }[] | null;
  createdAt?: string;
  repo?: string | null;
};
type RawWorker = {
  id: string;
  label?: string;
  title?: string;
  report?: string;
  reportUpdated?: string | null;
  question?: string | null;
};
type RawChief = { name: string; dir: string; workers?: RawWorker[] };
type RawApproval = {
  id: string;
  at?: string;
  repo?: string | null;
  role?: string | null;
  worker?: string | null;
  label?: string | null;
  pane?: string | null;
  title?: string | null;
  summary?: string | null;
  message?: string | null;
  tool?: { name?: string; input?: unknown } | null;
  screen?: { question?: string; body?: string } | null;
};

const WAIT_KINDS = ["ask", "review", "todo"];
const norm = (d: string | undefined) => String(d || "").replace(/\/+$/, "");

// 画面の inbox-ui/wq.js の workerQuestions と同じ: 報告書が「質問」の作業セッションのうち、
// CoS がその作業セッションの項目を出していない（未対応のもの、または止まった後に出して済んだものが無い）もの。答えを送ったものは CoS の番なので外す。
export function workerQuestions(
  chiefs: RawChief[],
  items: RawItem[],
): { chief: RawChief; worker: RawWorker; since: string | null }[] {
  const out: { chief: RawChief; worker: RawWorker; since: string | null }[] =
    [];
  for (const c of chiefs) {
    for (const w of c.workers ?? []) {
      if (w.report !== "質問") continue;
      const mine = (x: RawItem) =>
        x.chief && norm(x.chief.dir) === norm(c.dir) && x.worker === w.id;
      const since = w.reportUpdated || null;
      if (
        items.some(
          (x) =>
            mine(x) &&
            WAIT_KINDS.includes(x.kind) &&
            (x.status === "open" ||
              (x.status !== "withdrawn" &&
                since &&
                String(x.createdAt) >= since)),
        )
      )
        continue;
      const answered = items.some(
        (x) =>
          mine(x) &&
          x.kind === "message" &&
          x.status !== "withdrawn" &&
          (!since || String(x.createdAt) >= since),
      );
      if (!answered) out.push({ chief: c, worker: w, since });
    }
  }
  return out;
}

export function approvalUrl(base: string, id: string): string {
  return `${trimBase(base)}/?approval=${encodeURIComponent(id)}`;
}

function approvalBody(a: RawApproval): string {
  const parts: string[] = [];
  if (a.summary) parts.push(a.summary);
  if (a.tool?.name) {
    const input =
      typeof a.tool.input === "string"
        ? a.tool.input
        : JSON.stringify(a.tool.input ?? null, null, 2);
    parts.push(`${a.tool.name}\n${input}`);
  }
  if (a.screen?.question) parts.push(a.screen.question);
  if (!parts.length && a.message) parts.push(a.message);
  return parts.join("\n\n");
}

// 全部の項目（スレッドの答えも要る）・CoS（作業セッションの質問）・承認待ちを読み、あなたの番を種類順・古い順に並べる。
export async function listPending(
  base: string,
  now: number = Date.now(),
): Promise<PendingList> {
  const [j, c, ap] = await Promise.all([
    call(base, "/api/items") as Promise<{
      items?: RawItem[];
      staleAskDays?: number;
    }>,
    (call(base, "/api/chiefs") as Promise<{ chiefs?: RawChief[] }>).catch(
      () => null,
    ),
    // 古い版のサーバーには無い（画面も無ければ欄を出さない）
    (call(base, "/api/approvals") as Promise<{ approvals?: RawApproval[] }>)
      .then((r) => r?.approvals ?? [])
      .catch(() => [] as RawApproval[]),
  ]);
  const all = j?.items ?? [];
  const staleAskDays = j?.staleAskDays ?? 3;
  const isStale = (kind: string, at: string | undefined) =>
    (kind === "ask" || kind === "todo") &&
    Boolean(at) &&
    now - Date.parse(String(at)) >= staleAskDays * 86400000;

  const out: Pending[] = [];
  for (const a of ap) {
    out.push({
      id: a.id,
      kind: "approval",
      title:
        a.title ||
        (a.tool?.name ? `${a.tool.name} の承認` : a.message || "承認待ち"),
      body: approvalBody(a),
      chief: a.repo || a.label || a.pane || "",
      at: a.at ?? null,
      stale: false,
      url: approvalUrl(base, a.id),
      options: [],
      recommend: null,
      links: [],
      repo: a.repo ?? null,
      worker: a.worker ?? null,
    });
  }
  for (const x of all) {
    if (x.status !== "open" || !WAIT_KINDS.includes(x.kind)) continue;
    out.push({
      id: x.id,
      kind: x.kind as PendingKind,
      title: x.title || "(題なし)",
      body: x.body || "",
      chief: x.chief?.name ?? "",
      at: x.createdAt ?? null,
      stale: isStale(x.kind, x.createdAt),
      url: itemUrl(base, x.id),
      options: x.options ?? [],
      recommend: x.recommend ?? null,
      links: (x.links ?? [])
        .filter((l) => l && typeof l.url === "string")
        .map((l) => ({
          label: l.label || String(l.url),
          // 手元のファイルのリンクは /api/items/<id>/links/<n>（受け箱のサーバーが出す）
          url: String(l.url).startsWith("/")
            ? `${trimBase(base)}${l.url}`
            : String(l.url),
        })),
      repo: x.repo ?? null,
      worker: x.worker ?? null,
    });
  }
  for (const q of workerQuestions(c?.chiefs ?? [], all)) {
    const id = `wq:${q.chief.dir}:${q.worker.id}`;
    out.push({
      id,
      kind: "question",
      title: `${q.worker.label || q.worker.id}: ${q.worker.title || "作業セッションの質問"}`,
      body: q.worker.question || "",
      chief: q.chief.name,
      at: q.since,
      stale: false,
      url: itemUrl(base, id),
      options: [],
      recommend: null,
      links: [],
      repo: null,
      worker: q.worker.id,
    });
  }
  out.sort(
    (a, b) =>
      PENDING_KINDS.indexOf(a.kind) - PENDING_KINDS.indexOf(b.kind) ||
      String(a.at ?? "").localeCompare(String(b.at ?? "")),
  );
  const counts = Object.fromEntries(
    PENDING_KINDS.map((k) => [k, out.filter((p) => p.kind === k).length]),
  ) as Record<PendingKind, number>;
  return { items: out, counts, total: out.length, staleAskDays };
}

// 待たせている時間（画面の短い書き方: 分・時間・日）
export function ageText(at: string | null, now: number = Date.now()): string {
  if (!at) return "";
  const ms = now - Date.parse(at);
  if (!Number.isFinite(ms)) return "";
  const m = Math.max(0, Math.floor(ms / 60000));
  if (m < 60) return `${m}分`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}時間`;
  return `${Math.floor(h / 24)}日`;
}

// 詳しい表示（Raycast の Detail）に出す Markdown。本文は Markdown として書かれていないので、コードブロックに入れずそのまま段落にする。
export function pendingMarkdown(p: Pending): string {
  const lines: string[] = [`## ${p.title}`, ""];
  if (p.body) lines.push(p.body.replace(/\n/g, "  \n"), "");
  if (p.options.length) {
    lines.push("### 選択肢", "");
    for (const o of p.options)
      lines.push(
        `- **${o.label}**${p.recommend === o.key ? "（推奨）" : ""}${o.detail ? ` — ${o.detail}` : ""}`,
      );
    lines.push("");
  }
  if (p.links.length) {
    lines.push("### リンク", "");
    for (const l of p.links) lines.push(`- [${l.label}](${l.url})`);
    lines.push("");
  }
  lines.push("_答えるのは受け箱の画面で（Enter で開く）。_");
  return lines.join("\n");
}
