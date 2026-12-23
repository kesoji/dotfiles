# 受け箱の項目の形と API

CoS の受け箱の項目の形は、このファイルだけに書く。形を変えるときは、ここと `scripts/inbox.mjs` の `upgradeItem`（`v` の読み分け）を一緒に直す。

- 置き場所: `~/.cos/inbox/<id>.json`（1件1ファイル・全 CoS 共通）。環境変数 `COS_INBOX_DIR` で差し替えられる（試験用）。
- CoS → ユーザーの項目はコマンド（`cos ask` / `cos review` / `cos todo` / `cos tell`）でしか作らない。ユーザー → CoS の指示（`message`）は API（`POST /api/messages`）でしか作らない。書き換えもコマンドと API だけがする。
- 読み書きの関数は `scripts/inbox.mjs` に1つずつあり、CLI と API の両方がそれを呼ぶ。画面（`inbox-ui/`）は API だけに依存する。

## 項目（v: 1）

```json
{
  "v": 1,
  "id": "20261125-1612-main-a3f",
  "kind": "ask",
  "chief": { "name": "cos-main", "dir": "/path/to/cos-main", "session": "04465b4e-…" },
  "worker": "search-speed",
  "title": "search-speed: どの案で進めるか",
  "body": "Markdown。前の会話を見なくても答えられるように書く",
  "options": [
    { "key": "rec", "label": "おすすめどおり", "detail": "案 A（索引を足す）" },
    { "key": "b", "label": "案 B（キャッシュ）" }
  ],
  "recommend": "rec",
  "freeText": true,
  "links": [{ "label": "報告書", "href": "file:///…/report.md" }],
  "createdAt": "2026-11-25T07:12:00.000Z",
  "status": "open",
  "answer": null,
  "supersedes": null
}
```

| 項目 | 中身 |
| --- | --- |
| `v` | 形の版。今は `1`。読めない版のファイルは一覧から外し、件数だけ知らせる（上げ方は下の「`v` の扱い」） |
| `id` | `<ローカルの年月日>-<時分>-<CoS の短い名前>-<乱数3桁>`。ファイル名と URL にそのまま使う（英数字・`-`・`_`） |
| `kind` | `ask`（要返事）／`review`（確認依頼）／`todo`（やること＝ユーザーが手を動かす作業）／`tell`（読むだけ）／`brief`（今朝のまとめ）＝CoS → ユーザー。`message`（指示）＝ユーザー → CoS |
| `chief` | 出した CoS（`message` では宛先の CoS）。`name` は画面に出す名前（cos.json の `chiefName`、無ければリポジトリの名前）。`dir` は cos.json のあるディレクトリで、`cos watch` が自分の項目かどうかを見る鍵。`session` は出したセッション（無ければ `null`） |
| `worker` | 関係する作業セッションの ID（無ければ `null`） |
| `title`・`body` | 題と本文（本文は Markdown） |
| `options` | `ask` だけ。`{ key, label, detail? }` の配列（空でもよい）。`review`・`todo`・`tell` は `null` |
| `recommend` | `ask` だけ。おすすめの `key`（無ければ `null`） |
| `freeText` | `ask` だけ。選ばずに文章だけで返してよいか（既定 `true`）。選んだうえでの一言はいつでも付けられる |
| `links` | `{ label, href }` の配列。`href` は `http:`・`https:`・`file:` |
| `createdAt` | 作った時刻（ISO・UTC）。並びと「3日以上」の判定に使う |
| `status` | `open` → `answered`（ask・review・todo に返事）／`read`（tell を開いた・message を CoS が ack した）／`withdrawn`（取り下げ・置き換え） |
| `answer` | 返事。`{ "choice": "rec", "text": "一言", "at": "…", "via": "ui" }`。`choice` は ask なら選択肢の `key`（文章だけなら `null`）、review なら `approve`／`reject`（`reject` は `text` が必須）、todo なら `done`（やった。`text` は任意の一言）／`cannot`（できない。`text` が必須）。`via` は `ui` か `cli`。画面で一言の欄に画像を貼って答えたら `images`（下の「答えに添えた画像」） |
| `supersedes` | 置き換えた前の項目の `id`（無ければ `null`） |

状態が変わると足される項目:

| 項目 | いつ |
| --- | --- |
| `readAt` | `tell` を既読にした時刻。`message` では CoS が ack した時刻 |
| `withdrawnAt` | 取り下げた時刻 |
| `supersededBy` | 置き換えられた項目に、新しい項目の `id` |
| `deliveredAt` | `cos watch` が `answered`（`message` の項目なら `message`）の出来事として CoS に渡した時刻（同じ答え・同じ指示で二度起こさない印） |
| `replyTo` | ユーザーからの指示への返事・続きとして出した項目に、元の指示（`message`）の `id`。`--reply-to` で明示するか、`--worker` の作業セッションに記録された指示を継ぐ（下の「スレッド」） |
| `readVia` | `"thread"`＝同じ指示への続きの項目が出たために、機械が既読にした `tell`（ユーザーが開いて既読にしたものには付かない） |
| `repo` | その件の GitHub のリポジトリ（`owner/name`）。画面が `#123` やコミットをリンクにする宛先。分からなければ持たない（前からある項目にも無い） |
| `closes` | `true`＝締めの報告（`cos tell --reply-to <id> --closes`）。`tell` で `replyTo` があるときだけ付く。画面はスレッドを「完了」にする |
| `looked` | `ask` だけ。聞く前に探した所と、見つからなかったこと（`cos ask --looked`。探さずに聞くものは `none:<理由>`）。書かなければ持たない。画面には出さず、振り返りの「ユーザーの答え」に出す |
| `tag` | 機械が出した項目の重複よけの鍵（例 `stale-done:<作業セッションの ID>`） |

決まり:

- 済んだ項目（`open` でない）には返事・既読・取り下げ・置き換えができない（API は 409）。
- 置き換え（`supersedes`）は、同じ CoS の `open` の項目にだけできる。前の項目は `withdrawn` になり、`supersededBy` が付く。
- `cos watch` の `answered` は、`chief.dir` が自分で、`status` が `answered`、`deliveredAt` が無い項目で起きる。
- **答えに添えた画像（`answer.images`・任意）**: 要返事・確認依頼・やることのカードの一言の欄（答えの一言・差し戻しのコメント・できないの理由）に貼った画像。形は指示の `images` と同じ `[{ "path", "type", "size", "name" }]`。ファイルは `<受け箱>/files/<項目の id>/answer-<n>.<拡張子>`（`n` は 1 から。項目の id の下に置き、指示の画像 `<n>.<拡張子>` と名前で分ける）。種類・枚数・大きさの決まりは指示の画像と同じ。答えが断られたら（差し戻しに文が無い・種類が違うなど）ファイルは書かない。自由記述の要返事は、文が無くても画像だけで返せる（`text` は `null`）。差し戻し・できないは画像があっても文が要る。`cos watch` の `answered` の出来事に `images`（絶対パスの並び）が付き、案内の行と `cos inbox show` の標準エラーにもパスが出る。API が返す項目では各画像に `url`（`/api/items/:id/answer-images/:n`）が足される。足しただけなので `v` は 1 のまま。
- `todo`（やること）は、返事（`done`／`cannot`）が付くまで `open` のまま残る。既読（`read`）では終わらない（API は 400）。返事待ちの件数・通知・`answered` の出来事・3日以上の赤は `ask` と同じ扱い。
- `repo` は `cos ask` / `review` / `todo` / `tell` が入れる。`--repo owner/name` があればそれ。無ければ git の origin の URL から引く（github.com のときだけ）。`--worker` の件はその作業セッションの対象のリポジトリ（`--repo` で立てたなら対象側）、それ以外は CoS のリポジトリ。取れなければ持たない。取り込み待ちの自動の確認依頼も同じ。`repo` も足しただけなので `v` は 1 のまま。

### ユーザーからの指示（kind: "message"）

```json
{
  "v": 1,
  "id": "20261125-1721-main-c33",
  "kind": "message",
  "chief": { "name": "cos-main", "dir": "/path/to/cos-main", "session": null },
  "worker": null,
  "title": "デプロイの状況を教えて",
  "body": "デプロイの状況を教えて\n急ぎではない",
  "options": null, "recommend": null, "freeText": null, "links": [],
  "createdAt": "2026-11-25T08:21:56.482Z",
  "status": "open",
  "answer": null,
  "supersedes": null
}
```

- `chief` は宛先の CoS（`GET /api/chiefs` の1件）。`title` は本文の最初の行（60 字で切る）、`body` はユーザーが書いたまま（Markdown としては扱わない。4000 字まで）。
- `status` は `open`（送った・CoS は未読）→ `read`（CoS が `cos inbox ack <id>` を打った。`readAt` が付く）。返事（`answer`）・画面からの既読はできない（API は 400）。
- `cos watch` の `message` は、`kind` が `message`、`chief.dir` が自分、`status` が `open`、`deliveredAt` が無い項目で起きる（宛先でない CoS は起きない）。渡すと `deliveredAt` が付き、二度は出ない。既読（`read`）になるのは ack したとき。
- CoS の返事は普通の項目（`ask`／`review`／`tell`）で、`replyTo` に元の指示の `id` を持つ。`replyTo` に書けるのは、同じ CoS 宛ての `message` だけ。返事を出すと、元の指示が `open` なら `read` になる。
- `counts`（未対応の件数）と返事待ちの上限（`inboxMaxOpen`）には数えない（ユーザーの番ではないため）。
- **`v` は 1 のまま。** `kind: "message"` と `replyTo` は足しただけで、前からある項目の読み方は変わらない。`message` を知らない前の版は、一覧の最後に並べるだけで、`answered` の出来事や件数には入れない。
- **画像（`images`・任意）**: 画面で貼った画像。`[{ "path": 絶対パス, "type": "image/png" など, "size": バイト数, "name": 元の名前か null }]`。ファイルは `<受け箱>/files/<指示の id>/<n>.<拡張子>`（`n` は 1 から）。種類は中身の先頭のバイトで決める（png・jpeg・gif・webp だけ。svg は通さない）。1枚 10MB・5枚まで。画像があれば文が空でも作れ、そのときの `body` は「（画像 N 枚）」。`cos watch` の `message` の出来事に `images`（絶対パスの並び）が付く。API が返す項目では各画像に `url`（`/api/items/:id/images/:n`）が足される。
- **TODO の行（`todoLine`・任意）**: 画面の TODO の行の「話す」から送った指示は、下の「もとになった TODO の行」と同じ形の `todoLine` を持つ（その CoS の `todoFiles` の行だけ。サーバーが行を探して `title` を入れる）。`cos watch` の `message` の出来事にも `todoLine` が付く。`GET /api/todos` の行の `talks` に、その行で話した指示（取り下げを除く）の id が古い順に入る。
- `images`・`todoLine` は足しただけなので `v` は 1 のまま（前の版は読み飛ばす）。
- **スレッドへの返事（続きの指示・`replyTo`・`inReplyTo`・任意）**: 画面の「返事する」（構成図の指示のポップアップと、その中の CoS の読むだけ・締めの報告に付く。モーダルで書く）から送った指示は、`replyTo` に元の指示（スレッドの頭の `message`）の `id`、返事した相手の項目の `id` があれば `inReplyTo` を持つ（相手が頭そのものなら持たない）。`POST /api/messages` の `replyTo` にはスレッドの中の項目の `id`（頭でも、頭に `replyTo` でつながる `ask`・`review`・`todo`・`tell`・続きの指示でも）を渡し、サーバーが頭に寄せる。宛先（`to`）は頭と同じ CoS に限る（違えば 400・返事できない項目・無い項目は 400／404）。スレッドに属さない項目への返事は下の「答えずに送る質問」。
  - 続きの指示は、頭と同じ時系列（`threadLog`）に「あなた」として並ぶ。スレッドの番は、最後の出来事が続きの指示なら「CoS の番」（`threadState` の `turn: "cos"`・`why: "followup"`）で、締めの報告で完了していたスレッドもここに戻る。続きの指示は手が要る項目・未読の読むだけには数えない。
  - `cos watch` の `message` の出来事には、続きの指示なら `replyTo`（頭の id）・`replyToTitle`・`replyToText`（頭の本文）と、`inReplyTo`・`inReplyToTitle`・`inReplyToKind`（相手の項目）が付く。案内の文は「指示 <頭の id> の続き（スレッドへの返事）」と出し、頭の本文を引用で添える。
  - CoS は今までどおり、ack したあと `--reply-to` で返す。`--reply-to` には続きの指示の id でも頭の id でもよく、どちらも頭に寄る（`replyTarget`）。続きの指示に `--reply-to` で返すと、その続きの指示も既読になる。
  - 続きの指示は「`--reply-to` の付け忘れ」の注意の元にも、`cos status` の「ユーザーが答えたまま続きが出ていない」には頭として数えない（頭だけを数える。続きの指示が読まれないまま30分たてば、その頭が出る）。
  - 足しただけなので `v` は 1 のまま。
- **答えずに送る質問・スレッドに属さない項目への返事（`inReplyTo` だけ・任意）**: 要返事・確認依頼・やることのカードの「質問する」は、一言の欄の文を、項目に答えずに指示として送る。読むだけの1行と済んだものの1行の「返事する」も、スレッドに属さない項目なら同じ形で送る。`POST /api/messages` の `replyTo` にその項目の `id` を渡す（スレッドの返事と同じ欄）。
  - 項目がスレッドの中にあれば、上の続きの指示と同じになる（`replyTo`＝頭・`inReplyTo`＝その項目）。
  - スレッドに属さない項目（`replyTo` を持たない `ask`・`review`・`todo`・`tell`）なら、指示は `replyTo` を持たず `inReplyTo` だけを持つ。この指示が新しいスレッドの頭になり、構成図の指示の木に、相手の項目の題の印（`↩ <題>`）付きで出る。CoS が `--reply-to <この指示の id>` で答えると、このスレッドにつながる。宛先は、その項目を出した CoS に限る（違えば 400）。取り下げた項目には送れない（400）。
  - どちらでも、項目の `status`・`answer` は変えない（質問しても未対応のまま残る）。カードの中に、その項目に送った指示が「送った（CoS は未読）→ CoS が読んだ」で並ぶ。
  - `cos watch` の `message` の出来事には、`replyTo` が無くても `inReplyTo`・`inReplyToTitle`・`inReplyToKind`・`inReplyToStatus`（相手の項目のいまの状態）が付く。相手が未対応の要返事・確認依頼・やることなら、案内は「<種類> <id>「題」への質問（ユーザーはこの項目にまだ答えていない。項目は未対応のまま答えを待つ…）」と出る。
  - 要返事のカードの一言の欄は、Enter（⌘Enter／Ctrl+Enter）で「返す」・Shift+Enter で改行（「返す」が押せないときは何もしない・変換中の Enter では送らない・「質問する」はボタンだけ）。確認依頼とやることのカードの一言の欄では Enter で送らない（Shift+Enter で改行・送るのはボタン。やることの「できないと返す」の欄は Enter で送る）。書いた文が承認・結果・質問のどれなのかを画面が決めないため。前は「やること」の欄の Enter が「やった」になり、質問のつもりの文が答えとして届いた。
  - 足しただけなので `v` は 1 のまま。

- **派生（`derivedFrom`・`derivedBy`・任意）**: ある指示の途中で出た別の件を、その指示から枝分かれした指示としてつなぐ。`derivedFrom` は派生元の指示（スレッドの頭の `message`）の `id`、`derivedBy` は決めた人（`user`＝画面の「派生させる」・`chief`＝`cos inbox link`）。CoS がつないだものには `derivedAt`（つないだ時刻）も付く。派生した指示はそれ自体が新しいスレッドの頭（`replyTo` を持たない）で、状態・締め（`closes`）は元のスレッドと別。`replyTo`・`inReplyTo` の意味は変えない。
  - `POST /api/messages` の `derivedFrom` にはスレッドの中の指示の `id`（頭でも続きの指示でも。頭に寄せる）を渡す。宛先（`to`）と同じ CoS 宛ての指示だけ（違えば 400）。`replyTo` と一緒は 400、指示でない項目は 400、無い指示は 404。
  - `cos inbox link <id> [--derived-from <元の id>]` は、この CoS 宛ての指示を派生につなぐ（派生元も同じ CoS の指示だけ）。続きの指示（`replyTo` 付き）をつなぐと、元のスレッドから外して新しい頭にする（外す前の `replyTo`・`inReplyTo` を `movedFrom: { replyTo, inReplyTo? }` に残す）。`--derived-from` を省くと元のスレッドの頭が派生元。自分自身・輪になるつなぎ方（派生元から `derivedFrom` をたどって自分に着く）は 400。前からつながっていればつなぎ直す。
  - 外す: `POST /api/items/:id/unlink`（画面の「外す」）・`cos inbox unlink <id>`（この CoS 宛てだけ）。`derivedFrom`・`derivedBy`・`derivedAt` を消し、`movedFrom` があれば元のスレッドに戻す（元の頭がもう無ければ戻さない）。派生でない指示は 400。
  - `cos watch` の `message` の出来事に `derivedFrom`・`derivedBy`・`derivedFromTitle`・`derivedFromText` が付き、案内に「指示 <元の id>「題」から派生した新しい件」と元の本文の引用が出る（返事は `--reply-to <派生した指示の id>`）。
  - 画面の組み立ては `inbox-ui/thread.js` の `deriveForest`（スレッドの頭の指示を、派生元 → 派生した指示の森にする。派生元が無い・頭でない・輪になっている指示は根）と `forestSince`（期間の中に指示が1つでもある木を、根から丸ごと）。`cos self-test` も同じ関数を試す。
  - 別の Mac の項目（`@<名前>:`）: `derivedFrom` にも印が付く。「派生させる」と「外す」は向こうへ中継する（派生元は同じ Mac の指示だけ。違えば 400）。向こうが前の版のサーバーなら、`derivedFrom` は読み飛ばされて普通の新しい指示になり、外すは 405 になる。`cos inbox link`／`unlink` は手元の受け箱の指示だけ（`@` の付いた id は断る）。
  - 足しただけなので `v` は 1 のまま（前の版は派生を読み飛ばし、派生した指示も普通の新しい指示に見える）。

- **CoS のペインで打った文（`source`・`cli`・任意）**: CoS のペイン（Claude Code の CLI）で打たれた文を、UserPromptSubmit のフック（`cos inbox pending-hook`）が置いた指示は `"source": "cli"` と `"cli": { "promptId": フックの入力の prompt_id か null, "session": session_id か null }` を持つ（画面から送った指示は `source` を持たない）。`chief.session` にもそのセッションが入る。置いた時点で `status: "read"`・`readAt`・`deliveredAt`（どれも `createdAt` と同じ）なので、`cos watch` の `message`・未読の数・知らせには出ない。`title`・`body` の作り方は画面の指示と同じ（貼り付けた文を包む `<pasted_content id=…>` のタグは外して中身だけを置く。4000 字を超える本文は切って置く）。同じ CoS で同じ `cli.promptId` の項目があれば二度は置かない（`promptId` が無ければ、同じ `cli.session`・同じ `body` で 60 秒以内を同じとみなす）。
  - スレッドの番（`threadState`）: 続きがまだ1つも無ければ `turn: "quiet"`・`why: "cli"`（`nowMs` に関係なく。相づちも置くので「CoS の番」を出さない）。`cos watch` の `unclosed` も、つながる作業セッション（`replyTo` がこの id）が無ければ起こさない。`--reply-to` の付け忘れの注意（`pendingThreads`）にも、`replyTo` でつながる項目が無いうちは入れない。`--reply-to` の項目が出れば、画面の指示と同じ番になる。画面は行と吹き出しに「CLI」の印を出す。
  - 足しただけなので `v` は 1 のまま。
- **朝のまとめの依頼（`intent`・任意）**: 画面の「おはよう」ボタンから送った指示は `"intent": "morning"`（本文は「おはよう」）を持つ。`POST /api/messages` の `intent` に書けるのは `morning`・`evening`（「おつかれ」＝今日のまとめの依頼。下の「今日のまとめ」）・`act`（まとめの行への「対応する」）だけ（ほかは 400）。`cos watch` の `message` の出来事にも `intent` が付き、案内に「朝のまとめの依頼: … cos brief --reply-to <id> --file <JSON> で返す」が足される（月曜は「範囲は金曜の夜から」も）。足しただけなので `v` は 1 のまま。

### 今朝のまとめ（kind: "brief"）

CoS が `cos brief --file <JSON>` で出す、朝のまとめ。画面は一番上の「おはよう」のカードに出し、ほかの列には出さない。

```json
{
  "v": 1, "id": "20261211-0812-hub-1a2", "kind": "brief",
  "chief": { "name": "cos-hub", "dir": "/path/to/cos-hub", "session": null },
  "worker": null, "title": "今朝のまとめ 12/11(金)",
  "body": "### 今日やること\n- 請求書を出す [Slack](https://…)\n…",
  "options": null, "recommend": null, "freeText": null, "links": [],
  "createdAt": "2026-12-10T23:12:00.000Z", "status": "open", "answer": null, "supersedes": null,
  "replyTo": "20261211-0805-hub-c33",
  "brief": {
    "day": "2026-12-11", "since": "2026-12-10T18:00:00+09:00", "weekend": false, "summary": "夜のあいだは静か",
    "sections": [
      { "key": "todo", "title": "今日やること", "lines": [
        { "id": "todo-1", "text": "請求書を出す", "slack": "https://…/p1", "todo": { "file": "/path/to/cos-hub/TODO.md", "id": "cc1d6ee3", "title": "請求書を出す" },
          "result": { "choice": "done", "at": "2026-12-11T00:01:00.000Z", "todoDone": true } } ] },
      { "key": "read", "title": "読んでおくとよいこと", "lines": [
        { "id": "read-1", "text": "障害の振り返り", "slack": "https://…/p2", "result": { "choice": "later", "at": "…" }, "carriedTo": "20261212-0810-hub-9f0" } ] },
      { "key": "reply", "title": "返事が来た／まだ来ない", "lines": [
        { "id": "reply-1", "text": "見積もりの返事がまだ", "person": "山田さん", "waitDays": 4, "slack": "https://…/p3", "draft": "https://…/p3", "draftText": "お世話になっております…" } ] }
    ]
  }
}
```

- 段は `todo`（今日やること）・`read`（読んでおくとよいこと）・`reply`（返事が来た／まだ来ない）の3つで、いつもこの順にある（行が無い段は `lines: []`）。行の `id` はサーバーが `<段>-<n>` で付ける。
- `cos brief` の JSON は `{ "todo": [...], "read": [...], "reply": [...], "since"?, "weekend"?, "summary"?, "carry"? }`（段は `"sections": { … }` の中に書いてもよい）。知らない欄は 400。行は文字だけでもよい（`text` になる）。
- 行の欄:

| 欄 | 中身 |
| --- | --- |
| `text` | 1行の要点（必須） |
| `note` | 補足 |
| `channel` | 返事の経路: `slack`・`mail`（ほかは 400）。書かずに `slack` があれば `slack` とみなす |
| `link` | その経路で開くリンク（`http:`・`https:`・`slack:`。メールは Gmail のスレッドの URL）。画面は経路で「Slack で開く」「メールで開く」。`channel` が無い（`slack` も無い）のに `link` は 400。書かずに `slack` があれば `slack` と同じ URL。`channel: slack` の `link` は `slack` にも入る（古い画面のため） |
| `slack` | スレッドの permalink（`http:`・`https:`・`slack:`）。互換のため残す（新しく書くなら `channel` と `link`） |
| `draft` | 下書きを開く URL。JSON に `true` と書けば `link` と同じ URL（そのスレッドに下書きがある）。`link`（か `slack`）が無いのに `true` は 400 |
| `draftText` | 下書きの文（画面で見てコピーできる） |
| `person`・`waitDays`・`waitSince` | 返事の相手・待っている日数・送った時刻（ISO）。画面は `waitSince` があればそこから日数を数え、3日を過ぎたら名前の横に赤い点 |
| `todo` | TODO ファイルの行（`{ file, id, title }`）。JSON には行の id（`cos todo-file list` の id）か `{ file, id }` を書き、`cos brief` がその CoS の `todoFiles` から探して入れる（無ければ 400） |
| `from` | 前のまとめで「あとで」にした行（`<まとめの id>/<行の id>`）。`cos brief carry` が出す。出すと元の行に `carriedTo`（このまとめの id）が付く。この CoS のまとめの行でなければ 400 |
| `result` | 片付けた結果（画面が付ける）。`{ choice: "done" \| "later" \| "drop", at, todoDone?, todoError? }`。`todoDone` は TODO の行も済にしたか、`todoError` は TODO を書き換えられなかった理由 |
| `carriedTo` | 次のまとめに持ち越した（その id）。持ち越した行は戻せない |

- `day` は作った日（ローカル）。画面はこの日が今日のまとめを「今朝のまとめ」として出す。`weekend` は書かなければ月曜に作ったとき `true`（画面の見出しに「週末のぶん」）。`body` は段と行から作った Markdown（`cos inbox show`・前の版の画面のため）。
- `status` は `open`（片付けていない行がある）→ `read`（全部の行に `result` が付いた。`readAt`）。戻す（`undo`）と `open` に戻る。行が1つも無いまとめは `read` で出る。`answered` にはならないので `cos watch` の `answered` は起きない（行の片付けで CoS を起こさない）。`counts`・返事待ちにも数えない。
- 行の片付けは `POST /api/items/:id/lines/:lineId` `{ "choice": "done" | "later" | "drop" | "undo" }`。`todo` のある行は、`done` で TODO の行を済に、`drop` で一言「要らない」付きで済にする（`later` は触らない）。`undo` は、その片付けで済にした TODO の行（`todoDone`）を未完了に戻す。もう片付けた行に片付けは 409、無い行は 404、まとめでない項目は 400。
- `replyTo` は「おはよう」の指示（`cos brief --reply-to`。書かなければ、今日のこの CoS 宛ての `intent: "morning"` の指示でまだまとめが返っていないもの）。スレッドの番（`threadState`）は、最後の出来事がまとめなら `done`（`why: "brief"`）。
- 今日のクリア（構成図の「あなた」）には、片付けた行を `result.at` の日に数える（`todoDone` の行は TODO の側の `doneOn` で数えるので数えない）。
- `cos brief carry [--json]` は、この CoS のまとめ（取り下げを除く）で `result.choice` が `later` で `carriedTo` の無い行を古い順に、`{ section, …行の欄, from, laterAt, briefDay }` で出す。次のまとめの JSON の `carry` に入れると、各行が `section` の段の後ろに入る。
- **行への「対応する」（指示の `intent: "act"`＋`briefLine`）**: 画面のまとめの行の「対応する」から送った指示。`intent: "act"` は `briefLine` が必須（無ければ 400）で、本文の頭は「今朝のまとめ「<text>」（<段の名前>）に対応したい: 」。一言は任意で、空なら頭だけが本文になる。`POST /api/messages` の形・断る条件は FB と同じ。`cos watch` の案内には「対応の依頼（FB ではない）」と、受け方（TODO に足す `cos todo-file add`・作業セッションを立てる `cos spawn`・やることにする `cos todo` のどれかを選び、ack して `--reply-to` で返す）が出る。行の `result` とまとめの `status` は変えない（片付けの件数に入らない）。画面は押した行に「→ 対応に回した」を出す。足しただけなので `v` は 1 のまま。
- **行への FB（指示の `briefLine`・任意）**: 画面のまとめの行の吹き出しから送った指示は `"briefLine": { "item": まとめの id, "line": 行の id, "section": 段, "text": 行の text, "slack"?: 行の permalink, "channel"?: 経路, "link"?: 行のリンク }` を持ち、本文の頭に「今朝のまとめ「<text>」（<段の名前>）について: 」が付く。`POST /api/messages` の `briefLine` には `{ item, line }` だけを渡し、サーバーがまとめの行を探して残りを入れる。形が違う・まとめでない・行が無い・宛先（`to`）がまとめを出した CoS でない・本文が空は 400、まとめが無いは 404。`cos watch` の `message` の出来事にも `briefLine` が付き、案内に「朝のまとめの選び方への FB なら CLAUDE.md の「朝の「おはよう」」の節に反映する」が足される。行の `result` とまとめの `status` は変えない。画面は行ごとに、取り下げを除いた FB の件数と、CoS が未読のものがあれば点を出す。足しただけなので `v` は 1 のまま。
- `kind: "brief"` は足しただけなので `v` は 1 のまま。前の版の画面は、まとめを「済んだもの」の1行（本文は Markdown）に出す。前の版のサーバーは行の片付けの API を持たない（404）。**スキルを更新したら `cos inbox service install` を打ち直す。**

### 今日のまとめ（kind: "evening"）

CoS（か裏の実行）が `cos evening --file <JSON>` で出す、夜のまとめ。画面は「おはよう」のカードの下の「おつかれ」のカードに出し、ほかの列には出さない。行は読むだけ（片付けは無い）。

```json
{
  "v": 1, "id": "20261218-1932-hub-4b1", "kind": "evening",
  "chief": { "name": "cos-hub", "dir": "/path/to/cos-hub", "session": null },
  "title": "今日のまとめ 12/18(金)", "body": "5 件・突発 2・工数の目安 4.5h…", "status": "open", "replyTo": "20261218-1801-hub-a02",
  "evening": {
    "day": "2026-12-18", "since": null, "summary": "午後は障害対応で突発が多め",
    "praise": "障害に 35 分で気づいて止め、予定の資料も落とさずに出せた",
    "stats": { "count": 5, "adhoc": 2, "adhocRatio": 0.4, "hours": 4.5, "activeHours": 6.5,
      "byCategory": { "運用": { "count": 1, "hours": 1.5 } }, "prevDay": { "count": 3, "hours": 3.5 }, "weekAvg": { "count": 4.2, "hours": 4.1 }, "note": "…" },
    "sections": [
      { "key": "done", "title": "今日やったこと", "lines": [
        { "id": "done-1", "text": "決済の障害の一次対応", "kind": "adhoc", "category": "運用", "hours": 1.5, "via": "Slack",
          "channel": "slack", "link": "https://…/p1", "task": "https://www.notion.so/…", "todo": { "file": "…/TODO.md", "id": "cc1d6ee3", "title": "…" } } ] },
      { "key": "tomorrow", "title": "明日に持ち越す", "lines": [ { "id": "tomorrow-1", "text": "見積もりを返す", "todo": { … } } ] }
    ]
  }
}
```

- `cos evening` の JSON は `{ "done": [...], "tomorrow"?: [...], "stats"?, "praise"?, "summary"?, "since"? }`（段は `"sections": { … }` の中でもよい）。知らない欄は 400。行は文字だけでもよい。
- 行の欄は今朝のまとめの行と同じ（`text`・`note`・`channel`・`link`・`slack`・`todo` …。`todo` は行の id を書けば `cos evening` が TODO の行にする。済の行も指せる）に、`done` の行だけ次を足す:

| 欄 | 中身 |
| --- | --- |
| `kind` | `adhoc`（突発＝その日に入ってきた）か `planned`（予定）。JSON には `突発`・`予定` とも書ける。ほかは 400 |
| `category` | 分類（自由な文字。画面は分類ごとの帯と凡例を出す） |
| `hours` | 工数の目安（0〜24 の数・時間）。CoS の推定。画面は必ず「目安」と書く |
| `via` | 入ってきた経路（Slack・メール・CoS・会議 など。自由な文字） |
| `task` | その CoS のタスクリストに載せた行（`cos task add` が返した ref か URL）。URL なら画面に「タスクを開く」 |

- `stats` は `count`・`adhoc`・`adhocRatio`・`hours`（行の `hours` の合計。どの行にも無ければ `null`）・`byCategory`（分類の無い行は「その他」）をサーバーが行から数える。CoS が JSON に書けるのは `hours`（合計の上書き）・`activeHours`（推定した稼働の目安）・`prevDay`・`weekAvg`（`{ count?, hours?, adhoc? }`。比べる相手）・`note`。
- `status` は `open` で出て、画面の「読んだ」（`POST /api/items/:id/read`。読むだけと同じ）で `read`。`answered` にはならず、`counts`・返事待ちにも数えない。読んだ後は「済んだもの」の1行（「5件・目安 4.5h」）。
- `replyTo` は「おつかれ」の指示（`intent: "evening"`。`cos evening --reply-to`、書かなければ今日のこの CoS 宛てでまだ返していないもの）。スレッドの番は、最後の出来事が今日のまとめなら `done`（`why: "evening"`）。同じ日に同じ題で出し直すと、未対応の前のものを置き換える（`supersedes`）。
- 行への FB と「対応する」は今朝のまとめの行と同じ API（`briefLine: { item, line }`）で送れる。サーバーが `briefLine.of: "evening"` を付け、本文の頭は「今日のまとめ「<text>」（今日やったこと）について: 」「…に対応したい: 」。
- **「おつかれ」の指示（`intent: "evening"`）**: 画面の「おつかれ」ボタン（平日 17:00 から、その日の今日のまとめが無いあいだ）から送る。本文は「おつかれ」。`cos watch` の案内は、cos.json の periodic に `run` のある夜のまとめ（`skipIfToday: "evening"` か name が `evening`）があれば「ack して `cos periodic run <name>` を裏で走らせる」、無ければ「`cos day --json` で材料を集めて `cos evening --reply-to` で返す」。
- `kind: "evening"` は足しただけなので `v` は 1 のまま。前の版の画面は「済んだもの」に本文（Markdown）で出す。**スキルを更新したら `cos inbox service install` を打ち直す。**

### スレッド（1つの指示から続く項目）

同じ指示（`message`）を `replyTo` に持つ項目を、画面は1つのまとまり（スレッド）として出す。項目の形は変えていない（`replyTo` を使うだけ。`readVia` は足しただけなので `v` は 1 のまま）。

つながりの残し方（CoS の書き忘れに頼らない）:

- `cos spawn <ID> --reply-to <指示の id>` は、その指示を台帳の作業セッションに記録する（`ledger.json` の `workers.<ID>.replyTo`。この CoS 宛ての `message` だけ。指示が未読なら既読にする）。
- `cos ask` / `review` / `todo` / `tell` の `--worker <ID>` は、その作業セッションに記録された指示を `replyTo` として継ぐ。`--reply-to` を明示すればそちらが先。記録された指示がもう無い・この CoS 宛てでないときは、継がずに出す。取り込み待ちの自動の確認依頼も継ぐ。
- `--worker` と `--reply-to` の両方を付けて出すと、作業セッションにまだ記録が無ければ、その指示を記録する（`cos spawn` で付け忘れても、次からは継ぐ）。
- `replyTo` を持つ項目を作ると、同じ指示への前の未読の `tell`（受け取りました・始めました）は `read` になる（`readAt` は新しい項目の `createdAt`、`readVia: "thread"`）。
- `replyTo` が付かずに出るとき、この CoS 宛ての「CoS が読んでいて（`read`）、届いてから 24 時間以内で、取り下げていない返事が無いか `tell` だけ」の指示があれば、`cos ask` / `review` / `todo` / `tell` と `cos spawn` は標準エラーに注意を出す（止めない。`pendingThreads`・`threadHint`）。
- 同じ CoS が、同じ種類・同じ題・同じ `worker` の未対応の項目をもう出しているときは、新しい項目が前を置き換える（`supersedes` を自動で入れる。`--no-supersede` で両方残す。`duplicateOpen`）。

画面の組み立て（`inbox-ui/thread.js` の `buildThreads`。DOM に触らない関数で、`cos self-test` も同じファイルを読んで試す）:

- スレッドに入るのは、`replyTo` が受け箱にある `message` を指していて、取り下げていない項目（ユーザーの続きの指示も入る。時系列にだけ出る）。
- 手が要る項目（未対応の `ask`・`review`・`todo`）はカードで出す。それ以外（`tell`・済んだ項目）は、小さい行にして上に並べる。見出しは元の指示（押すと全文）。
- スレッドを置く列は、手が要る項目があれば `ask` → `review` → `todo` の先にあるもの。無くて未読の `tell` があれば読むだけの列。どれも無ければ済んだスレッドで、項目は「済んだもの」に1件ずつ出る。
- 列に出ているスレッドの項目は、ほかの列・「済んだもの」には出さない（二重に出さない）。見出しの件数（`counts`）は項目の数のまま。
- 構成図の指示の木には、スレッドの頭（指示）が1行ずつ出る。あなたの番の指示は、手が要る項目のカードを行のすぐ下に出す（そのスレッドの項目は列にも出さない）。ほかの指示は行を押して開くポップアップに、未読の読むだけと時系列を出す。通知や「あなたの番」の面から項目へ飛ぶときは、その項目のスレッドの行へ移り（畳んだ「完了・動きなし」は開く）、あなたの番でなければポップアップを開く。
- いまどうなったか（`thread.js` の `threadLog`・`answerText`・`threadState`。`cos status` も同じ関数を `threadFns` で読む）:
  - `threadLog` は指示につながる項目を、取り下げたものも含めて古い順に返す。画面は指示のポップアップに、時刻・種類・題・ユーザーの答えを1行ずつ出す（取り下げは薄く、締めの報告には印）。
  - `answerText` はユーザーの答えの短い文（「✓ 承認」「✗ 差し戻し: …」「✓ やった: …」「✗ できない: …」「選んだ: <選択肢>（一言）」「答え: …」「取り下げ」）。答えに画像があれば一言の後に「（画像 N 枚）」が付く。列のカード・行の「返事」も同じ文。
  - `threadState` はいまの番。取り下げを除いた項目で、未対応の `ask`・`review`・`todo` があれば `you`。無ければ、CoS の項目が出た時刻とユーザーが答えた時刻のうち最後の出来事を見て、締めの報告（`closes`）なら `done`、ユーザーの答えなら `cos`（`why: 'answer'`）、締めでない `tell` なら `cos`（`why: 'tell'`）。ただしその `tell` が 24 時間より前なら `quiet`（`why: 'old-tell'`。締めの印ができる前の古いスレッドに番を出し続けないため。画面は薄い色で「最後の知らせ <時刻>」だけを出し、段のバーも控えめな色）。最後がユーザーの答えなら古くても `cos` のまま。続きが無ければ `cos`（`why: 'none'`）。画面は「あなたの番: <題>」「CoS の番（最後の答え <時刻>・まだ報告なし）」「CoS の番（最後の知らせ <時刻>・締めの報告なし）」「完了: <題>」を、指示のポップアップとスレッドの見出しに出す（木の行には短い印「あなたの番／未読／CoS の番／完了」）。段のバーの文も「返事あり・あなたの番／CoS の番／完了」になる。
  - `cos status` は、この CoS 宛ての指示で `why: 'answer'` のまま 30 分〜72 時間たったものを「指示 <id> の続きの報告がまだ」と出す（`threadsWaitingCos`）。
  - 締め忘れの検査（`unclosedThread`・`unclosedAfterClose`・`unclosedThreads`）は、`nowMs` を渡さずに `threadState` を呼び、`turn: 'cos'` を「締まっていない」とみなす（`quiet` の古い `tell` も入る。`you`＝未対応の項目がある・`done` は入れない）。`cos close`・`cos land`・見張りの `auto-closed` は、片付けた作業セッションの `replyTo` のスレッドが締まっておらず、同じ指示のほかの作業セッションが閉じていなければ注意の1行を出す（`auto-closed` の出来事には `unclosed: { id, title }`）。`cos watch` は、`turn: 'cos'` のまま動いている作業セッションも無い状態が `unclosedHours`（既定 2）時間続いたスレッドに、出来事 `{ event: 'unclosed', id, title, why, since, hours }` を1スレッドにつき1回出す（報告書が「完了」でターンが終わったまま片付けていない作業セッションは動いているに数えない。`since` は最後の出来事・そのスレッドの作業セッションを最後に片付けた時刻・片付けていない作業セッションが「完了」になった時刻のいちばん遅いもの。`since` から 72 時間まで。出した印は CoS の状態の置き場所の `unclosed.json` の `notified`）。項目の形は変えない。
- `closes` は足しただけなので `v` は 1 のまま（前の版は読み飛ばし、締めの報告も普通の `tell` に見える）。

### 作業セッションの質問のカード（CoS がまだ受け箱に出していない質問）

項目ではなく、画面が `GET /api/chiefs` と `GET /api/items` から作るカード（`inbox-ui/wq.js` の `workerQuestions`。DOM に触らない関数で、`cos self-test` も同じファイルを読んで試す）。項目の形は変えていない（`message` の `worker` を使うだけなので `v` は 1 のまま）。

- 出すのは、`workers[].report` が「質問」の作業セッションのうち、同じ CoS（`chief.dir`）・同じ `worker` の項目で、未対応の `ask`・`review`・`todo`、または止まった時刻（`reportUpdated`）より後に出して取り下げていない `ask`・`review`・`todo` が無いもの。CoS が `cos ask --worker <ID>` などで出せば、カードは消えてそちらが出る（二重にしない）。CoS の項目に答えた後も、同じ質問のカードは戻らない。
- 要返事の列に、ほかの要返事と止まった時刻の順で並ぶ。本文は `workers[].question`（長ければ畳む）。
- 答えは `POST /api/messages` に `worker` を付けて送る（CoS 宛ての指示になる）。止まった時刻より後に送った、同じ CoS・同じ `worker` の `message` を、カードの中に「送った（CoS は未読）」→「CoS が読んだ」で並べる。
- 件数: 答えをまだ送っていないカードを、要返事の件数（見出し・CoS の絞り込みのボタン）と返事待ち（タイトルの `(n)`・favicon・アプリのバッジ）に足す。送ったら CoS の番なので数えない（カードは薄くして残す）。サーバーの `counts` には入らない。

### `v` の扱い

- **`v` を上げるのは、前からある項目の読み方が変わるときだけ**（項目の意味を変える・必須の項目を足す・消す）。上げると、古い版のコマンド・見張り・サーバーは新しい項目をすべて読み飛ばす（一覧から外して件数だけ知らせる）。全 CoS が同じ受け箱を別々の版で読むので、上げるのは全部を入れ替えられるときだけにする。上げたら `upgradeItem` に古い形 → 新しい形の直し方を書く。
- **種類（`kind`）や任意の項目を足すだけなら `v` は 1 のまま。** `message`・`todo`・`replyTo`・`repo` はこの扱い。読む側は、知らない `kind`・知らない項目があっても落ちないように書く（知らない `kind` は一覧の最後に並べ、件数と出来事の扱いは分かる種類だけにする）。
- `todo` を知らない前の版での動き（壊れないが、足りない）:
  - 前からある項目（`todo` の無い受け箱）は、新しい版でそのまま読める。`counts` に `todo: 0` が足されるだけ。
  - 前の版の `cos inbox` は、`todo` を一覧の最後に `[todo]` と出す。件数と返事待ちの上限には数えない。
  - 前の版の `cos watch`（張ったままの見張り）も、`todo` に答えが付けば `answered` で終わる（`label` は付かない）。
  - 前の版のサーバー（入れ直していない launchd のサービス）は、`todo` に返事を付けられない（500 を返す。項目は変わらない）。`counts` に `todo` が無いので、新しい画面は自分で数える。**スキルを更新したら `cos inbox service install` を打ち直す。**
  - 前の版の画面（開いたままのタブ）は、`todo` を出さない（再読み込みすれば出る）。

### もとになった TODO の行（`todoLine`）

`cos todo --todo-line <行の id か番号>` で出した「やること」は、もとになった TODO ファイルの行を持つ（任意の項目。`v` は 1 のまま）。

```json
{ "todoLine": { "file": "/path/to/cos/TODO.md", "id": "cc1d6ee3", "title": "請求書を出す" } }
```

- `GET /api/todos` の行の `items` に、その行から出た未対応の項目の id が入る（画面は行に「やることに出ている」と出し、項目に「TODO「…」から」と出す）。
- その項目に `done`（やった）の返事が付くと、サーバー（と `cos answer <id> done`）がもとの行も済にする（一言があれば済の印に入る）。`cannot`（できない）では行に触らない。行がもう無い・ファイルが読めないときは何もしない（返事は付く）。

## TODO ファイル（cos.json の `todoFiles`）

受け箱の項目とは別の、ユーザーの TODO の置き場所。CoS のディレクトリの `.claude/cos.json` の `todoFiles`（`~` 可・相対ならそのディレクトリから）に書いた Markdown のファイル。読み取りと書き換えは `scripts/todofile.mjs` だけがする（`cos todo-file`・`/api/todos`・`cos reorient` の「期日の来た確認」が同じ関数を通る）。**足しても済にしても、受け箱の項目は作らない＝CoS も見張りも起きない。**

```markdown
- [ ] **11/28: 請求書を出す**（封筒は棚の上）
- [ ] **11/25 16:30 以降: 定時実行を確かめる**: ログを見る
- [ ] **いつでも: 机を片付ける**
- [x] **11/20: 本を返す**（済 2026-11-21: 郵送した）
```

- **読む行**: チェックボックスの行（`- [ ]`・`- [x]`。`*`・`+`・字下げも可）だけ。見出しや説明の行は読まないし、変えない。
- **期日**: 頭の太字が日付で始まれば期日（`11/28`・`2026-12-01`。後ろに `16:30 以降`・`(金)`・`〜` が付いてもよい）。年が無ければ今年。年の境目では、今日から半年より先なら去年、300 日より前なら来年とみなす（1月に読む `12/30` は去年＝過ぎている。12月に読む `1/5` は来年）。`いつでも` で始まれば期日なし。太字の中の最初の `:`／`：`（時刻の `16:30` の `:` は除く）の前が期日、後ろがやること。太字の後ろは補足。
- **期日の種類**（`dueKind`。書式は変えず、期日の文字から決める）: `after`（着手日）＝`以降` を含む、または日付（と曜日）のすぐ後が `〜`／`~` でその後に日付が続かない（`11/6〜`・`12/1(月)〜 毎月…`。`10/29〜11/5` のような期間は含めない）。`deadline`（締切）＝`まで` を含む・日付だけ・時刻や曜日・`朝`・`頃` などそれ以外の語が付いたもの・期間。`since`（起きた日）＝`見つかった`・`見つけた`・`判明`・`発覚`・`発生`・`起きた`・`済` を含む（`以降` と `〜` を先に見る）。`いつでも`・読めない行は `null`。
- **期日の様子**（`state`）: 締切は過ぎたら `overdue`・当日は `today`・先は `future`。着手日は当日から `startable`（赤くしない）・先は `future`。起きた日は `noted`。
- **読めない行**: チェックボックスはあるが、頭の太字が日付でも `いつでも` でもない行（太字が無い・`**11月初め: …**`）。一覧の最後（済の前）に「読めない行」として行の中身をそのまま出す。済にする・戻すはできる（チェックの1文字と済の印だけを変える）。
- **返事の経路**（`channel`）: 補足（か題）の `経路: <値>` の印（`:` は全角でもよい・値は `slack`・`mail`。`Slack`・`メール`・`email` も読む）。`cos todo-file add --channel slack|mail [--from 〇〇さん] [--link URL]` が `（山田さんから、<補足>、経路: mail https://mail.google.com/mail/u/0/#all/<スレッド id>）` の形で書く（区切りは `、`。URL は `、` や空白・`）` で切れる）。印のある行のリンク（`links`）は補足と題の中の http(s) の URL ぜんぶ（書いた順。先頭が開くリンク）。知らない値の印は経路なし（`null`）。**印の無い行は、Slack の permalink があれば `slack`**（印ができる前の行の互換。ここだけ URL から読む）。経路の値を足すときは `todofile.mjs` の `CHANNELS` と画面の `side.js` の `CH_JA` に足す。
- **済**: `- [x]`。コマンドと画面は行末に `（済 YYYY-MM-DD）` か `（済 YYYY-MM-DD: 一言）` を足す。戻すときは、この形の印だけを外す（手で書いた日付は消さない）。
- **行の id**: `- [ ] <行の中身>`（チェックの有無と済の印を除き、前後の空白を取ったもの）の SHA-1 の頭 8 桁。行を足す・並べ替える・済にする・戻すでは変わらない。**行の文字を直すと変わる**（別の行になる）。同じ中身の行が複数あれば、ファイルの上から2つ目以降に `-2`・`-3` が付く。id はファイルの中だけで一意（別のファイルの行と同じ id になりうるので、API はファイルも指す）。
- **番号（`#n`）**: チェックボックスの行のファイルの上からの通し番号。行を足す・消すとずれるので、直前の `cos todo-file list` のものを使う。
- **並び**: 未完了を `overdue` → `today` → `startable` → `future` → `noted` → `いつでも` → 読めない行（それぞれ期日の近い順）、そのあと済んだもの（終えた日の新しい順）。同じならファイルの順。
- **足す場所**: 「済」の見出し（`## 済`）より前の、最後のチェックボックスの行の次。行がまだ無ければ「未完了」の見出しの下、見出しも無ければ（「済」の見出しの前の）末尾。ほかの行は1文字も変えない。
- **書き換え**: ファイルごとのロック（隣の `.<名前>.lock`・30 秒で古いものは片付ける）の中で読み直してから当て、一時ファイル → rename で置き換える。本文が変わったら、git が追っているファイルならそのファイルだけをコミットする（`git commit --only`。メッセージは `TODO: 足す: …`／`TODO: 済にする: …`／`TODO: 戻す: …`。ほかのファイルのステージ済みの変更は残る。追っていないファイル・git の外では何もしない）。コミットできなくても書き換えは残り、理由を返す。push はしない。

## CoS の記録（`~/.cos/chiefs/<鍵>.json`）

画面が CoS の一覧と場所を知るための記録。1つの CoS に1ファイル（鍵は CoS のディレクトリのハッシュ）。`COS_CHIEFS_DIR` で差し替えられ、`COS_INBOX_DIR` を差し替えているとき（試験）は `<受け箱>/.chiefs/`。

```json
{
  "v": 1,
  "name": "cos-main",
  "dir": "/path/to/cos-main",
  "stateDir": "/path/to/cos-main/.git/cos",
  "retroIntervalDays": 7,
  "seenAt": "2026-11-25T08:21:31.259Z",
  "via": "watch",
  "watch": { "pid": 12345, "startedAt": "…", "beatAt": "…" },
  "watchEndedAt": "…"
}
```

- 書くのは、CoS だけが打つコマンド（`cos watch`・`cos spawn`・`cos ask` / `review` / `todo` / `tell`・`cos inbox ack`・`cos todo-file`）と `cos chief` の起動フック。作業セッションは書かない。サーバーは読むだけ。
- `dir` は cos.json のあるディレクトリ（項目の `chief.dir` と同じ鍵）。`stateDir` は台帳（`ledger.json`）・`retro.json` のある場所で、サーバーはここを読むだけ（書かない）。
- `watch` は動いている `cos watch` の印。見張りが 30 秒ごとに `beatAt` を打ち直し、終わるときに `watch` を `null` にして `watchEndedAt` を書く。`pid` が生きていて `beatAt` が 120 秒以内なら「見張り中」。
- `dir` が無くなった記録は一覧に出さない。

## API（`cos inbox serve`・127.0.0.1 だけ・JSON）

| 呼び出し | 中身 |
| --- | --- |
| `GET /api/items` | `{ v, now, staleAskDays, reveal, counts: { ask, review, todo, tell }, waiting, unreadMessages, chiefs: [名前], items: [...], skipped }`。`items` は未対応を「要返事 → 確認依頼 → やること → 読むだけ → 指示（CoS が未読）」・古い順で先に、済んだものを新しい順で後ろに並べる。`counts` はユーザーの未対応の件数（指示は入らない）、`waiting` は返事待ち（`ask + review + todo`）、`staleAskDays` は未対応の要返事・やることを赤く出すまでの日数、`unreadMessages` は CoS がまだ読んでいない指示の件数、`reveal` は「Finder で開く」（下）を使えるか（サーバーが macOS で `/usr/bin/open` があるとき `true`）。`?status=open` で未対応だけ |
| `GET /api/items/:id` | 1件 |
| `GET /api/items/:id/links/:n` | `links[n]` が手元のファイル（`file:`）のとき、その中身を返す。項目に書かれたファイルしか読めない。`.html`／`.htm` は `text/html` で、`Content-Security-Policy: sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox` を付けて返す（下の「手元のファイルのリンク」）。ほかは `text/plain` |
| `POST /api/items/:id/links/:n/reveal` | 本文 `{}`。`links[n]` が指す手元のファイル・フォルダを、サーバーの Mac で `open -R`（Finder でその場所を開いて選んだ状態にするだけ）。パスは受け取らず、項目のリンクからサーバーが引く。`Origin`（無ければ `Referer`）がこの受け箱でなければ 403（無いのも 403）、`links[n]` が無い・`file:` でない・ファイルが無い・項目が無いは 404、`reveal` が `false` のサーバーも 404。別の Mac の項目は中継しない。`{ ok, path }` を返す |
| `POST /api/items/:id/answer` | 本文 `{ "choice": …, "text": …, "images"?: [{ "name", "data" }] }`。返事を付けて、項目を返す。`choice` は ask なら選択肢の `key`、review なら `approve`／`reject`、todo なら `done`／`cannot`。`images` は `POST /api/messages` と同じ形・同じ上限（本文の上限も同じく広い）で、`answer.images` に入る |
| `POST /api/items/:id/read` | `tell` を既読にして、項目を返す（もう既読なら何も変えない） |
| `POST /api/items/:id/unlink` | 派生した指示（`derivedFrom`）のつながりを外して、項目を返す（上の「派生」）。派生でない指示は 400 |
| `POST /api/items/:id/lines/:lineId` | 今朝のまとめ（`brief`）の行を片付ける。本文 `{ "choice": "done" \| "later" \| "drop" \| "undo" }`。項目を返す（上の「今朝のまとめ」） |
| `GET /api/chiefs` | `{ v, now, chiefs: [{ name, dir, seenAt, watch: { alive, since, lastAt }, unread, workers: [...], retro, error }] }`。記録されている CoS（名前順）と今の状況。`watch.alive` は見張りが動いているか、`since` は動いている見張りの開始、`lastAt` は最後に見張りが動いていた時刻。`unread` はその CoS 宛ての未読の指示の件数。`workers` は閉じていない作業セッション `{ id, label, title, state, status, statusAt, report, reportUpdated, createdAt, replyTo, staleDone?, question?, summary?, progress?, stalled?, reportPath?, doneAt?, reportPending? }`（`replyTo` はその作業セッションを立てた元の指示の id（無ければ `null`。画面が送った指示の段に「作業中」を出す）、`state` は台帳の状態、`status` は見張りが最後に見た herdr の状態＝`working`／`idle`／`done`／`blocked`／`gone`、`report` は報告書の「状態」、`staleDone` は取り込み待ちの経過ミリ秒、`question` は `report` が「質問」のときだけ、報告書の「## 質問」か「## 聞きたいこと」の節（無ければ頭の数行・2000 字まで。無ければ `null`）、`summary` は報告書の要約（完了・中断・質問は「## 要約」の節（空なら頭の数行）、進行中は「## 進捗」の最後の4行・3000 字まで。無ければ付けない）、`progress` は `report` が「進行中」のときだけ、「## 進捗」の最後の1件（300 字まで。無ければ `null`）、`stalled` は見張りがいまの止まりで `stalled` を出しているときだけ `true`（「進行中」のときだけ。`direct` には付けない）、`reportPath` は報告書のパス（読めるときだけ。全文は `GET /api/chiefs/report`）、`doneAt` は報告書が「完了」になった時刻、`reportPending` は CoS の報告待ちの経過ミリ秒（完了から 15 分たち、その CoS が完了の後にこの作業セッションの `worker` の項目（取り下げを除く）を出していないときだけ。`direct` には付けない））。`retro` は `{ dueAt, due, intervalDays }`。その CoS の台帳が読めないときは `error` に理由（ほかの CoS は出す） |
| `GET /api/chiefs/report?to=<dir>&worker=<ID>` | その CoS の台帳にある、片付いていない作業セッションの報告書の中身（`text/plain`）。台帳に無い・読めなければ 404。画面は `view.html` で Markdown として出す |
| `GET /api/lists/items?to=<dir>&list=<kind>:<id>[&fresh=1]` | その CoS の課題リスト・タスクリスト1つの未完了の一覧（受け箱の画面でチップを押すと出る吹き出し。`GET /api/chiefs` の `lists` の `kind`・`id`）。読むだけ。`{ list: { kind, id, type, typeLabel, description, url, open }, items: [...], shown, total, more, at, error? }`。開いたときに取り、同じリストは 60 秒覚える（`fresh=1` で取り直す）。上から 50 件（notion・github は1回の問い合わせ）。`open` は未完了だけに絞れたか（notion は `closed` があるときだけ `true`）、`total` は未完了の件数が分かれば（local-md は数える・ほかは件数の覚え。`count: false` のリストは `null`）、`more` は 50 件より多いか。項目は `cos issue list --json` と同じ1件の形（`scripts/issuelist.mjs` の `ITEM_SOURCES` の上。共通は `ref`・`url`・`title`・`closed`・`state`・`due`・`updatedAt`・`fields`、github は `number`・`labels: [{ name, color }]`・`assignees`・`milestone`、notion は `props: [{ name, property, type, value, text, role? }]`（`fields` に書いた項目。`value` は型どおり、`role` は `state`・`due`・`filter`）と `other: [{ name, type, text }]`（`fields` に無い列）、local-md は `dueDate`・`note`）。並びは local-md が TODO と同じ、ほかは期日の近い順→更新の新しい順。取れなければ `items: []` と `error`（理由）で 200。無いリストは 404。トークン・手元のパスは出さない。`serveInbox` が非同期で受ける |
| `GET /api/items/:id/images/:n` | 指示に貼った画像 `images[n]` を、その種類（`image/png` など）で返す。`<受け箱>/files/` の中のファイルだけ |
| `GET /api/items/:id/answer-images/:n` | 答えに添えた画像 `answer.images[n]` を返す（決まりは上と同じ） |
| `POST /api/messages` | 本文 `{ "to": CoS の dir, "text": 指示, "worker"?: 作業セッションの ID, "replyTo"?: スレッドの中の項目の id, "intent"?: "morning" | "evening" | "act", "briefLine"?: { "item", "line" }, "images"?: [{ "name", "data" }], "todoLine"?: { "file", "id" }, "derivedFrom"?: 派生元の指示の id }`。`images` の `data` は base64（`data:` URL でもよい）。種類・枚数・大きさが外れたら 400（項目は作らない）。この呼び出しだけ本文の上限が広い（約 68MB。ほかは 1MB。超えたら 413）。`todoLine` はその CoS の `todoFiles` の行だけ（違えば 400）。`to` は `GET /api/chiefs` の `dir`。指示（`kind: "message"`）を作って、項目を返す。`worker` を付けると、その作業セッションの質問への答え（画面の「作業セッションの質問」のカードから送ったもの）として、項目の `worker` に入り、本文の先頭に「作業セッション <ID> の質問への答え: 」が付く。`replyTo` を付けると元の指示への続きの指示になる（上の「スレッドへの返事」。`to` は元の指示と同じ CoS）。スレッドに属さない CoS の項目の `id` なら、その項目への返事（`inReplyTo` だけを持つ新しいスレッドの頭。上の「答えずに送る質問」）。`intent: "morning"` は朝のまとめの依頼（「おはよう」ボタン）。`intent: "act"` はまとめの行への「対応する」（`briefLine` が要る）。宛先が記録に無い・空・長すぎる（4000 字超）・`worker` が ID の形でないは 400 |
| `GET /api/todos` | `{ v, now, today, chiefs: [{ name, dir, files: [{ path, label, error, todos: [...] }] }] }`。TODO ファイルを持つ CoS だけ（記録されている CoS の `dir` の `.claude/cos.json` の `todoFiles`）。`today` はサーバーのローカルの今日。`label` は CoS のディレクトリからの相対パス。読めないファイルは `error` に理由が入り `todos` は空。行は `{ id, n, done, state, due, dueKind, dueText, title, note, doneOn, doneNote, items }`。`state` は `overdue`（締切を過ぎた）・`today`（締切が今日）・`startable`（着手日が来た）・`future`・`noted`（起きた日だけ）・`anytime`・`unreadable`（読めない行。`title` は行の中身そのまま）・`done`。`due` は `YYYY-MM-DD`（無ければ `null`）、`dueText` は書かれている期日の文字（太字に「期日: やること」の区切りが無い行は、頭の日付・時刻・曜日・以降・まで・〜 などの部分だけ。残りの語が `title`、残りが無ければ補足の頭が `title`。何も無ければ `title` は太字ぜんぶで、画面は `dueText` と同じ `title` を出さない）、`items` はその行から出た未対応の受け箱の項目の id、`talks` はその行で話した指示の id。`addedAt`・`addedBy` は行を足した時刻（`git`＝git blame でその行を最後に書き換えたコミットの時刻。コミットしていない行・git の外は `seen`＝受け箱のサーバーが初めて見た時刻で、`<受け箱>/.todo-seen.json` に行の id ごとに覚える）。`slack` は補足と題の中の Slack の permalink（`[{ url, at }]`。`at` はリンクの `p` の数字か `thread_ts` から読んだ投稿の時刻・読めなければ `null`）、`from` は補足（無ければ題）の「〇〇さんから」の〇〇さん（無ければ `null`）。`channel` は返事の経路（`slack`・`mail`・`null`。上の「返事の経路」）、`links` はその経路で開くリンク（`[{ url, at, channel }]`。`at` は Slack の permalink なら投稿の時刻・ほかは `null`）。画面の「返事待ち」は `channel` のある未完了の行を人ごとに並べ、`slack` は互換のため残す。どれも読むだけで、TODO ファイルの書式は変えない。並びは上の「並び」 |
| `POST /api/todos` | 本文 `{ "to": CoS の dir, "text": やること, "due"?: 期日, "note"?: 補足, "file"?: path }`。1行足して `{ file, changed, commit, todo }` を返す。`due` が無ければ `text` の文頭の期日（`11/28 …`・`2026-12-01: …`・`今日`・`明日`・`あさって`）を拾い、無ければ `いつでも`。`file` が無ければその CoS の最初の TODO ファイル。`commit` は `{ committed, sha }` か `{ committed: false, reason }`（`reason` が `null` ならコミットするものが無い） |
| `POST /api/todos/done` | 本文 `{ "to": CoS の dir, "file": path, "id": 行の id, "done": true \| false, "note"?: 一言 }`。済にする・未完了に戻す。返すものは上と同じ。もうその状態なら `changed: false` |
| `GET /api/approvals` | `{ approvals: [{ id, at, repo, role, worker, label, cwd, pane, workspace, message, tool, screen, title, summary, canAnswer }] }`。承認待ち（下の「承認待ち」）を古い順に。`tool` は `{ name, input, mcpServer }`（`PermissionRequest` の控え。無ければ `null`）、`screen` はペインの承認の画面を読んだもの `{ question, body, options: [{ key, label }], fingerprint }`（読めなければ `null`）、`canAnswer` は画面から返事できるか（herdr のペインがあって選択肢を読めた） |
| `POST /api/approvals/:id/choose` | 本文 `{ "key": 選択肢の番号, "fingerprint": screen.fingerprint }`。画面からの要求（`Origin` が自分で `Sec-Fetch-Site: same-origin`）だけを受ける（ほかは 403）。ペインがいまも同じ承認の画面なら、その番号のキーだけを送って `{ sent, label }`。もう承認の画面でなければ何も送らず 409 `{ gone: true }`（承認待ちは消す）、画面の中身が変わっていれば何も送らず 409 `{ changed: true, approval }`（新しい選択肢） |
| `GET /api/events` | 押し出し（SSE）。つないだときに `hello`、受け箱か TODO ファイルが変わるたびに `change` が届く（データは `{ "rev": 数 }`）。受け取ったら `GET /api/items`・`GET /api/todos` で全件を取り直す。`?notify=1` でつなぐと「この画面は通知を出せる」の申告になり、サーバーがその数を `<受け箱>/.web/notify-<pid>-<port>.json`（`{ pid, port, clients, beatAt }`。20 秒ごとに書き直す）に書く。CLI は数が1以上なら macOS の通知を出さない。`cos alert`／`cos watch` の急ぎの知らせは `alert`（データは `{ id, at, title, body, level, kind, worker, chiefDir }`）で届く。承認待ちが増えた・消えたときも `change` が届く（`GET /api/approvals` を取り直す） |

- API が返す項目の `links` には `url` が足されている。`file:` のリンクは `/api/items/:id/links/:n`、それ以外は `href` と同じ。画面は `url` を開く（ブラウザは http のページから `file:` を開けないため）。
- 手元のファイルのリンクには `file` も足されている。`{ view: "ok" \| "big" \| "dir" \| "missing" \| "other", size? }`（`big` は画面に出せる上限 5MB を超えたもの）。画面は `ok` なら「開く」、ほかは「大きすぎて画面では出せません」などの案内を出し、`reveal` が `true` なら「Finder で開く」の押しボタンを添える（`missing` と別の Mac の項目には出さない）。既定のアプリでファイルを開く API は作らない（`.app`・`.command` などを動かせてしまう）。
- **手元のファイルのリンク**: `.html`／`.htm` は HTML として表示する。CSP の `sandbox` に `allow-same-origin` を付けないので、その文書のオリジンは受け箱と別（`null`）になる。図のための JS は動くが、受け箱の API の応答は読めず、`POST` は `Origin` の検査で断られる（403）。相対パスの画像・CSS・スクリプトは読めない（その URL は API に無い）ので、1ファイルで完結する HTML を前提にする。
- 画面は、手元のファイルのリンク（`.html`・`.md` の表示＝`view.html`・そのほかのテキスト）を、もう片方のホスト名の URL で開く（画面が `127.0.0.1:<port>` なら `localhost:<port>`、`localhost:<port>` なら `127.0.0.1:<port>`）。同じサーバーだがオリジンが別なので、アプリ（PWA）の窓の中ではなくブラウザの別タブで開く。サーバーはどちらの `Host` も受ける。外部の `http(s)` のリンクは、もともと別オリジンなのでそのまま。
- 誤りは `{ "error": "文" }` と HTTP の状態で返す。400＝入力が違う・404＝無い・409＝もう済んでいる。
- `POST` は `Content-Type: application/json` が要る。`Host` が `127.0.0.1:<port>`・`localhost:<port>` でない要求と、よその `Origin` からの `POST` は断る（ほかのサイトのページから叩かれないように）。
- CoS → ユーザーの項目を作る・取り下げる API は無い（CoS がコマンドでする）。API で作れるのはユーザーからの指示だけ。
- TODO の API が書き換えるのは、その CoS の `todoFiles` に書かれたファイルだけ（`file` がそれ以外なら 400）。TODO ファイルの無い CoS・記録に無い CoS も 400、無い行は 404。
- TODO ファイルの変更は、サーバーが親ディレクトリを見張り（`fs.watch`）、取りこぼしに備えて 1 秒ごとに更新時刻も見る。どこから変えても（コマンド・画面・エディタ）`change` が届く。見るファイルの一覧（CoS の増減・`todoFiles` の変更）は 5 秒ごとに取り直す。
- CoS の状況（`GET /api/chiefs`）の変化は `GET /api/events` では知らされない（受け箱のファイルが変わらないため）。画面は 15 秒ごとに取り直している。

### 別の Mac の受け箱（`remotes.json`・`scripts/remote.mjs`）

`~/.cos/remotes.json`（`COS_REMOTES_FILE` で差し替え。`COS_INBOX_DIR` を差し替えているときは `<受け箱>/.remotes.json`）に並べた受け箱を、手元のサーバーが取り込む。項目のファイルの形は変えていない（API の応答に印を付けるだけ）ので `v` は 1 のまま。

```json
[{ "name": "home-mac", "url": "http://127.0.0.1:17788" }]
```

- `name` は `[A-Za-z0-9][A-Za-z0-9_-]{0,31}`・重ならないこと。`url` は `http(s)://<ホスト>:<ポート>` だけ（パス・クエリ・利用者名があれば設定ぜんぶを読まない）。読めない設定は取り込まず、サーバーの標準エラーに理由を出す。
- **印**: 向こうの項目の `id` と CoS の `dir` に `@<name>:` を付ける（`@home-mac:20261212-0812-hub-1a2`・`@home-mac:/path/to/cos-hub`）。手元の `id` は英数字で始まり、`dir` は絶対パスなので重ならない。項目の `replyTo`・`inReplyTo`・`supersedes`・`supersededBy`・`briefLine.item`・まとめの行の `carriedTo`、作業セッションの `replyTo`、TODO の行の `items`・`talks` にも付ける。CoS の `name` は `<名前>@<name>`（手元の CoS と同じ名前でも、絞り込みと色が分かれる）。項目には `remote: "<name>"`、TODO の CoS には `remote` が足される。
- `GET /api/items`: 手元と向こうの項目を混ぜ、未対応を種類・古い順、済んだものを新しい順に並べ直す。`counts`・`waiting`・`unreadMessages`・`skipped` は足し合わせ、`chiefs` は名前を合わせる。リンク・画像の `url` は `/api/items/<印つきの id>/…`（手元のサーバーが中継する）。
- `GET /api/chiefs`: 向こうの CoS に `remote: { name, down, seenAt, error }` が足される。つながらないときは、最後に見えた CoS を `down: true`・`workers: []`・`unread: 0` で出す（一度も見えていなければ `name: "@<name>"` の1件）。`seenAt` は最後に向こうから返事があった時刻、`error` は理由。
- `GET /api/todos`: 向こうの TODO を持つ CoS を後ろに足す（つながらなければ出さない）。
- **中継**（手元のサーバーが、決まった形の要求だけを、設定の URL に組み直して送る）: `GET /api/items/:id`・`…/links/:n`・`…/images/:n`・`…/answer-images/:n`、`POST /api/items/:id/answer`・`read`・`lines/:lineId`（`:id` が印つき）、`GET /api/chiefs/report`・`/api/lists/file`・`/api/lists/items`（`to` が印つき。`to` と `worker`／`list`（`lists/items` は `fresh` も）だけを渡す）、`POST /api/messages`・`/api/todos`・`/api/todos/done`（本文の `to` が印つき）。印は外して送り、返ってきた項目にはまた付ける。向こうの誤りは `<name>: <文>` にして同じ状態で返す。`/api/messages` の `replyTo`・`briefLine.item` は、宛先と同じ Mac の項目だけ（手元・別の Mac の項目なら 400）。設定に無い `name` は 404、つながらなければ 502。形の違う呼び出しは中継しない（404）。
- 承認待ち（`/api/approvals`・`choose`）は取り込まない・中継しない。
- **押し出し**: 手元のサーバーが向こうの `GET /api/events` につなぎっぱなしにし、`change` が来たら手元の画面に `change` を流す。つながった（初めて・戻った）・切れたときも `change` を流す（画面が「つながらない」を出し直す）。50 秒なにも届かなければつなぎ直す。切れたら 1 秒から 30 秒まで間をあけてつなぎ直す。向こうの `alert` は流さない。
- **待たせない**: 一覧は 2.5 秒で諦める。取りに行けなかった後の 10 秒と、押し出しが切れている間は、取りに行かずに「つながらない」で返す。中継（画像つきの答え・ファイル）は 20 秒で諦める。
- 認証は無い（手元の受け箱と同じ）。向こうへの道（Tailscale の Serve・SSH のトンネル）を自分だけのものにする。向こうのサーバーは `Host` を見るので、手元から使う名前を向こうの `.allowed-hosts` に足す。

### 承認待ち（`<受け箱>/.web/approvals/`・`scripts/approval.mjs`）

Claude Code が権限の確認の画面で止まっているセッション。項目（`<id>.json`）とは別に置き、受け箱の変更（項目の一覧）には入らない。1セッション1ファイル。

- `<セッション>.req.json`: フック `PermissionRequest` が控える `{ at, tool: { name, input, mcpServer } }`（長い欄は 2 万字で切る）。これだけでは画面に出さない。
- `<セッション>.json`: フック `Notification`（`permission_prompt`）が作る `{ v: 1, id, sessionId, at, cwd, repo, role, worker, label, pane, workspace, agentSession, herdr: { bin, socket }, message, permissionMode, tool, screen, tnGroup }`。`role` は `CoS`（`COS_CHIEF=1`）・`作業セッション <ID>`（`.claude/worktrees/cos-<ID>` の中）・`セッション`。`label` は herdr のペインの題、`screen` は `herdr pane read` で読んだ承認の画面（上の API）。`tnGroup` は通知（terminal-notifier）を出したときの group（承認待ちが消えたら `terminal-notifier -remove <group>` で通知も消す。terminal-notifier が無く osascript で出したときは null）。通知は受け箱の画面が開いていてもいつも terminal-notifier で出し、画面の Web Notifications では出さない。
- 消えるとき: 同じセッションのフック `PostToolUse`・`PostToolUseFailure`・`UserPromptSubmit`・`Stop`・`SessionEnd`（フックが始まった時刻より前に書かれたものだけ）、画面から送った、サーバーの見回り（5 秒ごと。ペインがもう `blocked` でない・別のセッションになった）。ペインの無いもの（herdr の外）は 1 日で捨てる。

## 画面を作り直すとき

画面は `inbox-ui/`（`index.html`・`style.css`・`app.js`・`md.js`・`thread.js`＝スレッドの組み立て、`fade.js`＝既読の読むだけを薄くしてから消す、`morning.js`＝一番上の「おはよう」・今朝のまとめのカード、`wq.js`＝作業セッションの質問のカード、`wkind.js`＝作業セッションの種別、`game.js`＝CoS の構成図と指示の木、`wpop.js`＝構成図の指示・作業セッションを押したときのポップアップ（指示は全文・時系列・返事、作業セッションはその `worker` の項目を列と同じカードで出す）、`paste.js`＝画像の貼り付け、`approvals.js`＝承認待ちのカード、報告書の表示の `view.html`・`view.js`、PWA の `manifest.webmanifest`・`icon.svg`・`icon-192.png`・`icon-512.png`。ビルド不要）。上の API だけを使っている。

- GitHub へのリンクは画面（`md.js` の `inline`）が作る。題・本文・報告書の表示（`view.html?src=…&repo=owner/name`）で同じ決まり:
  - 項目に `repo` があるときだけ: `PR #123`・`PR#123` → `/pull/123`、`#123`・`Issue #123` → `/issues/123`（PR なら GitHub が転送する）、コミットの SHA（7〜40 桁の16進で、数字と a-f の両方を含むもの）→ `/commit/<sha>`。
  - `owner/name#123` は、項目の `repo` と関係なくいつもリンクにする。
  - コード（`` `…` ``・```` ``` ````）の中と、すでにリンクになっている文字はリンクにしない。`repo` が無い項目では `owner/name#123` のほかは何もリンクにしない。
- 長い本文（700 字か 14 行を超える）は、カードでは最初の約2行だけを出し、2行目の途中から下へ透明にする（CSS の `mask-image`。背景色を重ねないので、ライト・ダークのどちらでもカードの色のまま薄くなる）。「本文を開く」か薄くなった本文を押すと全部が開き、「閉じる」で戻る。開閉は項目ごとに画面が覚え、描き直しても保つ（再読み込みで戻る）。1行の項目（読むだけ・済んだもの・スレッドの中の小さい行）は、行を開いた時点で本文を全部出す。
- 既読になった読むだけ（列の1行と、指示のポップアップ・あなたの番の指示の下の小さい行）は、すぐには消さず薄くしてから消す（`fade.js`。画面の表示だけで、`status` は変えない）。開いて読んでいるあいだは約3分かけて不透明度 0.6 まで、焦点が外れたら（閉じた・別の行や画面の外を押した・窓の焦点が外れた）約25秒で 0 になって高さを畳んで消え、状態の欄に「既読・まもなく消えます」と出る。途中で開き直すか焦点を戻すと元の濃さに戻る。CLI・ほかの端末・スレッドの続きで既読になったもの（この画面で未読として見ていたもの）は、最初から焦点が外れた扱い。`prefers-reduced-motion` では動かさず、薄い濃さのまま置いてから消す。消えたものは「済んだもの」（スレッドの項目は指示のポップアップの時系列）に出る。数字は `fade.js` の `FADE`。
- PWA として入れられるように、`index.html` が `manifest.webmanifest`（`display: standalone`・`id` と `start_url` は `/`）を指している。service worker は置かない（サーバーが常に動いているので、オフライン用のキャッシュは要らない。前の版が承認待ちの通知のために入れた `sw.js` は、画面が開いたときに `approvals.js` が外す）。アイコンを変えるなら `icon.svg` を直して PNG を作り直す（`qlmanage -t -s 512 -o <出力先> icon.svg` → `sips -z 192 192`）。
- TODO の欄（`#sec-tfile`）は `GET /api/todos` から描く。CoS の絞り込み（⌘1〜9）に合わせ、種類の絞り込みでは5番目（Mac は ⌃5・Mac 以外は Alt+5・`tfile`）。見出しの「TODO n」は全 CoS の未完了の行の数、「期日 n」は `overdue`＋`today` の数（返事待ちには数えない＝タイトルの `(n)` やバッジには入れない）。入力欄は、CoS を選んでいて、その CoS に TODO ファイルがあるときだけ出す（選んでいなくても、TODO ファイルを持つ CoS が1つだけならその CoS 宛てに出す）。1行の入力で、Enter で足す。期日の読み取りはサーバーがする（画面は `text` をそのまま送る）。`/api/todos` の無い前の版のサーバーでは、欄を出さない。
- 返事待ち（`counts.ask + counts.review + counts.todo` に、答えを送っていない作業セッションの質問のカードと、承認待ち（`GET /api/approvals` の件数）を足したもの）を、タイトルの `(n)`・favicon の赤丸・アプリのアイコンのバッジ（`navigator.setAppBadge`）に出している。`counts.todo` を返さない前の版のサーバーでは、画面が未対応の `todo` を自分で数える。

- 見た目や操作を変えるなら `inbox-ui/` のファイルを直す。サーバーは静的ファイルを毎回読むので、再読み込みで反映される。
- まるごと作り直すなら、別のディレクトリに `index.html` を置いて `cos inbox serve --ui-dir <ディレクトリ>` で指す。良ければ `inbox-ui/` と差し替える。
