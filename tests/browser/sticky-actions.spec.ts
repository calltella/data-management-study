import fs from "node:fs";
import path from "node:path";
import { test, expect } from "@playwright/test";

const css = fs.readFileSync(path.resolve("src/client/style.css"), "utf8");

function buildHtml({
  sticky,
  longExplanation,
}: {
  sticky: boolean;
  longExplanation: boolean;
}) {
  const explanationMarkup = sticky
    ? longExplanation
      ? `<section class="explanation incorrect">
          <div class="question-edit-heading"><h2>不正解です · 正解：ア</h2></div>
          <p class="small muted">分類：データマネジメント</p>
          <div class="explanation-body">
            ${Array.from(
              { length: 14 },
              (_, i) =>
                `<p>解説段落${i + 1}：データガバナンスおよびデータ品質管理の観点から、業務要件と運用体制の整合性を確認しながら継続的に改善するプロセスを整理します。各部門の責任範囲を明確にしたうえで、評価指標を定期的に見直すことが重要です。</p>`,
            ).join("")}
          </div>
          <h3 class="choice-explanations-title">選択肢ごとの解説</h3>
          <ul class="choice-explanations">
            ${["ア", "イ", "ウ", "エ"]
              .map(
                (label, i) => `<li class="choice-explanation${i === 0 ? " correct" : ""}">
                  <span class="choice-explanation-label">${label}</span>
                  <div>
                    <div class="choice-explanation-header">
                      <p class="choice-explanation-quote">選択肢${label}の要約文です。</p>
                      ${i === 0 ? '<span class="choice-explanation-result">正解</span>' : ""}
                    </div>
                    <p class="choice-explanation-detail">選択肢${label}の詳細解説です。一般的に有効となる場面と、本問の条件では適切・不適切となる理由を丁寧に説明しています。最下部の最終行まで固定ボタンに重ならず全文読める必要があります。</p>
                  </div>
                </li>`,
              )
              .join("")}
          </ul>
        </section>`
      : `<section class="explanation correct">
          <div class="question-edit-heading"><h2>正解です · 正解：ア</h2></div>
          <div class="explanation-body"><p>短い解説文の1行のみです。</p></div>
        </section>`
    : "";

  return `<!doctype html>
<html lang="ja">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
    <style>${css}</style>
  </head>
  <body>
    <header><div class="header-inner"><span class="brand-title">デタマネ</span></div></header>
    <main>
      <section class="card question">
        <div class="question-heading"><h2 class="question-number">問 1 <span>／ 10問</span></h2></div>
        <p class="question-body">データマネジメントに関する次の記述のうち、最も適切なものはどれか。</p>
        <div class="choices">
          <div class="choice"><span class="choice-label">ア</span><span class="choice-text">選択肢ア</span></div>
          <div class="choice"><span class="choice-label">イ</span><span class="choice-text">選択肢イ</span></div>
        </div>
        ${explanationMarkup}
        <div class="actions question-actions${sticky ? " is-sticky" : ""}">
          ${sticky ? `<a class="button question-next-cta" href="#practice">次の問題へ</a>` : `<button type="button">先に正答・解説を見る</button>`}
          <div class="question-exit-actions"><button type="button">演習を終了</button></div>
        </div>
      </section>
    </main>
    <footer><div class="footer-inner">footer</div></footer>
  </body>
</html>`;
}

const viewports = [
  { name: "デスクトップ幅", width: 1280, height: 800, basePaddingBottom: 48, minClearance: 96 },
  { name: "スマホ幅", width: 390, height: 844, basePaddingBottom: 36, minClearance: 148 },
];

for (const vp of viewports) {
  test(`${vp.name}（${vp.width}x${vp.height}）で長い解説の最下部スクロール時に固定ボタンと重ならない`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.setContent(buildHtml({ sticky: true, longExplanation: true }));
    await page.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
    });

    const metrics = await page.evaluate(() => {
      const main = document.querySelector("main")!;
      const explanation = document.querySelector(".explanation")!;
      const lastChoice = document.querySelector(".choice-explanation:last-child")!;
      const stickyBar = document.querySelector(".question-actions.is-sticky")!;
      const mainStyle = getComputedStyle(main);
      const htmlStyle = getComputedStyle(document.documentElement);
      const expRect = explanation.getBoundingClientRect();
      const lastRect = lastChoice.getBoundingClientRect();
      const barRect = stickyBar.getBoundingClientRect();
      return {
        mainPaddingBottom: parseFloat(mainStyle.paddingBottom),
        scrollPaddingBottom: parseFloat(htmlStyle.scrollPaddingBottom),
        barHeight: barRect.height,
        barTop: barRect.top,
        barBottom: barRect.bottom,
        viewportHeight: window.innerHeight,
        explanationBottom: expRect.bottom,
        lastChoiceBottom: lastRect.bottom,
      };
    });

    console.log(`${vp.name}（長い解説）計測:`, JSON.stringify(metrics));

    expect(metrics.mainPaddingBottom).toBeGreaterThanOrEqual(vp.minClearance);
    expect(metrics.mainPaddingBottom).toBeGreaterThanOrEqual(metrics.barHeight + 16);
    expect(metrics.scrollPaddingBottom).toBeGreaterThanOrEqual(metrics.barHeight + 16);
    expect(metrics.explanationBottom).toBeLessThanOrEqual(metrics.barTop - 24);
    expect(metrics.lastChoiceBottom).toBeLessThanOrEqual(metrics.barTop - 24);
    expect(metrics.barBottom).toBeLessThanOrEqual(metrics.viewportHeight + 1);
  });

  test(`${vp.name}（${vp.width}x${vp.height}）で短い解説のときカード内に余分な空白がない`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.setContent(buildHtml({ sticky: true, longExplanation: false }));

    const metrics = await page.evaluate(() => {
      const card = document.querySelector(".card.question")!;
      const explanation = document.querySelector(".explanation")!;
      const stickyBar = document.querySelector(".question-actions.is-sticky")!;
      const cardRect = card.getBoundingClientRect();
      const expRect = explanation.getBoundingClientRect();
      const barRect = stickyBar.getBoundingClientRect();
      return {
        gapAboveBar: barRect.top - expRect.bottom,
        gapBelowBar: cardRect.bottom - barRect.bottom,
      };
    });

    console.log(`${vp.name}（短い解説）計測:`, JSON.stringify(metrics));

    expect(metrics.gapAboveBar).toBeLessThanOrEqual(40);
    expect(Math.abs(metrics.gapBelowBar)).toBeLessThanOrEqual(2);
  });

  test(`${vp.name}（${vp.width}x${vp.height}）で解説非表示時は通常の下パディングを維持する`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.setContent(buildHtml({ sticky: false, longExplanation: false }));

    const paddingBottom = await page.evaluate(() =>
      parseFloat(getComputedStyle(document.querySelector("main")!).paddingBottom),
    );
    expect(paddingBottom).toBe(vp.basePaddingBottom);
  });
}
