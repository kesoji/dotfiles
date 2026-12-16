// 拡張機能と同じ関数（src/api.ts）で、実物の受け箱に指示を1件送って確かめる。Node 22.18+（型を外して .ts を読む）。
//   node scripts/check.mjs            宛先の一覧を出すだけ
//   node scripts/check.mjs --send     既定の宛先（cos-hub）に「[試験] 」で始まる指示を1件送る
import { itemUrl, listChiefs, pickChief, sendMessage } from "../src/api.ts";

const base = process.env.COS_INBOX_URL ?? "http://127.0.0.1:7788";
const chiefs = await listChiefs(base);
for (const c of chiefs) console.log(`${c.name}\t${c.watching ? "見張り中" : "-"}\t未読 ${c.unread}\t${c.dir}`);
if (process.argv.includes("--send")) {
  const to = pickChief(chiefs, undefined, process.env.COS_CHIEF ?? "cos-hub");
  if (!to) throw new Error("宛先がありません");
  const item = await sendMessage(base, to.dir, `[試験] Raycast の拡張機能（raycast/cos-inbox）からの送信の確かめです。読んで無視してください。`);
  console.log(`送った: ${item.id} → ${item.chief.name}\n${itemUrl(base, item.id)}`);
}
