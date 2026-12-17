import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {fileURLToPath, pathToFileURL} from "node:url";

const HUB = fileURLToPath(new URL("../runtime/agent-hub.mjs", import.meta.url));
const AGY_VERSION = "1.5.29";

function antigravityManifest(id, name) {
  return {
    id,
    name,
    protocol: "acp",
    builtIn: id === "antigravity",
    preinstalled: false,
    install: {strategy: "builtin", versionArgs: ["--version"]},
    launch: {command: "agy", args: ["acp"], authLoginCommand: "agy acp --login"},
  };
}

async function withHub(home, run, extraEnv = {}) {
  const child = spawn(process.execPath, [HUB], {
    env: {
      ...process.env,
      HOME: home,
      SOLBRAID_PLUGIN_CTL_SOCKET: path.join(home, "ctl.sock"),
      GALIAIS_PLUGIN_CTL_SOCKET: path.join(home, "ctl.sock"),
      ...extraEnv,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  const closed = once(child, "close");
  const pending = new Map();
  const notifications = [];
  let seq = 0;
  createInterface({input: child.stdout}).on("line", line => {
    if (!line.trim()) return;
    const frame = JSON.parse(line);
    if (!("id" in frame)) {
      notifications.push(frame);
      return;
    }
    const entry = pending.get(frame.id);
    if (!entry) return;
    pending.delete(frame.id);
    clearTimeout(entry.timer);
    if (frame.error) entry.reject(new Error(frame.error.message || JSON.stringify(frame.error)));
    else entry.resolve(frame.result);
  });
  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`hub rpc timeout: ${method}`));
    }, 30_000);
    pending.set(id, {resolve, reject, timer});
    child.stdin.write(JSON.stringify({id, method, params}) + "\n");
  });
  try {
    await rpc("initialize");
    await run(rpc, notifications);
  } finally {
    child.stdin.end();
    child.kill();
    await closed.catch(() => {});
    if (stderr.trim()) process.stderr.write(stderr);
  }
}

async function uninstalledConfiguration(home) {
  await withHub(home, async rpc => {
    const configured = await rpc("hub/configure", {
      manifests: [
        antigravityManifest("antigravity", "Antigravity"),
        antigravityManifest("ag_clone1", "Antigravity Clone"),
      ],
    });
    assert.deepEqual(configured, {ok: true, count: 2});
    const {statuses} = await rpc("agents/status", {});
    assert.equal(statuses.length, 2);
    for (const status of statuses) {
      assert.equal(status.installed, false);
      assert.equal(status.binaryPath, null);
    }
  });
}

async function installedConfiguration(home) {
  const release = `${AGY_VERSION}-abcdef12`;
  const directory = path.join(home, ".galiais", "cli", "antigravity", "versions", release);
  await fs.mkdir(directory, {recursive: true});
  await fs.writeFile(path.join(home, ".galiais", "cli", "antigravity", "active.json"),
    JSON.stringify({version: AGY_VERSION, release}));
  await fs.writeFile(path.join(directory, "release.json"), JSON.stringify({id: "antigravity", version: AGY_VERSION}));
  const binary = path.join(directory, "agy");
  await fs.writeFile(binary, "#!/bin/sh\nprintf '" + AGY_VERSION + "\\n'\n", {mode: 0o755});
  await withHub(home, async rpc => {
    const configured = await rpc("hub/configure", {manifests: [antigravityManifest("antigravity", "Antigravity")]});
    assert.deepEqual(configured, {ok: true, count: 1});
    const {statuses} = await rpc("agents/status", {agentId: "antigravity"});
    assert.equal(statuses.length, 1);
    assert.equal(statuses[0].installed, true);
    assert.equal(statuses[0].version, AGY_VERSION);
    assert.equal(statuses[0].binaryPath, binary);
    assert.equal(statuses[0].error, null);
  });
}

async function configurationEndpoints(home) {
  await withHub(home, async rpc => {
    for (const agentId of ["omp", "opencode2", "opencode", "kimi", "minimax"]) {
      const listed = await rpc("agentConfig/list", {agentId, scope: "global", cwd: home});
      assert.ok(listed.files.length > 0, `${agentId} native config files must be listed`);
      assert.equal(listed.scope, "global");
      const released = await rpc("agentConfig/reload", {agentId});
      assert.equal(released.ok, true, `${agentId} must release its driver for reload`);
    }
  });
}

async function waitForNotification(notifications, predicate, label) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const found = notifications.find(predicate);
    if (found) return found;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`timeout waiting for ${label}`);
}

function jwtWithExp(expSeconds) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  return encode({alg: "HS256", typ: "JWT"}) + "." + encode({exp: expSeconds}) + ".signature";
}

function subscriptionManifest(id, name, command, packageName) {
  return {
    id,
    name,
    protocol: "acp",
    builtIn: true,
    preinstalled: false,
    install: {
      strategy: "npm",
      package: packageName,
      versionArgs: ["--version"],
      requiredCommands: ["node", "npm"],
    },
    launch: {command, args: ["acp"], authLoginCommand: `${command} login`},
  };
}

async function subscriptionAuthFlow(home) {
  const binDir = path.join(home, ".local", "bin");
  await fs.mkdir(binDir, {recursive: true});
  const kimiArgs = path.join(home, "kimi-args.txt");
  const mcodeArgs = path.join(home, "mcode-args.txt");
  const kimiBin = path.join(binDir, "kimi");
  const mcodeBin = path.join(binDir, "mcode");
  await fs.writeFile(kimiBin, [
    "#!/bin/sh",
    `printf '%s\\n' "$*" > ${JSON.stringify(kimiArgs)}`,
    "printf 'Opening browser for Kimi device login: https://example.test/kimi-device\\n' >&2",
    "printf 'If the browser did not open, paste the URL above and enter code: ABCD-EFGH\\n' >&2",
    "printf 'Waiting for authorization to complete…\\n' >&2",
    "",
  ].join("\n"), {mode: 0o755});
  await fs.writeFile(mcodeBin, [
    "#!/bin/sh",
    "if [ \"$1\" = \"logout\" ]; then exit 0; fi",
    `printf '%s\\n' "$*" > ${JSON.stringify(mcodeArgs)}`,
    "printf 'Open: https://example.test/minimax-device\\nCode: WXYZ-1234\\nWaiting for authorization…\\n' >&2",
    "",
  ].join("\n"), {mode: 0o755});

  const kimiManifest = subscriptionManifest("kimi", "Kimi Code", kimiBin, "@moonshot-ai/kimi-code@2.10.0");
  const minimaxManifest = subscriptionManifest("minimax", "MiniMax Code", mcodeBin, "@minimax-ai/code@0.8.8");

  const expiresAtMs = 4_102_444_800_000;
  const kimiExpiresAtSec = 4_102_444_800;
  await fs.mkdir(path.join(home, ".kimi-code", "credentials"), {recursive: true});
  await fs.writeFile(
    path.join(home, ".kimi-code", "credentials", "kimi-code.json"),
    JSON.stringify({
      access_token: "token-kimi-secret",
      refresh_token: "refresh-kimi-secret",
      expires_at: kimiExpiresAtSec,
      scope: "kimi-code",
      token_type: "Bearer",
      expires_in: 900,
    }),
  );
  const minimaxAuthDir = path.join(home, ".minimax", "auth", "prod", "en", "mcode-public");
  await fs.mkdir(minimaxAuthDir, {recursive: true});
  await fs.mkdir(path.join(home, ".minimax", "preferences"), {recursive: true});
  await fs.writeFile(
    path.join(home, ".minimax", "preferences", "mcode-region.json"),
    JSON.stringify({version: 1, regions: {prod: "en"}, updatedAtMs: 1}),
  );
  await fs.writeFile(
    path.join(minimaxAuthDir, "auth-state.json"),
    JSON.stringify({
      schemaVersion: 2,
      status: "authenticated",
      storeKind: "file",
      clientId: "mcode-public",
      scopes: ["agent.default"],
      audience: "agent-backend",
      buildEnv: "prod",
      region: "en",
      generation: 1,
      expiresAtMs,
    }),
  );
  await fs.writeFile(
    path.join(minimaxAuthDir, "auth.json"),
    JSON.stringify({
      schemaVersion: 1,
      records: {
        "com.minimax.mcode.oauth.prod.en\u0000acct": {
          schemaVersion: 1,
          accessToken: "token-minimax-secret",
          refreshToken: "refresh-minimax-secret",
          tokenType: "Bearer",
          clientId: "mcode-public",
          scopes: ["agent.default"],
          audience: "agent-backend",
          expiresAtMs,
          generation: 1,
          loginEpoch: "01234567-89ab-cdef-0123-456789abcdef",
        },
      },
    }),
  );

  await withHub(home, async (rpc, notifications) => {
    const configured = await rpc("hub/configure", {manifests: [kimiManifest, minimaxManifest]});
    assert.deepEqual(configured, {ok: true, count: 2});

    const before = await Promise.all([
      rpc("agents/authStatus", {agentId: "kimi"}),
      rpc("agents/authStatus", {agentId: "minimax"}),
    ]);
    assert.equal(before[0].loggedIn, true);
    assert.equal(before[0].authMethod, "kimi-code-oauth");
    assert.equal(before[0].subscriptionType, "Kimi Code");
    assert.equal(before[0].tokenExpiresAt, kimiExpiresAtSec * 1000);
    assert.equal(before[0].tokenExpired, false);
    assert.ok(!String(before[0].raw).includes("token-kimi-secret"));
    assert.equal(before[1].loggedIn, true);
    assert.equal(before[1].authMethod, "minimax-oauth");
    assert.equal(before[1].subscriptionType, "MiniMax 国际");
    assert.equal(before[1].tokenExpiresAt, null);
    assert.equal(before[1].tokenExpired, false);
    assert.ok(!String(before[1].raw).includes("token-minimax-secret"));

    await rpc("agents/authStart", {agentId: "kimi", mode: "cn"});
    const kimiDone = await waitForNotification(
      notifications,
      frame => frame.method === "agents/authEvent" && frame.params?.agentId === "kimi" && frame.params?.done === true,
      "Kimi login completion",
    );
    assert.equal(kimiDone.params.ok, true);
    const kimiEvents = notifications.filter(frame => frame.method === "agents/authEvent" && frame.params?.agentId === "kimi");
    assert.ok(kimiEvents.some(frame => frame.params.url === "https://example.test/kimi-device"));
    assert.ok(kimiEvents.some(frame => frame.params.deviceCode === "ABCD-EFGH"));
    assert.equal(await fs.readFile(kimiArgs, "utf8"), "login --region mainland-cn\n");

    await rpc("agents/authStart", {agentId: "minimax", mode: "global"});
    const minimaxDone = await waitForNotification(
      notifications,
      frame => frame.method === "agents/authEvent" && frame.params?.agentId === "minimax" && frame.params?.done === true,
      "MiniMax login completion",
    );
    assert.equal(minimaxDone.params.ok, true);
    const minimaxEvents = notifications.filter(frame => frame.method === "agents/authEvent" && frame.params?.agentId === "minimax");
    assert.ok(minimaxEvents.some(frame => frame.params.url === "https://example.test/minimax-device"));
    assert.ok(minimaxEvents.some(frame => frame.params.deviceCode === "WXYZ-1234"));
    assert.equal(await fs.readFile(mcodeArgs, "utf8"), "login --region global\n");

    await Promise.all([
      rpc("agents/authLogout", {agentId: "kimi"}),
      rpc("agents/authLogout", {agentId: "minimax"}),
    ]);
    await assert.rejects(fs.access(path.join(home, ".kimi-code", "credentials", "kimi-code.json")));
    await assert.rejects(fs.access(path.join(minimaxAuthDir, "auth.json")));
    await assert.rejects(fs.access(path.join(minimaxAuthDir, "auth-state.json")));
    const after = await Promise.all([
      rpc("agents/authStatus", {agentId: "kimi"}),
      rpc("agents/authStatus", {agentId: "minimax"}),
    ]);
    assert.equal(after[0].loggedIn, false);
    assert.equal(after[1].loggedIn, false);
  });
}

async function subscriptionQuotaFlow(home) {
  const expiresAtMs = 4_102_444_800_000;
  const tokenExpiresAtMs = 1_799_999_999_000;
  const planExpiresAtMs = 1_800_000_000_000;
  const fiveResetMs = 1_799_900_000_000;
  const weekResetMs = 1_800_100_000_000;
  await fs.mkdir(path.join(home, ".kimi-code", "credentials"), {recursive: true});
  await fs.writeFile(
    path.join(home, ".kimi-code", "credentials", "kimi-code.json"),
    JSON.stringify({
      access_token: "token-kimi-quota",
      refresh_token: "refresh-kimi-quota",
      expires_at: Math.floor(tokenExpiresAtMs / 1000),
      scope: "kimi-code",
      token_type: "Bearer",
      expires_in: 900,
    }),
  );
  const minimaxAuthDir = path.join(home, ".minimax", "auth", "prod", "cn", "mcode-public");
  await fs.mkdir(minimaxAuthDir, {recursive: true});
  await fs.writeFile(
    path.join(minimaxAuthDir, "auth-state.json"),
    JSON.stringify({
      schemaVersion: 2,
      status: "authenticated",
      storeKind: "file",
      clientId: "mcode-public",
      scopes: ["agent.default"],
      audience: "agent-backend",
      buildEnv: "prod",
      region: "cn",
      generation: 1,
      expiresAtMs: tokenExpiresAtMs,
    }),
  );
  await fs.writeFile(
    path.join(minimaxAuthDir, "auth.json"),
    JSON.stringify({
      schemaVersion: 1,
      records: {
        "com.minimax.mcode.oauth.prod.cn\u0000acct": {
          schemaVersion: 1,
          accessToken: "token-minimax-quota",
          refreshToken: "refresh-minimax-quota",
          tokenType: "Bearer",
          clientId: "mcode-public",
          scopes: ["agent.default"],
          audience: "agent-backend",
          expiresAtMs: tokenExpiresAtMs,
          generation: 1,
          loginEpoch: "01234567-89ab-cdef-0123-456789abcdef",
        },
      },
    }),
  );
  const quote = JSON.stringify;
  const mockFetchPath = path.join(home, "mock-fetch.mjs");
  const requestLog = path.join(home, "fetch-log.jsonl");
  await fs.writeFile(mockFetchPath, `
import {appendFileSync} from "node:fs";
const logFile = ${quote(requestLog)};
const reply = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {"content-type": "application/json"},
});
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input?.url ?? String(input);
  const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
  appendFileSync(logFile, JSON.stringify({url, method: init.method ?? "GET", headers}) + "\\n");
  if (url === "https://api.kimi.com/coding/v1/usages") {
    return reply({
      usages: {
        limit_5h: {used_ratio: 0.25, reset_time: "2026-12-15T10:00:00Z"},
        limit_7d: {used_ratio: 0.5, reset_time: "2026-12-20T00:00:00Z"},
      },
    });
  }
  if (url.startsWith("https://agent.minimaxi.com/v1/api/user/info?")) {
    return reply({data: {userInfo: {realUserID: "acct-42", userEmail: "dev@example.test", userName: "Dev"}}});
  }
  if (url.startsWith("https://agent.minimaxi.com/matrix/api/v1/user/get_user_extra_info?")) {
    return reply({data: {workspaces: [{
      workspace_type: 0,
      workspace_id: 12345,
      has_token_plan: true,
      op_group_id: "grp-minimax",
      token_plan_tier: "M Plan",
      token_plan_expires_at: ${planExpiresAtMs},
      op_credit_summary: {total_remaining_amount: "12.5"},
    }]}});
  }
  if (url.startsWith("https://agent.minimaxi.com/matrix/api/v1/commerce/get_membership_info?")) {
    return reply({data: {
      has_token_plan: true,
      op_group_id: "grp-minimax",
      token_plan_tier: "M Plan",
      token_plan_expires_at: ${planExpiresAtMs},
    }});
  }
  if (url.startsWith("https://www.minimaxi.com/v1/api/openplatform/coding_plan/remains?")) {
    return reply({
      base_resp: {status_code: 0},
      model_remains: [{
        model_name: "MiniMax-M3",
        current_interval_status: 1,
        current_interval_remaining_percent: 70,
        current_interval_total_count: 100,
        current_interval_usage_count: 30,
        end_time: ${fiveResetMs},
        current_weekly_status: 1,
        current_weekly_remaining_percent: 40,
        current_weekly_total_count: 100,
        current_weekly_usage_count: 60,
        weekly_end_time: ${weekResetMs},
      }],
    });
  }
  return reply({error: "unexpected request", url}, 404);
};
`.trimStart());
  await withHub(home, async rpc => {
    const configured = await rpc("hub/configure", {manifests: [
      subscriptionManifest("kimi", "Kimi Code", path.join(home, ".local", "bin", "kimi"), "@moonshot-ai/kimi-code@2.10.0"),
      subscriptionManifest("minimax", "MiniMax Code", path.join(home, ".local", "bin", "mcode"), "@minimax-ai/code@0.8.8"),
    ]});
    assert.deepEqual(configured, {ok: true, count: 2});

    const kimi = await rpc("accounts/quotaRefresh", {agentId: "kimi", fast: false, force: true});
    const kq = kimi.quotas?.kimi;
    assert.ok(kq, "Kimi quota snapshot must be returned");
    assert.equal(kq.fiveHourUsedPercent, 25);
    assert.equal(kq.weeklyUsedPercent, 50);
    assert.equal(kq.tokenExpiresAt, tokenExpiresAtMs);
    assert.ok(!JSON.stringify(kq).includes("token-kimi-quota"));
    assert.equal(kq.windows.length, 2);
    assert.equal(kq.windows[0].label, "5 小时额度");
    assert.equal(kq.windows[0].resetTime, "2026-12-15T10:00:00Z");
    assert.equal(kq.windows[1].label, "7 天额度");
    assert.equal(kq.windows[1].resetTime, "2026-12-20T00:00:00Z");

    const minimax = await rpc("accounts/quotaRefresh", {agentId: "minimax", fast: false, force: true});
    const mq = minimax.quotas?.minimax;
    assert.ok(mq, "MiniMax quota snapshot must be returned");
    assert.equal(mq.fiveHourUsedPercent, 30);
    assert.equal(mq.weeklyUsedPercent, 60);
    assert.equal(mq.email, "dev@example.test");
    assert.equal(mq.tier, "M Plan");
    assert.equal(mq.planExpiresAtMs, planExpiresAtMs);
    assert.equal(mq.tokenExpiresAt, null);
    assert.equal(mq.tokenExpired, false);
    assert.ok(!JSON.stringify(mq).includes("token-minimax-quota"));
    assert.equal(mq.windows.length, 2);
    assert.equal(mq.windows[0].label, "5 小时额度");
    assert.equal(mq.windows[0].resetTime, new Date(fiveResetMs).toISOString());
    assert.equal(mq.windows[1].label, "7 天额度");
    assert.equal(mq.windows[1].resetTime, new Date(weekResetMs).toISOString());

    const kimiPool = await rpc("accounts/list", {agentId: "kimi"});
    assert.equal(kimiPool.pool.live.exists, true);
    assert.equal(kimiPool.pool.live.tokenExpiresAt, tokenExpiresAtMs);
    const minimaxPool = await rpc("accounts/list", {agentId: "minimax"});
    assert.equal(minimaxPool.pool.live.exists, true);
    assert.equal(minimaxPool.pool.live.authMode, "minimax-oauth");

    const log = (await fs.readFile(requestLog, "utf8")).trim().split("\n").map(line => JSON.parse(line));
    const kimiUsage = log.find(entry => entry.url === "https://api.kimi.com/coding/v1/usages");
    assert.ok(kimiUsage, "Kimi usage endpoint must be requested");
    assert.equal(kimiUsage.headers.authorization, "Bearer token-kimi-quota");
    const minimaxQuota = log.find(entry => entry.url.startsWith("https://www.minimaxi.com/v1/api/openplatform/coding_plan/remains?"));
    assert.ok(minimaxQuota, "MiniMax quota endpoint must be requested");
    assert.equal(minimaxQuota.headers.authorization, "Bearer token-minimax-quota");
    assert.equal(minimaxQuota.headers["x-group-id"], "grp-minimax");
    const minimaxIdentity = log.find(entry => entry.url.startsWith("https://agent.minimaxi.com/v1/api/user/info?"));
    assert.ok(minimaxIdentity?.headers["x-signature"]);
    assert.ok(minimaxIdentity?.headers.yy);
    assert.ok(minimaxIdentity?.headers["x-timestamp"]);
  }, {
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(mockFetchPath).href}`.trim(),
  });
}

async function kimiSessionExpiryFlow(home) {
  const nowSec = Math.floor(Date.now() / 1000);
  const accessExpSec = nowSec - 60;
  const refreshExpSec = nowSec + 30 * 24 * 3600;
  const credentials = path.join(home, ".kimi-code", "credentials", "kimi-code.json");
  await fs.mkdir(path.dirname(credentials), {recursive: true});
  const writeCredentials = async data => fs.writeFile(credentials, JSON.stringify(data));
  await writeCredentials({
    access_token: jwtWithExp(accessExpSec),
    refresh_token: jwtWithExp(refreshExpSec),
    expires_at: accessExpSec,
    scope: "kimi-code",
    token_type: "Bearer",
    expires_in: 900,
  });
  await withHub(home, async rpc => {
    const configured = await rpc("hub/configure", {manifests: [
      subscriptionManifest("kimi", "Kimi Code", path.join(home, ".local", "bin", "kimi"), "@moonshot-ai/kimi-code@2.10.0"),
    ]});
    assert.deepEqual(configured, {ok: true, count: 1});

    const status = await rpc("agents/authStatus", {agentId: "kimi"});
    assert.equal(status.loggedIn, true);
    assert.equal(status.tokenExpiresAt, refreshExpSec * 1000);
    assert.equal(status.tokenExpired, false);

    const pool = await rpc("accounts/list", {agentId: "kimi"});
    assert.equal(pool.pool.live.tokenExpiresAt, refreshExpSec * 1000);
    assert.equal(pool.pool.live.tokenExpired, false);

    const bothExpired = nowSec - 120;
    await writeCredentials({
      access_token: jwtWithExp(bothExpired),
      refresh_token: jwtWithExp(bothExpired),
      expires_at: bothExpired,
      scope: "kimi-code",
      token_type: "Bearer",
      expires_in: 900,
    });
    const expiredStatus = await rpc("agents/authStatus", {agentId: "kimi"});
    assert.equal(expiredStatus.loggedIn, true);
    assert.equal(expiredStatus.tokenExpiresAt, bothExpired * 1000);
    assert.equal(expiredStatus.tokenExpired, true);
  });
}

async function kimiQuotaRefreshFlow(home) {
  const credentials = path.join(home, ".kimi-code", "credentials", "kimi-code.json");
  await fs.mkdir(path.dirname(credentials), {recursive: true});
  const nowSec = Math.floor(Date.now() / 1000);
  const expiredAccessSec = nowSec - 60;
  const newAccessExpSec = nowSec + 900;
  const rotatedRefreshExpSec = nowSec + 20 * 24 * 3600 + 3600;
  const oldAccessToken = "kimi-expired-access-token";
  const oldRefreshToken = jwtWithExp(nowSec + 20 * 24 * 3600);
  const newAccessToken = jwtWithExp(newAccessExpSec);
  const newRefreshToken = jwtWithExp(rotatedRefreshExpSec);
  const staleOpaqueAccess = "kimi-stale-opaque-access";
  const refreshFor401 = "kimi-refresh-for-401";
  const newAccessToken2 = jwtWithExp(nowSec + 600);
  const newRefreshToken2 = jwtWithExp(nowSec + 10 * 24 * 3600);
  const invalidAccessToken = "kimi-expired-access-invalid-refresh";
  const invalidRefreshToken = "kimi-invalid-refresh-token";
  const writeCredentials = async (data, mode = 0o600) => {
    await fs.writeFile(credentials, JSON.stringify(data), {mode});
    await fs.chmod(credentials, mode);
  };
  await writeCredentials({
    access_token: oldAccessToken,
    refresh_token: oldRefreshToken,
    expires_at: expiredAccessSec,
    scope: "kimi-code",
    token_type: "Bearer",
    expires_in: 900,
    email: "kimi@example.test",
  });
  const initialRaw = await fs.readFile(credentials, "utf8");
  const initialCredHash = createHash("sha256").update(initialRaw.trim()).digest("hex");

  const requestLog = path.join(home, "kimi-refresh-log.jsonl");
  const mockFetchPath = path.join(home, "kimi-refresh-fetch.mjs");
  const quote = JSON.stringify;
  await fs.writeFile(mockFetchPath, `
import {appendFileSync} from "node:fs";
const logFile = ${quote(requestLog)};
const reply = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {"content-type": "application/json"},
});
const json = (body, status = 200) => reply(body, status);
const oldRefreshToken = ${quote(oldRefreshToken)};
const newAccessToken = ${quote(newAccessToken)};
const newRefreshToken = ${quote(newRefreshToken)};
const refreshFor401 = ${quote(refreshFor401)};
const newAccessToken2 = ${quote(newAccessToken2)};
const newRefreshToken2 = ${quote(newRefreshToken2)};
const invalidRefreshToken = ${quote(invalidRefreshToken)};
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input?.url ?? String(input);
  const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
  const body = typeof init.body === "string" ? init.body : "";
  appendFileSync(logFile, JSON.stringify({url, method: init.method ?? "GET", headers, body}) + "\\n");
  if (url === "https://auth.kimi.com/api/oauth/token") {
    const params = new URLSearchParams(body);
    if (params.get("client_id") !== "17e5f671-d194-4dfb-9706-5516cb48c098") {
      return json({error: "invalid_client"}, 400);
    }
    if (params.get("grant_type") !== "refresh_token") {
      return json({error: "unsupported_grant_type"}, 400);
    }
    const refreshToken = params.get("refresh_token");
    if (refreshToken === oldRefreshToken) {
      return json({access_token: newAccessToken, refresh_token: newRefreshToken, expires_in: 900, scope: "kimi-code", token_type: "Bearer"});
    }
    if (refreshToken === refreshFor401) {
      return json({access_token: newAccessToken2, refresh_token: newRefreshToken2, expires_in: 900, scope: "kimi-code", token_type: "Bearer"});
    }
    if (refreshToken === invalidRefreshToken) {
      return json({error: "invalid_grant", error_description: "refresh token expired"}, 400);
    }
    return json({error: "invalid_grant"}, 400);
  }
  if (url === "https://api.kimi.com/coding/v1/usages") {
    const auth = headers.authorization ?? "";
    if (auth === "Bearer " + newAccessToken) {
      return json({
        usages: {
          limit_5h: {used_ratio: 0.4, reset_time: "2026-12-16T12:00:00Z"},
          limit_7d: {used_ratio: 0.125, reset_time: "2026-12-20T00:00:00Z"},
          limit_month_total: {used_ratio: 0.375, reset_time: "2027-01-01T00:00:00Z"},
        },
        boosterWallet: {
          balance: {type: "BOOSTER", amount: 200000000, amountLeft: 125000000},
          monthlyChargeLimitEnabled: true,
          monthlyChargeLimit: {priceInCents: 500, currency: "USD"},
          monthlyUsed: {priceInCents: 120, currency: "USD"},
        },
      });
    }
    if (auth === "Bearer " + newAccessToken2) {
      return json({
        usages: {
          limit_5h: {used_ratio: 0.25, reset_time: "2026-12-16T16:00:00Z"},
          limit_7d: {used_ratio: 0.5, reset_time: "2026-12-23T00:00:00Z"},
        },
        boosterWallet: {balanceCents: 321, totalCents: 1000, currency: "CNY"},
      });
    }
    return json({error: {message: "The API Key appears to be invalid or may have expired.", type: "invalid_authentication_error"}}, 401);
  }
  return json({error: "unexpected request", url}, 404);
};
`.trimStart());
  const readLog = async () => {
    try {
      const raw = await fs.readFile(requestLog, "utf8");
      return raw.trim() ? raw.trim().split("\n").map(line => JSON.parse(line)) : [];
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  };
  await withHub(home, async rpc => {
    const configured = await rpc("hub/configure", {manifests: [
      subscriptionManifest("kimi", "Kimi Code", path.join(home, ".local", "bin", "kimi"), "@moonshot-ai/kimi-code@2.10.0"),
    ]});
    assert.deepEqual(configured, {ok: true, count: 1});

    // Phase A: expired access token is refreshed proactively before /usages, then rotated atomically.
    const beforeA = Date.now();
    const phaseA = await rpc("accounts/quotaRefresh", {agentId: "kimi", fast: false, force: true});
    const afterA = Date.now();
    const kq = phaseA.quotas?.kimi;
    assert.ok(kq, "Kimi quota snapshot must be returned after token refresh");
    assert.equal(kq.fiveHourUsedPercent, 40);
    assert.equal(kq.weeklyUsedPercent, 13);
    assert.equal(kq.windows?.length, 3);
    assert.equal(kq.windows[0].label, "5 小时额度");
    assert.equal(kq.windows[0].usedPercentPrecise, 40);
    assert.equal(kq.windows[0].resetTime, "2026-12-16T12:00:00Z");
    assert.equal(kq.windows[1].label, "7 天额度");
    assert.equal(kq.windows[1].usedPercentPrecise, 12.5);
    assert.equal(kq.windows[2].label, "月度额度");
    assert.equal(kq.windows[2].usedPercentPrecise, 37.5);
    assert.equal(kq.creditsSummary, "1.25 / 2.00 USD");
    assert.equal(kq.tokenExpiresAt, rotatedRefreshExpSec * 1000);
    assert.equal(kq.tokenExpired, false);
    assert.equal(kq.credHash, phaseA.pools?.kimi?.live?.credHash);
    assert.notEqual(kq.credHash, initialCredHash);
    assert.ok(!JSON.stringify(phaseA).includes(newAccessToken));
    assert.ok(!JSON.stringify(phaseA).includes(newRefreshToken));

    const storedA = JSON.parse(await fs.readFile(credentials, "utf8"));
    assert.equal(storedA.access_token, newAccessToken);
    assert.equal(storedA.refresh_token, newRefreshToken);
    assert.equal(storedA.email, "kimi@example.test");
    assert.equal(storedA.token_type, "Bearer");
    assert.equal(storedA.expires_in, 900);
    assert.ok(storedA.expires_at >= Math.floor(beforeA / 1000) + 900);
    assert.ok(storedA.expires_at <= Math.floor(afterA / 1000) + 901);
    const rawA = await fs.readFile(credentials, "utf8");
    assert.equal(kq.credHash, createHash("sha256").update(rawA.trim()).digest("hex"));
    assert.equal((await fs.stat(credentials)).mode & 0o777, 0o600);
    assert.deepEqual((await fs.readdir(path.dirname(credentials))).filter(name => name.endsWith(".tmp")), []);

    const logA = (await readLog());
    const tokenPostsA = logA.filter(entry => entry.url === "https://auth.kimi.com/api/oauth/token");
    assert.equal(tokenPostsA.length, 1);
    assert.equal(tokenPostsA[0].method, "POST");
    assert.ok((tokenPostsA[0].headers["content-type"] ?? "").includes("application/x-www-form-urlencoded"));
    const tokenBodyA = new URLSearchParams(tokenPostsA[0].body);
    assert.equal(tokenBodyA.get("client_id"), "17e5f671-d194-4dfb-9706-5516cb48c098");
    assert.equal(tokenBodyA.get("grant_type"), "refresh_token");
    assert.equal(tokenBodyA.get("refresh_token"), oldRefreshToken);
    assert.equal(logA.filter(entry => entry.url === "https://api.kimi.com/coding/v1/usages").length, 1);
    assert.equal(logA.find(entry => entry.url === "https://api.kimi.com/coding/v1/usages").headers.authorization, `Bearer ${newAccessToken}`);

    // Phase B: opaque unexpired token rejected with 401 triggers forced refresh and retry.
    await writeCredentials({
      access_token: staleOpaqueAccess,
      refresh_token: refreshFor401,
      expires_at: nowSec + 3600,
      scope: "kimi-code",
      token_type: "Bearer",
      expires_in: 900,
    });
    const phaseBStart = (await readLog()).length;
    const phaseB = await rpc("accounts/quotaRefresh", {agentId: "kimi", fast: false, force: true});
    const bq = phaseB.quotas?.kimi;
    assert.ok(bq);
    assert.equal(bq.fiveHourUsedPercent, 25);
    assert.equal(bq.weeklyUsedPercent, 50);
    assert.equal(bq.creditsSummary, "3.21 / 10.00 CNY");
    assert.equal(bq.windows?.length, 2);
    assert.equal(bq.credHash, phaseB.pools?.kimi?.live?.credHash);
    const storedB = JSON.parse(await fs.readFile(credentials, "utf8"));
    assert.equal(storedB.access_token, newAccessToken2);
    assert.equal(storedB.refresh_token, newRefreshToken2);
    assert.equal((await fs.stat(credentials)).mode & 0o777, 0o600);
    const logB = (await readLog()).slice(phaseBStart);
    assert.equal(logB[0].url, "https://api.kimi.com/coding/v1/usages");
    assert.equal(logB[0].headers.authorization, `Bearer ${staleOpaqueAccess}`);
    assert.equal(logB[1].url, "https://auth.kimi.com/api/oauth/token");
    assert.equal(new URLSearchParams(logB[1].body).get("refresh_token"), refreshFor401);
    assert.equal(logB[2].url, "https://api.kimi.com/coding/v1/usages");
    assert.equal(logB[2].headers.authorization, `Bearer ${newAccessToken2}`);

    // Phase C: invalid refresh must leave the credential file untouched and return no quota windows.
    await writeCredentials({
      access_token: invalidAccessToken,
      refresh_token: invalidRefreshToken,
      expires_at: nowSec - 60,
      scope: "kimi-code",
      token_type: "Bearer",
      expires_in: 900,
    });
    const beforeC = await fs.readFile(credentials, "utf8");
    const phaseCStart = (await readLog()).length;
    const phaseC = await rpc("accounts/quotaRefresh", {agentId: "kimi", fast: false, force: true});
    const cq = phaseC.quotas?.kimi;
    assert.ok(cq);
    assert.ok(!Array.isArray(cq.windows) || cq.windows.length === 0);
    assert.equal(cq.fiveHourUsedPercent ?? null, null);
    assert.equal(await fs.readFile(credentials, "utf8"), beforeC);
    assert.equal((await fs.stat(credentials)).mode & 0o777, 0o600);
    const logC = (await readLog()).slice(phaseCStart);
    assert.equal(logC.filter(entry => entry.url === "https://auth.kimi.com/api/oauth/token").length, 1);
    const statusAfterC = await rpc("agents/authStatus", {agentId: "kimi"});
    assert.equal(statusAfterC.loggedIn, true);
    assert.equal(statusAfterC.tokenExpired, true);
  }, {
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(mockFetchPath).href}`.trim(),
  });
}

async function minimaxSessionExpiryFlow(home) {
  const nowMs = Date.now();
  const authDir = path.join(home, ".minimax", "auth", "prod", "cn", "mcode-public");
  const authFile = path.join(authDir, "auth.json");
  const stateFile = path.join(authDir, "auth-state.json");
  const recordKey = "com.minimax.mcode.oauth.prod.cn\u0000acct";
  const writeCredential = async ({accessToken, refreshToken, expiresAtMs, generation = 1, status = "authenticated"}) => {
    await fs.mkdir(authDir, {recursive: true});
    await fs.writeFile(stateFile, JSON.stringify({
      schemaVersion: 2,
      status,
      storeKind: "file",
      clientId: "mcode-public",
      scopes: ["agent.default"],
      audience: "agent-backend",
      buildEnv: "prod",
      region: "cn",
      generation,
      expiresAtMs,
    }));
    await fs.writeFile(authFile, JSON.stringify({
      schemaVersion: 1,
      records: {
        [recordKey]: {
          schemaVersion: 1,
          accessToken,
          refreshToken,
          tokenType: "Bearer",
          clientId: "mcode-public",
          scopes: ["agent.default"],
          audience: "agent-backend",
          expiresAtMs,
          generation,
          loginEpoch: "01234567-89ab-cdef-0123-456789abcdef",
        },
      },
    }));
  };
  await withHub(home, async rpc => {
    const configured = await rpc("hub/configure", {manifests: [
      subscriptionManifest("minimax", "MiniMax Code", path.join(home, ".local", "bin", "mcode"), "@minimax-ai/code@0.8.8"),
    ]});
    assert.deepEqual(configured, {ok: true, count: 1});

    // Real MiniMax access tokens live about 12 hours; the CLI refreshes them with the stored refresh token.
    await writeCredential({accessToken: "token-minimax-expired", refreshToken: "token-minimax-refresh", expiresAtMs: nowMs - 60_000});
    const expiredStatus = await rpc("agents/authStatus", {agentId: "minimax"});
    assert.equal(expiredStatus.loggedIn, true);
    assert.equal(expiredStatus.tokenExpired, false);
    assert.equal(expiredStatus.tokenExpiresAt, null);
    const expiredPool = await rpc("accounts/list", {agentId: "minimax"});
    assert.equal(expiredPool.pool.live.exists, true);
    assert.equal(expiredPool.pool.live.tokenExpired, false);
    assert.equal(expiredPool.pool.live.tokenExpiresAt, null);

    // A fresh 12 hour access token must not be presented as the login session expiry either.
    await writeCredential({accessToken: "token-minimax-fresh", refreshToken: "token-minimax-refresh", expiresAtMs: nowMs + 12 * 3600 * 1000});
    const freshStatus = await rpc("agents/authStatus", {agentId: "minimax"});
    assert.equal(freshStatus.loggedIn, true);
    assert.equal(freshStatus.tokenExpired, false);
    assert.equal(freshStatus.tokenExpiresAt, null);

    // Without a refresh token the access token expiry is the only credential deadline.
    await writeCredential({accessToken: "token-minimax-access-only", refreshToken: "", expiresAtMs: nowMs - 60_000});
    const accessOnlyStatus = await rpc("agents/authStatus", {agentId: "minimax"});
    assert.equal(accessOnlyStatus.loggedIn, true);
    assert.equal(accessOnlyStatus.tokenExpiresAt, nowMs - 60_000);
    assert.equal(accessOnlyStatus.tokenExpired, true);

    // A revoked CLI session is not reported as logged in.
    await writeCredential({accessToken: "token-minimax-revoked", refreshToken: "token-minimax-refresh", expiresAtMs: nowMs - 60_000, status: "expired"});
    const revokedStatus = await rpc("agents/authStatus", {agentId: "minimax"});
    assert.equal(revokedStatus.loggedIn, false);
  });
}

async function minimaxQuotaRefreshFlow(home) {
  const authDir = path.join(home, ".minimax", "auth", "prod", "cn", "mcode-public");
  const authFile = path.join(authDir, "auth.json");
  const stateFile = path.join(authDir, "auth-state.json");
  const recordKey = "com.minimax.mcode.oauth.prod.cn\u0000acct";
  const nowMs = Date.now();
  const oldAccessToken = "minimax-expired-access-token";
  const oldRefreshToken = "minimax-refresh-token";
  const newAccessToken = "minimax-rotated-access-token";
  const newRefreshToken = "minimax-rotated-refresh-token";
  const staleOpaqueAccess = "minimax-unexpired-but-rejected";
  const refreshFor401 = "minimax-refresh-for-401";
  const secondAccessToken = "minimax-rotated-access-token-2";
  const secondRefreshToken = "minimax-rotated-refresh-token-2";
  const invalidAccessToken = "minimax-expired-invalid-refresh";
  const invalidRefreshToken = "minimax-invalid-refresh-token";
  const planExpiresAtMs = 1_800_000_000_000;
  const fiveResetMs = 1_799_900_000_000;
  const weekResetMs = 1_800_100_000_000;
  const initialExpiresAtMs = nowMs - 60_000;
  const writeCredential = async ({accessToken, refreshToken, expiresAtMs, generation = 1}) => {
    await fs.mkdir(authDir, {recursive: true});
    await fs.writeFile(stateFile, JSON.stringify({
      schemaVersion: 2,
      status: "authenticated",
      storeKind: "file",
      clientId: "mcode-public",
      scopes: ["agent.default"],
      audience: "agent-backend",
      buildEnv: "prod",
      region: "cn",
      generation,
      expiresAtMs,
    }), {mode: 0o600});
    await fs.chmod(stateFile, 0o600);
    await fs.writeFile(authFile, JSON.stringify({
      schemaVersion: 1,
      records: {
        [recordKey]: {
          schemaVersion: 1,
          accessToken,
          refreshToken,
          tokenType: "Bearer",
          clientId: "mcode-public",
          scopes: ["agent.default"],
          audience: "agent-backend",
          expiresAtMs,
          generation,
          loginEpoch: "01234567-89ab-cdef-0123-456789abcdef",
        },
      },
    }), {mode: 0o600});
    await fs.chmod(authFile, 0o600);
  };
  await writeCredential({accessToken: oldAccessToken, refreshToken: oldRefreshToken, expiresAtMs: initialExpiresAtMs});
  const initialCredHash = createHash("sha256")
    .update(JSON.stringify([oldAccessToken, oldRefreshToken, initialExpiresAtMs]))
    .digest("hex");
  const requestLog = path.join(home, "minimax-refresh-log.jsonl");
  const mockFetchPath = path.join(home, "minimax-refresh-fetch.mjs");
  const quote = JSON.stringify;
  await fs.writeFile(mockFetchPath, `
import {appendFileSync} from "node:fs";
const logFile = ${quote(requestLog)};
const reply = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {"content-type": "application/json"},
});
const tokens = {
  oldRefreshToken: ${quote(oldRefreshToken)},
  newAccessToken: ${quote(newAccessToken)},
  newRefreshToken: ${quote(newRefreshToken)},
  refreshFor401: ${quote(refreshFor401)},
  secondAccessToken: ${quote(secondAccessToken)},
  secondRefreshToken: ${quote(secondRefreshToken)},
  invalidRefreshToken: ${quote(invalidRefreshToken)},
};
const planExpiresAtMs = ${planExpiresAtMs};
const fiveResetMs = ${fiveResetMs};
const weekResetMs = ${weekResetMs};
function apiReply(url, token) {
  if (url.startsWith("https://agent.minimaxi.com/v1/api/user/info?")) {
    return reply({data: {userInfo: {realUserID: "acct-42", userEmail: "dev@example.test", userName: "Dev"}}});
  }
  if (url.startsWith("https://agent.minimaxi.com/matrix/api/v1/user/get_user_extra_info?")) {
    return reply({data: {workspaces: [{
      workspace_type: 0,
      workspace_id: 12345,
      has_token_plan: true,
      op_group_id: "grp-minimax",
      token_plan_tier: "M Plan",
      token_plan_expires_at: planExpiresAtMs,
      op_credit_summary: {total_remaining_amount: "12.5"},
    }]}});
  }
  if (url.startsWith("https://agent.minimaxi.com/matrix/api/v1/commerce/get_membership_info?")) {
    return reply({data: {
      has_token_plan: true,
      op_group_id: "grp-minimax",
      token_plan_tier: "M Plan",
      token_plan_expires_at: planExpiresAtMs,
    }});
  }
  if (url.startsWith("https://www.minimaxi.com/v1/api/openplatform/coding_plan/remains?")) {
    const second = token === tokens.secondAccessToken;
    return reply({
      base_resp: {status_code: 0},
      model_remains: [{
        model_name: "MiniMax-M3",
        current_interval_status: 1,
        current_interval_remaining_percent: second ? 75 : 70,
        current_interval_total_count: 100,
        current_interval_usage_count: second ? 25 : 30,
        end_time: fiveResetMs,
        current_weekly_status: 1,
        current_weekly_remaining_percent: second ? 50 : 40,
        current_weekly_total_count: 100,
        current_weekly_usage_count: second ? 50 : 60,
        weekly_end_time: weekResetMs,
      }],
    });
  }
  return reply({error: "unexpected request", url}, 404);
}
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input?.url ?? String(input);
  const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
  const body = typeof init.body === "string" ? init.body : "";
  appendFileSync(logFile, JSON.stringify({url, method: init.method ?? "GET", headers, body}) + "\\n");
  if (url === "https://account.minimax.cn/oauth2/token") {
    const params = new URLSearchParams(body);
    if (params.get("client_id") !== "mcode-public" || params.get("grant_type") !== "refresh_token"
      || params.get("scope") !== "agent.default" || params.get("audience") !== "agent-backend") {
      return reply({error: "invalid_request"}, 400);
    }
    const refreshToken = params.get("refresh_token");
    if (refreshToken === tokens.oldRefreshToken) {
      return reply({access_token: tokens.newAccessToken, refresh_token: tokens.newRefreshToken, expires_in: 900, scope: "agent.default", token_type: "Bearer"});
    }
    if (refreshToken === tokens.refreshFor401) {
      return reply({access_token: tokens.secondAccessToken, refresh_token: tokens.secondRefreshToken, expires_in: 900, scope: "agent.default", token_type: "Bearer"});
    }
    if (refreshToken === tokens.invalidRefreshToken) {
      return reply({error: "invalid_grant", error_description: "refresh token expired"}, 400);
    }
    return reply({error: "invalid_grant"}, 400);
  }
  const auth = headers.authorization ?? "";
  if (url.startsWith("https://agent.minimaxi.com/") || url.startsWith("https://www.minimaxi.com/")) {
    if (auth === "Bearer " + tokens.newAccessToken || auth === "Bearer " + tokens.secondAccessToken) {
      return apiReply(url, auth.slice(7));
    }
    return reply({error: "unauthorized"}, 401);
  }
  return reply({error: "unexpected request", url}, 404);
};
`.trimStart());
  const readLog = async () => {
    try {
      const raw = await fs.readFile(requestLog, "utf8");
      return raw.trim() ? raw.trim().split("\n").map(line => JSON.parse(line)) : [];
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  };
  await withHub(home, async rpc => {
    const configured = await rpc("hub/configure", {manifests: [
      subscriptionManifest("minimax", "MiniMax Code", path.join(home, ".local", "bin", "mcode"), "@minimax-ai/code@0.8.8"),
    ]});
    assert.deepEqual(configured, {ok: true, count: 1});

    // Phase A: expired access token triggers CLI-protocol refresh and atomic write-back.
    const beforeA = Date.now();
    const phaseA = await rpc("accounts/quotaRefresh", {agentId: "minimax", fast: false, force: true});
    const afterA = Date.now();
    const mq = phaseA.quotas?.minimax;
    assert.ok(mq, "MiniMax quota snapshot must be returned after token refresh");
    assert.equal(mq.fiveHourUsedPercent, 30);
    assert.equal(mq.weeklyUsedPercent, 60);
    assert.equal(mq.email, "dev@example.test");
    assert.equal(mq.tier, "M Plan");
    assert.equal(mq.planExpiresAtMs, planExpiresAtMs);
    assert.equal(mq.tokenExpiresAt, null);
    assert.equal(mq.tokenExpired, false);
    assert.equal(mq.windows.length, 2);
    assert.equal(mq.windows[0].label, "5 小时额度");
    assert.equal(mq.windows[0].resetTime, new Date(fiveResetMs).toISOString());
    assert.equal(mq.windows[1].label, "7 天额度");
    assert.equal(mq.windows[1].resetTime, new Date(weekResetMs).toISOString());
    assert.equal(mq.credHash, phaseA.pools?.minimax?.live?.credHash);
    assert.notEqual(mq.credHash, initialCredHash);
    assert.ok(!JSON.stringify(phaseA).includes(newAccessToken));
    assert.ok(!JSON.stringify(phaseA).includes(newRefreshToken));

    const storedAuthA = JSON.parse(await fs.readFile(authFile, "utf8"));
    const storedRecordA = storedAuthA.records[recordKey];
    assert.equal(storedRecordA.accessToken, newAccessToken);
    assert.equal(storedRecordA.refreshToken, newRefreshToken);
    assert.equal(storedRecordA.tokenType, "Bearer");
    assert.equal(storedRecordA.clientId, "mcode-public");
    assert.deepEqual(storedRecordA.scopes, ["agent.default"]);
    assert.equal(storedRecordA.audience, "agent-backend");
    assert.equal(storedRecordA.generation, 2);
    assert.equal(storedRecordA.loginEpoch, "01234567-89ab-cdef-0123-456789abcdef");
    assert.ok(storedRecordA.expiresAtMs >= beforeA + 900_000);
    assert.ok(storedRecordA.expiresAtMs <= afterA + 901_000);
    const storedStateA = JSON.parse(await fs.readFile(stateFile, "utf8"));
    assert.equal(storedStateA.status, "authenticated");
    assert.equal(storedStateA.generation, 2);
    assert.equal(storedStateA.expiresAtMs, storedRecordA.expiresAtMs);
    assert.equal(storedStateA.buildEnv, "prod");
    assert.equal(storedStateA.region, "cn");
    assert.equal((await fs.stat(authFile)).mode & 0o777, 0o600);
    assert.equal((await fs.stat(stateFile)).mode & 0o777, 0o600);
    const authDirNamesA = await fs.readdir(authDir);
    assert.deepEqual(authDirNamesA.filter(name => name.endsWith(".tmp") || name === "auth.lock.lock"), []);
    const expectedHashA = createHash("sha256")
      .update(JSON.stringify([newAccessToken, newRefreshToken, storedRecordA.expiresAtMs]))
      .digest("hex");
    assert.equal(mq.credHash, expectedHashA);

    const logA = await readLog();
    const tokenPostsA = logA.filter(entry => entry.url === "https://account.minimax.cn/oauth2/token");
    assert.equal(tokenPostsA.length, 1);
    assert.equal(tokenPostsA[0].method, "POST");
    assert.ok((tokenPostsA[0].headers["content-type"] ?? "").includes("application/x-www-form-urlencoded"));
    const tokenBodyA = new URLSearchParams(tokenPostsA[0].body);
    assert.equal(tokenBodyA.get("client_id"), "mcode-public");
    assert.equal(tokenBodyA.get("grant_type"), "refresh_token");
    assert.equal(tokenBodyA.get("refresh_token"), oldRefreshToken);
    assert.equal(tokenBodyA.get("scope"), "agent.default");
    assert.equal(tokenBodyA.get("audience"), "agent-backend");
    assert.equal(logA[0].url, "https://account.minimax.cn/oauth2/token");
    assert.ok(logA[1].url.startsWith("https://agent.minimaxi.com/v1/api/user/info?"));
    assert.equal(logA[1].headers.authorization, `Bearer ${newAccessToken}`);
    assert.ok(logA.filter(entry => entry.url.startsWith("https://agent.minimaxi.com/") || entry.url.startsWith("https://www.minimaxi.com/"))
      .every(entry => entry.headers.authorization === `Bearer ${newAccessToken}`));

    const statusAfterA = await rpc("agents/authStatus", {agentId: "minimax"});
    assert.equal(statusAfterA.loggedIn, true);
    assert.equal(statusAfterA.tokenExpired, false);
    assert.equal(statusAfterA.tokenExpiresAt, null);

    // Phase B: opaque unexpired access token rejected with 401 triggers forced refresh and retry.
    await writeCredential({accessToken: staleOpaqueAccess, refreshToken: refreshFor401, expiresAtMs: nowMs + 3600_000});
    const phaseBStart = (await readLog()).length;
    const phaseB = await rpc("accounts/quotaRefresh", {agentId: "minimax", fast: false, force: true});
    const bq = phaseB.quotas?.minimax;
    assert.ok(bq);
    assert.equal(bq.fiveHourUsedPercent, 25);
    assert.equal(bq.weeklyUsedPercent, 50);
    assert.equal(bq.tokenExpiresAt, null);
    assert.equal(bq.tokenExpired, false);
    assert.equal(bq.credHash, phaseB.pools?.minimax?.live?.credHash);
    const storedAuthB = JSON.parse(await fs.readFile(authFile, "utf8"));
    const storedRecordB = storedAuthB.records[recordKey];
    assert.equal(storedRecordB.accessToken, secondAccessToken);
    assert.equal(storedRecordB.refreshToken, secondRefreshToken);
    assert.equal((await fs.stat(authFile)).mode & 0o777, 0o600);
    const logB = (await readLog()).slice(phaseBStart);
    assert.ok(logB[0].url.startsWith("https://agent.minimaxi.com/v1/api/user/info?"));
    assert.equal(logB[0].headers.authorization, `Bearer ${staleOpaqueAccess}`);
    assert.equal(logB[1].url, "https://account.minimax.cn/oauth2/token");
    assert.equal(new URLSearchParams(logB[1].body).get("refresh_token"), refreshFor401);
    assert.ok(logB[2].url.startsWith("https://agent.minimaxi.com/v1/api/user/info?"));
    assert.equal(logB[2].headers.authorization, `Bearer ${secondAccessToken}`);

    // Phase C: invalid refresh must leave both credential files untouched.
    await writeCredential({accessToken: invalidAccessToken, refreshToken: invalidRefreshToken, expiresAtMs: nowMs - 60_000});
    const beforeAuthC = await fs.readFile(authFile, "utf8");
    const beforeStateC = await fs.readFile(stateFile, "utf8");
    const phaseCStart = (await readLog()).length;
    const phaseC = await rpc("accounts/quotaRefresh", {agentId: "minimax", fast: false, force: true});
    const cq = phaseC.quotas?.minimax;
    assert.ok(cq);
    assert.ok(!Array.isArray(cq.windows) || cq.windows.length === 0);
    assert.equal(cq.fiveHourUsedPercent ?? null, null);
    assert.equal(await fs.readFile(authFile, "utf8"), beforeAuthC);
    assert.equal(await fs.readFile(stateFile, "utf8"), beforeStateC);
    assert.equal((await fs.stat(authFile)).mode & 0o777, 0o600);
    assert.equal((await fs.stat(stateFile)).mode & 0o777, 0o600);
    const logC = (await readLog()).slice(phaseCStart);
    assert.equal(logC.filter(entry => entry.url === "https://account.minimax.cn/oauth2/token").length, 1);
    assert.equal(new URLSearchParams(logC.find(entry => entry.url === "https://account.minimax.cn/oauth2/token").body).get("refresh_token"), invalidRefreshToken);
  }, {
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(mockFetchPath).href}`.trim(),
  });
}

const providerFixtureSource = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const kind = process.argv[3] || "kimi";
const logFile = process.env.FIXTURE_LOG;
function append(entry) {
  fs.appendFileSync(logFile, JSON.stringify(entry) + "\n");
}
function configPath() {
  const dataDir = kind === "kimi"
    ? (process.env.KIMI_CODE_HOME || path.join(process.env.HOME || "", ".kimi-code"))
    : (process.env.MINIMAX_DATA_DIR || path.join(process.env.HOME || "", ".minimax"));
  return {dataDir, file: path.join(dataDir, kind === "kimi" ? "config.toml" : "config.yaml")};
}
function readConfigText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  }
}
function defaultModel(text) {
  if (kind === "kimi") {
    const match = text && /default_model\s*=\s*"([^"]+)"/.exec(text);
    return match ? match[1] : "kimi-code/kimi-for-coding";
  }
  const match = text && /defaultModel:\s*"([^"]+)"/.exec(text);
  return match ? match[1] : "minimax/MiniMax-M4";
}
const initial = configPath();
append({
  event: "startup",
  kind,
  env: {
    KIMI_CODE_HOME: process.env.KIMI_CODE_HOME || null,
    KIMI_MODEL_NAME: process.env.KIMI_MODEL_NAME || null,
    MINIMAX_DATA_DIR: process.env.MINIMAX_DATA_DIR || null,
    MAVIS_DATA_DIR: process.env.MAVIS_DATA_DIR || null,
    MINIMAX_PROFILE: process.env.MINIMAX_PROFILE || null,
    MAVIS_PROFILE: process.env.MAVIS_PROFILE || null,
    GALIAIS_GATEWAY_TOKEN: process.env.GALIAIS_GATEWAY_TOKEN || null,
  },
  configFile: initial.file,
  configText: readConfigText(initial.file),
});
function configOptions(model) {
  if (kind === "kimi") {
    return [
      {type: "select", id: "model", name: "Model", category: "model", currentValue: model, options: [
        {value: model, name: model},
        {value: "kimi-code/kimi-for-coding", name: "Subscription"},
      ]},
      {type: "select", id: "thinking", name: "Thinking", category: "thought_level", currentValue: "high", options: [
        {value: "low", name: "Low"},
        {value: "high", name: "High"},
      ]},
      {type: "select", id: "mode", name: "Mode", category: "mode", currentValue: "default", options: [
        {value: "default", name: "Default"},
        {value: "plan", name: "Plan"},
      ]},
    ];
  }
  return [
    {type: "select", id: "permissionMode", name: "Permission mode", category: "_permission", currentValue: "auto", options: [
      {value: "default", name: "Ask"},
      {value: "auto", name: "Auto"},
      {value: "bypassPermissions", name: "Full access"},
    ]},
    {type: "select", id: "model", name: "Model", category: "model", currentValue: model, options: [
      {value: model, name: model},
      {value: "minimax/MiniMax-M4", name: "M4"},
    ]},
    {type: "select", id: "thinkingEffort", name: "Thinking effort", category: "thought_level", currentValue: "high", options: [
      {value: "low", name: "Low"},
      {value: "high", name: "High"},
    ]},
  ];
}
function sessionResult() {
  const cfg = configPath();
  const model = defaultModel(readConfigText(cfg.file));
  const sessionId = kind === "kimi" ? "kimi-native-session" : "minimax-native-session";
  if (kind === "kimi") {
    return {sessionId, configOptions: configOptions(model), modes: {currentModeId: "default", availableModes: [{id: "default"}, {id: "plan"}]}};
  }
  return {
    sessionId,
    models: {currentModelId: model, availableModels: [{modelId: model, name: model}, {modelId: "minimax/MiniMax-M4", name: "M4"}]},
    configOptions: configOptions(model),
    modes: {currentModeId: "default", availableModes: [{id: "default"}, {id: "plan"}]},
  };
}
const rl = readline.createInterface({input: process.stdin});
rl.on("line", line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.id === undefined) return;
  const reply = result => process.stdout.write(JSON.stringify({jsonrpc: "2.0", id: message.id, result}) + "\n");
  if (message.method === "initialize") {
    return reply({
      protocolVersion: 1,
      agentCapabilities: {loadSession: true, sessionCapabilities: {resume: {}, fork: {}}, promptCapabilities: {image: true}},
      agentInfo: {name: kind, version: "fixture"},
    });
  }
  if (message.method === "session/new") return reply(sessionResult());
  if (message.method === "session/resume" || message.method === "session/load") return reply(sessionResult());
  if (message.method === "session/set_model") {
    append({event: "set_model", kind, modelId: message.params && message.params.modelId});
    return reply({});
  }
  if (message.method === "session/set_config_option") {
    const configId = message.params && message.params.configId;
    const value = message.params && message.params.value;
    append({event: "set_config_option", kind, configId, value});
    if (configId === "model") {
      const cfg = configPath();
      const options = configOptions(value).map(option => option.id === "model"
        ? {...option, currentValue: value, options: [{value, name: value}]}
        : option);
      return reply({configOptions: options});
    }
    return reply({configOptions: configOptions(defaultModel(readConfigText(cfg.file)))});
  }
  if (message.method === "session/prompt") {
    append({event: "prompt", kind, sessionId: message.params && message.params.sessionId});
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {sessionId: message.params && message.params.sessionId, update: {sessionUpdate: "agent_message_chunk", content: {type: "text", text: "fixture-ok"}}},
    }) + "\n");
    return reply({stopReason: "end_turn"});
  }
  return reply({});
});
`;

async function providerRoutingFlow(home) {
  const fixturePath = path.join(home, "fixture-acp.cjs");
  await fs.writeFile(fixturePath, providerFixtureSource, "utf8");
  const logFile = path.join(home, "fixture.log");
  const kimiBaseDir = path.join(home, ".kimi-code");
  const minimaxBaseDir = path.join(home, ".minimax");
  const baseKimiConfig = [
    'default_model = "kimi-code/kimi-for-coding"',
    "",
    '[providers."managed:kimi-code"]',
    'type = "kimi"',
    'base_url = "https://api.kimi.com/coding/v1"',
    'api_key_env = "KIMI_TEST_KEY"',
    "",
    '[models."kimi-code/kimi-for-coding"]',
    'provider = "managed:kimi-code"',
    'model = "kimi-for-coding"',
    "max_context_size = 128000",
    "",
  ].join("\n");
  await fs.mkdir(kimiBaseDir, {recursive: true});
  await fs.writeFile(path.join(kimiBaseDir, "config.toml"), baseKimiConfig, {mode: 0o600});
  await fs.writeFile(path.join(kimiBaseDir, "AGENTS.md"), "# kim fixture\n");
  await fs.mkdir(minimaxBaseDir, {recursive: true});
  await fs.writeFile(path.join(minimaxBaseDir, "config.yaml"), "logLevel: info\ndefaultModel: minimax/MiniMax-M4\n");
  await fs.writeFile(path.join(minimaxBaseDir, "permission.json"), '{"allow":true}\n');

  const kimiManifest = {
    ...subscriptionManifest("kimi", "Kimi Code", process.execPath, "@moonshot-ai/kimi-code@2.10.0"),
    launch: {command: process.execPath, args: [fixturePath, "acp", "kimi"], authLoginCommand: "kimi login"},
  };
  const minimaxManifest = {
    ...subscriptionManifest("minimax", "MiniMax Code", process.execPath, "@minimax-ai/code@0.8.8"),
    launch: {command: process.execPath, args: [fixturePath, "acp", "minimax"], authLoginCommand: "mcode login"},
  };
  const gatewayToken = "gw-fixture-token";
  const kimiProvider = {
    id: "relay",
    name: "Relay",
    protocol: "openai_chat",
    model: "deepseek-v4",
    models: ["deepseek-v4", "gemini-3-pro"],
    modelMap: {"deepseek-v4": "deepseek-v4-upstream"},
    modelCapabilities: {
      "deepseek-v4": {contextWindow: 128000, maxOutputTokens: 16000, inputTypes: ["text", "image"], supportsReasoning: true},
      "gemini-3-pro": {contextWindow: 1048576, inputTypes: ["text", "image"], supportsReasoning: false},
    },
    modelEfforts: {"deepseek-v4": ["low", "high"]},
  };
  const minimaxProvider = {
    id: "relay",
    name: "Relay",
    protocol: "openai_chat",
    model: "vendor/model:beta",
    models: ["vendor/model:beta", "plain-model"],
    modelCapabilities: {
      "vendor/model:beta": {contextWindow: 64000, maxOutputTokens: 4096, inputTypes: ["text", "image"], supportsReasoning: true},
      "plain-model": {contextWindow: 32000, inputTypes: ["text"], supportsReasoning: false},
    },
    modelEfforts: {"vendor/model:beta": ["low", "high"]},
  };

  const readEntries = async () => {
    const raw = await fs.readFile(logFile, "utf8").catch(error => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    return raw.split("\n").filter(Boolean).map(line => JSON.parse(line));
  };

  await withHub(home, async rpc => {
    await rpc("hub/configure", {gateway: {port: 18081, token: gatewayToken}, manifests: [kimiManifest, minimaxManifest]});

    const kimiSession = (await rpc("sessions/create", {
      agentId: "kimi", cwd: home, model: "deepseek-v4", provider: kimiProvider,
    })).session;
    assert.equal(kimiSession.providerId, "relay");
    assert.equal(kimiSession.model, "deepseek-v4");
    assert.equal(kimiSession.remoteSessionId, "kimi-native-session");
    const kimiOverlay = path.join(kimiBaseDir, ".galiais-sessions", kimiSession.id);
    const kimiConfigPath = path.join(kimiOverlay, "config.toml");
    const kimiConfig = await fs.readFile(kimiConfigPath, "utf8");
    assert.equal((await fs.stat(kimiConfigPath)).mode & 0o777, 0o600);
    assert.match(kimiConfig, /default_model\s*=\s*"solbraid-relay\/deepseek-v4"/);
    assert.match(kimiConfig, /api_key_env\s*=\s*"GALIAIS_GATEWAY_TOKEN"/);
    assert.ok(kimiConfig.includes(`http://127.0.0.1:18081/openai-chat/relay/sid/${kimiSession.id}/profile/kimi`));
    assert.ok(kimiConfig.includes("managed:kimi-code"));
    assert.ok(!kimiConfig.includes(gatewayToken));
    assert.equal(await fs.readlink(path.join(kimiOverlay, "AGENTS.md")), path.join(kimiBaseDir, "AGENTS.md"));
    const kimiStartup = (await readEntries()).find(entry => entry.event === "startup" && entry.env.KIMI_CODE_HOME === kimiOverlay);
    assert.ok(kimiStartup, "Kimi must launch with an isolated KIMI_CODE_HOME");
    assert.equal(kimiStartup.env.GALIAIS_GATEWAY_TOKEN, gatewayToken);
    assert.equal(kimiStartup.env.KIMI_MODEL_NAME, null);
    assert.equal(kimiStartup.configText, kimiConfig);

    const kimiChanged = await rpc("sessions/setModel", {agentId: "kimi", sessionId: kimiSession.id, model: "gemini-3-pro"});
    assert.equal(kimiChanged.model, "gemini-3-pro");
    const kimiSetModels = (await readEntries()).filter(entry => entry.event === "set_model" && entry.kind === "kimi");
    assert.equal(kimiSetModels.at(-1).modelId, "solbraid-relay/gemini-3-pro");
    const kimiPrompt = await rpc("sessions/prompt", {
      agentId: "kimi", sessionId: kimiSession.id, text: "hello", provider: {...kimiProvider, model: "gemini-3-pro"},
    });
    assert.equal(kimiPrompt.stopReason, "end_turn");
    const kimiStartups = (await readEntries()).filter(entry => entry.event === "startup" && entry.kind === "kimi" && entry.env.KIMI_CODE_HOME === kimiOverlay);
    assert.ok(kimiStartups.length >= 2, "changing the model must respawn Kimi with a new overlay config");
    assert.match(kimiStartups.at(-1).configText, /default_model\s*=\s*"solbraid-relay\/gemini-3-pro"/);

    const minimaxSession = (await rpc("sessions/create", {
      agentId: "minimax", cwd: home, model: "vendor/model:beta", provider: minimaxProvider,
    })).session;
    assert.equal(minimaxSession.providerId, "relay");
    assert.equal(minimaxSession.model, "vendor/model:beta");
    assert.equal(minimaxSession.remoteSessionId, "minimax-native-session");
    const minimaxOverlay = path.join(minimaxBaseDir, ".galiais-sessions", minimaxSession.id);
    const minimaxConfigPath = path.join(minimaxOverlay, "config.yaml");
    const minimaxConfig = await fs.readFile(minimaxConfigPath, "utf8");
    assert.equal((await fs.stat(minimaxConfigPath)).mode & 0o777, 0o600);
    assert.ok(minimaxConfig.includes('defaultModel: "custom_provider:solbraid-relay/vendor/model:beta"'));
    assert.ok(minimaxConfig.includes('apiKey: "${GALIAIS_GATEWAY_TOKEN}"'));
    assert.ok(minimaxConfig.includes(`baseURL: "http://127.0.0.1:18081/openai-chat/relay/sid/${minimaxSession.id}/profile/minimax"`));
    assert.ok(minimaxConfig.includes('    api: openai-completions'));
    assert.ok(!minimaxConfig.includes(gatewayToken));
    assert.equal(await fs.readlink(path.join(minimaxOverlay, "permission.json")), path.join(minimaxBaseDir, "permission.json"));
    const minimaxStartup = (await readEntries()).find(entry => entry.event === "startup" && entry.env.MINIMAX_DATA_DIR === minimaxOverlay);
    assert.ok(minimaxStartup, "MiniMax must launch with an isolated MINIMAX_DATA_DIR");
    assert.equal(minimaxStartup.env.MAVIS_DATA_DIR, minimaxOverlay);
    assert.equal(minimaxStartup.env.MINIMAX_PROFILE, null);
    assert.equal(minimaxStartup.env.GALIAIS_GATEWAY_TOKEN, gatewayToken);
    assert.equal(minimaxStartup.configText, minimaxConfig);

    const minimaxChanged = await rpc("sessions/setModel", {agentId: "minimax", sessionId: minimaxSession.id, model: "plain-model"});
    assert.equal(minimaxChanged.model, "plain-model");
    const minimaxSetModel = (await readEntries()).find(entry => entry.event === "set_model" && entry.kind === "minimax");
    assert.equal(minimaxSetModel.modelId, "custom_provider:solbraid-relay/plain-model");
    const minimaxPrompt = await rpc("sessions/prompt", {
      agentId: "minimax", sessionId: minimaxSession.id, text: "hello", provider: {...minimaxProvider, model: "plain-model"},
    });
    assert.equal(minimaxPrompt.stopReason, "end_turn");
    const minimaxStartups = (await readEntries()).filter(entry => entry.event === "startup" && entry.kind === "minimax" && entry.env.MINIMAX_DATA_DIR === minimaxOverlay);
    assert.ok(minimaxStartups.length >= 2, "changing the model must respawn MiniMax with a new overlay config");
    assert.ok(minimaxStartups.at(-1).configText.includes('defaultModel: "custom_provider:solbraid-relay/plain-model"'));

    const officialKimi = (await rpc("sessions/create", {
      agentId: "kimi", cwd: home, model: "kimi-code/kimi-for-coding",
    })).session;
    assert.equal(officialKimi.providerId, null);
    const officialKimiStartup = (await readEntries()).filter(entry => entry.event === "startup" && entry.kind === "kimi" && !entry.env.KIMI_CODE_HOME).at(-1);
    assert.equal(officialKimiStartup.configFile, path.join(kimiBaseDir, "config.toml"));
    const officialMinimax = (await rpc("sessions/create", {
      agentId: "minimax", cwd: home, model: "minimax/MiniMax-M4",
    })).session;
    assert.equal(officialMinimax.providerId, null);
    const officialMinimaxStartup = (await readEntries()).filter(entry => entry.event === "startup" && entry.kind === "minimax" && !entry.env.MINIMAX_DATA_DIR).at(-1);
    assert.equal(officialMinimaxStartup.configFile, path.join(minimaxBaseDir, "config.yaml"));
    assert.equal(await fs.readFile(path.join(kimiBaseDir, "config.toml"), "utf8"), baseKimiConfig);
  }, {FIXTURE_LOG: logFile});
}

const first = await fs.mkdtemp(path.join(os.tmpdir(), "purrcat-hub-configure-"));
const second = await fs.mkdtemp(path.join(os.tmpdir(), "purrcat-hub-configure-"));
const third = await fs.mkdtemp(path.join(os.tmpdir(), "purrcat-hub-configure-"));
const fourth = await fs.mkdtemp(path.join(os.tmpdir(), "purrcat-hub-configure-"));
const fifth = await fs.mkdtemp(path.join(os.tmpdir(), "purrcat-hub-configure-"));
const sixth = await fs.mkdtemp(path.join(os.tmpdir(), "purrcat-hub-configure-"));
const seventh = await fs.mkdtemp(path.join(os.tmpdir(), "purrcat-hub-configure-"));
const eighth = await fs.mkdtemp(path.join(os.tmpdir(), "purrcat-hub-configure-"));
const ninth = await fs.mkdtemp(path.join(os.tmpdir(), "purrcat-hub-configure-"));
const tenth = await fs.mkdtemp(path.join(os.tmpdir(), "purrcat-hub-configure-"));
try {
  await uninstalledConfiguration(first);
  await installedConfiguration(second);
  await configurationEndpoints(third);
  await subscriptionAuthFlow(fourth);
  await subscriptionQuotaFlow(fifth);
  await kimiSessionExpiryFlow(sixth);
  await kimiQuotaRefreshFlow(seventh);
  await providerRoutingFlow(eighth);
  await minimaxSessionExpiryFlow(ninth);
  await minimaxQuotaRefreshFlow(tenth);
  console.log("AGENT_HUB_CONFIGURE_TESTS_PASSED");
} finally {
  await fs.rm(first, {recursive: true, force: true});
  await fs.rm(second, {recursive: true, force: true});
  await fs.rm(third, {recursive: true, force: true});
  await fs.rm(fourth, {recursive: true, force: true});
  await fs.rm(fifth, {recursive: true, force: true});
  await fs.rm(sixth, {recursive: true, force: true});
  await fs.rm(seventh, {recursive: true, force: true});
  await fs.rm(eighth, {recursive: true, force: true});
  await fs.rm(ninth, {recursive: true, force: true});
  await fs.rm(tenth, {recursive: true, force: true});
}
