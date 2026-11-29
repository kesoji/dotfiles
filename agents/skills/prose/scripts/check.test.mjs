// node --test agents/skills/prose/scripts/ で流す。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseRules, maskLines, check, privatePath } from "./check.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, "check.mjs");

const RULES_MD = `# 架空の一覧

## 使わない言葉

<!-- - \`コメントの中\` — 読まない -->
- \`歯車\` — 例の語
- \`a.b\` — 記号はそのままの文字として扱う

## 言い換えの方針

- \`ここは読まない\` — 検査の節ではない

## 使わない書き方

- \`/いかが(?:でしたか|だったでしょうか)/\` — 締めの決まり文句
- \`/^まとめ$/m\` — 見出しだけの行
`;

const rules = parseRules(RULES_MD, "fixture");

function run(args, input, env = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    input,
    encoding: "utf8",
    env: { ...process.env, PROSE_PRIVATE: "/nonexistent/private.md", ...env },
  });
}

function tmp(name, content) {
  const dir = mkdtempSync(join(tmpdir(), "prose-check-"));
  const p = join(dir, name);
  writeFileSync(p, content);
  return p;
}

test("検査の節だけを読み、コメントは読まない", () => {
  assert.deepEqual(rules.map((r) => r.label), ["歯車", "a.b", "/いかが(?:でしたか|だったでしょうか)/", "/^まとめ$/m"]);
});

test("言葉は文字どおりに当てる（. は任意の1文字にならない）", () => {
  assert.equal(check("axb と書いた", rules).length, 0);
  assert.equal(check("a.b と書いた", rules).length, 1);
});

test("当たった行と列を返す。1行に2回あれば2件", () => {
  const hits = check("一行目\nこの歯車とあの歯車\n", rules);
  assert.deepEqual(hits.map((h) => [h.line, h.column, h.match]), [[2, 3, "歯車"], [2, 8, "歯車"]]);
});

test("正規表現の規則が当たる", () => {
  const hits = check("今日の話はいかがでしたか。\nまとめ\n", rules);
  assert.deepEqual(hits.map((h) => h.line), [1, 2]);
});

test("コードブロック・インラインコード・引用は既定で除外する", () => {
  const text = ["```js", "const 歯車 = 1;", "```", "~~~", "歯車", "~~~", "`歯車` は名前", "> 歯車と言われた", "本文"].join("\n");
  assert.equal(check(text, rules).length, 0);
});

test("フラグでコードと引用も検査できる", () => {
  const text = ["```", "歯車", "```", "`歯車`", "> 歯車"].join("\n");
  assert.equal(check(text, rules, { includeCode: true }).length, 2);
  assert.equal(check(text, rules, { includeQuotes: true }).length, 1);
  assert.equal(check(text, rules, { includeCode: true, includeQuotes: true }).length, 3);
});

test("長いフェンスは同じ長さ以上のフェンスでしか閉じない", () => {
  const masked = maskLines(["````", "```", "歯車", "````", "歯車"].join("\n"));
  assert.deepEqual(masked, ["", "", "", "", "歯車"]);
});

test("インラインコードを消しても列の位置は変わらない", () => {
  const hits = check("`x` 歯車", rules);
  assert.equal(hits[0].column, 5);
});

test("/…/ で囲まない正規表現は誤りにする", () => {
  assert.throws(() => parseRules("## 使わない書き方\n- `いかが` — x\n", "bad"), /\/…\//);
});

test("PROSE_PRIVATE があればそのパスを使う", () => {
  assert.equal(privatePath({ PROSE_PRIVATE: "/x/p.md" }), "/x/p.md");
  assert.equal(privatePath({ XDG_CONFIG_HOME: "/cfg" }), "/cfg/prose/private.md");
});

test("CLI: 標準入力で当たれば行番号付きで出して終了コード 1", () => {
  const rulesFile = tmp("rules.md", RULES_MD);
  const r = run(["--rules", rulesFile], "はじめに\n歯車を回す\n");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^<stdin>:2:1: 「歯車」: 例の語\n    歯車を回す\n$/);
});

test("CLI: 当たらなければ終了コード 0 で何も出さない", () => {
  const rulesFile = tmp("rules.md", RULES_MD);
  const r = run(["--rules", rulesFile], "> 歯車\n本文だけ\n");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
});

test("CLI: ファイルを渡せる。--include-quotes で引用も見る", () => {
  const rulesFile = tmp("rules.md", RULES_MD);
  const doc = tmp("doc.md", "> 歯車\n");
  assert.equal(run(["--rules", rulesFile, doc]).status, 0);
  const r = run(["--rules", rulesFile, "--include-quotes", doc]);
  assert.equal(r.status, 1);
  assert.ok(r.stdout.startsWith(`${doc}:1:3:`));
});

test("CLI: リポジトリ外の追加ファイルも読み、--no-private で読まない", () => {
  const rulesFile = tmp("rules.md", RULES_MD);
  const priv = tmp("private.md", "## 使わない言葉\n- `架空社` — 固有名詞の例\n");
  assert.equal(run(["--rules", rulesFile], "架空社の話\n", { PROSE_PRIVATE: priv }).status, 1);
  assert.equal(run(["--rules", rulesFile, "--no-private"], "架空社の話\n", { PROSE_PRIVATE: priv }).status, 0);
});

test("CLI: 知らないオプションと読めないファイルは終了コード 2", () => {
  assert.equal(run(["--nope"], "").status, 2);
  assert.equal(run(["/nonexistent/doc.md"]).status, 2);
});

test("同梱の好みの一覧が読めて、一覧そのものは検査に通る", () => {
  const prefs = join(here, "..", "preferences.md");
  const own = parseRules(readFileSync(prefs, "utf8"), prefs);
  assert.ok(own.length > 0);
  assert.equal(run(["--no-private", prefs]).status, 0);
});
