import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const indexHtml = fs.readFileSync(path.resolve("index.html"), "utf8");
const css = fs.readFileSync(path.resolve("src/client/style.css"), "utf8");

test("index.html の viewport に viewport-fit=cover が含まれる", () => {
  const viewportMatch = indexHtml.match(
    /<meta\s+name="viewport"\s+content="([^"]+)"\s*\/?>/i,
  );
  assert.ok(viewportMatch, "viewport メタタグが存在すること");
  assert.match(viewportMatch[1], /\bviewport-fit=cover\b/);
});

test("デスクトップとスマホ幅の --question-sticky-clearance が固定バー実寸＋余白を満たす", () => {
  const desktopRootMatch = css.match(/:root\s*\{([\s\S]*?)\}/);
  assert.ok(desktopRootMatch, ":root ブロックが存在すること");
  const desktopClearanceMatch = desktopRootMatch[1].match(
    /--question-sticky-clearance:\s*(\d+)px\s*;/,
  );
  assert.ok(
    desktopClearanceMatch,
    "デスクトップの --question-sticky-clearance が定義されていること",
  );
  assert.ok(
    Number(desktopClearanceMatch[1]) >= 96,
    `デスクトップのクリアランス (${desktopClearanceMatch[1]}px) は 96px 以上であること`,
  );

  const mobileMatch = css.match(
    /@media\s*\(max-width:\s*640px\)\s*\{[\s\S]*?:root\s*\{([\s\S]*?)\}/,
  );
  assert.ok(mobileMatch, "スマホ幅メディアクエリ内に :root 上書きが存在すること");
  const mobileClearanceMatch = mobileMatch[1].match(
    /--question-sticky-clearance:\s*(\d+)px\s*;/,
  );
  assert.ok(
    mobileClearanceMatch,
    "スマホ幅の --question-sticky-clearance が定義されていること",
  );
  assert.ok(
    Number(mobileClearanceMatch[1]) >= 148,
    `スマホ幅のクリアランス (${mobileClearanceMatch[1]}px) は 148px 以上であること`,
  );
});

test("解説表示中のみ main の padding-bottom と html の scroll-padding-bottom にクリアランスと safe-area を確保する", () => {
  const expected =
    "calc(var(--question-sticky-clearance) + env(safe-area-inset-bottom, 0px))";

  const mainStickyMatch = css.match(
    /main:has\(\.question-actions\.is-sticky\)\s*\{([\s\S]*?)\}/,
  );
  assert.ok(
    mainStickyMatch,
    "main:has(.question-actions.is-sticky) が定義されていること",
  );
  assert.ok(
    mainStickyMatch[1].includes(`padding-bottom: ${expected};`),
    "main の padding-bottom がクリアランス＋safe-area であること",
  );

  const htmlStickyMatch = css.match(
    /html:has\(\.question-actions\.is-sticky\)\s*\{([\s\S]*?)\}/,
  );
  assert.ok(
    htmlStickyMatch,
    "html:has(.question-actions.is-sticky) が定義されていること",
  );
  assert.ok(
    htmlStickyMatch[1].includes(`scroll-padding-bottom: ${expected};`),
    "html の scroll-padding-bottom がクリアランス＋safe-area であること",
  );
});

test(".question-actions.is-sticky はデザイン・下部固定を維持しつつ safe-area とカード底辺一致を保つ", () => {
  const desktopStickyMatch = css.match(
    /\.question-actions\.is-sticky\s*\{([\s\S]*?)\}/,
  );
  assert.ok(
    desktopStickyMatch,
    "デスクトップの .question-actions.is-sticky が定義されていること",
  );
  assert.match(desktopStickyMatch[1], /position:\s*sticky\s*;/);
  assert.match(desktopStickyMatch[1], /bottom:\s*0\s*;/);
  assert.match(desktopStickyMatch[1], /margin:\s*28px\s+-26px\s+-24px\s*;/);
  assert.match(
    desktopStickyMatch[1],
    /padding:\s*14px\s+26px\s+calc\(14px\s*\+\s*env\(safe-area-inset-bottom,\s*0px\)\)\s*;/,
  );

  const mobileStickyMatch = css.match(
    /@media\s*\(max-width:\s*640px\)\s*\{[\s\S]*?\.question-actions\.is-sticky\s*\{([\s\S]*?)\}/,
  );
  assert.ok(
    mobileStickyMatch,
    "スマホ幅の .question-actions.is-sticky が定義されていること",
  );
  assert.match(mobileStickyMatch[1], /margin:\s*24px\s+-18px\s+-22px\s*;/);
  assert.match(
    mobileStickyMatch[1],
    /padding:\s*12px\s+18px\s+calc\(12px\s*\+\s*env\(safe-area-inset-bottom,\s*0px\)\)\s*;/,
  );
});

test("解説非表示時の main 下パディング（デスクトップ 48px・スマホ 36px）が維持されている", () => {
  assert.match(
    css,
    /\nmain\s*\{[\s\S]*?padding:\s*32px\s+var\(--container-pad\)\s+48px\s*;/,
  );
  assert.match(
    css,
    /@media\s*\(max-width:\s*640px\)\s*\{[\s\S]*?\n\s*main\s*\{\s*padding:\s*20px\s+16px\s+36px\s*;\s*\}/,
  );
});
