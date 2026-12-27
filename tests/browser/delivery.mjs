import assert from "node:assert/strict";
import { button, exact, fileEntry, navigate } from "./actions.mjs";
import { report, withFixture } from "./fixture.mjs";

// Keep cold-page transfer and service worker installation separate. Scripts
// used on the first page can also be present in the worker's precache.
async function firstVisit(ctx, width) {
  const page = await ctx.open(width, width === 375 ? 812 : 900, [ctx.admin]);
  try {
    await navigate(ctx, page, "/home");
    await fileEntry(page, ctx.directory).waitFor();
    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
    return await page.evaluate(() => {
      const scripts = performance.getEntriesByType("resource").filter((entry) => {
        const url = new URL(entry.name);
        return url.origin === location.origin && /^\/assets\/.*\.js$/.test(url.pathname);
      });
      return {
        width: innerWidth,
        count: scripts.length,
        transfer: scripts.reduce((size, entry) => size + entry.transferSize, 0),
        decoded: scripts.reduce((size, entry) => size + entry.decodedBodySize, 0),
      };
    });
  } finally {
    await page.context().close();
  }
}

async function storage(page) {
  const metrics = await page.evaluate(async () => {
    const result = { count: 0, bytes: 0, unsafe: 0 };
    for (const key of await caches.keys()) {
      const cache = await caches.open(key);
      for (const request of await cache.keys()) {
        const url = new URL(request.url);
        // Never read bodies or log URLs from an unexpected cache entry.
        const asset = /^\/(?:assets\/|locales\/|(?:index\.html|pdfviewer\.html|service-worker\.js)$)/;
        if (url.origin !== location.origin || !asset.test(url.pathname)) {
          result.unsafe++;
          continue;
        }
        const response = await cache.match(request);
        result.bytes += (await response.arrayBuffer()).byteLength;
        result.count++;
      }
    }
    return result;
  });
  assert.equal(metrics.unsafe, 0, "Service worker cache includes a URL outside the static asset list");
  assert(metrics.bytes > 0, "Empty service worker cache");
  return metrics;
}

async function install(ctx) {
  const page = await ctx.open(1360, 900, [ctx.admin], "zh-CN", { allowWorker: true });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await navigate(ctx, page, "/home");
    await fileEntry(page, ctx.directory).waitFor();
    await page.evaluate(async () => {
      let timeout;
      try {
        await Promise.race([
          navigator.serviceWorker.ready,
          new Promise((_, reject) => {
            timeout = setTimeout(() => reject(new Error("Service worker installation timed out")), 60000);
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
    });
    const initial = await storage(page);
    await page.reload();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await fileEntry(page, ctx.directory).waitFor();
    const name = "查看器.txt";
    await ctx.asAdmin("/file/create", { uri: ctx.uri + "/" + name, type: "file" });
    await navigate(ctx, page, ctx.shared);
    await fileEntry(page, name).waitFor();
    for (let attempt = 0; attempt < 2; attempt++) {
      await fileEntry(page, name).dblclick();
      await button(page, "Monaco 代码编辑器").click();
      await exact(page, "仅一次").click();
      await page.locator(".monaco-editor .view-lines").first().waitFor({ timeout: 25000 });
      await page.reload();
      await fileEntry(page, name).waitFor();
    }
    assert.deepEqual(errors, []);
    return { initial, afterViewer: await storage(page) };
  } finally {
    await page.context().close();
  }
}

await withFixture(async (ctx) => {
  const scripts = [];
  for (const width of [1360, 1360, 375]) scripts.push(await firstVisit(ctx, width));
  console.log("First visits", scripts);
  const cache = await install(ctx);
  console.log("Service worker cache", cache);
  await report("delivery", { scripts, cache });
});
