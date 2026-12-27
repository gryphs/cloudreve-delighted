import assert from "node:assert/strict";
import { button, capture, dialog, exact, fileEntry, navigate, ok } from "./actions.mjs";

const workspace = "/file/workspace";

export async function personalWorkspace(ctx, page) {
  const name = "季度审阅";
  const uri = "cloudreve://my/" + name;
  const folder = await ctx.asAdmin("/file/create", { uri, type: "folder" });
  await ctx.asAdmin("/file/create", { uri: uri + "/核对材料", type: "folder" });
  await ctx.asAdmin(workspace + "/recent", undefined, "DELETE");
  await navigate(ctx, page, "/home");
  const entry = fileEntry(page, name);
  await entry.click({ button: "right" });
  await Promise.all([ok(page, workspace, "PATCH"), exact(page, "添加星标").click()]);
  const recent = async () => (await ctx.asAdmin(workspace + "?view=recent")).files;
  assert.deepEqual(await recent(), [], "Listing and starring must not count as opening a folder");
  await Promise.all([ok(page, workspace, "PATCH"), entry.dblclick()]);
  await fileEntry(page, "核对材料").waitFor();
  assert.deepEqual((await recent()).map((f) => f.id), [folder.id]);

  // Check a separate device with no directory cache or cookies.
  const phone = await ctx.open(360, 800, [ctx.admin], "en-US");
  const issues = [];
  phone.on("pageerror", (e) => issues.push(e.message));
  try {
    let failed = false;
    await phone.route("**/api/v4/file/workspace?*", (route) => {
      if (failed) return route.continue();
      failed = true;
      return route.fulfill({ json: { code: 500, msg: "Offline" } });
    });
    await navigate(ctx, phone, "/workspace");
    const panel = phone.getByRole("tabpanel");
    await button(panel, "Retry").click();
    await exact(panel, name).waitFor();
    await phone.getByRole("tab", { name: "Starred" }).click();
    await exact(panel, name).waitFor();
    await capture(phone, "workspace-mobile");

    // The old path now belongs to another folder. Opening the displayed
    // result must still reach the original folder, using its current name.
    const renamed = "预算 #1 + 100%";
    await ctx.asAdmin("/file/rename", { uri, new_name: renamed });
    await ctx.asAdmin("/file/create", { uri, type: "folder" });
    await Promise.all([
      ok(phone, workspace + "/" + folder.id, "GET"),
      ok(phone, workspace, "PATCH"),
      exact(panel, name).click(),
    ]);
    await fileEntry(phone, "核对材料").waitFor();
    assert.deepEqual(issues, []);
  } finally {
    await phone.context().close();
  }

  await navigate(ctx, page, "/workspace");
  const panel = page.getByRole("tabpanel");
  await exact(panel, "预算 #1 + 100%").waitFor();
  await button(panel, "清空最近使用").click();
  await Promise.all([ok(page, workspace + "/recent", "DELETE"), button(dialog(page), "确定").click()]);
  assert.deepEqual(await recent(), []);
  await page.getByRole("tab", { name: "星标" }).click();
  await exact(panel, "预算 #1 + 100%").waitFor();
  await capture(page, "workspace-desktop");
  await Promise.all([ok(page, workspace, "PATCH"), button(panel, "取消星标 预算 #1 + 100%").click()]);
  await exact(panel, "预算 #1 + 100%").waitFor({ state: "hidden" });
  assert.deepEqual((await ctx.asAdmin(workspace + "?view=starred")).files, []);
}
