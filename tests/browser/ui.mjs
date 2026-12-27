import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { report, screenshot, withFixture } from "./fixture.mjs";
import { testUI } from "./interactions.mjs";

const pages = [
  "/home",
  "/workspace",
  "/workspace?view=starred",
  "/workspace?view=shared",
  "/workspace?view=reviews",
  "/home?path=cloudreve%3A%2F%2Ftrash",
  "/home?path=cloudreve%3A%2F%2Fshared_with_me",
  "/shares",
  "/connect",
  "/tasks",
  "/downloads",
  "/settings",
  "/settings?tab=security",
  "/settings?tab=preference",
  "/settings?tab=storage",
  "/settings?tab=legacy",
  "/admin/home",
  "/admin/policy",
  "/admin/policy/1",
  "/admin/policy/2",
  "/admin/group",
  "/admin/group/1",
  "/admin/group/2",
  "/admin/group/3",
  "/admin/node",
  "/admin/node/1",
  "/admin/user",
  "/admin/file",
  "/admin/blob",
  "/admin/event",
  "/admin/abuse",
  "/admin/share",
  "/admin/task",
  "/admin/oauth",
  "/admin/oauth/new",
  "/admin/filesystem",
  ...[
    "siteInformation",
    "userSession",
    "captcha",
    "email",
    "queue",
    "mediaProcessing",
    "appearance",
    "events",
    "server",
  ].map((tab) => "/admin/settings?tab=" + tab),
];

async function layout(page) {
  return page.evaluate(() => {
    const body = document.body.innerText.trim();
    const prompts = navigator.language.startsWith("en")
      ? Array.from(document.querySelectorAll("input[placeholder],textarea[placeholder]"))
          .filter((node) => node.getClientRects().length && /\p{Script=Han}/u.test(node.placeholder))
          .map((node) => node.placeholder)
      : [];
    const wide = Array.from(
      document.querySelectorAll(".MuiDialog-paper,.MuiPopover-paper,.MuiDialogActions-root,.MuiButtonGroup-root"),
    )
      .filter((e) => {
        const rect = e.getBoundingClientRect();
        return rect.width && (rect.left < -2 || rect.right > innerWidth + 2);
      })
      .map((e) => e.classList[0]);
    const clipped = Array.from(
      document.querySelectorAll(
        ".MuiButton-root,.MuiInputLabel-root,.MuiChip-label,.MuiFormControlLabel-label,h1,h2,h3,h4,h5,h6",
      ),
    )
      .filter((e) => {
        if (!e.clientWidth || e.scrollWidth <= e.clientWidth + 2) return false;
        const s = getComputedStyle(e);
        return s.textOverflow !== "ellipsis" && !["auto", "scroll"].includes(s.overflowX);
      })
      .map((e) => e.textContent?.slice(0, 40));
    return {
      extraWidth: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - innerWidth,
      wide,
      clipped,
      unresolved: [
        ...(body.match(/\b(?:delighted|application|dashboard|audit|fileManager|settings|vas|workspace|discussion|searchFilters)[.:][a-zA-Z]+/g) || []),
        ...prompts,
      ],
      empty: body.length === 0,
      error: body.match(
        /页面不存在|应用程序出错|发生意外错误|页面渲染出现错误|Page not found|Error rendering page|Cannot read properties|Unexpected Application Error|\bCloudreve Pro\b|\bPro\b/,
      )?.[0],
      title: document.title,
    };
  });
}
async function inspect(ctx) {
  const results = [];
  const profile = "/profile/" + ctx.member.session.user.id;
  const tablet = [
    "/home",
    "/workspace",
    "/shares",
    "/settings?tab=security",
    "/admin/policy",
    "/admin/group/1",
    "/admin/settings?tab=userSession",
    "/admin/settings?tab=events",
    "/admin/event",
    "/admin/abuse",
    profile,
  ];
  const guest = ["/session", "/session/signup", "/session/reset", ctx.shared, profile];
  for (const [width, height, locale, accounts, paths] of [
    [1360, 910, "zh-CN", [ctx.admin, ctx.member], [...pages, profile]],
    [375, 812, "zh-CN", [ctx.admin, ctx.member], [...pages, profile]],
    [820, 1080, "en-US", [ctx.admin], tablet],
    [1360, 910, "zh-CN", [], guest],
    [375, 812, "zh-CN", [], guest],
  ]) {
    const page = await ctx.open(width, height, accounts, locale);
    const issues = [];
    page.on("pageerror", (e) => issues.push(e.message.slice(0, 130)));
    page.on("response", (r) => {
      const path = new URL(r.url()).pathname;
      if (r.status() >= 400 && !path.includes("/user/avatar/")) issues.push(r.status() + " " + path.slice(0, 80));
    });
    for (const path of paths) {
      const label =
        path === profile ? "profile" : path === ctx.shared ? "shared" : path.slice(1).replace(/[^a-z0-9]/gi, "-");
      const name = width + "-" + (accounts.length ? "" : "guest-") + label;
      issues.length = 0;
      try {
        await page.goto(ctx.origin + path, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(() => document.querySelector("#root")?.innerText.trim().length > 0);
        await page.waitForLoadState("networkidle", { timeout: 3500 }).catch(() => {});
        await delay(300);
        if (path === "/settings?tab=storage") {
          await page.getByRole("tab", { name: "存储空间", selected: true }).waitFor();
          const quota = page.getByRole("progressbar", { name: "容量配额" });
          await quota.waitFor();
          assert.match(await quota.getAttribute("aria-valuetext"), /已使用.+总容量/);
          const value = await quota.getAttribute("aria-valuenow");
          assert(value?.trim() && Number(value) >= 0 && Number(value) <= 100, "Invalid quota percentage");
        }
        if (path === "/settings?tab=legacy") {
          await page.getByRole("tab", { name: "个人资料", selected: true }).waitFor();
          await page.getByText("头像", { exact: true }).first().waitFor();
        }
        const metrics = await layout(page);
        if (["/admin/event", "/admin/abuse"].includes(path) && metrics.title === "Cloudreve")
          issues.push("Missing document title");
        if (
          (path.startsWith("/admin") || path.startsWith("/workspace")) &&
          new URL(page.url()).pathname !== path.split("?")[0]
        )
          issues.push("Unexpected redirect");
        await screenshot(page, name);
        if (path === "/settings?tab=legacy") {
          if (width === 375) {
            await page.getByRole("tab", { name: "更多" }).click();
            await page.getByRole("menuitem", { name: "存储空间" }).click();
          } else {
            await page.getByRole("tab", { name: "存储空间" }).click();
          }
          await page.waitForURL((url) => url.searchParams.get("tab") === "storage");
          await page.getByRole("progressbar", { name: "容量配额" }).waitFor();
        }
        results.push({ name, ...metrics, issues: issues.slice() });
        console.log(
          name,
          metrics.title,
          metrics.error || "",
          metrics.extraWidth,
          ...metrics.wide,
          ...metrics.clipped,
          ...metrics.unresolved,
          ...issues,
        );
      } catch (err) {
        results.push({ name, error: err.message.slice(0, 100) });
        console.error(name, err.message.slice(0, 100));
      }
    }
    await page.context().close();
  }
  await report("layout", results);
  assert.deepEqual(
    results.filter(
      (r) =>
        r.error ||
        r.empty ||
        r.extraWidth > 2 ||
        r.wide.length ||
        r.clipped.length ||
        r.unresolved.length ||
        r.issues.length,
    ),
    [],
  );
}
const suite = process.argv[2] || "all";
assert(["all", "pages", "flows"].includes(suite), "Expected pages or flows");
await withFixture(async (ctx) => {
  let failure;
  if (suite !== "flows") {
    try {
      await inspect(ctx);
    } catch (err) {
      failure = err;
    }
  }
  if (suite !== "pages") await testUI(ctx, process.env.UI_CASES);
  if (failure) throw failure;
});
