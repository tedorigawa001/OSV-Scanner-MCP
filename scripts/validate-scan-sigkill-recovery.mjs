/** Measure private scan copies left by SIGKILL and recovered on startup. */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmod, lstat, lutimes, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, utimes, writeFile} from 'node:fs/promises';
import {connect} from 'node:net';
import {tmpdir} from 'node:os';
import {basename, delimiter, dirname, isAbsolute, join} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';

const [consumer, cache, output, ...extra] = process.argv.slice(2);
assert.ok(!extra.length && [consumer, cache, output].every(arg => arg && isAbsolute(arg)),
  'Usage: node scripts/validate-scan-sigkill-recovery.mjs /consumer /maven-cache /new-report.json');
assert.ok(['darwin', 'linux'].includes(process.platform));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = async file => JSON.parse(await readFile(file, 'utf8'));
const app = join(consumer, 'node_modules/osv-scanner-mcp');
const entry = join(app, 'dist/index.js');
const pkg = await json(join(app, 'package.json'));
const manifest = await json(join(cache, 'manifest.json'));
const [db] = manifest.databases;
assert.equal(manifest.databases.length, 1);
assert.equal(db.ecosystem, 'Maven');
const archive = await readFile(join(cache, 'objects', db.sha256 + '.zip'));
assert.equal(archive.length, db.bytes);
assert.equal(hash(archive), db.sha256);

const network = {};
for (const [family, host] of [['ipv4', '127.0.0.1'], ['ipv6', '::1']]) {
  network[family] = await new Promise((resolve, reject) => {
    const socket = connect({host, port: 9});
    socket.setTimeout(2000, () => { socket.destroy(); reject(Error('Network probe timed out')); });
    socket.once('connect', () => { socket.destroy(); reject(Error('Network probe connected')); });
    socket.once('error', error => resolve(error.code));
  });
  assert.ok(['EPERM', 'EACCES'].includes(network[family]), 'Expected OS network denial');
}

const root = await mkdtemp(join(await realpath(tmpdir()), 'osv-sigkill-case-'));
const working = join(root, 'tmp');
const project = join(root, 'project');
const ageHours = 24;
const hour = 3_600_000;
const children = new Map();
const stops = [];

async function waitFor(check, label, timeout = 30_000) {
  const deadline = performance.now() + timeout;
  do {
    const value = await check();
    if (value !== undefined) return value;
    await delay(30);
  } while (performance.now() < deadline);
  throw Error('Timed out checking ' + label);
}

async function start(scanner) {
  const child = spawn(process.execPath, [entry], {cwd: root, stdio: ['pipe', 'pipe', 'pipe'], env: {
    HOME: root, TMPDIR: working, PATH: dirname(process.execPath) + delimiter + '/usr/bin' + delimiter + '/bin',
    OSV_MCP_OFFLINE: '1', OSV_MCP_OFFLINE_DB_DIR: cache, OSV_MCP_ALLOWED_ROOT: project, OSV_MCP_REQUIRE_ALLOWED_ROOT: '1',
    OSV_MCP_AUTO_DOWNLOAD: '0', ...(scanner && {OSV_SCANNER_PATH: scanner}),
  }});
  let ended;
  const outcome = new Promise(resolve => {
    child.once('exit', (code, signal) => resolve({code, signal}));
    child.once('error', error => resolve({error}));
  }).then(result => {
    ended = result;
    children.delete(child);
    return result;
  });
  children.set(child, outcome);
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', text => { stderr += text; });
  const messages = new Map();
  const reader = createInterface({input: child.stdout});
  reader.on('line', line => { const response = JSON.parse(line); messages.set(response.id, response); });
  const send = request => child.stdin.write(JSON.stringify({jsonrpc: '2.0', ...request}) + '\n');
  const result = id => waitFor(() => {
    if (ended) throw Error('Server exited while waiting for MCP response ' + id, {cause: ended});
    return messages.get(id);
  }, 'MCP response ' + id);
  send({id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'sigkill-check', version: '1'}}});
  assert.equal((await result(1)).result.serverInfo.version, pkg.version);
  send({method: 'notifications/initialized'});
  return {child, outcome, send, result, messages, removed: () => {
    const match = stderr.match(/removed (\d+) temporary director(?:y|ies) left from a previous run/);
    return match ? Number(match[1]) : undefined;
  }};
}

async function terminate(server, signal, expected) {
  assert.ok(server.child.kill(signal));
  assert.deepEqual(await server.outcome, expected);
}

async function roots() {
  const dirs = [];
  for (const name of (await readdir(working)).sort()) {
    const fd = await lstat(join(working, name));
    if (fd.isDirectory() && /^osv-mcp-(snap|sbom)-[A-Za-z0-9]{6}$/.test(name)) dirs.push(name);
  }
  return dirs;
}

async function footprint(names) {
  const report = [];
  for (const name of names) {
    const location = join(working, name);
    const files = [];
    async function visit(relative = '') {
      for (const leaf of (await readdir(join(location, relative))).sort()) {
        const key = join(relative, leaf);
        const file = join(location, key);
        const stats = await lstat(file);
        if (stats.isDirectory()) await visit(key);
        else {
          assert.ok(stats.isFile());
          const name = key.startsWith('tree/') ? basename(key) : key;
          files.push({name, bytes: stats.size, allocated_bytes: stats.blocks * 512, sha256: hash(await readFile(file))});
        }
      }
    }
    await visit();
    const st = await lstat(location);
    assert.equal(st.uid, process.getuid());
    assert.equal(st.mode & 0o777, 0o700);
    report.push({name, files});
  }
  return report;
}

async function interrupt(tool, args) {
  const before = new Set(await roots());
  const scanner = join(root, tool + '.cjs');
  const ready = scanner + '.ready', probe = scanner + '.probe', survived = scanner + '.survived';
  const release = scanner + '.release', stopped = scanner + '.stopped';
  stops.push({release, ready, stopped});
  await writeFile(scanner, '#!' + process.execPath + '\n' + `
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(ready)}, 'ready');
setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(root)})) process.exit(0);
  if (fs.existsSync(${JSON.stringify(release)})) {
    fs.writeFileSync(${JSON.stringify(stopped)}, 'exit');
    process.exit(0);
  }
  if (fs.existsSync(${JSON.stringify(probe)})) fs.writeFileSync(${JSON.stringify(survived)}, 'alive');
}, 25);
setTimeout(() => process.exit(2), 45000);
`);
  await chmod(scanner, 0o700);
  const exists = file => lstat(file).then(() => true, error => { if (error.code !== 'ENOENT') throw error; });
  const server = await start(scanner);
  server.send({id: 2, method: 'tools/call', params: {name: tool, arguments: args}});
  await waitFor(() => exists(ready), tool + ' stand-in reached');
  assert.equal(server.messages.has(2), false);
  const names = (await roots()).filter(name => !before.has(name));
  const beforeKill = await footprint(names);
  assert.equal(beforeKill.length, 2);
  assert.ok(beforeKill.some(dir => dir.files.some(file => file.name === 'osv-scalibr/Maven/all.zip' && file.sha256 === db.sha256)));
  const copiedName = tool === 'scan_sbom' ? 'input.cdx.json' : 'pom.xml';
  assert.ok(beforeKill.some(dir => dir.files.some(file => file.name === copiedName)));
  await terminate(server, 'SIGKILL', {code: null, signal: 'SIGKILL'});
  assert.deepEqual(await footprint(names), beforeKill);
  await writeFile(probe, 'probe');
  await waitFor(() => exists(survived), tool + ' stand-in survived SIGKILL of server');
  await writeFile(release, 'release');
  await waitFor(() => exists(stopped), tool + ' stand-in accepted release');
  return {tool, exit_signal: 'SIGKILL', scanner_survived_parent: true, scanner_released: true, snapshots: beforeKill};
}

async function markAge(names, ms) {
  const date = new Date(Date.now() - ms);
  for (const name of names) await utimes(join(working, name), date, date);
}

async function restart() {
  const witness = 'osv-mcp-snap-Old001';
  await mkdir(join(working, witness), {mode: 0o700});
  await markAge([witness], 48 * hour);
  const server = await start();
  const removed = await waitFor(server.removed, 'startup cleanup completion');
  await assert.rejects(lstat(join(working, witness)), {code: 'ENOENT'});
  return {server, removed: removed - 1};
}

const stop = server => terminate(server, 'SIGTERM', {code: 143, signal: null});
try {
  await mkdir(working, {mode: 0o700});
  await mkdir(project);
  await writeFile(join(project, 'pom.xml'), '<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion><groupId>offline.example</groupId><artifactId>sigkill-fixture</artifactId><version>1.0.0</version><dependencies><dependency><groupId>org.apache.logging.log4j</groupId><artifactId>log4j-core</artifactId><version>2.14.1</version></dependency></dependencies></project>\n');
  const bom = join(project, 'input.cdx.json');
  await writeFile(bom, JSON.stringify({bomFormat: 'CycloneDX', specVersion: '1.5', version: 1,
    components: [{type: 'library', name: 'log4j-core', version: '2.14.1', purl: 'pkg:maven/org.apache.logging.log4j/log4j-core@2.14.1'}]}));
  const interruptions = [await interrupt('scan_project', {project_path: project}), await interrupt('scan_sbom', {sbom_path: bom})];
  const candidates = await roots(), residual = await footprint(candidates);
  assert.equal(candidates.length, 4);
  assert.equal(residual.flatMap(dir => dir.files).filter(file => file.sha256 === db.sha256).length, 2);

  const outside = join(root, 'link-target');
  await mkdir(outside);
  await writeFile(join(outside, 'marker'), 'keep');
  const controls = ['osv-mcp-snap-Link01', 'osv-mcp-snap-File01', 'osv-mcp-snap-toolong'];
  await symlink(outside, join(working, controls[0]));
  const old = new Date(Date.now() - 48 * hour);
  await utimes(outside, old, old);
  await lutimes(join(working, controls[0]), old, old);
  await writeFile(join(working, controls[1]), 'keep');
  await mkdir(join(working, controls[2]));
  await writeFile(join(working, controls[2], 'marker'), 'keep');
  await markAge([controls[1], controls[2]], 48 * hour);

  const immediate = await restart();
  assert.equal(immediate.removed, 0);
  assert.deepEqual(await footprint(candidates), residual);
  await stop(immediate.server);

  const minute = 60_000;
  await markAge(candidates, ageHours * hour - minute);
  const below = await restart();
  assert.equal(below.removed, 0);
  assert.deepEqual(await footprint(candidates), residual);
  await markAge(candidates, ageHours * hour + minute);
  below.server.send({id: 3, method: 'tools/list'});
  assert.ok((await below.server.result(3)).result.tools.length > 0);
  assert.deepEqual(await footprint(candidates), residual);
  await stop(below.server);

  const aged = await restart();
  assert.equal(aged.removed, candidates.length);
  assert.deepEqual(await readdir(working).then(names => names.sort()), [...controls].sort());
  assert.equal(await readlink(join(working, controls[0])), outside);
  assert.equal(await readFile(join(outside, 'marker'), 'utf8'), 'keep');
  assert.ok((await lstat(join(working, controls[1]))).isFile());
  assert.equal(await readFile(join(working, controls[1]), 'utf8'), 'keep');
  assert.ok((await lstat(join(working, controls[2]))).isDirectory());
  assert.equal(await readFile(join(working, controls[2], 'marker'), 'utf8'), 'keep');
  await stop(aged.server);

  const files = residual.flatMap(dir => dir.files);
  const record = {schema: 1, date: new Date().toISOString(), platform: process.platform, arch: process.arch, runtime: process.version,
    package_version: pkg.version, package_sha256: hash(await readFile(join(dirname(consumer), 'application.tgz'))),
    runner_sha256: hash(await readFile(new URL(import.meta.url))), os_network_denial: network, database: db, interruptions,
    residual_before_recovery: {directories: candidates.length, files: files.length, logical_file_bytes: files.reduce((n, f) => n + f.bytes, 0),
      allocated_file_bytes: files.reduce((n, f) => n + f.allocated_bytes, 0)},
    restarts: [{age: 'immediate', removed: immediate.removed}, {age: '23h59m', removed: below.removed},
      {age: '24h01m', removed: aged.removed, residual_snapshot_file_bytes: 0}],
    aged_while_running_retained: true, preserved_controls: ['symlink_and_target', 'regular_file', 'wrong_name_directory']};
  await writeFile(output, JSON.stringify(record, null, 2) + '\n', {flag: 'wx'});
  console.log(JSON.stringify({platform: record.platform, ...record.residual_before_recovery, restarts: record.restarts}));
} finally {
  for (const {release} of stops) await writeFile(release, 'release');
  const active = [...children];
  for (const [child] of active) child.kill('SIGKILL');
  await Promise.all(active.map(([, outcome]) => outcome));
  for (const {ready, stopped} of stops) {
    if (await lstat(ready).catch(() => null)) await waitFor(() => lstat(stopped).catch(() => undefined), 'scanner release', 1000).catch(() => {});
  }
  await rm(root, {recursive: true, force: true});
}
