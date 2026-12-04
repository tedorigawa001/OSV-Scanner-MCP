import {createHash} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {expect, it} from 'vitest';
// @ts-ignore Executable validation artifact, separate from the shipped server.
import {productionConsumerLock, checkArchiveIntegrity, checkInstalledFiles, checkPackedMetadata, checkPackageScan, checkMatrix, checkNpmExplanations, checkNpmIndexCoverage, checkShutdown, main, packageScope} from '../../../scripts/validate-offline-package.mjs';

const copy = <T>(value: T): T => structuredClone(value);

const indexReader = 'file:///installed/dist/osv/offlineRecord.js';
const indexStatements = ['cachedIndex = draft;', 'indexed = candidates;',
  'const archive = zip;\n                    for (; location?.database === database;', 'const names = new Set();'];
const coveredSource = [...indexStatements, 'const archive = zip;\nzip = undefined;'].join('\n');
function indexReport() {
  const ranges = [{startOffset: 0, endOffset: coveredSource.length, count: 3}, ...indexStatements.map((text, i) => {
    const startOffset = coveredSource.indexOf(text);
    return {startOffset, endOffset: startOffset + text.length, count: [1, 2, 2, 1][i]!};
  })];
  return {result: [{url: indexReader, functions: [{functionName: 'readOfflineVulnerability', isBlockCoverage: true, ranges}]}]};
}
it('requires one full read and publication followed by two indexed reads of the installed npm reader', () => {
  expect(checkNpmIndexCoverage(coveredSource, indexReport(), indexReader)).toMatchObject({
    lookups: 3, publications: 1, full_reads: 1, index_selections: 2, indexed_reads: 2,
  });
});
it.each(['wrong module', 'extra full read', 'no indexed reads', 'missing block', 'extra publication'])('rejects incorrect npm index evidence (%s)', change => {
  const report = indexReport();
  const [script] = report.result;
  const ranges = script!.functions[0]!.ranges;
  if (change === 'wrong module') script!.url = 'file:///other/offlineRecord.js';
  if (change === 'extra full read') ranges[4]!.count = 2;
  if (change === 'no indexed reads') ranges[3]!.count = 0;
  if (change === 'missing block') ranges.pop();
  if (change === 'extra publication') ranges[1]!.count = 2;
  expect(() => checkNpmIndexCoverage(coveredSource, report, indexReader)).toThrow();
});

const explanationId = 'GHSA-35jh-r3h4-6jhm';
const explanationAlias = 'CVE-2021-23337';
function explanationReply(vulnerability_id: string) {
  return {isError: false, value: {id: explanationId, requested_id: vulnerability_id,
    matched_by: vulnerability_id === explanationId ? 'id' : 'alias', details: 'same advisory body'}};
}

it.each([[0, 'first_id', explanationId], [1, 'repeat_id', explanationId], [2, 'alias', explanationAlias]] as const)(
  'records a typed MCP failure at lookup %i (%s) and keeps the earlier responses', async (stopAt, lookup, requested_id) => {
    let calls = 0;
    const report = await checkNpmExplanations(async (name: string, args: {vulnerability_id: string}) => {
      expect(name).toBe('explain_vulnerability');
      if (calls++ === stopAt) return {isError: true, value: {error: {kind: 'scan_timeout', message: '/private/work'}}};
      return explanationReply(args.vulnerability_id);
    }, () => {});
    expect(calls).toBe(stopAt + 1);
    expect(report.explanations).toHaveLength(stopAt);
    expect(report.explanation_failure).toMatchObject({phase: 'explain_vulnerability', lookup, requested_id,
      outcome: 'mcp_error', error_kind: 'scan_timeout', elapsed_ms: expect.any(Number)});
    expect(JSON.stringify(report)).not.toContain('/private/work');
  });

it('distinguishes a transport failure and an unexpected successful alias response from a typed MCP failure', async () => {
  const result = await checkNpmExplanations(async () => {throw new Error('transport closed');}, () => {});
  expect(result.explanation_failure).toMatchObject({lookup: 'first_id', outcome: 'rpc_error', error_kind: null});
  const malformed = await checkNpmExplanations(async () => ({isError: true, value: {error: {kind: '/private/work'}}}), () => {});
  expect(malformed.explanation_failure).toMatchObject({lookup: 'first_id', outcome: 'mcp_error', error_kind: null});
  const changedAlias = await checkNpmExplanations(async (_name: string, args: {vulnerability_id: string}) => {
    const response = explanationReply(args.vulnerability_id);
    if (args.vulnerability_id === explanationAlias) response.value.details = 'different body';
    return response;
  }, () => {});
  expect(changedAlias.explanations.map((row: {lookup: string}) => row.lookup)).toEqual(['first_id', 'repeat_id']);
  expect(changedAlias.explanation_failure).toMatchObject({lookup: 'alias', outcome: 'unexpected_response', error_kind: null});
});

it('keeps the two completed ID lookups when the smoke test selects a missing alias', async () => {
  const missing = 'CVE-2099-99999';
  const report = await checkNpmExplanations(async (_name: string, args: {vulnerability_id: string}) => {
    if (args.vulnerability_id === missing) return {isError: true, value: {error: {kind: 'vulnerability_not_found'}}};
    return explanationReply(args.vulnerability_id);
  }, () => {}, missing);
  expect(report.explanations.map((row: {lookup: string}) => row.lookup)).toEqual(['first_id', 'repeat_id']);
  expect(report.explanation_failure).toMatchObject({lookup: 'alias', requested_id: missing, outcome: 'mcp_error',
    error_kind: 'vulnerability_not_found'});
});

const pkg = {name: 'osv-scanner-mcp', version: '0.23.0', dependencies: {runtime: '1.0.0'},
  engines: {node: '>=22.13'}, bin: {'osv-scanner-mcp': 'dist/index.js'}, license: 'Apache-2.0'};
const source = {lockfileVersion: 3, packages: {'': {name: pkg.name},
  'node_modules/runtime': {version: '1.0.0', resolved: 'https://example.invalid/runtime.tgz', integrity: 'sha512-runtime'},
  'node_modules/developer': {version: '2.0.0', dev: true},
  'node_modules/native': {version: '3.0.0', optional: true, os: ['darwin'], cpu: ['arm64'], integrity: 'sha512-native'},
  'node_modules/runtime/node_modules/nested': {version: '4.0.0'}}};

it('preserves exact production/nested/optional dependency pins and binds the packed application', () => {
  const result = productionConsumerLock(source, pkg, 'sha512-application');
  expect(result.manifest.dependencies).toEqual({'osv-scanner-mcp': 'file:../application.tgz'});
  expect(result.lock.packages).not.toHaveProperty('node_modules/developer');
  for (const key of ['node_modules/runtime', 'node_modules/native', 'node_modules/runtime/node_modules/nested']) {
    expect(result.lock.packages[key]).toEqual(source.packages[key as keyof typeof source.packages]);
  }
  expect(result.lock.packages['node_modules/osv-scanner-mcp']).toMatchObject({integrity: 'sha512-application', engines: pkg.engines, dependencies: pkg.dependencies, bin: pkg.bin});
  result.lock.packages['node_modules/runtime'].version = 'changed';
  expect(source.packages['node_modules/runtime'].version).toBe('1.0.0');
});
it.each(['format', 'package'])('rejects an unexpected source lock/package (%s)', mode => {
  expect(() => productionConsumerLock(mode === 'format' ? {...source, lockfileVersion: 2} : source,
    mode === 'package' ? {...pkg, name: 'other'} : pkg, 'sha512-application')).toThrow();
});

it('accepts a supplied archive with the exact version and runtime package metadata', () => {
  expect(() => checkPackedMetadata(pkg, copy(pkg))).not.toThrow();
});
it('rejects changed archive bytes against the supplied SHA-512 pin', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'offline-archive-integrity-'));
  const file = join(dir, 'application.tgz');
  const expected = 'sha512-' + createHash('sha512').update('registry bytes').digest('base64');
  try {
    await writeFile(file, 'registry bytes');
    await expect(checkArchiveIntegrity(file, expected)).resolves.toBeUndefined();
    await writeFile(file, 'changed bytes');
    await expect(checkArchiveIntegrity(file, expected)).rejects.toThrow('Package tarball differs from the SHA-512 integrity pin');
  } finally { await rm(dir, {recursive: true, force: true}); }
});
it.each(['tarball', 'integrity'])('rejects a supplied %s without the matching archive argument before filesystem access', async mode => {
  const placeholder = resolve('unused-offline-archive-argument');
  const args = ['prepare', ...['--directory', '--database-cache', '--scanner', '--rejected-node', '--npm-cli'].flatMap(flag => [flag, placeholder])];
  if (mode === 'tarball') args.push('--package-tarball', placeholder);
  else args.push('--package-integrity', 'sha512-' + createHash('sha512').update('registry bytes').digest('base64'));
  await expect(main(args)).rejects.toThrow('Supply --package-tarball and --package-integrity together');
});
it.each(['--scanner', '--rejected-node'])('rejects %s for the explanation-only npm smoke test', async flag => {
  const placeholder = resolve('unused-offline-fixture');
  const args = ['prepare', '--fixture', 'npm-smoke', ...['--directory', '--database-cache', '--npm-cli', flag].flatMap(k => [k, placeholder])];
  await expect(main(args)).rejects.toThrow(flag === '--scanner' ? 'without a scanner' : 'Only the Maven matrix');
});
it.each(['name', 'version', 'dependencies', 'bin', 'engines', 'license'])('rejects supplied archive metadata that differs in %s', field => {
  expect(() => checkPackedMetadata(pkg, {...pkg, [field]: null})).toThrow('Packed package does not match the dependency-lock checkout: ' + field);
});
it.each([['darwin', 'arm64', 'macOS-arm64'], ['linux', 'arm64', 'Linux-arm64'], ['linux', 'x64', 'Linux-x64']])(
  'records the measured OS and architecture for %s %s', (platform, arch, prefix) => {
    expect(packageScope(platform, arch)).toBe(prefix + '-transfer-kit-offline-npm-install-and-real-MCP-package-runtime');
  },
);
it('rejects an unimplemented OS and architecture', () => {
  expect(() => packageScope('win32', 'x64')).toThrow('Unsupported package validation platform or architecture');
  expect(() => packageScope('linux', 'ia32')).toThrow('Unsupported package validation platform or architecture');
});

const files = {'dist/index.js': {sha256: 'a'.repeat(64), bytes: 10}, 'gradle/plugin-provenance.init.gradle': {sha256: 'b'.repeat(64), bytes: 20}};
it('accepts identical installed package bytes', () => {expect(() => checkInstalledFiles(files, copy(files))).not.toThrow();});
it('recognizes the server cleanup exit convention without accepting forced termination', () => {
  expect(() => checkShutdown({code: 143, signal: null})).not.toThrow();
  for (const result of [{code: 0, signal: null}, {code: null, signal: 'SIGTERM'}, {code: null, signal: 'SIGKILL'}, {code: 1, signal: null}]) expect(() => checkShutdown(result)).toThrow();
});
it.each(['changed', 'missing', 'extra', 'symlink', 'size'])('rejects incorrect installed application content (%s)', mode => {
  const value: any = copy(files);
  if (mode === 'changed') value['dist/index.js'].sha256 = 'c'.repeat(64);
  if (mode === 'missing') delete value['gradle/plugin-provenance.init.gradle'];
  if (mode === 'extra') value['src/index.ts'] = value['dist/index.js'];
  if (mode === 'symlink') value['dist/index.js'] = {symlink: '/outside/workspace/index.js'};
  if (mode === 'size') value['dist/index.js'].bytes++;
  expect(() => checkInstalledFiles(files, value)).toThrow();
});

it('requires minimum Node and both other CI majors', () => {
  expect(() => checkMatrix(['v22.13.0', 'v24.22.1', 'v26.12.1'])).not.toThrow();
});
it.each([
  ['v22.14.0', 'v24.22.1', 'v26.12.1'], ['v22.13.0', 'v26.12.1'],
  ['v22.13.0', 'v24.22.1'], ['v22.13.0', 'v24.22.1', 'v26.12.1', 'v26.12.1'],
].map(versions => ({versions})))('rejects incomplete or duplicate Node coverage ($versions)', ({versions}) => {expect(() => checkMatrix(versions)).toThrow();});

const metadata = [{ecosystem: 'Maven', sha256: 'a'.repeat(64), downloaded_at: '2026-11-18T00:00:00Z'}];
const scan = {offline_database: {mode: 'offline', network_requests: false, databases: metadata},
  dependency_resolution: {transitive_resolution: 'disabled', warning: 'transitive dependencies omitted'}, vulnerability_count: 1,
  packages: [{name: 'org.apache.logging.log4j:log4j-core', version: '2.14.1', ecosystem: 'Maven', vulnerabilities: [{id: 'GHSA-jfh8-c2jp-5v3q', cve: 'CVE-2021-44228'}]}]};
it('accepts a real-package offline scan with known advisory and disabled resolution', () => {expect(checkPackageScan(scan, metadata)).toEqual(scan.packages[0]);});
it.each(['network', 'generation', 'resolution', 'warning', 'package', 'version', 'count', 'advisory'])('rejects false package execution evidence (%s)', mode => {
  const value: any = copy(scan);
  if (mode === 'network') value.offline_database.network_requests = true;
  if (mode === 'generation') value.offline_database.databases[0].sha256 = 'b'.repeat(64);
  if (mode === 'resolution') value.dependency_resolution.transitive_resolution = 'enabled';
  if (mode === 'warning') value.dependency_resolution.warning = '';
  if (mode === 'package') value.packages[0].name = 'wrong:package';
  if (mode === 'version') value.packages[0].version = '2.25.4';
  if (mode === 'count') value.vulnerability_count = 0;
  if (mode === 'advisory') value.packages[0].vulnerabilities[0].cve = 'CVE-2000-0001';
  expect(() => checkPackageScan(value, metadata)).toThrow();
});
it.each([[], ['unknown'], ['run'], ['run', '--kit', 'relative'], ['run', '--kit', '/a', '--kit', '/b'], ['run', '--other', '/a']].map(args => ({args})))(
  'rejects incomplete/nonportable invocation before filesystem access ($args)', async ({args}) => {await expect(main(args)).rejects.toThrow();},
);
// Records are public: denied reads are recorded by domain label, so a bare host path is not accepted.
it.each([['/abs/package.json'], ['Checkout=/abs/package.json'], ['checkout=relative'], ['=/abs'], ['checkout=/a', 'checkout=/b']].map(paths => ({paths})))(
  'requires unique <domain>=<absolute path> denied reads ($paths)', async ({paths}) => {
    await expect(main(['run', '--kit', '/kit', ...paths.flatMap(p => ['--denied-path', p])])).rejects.toThrow(/--denied-path|Duplicate denied domain/);
  },
);
