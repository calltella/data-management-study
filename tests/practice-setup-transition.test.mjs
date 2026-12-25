import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  PRACTICE_SETUP_HIGHLIGHT_CLASS,
  PRACTICE_SETUP_HIGHLIGHT_MS,
  createPracticeSetupFocusController,
} from "../src/client/practice-setup-focus.ts";

function createFakeTargets() {
  const classes = new Set();
  const scrollCalls = [];
  const focusCalls = [];
  return {
    classes,
    scrollCalls,
    focusCalls,
    targets: {
      form: {
        scrollIntoView: (options) => scrollCalls.push(options),
        classList: {
          add: (...tokens) => tokens.forEach((t) => classes.add(t)),
          remove: (...tokens) => tokens.forEach((t) => classes.delete(t)),
        },
      },
      heading: {
        focus: (options) => focusCalls.push(options),
      },
    },
  };
}

test("通常時は smooth スクロール・見出しフォーカス・1700ms ハイライト解除を行う", () => {
  const { classes, scrollCalls, focusCalls, targets } = createFakeTargets();
  const timers = [];
  const cancelled = [];
  const controller = createPracticeSetupFocusController();

  controller.apply(targets, {
    reducedMotion: false,
    schedule: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    cancel: (id) => cancelled.push(id),
  });

  assert.deepEqual(scrollCalls, [{ behavior: "smooth", block: "start" }]);
  assert.deepEqual(focusCalls, [{ preventScroll: true }]);
  assert.ok(classes.has(PRACTICE_SETUP_HIGHLIGHT_CLASS));
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, PRACTICE_SETUP_HIGHLIGHT_MS);
  assert.equal(cancelled.length, 0);

  timers[0].fn();
  assert.ok(!classes.has(PRACTICE_SETUP_HIGHLIGHT_CLASS));
});

test("prefers-reduced-motion 時は auto スクロールになり、フォーカスとハイライトは機能する", () => {
  const { classes, scrollCalls, focusCalls, targets } = createFakeTargets();
  const timers = [];
  const controller = createPracticeSetupFocusController();

  controller.apply(targets, {
    reducedMotion: true,
    schedule: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    cancel: () => {},
  });

  assert.deepEqual(scrollCalls, [{ behavior: "auto", block: "start" }]);
  assert.deepEqual(focusCalls, [{ preventScroll: true }]);
  assert.ok(classes.has(PRACTICE_SETUP_HIGHLIGHT_CLASS));

  timers[0].fn();
  assert.ok(!classes.has(PRACTICE_SETUP_HIGHLIGHT_CLASS));
});

test("連続呼び出し時は前のハイライト解除タイマーが cancel される", () => {
  const { classes, targets } = createFakeTargets();
  const timers = [];
  const cancelled = [];
  const controller = createPracticeSetupFocusController();

  controller.apply(targets, {
    reducedMotion: false,
    schedule: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    cancel: (id) => cancelled.push(id),
  });
  controller.apply(targets, {
    reducedMotion: false,
    schedule: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    cancel: (id) => cancelled.push(id),
  });

  assert.deepEqual(cancelled, [1]);
  assert.ok(classes.has(PRACTICE_SETUP_HIGHLIGHT_CLASS));
  assert.equal(timers.length, 2);

  timers[1].fn();
  assert.ok(!classes.has(PRACTICE_SETUP_HIGHLIGHT_CLASS));
});

test("main.ts は文言・デフォルト値・開始ボタン数を維持しつつフォーカス遷移を備える", () => {
  const mainTs = fs.readFileSync(path.resolve("src/client/main.ts"), "utf8");
  assert.match(
    mainTs,
    /<a class="button home-primary-cta" href="#practice" data-focus-setup="1">[\s\S]*?ログインせずに始める[\s\S]*?<\/a>/,
  );
  assert.match(
    mainTs,
    /<a class="home-subject-link" href="#practice" data-focus-setup="1">科目Aの演習を始める →<\/a>/,
  );
  assert.match(
    mainTs,
    /<form id="practice-form" class="card setup" aria-labelledby="practice-setup-heading">/,
  );
  assert.match(
    mainTs,
    /<h2 id="practice-setup-heading" tabindex="-1">出題条件<\/h2>[\s\S]*?<div class="setup-actions setup-actions-top"><button type="submit">最初から出題する<\/button>/,
  );
  const startButtons = mainTs.match(/<button type="submit">最初から出題する<\/button>/g) ?? [];
  assert.equal(startButtons.length, 1, "最初から出題するボタンは1つだけであること");
  assert.match(mainTs, /\bcount = 10,/);
  assert.match(mainTs, /\brandomOrder = true,/);
  assert.match(mainTs, /window\.matchMedia\("\(prefers-reduced-motion: reduce\)"\)\.matches/);
});

test("style.css に固定ヘッダー回避 scroll-margin-top・フォーカス表示・ハイライト・reduced-motion が定義される", () => {
  const css = fs.readFileSync(path.resolve("src/client/style.css"), "utf8");
  assert.match(
    css,
    /#practice-form\.setup,\s*#practice-setup-heading\s*\{\s*scroll-margin-top:\s*96px;\s*\}/,
  );
  assert.match(
    css,
    /@media\s*\(max-width:\s*640px\)\s*\{[\s\S]*?#practice-form\.setup,\s*#practice-setup-heading\s*\{\s*scroll-margin-top:\s*136px;\s*\}/,
  );
  assert.match(css, /#practice-setup-heading:focus-visible\s*\{/);
  assert.match(css, /#practice-form\.is-setup-highlighted\s*\{/);
  assert.match(
    css,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?#practice-form\.is-setup-highlighted\s*\{\s*animation:\s*none;\s*\}/,
  );
});
