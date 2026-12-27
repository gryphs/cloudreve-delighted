import assert from "node:assert/strict";
import { screenshot, withFixture } from "./fixture.mjs";

const exact = (page, label) => page.getByText(label, { exact: true }).last();
const button = (parent, name, disabled) =>
  parent.getByRole("button", { name, exact: true, disabled });
const isWrite = (request) =>
  request.method() === "PUT" &&
  new URL(request.url()).pathname === "/api/v4/file/content";

await withFixture(
  async ({ open, admin, member, asAdmin, asMember, uri, origin, shared, upload, reviseFile }) => {
    const name = "示例说明.txt";
    const path = uri + "/" + name;
    const source = "Share the test.\nSecond line.\n";
    const read = async (target = path, account = asAdmin) => {
      const { urls } = await account("/file/url", {
        uris: [target],
        download: true,
      });
      const url = new URL(urls[0].url);
      assert.equal(url.origin, origin);
      const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
      assert.equal(response.status, 200);
      return response.text();
    };
    const setRights = (everyone) =>
      asAdmin(
        "/file/controls",
        { uri: path, access: { everyone, guest: 3 } },
        "PATCH",
      );
    const errors = [];
    const pageFor = async (accounts, width = 1360) => {
      const page = await open(width, 908, accounts);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(origin + shared);
      await exact(page, name).waitFor();
      return page;
    };
    const openText = async (page) => {
      await exact(page, name).dblclick();
      await button(page, "Monaco 代码编辑器").click();
      await exact(page, "仅一次").click();
      await page.locator(".monaco-editor .view-lines").first().waitFor();
      const dialog = page.getByRole("dialog").filter({ hasText: name });
      await dialog.waitFor();
      return dialog;
    };
    const replace = async (page, text) => {
      await page.locator(".monaco-editor .view-lines").first().click();
      await page.keyboard.press("Control+a");
      await page.keyboard.insertText(text);
      await button(page, "保存", false).waitFor();
    };
    const save = async (page, shortcut = false) => {
      const [response] = await Promise.all([
        page.waitForResponse((response) => isWrite(response.request())),
        shortcut
          ? page.keyboard.press("Control+s")
          : button(page, "保存", false).click(),
      ]);
      return (await response.json()).code;
    };

    await upload(path, source);
    assert.equal(await read(), source);
    const editor = await pageFor([member]);
    try {
      const dialog = await openText(editor);
      await button(dialog, "保存", true).waitFor();
      await button(dialog, "全屏").click();
      await editor.setViewportSize({ width: 320, height: 655 });
      const compactSave = await button(dialog, "保存").boundingBox();
      assert.ok(
        compactSave && compactSave.height <= 48,
        "Save label must fit on one line",
      );
      await screenshot(editor, "files-compact");
      await editor.setViewportSize({ width: 1360, height: 908 });
      await button(dialog, "退出全屏").click();
      await button(dialog, "设置").click();
      await exact(editor, "自动换行").click();
      await replace(editor, "协作修改已保存");
      assert.equal(await save(editor, true), 0);
      await button(dialog, "保存", true).waitFor();
      assert.equal(await read(), "协作修改已保存");
      console.log(
        "PASS editor controls, shortcut, shared version and downloaded bytes",
      );

      // Delay only the response to a real, committed write. The next edit
      // must not be marked saved when the earlier response arrives.
      await replace(editor, "正在保存的版本");
      let release;
      const pending = new Promise((resolve) => {
        release = resolve;
      });
      let notify;
      const sent = new Promise((resolve) => {
        notify = resolve;
      });
      await editor.route(
        "**/api/v4/file/content?*",
        async (route) => {
          const result = await route.fetch();
          notify();
          await pending;
          await route.fulfill({ response: result });
        },
        { times: 1 },
      );
      const firstSave = save(editor);
      try {
        await Promise.race([
          sent,
          firstSave.then(() => assert.fail("Write was not delayed")),
        ]);
        await button(dialog, "关闭", true).waitFor();
        await editor.locator(".monaco-editor .view-lines").first().click();
        await editor.keyboard.press("Control+a");
        await editor.keyboard.insertText("保存时再次编辑");
        await exact(editor, "保存时再次编辑").waitFor();
      } finally {
        release();
      }
      assert.equal(await firstSave, 0);
      await button(dialog, "保存", false).waitFor();
      assert.equal(await read(), "正在保存的版本");
      assert.equal(await save(editor), 0);
      await button(dialog, "保存", true).waitFor();
      assert.equal(await read(), "保存时再次编辑");
      console.log(
        "PASS edits made during an in-flight save remain unsaved and can be saved",
      );

      await replace(editor, "尚未提交的草稿");
      await button(dialog, "另存为").click();
      await editor.getByRole("menuitem", { name: "另存为" }).click();
      const picker = editor
        .getByRole("dialog")
        .filter({ has: editor.getByRole("textbox", { name: "文件名" }) });
      await button(picker, "关闭").click();
      await button(dialog, "保存", false).waitFor();
      assert.equal(await read(), "保存时再次编辑");
      console.log("PASS cancelling Save As keeps the unsaved draft");

      await reviseFile(path, "文件所有者的编辑");
      assert.equal(await save(editor), 40076);
      await exact(editor, "版本冲突").waitFor();
      await screenshot(editor, "files-conflict");
      await button(editor, "取消").click();
      await button(dialog, "保存", false).waitFor();
      assert.equal(await read(), "文件所有者的编辑");
      await button(dialog, "关闭").click();
      await exact(editor, "有未保存的更改，确定要关闭吗？").waitFor();
      await button(editor, "取消").click();
      await button(dialog, "保存", false).waitFor();
      console.log(
        "PASS conflict cancellation and close confirmation preserve both versions",
      );

      await setRights(1);
      const result = await save(editor);
      assert.notEqual(result, 0);
      assert.notEqual(result, 40076);
      await button(dialog, "保存", false).waitFor();
      await screenshot(editor, "files-revoked");
      await button(dialog, "关闭").click();
      await exact(editor, "有未保存的更改，确定要关闭吗？").waitFor();
      await button(editor, "确定").click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await read(), "文件所有者的编辑");
      console.log(
        "PASS revoked write access keeps unsaved indicator and protects remote content",
      );
    } catch (error) {
      await screenshot(editor, "error-files").catch(() => {});
      throw error;
    } finally {
      await editor.context().close();
    }

    // Removal and creation permissions do not imply write access to this file.
    await setRights(11);
    for (const [accounts, width] of [
      [[member], 1360],
      [[], 375],
    ]) {
      const page = await pageFor(accounts, width);
      try {
        const dialog = await openText(page);
        await exact(dialog, "只读").waitFor();
        assert.equal(await button(dialog, "保存").count(), 0);
        assert.equal(await button(dialog, "另存为").count(), 0);
        const close = button(dialog, "关闭");
        const box = await close.boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= width);
        await screenshot(page, "files-readonly-" + width);
        await close.click();
        await dialog.waitFor({ state: "hidden" });
        console.log("PASS read-only editor", width, "px");
      } catch (error) {
        await screenshot(page, "error-files-" + width).catch(() => {});
        throw error;
      } finally {
        await page.context().close();
      }
    }
    // Copies can share the previous entity. An editor opened on one file
    // must not write through a path now occupied by the other one.
    await setRights(15);
    const stale = await pageFor([member]);
    try {
      const dialog = await openText(stale);
      await replace(stale, "保留这份草稿");
      const original = await asAdmin("/file/info?" + new URLSearchParams({ uri: path }));
      const folder = uri + "/Sample";
      await asAdmin("/file/move", { uris: [path], dst: folder, copy: true });
      await asAdmin("/file/rename", { uri: path, new_name: "原件.txt" });
      await asAdmin("/file/move", { uris: [folder + "/" + name], dst: uri, copy: false });
      const copy = await asAdmin("/file/info?" + new URLSearchParams({ uri: path }));
      assert.notEqual(copy.id, original.id);
      assert.equal(copy.primary_entity, original.primary_entity);
      const [write, code] = await Promise.all([stale.waitForRequest(isWrite), save(stale)]);
      assert.equal(new URL(write.url()).searchParams.get("file_id"), original.id);
      assert.equal(code, 409);
      await exact(stale, "文件已移动或被替换").waitFor();
      assert.equal(await button(stale, "覆盖").count(), 0);
      await screenshot(stale, "files-replaced");
      await button(stale, "取消").click();
      await button(dialog, "保存", false).waitFor();
      await exact(stale, "保留这份草稿").first().waitFor();
      assert.equal(await read(), "文件所有者的编辑");
      assert.equal(await read(uri + "/原件.txt"), "文件所有者的编辑");
      assert.equal(await save(stale), 409);
      const conflictDialog = stale.getByRole("dialog").filter({ hasText: "文件已移动或被替换" }).last();
      await button(conflictDialog, "另存为").click();
      const draft = "核对草稿.txt";
      const picker = stale.getByRole("dialog").filter({ has: stale.getByRole("textbox", { name: "文件名" }) });
      await picker.getByText("我的文件", { exact: true }).first().click();
      await picker.getByRole("textbox", { name: "文件名" }).fill(draft);
      const [created] = await Promise.all([
        stale.waitForResponse((response) => isWrite(response.request())),
        button(picker, "另存为", false).click(),
      ]);
      const params = new URL(created.url()).searchParams;
      assert.equal(params.get("create_only"), "true");
      assert(!params.has("file_id") && !params.has("previous"));
      assert.equal((await created.json()).code, 0);
      assert.equal(await read("cloudreve://my/" + draft, asMember), "保留这份草稿");
      assert.equal(await read(), "文件所有者的编辑");
      console.log("PASS stale editor keeps the draft and saves a personal copy without replacing either original");
    } catch (error) {
      await screenshot(stale, "error-files-replaced").catch(() => {});
      throw error;
    } finally {
      await stale.context().close();
    }
    assert.deepEqual(errors, []);
  },
);
