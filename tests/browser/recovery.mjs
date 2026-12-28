import assert from "node:assert/strict";
import { button, capture, dialog, exact, fileEntry, navigate, ok } from "./actions.mjs";
import { screenshot } from "./fixture.mjs";

async function askDelete(page, name) {
  await fileEntry(page, name).click({ button: "right" });
  await exact(page, "删除").click();
  await dialog(page).getByRole("heading").filter({ hasText: name }).waitFor();
}

export async function recoverDeleted(ctx, page) {
  const name = "误删的预算.txt";
  const other = "预备删除.txt";
  const uri = "cloudreve://my/" + name;
  await ctx.upload(uri, "the original");
  const source = await ctx.asAdmin("/file/info?" + new URLSearchParams({ uri }));
  await ctx.upload("cloudreve://my/" + other, "spare");
  await navigate(ctx, page, "/home");
  const modal = dialog(page);
  const advanced = exact(modal, "高级选项");
  const permanent = exact(modal, "彻底删除文件");
  const unlink = exact(modal, "保留物理文件");
  await askDelete(page, other);
  await advanced.click();
  await permanent.click();
  await unlink.click();
  await button(modal, "取消").click();
  await modal.waitFor({ state: "hidden" });
  await askDelete(page, name);
  assert.match(await modal.innerText(), /移至回收站/);
  assert.equal(await modal.locator("input:checked").count(), 0, "Permanent deletion carried over from cancelled dialog");
  await advanced.click();
  await permanent.click();
  await unlink.click();
  await permanent.click();
  assert.equal(await modal.locator("input:checked").count(), 0, "Unlink remained selected after disabling permanent delete");
  await capture(page, "delete-confirm");
  const [removed] = await Promise.all([ok(page, "/file", "DELETE"), button(modal, "确定").click()]);
  assert.equal(removed.trashed.length, 1);
  assert.equal(removed.trashed[0].id, source.id);
  await fileEntry(page, name).waitFor({ state: "hidden" });
  const undo = button(page, "撤销");
  await undo.waitFor();
  await capture(page, "delete-undo");
  const [restored] = await Promise.all([ok(page, "/file/restore", "POST"), undo.click()]);
  assert.deepEqual(restored.restored, [removed.trashed[0].path]);
  await fileEntry(page, name).waitFor();
  await fileEntry(page, other).waitFor();
  const current = await ctx.asAdmin("/file/info?" + new URLSearchParams({ uri }));
  assert.equal(current.id, source.id);

  // Another device replaces the selected entry while confirmation is open.
  await askDelete(page, name);
  await ctx.asAdmin("/file/rename", { uri, new_name: "已归档的预算.txt" });
  await ctx.upload(uri, "replacement");
  const replacement = await ctx.asAdmin("/file/info?" + new URLSearchParams({ uri }));
  const [rejected] = await Promise.all([
    page.waitForResponse((response) =>
      new URL(response.url()).pathname === "/api/v4/file" && response.request().method() === "DELETE"),
    button(modal, "确定").click(),
  ]);
  assert.deepEqual(rejected.request().postDataJSON().file_ids, [source.id]);
  assert.notEqual((await rejected.json()).code, 0);
  await modal.waitFor({ state: "hidden" });
  assert.equal(await undo.count(), 0);
  assert.equal((await ctx.asAdmin("/file/info?" + new URLSearchParams({ uri }))).id, replacement.id);
}

export async function restoreElsewhere(ctx, page) {
  const name = "同名报表.txt";
  const uri = "cloudreve://my/" + name;
  const alternative = "已核对";
  const dst = "cloudreve://my/" + alternative;
  await ctx.asAdmin("/file/create", { uri: dst, type: "folder" });
  await ctx.upload(uri, "original content");
  const [entry] = (await ctx.asAdmin("/file", { uris: [uri], report: true }, "DELETE")).trashed;
  await ctx.upload(uri, "new content");
  const info = (target) => ctx.asAdmin("/file/info?" + new URLSearchParams({ uri: target }));
  const replacement = await info(uri);
  await navigate(ctx, page, "/home?path=cloudreve%3A%2F%2Ftrash");
  await exact(page, name).click({ button: "right" });
  await exact(page, "恢复到").waitFor();
  const [conflict] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v4/file/restore"),
    page.getByRole("menuitem", { name: "还原", exact: true }).click(),
  ]);
  assert.equal((await conflict.json()).code, 40081);
  // The trash table scrolls horizontally. Its original location column can
  // be off-screen, but all recovery actions must fit without scrolling.
  const notice = page.locator("[aria-busy=false]").filter({ has: button(page, "查看回收站") }).last();
  await button(notice, "恢复到").hover();
  for (const action of ["还原", "恢复到", "查看回收站", "详情"]) {
    const box = await button(notice, action).boundingBox();
    const { width, height } = page.viewportSize();
    assert(box && box.x >= 0 && box.x + box.width <= width && box.y + box.height <= height, action);
  }
  await screenshot(page, "flow-restore-conflict-mobile");
  await button(notice, "恢复到").click();
  const picker = dialog(page);
  await exact(picker, "恢复到").waitFor();
  await exact(picker, alternative).first().waitFor();
  await button(picker, "关闭").click();
  await picker.waitFor({ state: "hidden" });
  assert.equal((await info(uri)).id, replacement.id);
  await button(notice, "恢复到").click();
  await exact(picker, alternative).first().click();
  await capture(page, "restore-folder-mobile");
  const [receipt] = await Promise.all([
    ok(page, "/file/restore", "POST"),
    button(picker, "确定").click(),
  ]);
  assert.deepEqual(receipt.restored, [entry.path]);
  await exact(page, name).waitFor({ state: "hidden" });
  assert.equal((await info(dst + "/" + name)).id, entry.id);
  assert.equal((await info(uri)).id, replacement.id);
}
