# Cos Inbox（Raycast の個人用拡張機能）

Raycast から、cos の受け箱（`cos inbox serve`・既定 `http://127.0.0.1:7788`）へ指示を送り、あなたの番（返事・対応待ち）を見る。Store には出さない。

## コマンド

- **Send to Cos**: 宛先（`GET /api/chiefs` の CoS）を選び、指示を書いて ⌘↵ で送る（`POST /api/messages`）。
  - 宛先の既定は、最後に送った CoS。まだ送っていなければ設定の Default Chief（既定 `cos-hub`）。
  - 送ると「〜に送りました」の知らせが出る。知らせの「受け箱で開く」（⌘O）で、受け箱の画面のその指示（`?item=<id>`）を開く。
  - ⌘R で宛先を読み直す。「Open Inbox」で受け箱の画面を開く。
  - サーバーにつながらないときは「受け箱が動いていません」と出る。`cos inbox service status` で確かめる。

- **Your Turn**: 受け箱の画面の「返事待ち」と同じもの（承認待ち・要返事・確認依頼・やること・作業セッションの質問）を、種類ごと・古い順に並べる。読むだけ。
  - 1 行に種類・題・CoS・経過。未対応の要返事・やることが 3 日（サーバーの `staleAskDays`）を過ぎたら経過が赤くなる（画面と同じ）。
  - 右の欄に本文・選択肢・リンクが出る（⌘D で出し入れ）。Enter で受け箱の画面のその項目（`?item=<id>`、承認待ちは `?approval=<id>`）を開く。
  - 答える（選ぶ・やった・承認）のは受け箱の画面で。答えの API は `Origin` を検査し、承認待ちは画面からしか選べない決まりのため。
  - 開いているあいだは 30 秒ごとに読み直す。⌘R で今すぐ読み直す。
- **Cos Your Turn（ウィジェット）**: Raycast のルート検索の上に出すカード。あなたの番の件数（種類ごと）と、古い順の上位 5 件を出す。
  - 項目を押すと受け箱の画面のその項目を開く。カードの操作で Your Turn の一覧・受け箱の画面を開ける。
  - 見えているあいだは 60 秒ごと、隠れているあいだは 5 分ごと（manifest の `interval`）に読み直す。
  - 出し方: Raycast のルート検索で「Manage Widgets」から Cos Your Turn を足す（@raycast/api 2.16.0 からの機能）。

- **Your Turn Menu Bar（メニューバー）**: macOS のメニューバーにあなたの番の件数を出す。読むだけ。範囲と取り方は Your Turn・ウィジェットと同じ（`listPending`）。
  - 0 件: 薄いトレイの印だけ（数字なし）。1 件以上: 数字。3 日（`staleAskDays`）を過ぎた要返事・やることがあれば、印が赤くなり数字の後ろに `!` が付く。受け箱が止まっているときは、橙の切れた印と「停止」。
  - 開くと、種類ごとに古い順で上位 5 件（超えた分は「ほか N 件を受け箱で」）。押すと受け箱の画面のその項目（`?item=<id>`、承認待ちは `?approval=<id>`）を開く。下に「Your Turn を開く」「受け箱を開く」「Send to Cos」。
  - 読み直しは manifest の `interval: "2m"`。ローカルの 3 本の GET だけで軽く、画面の返事待ちに数分遅れずに追いつける間隔にした（ウィジェットの隠れているときの 5 分では、件数を常に見る用途には遅い）。
  - 出し方: `npm run dev` で取り込んだ後、Raycast で「Your Turn Menu Bar」を一度開く（実行する）と、メニューバーに現れる。外すときはメニューバーの項目を ⌘ を押しながらドラッグして外すか、Raycast の設定でコマンドを無効にする。

## 入れ方（一度だけ）

```sh
cd ~/dotfiles/raycast/cos-inbox
npm install
npm run dev   # Raycast に取り込まれたら Ctrl-C で止めてよい
```

`npm run dev`（`ray develop`）で一度取り込めば、止めた後も Raycast に残って使える（Raycast の公式の説明: "you can press ⌃C in your terminal to stop npm run dev. The extension stays in Raycast"）。常駐させるものは無い。コードを変えたら、もう一度 `npm run dev` を走らせる。

## 確かめる

```sh
npm run build              # ray build
npm run lint               # ray lint
npm run check              # 拡張機能と同じ関数で宛先の一覧と、あなたの番を出す（件数がサーバーの waiting と合うかも確かめる）
npm run check -- --send    # cos-hub に「[試験] 」で始まる指示を1件送る
```

`COS_INBOX_URL`・`COS_CHIEF` で送り先を変えられる。

## サーバーとの約束

受け箱のサーバーは、よそのページから叩かれないように、`Origin` ヘッダーが自分でない `POST` を断る。Raycast の拡張機能は Node の `fetch` で送り、`Origin` を付けないので、サーバーを変えずに通る。
あなたの番は `GET /api/items`・`GET /api/chiefs`（作業セッションの質問）・`GET /api/approvals` を読むだけで、サーバーは変えていない。作業セッションの質問の選び方は画面の `inbox-ui/wq.js` の `workerQuestions` と同じ（`src/api.ts` に写してある。画面の側を変えたらこちらも合わせる）。
