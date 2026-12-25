import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import PDFDocument from "pdfkit";

// 引数解析
const args = process.argv.slice(2);
function getArg(flag, fallback) {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const TERMS_PATH = getArg("--terms", "/app/database/glossary-terms.json");
const OUT_PATH = getArg("--out", "/tmp/detamane-glossary.pdf");
const CACHE_DIR = getArg("--cache-dir", "/tmp/detamane-glossary-pdf-cache");
const BASE_IMAGE_URL = getArg(
  "--image-base",
  "https://data-management-study.yuichi-asa.workers.dev/api/images",
);

const CATEGORIES = [
  { id: "DM-A-08", name: "データマネジメント" },
  { id: "DM-A-09", name: "データ分析・データ利活用" },
  { id: "DM-A-10", name: "AI利活用" },
  { id: "DM-A-17", name: "データベース" },
  { id: "DM-A-24", name: "情報セキュリティマネジメント" },
  { id: "DM-A-27", name: "情報倫理・AI倫理" },
  { id: "DM-A-28", name: "ビジネス関連法規" },
  { id: "DM-A-29", name: "プライバシー関連法規" },
];

const FONT_DIR = path.join(CACHE_DIR, "fonts");
fs.mkdirSync(FONT_DIR, { recursive: true });
fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });

// WOFF1 -> SFNT(TTF) 展開
function woffToSfnt(buf) {
  if (buf.readUInt32BE(0) !== 0x774f4646) {
    throw new Error("Invalid WOFF1 signature");
  }
  const flavor = buf.readUInt32BE(4);
  const numTables = buf.readUInt16BE(12);
  const entries = [];
  for (let i = 0; i < numTables; i++) {
    const base = 44 + i * 20;
    entries.push({
      tag: buf.subarray(base, base + 4),
      offset: buf.readUInt32BE(base + 4),
      compLength: buf.readUInt32BE(base + 8),
      origLength: buf.readUInt32BE(base + 12),
      origChecksum: buf.readUInt32BE(base + 16),
    });
  }
  let maxPow2 = 1;
  let entrySelector = 0;
  while (maxPow2 * 2 <= numTables) {
    maxPow2 *= 2;
    entrySelector++;
  }
  const searchRange = maxPow2 * 16;
  const rangeShift = numTables * 16 - searchRange;
  const headerSize = 12 + numTables * 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt32BE(flavor, 0);
  header.writeUInt16BE(numTables, 4);
  header.writeUInt16BE(searchRange, 6);
  header.writeUInt16BE(entrySelector, 8);
  header.writeUInt16BE(rangeShift, 10);

  let curOffset = headerSize;
  const tableBuffers = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const raw = buf.subarray(e.offset, e.offset + e.compLength);
    const data = e.compLength < e.origLength ? zlib.inflateSync(raw) : Buffer.from(raw);
    const padLen = (4 - (data.length % 4)) % 4;
    const padded = padLen > 0 ? Buffer.concat([data, Buffer.alloc(padLen)]) : data;
    const dirOff = 12 + i * 16;
    e.tag.copy(header, dirOff);
    header.writeUInt32BE(e.origChecksum, dirOff + 4);
    header.writeUInt32BE(curOffset, dirOff + 8);
    header.writeUInt32BE(e.origLength, dirOff + 12);
    tableBuffers.push(padded);
    curOffset += padded.length;
  }
  return Buffer.concat([header, ...tableBuffers]);
}

function ensureTtf(woffFile, outName) {
  const src = path.join("/app/node_modules/@fontsource/noto-sans-jp/files", woffFile);
  const dst = path.join(FONT_DIR, outName);
  if (!fs.existsSync(dst)) {
    fs.writeFileSync(dst, woffToSfnt(fs.readFileSync(src)));
  }
  return dst;
}

// cmap 読み取り（文字欠落事前チェック用）
function readCmapCodepoints(ttfPath) {
  const data = fs.readFileSync(ttfPath);
  const numTables = data.readUInt16BE(4);
  let cmapOff = -1;
  for (let i = 0; i < numTables; i++) {
    const off = 12 + i * 16;
    if (data.subarray(off, off + 4).toString("ascii") === "cmap") {
      cmapOff = data.readUInt32BE(off + 8);
      break;
    }
  }
  if (cmapOff < 0) throw new Error("cmap table not found");
  const numSub = data.readUInt16BE(cmapOff + 2);
  const cps = new Set();
  for (let i = 0; i < numSub; i++) {
    const soff = cmapOff + 4 + i * 8;
    const subRel = data.readUInt32BE(soff + 4);
    const st = cmapOff + subRel;
    const fmt = data.readUInt16BE(st);
    if (fmt === 4) {
      const segCount = data.readUInt16BE(st + 6) / 2;
      for (let s = 0; s < segCount; s++) {
        const end = data.readUInt16BE(st + 14 + s * 2);
        const start = data.readUInt16BE(st + 16 + segCount * 2 + s * 2);
        if (start === 0xffff) continue;
        for (let cp = start; cp <= end; cp++) cps.add(cp);
      }
    } else if (fmt === 12) {
      const nGroups = data.readUInt32BE(st + 12);
      for (let g = 0; g < nGroups; g++) {
        const gOff = st + 16 + g * 12;
        const start = data.readUInt32BE(gOff);
        const end = data.readUInt32BE(gOff + 4);
        for (let cp = start; cp <= end; cp++) cps.add(cp);
      }
    }
  }
  return cps;
}

function getPngDimensions(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) {
    throw new Error("Invalid PNG buffer");
  }
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

function stripBold(text) {
  return String(text ?? "").replaceAll("**", "");
}

function splitBoldSegments(text) {
  const parts = String(text ?? "").split(/(\*\*[^*]+\*\*)/g).filter(Boolean);
  return parts.map((p) => {
    if (p.startsWith("**") && p.endsWith("**")) {
      return { text: p.slice(2, -2), bold: true };
    }
    return { text: p, bold: false };
  });
}

async function fetchDiagram(key) {
  const safeName = key.replaceAll("/", "__");
  const localPath = path.join(CACHE_DIR, safeName);
  if (fs.existsSync(localPath)) {
    return fs.readFileSync(localPath);
  }
  const url = `${BASE_IMAGE_URL}/${key}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch diagram ${key}: HTTP ${res.status}`);
  }
  const arr = await res.arrayBuffer();
  const buf = Buffer.from(arr);
  fs.writeFileSync(localPath, buf);
  return buf;
}

function formatJstDate() {
  const parts = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}年${map.month}月${map.day}日`;
}

// メイン処理
const regularTtf = ensureTtf("noto-sans-jp-japanese-400-normal.woff", "noto-sans-jp-400.ttf");
const boldTtf = ensureTtf("noto-sans-jp-japanese-700-normal.woff", "noto-sans-jp-700.ttf");
const terms = JSON.parse(fs.readFileSync(TERMS_PATH, "utf8"));
const termMap = new Map(terms.map((t) => [t.id, t]));
const issuedDate = formatJstDate();

// 文字欠落チェック
const cmap = readCmapCodepoints(regularTtf);
const fixedTexts = [
  "デタマネ",
  "データマネジメント試験 科目A 必出用語集",
  "全8分野 会員限定・無料配布教材",
  "目次",
  "発行日",
  "収録語数",
  "図解枚数",
  "関連用語",
  "必出",
  "図解あり",
  "本PDFはログイン会員向けの無料学習教材です。無断転載・再配布・AI学習への利用を禁じます。",
  "IPA過去問の著作権はIPAに帰属します。",
  "デタマネ 科目A 必出用語集（会員限定）",
  ...CATEGORIES.map((c) => `${c.id} ${c.name}`),
];
const allText = [
  ...fixedTexts,
  ...terms.flatMap((t) => [t.term, t.reading, t.english, t.short_definition, t.detail_markdown]),
].join("");
const missingChars = new Set();
for (const ch of allText) {
  const cp = ch.codePointAt(0);
  if (cp === 0x0a || cp === 0x0d || cp === 0x20 || cp === 0x3000) continue;
  if (!cmap.has(cp)) missingChars.add(ch);
}
if (missingChars.size > 0) {
  throw new Error(
    `Missing glyphs in Noto Sans JP Regular TTF: ${[...missingChars]
      .map((c) => `${c}(U+${c.codePointAt(0).toString(16).toUpperCase()})`)
      .join(", ")}`,
  );
}

// 図解PNG並列取得
const diagramKeys = [...new Set(terms.map((t) => t.diagram_key).filter(Boolean))];
console.log(`Fetching/caching ${diagramKeys.length} diagrams...`);
const diagramMap = new Map();
await Promise.all(
  diagramKeys.map(async (key) => {
    const buf = await fetchDiagram(key);
    const dim = getPngDimensions(buf);
    diagramMap.set(key, { buf, ...dim });
  }),
);

// PDF 生成
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN_X = 42;
const MARGIN_TOP = 44;
const MARGIN_BOTTOM = 48;
const CONTENT_W = PAGE_W - MARGIN_X * 2;
const CARD_PAD_X = 14;
const CARD_PAD_Y = 12;
const INNER_W = CONTENT_W - CARD_PAD_X * 2;

const COLORS = {
  navy: "#1b4d89",
  navyDark: "#143b6b",
  navySoft: "#e8f0f9",
  teal: "#0f766e",
  tealSoft: "#e6f4f1",
  text: "#0f172a",
  textSub: "#334155",
  muted: "#64748b",
  border: "#cbd5e1",
  bgCard: "#ffffff",
  bgPageTint: "#f4f7fa",
};

const doc = new PDFDocument({
  size: "A4",
  margin: 0,
  bufferPages: true,
  info: {
    Title: "デタマネ｜データマネジメント試験 科目A 必出用語集",
    Author: "デタマネ",
    Subject: "データマネジメント試験 科目A 必出用語集（会員限定）",
  },
});

doc.registerFont("Noto", regularTtf);
doc.registerFont("Noto-Bold", boldTtf);

const outStream = fs.createWriteStream(OUT_PATH);
doc.pipe(outStream);

// 1ページ目: 表紙
doc.rect(0, 0, PAGE_W, PAGE_H).fill(COLORS.bgPageTint);
doc.rect(0, 0, PAGE_W, 250).fill(COLORS.navy);
doc.rect(0, 250, PAGE_W, 8).fill(COLORS.teal);

doc.fillColor("#dbeafe").font("Noto-Bold").fontSize(12);
doc.text("無料会員限定 学習教材PDF", MARGIN_X, 62);

doc.fillColor("#ffffff").font("Noto-Bold").fontSize(34);
doc.text("デタマネ", MARGIN_X, 94);

doc.fillColor("#ffffff").font("Noto-Bold").fontSize(22);
doc.text("データマネジメント試験 科目A", MARGIN_X, 146);
doc.text("必出用語集（図解付き）", MARGIN_X, 178);

// 表紙サマリーカード
const covCardY = 308;
doc.roundedRect(MARGIN_X, covCardY, CONTENT_W, 176, 12).fillAndStroke("#ffffff", COLORS.border);
doc.fillColor(COLORS.navyDark).font("Noto-Bold").fontSize(14);
doc.text("本教材の収録内容", MARGIN_X + 26, covCardY + 24);

const statBoxes = [
  { label: "対象分野", value: "全8大分類" },
  { label: "収録語数", value: `${terms.length}語` },
  { label: "収録図解", value: `${diagramKeys.length}枚` },
];
const boxW = (CONTENT_W - 52 - 24) / 3;
statBoxes.forEach((b, i) => {
  const bx = MARGIN_X + 26 + i * (boxW + 12);
  const by = covCardY + 56;
  doc.roundedRect(bx, by, boxW, 66, 8).fill(COLORS.navySoft);
  doc.fillColor(COLORS.muted).font("Noto-Bold").fontSize(10);
  doc.text(b.label, bx, by + 13, { width: boxW, align: "center" });
  doc.fillColor(COLORS.navyDark).font("Noto-Bold").fontSize(20);
  doc.text(b.value, bx, by + 31, { width: boxW, align: "center" });
});

doc.fillColor(COLORS.textSub).font("Noto").fontSize(10.5);
doc.text(
  "科目Aのシラバス重要用語（A区分）を、ひとこと定義・実務上の注意点・関連用語・図解で整理しました。",
  MARGIN_X + 26,
  covCardY + 138,
  { width: CONTENT_W - 52 },
);

// 発行情報
doc.fillColor(COLORS.textSub).font("Noto").fontSize(10.5);
doc.text(`発行日：${issuedDate}（JST）`, MARGIN_X, 710);
doc.text("発行元：デタマネ（データマネジメント試験 学習支援アプリ）", MARGIN_X, 730);
doc.fillColor(COLORS.muted).font("Noto").fontSize(8.8);
doc.text(
  "本PDFはログイン会員向けの無料学習教材です。無断転載・再配布・複製・AI学習への利用を禁じます。",
  MARGIN_X,
  766,
  { width: CONTENT_W },
);
doc.text("注：本アプリは非公式の学習支援教材です。", MARGIN_X, 782, { width: CONTENT_W });

// 2ページ目: 目次（後で switchToPage(1) でページ番号を追記）
doc.addPage();
doc.rect(0, 0, PAGE_W, 74).fill(COLORS.navy);
doc.fillColor("#ffffff").font("Noto-Bold").fontSize(20);
doc.text("目次（全8分野）", MARGIN_X, 26);

doc.fillColor(COLORS.muted).font("Noto").fontSize(9.5);
doc.text("各分野の開始ページ番号と収録語数の一覧です。", MARGIN_X, 94);

// 本文開始（3ページ目以降：0=表紙, 1=目次, 2=p.3）
let currentPageNum = 1;
const categoryStartPages = [];

let y = MARGIN_TOP;

function startNewPage() {
  doc.addPage();
  currentPageNum += 1;
  y = MARGIN_TOP;
}

function drawCategoryBanner(cat, count) {
  const bannerH = 38;
  doc.roundedRect(MARGIN_X, y, CONTENT_W, bannerH, 6).fill(COLORS.navy);
  doc.fillColor("#ffffff").font("Noto-Bold").fontSize(14);
  doc.text(`${cat.id}　${cat.name}`, MARGIN_X + 14, y + 10, { width: CONTENT_W - 100 });
  doc.fillColor("#dbeafe").font("Noto-Bold").fontSize(11);
  doc.text(`${count}語`, MARGIN_X + CONTENT_W - 84, y + 12, { width: 70, align: "right" });
  y += bannerH + 12;
}

function measureTermCard(term) {
  let h = CARD_PAD_Y;

  // タイトル行
  doc.font("Noto-Bold").fontSize(12);
  const titleW = INNER_W - (term.diagram_key ? 98 : 48);
  const titleH = doc.heightOfString(term.term, { width: titleW, lineGap: 2 });
  h += Math.max(18, titleH);

  // 読み・英語メタ
  const meta = [term.reading, term.english].filter(Boolean).join(" ／ ");
  if (meta) {
    doc.font("Noto").fontSize(8.2);
    h += 2 + doc.heightOfString(meta, { width: INNER_W, lineGap: 1 });
  }

  // ひとこと定義
  h += 7;
  doc.font("Noto-Bold").fontSize(9.5);
  h += doc.heightOfString(term.short_definition, { width: INNER_W, lineGap: 2.5 });

  // 詳細解説
  if (term.detail_markdown) {
    h += 5;
    doc.font("Noto").fontSize(8.8);
    h += doc.heightOfString(stripBold(term.detail_markdown), { width: INNER_W, lineGap: 2.2 }) + 2;
  }

  // 図解
  let drawImgW = 0;
  let drawImgH = 0;
  if (term.diagram_key) {
    const img = diagramMap.get(term.diagram_key);
    const maxW = INNER_W - 12;
    const maxH = 238;
    const ratio = Math.min(maxW / img.width, maxH / img.height);
    drawImgW = img.width * ratio;
    drawImgH = img.height * ratio;
    h += 10 + drawImgH + 6;
  }

  // 関連用語
  const relNames = term.related_term_ids
    .map((id) => termMap.get(id)?.term)
    .filter(Boolean);
  if (relNames.length > 0) {
    h += 8;
    doc.font("Noto").fontSize(8);
    const relText = `関連用語：${relNames.join("・")}`;
    h += doc.heightOfString(relText, { width: INNER_W, lineGap: 1.5 });
  }

  h += CARD_PAD_Y;
  return { height: h, drawImgW, drawImgH, relNames, meta };
}

function drawTermCard(term, metrics) {
  const cardTop = y;
  doc.roundedRect(MARGIN_X, cardTop, CONTENT_W, metrics.height, 8).fillAndStroke(COLORS.bgCard, COLORS.border);
  doc.rect(MARGIN_X, cardTop + 8, 3.5, metrics.height - 16).fill(term.diagram_key ? COLORS.teal : COLORS.navy);

  let cy = cardTop + CARD_PAD_Y;
  const cx = MARGIN_X + CARD_PAD_X;

  // バッジ
  let badgeRight = MARGIN_X + CONTENT_W - CARD_PAD_X;
  if (term.diagram_key) {
    const bw = 46;
    doc.roundedRect(badgeRight - bw, cy + 1, bw, 15, 7.5).fill(COLORS.tealSoft);
    doc.fillColor(COLORS.teal).font("Noto-Bold").fontSize(7.2);
    doc.text("図解あり", badgeRight - bw, cy + 3.5, { width: bw, align: "center" });
    badgeRight -= bw + 5;
  }
  const coreW = 34;
  doc.roundedRect(badgeRight - coreW, cy + 1, coreW, 15, 7.5).fill(COLORS.navySoft);
  doc.fillColor(COLORS.navyDark).font("Noto-Bold").fontSize(7.2);
  doc.text("必出", badgeRight - coreW, cy + 3.5, { width: coreW, align: "center" });

  // 用語名
  const titleW = INNER_W - (term.diagram_key ? 98 : 48);
  doc.fillColor(COLORS.text).font("Noto-Bold").fontSize(12);
  const titleH = doc.heightOfString(term.term, { width: titleW, lineGap: 2 });
  doc.text(term.term, cx, cy, { width: titleW, lineGap: 2 });
  cy += Math.max(18, titleH);

  // 読み・英語
  if (metrics.meta) {
    cy += 2;
    doc.fillColor(COLORS.muted).font("Noto").fontSize(8.2);
    const metaH = doc.heightOfString(metrics.meta, { width: INNER_W, lineGap: 1 });
    doc.text(metrics.meta, cx, cy, { width: INNER_W, lineGap: 1 });
    cy += metaH;
  }

  // ひとこと定義
  cy += 7;
  doc.fillColor(COLORS.text).font("Noto-Bold").fontSize(9.5);
  const shortH = doc.heightOfString(term.short_definition, { width: INNER_W, lineGap: 2.5 });
  doc.text(term.short_definition, cx, cy, { width: INNER_W, lineGap: 2.5 });
  cy += shortH;

  // 詳細解説（**太字**対応）
  if (term.detail_markdown) {
    cy += 5;
    const segments = splitBoldSegments(term.detail_markdown);
    doc.fillColor(COLORS.textSub).fontSize(8.8);
    const startY = cy;
    segments.forEach((seg, i) => {
      doc.font(seg.bold ? "Noto-Bold" : "Noto");
      const opts = {
        width: INNER_W,
        lineGap: 2.2,
        continued: i < segments.length - 1,
      };
      if (i === 0) doc.text(seg.text, cx, startY, opts);
      else doc.text(seg.text, opts);
    });
    cy = doc.y + 2;
  }

  // 図解PNG埋め込み
  if (term.diagram_key) {
    const img = diagramMap.get(term.diagram_key);
    cy += 8;
    const ix = cx + (INNER_W - metrics.drawImgW) / 2;
    doc.roundedRect(ix - 3, cy - 3, metrics.drawImgW + 6, metrics.drawImgH + 6, 4).fillAndStroke("#ffffff", COLORS.border);
    doc.image(img.buf, ix, cy, { width: metrics.drawImgW, height: metrics.drawImgH });
    cy += metrics.drawImgH + 8;
  }

  // 関連用語
  if (metrics.relNames.length > 0) {
    cy += 6;
    doc.moveTo(cx, cy - 3).lineTo(cx + INNER_W, cy - 3).strokeColor("#e2e8f0").lineWidth(0.7).stroke();
    const relText = `関連用語：${metrics.relNames.join("・")}`;
    doc.fillColor(COLORS.navy).font("Noto").fontSize(8);
    doc.text(relText, cx, cy, { width: INNER_W, lineGap: 1.5 });
  }

  y = cardTop + metrics.height + 10;
}

for (const cat of CATEGORIES) {
  const catTerms = terms
    .filter((t) => t.category_id === cat.id)
    .sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id));
  if (!catTerms.length) continue;

  startNewPage();
  categoryStartPages.push({
    ...cat,
    count: catTerms.length,
    diagramCount: catTerms.filter((t) => Boolean(t.diagram_key)).length,
    page: currentPageNum + 1, // 1-indexed 表示ページ番号
  });
  drawCategoryBanner(cat, catTerms.length);

  for (const term of catTerms) {
    const metrics = measureTermCard(term);
    if (y + metrics.height > PAGE_H - MARGIN_BOTTOM) {
      startNewPage();
    }
    drawTermCard(term, metrics);
  }
}

// 目次ページ（index = 1）へページ番号を描画
const range = doc.bufferedPageRange();
const totalPages = range.count;

doc.switchToPage(1);
let tocY = 124;
for (const entry of categoryStartPages) {
  doc.roundedRect(MARGIN_X, tocY, CONTENT_W, 56, 8).fillAndStroke("#ffffff", COLORS.border);
  doc.rect(MARGIN_X, tocY + 10, 4, 36).fill(COLORS.navy);

  doc.fillColor(COLORS.navyDark).font("Noto-Bold").fontSize(10.5);
  doc.text(entry.id, MARGIN_X + 16, tocY + 11);

  doc.fillColor(COLORS.text).font("Noto-Bold").fontSize(13);
  doc.text(entry.name, MARGIN_X + 16, tocY + 27, { width: 320 });

  doc.fillColor(COLORS.muted).font("Noto").fontSize(9.5);
  const metaText = entry.diagramCount > 0 ? `${entry.count}語（図解${entry.diagramCount}枚）` : `${entry.count}語`;
  doc.text(metaText, MARGIN_X + CONTENT_W - 180, tocY + 21, { width: 112, align: "right" });

  doc.fillColor(COLORS.navyDark).font("Noto-Bold").fontSize(14);
  doc.text(`p.${entry.page}`, MARGIN_X + CONTENT_W - 60, tocY + 19, { width: 46, align: "right" });

  tocY += 68;
}

doc.roundedRect(MARGIN_X, tocY + 16, CONTENT_W, 74, 8).fill(COLORS.navySoft);
doc.fillColor(COLORS.navyDark).font("Noto-Bold").fontSize(10.5);
doc.text("学習のヒント", MARGIN_X + 16, tocY + 28);
doc.fillColor(COLORS.textSub).font("Noto").fontSize(9.2);
doc.text(
  "太字のひとこと定義で要点をつかみ、図解付き用語で概念のつながりを視覚的に確認しましょう。各用語末尾の関連用語とあわせて復習すると、類似概念の混同を防げます。",
  MARGIN_X + 16,
  tocY + 46,
  { width: CONTENT_W - 32, lineGap: 3 },
);

// 全ページ（表紙除く）へフッター追記
for (let i = 1; i < totalPages; i++) {
  doc.switchToPage(i);
  const savedBottom = doc.page.margins.bottom;
  doc.page.margins.bottom = 0;

  doc.moveTo(MARGIN_X, PAGE_H - 34).lineTo(PAGE_W - MARGIN_X, PAGE_H - 34).strokeColor(COLORS.border).lineWidth(0.6).stroke();
  doc.fillColor(COLORS.muted).font("Noto").fontSize(8.2);
  doc.text("デタマネ｜データマネジメント試験 科目A 必出用語集（会員限定）", MARGIN_X, PAGE_H - 26, {
    width: CONTENT_W - 80,
  });
  doc.text(`${i + 1} / ${totalPages}`, PAGE_W - MARGIN_X - 70, PAGE_H - 26, {
    width: 70,
    align: "right",
  });

  doc.page.margins.bottom = savedBottom;
}

await new Promise((resolve, reject) => {
  outStream.on("finish", resolve);
  outStream.on("error", reject);
  doc.end();
});

const stat = fs.statSync(OUT_PATH);
console.log(`Generated PDF: ${OUT_PATH}`);
console.log(`  Pages: ${totalPages}`);
console.log(`  Size: ${stat.size} bytes`);
console.log(`  Categories TOC:`);
for (const e of categoryStartPages) {
  console.log(`    ${e.id} ${e.name}: p.${e.page} (${e.count} terms, ${e.diagramCount} diagrams)`);
}
