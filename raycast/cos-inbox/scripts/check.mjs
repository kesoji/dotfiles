// 拡張機能と同じ関数（src/api.ts）で、実物の受け箱を読んで確かめる。Node 22.18+（型を外して .ts を読む）。
//   node scripts/check.mjs            宛先の一覧と、あなたの番（Your Turn の一覧・ウィジェットと同じもの）を出す
//   node scripts/check.mjs --send     既定の宛先（cos-hub）に「[試験] 」で始まる指示を1件送る
import { KIND_JA, ageText, itemUrl, listChiefs, listPending, pickChief, sendMessage } from "../src/api.ts";

const base = process.env.COS_INBOX_URL ?? "http://127.0.0.1:7788";
const chiefs = await listChiefs(base);
console.log("## 宛先");
for (const c of chiefs) console.log(`${c.name}\t${c.watching ? "見張り中" : "-"}\t未読 ${c.unread}\t${c.dir}`);

const p = await listPending(base);
const counts = Object.entries(p.counts).filter(([, n]) => n).map(([k, n]) => `${KIND_JA[k]} ${n}`).join("・");
console.log(`\n## あなたの番 ${p.total} 件（${counts || "なし"}）`);
for (const x of p.items) console.log(`${KIND_JA[x.kind]}\t${x.stale ? "!" : " "}${ageText(x.at).padStart(5)}\t${x.chief}\t${x.title}\n\t${x.url}`);
// サーバーの waiting（ask + review + todo）と、一覧の受け箱の項目の数が合うか（作業セッションの質問・承認待ちは別に足す）
const items = await (await fetch(`${base.replace(/\/+$/, "")}/api/items?status=open`)).json();
const mine = p.counts.ask + p.counts.review + p.counts.todo;
if (items.waiting !== mine) throw new Error(`件数が合いません: サーバーの waiting ${items.waiting}・一覧 ${mine}`);
console.log(`\nサーバーの waiting ${items.waiting} と一覧の要返事・確認依頼・やること ${mine} が合っています`);

if (process.argv.includes("--send")) {
  const to = pickChief(chiefs, undefined, process.env.COS_CHIEF ?? "cos-hub");
  if (!to) throw new Error("宛先がありません");
  const item = await sendMessage(base, to.dir, `[試験] Raycast の拡張機能（raycast/cos-inbox）からの送信の確かめです。読んで無視してください。`);
  console.log(`送った: ${item.id} → ${item.chief.name}\n${itemUrl(base, item.id)}`);
}
