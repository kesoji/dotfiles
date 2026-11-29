#!/usr/bin/env node
// 好みの一覧（preferences.md と、あればリポジトリ外の private.md）にある
// 使わない言葉・正規表現に当たった行を、行番号付きで出す。
// 当たれば終了コード 1、当たらなければ 0、使い方の誤りは 2。
//
// 使い方:
//   check.mjs [オプション] [ファイル ...]   ファイルを省くか - を渡すと標準入力を読む
//
// オプション:
//   --include-code     コードブロック（``` と ~~~）とインラインコードも検査する
//   --include-quotes   引用（> で始まる行）も検査する
//   --rules FILE       好みの一覧の代わりにこのファイルを読む（何度でも書ける）
//   --no-private       リポジトリ外の追加ファイルを読まない
//   -h, --help         この説明を出す
//
// リポジトリ外の追加ファイル: 環境変数 PROSE_PRIVATE があればそのパス、
// なければ ${XDG_CONFIG_HOME:-~/.config}/prose/private.md。無ければ読まない。

import { readFileSync, existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PREFERENCES = join(here, "..", "preferences.md");

export function privatePath(env = process.env) {
  if (env.PROSE_PRIVATE) return env.PROSE_PRIVATE;
  const base = env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "prose", "private.md");
}

// 好みの一覧の Markdown から検査の規則を取り出す。
// 「## 使わない言葉」の節の「- `語` — 理由」は文字どおりに、
// 「## 使わない書き方」の節の「- `/正規表現/フラグ` — 理由」は正規表現として扱う。
export function parseRules(markdown, source = "") {
  const text = markdown.replace(/<!--[\s\S]*?-->/g, "");
  const rules = [];
  let kind = null;
  let inFence = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      const title = heading[1].trim();
      if (title.startsWith("使わない言葉")) kind = "word";
      else if (title.startsWith("使わない書き方")) kind = "regex";
      else kind = null;
      continue;
    }
    if (!kind) continue;
    const entry = line.match(/^\s*[-*]\s+`([^`]+)`\s*(?:—|–|-|:|：)?\s*(.*)$/);
    if (!entry) continue;
    const [, body, reason] = entry;
    if (kind === "word") {
      rules.push({ kind, label: body, reason, source, re: new RegExp(escapeRegExp(body), "g") });
    } else {
      const m = body.match(/^\/(.+)\/([a-z]*)$/);
      if (!m) throw new Error(`${source}: 正規表現は /…/ で囲んでください: ${body}`);
      const flags = m[2].includes("g") ? m[2] : m[2] + "g";
      rules.push({ kind, label: body, reason, source, re: new RegExp(m[1], flags) });
    }
  }
  return rules;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// 検査しない部分を空白に置き換えた行の配列を返す（列の位置は保つ）。
export function maskLines(text, { includeCode = false, includeQuotes = false } = {}) {
  const lines = text.split("\n");
  let fence = null;
  return lines.map((line) => {
    const open = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      if (open && open[1][0] === fence[0] && open[1].length >= fence.length) fence = null;
      return includeCode ? line : "";
    }
    if (open) {
      fence = open[1];
      return includeCode ? line : "";
    }
    if (!includeQuotes && /^\s*>/.test(line)) return "";
    if (!includeCode) line = line.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (m) => " ".repeat(m.length));
    return line;
  });
}

export function check(text, rules, options = {}) {
  const original = text.split("\n");
  const masked = maskLines(text, options);
  const hits = [];
  masked.forEach((line, i) => {
    for (const rule of rules) {
      rule.re.lastIndex = 0;
      let m;
      while ((m = rule.re.exec(line)) !== null) {
        hits.push({ line: i + 1, column: m.index + 1, match: m[0], rule, text: original[i] });
        if (m[0] === "") rule.re.lastIndex++;
      }
    }
  });
  return hits.sort((a, b) => a.line - b.line || a.column - b.column);
}

function parseArgs(argv) {
  const opts = { includeCode: false, includeQuotes: false, rules: [], private: true, files: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--include-code") opts.includeCode = true;
    else if (a === "--include-quotes") opts.includeQuotes = true;
    else if (a === "--no-private") opts.private = false;
    else if (a === "--rules") {
      if (i + 1 >= argv.length) throw new Error("--rules にはファイルを渡してください");
      opts.rules.push(argv[++i]);
    } else if (a === "-h" || a === "--help") opts.help = true;
    else if (a.startsWith("-") && a !== "-") throw new Error(`知らないオプションです: ${a}`);
    else opts.files.push(a);
  }
  return opts;
}

function loadRules(opts) {
  const files = opts.rules.length ? [...opts.rules] : [DEFAULT_PREFERENCES];
  if (opts.private) {
    const p = privatePath();
    if (existsSync(p)) files.push(p);
  }
  return files.flatMap((f) => parseRules(readFileSync(f, "utf8"), f));
}

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    return 2;
  }
  if (opts.help) {
    const head = readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 19);
    process.stdout.write(head.map((l) => l.replace(/^\/\/ ?/, "")).join("\n") + "\n");
    return 0;
  }
  let rules;
  try {
    rules = loadRules(opts);
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    return 2;
  }
  const inputs = opts.files.length ? opts.files : ["-"];
  let found = 0;
  for (const f of inputs) {
    let text;
    try {
      text = f === "-" ? readFileSync(0, "utf8") : readFileSync(f, "utf8");
    } catch (e) {
      process.stderr.write(`${f}: 読めません: ${e.message}\n`);
      return 2;
    }
    const name = f === "-" ? "<stdin>" : f;
    for (const h of check(text, rules, opts)) {
      found++;
      const pattern = h.rule.kind === "regex" ? ` ${h.rule.label}` : "";
      const why = h.rule.reason ? `: ${h.rule.reason}` : "";
      process.stdout.write(`${name}:${h.line}:${h.column}: 「${h.match}」${pattern}${why}\n    ${h.text.trim()}\n`);
    }
  }
  if (found) process.stderr.write(`${found} 件当たりました。\n`);
  return found ? 1 : 0;
}

if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])) {
  process.exitCode = main(process.argv.slice(2));
}
