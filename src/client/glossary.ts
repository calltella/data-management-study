import type {
  GlossaryCategory,
  GlossaryResponse,
  GlossaryTerm,
} from "../model.ts";
import { imageFrameHtml, renderExplanationMarkdown } from "./markdown.ts";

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
let selectedCategory = "all";
let searchQuery = "";
let withDiagramOnly = false;
let pdfDownloading = false;
let pdfMessage = "";
let pdfError = false;

export function resetGlossaryState(): void {
  cachedData = null;
  selectedCategory = "all";
  searchQuery = "";
  withDiagramOnly = false;
  pdfDownloading = false;
  pdfMessage = "";
  pdfError = false;
}

function bindLocalImageFrames(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>(".image-frame").forEach((frame) => {
    const img = frame.querySelector("img");
    if (!img) {
      frame.classList.remove("is-loading");
      return;
    }
    const done = () => frame.classList.remove("is-loading");
    if (img.complete) {
      done();
    } else {
      img.addEventListener("load", done, { once: true });
      img.addEventListener("error", done, { once: true });
    }
  });
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

function filterTerms(terms: readonly GlossaryTerm[]): GlossaryTerm[] {
  const q = normalizeText(searchQuery);
  return terms.filter((t) => {
    if (selectedCategory !== "all" && t.category_id !== selectedCategory) {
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

  return `<article class="card glossary-card" id="glossary-term-${esc(term.id)}" data-term-id="${esc(term.id)}">
    <div class="glossary-card-head">
      <div class="glossary-card-title-group">
        <h3 class="glossary-term-title">${esc(term.term)}</h3>
        ${metaParts.length ? `<p class="glossary-term-meta">${metaParts.join(" ／ ")}</p>` : ""}
      </div>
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
  </article>`;
}

function renderResultsHtml(
  categories: readonly GlossaryCategory[],
  allTerms: readonly GlossaryTerm[],
): { html: string; filteredCount: number } {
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
    <h1>デタマネ 用語集</h1>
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
  const pdfBtn = document.getElementById(
    "glossary-pdf-download",
  ) as HTMLButtonElement | null;
  const pdfStatusEl = document.getElementById("glossary-pdf-status");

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
      countEl.textContent = `${filteredCount} / ${data.terms.length}語を表示`;
    }
    bindLocalImageFrames(resultsEl);
    bindJumpAndReset(resultsEl);
  };

  const resetFilters = () => {
    selectedCategory = "all";
    searchQuery = "";
    withDiagramOnly = false;
    if (searchEl) searchEl.value = "";
    if (diagramEl) diagramEl.checked = false;
    updateCategoryChips();
    refreshResults();
  };

  const bindJumpAndReset = (scope: ParentNode) => {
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
          resetFilters();
          const target = document.getElementById(`glossary-term-${targetId}`);
          if (target) {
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

  if (pdfBtn) {
    pdfBtn.onclick = async () => {
      if (pdfDownloading) return;
      pdfDownloading = true;
      pdfMessage = "PDFを準備しています…";
      pdfError = false;
      pdfBtn.disabled = true;
      if (pdfStatusEl) {
        pdfStatusEl.textContent = pdfMessage;
        pdfStatusEl.classList.remove("is-error");
      }
      try {
        const token = await ctx.getAccessToken();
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
        pdfMessage = "PDFのダウンロードを開始しました。";
        pdfError = false;
      } catch (err) {
        pdfMessage =
          err instanceof Error
            ? err.message
            : "PDFのダウンロードに失敗しました。";
        pdfError = true;
      } finally {
        pdfDownloading = false;
        pdfBtn.disabled = false;
        if (pdfStatusEl) {
          pdfStatusEl.textContent = pdfMessage;
          pdfStatusEl.classList.toggle("is-error", pdfError);
        }
      }
    };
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
      <h1>デタマネ 用語集</h1>
      <p>用語集はSupabase接続設定後にご利用いただけます。</p>
    </section>`);
    return;
  }
  if (!cachedData) {
    ctx.render(`<section class="card glossary-loading">
      <h1>デタマネ 用語集</h1>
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
        <h1>デタマネ 用語集</h1>
        <p class="muted">科目Aの必出用語 ${data.terms.length}語（うち図解付き ${diagramCount}語）を収録。ログイン会員の方はWeb閲覧・PDFダウンロードともに無料で利用できます。</p>
      </div>
    </div>
    <section class="card glossary-pdf-banner" aria-labelledby="glossary-pdf-title">
      <div class="glossary-pdf-copy">
        <span class="glossary-badge is-member">会員限定・無料</span>
        <h2 id="glossary-pdf-title">図解付き用語集PDF</h2>
        <p class="muted small">全8分野の用語と図解をA4縦の教材PDFにまとめました。検索・印刷・オフライン復習にご活用ください。</p>
      </div>
      <div class="glossary-pdf-actions">
        <button type="button" id="glossary-pdf-download"${pdfDownloading ? " disabled" : ""}>用語集PDFをダウンロード</button>
        <p id="glossary-pdf-status" class="small${pdfError ? " is-error" : " muted"}" role="status" aria-live="polite">${esc(pdfMessage)}</p>
      </div>
    </section>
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
          <span id="glossary-count" class="small muted">${filteredCount} / ${data.terms.length}語を表示</span>
          <button type="button" class="secondary glossary-reset-btn" data-glossary-clear-top>条件リセット</button>
        </div>
      </div>
    </section>
    <div id="glossary-results" class="glossary-results">${resultsHtml}</div>`);

  bindGlossaryInteractive(ctx, data);
}
