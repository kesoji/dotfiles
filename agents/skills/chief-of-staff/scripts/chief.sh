#!/usr/bin/env bash
# chief of staff（CoS）のセッションを、いまの herdr のペインで起動する（入口は `cos chief`）。
#
#   cos chief [claude への追加の引数...]
#   cos resume [claude への追加の引数...]   … この場所の CoS の、最後に動いていた会話を開き直す（cos chief --last と同じ。ID は要らない）
#
# - リポジトリの本体の作業ツリーで動かす（worktree の中なら注意を出す）。
# - cwd から上へ .claude/cos.json を探し、見つかったディレクトリで起動する（サブディレクトリで見つかれば
#   そのサブディレクトリ専用の CoS。無ければ git の最上位）。そこを COS_ROOT に入れる＝CoS が cd しても、
#   cos のコマンドとフックは同じ CoS の台帳を見る。
# - 長く聞き続ける前提なので、コンテキストが 60% で自動要約（auto compact）する
#   （CLAUDE_AUTOCOMPACT_PCT_OVERRIDE。COS_AUTOCOMPACT_PCT で変えられる）。
# - 起動時に振り返りの期限を、要約や /clear のあとに CoS であることと立て直す手順を文脈に戻すフックを足す
#   （chief-settings.json）。同じフックがこのセッションを CoS として記録する（振り返りで会話ログを読むため）。
# - 見張りの mod（mod/cos-watch）を --plugin-dir で読み込む（COS_WATCH_MOD=0 で読み込まない）。
# - 起動したら chief-of-staff スキルを読み込む。
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[ "${HERDR_ENV:-}" = 1 ] || { echo "cos chief: herdr のペインの中で実行してください" >&2; exit 1; }
top="$(git rev-parse --show-toplevel 2>/dev/null)" || { echo "cos chief: git リポジトリの中で実行してください" >&2; exit 1; }
main="$(git worktree list --porcelain | awk '/^worktree /{print $2; exit}')"
if [ "$top" != "$main" ]; then
  echo "cos chief: 注意: ここは本体の作業ツリーではありません（${top}）。CoS はふつう本体（${main}）で動かします。" >&2
fi
# 外から受け継いだ COS_ROOT（CoS の中で打った場合など）ではなく、いまの場所から決める。
root="$(COS_ROOT= node "$here/scripts/cos.mjs" root)"
sub="$(COS_ROOT= node "$here/scripts/cos.mjs" root --sub)"
cd "$root"

# --last: chief.json の記録から、最後に動いていて会話ログの残っているセッションを選び、--resume <ID> に置き換える。
# もう開いている会話は二重に開かない。
if [ "${1:-}" = --last ]; then
  shift
  state="${COS_DIR:-$(cd "$main" && cd "$(git rev-parse --git-common-dir)" && pwd)/cos}"
  sid="$(node -e '
    const { readFileSync, readdirSync, existsSync } = require("node:fs");
    const { join } = require("node:path");
    const [state, sub, home] = process.argv.slice(1);
    const die = (m) => { console.error("cos resume: " + m); process.exit(1); };
    const file = join(!process.env.COS_DIR && sub ? join(state, "sub", encodeURIComponent(sub)) : state, "chief.json");
    if (!existsSync(file)) die("ここには CoS の記録がありません（" + file + "）。新しく始めるなら cos chief");
    const at = (x) => Date.parse(x.lastSeen || x.firstSeen || 0) || 0;
    const [last] = Object.entries(JSON.parse(readFileSync(file, "utf8")).sessions || {})
      .filter(([, x]) => x.transcript && existsSync(x.transcript))
      .sort((a, b) => at(b[1]) - at(a[1]));
    if (!last) die("会話ログの残っている CoS のセッションがありません。新しく始めるなら cos chief");
    const dir = join(home, ".claude", "sessions");
    for (const f of existsSync(dir) ? readdirSync(dir).filter((x) => x.endsWith(".json")) : []) {
      let s;
      try { s = JSON.parse(readFileSync(join(dir, f), "utf8")); process.kill(s.pid, 0); } catch { continue; }
      if (s.sessionId === last[0]) die("この会話はもう開いています（pid " + s.pid + "）。そちらを終わらせてから打ってください");
    }
    console.error("cos resume: " + last[0] + "（最後に動いた時刻 " + new Date(at(last[1])).toLocaleString("ja-JP") + "）を開き直します");
    console.log(last[0]);
  ' "$state" "$sub" "$HOME")" || exit 1
  set -- --resume "$sid" "$@"
fi

export COS_CHIEF=1
export COS_ROOT="$root"
export CLAUDE_AUTOCOMPACT_PCT_OVERRIDE="${COS_AUTOCOMPACT_PCT:-60}"
# 見張りの mod（cos-watch）を読み込む。COS_WATCH_MOD=0 なら読み込まない（Bash の cos watch で見張る）。
mod=()
if [ "${COS_WATCH_MOD:-1}" != 0 ] && [ -f "$here/mod/cos-watch/.claude-plugin/plugin.json" ]; then
  mod=(--plugin-dir "$here/mod/cos-watch")
fi
exec claude --name "CoS $(basename "$main")${sub:+/$sub}" --settings "$here/chief-settings.json" ${mod[@]+"${mod[@]}"} "$@" "/chief-of-staff"
