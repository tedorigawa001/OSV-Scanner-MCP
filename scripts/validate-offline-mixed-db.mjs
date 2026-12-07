/** Cold and expired-cache MCP checks against a prepared official npm + Maven DB pair. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {copyFile, mkdir, mkdtemp, open, readFile, realpath, rm, stat, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {connect} from 'node:net';
import {tmpdir} from 'node:os';
import {delimiter, dirname, isAbsolute, join} from 'node:path';

const ids = {npm: 'GHSA-35jh-r3h4-6jhm', Maven: 'GHSA-jfh8-c2jp-5v3q'};
const maxAgeHours = 168;
const deadlineMs = 120_000;
const clientTimeoutMs = 150_000;
const [consumer, cache, output, deniedFile, mode = 'full', ...extra] = process.argv.slice(2);
assert.ok(!extra.length && ['full', 'fresh-only', 'maven-expired'].includes(mode) &&
  [consumer, cache, output, deniedFile].every(file => file && isAbsolute(file)),
  'Usage: node scripts/validate-offline-mixed-db.mjs /consumer /database /new-report.json /denied-original-file [full|fresh-only|maven-expired]');

const json = async file => JSON.parse(await readFile(file, 'utf8'));
const hash = value => createHash('sha256').update(value).digest('hex');
async function image(file) {
  const sha = createHash('sha256');
  for await (const chunk of createReadStream(file)) sha.update(chunk);
  return sha.digest('hex');
}

async function proveNetworkDenial(host) {
  const code = await new Promise((resolve, reject) => {
    const s = connect({host, port: 9});
    s.setTimeout(2000, () => {s.destroy(); reject(Error('Network probe timed out'));});
    s.once('connect', () => {s.destroy(); reject(Error('Network probe connected'));});
    s.once('error', error => resolve(error.code));
  });
  assert.ok(['EPERM', 'EACCES'].includes(code), `OS did not deny the ${host} socket: ${code}`);
  return code;
}

const network = {ipv4: await proveNetworkDenial('127.0.0.1'), ipv6: await proveNetworkDenial('::1')};
const originalRead = process.platform === 'linux' ? 'EACCES' : 'EPERM';
await assert.rejects(async () => (await open(deniedFile, 'r')).close(), {code: originalRead});
const require = createRequire(join(consumer, 'package.json'));
const {Client} = require('@modelcontextprotocol/sdk/client/index.js');
const {StdioClientTransport} = require('@modelcontextprotocol/sdk/client/stdio.js');
const install = join(consumer, 'node_modules/osv-scanner-mcp');
const manifest = await json(join(cache, 'manifest.json'));
assert.equal(manifest.schema, 1);
assert.deepEqual(manifest.databases.map(db => db.ecosystem).sort(), ['Maven', 'npm']);
const baselineTime = Date.now();
for (const db of manifest.databases) {
  const age = baselineTime - Date.parse(db.downloaded_at);
  if (mode === 'maven-expired' && db.ecosystem === 'Maven') {
    assert.ok(age >= maxAgeHours * 3_600_000, 'Expected an expired Maven snapshot');
  } else assert.ok(age >= 0 && age < maxAgeHours * 3_600_000, `Expected the ${db.ecosystem} snapshot to be fresh`);
  const zip = join(cache, 'objects', db.sha256 + '.zip');
  assert.equal((await stat(zip)).size, db.bytes);
  assert.equal(await image(zip), db.sha256);
}
const entry = join(install, 'dist/index.js');
const pkg = await json(join(install, 'package.json'));
const scratch = await mkdtemp(join(await realpath(tmpdir()), 'osv-mixed-db-'));
const cases = [];

async function query(database, targets) {
  const client = new Client({name: 'osv-mixed-db-validation', version: '1'});
  const transport = new StdioClientTransport({command: process.execPath, args: [entry], cwd: scratch, stderr: 'ignore', env: {
    PATH: dirname(process.execPath) + delimiter + '/usr/bin' + delimiter + '/bin', HOME: scratch, TMPDIR: scratch,
    OSV_MCP_OFFLINE: '1', OSV_MCP_OFFLINE_DB_DIR: database, OSV_MCP_OFFLINE_MAX_AGE_HOURS: String(maxAgeHours),
    OSV_MCP_ALLOWED_ROOT: scratch, OSV_MCP_REQUIRE_ALLOWED_ROOT: '1', OSV_MCP_AUTO_DOWNLOAD: '0',
  }});
  const responses = [];
  try {
    await client.connect(transport);
    assert.equal(client.getServerVersion()?.version, pkg.version);
    assert.ok((await client.listTools()).tools.some(tool => tool.name === 'explain_vulnerability'));
    for (const [kind, requested_id] of targets) {
      const start = performance.now();
      let response;
      try {
        response = await client.callTool({name: 'explain_vulnerability', arguments: {vulnerability_id: requested_id}},
          undefined, {timeout: clientTimeoutMs});
      } catch (error) {
        responses.push({kind, requested_id, elapsed_ms: performance.now() - start, status: 'rpc_error',
          error: {code: typeof error?.code === 'number' ? error.code : null}});
        break;
      }
      const elapsed_ms = performance.now() - start;
      const body = JSON.parse(response.content[0].text);
      responses.push({kind, requested_id, elapsed_ms, status: response.isError ? 'error' : 'ok',
        ...(response.isError ? {error: body.error} : {
          id: body.id, matched_by: body.matched_by, details_sha256: hash(body.details), offline_database: body.offline_database,
        })});
      if (response.isError) break;
    }
    return responses;
  } finally {
    await client.close();
  }
}

async function checkExpired(database, input, expired) {
  const other = expired === 'Maven' ? 'npm' : 'Maven';
  const responses = await query(database, [['first_id', ids[other]]]);
  const error = responses[0].error;
  const identifies_expired_ecosystem = error?.kind === 'scan_failed' &&
    error.message.startsWith(`Offline database cache: ${expired} database is expired or has a future timestamp.`);
  cases.push({name: 'one_expired', expired_ecosystem: expired, manifest: input, responses, identifies_expired_ecosystem});
}

try {
  if (mode === 'maven-expired') await checkExpired(cache, manifest, 'Maven');
  else {
    const fresh = await query(cache, [['first_id', ids.npm], ['second_ecosystem_id', ids.Maven]]);
    cases.push({name: 'both_fresh', manifest, responses: fresh,
      first_completed_within_deadline: fresh[0].status === 'ok' && fresh[0].elapsed_ms <= deadlineMs});
  }
  if (mode === 'full') {
    for (const expired of ['Maven', 'npm']) {
      const expiredCache = join(scratch, expired);
      const objects = join(expiredCache, 'objects');
      await mkdir(objects, {recursive: true});
      const expiredAt = new Date(Date.now() - (maxAgeHours + 24) * 3_600_000).toISOString();
      const adjusted = {...manifest, databases: manifest.databases.map(db => db.ecosystem === expired ? {...db, downloaded_at: expiredAt} : db)};
      for (const db of manifest.databases) await copyFile(join(cache, 'objects', db.sha256 + '.zip'), join(objects, db.sha256 + '.zip'));
      await writeFile(join(expiredCache, 'manifest.json'), JSON.stringify(adjusted));
      await checkExpired(expiredCache, adjusted, expired);
    }
  }
} finally {
  await rm(scratch, {recursive: true, force: true});
}

const record = {schema: 1, date: new Date().toISOString(), platform: process.platform, arch: process.arch,
  runtime: process.version, runtime_sha256: await image(process.execPath), package_version: pkg.version,
  package_sha256: await image(join(dirname(consumer), 'application.tgz')), entry_sha256: await image(entry),
  reader_sha256: await image(join(install, 'dist/osv/offlineRecord.js')), runner_sha256: await image(new URL(import.meta.url)),
  os_network_denial: network, original_read: originalRead, max_age_hours: maxAgeHours, server_deadline_ms: deadlineMs,
  client_timeout_ms: clientTimeoutMs, ...(mode !== 'full' && {mode}), cases};
await writeFile(output, JSON.stringify(record, null, 2) + '\n', {flag: 'wx'});

if (mode !== 'maven-expired') {
  assert.ok(cases[0].first_completed_within_deadline, 'The initial lookup did not succeed within 120 seconds');
  assert.deepEqual(cases[0].responses.map(response => response.status), ['ok', 'ok'], 'The fresh-cache lookups did not both succeed');
  const metadata = manifest.databases.map(({ecosystem, downloaded_at, sha256}) => ({ecosystem, downloaded_at, sha256}));
  for (const response of cases[0].responses) {
    assert.equal(response.id, response.requested_id);
    assert.equal(response.matched_by, 'id');
    assert.equal(response.offline_database.mode, 'offline');
    assert.equal(response.offline_database.network_requests, false);
    assert.deepEqual(response.offline_database.databases, metadata);
  }
}
assert.ok(cases.filter(test => test.name === 'one_expired').every(test => test.identifies_expired_ecosystem),
  'Expiry response did not identify its ecosystem');
console.log(JSON.stringify(cases.map(({manifest: _manifest, ...test}) => test), null, 2));
