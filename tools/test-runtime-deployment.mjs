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

function testTimezonePreparation() {
  const runtime = fileURLToPath(new URL("../runtime/", import.meta.url));
  const manifest = JSON.parse(fs.readFileSync(path.join(runtime, "components.json"), "utf8"));
  const prepare = path.join(runtime, "prepare-timezone.sh");
  assert.ok(manifest.runtimeFiles.includes("prepare-timezone.sh"), "prepare-timezone.sh must be registered in runtime/components.json");
  assert.ok(fs.existsSync(prepare), "prepare-timezone.sh must exist");
  assert.match(manifest.buildComponents["arm64-v8a"]["libpayload_tools.so"].packages.tzdata, /^\d{4}[a-z]-/, "arm64 installer payload must pin tzdata");
  for (const name of ["prepare-vm-runtime.sh", "prepare-proot-runtime.sh"]) {
    const text = fs.readFileSync(path.join(runtime, name), "utf8");
    const installer = text.indexOf("prepare-installer-tools.sh");
    const timezone = text.indexOf("prepare-timezone.sh");
    assert.ok(installer >= 0 && timezone > installer, `${name} must prepare the guest timezone after unpacking installer tools`);
  }
  for (const name of ["run-linux.sh", "run-proot.sh"]) {
    assert.ok(fs.readFileSync(path.join(runtime, name), "utf8").includes("prepare-timezone.sh"),
      `${name} must sync the guest timezone before launch`);
  }
  if (process.platform === "win32") return;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "galiais-timezone-test-"));
  try {
    const binFor = (zone) => {
      const bin = path.join(home, "bin-" + zone.replace(/[^A-Za-z0-9]+/g, "_"));
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, "getprop"), `#!/bin/sh\nprintf '%s' '${zone}'\n`, { mode: 0o755 });
      return bin;
    };
    const source = path.join(home, "zoneinfo-source");
    for (const [name, body] of [["UTC", "UTC"], ["Etc/UTC", "UTC"], ["Asia/Shanghai", "SHANGHAI"], ["America/New_York", "NEW_YORK"]]) {
      const file = path.join(source, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body);
    }
    const run = (root, zone, sourceDir) => spawnSync("sh", [prepare, root, ...(sourceDir ? [sourceDir] : [])], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${binFor(zone)}:${process.env.PATH || ""}` },
    });

    const root = path.join(home, "guest-success");
    fs.mkdirSync(path.join(root, "etc"), { recursive: true });
    const ok = run(root, "Asia/Shanghai", source);
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout.trim(), "Asia/Shanghai");
    assert.equal(ok.stderr, "");
    assert.equal(fs.readFileSync(path.join(root, "etc/timezone"), "utf8"), "Asia/Shanghai\n");
    assert.equal(fs.readlinkSync(path.join(root, "etc/localtime")), "/usr/share/zoneinfo/Asia/Shanghai");
    assert.equal(fs.readFileSync(path.join(root, "usr/share/zoneinfo/Asia/Shanghai"), "utf8"), "SHANGHAI");

    // Host timezone changes after provisioning must update the same guest root.
    const changed = run(root, "America/New_York", source);
    assert.equal(changed.status, 0, changed.stderr);
    assert.equal(changed.stdout.trim(), "America/New_York");
    assert.equal(fs.readFileSync(path.join(root, "etc/timezone"), "utf8"), "America/New_York\n");
    assert.equal(fs.readlinkSync(path.join(root, "etc/localtime")), "/usr/share/zoneinfo/America/New_York");

    // Missing zone data must report the effective UTC fallback, not the host zone.
    const broken = path.join(home, "guest-broken");
    fs.mkdirSync(path.join(broken, "etc"), { recursive: true });
    fs.writeFileSync(path.join(broken, "etc/timezone"), "Asia/Shanghai\n");
    fs.symlinkSync("/usr/share/zoneinfo/Asia/Shanghai", path.join(broken, "etc/localtime"));
    const missing = run(broken, "Asia/Shanghai");
    assert.equal(missing.status, 0);
    assert.equal(missing.stdout.trim(), "UTC");
    assert.match(missing.stderr, /回退 UTC/);
    assert.equal(fs.readFileSync(path.join(broken, "etc/timezone"), "utf8"), "UTC\n");
    assert.equal(fs.existsSync(path.join(broken, "etc/localtime")), false, "dangling localtime must be removed");

    // A dangling zone symlink must not suppress copying valid zoneinfo.
    const dangling = path.join(home, "guest-dangling-zone");
    fs.mkdirSync(path.join(dangling, "etc"), { recursive: true });
    fs.mkdirSync(path.join(dangling, "usr/share/zoneinfo/Asia"), { recursive: true });
    fs.symlinkSync("../../nowhere", path.join(dangling, "usr/share/zoneinfo/Asia/Shanghai"));
    const repaired = run(dangling, "Asia/Shanghai", source);
    assert.equal(repaired.status, 0, repaired.stderr);
    assert.equal(repaired.stdout.trim(), "Asia/Shanghai");
    assert.equal(repaired.stderr, "");
    assert.equal(fs.readFileSync(path.join(dangling, "usr/share/zoneinfo/Asia/Shanghai"), "utf8"), "SHANGHAI");

    // A broken zoneinfo directory symlink must not be reported as synced.
    const symlinkBroken = path.join(home, "guest-broken-zoneinfo-link");
    fs.mkdirSync(path.join(symlinkBroken, "etc"), { recursive: true });
    fs.mkdirSync(path.join(symlinkBroken, "usr/share"), { recursive: true });
    fs.symlinkSync("/missing/zoneinfo", path.join(symlinkBroken, "usr/share/zoneinfo"));
    const badLink = run(symlinkBroken, "Asia/Shanghai", source);
    assert.equal(badLink.status, 0);
    assert.equal(badLink.stdout.trim(), "UTC");
    assert.match(badLink.stderr, /回退 UTC/);
    assert.equal(fs.existsSync(path.join(symlinkBroken, "etc/localtime")), false);

    // Valid symlinked zoneinfo remains usable without copying.
    const symlinkOk = path.join(home, "guest-valid-zoneinfo-link");
    fs.mkdirSync(path.join(symlinkOk, "etc"), { recursive: true });
    fs.mkdirSync(path.join(symlinkOk, "usr/share"), { recursive: true });
    fs.symlinkSync(source, path.join(symlinkOk, "usr/share/zoneinfo"));
    const linked = run(symlinkOk, "Asia/Shanghai");
    assert.equal(linked.status, 0, linked.stderr);
    assert.equal(linked.stdout.trim(), "Asia/Shanghai");
    assert.equal(fs.readlinkSync(path.join(symlinkOk, "etc/localtime")), "/usr/share/zoneinfo/Asia/Shanghai");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

export async function testRuntimeDeployment() {
  if (process.platform === "win32") return;
  testInstallerToolLinks();
  testTimezonePreparation();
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
