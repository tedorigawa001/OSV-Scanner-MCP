/** Diagnose cold lookups in the published v0.27.3 package without editing the installation. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createReadStream, writeFileSync} from 'node:fs';
import {mkdtemp, open, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire, registerHooks} from 'node:module';
import {connect} from 'node:net';
import {tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const readerHash = '34a73b48b88e1e50f822be6711553080ad044a49f4cfb27d88623a59643bfe7a';
const cacheHash = '94067299207d146c832db14a5ec279b95063f2460e531d2718c87ee539222d45';
const entryHash = '04c43c016c8f21469083d27e2cd23dbca7fcf9cacc6676f7ccfc994151eea2c9';
const hash = value => createHash('sha256').update(value).digest('hex');
async function hashFile(file) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}

function insert(source, anchor, replacement) {
  const at = source.indexOf(anchor);
  assert.ok(at >= 0 && source.indexOf(anchor, at + anchor.length) < 0, `Expected one source anchor: ${anchor}`);
  return source.slice(0, at) + replacement + source.slice(at + anchor.length);
}

function preload() {
  const {OSV_PROFILE_TRACE: trace, OSV_PROFILE_ENTRY: entry, OSV_PROFILE_MODE: mode} = process.env;
  const product = new URL('osv/offlineRecord.js', pathToFileURL(entry)).href;
  const cache = new URL('osv/offlineCache.js', pathToFileURL(entry)).href;
  let fetchAttempts = 0;
  globalThis.fetch = () => {fetchAttempts++; throw new Error('Offline profile attempted fetch');};
  let begin, cpu, last, phase, ecosystem, counts, result, errorKind;
  let phases, progress;
  const probe = (next, extra = {}, now = performance.now()) => {
    if (phase) phases[phase] = (phases[phase] ?? 0) + now - last;
    last = now;
    phase = next;
    Object.assign(progress, extra);
  };
  globalThis.mixedLookupProbe = {
    start() {
      begin = last = performance.now();
      cpu = process.cpuUsage();
      counts = Object.create(null);
      phases = Object.create(null);
      progress = {};
      phase = 'lookup_setup';
    },
    probe,
    archive(name, indexed) {
      ecosystem = name;
      counts[name] = {indexed, declared_entries: null, completed_entries: 0, expanded_bytes: 0, validated_directory: false, end_received: false, closed: false};
      probe(name + '.directory_layout_and_open');
    },
    declared(count) {counts[ecosystem].declared_entries = count;},
    entry(bytes) {const row = counts[ecosystem]; row.completed_entries++; row.expanded_bytes += bytes;},
    end() {counts[ecosystem].end_received = true;},
    directoryDone() {counts[ecosystem].validated_directory = true;},
    closeStart() {progress.archive_stop_phase = phase; probe(ecosystem + '.archive_close');},
    closed() {counts[ecosystem].closed = true;},
    timedOut() {
      progress.timeout_observed ??= {phase, elapsed_ms: performance.now() - begin};
    },
    outcome(value, error) {
      result = value ? {matches: value.records.length, index_published: progress.index_published === true} : null;
      errorKind = error?.kind ?? null;
    },
    finish() {
      const now = performance.now();
      probe(undefined, {}, now);
      writeFileSync(trace, JSON.stringify({elapsed_ms: now - begin, cpu_us: process.cpuUsage(cpu),
        phases_ms: phases, archives: counts, progress, result, error_kind: errorKind, fetch_attempts: fetchAttempts}), {flag: 'wx'});
    },
  };
  const add = (s, anchor, code) => insert(s, anchor, code + '\n' + anchor);
  registerHooks({load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (url !== product && url !== cache) return loaded;
    let s = loaded.source.toString();
    const p = 'globalThis.mixedLookupProbe';
    if (url === cache) {
      assert.equal(hash(loaded.source), cacheHash, 'Expected the published v0.27.3 cache');
      s = add(s, "const dest = path.join(target, 'all.zip'), copied = await copyRegularFile(", `${p}.probe(d.ecosystem + '.snapshot_copy');`);
      s = add(s, 'const v = await hashFile(dest);', `${p}.probe(d.ecosystem + '.snapshot_sha256');`);
      s = add(s, 'if (v.sha256 !== d.sha256 || v.bytes !== d.bytes)', `${p}.probe('snapshot_setup_and_validation');`);
    } else {
      assert.equal(hash(loaded.source), readerHash, 'Expected the published v0.27.3 reader');
      const timeoutError = "new ScanToolError('scan_timeout', 'Offline record lookup did not complete within its time limit; the search was not completed')";
      s = insert(s, `const timedOut = () => ${timeoutError};`, `const timedOut = () => {
        ${p}.timedOut();
        return ${timeoutError};
      };`);
      s = insert(s, 'return withScanCapacity({}, () => readOfflineVulnerability(id, options));', `return withScanCapacity({}, async () => {
        ${p}.start();
        try { const value = await readOfflineVulnerability(id, options); ${p}.outcome(value); return value; }
        catch (error) { ${p}.outcome(null, error); throw error; }
        finally { ${p}.finish(); }
      });`);
      if (mode === 'extended') s = insert(s, 'options.timeoutMs ?? 120000, 120000', '240000, 240000');
      s = add(s, 'snapshot = await captureOfflineDatabases(', `${p}.probe('snapshot_setup_and_validation');`);
      s = add(s, 'const identities = snapshot.metadata.databases.length > 1', `${p}.probe('index_selection');`);
      s = add(s, 'const layout = indexed ? undefined', `${p}.archive(db.ecosystem, !!indexed);`);
      s = add(s, 'const names = new Set();', `${p}.declared(layout.count);`);
      s = add(s, 'const entry = await new Promise((resolve, reject) => {', `${p}.probe(db.ecosystem + '.central_entry');`);
      s = insert(s, 'if (!entry)\n                        break;', `if (!entry) { ${p}.end(); break; }
        ${p}.probe(db.ecosystem + '.entry_validation_and_local_header');`);
      s = add(s, 'const record = await readRecord(zip.openReadStreamPromise(entry)', `${p}.probe(db.ecosystem + '.inflate_and_validate_record');`);
      s = add(s, 'expanded += bytes;', `${p}.probe(db.ecosystem + (identities ? '.canonical_digest_and_conflicts' : '.record_value_validation'));`);
      s = add(s, 'const matching = recordId === id', `${p}.probe(db.ecosystem + '.match_and_index');`);
      s = insert(s, 'throw invalid(\'ZIP directory entry count or size mismatch\');',
        `throw invalid('ZIP directory entry count or size mismatch');\n                ${p}.directoryDone();`);
      s = insert(s, '\n                }\n                if (directoryEntries !== layout.count',
        `\n                    ${p}.entry(bytes);\n                }\n                if (directoryEntries !== layout.count`);
      s = add(s, 'const archive = zip;\n                zip = undefined;', `${p}.closeStart();`);
      s = add(s, 'archive.off(\'error\', onArchiveError);', `${p}.probe(db.ecosystem + '.archive_finalize');`);
      s = insert(s, 'await closeArchive(archive);', `{ await closeArchive(archive); ${p}.closed(); }`);
      s = add(s, 'const records = [...matches.values()]', `${p}.probe('result_assembly');`);
      s = add(s, 'const cleanup = snapshot?.cleanup();', `${p}.probe('snapshot_cleanup');`);
      s = insert(s, 'if (draft)\n        cachedIndex = draft;', `${p}.probe('publication', {index_published: !!draft});
        if (draft) cachedIndex = draft;`);
    }
    return {...loaded, source: s};
  }});
}

async function denyNetwork(host) {
  const code = await new Promise((resolve, reject) => {
    const socket = connect({host, port: 9});
    socket.setTimeout(2000, () => {socket.destroy(); reject(new Error('TCP probe timed out'));});
    socket.once('connect', () => {socket.destroy(); reject(new Error('TCP probe connected'));});
    socket.once('error', error => resolve(error.code));
  });
  assert.ok(['EPERM', 'EACCES'].includes(code));
  return code;
}

async function run() {
  const [consumer, database, deniedFile, output, mode, id, ...extra] = process.argv.slice(2);
  assert.ok(extra.length === 0 && [consumer, database, deniedFile, output].every(value => value && isAbsolute(value)) &&
    ['plain', 'timed', 'extended'].includes(mode) && /^[A-Z0-9][A-Za-z0-9-]{2,63}$/.test(id ?? ''),
  'Usage: node profile-offline-mixed-lookup.mjs /consumer /db /denied-original /report.json plain|timed|extended OSV-ID');
  assert.equal(process.platform + '/' + process.arch, 'linux/arm64');
  const network = {ipv4: await denyNetwork('127.0.0.1'), ipv6: await denyNetwork('::1')};
  await assert.rejects(async () => (await open(deniedFile, 'r')).close(), {code: 'EACCES'});
  const install = join(consumer, 'node_modules/osv-scanner-mcp');
  const entry = join(install, 'dist/index.js');
  const cache = join(install, 'dist/osv/offlineCache.js');
  const reader = join(install, 'dist/osv/offlineRecord.js');
  assert.equal(await hashFile(entry), entryHash, 'Installed entry point differs from the published v0.27.3 file');
  assert.equal(await hashFile(cache), cacheHash, 'Installed cache differs from the published v0.27.3 file');
  assert.equal(await hashFile(reader), readerHash);
  const manifest = JSON.parse(await readFile(join(database, 'manifest.json'), 'utf8'));
  const packageHash = await hashFile(join(consumer, '../application.tgz'));
  assert.equal(packageHash, '74e265eaffb55bce9df821a9d61feaab0d0a73123a35e7fdb7d8607809d0f1f8');
  const require = createRequire(join(consumer, 'package.json'));
  const {Client} = require('@modelcontextprotocol/sdk/client/index.js');
  const {StdioClientTransport} = require('@modelcontextprotocol/sdk/client/stdio.js');
  const script = fileURLToPath(import.meta.url);
  const scratch = await mkdtemp(join(tmpdir(), 'osv-mixed-profile-'));
  const trace = join(scratch, 'trace.json');
  const client = new Client({name: 'osv-mixed-profile', version: '1'});
  const deadline = mode === 'extended' ? 240_000 : 120_000;
  const transport = new StdioClientTransport({command: process.execPath,
    args: mode === 'plain' ? [entry] : ['--import', script, entry], cwd: scratch, stderr: 'inherit', env: {
      NODE_OPTIONS: '', HOME: scratch, TMPDIR: scratch, OSV_MCP_OFFLINE: '1', OSV_MCP_OFFLINE_DB_DIR: database,
      OSV_MCP_OFFLINE_MAX_AGE_HOURS: '168', OSV_MCP_AUTO_DOWNLOAD: '0', OSV_PROFILE_MODE: mode,
      ...(mode !== 'plain' && {OSV_PROFILE_TRACE: trace, OSV_PROFILE_ENTRY: entry}),
    }});
  try {
    await client.connect(transport);
    assert.equal(client.getServerVersion()?.version, '0.27.3');
    const start = performance.now();
    const rpc = await client.callTool({name: 'explain_vulnerability', arguments: {vulnerability_id: id}},
      undefined, {timeout: deadline + 30_000});
    const elapsed = performance.now() - start;
    const body = JSON.parse(rpc.content[0].text);
    const result = rpc.isError ? {error: body.error} : {id: body.id, matched_by: body.matched_by, details_sha256: hash(body.details),
      offline_database: body.offline_database};
    const traceResult = mode === 'plain' ? null : JSON.parse(await readFile(trace, 'utf8'));
    const report = {schema: 1, date: new Date().toISOString(), platform: process.platform, arch: process.arch, node: process.version,
      node_sha256: await hashFile(process.execPath), package_version: '0.27.3', package_sha256: packageHash, reader_sha256: readerHash,
      cache_sha256: cacheHash, entry_sha256: entryHash, profiler_sha256: await hashFile(script),
      network, original_read: 'EACCES', mode, deadline_ms: deadline, id, manifest, rpc_elapsed_ms: elapsed, result, trace: traceResult};
    await writeFile(output, JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
    if (traceResult) {
      assert.equal(traceResult.fetch_attempts, 0);
      assert.equal(traceResult.error_kind, result.error?.kind ?? null);
      assert.ok(Object.values(traceResult.phases_ms).every(value => Number.isFinite(value) && value >= 0));
      const partition = Object.values(traceResult.phases_ms).reduce((a, b) => a + b, 0);
      assert.ok(Math.abs(partition - traceResult.elapsed_ms) < 1 && elapsed >= traceResult.elapsed_ms);
      const timeout = traceResult.progress.timeout_observed;
      assert.equal(Boolean(timeout), result.error?.kind === 'scan_timeout', 'Expected a reader deadline observation');
      if (timeout) {
        assert.ok(Object.hasOwn(traceResult.phases_ms, timeout.phase));
        assert.ok(timeout.elapsed_ms >= deadline - 1 && timeout.elapsed_ms <= traceResult.elapsed_ms);
      }
    }
    if (!rpc.isError) assert.equal(result.offline_database.network_requests, false);
    console.log(JSON.stringify({mode, elapsed_ms: elapsed, outcome: result.error?.kind ?? result.id}));
  } finally {
    try {await client.close();} finally {await rm(scratch, {recursive: true, force: true});}
  }
}

if (process.env.OSV_PROFILE_TRACE) preload();
else await run();
