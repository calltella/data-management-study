import type {
  GlossaryCategory,
  GlossaryResponse,
  GlossaryTerm,
} from "../model.ts";
import { imageFrameHtml, renderExplanationMarkdown } from "./markdown.ts";
import { bindExplanationImageZoom } from "./image-zoom.ts";

export interface GlossaryContext {
  render: (content: string) => void;
  isLoggedIn: () => boolean;
  isConfigured: () => boolean;
  request: <T>(name: string, args?: Record<string, unknown>) => Promise<T>;
  getAccessToken: () => Promise<string | null>;
}

const esc = (v: unknown) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );

let cachedData: GlossaryResponse | null = null;
let selectedCategory: string | null = null;
let searchQuery = "";
let withDiagramOnly = false;
let pdfDownloading = false;

export function resetGlossaryState(): void {
  cachedData = null;
  selectedCategory = null;
  searchQuery = "";
  withDiagramOnly = false;
  pdfDownloading = false;
}

export async function downloadGlossaryPdf(
  getAccessToken: () => Promise<string | null>,
): Promise<void> {
  if (pdfDownloading) return;
  pdfDownloading = true;
  try {
    const token = await getAccessToken();
    if (!token) {
      throw new Error("ログインし直してから再度ダウンロードしてください。");
    }
    const res = await fetch("/api/glossary/pdf", {
      method: "GET",
      cache: "no-store",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      let errMsg = "PDFのダウンロードに失敗しました。";
      try {
        const payload = (await res.json()) as { error?: string };
        if (payload.error) errMsg = payload.error;
      } catch {
        // JSON以外は既定メッセージを使用
      }
      throw new Error(errMsg);
    }
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = "detamane-glossary.pdf";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  } finally {
    pdfDownloading = false;
  }
}

function hasActiveCriteria(): boolean {
  return (
    selectedCategory !== null ||
    normalizeText(searchQuery).length > 0 ||
    withDiagramOnly
  );
}

function bindLocalImageFrames(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>(".image-frame").forEach((frame) => {
    const img = frame.querySelector("img");
    if (!img) {
      frame.classList.remove("is-loading");
      return;
    }
    const done = () => {
      frame.classList.remove("is-loading");
      if (img.naturalWidth > 0) {
        frame.classList.add("is-loaded");
      }
    };
    if (img.complete) {
      done();
    } else {
      img.addEventListener("load", done, { once: true });
      img.addEventListener("error", () => frame.classList.remove("is-loading"), { once: true });
    }
  });
  bindExplanationImageZoom(root);
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

function filterTerms(terms: readonly GlossaryTerm[]): GlossaryTerm[] {
  if (!hasActiveCriteria()) return [];
  const q = normalizeText(searchQuery);
  return terms.filter((t) => {
    if (
      selectedCategory !== null &&
      selectedCategory !== "all" &&
      t.category_id !== selectedCategory
    ) {
      return false;
    }
    if (withDiagramOnly && !t.diagram_key) {
      return false;
    }
    if (!q) return true;
    const haystack = normalizeText(
      [t.term, t.reading, t.english, t.short_definition, t.detail_markdown].join(
        " ",
      ),
    );
    return haystack.includes(q);
  });
}

function renderTermCard(
  term: GlossaryTerm,
  termMap: ReadonlyMap<string, GlossaryTerm>,
): string {
  const related = term.related_term_ids
    .map((id) => termMap.get(id))
    .filter((item): item is GlossaryTerm => Boolean(item));
  const metaParts: string[] = [];
  if (term.reading) metaParts.push(esc(term.reading));
  if (term.english) metaParts.push(esc(term.english));

  return `<details class="glossary-card" id="glossary-term-${esc(term.id)}" data-term-id="${esc(term.id)}">
    <summary class="glossary-card-summary">
      <span class="glossary-term-title">${esc(term.term)}</span>
      <span class="glossary-summary-indicator" aria-hidden="true"></span>
    </summary>
    <div class="glossary-card-body">
      <div class="glossary-card-head">
        ${metaParts.length ? `<p class="glossary-term-meta">${metaParts.join(" ／ ")}</p>` : ""}
        <div class="glossary-badges">
          <span class="glossary-badge is-core">${term.importance === "core" ? "必出" : "関連"}</span>
          ${term.diagram_key ? '<span class="glossary-badge is-diagram">図解あり</span>' : ""}
        </div>
      </div>
      <p class="glossary-short-def">${esc(term.short_definition)}</p>
      ${term.detail_markdown ? `<div class="glossary-detail">${renderExplanationMarkdown(term.detail_markdown)}</div>` : ""}
      ${
        term.diagram_key
          ? `<figure class="glossary-diagram">${imageFrameHtml(
              `<img class="explanation-diagram-image" src="/api/images/${esc(term.diagram_key)}" alt="${esc(term.term)}の図解" loading="lazy" decoding="async">`,
            )}</figure>`
          : ""
      }
      ${
        related.length
          ? `<div class="glossary-related">
              <span class="glossary-related-label">関連用語：</span>
              <div class="glossary-related-list">
                ${related
                  .map(
                    (r) =>
                      `<button type="button" class="glossary-related-chip" data-glossary-jump="${esc(r.id)}">${esc(r.term)}</button>`,
                  )
                  .join("")}
              </div>
            </div>`
          : ""
      }
    </div>
  </details>`;
}

function renderResultsHtml(
  categories: readonly GlossaryCategory[],
  allTerms: readonly GlossaryTerm[],
): { html: string; filteredCount: number } {
  if (!hasActiveCriteria()) {
    return { filteredCount: 0, html: "" };
  }
  const filtered = filterTerms(allTerms);
  if (!filtered.length) {
    return {
      filteredCount: 0,
      html: `<section class="card glossary-empty">
        <p>条件に一致する用語は見つかりませんでした。</p>
        <button type="button" class="secondary" data-glossary-reset>条件をリセット</button>
      </section>`,
    };
  }
  const termMap = new Map(allTerms.map((t) => [t.id, t]));
  const sections = categories
    .map((cat) => {
      const items = filtered.filter((t) => t.category_id === cat.id);
      if (!items.length) return "";
      return `<section class="glossary-category-section" aria-labelledby="glossary-cat-${esc(cat.id)}">
        <div class="glossary-category-heading">
          <h2 id="glossary-cat-${esc(cat.id)}">${esc(cat.id)}　${esc(cat.name)}</h2>
          <span class="glossary-category-count">${items.length}語</span>
        </div>
        <div class="glossary-grid">
          ${items.map((item) => renderTermCard(item, termMap)).join("")}
        </div>
      </section>`;
    })
    .filter(Boolean)
    .join("");
  return { filteredCount: filtered.length, html: sections };
}

function renderGuestGate(ctx: GlossaryContext): void {
  ctx.render(`<section class="card glossary-gate">
    <span class="glossary-badge is-member">無料会員限定</span>
    <h1>データマネジメント 用語集</h1>
    <p class="glossary-gate-lead">科目Aの全8分野で押さえておきたい必出用語を、図解付きで整理した用語集です。ログイン会員の方はWeb閲覧もPDFダウンロードも無料でご利用いただけます。</p>
    <ul class="glossary-gate-features">
      <li><strong>全8分野を体系的に整理</strong>：ひとこと定義・実務ポイント・関連用語リンクですばやく確認できます。</li>
      <li><strong>豊富な図解を収録</strong>：正規分布・A/Bテスト・ETL/ELT・E-R図など、つまずきやすい概念を視覚的に理解できます。</li>
      <li><strong>図解付きPDFを無料ダウンロード</strong>：スマホやPCへの保存、印刷しての復習に使える会員限定PDFを配布しています。</li>
    </ul>
    <div class="actions glossary-gate-actions">
      <a class="button" href="#login">ログイン／無料会員登録</a>
      <a class="button secondary" href="#practice">科目Aの演習を試す</a>
    </div>
  </section>`);
}

function bindGlossaryInteractive(
  ctx: GlossaryContext,
  data: GlossaryResponse,
): void {
  const resultsEl = document.getElementById("glossary-results");
  const countEl = document.getElementById("glossary-count");
  const searchEl = document.getElementById(
    "glossary-search",
  ) as HTMLInputElement | null;
  const diagramEl = document.getElementById(
    "glossary-diagram-only",
  ) as HTMLInputElement | null;

  const updateCategoryChips = () => {
    document
      .querySelectorAll<HTMLButtonElement>("[data-glossary-category]")
      .forEach((btn) => {
        const active = btn.dataset.glossaryCategory === selectedCategory;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      });
  };

  const refreshResults = () => {
    if (!resultsEl) return;
    const { html, filteredCount } = renderResultsHtml(
      data.categories,
      data.terms,
    );
    resultsEl.innerHTML = html;
    if (countEl) {
      countEl.textContent = hasActiveCriteria()
        ? `${filteredCount} / ${data.terms.length}語を表示`
        : `検索または分野を選択して表示（全${data.terms.length}語）`;
    }
    bindLocalImageFrames(resultsEl);
    bindJumpAndReset(resultsEl);
  };

  const resetFilters = () => {
    selectedCategory = null;
    searchQuery = "";
    withDiagramOnly = false;
    if (searchEl) searchEl.value = "";
    if (diagramEl) diagramEl.checked = false;
    updateCategoryChips();
    refreshResults();
  };

  const bindJumpAndReset = (scope: ParentNode) => {
    scope
      .querySelectorAll<HTMLDetailsElement>("details.glossary-card")
      .forEach((details) => {
        details.addEventListener("toggle", () => {
          if (details.open) bindLocalImageFrames(details);
        });
      });
    scope
      .querySelectorAll<HTMLButtonElement>("[data-glossary-reset]")
      .forEach((btn) => {
        btn.onclick = () => resetFilters();
      });
    scope
      .querySelectorAll<HTMLButtonElement>("[data-glossary-jump]")
      .forEach((btn) => {
        btn.onclick = () => {
          const targetId = btn.dataset.glossaryJump;
          if (!targetId) return;
          selectedCategory = "all";
          searchQuery = "";
          withDiagramOnly = false;
          if (searchEl) searchEl.value = "";
          if (diagramEl) diagramEl.checked = false;
          updateCategoryChips();
          refreshResults();
          const target = document.getElementById(`glossary-term-${targetId}`);
          if (target) {
            if (target instanceof HTMLDetailsElement) {
              target.open = true;
              bindLocalImageFrames(target);
            }
            target.scrollIntoView({ behavior: "smooth", block: "center" });
            target.classList.remove("is-highlighted");
            void target.offsetWidth;
            target.classList.add("is-highlighted");
            window.setTimeout(() => {
              target.classList.remove("is-highlighted");
            }, 1800);
          }
        };
      });
  };

  if (searchEl) {
    searchEl.addEventListener("input", () => {
      searchQuery = searchEl.value;
      refreshResults();
    });
  }
  if (diagramEl) {
    diagramEl.addEventListener("change", () => {
      withDiagramOnly = diagramEl.checked;
      refreshResults();
    });
  }
  document
    .querySelectorAll<HTMLButtonElement>("[data-glossary-category]")
    .forEach((btn) => {
      btn.onclick = () => {
        selectedCategory = btn.dataset.glossaryCategory ?? "all";
        updateCategoryChips();
        refreshResults();
      };
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-glossary-clear-top]")
    .forEach((btn) => {
      btn.onclick = () => resetFilters();
    });

  if (resultsEl) {
    bindLocalImageFrames(resultsEl);
    bindJumpAndReset(resultsEl);
  }
}

export async function renderGlossary(ctx: GlossaryContext): Promise<void> {
  if (!ctx.isLoggedIn()) {
    resetGlossaryState();
    renderGuestGate(ctx);
    return;
  }
  if (!ctx.isConfigured()) {
    ctx.render(`<section class="card">
      <h1>データマネジメント 用語集</h1>
      <p>用語集はSupabase接続設定後にご利用いただけます。</p>
    </section>`);
    return;
  }
  selectedCategory = null;
  searchQuery = "";
  withDiagramOnly = false;
  if (!cachedData) {
    ctx.render(`<section class="card glossary-loading">
      <h1>データマネジメント 用語集</h1>
      <p class="muted">用語集を読み込んでいます…</p>
    </section>`);
    cachedData = await ctx.request<GlossaryResponse>("glossary");
  }
  const data = cachedData;
  const diagramCount = data.terms.filter((t) => Boolean(t.diagram_key)).length;
  const { html: resultsHtml, filteredCount } = renderResultsHtml(
    data.categories,
    data.terms,
  );
  const countText = hasActiveCriteria()
    ? `${filteredCount} / ${data.terms.length}語を表示`
    : `検索または分野を選択して表示（全${data.terms.length}語）`;

  const chipHtml = [
    `<button type="button" class="glossary-cat-chip${selectedCategory === "all" ? " is-active" : ""}" data-glossary-category="all" aria-pressed="${selectedCategory === "all"}">すべて（${data.terms.length}）</button>`,
    ...data.categories.map((cat) => {
      const cnt = data.terms.filter((t) => t.category_id === cat.id).length;
      const active = selectedCategory === cat.id;
      return `<button type="button" class="glossary-cat-chip${active ? " is-active" : ""}" data-glossary-category="${esc(cat.id)}" aria-pressed="${active}">${esc(cat.name)}（${cnt}）</button>`;
    }),
  ].join("");

  ctx.render(`<div class="section-heading glossary-header">
      <div>
        <h1>データマネジメント 用語集</h1>
        <p class="muted">科目Aの必出用語 ${data.terms.length}語（うち図解付き ${diagramCount}語）を収録。<a href="#glossary-download">PDFダウンロードページ</a>から図解付きPDFをダウンロードできます。</p>
      </div>
    </div>
    <section class="card glossary-controls" aria-label="用語の検索と絞り込み">
      <div class="glossary-search-row">
        <label class="glossary-search-label" for="glossary-search">キーワード検索</label>
        <input id="glossary-search" class="glossary-search-input" type="search" value="${esc(searchQuery)}" placeholder="用語名・読み・英語略称・解説から検索">
      </div>
      <div class="glossary-filter-chips" role="group" aria-label="大分類で絞り込み">${chipHtml}</div>
      <div class="glossary-filter-footer">
        <label class="check">
          <input id="glossary-diagram-only" type="checkbox"${withDiagramOnly ? " checked" : ""}>
          <span>図解ありの用語のみ表示</span>
        </label>
        <div class="glossary-filter-meta">
          <span id="glossary-count" class="small muted">${countText}</span>
          <button type="button" class="secondary glossary-reset-btn" data-glossary-clear-top>条件リセット</button>
        </div>
      </div>
    </section>
    <div id="glossary-results" class="glossary-results">${resultsHtml}</div>`);

  bindGlossaryInteractive(ctx, data);
}

export function renderGlossaryDownload(ctx: GlossaryContext): void {
  const loggedIn = ctx.isLoggedIn();
  const isConfigured = ctx.isConfigured();

  const mainBoxHtml = loggedIn
    ? `<section class="card glossary-dl-box is-member" aria-label="用語集PDFダウンロード">
        <span class="glossary-badge is-member">無料会員特典・ダウンロード可能</span>
        <h2>図解付き データマネジメント用語集 PDF</h2>
        <p class="glossary-dl-desc">全8分野・117語（図解33点付き）／A4縦・印刷対応。下のボタンからPDFファイル（detamane-glossary.pdf）をダウンロードできます。</p>
        ${
          !isConfigured
            ? '<p class="glossary-dl-status is-error small" role="status">PDFダウンロードはSupabase接続設定後にご利用いただけます。</p>'
            : ""
        }
        <div class="actions glossary-dl-actions">
          <button type="button" id="glossary-download-btn"${!isConfigured ? " disabled" : ""}>用語集PDFをダウンロード</button>
          <a class="button secondary" href="#glossary">Web用語集を開く</a>
        </div>
        <p id="glossary-download-status" class="glossary-dl-status small muted" role="status"></p>
      </section>`
    : `<section class="card glossary-dl-box is-guest" aria-label="無料会員登録のご案内">
        <span class="glossary-badge is-member">無料会員限定</span>
        <h2>無料会員登録で、図解付き用語集PDFを今すぐダウンロードできます</h2>
        <p class="glossary-dl-desc">メールアドレスだけの簡単登録（完全無料・クレジットカード不要）。登録後すぐに用語集PDFのダウンロードと、会員向けの学習機能がすべて利用できます。</p>
        <div class="actions glossary-dl-actions">
          <a class="button" href="#login?mode=register">無料会員登録する（無料）</a>
          <a class="button secondary" href="#login?mode=login">すでに会員の方はこちら（ログイン）</a>
        </div>
      </section>`;

  const bottomCtaHtml = !loggedIn
    ? `<section class="card glossary-dl-bottom-cta" aria-label="会員登録のお申し込み">
        <div class="actions">
          <a class="button" href="#login?mode=register">メールアドレスだけで無料会員登録する</a>
          <a class="button secondary" href="#kamoku-a">登録せずに科目Aを試す</a>
        </div>
      </section>`
    : "";

  ctx.render(`<div class="glossary-download-page">
    <div class="section-heading glossary-header">
      <div>
        <h1>データマネジメント 用語集（PDFダウンロード）</h1>
        <p class="muted">科目Aの全8分野・必出用語117語（うち図解付き33語）をA4縦の教材PDFにまとめました。印刷しての直前復習やオフライン確認にご活用いただけます。</p>
      </div>
    </div>
    ${mainBoxHtml}
    <section class="glossary-dl-section" aria-labelledby="glossary-benefits-heading">
      <h2 id="glossary-benefits-heading" class="section-title">無料会員登録するとできること</h2>
      <div class="glossary-benefits-grid">
        <article class="glossary-benefit-card">
          <h3>図解付き用語集PDFを無料ダウンロード</h3>
          <p>全8分野・117語（図解33点付き）をまとめたA4教材PDFを無料でダウンロード。印刷して書き込んだり、移動中にオフラインで見返したりできます。</p>
        </article>
        <article class="glossary-benefit-card">
          <h3>Web用語集で素早く検索・図解を拡大表示</h3>
          <p>用語名・読み・英語略称・解説からキーワード検索が可能。アコーディオン形式で必要な用語だけ開いて確認でき、図解はクリックで拡大表示できます。</p>
        </article>
        <article class="glossary-benefit-card">
          <h3>間違えた問題だけをまとめて復習</h3>
          <p>過去の演習で不正解だった問題を自動記録。苦手な問題だけに絞って解き直せるため、試験直前の弱点対策に役立ちます。</p>
        </article>
        <article class="glossary-benefit-card">
          <h3>学習履歴と分野別正答率を自動保存</h3>
          <p>科目A・科目Bの回答履歴や分野ごとの正答率を蓄積。自分の弱点分野を把握しながら効率よく学習を進められます。</p>
        </article>
      </div>
    </section>
    <section class="glossary-dl-section" aria-labelledby="glossary-spec-heading">
      <h2 id="glossary-spec-heading" class="section-title">PDFの収録内容</h2>
      <table class="glossary-spec-table">
        <tbody>
          <tr>
            <th scope="row">対象範囲</th>
            <td>IPAデータマネジメント試験 科目A 全8分野</td>
          </tr>
          <tr>
            <th scope="row">収録語数</th>
            <td>必出用語 117語（うち図解付き 33語）</td>
          </tr>
          <tr>
            <th scope="row">形式</th>
            <td>PDF（A4縦・印刷／スマホ閲覧対応）</td>
          </tr>
          <tr>
            <th scope="row">利用料金</th>
            <td>無料（無料会員登録で利用可能）</td>
          </tr>
        </tbody>
      </table>
    </section>
    ${bottomCtaHtml}
  </div>`);

  if (!loggedIn || !isConfigured) return;

  const btn = document.getElementById(
    "glossary-download-btn",
  ) as HTMLButtonElement | null;
  const statusEl = document.getElementById("glossary-download-status");
  if (!btn) return;

  btn.addEventListener("click", async () => {
    btn.disabled = true;
    btn.textContent = "準備中…";
    if (statusEl) {
      statusEl.classList.remove("is-error");
      statusEl.textContent = "PDFを準備しています…";
    }
    try {
      await downloadGlossaryPdf(ctx.getAccessToken);
      if (statusEl) {
        statusEl.classList.remove("is-error");
        statusEl.textContent = "ダウンロードを開始しました。";
      }
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : "PDFのダウンロードに失敗しました。";
      if (statusEl) {
        statusEl.classList.add("is-error");
        statusEl.textContent = msg;
      }
    } finally {
      if (btn.isConnected) {
        btn.disabled = false;
        btn.textContent = "用語集PDFをダウンロード";
      }
    }
  });
}
