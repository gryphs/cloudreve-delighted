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

export async function receivedShares(ctx, page) {
  const name = "定向审阅";
  const uri = "cloudreve://my/" + name;
  await ctx.asAdmin("/file/create", { uri, type: "folder" });
  await ctx.asAdmin("/file/create", { uri: uri + "/核对材料", type: "folder" });
  await navigate(ctx, page, "/home");
  await fileEntry(page, name).click({ button: "right" });
  await exact(page, "分享").click();
  const modal = dialog(page);
  await modal.getByRole("combobox").fill(ctx.member.info.email);
  await page.getByRole("option", { name: ctx.member.session.user.nickname, exact: true }).click();
  await button(modal, "仅限指定用户和组").click();
  await exact(modal, "只有获准的用户和组可以查看，并可在工作台找到此分享。").waitFor();
  await capture(page, "restrict-link");
  const [url] = await Promise.all([ok(page, "/share", "PUT"), button(modal, "确定").click()]);
  const [, , id] = new URL(url).pathname.split("/");
  const info = await ctx.asAdmin("/share/info/" + id);
  assert.equal(info.access[ctx.member.session.user.id], 1);
  assert(!info.access.everyone && !info.access.guest);
  const protectedName = "仅限口令项目";
  const hidden = { uri: "cloudreve://my/" + protectedName };
  await ctx.asAdmin("/file/create", { ...hidden, type: "folder" });
  await ctx.asAdmin("/share", { ...hidden, is_private: true, access: info.access }, "PUT");

  const recipient = await ctx.open(375, 812, [ctx.member]);
  const issues = [];
  recipient.on("pageerror", (e) => issues.push(e.message));
  try {
    await navigate(ctx, recipient, "/home?path=cloudreve%3A%2F%2Fshared_with_me");
    await exact(recipient, "收到的分享").first().click();
    const panel = recipient.getByRole("tabpanel");
    await exact(panel, name).waitFor();
    await exact(panel, "受密码保护的分享").waitFor();
    assert(!(await panel.innerText()).includes(protectedName));
    assert.equal((await ctx.asAdmin("/share/info/" + id)).visited, info.visited);
    await capture(recipient, "received-shares");
    await panel.getByRole("link").filter({ hasText: name }).press("Enter");
    await fileEntry(recipient, "核对材料").waitFor();
    await ctx.asAdmin("/share/" + id, { uri, access: { [ctx.member.session.user.id]: 0 } });
    const [list] = await Promise.all([
      ok(recipient, "/share/received", "GET"),
      navigate(ctx, recipient, "/workspace?view=shared"),
    ]);
    assert(!list.shares.some((share) => share.id === id));
    await panel.waitFor();
    assert.equal(await exact(panel, name).count(), 0);
    assert.deepEqual(issues, []);
  } finally {
    await recipient.context().close();
  }
}
