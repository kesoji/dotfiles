// メニューバー: あなたの番の件数を macOS のメニューバーに出す。読むだけ（答えるのは受け箱の画面で）。
// 範囲と取り方は Your Turn・ウィジェットと同じ listPending。
import {
  Color,
  Icon,
  Image,
  LaunchType,
  MenuBarExtra,
  getPreferenceValues,
  launchCommand,
  open,
} from "@raycast/api";
import { useEffect, useState } from "react";
import {
  InboxDownError,
  KIND_JA,
  PENDING_KINDS,
  PendingList,
  ageText,
  listPending,
} from "./api";
import { KIND_ICON } from "./your-turn";

type Prefs = { inboxUrl?: string };

const TOP_PER_KIND = 5;
const clip = (s: string, n = 48) => (s.length > n ? `${s.slice(0, n)}…` : s);

export default function Command() {
  const base = getPreferenceValues<Prefs>().inboxUrl || "http://127.0.0.1:7788";
  const [data, setData] = useState<PendingList | null>(null);
  const [error, setError] = useState<{ down: boolean; message: string } | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    (async () => {
      try {
        const t = Date.now();
        setData(await listPending(base, t));
        setNow(t);
        setError(null);
      } catch (e) {
        setError({
          down: e instanceof InboxDownError,
          message: e instanceof Error ? e.message : String(e),
        });
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const inbox = `${base.replace(/\/+$/, "")}/`;
  const stale = data?.items.some((p) => p.stale) ?? false;
  const total = data?.total ?? 0;

  // 0 件: 目立たない（薄い印だけ）／3 日超: 赤い印と「!」／止まっている: 切れた印と「停止」
  let icon: Image.ImageLike;
  let title: string | undefined;
  let tooltip: string;
  if (error) {
    icon = { source: Icon.WifiDisabled, tintColor: Color.Orange };
    title = error.down ? "停止" : "!";
    tooltip = error.down ? "受け箱が動いていません" : "読めません";
  } else if (!data) {
    icon = { source: Icon.Tray, tintColor: Color.SecondaryText };
    title = undefined;
    tooltip = "読み込み中";
  } else if (total === 0) {
    icon = { source: Icon.Tray, tintColor: Color.SecondaryText };
    title = undefined;
    tooltip = "あなたの番はありません";
  } else {
    icon = {
      source: Icon.Tray,
      tintColor: stale ? Color.Red : Color.PrimaryText,
    };
    title = stale ? `${total}!` : String(total);
    tooltip = `あなたの番 ${total} 件${stale ? `（${data.staleAskDays} 日を過ぎたものがあります）` : ""}`;
  }

  return (
    <MenuBarExtra
      icon={icon}
      title={title}
      tooltip={tooltip}
      isLoading={loading}
    >
      {error ? (
        <MenuBarExtra.Section>
          <MenuBarExtra.Item
            title={
              error.down ? "受け箱が動いていません" : "あなたの番を読めません"
            }
          />
          <MenuBarExtra.Item title={clip(error.message, 80)} />
        </MenuBarExtra.Section>
      ) : data && total === 0 ? (
        <MenuBarExtra.Section>
          <MenuBarExtra.Item
            title="あなたの番はありません"
            icon={Icon.CheckCircle}
          />
        </MenuBarExtra.Section>
      ) : null}
      {data
        ? PENDING_KINDS.map((k) => {
            const rows = data.items.filter((p) => p.kind === k);
            if (!rows.length) return null;
            const more = rows.length - TOP_PER_KIND;
            return (
              <MenuBarExtra.Section
                key={k}
                title={`${KIND_JA[k]}（${rows.length}）`}
              >
                {rows.slice(0, TOP_PER_KIND).map((p) => (
                  <MenuBarExtra.Item
                    key={p.id}
                    icon={{
                      source: KIND_ICON[k],
                      tintColor: p.stale ? Color.Red : undefined,
                    }}
                    title={clip(p.title)}
                    subtitle={[p.chief, ageText(p.at, now)]
                      .filter(Boolean)
                      .join(" · ")}
                    onAction={() => open(p.url)}
                  />
                ))}
                {more > 0 ? (
                  <MenuBarExtra.Item
                    title={`ほか ${more} 件を受け箱で`}
                    onAction={() => open(inbox)}
                  />
                ) : null}
              </MenuBarExtra.Section>
            );
          })
        : null}
      <MenuBarExtra.Section>
        <MenuBarExtra.Item
          title="Your Turn を開く"
          icon={Icon.List}
          onAction={() =>
            launchCommand({ name: "your-turn", type: LaunchType.UserInitiated })
          }
        />
        <MenuBarExtra.Item
          title="受け箱を開く"
          icon={Icon.Globe}
          onAction={() => open(inbox)}
        />
        <MenuBarExtra.Item
          title="Send to Cos"
          icon={Icon.Envelope}
          onAction={() =>
            launchCommand({
              name: "send-to-cos",
              type: LaunchType.UserInitiated,
            })
          }
        />
      </MenuBarExtra.Section>
    </MenuBarExtra>
  );
}
