import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawn} from "node:child_process";
import {createInterface} from "node:readline";
import {fileURLToPath} from "node:url";
import {PiRpcDriver} from "../runtime/pi-rpc-driver.mjs";
import {readKimiSessionContextUsage, readMiniMaxSessionContextUsage} from "../runtime/session-telemetry.mjs";

const HUB = fileURLToPath(new URL("../runtime/agent-hub.mjs", import.meta.url));
const OMP_SID = "01a27642-b22b-75a9-8241-82adfa8c6101";
const OPENCODE_SID = "ses_live_context_fixture";
const KIMI_SID = "session_live_context_fixture";
const MINIMAX_SID = "mvs_live_context_fixture";

const piFixtureSource = String.raw`
let buffer = Buffer.alloc(0);
const state = {
  sessionId: "pi-live-session",
  sessionFile: "/tmp/pi-live-session.jsonl",
  model: {provider: "fixture", id: "model", name: "Model", contextWindow: 128000},
  thinkingLevel: "medium",
  steeringMode: "one-at-a-time",
  followUpMode: "one-at-a-time",
  autoCompactionEnabled: true,
  autoRetryEnabled: true,
};
const send = value => process.stdout.write(JSON.stringify(value) + "\n");
function handle(cmd) {
  const id = cmd.id;
  switch (cmd.type) {
    case "get_state":
      return send({type: "response", id, command: cmd.type, success: true, data: state});
    case "get_available_models":
      return send({type: "response", id, command: cmd.type, success: true, data: {models: [state.model]}});
    case "get_available_thinking_levels":
      return send({type: "response", id, command: cmd.type, success: true, data: {levels: ["medium"]}});
    case "get_commands":
      return send({type: "response", id, command: cmd.type, success: true, data: {commands: []}});
    case "get_session_stats":
      return send({type: "response", id, command: cmd.type, success: true, data: {contextUsage: {tokens: 1200, contextWindow: 128000}}});
    case "prompt": {
      send({type: "response", id, command: cmd.type, success: true, data: {}});
      send({type: "message_update", assistantMessageEvent: {type: "text_delta", delta: "live-pi"}});
      send({type: "message_end", message: {
        role: "assistant",
        stopReason: "stop",
        usage: {input: 900, output: 40, cacheRead: 250, cacheWrite: 50, reasoning: 7, totalTokens: 1240},
      }});
      send({type: "turn_end", message: {usage: {input: 900, output: 40, cacheRead: 250, cacheWrite: 50, reasoning: 7, totalTokens: 1240}}});
      send({type: "agent_end"});
      send({type: "agent_settled"});
      return;
    }
    default:
      return send({type: "response", id, command: cmd.type, success: true, data: {}});
  }
}
process.stdin.on("data", chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const start = buffer.indexOf(0x0a);
    if (start < 0) break;
    const line = buffer.subarray(0, start).toString("utf8").trim();
    buffer = buffer.subarray(start + 1);
    if (line) handle(JSON.parse(line));
  }
});
`;

const acpFixtureSource = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const kind = process.argv[2];
const sessionId = kind === "omp"
  ? "01a27642-b22b-75a9-8241-82adfa8c6101"
  : kind === "kimi"
    ? "session_live_context_fixture"
    : kind === "minimax"
      ? "mvs_live_context_fixture"
      : "ses_live_context_fixture";
const send = value => process.stdout.write(JSON.stringify(value) + "\n");
const update = payload => send({jsonrpc: "2.0", method: "session/update", params: {sessionId, update: payload}});
const rl = readline.createInterface({input: process.stdin});
rl.on("line", line => {
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    send({jsonrpc: "2.0", id: message.id, result: {protocolVersion: 1, agentCapabilities: {loadSession: true}}});
  } else if (message.method === "session/new") {
    send({jsonrpc: "2.0", id: message.id, result: {
      sessionId,
      ...(kind === "omp" ? {modes: {availableModes: [{id:"default"}, {id:"plan"}], currentModeId:"default"}} : {}),
      models: {availableModels: [], currentModelId: null},
      configOptions: kind === "omp" ? [] : [{id:"mode", type:"select", currentValue:"build", options:[{value:"build"},{value:"plan"}]}],
    }});
  } else if (message.method === "session/set_mode") {
    send({jsonrpc:"2.0", id:message.id, error:{code:-32602, message:"mode refused"}});
  } else if (message.method === "session/set_config_option") {
    const changed = fs.existsSync(process.env.HOME + "/mode-changed");
    send({jsonrpc:"2.0", id:message.id, result:{configOptions:[{id:"mode", currentValue:changed ? "build" : message.params.value}]}});
  } else if (message.method === "session/prompt") {
    fs.appendFileSync(process.env.HOME + "/dispatches", kind + "\n");
    if (kind === "kimi") {
      const wire = path.join(process.env.HOME, ".kimi-code", "sessions", "wd_fixture", sessionId, "agents", "main", "wire.jsonl");
      fs.mkdirSync(path.dirname(wire), {recursive: true});
      fs.writeFileSync(wire, [
        JSON.stringify({type: "metadata", protocol_version: "1.5"}),
        JSON.stringify({
          type: "usage.record",
          agentId: "main",
          model: "kimi-code/kimi-for-coding",
          usage: {inputOther: 300, inputCacheRead: 900, inputCacheCreation: 50, output: 10},
          usageScope: "turn",
          time: Date.now(),
        }),
        JSON.stringify({type: "token_counting.measured", agentId: "main", tokens: 1260, time: Date.now()}),
      ].join("\n") + "\n");
    } else if (kind === "minimax") {
      const sessionDir = path.join(
        process.env.HOME,
        ".minimax",
        "v2",
        "sessions",
        "2026",
        "12",
        "16",
        "12-00-00-000-session_" + Buffer.from(sessionId, "utf8").toString("base64url"),
      );
      fs.mkdirSync(sessionDir, {recursive: true});
      fs.writeFileSync(path.join(sessionDir, "messages.jsonl"), JSON.stringify({
        message_id: "msg-1",
        turn_id: "turn-1",
        message: {
          role: "assistant",
          provider: "minimax",
          model: "MiniMax-M3.1-Flash",
          stopReason: "toolUse",
          timestamp: Date.now(),
          usage: {input: 300, output: 10, cacheRead: 900, cacheWrite: 50, totalTokens: 1260},
        },
      }) + "\n");
    }
    update({sessionUpdate: "agent_message_chunk", content: {type: "text", text: "live-" + kind}});
    setTimeout(() => {
      const result = kind === "kimi"
        ? {stopReason: "end_turn"}
        : {
          stopReason: "end_turn",
          usage: kind === "omp"
            ? {inputTokens: 300, outputTokens: 10, totalTokens: 1210, cachedReadTokens: 900}
            : kind === "opencode2"
              ? {inputTokens: 300, outputTokens: 10, totalTokens: 1214, cachedReadTokens: 900, thoughtTokens: 4}
              : {inputTokens: 300, outputTokens: 10, totalTokens: 1260, cachedReadTokens: 900, cachedWriteTokens: 50},
        };
      send({jsonrpc: "2.0", id: message.id, result});
    }, 700);
  } else if (message.id !== undefined) {
    send({jsonrpc: "2.0", id: message.id, result: {}});
  }
});
`;

function liveUsageEvent(frames, agentId, sessionId) {
  return frames
    .filter(frame => frame.method === "agent/event" && frame.params?.agentId === agentId && frame.params?.sessionId === sessionId)
    .map(frame => frame.params.update)
    .find(update => update?.sessionUpdate === "usage_update" && update.contextOnly === true);
}

function startHub(home) {
  const env = {...process.env, HOME: home, USERPROFILE: home, SOLBRAID_PLUGIN_CTL_SOCKET: path.join(home, "ctl.sock"), GALIAIS_PLUGIN_CTL_SOCKET: path.join(home, "ctl.sock")};
  for (const key of ["PI_CONFIG_DIR", "PI_PROFILE", "OMP_PROFILE", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "OPENCODE_CONFIG_CONTENT", "OPENCODE_DB", "KIMI_CODE_HOME", "MINIMAX_DATA_DIR", "MAVIS_DATA_DIR"]) delete env[key];
  const child = spawn(process.execPath, [HUB], {env, stdio: ["pipe", "pipe", "pipe"]});
  const frames = [];
  const pending = new Map();
  let seq = 0;
  let stderr = "";
  const fail = error => {
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  };
  child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-8_192); });
  child.on("error", fail);
  child.stdin.on("error", fail);
  child.on("close", (code, signal) => fail(new Error(`Hub closed (${code ?? signal}): ${stderr}`)));
  createInterface({input: child.stdout, crlfDelay: Infinity}).on("line", line => {
    let packet;
    try { packet = JSON.parse(line); } catch (error) { fail(error); return; }
    frames.push(packet);
    const entry = pending.get(packet.id);
    if (!entry) return;
    pending.delete(packet.id);
    clearTimeout(entry.timer);
    if (packet.error) entry.reject(new Error(packet.error.message));
    else entry.resolve(packet.result);
  });
  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Hub RPC timeout: ${method}; ${stderr}`));
    }, 15_000);
    pending.set(id, {
      resolve: value => { clearTimeout(timer); resolve(value); },
      reject: error => { clearTimeout(timer); reject(error); },
    });
    child.stdin.write(JSON.stringify({id, method, params}) + "\n");
  });
  return {child, frames, rpc};
}

async function closeHub(hub) {
  const child = hub?.child;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise(resolve => child.once("close", resolve));
  child.kill("SIGTERM");
  await Promise.race([closed, new Promise(resolve => setTimeout(resolve, 3_000))]);
}

async function testPiLiveUsage() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "purrcat-pi-live-"));
  try {
    const script = path.join(dir, "fixture-pi.cjs");
    await fs.writeFile(script, piFixtureSource, "utf8");
    const events = [];
    const driver = new PiRpcDriver({
      agentId: "pi",
      manifest: {launch: {command: process.execPath, args: [script]}},
      env: {...process.env},
      cwd: dir,
      sessionId: "pi-live-session",
      onEvent: event => events.push(event),
      onPermissionRequest: async () => ({outcome: {outcome: "selected", optionId: "allow"}}),
    });
    try {
      const result = await driver.prompt("pi-live-session", [{type: "text", text: "probe"}], {stallTimeoutMs: 20_000});
      assert.equal(result.text, "live-pi");
      const live = events.find(event => event.update?.sessionUpdate === "usage_update" && event.update.contextOnly === true);
      assert.ok(live, "Pi driver must emit live usage_update per model step");
      assert.equal(live.update.used, 1240);
      assert.equal(live.update.size, 128000);
      assert.equal(live.update.inputTokens, 1200);
      assert.equal(live.update.cachedReadTokens, 250);
      assert.equal(live.update.cachedWriteTokens, 50);
      assert.equal(live.update.outputTokens, 40);
      assert.equal(live.update.thoughtTokens, 7);
      const final = [...events].reverse().find(event => event.update?.sessionUpdate === "usage_update");
      assert.equal(final.update.used, 1200);
      assert.equal(final.update.inputTokens, 1200);
      assert.equal(final.update.outputTokens, 40);
    } finally {
      driver.close();
    }
  } finally {
    await fs.rm(dir, {recursive: true, force: true});
  }
}

async function writeOmpFixture(home, usage) {
  const dir = path.join(home, ".omp", "agent", "sessions", "-workspace");
  await fs.mkdir(dir, {recursive: true});
  const file = path.join(dir, `2026-12-14T00-00-00-000Z_${OMP_SID}.jsonl`);
  await fs.writeFile(file, [
    JSON.stringify({type: "session", version: 3, id: OMP_SID, cwd: "/workspace"}),
    JSON.stringify({type: "message", id: "msg-1", message: {role: "assistant", stopReason: "stop", content: [{type: "text", text: "ok"}], usage}}),
  ].join("\n") + "\n", "utf8");
}

async function writeOpenCodeFixture(home) {
  const dir = path.join(home, ".local", "share", "opencode");
  await fs.mkdir(dir, {recursive: true});
  const dbFile = path.join(dir, "opencode.db");
  const {DatabaseSync} = await import("node:sqlite");
  const db = new DatabaseSync(dbFile);
  db.exec("CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL, time_created INTEGER, time_updated INTEGER, data TEXT NOT NULL)");
  db.prepare("INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?,?,?,?,?,?,?)")
    .run("msg-1", OPENCODE_SID, "assistant", 1, Date.now(), Date.now(), JSON.stringify({
      time: {created: Date.now()},
      tokens: {input: 300, output: 10, reasoning: 4, cache: {read: 900, write: 0}},
    }));
  db.close();
}

async function testHubLiveUsage() {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "purrcat-hub-live-"));
  let hub;
  try {
    const cwd = path.join(home, "workspace");
    await fs.mkdir(cwd, {recursive: true});
    const agentScript = path.join(home, "fixture-acp.cjs");
    await fs.writeFile(agentScript, acpFixtureSource, "utf8");
    hub = startHub(home);
    await hub.rpc("initialize");
    await hub.rpc("hub/configure", {
      manifests: [
        {id: "omp", name: "OMP Fixture", protocol: "acp", launch: {command: process.execPath, args: [agentScript, "omp"]}},
        {id: "opencode2", name: "OpenCode Fixture", protocol: "acp", launch: {command: process.execPath, args: [agentScript, "opencode2"]}},
        {id: "kimi", name: "Kimi Fixture", protocol: "acp", launch: {command: process.execPath, args: [agentScript, "kimi"]}},
        {id: "minimax", name: "MiniMax Fixture", protocol: "acp", launch: {command: process.execPath, args: [agentScript, "minimax"]}},
      ],
    });

    const omp = await hub.rpc("sessions/create", {agentId: "omp", cwd});
    assert.equal(omp.session.remoteSessionId, OMP_SID);
    await writeOmpFixture(home, {input: 300, output: 10, cacheRead: 900, cacheWrite: 0, totalTokens: 1210, reasoningTokens: 4});
    const ompResult = await hub.rpc("sessions/prompt", {agentId: "omp", sessionId: omp.session.id, text: "probe"});
    assert.equal(ompResult.text, "live-omp");
    const ompLive = liveUsageEvent(hub.frames, "omp", omp.session.id);
    assert.ok(ompLive, "OMP hub must stream live usage_update with token breakdown");
    assert.equal(ompLive.used, 1210);
    assert.equal(ompLive.inputTokens, 1200);
    assert.equal(ompLive.cachedReadTokens, 900);
    assert.equal(ompLive.cachedWriteTokens, 0);
    assert.equal(ompLive.outputTokens, 10);
    assert.equal(ompLive.thoughtTokens, 4);
    assert.equal(ompResult.usage.inputTokens, 1200);
    assert.equal(ompResult.usage.cachedReadTokens, 900);
    assert.equal(ompResult.usage.outputTokens, 10);
    assert.equal(ompResult.contextUsage.used, 1210);

    const openCode = await hub.rpc("sessions/create", {agentId: "opencode2", cwd});
    assert.equal(openCode.session.remoteSessionId, OPENCODE_SID);
    await writeOpenCodeFixture(home);
    const openCodeResult = await hub.rpc("sessions/prompt", {agentId: "opencode2", sessionId: openCode.session.id, text: "probe"});
    assert.equal(openCodeResult.text, "live-opencode2");
    const openCodeLive = liveUsageEvent(hub.frames, "opencode2", openCode.session.id);
    assert.ok(openCodeLive, "OpenCode hub must stream live usage_update with token breakdown");
    assert.equal(openCodeLive.used, 1214);
    assert.equal(openCodeLive.inputTokens, 1200);
    assert.equal(openCodeLive.cachedReadTokens, 900);
    assert.equal(openCodeLive.cachedWriteTokens, 0);
    assert.equal(openCodeLive.outputTokens, 10);
    assert.equal(openCodeLive.thoughtTokens, 4);
    assert.equal(openCodeResult.usage.inputTokens, 1200);
    assert.equal(openCodeResult.usage.cachedReadTokens, 900);
    assert.equal(openCodeResult.usage.outputTokens, 10);
    assert.equal(openCodeResult.usage.thoughtTokens, 4);
    assert.equal(openCodeResult.contextUsage.used, 1214);

    const kimi = await hub.rpc("sessions/create", {agentId: "kimi", cwd});
    assert.equal(kimi.session.remoteSessionId, KIMI_SID);
    const kimiResult = await hub.rpc("sessions/prompt", {agentId: "kimi", sessionId: kimi.session.id, text: "probe"});
    assert.equal(kimiResult.text, "live-kimi");
    const kimiLive = liveUsageEvent(hub.frames, "kimi", kimi.session.id);
    assert.ok(kimiLive, "Kimi hub must stream live usage_update with token breakdown");
    assert.equal(kimiLive.used, 1260);
    assert.equal(kimiLive.inputTokens, 1250);
    assert.equal(kimiLive.cachedReadTokens, 900);
    assert.equal(kimiLive.cachedWriteTokens, 50);
    assert.equal(kimiLive.outputTokens, 10);
    assert.equal(kimiLive.thoughtTokens, 0);
    assert.equal(kimiResult.usage.inputTokens, 1250);
    assert.equal(kimiResult.usage.cachedReadTokens, 900);
    assert.equal(kimiResult.usage.cachedWriteTokens, 50);
    assert.equal(kimiResult.usage.outputTokens, 10);
    assert.equal(kimiResult.contextUsage.used, 1260);

    const minimax = await hub.rpc("sessions/create", {agentId: "minimax", cwd});
    assert.equal(minimax.session.remoteSessionId, MINIMAX_SID);
    const minimaxResult = await hub.rpc("sessions/prompt", {agentId: "minimax", sessionId: minimax.session.id, text: "probe"});
    assert.equal(minimaxResult.text, "live-minimax");
    const minimaxLive = liveUsageEvent(hub.frames, "minimax", minimax.session.id);
    assert.ok(minimaxLive, "MiniMax hub must stream live usage_update with token breakdown");
    assert.equal(minimaxLive.used, 1260);
    assert.equal(minimaxLive.inputTokens, 1250);
    assert.equal(minimaxLive.cachedReadTokens, 900);
    assert.equal(minimaxLive.cachedWriteTokens, 50);
    assert.equal(minimaxLive.outputTokens, 10);
    assert.equal(minimaxLive.thoughtTokens, 0);
    assert.equal(minimaxResult.usage.inputTokens, 1250);
    assert.equal(minimaxResult.usage.cachedReadTokens, 900);
    assert.equal(minimaxResult.usage.cachedWriteTokens, 50);
    assert.equal(minimaxResult.usage.outputTokens, 10);
    assert.equal(minimaxResult.contextUsage.used, 1260);
    const bot = {cwd, botSession: true, mode: "plan"};
    const planned = (await hub.rpc("sessions/create", {...bot, agentId:"opencode2"})).session;
    assert.equal(planned.mode, "plan");
    assert.equal(planned.configOptions.find(o => o.id === "mode").currentValue, "plan");
    await assert.rejects(hub.rpc("sessions/create", {...bot, agentId:"omp"}), /mode refused/);
    await assert.rejects(hub.rpc("sessions/create", {...bot, agentId:"omp", mode:"auto"}), /模式/);
    await assert.rejects(hub.rpc("sessions/create", {...bot, agentId:"opencode2", bypassPermissions:true}), /只读/);
    const owner = {agentId: "opencode2", sessionId: planned.id};
    const prompt = {...owner, text: "read only", expectedBotPermissions: {mode: "plan", bypassPermissions: false}};
    const sent = () => fs.readFile(path.join(home, "dispatches"), "utf8");
    const before = await sent();
    const changed = await hub.rpc("sessions/setConfigOption", {...owner, configId: "mode", value: "build"});
    assert.equal(changed.configOptions.find(o => o.id === "mode").currentValue, "build");
    await assert.rejects(hub.rpc("sessions/prompt", prompt), /权限/);
    await hub.rpc("sessions/setMode", {...owner, mode: "plan"});
    await hub.rpc("sessions/setBypass", {...owner, enabled: true});
    await assert.rejects(hub.rpc("sessions/prompt", prompt), /权限/);
    await hub.rpc("sessions/setBypass", {...owner, enabled: false});
    await fs.writeFile(path.join(home, "mode-changed"), "1");
    const refused = await hub.rpc("sessions/prompt", prompt).catch(error => ({error: error.message}));
    assert.match(String(refused.error), /未确认会话模式/);
    assert.equal(await sent(), before, "changed permissions or rejected mode must not reach session/prompt");
    await fs.unlink(path.join(home, "mode-changed"));
    assert.equal((await hub.rpc("sessions/prompt", prompt)).text, "live-opencode2");
    assert.equal(await sent(), before + "opencode2\n");
  } finally {
    await closeHub(hub);
    await fs.rm(home, {recursive: true, force: true}).catch(() => {});
  }
}

async function testNativeContextReaders() {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "purrcat-native-live-"));
  try {
    const kimiSid = "session_reader_fixture";
    const kimiSessionsDir = path.join(home, ".kimi-code", "sessions");
    const kimiWire = path.join(kimiSessionsDir, "wd_fixture", kimiSid, "agents", "main", "wire.jsonl");
    await fs.mkdir(path.dirname(kimiWire), {recursive: true});
    await fs.writeFile(kimiWire, [
      JSON.stringify({type: "metadata", protocol_version: "1.5"}),
      JSON.stringify({
        type: "usage.record",
        agentId: "main",
        model: "kimi-code/kimi-for-coding",
        usage: {inputOther: 100, inputCacheRead: 200, inputCacheCreation: 25, output: 5},
        usageScope: "turn",
        time: 1,
      }),
      JSON.stringify({type: "token_counting.measured", agentId: "main", tokens: 330, time: 2}),
    ].join("\n") + "\n", "utf8");
    const kimiFirst = await readKimiSessionContextUsage({
      sessionsDir: kimiSessionsDir,
      remoteSessionId: kimiSid,
      fallbackContextWindow: 1_000_000,
    });
    assert.deepEqual(kimiFirst, {
      used: 330, size: 1_000_000,
      inputTokens: 325, cachedInputTokens: 200, cacheWriteTokens: 25, outputTokens: 5, reasoningTokens: 0,
    });
    await fs.appendFile(kimiWire, JSON.stringify({
      type: "usage.record",
      agentId: "main",
      model: "kimi-code/kimi-for-coding",
      usage: {inputOther: 150, inputCacheRead: 300, inputCacheCreation: 0, output: 50},
      usageScope: "turn",
      time: 3,
    }) + "\n", "utf8");
    const kimiSecond = await readKimiSessionContextUsage({
      sessionsDir: kimiSessionsDir,
      remoteSessionId: kimiSid,
      fallbackContextWindow: 1_000_000,
    });
    assert.deepEqual(kimiSecond, {
      used: 500, size: 1_000_000,
      inputTokens: 450, cachedInputTokens: 300, cacheWriteTokens: 0, outputTokens: 50, reasoningTokens: 0,
    });
    assert.equal(await readKimiSessionContextUsage({
      sessionsDir: kimiSessionsDir,
      remoteSessionId: "../escape",
      fallbackContextWindow: 1_000_000,
    }), null);

    const minimaxSid = "mvs_reader_fixture";
    const minimaxDataDir = path.join(home, ".minimax");
    const sessionDir = path.join(
      minimaxDataDir,
      "v2",
      "sessions",
      "2026",
      "12",
      "16",
      "10-00-00-000-session_" + Buffer.from(minimaxSid, "utf8").toString("base64url"),
    );
    await fs.mkdir(sessionDir, {recursive: true});
    const messagesFile = path.join(sessionDir, "messages.jsonl");
    const assistantLine = usage => JSON.stringify({
      message_id: "msg-" + usage.totalTokens,
      turn_id: "turn-1",
      message: {
        role: "assistant",
        provider: "minimax",
        model: "MiniMax-M3.1-Flash",
        stopReason: "toolUse",
        timestamp: 1,
        usage,
      },
    });
    await fs.writeFile(messagesFile, [
      assistantLine({input: 100, output: 5, cacheRead: 200, cacheWrite: 25, totalTokens: 330}),
      JSON.stringify({
        message_id: "msg-error",
        turn_id: "turn-1",
        message: {
          role: "assistant",
          provider: "minimax",
          model: "MiniMax-M3.1-Flash",
          stopReason: "error",
          timestamp: 2,
          usage: {input: 9000, output: 900, cacheRead: 0, cacheWrite: 0, totalTokens: 9900},
        },
      }),
    ].join("\n") + "\n", "utf8");
    const minimaxFirst = await readMiniMaxSessionContextUsage({
      dataDirs: [minimaxDataDir],
      remoteSessionId: minimaxSid,
      fallbackContextWindow: 512_000,
    });
    assert.deepEqual(minimaxFirst, {
      used: 330, size: 512_000,
      inputTokens: 325, cachedInputTokens: 200, cacheWriteTokens: 25, outputTokens: 5, reasoningTokens: 0,
    });
    await fs.appendFile(messagesFile, assistantLine({
      input: 150, output: 50, cacheRead: 300, cacheWrite: 0, totalTokens: 500,
    }) + "\n", "utf8");
    const minimaxSecond = await readMiniMaxSessionContextUsage({
      dataDirs: [minimaxDataDir],
      remoteSessionId: minimaxSid,
      fallbackContextWindow: 512_000,
    });
    assert.deepEqual(minimaxSecond, {
      used: 500, size: 512_000,
      inputTokens: 450, cachedInputTokens: 300, cacheWriteTokens: 0, outputTokens: 50, reasoningTokens: 0,
    });
    assert.equal(await readMiniMaxSessionContextUsage({
      dataDirs: [minimaxDataDir],
      remoteSessionId: "",
      fallbackContextWindow: 512_000,
    }), null);
  } finally {
    await fs.rm(home, {recursive: true, force: true}).catch(() => {});
  }
}

await testNativeContextReaders();
await testPiLiveUsage();
await testHubLiveUsage();
console.log("LIVE_CONTEXT_USAGE_TESTS_PASSED");
