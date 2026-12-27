import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { screenshot } from "./fixture.mjs";

export const exact = (node, text) => node.getByText(text, { exact: true });
export const fileEntry = (page, name) => exact(page.locator("[data-rect-id]"), name);
export const button = (node, name) => node.getByRole("button", { name, exact: true });
export const dialog = (page) => page.getByRole("dialog").last();
export const navigate = (ctx, page, path) =>
  page.goto(ctx.origin + path, {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
export const ok = (page, path, method) =>
  page
    .waitForResponse((r) => new URL(r.url()).pathname === "/api/v4" + path && r.request().method() === method)
    .then(async (r) => {
      const data = await r.json();
      assert.equal(data.code, 0, method + " " + path + " failed");
      return data.data;
    });

export async function capture(page, name) {
  await delay(300);
  await screenshot(page, "flow-" + name);
  const errors = await page.evaluate(() => {
    const failures = [];
    for (const node of document.querySelectorAll(
      ".MuiDialog-paper,.MuiMenu-paper,.MuiDialogActions-root,.MuiButton-root,.MuiFormControl-root",
    )) {
      if (!node.getClientRects().length || node.closest("[aria-hidden='true']")) continue;
      const rect = node.getBoundingClientRect();
      if (rect.left < -2 || rect.right > innerWidth + 2) {
        const names = [...node.classList].filter((name) => name.endsWith("-root")).join(".");
        failures.push(names + " outside viewport [" + Math.round(rect.left) + ", " + Math.round(rect.right) + "]");
      }
      if (node.classList.contains("MuiDialogActions-root") && node.scrollWidth > node.clientWidth + 2)
        failures.push("dialog actions clipped");
    }
    for (const row of document.querySelectorAll(".MuiDialog-paper .MuiListItemButton-root")) {
      const label = row.querySelector(".MuiListItemText-root")?.getBoundingClientRect();
      const action = row.querySelector(".MuiListItemSecondaryAction-root")?.getBoundingClientRect();
      if (label?.width && action?.width && label.right > action.left + 1) failures.push("overlap in list row");
    }
    for (const control of document.querySelectorAll(".MuiSwitch-root")) {
      const frame = control.getBoundingClientRect();
      const track = control.querySelector(".MuiSwitch-track")?.getBoundingClientRect();
      if (track?.width && (track.left < frame.left - 1 || track.right > frame.right + 1)) {
        failures.push("switch track clipped");
      }
    }
    for (const code of document.querySelectorAll("code")) {
      if (!code.textContent?.includes("://") || code.closest("[aria-hidden='true']")) continue;
      for (const bounds of code.getClientRects()) {
        if (bounds.left < -2 || bounds.right > innerWidth + 2) failures.push("long URL outside viewport");
      }
    }
    const body = document.body.innerText;
    if (
      /(?:delighted|application|dashboard|audit|fileManager|settings|vas|workspace|discussion|searchFilters|storageUsage|recovery)[.:][a-zA-Z]+|\bPro\b|页面渲染出现错误/.test(
        body,
      )
    )
      failures.push("unexpected copy");
    return failures;
  });
  assert.deepEqual(errors, [], name + " layout");
}
