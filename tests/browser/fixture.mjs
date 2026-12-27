import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, realpath, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const output = resolve(process.env.UI_ARTIFACTS || "artifacts");
const docker = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", timeout: 90000 }).trim();

// Only use a fresh, locally available image. No external URL, account or data volume is accepted.
export async function withFixture(run, { identityProvider } = {}) {
  const image = process.env.UI_IMAGE || "cloudreve-delighted:test";
  assert(!image.startsWith("-"), "Specify an image name");
  const daemon =
    process.env.DOCKER_HOST ||
    docker(
      "context",
      "inspect",
      "--format",
      '{{(index .Endpoints "docker").Host}}',
    );
  assert.match(
    daemon,
    /^(unix|npipe):|^tcp:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/,
    "Use a local Docker daemon",
  );
  docker("image", "inspect", "--format", "{{.Id}}", image);
  const mounts = [];
  if (process.env.UI_BINARY) {
    // Reuse a local runtime image while iterating on a freshly built bundle.
    const binary = await realpath(process.env.UI_BINARY);
    const info = await stat(binary);
    assert(info.isFile() && (info.mode & 0o111) !== 0, "UI_BINARY must be an executable file");
    assert(!/[,"\r\n]/.test(binary), "Unsupported character in UI_BINARY path");
    mounts.push("--mount", `type=bind,src=${binary},dst=/cloudreve/cloudreve,readonly`);
  }
  const container = docker(
    "run",
    "-d",
    "--pull=never",
    ...mounts,
    ...(identityProvider
      ? [
          "--mount",
          "type=bind,src=" +
            identityProvider.cert +
            ",dst=/run/idp.crt,readonly",
          "-e",
          "SSL_CERT_FILE=/run/idp.crt",
        ]
      : []),
    "--label",
    "cloudreve-delighted.browser=true",
    "-p",
    "127.0.0.1::5212",
    image,
  );
  const cleanup = () => docker("rm", "-f", "-v", container);
  const interrupted = () => process.exit(1);
  process.once("exit", cleanup);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.once(signal, interrupted);
  let browser;
  try {
    const origin = "http://" + docker("port", container, "5212/tcp");
    assert.equal(new URL(origin).hostname, "127.0.0.1");
    const api = async (path, data, session, method) => {
      const headers = { "Content-Type": "application/json" };
      if (session)
        headers.Authorization = "Bearer " + session.token.access_token;
      const response = await fetch(origin + "/api/v4" + path, {
        method: method || (data ? "POST" : "GET"),
        body: data && JSON.stringify(data),
        headers,
        signal: AbortSignal.timeout(15000),
      });
      const result = await response.json();
      assert.equal(result.code, 0, path + " returned code " + result.code);
      return result.data;
    };
    for (let attempt = 0; ; attempt++) {
      try {
        await api("/site/ping");
        break;
      } catch (err) {
        if (attempt === 100) throw err;
        await delay(300);
      }
    }
    const register = async (name) => {
      const info = {
        email: name + "@example.com",
        password: randomBytes(16).toString("hex"),
      };
      await api("/user", info);
      return { info, session: await api("/session/token", info) };
    };
    const admin = await register("alice");
    const member = await register("bob");
    const asAdmin = (path, data, method) =>
      api(path, data, admin.session, method);
    const writeBytes = async (endpoint, method, content) => {
      const response = await fetch(origin + "/api/v4" + endpoint, {
        method,
        body: content,
        headers: { Authorization: "Bearer " + admin.session.token.access_token },
        signal: AbortSignal.timeout(15000),
      });
      const result = await response.json();
      assert.equal(result.code, 0, "File write returned code " + result.code);
    };
    const upload = async (target, content) => {
      const data = Buffer.from(content);
      const init = await asAdmin(
        "/file/upload",
        { uri: target, size: data.length },
        "PUT",
      );
      await writeBytes("/file/upload/" + init.session_id + "/0", "POST", data);
    };
    const reviseFile = async (target, content) => {
      const info = await asAdmin(
        "/file/info?" + new URLSearchParams({ uri: target, extended: true }),
      );
      const params = new URLSearchParams({
        uri: target,
        previous: info.primary_entity,
      });
      await writeBytes("/file/content?" + params, "PUT", content);
    };
    await asAdmin(
      "/admin/settings",
      { settings: { siteURL: origin, share_seller_percent: "37" } },
      "PATCH",
    );
    const directory = "公共目录";
    const uri = "cloudreve://my/" + directory;
    await asAdmin("/file/create", { uri, type: "folder" });
    await asAdmin("/file/create", { uri: uri + "/Sample", type: "folder" });
    const createLink = async (settings) =>
      new URL(await asAdmin("/share", { uri, ...settings }, "PUT")).pathname;
    const shared = await createLink({ access: { guest: 3, everyone: 15 } });
    const paid = await createLink({ price: 50 });
    const user = await asAdmin("/admin/user/2");
    await asAdmin("/admin/user/2", { user: { ...user, credits: 100 } }, "PUT");
    const policy = await asAdmin(
      "/admin/policy",
      {
        policy: {
          type: "local",
          name: "Storage B",
          settings: { chunk_size: 1048576 },
          file_name_rule: "{randomkey8}_{originname}",
        },
      },
      "PUT",
    );
    const group = await asAdmin("/admin/group/1");
    group.settings.policy_ids = [1, policy.id];
    await asAdmin("/admin/group/1", { group }, "PUT");
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
      headless: true,
    });
    const sessionState = (...users) => ({
      current: users[0]?.session.user.id,
      sessions: Object.fromEntries(
        users.map(({ session }) => [
          session.user.id,
          { ...session, settings: {} },
        ]),
      ),
      anonymousSettings: {},
    });
    const open = async (width, height, accounts = [], locale = "zh-CN", { allowWorker = false } = {}) => {
      const context = await browser.newContext({
        viewport: { width, height },
        locale,
        serviceWorkers: allowWorker ? "allow" : "block",
        ignoreHTTPSErrors: !!identityProvider,
        isMobile: width <= 500,
        hasTouch: width <= 500,
        storageState: {
          cookies: [],
          origins: [
            {
              origin,
              localStorage: [
                {
                  name: "cloudreve_session",
                  value: JSON.stringify(sessionState(...accounts)),
                },
              ],
            },
          ],
        },
      });
      // Browser checks are entirely local. Ignore third-party avatars and telemetry.
      await context.route("**/*", (route) => {
        const target = new URL(route.request().url()).origin;
        if (target === origin || target === identityProvider?.origin)
          return route.continue();
        return route.abort("blockedbyclient");
      });
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      return page;
    };
    await mkdir(output, { recursive: true });
    // Fail fast on module initialization errors instead of waiting for each
    // scenario to time out on the loading screen.
    const startup = await open(1360, 900, [admin]);
    try {
      const crashed = new Promise((_, reject) => startup.once("pageerror", reject));
      const loaded = async () => {
        await startup.goto(origin + "/home");
        await startup.getByText(directory, { exact: true }).first().waitFor({ timeout: 30000 });
      };
      await Promise.race([crashed, loaded()]);
    } catch (error) {
      await screenshot(startup, "error-startup").catch(() => {});
      throw error;
    } finally {
      await startup.context().close();
    }
    await run({
      open,
      origin,
      admin,
      member,
      shared,
      paid,
      directory,
      uri,
      asAdmin,
      asMember: (path, data, method) => api(path, data, member.session, method),
      upload,
      reviseFile,
    });
  } finally {
    try {
      await browser?.close();
    } finally {
      process.off("exit", cleanup);
      for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
        process.off(signal, interrupted);
      cleanup();
    }
  }
}

export const screenshot = async (page, name) => {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: resolve(output, name + ".png"),
    animations: "disabled",
    timeout: 20000,
  });
};
export const report = async (name, value) =>
  writeFile(resolve(output, name + ".json"), JSON.stringify(value, null, 2));
