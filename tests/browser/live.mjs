import assert from "node:assert/strict";
import { exact, fileEntry, navigate } from "./actions.mjs";
import { withFixture } from "./fixture.mjs";

const home = (path) => "/home?" + new URLSearchParams({ path });
const events = "/api/v4/file/events/ws";

await withFixture(async (ctx) => {
  const { open, admin, member, uri, asAdmin } = ctx;
  const left = await open(1360, 900, [admin]);
  const right = await open(1180, 860, [admin]);
  const shared = await open(1200, 860, [member]);
  const pages = [left, right, shared];
  const errors = [];
  const frames = new Map();
  const sockets = new Map();
  const ready = async (page, path, subscribed = false) => {
    const received = [];
    frames.set(page, received);
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("websocket", (socket) => {
      const url = new URL(socket.url());
      if (url.pathname !== events) return;
      assert.equal(url.search, "");
      sockets.set(page, socket);
      socket.on("framereceived", ({ payload }) => {
        if (typeof payload === "string" && payload.length)
          received.push(JSON.parse(payload));
      });
    });
    await navigate(ctx, page, path);
    await fileEntry(page, "Sample").waitFor();
    await page.waitForFunction(() => document.readyState === "complete");
    const socket =
      sockets.get(page) ??
      (await page.waitForEvent(
        "websocket",
        (s) => new URL(s.url()).pathname === events,
      ));
    const type = subscribed ? "subscribed" : "ready";
    if (!received.some((frame) => frame.type === type)) {
      await socket.waitForEvent(
        "framereceived",
        ({ payload }) =>
          typeof payload === "string" &&
          !!payload &&
          JSON.parse(payload).type === type,
      );
    }
    await page.evaluate(() => {
      window.livePageMarker = true;
    });
  };
  const visible = (name, targets = pages) =>
    Promise.all(targets.map((page) => fileEntry(page, name).waitFor()));
  const absent = (name, targets = pages) =>
    Promise.all(
      targets.map((page) => fileEntry(page, name).waitFor({ state: "hidden" })),
    );
  try {
    await Promise.all([
      ready(left, home(uri)),
      ready(right, home(uri)),
      ready(shared, ctx.shared, true),
    ]);
    const first = "跨设备文件";
    const renamed = "改名后的文件";
    const path = uri + "/" + renamed;
    const start = Date.now();
    await asAdmin("/file/create", { uri: uri + "/" + first, type: "folder" });
    await visible(first);
    console.log(
      "File visible in three browser contexts after %d ms",
      Date.now() - start,
    );
    // Fallback reads alone must never pass the WebSocket test.
    for (const page of pages) {
      assert(
        frames
          .get(page)
          .some(
            (frame) =>
              frame.type === "changed" &&
              frame.changes.some(
                (change) =>
                  change.kind === "files" &&
                  !!change.watch === (page === shared),
              ),
          ),
      );
      assert(!JSON.stringify(frames.get(page)).includes(first));
    }
    await asAdmin("/file/rename", {
      uri: uri + "/" + first,
      new_name: renamed,
    });
    await visible(renamed);
    await absent(first);
    await asAdmin("/file/move", {
      uris: [path],
      dst: uri + "/Sample",
      copy: false,
    });
    await absent(renamed);
    await asAdmin("/file/move", {
      uris: [uri + "/Sample/" + renamed],
      dst: uri,
      copy: true,
    });
    await visible(renamed);
    const { trashed } = await asAdmin(
      "/file",
      { uris: [path], report: true },
      "DELETE",
    );
    await absent(renamed);
    await asAdmin("/file/restore", { uris: [trashed[0].path], report: true });
    await visible(renamed);

    const closed = sockets.get(right).waitForEvent("close");
    await right.context().setOffline(true);
    await closed;
    const offline = "离线期间上传.txt";
    await ctx.upload(uri + "/" + offline, "committed while disconnected");
    await visible(offline, [left, shared]);
    const reconnect = right.waitForEvent(
      "websocket",
      (s) => new URL(s.url()).pathname === events,
    );
    await right.context().setOffline(false);
    await reconnect;
    await visible(offline);

    // A file without a thumbnail must still receive the next version.
    // Check the actual list responses even though the filename is unchanged.
    const updated = "changed from another computer";
    const current = await asAdmin(
      "/file/info?" +
        new URLSearchParams({ uri: uri + "/" + offline, extended: true }),
    );
    await Promise.all([
      ...pages.map((page) =>
        page.waitForResponse(async (response) => {
          if (new URL(response.url()).pathname !== "/api/v4/file") return false;
          const result = await response.json().catch(() => undefined);
          return !!result?.data?.files?.some(
            (file) =>
              file.name === offline &&
              file.size === Buffer.byteLength(updated) &&
              file.primary_entity &&
              file.primary_entity !== current.primary_entity,
          );
        }),
      ),
      ctx.reviseFile(uri + "/" + offline, updated),
    ]);

    const id = ctx.shared.split("/")[2];
    const collaboratorFolder = "协作者的目录";
    await ctx.asMember("/file/create", {
      uri: "cloudreve://" + id + "@share/" + collaboratorFolder,
      type: "folder",
    });
    await visible(collaboratorFolder);
    const child = uri + "/" + collaboratorFolder;
    await asAdmin(
      "/file/controls",
      { uri: child, access: { everyone: 0, guest: 0 } },
      "PATCH",
    );
    await absent(collaboratorFolder, [shared]);
    await visible(collaboratorFolder, [left, right]);
    await asAdmin(
      "/file/controls",
      { uri: child, access: { everyone: 15 } },
      "PATCH",
    );
    await visible(collaboratorFolder);
    await asAdmin("/share/" + id, undefined, "DELETE");
    await exact(shared, "分享不存在或已过期").waitFor();
    await absent(renamed, [shared]);
    assert(frames.get(shared).some((frame) => frame.type === "revoked"));
    await visible(renamed, [left, right]);
    for (const page of pages)
      assert.equal(await page.evaluate(() => window.livePageMarker), true);
    assert.deepEqual(errors, []);
    console.log(
      "PASS multi-device updates, offline catch-up and share revocation without a page reload",
    );
  } finally {
    await Promise.all(pages.map((page) => page.context().close()));
  }
});
