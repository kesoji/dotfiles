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
