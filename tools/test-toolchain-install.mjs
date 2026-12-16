import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {downloadText, downloadCandidateUrls, downloadEnvironment, aptDownloadArgs, readDownloadNetwork, saveDownloadNetwork} from '../runtime/download-network.mjs';
import {fetchAvailableVersions, parseAndroidRepository} from '../runtime/toolchain-versions.mjs';
import {installToolchain, useToolchainVersion, uninstallToolchain, listToolchains, cancelActiveOperations, ensurePnpmBinaries, buildManagedToolchainEnv} from '../runtime/toolchain-hub.mjs';
import {runCompile, scanProjectDeps} from '../runtime/project-deps-hub.mjs';

const exec = promisify(execFile);
const home = await fs.mkdtemp(path.join(os.tmpdir(), 'galiais-installer-test-'));
const env = {
  HOME: home,
  PATH: path.join(home, 'bin') + ':/usr/bin:/bin:' + path.dirname(process.execPath),
  LANG: 'C.UTF-8',
  ANDROID_HOME: path.join(home, 'android-sdk'),
  ANDROID_SDK_ROOT: path.join(home, 'android-sdk'),
};
async function findHostTool(name) {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    const candidate = path.join(dir, name);
    try { await fs.access(candidate); return candidate; } catch {}
  }
  return '';
}
const hostUnzip = await findHostTool('unzip');
const hostPython = await findHostTool('python3');
await fs.mkdir(path.join(home, 'bin'), {recursive: true});
await fs.mkdir(path.join(home, 'android-sdk'), {recursive: true});
if (hostUnzip) await fs.symlink(hostUnzip, path.join(home, 'bin', 'unzip'));
if (hostPython) await fs.symlink(hostPython, path.join(home, 'bin', 'python3'));
const requests = [];
let archive;
let ndkArchive;
let slowRequested;
let holdDownload = false;
const server = http.createServer((req, res) => {
  requests.push(req.url);
  const url = new URL(req.url, 'http://fixture');
  if (url.pathname === '/fail-primary.tar.gz') {
    res.writeHead(502);
    res.end('bad gateway');
    return;
  }
  if (url.pathname === '/slow.tar.gz') {
    res.writeHead(200, {'content-length': archive.length});
    res.write(archive.subarray(0, 1));
    slowRequested?.();
    if (!holdDownload) res.end(archive.subarray(1));
  } else if (url.pathname.endsWith('.tar.gz')) {
    res.end(archive);
  } else if (url.pathname === '/android-ndk-fixture.zip') {
    res.end(ndkArchive);
  } else if (url.pathname === '/checksum') {
    res.end(createHash('sha256').update(archive).digest('hex') + '  tool.tar.gz\n');
  } else if (url.pathname === '/pnpm') {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({'dist-tags': {latest: '10.2.0'}, versions: {'9.9.0': {}, '10.1.0': {}, '10.2.0': {}, '10.10.0': {}}}));
  } else res.end('network-ok');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const local = `http://127.0.0.1:${server.address().port}`;
const cache = path.join(home, '.galiais/toolchains/version-cache');
async function fixtureVersion(version, extra = {}) {
  await fetchAvailableVersions({home, id: 'rust', refresh: true, env});
  const meta = JSON.parse(await fs.readFile(path.join(cache, 'rust.json'), 'utf8'));
  await fs.writeFile(path.join(cache, 'go.json'), JSON.stringify({...meta, versions: [{
    version, channel: 'stable', filename: 'tool.tar.gz', url: 'http://upstream.invalid/tool.tar.gz',
    checksumUrl: 'http://upstream.invalid/checksum', ...extra,
  }]}));
}
const current = () => fs.readlink(path.join(home, '.galiais/toolchains/go/current'));
try {
  await saveDownloadNetwork({proxyMode: 'manual', proxyUrl: local, preferIpv4: true}, home);
  assert.equal((await readDownloadNetwork(home)).proxyUrl, local);
  const config = await readDownloadNetwork(home);
  assert.equal(await downloadText('http://upstream.invalid/index', {config, env}), 'network-ok');
  assert.ok(requests.includes('http://upstream.invalid/index'), 'Metadata must use the configured proxy');
  const cleared = downloadEnvironment({proxyMode: 'none', proxyUrl: 'http://stale.invalid'}, {HTTP_PROXY: local, https_proxy: local});
  assert.equal(cleared.HTTP_PROXY, undefined);
  assert.equal(cleared.https_proxy, undefined);
  assert.equal(downloadEnvironment({proxyMode: 'system'}, {HTTP_PROXY: ''}).HTTP_PROXY, undefined, 'An empty inherited proxy must be unset for Java SDK tools');
  assert.deepEqual(aptDownloadArgs({proxyMode: 'none', preferIpv4: true}), ['-o', 'Acquire::ForceIPv4=true', '-o', 'Acquire::http::Proxy=DIRECT', '-o', 'Acquire::https::Proxy=DIRECT']);
  assert.ok(aptDownloadArgs({proxyMode: 'manual', proxyUrl: 'socks5://localhost:1080'}).includes('Acquire::https::Proxy=socks5h://localhost:1080'));
  await fs.writeFile(path.join(home, '.curlrc'), 'proxy = http://127.0.0.1:1\n');
  assert.equal(await downloadText(local + '/direct', {config: {proxyMode: 'none'}, env}), 'network-ok', 'Private curlrc must not override app settings');

  await saveDownloadNetwork({...config, npmRegistry: local}, home);
  const catalog = await fetchAvailableVersions({home, id: 'pnpm', env});
  assert.equal(catalog.versions[0].version, '10.2.0', 'Prefer the registry dist-tag, not insertion order');
  const previousRequests = requests.length;
  assert.equal((await fetchAvailableVersions({home, id: 'pnpm', env})).cached, true);
  assert.equal(requests.length, previousRequests);
  await saveDownloadNetwork({...config, npmRegistry: local, preferIpv4: false}, home);
  assert.equal((await fetchAvailableVersions({home, id: 'pnpm', env})).cached, false, 'Changing network settings invalidates cached URLs');

  const source = path.join(home, 'archive/go/bin');
  await fs.mkdir(source, {recursive: true});
  await fs.writeFile(path.join(source, 'go'), '#!/bin/sh\nprintf "go version go1.2.3 linux/arm64\\n"\n', {mode: 0o755});
  const tgz = path.join(home, 'fixture.tar.gz');
  await exec('tar', ['-czf', tgz, '-C', path.join(home, 'archive'), 'go']);
  archive = await fs.readFile(tgz);
  await fixtureVersion('1.2.3');
  const result = await installToolchain({home, id: 'go', version: '1.2.3', baseEnv: env});
  assert.equal(result.ok, true);
  assert.equal(result.status.toolchains.find(t => t.id === 'go').installed, true);
  assert.equal(await current(), 'versions/1.2.3');
  assert.ok(requests.includes('http://upstream.invalid/tool.tar.gz'));
  assert.ok(requests.includes('http://upstream.invalid/checksum'), 'Archive and checksum must share the metadata proxy');

  await fixtureVersion('1.2.3', {sha256: '0'.repeat(64)});
  await assert.rejects(installToolchain({home, id: 'go', version: '1.2.3', baseEnv: env}), /校验失败/);
  assert.equal(await current(), 'versions/1.2.3', 'Corrupt reinstall must preserve the previous version');
  assert.equal((await exec(path.join(home, '.galiais/toolchains/go/current/bin/go'), ['version'], {env})).stdout.trim(), 'go version go1.2.3 linux/arm64');

  const badRoot = path.join(home, '.galiais/toolchains/go/versions/9.9.9/bin');
  await fs.mkdir(badRoot, {recursive: true});
  await fs.writeFile(path.join(badRoot, 'go'), '#!/bin/sh\nexit 42\n', {mode: 0o755});
  await assert.rejects(useToolchainVersion({home, id: 'go', version: '9.9.9', baseEnv: env}));
  assert.equal(await current(), 'versions/1.2.3', 'Switch must probe before changing the active symlink');
  const empty = path.join(home, '.galiais/toolchains/zig/versions/0.99');
  await fs.mkdir(empty, {recursive: true});
  const listed = await listToolchains(home, {baseEnv: env});
  assert.deepEqual(listed.toolchains.find(t => t.id === 'zig').installedVersions, []);

  await fixtureVersion('1.2.4', {url: 'http://upstream.invalid/slow.tar.gz'});
  holdDownload = true;
  const started = new Promise(resolve => { slowRequested = resolve; });
  const installing = installToolchain({home, id: 'go', version: '1.2.4', baseEnv: env});
  const rejected = assert.rejects(installing, /终止|取消|abort/i);
  await started;
  await assert.rejects(uninstallToolchain({home, id: 'go', baseEnv: env}), /任务正在执行/);
  assert.equal(cancelActiveOperations().cancelled, 1);
  await rejected;
  assert.equal(await current(), 'versions/1.2.3');
  const leftovers = await fs.readdir(path.join(home, '.galiais/toolchains/go'));
  assert.ok(!leftovers.some(n => n.endsWith('.part') || n.startsWith('.stage-')), 'Cancelled downloads must clean staging files');

  await uninstallToolchain({home, id: 'go', version: '9.9.9', baseEnv: env});
  await uninstallToolchain({home, id: 'go', version: '1.2.3', baseEnv: env});
  await assert.rejects(current(), {code: 'ENOENT'});

  const android = parseAndroidRepository(`<repository><remotePackage path="cmdline-tools;latest"><channelRef ref="channel-0"/><archives><archive><host-os>windows</host-os><complete><url>wrong.zip</url></complete></archive><archive><host-os>linux</host-os><complete><url>tools.zip</url><checksum type="sha1">${'a'.repeat(40)}</checksum></complete></archive></archives></remotePackage><remotePackage path="cmdline-tools;preview"><channelRef ref="channel-1"/><archives><archive><complete><url>preview.zip</url></complete></archive></archives></remotePackage></repository>`);
  assert.equal(android.get('cmdline-tools;latest').filename, 'tools.zip');
  assert.equal(android.size, 1);
  const licensed = parseAndroidRepository('<repository><license id="test-license">Terms\n  of use\n\nKeep  this.</license><remotePackage path="platforms;android-36"><uses-license ref="test-license"/><archives><archive><complete><url>platform.zip</url></complete></archive></archives></remotePackage></repository>');
  assert.equal(licensed.get('platforms;android-36').licenseHash, createHash('sha1').update('Terms of use\n\nKeep this.').digest('hex'), 'SDK license hashes must match the Android XML adapter');

  const ndkXml = `<repository>
    <remotePackage path="ndk;29.0.14206865"><channelRef ref="channel-0"/><archives><archive><host-os>linux</host-os><complete><url>ndk-r29-linux.zip</url><checksum type="sha1">${'b'.repeat(40)}</checksum></complete></archive></archives></remotePackage>
    <remotePackage path="ndk;31.0.16996043"><channelRef ref="channel-1"/><archives>
      <archive><host-os>linux</host-os><host-arch>x64</host-arch><complete><url>ndk-r31-x64.zip</url><checksum type="sha1">${'c'.repeat(40)}</checksum></complete></archive>
      <archive><host-os>linux</host-os><host-arch>aarch64</host-arch><complete><url>ndk-r31-arm64.zip</url><checksum type="sha1">${'d'.repeat(40)}</checksum></complete></archive>
    </archives></remotePackage></repository>`;
  const stableRepo = parseAndroidRepository(ndkXml);
  assert.ok(stableRepo.has('ndk;29.0.14206865'));
  assert.equal(stableRepo.has('ndk;31.0.16996043'), false, 'Stable view must hide preview NDK packages');
  const armRepo = parseAndroidRepository(ndkXml, {includePreview: true, hostArch: 'aarch64', requireExplicitNdkArch: true});
  assert.equal(armRepo.has('ndk;29.0.14206865'), false, 'ARM64 must reject legacy NDK archives without host-arch');
  assert.equal(armRepo.get('ndk;31.0.16996043').filename, 'ndk-r31-arm64.zip');
  const x64Repo = parseAndroidRepository(ndkXml, {includePreview: true, hostArch: 'x64'});
  assert.ok(x64Repo.has('ndk;29.0.14206865'), 'x64 accepts legacy Linux NDK packages');
  assert.equal(x64Repo.get('ndk;31.0.16996043').filename, 'ndk-r31-x64.zip');

  const prebuilt = process.arch === 'arm64' ? 'linux-arm64' : 'linux-x86_64';
  const ndkZipPath = path.join(home, 'android-ndk-fixture.zip');
  const zipScript = [
    'import stat, sys, zipfile',
    'out, prebuilt = sys.argv[1], sys.argv[2]',
    "root = 'android-ndk-fixture'",
    'files = {',
    "  'source.properties': ('Pkg.Desc = Android NDK\\nPkg.Revision = 31.0.16996043-beta1\\nPkg.BaseRevision = 31.0.16996043\\nPkg.ReleaseName = r31-beta-fixture\\n', 0o644),",
    "  'build/cmake/android.toolchain.cmake': ('# fixture\\n', 0o644),",
    "  f'toolchains/llvm/prebuilt/{prebuilt}/bin/clang': (\"#!/bin/sh\\nprintf 'Android fixture clang version 99.0.0'\\n\", 0o755),",
    '}',
    "with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as zf:",
    '  for rel, (content, mode) in files.items():',
    "    info = zipfile.ZipInfo(f'{root}/{rel}')",
    '    info.external_attr = (stat.S_IFREG | mode) << 16',
    '    info.compress_type = zipfile.ZIP_DEFLATED',
    '    zf.writestr(info, content)',
  ].join('\n');

  const wrongPrebuilt = process.arch === 'arm64' ? 'linux-x86_64' : 'linux-arm64';
  const wrongNdk = path.join(home, 'android-sdk', 'ndk', '29.0.14206865');
  await fs.mkdir(path.join(wrongNdk, 'build', 'cmake'), {recursive: true});
  await fs.mkdir(path.join(wrongNdk, 'toolchains', 'llvm', 'prebuilt', wrongPrebuilt, 'bin'), {recursive: true});
  await fs.writeFile(path.join(wrongNdk, 'source.properties'), 'Pkg.BaseRevision = 29.0.14206865\nPkg.ReleaseName = r29-fixture\n');
  await fs.writeFile(path.join(wrongNdk, 'build', 'cmake', 'android.toolchain.cmake'), '# fixture\n');
  await fs.writeFile(path.join(wrongNdk, 'toolchains', 'llvm', 'prebuilt', wrongPrebuilt, 'bin', 'clang'), '#!/bin/sh\nprintf "clang version 0.0.0"\n', {mode: 0o755});

  await exec(hostPython || 'python3', ['-c', zipScript, ndkZipPath, prebuilt], {env: process.env});
  ndkArchive = await fs.readFile(ndkZipPath);
  await fetchAvailableVersions({home, id: 'rust', refresh: true, env});
  const ndkMeta = JSON.parse(await fs.readFile(path.join(cache, 'rust.json'), 'utf8'));
  await fs.writeFile(path.join(cache, 'android-ndk.json'), JSON.stringify({...ndkMeta, versions: [{
    version: '31.0.16996043', channel: 'beta', filename: 'android-ndk-fixture.zip',
    url: local + '/android-ndk-fixture.zip', sha1: createHash('sha1').update(ndkArchive).digest('hex'),
    sizeBytes: ndkArchive.length, licenseId: 'android-sdk-license', licenseHash: 'e'.repeat(40),
  }]}));
  const ndkInstalled = await installToolchain({home, id: 'android-ndk', version: '31.0.16996043', baseEnv: env});
  assert.equal(ndkInstalled.ok, true);
  const ndkDir = path.join(home, 'android-sdk', 'ndk', '31.0.16996043');
  await fs.access(path.join(ndkDir, 'source.properties'));
  const licenseFile = await fs.readFile(path.join(home, 'android-sdk', 'licenses', 'android-sdk-license'), 'utf8');
  assert.ok(licenseFile.includes('e'.repeat(40)));
  const ndkItem = ndkInstalled.status.toolchains.find(t => t.id === 'android-ndk');
  assert.equal(ndkItem.installed, true);
  assert.equal(ndkItem.activeVersion, '31.0.16996043');
  assert.deepEqual(ndkItem.installedVersions, ['31.0.16996043']);
  assert.ok(ndkItem.binPath.endsWith(path.join('bin', 'clang')));
  const managed = buildManagedToolchainEnv(home, env);
  assert.equal(managed.env.ANDROID_NDK_HOME, await fs.realpath(ndkDir));
  assert.equal(managed.env.ANDROID_NDK_ROOT, await fs.realpath(ndkDir));
  const clangResult = await exec('clang', ['--version'], {env: managed.env});
  assert.match(clangResult.stdout, /clang version 99\.0\.0/);
  await assert.rejects(uninstallToolchain({home, id: 'android-ndk', baseEnv: env}), /指定.*版本/);
  await uninstallToolchain({home, id: 'android-ndk', version: '31.0.16996043', baseEnv: env});
  await assert.rejects(fs.access(ndkDir), {code: 'ENOENT'});
  const afterRemove = await listToolchains(home, {baseEnv: env, refresh: true});
  assert.equal(afterRemove.toolchains.find(t => t.id === 'android-ndk').installed, false);

  const project = path.join(home, 'workspace');
  await fs.mkdir(project);
  await fs.writeFile(path.join(project, 'gradlew'), '#!/bin/sh\nprintf "wrapper-ok\\n"\n', {mode: 0o644});
  const compiled = await runCompile({home, cwd: project, command: './gradlew', args: ['help']});
  assert.equal(compiled.ok, true, compiled.stderr);
  assert.match(compiled.stdout, /wrapper-ok/);
  // A package manager/build shell may have children. Cancelling only the parent
  // would leave the background write running after the UI reports cancellation.
  await fs.writeFile(path.join(project, 'gradlew'), '#!/bin/sh\nprintf ready > started\n(sleep 2; printf orphan > orphan) &\nwait\n', {mode: 0o644});
  const building = runCompile({home, cwd: project, command: './gradlew', args: ['build']});
  for (let i = 0; i < 100; i++) {
    if (await fs.access(path.join(project, 'started')).then(() => true).catch(() => false)) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(cancelActiveOperations().cancelled, 1);
  assert.equal((await building).ok, false);
  await new Promise(resolve => setTimeout(resolve, 2100));
  await assert.rejects(fs.access(path.join(project, 'orphan')), {code: 'ENOENT'});
  // 验证 GitHub 镜像优先且自动保留直连回退，避免单镜像失效导致整个工具链不可装
  assert.deepEqual(
    downloadCandidateUrls('https://github.com/oven-sh/bun/releases/download/v1/bun.zip', {githubMirrorPrefix: 'https://gh.example'}, ['https://mirror.example/bun.zip']),
    ['https://gh.example/https://github.com/oven-sh/bun/releases/download/v1/bun.zip', 'https://github.com/oven-sh/bun/releases/download/v1/bun.zip', 'https://mirror.example/bun.zip'],
  );

  // 验证主源 502 时自动回退到 fallbackUrls 并上报字节进度与镜像主机名
  await fixtureVersion('1.2.5', {
    url: 'http://upstream.invalid/fail-primary.tar.gz',
    fallbackUrls: ['http://upstream.invalid/tool.tar.gz'],
  });
  const fallbackEvents = [];
  const fbResult = await installToolchain({home, id: 'go', version: '1.2.5', baseEnv: env, onProgress: e => fallbackEvents.push(e)});
  assert.equal(fbResult.ok, true);
  assert.ok(fallbackEvents.some(e => e.phase === 'download' && e.downloadedBytes > 0), 'Must report real byte progress during download');
  assert.ok(fallbackEvents.some(e => (e.logLine || '').includes('切换备用下载源')), 'Must log mirror fallback');
  await uninstallToolchain({home, id: 'go', version: '1.2.5', baseEnv: env});

  // 验证 Maven / Dart / .NET 依赖清单真实解析与真实退出码透传
  await fs.writeFile(path.join(project, 'pubspec.yaml'), 'name: demo\ndependencies:\n  http: ^1.2.0\ndev_dependencies:\n  test: ^1.25.0\n');
  await fs.writeFile(path.join(project, 'pom.xml'), '<project><dependencies><dependency><groupId>org.junit</groupId><artifactId>junit</artifactId><version>5.10.0</version><scope>test</scope></dependency></dependencies></project>');
  await fs.writeFile(path.join(project, 'App.csproj'), '<Project><ItemGroup><PackageReference Include="Newtonsoft.Json" Version="13.0.3" /></ItemGroup></Project>');
  const scanned = await scanProjectDeps({home, cwd: project});
  assert.equal(scanned.ecosystems.find(e => e.ecosystem === 'dart').depCount, 2);
  assert.equal(scanned.ecosystems.find(e => e.ecosystem === 'maven').depCount, 1);
  assert.equal(scanned.ecosystems.find(e => e.ecosystem === 'dotnet').depCount, 1);
  await fs.writeFile(path.join(project, 'gradlew'), '#!/bin/sh\nexit 17\n', {mode: 0o755});
  const failedBuild = await runCompile({home, cwd: project, command: './gradlew', args: ['check']});
  assert.equal(failedBuild.ok, false);
  assert.equal(failedBuild.exitCode, 17, 'Compile failure must preserve real non-zero exit code');

  // 验证 pnpm v12 原生 ELF 在 musl 兼容层与缺失 bin 入口场景下自动补齐可执行包装器，避免 spawn .../bin/pnpm ENOENT
  const pnpmMuslRoot = path.join(home, 'pnpm-musl');
  await fs.mkdir(path.join(pnpmMuslRoot, 'lib/node_modules/pnpm'), {recursive: true});
  await fs.writeFile(path.join(pnpmMuslRoot, 'lib/node_modules/pnpm/pnpm'), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]));
  await ensurePnpmBinaries(pnpmMuslRoot, {hasSystemGlibcLoader: false, hasCompatGlibcDir: true});
  const muslWrapper = await fs.readFile(path.join(pnpmMuslRoot, 'bin/pnpm'), 'utf8');
  assert.ok(muslWrapper.includes('/opt/galiais-glibc/lib'), 'Musl rootfs must wrap native glibc pnpm ELF with compat loader');

  const pnpmPlaceholderRoot = path.join(home, 'pnpm-placeholder');
  await fs.mkdir(path.join(pnpmPlaceholderRoot, 'lib/node_modules/pnpm/bin'), {recursive: true});
  await fs.mkdir(path.join(pnpmPlaceholderRoot, 'bin'), {recursive: true});
  await fs.writeFile(path.join(pnpmPlaceholderRoot, 'lib/node_modules/pnpm/pnpm'), '# shebang-less placeholder\nexit 0\n', {mode: 0o755});
  await fs.writeFile(path.join(pnpmPlaceholderRoot, 'lib/node_modules/pnpm/bin/pnpm.mjs'), 'console.log("12.28.0");\n');
  await fs.symlink('../lib/node_modules/pnpm/pnpm', path.join(pnpmPlaceholderRoot, 'bin/pnpm'));
  await ensurePnpmBinaries(pnpmPlaceholderRoot, {hasSystemGlibcLoader: true, hasCompatGlibcDir: false});
  const jsFallbackWrapper = await fs.readFile(path.join(pnpmPlaceholderRoot, 'bin/pnpm'), 'utf8');
  assert.ok(jsFallbackWrapper.includes('exec node "$root/lib/node_modules/pnpm/bin/pnpm.mjs"'), 'Shebang-less placeholder must fall back to Node wrapper');

  console.log('Toolchain installer: isolated config, proxy, cache, download, checksum, activation, rollback, cancellation, Android metadata, pnpm wrapper and Gradle wrapper checks passed.');
} finally {
  cancelActiveOperations();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await fs.rm(home, {recursive: true, force: true});
}
