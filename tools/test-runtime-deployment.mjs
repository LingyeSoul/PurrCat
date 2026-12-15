import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";

function testInstallerToolLinks() {
  if (process.platform === "win32") return;
  const runtime = fileURLToPath(new URL("../runtime/", import.meta.url));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galiais-installer-links-test-"));
  try {
    for (const [arch, abi, triplet] of [
      ["aarch64", "arm64-v8a", "aarch64-linux-gnu"],
      ["x86_64", "x86_64", "x86_64-linux-gnu"],
    ]) {
      const caseDir = path.join(home, arch);
      const source = path.join(caseDir, "source");
      const nlib = path.join(caseDir, "nlib");
      const root = path.join(caseDir, "root");
      const bin = path.join(caseDir, "bin");
      for (const dir of [source, nlib, root, bin]) fs.mkdirSync(dir, {recursive: true});
      fs.copyFileSync(path.join(runtime, "installer-tool.sh"), path.join(source, "installer-tool.sh"));
      const archive = path.join(nlib, "libpayload_tools.so");
      fs.writeFileSync(archive, "fixture payload\n");
      const digest = createHash("sha256").update(fs.readFileSync(archive)).digest("hex");
      fs.writeFileSync(path.join(source, `installer-tools-${abi}.sha256`), `${digest}  libpayload_tools.so\n`);
      const target = path.join(root, "opt", "galiais-install-tools", digest);
      fs.mkdirSync(target, {recursive: true});
      const marker = path.join(target, "marker");
      fs.writeFileSync(marker, "fixture\n");
      const markerDigest = createHash("sha256").update(fs.readFileSync(marker)).digest("hex");
      fs.writeFileSync(path.join(target, "files.sha256"), `${markerDigest}  marker\n`);
      fs.writeFileSync(path.join(bin, "uname"), `#!/bin/sh\necho ${arch}\n`, {mode: 0o755});
      const result = spawnSync("/bin/sh", [path.join(runtime, "prepare-installer-tools.sh"), root, nlib, source], {
        encoding: "utf8",
        env: {...process.env, PATH: `${bin}:${process.env.PATH || ""}`, GALIAIS_RUNTIME_MODE: "root"},
      });
      assert.equal(result.status, 0, `${arch}: ${result.stdout}${result.stderr}`);
      assert.equal(fs.readlinkSync(path.join(root, "usr", "bin", "curl")), "/opt/galiais-codex/usr/lib/chatgpt/resources/curl");
      assert.equal(
        fs.readlinkSync(path.join(root, "usr", "lib", triplet, "libatomic.so.1")),
        "/opt/galiais-install-tools/current/node-libs/libatomic.so.1",
      );
    }
  } finally {
    fs.rmSync(home, {recursive: true, force: true});
  }
}

export async function testRuntimeDeployment() {
  if (process.platform === "win32") return;
  testInstallerToolLinks();
  const runtime = fileURLToPath(new URL("../runtime/", import.meta.url));
  const manifest = JSON.parse(fs.readFileSync(path.join(runtime, "components.json"), "utf8"));
  // AGP decompresses a ".gz" asset and drops the suffix; a runtime file
  // shipped under such a name is missing from the guest runtime.
  assert.ok(!manifest.runtimeFiles.some(name => name.endsWith(".gz")),
    "runtime files must not end in .gz: Android's asset step renames them");
  assert.ok(manifest.runtimeFiles.includes("models-dev.bin"), "models.dev snapshot must ship with the runtime");
  assert.ok(fs.existsSync(path.join(runtime, "models-dev.bin")), "models-dev.bin must exist");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galiais-deploy-test-"));
  try {
    const source = path.join(home, "source");
    fs.mkdirSync(source);
    // Include an unlisted future module to catch regressions to hard-coded copy lists.
    const names = [...new Set([...manifest.runtimeFiles, "components.json", "pc-agent-native.tgz", "future-module.mjs"])];
    for (const name of names) fs.writeFileSync(path.join(source, name), `fixture:${name}\n`);
    const scripts = ["prepare-vm-runtime.sh", "prepare-proot-runtime.sh", "sync-hot-runtime.sh", "sync-hot-runtime-proot.sh"];
    for (const script of scripts) {
      const text = fs.readFileSync(path.join(runtime, script), "utf8");
      const loop = text.match(/while IFS= read -r name; do[\s\S]*?done < "\$source\/guest-runtime\.list"/);
      assert.ok(loop, `${script} must consume the generated guest file list`);
      const root = path.join(home, script);
      const output = path.join(root, "opt/galiais-codex/android");
      fs.mkdirSync(output, {recursive: true});
      fs.writeFileSync(path.join(source, "guest-runtime.list"), names.join("\n") + "\n");
      const run = () => spawnSync("sh", ["-c", 'set -eu\nsource="$1"\nroot="$2"\n' + loop[0], "deployment-test", source, root], {encoding: "utf8"});
      const result = run();
      assert.equal(result.status, 0, `${script}: ${result.stderr}`);
      for (const name of names) {
        assert.equal(fs.readFileSync(path.join(output, name), "utf8"), `fixture:${name}\n`, `${script}: ${name}`);
        assert.equal(fs.statSync(path.join(output, name)).mode & 0o777, name.endsWith(".sh") ? 0o755 : 0o644);
      }
      assert.equal(fs.readdirSync(output).some(name => name.endsWith(".next")), false);
      fs.writeFileSync(path.join(source, "guest-runtime.list"), "../escape\n");
      assert.notEqual(run().status, 0, `${script} must reject traversal entries`);
    }
  } finally { fs.rmSync(home, {recursive: true, force: true}); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await testRuntimeDeployment();
  console.log("RUNTIME_DEPLOYMENT_TESTS_PASSED");
}
