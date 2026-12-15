import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawn} from "node:child_process";
import {createInterface} from "node:readline";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";

const HUB = fileURLToPath(new URL("../runtime/agent-hub.mjs", import.meta.url));
const AGENT_ID = "omp";

async function waitFor(read, label, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  do {
    const value = await read();
    if (value) return value;
    await delay(20);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
}

function startHub(fixtureHome) {
  const child = spawn(process.execPath, [HUB], {
    env: {...process.env, HOME: fixtureHome, USERPROFILE: fixtureHome,
      SOLBRAID_PLUGIN_CTL_SOCKET: path.join(fixtureHome, "ctl.sock")},
    stdio: ["pipe", "pipe", "pipe"],
  });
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
    if (packet.error) entry.reject(new Error(packet.error.message));
    else entry.resolve(packet.result);
  });
  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Hub RPC timeout: ${method}; ${stderr}`));
    }, 8_000);
    pending.set(id, {
      resolve: value => { clearTimeout(timer); resolve(value); },
      reject: error => { clearTimeout(timer); reject(error); },
    });
    child.stdin.write(JSON.stringify({id, method, params}) + "\n");
  });
  return {child, frames, rpc};
}

const agentSource = String.raw`
const readline = require("node:readline");
const rl = readline.createInterface({input: process.stdin});
const send = value => process.stdout.write(JSON.stringify(value) + "\n");
const update = payload => send({jsonrpc: "2.0", method: "session/update", params: {sessionId: "fixture-session", update: payload}});
rl.on("line", line => {
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    send({jsonrpc: "2.0", id: message.id, result: {protocolVersion: 1, agentCapabilities: {loadSession: true}}});
  } else if (message.method === "session/new") {
    send({jsonrpc: "2.0", id: message.id, result: {sessionId: "fixture-session"}});
  } else if (message.method === "session/prompt") {
    if (String(message.params.prompt?.[0]?.text || "").startsWith("/compact")) {
      send({jsonrpc: "2.0", id: message.id, result: {stopReason: "end_turn"}});
      return;
    }
    if (message.params.prompt?.[0]?.text === "spaces") {
      update({sessionUpdate: "agent_message_chunk", content: {type: "text", text: "Hello"}});
      update({sessionUpdate: "agent_message_chunk", content: {type: "text", text: " "}});
      update({sessionUpdate: "agent_message_chunk", content: {type: "text", text: "world"}});
      send({jsonrpc: "2.0", id: message.id, result: {stopReason: "end_turn"}});
      return;
    }
    update({sessionUpdate: "agent_thought_chunk", content: {type: "text", text: "Now I work on runtime "}});
    update({sessionUpdate: "agent_thought_chunk", content: {type: "text", text: "core and engine Kotlin."}});
    update({sessionUpdate: "agent_message_chunk", content: {type: "text", text: "\n"}});
    update({sessionUpdate: "agent_thought_chunk", content: {type: "text", text: " Start with runtime core "}});
    update({sessionUpdate: "agent_thought_chunk", content: {type: "text", text: "files: cli-components."}});
    update({sessionUpdate: "agent_message_chunk", content: {type: "text", text: "Probe complete."}});
    send({jsonrpc: "2.0", id: message.id, result: {stopReason: "end_turn"}});
  } else if (message.id !== undefined) {
    send({jsonrpc: "2.0", id: message.id, result: {}});
  }
});
`;

const home = await fs.mkdtemp(path.join(os.tmpdir(), "purrcat-acp-thought-"));
let hub;
try {
  const cwd = path.join(home, "workspace");
  await fs.mkdir(cwd, {recursive: true});
  const agentScript = path.join(home, "fixture-acp.cjs");
  await fs.writeFile(agentScript, agentSource);
  hub = startHub(home);
  await hub.rpc("initialize");
  const configured = await hub.rpc("hub/configure", {
    manifests: [{
      id: AGENT_ID,
      name: "OMP Thought Fixture",
      protocol: "acp",
      launch: {command: process.execPath, args: [agentScript]},
    }],
  });
  assert.deepEqual(configured, {ok: true, count: 1});
  const created = await hub.rpc("sessions/create", {agentId: AGENT_ID, cwd});
  const sessionId = created.session.id;
  const accepted = await hub.rpc("sessions/prompt", {agentId: AGENT_ID, sessionId, text: "probe", async: true});
  const completed = await waitFor(
    () => hub.frames.find(f => f.method === "sessions/completed" && f.params?.turnId === accepted.turnId)?.params,
    "turn completion",
  );
  assert.equal(completed.text, "Probe complete.", "Whitespace-only deltas must not leak into the reply text");
  const updates = hub.frames
    .filter(f => f.method === "agent/event" && f.params?.agentId === AGENT_ID && f.params?.sessionId === sessionId && f.params.kind === "acp-update")
    .map(f => f.params.update);
  const thoughts = updates.filter(u => u.sessionUpdate === "agent_thought_chunk");
  assert.equal(thoughts.length, 4);
  const thoughtIds = new Set(thoughts.map(u => u.itemId));
  assert.equal(thoughtIds.size, 1, "Whitespace-only content must not split one reasoning stream into multiple items");
  assert.ok(!updates.some(u => u.sessionUpdate === "agent_message_chunk" && !String(u.content?.text || "").trim()),
    "Whitespace-only content before the reply must not be forwarded as a blank message");
  const thoughtText = thoughts.map(u => u.content.text).join("");
  assert.equal(thoughtText, "Now I work on runtime core and engine Kotlin. Start with runtime core files: cli-components.");
  const spaces = await hub.rpc("sessions/prompt", {agentId: AGENT_ID, sessionId, text: "spaces", async: true});
  const spacesCompleted = await waitFor(
    () => hub.frames.find(f => f.method === "sessions/completed" && f.params?.turnId === spaces.turnId)?.params,
    "second turn completion",
  );
  assert.equal(spacesCompleted.text, "Hello world", "Whitespace inside an active reply must be preserved");
  const compactMarker = hub.frames.length;
  const compact = await hub.rpc("sessions/prompt", {agentId: AGENT_ID, sessionId, text: "/compact", async: true});
  const compactCompleted = await waitFor(() => {
    const slice = hub.frames.slice(compactMarker);
    assert.ok(!slice.some(f => f.method === "agent/event" && f.params?.kind === "turn-retry"),
      "empty /compact response must not be retried as a network failure");
    return slice.find(f => f.method === "sessions/completed" && f.params?.turnId === compact.turnId)?.params;
  }, "compact completion", 3_000);
  assert.equal(compactCompleted.stopReason, "end_turn");
  const compactNotice = hub.frames.slice(compactMarker).find(f =>
    f.method === "agent/event" && f.params?.kind === "notice" && f.params?.compact === true);
  assert.ok(compactNotice, "manual compact emits a completion notice");
  assert.equal(compactNotice.params.text, "上下文已完成压缩");

  const compactRpcMarker = hub.frames.length;
  const compactRpc = await hub.rpc("sessions/compact", {agentId: AGENT_ID, sessionId});
  assert.equal(compactRpc.accepted, true);
  await waitFor(() => {
    const slice = hub.frames.slice(compactRpcMarker);
    assert.ok(!slice.some(f => f.method === "agent/event" && f.params?.kind === "turn-retry"),
      "sessions/compact must not retry an empty compact response");
    return slice.find(f => f.method === "sessions/completed" && f.params?.turnId === compactRpc.turnId)?.params;
  }, "sessions/compact completion", 3_000);
  assert.ok(hub.frames.slice(compactRpcMarker).some(f =>
    f.method === "agent/event" && f.params?.kind === "notice" && f.params?.compact === true &&
    f.params.text === "上下文已完成压缩"), "sessions/compact reports completion");
  console.log("ACP_THOUGHT_CONTINUITY_TESTS_PASSED");
} finally {
  const child = hub?.child;
  if (child && child.exitCode === null && child.signalCode === null) {
    const closed = new Promise(resolve => child.once("close", resolve));
    child.kill("SIGTERM");
    await Promise.race([closed, delay(2_000)]);
  }
  await fs.rm(home, {recursive: true, force: true}).catch(() => {});
}
