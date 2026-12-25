import {
  createClient,
  type SupabaseClient,
  type Session,
} from "@supabase/supabase-js";
import {
  shuffled,
  includesCategory,
  orderedCategories,
  relabelExplanation,
  summarizeExerciseResult,
  balancedShuffledQuestions,
  formatDurationJapanese,
  type Category,
  type Question,
  type Exercise,
  type ExerciseItem,
} from "../model.ts";
import "@fontsource/noto-sans-jp/400.css";
import "@fontsource/noto-sans-jp/700.css";
import "./style.css";
import { bindQuestionUnderlines, underlineToggle, underlineApply } from "./question-underline.ts";
import { bindWhiteboard, whiteboardToggle } from "./whiteboard.ts";
import { supplementalChoiceExplanations } from "./choice-explanations.ts";
import { likelihoodLabels, questionLikelihood } from "./question-likelihood.ts";
import { imageFrameHtml, renderExplanationMarkdown, renderQuestionBodyMarkdown } from "./markdown.ts";
import { bindExplanationImageZoom, closeImageZoomModal } from "./image-zoom.ts";
import {
  downloadGlossaryPdf,
  renderGlossary,
  renderGlossaryDownload,
  resetGlossaryState,
} from "./glossary.ts";
import {
  clearPracticeResult,
  loadPracticeResult,
  savePracticeResult,
} from "./practice-result-storage.ts";
import { createPracticeSetupFocusController } from "./practice-setup-focus.ts";
import {
  formatPracticeSetupHint,
  formatWrongSummaryMessage,
  getChangelogEntries,
  renderChangelogList,
  renderChangelogPage,
  renderExamInfoPage,
  renderPolicyPage,
  renderReportPage,
  setPageMeta,
} from "./info-pages.ts";
import { siteConfig } from "../data/site-config.ts";
import {
  buildKamokuBHistoryMarkup,
  cleanupKamokuB,
  renderKamokuB,
  startKamokuBSingleCase,
} from "./kamoku-b.ts";
import { bSampleCases } from "../kamoku-b-samples.ts";
import type { BCatalogResponse } from "../model-b.ts";
const app = document.querySelector<HTMLDivElement>("#app")!;
const esc = (v: unknown) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
let auth: SupabaseClient | null = null,
  session: Session | null = null,
  admin = false,
  configured = false;
let startup: "loading" | "ready" | "failed" = "loading";
let categories: Category[] = [],
  questions: Question[] = [],
  exercise: Exercise | null = null,
  index = 0,
  revealed: Question | null = null;
let exerciseStartedAt: number | null = null,
  exerciseElapsedSeconds: number | null = null;
function resetExerciseTimer(startNow = false) {
  exerciseStartedAt = startNow ? Date.now() : null;
  exerciseElapsedSeconds = null;
}
function finalizeExerciseElapsed(): number | null {
  if (exerciseElapsedSeconds != null) return exerciseElapsedSeconds;
  if (exerciseStartedAt == null) return null;
  exerciseElapsedSeconds = Math.max(
    0,
    Math.floor((Date.now() - exerciseStartedAt) / 1000),
  );
  exerciseStartedAt = null;
  return exerciseElapsedSeconds;
}
let pending: { item: string; selected: number } | null = null,
  notice = "",
  authMode = "login",
  authMessage = "",
  busy = false;
let categorySelectionInitialized = false;
let pendingPracticeSetupFocus = false;
const practiceSetupFocus = createPracticeSetupFocusController();
let selectedCategories: string[] = [],
  count = 10,
  shuffle = false,
  randomOrder = true,
  wrong = false,
  page = 0;
let bFreeCases = bSampleCases.filter(
  (c) => c.published && c.access_tier === "free",
).length;
let bTotalCases = bSampleCases.filter((c) => c.published).length;
const questionOrigins = [
  ["ai_original", "デタマネ オリジナル演習問題"],
  ["ipa_past", "IPA過去問"],
  ["ipa_sample", "IPA公式サンプル"],
] as const;
let selectedOrigins: string[] = questionOrigins.map(([origin]) => origin);
let historyCategory = "";
let historySubject: "a" | "b" = "a";
type AccountTab = "password" | "data" | "account" | "history";
let accountTab: AccountTab = "password";
const adminFilters = {
  major: "",
  middle: "",
  minor: "",
  term: "",
  showAll: false,
  aiOnly: false,
  needsReviewOnly: false,
  unpublishedOnly: false,
  reviewStatus: "" as "" | "pending" | "approved" | "needs_fix" | "hold",
};
const exerciseConditionStorageKey = "dm_last_exercise_conditions";
type ExerciseConditionSnapshot = {
  origins: string[];
  selectedCategoryCount: number;
  allCategories: boolean;
  shuffle: boolean;
  randomOrder?: boolean;
  wrong: boolean;
  count: number;
};
let lastExerciseConditions: ExerciseConditionSnapshot | null = (() => {
  try {
    const raw = localStorage.getItem(exerciseConditionStorageKey);
    return raw ? (JSON.parse(raw) as ExerciseConditionSnapshot) : null;
  } catch {
    return null;
  }
})();
function saveExerciseConditions(snapshot: ExerciseConditionSnapshot) {
  lastExerciseConditions = snapshot;
  try {
    localStorage.setItem(exerciseConditionStorageKey, JSON.stringify(snapshot));
  } catch {
    // ignore storage errors
  }
}
function formatExerciseConditions(ex: Exercise): string {
  if (ex.localOnly) {
    return `間違えた問題の復習（${ex.items.length}問）`;
  }
  const cond = lastExerciseConditions ?? {
    origins: selectedOrigins,
    selectedCategoryCount: selectedCategories.length,
    allCategories:
      selectedCategories.length === 0 ||
      selectedCategories.length === categories.filter((c) => c.level === 3).length,
    shuffle,
    randomOrder,
    wrong,
    count: ex.requested,
  };
  const originShortLabels: Record<string, string> = {
    ai_original: "AI問題",
    ipa_past: "IPA過去問",
    ipa_sample: "公式サンプル",
  };
  const originText =
    cond.origins.length === 0 || cond.origins.length === questionOrigins.length
      ? "全種別"
      : cond.origins.map((o) => originShortLabels[o] ?? o).join("・");
  const categoryText = cond.allCategories
    ? "全分野"
    : `${cond.selectedCategoryCount}分野`;
  const countText = cond.count === 0 ? `全問（${ex.items.length}問）` : `${cond.count}問`;
  return [
    `選択問題: ${originText}（${categoryText}）`,
    `出題順: ${cond.randomOrder ? "ランダム" : "標準"}`,
    `並び替え: ${cond.shuffle ? "あり" : "なし"}`,
    `間違えた問題: ${cond.wrong ? "のみ" : "含めてすべて"}`,
    `出題数: ${countText}`,
  ].join(" ／ ");
}
const ratingStates = new Map<
  string,
  { value: number; saved: number; saving: boolean }
>();
const labels = ["ア", "イ", "ウ", "エ"];
type BreadcrumbItem = { label: string; href?: string };
type RenderOptions = {
  breadcrumb?: ReadonlyArray<BreadcrumbItem>;
  wide?: boolean;
};

function currentRoutePath(): string {
  return location.hash.slice(1).split("?")[0];
}
function isKamokuBRoute(): boolean {
  return currentRoutePath() === "b-practice";
}
function scrollToPageTop() {
  window.scrollTo({ top: 0, behavior: "auto" });
}
function resetPracticeConditionsToDefault() {
  selectedCategories = categories
    .filter((c) => c.level === 1)
    .map((c) => c.id);
  selectedOrigins = questionOrigins.map(([origin]) => origin);
  count = 10;
  randomOrder = true;
  shuffle = false;
  wrong = false;
}
function defaultBreadcrumb(): BreadcrumbItem[] {
  const path = currentRoutePath();
  if (!path) {
    return [{ label: "トップ" }];
  }
  if (path === "kamoku-a") {
    return [{ label: "トップ", href: "#" }, { label: "科目A演習問題" }];
  }
  if (path === "practice") {
    return [
      { label: "トップ", href: "#" },
      { label: "科目A演習問題", href: "#kamoku-a" },
      { label: exercise ? "問題演習" : "出題条件" },
    ];
  }
  if (path === "practice-result") {
    return [
      { label: "トップ", href: "#" },
      { label: "科目A演習問題", href: "#kamoku-a" },
      { label: "結果" },
    ];
  }
  const labelsByPath: Record<string, string> = {
    "b-practice": "科目B演習問題",
    glossary: "用語集",
    "glossary-download": "用語集ダウンロード",
    history: "学習履歴",
    account: "マイページ",
    admin: "管理者メニュー",
    login: "ログイン",
    "exam-info": "試験情報",
    policy: "問題の作成方針",
    report: "誤りの報告",
    changelog: "更新履歴",
  };
  return [
    { label: "トップ", href: "#" },
    { label: labelsByPath[path] ?? "科目A演習問題" },
  ];
}
function breadcrumbMarkup(items: ReadonlyArray<BreadcrumbItem>): string {
  return `<nav class="site-breadcrumb" aria-label="パンくずリスト"><ol>${items
    .map((item, idx) => {
      const isLast = idx === items.length - 1;
      if (item.href && !isLast) {
        return `<li><a href="${esc(item.href)}">${esc(item.label)}</a></li>`;
      }
      return `<li aria-current="page">${esc(item.label)}</li>`;
    })
    .join("")}</ol></nav>`;
}
function header() {
  return `<header><div class="header-inner"><a class="brand" href="#"><span class="brand-text"><span class="brand-title">デタマネ</span><span class="brand-sub">IPAデータマネジメント試験 演習問題サイト</span></span></a><nav aria-label="主要ナビゲーション"><a href="#kamoku-a">科目A</a><a href="#b-practice">科目B</a>${session ? '<a href="#glossary">用語集</a><a href="#history">学習履歴</a><a href="#account">マイページ</a>' : '<a href="#login">ログイン</a>'}${admin ? '<a href="#admin">管理者</a>' : ""}</nav></div></header>`;
}
function sidebar() {
  return `<aside class="site-sidebar" aria-label="サイドメニュー">
    <section class="sidebar-group">
      <h2 class="sidebar-heading">メニュー</h2>
      <ul class="sidebar-list">
        <li><a href="#kamoku-a">科目A演習問題</a></li>
        <li><a href="#b-practice">科目B演習問題</a></li>
        <li><a href="${session ? "#practice" : "#login"}" data-action="sidebar-review-wrong">間違えた問題の復習</a></li>
        <li><a href="#history">学習履歴</a></li>
        <li class="sidebar-glossary-row">
          <a class="sidebar-glossary-main" href="#glossary">用語集</a>
          <a class="sidebar-glossary-dl"${session ? ' data-action="sidebar-glossary-download"' : ""} href="#glossary-download">（ダウンロード ※無料会員）</a>
        </li>
      </ul>
    </section>
    <section class="sidebar-group">
      <h2 class="sidebar-heading">試験情報</h2>
      <ul class="sidebar-list">
        <li><a href="${esc(siteConfig.ipaExamOverviewUrl)}" target="_blank" rel="noopener noreferrer">試験日程・申込期間</a></li>
        <li><a href="${esc(siteConfig.ipaExamOverviewUrl)}" target="_blank" rel="noopener noreferrer">出題範囲（シラバス）</a></li>
        <li><a href="#exam-info?section=categories">科目Aの分野構成</a></li>
      </ul>
    </section>
    <section class="sidebar-group">
      <h2 class="sidebar-heading">このサイトについて</h2>
      <ul class="sidebar-list">
        <li><a href="#policy">問題の作成方針</a></li>
        <li><a href="#report">誤りの報告</a></li>
        <li><a href="#changelog">更新履歴</a></li>
      </ul>
    </section>
  </aside>`;
}
function footer() {
  return `<footer><div class="footer-inner"><div class="footer-row"><strong>デタマネ</strong><nav class="footer-nav" aria-label="フッターリンク"><a href="#kamoku-a">科目A</a><a href="#b-practice">科目B</a><a href="#changelog">更新履歴</a><a href="#policy">問題の作成方針</a><a href="#report">誤りの報告</a></nav></div><p class="footer-note">© デタマネ｜IPA過去問の著作権はIPAに帰属します。非公式の学習支援サイトです。</p></div></footer>`;
}
const adminImageUrls = new Set<string>();
function releaseAdminImages() {
  for (const url of adminImageUrls) URL.revokeObjectURL(url);
  adminImageUrls.clear();
}
function render(content: string, options: RenderOptions = {}) {
  releaseAdminImages();
  const wide = Boolean(options.wide);
  const crumbs = options.breadcrumb ?? defaultBreadcrumb();
  app.innerHTML =
    header() +
    `<div class="site-shell${wide ? " is-wide" : ""}"><main${startup === "loading" ? ' aria-busy="true"' : ""}>${startup === "ready" ? breadcrumbMarkup(crumbs) : ""}${startup === "ready" && !configured ? '<div class="banner">サンプルモード：動作確認用の問題を出題します。回答履歴は保存しません。</div>' : ""}${notice ? `<div role="status" class="notice">${esc(notice)}</div>` : ""}${content}</main>${wide ? "" : sidebar()}</div>` +
    footer();
  bind();
}
async function readJson<T>(res: Response, endpoint: string): Promise<T> {
  const ct = res.headers.get("Content-Type") ?? "";
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    const snippet = text.replace(/\s+/g, " ").slice(0, 120);
    throw new Error(`${endpoint} (${res.status} ${ct || "unknown"}): ${snippet}`);
  }
}
async function request<T>(
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const { data } = auth
    ? await auth.auth.getSession()
    : { data: { session: null } };
  const res = await fetch("/api/rpc", {
    method: "POST",
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      ...(data.session
        ? { Authorization: `Bearer ${data.session.access_token}` }
        : {}),
    },
    body: JSON.stringify({ name, args }),
  });
  const body = await readJson<T & { error?: string }>(res, `/api/rpc(${name})`);
  if (!res.ok) throw new Error(body.error ?? "通信に失敗しました。");
  return body;
}
async function load() {
  if (configured) {
    const [catalogResult, bCatalogResult] = await Promise.allSettled([
      request<{
        categories: Category[];
        questions: Question[];
      }>("catalog"),
      request<BCatalogResponse>("b_catalog"),
    ]);
    if (catalogResult.status === "rejected") throw catalogResult.reason;
    const catalog = catalogResult.value;
    categories = orderedCategories(catalog.categories);
    questions = catalog.questions;
    if (bCatalogResult.status === "fulfilled") {
      const bc = bCatalogResult.value;
      const freeCount = bc.cases.filter(
        (c) => c.published && c.access_tier === "free",
      ).length;
      const paidCount = bc.has_paid_access
        ? bc.cases.filter((c) => c.published && c.access_tier === "paid").length
        : (bc.paid_total_count ?? 0);
      bFreeCases = freeCount;
      bTotalCases = freeCount + paidCount;
    }
  } else {
    const data = (await (await fetch("/api/demo")).json()) as {
      categories: Category[];
      questions: Question[];
    };
    categories = orderedCategories(data.categories);
    questions = data.questions;
    bFreeCases = bSampleCases.filter(
      (c) => c.published && c.access_tier === "free",
    ).length;
    bTotalCases = bSampleCases.filter((c) => c.published).length;
  }
  if (exercise) {
    const latest = new Map(questions.map((q) => [q.id, q]));
    for (const item of exercise.items) {
      const q = latest.get(item.question.id);
      if (q) item.question = q;
    }
  }
  if (!categorySelectionInitialized) {
    selectedCategories = categories
      .filter((c) => c.level === 1)
      .map((c) => c.id);
    categorySelectionInitialized = true;
  }
}
function button(
  text: string,
  action: string,
  secondary = false,
  disabled = false,
) {
  return `<button data-action="${action}" class="${secondary ? "secondary" : ""}" ${disabled ? "disabled" : ""}>${text}</button>`;
}
function scrollToQuestionTopOnMobile() {
  if (!window.matchMedia("(max-width: 640px)").matches) return;
  const target =
    document.querySelector<HTMLElement>(".question-heading") ??
    document.querySelector<HTMLElement>(".question") ??
    document.querySelector<HTMLElement>(".completed");
  if (target) {
    target.scrollIntoView({ behavior: "auto", block: "start" });
  } else {
    window.scrollTo({ top: 0, behavior: "auto" });
  }
}

function authModeTab(text: string, mode: "login" | "register" | "reset") {
  const active = authMode === mode;
  return `<button type="button" data-action="mode-${mode}" class="auth-mode-tab${active ? " is-active" : ""}" aria-pressed="${active}">${text}</button>`;
}

function home() {
  setPageMeta(
    "デタマネ｜IPAデータマネジメント試験 演習問題サイト",
    "IPAデータマネジメント試験（仮称）の科目A・科目B演習問題サイト。登録なしで解け、即採点・解説付きで学習できます。",
  );
  const majorCategories = categories.filter((c) => c.level === 1);
  const categoryCountText = majorCategories.length
    ? `全${majorCategories.length}分野`
    : "全分野";
  const bPaidCases = Math.max(0, bTotalCases - bFreeCases);
  const bCountSummary =
    bPaidCases > 0
      ? `無料体験${bFreeCases}ケース・有料版${bPaidCases}ケース（計${bTotalCases}ケース）`
      : `無料体験${bFreeCases}ケース`;
  const recentLogs = getChangelogEntries().slice(0, 5);
  render(
    `<article class="home-page">
      <h1 class="page-title">デタマネ｜IPAデータマネジメント試験 演習問題サイト</h1>
      <p class="page-lead">科目A（${esc(categoryCountText)}・${questions.length}問）と科目B（ケース演習・${esc(bCountSummary)}）を登録なしで解けます。間違えた問題は解説と一緒に見直せます。</p>

      <div class="portal-boxes">
        <section class="quick-start-box" aria-labelledby="portal-kamoku-a-heading">
          <h2 id="portal-kamoku-a-heading" class="quick-start-title">科目A演習問題</h2>
          <p class="quick-start-desc">${esc(categoryCountText)}・${questions.length}問の四肢択一問題。選択肢を押すと即採点され、解説を確認できます。</p>
          <div class="quick-start-actions">
            <button type="button" class="btn-primary quick-start-btn" data-action="quick-start-10">${session ? "今すぐ10問解く" : "ログインせず10問解く"}</button>
            <a class="quick-start-custom-link" href="#kamoku-a">科目Aの分野から解く</a>
            <a class="quick-start-custom-link" href="#practice" data-focus-setup="1">出題条件を選んで始める</a>
          </div>
        </section>

        <section class="quick-start-box" aria-labelledby="portal-kamoku-b-heading">
          <h2 id="portal-kamoku-b-heading" class="quick-start-title">科目B演習問題</h2>
          <p class="quick-start-desc">資料と設問を行き来しながら解くケース演習。現在、${esc(bCountSummary)}を収録しています。</p>
          <div class="quick-start-actions">
            <a class="button secondary" href="#b-practice">科目B演習問題ページへ進む</a>
          </div>
        </section>
      </div>

      <section class="home-section changelog-section" aria-labelledby="changelog-heading">
        <div class="section-heading-inline">
          <h2 id="changelog-heading" class="section-title">更新情報</h2>
          <a class="section-more-link" href="#changelog">すべての更新履歴を見る</a>
        </div>
        ${renderChangelogList(recentLogs)}
      </section>
    </article>`,
    {
      breadcrumb: [{ label: "トップ" }],
    },
  );
}

function kamokuAHome() {
  setPageMeta(
    "科目A演習問題｜デタマネ",
    "IPAデータマネジメント試験（仮称）科目Aの演習問題ページ。全分野・分野別の問題一覧からすぐに解き始められます。",
  );
  const majorCategories = categories.filter((c) => c.level === 1);
  const categoryCountText = majorCategories.length
    ? `全${majorCategories.length}分野`
    : "全分野";
  const categoryRows = majorCategories
    .map(
      (c, i) =>
        `<tr class="${i % 2 === 1 ? "is-alt" : ""}">
          <td class="col-num">${i + 1}</td>
          <td class="col-name">${esc(c.name)}</td>
          <td class="col-count">${publishedQuestionCount(c.id)}問</td>
          <td class="col-action"><button type="button" class="table-link-btn" data-category-start="${esc(c.id)}">この分野を解く</button></td>
        </tr>`,
    )
    .join("");
  const recentLogs = getChangelogEntries().slice(0, 5);
  render(
    `<article class="home-page">
      <h1 class="page-title">科目A演習問題</h1>
      <p class="page-lead">${esc(categoryCountText)}・${questions.length}問。登録なしで解けます。間違えた問題は解説と一緒に見直せます。</p>

      <section class="quick-start-box" aria-labelledby="quick-start-heading">
        <h2 id="quick-start-heading" class="quick-start-title">まずは10問</h2>
        <p class="quick-start-desc">${esc(categoryCountText)}からランダムに10問を出題します。選択肢を押すと即採点され、解説を確認できます。</p>
        <div class="quick-start-actions">
          <button type="button" class="btn-primary quick-start-btn" data-action="quick-start-10">${session ? "今すぐ10問解く" : "ログインせず10問解く"}</button>
          <a class="quick-start-custom-link" href="#practice" data-focus-setup="1">出題条件を選んで始める（分野・出題数・出題順）</a>
        </div>
      </section>

      <section class="home-section" aria-labelledby="category-table-heading">
        <h2 id="category-table-heading" class="section-title">分野から解く</h2>
        ${
          categoryRows
            ? `<div class="table-scroll"><table class="data-table category-table">
                <thead><tr><th scope="col" class="col-num">No.</th><th scope="col">分野</th><th scope="col" class="col-count">問題数</th><th scope="col" class="col-action">演習</th></tr></thead>
                <tbody>${categoryRows}</tbody>
              </table></div>`
            : '<p class="muted">分野データを読み込んでいます。</p>'
        }
        <p class="home-b-note">科目B（ケース演習）無料体験${bFreeCases}ケースは<a href="#b-practice">科目B演習問題ページ</a>から取り組めます。</p>
      </section>

      <section class="home-section changelog-section" aria-labelledby="changelog-heading">
        <div class="section-heading-inline">
          <h2 id="changelog-heading" class="section-title">更新情報</h2>
          <a class="section-more-link" href="#changelog">すべての更新履歴を見る</a>
        </div>
        ${renderChangelogList(recentLogs)}
      </section>
    </article>`,
    {
      breadcrumb: [{ label: "トップ", href: "#" }, { label: "科目A演習問題" }],
    },
  );
}

function loginPage() {
  if (session && authMode !== "password") {
    window.history.replaceState(null, "", "#practice");
    practice();
    return;
  }
  const title =
    authMode === "register"
      ? "新規登録"
      : authMode === "reset"
        ? "パスワードを忘れた方"
        : authMode === "password"
          ? "新しいパスワード"
          : "ログイン";
  setPageMeta(
    `${title}｜デタマネ`,
    "デタマネへのログイン・新規登録・パスワード再設定ページです。",
  );
  render(
    `<div class="auth-page">
      <a class="auth-back-link" href="#">← トップへ戻る</a>
      <section id="login-section" class="card auth-card" aria-label="ログイン・新規登録">
        <h1>${title}</h1>
        ${authMode !== "password" ? `<div class="auth-mode-tabs">${authModeTab("ログイン", "login")}${authModeTab("新規登録", "register")}${authModeTab("パスワードを忘れた方", "reset")}</div>` : ""}
        <p class="muted">${authMode === "register" ? "メールアドレスだけで登録できます。ログイン用パスワードをメールでお送りします。確認リンクの操作は不要です。" : authMode === "reset" ? "ご登録のメールアドレスを入力してください。パスワード再設定用のリンクをお送りします。" : authMode === "password" ? "新しいパスワード（8文字以上）を設定してください。" : "ユーザー登録（無料）をしてログインすると、回答履歴の確認や間違えた問題だけの復習が使えます。"}</p>
        <form id="auth-form">${authMode !== "password" ? '<label>メールアドレス<input name="email" type="email" autocomplete="email" required placeholder="you@example.com"></label>' : ""}${authMode === "login" || authMode === "password" ? '<label>パスワード<input name="password" type="password" minlength="8" autocomplete="' + (authMode === "login" ? "current-password" : "new-password") + '" required placeholder="8文字以上"></label>' : ""}<button class="auth-submit" ${!configured ? "disabled" : ""}>${authMode === "login" ? "ログイン" : authMode === "register" ? "登録してパスワードを受け取る" : authMode === "reset" ? "再設定リンクを送る" : "パスワードを変更"}</button></form>
        <p role="status">${esc(authMessage)}</p>
      </section>
      ${authMode !== "password" ? '<p class="auth-guest-note muted">科目Aは登録なしでも全問無料でチャレンジできます（有料版は科目Bの有料問題に対応）。<br><a href="#practice">ログインせずに問題を解く →</a></p>' : ""}
    </div>`,
  );
  document
    .querySelector("#auth-form")
    ?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!auth || busy) return;
      busy = true;
      const f = new FormData(e.target as HTMLFormElement);
      try {
        let error;
        const email = String(f.get("email") ?? ""),
          password = String(f.get("password") ?? "");
        const redirect = location.origin + "/?recovery=1#login";
        if (authMode === "login")
          ({ error } = await auth.auth.signInWithPassword({ email, password }));
        else if (authMode === "register") {
          const response = await fetch("/api/register", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email }),
          });
          const data = (await response.json()) as {
            ok?: boolean;
            message?: string;
            error?: string;
          };
          if (!response.ok || !data.ok)
            throw new Error(data.error ?? "登録できませんでした。");
        } else if (authMode === "reset")
          ({ error } = await auth.auth.resetPasswordForEmail(email, {
            redirectTo: redirect,
          }));
        else ({ error } = await auth.auth.updateUser({ password }));
        if (error) throw error;
        authMessage =
          authMode === "register"
            ? "登録が完了しました。メールに記載されたパスワードでログインしてください。"
            : authMode === "reset"
              ? "対象のアカウントがある場合、再設定メールを送信しました。"
              : authMode === "password"
                ? "パスワードを変更しました。"
                : "";
        if (authMode === "login") {
          authMessage = "";
          await syncUser();
          location.hash = "practice";
          await route();
        } else if (authMode === "password") {
          authMode = "login";
          authMessage = "";
          notice = "パスワードを変更しました。";
          window.history.replaceState(null, "", "#practice");
          await load();
          practice();
        } else loginPage();
      } catch (error) {
        authMessage = message(error);
        loginPage();
      } finally {
        busy = false;
      }
    });
}
function publishedQuestionCount(categoryId: string, pool = questions) {
  return pool.filter((q) =>
    includesCategory(q.category_id, [categoryId], categories),
  ).length;
}

function categoryOptions() {
  const pool = questions.filter((q) => selectedOrigins.includes(q.origin));
  return categories
    .filter((c) => c.level === 1)
    .map((c) => {
      const registered = publishedQuestionCount(c.id, pool);
      return `<label class="check level-1"><input type="checkbox" name="category" value="${esc(c.id)}" ${selectedCategories.includes(c.id) ? "checked" : ""}>${esc(c.name)} <span class="small muted" data-category-count="${esc(c.id)}">（${registered}問）</span></label>`;
    })
    .join("");
}
function practice() {
  if (exercise && index >= exercise.items.length) {
    exercise = null;
    revealed = null;
    pending = null;
    resetExerciseTimer(false);
  }
  if (exercise) {
    pendingPracticeSetupFocus = false;
    showQuestion();
    return;
  }
  setPageMeta(
    "出題条件の設定｜デタマネ",
    "科目A演習問題の分野・出題順・出題数を選んで学習を開始できます。",
  );
  const countChoices = [
    { value: 10, label: "10問" },
    { value: 20, label: "20問" },
    { value: 30, label: "30問" },
    { value: 0, label: "全問" },
  ];
  const activeCountValue = countChoices.some((c) => c.value === count)
    ? count
    : 10;
  const majorCategories = categories.filter((c) => c.level === 1);
  const matchingCountInitial = questions.filter(
    (q) =>
      selectedOrigins.includes(q.origin) &&
      includesCategory(q.category_id, selectedCategories, categories),
  ).length;
  const setupHintInitial = formatPracticeSetupHint({
    selectedCategoryNames: majorCategories
      .filter((c) => selectedCategories.includes(c.id))
      .map((c) => c.name),
    totalCategoryCount: majorCategories.length,
    selectedOriginCount: selectedOrigins.length,
    totalOriginCount: questionOrigins.length,
    randomOrder,
    count: activeCountValue,
    wrongOnly: wrong,
    shuffle,
  });
  render(
    `<div class="b-setup-tabs b-history-subject-tabs" role="tablist" aria-label="出題の科目切替"><button type="button" role="tab" class="b-setup-tab active" data-practice-subject="a" aria-selected="true">科目A</button><button type="button" role="tab" class="b-setup-tab" data-practice-subject="b" aria-selected="false">科目B</button></div>
    <form id="practice-form" class="card setup setup-panel" aria-labelledby="practice-setup-heading">
      <div class="setup-heading">
        <h1 id="practice-setup-heading" class="page-title setup-title" tabindex="-1">出題条件</h1>
        <span class="small muted">対象問題 <strong data-matching-count>${matchingCountInitial}問</strong> ／ 公開 ${questions.length}問</span>
      </div>
      <div class="setup-actions setup-actions-top">
        <button type="submit" class="btn-primary">この条件で演習を始める</button>
        ${session ? '<button type="button" data-action="resume" class="secondary">中断している問題から再開</button>' : ""}
        <p class="small muted setup-default-hint" data-setup-summary>${esc(setupHintInitial)}</p>
      </div>
      <section class="setup-group">
        <div class="setup-group-header">
          <h2 class="setup-section-title">分野</h2>
          <div class="category-actions">
            <button type="button" class="secondary" data-category-selection="all">全選択</button>
            <button type="button" class="secondary" data-category-selection="none">全解除</button>
          </div>
        </div>
        <div class="categories">${categoryOptions()}</div>
      </section>
      <section class="setup-group">
        <h2 class="setup-section-title">出題順</h2>
        <div class="option-toggle-group" role="radiogroup" aria-label="出題順">
          <label class="option-toggle${randomOrder ? " is-selected" : ""}"><input type="radio" name="randomOrderMode" value="random" ${randomOrder ? "checked" : ""}><span>ランダム</span></label>
          <label class="option-toggle${!randomOrder ? " is-selected" : ""}"><input type="radio" name="randomOrderMode" value="sequential" ${!randomOrder ? "checked" : ""}><span>順番どおり</span></label>
        </div>
      </section>
      <section class="setup-group">
        <h2 class="setup-section-title">出題数</h2>
        <div class="option-toggle-group" role="radiogroup" aria-label="出題数">
          ${countChoices
            .map(
              (item) =>
                `<label class="option-toggle${activeCountValue === item.value ? " is-selected" : ""}"><input type="radio" name="count" value="${item.value}" ${activeCountValue === item.value ? "checked" : ""}><span>${item.label}</span></label>`,
            )
            .join("")}
        </div>
      </section>
      <section class="setup-group setup-options-group">
        <h2 class="setup-section-title">その他の条件</h2>
        <fieldset class="practice-origins"><legend>問題の種類</legend>${questionOrigins.map(([origin, label]) => `<label class="check"><input type="checkbox" name="origin" value="${origin}" ${selectedOrigins.includes(origin) ? "checked" : ""}>${label}</label>`).join("")}</fieldset>
        <div class="settings">
          <label class="check"><input name="shuffle" type="checkbox" ${shuffle ? "checked" : ""}>選択肢を並べ替える</label>
          <label class="check${!session ? " is-disabled" : ""}"><input name="wrong" type="checkbox" ${wrong ? "checked" : ""} ${!session ? "disabled" : ""}><span>最後の回答が不正解の問題だけ${!session ? '<span class="disabled-reason">（ログインと回答履歴が必要）</span>' : ""}</span></label>
        </div>
      </section>
      <section class="setup-guidance muted likelihood-guide" aria-labelledby="likelihood-guide-title"><p><strong id="likelihood-guide-title">AIの出題予想</strong>　IPAの科目Aシラバス案と公式サンプル問題をもとに、科目Aとの関連度を5段階で評価しています。</p>
      <details>
        <summary>5段階の意味を見る</summary>
        <dl>
          <dt>${likelihoodLabels[5]}</dt><dd>重視される知識や判断をそのまま問う問題。</dd>
          <dt>${likelihoodLabels[4]}</dt><dd>学習項目に対応し、その知識を具体例に当てはめる問題。</dd>
          <dt>${likelihoodLabels[3]}</dt><dd>共通する知識を使うものの、設問の焦点は少し異なる問題。</dd>
          <dt>${likelihoodLabels[2]}</dt><dd>接点があり、背景を理解する助けになる問題。</dd>
          <dt>${likelihoodLabels[1]}</dt><dd>接点は少なく、学習範囲の周辺にある知識を扱う問題。</dd>
        </dl>
      </details></section>
    </form>`,
  );
  const categoryInputs = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[name="category"]'),
  );
  const originInputs = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[name="origin"]'),
  );
  const shuffleInput = document.querySelector<HTMLInputElement>('input[name="shuffle"]');
  const wrongInput = document.querySelector<HTMLInputElement>('input[name="wrong"]');
  const updateSetupSummary = () => {
    const selectedCategoryIds = categoryInputs
      .filter((input) => input.checked)
      .map((input) => input.value);
    const activeOriginIds = originInputs
      .filter((input) => input.checked)
      .map((input) => input.value);
    const orderRadio = document.querySelector<HTMLInputElement>(
      'input[name="randomOrderMode"]:checked',
    );
    const countRadio = document.querySelector<HTMLInputElement>(
      'input[name="count"]:checked',
    );
    const matching = questions.filter(
      (q) =>
        activeOriginIds.includes(q.origin) &&
        includesCategory(q.category_id, selectedCategoryIds, categories),
    ).length;
    const countEl = document.querySelector<HTMLElement>("[data-matching-count]");
    if (countEl) countEl.textContent = `${matching}問`;
    const summaryEl = document.querySelector<HTMLElement>("[data-setup-summary]");
    if (summaryEl) {
      summaryEl.textContent = formatPracticeSetupHint({
        selectedCategoryNames: majorCategories
          .filter((c) => selectedCategoryIds.includes(c.id))
          .map((c) => c.name),
        totalCategoryCount: majorCategories.length,
        selectedOriginCount: activeOriginIds.length,
        totalOriginCount: questionOrigins.length,
        randomOrder: orderRadio ? orderRadio.value !== "sequential" : randomOrder,
        count: countRadio ? Number(countRadio.value) : activeCountValue,
        wrongOnly: Boolean(wrongInput?.checked),
        shuffle: Boolean(shuffleInput?.checked),
      });
    }
  };
  document
    .querySelectorAll<HTMLInputElement>(
      'input[name="randomOrderMode"], input[name="count"]',
    )
    .forEach((input) => {
      input.addEventListener("change", () => {
        const group = input.closest(".option-toggle-group");
        group?.querySelectorAll(".option-toggle").forEach((label) => {
          const radio = label.querySelector<HTMLInputElement>("input[type='radio']");
          label.classList.toggle("is-selected", Boolean(radio?.checked));
        });
        updateSetupSummary();
      });
    });
  shuffleInput?.addEventListener("change", updateSetupSummary);
  wrongInput?.addEventListener("change", updateSetupSummary);
  document
    .querySelector<HTMLButtonElement>('[data-practice-subject="b"]')
    ?.addEventListener("click", () => {
      location.hash = "b-practice";
    });
  originInputs.forEach((input) => input.addEventListener("change", () => {
    selectedOrigins = originInputs.filter((choice) => choice.checked).map((choice) => choice.value);
    const pool = questions.filter((q) => selectedOrigins.includes(q.origin));
    document.querySelectorAll<HTMLElement>("[data-category-count]").forEach((label) => {
      label.textContent = `（${publishedQuestionCount(label.dataset.categoryCount!, pool)}問）`;
    });
    updateSetupSummary();
  }));
  const syncCategories = () => {
    selectedCategories = categoryInputs
      .filter((input) => input.checked)
      .map((input) => input.value);
    updateSetupSummary();
  };
  categoryInputs.forEach((input) =>
    input.addEventListener("change", syncCategories),
  );
  document
    .querySelectorAll<HTMLButtonElement>("[data-category-selection]")
    .forEach(
      (button) =>
        (button.onclick = () => {
          categoryInputs.forEach((input) => {
            input.checked = button.dataset.categorySelection === "all";
          });
          syncCategories();
        }),
    );
  document
    .querySelector("#practice-form")
    ?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (busy) return;
      const f = new FormData(e.target as HTMLFormElement);
      selectedCategories = f.getAll("category").map(String);
      selectedOrigins = f.getAll("origin").map(String);
      count = Number(f.get("count") ?? 10);
      randomOrder = f.get("randomOrderMode") !== "sequential";
      shuffle = f.has("shuffle");
      wrong = f.has("wrong");
      if (!selectedCategories.length) {
        notice = "分類を1つ以上選択してください。";
        practice();
        return;
      }
      if (!selectedOrigins.length) {
        notice = "問題の種類を1つ以上選択してください。";
        practice();
        return;
      }
      await start();
    });
  if (pendingPracticeSetupFocus) {
    pendingPracticeSetupFocus = false;
    const form = document.querySelector<HTMLElement>("#practice-form");
    const heading = document.querySelector<HTMLElement>("#practice-setup-heading");
    if (form && heading) {
      practiceSetupFocus.apply(
        { form, heading },
        { reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches },
      );
    }
  }
}
async function start() {
  busy = true;
  try {
    if (session)
      exercise = await request<Exercise>("start_exercise", {
        category_ids: selectedCategories,
        question_origins: selectedOrigins,
        question_count: count,
        wrong_only: wrong,
        shuffle_choices: shuffle,
        replace_existing: true,
        random_order: randomOrder,
      });
    else {
      const filtered = questions.filter((q) =>
        selectedOrigins.includes(q.origin) &&
        includesCategory(q.category_id, selectedCategories, categories),
      );
      const candidates = randomOrder
        ? balancedShuffledQuestions(filtered, categories, count)
        : [...filtered]
            .sort((a, b) => a.id.localeCompare(b.id))
            .slice(0, count || undefined);
      if (!candidates.length)
        throw new Error("条件に合う問題がありません。分類を変更してください。");
      exercise = {
        id: crypto.randomUUID(),
        requested: count || candidates.length,
        available: candidates.length,
        items: candidates.map((q, i) => ({
          id: crypto.randomUUID(),
          sequence: i,
          question: q,
          choice_order: shuffle
            ? shuffled(q.choices.map((c) => c.id))
            : q.choices.map((c) => c.id),
        })),
      };
    }
    const totalLeafCategories = categories.filter((c) => c.level === 3).length;
    saveExerciseConditions({
      origins: [...selectedOrigins],
      selectedCategoryCount: selectedCategories.length,
      allCategories:
        selectedCategories.length === 0 ||
        (totalLeafCategories > 0 && selectedCategories.length >= totalLeafCategories),
      shuffle,
      randomOrder,
      wrong,
      count,
    });
    index = 0;
    revealed = null;
    pending = null;
    clearPracticeResult();
    resetExerciseTimer(true);
    notice =
      exercise.available < count
        ? `指定は${count}問ですが、条件に合う問題は${exercise.available}問です。全${exercise.available}問を出題します。`
        : "";
    showQuestion();
    scrollToPageTop();
  } catch (error) {
    notice = message(error);
    practice();
  } finally {
    busy = false;
  }
}
function current(): ExerciseItem | undefined {
  return exercise?.items[index];
}
const eliminatedChoices = new WeakMap<ExerciseItem, Set<number>>();
const editedExerciseQuestions = new WeakMap<ExerciseItem, Question>();

function choiceExplanation(question: Question, choice: Question["choices"][number]): string {
  if (choice.explanation != null) return choice.explanation.trim();
  const supplemental = supplementalChoiceExplanations[question.id];
  return supplemental && Object.hasOwn(supplemental, choice.body)
    ? supplemental[choice.body]
    : "";
}

function choiceDiagramUrl(questionId: string, choiceId: number, key: string) {
  return `/api/images/${encodeURIComponent(questionId)}?choice=${choiceId}&v=${encodeURIComponent(key)}`;
}

function questionImageUrl(q: Question): string {
  return `/api/images/${encodeURIComponent(q.id)}?v=${encodeURIComponent(q.asset_key ?? "")}`;
}

function choiceLayout(q: Question, imageOnly: boolean) {
  if (imageOnly) return "choices-symbols";
  return q.choices.some(({ body }) => {
    const text = body.trim();
    return text.length >= 40 || text.includes("\n");
  }) ? "choices-stacked" : "";
}

function choiceExplanationRows(
  q: Question, choiceOrder: number[], correct: number | undefined, imageOnly: boolean, adminPreview = false,
) {
  const formatExplanation = (text: string) =>
    renderExplanationMarkdown(relabelExplanation(text, choiceOrder));
  return correct == null ? "" : choiceOrder
    .map((id, pos) => {
      const choice = q.choices.find((c) => c.id === id)!;
      const detail = choiceExplanation(q, choice);
      const diagramUrl = choice.diagram_key
        ? choiceDiagramUrl(q.id, id, choice.diagram_key)
        : undefined;
      if (!detail && !diagramUrl) return "";
      return `<li class="choice-explanation${id === correct ? " correct" : ""}">
        <span class="choice-explanation-label">${labels[pos]}</span>
        <div>
        <div class="choice-explanation-header"><p class="choice-explanation-quote">${renderQuestionBodyMarkdown(imageOnly ? choice.body.replaceAll("\u0332", "") : choice.body)}</p>
        ${id === correct ? '<strong class="choice-explanation-result">正解</strong>' : ""}</div>
        <div class="choice-explanation-detail">${formatExplanation(detail)}</div>
        ${diagramUrl ? `<figure class="choice-explanation-figure">
          ${imageFrameHtml(`<img data-diagram-url="${esc(diagramUrl)}" alt="${esc(choice.body + "の解説図")}" decoding="async">`)}
          <figcaption>${esc(choice.body + "の解説図")}</figcaption>
        </figure>` : ""}</div>
      </li>`;
    })
    .join("");
}

function officialQuestionPage(_q: Question): string | undefined {
  return undefined;
}

function questionBodyMarkup(q: Question, className: string, imageOnly: boolean) {
  if (q.id === "DMQ-0079") {
    const [body, dependencies] = q.body.split(/\n\s*(?=〔関数従属性〕)/u, 2);
    return `<p class="${className}">${renderQuestionBodyMarkdown(body.trimEnd())}</p>${dependencies ? `<p class="question-transcript">${renderQuestionBodyMarkdown(dependencies)}</p>` : ""}`;
  }
  return `<p class="${className}${imageOnly ? " question-transcript" : ""}">${renderQuestionBodyMarkdown(q.body)}</p>`;
}

function renderCompleted(ex: Exercise, elapsedSeconds: number | null) {
  setPageMeta(
    "演習結果｜デタマネ",
    "科目A演習の正答率・所要時間・分野別内訳と間違えた問題の一覧を確認できます。",
  );
  const summary = summarizeExerciseResult(ex, categories);
  const accuracyText =
    summary.answeredCount > 0 ? `${summary.accuracyPercent}%` : "—";
  const scoreText =
    summary.answeredCount === summary.totalCount
      ? `${summary.correctCount}問正解 / ${summary.totalCount}問`
      : `${summary.correctCount}問正解 / 解答${summary.answeredCount}問（全${summary.totalCount}問中）`;
  const elapsedText =
    elapsedSeconds != null ? formatDurationJapanese(elapsedSeconds) : null;
  const conditionParts: string[] = [];
  if (ex.localOnly) {
    conditionParts.push(`科目A・間違えた問題の復習・${ex.items.length}問`);
  } else {
    const cond = lastExerciseConditions;
    const catLabel =
      !cond || cond.allCategories
        ? "全分野"
        : `${cond.selectedCategoryCount}分野`;
    conditionParts.push(`科目A・${catLabel}・${summary.totalCount}問`);
  }
  if (elapsedText) {
    conditionParts.push(`所要時間：${elapsedText}`);
  }
  const wrongSummaryText = formatWrongSummaryMessage(
    summary.wrongItems,
    summary.answeredCount,
  );
  const categoryRows = summary.byCategory
    .map((c) => {
      if (c.answered === 0) {
        return `<li class="completed-category-item is-unanswered">
          <div class="completed-category-row">
            <span class="completed-category-name">${esc(c.categoryName)}</span>
            <span class="completed-category-metrics">
              <span class="completed-category-unanswered">未解答</span>
              <span class="completed-category-fraction">0/${c.total}</span>
            </span>
          </div>
          <div class="completed-category-bar" aria-hidden="true"><span class="completed-category-bar-fill" style="width:0%"></span></div>
        </li>`;
      }
      const rate = Math.round((c.correct / c.answered) * 100);
      const isWeak = rate < 60;
      const stateClass = isWeak ? " is-weak" : rate >= 80 ? " is-strong" : "";
      return `<li class="completed-category-item${stateClass}">
        <div class="completed-category-row">
          <span class="completed-category-name">${esc(c.categoryName)}${isWeak ? '<span class="review-tag">要復習</span>' : ""}</span>
          <span class="completed-category-metrics">
            <strong class="completed-category-rate">${rate}%</strong>
            <span class="completed-category-fraction">${c.correct}/${c.answered}</span>
          </span>
        </div>
        <div class="completed-category-bar" aria-hidden="true"><span class="completed-category-bar-fill" style="width:${rate}%"></span></div>
      </li>`;
    })
    .join("");
  const wrongRows = summary.wrongItems
    .map(
      (w) => `<li class="completed-wrong-item">
        <div class="completed-wrong-head">
          <span class="completed-wrong-num">問 ${w.itemIndex + 1}</span>
          <span class="muted small">${esc(w.categoryName)}</span>
        </div>
        <p class="completed-wrong-body">${esc(w.bodyExcerpt)}</p>
        <dl class="completed-wrong-answers">
          <div><dt>自分の解答</dt><dd class="is-wrong"><span class="completed-choice-label">${esc(w.selectedLabel)}</span>${esc(w.selectedBody)}</dd></div>
          <div><dt>正解</dt><dd class="is-correct"><span class="completed-choice-label">${esc(w.correctLabel)}</span>${esc(w.correctBody)}</dd></div>
        </dl>
      </li>`,
    )
    .join("");
  const wrongSection =
    summary.wrongItems.length > 0
      ? `<section class="completed-section"><h2>間違えた問題一覧（${summary.wrongItems.length}問）</h2><ul class="completed-wrong-list">${wrongRows}</ul></section>`
      : "";
  render(
    `<section class="card completed">
      <div class="completed-header">
        <h1 class="page-title">結果</h1>
        <p class="completed-meta">${esc(conditionParts.join(" ｜ "))}</p>
        <div class="completed-score-summary">
          <strong class="completed-accuracy">${esc(accuracyText)}</strong>
          <span class="completed-score">${esc(scoreText)}</span>
        </div>
        <p class="completed-wrong-summary">${esc(wrongSummaryText)}</p>
      </div>
      ${categoryRows ? `<section class="completed-section"><h2>分野別内訳</h2><ul class="completed-category-list">${categoryRows}</ul></section>` : ""}
      ${wrongSection}
      <div class="completed-actions">
        ${summary.wrongItems.length > 0 ? button("間違えた問題を見直す", "retry-wrong") : ""}
        ${button("新しい演習へ", "finish", summary.wrongItems.length > 0)}
        ${session ? '<a href="#history">学習履歴を見る</a>' : ""}
      </div>
    </section>`,
    {
      breadcrumb: [
        { label: "トップ", href: "#" },
        { label: "科目A演習問題", href: "#kamoku-a" },
        { label: "結果" },
      ],
    },
  );
  scrollToPageTop();
}

function showQuestion() {
  if (!exercise) {
    practice();
    return;
  }
  const item = current();
  if (!item) {
    const elapsed = finalizeExerciseElapsed();
    savePracticeResult(exercise, elapsed);
    if (location.hash.slice(1).split("?")[0] !== "practice-result") {
      location.hash = "practice-result";
      return;
    }
    renderCompleted(exercise, elapsed);
    return;
  }
  const q = item.question,
    answer = item.answer;
  const edited = session && admin ? editedExerciseQuestions.get(item) : undefined;
  const resultVisible = Boolean(answer || revealed);
  const explanation = resultVisible ? edited?.explanation ?? answer?.explanation ?? revealed?.explanation : undefined;
  const correct = resultVisible ? edited?.correct ?? answer?.correct_choice ?? revealed?.correct : undefined;
  const answerKeyChanged = answer && correct !== answer.correct_choice;
  const resultClass = answer && !answerKeyChanged ? (answer.correct ? " correct" : " incorrect") : "";
  const resultHeading = answerKeyChanged ? "編集後の正解・解説"
    : answer ? (answer.correct ? "正解です" : "不正解です") : "正解・解説";
  const publicId = q.public_id ?? questions.find(({ id }) => id === q.id)?.public_id;
  const canEdit = Boolean(session && admin);
  const showPublicId = Boolean(publicId && (canEdit || new URLSearchParams(location.search).get("debug") === "1"));
  const assessment = questionLikelihood[q.id];
  const categoryPath: Category[] = [];
  const seenCategories = new Set<string>();
  let category = categories.find(({ id }) => id === q.category_id);
  while (category && !seenCategories.has(category.id)) {
    categoryPath.unshift(category);
    seenCategories.add(category.id);
    const parentId = category.parent_id;
    category = categories.find(({ id }) => id === parentId);
  }
  const eliminated = eliminatedChoices.get(item) ?? new Set<number>();
  eliminatedChoices.set(item, eliminated);
  const locked = Boolean(answer || pending);
  const reconstructionNote = /[（(](問題文・選択肢を再構成)[）)]\s*$/u.exec(q.source);
  const source = (reconstructionNote ? q.source.slice(0, reconstructionNote.index) : q.source)
    .replace(/(^|[／/])\s*出典\s*[：:]\s*/gu, "$1")
    .replace(/\s*[（(](?:2026年6月公開。)?(?:句読点|読点)を統一。解説は独自作成[）)]/gu, "")
    .replace(/。表を項目一覧にテキスト化\s*$/u, "")
    .replace(/。\s*学習範囲の根拠[：:][^\r\n]*$/u, "")
    .trim();
  const officialPage = officialQuestionPage(q);
  const imageOnly = Boolean(officialPage);
  const choiceOrder = imageOnly ? [1, 2, 3, 4] : item.choice_order;
  const history = item.answer_history ?? (item.previous_correct == null ? [] : [item.previous_correct]);
  const historyIcons = session && history.length
    ? `<span class="answer-history" role="group" aria-label="過去の回答">${history.map((isCorrect, i) => {
        const label = `${i + 1}件目は${isCorrect ? "正解" : "誤答"}`;
        return `<span class="previous-answer ${isCorrect ? "correct" : "incorrect"}" role="img" aria-label="${label}" title="${label}">${isCorrect ? "✓" : "×"}</span>`;
      }).join("")}</span>`
    : "";
  const formatExplanation = (text: string) =>
    renderExplanationMarkdown(relabelExplanation(text, choiceOrder));
  const choiceExplanations = choiceExplanationRows(q, choiceOrder, correct, imageOnly);
  const difficultyText = q.difficulty_level ? difficultyLabels[q.difficulty_level] : null;
  const difficultyDetail = difficultyText
    ? `<strong>${esc(difficultyText)}</strong>${q.difficulty_reason ? `｜${esc(q.difficulty_reason)}` : ""}`
    : "未評価";
  const isLast = index === exercise!.items.length - 1;
  const hasNextAction = Boolean(answer || revealed);
  const showPrimaryFinish = Boolean(hasNextAction && isLast);
  const isGuestOrLocal = !session || Boolean(exercise!.localOnly);
  const totalItems = exercise!.items.length;
  const majorCategoryName = categoryPath[0]?.name ?? "";
  setPageMeta(
    `科目A 問${index + 1}/${totalItems}｜デタマネ`,
    "IPAデータマネジメント試験 科目Aの演習問題と解説。",
  );
  render(
    `<section class="card question">
      <div class="question-meta"><p class="question-breadcrumb" role="navigation" aria-label="出題条件"><a href="#practice" data-action="conditions">出題条件</a> <span class="breadcrumb-separator">›</span> <span>${esc(formatExerciseConditions(exercise!))}</span></p></div>
      <div class="question-top-bar">
        <div class="question-heading">
          <h1 class="question-number">問 ${index + 1} / ${totalItems}</h1>
          ${majorCategoryName ? `<span class="question-category-name">${esc(majorCategoryName)}</span>` : ""}
          ${historyIcons}
        </div>
      </div>
      <div class="question-title-row">
        <p class="question-source">${esc(source || q.title)}</p>
        ${showPublicId || canEdit ? `<div class="question-title-aside">${showPublicId ? `<p class="question-public-id"><code>${esc(publicId)}</code></p>` : ""}${canEdit ? '<button type="button" class="question-edit-control" data-edit-exercise="body">問題を編集</button>' : ""}</div>` : ""}
      </div>
      <div class="question-heading-tools">
        ${underlineToggle}
        ${whiteboardToggle}
        <details class="question-likelihood"><summary>AI判定難易度（クリックして表示）</summary><p>${difficultyDetail}</p></details>
      </div>
      ${underlineApply}
      ${questionBodyMarkup(q, "question-body", imageOnly)}
      ${imageOnly ? `<figure class="question-figure">${imageFrameHtml(`<img class="question-image" src="${esc(officialPage)}" alt="${q.id === "DMQ-0079" ? "公式冊子の関数従属性と選択肢" : "公式冊子の問題と選択肢"}" decoding="async">`)}</figure>` : q.asset_key ? `<figure class="question-figure">${imageFrameHtml(`<img class="question-image" id="exercise-question-image" ${canEdit && q.published === false ? "" : `src="${esc(questionImageUrl(q))}"`} alt="問題の図表" decoding="async">`)}</figure>` : ""}
      <div class="choices ${choiceLayout(q, imageOnly)}">${choiceOrder
      .map((id, pos) => {
        const c = q.choices.find((v) => v.id === id)!;
        const excluded = eliminated.has(id);
        const isCorrectChoice = correct === id;
        const isSelectedWrong = answer?.selected === id && correct !== id;
        const result = isCorrectChoice ? "正解" : isSelectedWrong ? "不正解" : "";
        const resultClassName = isCorrectChoice ? " is-correct" : isSelectedWrong ? " is-incorrect" : "";
        return `<div class="choice${isCorrectChoice ? " correct" : ""}${answer?.selected === id ? " selected" : ""}${isSelectedWrong ? " is-wrong" : ""}">
          <button type="button" class="choice-label" data-choice="${id}" ${imageOnly ? `aria-label="${labels[pos]}、${esc(c.body.replaceAll("\u0332", ""))}"` : `aria-labelledby="choice-label-${id} choice-text-${id}"`} id="choice-label-${id}" ${locked || excluded ? "disabled" : ""}>${labels[pos]}</button>
          ${imageOnly ? "" : `<button type="button" class="choice-text" data-eliminate="${id}" id="choice-text-${id}" aria-pressed="${excluded}" ${locked ? "disabled" : ""}>${renderQuestionBodyMarkdown(c.body)}</button>`}
          ${result ? `<span class="choice-result${resultClassName}">${result}</span>` : ""}
        </div>`;
      })
      .join(
        "",
      )}</div>${!answer ? '<p class="muted question-choice-hint">記号を押すと回答が確定します（即採点）。' + (imageOnly ? '' : '選択肢の文を押すと除外・解除できます。') + '</p>' : ""}${pending ? `<div role="alert" class="notice">回答が保存されていません。接続を確認して再試行してください。${button("同じ回答を再送する", "retry", true)}</div>` : ""}${
      resultVisible && (explanation || choiceExplanations || canEdit)
        ? `<section class="explanation${resultClass}"><div class="question-edit-heading"><h2>解説</h2>${canEdit ? '<button type="button" class="question-edit-control" data-edit-exercise="explanation">解説を編集</button>' : ""}</div><p class="explanation-verdict">${esc(resultHeading)}（正解：${labels[choiceOrder.indexOf(correct!)]}）</p>${categoryPath.length ? `<p class="small muted">分類：${categoryPath.map(({ name }) => esc(name)).join(" › ")}</p>` : ""}${explanation ? `<div class="explanation-body">${formatExplanation(explanation)}</div>` : ""}${choiceExplanations ? `<h3 class="choice-explanations-title">選択肢ごとの解説</h3><ul class="choice-explanations">${choiceExplanations}</ul>` : ""}${reconstructionNote ? `<p class="small muted">${esc(reconstructionNote[1])}</p>` : ""}${answer && !session ? '<p class="small muted">ゲストの回答は保存していません。</p>' : ""}</section>`
        : ""
    }${session && q.origin === "ai_original" && explanation ? `<div class="rating" data-rating-question="${esc(q.id)}"><span id="rating-label">このAI問題を評価</span><div class="rating-stars" role="group" aria-labelledby="rating-label">${[1, 2, 3, 4, 5].map((n) => `<button type="button" class="rating-star" data-rating="${n}" aria-label="${n}点" aria-pressed="false">☆</button>`).join("")}</div><span class="small" id="rating-status" role="status" aria-live="polite"></span></div>` : ""}<div class="actions question-actions${hasNextAction ? " is-sticky" : ""}">${!answer && !revealed ? button("先に正答・解説を見る", "reveal", true) : ""}${!isGuestOrLocal ? `<div class="question-exit-actions">${button("中断して保存", "suspend", true)}</div>` : !showPrimaryFinish ? `<div class="question-exit-actions">${button("演習を終了", "end-exercise", true)}</div>` : ""}${hasNextAction ? `<a class="button question-next-cta" href="#practice" data-action="next">${isLast ? "演習を終了" : "次の問題へ"}</a>` : ""}</div>${canEdit ? '<dialog id="exercise-editor" aria-labelledby="exercise-editor-title"><div class="question-edit-heading"><h2 id="exercise-editor-title">出題内容を編集</h2><button type="button" class="secondary" data-close-exercise-editor>閉じる</button></div><div class="exercise-editor-content"></div></dialog>' : ""}</section>`,
    {
      breadcrumb: [
        { label: "トップ", href: "#" },
        { label: "科目A演習問題", href: "#kamoku-a" },
        { label: "問題演習" },
      ],
      wide: true,
    },
  );
  const questionPanel = document.querySelector<HTMLElement>(".question")!;
  bindQuestionUnderlines(questionPanel, item);
  bindWhiteboard(questionPanel);
  document.querySelectorAll<HTMLImageElement>("[data-diagram-url]").forEach((image) => {
    void loadAdminImageUrl(image, image.dataset.diagramUrl!);
  });
  if (canEdit) {
    if (q.asset_key && q.published === false) void loadAdminImage(q, "#exercise-question-image");
    document.querySelectorAll<HTMLButtonElement>("[data-edit-exercise]").forEach((control) => {
      control.onclick = () => void openExerciseEditor(item, control.dataset.editExercise === "explanation" ? "explanation" : "body");
    });
  }
  if (session && q.origin === "ai_original" && explanation) bindRating(q);
  document.querySelectorAll<HTMLButtonElement>("[data-eliminate]").forEach((text) => {
    const id = Number(text.dataset.eliminate);
    const choice = document.querySelector<HTMLButtonElement>(`[data-choice="${id}"]`)!;
    text.onclick = () => {
      if (busy && pending) return;
      if (eliminated.has(id)) eliminated.delete(id);
      else eliminated.add(id);
      const excluded = eliminated.has(id);
      text.setAttribute("aria-pressed", String(excluded));
      choice.disabled = excluded;
    };
  });
  document
    .querySelectorAll<HTMLButtonElement>("[data-choice]")
    .forEach((b) => (b.onclick = () => void submit(Number(b.dataset.choice))));
}
function bindRating(q: Question) {
  const ratingUserId = session!.user.id;
  const key = `${ratingUserId}:${q.id}`;
  let state = ratingStates.get(key);
  if (!state) {
    const saved = q.my_rating ?? revealed?.my_rating ?? 0;
    state = { value: saved, saved, saving: false };
    ratingStates.set(key, state);
  }
  const rating = state;
  const paint = (status: string) => {
    const root = document.querySelector<HTMLElement>("[data-rating-question]");
    if (
      !root ||
      root.dataset.ratingQuestion !== q.id ||
      session?.user.id + ":" + q.id !== key
    )
      return;
    root
      .querySelectorAll<HTMLButtonElement>("[data-rating]")
      .forEach((button) => {
        const n = Number(button.dataset.rating);
        button.textContent = n <= rating.value ? "★" : "☆";
        button.setAttribute("aria-pressed", String(n === rating.value));
        button.classList.toggle("filled", n <= rating.value);
      });
    root.querySelector("#rating-status")!.textContent = status;
  };
  paint(
    rating.saving
      ? "保存中…"
      : rating.value !== rating.saved
        ? "未保存です。星を押すと再試行できます。"
        : rating.saved
          ? `${rating.saved}点で評価済み（変更できます）`
          : "星を押すと保存します",
  );
  document
    .querySelectorAll<HTMLButtonElement>("[data-rating]")
    .forEach((button) => {
      button.onclick = async () => {
        rating.value = Number(button.dataset.rating);
        paint("保存中…");
        if (rating.saving) return;
        rating.saving = true;
        try {
          // 連打は直列保存し、最後に選んだ点数が最後に確定する。
          while (rating.saved !== rating.value) {
            if (session?.user.id !== ratingUserId) return;
            const stars = rating.value;
            await request("rate_question", { question_id: q.id, stars });
            rating.saved = stars;
            q.my_rating = stars;
          }
          paint(`${rating.saved}点で保存しました（変更できます）`);
        } catch {
          paint("保存できませんでした。星を押すと再試行できます。");
        } finally {
          rating.saving = false;
        }
      };
    });
}
async function submit(selected: number) {
  const item = current();
  if (!item || item.answer || busy) return;
  busy = true;
  pending = { item: item.id, selected };
  const questionPanel = document.querySelector(".question");
  const loading = document.createElement("div");
  loading.className = "answer-loading";
  loading.setAttribute("role", "status");
  loading.setAttribute("aria-label", "回答を処理中");
  questionPanel?.append(loading);
  try {
    if (session && !exercise?.localOnly)
      item.answer = await request<NonNullable<ExerciseItem["answer"]>>(
        "submit_answer",
        { item_id: item.id, selected_choice: selected },
      );
    else {
      const q = configured
        ? await request<Question>("reveal_question", {
            question_id: item.question.id,
          })
        : item.question;
      item.answer = {
        selected,
        correct: q.correct === selected,
        correct_choice: q.correct!,
        explanation: q.explanation!,
      };
    }
    pending = null;
    notice = "";
  } catch (error) {
    notice = message(error);
  } finally {
    busy = false;
    loading.remove();
    if (questionPanel?.isConnected && current() === item) showQuestion();
  }
}
type QuestionHistoryItem = {
  question_id: string;
  title: string | null;
  category_id: string | null;
  published: boolean;
  answered_count: number;
  correct_count: number;
  latest_correct: boolean;
  latest_answered_at: string;
  results: boolean[];
};

async function buildHistoryMarkup(includeQuestions = false) {
  const categoryFilter = historyCategory
    ? categories
        .filter((c) => includesCategory(c.id, [historyCategory], categories))
        .map((c) => c.id)
    : [];
  const data = await request<{
    answers: { title: string; correct: boolean; answered_at: string; previous_results?: boolean[] }[];
    summary: { category_id: string; answered: number; correct: number }[];
  }>(historyCategory ? "history_by_category" : "history", {
    page_number: page,
    ...(historyCategory ? { category_ids: categoryFilter } : {}),
  });
  const questionHistory = includeQuestions && historyCategory
    ? (await request<QuestionHistoryItem[]>("question_history", {
        category_ids: categoryFilter,
      }).catch(() => [] as QuestionHistoryItem[])).filter((item) => item.published)
    : [];
  const summary = categories
    .filter((c) => c.level === 1)
    .map((category) => {
      const totals = data.summary
        .filter((s) =>
          includesCategory(s.category_id, [category.id], categories),
        )
        .reduce(
          (sum, s) => ({
            answered: sum.answered + s.answered,
            correct: sum.correct + s.correct,
          }),
          { answered: 0, correct: 0 },
        );
      return { category_id: category.id, ...totals };
    })
    .filter((s) => s.answered > 0);
  const total = summary.reduce(
    (sum, row) => ({ correct: sum.correct + row.correct, answered: sum.answered + row.answered }),
    { correct: 0, answered: 0 },
  );
  const accuracy = ({ correct, answered }: { correct: number; answered: number }) =>
    answered ? `${((correct / answered) * 100).toLocaleString("ja-JP", { maximumFractionDigits: 1 })}%` : "—";
  const resultIcon = (correct: boolean, label: string) =>
    `<span class="previous-answer ${correct ? "correct" : "incorrect"}" role="img" aria-label="${label}" title="${label}">${correct ? "✓" : "×"}</span>`;
  const selectedSummary = summary.find(({ category_id }) => category_id === historyCategory);
  const questionSection = includeQuestions && selectedSummary
    ? `<section class="card history-questions" id="answer-history">
    <div class="history-detail-heading">
      <h2>${esc(categories.find((c) => c.id === historyCategory)?.name ?? historyCategory)}の問題一覧</h2>
      <span class="small muted">${questionHistory.length}問（正解率 ${accuracy(selectedSummary)}）</span>
    </div>
    ${questionHistory.length ? questionHistory.map((item) => `<div class="history-row question-history-row">
        <span class="question-history-title">${esc(item.title ?? "")}</span>
        <div class="question-history-actions">
          <span class="history-result-icons" role="group" aria-label="過去の回答履歴（古い順）">${(item.results ?? []).map((c, i) => resultIcon(c, `${i + 1}回目：${c ? "正解" : "不正解"}`)).join("")}</span>
          <span class="small muted question-history-count">${item.correct_count}/${item.answered_count}</span>
          <button type="button" class="secondary small-button question-challenge-btn" data-challenge-question="${esc(item.question_id)}">1問チャレンジ</button>
        </div>
      </div>`).join("") : "<p class=\"small muted\">公開中の回答済み問題はありません。</p>"}
  </section>`
    : "";

  const summarySection = `<section class="card history-summary"><h2>大分類別の学習状況</h2><p class="small muted">大分類を選ぶと、その分野の問題一覧と回答履歴を表示します。</p><div class="history-table-scroll"><table class="history-table"><thead><tr><th scope="col">大分類</th><th scope="col">正解数</th><th scope="col">回答数</th><th scope="col">正解率</th></tr></thead><tbody>${summary.map((s) => `<tr class="${historyCategory === s.category_id ? "selected" : ""}"><th scope="row"><button type="button" class="history-category" data-history-category="${esc(s.category_id)}" aria-pressed="${historyCategory === s.category_id}">${esc(categories.find((c) => c.id === s.category_id)?.name ?? s.category_id)}</button> <span class="history-question-count muted">（${publishedQuestionCount(s.category_id)}）</span></th><td>${s.correct}</td><td>${s.answered}</td><td>${accuracy(s)}</td></tr>`).join("")}</tbody><tfoot><tr><th scope="row">合計</th><td>${total.correct}</td><td>${total.answered}</td><td>${accuracy(total)}</td></tr></tfoot></table></div>${summary.length ? "" : "<p>まだ回答履歴がありません。</p>"}</section>`;

  const detailSection = !includeQuestions && selectedSummary ? `<section class="card" id="answer-history"><div class="history-detail-heading"><h2>回答履歴：${esc(categories.find((c) => c.id === historyCategory)?.name ?? historyCategory)}</h2><span class="small">正解率 <strong>${accuracy(selectedSummary)}</strong>（${selectedSummary.correct} / ${selectedSummary.answered}件）</span></div>${data.answers.length ? data.answers.map((a) => `<div class="history-row"><span>${esc(a.title ?? "非公開の問題")}</span><span class="history-result-icons">${(a.previous_results ?? []).length ? `<span class="history-past-results" role="group" aria-label="同じ問題の過去の回答（新しい順）">${a.previous_results!.map((correct, i) => resultIcon(correct, `過去${i + 1}件目：${correct ? "正解" : "不正解"}`)).join("")}</span>` : ""}${resultIcon(a.correct, a.correct ? "今回：正解" : "今回：不正解")}</span><time datetime="${esc(a.answered_at)}">${esc(timestamp.format(new Date(a.answered_at)))}</time></div>`).join("") : "<p>該当する回答履歴がありません。</p>"}<div class="actions">${page ? button("前の50件", "history-prev", true) : ""}${data.answers.length === 50 ? button("次の50件", "history-next", true) : ""}</div></section>` : "";

  return summarySection + questionSection + detailSection;
}

function bindHistoryEvents(reload: () => Promise<void>) {
  document
    .querySelectorAll<HTMLButtonElement>("[data-history-category]")
    .forEach((btn) => {
      btn.onclick = () =>
        void guard(async () => {
          const next = btn.dataset.historyCategory ?? "";
          historyCategory = historyCategory === next ? "" : next;
          page = 0;
          await reload();
          if (historyCategory) {
            document
              .querySelector("#answer-history")
              ?.scrollIntoView({ behavior: "smooth", block: "start" });
          }
        });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-challenge-question]")
    .forEach((btn) => {
      btn.onclick = () =>
        void guard(async () => {
          if (busy) return;
          const qid = btn.dataset.challengeQuestion!;
          busy = true;
          try {
            if (!questions.length) await load();
            exercise = await request<Exercise>("start_single_question", {
              target_question_id: qid,
              shuffle_choices: shuffle,
              replace_existing: true,
            });
            const totalLeafCategories = categories.filter((c) => c.level === 3).length;
    saveExerciseConditions({
      origins: [...selectedOrigins],
      selectedCategoryCount: selectedCategories.length,
      allCategories:
        selectedCategories.length === 0 ||
        (totalLeafCategories > 0 && selectedCategories.length >= totalLeafCategories),
      shuffle,
      randomOrder,
      wrong,
      count,
    });
    index = 0;
            revealed = null;
            pending = null;
            notice = "";
            clearPracticeResult();
            resetExerciseTimer(true);
            if (location.hash.slice(1).split("?")[0] === "practice-result") {
              window.history.pushState(null, "", "#practice");
            }
            showQuestion();
          } finally {
            busy = false;
          }
        });
    });
}

async function history() {
  if (!session) {
    location.hash = "login";
    return;
  }
  const kamokuBCtx = {
    render,
    isAdmin: () => admin,
    isLoggedIn: () => Boolean(session),
    isConfigured: () => configured,
    request,
  };
  const tabs = `<div class="b-setup-tabs b-history-subject-tabs" role="tablist" aria-label="履歴の科目切替">
    <button type="button" role="tab" class="b-setup-tab${historySubject === "a" ? " active" : ""}" data-history-subject="a" aria-selected="${historySubject === "a"}">科目A</button>
    <button type="button" role="tab" class="b-setup-tab${historySubject === "b" ? " active" : ""}" data-history-subject="b" aria-selected="${historySubject === "b"}">科目B（有料問題）</button>
  </div>`;
  const sections =
    historySubject === "b"
      ? await buildKamokuBHistoryMarkup(kamokuBCtx)
      : await buildHistoryMarkup();
  render(
    `<div class="section-heading"><h1>学習履歴</h1><p class="muted">自分の回答と、分野別の理解度を確認できます。</p></div>${tabs}${sections}`,
  );
  document
    .querySelectorAll<HTMLButtonElement>("[data-history-subject]")
    .forEach((btn) => {
      btn.onclick = () => {
        historySubject = btn.dataset.historySubject === "b" ? "b" : "a";
        void guard(history);
      };
    });
  if (historySubject === "a") {
    bindHistoryEvents(history);
  } else {
    document
      .querySelectorAll<HTMLButtonElement>("[data-b-history-retry]")
      .forEach((btn) => {
        btn.onclick = () =>
          void guard(async () => {
            const caseId = btn.dataset.bHistoryRetry!;
            location.hash = "b-practice";
            await startKamokuBSingleCase(caseId, kamokuBCtx);
          });
      });
  }
}
const timestamp = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

type AdminReviewStatus = "unreviewed" | "approved" | "needs_fix" | "hold" | "stale";
type AdminReview = {
  status: AdminReviewStatus;
  note: string;
  reviewed_at: string | null;
  latest_note?: string | null;
};
type AdminDifficulty = {
  level: 1 | 2 | 3 | null;
  status: "ready" | "needs_review" | "stale" | "unassessed";
  reason: string | null;
  model: string | null;
  rubric_version: string | null;
  assessed_at: string | null;
};
type AdminQuestion = Question & {
  difficulty_assessment?: AdminDifficulty;
  review?: AdminReview;
  content_revision?: number;
  created_at?: string | null;
  updated_at?: string | null;
};

const reviewStatusLabels: Record<AdminReviewStatus, string> = {
  unreviewed: "未確認",
  approved: "確認OK",
  needs_fix: "要修正",
  hold: "保留",
  stale: "再確認",
};

function questionReviewStatus(q: AdminQuestion): AdminReviewStatus {
  return q.review?.status ?? "unreviewed";
}

function isReviewPending(q: AdminQuestion) {
  const status = questionReviewStatus(q);
  return status === "unreviewed" || status === "stale";
}

function publishBadgeMarkup(published?: boolean) {
  return `<span class="badge publish-badge ${published ? "is-published" : "is-unpublished"}">${published ? "公開" : "非公開"}</span>`;
}

function reviewBadgeMarkup(q: AdminQuestion) {
  const status = questionReviewStatus(q);
  return `<span class="badge review-badge review-${esc(status)}">${esc(reviewStatusLabels[status])}</span>`;
}

const difficultyLabels = { 1: "基礎", 2: "標準", 3: "応用" };
const difficultyStatuses = {
  ready: "採用済み",
  needs_review: "要レビュー",
  stale: "再評価待ち",
  unassessed: "未評価",
};

function adminDifficultyLabel(assessment?: AdminDifficulty) {
  const status = difficultyStatuses[assessment?.status ?? "unassessed"];
  return assessment?.level == null
    ? status
    : `${difficultyLabels[assessment.level]}（${status}）`;
}

function categoryTrail(categoryId: string) {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const names: string[] = [];
  let current = byId.get(categoryId);
  while (current) {
    names.unshift(current.name);
    current = current.parent_id ? byId.get(current.parent_id) : undefined;
  }
  return names;
}

function adminDifficultyDetails(assessment?: AdminDifficulty) {
  return `<section class="admin-difficulty">
    <h3>AI難易度評価</h3>
    <p><strong>${esc(adminDifficultyLabel(assessment))}</strong></p>
    ${assessment?.reason ? `<p class="preview-body">${esc(assessment.reason)}</p>` : ""}
    ${assessment?.assessed_at ? `<p class="small muted"><time datetime="${esc(assessment.assessed_at)}">${esc(timestamp.format(new Date(assessment.assessed_at)))}</time> ／ ${esc(assessment.model)} ／ 評価基準 ${esc(assessment.rubric_version)}</p>` : ""}
  </section>`;
}

async function adminView(previewId?: string) {
  if (!session || !admin) {
    render('<section class="card"><h1>管理者権限が必要です。</h1></section>');
    return;
  }
  const list = await request<AdminQuestion[]>("admin_questions");
  const majors = categories.filter((c) => c.level === 1);
  const countByLevel = (items: AdminQuestion[], level: 1 | 2 | 3) =>
    items.filter((q) => q.difficulty_assessment?.level === level).length;
  const categorySummaryRows = majors.map((c) => {
    const items = list.filter((q) =>
      includesCategory(q.category_id, [c.id], categories),
    );
    const publishedCount = items.filter((q) => q.published).length;
    const reviewCount = items.filter(
      (q) => q.difficulty_assessment?.status === "needs_review",
    ).length;
    const pendingCount = items.filter(isReviewPending).length;
    const needsFixCount = items.filter(
      (q) => questionReviewStatus(q) === "needs_fix",
    ).length;
    return {
      category: c,
      total: items.length,
      published: publishedCount,
      unpublished: items.length - publishedCount,
      needsReview: reviewCount,
      pendingReview: pendingCount,
      needsFix: needsFixCount,
      basic: countByLevel(items, 1),
      standard: countByLevel(items, 2),
      advanced: countByLevel(items, 3),
    };
  });
  const totalPublished = list.filter((q) => q.published).length;
  const totalNeedsReview = list.filter(
    (q) => q.difficulty_assessment?.status === "needs_review",
  ).length;
  const totalPendingReview = list.filter(isReviewPending).length;
  const totalApprovedReview = list.filter(
    (q) => questionReviewStatus(q) === "approved",
  ).length;
  const totalNeedsFix = list.filter(
    (q) => questionReviewStatus(q) === "needs_fix",
  ).length;
  const totalHoldReview = list.filter(
    (q) => questionReviewStatus(q) === "hold",
  ).length;
  const totalBasic = countByLevel(list, 1);
  const totalStandard = countByLevel(list, 2);
  const totalAdvanced = countByLevel(list, 3);
  const statusCellMarkup = (q: AdminQuestion) => {
    const note = q.review?.note || (questionReviewStatus(q) === "stale" ? q.review?.latest_note : "") || "";
    return `<div class="admin-status-badges">${publishBadgeMarkup(q.published)}${reviewBadgeMarkup(q)}${note ? `<span class="small muted admin-review-note-snippet" title="${esc(note)}">${esc(note)}</span>` : ""}</div>`;
  };
  render(
    `<div class="section-heading admin-section-heading"><h1>管理者メニュー</h1><p class="small muted">問題の内容を確認し、公開状態と品質検品を管理します。</p></div><section class="card"><div class="admin-category-filters"><label>大分類<select id="admin-major" aria-label="大分類"></select></label><label>中分類<select id="admin-middle" aria-label="中分類"></select></label><label>小分類<select id="admin-minor" aria-label="小分類"></select></label></div><label for="search">問題を検索</label><div class="admin-search-row"><div class="admin-search"><input id="search" value="${esc(adminFilters.term)}" placeholder="問題文・問題ID（UUID）で検索"><button type="button" id="admin-search-clear" class="secondary" aria-label="検索をクリア" ${adminFilters.term ? "" : "hidden"}>×</button></div><div class="admin-filter-checks"><label class="admin-check">検品<select id="admin-review-status" aria-label="検品状態"><option value="">すべて</option><option value="pending" ${adminFilters.reviewStatus === "pending" ? "selected" : ""}>未確認・再確認</option><option value="approved" ${adminFilters.reviewStatus === "approved" ? "selected" : ""}>確認OK</option><option value="needs_fix" ${adminFilters.reviewStatus === "needs_fix" ? "selected" : ""}>要修正</option><option value="hold" ${adminFilters.reviewStatus === "hold" ? "selected" : ""}>保留</option></select></label><label class="admin-check"><input type="checkbox" id="admin-ai-only" ${adminFilters.aiOnly ? "checked" : ""}>AI問題のみ</label><label class="admin-check"><input type="checkbox" id="admin-needs-review" ${adminFilters.needsReviewOnly ? "checked" : ""}>AI要レビュー</label><label class="admin-check"><input type="checkbox" id="admin-unpublished-only" ${adminFilters.unpublishedOnly ? "checked" : ""}>非公開</label></div></div><div class="admin-status-bar"><p id="admin-result-count" class="small muted" role="status"></p><div class="admin-status-actions"><span id="admin-review-progress" class="small muted">検品OK ${totalApprovedReview} ／ 未確認 ${totalPendingReview} ／ 要修正 ${totalNeedsFix} ／ 保留 ${totalHoldReview}</span><button type="button" id="admin-reset-filters" class="secondary small-button" hidden>分類別一覧に戻る</button><button type="button" id="admin-show-all" class="secondary small-button">すべて表示</button></div></div><section id="admin-category-summary" class="admin-summary-section"><h2 class="admin-summary-heading">分類別の登録状況</h2><div class="admin-table-scroll"><table class="history-table admin-summary-table"><thead><tr><th>大分類</th><th>登録</th><th>公開</th><th>非公開</th><th>未確認</th><th>要修正</th><th>AI要レビュー</th><th>基礎</th><th>標準</th><th>応用</th></tr></thead><tbody>${categorySummaryRows.map((row) => `<tr><td><button type="button" class="history-category" data-select-major="${esc(row.category.id)}">${esc(row.category.name)}</button></td><td>${row.total}</td><td>${row.published}</td><td>${row.unpublished}</td><td>${row.pendingReview}</td><td>${row.needsFix}</td><td>${row.needsReview}</td><td>${row.basic}</td><td>${row.standard}</td><td>${row.advanced}</td></tr>`).join("")}</tbody><tfoot><tr><td>合計</td><td>${list.length}</td><td>${totalPublished}</td><td>${list.length - totalPublished}</td><td>${totalPendingReview}</td><td>${totalNeedsFix}</td><td>${totalNeedsReview}</td><td>${totalBasic}</td><td>${totalStandard}</td><td>${totalAdvanced}</td></tr></tfoot></table></div></section><p id="admin-no-results" hidden>条件に合う問題がありません。</p><div id="admin-list" class="admin-table-scroll" hidden><table class="admin-table"><thead><tr><th>問題</th><th>分類</th><th>評価</th><th>状態</th><th>操作</th></tr></thead><tbody>${list.map((q) => {
      const trail = categoryTrail(q.category_id);
      return `<tr data-question-id="${esc(q.id)}" data-search="${esc([q.id, q.public_id, q.title, q.body, q.review?.note ?? ""].join(" "))}"><td><div class="admin-question-details">${q.public_id ? `<small class="admin-question-id muted">${esc(q.public_id)}</small>` : ""}<strong class="admin-question-title">${esc(q.title)}</strong><span class="admin-question-source small muted">${esc(q.source || "出典未設定")}</span></div></td><td class="admin-category-cell small">${esc(trail.join(" / ") || "未分類")}</td><td>${q.origin === "ai_original" ? `<div class="admin-question-metrics small"><span>AI難易度 ${esc(adminDifficultyLabel(q.difficulty_assessment))}</span><span class="muted">利用者評価 ${q.rating_average == null ? "未評価" : Number(q.rating_average).toFixed(1)} / ${q.rating_count ?? 0}件</span></div>` : '<span class="small muted">—</span>'}</td><td class="admin-status-cell">${statusCellMarkup(q)}</td><td><div class="admin-question-actions"><button type="button" data-preview="${esc(q.id)}" class="admin-text-action" aria-haspopup="dialog" aria-controls="admin-question-dialog">プレビュー</button><button type="button" data-edit="${esc(q.id)}" class="admin-text-action" aria-haspopup="dialog" aria-controls="admin-question-dialog">確認・編集</button></div></td></tr>`;
    }).join("")}</tbody></table></div></section><dialog id="admin-question-dialog" aria-labelledby="admin-question-dialog-title"><div class="question-edit-heading"><h2 id="admin-question-dialog-title" tabindex="-1"></h2><button type="button" class="secondary admin-dialog-close" data-close-admin-question aria-label="閉じる">×</button></div><div id="editor"></div></dialog>`,
    { wide: true },
  );
  const major = document.querySelector<HTMLSelectElement>("#admin-major")!;
  const middle = document.querySelector<HTMLSelectElement>("#admin-middle")!;
  const minor = document.querySelector<HTMLSelectElement>("#admin-minor")!;
  const populate = (
    select: HTMLSelectElement,
    values: Category[],
    selected: string,
  ) => {
    select.innerHTML =
      '<option value="">すべて</option>' +
      values
        .map((c) => {
          const total = list.filter((q) =>
            includesCategory(q.category_id, [c.id], categories),
          ).length;
          return `<option value="${esc(c.id)}" ${c.id === selected ? "selected" : ""}>${esc(c.name)}（${total}問）</option>`;
        })
        .join("");
  };
  const updateOptions = () => {
    populate(
      major,
      categories.filter((c) => c.level === 1),
      adminFilters.major,
    );
    populate(
      middle,
      categories.filter(
        (c) => c.level === 2 && c.parent_id === adminFilters.major,
      ),
      adminFilters.middle,
    );
    populate(
      minor,
      categories.filter(
        (c) => c.level === 3 && c.parent_id === adminFilters.middle,
      ),
      adminFilters.minor,
    );
    middle.disabled = !adminFilters.major;
    minor.disabled = !adminFilters.middle;
  };
  const byId = new Map(list.map((q) => [q.id, q]));
  const summarySection = document.querySelector<HTMLElement>("#admin-category-summary")!;
  const adminList = document.querySelector<HTMLElement>("#admin-list")!;
  const showAllButton = document.querySelector<HTMLButtonElement>("#admin-show-all")!;
  const resetFiltersButton = document.querySelector<HTMLButtonElement>("#admin-reset-filters")!;
  const aiOnlyCheck = document.querySelector<HTMLInputElement>("#admin-ai-only")!;
  const needsReviewCheck = document.querySelector<HTMLInputElement>("#admin-needs-review")!;
  const unpublishedOnlyCheck = document.querySelector<HTMLInputElement>("#admin-unpublished-only")!;
  const reviewStatusSelect = document.querySelector<HTMLSelectElement>("#admin-review-status")!;
  let visibleIds: string[] = [];
  const refreshAdminRow = (q: AdminQuestion) => {
    const row = document.querySelector<HTMLElement>(`#admin-list [data-question-id="${CSS.escape(q.id)}"]`);
    if (row) {
      row.dataset.search = [q.id, q.public_id, q.title, q.body, q.review?.note ?? ""].join(" ");
      const titleEl = row.querySelector<HTMLElement>(".admin-question-title");
      if (titleEl) titleEl.textContent = q.title;
      const sourceEl = row.querySelector<HTMLElement>(".admin-question-source");
      if (sourceEl) sourceEl.textContent = q.source || "出典未設定";
      const categoryEl = row.querySelector<HTMLElement>(".admin-category-cell");
      if (categoryEl) categoryEl.textContent = categoryTrail(q.category_id).join(" / ") || "未分類";
      const cell = row.querySelector<HTMLElement>(".admin-status-cell");
      if (cell) cell.innerHTML = statusCellMarkup(q);
    }
    const progress = document.querySelector<HTMLElement>("#admin-review-progress");
    if (progress) {
      const ok = list.filter((item) => questionReviewStatus(item) === "approved").length;
      const pendingCount = list.filter(isReviewPending).length;
      const fix = list.filter((item) => questionReviewStatus(item) === "needs_fix").length;
      const hold = list.filter((item) => questionReviewStatus(item) === "hold").length;
      progress.textContent = `検品OK ${ok} ／ 未確認 ${pendingCount} ／ 要修正 ${fix} ／ 保留 ${hold}`;
    }
  };
  const refreshSingleQuestion = async (questionId: string) => {
    const latest = await request<AdminQuestion>("admin_question", { question_id: questionId });
    byId.set(latest.id, latest);
    const listIndex = list.findIndex((item) => item.id === latest.id);
    if (listIndex >= 0) list[listIndex] = latest;
    refreshAdminRow(latest);
    return latest;
  };
  const matchesReviewStatus = (q: AdminQuestion) => {
    if (!adminFilters.reviewStatus) return true;
    if (adminFilters.reviewStatus === "pending") return isReviewPending(q);
    return questionReviewStatus(q) === adminFilters.reviewStatus;
  };
  const applyFilters = () => {
    const selected =
      adminFilters.minor || adminFilters.middle || adminFilters.major;
    const term = adminFilters.term
      .trim()
      .normalize("NFKC")
      .toLocaleLowerCase("ja");
    const active = Boolean(
      selected ||
      term ||
      adminFilters.showAll ||
      adminFilters.aiOnly ||
      adminFilters.needsReviewOnly ||
      adminFilters.unpublishedOnly ||
      adminFilters.reviewStatus,
    );
    summarySection.hidden = active;
    showAllButton.hidden = active;
    resetFiltersButton.hidden = !active;
    if (!active) {
      visibleIds = [];
      adminList.hidden = true;
      document.querySelector<HTMLElement>("#admin-no-results")!.hidden = true;
      document.querySelector("#admin-result-count")!.textContent =
        `登録 ${list.length}問（大分類を選ぶか、問題文・問題IDで検索すると問題一覧を表示します）`;
      return;
    }
    let visible = 0;
    visibleIds = [];
    document
      .querySelectorAll<HTMLElement>("#admin-list [data-question-id]")
      .forEach((row) => {
        const q = byId.get(row.dataset.questionId!)!;
        const matches =
          (!selected ||
            includesCategory(q.category_id, [selected], categories)) &&
          (!adminFilters.aiOnly || q.origin === "ai_original") &&
          (!adminFilters.needsReviewOnly ||
            q.difficulty_assessment?.status === "needs_review") &&
          (!adminFilters.unpublishedOnly || !q.published) &&
          matchesReviewStatus(q) &&
          row.dataset
            .search!.normalize("NFKC")
            .toLocaleLowerCase("ja")
            .includes(term);
        row.hidden = !matches;
        if (matches) {
          visible++;
          visibleIds.push(q.id);
        }
      });
    adminList.hidden = visible === 0;
    document.querySelector("#admin-result-count")!.textContent =
      `${visible}問表示 ／ 登録 ${list.length}問`;
    document.querySelector<HTMLElement>("#admin-no-results")!.hidden =
      visible !== 0;
  };
  major.onchange = () => {
    adminFilters.major = major.value;
    adminFilters.middle = "";
    adminFilters.minor = "";
    adminFilters.showAll = false;
    updateOptions();
    applyFilters();
  };
  middle.onchange = () => {
    adminFilters.middle = middle.value;
    adminFilters.minor = "";
    adminFilters.showAll = false;
    updateOptions();
    applyFilters();
  };
  minor.onchange = () => {
    adminFilters.minor = minor.value;
    adminFilters.showAll = false;
    applyFilters();
  };
  document.querySelectorAll<HTMLButtonElement>("[data-select-major]").forEach((button) => {
    button.onclick = () => {
      adminFilters.major = button.dataset.selectMajor!;
      adminFilters.middle = "";
      adminFilters.minor = "";
      adminFilters.showAll = false;
      updateOptions();
      applyFilters();
    };
  });
  showAllButton.onclick = () => {
    adminFilters.showAll = true;
    applyFilters();
  };
  aiOnlyCheck.onchange = () => {
    adminFilters.aiOnly = aiOnlyCheck.checked;
    applyFilters();
  };
  needsReviewCheck.onchange = () => {
    adminFilters.needsReviewOnly = needsReviewCheck.checked;
    applyFilters();
  };
  unpublishedOnlyCheck.onchange = () => {
    adminFilters.unpublishedOnly = unpublishedOnlyCheck.checked;
    applyFilters();
  };
  reviewStatusSelect.onchange = () => {
    adminFilters.reviewStatus = reviewStatusSelect.value as typeof adminFilters.reviewStatus;
    applyFilters();
  };
  const search = document.querySelector<HTMLInputElement>("#search")!;
  const clearSearch = document.querySelector<HTMLButtonElement>("#admin-search-clear")!;
  resetFiltersButton.onclick = () => {
    adminFilters.major = "";
    adminFilters.middle = "";
    adminFilters.minor = "";
    adminFilters.term = "";
    adminFilters.showAll = false;
    adminFilters.aiOnly = false;
    adminFilters.needsReviewOnly = false;
    adminFilters.unpublishedOnly = false;
    adminFilters.reviewStatus = "";
    search.value = "";
    clearSearch.hidden = true;
    aiOnlyCheck.checked = false;
    needsReviewCheck.checked = false;
    unpublishedOnlyCheck.checked = false;
    reviewStatusSelect.value = "";
    updateOptions();
    applyFilters();
  };
  search.oninput = () => {
    adminFilters.term = search.value;
    if (search.value.trim()) adminFilters.showAll = false;
    clearSearch.hidden = !search.value;
    applyFilters();
  };
  clearSearch.onclick = () => {
    search.value = "";
    search.focus();
    search.dispatchEvent(new Event("input", { bubbles: true }));
  };
  updateOptions();
  applyFilters();
  const dialog = document.querySelector<HTMLDialogElement>("#admin-question-dialog")!;
  const title = dialog.querySelector<HTMLElement>("#admin-question-dialog-title")!;
  const editor = dialog.querySelector<HTMLElement>("#editor")!;
  const isSaving = () => editor.querySelector("form")?.getAttribute("aria-busy") === "true";

  dialog.querySelector<HTMLButtonElement>("[data-close-admin-question]")!.onclick = () => {
    if (!isSaving()) dialog.close();
  };
  dialog.oncancel = (event) => {
    if (isSaving()) event.preventDefault();
  };
  dialog.onclose = () => {
    if (dialog.open || !dialog.isConnected) return;
    releaseAdminImages();
    editor.replaceChildren();
  };

  const showDialog = () => {
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  };
  const edit = (question: Question) => {
    releaseAdminImages();
    title.textContent = "問題を編集";
    showQuestionEditor(editor, question, async () => {
      notice = "問題を保存しました。";
      await load();
      if (dialog.isConnected) await adminView(question.id);
    });
    showDialog();
    editor.querySelector<HTMLInputElement>('input[name="title"]')?.focus();
  };
  const preview = (
    question: AdminQuestion,
    afterSave = false,
    sequence?: string[],
    refreshedMessage?: string,
  ) => {
    const ids = sequence ?? (visibleIds.includes(question.id) ? visibleIds : [question.id]);
    const index = ids.indexOf(question.id);
    title.textContent = afterSave ? "保存後のプレビュー" : "問題のプレビュー";
    showQuestionPreview(
      editor,
      question,
      () => edit(question),
      afterSave,
      {
        index,
        total: ids.length,
        refreshedMessage,
        onRefresh: async () => {
          const latest = await refreshSingleQuestion(question.id);
          dialog.scrollTop = 0;
          preview(
            latest,
            false,
            ids,
            `最新の状態に更新しました（Rev.${latest.content_revision ?? 1}）`,
          );
        },
        onNavigate: (nextIndex) => {
          const next = byId.get(ids[nextIndex]);
          if (next) {
            dialog.scrollTop = 0;
            preview(next, false, ids);
          }
        },
        onSaveReview: async (payload, advance) => {
          const saved = await request<{
            question_id: string;
            published: boolean;
            review: AdminReview;
          }>("admin_save_question_review", {
            question_id: question.id,
            status: payload.status,
            note: payload.note,
            published: payload.published ?? null,
          });
          question.published = saved.published;
          question.review = saved.review;
          refreshAdminRow(question);
          if (advance && index >= 0 && index + 1 < ids.length) {
            const next = byId.get(ids[index + 1]);
            if (next) {
              dialog.scrollTop = 0;
              preview(next, false, ids);
              return true;
            }
          }
          dialog.scrollTop = 0;
          preview(question, false, ids);
          return false;
        },
      },
    );
    showDialog();
    editor.querySelector("h2")?.focus({ preventScroll: true });
  };

  document.querySelectorAll<HTMLButtonElement>("[data-edit]").forEach((button) => {
    button.onclick = () => {
      const question = byId.get(button.dataset.edit!);
      if (question) edit(question);
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-preview]").forEach((button) => {
    button.onclick = async () => {
      const id = button.dataset.preview!;
      const fallback = byId.get(id);
      const originalText = button.textContent;
      button.disabled = true;
      button.textContent = "読込中…";
      try {
        const latest = await refreshSingleQuestion(id);
        preview(latest);
      } catch {
        if (fallback) preview(fallback);
      } finally {
        button.disabled = false;
        button.textContent = originalText;
      }
    };
  });
  if (previewId) {
    const saved = byId.get(previewId);
    if (saved) {
      const row = document.querySelector<HTMLElement>(`#admin-list [data-question-id="${CSS.escape(saved.id)}"]`);
      const returnTarget = row && !row.hidden ? row.querySelector("button") : document.querySelector("#search");
      if (returnTarget instanceof HTMLElement) returnTarget.focus({ preventScroll: true });
      preview(saved, true);
    }
  }
}
async function openExerciseEditor(item: ExerciseItem, field: "body" | "explanation") {
  if (!session || !admin || busy || pending) return;
  const dialog = document.querySelector<HTMLDialogElement>("#exercise-editor")!;
  const editor = dialog.querySelector<HTMLElement>(".exercise-editor-content")!;
  const close = dialog.querySelector<HTMLButtonElement>("[data-close-exercise-editor]")!;
  const initialAssetKey = item.question.asset_key;
  const formBusy = () => editor.querySelector("form")?.getAttribute("aria-busy") === "true";
  close.onclick = () => {
    if (!formBusy()) dialog.close();
  };
  dialog.oncancel = (event) => {
    if (formBusy()) event.preventDefault();
  };
  dialog.onclose = () => {
    if (dialog.open) return;
    const image = editor.querySelector<HTMLImageElement>("#admin-editor-image");
    if (image?.src.startsWith("blob:")) {
      URL.revokeObjectURL(image.src);
      adminImageUrls.delete(image.src);
    }
    editor.replaceChildren();
    if (dialog.isConnected && current() === item && item.question.asset_key !== initialAssetKey) showQuestion();
  };
  editor.innerHTML = '<p role="status">編集内容を読み込んでいます…</p>';
  dialog.showModal();
  const loading = editor.firstElementChild;
  try {
    const list = await request<Question[]>("admin_questions");
    if (!dialog.isConnected || !dialog.open || editor.firstElementChild !== loading) return;
    const question = list.find(({ id }) => id === item.question.id);
    if (!question) throw new Error("問題が見つかりません。");
    showQuestionEditor(editor, question, async () => {
      const saved = (await request<AdminQuestion[]>("admin_questions")).find(({ id }) => id === question.id);
      if (!saved) throw new Error("保存した問題を読み込めませんでした。");
      const { difficulty_assessment: _assessment, ...latest } = saved;
      if (!dialog.isConnected || current() !== item || !session || !admin) return;
      item.question = latest;
      editedExerciseQuestions.set(item, latest);
      questions = questions.filter(({ id }) => id !== latest.id);
      if (latest.published) {
        const publicQuestion = { ...latest };
        delete publicQuestion.correct;
        delete publicQuestion.explanation;
        questions.push(publicQuestion);
      }
      showQuestion();
    });
    editor.querySelector<HTMLTextAreaElement>(`[name="${field}"]`)?.focus();
  } catch (error) {
    if (dialog.isConnected && dialog.open && editor.firstElementChild === loading)
      editor.innerHTML = `<p role="alert">${esc(message(error))}</p>`;
  }
}

function showQuestionEditor(
  editor: HTMLElement,
  q: Question,
  onSaved: () => Promise<void>,
) {
  const initialChoiceExplanations = new Map(q.choices.map((choice) => [choice.id, choiceExplanation(q, choice)]));
  editor.innerHTML = `<form id="edit-form"><h2>${esc(q.id)}を編集</h2>
    <label class="check"><input name="published" type="checkbox" ${q.published ? "checked" : ""}>公開する</label>
    <label>図表画像（PNG・JPEG・WebP、5MB以下）<input id="asset-file" type="file" accept="image/png,image/jpeg,image/webp"></label>
    <button type="button" id="upload-asset" class="secondary">図表をアップロード</button><p id="asset-status" role="status"></p>
    <div id="asset-preview">${q.asset_key ? imageFrameHtml('<img id="admin-editor-image" class="question-image" alt="現在の図表" decoding="async">') : '<img id="admin-editor-image" class="question-image" alt="現在の図表" hidden>'}</div>
    <label>タイトル<input name="title" value="${esc(q.title)}" required></label>
    <label>問題文<textarea name="body" required>${esc(q.body)}</textarea></label>
    <label>分類<select name="category_id">${categories
      .filter((c) => c.level === 3)
      .map((c) => `<option value="${esc(c.id)}" ${c.id === q.category_id ? "selected" : ""}>${esc(c.name)}</option>`)
      .join("")}</select></label>
    ${q.choices.map((c) => `<label>${labels[c.id - 1]}<textarea name="choice${c.id}" required>${esc(c.body)}</textarea></label>`).join("")}
    <label>正答<select name="correct">${q.choices.map(({ id }) => `<option value="${id}" ${q.correct === id ? "selected" : ""}>${labels[id - 1]}</option>`).join("")}</select></label>
    <label>解説<textarea name="explanation" required>${esc(q.explanation)}</textarea></label>
    ${q.choices.map(({ id, diagram_key }) => `<label>${labels[id - 1]}の解説<textarea name="choice-explanation-${id}">${esc(initialChoiceExplanations.get(id))}</textarea></label>
      <label>${labels[id - 1]}の解説図（PNG・JPEG・WebP、5MB以下）<input type="file" name="choice-diagram-${id}" accept="image/png,image/jpeg,image/webp"></label>
      ${diagram_key ? '<p class="small muted">登録済み。画像を選ぶと差し替えます。</p>' : ''}`).join("")}
    <button type="submit">保存する</button><p class="editor-error" role="alert" hidden></p></form>`;
  if (q.asset_key) void loadAdminImage(q, "#admin-editor-image");

  const form = editor.querySelector<HTMLFormElement>("#edit-form")!;
  const upload = form.querySelector<HTMLButtonElement>("#upload-asset")!;
  const save = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const errorText = form.querySelector<HTMLElement>(".editor-error")!;
  const perform = async (action: () => Promise<void>) => {
    if (form.getAttribute("aria-busy") === "true") return;
    form.setAttribute("aria-busy", "true");
    upload.disabled = save.disabled = true;
    errorText.hidden = true;
    try {
      await action();
    } catch (error) {
      errorText.textContent = message(error);
      errorText.hidden = false;
    } finally {
      form.removeAttribute("aria-busy");
      upload.disabled = save.disabled = false;
    }
  };
  upload.onclick = () => void perform(async () => {
    const file = form.querySelector<HTMLInputElement>("#asset-file")!.files?.[0];
    if (!file) throw new Error("画像を選択してください。");
    q.asset_key = await uploadQuestionImage(q.id, file);
    await load();
    if (!form.isConnected) return;
    const previewBox = form.querySelector<HTMLElement>("#asset-preview");
    if (previewBox && !previewBox.querySelector(".image-frame")) {
      previewBox.innerHTML = imageFrameHtml('<img id="admin-editor-image" class="question-image" alt="現在の図表" decoding="async">');
    }
    await loadAdminImage(q, "#admin-editor-image");
    form.querySelector("#asset-status")!.textContent = "画像を保存しました。";
  });
  form.onsubmit = (event) => {
    event.preventDefault();
    const fields = new FormData(form);
    void perform(async () => {
      const choices = [];
      for (const choice of q.choices) {
        const explanation = String(fields.get("choice-explanation-" + choice.id)).trim();
        const file = fields.get("choice-diagram-" + choice.id);
        const diagram_key = file instanceof File && file.name
          ? await uploadQuestionImage(q.id, file, choice.id)
          : choice.diagram_key;
        choices.push({
          ...choice,
          body: String(fields.get("choice" + choice.id)),
          ...(explanation !== initialChoiceExplanations.get(choice.id) ? { explanation } : {}),
          ...(diagram_key ? { diagram_key } : {}),
        });
      }
      await request("admin_save_question", {
        question: {
          ...q,
          title: fields.get("title"),
          body: fields.get("body"),
          category_id: fields.get("category_id"),
          correct: Number(fields.get("correct")),
          explanation: fields.get("explanation"),
          published: fields.has("published"),
          choices,
        },
      });
      if (form.isConnected) await onSaved();
    });
  };
}

async function uploadQuestionImage(questionId: string, file: File, choiceId?: number) {
  const { data } = await auth!.auth.getSession();
  const response = await fetch("/api/images/" + encodeURIComponent(questionId) + (choiceId ? `?choice=${choiceId}` : ""), {
    method: "PUT",
    headers: {
      "Content-Type": file.type,
      Authorization: `Bearer ${data.session!.access_token}`,
    },
    body: file,
  });
  const body = (await response.json()) as { error?: string; key?: string };
  if (!response.ok || !body.key)
    throw new Error(body.error ?? "画像を保存できませんでした。");
  return body.key;
}

function setImageFrameState(
  image: HTMLImageElement,
  state: "loading" | "loaded" | "error",
  errorMessage?: string,
) {
  const frame = image.closest<HTMLElement>(".image-frame");
  if (!frame) return;
  frame.classList.toggle("is-loading", state === "loading");
  frame.classList.toggle("is-loaded", state === "loaded");
  frame.classList.toggle("is-error", state === "error");
  image.hidden = state === "error";
  frame.querySelectorAll(".image-error-message").forEach((el) => el.remove());
  if (state === "error" && errorMessage) {
    const msg = document.createElement("p");
    msg.className = "image-error-message";
    msg.setAttribute("role", "alert");
    msg.textContent = errorMessage;
    frame.append(msg);
  }
}

function bindImageFrames(root: ParentNode) {
  root.querySelectorAll<HTMLImageElement>(".image-frame img").forEach((image) => {
    if (image.dataset.diagramUrl) return;
    const src = image.getAttribute("src");
    if (!src) {
      setImageFrameState(image, "loading");
      return;
    }
    if (image.complete) {
      if (image.naturalWidth > 0) setImageFrameState(image, "loaded");
      else setImageFrameState(image, "error", "画像を読み込めませんでした。");
      return;
    }
    setImageFrameState(image, "loading");
    image.addEventListener("load", () => setImageFrameState(image, "loaded"), { once: true });
    image.addEventListener(
      "error",
      () => setImageFrameState(image, "error", "画像を読み込めませんでした。"),
      { once: true },
    );
  });
  bindExplanationImageZoom(root);
}

async function loadAdminImage(q: Question, selector: string) {
  const image = document.querySelector<HTMLImageElement>(selector);
  if (!image || !q.asset_key) return;
  image.dataset.assetKey = q.asset_key;
  await loadAdminImageUrl(image, questionImageUrl(q));
}

async function loadAdminImageUrl(image: HTMLImageElement, src: string) {
  const assetKey = image.dataset.assetKey;
  setImageFrameState(image, "loading");
  try {
    const { data } = await auth!.auth.getSession();
    const response = await fetch(
      src,
      {
        headers: data.session
          ? { Authorization: `Bearer ${data.session.access_token}` }
          : {},
        cache: "no-store",
      },
    );
    if (!response.ok) throw new Error("画像を読み込めませんでした。");
    const blob = await response.blob();
    if (!image.isConnected || image.dataset.assetKey !== assetKey) return;
    if (image.src.startsWith("blob:")) {
      URL.revokeObjectURL(image.src);
      adminImageUrls.delete(image.src);
    }
    const url = URL.createObjectURL(blob);
    adminImageUrls.add(url);
    image.src = url;
    await image.decode().catch(() => undefined);
    if (!image.isConnected || image.dataset.assetKey !== assetKey) return;
    image.hidden = false;
    setImageFrameState(image, "loaded");
  } catch {
    if (image.isConnected) {
      if (image.closest(".image-frame")) {
        setImageFrameState(
          image,
          "error",
          "図表を読み込めませんでした。画像の保存先を確認してください。",
        );
      } else {
        image.hidden = true;
        const message = document.createElement("p");
        message.textContent =
          "図表を読み込めませんでした。画像の保存先を確認してください。";
        message.setAttribute("role", "alert");
        image.parentElement?.append(message);
      }
    }
  }
}
type PreviewReviewPayload = {
  status: "unreviewed" | "approved" | "needs_fix" | "hold";
  note: string;
  published?: boolean;
};
type PreviewOptions = {
  index: number;
  total: number;
  refreshedMessage?: string;
  onRefresh?: () => Promise<void>;
  onNavigate: (nextIndex: number) => void;
  onSaveReview: (payload: PreviewReviewPayload, advance: boolean) => Promise<boolean>;
};
function showQuestionPreview(
  editor: HTMLElement,
  q: AdminQuestion,
  edit: () => void,
  afterSave: boolean,
  options?: PreviewOptions,
) {
  releaseAdminImages();
  const officialPage = officialQuestionPage(q);
  const imageOnly = Boolean(officialPage);
  const choices = q.choices;
  const trail = categoryTrail(q.category_id);
  const details = choiceExplanationRows(q, choices.map(({ id }) => id), q.correct, imageOnly, true);
  const reviewStatus = questionReviewStatus(q);
  const initialNote = q.review?.note || (reviewStatus === "stale" ? q.review?.latest_note : "") || "";
  const canResetReview = reviewStatus !== "unreviewed" && reviewStatus !== "stale";
  const originLabel =
    q.origin === "ipa_past"
      ? "IPA過去問"
      : q.origin === "ipa_sample"
        ? "IPA公式サンプル"
        : "オリジナル問題";
  const originClass = q.origin === "ipa_past" || q.origin === "ipa_sample" ? q.origin : "ai_original";
  const navMarkup = options
    ? `<div class="admin-preview-nav">
        <button type="button" class="secondary small-button" data-preview-prev ${options.index <= 0 ? "disabled" : ""}>← 前の問題</button>
        <span class="small muted admin-preview-counter">${options.index + 1} / ${options.total} 問目</span>
        <button type="button" class="secondary small-button" data-preview-next ${options.index + 1 >= options.total ? "disabled" : ""}>次の問題 →</button>
      </div>`
    : "";
  const reviewPanelMarkup = options
    ? `<section class="admin-review-panel" aria-label="管理者検品">
        <div class="admin-review-header">
          <div class="admin-review-status-group">
            <strong>品質検品</strong>
            ${reviewBadgeMarkup(q)}
            <span class="small muted">Rev.${q.content_revision ?? 1}</span>
          </div>
          ${q.review?.reviewed_at ? `<span class="small muted">確認日時: <time datetime="${esc(q.review.reviewed_at)}">${esc(timestamp.format(new Date(q.review.reviewed_at)))}</time></span>` : ""}
        </div>
        ${reviewStatus === "stale" && q.review?.latest_note ? `<p class="small muted admin-review-stale-hint">問題が更新されたため再確認が必要です（前回のメモを引き継いでいます）。</p>` : ""}
        <label class="admin-review-note-label">確認・修正メモ<textarea id="admin-review-note" rows="2" placeholder="違和感や修正点があれば記入してください（任意）">${esc(initialNote)}</textarea></label>
        <div class="admin-review-actions">
          <button type="button" data-review-save="approved" data-review-advance="true">確認OK${options.index + 1 < options.total ? "（次へ）" : ""}</button>
          <button type="button" class="secondary" data-review-save="needs_fix" data-review-advance="true">要修正${options.index + 1 < options.total ? "（次へ）" : ""}</button>
          <button type="button" class="secondary" data-review-save="hold" data-review-advance="false">保留</button>
          <button type="button" class="secondary" data-review-toggle-published>${q.published ? "非公開にする" : "公開する"}</button>
          ${canResetReview ? `<button type="button" class="secondary" data-review-save="unreviewed" data-review-advance="false">未確認に戻す</button>` : ""}
        </div>
        <p id="admin-review-error" class="editor-error" role="alert" hidden></p>
      </section>`
    : "";
  editor.innerHTML = `<section id="saved-question-preview" class="saved-question-preview">
    ${navMarkup}
    <div class="question-meta">
      <p class="question-breadcrumb">${trail.map((name) => esc(name)).join(' <span class="breadcrumb-separator">»</span> ')} ／ ${q.published ? "公開" : "非公開"}</p>
      ${q.public_id ? `<p class="question-public-id"><code>${esc(q.public_id)}</code></p>` : ""}
    </div>
    <div class="question-title-row">
      <h2 class="preview-title" tabindex="-1">${esc(q.id)} · ${esc(q.title)}</h2>
      <div class="preview-title-actions">
        ${options?.onRefresh ? '<button type="button" id="preview-refresh" class="secondary small-button">最新の状態に更新</button>' : ""}
        <button type="button" id="preview-edit" class="question-edit-control">${afterSave ? "もう一度編集する" : "問題を編集する"}</button>
      </div>
    </div>
    <p id="preview-refresh-status" class="small muted preview-refresh-status" role="status"${options?.refreshedMessage ? "" : " hidden"}>${esc(options?.refreshedMessage ?? "")}</p>
    <p class="small preview-origin-row">
      <span class="badge origin-badge origin-${esc(originClass)}">${esc(originLabel)}</span>
      <span class="muted">出典: ${esc(q.source || "未設定")}</span>
    </p>
    ${questionBodyMarkup(q, "question-body", imageOnly)}
    ${imageOnly ? `<figure class="question-figure">${imageFrameHtml(`<img class="question-image" src="${esc(officialPage)}" alt="${q.id === "DMQ-0079" ? "公式冊子の関数従属性と選択肢" : "公式冊子の問題と選択肢"}" decoding="async">`)}</figure>` : q.asset_key ? `<figure class="question-figure">${imageFrameHtml(`<img id="admin-saved-image" class="question-image" alt="${afterSave ? "保存した問題の図表" : "問題の図表"}" decoding="async">`)}</figure>` : ""}
    <div class="choices ${choiceLayout(q, imageOnly)}">${choices.map((c, i) => `<div class="choice ${c.id === q.correct ? "correct" : ""}">
      <span class="choice-label"${imageOnly ? ` aria-label="${labels[i]}、${esc(c.body.replaceAll("\u0332", ""))}"` : ""}>${labels[i]}</span>
      ${imageOnly ? "" : `<span class="choice-text">${renderQuestionBodyMarkdown(c.body)}</span>`}
    </div>`).join("")}</div>
    ${(q.created_at || q.updated_at) ? `<p class="small muted preview-timestamps">作成 ${q.created_at ? `<time datetime="${esc(q.created_at)}">${esc(timestamp.format(new Date(q.created_at)))}</time>` : "—"} ／ 更新 ${q.updated_at ? `<time datetime="${esc(q.updated_at)}">${esc(timestamp.format(new Date(q.updated_at)))}</time>` : "—"}</p>` : ""}
    <section class="explanation">
      <h3>正答：${labels[choices.findIndex((c) => c.id === q.correct)] ?? ""}</h3>
      <div class="preview-body">${renderExplanationMarkdown(q.explanation ?? "")}</div>
      ${details ? `<h3 class="choice-explanations-title">選択肢ごとの解説</h3><ul class="choice-explanations">${details}</ul>` : ""}
    </section>
    ${q.origin === "ai_original" ? adminDifficultyDetails(q.difficulty_assessment) : ""}
    ${reviewPanelMarkup}
  </section>`;
  bindImageFrames(editor);
  if (q.asset_key && !imageOnly) void loadAdminImage(q, "#admin-saved-image");
  editor.querySelectorAll<HTMLImageElement>("[data-diagram-url]").forEach((image) => {
    void loadAdminImageUrl(image, image.dataset.diagramUrl!);
  });
  editor.querySelector<HTMLButtonElement>("#preview-edit")!.onclick = edit;
  const refreshBtn = editor.querySelector<HTMLButtonElement>("#preview-refresh");
  const refreshStatus = editor.querySelector<HTMLElement>("#preview-refresh-status");
  if (refreshBtn && options?.onRefresh) {
    refreshBtn.onclick = async () => {
      refreshBtn.disabled = true;
      refreshBtn.textContent = "更新中…";
      if (refreshStatus) refreshStatus.hidden = true;
      try {
        await options.onRefresh!();
      } catch (error) {
        if (refreshStatus) {
          refreshStatus.textContent = message(error);
          refreshStatus.hidden = false;
        }
        refreshBtn.disabled = false;
        refreshBtn.textContent = "最新の状態に更新";
      }
    };
  }
  const dialog = editor.closest("dialog");
  if (dialog) dialog.onkeydown = null;
  if (options) {
    const prevBtn = editor.querySelector<HTMLButtonElement>("[data-preview-prev]");
    const nextBtn = editor.querySelector<HTMLButtonElement>("[data-preview-next]");
    if (prevBtn) prevBtn.onclick = () => options.onNavigate(options.index - 1);
    if (nextBtn) nextBtn.onclick = () => options.onNavigate(options.index + 1);
    if (dialog) {
      dialog.onkeydown = (event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const target = event.target;
        if (target instanceof HTMLElement && /^(TEXTAREA|INPUT|SELECT)$/.test(target.tagName)) return;
        if (event.key === "ArrowLeft" && options.index > 0) {
          event.preventDefault();
          options.onNavigate(options.index - 1);
        } else if (event.key === "ArrowRight" && options.index + 1 < options.total) {
          event.preventDefault();
          options.onNavigate(options.index + 1);
        }
      };
    }
    const noteInput = editor.querySelector<HTMLTextAreaElement>("#admin-review-note")!;
    const reviewError = editor.querySelector<HTMLElement>("#admin-review-error")!;
    const actionButtons = Array.from(editor.querySelectorAll<HTMLButtonElement>(".admin-review-actions button"));
    const runSave = async (payload: PreviewReviewPayload, advance: boolean) => {
      actionButtons.forEach((b) => { b.disabled = true; });
      reviewError.hidden = true;
      try {
        await options.onSaveReview(payload, advance);
      } catch (error) {
        reviewError.textContent = message(error);
        reviewError.hidden = false;
        actionButtons.forEach((b) => { b.disabled = false; });
      }
    };
    editor.querySelectorAll<HTMLButtonElement>("[data-review-save]").forEach((button) => {
      button.onclick = () => {
        const status = button.dataset.reviewSave as PreviewReviewPayload["status"];
        const advance = button.dataset.reviewAdvance === "true";
        void runSave({ status, note: noteInput.value }, advance);
      };
    });
    const togglePubBtn = editor.querySelector<HTMLButtonElement>("[data-review-toggle-published]");
    if (togglePubBtn) {
      togglePubBtn.onclick = () => {
        const currentStatus: PreviewReviewPayload["status"] =
          reviewStatus === "stale" ? "unreviewed" : reviewStatus;
        void runSave({ status: currentStatus, note: noteInput.value, published: !q.published }, false);
      };
    }
  }
}
async function account() {
  if (!session) {
    location.hash = "login";
    return;
  }
  const tabs: { id: AccountTab; label: string }[] = [
    { id: "password", label: "パスワード変更" },
    { id: "data", label: "学習データの管理" },
    { id: "account", label: "アカウントの処理" },
    { id: "history", label: "学習履歴" },
  ];
  const menuHtml = `<nav class="account-menu" role="tablist" aria-label="マイページメニュー">${tabs
    .map(
      (t) =>
        `<button type="button" role="tab" class="${accountTab === t.id ? "active" : "secondary"}" aria-selected="${accountTab === t.id}" data-account-tab="${t.id}">${t.label}</button>`,
    )
    .join("")}</nav>`;

  let panelHtml = "";
  if (accountTab === "password") {
    panelHtml = `<section class="card account-panel" role="tabpanel"><h2>パスワードの変更</h2><form id="change-password-form"><label>現在のパスワード<input name="current_password" type="password" autocomplete="current-password" required></label><label>新しいパスワード<input name="new_password" type="password" autocomplete="new-password" minlength="8" placeholder="8文字以上" required></label><label>新しいパスワード（確認）<input name="confirm_password" type="password" autocomplete="new-password" minlength="8" required></label><button type="submit">パスワードを変更する</button><p id="change-password-status" role="status" aria-live="polite"></p></form></section>`;
  } else if (accountTab === "data") {
    panelHtml = `<section class="card account-panel" role="tabpanel"><h2>学習データの管理</h2><p>履歴の削除・リセットを行うと、中断中の演習も削除されます。</p>${button("回答履歴を削除する", "clear", true)}${button("学習履歴をリセットする", "reset", true)}</section>`;
  } else if (accountTab === "account") {
    panelHtml = `<section class="card account-panel" role="tabpanel"><h2>アカウントの処理</h2><p class="muted">ログイン中：${esc(session.user.email)}</p>${button("ログアウト", "logout", true)}${button("このアプリのアカウントを削除", "delete", true)}</section>`;
  } else {
    if (!categories.length) await load();
    panelHtml = `<div class="account-history-panel" role="tabpanel">${await buildHistoryMarkup(true)}</div>`;
  }

  render(
    `<div class="account"><div class="section-heading"><h1>マイページ</h1><p class="muted">${esc(session.user.email)}</p></div>${menuHtml}${panelHtml}</div>`,
  );

  document
    .querySelectorAll<HTMLButtonElement>("[data-account-tab]")
    .forEach((tabBtn) => {
      tabBtn.onclick = () =>
        void guard(async () => {
          accountTab = tabBtn.dataset.accountTab as AccountTab;
          await account();
        });
    });

  if (accountTab === "history") {
    bindHistoryEvents(account);
    return;
  }

  const form = document.querySelector<HTMLFormElement>(
    "#change-password-form",
  );
  if (!form) return;
  form.onsubmit = async (event) => {
    event.preventDefault();
    const submit = form.querySelector<HTMLButtonElement>(
      'button[type="submit"]',
    )!;
    if (submit.disabled) return;
    const status = form.querySelector<HTMLElement>("#change-password-status")!;
    status.textContent = "";
    const fields = new FormData(form);
    const currentPassword = String(fields.get("current_password") ?? "");
    const password = String(fields.get("new_password") ?? "");
    if (password !== fields.get("confirm_password")) {
      status.textContent = "新しいパスワードと確認用の入力が一致しません。";
      return;
    }
    if (!currentPassword || password.length < 8) {
      status.textContent =
        "現在のパスワードと、8文字以上の新しいパスワードを入力してください。";
      return;
    }
    submit.disabled = true;
    status.textContent = "現在のパスワードを確認しています…";
    try {
      const user = session?.user;
      if (!auth || !user?.email) throw new Error("ログインし直してください。");
      // 現在のパスワードを認証し、成功した同じ利用者だけ更新する。
      const verified = await auth.auth.signInWithPassword({
        email: user.email,
        password: currentPassword,
      });
      if (verified.error) {
        status.textContent =
          verified.error.code === "invalid_credentials"
            ? "現在のパスワードが正しくありません。"
            : "現在のパスワードを確認できませんでした。時間をおいて再度お試しください。";
        return;
      }
      if (verified.data.user?.id !== user.id)
        throw new Error("ログイン情報を確認できませんでした。");
      const { error } = await auth.auth.updateUser({
        password,
        current_password: currentPassword,
      });
      if (error) throw error;
      form.reset();
      status.textContent = "パスワードを変更しました。";
    } catch (error) {
      status.textContent =
        "パスワードを変更できませんでした。" + message(error);
    } finally {
      submit.disabled = false;
    }
  };
}
function message(error: unknown) {
  return error instanceof Error
    ? error.message
    : typeof error === "object" && error && "message" in error
      ? String(error.message)
      : "処理に失敗しました。";
}
async function guard(fn: () => Promise<void>) {
  try {
    await fn();
  } catch (error) {
    notice = message(error);
    render(
      `<section class="card"><h1>操作を完了できませんでした</h1><p>${esc(notice)}</p><a href="#practice">演習へ戻る</a></section>`,
    );
  }
}
async function route() {
  closeImageZoomModal();
  notice = "";
  const path = location.hash.slice(1).split("?")[0];
  if (path !== "practice") {
    pendingPracticeSetupFocus = false;
    practiceSetupFocus.clear();
  }
  await guard(async () => {
    if (path === "b-practice") {
      setPageMeta(
        "科目B演習問題｜デタマネ",
        "データマネジメント試験（仮称）科目Bのケース演習問題。",
      );
      await renderKamokuB({
        render: (html, opts) => render(html, { wide: Boolean(opts?.wide) }),
        isAdmin: () => admin,
        isLoggedIn: () => Boolean(session),
        isConfigured: () => configured,
        request,
      });
      scrollToPageTop();
      return;
    }
    cleanupKamokuB();
    if (path === "kamoku-a") {
      await load();
      kamokuAHome();
      scrollToPageTop();
    } else if (path === "practice") {
      await load();
      const willFocusSetup = pendingPracticeSetupFocus;
      practice();
      if (!willFocusSetup) scrollToPageTop();
    } else if (path === "practice-result") {
      if (!categories.length) await load();
      const saved = loadPracticeResult();
      if (saved) {
        exercise = saved.exercise;
        index = saved.exercise.items.length;
        revealed = null;
        pending = null;
        exerciseStartedAt = null;
        exerciseElapsedSeconds = saved.elapsedSeconds;
        renderCompleted(exercise, exerciseElapsedSeconds);
      } else {
        window.history.replaceState(null, "", "#practice");
        await load();
        practice();
        scrollToPageTop();
      }
    } else if (path === "glossary") {
      setPageMeta(
        "データマネジメント 用語集｜デタマネ",
        "データマネジメント試験の頻出用語を図解付きで確認できる会員向け用語集。",
      );
      await renderGlossary({
        render,
        isLoggedIn: () => Boolean(session),
        isConfigured: () => configured,
        request,
        getAccessToken: async () =>
          (await auth?.auth.getSession())?.data.session?.access_token ?? null,
      });
      scrollToPageTop();
    } else if (path === "glossary-download") {
      setPageMeta(
        "データマネジメント 用語集ダウンロード｜デタマネ",
        "データマネジメント試験の図解付き用語集PDF（全8分野・117語）のダウンロードページ。無料会員登録で用語集PDF・Web用語集・学習履歴・間違い復習が利用できます。",
      );
      renderGlossaryDownload({
        render,
        isLoggedIn: () => Boolean(session),
        isConfigured: () => configured,
        request,
        getAccessToken: async () =>
          (await auth?.auth.getSession())?.data.session?.access_token ?? null,
      });
      scrollToPageTop();
    } else if (path === "exam-info") {
      if (!categories.length) await load();
      setPageMeta(
        "試験情報｜デタマネ",
        "データマネジメント試験（仮称）の試験日程・出題範囲・科目Aの分野構成。",
      );
      const majorList = categories
        .filter((c) => c.level === 1)
        .map((c) => ({
          id: c.id,
          name: c.name,
          count: publishedQuestionCount(c.id),
        }));
      render(renderExamInfoPage(majorList, questions.length));
      const section = new URLSearchParams(location.hash.split("?")[1] ?? "").get(
        "section",
      );
      if (section === "schedule") {
        document.getElementById("exam-schedule")?.scrollIntoView({ behavior: "auto", block: "start" });
      } else if (section === "syllabus") {
        document.getElementById("exam-syllabus")?.scrollIntoView({ behavior: "auto", block: "start" });
      } else if (section === "categories") {
        document.getElementById("exam-categories")?.scrollIntoView({ behavior: "auto", block: "start" });
      } else {
        scrollToPageTop();
      }
    } else if (path === "policy") {
      setPageMeta(
        "問題の作成方針｜デタマネ",
        "デタマネにおける出題範囲・解説作成・誤り修正の方針ページ。",
      );
      render(renderPolicyPage());
      scrollToPageTop();
    } else if (path === "report") {
      setPageMeta(
        "誤りの報告｜デタマネ",
        "問題文・正答・解説の誤りや表示崩れの連絡窓口。",
      );
      render(renderReportPage());
      scrollToPageTop();
    } else if (path === "changelog") {
      setPageMeta(
        "更新履歴｜デタマネ",
        "デタマネの機能追加・不具合修正・問題更新の履歴一覧。",
      );
      render(renderChangelogPage());
      scrollToPageTop();
    } else if (path === "history") {
      setPageMeta(
        "学習履歴｜デタマネ",
        "科目A・科目Bの回答履歴と分野別の正答状況を確認できます。",
      );
      await history();
      scrollToPageTop();
    } else if (path === "admin") {
      setPageMeta("管理者メニュー｜デタマネ", "問題の管理・検品画面。");
      await adminView();
      scrollToPageTop();
    } else if (path === "account") {
      setPageMeta("マイページ｜デタマネ", "アカウント設定と学習履歴の管理。");
      await account();
      scrollToPageTop();
    } else if (path === "login") {
      if (session && authMode !== "password") {
        window.history.replaceState(null, "", "#practice");
        await load();
        practice();
      } else {
        if (authMode !== "password") {
          const modeParam = new URLSearchParams(
            location.hash.split("?")[1] ?? "",
          ).get("mode");
          if (
            modeParam === "register" ||
            modeParam === "login" ||
            modeParam === "reset"
          ) {
            authMode = modeParam;
            authMessage = "";
          }
        }
        loginPage();
      }
      scrollToPageTop();
    } else {
      home();
      scrollToPageTop();
    }
  });
}
function bind() {
  bindImageFrames(app);
  document.querySelectorAll<HTMLElement>("[data-focus-setup]").forEach((el) => {
    el.addEventListener("click", () => {
      resetPracticeConditionsToDefault();
      pendingPracticeSetupFocus = true;
    });
  });
  document
    .querySelectorAll<HTMLButtonElement>("[data-category-start]")
    .forEach((btn) => {
      btn.addEventListener("click", () =>
        void guard(async () => {
          if (busy) return;
          const categoryId = btn.dataset.categoryStart!;
          if (!categories.length) await load();
          selectedCategories = [categoryId];
          selectedOrigins = questionOrigins.map(([origin]) => origin);
          randomOrder = true;
          count = 10;
          shuffle = false;
          wrong = false;
          exercise = null;
          revealed = null;
          pending = null;
          window.history.pushState(null, "", "#practice");
          await start();
        }),
      );
    });
  document.querySelectorAll<HTMLElement>("[data-action]").forEach(
    (b) =>
      (b.onclick = (event) =>
        void guard(async () => {
          if (b instanceof HTMLAnchorElement) event.preventDefault();
          if (busy && pending && b.closest(".question")) return;
          const action = b.dataset.action!;
          if (action === "sidebar-glossary-download") {
            if (!session || !configured) {
              location.hash = "glossary-download";
              return;
            }
            if (b.dataset.downloading === "1") return;
            b.dataset.downloading = "1";
            const originalText = b.textContent ?? "（ダウンロード ※無料会員）";
            b.textContent = "（準備中…）";
            try {
              await downloadGlossaryPdf(
                async () =>
                  (await auth?.auth.getSession())?.data.session?.access_token ??
                  null,
              );
            } catch (error) {
              notice = message(error);
              alert(notice);
            } finally {
              if (b.isConnected) {
                delete b.dataset.downloading;
                b.textContent = originalText;
              }
            }
          } else if (action === "quick-start-10") {
            if (busy) return;
            if (!categories.length) await load();
            selectedCategories = categories
              .filter((c) => c.level === 1)
              .map((c) => c.id);
            selectedOrigins = questionOrigins.map(([origin]) => origin);
            randomOrder = true;
            count = 10;
            shuffle = false;
            wrong = false;
            exercise = null;
            revealed = null;
            pending = null;
            window.history.pushState(null, "", "#practice");
            await start();
          } else if (action === "sidebar-review-wrong") {
            if (!session) {
              notice = "間違えた問題の復習にはログインが必要です。";
              authMode = "login";
              location.hash = "login";
              return;
            }
            if (!categories.length) await load();
            selectedCategories = categories
              .filter((c) => c.level === 1)
              .map((c) => c.id);
            selectedOrigins = questionOrigins.map(([origin]) => origin);
            wrong = true;
            randomOrder = true;
            count = 10;
            exercise = null;
            revealed = null;
            pending = null;
            if (currentRoutePath() === "practice") {
              practice();
            } else {
              location.hash = "practice";
            }
          } else if (action.startsWith("mode-")) {
            authMode = action.slice(5);
            authMessage = "";
            loginPage();
          } else if (action === "resume") {
            exercise = await request<Exercise | null>("active_exercise");
            if (!exercise) {
              notice = "中断中の演習はありません。";
              practice();
            } else {
              index = exercise.items.findIndex((i) => !i.answer);
              if (index < 0) index = exercise.items.length;
              revealed = null;
              pending = null;
              if (index < exercise.items.length) clearPracticeResult();
              resetExerciseTimer(index < exercise.items.length);
              showQuestion();
            }
          } else if (action === "reveal") {
            const q = current()!.question;
            revealed = configured
              ? await request<Question>("reveal_question", {
                  question_id: q.id,
                })
              : q;
            showQuestion();
          } else if (action === "retry" && pending)
            await submit(pending.selected);
          else if (action === "next") {
            if (pending)
              throw new Error("回答の保存を完了してから進んでください。");
            index++;
            revealed = null;
            showQuestion();
            if (window.matchMedia("(max-width: 640px)").matches) {
              scrollToQuestionTopOnMobile();
            } else {
              scrollToPageTop();
            }
          } else if (action === "end-exercise") {
            if (pending)
              throw new Error("回答の保存を完了してから進んでください。");
            if (!exercise) return;
            finalizeExerciseElapsed();
            index = exercise.items.length;
            revealed = null;
            showQuestion();
            scrollToQuestionTopOnMobile();
          } else if (action === "retry-wrong") {
            if (!exercise) return;
            const wrongQuestions = exercise.items
              .filter((i) => i.answer && !i.answer.correct)
              .map((i) => i.question);
            if (!wrongQuestions.length) return;
            exercise = {
              id: crypto.randomUUID(),
              requested: wrongQuestions.length,
              available: wrongQuestions.length,
              localOnly: true,
              items: wrongQuestions.map((q, i) => ({
                id: crypto.randomUUID(),
                sequence: i,
                question: q,
                choice_order: shuffle
                  ? shuffled(q.choices.map((c) => c.id))
                  : q.choices.map((c) => c.id),
              })),
            };
            index = 0;
            revealed = null;
            pending = null;
            clearPracticeResult();
            resetExerciseTimer(true);
            notice = `間違えた${wrongQuestions.length}問をもう一度出題します。`;
            if (location.hash.slice(1).split("?")[0] === "practice-result") {
              window.history.pushState(null, "", "#practice");
            }
            showQuestion();
            scrollToQuestionTopOnMobile();
          } else if (action === "finish") {
            exercise = null;
            revealed = null;
            pending = null;
            resetPracticeConditionsToDefault();
            resetExerciseTimer(false);
            if (location.hash.slice(1).split("?")[0] === "practice-result") {
              location.hash = "practice";
            } else {
              practice();
              scrollToPageTop();
            }
          } else if (action === "suspend") {
            if (
              !session &&
              !confirm("ゲストの演習は保存されません。終了しますか？")
            )
              return;
            exercise = null;
            revealed = null;
            pending = null;
            resetExerciseTimer(false);
            notice = session ? "中断しました。演習画面から再開できます。" : "";
            practice();
          } else if (action === "conditions") {
            if (
              confirm(
                session
                  ? "出題条件へ戻りますか？演習はサーバーに保存されています。"
                  : "出題条件へ戻りますか？ゲストの演習は保存されません。",
              )
            ) {
              exercise = null;
              revealed = null;
              pending = null;
              notice = "";
              practice();
            }
          } else if (action === "history-prev" || action === "history-next") {
            page += action === "history-next" ? 1 : -1;
            if (location.hash.slice(1).split("?")[0] === "account") await account();
            else await history();
          } else if (action === "clear" || action === "reset") {
            if (confirm("回答履歴と中断情報を削除します。よろしいですか？")) {
              await request("reset_history");
              exercise = null;
              clearPracticeResult();
              notice = "履歴と中断情報を削除しました。";
              await account();
            }
          } else if (action === "logout") {
            await auth?.auth.signOut();
            session = null;
            historyCategory = "";
            page = 0;
            admin = false;
            exercise = null;
            pending = null;
            clearPracticeResult();
            authMode = "login";
            authMessage = "";
            notice = "ログアウトしました。";
            window.history.replaceState(null, "", "#");
            home();
          } else if (action === "delete") {
            if (
              !confirm(
                "この学習アプリの利用を停止し、回答履歴・中断情報・評価を削除します。ログイン用アカウント自体は残ります。元に戻せません。よろしいですか？",
              )
            )
              return;
            const { data } = await auth!.auth.getSession();
            const res = await fetch("/api/account", {
              method: "DELETE",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${data.session!.access_token}`,
              },
            });
            const result = (await res.json()) as { error?: string };
            if (!res.ok) throw new Error(result.error);
            await auth!.auth.signOut();
            session = null;
            historyCategory = "";
            page = 0;
            admin = false;
            exercise = null;
            pending = null;
            clearPracticeResult();
            authMode = "login";
            authMessage = "";
            notice = "アカウントを削除しました。";
            window.history.replaceState(null, "", "#");
            home();
          }
        })),
  );
}
async function syncUser() {
  if (!auth) return;
  const { data } = await auth.auth.getSession();
  session = data.session;
  admin = false;
  if (session) {
    const res = await fetch("/api/me", {
      cache: "no-store",
      headers: { Authorization: `Bearer ${session.access_token}` },
    });
    if (!res.ok) {
      await auth.auth.signOut();
      session = null;
    } else {
      const me = await readJson<{ user: { admin: boolean } }>(res, "/api/me");
      admin = me.user.admin;
    }
  }
}
function startupLoadingCopy(): {
  title: string;
  sub: string;
  variant: "home" | "panel";
} {
  const path = location.hash.slice(1).split("?")[0];
  if (path === "practice") {
    return {
      title: "問題を読み込んでいます…",
      sub: "科目Aの分野と公開問題を取得しています",
      variant: "panel",
    };
  }
  if (path === "b-practice") {
    return {
      title: "科目Bのケースを読み込んでいます…",
      sub: "演習ケースと資料データを取得しています",
      variant: "panel",
    };
  }
  if (path === "history") {
    return {
      title: "学習履歴を読み込んでいます…",
      sub: "これまでの回答記録を取得しています",
      variant: "panel",
    };
  }
  if (path === "account") {
    return {
      title: "マイページを読み込んでいます…",
      sub: "アカウント情報を確認しています",
      variant: "panel",
    };
  }
  if (path === "admin") {
    return {
      title: "管理画面を読み込んでいます…",
      sub: "問題一覧と設定を取得しています",
      variant: "panel",
    };
  }
  if (path === "login") {
    return {
      title: "ログイン画面を読み込んでいます…",
      sub: "認証状態を確認しています",
      variant: "panel",
    };
  }
  return {
    title: "学習の準備をしています…",
    sub: "公開問題と科目情報を取得しています",
    variant: "home",
  };
}
function startupLoadingMarkup(): string {
  const copy = startupLoadingCopy();
  const skeleton =
    copy.variant === "home"
      ? `<div class="startup-skeleton" aria-hidden="true">
          <div class="startup-skeleton-hero">
            <span class="skeleton-bar skeleton-title"></span>
            <span class="skeleton-bar skeleton-title short"></span>
            <span class="skeleton-bar skeleton-lead"></span>
            <span class="skeleton-bar skeleton-lead short"></span>
            <div class="startup-skeleton-actions">
              <span class="skeleton-bar skeleton-btn"></span>
              <span class="skeleton-bar skeleton-btn secondary"></span>
            </div>
          </div>
          <div class="startup-skeleton-grid">
            <div class="card startup-skeleton-card">
              <span class="skeleton-bar skeleton-badge"></span>
              <span class="skeleton-bar skeleton-card-title"></span>
              <span class="skeleton-bar skeleton-line"></span>
              <span class="skeleton-bar skeleton-line short"></span>
            </div>
            <div class="card startup-skeleton-card">
              <span class="skeleton-bar skeleton-badge"></span>
              <span class="skeleton-bar skeleton-card-title"></span>
              <span class="skeleton-bar skeleton-line"></span>
              <span class="skeleton-bar skeleton-line short"></span>
            </div>
          </div>
          <div class="startup-skeleton-lower">
            <div class="card startup-skeleton-lower-card">
              <span class="skeleton-bar skeleton-card-title"></span>
              <span class="skeleton-bar skeleton-line"></span>
              <span class="skeleton-bar skeleton-line short"></span>
            </div>
            <div class="card startup-skeleton-lower-card">
              <span class="skeleton-bar skeleton-card-title"></span>
              <span class="skeleton-bar skeleton-line"></span>
              <span class="skeleton-bar skeleton-line short"></span>
            </div>
          </div>
        </div>`
      : `<div class="startup-skeleton startup-skeleton-panel" aria-hidden="true">
          <div class="startup-skeleton-hero">
            <span class="skeleton-bar skeleton-title short"></span>
            <span class="skeleton-bar skeleton-lead short"></span>
          </div>
          <div class="card startup-skeleton-card startup-skeleton-panel-card">
            <span class="skeleton-bar skeleton-badge"></span>
            <span class="skeleton-bar skeleton-line"></span>
            <span class="skeleton-bar skeleton-line"></span>
            <span class="skeleton-bar skeleton-line short"></span>
          </div>
        </div>`;
  return `<div class="startup-shell">
    ${skeleton}
    <section class="card startup-status-card">
      <div class="startup-status" role="status" aria-live="polite">
        <div class="startup-loading" aria-hidden="true"></div>
        <p class="startup-status-text">${esc(copy.title)}</p>
        <p class="startup-status-sub muted">${esc(copy.sub)}</p>
      </div>
    </section>
  </div>`;
}
async function init() {
  const loadingStartedAt = performance.now();
  render(startupLoadingMarkup());
  try {
    const configRes = await fetch("/api/config", { cache: "no-store" });
    const config = await readJson<{
      configured: boolean;
      url: string;
      key: string;
    }>(configRes, "/api/config");
    configured =
      config.configured && !new URL(location.href).searchParams.has("demo");
    if (configured) {
      auth = createClient(config.url, config.key, {
        auth: { flowType: "pkce", detectSessionInUrl: false },
      });
      const code = new URL(location.href).searchParams.get("code");
      if (code) {
        const { error } = await auth.auth.exchangeCodeForSession(code);
        if (error) throw error;
        historyReplace();
      }
      await syncUser();
      if (new URL(location.href).searchParams.has("recovery") && session)
        authMode = "password";
      auth.auth.onAuthStateChange((event, next) => {
        session = next;
        if (event === "PASSWORD_RECOVERY") {
          authMode = "password";
          location.hash = "login";
          loginPage();
        } else if (event === "SIGNED_OUT") {
          ratingStates.clear();
          resetGlossaryState();
          clearPracticeResult();
          admin = false;
          exercise = null;
          pending = null;
          resetExerciseTimer(false);
        }
      });
    }
    await load();
    const remainingMs = 300 - (performance.now() - loadingStartedAt);
    if (remainingMs > 0) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, remainingMs));
    }
    startup = "ready";
    await route();
  } catch (error) {
    startup = "failed";
    notice = message(error);
    render(
      `<section class="card"><h1>接続を確認してください</h1><p>${esc(notice)}</p><p>Supabaseの設定とスキーマの適用状況を確認してください。</p></section>`,
    );
  }
}
function historyReplace() {
  const u = new URL(location.href);
  u.searchParams.delete("code");
  window.history.replaceState(null, "", u.toString());
}
window.addEventListener("hashchange", () => {
  if (startup !== "loading") void route();
});
void init();
