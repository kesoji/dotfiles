// あなたの番のウィジェット（Raycast のルート検索の上に出すカード）。件数と、古い順の上位数件を出す。
// 見えているあいだは Raycast が動かしたままにするので、ここで 60 秒ごとに取り直す。隠れているあいだは manifest の interval で取り直される。
import {
  Action,
  ActionPanel,
  Color,
  Icon,
  LaunchType,
  Widget,
  getPreferenceValues,
  launchCommand,
} from "@raycast/api";
import { useEffect, useState } from "react";
import { KIND_JA, PendingList, ageText, listPending } from "../api";

type Prefs = { inboxUrl?: string };

const TOP = 5;
const REFRESH_MS = 60_000;

const KIND_ICON = {
  approval: Icon.Lock,
  ask: Icon.QuestionMarkCircle,
  review: Icon.Eye,
  todo: Icon.CheckCircle,
  question: Icon.Terminal,
} as const;

export default function YourTurnWidget() {
  const base = getPreferenceValues<Prefs>().inboxUrl || "http://127.0.0.1:7788";
  const inbox = `${base.replace(/\/+$/, "")}/`;
  const [data, setData] = useState<PendingList | null>(null);
  const [down, setDown] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    let alive = true;
    async function load() {
      try {
        const t = Date.now();
        const d = await listPending(base, t);
        if (!alive) return;
        setData(d);
        setNow(t);
        setDown(null);
      } catch (e) {
        if (alive) setDown(e instanceof Error ? e.message : String(e));
      } finally {
        if (alive) setLoading(false);
      }
    }
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const actions = (
    <ActionPanel>
      <Action
        title="Show Your Turn"
        icon={Icon.List}
        onAction={() =>
          launchCommand({ name: "your-turn", type: LaunchType.UserInitiated })
        }
      />
      <Action.OpenInBrowser title="Open Inbox" url={inbox} />
    </ActionPanel>
  );

  const items = data?.items ?? [];
  const counts = data
    ? (["approval", "ask", "review", "todo", "question"] as const)
        .filter((k) => data.counts[k])
        .map((k) => `${KIND_JA[k]} ${data.counts[k]}`)
        .join("・")
    : "";
  const staleN = items.filter((p) => p.stale).length;

  return (
    <Widget.List isLoading={loading} layout="rows" actions={actions}>
      {down && !data ? (
        <Widget.EmptyState
          title="受け箱につながりません"
          subtitle="cos inbox service status で確かめてください"
        />
      ) : (
        <Widget.EmptyState
          title="あなたの番はありません"
          subtitle="受け箱の返事待ちは 0 件です"
        />
      )}
      {items.length ? (
        <Widget.List.Item
          id="summary"
          title={`あなたの番 ${items.length} 件`}
          subtitle={counts}
          icon={{
            source: Icon.Person,
            tintColor: staleN ? Color.Red : Color.Orange,
          }}
          accessories={
            staleN
              ? [
                  {
                    text: { value: `${staleN} 件が古い`, color: Color.Red },
                    icon: { source: Icon.Clock, tintColor: Color.Red },
                  },
                ]
              : down
                ? [{ text: "古い表示", icon: Icon.WifiDisabled, tooltip: down }]
                : []
          }
          actions={actions}
        />
      ) : null}
      {items.slice(0, TOP).map((p) => {
        const age = ageText(p.at, now);
        return (
          <Widget.List.Item
            key={p.id}
            id={p.id}
            title={p.title}
            subtitle={p.chief}
            icon={{
              value: {
                source: KIND_ICON[p.kind],
                tintColor: p.stale
                  ? Color.Red
                  : p.kind === "approval"
                    ? Color.Orange
                    : undefined,
              },
              tooltip: KIND_JA[p.kind],
            }}
            accessories={[
              {
                text: p.stale ? { value: age, color: Color.Red } : age,
                tooltip: KIND_JA[p.kind],
              },
            ]}
            actions={
              <ActionPanel>
                <Action.OpenInBrowser title="Open in Inbox" url={p.url} />
              </ActionPanel>
            }
          />
        );
      })}
    </Widget.List>
  );
}
