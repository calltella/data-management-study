import { formatDurationJapanese, shuffled } from "../model.ts";
import {
  formatElapsed,
  matchesMatrixFilter,
  matrixColumnValues,
  type BCase,
  type BCatalogResponse,
  type BCategory,
  type BExercise,
  type BExerciseItem,
  type BHistoryResponse,
  type BLatestStatusResponse,
  type BQuestion,
  type BRevealResponse,
  type BScenarioBlock,
  type BSubmitAnswerResponse,
} from "../model-b.ts";
import { bCategories, bPlannedPaidSummary, bSampleCases } from "../kamoku-b-samples.ts";
import { imageFrameHtml, renderExplanationMarkdown, renderQuestionBodyMarkdown } from "./markdown.ts";
import { bindWhiteboard, whiteboardToggle } from "./whiteboard.ts";

export interface KamokuBContext {
  render: (content: string) => void;
  isAdmin: () => boolean;
  isLoggedIn: () => boolean;
  isConfigured: () => boolean;
  request: <T>(name: string, args?: Record<string, unknown>) => Promise<T>;
}

const esc = (v: unknown) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );

// カタログ状態（Supabase連携時はDBから取得、未設定時はローカルサンプル）
let loadedCategories: BCategory[] = bCategories;
let loadedCases: BCase[] = bSampleCases;
let paidTotalCount = bSampleCases.filter(
  (c) => c.published && c.access_tier === "paid",
).length;
let hasPaidAccess = false;
let usingRemoteDb = false;
let latestStatus: BLatestStatusResponse = {
  has_active_exercise: false,
  cases: {},
};

// 画面状態（セッション中保持）
let activeSetupTab: "sample" | "original" = "sample";
let selectedCaseIds: string[] = bSampleCases
  .filter((c) => c.published && c.access_tier === "free")
  .map((c) => c.id);
let showTimer = true;
let enableSlotFilter = true;
let randomOrder = false;
let currentExercise: BExercise | null = null;
let currentIndex = 0;
let currentQuestionIndex = 0;
let mobileTab: "case" | "question" = "case";
let wideCaseMode = false;
let markerEnabled = false;
let timerPaused = false;
let timerEverPaused = false;
let autoPaused = false;
let elapsedSeconds = 0;
let timerHandle: number | null = null;
let visibilityBound = false;
let noticeText = "";
let revealing = false;

// 設問ごとの一時的な思考補助状態（key: `${item.id}:${question.id}`）
const draftChoicesMap = new Map<string, number>();
const eliminatedChoicesMap = new Map<string, Set<number>>();
const eliminatedCandidatesMap = new Map<string, Set<string>>();
const slotFiltersMap = new Map<string, Record<number, string>>();
const markedScenarioHtmlMap = new WeakMap<BExerciseItem, string>();

const qStateKey = (item: BExerciseItem, q: BQuestion) => `${item.id}:${q.id}`;

const difficultyLabels: Record<1 | 2 | 3, string> = {
  1: "基礎",
  2: "標準",
  3: "応用",
};

const tableIconSvg = `<svg class="b-table-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><line x1="1.5" y1="6.2" x2="14.5" y2="6.2"/><line x1="6" y1="6.2" x2="6" y2="13.5"/><line x1="10.5" y1="6.2" x2="10.5" y2="13.5"/></svg>`;

function onVisibilityChange(): void {
  autoPaused = document.visibilityState === "hidden";
}

export function cleanupKamokuB(): void {
  if (timerHandle !== null) {
    window.clearInterval(timerHandle);
    timerHandle = null;
  }
  if (visibilityBound) {
    document.removeEventListener("visibilitychange", onVisibilityChange);
    visibilityBound = false;
  }
  autoPaused = false;
}

export function isKamokuBActive(): boolean {
  return currentExercise !== null;
}

function stopTimer(): void {
  if (timerHandle !== null) {
    window.clearInterval(timerHandle);
    timerHandle = null;
  }
}

function startTimer(item: BExerciseItem): void {
  stopTimer();
  if (!currentExercise?.show_timer) return;
  if (item.case_data.questions.every((sq) => Boolean(item.answers[sq.id]))) return;
  if (!visibilityBound) {
    document.addEventListener("visibilitychange", onVisibilityChange);
    visibilityBound = true;
  }
  autoPaused = document.visibilityState === "hidden";
  timerHandle = window.setInterval(() => {
    if (timerPaused || autoPaused) return;
    elapsedSeconds += 1;
    const display = document.querySelector<HTMLElement>("[data-b-timer-text]");
    if (display) {
      const limitSec = item.case_data.estimated_minutes * 60;
      display.textContent = `${formatElapsed(elapsedSeconds)} / 目安 ${formatElapsed(limitSec)}`;
      display.classList.toggle("over-time", elapsedSeconds > limitSec);
    }
  }, 1000);
}

function formatRichText(text: string): string {
  const withInline = renderQuestionBodyMarkdown(text);
  const withSlots = withInline.replace(
    /【\s*([a-zA-Z0-9ａ-ｚＡ-Ｚ０-９]+)\s*】/gu,
    (_m, slot: string) => `<span class="b-slot-pill">【 ${slot} 】</span>`,
  );
  return withSlots.replace(/\n/g, "<br>");
}

function renderMarkdownBlockContent(content: string): string {
  const sections = content.split(/\n{2,}/);
  const html: string[] = [];
  for (const rawSection of sections) {
    const lines = rawSection
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (!lines.length) continue;

    let textBuf: string[] = [];
    let listBuf: string[] = [];
    const flushText = () => {
      if (!textBuf.length) return;
      html.push(`<p class="b-paragraph">${formatRichText(textBuf.join("\n"))}</p>`);
      textBuf = [];
    };
    const flushList = () => {
      if (!listBuf.length) return;
      const items = listBuf
        .map((item) => `<li>${formatRichText(item)}</li>`)
        .join("");
      html.push(`<ul class="b-md-list">${items}</ul>`);
      listBuf = [];
    };

    for (const line of lines) {
      if (line.startsWith("#### ")) {
        flushText();
        flushList();
        html.push(`<h4 class="b-md-h4">${formatRichText(line.slice(5))}</h4>`);
      } else if (line.startsWith("### ")) {
        flushText();
        flushList();
        html.push(`<h3 class="b-md-h3">${formatRichText(line.slice(4))}</h3>`);
      } else if (line.startsWith("- ")) {
        flushText();
        listBuf.push(line.slice(2));
      } else {
        flushList();
        textBuf.push(line);
      }
    }
    flushText();
    flushList();
  }
  return html.join("");
}

function renderScenarioBlock(block: BScenarioBlock): string {
  if (block.type === "markdown") {
    return `<section class="b-block b-block-text" id="b-ref-${esc(block.id)}" data-b-block="${esc(block.id)}">${renderMarkdownBlockContent(block.content)}</section>`;
  }
  if (block.type === "table") {
    const headerCells = block.headers
      .map((h) => `<th scope="col">${formatRichText(h)}</th>`)
      .join("");
    const bodyRows = block.rows
      .map(
        (row) =>
          `<tr>${row.map((cell) => `<td>${formatRichText(cell)}</td>`).join("")}</tr>`,
      )
      .join("");
    const notes = block.notes?.length
      ? `<div class="b-table-notes">${block.notes.map((n) => `<p>${formatRichText(n)}</p>`).join("")}</div>`
      : "";
    return `<section class="b-block b-block-table" id="b-ref-${esc(block.id)}" data-b-block="${esc(block.id)}">
      <div class="b-table-caption">
        <span>${esc(block.title)}</span>
        ${block.scrollable ? '<span class="b-scroll-hint">左右にスクロールできます</span>' : ""}
      </div>
      <div class="b-table-wrap${block.scrollable ? " scrollable" : ""}">
        <table class="b-data-table">
          <thead><tr>${headerCells}</tr></thead>
          <tbody>${bodyRows}</tbody>
        </table>
      </div>
      ${notes}
    </section>`;
  }
  if (block.type === "dialogue") {
    const lines = block.lines
      .map(
        (line) =>
          `<div class="b-dialogue-line"><div class="b-dialogue-speaker">${esc(line.speaker)}${line.role ? ` <span class="muted small">(${esc(line.role)})</span>` : ""}</div><p>${formatRichText(line.text)}</p></div>`,
      )
      .join("");
    return `<section class="b-block b-block-dialogue" id="b-ref-${esc(block.id)}" data-b-block="${esc(block.id)}">
      ${block.title ? `<div class="b-table-caption"><span>${esc(block.title)}</span></div>` : ""}
      <div class="b-dialogue-list">${lines}</div>
    </section>`;
  }
  if (block.type === "callout") {
    return `<section class="b-block b-block-callout" id="b-ref-${esc(block.id)}" data-b-block="${esc(block.id)}">
      ${block.title ? `<div class="b-callout-title">${esc(block.title)}</div>` : ""}
      <p>${formatRichText(block.content)}</p>
    </section>`;
  }
  return `<section class="b-block b-block-image" id="b-ref-${esc(block.id)}" data-b-block="${esc(block.id)}">
    <div class="b-table-caption"><span>${esc(block.title)}</span></div>
    <figure class="question-figure">${imageFrameHtml(`<img class="question-image" src="/api/images/${esc(block.asset_key)}" alt="${esc(block.alt)}" loading="lazy" decoding="async">`)}</figure>
  </section>`;
}

function categoryNameById(id: string): string {
  const c = loadedCategories.find((cat) => cat.id === id);
  return c ? `${c.code}. ${c.name}` : id;
}

async function loadBCatalog(ctx: KamokuBContext): Promise<void> {
  if (!ctx.isConfigured()) {
    loadedCategories = bCategories;
    loadedCases = bSampleCases;
    paidTotalCount = bSampleCases.filter(
      (c) => c.published && c.access_tier === "paid",
    ).length;
    hasPaidAccess = ctx.isAdmin();
    usingRemoteDb = false;
    return;
  }
  try {
    const res = await ctx.request<BCatalogResponse>("b_catalog");
    loadedCategories = res.categories.length ? res.categories : bCategories;
    loadedCases = res.cases;
    paidTotalCount = res.paid_total_count;
    hasPaidAccess = res.has_paid_access;
    usingRemoteDb = true;
    const availableIds = new Set(loadedCases.map((c) => c.id));
    selectedCaseIds = selectedCaseIds.filter((id) => availableIds.has(id));
    if (!selectedCaseIds.length) {
      selectedCaseIds = loadedCases
        .filter((c) => c.access_tier === "free")
        .map((c) => c.id);
    }
    if (ctx.isLoggedIn() && hasPaidAccess) {
      try {
        latestStatus = await ctx.request<BLatestStatusResponse>("b_latest_status");
      } catch {
        latestStatus = { has_active_exercise: false, cases: {} };
      }
    } else {
      latestStatus = { has_active_exercise: false, cases: {} };
    }
  } catch {
    // 科目Bテーブル未適用時はローカルサンプルへ安全にフォールバック
    loadedCategories = bCategories;
    loadedCases = bSampleCases;
    paidTotalCount = bSampleCases.filter(
      (c) => c.published && c.access_tier === "paid",
    ).length;
    hasPaidAccess = ctx.isAdmin();
    usingRemoteDb = false;
    latestStatus = { has_active_exercise: false, cases: {} };
  }
}

async function ensureCaseRevealed(
  c: BCase,
  ctx: KamokuBContext,
): Promise<void> {
  const needsReveal = c.questions.some(
    (q) => q.correct_choice_id == null || q.explanation == null,
  );
  if (!needsReveal || !usingRemoteDb) return;
  const res = await ctx.request<BRevealResponse>("b_reveal_case", {
    target_case_id: c.id,
  });
  const revealMap = new Map(res.questions.map((rq) => [rq.id, rq]));
  for (const q of c.questions) {
    const revealed = revealMap.get(q.id);
    if (revealed) {
      q.correct_choice_id = revealed.correct_choice_id;
      q.explanation = revealed.explanation;
    }
  }
}

function renderSetupView(ctx: KamokuBContext): void {
  stopTimer();
  const canAccessPaid = usingRemoteDb ? hasPaidAccess : ctx.isAdmin();
  const sampleCases = loadedCases.filter(
    (c) => c.published && c.origin === "ipa_sample" && c.access_tier === "free",
  );
  const originalFreeCases = loadedCases.filter(
    (c) => c.published && c.origin === "ai_original" && c.access_tier === "free",
  );
  const originalPaidCases = loadedCases.filter(
    (c) => c.published && c.origin === "ai_original" && c.access_tier === "paid",
  );
  const statusRank = (c: BCase): number => {
    const st = c.access_tier === "paid" ? latestStatus.cases[c.id] : undefined;
    if (!st) return 0; // 無回答
    return st.all_correct ? 2 : 1; // 間違えた問題(1) ＞ 正解問題(2)
  };
  const sortOriginalCases = (cases: BCase[]): BCase[] =>
    [...cases].sort((a, b) => {
      if (canAccessPaid && a.access_tier !== b.access_tier) {
        return a.access_tier === "paid" ? -1 : 1; // 有料ユーザーは無料問題を一番下
      }
      const rankDiff = statusRank(a) - statusRank(b);
      if (rankDiff !== 0) return rankDiff;
      return a.id.localeCompare(b.id);
    });
  const visibleOriginalCases = sortOriginalCases(
    canAccessPaid ? [...originalPaidCases, ...originalFreeCases] : originalFreeCases,
  );
  const activeCases =
    activeSetupTab === "sample" ? sampleCases : visibleOriginalCases;
  const majors = loadedCategories.filter((c) => c.level === 1);

  const renderCaseRows = (list: BCase[], showTierBadge = false) => `
    <div class="b-case-select-list">
      ${list
        .map((c) => {
          const st = c.access_tier === "paid" ? latestStatus.cases[c.id] : undefined;
          const statusChip = st
            ? `<span class="b-history-chip ${st.all_correct ? "correct" : "incorrect"}">${st.all_correct ? "✓ 正解" : "× 要復習"}${st.last_elapsed_seconds != null ? ` (${formatElapsed(st.last_elapsed_seconds)})` : ""}</span>`
            : "";
          return `<div class="b-case-select-row">
            <label class="b-case-select-label">
              <input type="checkbox" name="b-case" value="${esc(c.id)}" ${selectedCaseIds.includes(c.id) ? "checked" : ""}>
              <div class="b-case-select-title-line">
                ${
                  showTierBadge
                    ? c.access_tier === "paid"
                      ? '<span class="b-badge b-badge-paid">有料</span>'
                      : '<span class="b-badge b-badge-free">無料</span>'
                    : ""
                }
                <strong>${esc(c.title)}</strong>
                ${statusChip}
                <span class="small muted">目安 ${c.estimated_minutes}分 ／ ${difficultyLabels[c.difficulty_level]}</span>
              </div>
            </label>
            <button type="button" class="secondary b-tiny-btn b-case-direct-btn" data-b-direct-case="${esc(c.id)}">この問題を解く</button>
          </div>`;
        })
        .join("")}
    </div>
    <div class="category-controls">
      <div class="settings">
        <label class="check">
          <input type="checkbox" name="b-timer" ${showTimer ? "checked" : ""}>
          目安タイマーを表示する
        </label>
        <label class="check">
          <input type="checkbox" name="b-slot-filter" ${enableSlotFilter ? "checked" : ""}>
          空欄の絞り込みメモを使う
        </label>
        <label class="check">
          <input type="checkbox" name="b-random-order" ${randomOrder ? "checked" : ""}>
          ランダムに出題
        </label>
      </div>
      <div class="category-actions">
        <button type="button" class="secondary" data-b-case-all>全選択</button>
        <button type="button" class="secondary" data-b-case-none>全解除</button>
      </div>
    </div>
  `;

  const sampleTabPanel = renderCaseRows(sampleCases, false);

  const originalTabPanel = `
    ${
      visibleOriginalCases.length
        ? `<div class="b-original-trial-block">
            <div class="b-paid-panel-head">
              <strong>デタマネ オリジナル演習問題</strong>
            </div>
            ${renderCaseRows(visibleOriginalCases, true)}
          </div>`
        : ""
    }
    <div class="b-paid-panel${visibleOriginalCases.length ? " b-paid-panel-divided" : ""}">
      <div class="b-paid-panel-head">
        <span class="b-badge b-badge-paid">有料プラン（準備中）</span>
        <strong>${!canAccessPaid && paidTotalCount ? `🔒 有料オリジナル問題 ${paidTotalCount}問収録済み（有料会員向けに公開予定）` : "今後の追加予定"}</strong>
      </div>
      <p class="small muted">${esc(bPlannedPaidSummary.description)}</p>
      <ul class="b-plan-list small">
        <li><strong>科目Aの全問題：</strong>無料（過去問・サンプル・オリジナル問題すべて）</li>
        <li><strong>科目BのIPA公式サンプル問題：</strong>無料（ゲストでも2ペイン演習・解説を利用可能）</li>
        <li><strong>科目Bのオリジナル演習問題：</strong>有料プランとして順次公開予定（現在、管理者アカウントのみ有料問題のプレビューが可能）</li>
      </ul>
      <div class="b-planned-themes">
        <p class="small"><strong>収録予定の技能分野（全4大項目・16小項目）</strong></p>
        <div class="b-tag-row">
          ${majors.map((m) => `<span class="b-skill-tag">🔒 ${esc(m.code)}. ${esc(m.name)}</span>`).join("")}
        </div>
      </div>
    </div>
  `;

  const totalPublished = sampleCases.length + visibleOriginalCases.length;

  ctx.render(`
    <div class="section-heading">
      <div>
        <h1>今日の学習を始めましょう。</h1>
        <p class="muted">問題を選んで、自分のペースで科目Bのケース演習に取り組めます。</p>
      </div>
    </div>
    ${noticeText ? `<div role="status" class="notice">${esc(noticeText)}</div>` : ""}
    <div class="b-setup-tabs b-history-subject-tabs" role="tablist" aria-label="出題の科目切替">
      <button type="button" role="tab" class="b-setup-tab" data-b-switch-subject="a" aria-selected="false">科目A</button>
      <button type="button" role="tab" class="b-setup-tab active" data-b-switch-subject="b" aria-selected="true">科目B</button>
    </div>
    <form id="b-practice-form" class="card setup">
      <div class="setup-heading">
        <h2>出題条件</h2>
        <span class="small muted">利用可能な問題 ${totalPublished}問</span>
      </div>

      <div class="b-setup-tabs" role="tablist" aria-label="問題の種類">
        <button type="button" role="tab" class="b-setup-tab${activeSetupTab === "sample" ? " active" : ""}" data-b-setup-tab="sample" aria-selected="${activeSetupTab === "sample"}">
          IPA公式サンプル（無料）
        </button>
        <button type="button" role="tab" class="b-setup-tab${activeSetupTab === "original" ? " active" : ""}" data-b-setup-tab="original" aria-selected="${activeSetupTab === "original"}">
          オリジナル演習問題（AI作成・${canAccessPaid ? `全${visibleOriginalCases.length}問` : `無料体験${originalFreeCases.length}問`}）
        </button>
      </div>

      <div class="b-setup-tabpanel" role="tabpanel">
        ${activeSetupTab === "sample" ? sampleTabPanel : originalTabPanel}
      </div>

      ${
        activeCases.length
          ? `<div class="setup-actions">
              <button type="submit">選択した問題を出題する</button>
              ${activeSetupTab === "original" && latestStatus.has_active_exercise ? '<button type="button" class="secondary" data-b-resume-exercise>中断している有料演習を再開</button>' : ""}
            </div>`
          : ""
      }
    </form>
  `);

  noticeText = "";

  document
    .querySelector<HTMLButtonElement>('[data-b-switch-subject="a"]')
    ?.addEventListener("click", () => {
      location.hash = "practice";
    });

  document
    .querySelectorAll<HTMLButtonElement>("[data-b-setup-tab]")
    .forEach((btn) => {
      btn.onclick = () => {
        activeSetupTab =
          btn.dataset.bSetupTab === "original" ? "original" : "sample";
        renderSetupView(ctx);
      };
    });

  const form = document.querySelector<HTMLFormElement>("#b-practice-form");
  const caseInputs = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[name="b-case"]'),
  );
  const syncCases = () => {
    const visibleIds = new Set(activeCases.map((c) => c.id));
    const checkedVisible = caseInputs
      .filter((i) => i.checked)
      .map((i) => i.value);
    selectedCaseIds = [
      ...selectedCaseIds.filter((id) => !visibleIds.has(id)),
      ...checkedVisible,
    ];
  };
  caseInputs.forEach((input) => input.addEventListener("change", syncCases));

  document.querySelector("[data-b-case-all]")?.addEventListener("click", () => {
    caseInputs.forEach((i) => (i.checked = true));
    syncCases();
  });
  document.querySelector("[data-b-case-none]")?.addEventListener("click", () => {
    caseInputs.forEach((i) => (i.checked = false));
    syncCases();
  });

  document
    .querySelector<HTMLButtonElement>("[data-b-resume-exercise]")
    ?.addEventListener("click", () => {
      void resumeActiveExercise(ctx);
    });

  document
    .querySelectorAll<HTMLButtonElement>("[data-b-direct-case]")
    .forEach((btn) => {
      btn.onclick = () => {
        const fd = form ? new FormData(form) : null;
        if (fd) {
          showTimer = fd.has("b-timer");
          enableSlotFilter = fd.has("b-slot-filter");
          randomOrder = fd.has("b-random-order");
        }
        const target = activeCases.find(
          (c) => c.id === btn.dataset.bDirectCase,
        );
        if (target) void startExerciseWithCases([target], ctx);
      };
    });

  form?.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!activeCases.length) return;
    const fd = new FormData(form);
    const checkedIds = fd.getAll("b-case").map(String);
    showTimer = fd.has("b-timer");
    enableSlotFilter = fd.has("b-slot-filter");
    randomOrder = fd.has("b-random-order");
    if (!checkedIds.length) {
      noticeText = "問題を1つ以上選択してください。";
      renderSetupView(ctx);
      return;
    }
    const selected = activeCases.filter((c) => checkedIds.includes(c.id));
    if (!selected.length) {
      noticeText = "選択された問題が見つかりません。";
      renderSetupView(ctx);
      return;
    }
    void startExerciseWithCases(selected, ctx);
  });
}

function hydrateServerExercise(raw: BExercise): BExercise {
  return {
    ...raw,
    persisted: true,
    items: raw.items.map((it) => ({
      ...it,
      answers: it.answers ?? {},
      revealed: false,
      revealedQuestions: {},
    })),
  };
}

async function resumeActiveExercise(ctx: KamokuBContext): Promise<void> {
  try {
    const raw = await ctx.request<BExercise | null>("b_active_exercise");
    if (!raw || !raw.items.length) {
      noticeText = "中断中の有料演習はありません。";
      latestStatus.has_active_exercise = false;
      renderSetupView(ctx);
      return;
    }
    currentExercise = hydrateServerExercise(raw);
    showTimer = currentExercise.show_timer;
    enableSlotFilter = currentExercise.enable_slot_filter;
    // 最初の未回答ケース＆未回答設問へジャンプ
    let startCaseIdx = 0;
    let startQIdx = 0;
    for (let i = 0; i < currentExercise.items.length; i++) {
      const it = currentExercise.items[i]!;
      const qIdx = it.case_data.questions.findIndex((sq) => !it.answers[sq.id]);
      if (qIdx >= 0) {
        startCaseIdx = i;
        startQIdx = qIdx;
        break;
      }
    }
    currentIndex = startCaseIdx;
    currentQuestionIndex = startQIdx;
    draftChoicesMap.clear();
    mobileTab = "case";
    markerEnabled = false;
    timerPaused = false;
    timerEverPaused = false;
    elapsedSeconds = currentExercise.items[startCaseIdx]?.elapsed_seconds ?? 0;
    renderExerciseView(ctx);
  } catch (err) {
    noticeText =
      err instanceof Error ? err.message : "演習の再開に失敗しました。";
    renderSetupView(ctx);
  }
}

async function startExerciseWithCases(
  cases: BCase[],
  ctx: KamokuBContext,
): Promise<void> {
  const canAccessPaid = usingRemoteDb ? hasPaidAccess : ctx.isAdmin();
  const allowedCases = cases.filter(
    (c) => c.access_tier === "free" || canAccessPaid,
  );
  if (!allowedCases.length) {
    noticeText = "有料問題は現在、管理者アカウントのみ閲覧・演習できます。";
    renderSetupView(ctx);
    return;
  }

  const orderedCases =
    randomOrder && allowedCases.length > 1
      ? shuffled(allowedCases)
      : allowedCases;

  const allPaid = orderedCases.every((c) => c.access_tier === "paid");
  if (allPaid && usingRemoteDb && ctx.isLoggedIn() && hasPaidAccess) {
    try {
      const raw = await ctx.request<BExercise>("b_start_exercise", {
        target_case_ids: orderedCases.map((c) => c.id),
        p_show_timer: showTimer,
        p_enable_slot_filter: enableSlotFilter,
        replace_existing: true,
      });
      currentExercise = hydrateServerExercise(raw);
      currentIndex = 0;
      currentQuestionIndex = 0;
      draftChoicesMap.clear();
      mobileTab = "case";
      markerEnabled = false;
      timerPaused = false;
      timerEverPaused = false;
      elapsedSeconds = 0;
      renderExerciseView(ctx);
      return;
    } catch {
      // 履歴テーブル未適用時はローカル演習へ安全にフォールバック
    }
  }

  currentExercise = {
    id: crypto.randomUUID(),
    show_timer: showTimer,
    enable_slot_filter: enableSlotFilter,
    persisted: false,
    items: orderedCases.map((c) => ({
      id: crypto.randomUUID(),
      case_data: c,
      answers: {},
      revealed: false,
      revealedQuestions: {},
    })),
  };
  currentIndex = 0;
  currentQuestionIndex = 0;
  draftChoicesMap.clear();
  mobileTab = "case";
  markerEnabled = false;
  timerPaused = false;
  timerEverPaused = false;
  elapsedSeconds = 0;
  renderExerciseView(ctx);
}

function renderMatrixChoices(
  q: BQuestion,
  item: BExerciseItem,
  locked: boolean,
  selectedId: number | null,
  correctId: number | undefined,
): string {
  const cols = q.matrix_columns ?? [];
  const key = qStateKey(item, q);
  const eliminated = eliminatedChoicesMap.get(key) ?? new Set<number>();
  const slotFilters = slotFiltersMap.get(key) ?? {};
  const hasFilter = Object.values(slotFilters).some(Boolean);
  const colValues = matrixColumnValues(q);

  const matchedCount = hasFilter
    ? q.choices.filter((c) => matchesMatrixFilter(c, slotFilters)).length
    : q.choices.length;

  const filterBar =
    currentExercise?.enable_slot_filter && !locked && cols.length > 0
      ? `<div class="b-slot-filter-bar" aria-label="空欄ごとの絞り込みメモ">
          <div class="b-slot-filter-head">
            <span class="small"><strong>空欄ごとの絞り込みメモ</strong>（学習支援）</span>
            <span class="small muted">${hasFilter ? `合致：${matchedCount}件` : "仮の答えを選ぶと該当行を強調します"}</span>
            ${hasFilter ? '<button type="button" class="secondary b-tiny-btn" data-b-reset-filter>リセット</button>' : ""}
          </div>
          <div class="b-slot-filter-controls">
            ${cols
              .map(
                (col, colIdx) => `<label class="b-slot-filter-item">
                  <span>【 ${esc(col)} 】</span>
                  <select data-b-slot-select="${colIdx}">
                    <option value="">すべて</option>
                    ${colValues[colIdx]!
                      .map(
                        (v) =>
                          `<option value="${esc(v)}" ${slotFilters[colIdx] === v ? "selected" : ""}>${esc(v)}</option>`,
                      )
                      .join("")}
                  </select>
                </label>`,
              )
              .join("")}
          </div>
        </div>`
      : "";

  const rows = q.choices
    .map((choice) => {
      const isEliminated = eliminated.has(choice.id);
      const isFilteredOut = hasFilter && !matchesMatrixFilter(choice, slotFilters);
      const isSelected = selectedId === choice.id;
      const isCorrect = correctId === choice.id;
      const isWrongSelected = locked && isSelected && correctId != null && !isCorrect;
      const rowClasses = [
        "b-matrix-row",
        isSelected ? "selected" : "",
        isCorrect ? "correct" : "",
        isWrongSelected ? "incorrect" : "",
        isEliminated ? "eliminated" : "",
        isFilteredOut && !locked ? "filtered-out" : "",
        hasFilter && !isFilteredOut && !locked ? "filtered-match" : "",
      ]
        .filter(Boolean)
        .join(" ");

      const statusBadge = isCorrect
        ? '<span class="b-row-badge correct">正解</span>'
        : isWrongSelected
          ? '<span class="b-row-badge incorrect">選択</span>'
          : "";

      return `<tr class="${rowClasses}" data-b-choice-row="${choice.id}">
        <td class="b-matrix-symbol">
          <button type="button" class="b-matrix-pick" data-b-pick="${choice.id}" aria-pressed="${isSelected}" ${locked || isEliminated ? "disabled" : ""}>
            <span class="b-choice-circle">${esc(choice.label)}</span>
          </button>
          ${statusBadge}
        </td>
        ${(choice.cells ?? []).map((cell) => `<td>${esc(cell)}</td>`).join("")}
        <td class="b-matrix-elim">
          ${
            !locked
              ? `<button type="button" class="b-elim-btn" data-b-elim-choice="${choice.id}" aria-pressed="${isEliminated}" title="${isEliminated ? "除外を解除" : "候補から除外"}">${isEliminated ? "戻す" : "×"}</button>`
              : ""
          }
        </td>
      </tr>`;
    })
    .join("");

  return `${filterBar}
    <div class="b-matrix-wrap">
      <table class="b-matrix-table">
        <thead>
          <tr>
            <th scope="col" class="b-matrix-symbol-th">記号</th>
            ${cols.map((col) => `<th scope="col">【 ${esc(col)} 】</th>`).join("")}
            <th scope="col" class="b-matrix-elim-th">${!locked ? "除外" : ""}</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

function renderSingleChoices(
  q: BQuestion,
  item: BExerciseItem,
  locked: boolean,
  selectedId: number | null,
  correctId: number | undefined,
): string {
  const eliminated = eliminatedChoicesMap.get(qStateKey(item, q)) ?? new Set<number>();
  return `<div class="b-single-choices">${q.choices
    .map((choice) => {
      const isEliminated = eliminated.has(choice.id);
      const isSelected = selectedId === choice.id;
      const isCorrect = correctId === choice.id;
      const isWrongSelected = locked && isSelected && correctId != null && !isCorrect;
      return `<div class="b-single-choice ${isSelected ? "selected" : ""} ${isCorrect ? "correct" : ""} ${isWrongSelected ? "incorrect" : ""} ${isEliminated ? "eliminated" : ""}">
        <button type="button" class="b-single-pick" data-b-pick="${choice.id}" aria-pressed="${isSelected}" ${locked || isEliminated ? "disabled" : ""}>
          <span class="b-choice-circle">${esc(choice.label)}</span>
          <span>${esc(choice.body ?? "")}</span>
        </button>
        ${
          !locked
            ? `<button type="button" class="b-elim-btn" data-b-elim-choice="${choice.id}" aria-pressed="${isEliminated}" title="${isEliminated ? "除外を解除" : "候補から除外"}">${isEliminated ? "戻す" : "×"}</button>`
            : ""
        }
      </div>`;
    })
    .join("")}</div>`;
}

function renderExplanationSection(
  c: BCase,
  q: BQuestion,
  item: BExerciseItem,
): string {
  const answer = item.answers[q.id];
  const isRevealed = Boolean(item.revealedQuestions[q.id] || item.revealed);
  if ((!answer && !isRevealed) || !q.explanation) return "";

  const correctChoice = q.choices.find((ch) => ch.id === q.correct_choice_id);
  const resultClass = answer ? (answer.correct ? " correct" : " incorrect") : "";
  const heading = answer
    ? answer.correct
      ? "正解です"
      : "不正解です"
    : "正解・解説";

  const tableBlockMap = new Map<string, { num: number; title: string }>();
  let tableSeq = 0;
  for (const b of c.scenario_blocks) {
    if (b.type === "table") {
      tableSeq += 1;
      tableBlockMap.set(b.id, { num: tableSeq, title: b.title });
    }
  }

  const stepsHtml = q.explanation.steps
    .map((step) => {
      const refButtons = step.refs
        .map((refId) => {
          const tbl = tableBlockMap.get(refId);
          if (!tbl) return "";
          return `<button type="button" class="b-jump-chip" data-b-jump-ref="${esc(refId)}" title="${esc(tbl.title)}を見る" aria-label="${esc(tbl.title)}を見る">${tableIconSvg}<span>${tbl.num}</span></button>`;
        })
        .filter(Boolean)
        .join("");
      return `<li class="b-exp-step">
        <div class="b-exp-step-head">
          <span class="b-slot-pill">【 ${esc(step.slot)} 】</span>
          <strong class="b-exp-step-answer">${esc(step.answer)}</strong>
          <div class="b-ref-chips">${refButtons}</div>
        </div>
        <div class="b-exp-step-body">${renderExplanationMarkdown(step.detail)}</div>
      </li>`;
    })
    .join("");

  const candidateNotesHtml = q.explanation.candidate_notes?.length
    ? `<div class="b-exp-block">
        <h3>候補・紛らわしい判断の比較</h3>
        <ul class="b-candidate-notes">
          ${q.explanation.candidate_notes
            .map(
              (note) => `<li class="b-candidate-note ${note.is_correct ? "is-correct" : "is-wrong"}">
                <div class="b-candidate-note-head">
                  <strong>${esc(note.key)}</strong>
                  <span class="b-row-badge ${note.is_correct ? "correct" : "incorrect"}">${note.is_correct ? "適切" : "不適切"}</span>
                </div>
                <div>${renderExplanationMarkdown(note.detail)}</div>
              </li>`,
            )
            .join("")}
        </ul>
      </div>`
    : "";

  return `<section class="explanation b-explanation${resultClass}">
    <div class="b-exp-header">
      <h2>${heading} · 正解：${esc(correctChoice?.label ?? "")}</h2>
      <div class="b-exp-header-meta small muted">
        ${answer?.used_reveal_before_answer ? '<span class="b-reveal-badge">解説先見</span>' : ""}
        ${answer && answer.elapsed_seconds != null ? `<span>解答時間 ${formatElapsed(answer.elapsed_seconds)}</span>` : ""}
      </div>
    </div>

    <div class="b-exp-meta">
      <div class="small"><strong>出題趣旨：</strong>${formatRichText(c.exam_intent)}</div>
    </div>

    <div class="b-exp-block">
      <h3>全体の考え方</h3>
      <div class="explanation-body">${renderExplanationMarkdown(q.explanation.summary)}</div>
    </div>

    <div class="b-exp-block">
      <h3>空欄別・ステップ別の根拠</h3>
      <ol class="b-exp-steps">${stepsHtml}</ol>
    </div>

    ${candidateNotesHtml}

    ${
      q.explanation.practice_tip
        ? `<div class="b-exp-tip"><strong>解法のポイント：</strong><div class="explanation-body">${renderExplanationMarkdown(q.explanation.practice_tip)}</div></div>`
        : ""
    }

    ${
      c.related_a_categories.length
        ? `<div class="b-exp-related small muted">関連する科目A分野：${c.related_a_categories.map((name) => `<span class="b-related-tag">${esc(name)}</span>`).join(" ")}</div>`
        : ""
    }
  </section>`;
}

function renderExerciseView(
  ctx: KamokuBContext,
  scrollMode: "reset" | "preserve-all" | "preserve-left" = "reset",
): void {
  const prevLeftScroll =
    scrollMode !== "reset"
      ? (document.querySelector<HTMLElement>(".b-pane-left")?.scrollTop ?? 0)
      : 0;
  const prevRightScroll =
    scrollMode === "preserve-all"
      ? (document.querySelector<HTMLElement>(".b-pane-right")?.scrollTop ?? 0)
      : 0;
  const prevWindowScrollY = scrollMode === "preserve-all" ? window.scrollY : 0;

  const ex = currentExercise;
  if (!ex) {
    renderSetupView(ctx);
    return;
  }

  const item = ex.items[currentIndex];
  if (!item) {
    stopTimer();
    const totalQuestions = ex.items.reduce(
      (sum, it) => sum + it.case_data.questions.length,
      0,
    );
    const correctCount = ex.items.reduce(
      (sum, it) =>
        sum + Object.values(it.answers).filter((a) => a.correct).length,
      0,
    );
    const accuracyPercent =
      totalQuestions > 0 ? Math.round((correctCount / totalQuestions) * 100) : 0;
    const accuracyText = totalQuestions > 0 ? `${accuracyPercent}%` : "—";
    const completedComment =
      totalQuestions === 0
        ? "ケース演習が完了しました。次のケースにも取り組んでみましょう。"
        : accuracyPercent === 100
          ? "全問正解です。業務シナリオの読み取りが安定しています。"
          : accuracyPercent >= 80
            ? "高い正答率です。設問ごとの解説も確認して理解を仕上げましょう。"
            : accuracyPercent >= 60
              ? "要点は押さえられています。迷った設問は資料の見直しポイントを確認しましょう。"
              : "資料と設問の結び付けを復習すると正答率が伸びます。科目Aの関連知識とあわせて確認しましょう。";
    const totalElapsedSeconds = ex.show_timer
      ? ex.items.reduce((sum, it) => {
          if (typeof it.elapsed_seconds === "number") return sum + it.elapsed_seconds;
          const maxAns = Object.values(it.answers).reduce(
            (mx, a) =>
              typeof a.elapsed_seconds === "number" && a.elapsed_seconds > mx
                ? a.elapsed_seconds
                : mx,
            0,
          );
          return sum + maxAns;
        }, 0)
      : null;
    const elapsedText =
      totalElapsedSeconds != null
        ? formatDurationJapanese(totalElapsedSeconds)
        : null;
    ctx.render(`
      <section class="card completed">
        <div class="completed-header">
          <h1>科目B 演習が完了しました。</h1>
          <p class="completed-comment">${esc(completedComment)}</p>
          <div class="completed-stats">
            <div class="completed-stat"><span class="muted small">正答率</span><strong class="completed-accuracy">${esc(accuracyText)}</strong></div>
            <div class="completed-stat"><span class="muted small">正答数</span><strong class="completed-score">${correctCount}問正解 ／ ${totalQuestions}問</strong></div>
            ${elapsedText ? `<div class="completed-stat"><span class="muted small">所要時間</span><strong class="completed-duration">${esc(elapsedText)}</strong></div>` : ""}
          </div>
        </div>
        <div class="completed-actions">
          <button type="button" data-b-finish>科目Bの出題条件へ戻る</button>
        </div>
      </section>
    `);
    document.querySelector("[data-b-finish]")?.addEventListener("click", () => {
      currentExercise = null;
      renderSetupView(ctx);
    });
    return;
  }

  const c = item.case_data;
  const q = c.questions[currentQuestionIndex] ?? c.questions[0]!;
  const answer = item.answers[q.id];
  const isRevealed = Boolean(item.revealedQuestions[q.id] || item.revealed);
  const locked = Boolean(answer);
  const stateKey = qStateKey(item, q);
  const selectedId = answer
    ? answer.selected_choice_id
    : (draftChoicesMap.get(stateKey) ?? null);
  const correctId = answer || isRevealed ? q.correct_choice_id : undefined;
  const eliminatedCandidates =
    eliminatedCandidatesMap.get(stateKey) ?? new Set<string>();
  eliminatedCandidatesMap.set(stateKey, eliminatedCandidates);

  const jumpChips = c.scenario_blocks
    .filter((b): b is Extract<BScenarioBlock, { type: "table" }> => b.type === "table")
    .map(
      (b, idx) =>
        `<button type="button" class="b-jump-chip" data-b-jump="${esc(b.id)}" title="${esc(b.title)}" aria-label="${esc(b.title)}へジャンプ">${tableIconSvg}<span>${idx + 1}</span></button>`,
    )
    .join("");

  const scenarioHtml = c.scenario_blocks.map(renderScenarioBlock).join("");
  const casePublicId =
    c.public_id ?? loadedCases.find((lc) => lc.id === c.id)?.public_id;
  const showCasePublicId = Boolean(
    casePublicId && (ctx.isAdmin() || new URLSearchParams(location.search).get("debug") === "1"),
  );
  const savedMarkedHtml = markedScenarioHtmlMap.get(item);
  const scenarioBodyContent =
    savedMarkedHtml ??
    `<div class="b-case-title-line">
              <div class="b-case-title-main">
                <h1>${esc(c.title)}</h1>
                <span class="b-badge ${c.access_tier === "free" ? "b-badge-free" : "b-badge-paid"}">${c.access_tier === "free" ? "無料" : "有料"}</span>
              </div>
              ${showCasePublicId ? `<p class="question-public-id b-case-public-id"><code>${esc(casePublicId)}</code></p>` : ""}
            </div>
            ${scenarioHtml}`;

  const candidatesHtml = q.candidates?.length
    ? `<div class="b-candidates-box">
        <div class="b-candidates-head">
          <strong>選択肢の候補文</strong>
          <span class="small muted">クリックで取り消し線を付けられます</span>
        </div>
        <ul class="b-candidates-list">
          ${q.candidates
            .map((cand) => {
              const isElim = eliminatedCandidates.has(cand.key);
              return `<li>
                <button type="button" class="b-candidate-btn${isElim ? " eliminated" : ""}" data-b-elim-cand="${esc(cand.key)}" aria-pressed="${isElim}">
                  <span class="b-candidate-key">${esc(cand.key)}</span>
                  <span class="b-candidate-body">${esc(cand.body)}</span>
                </button>
              </li>`;
            })
            .join("")}
        </ul>
      </div>`
    : "";

  const choicesHtml =
    q.question_type === "matrix_combination"
      ? renderMatrixChoices(q, item, locked, selectedId, correctId)
      : renderSingleChoices(q, item, locked, selectedId, correctId);

  const isMultiQuestion = c.questions.length > 1;
  const answeredCount = c.questions.filter((sq) => Boolean(item.answers[sq.id])).length;
  const allAnswered = answeredCount === c.questions.length;
  const selectedCount = c.questions.filter(
    (sq) =>
      Boolean(item.answers[sq.id]) || draftChoicesMap.has(qStateKey(item, sq)),
  ).length;
  const allDraftReady = selectedCount === c.questions.length;
  const nextUnselectedIndex = c.questions.findIndex(
    (sq, idx) =>
      idx !== currentQuestionIndex &&
      !item.answers[sq.id] &&
      !draftChoicesMap.has(qStateKey(item, sq)),
  );
  const questionTabsHtml = isMultiQuestion
    ? `<div class="b-subq-bar" role="navigation" aria-label="設問切替">
        <div class="b-subq-tabs" role="tablist">${c.questions
          .map((subq, idx) => {
            const subAns = item.answers[subq.id];
            const subDraftId = draftChoicesMap.get(qStateKey(item, subq));
            const subDraftLabel =
              subDraftId != null
                ? (subq.choices.find((ch) => ch.id === subDraftId)?.label ?? "")
                : "";
            const statusClass = subAns
              ? subAns.correct
                ? " is-correct"
                : " is-wrong"
              : " is-pending";
            const statusText = subAns
              ? subAns.correct
                ? "✓ 正解"
                : "× 不正解"
              : subDraftLabel
                ? `選択済(${subDraftLabel})`
                : "未選択";
            return `<button type="button" role="tab" class="b-subq-tab${idx === currentQuestionIndex ? " active" : ""}${statusClass}" data-b-subq="${idx}" aria-selected="${idx === currentQuestionIndex}"><span>設問 ${subq.position}</span><span class="b-subq-status">${esc(statusText)}</span></button>`;
          })
          .join("")}</div>
        <span class="b-subq-progress small muted">${allAnswered ? `全${c.questions.length}問中 ${answeredCount}問解答済` : `全${c.questions.length}問中 ${selectedCount}問選択済`}</span>
      </div>`
    : "";

  const pauseIcon = `<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><rect x="3.5" y="2.5" width="3.2" height="11" rx="0.8"/><rect x="9.3" y="2.5" width="3.2" height="11" rx="0.8"/></svg>`;
  const playIcon = `<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M4.2 2.8a.7.7 0 0 1 1.06-.6l8.1 5.2a.7.7 0 0 1 0 1.2l-8.1 5.2A.7.7 0 0 1 4.2 13.2V2.8z"/></svg>`;
  const limitSec = c.estimated_minutes * 60;
  const timerHtml = ex.show_timer
    ? `<div class="b-timer-widget">
        <span class="b-timer-text${elapsedSeconds > limitSec ? " over-time" : ""}" data-b-timer-text>${formatElapsed(elapsedSeconds)} / 目安 ${formatElapsed(limitSec)}</span>
        ${!locked ? `<button type="button" class="secondary b-icon-btn" data-b-toggle-timer aria-label="${timerPaused ? "タイマーを再開" : "タイマーを一時停止"}" title="${timerPaused ? "タイマーを再開" : "タイマーを一時停止"}">${timerPaused ? playIcon : pauseIcon}</button>` : ""}
      </div>`
    : "";

  const isLastCase = currentIndex === ex.items.length - 1;

  ctx.render(`
    <div class="b-workspace${wideCaseMode ? " wide-case" : ""}" data-mobile-tab="${mobileTab}">
      <div class="b-topbar card">
        <div class="b-topbar-left">
          <button type="button" class="secondary b-tiny-btn" data-b-back-setup>${ex.persisted ? "中断" : "← 出題条件"}</button>
          <span class="b-progress-badge">ケース ${currentIndex + 1} / ${ex.items.length}</span>
          <span class="b-case-source">${esc(c.source || c.title)}</span>
        </div>
        <div class="b-topbar-right">
          ${timerHtml}
        </div>
      </div>

      <div class="b-mobile-tabs" role="tablist">
        <button type="button" role="tab" class="b-mobile-tab${mobileTab === "case" ? " active" : ""}" data-b-mobile-tab="case" aria-selected="${mobileTab === "case"}">問題文・資料</button>
        <button type="button" role="tab" class="b-mobile-tab${mobileTab === "question" ? " active" : ""}" data-b-mobile-tab="question" aria-selected="${mobileTab === "question"}">設問・解答${answer ? "（解答済）" : ""}</button>
      </div>

      <div class="b-split-panes">
        <article class="card b-pane b-pane-left" aria-label="ケース本文と資料">
          <div class="b-jump-bar" role="navigation" aria-label="表へジャンプ">
            <div class="b-jump-links">
              ${jumpChips}
            </div>
            <div class="b-pane-tools">
              <button type="button" class="${wideCaseMode ? "" : "secondary "}b-tiny-btn b-wide-toggle" data-b-toggle-wide aria-pressed="${wideCaseMode}">${wideCaseMode ? "回答欄を表示" : "問題文を広く表示"}</button>
              <button type="button" class="underline-toggle b-marker-toggle" data-b-marker-toggle aria-pressed="${markerEnabled}" title="問題文や表のテキストを選んでマーカーを引く">✎</button>
              <button type="button" class="secondary b-tiny-btn b-clear-marks-btn" data-b-clear-marks hidden>消去</button>
              ${whiteboardToggle}
            </div>
          </div>
          <div class="b-scenario-body${markerEnabled ? " marker-mode" : ""}" id="b-scenario-body">
            ${scenarioBodyContent}
          </div>
        </article>

        <section class="card b-pane b-pane-right" aria-label="設問と解答">
          <div class="b-mobile-ref-trigger">
            <button type="button" class="secondary b-tiny-btn" data-b-open-ref-modal>📄 問題文・表を別枠で確認</button>
          </div>
          ${questionTabsHtml}
          <div class="b-prompt-box">
            <h2 class="b-prompt-heading">${c.questions.length > 1 ? `設問 ${q.position} ／ 全${c.questions.length}問` : "設問"}</h2>
            <p class="b-prompt-text">${formatRichText(q.prompt)}</p>
          </div>
          ${candidatesHtml}
          <div class="b-choices-section">
            <div class="b-choices-head">
              <h3>解答群</h3>
              ${
                !locked
                  ? `<span class="small muted">${isMultiQuestion ? `全${c.questions.length}問の回答を選んでから「全${c.questions.length}問の回答を確定する」を押してください` : "行を選んで「回答を確定する」を押してください"}</span>`
                  : ""
              }
            </div>
            ${choicesHtml}
          </div>

          <div class="b-submit-bar">
            ${
              isMultiQuestion
                ? !allAnswered
                  ? `${nextUnselectedIndex >= 0 ? `<button type="button" class="secondary" data-b-next-subq="${nextUnselectedIndex}">次の未選択設問へ（設問 ${c.questions[nextUnselectedIndex]!.position}）→</button>` : ""}
                     <button type="button" data-b-confirm-answer ${allDraftReady ? "" : "disabled"}>全${c.questions.length}問の回答を確定する${allDraftReady ? "" : `（残り${c.questions.length - selectedCount}問）`}</button>
                     ${!isRevealed ? '<button type="button" class="secondary" data-b-reveal>先に正答・解説を見る</button>' : ""}`
                  : `<button type="button" data-b-next-case>${isLastCase ? "演習を終了する" : "次のケースへ進む →"}</button>`
                : !locked
                  ? `<button type="button" data-b-confirm-answer ${selectedId == null ? "disabled" : ""}>回答を確定する${selectedId != null ? `（${esc(q.choices.find((ch) => ch.id === selectedId)?.label ?? "")}）` : ""}</button>
                     ${!isRevealed ? '<button type="button" class="secondary" data-b-reveal>先に正答・解説を見る</button>' : ""}`
                  : `<button type="button" data-b-next-case>${isLastCase ? "演習を終了する" : "次のケースへ進む →"}</button>`
            }
          </div>

          ${renderExplanationSection(c, q, item)}
        </section>
      </div>

      <dialog id="b-ref-dialog" class="b-dialog b-ref-dialog" aria-labelledby="b-ref-dialog-title">
        <div class="question-edit-heading">
          <h2 id="b-ref-dialog-title">資料参照：${esc(c.title)}</h2>
          <button type="button" class="secondary" data-b-close-ref-modal>閉じる</button>
        </div>
        <div class="b-ref-dialog-body">${scenarioHtml}</div>
      </dialog>
    </div>
  `);

  bindExerciseEvents(item, q, ctx);
  startTimer(item);

  if (scrollMode !== "reset") {
    const leftPane = document.querySelector<HTMLElement>(".b-pane-left");
    const rightPane = document.querySelector<HTMLElement>(".b-pane-right");
    if (leftPane) {
      leftPane.style.scrollBehavior = "auto";
      leftPane.scrollTop = prevLeftScroll;
      leftPane.style.scrollBehavior = "";
    }
    if (rightPane) {
      rightPane.style.scrollBehavior = "auto";
      rightPane.scrollTop = scrollMode === "preserve-all" ? prevRightScroll : 0;
      rightPane.style.scrollBehavior = "";
    }
    if (scrollMode === "preserve-all") {
      window.scrollTo({ top: prevWindowScrollY, behavior: "instant" });
    }
  }
}

function scrollAndFlashBlock(blockId: string): void {
  const isMobile = window.matchMedia("(max-width: 1023px)").matches;
  if (isMobile) {
    const dialog = document.querySelector<HTMLDialogElement>("#b-ref-dialog");
    if (dialog) {
      if (!dialog.open) dialog.showModal();
      const target = dialog.querySelector<HTMLElement>(
        `[data-b-block="${CSS.escape(blockId)}"]`,
      );
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "start" });
        target.classList.remove("b-flash");
        void target.offsetWidth;
        target.classList.add("b-flash");
      }
      return;
    }
  }
  const leftPane = document.querySelector<HTMLElement>(".b-pane-left");
  const target = leftPane?.querySelector<HTMLElement>(
    `[data-b-block="${CSS.escape(blockId)}"]`,
  );
  if (!target) return;
  target.scrollIntoView({ behavior: "smooth", block: "start" });
  target.classList.remove("b-flash");
  void target.offsetWidth;
  target.classList.add("b-flash");
}

function bindMarkerTool(item: BExerciseItem): void {
  const body = document.querySelector<HTMLElement>("#b-scenario-body");
  const toggleBtn = document.querySelector<HTMLButtonElement>(
    "[data-b-marker-toggle]",
  );
  const clearBtn = document.querySelector<HTMLButtonElement>(
    "[data-b-clear-marks]",
  );
  if (!body || !toggleBtn || !clearBtn) return;

  const updateClearVisibility = () => {
    const hasMarks = body.querySelectorAll("mark.b-highlight").length > 0;
    clearBtn.hidden = !hasMarks;
    if (hasMarks) {
      markedScenarioHtmlMap.set(item, body.innerHTML);
    } else {
      markedScenarioHtmlMap.delete(item);
    }
  };

  // 復元されたマーカーに合わせて消去ボタン表示を同期
  clearBtn.hidden = body.querySelectorAll("mark.b-highlight").length === 0;

  toggleBtn.onclick = () => {
    markerEnabled = !markerEnabled;
    toggleBtn.setAttribute("aria-pressed", String(markerEnabled));
    body.classList.toggle("marker-mode", markerEnabled);
    window.getSelection()?.removeAllRanges();
  };

  clearBtn.onclick = () => {
    body.querySelectorAll("mark.b-highlight").forEach((mark) => {
      const parent = mark.parentNode;
      if (!parent) return;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
      parent.normalize();
    });
    updateClearVisibility();
  };

  body.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    if (target?.matches("mark.b-highlight") && !window.getSelection()?.toString()) {
      const parent = target.parentNode;
      if (!parent) return;
      while (target.firstChild) parent.insertBefore(target.firstChild, target);
      parent.removeChild(target);
      parent.normalize();
      updateClearVisibility();
    }
  });

  body.addEventListener("pointerup", () => {
    if (!markerEnabled) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    if (!body.contains(range.commonAncestorContainer)) return;
    if (!sel.toString().trim()) return;
    try {
      const mark = document.createElement("mark");
      mark.className = "b-highlight";
      mark.title = "クリックでマーカーを消す";
      range.surroundContents(mark);
      sel.removeAllRanges();
      updateClearVisibility();
    } catch {
      // 複数要素をまたぐ選択時は安全にスキップ
      sel.removeAllRanges();
    }
  });
}

function bindExerciseEvents(
  item: BExerciseItem,
  q: BQuestion,
  ctx: KamokuBContext,
): void {
  const workspace = document.querySelector<HTMLElement>(".b-workspace");
  if (workspace) bindWhiteboard(workspace);
  bindMarkerTool(item);

  document.querySelector("[data-b-back-setup]")?.addEventListener("click", () => {
    stopTimer();
    const wasPersisted = Boolean(currentExercise?.persisted);
    const hasUnanswered = Boolean(
      currentExercise?.items.some((it) =>
        it.case_data.questions.some((sq) => !it.answers[sq.id]),
      ),
    );
    const saveElapsed = currentExercise?.show_timer ? elapsedSeconds : 0;
    const itemIdToSave = item.id;
    currentExercise = null;
    wideCaseMode = false;
    void (async () => {
      if (wasPersisted && hasUnanswered) {
        try {
          await ctx.request("b_suspend_exercise", {
            p_item_id: itemIdToSave,
            p_elapsed_seconds: saveElapsed,
          });
          noticeText = "中断して保存しました。出題条件画面から再開できます。";
        } catch {
          // 保存失敗時はそのまま戻る
        }
      }
      await loadBCatalog(ctx);
      renderSetupView(ctx);
    })();
  });

  document
    .querySelector<HTMLButtonElement>("[data-b-toggle-wide]")
    ?.addEventListener("click", (e) => {
      wideCaseMode = !wideCaseMode;
      workspace?.classList.toggle("wide-case", wideCaseMode);
      const btn = e.currentTarget as HTMLButtonElement;
      btn.textContent = wideCaseMode ? "回答欄を表示" : "問題文を広く表示";
      btn.classList.toggle("secondary", !wideCaseMode);
      btn.setAttribute("aria-pressed", String(wideCaseMode));
    });

  document
    .querySelector("[data-b-toggle-timer]")
    ?.addEventListener("click", (e) => {
      timerPaused = !timerPaused;
      if (timerPaused) timerEverPaused = true;
      const btn = e.currentTarget as HTMLButtonElement;
      const pauseSvg = `<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><rect x="3.5" y="2.5" width="3.2" height="11" rx="0.8"/><rect x="9.3" y="2.5" width="3.2" height="11" rx="0.8"/></svg>`;
      const playSvg = `<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M4.2 2.8a.7.7 0 0 1 1.06-.6l8.1 5.2a.7.7 0 0 1 0 1.2l-8.1 5.2A.7.7 0 0 1 4.2 13.2V2.8z"/></svg>`;
      btn.innerHTML = timerPaused ? playSvg : pauseSvg;
      const label = timerPaused ? "タイマーを再開" : "タイマーを一時停止";
      btn.setAttribute("aria-label", label);
      btn.title = label;
    });

  document.querySelectorAll<HTMLButtonElement>("[data-b-jump]").forEach((btn) => {
    btn.onclick = () => scrollAndFlashBlock(btn.dataset.bJump!);
  });

  document
    .querySelectorAll<HTMLButtonElement>("[data-b-jump-ref]")
    .forEach((btn) => {
      btn.onclick = () => scrollAndFlashBlock(btn.dataset.bJumpRef!);
    });

  document
    .querySelectorAll<HTMLButtonElement>("[data-b-mobile-tab]")
    .forEach((btn) => {
      btn.onclick = () => {
        mobileTab = btn.dataset.bMobileTab === "question" ? "question" : "case";
        renderExerciseView(ctx);
      };
    });

  const refDialog = document.querySelector<HTMLDialogElement>("#b-ref-dialog");
  document
    .querySelector("[data-b-open-ref-modal]")
    ?.addEventListener("click", () => refDialog?.showModal());
  document
    .querySelector("[data-b-close-ref-modal]")
    ?.addEventListener("click", () => refDialog?.close());

  const stateKey = qStateKey(item, q);

  document.querySelectorAll<HTMLButtonElement>("[data-b-subq]").forEach((btn) => {
    btn.onclick = () => {
      currentQuestionIndex = Number(btn.dataset.bSubq);
      renderExerciseView(ctx, "preserve-left");
    };
  });

  document
    .querySelector<HTMLButtonElement>("[data-b-next-subq]")
    ?.addEventListener("click", (e) => {
      const nextIdx = Number(
        (e.currentTarget as HTMLButtonElement).dataset.bNextSubq,
      );
      currentQuestionIndex = nextIdx;
      renderExerciseView(ctx, "preserve-left");
      if (window.matchMedia("(max-width: 640px)").matches) {
        document
          .querySelector<HTMLElement>(".b-prompt-box")
          ?.scrollIntoView({ behavior: "auto", block: "start" });
      }
    });

  // 候補文（一）〜（六）の除外トグル
  document
    .querySelectorAll<HTMLButtonElement>("[data-b-elim-cand]")
    .forEach((btn) => {
      btn.onclick = () => {
        const key = btn.dataset.bElimCand!;
        const set = eliminatedCandidatesMap.get(stateKey) ?? new Set<string>();
        if (set.has(key)) set.delete(key);
        else set.add(key);
        eliminatedCandidatesMap.set(stateKey, set);
        renderExerciseView(ctx, "preserve-all");
      };
    });

  // 空欄絞り込みメモ
  document
    .querySelectorAll<HTMLSelectElement>("[data-b-slot-select]")
    .forEach((sel) => {
      sel.onchange = () => {
        const colIdx = Number(sel.dataset.bSlotSelect);
        const filters = { ...(slotFiltersMap.get(stateKey) ?? {}) };
        if (sel.value) filters[colIdx] = sel.value;
        else delete filters[colIdx];
        slotFiltersMap.set(stateKey, filters);
        renderExerciseView(ctx, "preserve-all");
      };
    });

  document
    .querySelector("[data-b-reset-filter]")
    ?.addEventListener("click", () => {
      slotFiltersMap.set(stateKey, {});
      renderExerciseView(ctx, "preserve-all");
    });

  // マトリックス行・単一選択肢の選択
  const locked = Boolean(item.answers[q.id]);
  if (!locked) {
    document
      .querySelectorAll<HTMLButtonElement>("[data-b-pick]")
      .forEach((btn) => {
        btn.onclick = () => {
          draftChoicesMap.set(stateKey, Number(btn.dataset.bPick));
          renderExerciseView(ctx, "preserve-all");
        };
      });

    document
      .querySelectorAll<HTMLTableRowElement>("[data-b-choice-row]")
      .forEach((row) => {
        row.onclick = (e) => {
          const target = e.target as HTMLElement;
          if (target.closest("[data-b-elim-choice]") || target.closest("[data-b-pick]"))
            return;
          const id = Number(row.dataset.bChoiceRow);
          const elim = eliminatedChoicesMap.get(stateKey);
          if (elim?.has(id)) return;
          draftChoicesMap.set(stateKey, id);
          renderExerciseView(ctx, "preserve-all");
        };
      });

    document
      .querySelectorAll<HTMLButtonElement>("[data-b-elim-choice]")
      .forEach((btn) => {
        btn.onclick = (e) => {
          e.stopPropagation();
          const id = Number(btn.dataset.bElimChoice);
          const set = eliminatedChoicesMap.get(stateKey) ?? new Set<number>();
          if (set.has(id)) set.delete(id);
          else {
            set.add(id);
            if (draftChoicesMap.get(stateKey) === id) {
              draftChoicesMap.delete(stateKey);
            }
          }
          eliminatedChoicesMap.set(stateKey, set);
          renderExerciseView(ctx, "preserve-all");
        };
      });
  }

  // 回答確定（複数設問ケースは全設問を一括確定）
  document
    .querySelector("[data-b-confirm-answer]")
    ?.addEventListener("click", () => {
      if (revealing) return;
      const targetQuestions =
        item.case_data.questions.length > 1
          ? item.case_data.questions.filter((sq) => !item.answers[sq.id])
          : item.answers[q.id]
            ? []
            : [q];
      if (!targetQuestions.length) return;
      const picks = targetQuestions.map((sq) => ({
        sq,
        key: qStateKey(item, sq),
        picked: draftChoicesMap.get(qStateKey(item, sq)),
      }));
      if (picks.some((p) => p.picked == null)) return;

      const recordedElapsed =
        currentExercise?.show_timer && !timerEverPaused ? elapsedSeconds : null;
      revealing = true;
      void (async () => {
        try {
          stopTimer();
          if (currentExercise?.persisted) {
            for (const { sq, key, picked } of picks) {
              const usedReveal = Boolean(
                item.revealedQuestions[sq.id] || item.revealed,
              );
              const saved = await ctx.request<BSubmitAnswerResponse>(
                "b_submit_answer",
                {
                  p_item_id: item.id,
                  p_question_id: sq.id,
                  p_selected_choice_id: picked!,
                  p_elapsed_seconds: recordedElapsed,
                  p_used_reveal: usedReveal,
                },
              );
              sq.correct_choice_id = saved.correct_choice_id;
              sq.explanation = saved.explanation;
              item.answers[sq.id] = {
                question_id: saved.question_id,
                selected_choice_id: saved.selected_choice_id,
                correct: saved.correct,
                elapsed_seconds: saved.elapsed_seconds,
                used_reveal_before_answer: saved.used_reveal_before_answer,
              };
              draftChoicesMap.delete(key);
            }
          } else {
            await ensureCaseRevealed(item.case_data, ctx);
            for (const { sq, key, picked } of picks) {
              const usedReveal = Boolean(
                item.revealedQuestions[sq.id] || item.revealed,
              );
              item.answers[sq.id] = {
                question_id: sq.id,
                selected_choice_id: picked!,
                correct: picked === sq.correct_choice_id,
                elapsed_seconds: recordedElapsed,
                used_reveal_before_answer: usedReveal,
              };
              draftChoicesMap.delete(key);
            }
          }
          renderExerciseView(ctx, "preserve-all");
          document
            .querySelector(".b-explanation")
            ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        } catch (err) {
          noticeText =
            err instanceof Error
              ? err.message
              : "回答の保存に失敗しました。もう一度お試しください。";
          renderExerciseView(ctx, "preserve-all");
        } finally {
          revealing = false;
        }
      })();
    });

  // 先に正答・解説を見る
  document.querySelector("[data-b-reveal]")?.addEventListener("click", () => {
    if (revealing) return;
    revealing = true;
    void (async () => {
      try {
        await ensureCaseRevealed(item.case_data, ctx);
        item.revealedQuestions[q.id] = true;
        renderExerciseView(ctx, "preserve-all");
        document
          .querySelector(".b-explanation")
          ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      } catch (err) {
        noticeText =
          err instanceof Error
            ? err.message
            : "解説の取得に失敗しました。もう一度お試しください。";
        renderExerciseView(ctx, "preserve-all");
      } finally {
        revealing = false;
      }
    })();
  });

  // 次のケースへ
  document
    .querySelector("[data-b-next-case]")
    ?.addEventListener("click", () => {
      stopTimer();
      if (currentExercise?.show_timer) {
        item.elapsed_seconds = elapsedSeconds;
      }
      currentIndex += 1;
      currentQuestionIndex = 0;
      draftChoicesMap.clear();
      mobileTab = "case";
      markerEnabled = false;
      timerPaused = false;
      timerEverPaused = false;
      elapsedSeconds = 0;
      renderExerciseView(ctx);
      if (window.matchMedia("(max-width: 640px)").matches) {
        document
          .querySelector<HTMLElement>(".b-workspace")
          ?.scrollIntoView({ behavior: "auto", block: "start" });
      }
    });
}

export async function renderKamokuB(ctx: KamokuBContext): Promise<void> {
  if (currentExercise) {
    renderExerciseView(ctx);
    return;
  }
  await loadBCatalog(ctx);
  renderSetupView(ctx);
}

export async function startKamokuBSingleCase(
  caseId: string,
  ctx: KamokuBContext,
): Promise<void> {
  await loadBCatalog(ctx);
  const target = loadedCases.find((c) => c.id === caseId);
  if (!target) {
    noticeText = "指定された問題が見つかりません。";
    renderSetupView(ctx);
    return;
  }
  await startExerciseWithCases([target], ctx);
}

const bHistoryDateFmt = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export async function buildKamokuBHistoryMarkup(
  ctx: KamokuBContext,
): Promise<string> {
  if (!ctx.isConfigured() || !ctx.isLoggedIn()) {
    return `<section class="card"><p class="muted">科目Bの学習履歴（有料問題のみ）はログイン時に保存・確認できます。</p></section>`;
  }
  let data: BHistoryResponse;
  try {
    data = await ctx.request<BHistoryResponse>("b_history", { page_number: 0 });
  } catch {
    return `<section class="card"><p class="muted">科目Bの学習履歴はまだ利用できません（データベース設定を確認してください）。</p></section>`;
  }

  const summaryHtml = data.summary.length
    ? `<section class="card">
        <h2>分野別の達成状況（有料問題）</h2>
        <div class="b-history-summary-grid">
          ${data.summary
            .map((s) => {
              const rate = s.answered
                ? Math.round((s.correct / s.answered) * 100)
                : 0;
              return `<div class="b-history-summary-card">
                <div class="b-history-summary-title">${esc(s.code)}. ${esc(s.name)}</div>
                <div class="b-history-summary-stats">
                  <strong>${rate}%</strong>
                  <span class="small muted">${s.correct} / ${s.answered}問正解${s.avg_elapsed_seconds != null ? ` ／ 平均 ${formatElapsed(s.avg_elapsed_seconds)}` : ""}</span>
                </div>
              </div>`;
            })
            .join("")}
        </div>
      </section>`
    : "";

  const rowsHtml = data.answers.length
    ? `<ul class="b-history-list">
        ${data.answers
          .map(
            (a) => `<li class="b-history-row">
              <div class="b-history-row-main">
                <span class="b-row-badge ${a.correct ? "correct" : "incorrect"}">${a.correct ? "正解" : "不正解"}</span>
                <strong>${esc(a.case_title)}${a.total_questions > 1 ? `（設問${a.question_position}）` : ""}</strong>
                ${a.used_reveal_before_answer ? '<span class="b-reveal-badge">解説先見</span>' : ""}
              </div>
              <div class="b-history-row-meta small muted">
                <span>${a.elapsed_seconds != null ? `所要 ${formatElapsed(a.elapsed_seconds)}` : "時間記録なし"}</span>
                <time datetime="${esc(a.answered_at)}">${esc(bHistoryDateFmt.format(new Date(a.answered_at)))}</time>
                <button type="button" class="secondary b-tiny-btn" data-b-history-retry="${esc(a.case_id)}">もう一度解く</button>
              </div>
            </li>`,
          )
          .join("")}
      </ul>`
    : `<p class="muted">科目B（有料問題）の回答履歴はまだありません。</p>`;

  return `${summaryHtml}
    <section class="card">
      <h2>科目Bの回答履歴（有料問題のみ）</h2>
      ${rowsHtml}
    </section>`;
}
