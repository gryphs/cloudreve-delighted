import assert from "node:assert/strict";
import { button, capture, dialog, fileEntry, navigate } from "./actions.mjs";

export async function searchFiles(ctx, page) {
  const name = "项目检索";
  const uri = "cloudreve://my/" + name;
  await ctx.asAdmin("/file/create", { uri, type: "folder" });
  const create = (name, root = uri, type = "file") => ctx.asAdmin("/file/create", { uri: root + "/" + name, type });
  await create("检索预算.txt");
  await create("检索预算.png");
  await create("检索结算.txt");
  await create("子目录", uri, "folder");
  await create("检索预算.pdf", uri + "/子目录");
  await create("检索预算.csv", "cloudreve://my");
  const keyword = "检索预算";
  const choose = async (label, value, target = page) => {
    await target.getByRole("combobox", { name: label }).click();
    await target.getByRole("option", { name: value, exact: typeof value === "string" }).click();
  };
  await navigate(ctx, page, "/home");
  await fileEntry(page, name).dblclick();
  await fileEntry(page, keyword + ".png").waitFor();
  await page.keyboard.press("/");
  const search = page.getByRole("textbox", { name: "搜索文件" });
  await search.fill(keyword);
  await search.dispatchEvent("compositionstart");
  await search.press("Enter");
  assert(await search.isVisible(), "Pressing Enter during IME composition must not submit the form");
  await search.dispatchEvent("compositionend");
  await choose("搜索位置", /当前文件夹/);
  await choose("类别", "文档");
  await choose("修改时间", "最近 7 天");
  await capture(page, "search-filters");
  await button(dialog(page), "高级搜索").click();
  await button(dialog(page), "返回").waitFor();
  await capture(page, "search-advanced");
  await button(dialog(page), "返回").click();
  assert.equal(await search.inputValue(), keyword);
  await search.press("Enter");
  await fileEntry(page, keyword + ".pdf").waitFor();
  await fileEntry(page, keyword + ".txt").waitFor();
  assert.equal(await fileEntry(page, keyword + ".png").count(), 0);
  assert.equal(await fileEntry(page, keyword + ".csv").count(), 0);
  assert.equal(await fileEntry(page, "检索结算.txt").count(), 0);
  const original = new URL(page.url());
  const query = new URL(original.searchParams.get("path")).searchParams;
  assert.equal(query.get("category"), "document");
  assert.equal(query.get("name"), keyword);
  assert(query.has("updated_gte"));
  await capture(page, "search-results");
  await page.reload({ waitUntil: "domcontentloaded" });
  await button(page, "移除筛选 · 文档").click();
  await fileEntry(page, keyword + ".png").waitFor();
  await fileEntry(page, keyword + ".pdf").waitFor();
  assert.equal(await fileEntry(page, "检索结算.txt").count(), 0);
  await button(page, "清除筛选").click();
  await fileEntry(page, "检索结算.txt").waitFor();
  assert.equal(await fileEntry(page, keyword + ".pdf").count(), 0);
  const phone = await ctx.open(360, 800, [ctx.admin]);
  const issues = [];
  phone.on("pageerror", (e) => issues.push(e.message));
  try {
    await navigate(ctx, phone, original.pathname + original.search);
    await fileEntry(phone, keyword + ".pdf").waitFor();
    await button(phone, "搜索文件").click();
    const mobileSearch = phone.getByRole("textbox", { name: "搜索文件" });
    assert.equal(await mobileSearch.inputValue(), keyword);
    await mobileSearch.clear();
    await choose("类别", "图片", phone);
    await capture(phone, "search-mobile");
    await button(dialog(phone), "搜索").click();
    await fileEntry(phone, keyword + ".png").waitFor();
    assert.equal(await fileEntry(phone, keyword + ".txt").count(), 0);
    assert.deepEqual(issues, []);
  } finally {
    await phone.context().close();
  }
}
