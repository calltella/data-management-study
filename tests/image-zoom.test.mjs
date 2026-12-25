import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { ZOOMABLE_EXPLANATION_IMAGE_SELECTOR } from "../src/client/image-zoom.ts";

test("解説画像拡大のセレクタに全体解説・選択肢解説図・共通図解が含まれる", () => {
  assert.ok(ZOOMABLE_EXPLANATION_IMAGE_SELECTOR.includes(".explanation img"));
  assert.ok(
    ZOOMABLE_EXPLANATION_IMAGE_SELECTOR.includes(".choice-explanation-figure img"),
  );
  assert.ok(
    ZOOMABLE_EXPLANATION_IMAGE_SELECTOR.includes(".explanation-diagram-image"),
  );
});

test("image-zoom.ts はクリック・キーボード・モーダル開閉・背景クリック・フォーカス復帰を実装している", () => {
  const src = fs.readFileSync(path.resolve("src/client/image-zoom.ts"), "utf8");
  assert.match(src, /addEventListener\("click"/);
  assert.match(src, /event\.key === "Enter" \|\| event\.key === " "/);
  assert.match(src, /dialog\.showModal\(\)/);
  assert.match(src, /dialog\.close\(\)/);
  assert.match(src, /event\.target === dialog/);
  assert.match(src, /setAttribute\("role", "button"\)/);
  assert.match(src, /image\.tabIndex = 0/);
  assert.match(src, /trigger\.focus\(\)/);
});

test("main.ts で bindExplanationImageZoom と closeImageZoomModal が呼ばれている", () => {
  const mainTs = fs.readFileSync(path.resolve("src/client/main.ts"), "utf8");
  assert.match(mainTs, /bindExplanationImageZoom\(root\)/);
  assert.match(mainTs, /closeImageZoomModal\(\)/);
});

test("style.css に拡大モーダル・バックドロップ・zoom-in カーソル・ヒント表示が定義される", () => {
  const css = fs.readFileSync(path.resolve("src/client/style.css"), "utf8");
  assert.match(css, /\.image-zoom-dialog\s*\{/);
  assert.match(css, /\.image-zoom-dialog::backdrop\s*\{/);
  assert.match(css, /cursor:\s*zoom-in;/);
  assert.match(css, /\.image-frame\.is-zoomable\.is-loaded \.image-zoom-hint/);
});
