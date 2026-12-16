import {
  Action,
  ActionPanel,
  Form,
  Icon,
  Keyboard,
  LocalStorage,
  Toast,
  getPreferenceValues,
  open,
  showToast,
} from "@raycast/api";
import { useEffect, useState } from "react";
import {
  Chief,
  InboxDownError,
  itemUrl,
  listChiefs,
  pickChief,
  sendMessage,
} from "./api";

type Prefs = { inboxUrl?: string; defaultChief?: string };

const LAST_KEY = "lastChiefDir";
const MAX = 4000;

export default function Command() {
  const prefs = getPreferenceValues<Prefs>();
  const base = prefs.inboxUrl || "http://127.0.0.1:7788";
  const [chiefs, setChiefs] = useState<Chief[]>([]);
  const [to, setTo] = useState<string>("");
  const [text, setText] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [down, setDown] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    try {
      const list = await listChiefs(base);
      const last = await LocalStorage.getItem<string>(LAST_KEY);
      setChiefs(list);
      setTo(pickChief(list, last, prefs.defaultChief || "cos-hub")?.dir ?? "");
      setDown(null);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setDown(msg);
      await showToast({
        style: Toast.Style.Failure,
        title:
          e instanceof InboxDownError
            ? "受け箱が動いていません"
            : "宛先を読めません",
        message: msg,
      });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function submit(): Promise<void> {
    const body = text.trim();
    const problem = !body
      ? "本文が空です"
      : body.length > MAX
        ? `本文は ${MAX} 字までです`
        : !to
          ? "宛先がありません"
          : null;
    if (problem) {
      await showToast({ style: Toast.Style.Failure, title: problem });
      return;
    }
    const toast = await showToast({
      style: Toast.Style.Animated,
      title: "送っています…",
    });
    try {
      const item = await sendMessage(base, to, body);
      await LocalStorage.setItem(LAST_KEY, to);
      setText("");
      toast.style = Toast.Style.Success;
      toast.title = `${item.chief?.name ?? "CoS"} に送りました`;
      toast.message = item.title;
      toast.primaryAction = {
        title: "受け箱で開く",
        shortcut: { modifiers: ["cmd"], key: "o" },
        onAction: () => open(itemUrl(base, item.id)),
      };
    } catch (e) {
      toast.style = Toast.Style.Failure;
      toast.title =
        e instanceof InboxDownError
          ? "受け箱が動いていません"
          : "送れませんでした";
      toast.message = e instanceof Error ? e.message : String(e);
    }
  }

  return (
    <Form
      isLoading={loading}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Send"
            icon={Icon.Envelope}
            onSubmit={submit}
          />
          <Action
            title="Reload Chiefs"
            icon={Icon.ArrowClockwise}
            shortcut={Keyboard.Shortcut.Common.Refresh}
            onAction={load}
          />
          <Action.OpenInBrowser
            title="Open Inbox"
            url={`${base.replace(/\/+$/, "")}/`}
          />
        </ActionPanel>
      }
    >
      {down ? <Form.Description title="受け箱" text={down} /> : null}
      <Form.Dropdown id="to" title="宛先" value={to} onChange={setTo}>
        {chiefs.map((c) => (
          <Form.Dropdown.Item
            key={c.dir}
            value={c.dir}
            title={c.name}
            icon={c.watching ? Icon.Eye : Icon.EyeDisabled}
            keywords={[c.dir]}
          />
        ))}
      </Form.Dropdown>
      <Form.TextArea
        id="text"
        title="指示"
        placeholder="最初の行が題になります（4000 字まで）"
        value={text}
        onChange={setText}
        enableMarkdown={false}
      />
    </Form>
  );
}
