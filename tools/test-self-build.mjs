import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawn, spawnSync} from "node:child_process";
import {once} from "node:events";
import {setTimeout as pause} from "node:timers/promises";
import {fileURLToPath} from "node:url";
import {PluginKernel, runSelfBuildScript} from "../runtime/plugin-kernel.mjs";

// Run the actual kernel and build script. The fixture Gradle wrapper only records
// its arguments and produces the ABI metadata the script expects.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "purrcat-build-"));
const script = fileURLToPath(new URL("../runtime/self-build-apk.sh", import.meta.url));
function write(file, data = "") {
  const target = path.join(home, file);
  fs.mkdirSync(path.dirname(target), {recursive: true});
  fs.writeFileSync(target, data, {mode: 0o700});
  return target;
}
try {
  write("android-sdk/platforms/android-36/android.jar");
  write("android-sdk/build-tools/36.0.0/aapt2", "#!/bin/sh\nexit 0\n");
  write("jdk/bin/java", '#!/bin/sh\necho \'openjdk version "17"\'\n');
  write(".galiais/self-build-signing.properties");
  write(".galiais/release-signing.properties");
  write("app/build.gradle.kts");
  write("gradlew", `set -eu
printf '%s\\n' "$@" > args
echo "[fake-gradle] compileDebugKotlin"
sleep 0.6
case "$*" in
  *:panel:assembleDebug*)
    dir=panel/build/outputs/apk/debug
    mkdir -p "$dir"
    echo '{"elements":[{"filters":[],"outputFile":"panel.apk"}]}' > "$dir/output-metadata.json"
    head -c 2048 /dev/zero > "$dir/panel.apk"
    exit 0 ;;
  *:app:assembleDebug*) variant=debug ;;
  *:app:assembleRelease*) variant=release ;;
  *) exit 9 ;;
esac
dir=app/build/outputs/apk/$variant
mkdir -p "$dir"
echo '{"elements":[{"filters":[{"filterType":"ABI","value":"arm64-v8a"}],"outputFile":"app.apk"}]}' > "$dir/output-metadata.json"
head -c 2048 /dev/zero > "$dir/app.apk"
`);
  const kernel = new PluginKernel({home});
  const defaults = await kernel.getSelfBuildConfig();
  assert.equal(defaults.fastDebugBuild, false);
  await kernel.saveSelfBuildConfig({
    enabled: true, repoDir: home, javaHome: path.join(home, "jdk"),
    androidHome: path.join(home, "android-sdk"), allowAgentBuild: true,
    signingPropertiesPath: path.join(home, ".galiais/self-build-signing.properties"),
  });
  async function build(variant, onBuildProgress) {
    const result = await kernel.manageSelfBuild({action: "build", source: "agent", variant, skipTests: true, onBuildProgress});
    assert.equal(result.variant, variant);
    assert.equal(result.size, 2048);
    assert.ok(Number.isInteger(result.elapsedSeconds));
    assert.equal(result.applied, undefined);
    return fs.readFileSync(path.join(home, "args"), "utf8").trim().split("\n");
  }
  const panel = await kernel.manageSelfBuild({action:"build",source:"agent",target:"panel",variant:"debug"});
  assert.equal(panel.apkPath, path.join(home,"panel/build/outputs/apk/debug/panel.apk"));
  const panelArgs = fs.readFileSync(path.join(home,"args"),"utf8");
  assert.match(panelArgs, /:panel:assembleDebug/);
  assert.doesNotMatch(panelArgs, /:app:assemble/);
  assert.match(panelArgs, /:app:testDebugUnitTest/);
  await assert.rejects(kernel.manageSelfBuild({action:"build",target:"unknown"}), /构建目标/);
  let selected;
  await kernel.manageSelfBuild({action:"build_and_apply", source:"ui", target:"panel", variant:"debug",
    onHostInstallApk: async (apk,opts) => { selected = {apk,...opts}; return {ok:true,mode:"panel"}; }});
  assert.equal(selected.apk, panel.apkPath);
  assert.equal(selected.target, "panel");
  assert.match(selected.expectedSha256, /^[0-9a-f]{64}$/);
  assert.equal(selected.expectedSha256, panel.sha256);
  const progressEvents = [];
  let streamingBeforeResolve = false;
  let buildSettled = false;
  const normal = await (async () => {
    const result = await build("debug", evt => {
      progressEvents.push(evt);
      if (!buildSettled && evt.phase === "building" && evt.tail.includes("[fake-gradle] compileDebugKotlin")) streamingBeforeResolve = true;
    });
    buildSettled = true;
    return result;
  })();
  assert.ok(streamingBeforeResolve, "build progress must stream before the build request resolves");
  assert.ok(progressEvents.some(e => e.phase === "completed" && e.ok === true), "build must report a terminal success event");
  assert.ok(progressEvents.every(e => Number.isFinite(e.elapsedMs) && e.elapsedMs >= 0), "progress events must carry elapsedMs");
  assert.ok(normal.includes(":app:testDebugUnitTest"));
  assert.ok(!normal.includes("-PgaliaisR8=false"));
  const props = path.join(home, "local.properties");
  fs.utimesSync(props, 1, 1);
  await kernel.saveSelfBuildConfig({fastDebugBuild: true});
  assert.equal((await new PluginKernel({home}).getSelfBuildConfig()).fastDebugBuild, true);
  const fast = await build("debug");
  assert.ok(fast.includes("-PgaliaisR8=false"));
  assert.ok(fast.includes(":app:testDebugUnitTest"));
  assert.ok(fast.includes("-Pkotlin.compiler.execution.strategy=in-process"));
  assert.equal(fs.statSync(props).mtimeMs, 1000);
  const release = await build("release");
  assert.ok(release.includes(":app:testReleaseUnitTest"));
  assert.ok(release.includes("-Pandroid.onlyEnableUnitTestForTheTestedBuildType=false"));
  assert.ok(!release.includes(":app:testDebugUnitTest"));
  assert.ok(!release.includes("-PgaliaisR8=false"));
  const rejected = spawnSync("bash", [script, "build", "--variant", "release", "--fast", "--repo", home], {cwd: home, encoding: "utf8"});
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /快速构建仅适用于 Debug/);

  // A hung build must time out with a specific error and keep the last output tail.
  write("gradlew", `echo "stuck-task"
sleep 10
`);
  const timeoutEvents = [];
  await assert.rejects(() => runSelfBuildScript({
    scriptPath: script,
    args: ["build", "--repo", home, "--abi", "arm64-v8a"],
    env: {PATH: process.env.PATH, HOME: home, JAVA_HOME: path.join(home, "jdk")},
    timeoutMs: 1300,
    onProgress: evt => timeoutEvents.push(evt),
  }), /本机构建超时/);
  assert.ok(timeoutEvents.some(e => e.phase === "building" && e.tail.includes("stuck-task")), "timeout test must observe streamed output first");
  assert.ok(timeoutEvents.some(e => e.phase === "timed-out" && e.ok === false && e.error.includes("stuck-task")), "timeout must report the last output");

  // A failed build must include the exit code and recent stderr in the error.
  write("gradlew", `echo "compile boom" >&2
exit 7
`);
  const failureEvents = [];
  await assert.rejects(() => kernel.manageSelfBuild({
    action: "build", source: "agent", variant: "debug", skipTests: true,
    onBuildProgress: evt => failureEvents.push(evt),
  }), err => /退出码 7/.test(err.message) && /compile boom/.test(err.message));
  assert.ok(failureEvents.some(e => e.phase === "failed" && e.ok === false && e.tail.includes("compile boom")));

  // A cancelled build must forward the signal to its wrapper, never stop all Gradle clients.
  write("gradlew", `trap 'touch stopped; exit 143' TERM
touch running
for n in {1..200}; do sleep 0.05; done
`);
  const child = spawn("bash", [script, "build", "--repo", home, "--abi", "arm64-v8a"], {
    cwd: home, env: {PATH: process.env.PATH, HOME: home, JAVA_HOME: path.join(home, "jdk")},
  });
  const result = once(child, "exit");
  try {
    for (let n = 0; n < 100 && !fs.existsSync(path.join(home, "running")); n++) await pause(50);
    assert.ok(fs.existsSync(path.join(home, "running")));
    child.kill("SIGTERM");
    assert.deepEqual(await result, [130, null]);
    assert.ok(fs.existsSync(path.join(home, "stopped")));
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill("SIGTERM");
  }
  console.log("SELF_BUILD_TESTS_PASSED");
} finally {
  fs.rmSync(home, {recursive: true, force: true});
}
