#!/usr/bin/env node
/**
 * 選択肢の長さ偏り監査スクリプト（指示6）
 *
 * 本番サイト (/api/config -> dm_catalog -> dm_reveal_question) から公開問題を取得し、
 * 「正解肢の文字数 > 誤答肢の平均文字数 × threshold」となる問題と、
 * 分野別の「正解が単独最長になっている問題」の割合をレポートします。
 *
 * 使い方:
 *   node scripts/check-choice-length.mjs
 *   node scripts/check-choice-length.mjs --threshold 1.5 --origin ai_original
 *   node scripts/check-choice-length.mjs --all-origins --strict
 */

const DEFAULT_BASE_URL = "https://data-management-study.yuichi-asa.workers.dev";
const DEFAULT_THRESHOLD = 1.5;
const CONCURRENCY = 8;

function parseArgs(argv) {
  let baseUrl = DEFAULT_BASE_URL;
  let threshold = DEFAULT_THRESHOLD;
  let origins = ["ai_original"];
  let strict = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--strict") {
      strict = true;
    } else if (arg === "--all-origins") {
      origins = ["ai_original", "ipa_past", "ipa_sample"];
    } else if (arg.startsWith("--base-url=")) {
      baseUrl = arg.slice("--base-url=".length).replace(/\/$/, "");
    } else if (arg === "--base-url" && argv[i + 1]) {
      baseUrl = argv[++i].replace(/\/$/, "");
    } else if (arg.startsWith("--threshold=")) {
      threshold = Number(arg.slice("--threshold=".length));
    } else if (arg === "--threshold" && argv[i + 1]) {
      threshold = Number(argv[++i]);
    } else if (arg.startsWith("--origin=")) {
      origins = arg
        .slice("--origin=".length)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === "--origin" && argv[i + 1]) {
      origins = argv[++i]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/check-choice-length.mjs [--base-url URL] [--threshold 1.5] [--origin ai_original] [--all-origins] [--strict]",
      );
      process.exit(0);
    }
  }

  if (!Number.isFinite(threshold) || threshold <= 0) {
    throw new Error(`Invalid --threshold value: ${threshold}`);
  }
  return { baseUrl, threshold, origins, strict };
}

function charLength(text) {
  return [...String(text ?? "").trim()].length;
}

async function fetchJson(url, options) {
  const res = await fetch(url, options);
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} (${url}): ${text.slice(0, 200)}`);
  }
  return JSON.parse(text);
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );
  return results;
}

function resolveMajorCategoryName(categoryId, categoryMap) {
  let curr = categoryMap.get(categoryId);
  while (curr && curr.parent_id && categoryMap.has(curr.parent_id)) {
    curr = categoryMap.get(curr.parent_id);
  }
  return curr ? curr.name : categoryId;
}

async function main() {
  const { baseUrl, threshold, origins, strict } = parseArgs(
    process.argv.slice(2),
  );
  const config = await fetchJson(`${baseUrl}/api/config`);
  if (!config?.configured || !config?.url || !config?.key) {
    throw new Error(`Supabase config not available at ${baseUrl}/api/config`);
  }

  const rpcHeaders = {
    apikey: config.key,
    Authorization: `Bearer ${config.key}`,
    "Content-Type": "application/json",
  };

  const catalog = await fetchJson(`${config.url}/rest/v1/rpc/dm_catalog`, {
    method: "POST",
    headers: rpcHeaders,
    body: "{}",
  });

  const categoryMap = new Map(
    (catalog.categories ?? []).map((c) => [c.id, c]),
  );
  const targets = (catalog.questions ?? []).filter((q) =>
    origins.includes(q.origin),
  );

  const detailed = await mapWithConcurrency(targets, CONCURRENCY, (q) =>
    fetchJson(`${config.url}/rest/v1/rpc/dm_reveal_question`, {
      method: "POST",
      headers: rpcHeaders,
      body: JSON.stringify({ question_id: q.id }),
    }),
  );

  const analyzed = [];
  for (const q of detailed) {
    const choices = Array.isArray(q.choices) ? q.choices : [];
    const correctChoice = choices.find((c) => Number(c.id) === Number(q.correct));
    const wrongChoices = choices.filter((c) => Number(c.id) !== Number(q.correct));
    if (!correctChoice || wrongChoices.length === 0) continue;

    const correctLen = charLength(correctChoice.body);
    const wrongLens = wrongChoices.map((c) => charLength(c.body));
    const wrongAvg =
      wrongLens.reduce((sum, n) => sum + n, 0) / wrongLens.length;
    const maxWrongLen = Math.max(...wrongLens);
    const ratio = wrongAvg > 0 ? correctLen / wrongAvg : 0;

    analyzed.push({
      id: q.id,
      origin: q.origin,
      title: q.title,
      majorCategory: resolveMajorCategoryName(q.category_id, categoryMap),
      correctLen,
      wrongLens,
      wrongAvg,
      ratio,
      isStrictLongest: correctLen > maxWrongLen,
      correctBody: String(correctChoice.body ?? "").trim(),
    });
  }

  const flagged = analyzed
    .filter((item) => item.ratio > threshold)
    .sort((a, b) => b.ratio - a.ratio || a.id.localeCompare(b.id));

  const byCategory = new Map();
  for (const item of analyzed) {
    const stat = byCategory.get(item.majorCategory) ?? {
      total: 0,
      strictLongest: 0,
      flagged: 0,
    };
    stat.total += 1;
    if (item.isStrictLongest) stat.strictLongest += 1;
    if (item.ratio > threshold) stat.flagged += 1;
    byCategory.set(item.majorCategory, stat);
  }

  const totalStrictLongest = analyzed.filter((i) => i.isStrictLongest).length;
  const strictRate = analyzed.length
    ? ((totalStrictLongest / analyzed.length) * 100).toFixed(1)
    : "0.0";

  console.log(`# 選択肢長監査レポート`);
  console.log(`- 対象サイト: ${baseUrl}`);
  console.log(`- 対象 origin: ${origins.join(", ")}`);
  console.log(`- 閾値: 正解文字数 / 誤答平均 > ${threshold}x`);
  console.log(
    `- 検査数: ${analyzed.length}問 / 正解が単独最長: ${totalStrictLongest}問 (${strictRate}%) / 閾値超過: ${flagged.length}問\n`,
  );

  console.log(`## 分野別サマリー（大分類）`);
  console.log(`| 分野 | 問題数 | 正解が単独最長 | 割合 | ${threshold}x超 |`);
  console.log(`| --- | ---: | ---: | ---: | ---: |`);
  for (const [cat, stat] of [...byCategory.entries()].sort((a, b) =>
    a[0].localeCompare(b[0], "ja"),
  )) {
    const pct = ((stat.strictLongest / stat.total) * 100).toFixed(1);
    console.log(
      `| ${cat} | ${stat.total} | ${stat.strictLongest} | ${pct}% | ${stat.flagged} |`,
    );
  }
  console.log("");

  if (flagged.length === 0) {
    console.log(`## 閾値超過問題（> ${threshold}x）\n該当なし。`);
  } else {
    console.log(`## 閾値超過問題（> ${threshold}x）`);
    console.log(
      `| ID | 分野 | タイトル | 正解 | 誤答平均 | 倍率 | 正解肢 | 誤答文字数 |`,
    );
    console.log(`| --- | --- | --- | ---: | ---: | ---: | --- | --- |`);
    for (const item of flagged) {
      const safeTitle = String(item.title ?? "").replace(/\|/g, "｜");
      const safeBody = item.correctBody.replace(/\|/g, "｜");
      console.log(
        `| ${item.id} | ${item.majorCategory} | ${safeTitle} | ${item.correctLen} | ${item.wrongAvg.toFixed(1)} | ${item.ratio.toFixed(2)}x | ${safeBody} | ${item.wrongLens.join("/")} |`,
      );
    }
  }

  if (strict && flagged.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
