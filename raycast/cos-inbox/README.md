# Cos Inbox（Raycast の個人用拡張機能）

Raycast から、cos の受け箱（`cos inbox serve`・既定 `http://127.0.0.1:7788`）へ指示を送る。Store には出さない。

## コマンド

- **Send to Cos**: 宛先（`GET /api/chiefs` の CoS）を選び、指示を書いて ⌘↵ で送る（`POST /api/messages`）。
  - 宛先の既定は、最後に送った CoS。まだ送っていなければ設定の Default Chief（既定 `cos-hub`）。
  - 送ると「〜に送りました」の知らせが出る。知らせの「受け箱で開く」（⌘O）で、受け箱の画面のその指示（`?item=<id>`）を開く。
  - ⌘R で宛先を読み直す。「Open Inbox」で受け箱の画面を開く。
  - サーバーにつながらないときは「受け箱が動いていません」と出る。`cos inbox service status` で確かめる。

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
npm run check              # 拡張機能と同じ関数で宛先の一覧を出す
npm run check -- --send    # cos-hub に「[試験] 」で始まる指示を1件送る
```

`COS_INBOX_URL`・`COS_CHIEF` で送り先を変えられる。

## サーバーとの約束

受け箱のサーバーは、よそのページから叩かれないように、`Origin` ヘッダーが自分でない `POST` を断る。Raycast の拡張機能は Node の `fetch` で送り、`Origin` を付けないので、サーバーを変えずに通る。
