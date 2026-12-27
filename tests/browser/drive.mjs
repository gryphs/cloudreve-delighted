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

async function shareWithMember(ctx, page, name, { commenter = false } = {}) {
  const uri = "cloudreve://my/" + name;
  const target = await ctx.asAdmin("/file/info?" + new URLSearchParams({ uri }));
  await navigate(ctx, page, "/home");
  await fileEntry(page, name).click({ button: "right" });
  await exact(page, "分享").click();
  const modal = dialog(page);
  await modal.getByRole("combobox").fill(ctx.member.info.email);
  await page.getByRole("option", { name: ctx.member.session.user.nickname, exact: true }).click();
  await button(modal, "仅限指定用户和组").click();
  await exact(modal, "只有获准的用户和组可以查看，并可在工作台找到此分享。").waitFor();
  if (commenter) {
    await exact(modal, ctx.member.session.user.nickname).click();
    const role = page.getByRole("menuitemradio", { name: "评论者" });
    await role.click();
    assert.equal(await role.getAttribute("aria-checked"), "true");
    await capture(page, "comment-role");
    await page.keyboard.press("Escape");
  } else {
    await capture(page, "restrict-link");
  }
  const [url, submission] = await Promise.all([
    ok(page, "/share", "PUT"),
    page.waitForRequest((req) => new URL(req.url()).pathname === "/api/v4/share" && req.method() === "PUT"),
    button(modal, "确定").click(),
  ]);
  assert.equal(submission.postDataJSON().file_id, target.id);
  const [, , id] = new URL(url).pathname.split("/");
  const info = await ctx.asAdmin("/share/info/" + id);
  assert.equal(info.access[ctx.member.session.user.id], commenter ? 17 : 1);
  assert(!info.access.everyone && !info.access.guest);
  return info;
}

export async function receivedShares(ctx, page) {
  const name = "定向审阅";
  const uri = "cloudreve://my/" + name;
  await ctx.asAdmin("/file/create", { uri, type: "folder" });
  await ctx.asAdmin("/file/create", { uri: uri + "/核对材料", type: "folder" });
  const { id, access, visited } = await shareWithMember(ctx, page, name);
  const protectedName = "仅限口令项目";
  const hidden = { uri: "cloudreve://my/" + protectedName };
  await ctx.asAdmin("/file/create", { ...hidden, type: "folder" });
  await ctx.asAdmin("/share", { ...hidden, is_private: true, access }, "PUT");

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
    assert.equal((await ctx.asAdmin("/share/info/" + id)).visited, visited);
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

export async function keepShareLimits(ctx, page) {
  const name = "download-once.txt";
  const uri = "cloudreve://my/" + name;
  await ctx.upload(uri, "single download");
  const access = { [ctx.member.session.user.id]: 1, everyone: 1 };
  const url = await ctx.asAdmin("/share", { uri, access, downloads: 1, expire: 3600 }, "PUT");
  const id = new URL(url).pathname.split("/")[2];
  const original = await ctx.asAdmin("/share/info/" + id);
  await navigate(ctx, page, "/shares");
  await exact(page, name).first().click();
  await exact(page, "编辑").click();
  const modal = dialog(page);
  await exact(modal, "编辑分享链接").waitFor();
  await button(modal, "仅限指定用户和组").click();

  // Spend the last download in another account before submitting the form.
  const { urls } = await ctx.asMember("/file/url", { uris: ["cloudreve://" + id + "@share/" + name], download: true });
  const resource = new URL(urls[0].url);
  assert.equal(resource.origin, ctx.origin);
  const response = await fetch(resource, { signal: AbortSignal.timeout(15000) });
  assert.equal(await response.text(), "single download");
  await Promise.all([ok(page, "/share/" + id, "POST"), button(modal, "确定").click()]);
  const file = await ctx.asAdmin("/file/info?" + new URLSearchParams({ uri, extended: true }));
  const link = file.extended_info.shares.find((item) => item.id === id);
  assert.equal(link.access.everyone, 0);
  assert.equal(link.expires, original.expires);
  assert.equal(link.remain_downloads, 0);
  assert.equal(link.expired, true);
  assert(!(await ctx.asMember("/share/received")).shares.some((item) => item.id === id));
}

const comments = "/file/comments";
const discussionPanel = (page) => page.getByRole("tabpanel", { name: "讨论" });

async function openDiscussion(page, file) {
  await fileEntry(page, file).click({ button: "right" });
  await exact(page, "详细信息").first().click();
  await Promise.all([ok(page, comments + "/list", "POST"), page.getByRole("tab", { name: "讨论" }).click()]);
  return discussionPanel(page);
}

export async function discuss(ctx, page) {
  const name = "跨设备评审";
  const uri = "cloudreve://my/" + name;
  const file = "审核稿.txt";
  await ctx.asAdmin("/file/create", { uri, type: "folder" });
  await ctx.asAdmin("/file/create", { uri: uri + "/" + file, type: "file" });
  const { id } = await shareWithMember(ctx, page, name, { commenter: true });

  const phone = await ctx.open(375, 812, [ctx.member]);
  const issues = [];
  phone.on("pageerror", (e) => issues.push(e.message));
  try {
    await navigate(ctx, phone, "/s/" + id);
    const shared = await openDiscussion(phone, file);
    await button(shared, "发起讨论").click();
    const input = dialog(phone).getByRole("textbox", { name: "评论内容" });
    const body = "请确认 <em>含税价</em> 与预算是否一致。";
    await input.fill(body);
    await capture(phone, "discussion-editor");
    const [note] = await Promise.all([ok(phone, comments, "PUT"), input.press("Control+Enter")]);
    assert.equal(note.scope, "shared");
    await exact(shared, body).waitFor();
    assert.equal(await shared.locator("em").count(), 0);
    await capture(phone, "discussion-reviewer");
    await button(shared, "编辑").click();
    const draft = "已核对附件，还需要确认税率。";
    await input.fill(draft);

    await navigate(ctx, page, "/home");
    await fileEntry(page, name).dblclick();
    const owner = await openDiscussion(page, file);
    await exact(owner, body).waitFor();
    assert.equal(await button(owner, "编辑").count(), 0);
    await button(owner, "回复").click();
    const reply = "已核对，含税价与预算相符。";
    await dialog(page).getByRole("textbox", { name: "评论内容" }).fill(reply);
    await Promise.all([ok(page, comments, "PUT"), button(dialog(page), "发布").click()]);
    await exact(owner, reply).waitFor();
    await capture(page, "discussion-owner");

    // Replying changed the topic revision while the author was editing.
    const [conflict] = await Promise.all([
      phone.waitForResponse((response) =>
        response.request().method() === "PATCH" && new URL(response.url()).pathname === "/api/v4" + comments),
      button(dialog(phone), "保存").click(),
    ]);
    assert.equal((await conflict.json()).code, 409);
    await button(dialog(phone), "刷新").waitFor();
    assert.equal(await input.inputValue(), draft);
    await capture(phone, "discussion-conflict");
    assert(await button(dialog(phone), "保存").isDisabled());
    await Promise.all([ok(phone, comments + "/list", "POST"), button(dialog(phone), "刷新").click()]);
    await exact(dialog(phone), body).waitFor();
    assert.equal(await input.inputValue(), draft);
    await Promise.all([ok(phone, comments, "PATCH"), button(dialog(phone), "保存").click()]);
    await exact(shared, draft).waitFor();
    await button(owner, "刷新").click();
    await exact(owner, draft).waitFor();
    await exact(owner, reply).waitFor();
    await Promise.all([ok(page, comments, "PATCH"), button(owner, "解决").click()]);
    await exact(owner, "还没有未解决的话题").waitFor();
    await button(owner, "已解决").click();
    await exact(owner, draft).waitFor();
    await Promise.all([ok(page, comments, "PATCH"), button(owner, "重新打开").click()]);
    await button(owner, "未解决").click();
    await exact(owner, draft).waitFor();
    await ctx.asAdmin("/share/" + id, { uri, access: { [ctx.member.session.user.id]: 1 } });
    await button(shared, "刷新").click();
    await shared.getByText(/失去评论权限/).waitFor();
    assert.equal(await exact(shared, draft).count(), 0);
    assert.deepEqual(issues, []);
  } finally {
    await phone.context().close();
  }
}

export async function reviewQueue(ctx, page) {
  const folder = "归档前复核";
  const root = "cloudreve://my/" + folder;
  const parent = await ctx.asAdmin("/file/create", { uri: root, type: "folder" });
  const post = (item, body) => ctx.asAdmin(comments, { uri: item.path, file_id: item.id, body }, "PUT");
  const folderNote = "请确认整个目录可以归档";
  // The target follows the first 100 entries in the default directory listing.
  for (let i = 0; i < 100; ++i) {
    await ctx.asAdmin("/file/create", { uri: root + "/record-" + i + ".txt", type: "file" });
  }
  const name = "年度核算.txt";
  const uri = root + "/" + name;
  const file = await ctx.asAdmin("/file/create", { uri, type: "file" });
  const note = "补充银行回单";
  await post(file, note);
  await post(file, "检查附件份数");
  await post(parent, folderNote);
  await navigate(ctx, page, "/workspace");
  await page.getByRole("tab", { name: "待处理" }).click();
  const panel = page.getByRole("tabpanel");
  await exact(panel, name).waitFor();
  assert.equal(await exact(panel, name).count(), 1);
  await exact(panel, "2 个未解决话题").waitFor();
  assert(!(await panel.innerText()).includes(note));
  assert.equal(new URL(page.url()).searchParams.get("view"), "reviews");
  await capture(page, "review-queue");
  const renamed = "预算 #1 + 100%.txt";
  await ctx.asAdmin("/file/rename", { uri, new_name: renamed });
  await ctx.asAdmin("/file/create", { uri, type: "file" });
  await Promise.all([
    ok(page, workspace + "/" + file.id, "GET"),
    ok(page, comments + "/list", "POST"),
    button(panel, "查看讨论 " + name).click(),
  ]);
  const discussion = discussionPanel(page);
  await exact(discussion, note).waitFor();
  await exact(discussion, "检查附件份数").waitFor();
  await capture(page, "review-off-page");

  const phone = await ctx.open(360, 800, [ctx.admin]);
  const issues = [];
  phone.on("pageerror", (e) => issues.push(e.message));
  try {
    await navigate(ctx, phone, "/workspace?view=reviews");
    const mobileList = phone.getByRole("tabpanel");
    await exact(mobileList, renamed).waitFor();
    await capture(phone, "review-queue-mobile");
    await Promise.all([
      ok(phone, workspace + "/" + parent.id, "GET"),
      ok(phone, comments + "/list", "POST"),
      button(mobileList, "查看讨论 " + folder).click(),
    ]);
    const thread = discussionPanel(phone);
    await exact(thread, folderNote).waitFor();
    await Promise.all([ok(phone, comments, "PATCH"), button(thread, "解决").click()]);
    await exact(thread, "还没有未解决的话题").waitFor();
    const [pageData] = await Promise.all([
      ok(phone, workspace, "GET"),
      navigate(ctx, phone, "/workspace?view=reviews"),
    ]);
    assert(!pageData.files.some(({ id }) => id === parent.id));
    assert.equal(pageData.files.find(({ id }) => id === file.id)?.open_threads, 2);
    assert.deepEqual(issues, []);
  } finally {
    await phone.context().close();
  }
}
