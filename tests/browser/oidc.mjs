// End-to-end OIDC test with a short-lived, local HTTPS issuer. No external
// identity, credentials or application test hooks are used.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:https";
import { isIPv4 } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withFixture } from "./fixture.mjs";

const client = "local-browser";
const secret = randomBytes(24).toString("base64url");
const grant = new Map();
const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const key = {
  ...publicKey.export({ format: "jwk" }),
  kid: "local",
  use: "sig",
  alg: "RS256",
};
const encode = (value) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const idToken = (payload) => {
  const input =
    encode({ kid: key.kid, alg: key.alg, typ: "JWT" }) + "." + encode(payload);
  return (
    input +
    "." +
    sign("sha256", Buffer.from(input), privateKey).toString("base64url")
  );
};

async function run(directory) {
  // Bind to the local Docker bridge only. Chrome and the container can both
  // reach this address on a Linux host with the default network.
  const ip = execFileSync(
    "docker",
    [
      "network",
      "inspect",
      "bridge",
      "--format",
      "{{(index .IPAM.Config 0).Gateway}}",
    ],
    {
      encoding: "utf8",
    },
  ).trim();
  assert(isIPv4(ip));
  const cert = join(directory, "test.crt");
  const tlsKey = join(directory, "test.key");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=Delighted test issuer",
      "-addext",
      "subjectAltName=IP:" + ip,
      "-keyout",
      tlsKey,
      "-out",
      cert,
    ],
    { stdio: "ignore" },
  );
  let issuer, redirect, identity, failure;
  let unavailable = false;
  let exchanges = 0;
  let discovery = 0;
  const server = createServer(
    { cert: await readFile(cert), key: await readFile(tlsKey) },
    async (request, response) => {
      const json = (obj) => {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(obj));
      };
      try {
        const url = new URL(request.url, issuer);
        const params = url.searchParams;
        switch (url.pathname) {
          case "/.well-known/openid-configuration":
            discovery++;
            if (unavailable) {
              response.writeHead(503);
              return response.end();
            }
            return json({
              issuer,
              authorization_endpoint: issuer + "/authorize",
              token_endpoint: issuer + "/token",
              jwks_uri: issuer + "/keys",
              id_token_signing_alg_values_supported: ["RS256"],
            });
          case "/keys":
            return json({ keys: [key] });
          case "/authorize": {
            assert.equal(params.get("client_id"), client);
            assert.equal(params.get("redirect_uri"), redirect);
            assert.equal(params.get("response_type"), "code");
            assert.equal(params.get("code_challenge_method"), "S256");
            assert(
              params.get("nonce") &&
                params.get("state") &&
                params.get("code_challenge"),
            );
            assert(params.get("scope").split(" ").includes("openid"));
            const code = randomBytes(32).toString("base64url");
            const next = new URL(redirect);
            next.searchParams.set("state", params.get("state"));
            if (identity === "cancel") {
              next.searchParams.set("error", "access_denied");
            } else {
              grant.set(code, { params, identity });
              next.searchParams.set("code", code);
            }
            response.writeHead(302, { Location: next.href });
            return response.end();
          }
          case "/token": {
            let body = "";
            for await (const chunk of request) body += chunk;
            const form = new URLSearchParams(body);
            const code = form.get("code");
            const auth = grant.get(code);
            assert(auth && grant.delete(code));
            assert.equal(request.method, "POST");
            assert.equal(
              request.headers.authorization,
              "Basic " + Buffer.from(client + ":" + secret).toString("base64"),
            );
            assert.equal(form.get("grant_type"), "authorization_code");
            assert.equal(form.get("redirect_uri"), redirect);
            const proof = createHash("sha256")
              .update(form.get("code_verifier"))
              .digest("base64url");
            assert.equal(proof, auth.params.get("code_challenge"));
            const now = Math.floor(Date.now() / 1000);
            exchanges++;
            return json({
              token_type: "Bearer",
              access_token: randomBytes(24).toString("hex"),
              id_token: idToken({
                iss: issuer,
                aud: client,
                sub: auth.identity,
                iat: now,
                exp: now + 90,
                nonce: auth.params.get("nonce"),
                email_verified: true,
                email: auth.identity + "@example.com",
              }),
            });
          }
          default:
            response.writeHead(404);
            response.end();
        }
      } catch (error) {
        failure = error;
        response.writeHead(400);
        response.end();
      }
    },
  );
  server.listen(0, ip);
  await once(server, "listening");
  issuer = "https://" + ip + ":" + server.address().port;
  try {
    await withFixture(
      async ({ origin, open, asAdmin, member }) => {
        redirect = origin + "/session";
        await asAdmin(
          "/admin/settings",
          {
            settings: {
              oidc_client: client,
              oidc_secret: secret,
              oidc_issuer: issuer,
              oidc_enabled: "1",
              oidc_signup: "1",
              oidc_name: "Delighted Login",
            },
          },
          "PATCH",
        );
        const errors = [];
        const watch = (page) =>
          page.on("pageerror", (e) => errors.push(e.message));
        const button = (page, name) =>
          page.getByRole("button", { name, exact: true });
        const exchange = (page, route) =>
          page
            .waitForResponse(
              (res) =>
                res.url() === origin + "/api/v4/session/oidc" + route &&
                res.request().method() === "POST",
            )
            .then((res) => (route ? res.ok() : res.json()));
        const status = (page) =>
          page.evaluate(
            () => JSON.parse(localStorage.getItem("cloudreve_session")).current,
          );
        const security = origin + "/settings?tab=security";
        const login = async (name, shouldSucceed) => {
          identity = name;
          const page = await open(390, 844);
          watch(page);
          await page.goto(
            redirect +
              "?redirect=" +
              encodeURIComponent("/settings?tab=security"),
          );
          const [result] = await Promise.all([
            exchange(page, ""),
            button(page, "使用 Delighted Login 登录").click(),
          ]);
          if (shouldSucceed) {
            assert.equal(result.code, 0);
            await page.waitForURL(security);
            await button(page, "解除绑定").waitFor();
            assert.equal(await status(page), result.data.user.id);
            assert.equal(
              await page.evaluate(() => sessionStorage.getItem("oidcRedirect")),
              null,
            );
          } else {
            assert.notEqual(result.code, 0);
            assert(!(await status(page)));
            assert.equal(page.url(), redirect);
            await button(page, "使用 Delighted Login 登录").waitFor();
          }
          await page.context().close();
          return result.data?.user?.id;
        };
        // A verified, previously unused address can register exactly once.
        const id = await login("federated", true);
        assert.equal(await login("federated", true), id);
        console.log("OIDC registration, callback and repeat login passed.");
        // Existing local addresses are only connected by an explicit link.
        await login("bob", false);
        const page = await open(1280, 900, [member]);
        watch(page);
        await page.goto(security);
        const [result] = await Promise.all([
          exchange(page, "/link"),
          button(page, "绑定账号").click(),
        ]);
        assert.equal(result, true);
        await page.waitForURL(security);
        await button(page, "解除绑定").waitFor();
        assert.equal(await login("bob", true), member.session.user.id);
        await button(page, "解除绑定").click();
        const confirmation = page.getByRole("dialog");
        await button(confirmation, "取消").click();
        await button(page, "解除绑定").click();
        await button(confirmation, "确定").click();
        await button(page, "绑定账号").waitFor();
        await login("bob", false);
        assert.equal(await status(page), member.session.user.id);
        await page.context().close();
        identity = "cancel";
        const cancelled = await open(375, 812);
        watch(cancelled);
        await cancelled.goto(redirect);
        const signIn = button(cancelled, "使用 Delighted Login 登录");
        await signIn.click();
        await cancelled.getByText("未完成身份验证", { exact: false }).waitFor();
        assert.equal(cancelled.url(), redirect);
        assert(!(await status(cancelled)));
        unavailable = true;
        const [unavailableResponse] = await Promise.all([
          cancelled.waitForResponse(
            (response) =>
              response.url() === origin + "/api/v4/session/oidc" &&
              response.request().method() === "GET",
          ),
          signIn.click(),
        ]);
        assert.notEqual((await unavailableResponse.json()).code, 0);
        await cancelled
          .getByRole("button", {
            name: "使用 Delighted Login 登录",
            disabled: false,
          })
          .waitFor();
        assert(!(await status(cancelled)));
        await cancelled.context().close();
        console.log(
          "OIDC cancellation, provider failure and retry controls passed.",
        );
        assert.deepEqual(errors, []);
        assert.equal(exchanges, 6);
        assert(discovery > 0);
        assert.equal(grant.size, 0);
        console.log(
          "OIDC account collision, explicit linking, login and unlinking passed.",
        );
      },
      { identityProvider: { origin: issuer, cert } },
    );
  } finally {
    server.close();
    server.closeAllConnections();
    if (failure) throw failure;
  }
}

const temp = await mkdtemp(join(tmpdir(), "delighted-oidc-"));
try {
  await run(temp);
} finally {
  await rm(temp, { recursive: true, force: true });
}
