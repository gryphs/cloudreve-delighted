import assert from "node:assert/strict";
import { button, capture, dialog, exact, fileEntry, navigate, ok } from "./actions.mjs";

const workspace = "/file/workspace";
const storage = workspace + "/storage";
const tab = (page, name) => page.getByRole("tab", { name, exact: true });

export async function inspectStorage(ctx, page) {
  const name = "往年预算.txt";
  const large = "现行报表.txt";
  const root = "cloudreve://my/空间核查";
  const uri = root + "/" + name;
  await ctx.asAdmin("/file/create", { uri: root, type: "folder" });
  await ctx.upload(uri, "v".repeat(8192));
  await ctx.reviseFile(uri, "now");
  await ctx.upload(root + "/" + large, "f".repeat(4096));
  const source = await ctx.asAdmin("/file/info?" + new URLSearchParams({ uri }));
  const counts = { analysis: 0, versions: 0 };
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.pathname === "/api/v4" + storage) counts.analysis++;
    if (url.pathname === "/api/v4" + workspace && url.searchParams.get("view") === "versions") counts.versions++;
  });
  await navigate(ctx, page, "/home");
  const entry = page.getByRole("link", { name: "存储空间", exact: true });
  await entry.waitFor();
  const [results] = await Promise.all([ok(page, workspace, "GET"), entry.click()]);
  assert.equal(new URL(page.url()).searchParams.get("tab"), "storage");
  const names = results.files.map((file) => file.name);
  assert(names.indexOf(large) >= 0 && names.indexOf(large) < names.indexOf(name));
  await exact(page, large).waitFor();
  assert.deepEqual(counts, { analysis: 0, versions: 0 });
  const [breakdown] = await Promise.all([ok(page, storage, "GET"), button(page, "分析用量").click()]);
  assert(breakdown.current_bytes >= 4099 && breakdown.history_bytes >= 8192);
  await exact(page, "附属内容").waitFor();
  await capture(page, "storage-summary");
  await Promise.all([ok(page, workspace, "GET"), tab(page, "历史版本").click()]);
  const versions = button(page, "管理版本 " + name);
  await versions.waitFor();
  assert.equal(await exact(page, large).count(), 0);
  await capture(page, "storage-versions");
  const renamed = "预算 #2.txt";
  await ctx.asAdmin("/file/rename", { uri, new_name: renamed });
  await ctx.asAdmin("/file/create", { uri, type: "file" });
  await Promise.all([ok(page, workspace + "/" + source.id, "GET"), versions.click()]);
  await dialog(page).getByRole("heading", { name: `管理版本 · ${renamed}` }).waitFor();
  await dialog(page).locator("tbody tr").nth(1).waitFor();
  await fileEntry(page, renamed).waitFor();
  await capture(page, "storage-manage");
  const active = page.locator("tbody tr.Mui-selected").filter({ has: exact(page, "当前版本") });
  const previous = page.locator("tbody tr:not(.Mui-selected) button[data-version-action]");
  await previous.click();
  const [changed] = await Promise.all([
    page.waitForRequest((req) => new URL(req.url()).pathname === "/api/v4/file/version/current"),
    ok(page, "/file/version/current", "POST"),
    exact(page, "设为当前版本").click(),
  ]);
  assert.equal(changed.postDataJSON().file_id, source.id);
  await active.filter({ hasText: "8.0 KB" }).waitFor();
  await previous.click();
  await page.getByRole("menuitem", { name: "删除", exact: true }).click();
  const [removed] = await Promise.all([
    page.waitForRequest((req) => new URL(req.url()).pathname === "/api/v4/file/version" && req.method() === "DELETE"),
    ok(page, "/file/version", "DELETE"),
    button(dialog(page), "确定").click(),
  ]);
  assert.equal(removed.postDataJSON().file_id, source.id);
  await previous.waitFor({ state: "detached" });
  const updated = await ctx.asAdmin(
    "/file/info?" + new URLSearchParams({ uri: root + "/" + encodeURIComponent(renamed), extended: true }),
  );
  assert.equal(updated.id, source.id);
  assert.equal(updated.size, 8192);
  assert.equal(updated.primary_entity, changed.postDataJSON().version);
  // The file can acquire a thumbnail while the version dialog is open.
  // Check precisely which content version remains, independent of previews.
  const entities = updated.extended_info.entities;
  assert(!entities.some((entity) => entity.id === removed.postDataJSON().version));
  assert.deepEqual(entities.filter((entity) => entity.type === 0).map((entity) => entity.id), [updated.primary_entity]);
  assert.equal((await ctx.asAdmin("/file/info?" + new URLSearchParams({ uri }))).size, 0);
  const phone = await ctx.open(360, 800, [ctx.admin]);
  const issues = [];
  phone.on("pageerror", (e) => issues.push(e.message));
  try {
    await navigate(ctx, phone, "/settings?tab=storage");
    await exact(phone, large).waitFor();
    const search = phone.getByRole("textbox", { name: "按名称筛选" });
    await Promise.all([ok(phone, workspace, "GET"), search.fill("现行报表")]);
    await exact(phone, renamed).waitFor({ state: "hidden" });
    await exact(phone, large).waitFor();
    await capture(phone, "storage-mobile");
    await phone.getByRole("link", { name: "回收站", exact: true }).click();
    await phone.waitForURL((url) => url.searchParams.get("path")?.startsWith("cloudreve://trash"));
    assert.deepEqual(issues, []);
  } finally {
    await phone.context().close();
  }
}
