import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { report as writeReport, screenshot } from "./fixture.mjs";

const exact = (node, text) => node.getByText(text, { exact: true });
const fileEntry = (page, name) => exact(page.locator("[data-rect-id]"), name);
const button = (node, name) => node.getByRole("button", { name, exact: true });
const dialog = (page) => page.getByRole("dialog").last();
const navigate = (ctx, page, path) =>
  page.goto(ctx.origin + path, {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
const ok = (page, path, method) =>
  page
    .waitForResponse((r) => new URL(r.url()).pathname === "/api/v4" + path && r.request().method() === method)
    .then(async (r) => {
      const data = await r.json();
      assert.equal(data.code, 0, method + " " + path + " failed");
      return data.data;
    });

async function capture(page, name) {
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
      /(?:delighted|application|dashboard|audit|fileManager|settings|vas)[.:][a-zA-Z]+|\bPro\b|页面渲染出现错误/.test(
        body,
      )
    )
      failures.push("unexpected copy");
    return failures;
  });
  assert.deepEqual(errors, [], name + " layout");
}

async function signIn(ctx, page) {
  await navigate(ctx, page, "/session");
  const email = page.getByLabel("电子邮箱", { exact: true });
  await email.fill("invalid");
  await email.press("Enter");
  assert.equal(await email.evaluate((node) => node.validity.valid), false);
  await email.fill(ctx.admin.info.email);
  await capture(page, "login-email");
  await email.press("Enter");
  const password = page.getByLabel("密码", { exact: true });
  await password.waitFor();
  await capture(page, "login-password");
  await password.fill(ctx.admin.info.password);
  await password.press("Enter");
  await exact(page, ctx.directory).first().waitFor();
  await capture(page, "login-home");
}

async function resetForm(ctx, page) {
  await navigate(ctx, page, "/session/reset");
  await page.getByRole("heading", { name: "重设密码" }).waitFor();
  assert.match(await page.title(), /^重设密码/);
  const password = page.getByLabel("新密码", { exact: true });
  const repeat = page.getByLabel("重复新密码", { exact: true });
  assert.equal(await password.getAttribute("autocomplete"), "new-password");
  assert.equal(await repeat.getAttribute("autocomplete"), "new-password");
  assert.notEqual(await password.getAttribute("id"), await repeat.getAttribute("id"));
  await password.fill(ctx.admin.info.password);
  await repeat.fill(ctx.member.info.password + "x");
  await repeat.press("Enter");
  await exact(page, "两次密码输入不一致").waitFor();
  await capture(page, "reset-mismatch");
}

async function accounts(ctx, page) {
  const menu = () => button(page, "账号菜单").click();
  const current = (account) =>
    page.waitForFunction((email) => {
      const data = JSON.parse(localStorage.getItem("cloudreve_session"));
      return data.sessions[data.current]?.user.email === email;
    }, account.info.email);
  await navigate(ctx, page, "/home");
  await current(ctx.admin);
  await menu();
  await exact(page, ctx.member.info.email).waitFor();
  await capture(page, "accounts");
  await exact(page, ctx.member.info.email).click();
  await current(ctx.member);
  await menu();
  await exact(page, "使用其他账号").click();
  await page.waitForURL(/\/session\?add/);
  await page.locator('input[name="email"]').waitFor();
  await navigate(ctx, page, "/session");
  await exact(page, ctx.admin.info.email).waitFor();
  await capture(page, "account-chooser");
  await exact(page, ctx.admin.info.email).click();
  await current(ctx.admin);
  await menu();
  await button(page, "移除账号").first().click();
  await page.waitForFunction(
    () => Object.keys(JSON.parse(localStorage.getItem("cloudreve_session")).sessions).length === 1,
  );
  await current(ctx.admin);
}

async function report(ctx, page, profile = false) {
  await navigate(ctx, page, profile ? "/profile/" + ctx.admin.session.user.id : ctx.shared);
  await button(page, "举报滥用").click();
  const modal = dialog(page);
  await exact(modal, "举报对象").waitFor();
  await modal.getByRole("combobox").click();
  await page.getByRole("option").nth(1).click();
  await modal.getByRole("textbox", { name: "补充说明" }).fill("浏览器回归测试");
  const captcha = modal.getByRole("img", { name: "captcha" });
  await captcha.waitFor();
  await capture(page, profile ? "report-profile" : "report-share");
  const previous = await captcha.getAttribute("src");
  await captcha.click();
  await page.waitForFunction((src) => document.querySelector("img[alt=captcha]")?.src !== src, previous);
  await captcha.waitFor();
  await button(modal, "取消").click();
  await modal.waitFor({ state: "hidden" });
}

async function selectMore(page, name, item) {
  await exact(page, name).last().click({ button: "right" });
  await exact(page, "更多操作").hover();
  await exact(page, item).click();
}
async function reportRecovery(ctx, page) {
  // Simulate a single network interruption. The retry and submission hit the actual container.
  await page.route(ctx.origin + "/api/v4/site/captcha", (route) => route.abort("connectionfailed"), { times: 1 });
  await navigate(ctx, page, ctx.shared);
  await button(page, "举报滥用").click();
  const modal = dialog(page);
  const refresh = button(modal, "点击刷新验证码");
  await exact(modal, "点击刷新验证码").waitFor();
  await capture(page, "captcha-retry");
  await refresh.press("Enter");
  const challenge = modal.locator('img[alt="captcha"]');
  await challenge.waitFor();
  const old = await challenge.getAttribute("src");
  const notes = modal.getByRole("textbox", { name: "补充说明" });
  const code = modal.getByRole("textbox", { name: "验证码" });
  await notes.fill("保留举报说明");
  await code.fill("incorrect");
  const [response] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === "/api/v4/abuse" && r.request().method() === "POST"),
    button(modal, "确定").click(),
  ]);
  assert.equal((await response.json()).code, 40026);
  await page.waitForFunction((previous) => {
    const src = document.querySelector('img[alt="captcha"]')?.getAttribute("src");
    return src && src !== previous;
  }, old);
  assert.equal(await code.inputValue(), "");
  assert.equal(await notes.inputValue(), "保留举报说明");
  await capture(page, "captcha-correction");
  await button(modal, "取消").click();
}

async function activity(ctx, page) {
  await navigate(ctx, page, "/home");
  await selectMore(page, ctx.directory, "活动");
  const modal = dialog(page);
  await modal.getByRole("combobox").waitFor();
  await capture(page, "file-activity");
  await modal.getByRole("combobox").click();
  await page.getByRole("option", { name: "文件创建" }).click();
  await modal.locator(".MuiListItemButton-root").first().click();
  await exact(dialog(page), "事件详情").waitFor();
  await capture(page, "file-activity-details");
  await button(dialog(page), "关闭").click();
}
async function events(ctx, page) {
  // Exercise numbered pagination on a compact screen with more than 50 events.
  const seeded = await ctx.asAdmin("/admin/activity");
  await ctx.asAdmin("/file/create", {
    uri: "cloudreve://my/Audit",
    type: "folder",
  });
  if (seeded.length < 50) {
    for (let i = seeded.length; i < 51; i++) {
      await ctx.asAdmin("/file/create", {
        uri: "cloudreve://my/Audit/Entry-" + i,
        type: "folder",
      });
    }
  }
  const table = page.getByRole("table");
  await navigate(ctx, page, "/admin/event");
  await exact(table, "成功").first().waitFor();
  await capture(page, "event-page");
  await exact(table, "成功").first().click();
  await exact(dialog(page), "原始记录").waitFor();
  await capture(page, "event-details");
  await button(dialog(page), "关闭").click();
  const load = tableRequest(page, "/admin/activity");
  const next = await load(() => button(page, "下一页").click());
  assert.equal(next.pagination.page, 2);
  await capture(page, "event-page-two");
  const previous = await load(() => button(page, "上一页").click());
  assert.equal(previous.pagination.page, 1);
  await page.getByRole("combobox", { name: "每页行数" }).click();
  await load(() => page.getByRole("option", { name: "每页 10 条" }).click());
  const jump = page.getByRole("textbox", { name: "跳转到页码" });
  await jump.fill("4");
  assert.equal((await load(() => jump.press("Enter"))).pagination.page, 4);
  const last = await load(() => button(page, "最后一页").click());
  assert.equal(last.pagination.page, Math.ceil(last.pagination.total_items / 10));
  assert(await button(page, "下一页").isDisabled());
  await capture(page, "event-last-page");
  const filter = page.getByRole("textbox", { name: "事件" });
  await filter.fill("no-such-event");
  await exact(page, "暂无记录").waitFor();
  await filter.fill("更新站点设置");
  await exact(page, "更新站点设置").first().waitFor();
  await filter.fill("文件创建");
  await page
    .getByText(/^文件创建/)
    .first()
    .waitFor();
  await filter.clear();
  await exact(page, "成功").first().waitFor();
}

async function translationUpgrade(ctx, page) {
  await navigate(ctx, page, "/admin/event");
  await exact(page, "导出 CSV").waitFor();
  // Simulate an existing profile with fresh but outdated local and fallback bundles.
  await page.evaluate(() => {
    for (const language of ["zh-CN", "en-US"]) {
      const key = "i18next_res_" + language + "-dashboard";
      const cached = JSON.parse(localStorage.getItem(key));
      delete cached.audit.export;
      delete cached.settings.event.user_logout;
      cached.i18nStamp = Date.now();
      delete cached.i18nVersion;
      localStorage.setItem(key, JSON.stringify(cached));
    }
  });
  const requests = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/dashboard.json")) requests.push(url);
  });
  await page.reload();
  await page.locator("table[aria-busy=false]").waitFor();
  assert.equal(await button(page, "将本页导出为 CSV").innerText(), "导出 CSV");
  await page.getByRole("combobox", { name: "类型", exact: true }).click();
  const logout = page.getByRole("option").filter({ hasText: "DELETE /api/v4/session/token" });
  await exact(logout, "退出登录").waitFor();
  await capture(page, "translated-event-types");
  assert.equal(requests.length, 2);
  for (const language of ["zh-CN", "en-US"]) {
    const url = requests.find((url) => url.pathname === "/locales/" + language + "/dashboard.json");
    const cached = await page.evaluate((lang) => {
      const bundle = JSON.parse(localStorage.getItem("i18next_res_" + lang + "-dashboard"));
      return { version: bundle.i18nVersion, label: bundle.audit.export };
    }, language);
    assert(cached.version && cached.version !== "previous");
    assert.equal(url.searchParams.get("v"), cached.version);
    assert.equal(cached.label, language === "zh-CN" ? "导出 CSV" : "Export CSV");
  }
  await navigate(ctx, page, "/admin/abuse");
  await exact(page, "导出 CSV").waitFor();
  assert.equal(requests.length, 2, "Unchanged language packs should be reused");
  await page.evaluate(() => {
    const key = "i18next_res_zh-CN-dashboard";
    const cached = JSON.parse(localStorage.getItem(key));
    cached.i18nVersion = "previous";
    cached.audit.export = "Outdated";
    localStorage.setItem(key, JSON.stringify(cached));
  });
  await page.reload();
  await exact(page, "导出 CSV").waitFor();
  assert.equal(requests.length, 3, "Only the stale language pack should be refreshed");

  // A working English fallback can hide missing translations in the other languages.
  const dashboard = async (lang) => (await fetch(ctx.origin + "/locales/" + lang + "/dashboard.json")).json();
  const base = await dashboard("en-US");
  const placeholders = (text) => (text.match(/{{[^}]+}}/g) || []).sort();
  const locales = await readdir(new URL("../../assets/public/locales/", import.meta.url), { withFileTypes: true });
  for (const locale of locales.filter((entry) => entry.isDirectory())) {
    const translated = await dashboard(locale.name);
    for (const [source, target] of [
      [base.audit, translated.audit],
      [base.settings.event, translated.settings.event],
    ]) {
      for (const [key, text] of Object.entries(source)) {
        const label = locale.name + " " + key;
        assert(target?.[key]?.trim(), "Missing translation " + label);
        assert.deepEqual(placeholders(target[key]), placeholders(text), label);
      }
    }
  }
}

function tableRequest(page, path) {
  return async (trigger) => {
    const [result] = await Promise.all([ok(page, path, "GET"), trigger()]);
    await page.locator("table[aria-busy=false]").waitFor();
    return result;
  };
}

async function auditTable(ctx, page) {
  const addFolder = (n) => ctx.asAdmin("/file/create", { type: "folder", uri: "cloudreve://my/AuditFixture-" + n });
  for (let n = 1; n <= 12; n++) await addFolder(n);
  const table = page.getByRole("table", { name: "Audit log" });
  const search = page.getByRole("textbox", { name: "Search events" });
  const load = tableRequest(page, "/admin/activity");
  await page.route("**/api/v4/admin/activity?*", (route) => route.fulfill({ json: { code: 500, msg: "Offline" } }), {
    times: 1,
  });
  await navigate(ctx, page, "/admin/event");
  await exact(table, "Could not load records").waitFor();
  await load(() => button(page, "Retry").click());
  await page.getByRole("combobox", { name: "Rows per page" }).click();
  await load(() => page.getByRole("option", { name: "10 per page" }).click());
  const first = await load(() => search.fill("auditfixture-"));
  assert.equal(first.pagination.total_items, 12);
  assert.equal(await table.locator("tbody tr").count(), 10);
  await capture(page, "audit-search");
  await addFolder(13);
  const second = await load(() => button(page, "Next").click());
  assert.equal(second.snapshot, first.snapshot);
  assert.equal(second.items.length, 2);
  assert(first.items.at(-1).id > second.items[0].id);
  const restored = await load(() => page.reload());
  assert.deepEqual(restored.items, second.items);
  assert.equal(await search.inputValue(), "auditfixture-");
  const fresh = await load(() => button(page, "Refresh").click());
  assert.equal(fresh.pagination.total_items, 13);
  const sorted = await load(() => button(table, "ID").click());
  assert.equal(sorted.pagination.page, 1);
  assert.equal(sorted.items[0].id, second.items.at(-1).id);
  const record = sorted.items[0];
  await button(table, "View #" + record.id + " · File created").press("Enter");
  const modal = dialog(page);
  await button(modal, "Next record").click();
  await modal.getByText("Event details #" + sorted.items[1].id).waitFor();
  await button(modal, "Previous record").click();
  await button(modal, "Raw content").click();
  assert.equal(JSON.parse(await modal.locator("pre").innerText()).id, record.id);
  await capture(page, "audit-record");
  const traced = await load(() => button(modal, "Filter by Request ID").click());
  assert.deepEqual(traced.items, [record]);
  await load(() => button(page, "Clear filters").click());
  const match = await load(() => search.fill("#" + record.id));
  assert.deepEqual(match.items, [record]);
  await load(() => button(page, "Clear search").click());
  await page.getByRole("combobox", { name: "Type", exact: true }).click();
  await load(() => page.getByRole("option", { name: /^File created/ }).click());
  await button(page, "All time").click();
  await modal.getByLabel("From", { exact: true }).fill("2025-03-10");
  await modal.getByLabel("Through", { exact: true }).fill("2025-03-09");
  assert(await button(modal, "Apply").isDisabled());
  await load(() => button(modal, "Today").click());
  await button(page, "Filters").click();
  await modal.getByLabel("User ID", { exact: true }).fill(String(record.actor));
  await modal.getByLabel("Result code", { exact: true }).fill("0");
  const filtered = await load(() => button(modal, "Apply").click());
  assert(filtered.items.length && filtered.items.every((r) => r.action === "create" && r.actor === record.actor));
  assert.equal(filtered.counts.failed, 0);
  await capture(page, "audit-filtered");
  await load(() => page.getByRole("tab", { name: /^Failed/ }).click());
  await exact(table, "No records").waitFor();
  assert(await button(page, "Export this page as CSV").isDisabled());
}

async function reportTable(ctx, page) {
  const detail = '=2+2, "Moderation fixture"\nSecond line';
  const captcha = (value) => ctx.asAdmin("/admin/settings", { settings: { abuse_captcha: value } }, "PATCH");
  await captcha("0");
  try {
    for (let i = 0; i < 11; i++) {
      await ctx.asAdmin("/abuse", {
        kind: i % 2 ? "share" : "user",
        id: i % 2 ? ctx.shared.split("/")[2] : ctx.member.session.user.id,
        reason: "Spam",
        detail: i ? "Moderation fixture " + i : detail,
      });
    }
  } finally {
    await captcha("1");
  }
  const load = tableRequest(page, "/admin/abuse");
  const table = page.getByRole("table", { name: "Abuse reports" });
  await load(() => navigate(ctx, page, "/admin/abuse?page_size=10"));
  const all = await load(() => page.getByRole("textbox", { name: "Search reports" }).fill("moderation fixture"));
  assert.equal(all.counts.all, 11);
  const kind = page.getByRole("combobox", { name: "Reported item type" });
  await kind.click();
  const shares = await load(() => page.getByRole("option", { name: "Share link" }).click());
  assert.equal(shares.counts.all, 5);
  assert(shares.items.every((r) => r.kind === "share"));
  await kind.click();
  await load(() => page.getByRole("option", { name: "All item types" }).click());
  await load(() => page.getByRole("tab", { name: /^Pending/ }).click());
  const last = await load(() => button(page, "Next").click());
  assert.equal(last.items.length, 1);
  const report = last.items[0];
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    button(page, "Export this page as CSV").click(),
  ]);
  assert.equal(download.suggestedFilename(), "abuse-reports-page-2.csv");
  const csv = await readFile(await download.path(), "utf8");
  assert(csv.includes(`"'=2+2, ""Moderation fixture""\nSecond line"`), "Escape formulas, quotes and multiline fields");
  assert(!csv.includes(ctx.admin.info.email));
  await button(table, "View #" + report.id + " · Spam").click();
  const modal = dialog(page);
  assert.equal(
    await modal.locator('a[href^="/profile/"]').last().getAttribute("href"),
    "/profile/" + report.target_hash,
  );
  await capture(page, "report-table-pending");
  const path = "/admin/abuse/" + report.id;
  await page.route("**/api/v4" + path, (route) => route.fulfill({ json: { code: 500, msg: "Try again" } }), {
    times: 1,
  });
  const resolve = button(modal, "Mark as resolved");
  await resolve.click();
  await exact(modal.getByRole("alert"), "Try again").waitFor();
  const statuses = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/v4/admin/abuse" && request.method() === "GET") {
      statuses.push(url.searchParams.get("status"));
    }
  });
  const pending = await load(() => Promise.all([ok(page, path, "PATCH"), resolve.click()]));
  assert.equal(pending.pagination.page, 1, "Resolving the last row returns to the preceding page");
  assert.equal(pending.pagination.total_items, 10);
  await page.waitForURL((url) => !url.searchParams.has("page"));
  const resolved = await load(() => page.getByRole("tab", { name: /^Resolved/ }).click());
  assert.deepEqual(statuses, ["pending", "resolved"], "Correcting the page in the URL should reuse the returned rows");
  assert.equal(resolved.items.length, 1);
  assert.equal(resolved.items[0].id, report.id);
  await load(() => button(table, "Resolved at").click());
  await page.waitForURL((url) => url.searchParams.get("order_by") === "resolved_at");
  await button(table, "View #" + report.id + " · Spam").click();
  await exact(modal, "Resolved by").waitFor();
  await exact(modal, "Resolved at").waitFor();
  assert.equal(await resolve.count(), 0);
  await capture(page, "report-table-resolved");
}
async function recentLogins(ctx, page) {
  await navigate(ctx, page, "/settings?tab=security");
  const [rows] = await Promise.all([ok(page, "/session/logins", "GET"), button(page, "最近登录").click()]);
  assert(rows.length > 0, "Sign-in history must include the password sign-in");
  assert(
    rows.every((row) => !row.actor && !row.target && !row.correlation_id),
    "Sign-in history should omit internal fields",
  );
  await exact(dialog(page), "密码登录").first().waitFor();
  await capture(page, "recent-logins");
  await button(dialog(page), "关闭").click();
}

async function ownerShare(ctx, page) {
  await navigate(ctx, page, "/home");
  await exact(page, ctx.directory).first().click({ button: "right" });
  await exact(page, "分享").click();
  const modal = dialog(page);
  await exact(modal, "常规访问权限").waitFor();
  await capture(page, "share-new");
  await exact(modal, "匿名访客").click();
  const create = page.getByRole("checkbox", { name: "创建" });
  await create.check();
  assert.equal(await create.isChecked(), true);
  await capture(page, "share-permissions");
  await page.keyboard.press("Escape");
  await button(modal, "分享设置").click();
  await exact(modal, "付费下载").waitFor();
  const paid = modal.getByRole("checkbox", { name: "付费下载" });
  await paid.check();
  const price = modal.getByRole("spinbutton", { name: "需要支付的积分" });
  const confirm = button(modal, "确定");
  for (const invalid of ["", "0", "-1", "1.5", "1000000001"]) {
    await price.fill(invalid);
    assert.equal(await price.inputValue(), invalid, "Invalid prices must not be silently changed");
    assert.equal(await confirm.isDisabled(), true);
    assert.equal(await button(modal, "返回权限设置").isDisabled(), true);
  }
  await exact(modal, "积分必须是 1 到 10 亿之间的整数。").waitFor();
  await capture(page, "share-invalid-price");
  await price.fill("1");
  await exact(modal, "预计每笔购买可获得 0 积分").waitFor();
  assert.equal(await confirm.isEnabled(), true);
  await price.fill("1000000000");
  assert.equal(await confirm.isEnabled(), true);
  await exact(modal, "预计每笔购买可获得 370000000 积分").waitFor();
  await price.fill("25");
  assert.equal(await price.inputValue(), "25");
  await exact(modal, "预计每笔购买可获得 9 积分").waitFor();
  await capture(page, "share-price");
  await button(modal, "返回权限设置").click();
  await exact(modal, "常规访问权限").waitFor();
  const [url] = await Promise.all([ok(page, "/share", "PUT"), button(modal, "确定").click()]);
  assert.match(new URL(url).pathname, /^\/s\//);
  await modal.locator("input").first().waitFor();
  await capture(page, "share-url");
}
async function ownerAccess(ctx, page) {
  await navigate(ctx, page, "/home");
  await selectMore(page, ctx.directory, "权限");
  const modal = dialog(page);
  const search = modal.getByRole("combobox");
  await search.fill(ctx.member.info.email);
  await page
    .getByRole("option", {
      name: ctx.member.session.user.nickname,
      exact: true,
    })
    .click();
  await exact(modal, "精确访问权限").waitFor();
  await exact(modal, ctx.member.session.user.nickname).click();
  const modify = page.getByRole("checkbox", { name: "修改" });
  await modify.check();
  await page.keyboard.press("Escape");
  await capture(page, "access-user");
  await Promise.all([ok(page, "/file/controls", "PATCH"), button(modal, "确定").click()]);
  await modal.waitFor({ state: "hidden" });
  const controls = () => ctx.asAdmin("/file/controls?uri=" + encodeURIComponent(ctx.uri));
  assert.equal((await controls()).access[ctx.member.session.user.id], 5);
  await selectMore(page, ctx.directory, "权限");
  await exact(modal, ctx.member.session.user.nickname).waitFor();
  await modal.getByRole("button", { name: "移除权限" }).first().click();
  await button(modal, "清除权限设置").click();
  await Promise.all([ok(page, "/file/controls", "PATCH"), button(modal, "确定").click()]);
  assert.equal((await controls()).access?.[ctx.member.session.user.id], undefined);
}
async function policy(ctx, page) {
  await navigate(ctx, page, "/home");
  const menu = button(page, "目录存储策略");
  await menu.click();
  await exact(page, "Storage B").waitFor();
  await capture(page, "directory-policy-" + page.viewportSize().width);
  await Promise.all([ok(page, "/file/controls", "PATCH"), exact(page, "Storage B").click()]);
  await menu.click();
  await page.getByRole("menuitem", { name: "Storage B" }).waitFor();
  assert.equal(
    await page.getByRole("menuitem", { name: "Storage B" }).evaluate((n) => n.classList.contains("Mui-selected")),
    true,
  );
  await Promise.all([ok(page, "/file/controls", "PATCH"), exact(page, "继承上级策略").click()]);
}
async function transfer(ctx, page) {
  await navigate(ctx, page, "/home");
  await selectMore(page, ctx.directory, "转移存储策略");
  const modal = dialog(page);
  const confirm = button(modal, "确定");
  await modal.getByRole("combobox").click();
  await page.getByRole("option", { name: "Storage B" }).click();
  assert.equal(await confirm.isEnabled(), true);
  await capture(page, "transfer");
  const [task] = await Promise.all([ok(page, "/workflow/relocate", "POST"), confirm.click()]);
  await exact(page, "已创建存储策略转移任务").first().waitFor();
  let status = task.status;
  for (let n = 0; n < 40 && !["completed", "error", "canceled"].includes(status); n++) {
    await delay(500);
    const list = await ctx.asAdmin("/workflow?category=general&page_size=10");
    status = list.tasks.find((t) => t.id === task.id)?.status;
  }
  assert.equal(status, "completed", "Storage transfer should finish");
  await navigate(ctx, page, "/tasks");
  await page
    .getByText(/转移至 Storage B/)
    .first()
    .waitFor();
  await capture(page, "transfer-complete");
}
async function insufficientBalance(ctx, page) {
  const who = "/admin/user/2";
  const setCredits = async (amount) => {
    const member = await ctx.asAdmin(who);
    await ctx.asAdmin(who, { user: { ...member, credits: amount }, expected_credits: member.credits ?? 0 }, "PUT");
  };
  const ownerBefore = (await ctx.asAdmin("/admin/user/1")).credits ?? 0;
  const before = (await ctx.asAdmin(who)).credits;
  assert.equal(before, 100);
  await navigate(ctx, page, ctx.paid);
  const modal = dialog(page);
  const purchase = button(modal, "使用积分支付");
  await exact(modal, "你的余额为 100 积分").waitFor();
  assert.equal(await purchase.isEnabled(), true);
  // Simulate spending elsewhere after the dialog is already open.
  await setCredits(19);
  try {
    const [response] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname.endsWith("/purchase") && r.request().method() === "POST"),
      purchase.click(),
    ]);
    assert.equal((await response.json()).code, 40062);
    await exact(modal, "积分不足，当前余额为 19 积分").waitFor();
    assert.equal(await purchase.isDisabled(), true);
    assert.equal((await ctx.asAdmin(who)).credits, 19);
    assert.equal((await ctx.asAdmin("/admin/user/1")).credits ?? 0, ownerBefore);
    assert.equal(await exact(page, "Sample").count(), 0);
    await page.reload();
    await exact(modal, "积分不足，当前余额为 19 积分").waitFor();
    assert.equal(await purchase.isDisabled(), true);
    await capture(page, "insufficient-balance");
  } finally {
    await setCredits(before);
  }
  await button(modal, "刷新").click();
  await exact(modal, "你的余额为 100 积分").waitFor();
  await purchase.click({ trial: true });
  await button(modal, "取消").click();
}

async function payment(ctx, page) {
  await navigate(ctx, page, ctx.paid);
  const modal = dialog(page);
  await exact(modal, "购买分享链接").waitFor();
  await capture(page, "buy-credits");
  const sellerCredits = (await ctx.asAdmin("/admin/user/1")).credits ?? 0;
  await button(modal, "使用积分支付").click();
  await exact(page, "Sample").first().waitFor();
  await capture(page, "paid-content");
  assert.equal((await ctx.asAdmin("/admin/user/1")).credits, sellerCredits + 18);
  assert.equal((await ctx.asAdmin("/admin/user/2")).credits, 50);
  await page.reload();
  await exact(page, "Sample").first().waitFor();
  assert.equal((await ctx.asAdmin("/admin/user/2")).credits, 50);
}
async function guestPayment(ctx, page) {
  await navigate(ctx, page, ctx.paid);
  const modal = dialog(page);
  await exact(modal, "购买分享链接").waitFor();
  await capture(page, "guest-payment");
  assert.equal(await exact(page, "Sample").count(), 0);
  await button(modal, "取消").click();
  await button(page, "立即购买").click();
  await button(dialog(page), "登录").click();
  await page.waitForURL(/\/session\?redirect=/);
  assert.equal(new URL(page.url()).searchParams.get("redirect")?.startsWith("/home"), true);
}
async function protectedShare(ctx, page) {
  const name = "Protected project";
  const uri = "cloudreve://my/" + name;
  await ctx.asAdmin("/file/create", { uri, type: "folder" });
  await ctx.asAdmin("/file/create", { uri: uri + "/Members only", type: "folder" });
  await navigate(ctx, page, "/home");
  await exact(page, name).last().click({ button: "right" });
  await exact(page, "分享").click();
  const modal = dialog(page);
  await button(modal, "分享设置").click();
  await modal.getByRole("checkbox", { name: "使用密码保护链接" }).check();
  await modal.getByRole("checkbox", { name: "自定义分享密码" }).check();
  const secret = randomBytes(6).toString("hex");
  const confirm = button(modal, "确定");
  assert.equal(await confirm.isDisabled(), true);
  await modal.getByLabel("分享密码", { exact: false }).last().fill(secret);
  await modal.getByRole("checkbox", { name: "付费下载" }).check();
  await modal.getByRole("spinbutton", { name: "需要支付的积分" }).fill("12");
  const [url] = await Promise.all([ok(page, "/share", "PUT"), confirm.click()]);
  const path = new URL(url).pathname;
  const key = path.split("/")[2];
  assert(path.endsWith("/" + secret), "The link must use the chosen password");
  await navigate(ctx, page, "/shares");
  await exact(page, name).first().click();
  await exact(page, "编辑").click();
  await exact(modal, "编辑分享链接").waitFor();
  await button(modal, "分享设置").click();
  const paid = modal.getByRole("checkbox", { name: "付费下载" });
  assert.equal(await paid.isChecked(), true);
  await exact(modal, "付费下载").click();
  const price = modal.getByRole("spinbutton", { name: "需要支付的积分" });
  assert.equal(await price.inputValue(), "12");
  await price.fill("10");
  await capture(page, "edit-share-price");
  await Promise.all([ok(page, "/share/" + key, "POST"), confirm.click()]);
  const buyer = await ctx.open(375, 812, [ctx.member]);
  try {
    const balance = (await ctx.asAdmin("/admin/user/2")).credits;
    const seller = (await ctx.asAdmin("/admin/user/1")).credits ?? 0;
    let printedSecret = false;
    buyer.on("console", (message) => {
      if (message.text().includes(secret)) printedSecret = true;
    });
    await navigate(ctx, buyer, "/s/" + key);
    const field = buyer.getByLabel("分享密码", { exact: true });
    await field.waitFor();
    assert.equal(await button(buyer, "继续").isDisabled(), true);
    assert.equal(await exact(buyer, "Members only").count(), 0);
    await capture(buyer, "protected-password");
    await field.fill("wrong");
    await field.press("Enter");
    await exact(buyer, "密码不正确").first().waitFor();
    assert.equal(await exact(buyer, "Members only").count(), 0);
    await capture(buyer, "protected-password-retry");
    await field.fill(secret);
    await field.press("Enter");
    await exact(dialog(buyer), "10 积分").waitFor();
    await button(dialog(buyer), "使用积分支付").tap();
    await exact(buyer, "Members only").first().waitFor();
    assert.equal((await ctx.asAdmin("/admin/user/2")).credits, balance - 10);
    assert.equal((await ctx.asAdmin("/admin/user/1")).credits, seller + 3);
    await navigate(ctx, page, "/shares");
    await exact(page, name).first().click();
    await exact(page, "删除").click();
    await exact(modal, "确定要删除此分享链接吗？").waitFor();
    await Promise.all([ok(page, "/share/" + key, "DELETE"), confirm.click()]);
    await exact(page, "分享链接已删除").first().waitFor();
    await navigate(ctx, buyer, path);
    await exact(buyer, "分享不存在或已过期").first().waitFor();
    assert.equal(await exact(buyer, "Members only").count(), 0);
    await capture(buyer, "revoked-share");
    assert.equal(printedSecret, false, "The share password must stay out of the browser console");
  } finally {
    await buyer.context().close();
  }
}

async function saveSettings(page) {
  await Promise.all([ok(page, "/admin/settings", "PATCH"), button(page, "保存").click()]);
  await button(page, "保存").waitFor({ state: "hidden" });
}
async function resolveReport(ctx, page) {
  await navigate(ctx, page, "/admin/settings?tab=captcha");
  const captcha = page.getByRole("checkbox", { name: "滥用举报验证码" });
  await captcha.waitFor();
  assert.equal(await captcha.isChecked(), true);
  await captcha.uncheck();
  await saveSettings(page);
  const guest = await ctx.open(375, 812);
  try {
    await navigate(ctx, guest, ctx.shared);
    await button(guest, "举报滥用").click();
    const modal = dialog(guest);
    await exact(modal, "举报对象").waitFor();
    assert.equal(await modal.getByRole("img", { name: "captcha" }).count(), 0);
    await modal.getByRole("textbox", { name: "补充说明" }).fill("浏览器举报检查");
    await capture(guest, "report-mobile");
    await Promise.all([ok(guest, "/abuse", "POST"), button(modal, "确定").click()]);
    await exact(guest, "已提交举报").first().waitFor();
  } finally {
    await guest.context().close();
    await captcha.check();
    await saveSettings(page);
  }
  await navigate(ctx, page, "/admin/abuse");
  await exact(page.getByRole("table"), "待处理").first().click();
  await exact(dialog(page), "浏览器举报检查").waitFor();
  await capture(page, "admin-report-details");
  await Promise.all([ok(page, "/admin/abuse/1", "PATCH"), button(dialog(page), "标记为已处理").click()]);
  await exact(page.getByRole("table"), "已处理").first().waitFor();
  await capture(page, "admin-report-closed");
}
async function registrationPolicy(ctx, aliasesBlocked) {
  const signup = await ctx.open(375, 812);
  try {
    await navigate(ctx, signup, "/session/signup");
    const email = signup.getByLabel("电子邮箱", { exact: true });
    await signup.getByLabel("密码", { exact: true }).fill(ctx.member.info.password);
    await signup.getByLabel("重复密码", { exact: true }).fill(ctx.member.info.password);
    const reject = async (value, expectedCode) => {
      await email.fill(value);
      const [response] = await Promise.all([
        signup.waitForResponse((r) => new URL(r.url()).pathname === "/api/v4/user" && r.request().method() === "POST"),
        button(signup, "注册").click(),
      ]);
      assert.equal((await response.json()).code, expectedCode);
      assert.equal(new URL(signup.url()).pathname, "/session/signup");
    };
    await reject("rejected@example.net", 40031);
    const domainNotice = signup.getByText(/^该邮箱域名不允许注册/).first();
    await domainNotice.waitFor();
    await button(signup, "关闭").first().click();
    // Let the first snackbar leave the DOM before inspecting the next validation error.
    await domainNotice.waitFor({ state: "detached" });
    if (aliasesBlocked) {
      await reject("test+tag@example.org", 40090);
      await signup
        .getByText(/^本站不允许使用含/)
        .first()
        .waitFor();
      await capture(signup, "signup-denied");
      await email.fill("welcome@example.org");
      await email.press("Enter");
      await signup.waitForURL(/\/session\?phase=email/);
    }
  } finally {
    await signup.context().close();
  }
}
async function discovery(ctx, page, issuer) {
  const document = page.locator('textarea[name="oidc_discovery"]');
  await document.fill('{"issuer":"http://invalid.example.org"}');
  await page.getByText(/^请检查发现文档/).waitFor();
  assert.equal(await issuer.inputValue(), "https://issuer.example.com");
  const provider = "https://login.example.org";
  const config = {
    issuer: provider,
    authorization_endpoint: provider + "/authorize",
    token_endpoint: provider + "/token",
    jwks_uri: provider + "/keys",
  };
  await document.fill(JSON.stringify(config, null, 2));
  assert.equal(await issuer.inputValue(), provider);
  await capture(page, "oidc-discovery");
  await button(page, "从 URL 导入").click();
  const modal = dialog(page);
  const url = modal.locator('input[type="url"]');
  assert.equal(await url.inputValue(), provider + "/.well-known/openid-configuration");
  await url.fill("http://invalid.example.org");
  assert.equal(await button(modal, "确定").isEnabled(), false);
  await capture(page, "oidc-import-dialog");
  await button(modal, "取消").click();
  await page.locator('input[name="oidc_name"]').fill("Browser SSO");
  await saveSettings(page);
  const guest = await ctx.open(375, 812);
  try {
    await navigate(ctx, guest, "/session");
    await button(guest, "使用 Browser SSO 登录").waitFor();
    await capture(guest, "sign-in-provider");
  } finally {
    await guest.context().close();
  }
}
async function settings(ctx, page) {
  await navigate(ctx, page, "/admin/settings?tab=userSession");
  const filter = page.getByRole("combobox", { name: "过滤注册邮箱域" });
  await filter.click();
  await page.getByRole("option", { name: "白名单" }).click();
  const domains = page.getByRole("textbox", { name: "邮箱域过滤规则" });
  await domains.fill("example.com,example.org");
  const aliases = page.getByRole("checkbox", { name: "禁用子地址邮箱" });
  await aliases.check();
  await domains.scrollIntoViewIfNeeded();
  await capture(page, "settings-domains");
  await saveSettings(page);
  await page.reload();
  await domains.waitFor();
  assert.equal(await domains.inputValue(), "example.com,example.org");
  assert.equal(await aliases.isChecked(), true);
  await registrationPolicy(ctx, true);
  await filter.click();
  await page.getByRole("option", { name: "黑名单" }).click();
  await domains.fill("example.net");
  await saveSettings(page);
  await registrationPolicy(ctx, false);
  await filter.click();
  await page.getByRole("option", { name: "不启用" }).click();
  await aliases.uncheck();
  await saveSettings(page);
  const oidc = page.getByRole("checkbox", { name: "OpenID Connect (OIDC)" });
  await oidc.check();
  const issuer = page.locator('input[name="oidc_issuer"]');
  await issuer.fill("http://issuer.example.com");
  assert.equal(await issuer.evaluate((e) => e.validity.valid), false);
  await issuer.fill("https://issuer.example.com");
  assert.equal(await issuer.evaluate((e) => e.validity.valid), true);
  await page.locator('input[name="oidc_client"]').fill("browser-demo");
  await page
    .getByText(ctx.origin + "/session", { exact: false })
    .first()
    .waitFor();
  await page.getByRole("checkbox", { name: "允许通过已验证邮箱创建新账号" }).check();
  await capture(page, "settings-oidc");
  await discovery(ctx, page, issuer);
  await oidc.uncheck();
  assert.equal(await oidc.isChecked(), false);
  await saveSettings(page);
  const checkout = page.getByRole("checkbox", { name: /允许.*Stripe/ });
  await checkout.check();
  await exact(page, "Webhook 签名密钥").first().waitFor();
  await exact(page, "Webhook 签名密钥")
    .first()
    .evaluate((node) => node.scrollIntoView({ block: "center" }));
  await capture(page, "settings-stripe");
  await checkout.uncheck();
}
async function groupSettings(ctx, page) {
  await navigate(ctx, page, "/admin/group/1");
  const policies = page.getByRole("combobox", { name: "可用存储策略" });
  await policies.click();
  const second = page.getByRole("option", { name: /Storage B/ });
  assert.equal(await second.getAttribute("aria-selected"), "true");
  await second.click();
  await page.keyboard.press("Escape");
  await saveGroup(page);
  const group = await ctx.asAdmin("/admin/group/1");
  assert.deepEqual(group.settings.policy_ids, [1]);
  await policies.click();
  await second.click();
  await capture(page, "group-policies");
  await page.keyboard.press("Escape");
  await saveGroup(page);
  assert.equal((await ctx.asAdmin("/admin/group/1")).settings.policy_ids.length, 2);
  const secondary = await ctx.asAdmin("/admin/policy/2");
  assert(
    secondary.edges.groups.some((group) => group.id === 1),
    "Secondary policy should include assigned group",
  );
}
async function saveGroup(page) {
  await Promise.all([ok(page, "/admin/group/1", "PUT"), button(page, "保存").click()]);
  await button(page, "保存").waitFor({ state: "hidden" });
}
async function collaboration(ctx, page) {
  await ctx.asAdmin("/file/create", {
    uri: ctx.uri + "/Draft",
    type: "folder",
  });
  await navigate(ctx, page, ctx.shared);
  const [response] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname.startsWith("/api/v4/file/activity/")),
    selectMore(page, "Draft", "活动"),
  ]);
  assert.match(new URL(response.url()).searchParams.get("uri"), /^cloudreve:\/\/[^/]+@share\//);
  const history = await response.json();
  assert.equal(history.code, 0);
  assert(history.data.length > 0);
  for (const row of history.data) {
    for (const field of ["ip", "agent", "actor", "target", "correlation_id"])
      assert(!(field in row), "Private activity field " + field);
  }
  await exact(dialog(page), "文件创建").waitFor();
  await capture(page, "collaborator-activity");
  await button(dialog(page), "关闭").click();
  await exact(page, "Draft").last().click({ button: "right" });
  await exact(page, "重命名").click();
  await dialog(page).getByRole("textbox").fill("Revised");
  await Promise.all([ok(page, "/file/rename", "POST"), button(dialog(page), "确定").click()]);
  await exact(page, "Revised").last().click({ button: "right" });
  await exact(page, "复制").click();
  await exact(dialog(page), "复制到").waitFor();
  await exact(dialog(page), "我的文件").first().click();
  await capture(page, "copy-to-personal");
  await Promise.all([ok(page, "/file/move", "POST"), button(dialog(page), "确定").click()]);
  await exact(page, "Revised").last().click({ button: "right" });
  await exact(page, "整理").hover();
  await exact(page, "移动").click();
  await exact(dialog(page), "移动到").waitFor();
  assert.equal(await button(dialog(page), "确定").isEnabled(), false);
  await exact(dialog(page), "Sample").first().click();
  await capture(page, "move-in-share");
  await Promise.all([ok(page, "/file/move", "POST"), button(dialog(page), "确定").click()]);
  await exact(page, "Revised").first().waitFor({ state: "hidden" });
  await navigate(ctx, page, "/home");
  await exact(page, "Revised").first().waitFor();
}

async function createInPicker(ctx, page) {
  await navigate(ctx, page, ctx.shared);
  await fileEntry(page, "Sample").click({ button: "right" });
  await exact(page, "复制").click();
  await exact(dialog(page), "复制到").waitFor();
  await exact(dialog(page), "我的文件").first().click();
  await button(dialog(page), "确定").click({ trial: true });
  await dialog(page).locator(".MuiDialogContent-root").click({ button: "right" });
  await exact(page, "创建文件夹").click();
  const field = dialog(page).getByRole("textbox");
  await field.fill("Picker destination");
  await Promise.all([ok(page, "/file/create", "POST"), field.press("Enter")]);
  await exact(dialog(page), "Picker destination").first().waitFor();
  await capture(page, "picker-create");
  await button(dialog(page), "关闭").click();
  await dialog(page).waitFor({ state: "hidden" });
  assert.equal(await exact(page, "Picker destination").count(), 0, "A selector must not replace the source listing");
  await exact(page, "Sample").last().waitFor();
  await capture(page, "picker-source");
  await navigate(ctx, page, "/home");
  await exact(page, "Picker destination").last().waitFor();
}

async function loadBalance(ctx, page) {
  await navigate(ctx, page, "/admin/policy");
  await exact(page, "添加存储策略").click();
  await exact(dialog(page), "负载均衡").click();
  const modal = dialog(page);
  const name = modal.getByRole("textbox", { name: "名称" });
  await name.fill("Storage pool");
  const add = modal.getByRole("combobox", { name: "添加子存储策略" });
  assert.equal(await button(modal, "确定").isEnabled(), false);
  await add.click();
  await page.getByRole("option", { name: "Default storage policy" }).click();
  await add.click();
  await page.getByRole("option", { name: "Storage B" }).click();
  const weight = modal.getByRole("spinbutton", { name: "权重" }).first();
  await weight.fill("1000001");
  assert.equal(await weight.evaluate((e) => e.validity.valid), false);
  await weight.fill("3");
  await capture(page, "balance-create");
  const [policy] = await Promise.all([ok(page, "/admin/policy", "PUT"), button(modal, "确定").click()]);
  await page.waitForURL("**/admin/policy/" + policy.id);
  await page.getByRole("spinbutton", { name: "权重" }).first().waitFor();
  assert.deepEqual(
    policy.settings.children.map((child) => child.weight),
    [3, 1],
  );
  await capture(page, "balance-edit");
  const remove = button(page, "删除");
  await remove.first().click();
  await Promise.all([ok(page, "/admin/policy/" + policy.id, "PUT"), button(page, "保存").click()]);
  assert.equal((await ctx.asAdmin("/admin/policy/" + policy.id)).settings.children.length, 1);
  const group = await ctx.asAdmin("/admin/group/1");
  await ctx.asAdmin(
    "/admin/group/1",
    {
      group: {
        ...group,
        settings: {
          ...group.settings,
          policy_ids: [...group.settings.policy_ids, policy.id],
        },
      },
    },
    "PUT",
  );
  try {
    await navigate(ctx, page, "/home");
    const menu = button(page, "目录存储策略");
    await menu.click();
    await Promise.all([ok(page, "/file/controls", "PATCH"), exact(page, "Storage pool").click()]);
    // Keep only Storage B in the pool so an actual routing assertion is deterministic.
    const upload = await uploadText(page, "through-pool.txt");
    assert.equal(upload.storage_policy.name, "Storage B");
    await page.reload();
    await exact(page, "through-pool.txt").first().waitFor();
    await menu.click();
    await capture(page, "pool-in-use");
    await Promise.all([ok(page, "/file/controls", "PATCH"), exact(page, "继承上级策略").click()]);
  } finally {
    await ctx.asAdmin("/admin/group/1", { group }, "PUT");
  }
}

async function uploadText(page, name) {
  await button(page, "新建").click();
  const [selected] = await Promise.all([page.waitForEvent("filechooser"), exact(page, "上传文件").click()]);
  const [upload] = await Promise.all([
    ok(page, "/file/upload", "PUT"),
    selected.setFiles({ name, mimeType: "text/plain", buffer: Buffer.from("UI test") }),
  ]);
  await exact(page, "已上传").first().waitFor();
  return upload;
}

async function quota(ctx, page) {
  const group = await ctx.asAdmin("/admin/group/1");
  await navigate(ctx, page, "/home");
  await uploadText(page, "quota.txt");
  const { used } = await ctx.asAdmin("/user/capacity");
  assert(used > 1, "The test upload must use storage");
  try {
    for (const [total, percent] of [
      [used * 2, 50],
      [used - 1, 100],
      [0, 0],
    ]) {
      await ctx.asAdmin("/admin/group/1", { group: { ...group, max_storage: total } }, "PUT");
      const [capacity] = await Promise.all([
        ok(page, "/user/capacity", "GET"),
        navigate(ctx, page, "/settings?tab=storage"),
      ]);
      assert.deepEqual({ used: capacity.used, total: capacity.total }, { used, total });
      for (const name of ["容量配额", "存储空间"]) {
        const progress = page.getByRole("progressbar", { name, exact: true });
        await progress.waitFor();
        assert.equal(await progress.getAttribute("aria-valuenow"), String(percent), name);
      }
      await capture(page, "quota-" + percent);
    }
  } finally {
    await ctx.asAdmin("/admin/group/1", { group }, "PUT");
  }
}

async function guestWrite(ctx, page) {
  await navigate(ctx, page, ctx.shared);
  await fileEntry(page, "Sample").click({ button: "right" });
  await exact(page, "详情信息").or(exact(page, "详细信息")).first().waitFor();
  for (const forbidden of ["复制", "移动", "权限", "活动", "删除", "重命名", "整理"]) {
    assert.equal(await exact(page, forbidden).count(), 0, "guest should not see " + forbidden);
  }
  await page.keyboard.press("Escape");
  await button(page, "新建").click();
  await exact(page, "创建文件夹").click();
  const field = dialog(page).getByRole("textbox");
  await field.fill("Sample");
  const [duplicate] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v4/file/create"),
    button(dialog(page), "确定").click(),
  ]);
  assert.notEqual((await duplicate.json()).code, 0, "A duplicate must not replace the original folder");
  assert.equal(await field.inputValue(), "Sample");
  await field.fill("Guest uploads");
  await capture(page, "anonymous-create");
  await Promise.all([ok(page, "/file/create", "POST"), button(dialog(page), "确定").click()]);
  await exact(page, "Guest uploads").last().waitFor();
  await uploadText(page, "anonymous.txt");
  await page.reload();
  await exact(page, "anonymous.txt").first().waitFor();
  await capture(page, "anonymous-upload");
}
async function smallShare(ctx, page) {
  await navigate(ctx, page, "/home");
  await exact(page, ctx.directory).last().click({ button: "right" });
  await exact(page, "分享").click();
  const modal = dialog(page);
  await exact(modal, "常规访问权限").waitFor();
  await exact(modal, "匿名访客").tap();
  await page.getByRole("checkbox", { name: "创建" }).check();
  await capture(page, "mobile-permissions");
  await page.keyboard.press("Escape");
  await button(modal, "分享设置").tap();
  await exact(modal, "付费下载").waitFor();
  await capture(page, "mobile-share");
  await button(modal, "取消").tap();
}
async function darkMode(ctx, page) {
  await navigate(ctx, page, "/home");
  await exact(page, ctx.directory).last().waitFor();
  await button(page, "设置黑暗模式").click();
  await button(page, "黑暗").click();
  await page.waitForFunction(() => Number(getComputedStyle(document.body).backgroundColor.match(/\d+/)[0]) < 100);
  await capture(page, "dark-home");
  await exact(page, ctx.directory).last().click({ button: "right" });
  await exact(page, "分享").click();
  await exact(dialog(page), "常规访问权限").waitFor();
  await capture(page, "dark-share");
  await button(dialog(page), "取消").click();
  await navigate(ctx, page, "/admin/event");
  await exact(page, "成功").first().waitFor();
  await capture(page, "dark-events");
}
async function readOnly(ctx, page) {
  const result = await ctx.asAdmin("/share", { uri: ctx.uri, access: { guest: 1, everyone: 1 } }, "PUT");
  await navigate(ctx, page, new URL(result).pathname);
  await fileEntry(page, "Sample").click({ button: "right" });
  await exact(page, "复制").waitFor();
  for (const forbidden of ["重命名", "权限", "活动", "删除", "移动"]) {
    assert.equal(await exact(page, forbidden).count(), 0, "read-only collaborator should not see " + forbidden);
  }
  await capture(page, "readonly-menu");
  await exact(page, "复制").click();
  await exact(dialog(page), "复制到").waitFor();
  assert.equal(await button(dialog(page), "确定").isEnabled(), false);
  await exact(dialog(page), "我的文件").first().click();
  await Promise.all([ok(page, "/file/move", "POST"), button(dialog(page), "确定").click()]);
  await navigate(ctx, page, "/home");
  await exact(page, "Sample").last().waitFor();
}

async function revokeAccess(ctx, page) {
  const { id, group } = ctx.member.session.user;
  const groupKey = "group:" + group.id;
  assert.equal((await ctx.asAdmin("/file/groups"))[groupKey], group.name);
  const rules = { guest: 1, everyone: 15, [groupKey]: 1 };
  const link = await ctx.asAdmin("/share", { uri: ctx.uri, access: { ...rules, [id]: 5 } }, "PUT");
  const path = new URL(link).pathname;
  const update = (access) => ctx.asAdmin("/share/" + path.split("/")[2], { uri: ctx.uri, access }, "POST");
  await navigate(ctx, page, path);
  await fileEntry(page, "Sample").click({ button: "right" });
  await exact(page, "重命名").click();
  await dialog(page).getByRole("textbox").fill("No longer allowed");
  // The dialog was opened while the permission still existed.
  await update(rules);
  const [response] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === "/api/v4/file/rename" && r.request().method() === "POST"),
    button(dialog(page), "确定").click(),
  ]);
  assert.notEqual((await response.json()).code, 0);
  await capture(page, "permission-revoked");
  await page.reload();
  await fileEntry(page, "Sample").click({ button: "right" });
  await exact(page, "复制").waitFor();
  for (const action of ["重命名", "删除", "活动", "移动"]) assert.equal(await exact(page, action).count(), 0);
  await capture(page, "group-read-only");
  await update({ ...rules, [id]: 0 });
  await page.reload();
  await exact(page, "分享不存在或已过期").first().waitFor();
  assert.equal(await exact(page, "Sample").count(), 0);
  await capture(page, "explicit-denial");
}

async function childAccess(ctx, page) {
  const member = ctx.member.session.user.id;
  for (const [name, permissions] of [
    ["Read-only folder", 1],
    ["Hidden folder", 0],
  ]) {
    const uri = ctx.uri + "/" + name;
    await ctx.asAdmin("/file/create", { uri, type: "folder" });
    await ctx.asAdmin("/file/controls", { uri, access: { everyone: 15, [member]: permissions } }, "PATCH");
  }
  await navigate(ctx, page, ctx.shared);
  await fileEntry(page, "Read-only folder").click({ button: "right" });
  await exact(page, "复制").waitFor();
  assert.equal(await exact(page, "Hidden folder").count(), 0, "A denied child must not be listed");
  await exact(page, "整理").hover();
  await exact(page, "固定到侧边栏").waitFor();
  for (const action of ["重命名", "删除", "活动", "移动"]) {
    assert.equal(await exact(page, action).count(), 0, "Child permissions should hide " + action);
  }
  await capture(page, "restricted-child");
  await page.keyboard.press("Escape");
  await exact(page, "固定到侧边栏").waitFor({ state: "detached" });
  await exact(page, "复制").waitFor();
  await page.keyboard.press("Escape");
  await exact(page, "复制").waitFor({ state: "hidden" });
  await fileEntry(page, "Sample").click({ button: "right" });
  await exact(page, "重命名").waitFor();
  await exact(page, "删除").waitFor();
  await exact(page, "整理").hover();
  await exact(page, "移动").waitFor();
  await capture(page, "editable-sibling");
}

async function desktopOidc(ctx, page) {
  await navigate(ctx, page, "/admin/settings?tab=userSession");
  const checkbox = page.getByRole("checkbox", { name: "OpenID Connect (OIDC)" });
  await checkbox.check();
  const editor = page.locator(".monaco-editor").first();
  await editor.locator(".view-lines").first().waitFor();
  await editor
    .locator(".view-lines")
    .first()
    .click({ position: { x: 12, y: 9 } });
  await page.keyboard.press("Control+A");
  const provider = "https://desktop.example.org";
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: ctx.origin });
  await page.evaluate(
    (value) => navigator.clipboard.writeText(value),
    JSON.stringify(
      {
        issuer: provider,
        authorization_endpoint: provider + "/authorize",
        token_endpoint: provider + "/token",
        jwks_uri: provider + "/keys",
      },
      null,
      2,
    ),
  );
  await page.keyboard.press("Control+v");
  await page.waitForFunction(
    (provider) => document.querySelector("input[name=oidc_issuer]")?.value === provider,
    provider,
  );
  await capture(page, "oidc-editor");
  await checkbox.uncheck();
}

async function auditSettings(ctx, page) {
  await navigate(ctx, page, "/admin/settings?tab=events");
  const toggle = page.getByRole("checkbox", { name: "记录账号、文件和管理操作" });
  assert.equal(await toggle.isChecked(), true);
  await toggle.uncheck();
  await saveSettings(page);
  try {
    await ctx.asAdmin("/file/create", { uri: "cloudreve://my/Unlogged", type: "folder" });
    const rows = await ctx.asAdmin("/admin/activity");
    assert(!rows.some((row) => row.file?.name === "Unlogged"));
    await capture(page, "audit-disabled");
  } finally {
    await toggle.check();
    await saveSettings(page);
  }
  await ctx.asAdmin("/file/create", { uri: "cloudreve://my/Logged", type: "folder" });
  const rows = await ctx.asAdmin("/admin/activity");
  assert(rows.some((row) => row.action === "create" && row.file?.name === "Logged"));
}

async function mobileAccounts(ctx, page) {
  await navigate(ctx, page, "/home");
  await button(page, "账号菜单").tap();
  const alternate = exact(page, ctx.member.info.email);
  await alternate.waitFor();
  await capture(page, "mobile-accounts");
  await alternate.tap();
  await page.waitForFunction(
    (uid) => JSON.parse(localStorage.getItem("cloudreve_session")).current === uid,
    ctx.member.session.user.id,
  );
  await navigate(ctx, page, "/settings?tab=security");
  await button(page, "最近登录").tap();
  await exact(dialog(page), "密码登录").first().waitFor();
  await capture(page, "mobile-switched-account");
}

async function expiredAccount(ctx, page) {
  await navigate(ctx, page, "/home");
  await button(page, "账号菜单").tap();
  await exact(page, "未登录").waitFor();
  await capture(page, "expired-account");
  await exact(page, ctx.member.info.email).tap();
  await page.waitForURL(/\/session\?add/);
  const email = page.getByLabel("电子邮箱", { exact: true });
  await email.waitFor();
  assert.equal(await email.inputValue(), ctx.member.info.email);
  await email.press("Enter");
  const password = page.getByLabel("密码", { exact: true });
  await password.fill(ctx.member.info.password);
  await password.press("Enter");
  await page.waitForURL("**/home**");
  await button(page, "账号菜单").tap();
  await exact(page, "退出登录").tap();
  await exact(page, "选择要使用的账号").waitFor();
  await exact(page, "未登录").waitFor();
  await capture(page, "signed-out-chooser");
  const cleared = await page.evaluate((uid) => {
    const state = JSON.parse(localStorage.getItem("cloudreve_session"));
    const saved = state.sessions[uid];
    return !state.current && saved?.signedOut && !saved.token.access_token && !saved.token.refresh_token;
  }, ctx.member.session.user.id);
  assert.equal(cleared, true, "Sign-out must discard both tokens");
  await exact(page, ctx.admin.info.email).tap();
  await page.waitForURL("**/home**");
  await exact(page, ctx.directory).first().waitFor();
}

async function englishCompact(ctx, page) {
  await navigate(ctx, page, "/home");
  await button(page, "Account menu").tap();
  await exact(page, ctx.member.info.email).waitFor();
  await capture(page, "en-accounts");
  await page.keyboard.press("Escape");
  await exact(page, ctx.directory).last().click({ button: "right" });
  await exact(page, "Share").click();
  const modal = dialog(page);
  await exact(modal, "General access").waitFor();
  await capture(page, "en-access");
  await exact(modal, "Anonymous visitors").tap();
  await page.getByRole("checkbox", { name: "Create", exact: true }).check();
  await capture(page, "en-permissions");
  await page.keyboard.press("Escape");
  await button(modal, "Share settings").tap();
  await modal.getByRole("checkbox", { name: "Require payment" }).check();
  await modal.getByRole("spinbutton", { name: "Price in points" }).fill("25");
  await exact(modal, "You receive 9 points per purchase.").waitFor();
  await capture(page, "en-share-price");
  await button(modal, "Cancel").tap();
  await navigate(ctx, page, "/settings?tab=security");
  await button(page, "Recent sign-ins").tap();
  await exact(modal, "Recent sign-ins").waitFor();
  await capture(page, "en-logins");
}

async function defaultShortcuts(ctx, page) {
  await navigate(ctx, page, "/admin/settings?tab=userSession");
  const search = page.getByPlaceholder(/^搜索分享 ID/);
  await search.fill("1");
  await page.getByRole("option", { name: ctx.directory + " #1", exact: true }).click();
  await capture(page, "default-shortcuts");
  await saveSettings(page);
  const user = await ctx.open(375, 812);
  try {
    await navigate(ctx, user, "/session/signup");
    const email = "newuser@example.org";
    const password = randomBytes(16).toString("hex");
    await user.getByLabel("电子邮箱", { exact: true }).fill(email);
    await user.getByLabel("密码", { exact: true }).fill(password);
    await user.getByLabel("重复密码", { exact: true }).fill(password);
    await button(user, "注册").tap();
    await user.waitForURL(/\/session\?phase=email/);
    await user.getByLabel("电子邮箱", { exact: true }).press("Enter");
    const field = user.getByLabel("密码", { exact: true });
    await field.fill(password);
    await field.press("Enter");
    await exact(user, ctx.directory).last().waitFor();
    await capture(user, "new-account-shortcut");
  } finally {
    await user.context().close();
    await ctx.asAdmin("/admin/settings", { settings: { default_symbolics: "[]" } }, "PATCH");
  }
}

export async function testUI(ctx, subset) {
  const { admin, member } = ctx;
  const expired = structuredClone(member);
  expired.session.token.refresh_expires = new Date(Date.now() - 60000).toISOString();
  const scenarios = [
    ["share", ownerShare, [admin]],
    ["access", ownerAccess, [admin]],
    ["policy", policy, [admin], 375],
    ["lowbalance", insufficientBalance, [member], 375],
    ["payment", payment, [member]],
    ["guestpayment", guestPayment, [], 375],
    ["protected-share", protectedShare, [admin]],
    ["collaboration", collaboration, [member]],
    ["picker-create", createInPicker, [member]],
    ["settings", settings, [admin], 375],
    ["desktop-oidc", desktopOidc, [admin]],
    ["resolve", resolveReport, [admin]],
    ["group", groupSettings, [admin]],
    ["balance", loadBalance, [admin]],
    ["guestwrite", guestWrite, []],
    ["transfer", transfer, [admin]],
    ["quota", quota, [admin]],
    ["readonly", readOnly, [member]],
    ["revoke-access", revokeAccess, [member]],
    ["child-access", childAccess, [member]],
    ["mobile", smallShare, [admin], 320],
    ["dark", darkMode, [admin]],
    ["signin", signIn, []],
    ["reset", resetForm, [], 375],
    ["logins", recentLogins, [admin], 375],
    ["report", report, [member]],
    ["report-recovery", reportRecovery, [], 375],
    ["profile", (ctx, page) => report(ctx, page, true), [], 375],
    ["activity", activity, [admin]],
    ["events", events, [admin], 375],
    ["translation-upgrade", translationUpgrade, [admin]],
    ["audit-table", auditTable, [admin], 1360, "en-US"],
    ["report-table", reportTable, [admin], 1360, "en-US"],
    ["audit-settings", auditSettings, [admin], 375],
    ["mobile-accounts", mobileAccounts, [admin, member], 375],
    ["english-compact", englishCompact, [admin, member], 375, "en-US"],
    ["default-shortcuts", defaultShortcuts, [admin]],
    ["accounts", accounts, [admin, member]],
    ["expired-account", expiredAccount, [admin, expired], 375],
  ];
  const failures = [];
  const results = [];
  const selected = subset ? new Set(subset.split(",")) : undefined;
  for (const name of selected ?? [])
    assert(
      scenarios.some(([key]) => key === name),
      "Unknown scenario " + name,
    );
  for (const [name, run, accounts, width = 1360, locale = "zh-CN"] of scenarios) {
    if (selected && !selected.has(name)) continue;
    const started = performance.now();
    const page = await ctx.open(width, width === 1360 ? 910 : 812, accounts, locale);
    page.setDefaultTimeout(25000);
    const issues = [];
    page.on("pageerror", (err) => issues.push(err.message.slice(0, 120)));
    try {
      console.log("checking", name);
      await run(ctx, page);
      assert.deepEqual(issues, [], name + " browser errors");
      console.log("passed", name);
    } catch (err) {
      await screenshot(page, "error-" + name).catch(() => {});
      console.error(
        "failed",
        name,
        err.message.slice(0, 320),
        err.stack
          .split("\n")
          .filter((l) => l.includes("interactions.mjs"))
          .slice(0, 3),
      );
      failures.push(name);
    } finally {
      results.push({
        name,
        locale,
        passed: !failures.includes(name),
        viewport: page.viewportSize(),
        durationMs: Math.round(performance.now() - started),
      });
      await page.context().close();
    }
  }
  await writeReport("flows", results);
  assert.deepEqual(failures, [], "failed browser scenarios");
}
