// あなたの番: 受け箱の画面の「返事待ち」と同じもの（承認待ち・要返事・確認依頼・やること・作業セッションの質問）を並べる。読むだけ。
// 答える（選ぶ・やった・承認）のは受け箱の画面で: 答えの API は Origin を検査し、承認待ちは画面からしか選べない決まり。
import {
  Action,
  ActionPanel,
  Color,
  Icon,
  Keyboard,
  List,
  Toast,
  getPreferenceValues,
  showToast,
} from "@raycast/api";
import { ReactNode, useEffect, useState } from "react";
import {
  InboxDownError,
  KIND_JA,
  PENDING_KINDS,
  Pending,
  PendingKind,
  PendingList,
  ageText,
  listPending,
  pendingMarkdown,
} from "./api";

type Prefs = { inboxUrl?: string };

export const KIND_ICON: Record<PendingKind, Icon> = {
  approval: Icon.Lock,
  ask: Icon.QuestionMarkCircle,
  review: Icon.Eye,
  todo: Icon.CheckCircle,
  question: Icon.Terminal,
};

const REFRESH_MS = 30_000;

export default function Command() {
  const base = getPreferenceValues<Prefs>().inboxUrl || "http://127.0.0.1:7788";
  const [data, setData] = useState<PendingList | null>(null);
  const [loading, setLoading] = useState(true);
  const [down, setDown] = useState<string | null>(null);
  const [detail, setDetail] = useState(true);
  const [now, setNow] = useState(Date.now());

  async function load(quiet = false) {
    setLoading(true);
    try {
      const t = Date.now();
      setData(await listPending(base, t));
      setNow(t);
      setDown(null);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setDown(msg);
      if (!quiet)
        await showToast({
          style: Toast.Style.Failure,
          title:
            e instanceof InboxDownError
              ? "受け箱が動いていません"
              : "あなたの番を読めません",
          message: msg,
        });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    const t = setInterval(() => load(true), REFRESH_MS);
    return () => clearInterval(t);
  }, []);

  const inbox = `${base.replace(/\/+$/, "")}/`;
  const common = (
    <>
      <Action
        title="Reload"
        icon={Icon.ArrowClockwise}
        shortcut={Keyboard.Shortcut.Common.Refresh}
        onAction={() => load()}
      />
      <Action.OpenInBrowser
        title="Open Inbox"
        url={inbox}
        shortcut={{ modifiers: ["cmd", "shift"], key: "i" }}
      />
    </>
  );

  const items = data?.items ?? [];
  return (
    <List
      isLoading={loading}
      isShowingDetail={detail && items.length > 0}
      navigationTitle={data ? `あなたの番 ${data.total} 件` : "あなたの番"}
      searchBarPlaceholder="題・CoS・本文で絞る"
    >
      {loading && !data && !down ? null : down && !items.length ? (
        <List.EmptyView
          icon={Icon.WifiDisabled}
          title="受け箱につながりません"
          description={down}
          actions={<ActionPanel>{common}</ActionPanel>}
        />
      ) : (
        <List.EmptyView
          icon={Icon.CheckCircle}
          title="あなたの番はありません"
          description="要返事・確認依頼・やること・承認待ち・作業セッションの質問はすべて片付いています。"
          actions={<ActionPanel>{common}</ActionPanel>}
        />
      )}
      {PENDING_KINDS.map((k) => {
        const rows = items.filter((p) => p.kind === k);
        if (!rows.length) return null;
        return (
          <List.Section
            key={k}
            title={KIND_JA[k]}
            subtitle={String(rows.length)}
          >
            {rows.map((p) => (
              <Row
                key={p.id}
                p={p}
                now={now}
                staleDays={data?.staleAskDays ?? 3}
                detail={detail}
                toggle={() => setDetail((d) => !d)}
                common={common}
              />
            ))}
          </List.Section>
        );
      })}
    </List>
  );
}

function Row(props: {
  p: Pending;
  now: number;
  staleDays: number;
  detail: boolean;
  toggle: () => void;
  common: ReactNode;
}) {
  const { p, now, detail } = props;
  const age = ageText(p.at, now);
  const ageAcc: List.Item.Accessory = {
    text: p.stale ? { value: age, color: Color.Red } : age,
    icon: p.stale ? { source: Icon.Clock, tintColor: Color.Red } : undefined,
    tooltip: p.at
      ? `${new Date(p.at).toLocaleString("ja-JP")} から${p.stale ? "（${props.staleDays} 日を過ぎています）" : ""}`
      : undefined,
  };
  return (
    <List.Item
      id={p.id}
      title={p.title}
      subtitle={detail ? undefined : p.chief}
      keywords={[p.chief, KIND_JA[p.kind], p.body.slice(0, 500)]}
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
      accessories={
        detail
          ? [ageAcc]
          : [{ tag: KIND_JA[p.kind] }, { text: p.chief }, ageAcc]
      }
      detail={
        <List.Item.Detail
          markdown={pendingMarkdown(p)}
          metadata={
            <List.Item.Detail.Metadata>
              <List.Item.Detail.Metadata.Label
                title="種類"
                text={KIND_JA[p.kind]}
                icon={KIND_ICON[p.kind]}
              />
              <List.Item.Detail.Metadata.Label
                title={p.kind === "approval" ? "どこ" : "CoS"}
                text={p.chief || "-"}
              />
              <List.Item.Detail.Metadata.Label
                title="経過"
                text={p.stale ? { value: age, color: Color.Red } : age || "-"}
              />
              {p.repo ? (
                <List.Item.Detail.Metadata.Label
                  title="リポジトリ"
                  text={p.repo}
                />
              ) : null}
              {p.worker ? (
                <List.Item.Detail.Metadata.Label
                  title="作業セッション"
                  text={p.worker}
                />
              ) : null}
            </List.Item.Detail.Metadata>
          }
        />
      }
      actions={
        <ActionPanel>
          <Action.OpenInBrowser title="Open in Inbox" url={p.url} />
          <Action
            title={detail ? "Hide Details" : "Show Details"}
            icon={Icon.Sidebar}
            shortcut={{ modifiers: ["cmd"], key: "d" }}
            onAction={props.toggle}
          />
          <Action.CopyToClipboard
            title="Copy Inbox URL"
            content={p.url}
            shortcut={Keyboard.Shortcut.Common.CopyDeeplink}
          />
          <Action.CopyToClipboard title="Copy Title" content={p.title} />
          {props.common}
        </ActionPanel>
      }
    />
  );
}
