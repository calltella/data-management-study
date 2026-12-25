import changelogData from "../data/changelog.json" with { type: "json" };
import { siteConfig } from "../data/site-config.ts";

export interface ChangelogEntry {
  date: string;
  text: string;
}

export interface MajorCategorySummary {
  id: string;
  name: string;
  count: number;
}

export interface PracticeSetupStateSummary {
  selectedCategoryNames: ReadonlyArray<string>;
  totalCategoryCount: number;
  selectedOriginCount: number;
  totalOriginCount: number;
  randomOrder: boolean;
  count: number;
  wrongOnly: boolean;
  shuffle: boolean;
}

export function formatPracticeSetupHint(state: PracticeSetupStateSummary): string {
  const isDefault =
    state.totalCategoryCount > 0 &&
    state.selectedCategoryNames.length === state.totalCategoryCount &&
    state.selectedOriginCount === state.totalOriginCount &&
    state.randomOrder &&
    state.count === 10 &&
    !state.wrongOnly &&
    !state.shuffle;
  if (isDefault) {
    return `初期設定（全${state.totalCategoryCount}分野・ランダム・10問）のまま開始できます`;
  }
  const catText =
    state.selectedCategoryNames.length === 0
      ? "分野未選択"
      : state.totalCategoryCount > 0 &&
          state.selectedCategoryNames.length === state.totalCategoryCount
        ? `全${state.totalCategoryCount}分野`
        : state.selectedCategoryNames.length === 1
          ? `${state.selectedCategoryNames[0]}のみ`
          : `${state.selectedCategoryNames.length}分野`;
  const orderText = state.randomOrder ? "ランダム" : "順番どおり";
  const countText = state.count === 0 ? "全問" : `${state.count}問`;
  const wrongSuffix = state.wrongOnly ? "・不正解のみ" : "";
  return `現在の設定：${catText}・${orderText}・${countText}${wrongSuffix}`;
}

const esc = (v: unknown) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );

export function getChangelogEntries(): ChangelogEntry[] {
  return changelogData.map((entry) => ({
    date: String(entry.date),
    text: String(entry.text),
  }));
}

export function formatWrongSummaryMessage(
  wrongItems: ReadonlyArray<{ categoryName: string }>,
  answeredCount: number,
): string {
  if (wrongItems.length === 0) {
    return answeredCount > 0
      ? "間違いはありませんでした。"
      : "解答した問題がありません。";
  }
  const uniqueNames: string[] = [];
  for (const item of wrongItems) {
    const name = item.categoryName.trim();
    if (name && !uniqueNames.includes(name)) {
      uniqueNames.push(name);
    }
  }
  const categoriesText = uniqueNames
    .map((n) => (n.endsWith("分野") ? n : `${n}分野`))
    .join("・");
  return categoriesText
    ? `間違いは${wrongItems.length}問。${categoriesText}です。`
    : `間違いは${wrongItems.length}問です。`;
}

export function setPageMeta(title: string, description: string): void {
  if (typeof document === "undefined") return;
  document.title = title;
  let meta = document.querySelector<HTMLMetaElement>('meta[name="description"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "description";
    document.head.appendChild(meta);
  }
  meta.content = description;
}

export function renderChangelogList(entries: ReadonlyArray<ChangelogEntry>): string {
  return `<ul class="changelog-list">${entries
    .map(
      (entry) =>
        `<li class="changelog-item"><time datetime="${esc(entry.date.replaceAll(".", "-"))}">${esc(entry.date)}</time><span>${esc(entry.text)}</span></li>`,
    )
    .join("")}</ul>`;
}

export function renderExamInfoPage(
  majorCategories: ReadonlyArray<MajorCategorySummary>,
  totalQuestions: number,
): string {
  const rows = majorCategories
    .map(
      (c, i) => `<tr class="${i % 2 === 1 ? "is-alt" : ""}">
        <td class="col-num">${i + 1}</td>
        <td class="col-name">${esc(c.name)}</td>
        <td class="col-count">${c.count}問</td>
        <td class="col-action"><button type="button" class="table-link-btn" data-category-start="${esc(c.id)}">この分野を解く</button></td>
      </tr>`,
    )
    .join("");

  return `<article class="doc-page">
    <h1 class="page-title">試験情報</h1>
    <p class="page-lead">データマネジメント試験（仮称）に関する公式情報の参照先と、当サイト収録の科目A分野構成をまとめています。</p>

    <section id="exam-schedule" class="doc-section">
      <h2 class="section-title">試験日程・申込期間</h2>
      <p>最新情報は公式サイトで確認してください。</p>
      <ul class="doc-link-list">
        <li><a target="_blank" rel="noopener noreferrer" href="${esc(siteConfig.ipaExamOverviewUrl)}">IPA公式：試験概要・シラバス案</a></li>
        <li><a target="_blank" rel="noopener noreferrer" href="${esc(siteConfig.ipaSampleQuestionsUrl)}">IPA公式：サンプル問題</a></li>
      </ul>
    </section>

    <section id="exam-syllabus" class="doc-section">
      <h2 class="section-title">出題範囲（シラバス）</h2>
      <p>科目A・科目Bの出題範囲および試験構成の最新情報は公式サイトで確認してください。</p>
      <ul class="doc-link-list">
        <li><a target="_blank" rel="noopener noreferrer" href="${esc(siteConfig.ipaExamOverviewUrl)}">IPA公式：試験概要・シラバス案</a></li>
      </ul>
    </section>

    <section id="exam-categories" class="doc-section">
      <h2 class="section-title">科目Aの分野構成</h2>
      <p>現在、全${majorCategories.length}分野・公開${totalQuestions}問を収録しています。</p>
      ${
        rows
          ? `<div class="table-scroll"><table class="data-table category-table">
              <thead><tr><th scope="col" class="col-num">No.</th><th scope="col">分野</th><th scope="col" class="col-count">問題数</th><th scope="col" class="col-action">演習</th></tr></thead>
              <tbody>${rows}</tbody>
            </table></div>`
          : '<p class="muted">分野データを読み込んでいます。</p>'
      }
    </section>
  </article>`;
}

export function renderPolicyPage(): string {
  return `<article class="doc-page">
    <h1 class="page-title">問題の作成方針</h1>
    <p class="page-lead">当サイトにおける問題の作成・解説・修正方針を記載するページです。</p>

    <section class="doc-section">
      <h2 class="section-title">出題範囲</h2>
      <div class="notice-box">
        <p>IPA公表のシラバス案に沿って出題範囲を整理しています。詳細な選定基準や過去問・オリジナル問題の扱いについては、現在内容を整えています（準備中です）。</p>
      </div>
    </section>

    <section class="doc-section">
      <h2 class="section-title">解説の付け方</h2>
      <div class="notice-box">
        <p>全体解説に加え、各選択肢が正解・不正解となる理由を示す方針で作成しています。表記基準や図解の作成方針の詳細は、現在内容を整えています（準備中です）。</p>
      </div>
    </section>

    <section class="doc-section">
      <h2 class="section-title">誤りが見つかった場合の直し方</h2>
      <div class="notice-box">
        <p>誤植や正答・解説の不備が見つかった際の確認手順や修正反映の流れについては、現在内容を整えています（準備中です）。</p>
      </div>
    </section>
  </article>`;
}

export function renderReportPage(): string {
  const hasEmail = Boolean(siteConfig.reportContactEmail);
  const hasForm = Boolean(siteConfig.reportFormUrl);
  const contactBlock =
    hasEmail || hasForm
      ? `<ul class="doc-link-list">
          ${hasForm ? `<li>報告フォーム：<a target="_blank" rel="noopener noreferrer" href="${esc(siteConfig.reportFormUrl)}">${esc(siteConfig.reportFormUrl)}</a></li>` : ""}
          ${hasEmail ? `<li>メール：<a href="mailto:${esc(siteConfig.reportContactEmail)}">${esc(siteConfig.reportContactEmail)}</a></li>` : ""}
        </ul>`
      : `<div class="notice-box">
          <p>現在、誤りの報告窓口（専用フォーム・連絡先）は準備中です。用意でき次第、このページに案内を掲載します。</p>
        </div>`;

  return `<article class="doc-page">
    <h1 class="page-title">誤りの報告</h1>
    <p class="page-lead">問題文・選択肢・正答・解説の誤りや表示崩れを見つけた際の連絡窓口です。</p>

    <section class="doc-section">
      <h2 class="section-title">報告時にお知らせいただきたい内容</h2>
      <ul class="doc-plain-list">
        <li>対象の問題（分野名、問題文の冒頭、または問題ID）</li>
        <li>誤りと思われる箇所と、正しいと思われる内容</li>
        <li>可能であれば根拠となる公的資料や参考情報</li>
      </ul>
    </section>

    <section class="doc-section">
      <h2 class="section-title">送信先</h2>
      ${contactBlock}
    </section>
  </article>`;
}

export function renderChangelogPage(): string {
  const entries = getChangelogEntries();
  return `<article class="doc-page">
    <h1 class="page-title">更新履歴</h1>
    <p class="page-lead">デタマネの主な更新内容を新しい順に掲載しています（全${entries.length}件）。</p>
    <section class="doc-section">
      ${renderChangelogList(entries)}
    </section>
  </article>`;
}
