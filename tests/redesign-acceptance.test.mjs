import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  formatPracticeSetupHint,
  formatWrongSummaryMessage,
  getChangelogEntries,
  renderChangelogPage,
  renderExamInfoPage,
  renderPolicyPage,
  renderReportPage,
} from "../src/client/info-pages.ts";
import { siteConfig } from "../src/data/site-config.ts";

function collectFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full));
    } else if (/\.(ts|css|html|json)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

test("src/ 内に gradient が残っていない", () => {
  const files = collectFiles(path.resolve("src"));
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    assert.ok(
      !/gradient\s*\(/i.test(text),
      `${file} に gradient が含まれています`,
    );
  }
});

test("src/client/ 内に英字小見出し・無難キャッチコピー・装飾絵文字・公開TODOが残っていない", () => {
  const files = collectFiles(path.resolve("src/client")).filter(
    (f) => !f.endsWith("choice-explanations.ts"),
  );
  const forbiddenPatterns = [
    /\bFEATURES\b/,
    /\bHOW IT WORKS\b/,
    /効率的に学習を進めましょう/,
    /[✨🔥🎯📚📊📝✅⚡💡🔒📄]/u,
  ];
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    for (const pattern of forbiddenPatterns) {
      assert.ok(
        !pattern.test(text),
        `${file} に禁止パターン ${pattern} が含まれています`,
      );
    }
  }
  const publicPages = [
    renderPolicyPage(),
    renderReportPage(),
    renderChangelogPage(),
    renderExamInfoPage([{ id: "c1", name: "データマネジメント", count: 10 }], 10),
  ];
  for (const html of publicPages) {
    assert.ok(!/TODO/i.test(html), "公開ページHTMLに TODO が含まれないこと");
  }
});

test("changelog.json は日付付き配列で、更新履歴ページに全件表示される", () => {
  const entries = getChangelogEntries();
  assert.ok(entries.length >= 3, "更新履歴が3件以上あること");
  for (const entry of entries) {
    assert.match(entry.date, /^\d{4}\.\d{2}\.\d{2}$/);
    assert.ok(entry.text.trim().length > 0);
  }
  const html = renderChangelogPage();
  for (const entry of entries) {
    assert.ok(html.includes(entry.date));
    assert.ok(html.includes(entry.text));
  }
});

test("site-config.ts の報告送信先は架空値ではなく未設定(null)で管理される", () => {
  assert.equal(siteConfig.reportContactEmail, null);
  assert.equal(siteConfig.reportFormUrl, null);
  assert.match(siteConfig.ipaExamOverviewUrl, /^https:\/\/www\.ipa\.go\.jp\//);
  assert.match(siteConfig.ipaSampleQuestionsUrl, /^https:\/\/www\.ipa\.go\.jp\//);
});

test("新規コンテンツページは準備中表記・既存方針保持・実データ問題数・IPA公式リンクを満たす", () => {
  const policyHtml = renderPolicyPage();
  assert.match(policyHtml, /出題範囲/);
  assert.match(policyHtml, /シラバス/);
  assert.match(policyHtml, /解説の付け方/);
  assert.match(policyHtml, /各選択肢/);
  assert.match(policyHtml, /誤りが見つかった場合の直し方/);
  assert.match(policyHtml, /準備中/);
  assert.ok(!/TODO/.test(policyHtml));

  const reportHtml = renderReportPage();
  assert.match(reportHtml, /誤りの報告/);
  assert.match(reportHtml, /準備中/);
  assert.ok(!/TODO/.test(reportHtml));
  assert.ok(!/site-config\.ts/.test(reportHtml));

  const examHtml = renderExamInfoPage(
    [
      { id: "c1", name: "データマネジメント", count: 42 },
      { id: "c2", name: "データベース", count: 31 },
    ],
    73,
  );
  assert.match(examHtml, /最新情報は公式サイトで確認してください/);
  assert.ok(examHtml.includes(siteConfig.ipaExamOverviewUrl));
  assert.match(examHtml, /全2分野・公開73問/);
  assert.match(examHtml, /42問/);
  assert.match(examHtml, /31問/);
});

test("formatPracticeSetupHint は初期設定とカスタム設定を正確に表現する", () => {
  assert.equal(
    formatPracticeSetupHint({
      selectedCategoryNames: ["A", "B", "C", "D", "E", "F", "G", "H"],
      totalCategoryCount: 8,
      selectedOriginCount: 3,
      totalOriginCount: 3,
      randomOrder: true,
      count: 10,
      wrongOnly: false,
      shuffle: false,
    }),
    "初期設定（全8分野・ランダム・10問）のまま開始できます",
  );
  assert.equal(
    formatPracticeSetupHint({
      selectedCategoryNames: ["データベース"],
      totalCategoryCount: 8,
      selectedOriginCount: 3,
      totalOriginCount: 3,
      randomOrder: true,
      count: 10,
      wrongOnly: false,
      shuffle: false,
    }),
    "現在の設定：データベースのみ・ランダム・10問",
  );
  assert.equal(
    formatPracticeSetupHint({
      selectedCategoryNames: ["データベース", "AI利活用"],
      totalCategoryCount: 8,
      selectedOriginCount: 3,
      totalOriginCount: 3,
      randomOrder: false,
      count: 0,
      wrongOnly: true,
      shuffle: false,
    }),
    "現在の設定：2分野・順番どおり・全問・不正解のみ",
  );
  assert.equal(
    formatPracticeSetupHint({
      selectedCategoryNames: [],
      totalCategoryCount: 8,
      selectedOriginCount: 3,
      totalOriginCount: 3,
      randomOrder: true,
      count: 10,
      wrongOnly: false,
      shuffle: false,
    }),
    "現在の設定：分野未選択・ランダム・10問",
  );
});

test("トップ画面・科目Aページ分離、パンくず、遷移時スクロール、科目B統一を満たす", () => {
  const mainTs = fs.readFileSync(path.resolve("src/client/main.ts"), "utf8");
  assert.match(mainTs, /function home\(\)/);
  assert.match(mainTs, /function kamokuAHome\(\)/);
  assert.match(mainTs, /path === "kamoku-a"/);
  assert.match(mainTs, /breadcrumb:\s*\[\{\s*label:\s*"トップ"\s*\}\]/);
  assert.match(mainTs, /<a href="#kamoku-a">科目A<\/a>/);
  assert.match(mainTs, /function scrollToPageTop\(\)/);
  assert.match(mainTs, /function resetPracticeConditionsToDefault\(\)/);
  assert.match(mainTs, /data-matching-count/);
  assert.match(mainTs, /data-setup-summary/);
  assert.match(mainTs, /section === "schedule"/);

  const kamokuBTs = fs.readFileSync(path.resolve("src/client/kamoku-b.ts"), "utf8");
  assert.match(kamokuBTs, /<h1 class="page-title">科目B演習問題<\/h1>/);
  assert.match(kamokuBTs, /このタブの一覧 \$\{activeCases\.length\}件/);
  assert.match(kamokuBTs, /IPA公式サンプル（無料・\$\{sampleCases\.length\}件）/);
  assert.match(kamokuBTs, /\{ wide: false \}/);
  assert.match(kamokuBTs, /\{ wide: true \}/);
});

test("formatWrongSummaryMessage は結果画面の誤答要約文を正しく整形する", () => {
  assert.equal(
    formatWrongSummaryMessage([], 10),
    "間違いはありませんでした。",
  );
  assert.equal(formatWrongSummaryMessage([], 0), "解答した問題がありません。");
  assert.equal(
    formatWrongSummaryMessage(
      [{ categoryName: "データベース" }, { categoryName: "データベース" }],
      10,
    ),
    "間違いは2問。データベース分野です。",
  );
  assert.equal(
    formatWrongSummaryMessage(
      [{ categoryName: "データベース" }, { categoryName: "AI利活用" }],
      10,
    ),
    "間違いは2問。データベース分野・AI利活用分野です。",
  );
});

test("style.css に過去問道場寄り実務UIのカラー・2カラム・選択肢56px・アンカー余白・reduced-motion が定義される", () => {
  const css = fs.readFileSync(path.resolve("src/client/style.css"), "utf8");
  for (const hex of [
    "#1f4e79",
    "#ffffff",
    "#f5f7fa",
    "#cccccc",
    "#222222",
    "#666666",
    "#205a9c",
    "#b03a2e",
  ]) {
    assert.ok(css.toLowerCase().includes(hex), `カラー ${hex} が含まれること`);
  }
  assert.match(css, /\.site-shell\s*\{[\s\S]*?max-width:\s*1200px;/);
  assert.match(css, /\.site-shell\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)\s*260px;/);
  assert.match(css, /:is\(\.question,\s*\.saved-question-preview\)\s*\.choice\s*\{[\s\S]*?min-height:\s*56px;/);
  assert.match(css, /\.doc-section\s*\{[\s\S]*?scroll-margin-top:\s*88px;/);
  assert.match(css, /@media\s*\(max-width:\s*640px\)\s*\{[\s\S]*?\.doc-section,\s*\.question-heading\s*\{\s*scroll-margin-top:\s*132px;\s*\}/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
});
