import assert from "node:assert/strict";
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
    assert.equal(before[1].tokenExpiresAt, expiresAtMs);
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
    assert.equal(mq.tokenExpiresAt, tokenExpiresAtMs);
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

const first = await fs.mkdtemp(path.join(os.tmpdir(), "purrcat-hub-configure-"));
const second = await fs.mkdtemp(path.join(os.tmpdir(), "purrcat-hub-configure-"));
const third = await fs.mkdtemp(path.join(os.tmpdir(), "purrcat-hub-configure-"));
const fourth = await fs.mkdtemp(path.join(os.tmpdir(), "purrcat-hub-configure-"));
const fifth = await fs.mkdtemp(path.join(os.tmpdir(), "purrcat-hub-configure-"));
try {
  await uninstalledConfiguration(first);
  await installedConfiguration(second);
  await configurationEndpoints(third);
  await subscriptionAuthFlow(fourth);
  await subscriptionQuotaFlow(fifth);
  console.log("AGENT_HUB_CONFIGURE_TESTS_PASSED");
} finally {
  await fs.rm(first, {recursive: true, force: true});
  await fs.rm(second, {recursive: true, force: true});
  await fs.rm(third, {recursive: true, force: true});
  await fs.rm(fourth, {recursive: true, force: true});
  await fs.rm(fifth, {recursive: true, force: true});
}
