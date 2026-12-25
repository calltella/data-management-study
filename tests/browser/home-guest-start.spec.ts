import { test, expect } from "@playwright/test";
import { demoCategories, demoQuestions } from "../../src/demo";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/config", (route) =>
    route.fulfill({ json: { configured: false, url: null, key: null } }),
  );
  await page.route("**/api/demo", (route) =>
    route.fulfill({
      json: { categories: demoCategories, questions: demoQuestions },
    }),
  );
});

const viewports = [
  { name: "デスクトップ幅", width: 1280, height: 800 },
  { name: "スマホ幅", width: 390, height: 844 },
];

for (const vp of viewports) {
  test(`${vp.name}で「出題条件を選んで始める」押下後に見出しと開始ボタンがヘッダー下に収まりフォーカスとハイライトが付く`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto("/#kamoku-a");

    const cta = page.getByRole("link", {
      name: "出題条件を選んで始める（分野・出題数・出題順）",
    });
    await cta.click();

    const heading = page.locator("#practice-setup-heading");
    const form = page.locator("#practice-form");
    const startButton = page.getByRole("button", {
      name: "この条件で演習を始める",
      exact: true,
    });

    await expect(heading).toBeVisible();
    await expect(heading).toBeFocused();
    await expect(form).toHaveClass(/is-setup-highlighted/);
    await expect(startButton).toBeVisible();

    const metrics = await page.evaluate(() => {
      const header = document.querySelector("header")!;
      const headingEl = document.querySelector("#practice-setup-heading")!;
      const startEl = document.querySelector('#practice-form button[type="submit"]')!;
      const hRect = header.getBoundingClientRect();
      const tRect = headingEl.getBoundingClientRect();
      const sRect = startEl.getBoundingClientRect();
      return {
        headerBottom: hRect.bottom,
        headingTop: tRect.top,
        startBottom: sRect.bottom,
        viewportHeight: window.innerHeight,
        activeId: document.activeElement?.id ?? "",
      };
    });

    expect(metrics.activeId).toBe("practice-setup-heading");
    expect(metrics.headingTop).toBeGreaterThanOrEqual(metrics.headerBottom - 1);
    expect(metrics.startBottom).toBeLessThanOrEqual(metrics.viewportHeight + 1);
  });

  test(`${vp.name}でキーボード Enter 操作でも設定見出しへフォーカスが移る`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto("/#kamoku-a");

    const cta = page.getByRole("link", {
      name: "出題条件を選んで始める（分野・出題数・出題順）",
    });
    await cta.focus();
    await page.keyboard.press("Enter");

    await expect(page.locator("#practice-setup-heading")).toBeFocused();
    await expect(page.locator("#practice-form")).toHaveClass(/is-setup-highlighted/);
  });
}
