# npm database validation under network denial

The [npm harness](../scripts/validate-offline-npm.mjs) validates the complete official npm DB with the real scanner, local candidate reselection and ID/direct-alias explanations. Connected preparation is separate. The runner requires an OS network-deny profile, makes Node fetch throw/counts calls and checks the selected DB metadata throughout. It does not install or execute the fixture's vulnerable dependency.

## Reproduction

With development dependencies and OSV-Scanner 2.7.0 already provisioned, build the checkout and prepare an npm-only cache on a connected machine:

```bash
npm run build
node dist/index.js cache --ecosystems npm --directory /absolute/npm-database
npx vitest run src/test/osv src/test/tools src/test/server \
  src/test/utils/permissionCheck.test.ts --maxWorkers=1 \
  --reporter=json --outputFile=/absolute/npm-regressions.json
sandbox-exec -p '(version 1)(allow default)(deny network*)' \
  node scripts/validate-offline-npm.mjs \
  --cache /absolute/npm-database --binary /absolute/osv-scanner \
  --test-report /absolute/npm-regressions.json \
  --output /absolute/offline-npm-validation.json
```

The loopback TCP control must fail with EPERM/EACCES. Refusal or timeout from a reachable network does not qualify. The same OS restriction is inherited by the scanner. Neither the harness nor the product downloads anything during validation; the only download is the preceding explicit cache command. The source input cache is left unchanged and its manifest/object digest are checked again at the end.

## Recorded database and capacity

The [record](validation/offline-npm-2026-11-18.json) uses the complete `https://osv-vulnerabilities.storage.googleapis.com/npm/all.zip`, acquired by the real CLI at `2026-11-18T09:10:19.742Z`. SHA-256 is `3c5b93576d37e8b6ffeda671cddb4861b088a41798dde5f692ad400efad421ac`, the same bytes used in the earlier direct explanation investigation. The acquisition timestamp belongs to this preparation; no later timestamp is substituted during scans or candidate checks.

| Capacity | Observed | Existing limit |
|---|---:|---:|
| ZIP bytes | 221,682,569 | 536,870,912 (512 MiB) |
| Prepared cache object bytes | 221,682,569 | 2,147,483,648 (2 GiB) |
| Cache objects | 1 | 128 |
| JSON entries | 232,645 | 500,000 |
| Expanded bytes | 393,280,543 | 2,147,483,648 (2 GiB) |
| Largest record bytes | 1,148,610 | 4,194,304 (4 MiB) |

The header inventory is collected from a verified private copy, including the raw target advisory and four named non-OSV-alias controls. Actual explanation requests subsequently read every entry body through the product's ZIP/ZIP64, directory, CRC, JSON, identity and digest checks. No DB subset or higher size/entry/time limit is used. Per-lookup time remains 120 seconds; `elapsed_ms` records handler/native-query spans, not a whole-harness performance comparison or a physical-memory bound.

## Vulnerable project and candidate reselection

The owned [package manifest](../src/test/fixtures/offline-npm/package.json) and [lockfile](../src/test/fixtures/offline-npm/package-lock.json) declare only `lodash` 4.17.20. They are copied into a disposable project. The scanner reads a private sanitized lockfile; no dependency tarball is downloaded and `npm install` is not run. The normal relationship metadata reports a direct dependency declared in `package.json`.

| Control | Observed result |
|---|---|
| `scan_project`, lodash 4.17.20 | 4 vulnerability groups, `dependency_relation: direct`, `declared_in: ["package.json"]` |
| `suggest_fix`, explicitly disabled candidate check | Initial range-based candidate 4.18.0, `candidate_check: disabled` |
| `suggest_fix`, normal local candidate checks | Reselects 4.18.1, `verification: verified`, `candidate_check: clean`, `candidate_check_source: local_database` |
| Direct native query, 4.17.20 | Same 4 advisory record IDs as the project scan |
| Direct native query, initial candidate 4.18.0 | `GHSA-f23m-r3pf-42rh`, not present in the initial scan |
| Direct native query, selected 4.18.1 | 0 records |
| `scan_sbom`, same package/version in CycloneDX | Same package and 4 advisory IDs |

The initial project findings include `GHSA-35jh-r3h4-6jhm` / `CVE-2021-23337`, plus the other advisories in this DB generation. The harness does not hardcode a finding count or recommended version: it binds package/version, known advisory, full ID sets and metadata, checks upgrade ordering and verifies that a newly discovered candidate advisory actually forces reselection. The observed counts/versions above describe this snapshot; a changed upstream DB can require reassessing the controls.

The explicitly disabled run is a control, not the default behavior. The enabled suggestion verifies all initial targets as `not_affected`, and direct real-scanner queries independently confirm the initial/current/reselected version outcomes against the same database digest and timestamp. The current product uses private, versioned single-component CycloneDX files for these queries. An API response or a formatter-only mock is not substituted.

## ID/alias explanations and refusal cases

`explain_vulnerability` retrieves `GHSA-35jh-r3h4-6jhm` by exact ID and retrieves the same canonical record via `CVE-2021-23337`. Matching IDs, displayed aliases, summary and details are checked against the actual canonical JSON read from the ZIP, including normal display truncation. Both explanations must agree on all fields apart from `requested_id` / `matched_by`, including DB metadata. The record saves details length/digest, affected ranges, references and handler-call elapsed time.

The archive includes the four named records from the non-OSV-alias investigation: `GHSA-5xf4-f2fq-f69j`, `GHSA-pg97-ww7h-5mjr`, `MAL-2025-3060`, `MAL-2025-3519`. Their malformed/overlong SNYK aliases are recorded as public upstream data. Full successful lookups demonstrate that these unrelated aliases do not poison the search. They are not used as accepted query IDs: requesting the malformed `SNYK-JS-YARN-537806,` is rejected as `invalid_vulnerability_id` even with a nonexistent cache, while `CVE-2999-999999` completes the full search and returns snapshot-scoped `vulnerability_not_found` with metadata.

| Refusal/control | Result |
|---|---|
| Missing manifest/object, expired/future DB, truncated object, same-size digest change, invalid origin, oversized manifest claim | 8 cases × 4 public tools plus direct candidate query = 40 cache-specific `scan_failed` refusals |
| Malformed alias request | `invalid_vulnerability_id` before cache access |
| Entry budget lowered to 1 | `output_too_large`, not a partial explanation or a local miss |
| OS network control / Node fetch calls | EPERM / 0 |
| Original prepared cache | Manifest and object digest unchanged |

The four public negative paths are `scan_project`, `suggest_fix`, `scan_sbom` and `explain_vulnerability`; `scan_java_project` is not an npm input path. Every refusal must identify the expected cache failure rather than an unrelated scanner error. The oversized control changes only manifest metadata to `512 MiB + 1` and is refused before object access; it does not claim to transfer an oversized file. Metadata/freshness/generation mismatch checks remain in the product's existing candidate logic.

## Evidence and scope

The record binds the reachable product source closure, fixture and assertion code, the shared Maven harness helpers, package/lock/config bytes, compiled JavaScript artifacts and runtime/scanner/ZIP-reader images. All saved file references are repository-relative; host paths are not included. Source-bound evidence is separate from the earlier npm direct measurement, which did not use OS network denial.

The 41 new harness regressions reject incorrect package/version/relation/declaration metadata, wrong DB generation or counts, missing/duplicate fix targets, online/disabled/unverified claims, absent candidate-rejection evidence, still-affected final versions, incorrect SBOM identities and mismatched explanation content. The combined relevant run passes **836 tests in 38 files**, with type checking, build and harness syntax checks. These fixtures test the assertions; the separate native record uses the real full DB and scanner.

This validation establishes same-user macOS arm64 / Node 26.12.1 behavior for an npm lockfile, local candidate queries, CycloneDX input and ID/direct-alias lookup. By itself it does not establish Linux/Windows, all npm package/version combinations, artifact/build completeness, multiple DB generations or concurrency, registry publication/availability of a suggested version, an index/performance improvement (see [Indexed explanation comparison](#indexed-explanation-comparison)), or a memory upper bound. `clean` and 0 records apply only to the selected local snapshot and do not establish application safety or absence of newer advisories. Earlier Go/Maven/package records are preserved at their recorded sources.

## Published v0.27.2 with the official npm DB (2026-12-04)

The [offline package runner](../scripts/validate-offline-package.mjs) accepts `--fixture npm` in `prepare` mode. This workload uses the public `osv-scanner-mcp@0.27.2` tarball, the pinned OSV-Scanner 2.7.1 binary for each target, and Node 26.12.1. The runner transfers the runtime production dependency cache and a complete official npm ZIP. The lodash fixture is scanned from its checked-in files without installing its dependencies. [Published package](https://www.npmjs.com/package/osv-scanner-mcp/v/0.27.2)

The tarball has SHA-256 `6beb5b812e77168a685eecb8a068fcc652696417e3d379a0990c770306bb5f3e` and matches the independent registry SHA-512 integrity pin. The official npm DB ZIP was acquired at `2026-12-04T11:23:47.476Z` and is 223,343,064 bytes with SHA-256 `5369395178228ca015194bbb89673b468f709006789a6acd1cb6b7bf167804b0`.

### Package results

`scan_project` found four advisories for the direct dependency `lodash` 4.17.20. `suggest_fix` reported that the local DB finding on 4.18.0 caused reselection to 4.18.1. The selected version returned `candidate_check: clean` and `candidate_check_source: local_database`, and all four initial advisories were marked `not_affected` for the selected version. The exact ID `GHSA-35jh-r3h4-6jhm`, its repeat, and its alias `CVE-2021-23337` returned matching explanation contents.

| Target | First ID | Repeated ID | Alias | Record |
|---|---:|---:|---:|---|
| macOS arm64 | 66.019 s | 0.660 s | 0.381 s | [MCP and coverage evidence](validation/offline-npm-package-macos-arm64-v0.27.2-2026-12-04.json) |
| Linux arm64 | 103.435 s | 0.774 s | 0.481 s | [MCP and coverage evidence](validation/offline-npm-package-linux-arm64-v0.27.2-2026-12-04.json) |

The first ID call took the full reader and published the index once. The two subsequent calls selected it and took the indexed reader. This sequence follows from the fresh server process, the order of the three calls, and the V8 counts for one publication and two indexed reads in that process. All three used the same DB generation. The runner saves the counts and the installed reader's SHA-256, then removes the raw V8 coverage file with the temporary directory. Each duration includes private ZIP copying, hashing, coverage collection and the MCP response under the original limits.

On macOS, the sandbox returned `EPERM` on the IPv4 TCP probe and all seven original-read probes. The Debian 12 arm64 container ran under UID 1000 with `--network none`, the IPv4/IPv6 denial profile, dropped capabilities and a read-only root filesystem. Its TCP probes both returned `EPERM`, and all seven original reads returned `EACCES`. The runner verified all 145 installed files and the scanner checksum for every successful session. An empty npm cache returned `ENOTCACHED`, and removing `yauzl` prevented startup. The records passed byte-level source and DB checks and contain no absolute paths.

An earlier Linux arm64 run returned an explanation error. The standalone retry completed with the same kit and limits. The first Linux x64 attempt under emulation passed the offline install, scan and local candidate check, then returned an MCP explanation error. The [original x64 failure record](validation/offline-npm-package-linux-x64-v0.27.2-2026-12-04.json) was assembled from the failed assertion and the transferred kit manifest. The specific lookup and error kind from that attempt remain unknown.

The source-side checks passed 206 product tests, 96 package/npm research tests and 55 Maven research tests, with type checking and the build. The successful package records bind the 96-test report by its SHA-256.

### Linux x64 retest

The retest passed on Debian 12.15 x64 under emulation on an arm64 host. It used the same v0.27.2 tarball and exact DB ZIP and preserved the original DB manifest. The Node 26.12.1 and OSV-Scanner 2.7.1 hashes also matched the first x64 attempt. Under UID 1000 with `--network none`, the IPv4/IPv6 socket denial profile and a read-only root filesystem, both TCP probes returned `EPERM` and all seven original-read probes returned `EACCES`.

The fresh offline install matched all 145 packed files. `scan_project` found the same four advisories and `suggest_fix` rechecked lodash 4.18.1 against the local snapshot after rejecting 4.18.0. The first ID, repeated ID and alias completed in **84.127 s**, **0.708 s** and **0.619 s**, respectively. The full explanation bodies matched within the run, and the recorded detail hashes matched the arm64 runs. The installed reader's V8 counts show three lookups, one full read, one index publication, two index selections and two indexed reads. The runner exited 0. [Linux x64 retest record](validation/offline-npm-package-linux-x64-v0.27.2-retest-2026-12-04.json)

The new failure-report tests exercise each explanation stage and check that completed lookups remain in the record after a failure, that transport failures are distinguishable from MCP errors, and that a changed alias response fails. The retest record binds the 155-test research report by SHA-256. The 206 related product tests, type check and build also passed. The successful x64 run leaves the cause of the original x64 failure undetermined.

The review also ran the unchanged harness CLI in the isolated Linux x64 container with a synthetic MCP server, package and local DB. The server returned `scan_timeout` at the alias lookup. The CLI wrote a `failed` record and exited 1. The saved JSON retained the two completed ID lookups and recorded `lookup: alias`, `requested_id: CVE-2021-23337` and `error_kind: scan_timeout`. The fixture paths in the injected error message and detail were absent from the JSON. This run tested failure reporting with an injected response.

<a id="published-v0272-reproduction"></a>

### Reproduction

On a connected machine matching the target OS and architecture, use the v0.27.2 production lock and provision the matching Node and scanner executables. Fetch the npm archive and its separate integrity pin, then prepare the ZIP and a fresh kit.

```bash
registry_integrity=$(npm view osv-scanner-mcp@0.27.2 dist.integrity --registry https://registry.npmjs.org)
npm pack osv-scanner-mcp@0.27.2 --registry https://registry.npmjs.org --ignore-scripts --pack-destination /absolute/downloads
npm run build
node dist/index.js cache --ecosystems npm --directory /absolute/npm-database
node scripts/validate-offline-package.mjs prepare --fixture npm \
  --directory /absolute/kit --database-cache /absolute/npm-database \
  --package-tarball /absolute/downloads/osv-scanner-mcp-0.27.2.tgz \
  --package-integrity "$registry_integrity" \
  --scanner /absolute/osv-scanner --npm-cli /absolute/npm/bin/npm-cli.js \
  --node /absolute/node26.12.1/bin/node
```

For the regression summary in the machine record, run `npm run test:research -- --maxWorkers=1 --reporter=json --outputFile=/absolute/regressions.json src/test/osv/offlinePackageValidation.test.ts src/test/osv/offlineNpmValidation.test.ts`. Transfer that report separately and add `--test-report /absolute/transferred-regressions.json` to the disconnected invocation.

Transfer the kit separately from the original inputs. Use the [macOS sandbox or Linux container setup](OFFLINE_PACKAGE_VALIDATION.md#reproduction) to deny network access and reads from the original preparation locations. Use a known existing file or directory for each of the seven denied domains. The same arguments work inside the Linux container with its original inputs mounted read-only inside a root-owned `0700` directory and the transferred kit accessible to UID 1000.

Choose a new `--output` path for every attempt and check the exit status and `results[].status`. An npm explanation failure saves a `failed` result and exits with status 1. The result includes completed lookups and the failed lookup's stage, requested ID, duration, outcome and MCP `error.kind` when available. The runner keeps the raw error message and stack out of the record. Failures before or outside the explanation checks can exit without writing a record.

```bash
sandbox-exec -f /absolute/deny-profile.sb \
  /absolute/transferred-kit/runtimes/v26.12.1/bin/node \
  /absolute/transferred-kit/validate-offline-package.mjs run \
  --kit /absolute/transferred-kit --output /absolute/npm-package-record.json \
  --denied-path checkout=/absolute/source-checkout/package.json \
  --denied-path kit=/absolute/kit/kit.json \
  --denied-path node-install=/absolute/node26.12.1/bin/node \
  --denied-path npm-cache=/absolute/kit/npm-cache/_cacache/index-v5 \
  --denied-path npm-db=/absolute/npm-database/manifest.json \
  --denied-path npm-install=/absolute/npm/bin/npm-cli.js \
  --denied-path scanner=/absolute/osv-scanner
```

The runner starts the installed application through its bin entry. It scans the fixture and rechecks the recommended version against the same local DB. In that server process, it asks for one exact advisory ID twice and then its CVE alias. The complete explanation bodies must agree across all three calls after removing the requested ID and match kind. V8 block coverage from the installed reader must show one full read and one index publication, followed by two indexed reads. The runner compares that file's SHA-256 with the archive inventory and records the counts. Coverage collection keeps the installed files unchanged and adds overhead to the recorded request times. [Node.js coverage documentation](https://github.com/nodejs/node/blob/main/doc/api/cli.md#node_v8_coveragedir)

To repeat the Linux x64 test with the same snapshot, use the ZIP from Google Cloud Storage generation `1796373216811267` while it remains available, or a byte-identical copy you saved. Verify its length and SHA-256 against the original record. Place the ZIP at `objects/<sha256>.zip` under the prepared DB directory and use the `database_manifest` from the original record as `manifest.json` to preserve the snapshot acquisition time. Keep the deployment's DB age check enabled. [Pinned npm DB generation](https://osv-vulnerabilities.storage.googleapis.com/npm/all.zip?generation=1796373216811267) · [Original Linux x64 record](validation/offline-npm-package-linux-x64-v0.27.2-2026-12-04.json)

## Official npm and Maven DBs in one offline cache (2026-12-04)

The published v0.27.2 package ran on macOS arm64 with Node 26.12.1. The installed `cache --ecosystems npm,Maven` command prepared one manifest and two complete official ZIPs. The npm ZIP was 223,352,111 bytes and the Maven ZIP was 10,586,445 bytes. The npm ZIP was a newer snapshot than the one used in the earlier package-validation runs. Both ZIPs matched the manifest sizes and SHA-256 digests. The disconnected run returned `EPERM` on IPv4 and IPv6 TCP probes and on an attempt to read the original preparation tarball. Both successful responses reported the two DBs and `network_requests: false`. The timers cover each MCP tool call after server startup. The server limit was 120 seconds, and the client waited up to 150 seconds for it to report an error. [Machine record](validation/offline-mixed-npm-maven-v0.27.2-2026-12-04.json)

| Cache | Lookup | Elapsed | Outcome |
|---|---|---:|---|
| Both fresh, new server process | npm ID `GHSA-35jh-r3h4-6jhm` | 23.956 s | Completed within 120 s |
| Both fresh, same server process | Maven ID `GHSA-jfh8-c2jp-5v3q` | 0.528 s | Returned the Maven details |
| Maven expired, npm fresh | npm ID | 9.35 ms | `scan_failed`, message identifies Maven |
| npm expired, Maven fresh | Maven ID | 6.09 ms | `scan_failed`, message identifies npm |

Each expiry control copied the same ZIP bytes and changed only one manifest download timestamp to 192 hours before the test. Each used a fresh process and looked up a record from the other, still-fresh ecosystem. The MCP error used `scan_failed` for both cases. The message named the affected ecosystem and described the timestamp as expired or in the future. The control timestamps establish that these refusals were due to expiry. The Maven lookup followed the cold npm lookup in the same process.

The review repeated the check on macOS arm64 with the same published package and the same two ZIP hashes. The cold lookup completed in 26.042 s, and the following Maven lookup took 0.487 s. The expiry controls again named Maven and npm respectively. The review also exercised the harness with a test MCP server that injected a JSON-RPC error. The report retained the failed lookup and both controls, and the harness exited with status 1. [Review run record](validation/offline-mixed-npm-maven-v0.27.2-review-2026-12-04.json)

The two records were produced by different revisions of the validation script. The review record's `runner_sha256` (`e27b7bff…`) matches the script at `cb416ac`. The first record's `runner_sha256` (`cbfac178…`) matches no committed revision; it was produced by an earlier revision of the script that was not committed. Its measured values are kept as recorded.

### Reproduce the mixed-cache check

On the connected preparation machine, install v0.27.2 and run its `cache` command to produce the mixed cache. Transfer the full cache to a new location with the v0.27.2 kit. The script expects `application.tgz` next to the `consumer/` directory and the app installed into `consumer/node_modules`. The mixed cache is a separate input to the script. [Offline installation steps](../README.md#prepare-and-transfer-the-installation)

```bash
unset OSV_MCP_OFFLINE
node /absolute/connected/consumer/node_modules/osv-scanner-mcp/dist/index.js \
  cache --ecosystems npm,Maven --directory /absolute/connected/database

# Copy the validation script into the installed transfer kit and create the report directory.
cp scripts/validate-offline-mixed-db.mjs /absolute/transferred/
mkdir -p /absolute/reports
/usr/bin/sandbox-exec -D ORIGINAL=/absolute/connected \
  -p '(version 1)(allow default)(deny network*)(deny file-read* (subpath (param "ORIGINAL")))' \
  /absolute/transferred/runtimes/v26.12.1/bin/node /absolute/transferred/validate-offline-mixed-db.mjs \
  /absolute/transferred/consumer /absolute/transferred/database /absolute/reports/mixed.json \
  /absolute/connected/application.tgz
```

Use a new report file outside the denied directory. The runner requires two fresh DBs at the start. It saves the outcome of the 120-second check, both expiry controls, and hashes of the package, executable and reader. It saves MCP and transport failures in the report and exits nonzero if the fresh lookups or expiry checks fail. The expiry controls use temporary directories and preserve the transferred cache. [Validation script](../scripts/validate-offline-mixed-db.mjs)

## Linux mixed-cache refresh and lookup limits (2026-12-05)

The Linux check used the published v0.27.3 package in Debian 12 arm64 containers on an arm64 Docker Desktop host. It installed the package offline into an empty consumer directory with Node 24.18.0 and the transferred lock and npm cache. The MCP checks used Node 24.18.0 and 26.12.1. IPv4 and IPv6 probes returned `EPERM`, and the original preparation tarball returned `EACCES`. The cache directories were mounted read-only. Each stage started a new MCP server and used the default 168-hour DB age limit and 120-second detail lookup limit. [Linux verification record](validation/offline-mixed-npm-maven-linux-recovery-v0.27.3-2026-12-05.json)

| Cache | Node | Tool | Outcome |
|---|---|---|---|
| Both DBs fresh | 24.18.0 and 26.12.1 | `explain_vulnerability` | `scan_timeout` at 120.014 s and 120.028 s |
| Maven expired | 24.18.0 and 26.12.1 | `explain_vulnerability` | `scan_failed`, message identifies Maven |
| Maven refreshed | 26.12.1 | `explain_vulnerability` | `scan_timeout` at 120.012 s |
| Maven expired | 26.12.1 | `scan_sbom` | `scan_failed`, message identifies Maven |
| Maven refreshed | 26.12.1 | `scan_sbom` | 14.165 s, four npm and eight Maven advisories |

The expiry control changed only Maven's `downloaded_at` in a copy of the fresh manifest. The connected updater ran `cache --ecosystems Maven` against a separate copy of that expired cache. Maven's official ZIP had the same SHA-256 and a new download timestamp. npm's manifest entry stayed identical. After transfer and restart, an SBOM containing both lodash 4.17.20 and Log4j Core 2.14.1 scanned successfully with OSV-Scanner 2.7.1 and reported both DBs with `network_requests: false`. The refreshed cache cleared the Maven expiry error. Cold detail requests still reached the 120-second limit in this Linux environment. The record includes the SBOM and the timeout responses.

The December 7 review used a fresh pair of official ZIPs and repeated the expired-Maven control on Debian arm64. With both TCP probes denied and the original tarball unreadable, the expired lookup returned `scan_failed` and named Maven. A new Maven-only refresh again preserved the complete npm entry. The review data is stored under `review` in the Linux record, alongside the original cold lookup and SBOM measurements.

### Reproduce the Linux recovery check

Use the [offline installation steps](../README.md#prepare-and-transfer-the-installation) with the v0.27.3 package and matching lock. The transfer kit must include the package archive, the installed consumer, Node 24.18.0 and `validate-offline-mixed-db.mjs`. As in the [Linux package validation](OFFLINE_PACKAGE_VALIDATION.md#reproduction), make the preparation directory root-owned with mode `0700` and confirm its `application.tgz` exists before starting the disconnected container. Below, `/absolute/kit` and `/absolute/reports` must be readable and the report directory writable by the selected UID.

```bash
# Connected Linux preparation, using the installed v0.27.3 CLI.
cd /absolute/connected/consumer
unset OSV_MCP_OFFLINE
node node_modules/osv-scanner-mcp/dist/index.js cache --ecosystems npm,Maven --directory /absolute/connected/baseline
cp -a /absolute/connected/baseline /absolute/connected/stale
node --input-type=module - /absolute/connected/stale/manifest.json <<'JS'
import fs from 'node:fs';
const file = process.argv[2];
const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
manifest.databases.find(db => db.ecosystem === 'Maven').downloaded_at = new Date(Date.now() - 192 * 3600000).toISOString();
fs.writeFileSync(file, JSON.stringify(manifest));
JS
```

Transfer `baseline` and `stale` into the installed kit. Run the following from the checkout for the supplied seccomp profile. Use a new file for each report. Pull the pinned Node 24 image while connected. To repeat the Node 26 arm, use the official Linux arm64 Node 26.12.1 executable in the kit and a Debian 12 image with `libatomic1` installed. The fresh-cache lookup timed out in the recorded runs. The example retains its exit status and keeps the report so the stale case and refresh can still run. [CI smoke test image](OFFLINE_PACKAGE_VALIDATION.md#ci-smoke-test-with-a-synthetic-db)

```bash
image=node:24.18.0-bookworm-slim@sha256:6f7b03f7c2c8e2e784dcf9295400527b9b1270fd37b7e9a7285cf83b6951452d
run_lookup() {
  docker run --rm --pull never --network none --read-only --user 1000:1000 \
    --cap-drop ALL --security-opt no-new-privileges \
    --security-opt seccomp=scripts/offline-package-linux-seccomp.json \
    --tmpfs /tmp:rw,exec,nosuid,nodev,size=1g,mode=1777 -w /tmp \
    --mount type=bind,src=/absolute/connected,dst=/original,readonly \
    --mount type=bind,src=/absolute/kit,dst=/kit,readonly \
    --mount type=bind,src=/absolute/reports,dst=/reports \
    --entrypoint /kit/runtime/node "$image" /kit/validate-offline-mixed-db.mjs \
    /kit/consumer "/kit/$1" "/reports/$1.json" /original/application.tgz "$2"
}
baseline_status=0
run_lookup baseline fresh-only || baseline_status=$?
printf 'Baseline exit status %s\n' "$baseline_status"
test -s /absolute/reports/baseline.json
run_lookup stale maven-expired
```

After confirming the stale lookup fails and names Maven, copy the original stale cache to a new preparation directory on the connected machine and refresh only Maven. Transfer the complete refreshed directory as `refreshed` in the kit, then run `run_lookup refreshed fresh-only` in a new container. Compare the manifests to confirm that npm kept the same entry and that Maven has the updated acquisition time.

```bash
cp -a /absolute/connected/stale /absolute/connected/refreshed
node /absolute/connected/consumer/node_modules/osv-scanner-mcp/dist/index.js \
  cache --ecosystems Maven --directory /absolute/connected/refreshed
```

To repeat the scan control, use the `sbom_control.bom` from the record in an allowed project directory. Point the installed server's `OSV_SCANNER_PATH` at the checksum-verified OSV-Scanner 2.7.1 binary, and call `scan_sbom` with `OSV_MCP_OFFLINE=1` against `stale` and `refreshed` in separate server processes under the same network denial.

### Cold lookup phase diagnosis on Linux arm64 (2026-12-07)

On Debian 12.15 arm64 with Node 24.18.0, the uninstrumented v0.27.3 request returned `scan_timeout` at 120.014 s. The timed run returned the same error at 120.007 s. It passed both archives' cache verification in 0.609 s, then processed 199,127 of npm's 233,677 entries. Entry validation and local-header reading was the last recorded phase before close. The incomplete traversal, absence of the npm end event, and negligible close and cleanup time place the stop in the npm loop. Maven's entries had not been opened and no index was published. IPv4 and IPv6 socket probes returned `EPERM`, the original package read returned `EACCES`, and the timed process attempted zero fetches. [Raw phase measurements and responses](validation/offline-mixed-npm-maven-linux-recovery-v0.27.3-2026-12-05.json)

The timed request spent 111.77 s reading ZIP central entries and local headers and streaming, inflating and validating the record bodies. The body stage includes stream setup, the minimal local-header read inside yauzl, size and CRC validation, UTF-8 decoding and JSON parsing. Cross-ZIP canonical digests and conflict tracking took 6.59 s. Matching and draft-index work took 1.03 s. The per-entry work consumed the deadline before archive completion. The foreground time spent initiating close and cleanup after expiry was under 1 ms.

| Stage | Mixed DB, 120 s | npm only, 120 s | Maven only, 120 s | Mixed DB, 240 s diagnostic |
|---|---:|---:|---:|---:|
| Snapshot copy, SHA-256 and manifest checks | 0.609 s | 0.429 s | 0.021 s | 0.411 s |
| ZIP central-entry reads | 27.444 s | 18.523 s | 0.597 s | 18.307 s |
| Entry validation and local headers | 25.784 s | 18.247 s | 0.576 s | 18.000 s |
| Stream setup, expansion and record validation | 58.540 s | 40.505 s | 1.397 s | 39.894 s |
| Canonical digests and conflict tracking, or single-ZIP value validation | 6.590 s | 0.542 s | 0.048 s | 4.827 s |
| Matching and index build | 1.032 s | 0.565 s | 0.030 s | 0.553 s |
| MCP response | 120.007 s, `scan_timeout` | 78.824 s, success | 2.676 s, success | 82.005 s, success |

The single-DB controls used the exact same ZIPs and acquisition timestamps as the mixed DB. The 240-second diagnostic completed in 82.005 s, and a fresh repeat with the original 120-second deadline completed in 87.276 s. Both verified all 240,955 entries, observed both ZIP end and close events, published the index, and returned the same npm explanation digest as the npm-only control. The three full-read ZIP stages took 76.20 s and 81.38 s in the successful runs. In the timed-out run they took 111.77 s before npm's full traversal had finished. The source of the per-entry timing variation remains unmeasured.

The review fetched the byte-identical official ZIP pair again. With the original 120-second deadline and the revised profiler, the cold mixed lookup completed in 83.038 s, validated both directories, published the index, and returned the same detail digest. The three ZIP read and record-validation stages took 77.67 s. A one-entry control suppressed only the ZIP close notification. It completed the directory traversal and recorded the timeout in `npm.archive_close`, with no index publication. Separate changes to the installed entry point or cache module each made the profiler exit 1 before it wrote a report. The review results are under `cold_lookup_phase_diagnosis.review` in the machine record.

Use the same transfer layout with `/kit/consumer`, its sibling `/kit/application.tgz`, the fresh cache at `/kit/mixed`, and the [phase profiler](../scripts/profile-offline-mixed-lookup.mjs) at `/kit/profile-offline-mixed-lookup.mjs`. Prepare the npm-only and Maven-only controls as sibling directories named `npm` and `Maven`. Each uses the original manifest with only the relevant DB entry and the same ZIP bytes under `objects/`, with the original acquisition timestamps. Create a fresh Docker volume for the original-read control. Its `/original` root is owned by UID 0 so the unprivileged run cannot traverse it. The profiler checks both TCP probes and the original read before starting MCP.

```bash
image=node:24.18.0-bookworm-slim@sha256:6f7b03f7c2c8e2e784dcf9295400527b9b1270fd37b7e9a7285cf83b6951452d
original_volume=$(docker volume create)
docker run --rm --pull never --network none --user 0:0 \
  --mount "type=volume,src=$original_volume,dst=/original" \
  --mount type=bind,src=/absolute/kit,dst=/kit,readonly "$image" \
  sh -ec 'cp /kit/application.tgz /original/application.tgz; chmod 0700 /original; chmod 0600 /original/application.tgz'
run_phase_profile() {
  docker run --rm --pull never --network none --read-only --user 1000:1000 \
    --cap-drop ALL --security-opt no-new-privileges \
    --security-opt seccomp=scripts/offline-package-linux-seccomp.json \
    --tmpfs /tmp:rw,exec,nosuid,nodev,size=1g,mode=1777 -w /tmp \
    --mount "type=volume,src=$original_volume,dst=/original,readonly" \
    --mount type=bind,src=/absolute/kit,dst=/kit,readonly \
    --mount type=bind,src=/absolute/reports,dst=/reports \
    "$image" node /kit/profile-offline-mixed-lookup.mjs /kit/consumer "/kit/$1" \
    /original/application.tgz "/reports/$1-$2${4:-}.json" "$2" "$3"
}
run_phase_profile mixed plain GHSA-35jh-r3h4-6jhm
run_phase_profile mixed timed GHSA-35jh-r3h4-6jhm
run_phase_profile npm timed GHSA-35jh-r3h4-6jhm
run_phase_profile Maven timed GHSA-jfh8-c2jp-5v3q
run_phase_profile mixed extended GHSA-35jh-r3h4-6jhm
run_phase_profile mixed timed GHSA-35jh-r3h4-6jhm -repeat
docker volume rm "$original_volume"
```

Each row starts a new MCP server. `plain` uses the published files directly. `timed` adds in-memory timing marks and a fetch counter without modifying the lookup limits or the files on disk. `extended` changes only the reader's deadline to 240 seconds in the diagnostic process. The profiler emits the application result and the timing report for both success and timeout. The wall-clock phase totals form a partition of the reader's elapsed time. They include asynchronous waits and the timing marks. The process CPU figures are separate and can include work on libuv threads. The original runs retain their pre-review profiler hash. The reviewed profiler pins the installed entry point, cache and reader. It records the first timeout observation separately from the last phase before close.

## Indexed explanation comparison

`explain_vulnerability` keeps one completed index per process. Its key includes the configured cache directory and the ordered list of ecosystem names, download timestamps and ZIP SHA-256 digests. The first lookup checks every archive and builds the index from validated record identities, direct aliases and ZIP entry locations. Publication follows the final deadline and freshness check after private-copy cleanup. The index retains at most one million record-to-ID or record-to-alias mappings and stores ZIP locations and conflict markers. Larger mappings use the full reader; matching IDs with conflicting copies and calls with reduced test limits also use the full reader.

Each indexed request still validates the manifest, timestamps and entire SHA-256 of each private copy. It reads and checks the length, CRC, UTF-8 and identity of matching records, and retains the same ordering, deduplication and result limits. The index is rebuilt after a restart or cache generation change. The benchmark calls the real explanation handler, which does not require an OSV-Scanner binary.

The original lookup deadline covers waiting for ZIP closure and private-copy cleanup. On expiry the reader requests closure and cleanup, returns `scan_timeout`, and releases the scan and index-build slots. A timed-out draft is discarded. A late ZIP notification cannot publish a result or affect a later lookup.

Prepare an official npm-only DB while connected with the command above. Build both versions with the same Node and installed dependencies. The baseline for this comparison is `3ec9042`.

```bash
repo=$(pwd -P)
scratch=$(mktemp -d)
mkdir "$scratch/baseline"
git archive 3ec9042 src package.json tsconfig.json tsconfig.build.json | tar -xf - -C "$scratch/baseline"
ln -s "$repo/node_modules" "$scratch/baseline/node_modules"
./node_modules/.bin/tsc -p "$scratch/baseline/tsconfig.build.json"
npm run build
sandbox-exec -p '(version 1)(allow default)(deny network*)' \
  node scripts/compare-offline-explain-index.mjs \
  --before "$scratch/baseline/dist" --after "$repo/dist" \
  --cache /absolute/npm-database --output "$scratch/comparison.json"
```

The harness requires a denied loopback TCP connection and zero fetch attempts. It measures the first ID lookup in each build, then three pairs for each of ID, direct alias and unlisted ID. It alternates the order of the builds and rotates the case order. Each sample includes the handler's manifest read, private ZIP copy and SHA-256, lookup, cleanup and response creation. The harness compares complete responses for every pair and checks expiry and same-size corruption for both a present ID and an unlisted ID in each build. Faults are applied only to a disposable private copy of the supplied cache. Duplicate-ID conflict cases use separate multi-ecosystem fixtures in the regression tests.

The output uses an atomic replacement and a fresh `run_id`. The harness writes `running` before preflight and records the pending trial before each call. If the watchdog fires, the handler fails verification, or the run receives `SIGINT` or `SIGTERM`, the report is saved as `failed` with the last step, failure reason, and completed pairs. After the initial checkpoint, a hard kill leaves the new run marked `running` with its last checkpoint. Completed comparisons have `status: "passed"`.

### Recorded result (2026-11-21)

The run used macOS arm64, Node 26.12.1 and one complete 222,033,893-byte official npm ZIP acquired at `2026-11-21T06:39:24.687Z`. The recorded SHA-256 was `85f24f6f0d7437e38a8361025a8c2a189f1d01b499bd11868bc82a0175cbae7b`.

| Lookup | Before | After |
| --- | ---: | ---: |
| First ID call, including index construction in the new build | 21.289 s | 20.658 s |
| Subsequent ID, median of 3 | 27.632 s | 0.701 s |
| Subsequent alias, median of 3 | 24.837 s | 0.378 s |
| Subsequent unlisted ID, median of 3 | 32.078 s | 0.540 s |

All ten paired responses were equal and all eight expiry and corruption checks returned `scan_failed`. The loopback probe returned `EPERM` and the fetch count was zero. The successful rerun uses the original baseline and the revised reader, with both build orders represented for each repeated case. It records the npm-only, same-process workload on this host. The [comparison record](validation/offline-npm-index-2026-11-21.json) contains the sample timings, response digests, refusal outcomes and source and build hashes.

An earlier exploratory comparison was stopped with a ZIP still open. Its precise stopping point was not captured. The regression tests withhold the ZIP close notification on a cold and an indexed call and either deliver it late or omit it. They verify `scan_timeout` at the original deadline, reuse of the scan slot, and that the next cold call can rebuild the discarded index. A separate test delays private-copy removal. The CLI regressions start with an older successful report, finish one pair, and then exercise the watchdog, SIGINT, SIGTERM, and a `scan_timeout` result from the handler. They check the new run ID, the interrupted trial, and preservation of the completed pair.

### Index memory (synthetic estimate, 2026-11-21)

The completed index stays in the server process until a new generation replaces it or the server exits. The official npm DB was not available for this measurement, so the heap was measured with `scripts/measure-offline-index-memory.mjs`, which copies the index structure and `addLocation` from `943d3fc` and fills it with synthetic IDs and aliases. Values are V8 heap growth after garbage collection on macOS arm64 with Node 26.12.1. They exclude the ZIP copies and the per-request buffers. Each row is one run of `node --expose-gc scripts/measure-offline-index-memory.mjs <records> <aliases per record> <key length>`.

| Shape | Retained keys | Heap |
| --- | ---: | ---: |
| 232,645 records (the npm DB size), no aliases, 19-character keys | 232,645 | 46 MiB |
| 232,645 records, 1 alias each | 465,290 | 62 MiB |
| 232,645 records, 2 aliases each | 697,935 | 85 MiB |
| 500,000 records (the entry limit) and 500,000 aliases, 64-character keys | 1,000,000 | 188 MiB |

The last row exercises the default limits with 500,000 entries and 1,000,000 retained index entries, using 64-character keys. A generation that would exceed the index limit discards its draft and keeps using full lookups. At `943d3fc` the previous index was held while a new generation was indexed, so up to two indexes could exist briefly. Since `fe1f15e` the builder drops the cached index before building its replacement; only lookups already using the old index keep it until they finish. See the next section for real DB measurements.

### Index memory with two official npm DB generations (2026-11-22)

Use the harness at `4d3012f` to reproduce this recorded run. Prepare two npm-only caches on a connected machine using the `cache` command above. Use complete official npm ZIPs from different upstream generations with different SHA-256 digests. The harness validates both ZIPs and stages them in a disposable cache. It begins with the older manifest, then atomically selects the newer manifest in the same cache directory. Both ZIPs and their original preparation timestamps are used as supplied. The harness checks the original archives and manifests again at the end.

```bash
npm run build
scratch=$(mktemp -d)
for run in 1 2 3; do
  sandbox-exec -p '(version 1)(allow default)(deny network*)' \
    node --expose-gc scripts/measure-offline-index-native.mjs \
    --old-cache /absolute/older-npm-cache --new-cache /absolute/newer-npm-cache \
    --output "$scratch/run-$run.json" || exit 1
done
```

The measurement requires Node 26 for the observation hooks, explicit GC and a denied TCP loopback connection. Each process runs the compiled `explain_vulnerability` handler for an exact ID, an indexed alias, the same exact ID on the new generation, and an indexed alias on the new generation. The harness observes draft creation, publication and reuse through a loader hook on the compiled reader. The hook samples scalars and retains no index objects. The supplied build files stay unchanged. The record binds the sources, built artifacts and instrumented reader by hash.

A separate worker samples process RSS every 10 ms while each call is active. The harness also samples at call and index checkpoints and records the cumulative process high-water mark reported by the OS. The overlap window runs from draft creation with an old index present to new-index publication. A checkpoint immediately before publication verifies that both complete indexes are distinct and records each index's size. The per-window RSS maxima are observations at the sampling resolution. After each call, the harness drops the response and runs explicit GC twice before sampling retained RSS and V8 heap usage. Deltas use the baseline after input staging and sampler startup. The RSS includes the sampler worker, native and runtime allocations, and buffers. The post-GC heap delta measures the main isolate's overall heap growth.

#### Results

Three fresh processes ran the same workload on macOS arm64, Node v26.12.1 and checkout `83d7ddf`. Every loopback probe returned `EPERM` and every fetch counter was zero. The older ZIP was prepared on November 21 and contains 232,850 entries. The newer ZIP was prepared on November 22 and contains 232,857 entries. Full DB digests and timestamps are in the [measurement record](validation/offline-npm-index-memory-2026-11-22.json).

| Phase | Sampled peak RSS, MiB | RSS after GC, MiB | Heap growth after GC, MiB |
| --- | ---: | ---: | ---: |
| First index build | 283.0–333.3 | 253.5–321.4 | 44.1–44.4 |
| Indexed alias lookup | 307.9–325.8 | 307.9–325.8 | 44.2–44.4 |
| DB generation replacement | 331.2–377.7 | 270.1–351.9 | 44.1 |
| Indexed alias lookup after replacement | 289.8–355.5 | 270.7–353.2 | 44.1 |

Ranges cover all three processes. Initial RSS after GC was 119.3–123.2 MiB. The peak of each replacement call occurred within the overlap window in all three runs. With both indexes complete just before publication, RSS was 302.8–377.7 MiB and the main isolate heap was 136.8–155.5 MiB above baseline before GC. That checkpoint also includes memory from the full-reader pass. The cumulative OS high-water mark for the measured calls was 331.2–377.7 MiB.

The older index has 274,172 mappings over 273,976 keys. The newer one has 274,177 mappings over 273,985 keys. The older generation contributes about 0.18 additional alias mappings per ZIP record, much closer to the low end of the synthetic zero-to-two-alias model. Post-GC heap growth of about 44 MiB is close to the 46 MiB estimate for zero aliases. It returns to about the same level after replacement even when RSS remains high. The 188 MiB synthetic row describes a larger index shape and gives no process RSS ceiling.

A 256 MiB RSS budget would be exceeded on the first build and at replacement on this workload. For deployments with that budget, prioritize measuring and reducing peak allocations during the full-reader pass and overlap. Focusing on the final index alone addresses only part of the observed growth. All three measured runs fit a 512 MiB budget, so these results do not justify immediate index compaction for this npm-only, sequential workload. The measurements cover one active call at a time with one ecosystem on macOS. Multi-ecosystem caches, concurrent calls and other platforms need separate capacity measurements.

### Reader, index build and generation overlap RSS (2026-11-22)

This experiment reuses the two official npm ZIPs above and the production reader at `4d3012f`. The original measurement and its harness hash are recorded at that commit. The [harness](../scripts/measure-offline-index-native.mjs) at `906a4df` runs three profiles in separate Node processes. Reproduce the historical comparison from that checkout. All profiles go through `explain_vulnerability`, validate the private ZIP and use the same record, entry, byte and deadline limits.

| Profile | First ID lookup | Generation replacement |
| --- | --- | --- |
| `reader-only` | Full validation and response generation with draft index creation suppressed | Outside this profile |
| `baseline` | Full validation and normal index build | Normal full validation with the old index reachable during the new build |
| `drop-old` | Normal build and indexed alias lookup, as on `baseline` | Discards the cached reference after verifying the new snapshot and detecting the generation change, before creating the draft |

The last two profiles include an indexed alias lookup after each build. `drop-old` is a diagnostic candidate and runs without forced GC within the measured request. It leaves the product source and built files intact. The baseline loader adds observation only. Both diagnostic profiles alter only index creation or retention in the loader. Only single-ecosystem caches and sequential calls are exercised.

The sampler tracks the entire request, the full-reader loop, and the overlap window separately. The loop starts after ZIP directory metadata validation and ends with the final count and size check. At that point the probe records names, identity digests and expanded bytes, with draft and old index counts. Each window includes checkpoint samples as well as 10 ms worker sampling. The full-reader and overlap windows can cover the same intervals. The differences below describe observed effects of the profiles, including GC timing, temporary objects, native buffers and allocator behavior.

```bash
npm run build
scratch=$(mktemp -d)
for round in 1 2 3; do
  case "$round" in
    1) profiles='baseline reader-only drop-old' ;;
    2) profiles='drop-old baseline reader-only' ;;
    3) profiles='reader-only drop-old baseline' ;;
  esac
  for profile in $profiles; do
    sandbox-exec -p '(version 1)(allow default)(deny network*)' \
      node --expose-gc scripts/measure-offline-index-native.mjs \
      --old-cache /absolute/older-npm-cache --new-cache /absolute/newer-npm-cache \
      --profile "$profile" --output "$scratch/run-$round-$profile.json" || exit 1
  done
done
```

#### Results and 256 MiB candidates

All nine processes completed on macOS arm64 and Node v26.12.1. The OS loopback probe returned `EPERM`, and fetch count was zero in every process. For each compared lookup, the returned response digest agreed across rounds and profiles. The first generation passed 232,850 records and 393,986,236 expanded bytes through the full reader. The second passed 232,857 records and 394,027,548 bytes. Each full pass held one name and one identity entry per record at the final directory check. The [measurement record](validation/offline-npm-index-rss-breakdown-2026-11-22.json) contains the raw observations, sampled and OS high-water values, receipt digests and source/build hashes.

| Operation | Peak RSS for full request, MiB | Peak RSS within reader loop, MiB |
| --- | ---: | ---: |
| Initial lookup, full reader with no index build | 236.4–264.3 | 236.4–264.2 |
| Initial lookup, normal index build | 269.6–327.5 | 269.4–327.3 |
| Generation replacement, normal overlap | 311.1–354.8 | 311.1–354.8 |
| Generation replacement, drop old cached reference | 308.4–325.7 | 285.2–320.3 |

With normal overlap, both complete indexes were present before publication in all three runs, and the overlap window included each replacement's peak RSS. The paired extra RSS on the initial request with index construction was 33.2–68.6 MiB (median 63.1 MiB). After GC, the initial V8 heap increase was 44.1–44.4 MiB with the index and approximately zero without it. Early removal of the old cached reference reduced replacement loop peaks by 24.0–43.9 MiB (median 26.0 MiB) and full-request peaks by 2.7–29.0 MiB (median 24.0 MiB). The early-release calls still started at 308.4–325.7 MiB after the prior indexed lookup. This retained RSS helps explain the smaller improvement across the whole request.

The normal initial and replacement peaks exceed 256 MiB in all repetitions. Even the full-reader-only control exceeds it in one of three. The measurements prioritize these candidates:

1. **Reduce temporary full-reader state.** Investigate removing the per-ID digest map when exactly one archive is selected. The entry name and record ID already must agree, and the names set rejects duplicate entries within the archive. Preserve complete record validation, including depth and finite-number checks. Keep cross-archive conflict detection when multiple archives are selected. Also compare the existing chunk-copy plus concatenation path with a size-bounded assembly buffer while preserving the size, CRC, UTF-8 and deadline checks.
2. **Reduce allocations during index construction.** Measure a compact location table and alias-to-location references. Keep canonical ID priority, all direct alias matches, conflict fallback and the existing limits. Evaluate RSS during construction and after queries as well as retained V8 heap.
3. **Evaluate early release as a supplementary change.** It reduced replacement peaks in this sequential test, and every whole replacement still exceeded 256 MiB. Before adoption, check old-snapshot readers, generation reversal during refresh, and recovery from a failed build. Those cases can retain an old reference or change whether an index needs rebuilding.

Use the same 256 MiB target across initial construction, intervening lookups and replacement when evaluating candidates. This study observed process RSS under the normal runtime budget. A deployment limit, parallel lookups and multi-ecosystem caches require separate verification.

### Single-ZIP digest-table comparison (2026-11-22)

The reader now allocates the ID-to-digest table only when the captured snapshot selects multiple ZIPs. For a single ZIP, entry names must still be unique, each JSON record's ID must still match the entry name, and the canonical walk still checks depth, finite numbers and the deadline for every record. The comparison retains canonical SHA-256 computation in both builds to isolate table retention. Copying, decompression, index construction and the lifetime of the old index during replacement follow the normal reader path in both builds.

The same two complete official npm ZIPs above are used. Each measured process builds the first index, performs an indexed alias lookup, switches to the newer manifest, builds the replacement index and repeats the indexed alias lookup. The loader resolves directory and reader aliases to their real paths. It checks that the older build retains one digest row per ZIP entry at the final directory check and that the new build has no digest table at both full reads. Each run binds the complete compiled JavaScript inventory and the relevant sources at its start and verifies them again before saving.

```bash
repo=$(pwd -P)
scratch=$(mktemp -d)
mkdir "$scratch/before"
git archive 906a4df src package.json package-lock.json tsconfig.json tsconfig.build.json \
  | tar -xf - -C "$scratch/before"
ln -s "$repo/node_modules" "$scratch/before/node_modules"
./node_modules/.bin/tsc -p "$scratch/before/tsconfig.build.json"
npm run build
for round in 1 2 3; do
  case "$round" in
    2) arms='after before' ;;
    *) arms='before after' ;;
  esac
  for arm in $arms; do
    if [ "$arm" = before ]; then tree="$scratch/before"; digest_table=present
    else tree="$repo"; digest_table=absent; fi
    sandbox-exec -p '(version 1)(allow default)(deny network*)' \
      node --expose-gc scripts/measure-offline-index-native.mjs \
      --old-cache /absolute/older-npm-cache --new-cache /absolute/newer-npm-cache \
      --tree "$tree" --identity-map "$digest_table" --output "$scratch/run-$round-$arm.json" || exit 1
  done
done
node scripts/compare-offline-index-memory.mjs \
  --before-tree "$scratch/before" --after-tree "$repo" \
  --runs-dir "$scratch" --output "$scratch/verified-comparison.json"
```

The comparison command checks the complete build inventories against all six process records and requires `osv/offlineRecord.js` to be the sole compiled difference. It checks that the DB generations, response digests, reader counts and expanded byte totals agree. It then computes the paired RSS differences and saves their ranges and medians with the raw records.

#### Single-ZIP comparison results

All three pairs completed on macOS arm64 with Node v26.12.1 after the review fixes. Both build trees were passed to the harness through directory aliases. All six TCP loopback probes returned `EPERM` and the fetch count was zero. The comparison command verified identical responses for all four lookups and matching ZIP entry counts, filename counts and expanded byte counts across the pairs. The older build recorded 232,850 and 232,857 digest rows at the end of the respective full reads. The revised build had no digest table in either case. Of the 138 compiled JavaScript files, only `osv/offlineRecord.js` differed. The comparison command generated the [record](validation/offline-npm-single-zip-digest-map-2026-11-22.json) from the six process reports.

| Full request or window | Before peak RSS, MiB | After peak RSS, MiB | Paired reduction, MiB (median) |
| --- | ---: | ---: | ---: |
| First index build, full request | 288.1–350.3 | 288.1–308.0 | −19.9–62.2 (21.9) |
| Indexed alias lookup | 306.6–340.1 | 287.5–305.5 | 1.1–41.3 (22.8) |
| Generation replacement, full request | 357.6–391.9 | 315.4–359.8 | −2.2–61.4 (43.5) |
| Replacement overlap window | 357.6–391.9 | 315.4–359.8 | −2.2–61.4 (43.5) |
| Indexed alias lookup after replacement | 340.0–371.4 | 325.2–339.2 | 3.3–32.2 (31.8) |

Main-isolate heap at the end of the first full-reader loop was 110.4–119.9 MiB before and 77.7–84.6 MiB after. Once the first request completed and the harness ran GC twice, heap growth above baseline was about 44 MiB in both builds. The RSS differences include allocation and GC timing in each fresh process. In the second pair, peak RSS rose by 19.9 MiB on the first build and by 2.2 MiB on replacement. The peak on every revised first build and replacement exceeded 256 MiB in this sequential workload.

The regression checks cover omission of per-ID digest storage, ZIP-local duplicates, invalid values in matching and unrelated records, and cross-ZIP conflicts after changing a previously indexed single-ZIP cache to a multi-ZIP cache. The memory harness regression compiles and measures the real reader through a directory alias. The comparison tests cover paired median calculation and rejection of different DBs, compiled artifacts, build digests, responses and reader counters. The 139 related tests, type checking and build passed.

### Bounded record-buffer comparison (2026-11-22)

The reader now assembles each decompressed entry directly into one buffer of the declared size. It checks remaining space before writing each chunk, computes CRC incrementally and decodes UTF-8 only after receiving exactly the declared size and matching the CRC. The stream and lookup still use the original deadline. Both builds omit the ID digest table for a single ZIP. The canonical walk, index structure and lifetime of the old index remain the same.

The benchmark reuses the two official npm ZIPs from the single-ZIP comparison above. In each process it measures initial index construction, an indexed alias lookup, replacement on generation change and an indexed alias lookup after replacement. Run the same commands as above with `git archive 7694a4a`, pass `--identity-map absent` to the measurement on both arms, and add `--comparison record-buffer` to the comparison command. That comparison checks matching DBs, responses and full-read counters and requires the same digest-table policy on both arms. It applies the approved assembly and decode edits to the baseline reader and requires a byte-for-byte match with the candidate in both the TypeScript source and compiled JavaScript. The rest of the compiled inventory must match across both builds.

After tightening the comparison, all three pairs were rerun in fresh macOS arm64 processes on Node v26.12.1. All six OS loopback probes returned `EPERM` and fetch attempts were zero. The DB hashes, four response hashes, ZIP entry and filename counts, and expanded bytes matched across all arms and the previous single-ZIP comparison. The only difference across 138 compiled JavaScript files was the approved reader edit. The [measurement record](validation/offline-npm-record-buffer-2026-11-22.json) contains all six process reports and the paired statistics.

| Full request | Before peak RSS, MiB | After peak RSS, MiB | Paired before minus after, MiB (median) |
| --- | ---: | ---: | ---: |
| Initial index construction | 283.1–289.2 | 287.5–300.0 | −17.0 to −0.5 (−2.8) |
| Indexed alias lookup | 286.6–302.5 | 289.2–305.4 | −18.8 to 13.3 (4.2) |
| Generation replacement | 344.6–367.5 | 342.7–366.2 | −19.1 to 7.2 (1.9) |
| Indexed alias lookup after replacement | 326.7–339.5 | 329.3–348.6 | −22.0 to 3.5 (−3.3) |

The initial reader-loop peak increased in all three pairs, by 0.4–16.8 MiB. The paired reader-loop difference on replacement ranged from a 19.1 MiB increase to a 7.2 MiB reduction. After the initial lookup and the harness's two GC calls, heap growth above baseline remained approximately 44 MiB on both arms. This isolated change removes the additional assembly copies in the reader and showed no consistent peak RSS reduction in this workload. All 12 measured requests after the change still exceeded 256 MiB. The workload covers sequential requests for one ecosystem.

Regression tests cover exact-size UTF-8 split across chunks, short and overflowing streams and bad CRC on both full and indexed reads. The malformed UTF-8 fixture has a matching CRC and would parse as JSON with lossy decoding. In both read paths, the deadline tests observe one successful chunk write, no write for the chunk delivered at expiry and no request for the following chunk. The comparison tests reject a different digest-table policy and reject additional changes in the reader source or compiled file even when the corresponding measurement hashes are updated.

In an isolated copy, omitting the per-chunk deadline check failed the additional-pull assertion in both read paths. Moving the check after the write failed the no-write assertion in both. The 153 related tests, type checking and build passed with the original check in place.

### Single-ZIP record validation without canonical digests (2026-11-24)

With one ZIP selected, the full reader validates every parsed value, including those in unrelated records, without sorting keys, serializing values for the digest, or creating a record SHA-256. It keeps the nesting and finite-number checks and polls the original request deadline at each value. Multiple ZIPs still use the canonical digest to detect conflicting copies. The archive SHA-256 check applies to both paths, and the record assembly, index structure and replacement lifetime are the same on both builds in this comparison.

Use the same two official npm DB generations and the six-process comparison procedure above, with `git archive b0c9914` as the baseline and `--identity-map absent` in both arms. Pass `--comparison record-validation` to the comparison command. It pins the reviewed TypeScript and compiled reader on each arm and checks the rest of the compiled inventory, the DB generations, the four responses and the full-reader counters. It records the elapsed time of each complete request, including snapshot capture and cleanup, alongside peak RSS.

All three pairs completed on macOS arm64 with Node v26.12.1. The six OS loopback probes returned `EPERM`, with zero fetch attempts. Of 138 compiled JavaScript files, only the approved reader differed. Both ZIP hashes, the four response hashes, ZIP entry and filename counts, and expanded bytes also agreed with the November 22 comparison. The [raw measurements and paired statistics](validation/offline-npm-record-validation-2026-11-24.json) include all six processes.

| Full request | Before peak RSS, MiB | After peak RSS, MiB | Median paired RSS change, MiB (after minus before) | Before elapsed, s | After elapsed, s |
| --- | ---: | ---: | ---: | ---: | ---: |
| Initial index construction | 258.1–289.0 | 240.4–308.3 | +24.0 | 23.619–42.539 | 21.133–27.009 |
| Indexed alias lookup | 257.7–290.5 | 277.2–314.1 | +15.7 | 0.426–0.717 | 0.307–0.466 |
| Generation replacement | 266.8–321.0 | 306.0–353.6 | +63.0 | 25.305–50.346 | 21.973–26.604 |
| Indexed alias lookup after replacement | 276.9–304.5 | 299.3–340.5 | +54.0 | 0.321–0.827 | 0.284–0.357 |

Initial construction and generation replacement were faster in all three pairs. The paired reductions ranged from 2.486 to 15.530 s for construction and from 3.332 to 26.974 s for replacement. Indexed request times varied in both directions across pairs. Peak RSS also varied, and 11 of the 12 revised requests exceeded 256 MiB. This comparison demonstrates a time reduction for the full reads in this workload and does not establish a peak RSS reduction. After the initial lookup and two harness GC calls, retained heap growth remained about 44 MiB in both builds.

The 157 related tests, type checking and build passed. The record-hash test checks requested and unrelated records and confirms that ZIP hashing still happens. Existing regressions cover depth and non-finite numbers on both requested and unrelated records and reordered or conflicting copies across ZIPs. A deadline test interrupts validation of an unrelated record between two values and verifies that the index is rebuilt on retry. In isolated copies, the hash regression failed against the baseline and the deadline regression failed with the per-value deadline check removed. The comparison also rejects unapproved reader bytes with self-consistent measurement hashes.

### Compact record-location index (2026-11-24)

The index stores offsets, compressed and expanded sizes, CRCs and archive/method flags in pages of 1,024 rows. Each row uses five unsigned 32-bit words. The ID and alias map stores row numbers and retains the same posting limit, insertion order and conflict fallback. Canonical IDs are kept once per row alongside the pages for existing identity checks. Indexed lookups decode one position at a time. The DB verification, full-record validation and generation replacement policy follow the same paths in both builds.

Use the same two official npm snapshots and comparison procedure above, with `git archive fb94b9f` for the baseline and `--identity-map absent` for both arms. Pass `--comparison compact-index` to the comparison command. In addition to the approved reader bytes, DBs, responses and full-reader counts, it verifies matching logical keys, postings and conflicts, and checks the number of packed rows and allocated page bytes. It compares RSS during requests and after the harness's two GC calls. The retained heap plus ArrayBuffer usage is reported above the pre-request baseline. That sum includes the table backing memory and excludes other native allocations, which can still contribute to RSS.

All three pairs completed in fresh macOS arm64 processes on Node v26.12.1. Each loopback probe returned `EPERM`, with no fetch attempts. The DBs, four response hashes and reader counts agreed with the preceding comparison. Of 138 compiled files, only the approved reader differed. The two generations used 4,669,440 bytes of packed pages each, with 232,850 and 232,857 rows. Both builds had 273,976 and 273,985 index keys and 274,172 and 274,177 postings respectively. The [raw measurements](validation/offline-npm-compact-index-2026-11-24.json) include all six runs and the timing and memory summaries.

| Full request | Before peak RSS, MiB | After peak RSS, MiB | Median paired reduction, MiB |
| --- | ---: | ---: | ---: |
| Initial index construction | 259.9–302.6 | 268.2–277.9 | 1.5 |
| Indexed alias lookup | 287.2–305.4 | 275.5–284.8 | 11.6 |
| Generation replacement | 318.6–365.2 | 284.9–310.3 | 33.7 |
| Indexed alias lookup after replacement | 311.4–335.2 | 249.6–291.3 | 55.4 |

Generation replacement peak RSS fell in all three pairs. Initial construction varied, from an 18.1 MiB increase to a 25.5 MiB reduction. For the first lookup, the median heap increase above baseline after GC fell from 44.1 to 24.7 MiB. With ArrayBuffers included, the median fell from 44.1 to 29.2 MiB. After replacement, the median heap plus ArrayBuffer increase fell from 44.2 to 29.2 MiB. Post-GC process RSS after replacement fell from a median of 306.7 to 276.1 MiB. Elapsed times varied across pairs. Eleven of the 12 revised requests exceeded 256 MiB. This workload covers sequential requests for one ecosystem.

The 158 related tests, type checking and build passed. The new reader test compares full and indexed replies across two pages and two archives, including stored and deflated data, ZIP64, repeated aliases and row zero. Treating zero as a missing posting in an isolated copy failed the exact-ID check. The harness fixture also checks recorded row count and page bytes for both generations. Existing regressions cover alias match limits, canonical-ID priority, corruption and cross-archive conflict fallback.

### Early release of the previous index (2026-11-24)

After validating the private snapshot and confirming its freshness, a request that reserves the index builder clears the mismatched cached index before creating the replacement. The builder does not capture the previous index as a local reference. Indexed requests already in progress retain their own index and verified ZIP snapshot until they finish. A snapshot capture failure leaves the cache available. If a replacement build fails or the manifest returns to the previous generation after eviction, a subsequent request rebuilds from a freshly verified snapshot. Index publication still follows the complete scan, cleanup and final deadline and freshness checks.

Use the same two official npm snapshots and comparison procedure above, with `git archive 7c14c47` as the baseline and `--identity-map absent` on both arms. Use the default measurement profile on both arms and pass `--comparison early-release` to the comparison command. The loader observes the production release in the candidate. The legacy `drop-old` profile observes the same release on a production build that already releases the old index, and injects a release on an older build. The comparator pins both readers, checks equal DBs, responses, full-reader counts, logical postings and packed pages, and requires the release to occur before draft creation, with zero cache/draft overlap samples on the candidate. The overlap metric records whether the prior index remains reachable from the cache during the observed replacement. It does not measure the memory retained by in-flight requests, pending GC or the allocator.

After the review fixes, all three pairs completed on macOS arm64 with Node v26.12.1. Every loopback probe returned `EPERM` and fetch attempts were zero. The DBs, four response hashes and reader counts also agreed with the compact-index comparison. Of 138 compiled JavaScript files, only the approved reader differed. Each baseline held the old cached index when publishing the replacement. Each candidate cleared the cache reference before creating its draft and had zero overlap samples. The [raw report](validation/offline-npm-early-index-release-2026-11-24.json) preserves both sampling records. The paired RSS summary omits the overlap-only peak because the candidate has no samples for that window.

| Full request | Before peak RSS, MiB | After peak RSS, MiB | Median paired reduction, MiB |
| --- | ---: | ---: | ---: |
| Initial index construction | 241.8–287.1 | 233.9–246.5 | 21.8 |
| Indexed alias lookup | 198.3–285.5 | 263.8–267.7 | 3.5 |
| Generation replacement | 257.6–290.1 | 263.8–287.0 | −4.7 |
| Indexed alias lookup after replacement | 255.1–277.3 | 251.5–284.7 | 1.6 |

The original comparison recorded a lower replacement peak RSS in all three pairs. In the review rerun, peak RSS fell by 22.9 MiB in one pair and rose by 4.7 and 6.3 MiB in the other two. This comparison measures the entire request, including variation in its starting RSS and allocator/GC behavior. The median heap plus ArrayBuffer increase above baseline after GC remained about 29 MiB on both builds. Seven of 12 candidate requests exceeded 256 MiB, including all three replacements. The memory measurements cover one ecosystem and sequential requests.

The 161 related tests, type checking and build passed. Regressions pause an existing indexed read until a new generation is published, verify that restoring the old manifest rebuilds its index, and distinguish capture failure from failure after a verified replacement starts. An isolated run against the previous implementation failed the rebuild check after a failed replacement. An isolated run that reads the global cache between entries failed the in-flight snapshot check. The benchmark fixture checks release before draft creation and the absent overlap window in both the default and legacy diagnostic profiles.

### Indexed lookup RSS by operation (2026-11-24)

The harness observes the unchanged `fe1f15e` product build. In each fresh process, it builds the index, looks up an alias with that index, switches DB generation, then repeats the indexed lookup. The loader marks four disjoint windows during each indexed request. It observes copying to the private ZIP, SHA-256 over that copy, the indexed ZIP open/read/close path, and snapshot removal and untracking. Manifest processing, the gaps between windows, and response construction remain inside the whole-request measurement. Copy and hash byte counts must match the selected ZIP. The indexed window records how many matched entries it reads.

Each window includes RSS samples at entry and exit and uses the same 10 ms worker sampler as the request peak. RSS and the main isolate's heap and ArrayBuffer counters are recorded at stage boundaries, when the response returns, and after two explicit GC calls outside the measured request. RSS measures the entire process, including pages it may retain after JS buffers are reclaimed. Stage differences describe the observed process, with possible contributions from GC, allocation and the observer. They are not isolated allocation sizes and should not be added together as per-stage peak costs.

```bash
npm run build
scratch=$(mktemp -d)
for round in 1 2 3; do
  sandbox-exec -p '(version 1)(allow default)(deny network*)' \
    node --expose-gc scripts/measure-offline-index-native.mjs --warm-stages \
    --old-cache /absolute/older-npm-cache --new-cache /absolute/newer-npm-cache \
    --output "$scratch/run-$round.json" || exit 1
done
node scripts/summarize-offline-warm-rss.mjs --runs-dir "$scratch" --output "$scratch/summary.json"
```

Three fresh processes completed on macOS arm64 with Node v26.12.1. All loopback probes returned `EPERM` with zero fetch attempts. The comparison binds the build, harness and loaded modules, and checks that the two ZIP hashes, the four response hashes, full-reader counts and reused index summaries match the early-release record. Each indexed lookup read one record and copied and hashed all 222,033,893 or 222,050,720 bytes of its selected archive. The [stage and process records](validation/offline-npm-warm-stage-rss-2026-11-24.json) include all six indexed lookups.

| Stage, across six indexed lookups | Peak RSS above stage entry, MiB | RSS change from entry to exit, MiB |
| --- | ---: | ---: |
| Private ZIP copy | 0.02–0.84 | −14.23 to +0.84 |
| SHA-256 of the private ZIP | 19.20–63.25 | +19.20 to +63.25 |
| Indexed ZIP open, read and close | 0.02–0.13 | +0.02 to +0.13 |
| Snapshot cleanup | 0.00–0.03 | 0.00 to +0.03 |

Three of six indexed requests exceeded 256 MiB. The hash stage was the first tracked window above 256 MiB in all three. Whole-request peaks were 209.5–260.1 MiB before replacement and 241.3–270.3 MiB after replacement. The hash window ended with 14.3–25.2 MiB more ArrayBuffer memory than it started with. After two explicit GC calls, ArrayBuffer usage returned to within 0.01 MiB of request entry and combined heap and ArrayBuffer usage was within 0.03 MiB. Process RSS remained 6.2–64.7 MiB above request entry. These observations show a large RSS rise during hashing and a gap between buffer reclamation and resident memory. They leave the exact allocator or native-memory contribution unmeasured.

The next controlled comparison can test a bounded reusable read buffer in the destination ZIP hash loop. It should preserve byte counts, digest checking against the manifest and the private snapshot, and compare both the hash window and the whole indexed request on these same snapshots.

The 161 related tests, type checking and build passed. The loader fixture exercises the real reader through a directory alias, checks all four stages on both indexed requests and zero stage records on full builds, and rejects a wrong hash byte count, an inflated stage peak, and a missing stage. The review added checks for the single expected record read and for the total stage samples fitting within the whole-request sample count. The saved official archive runs passed both checks. The loader fixture controls its network probe. The official archive runs use OS-enforced network denial.

### Generation replacement RSS by operation (2026-11-25)

The harness runs the same four requests in each process and tracks operation windows on the replacement request. It records the RSS immediately before that request, following the old-generation indexed lookup and the harness's two GC calls. It then records copying to the private ZIP, SHA-256 verification, the full read and index build, and snapshot cleanup. The full-read/build window starts after the old cache reference is cleared and before the replacement draft is allocated. It includes ZIP open and close. Reading, validating and adding entries to the draft happen in the same loop, so the reported window includes all three costs. The existing narrower full-reader loop is also recorded. The whole-request peak includes intervals outside the marked windows.

The report records each stage peak relative to its own entry and the replacement peak relative to request entry. A stage can increase RSS relative to its entry and still finish below the earlier request peak. The observer records RSS at both boundaries of each window and samples every 10 ms during the request. Stage elapsed times and the release, draft, read and publish checkpoints use offsets from the replacement request start. The verifier checks their order, independent counts for copied and hashed bytes and ZIP entries, and the reader loop's inclusion in the build window.

```bash
npm run build
scratch=$(mktemp -d)
for round in 1 2 3; do
  sandbox-exec -p '(version 1)(allow default)(deny network*)' \
    node --expose-gc scripts/measure-offline-index-native.mjs --replacement-stages \
    --old-cache /absolute/older-npm-cache --new-cache /absolute/newer-npm-cache \
    --output "$scratch/run-$round.json" || exit 1
done
node scripts/summarize-offline-warm-rss.mjs --replacement --runs-dir "$scratch" --output "$scratch/summary.json"
```

Three fresh macOS arm64 processes on Node v26.12.1 completed. All loopback probes returned `EPERM` and fetch attempts were zero. The build, two official npm ZIP hashes, all four response hashes, full-reader counts and reused index summaries matched the early-release record. Every replacement copied and hashed 222,050,720 bytes and read and indexed 232,857 entries. The [raw and summarized records](validation/offline-npm-replacement-stage-rss-2026-11-25.json) include all three runs.

| Run | Preceding indexed request after GC, MiB | Replacement start, MiB | Replacement peak, MiB | Full-read/build peak, MiB |
| --- | ---: | ---: | ---: | ---: |
| 1 | 255.67 | 255.67 | 255.70 | 252.03 |
| 2 | 284.77 | 284.78 | 285.13 | 282.08 |
| 3 | 285.02 | 285.02 | 285.09 | 284.31 |

In every run, the request reached its peak during copying. The whole-request peak was just 0.03–0.34 MiB above its starting RSS. The two requests that exceeded 256 MiB had already done so at entry. The full-read/build window added 0.08–3.56 MiB above its own entry but stayed 0.70–3.64 MiB below the request's starting RSS. SHA-256 added 0.45–5.05 MiB above its own entry, and cleanup added 0.02–0.05 MiB. The preceding indexed request's post-GC RSS was within 0.02 MiB of replacement entry in all three runs. For this workload, reducing the resident memory carried over from warm lookups takes priority over another index-build allocation change. The warm-lookup measurements identify the SHA-256 read loop as the next comparison target. The measurements cover sequential requests for one ecosystem.

The 161 related tests, type checking and build passed. The loader fixture checks both stage modes together and rejects an incorrect full-read count, moved release checkpoint, and inner reader peak exceeding the outer build window. Review added validation of the preceding indexed request's post-GC sample, a nondecreasing process RSS high-water mark through replacement entry, and alignment of the released index summary with the preceding reuse event. The saved native data passed the stricter checks and reproduced the same report.

### Reusable ZIP hash read buffer (2026-11-25)

ZIP verification reads from a file handle with one 64 KiB buffer per hash operation. Each read contributes its actual bytes to SHA-256, including the final short read. The byte ceiling applies during reading. Snapshot verification still compares the byte count and digest with the manifest, and the same helper verifies objects reused during cache preparation.

Build the baseline from `git archive 878e17f` using the same locked dependencies as the candidate. Run three before/after pairs with the two official caches above and use before/after, after/before, then before/after order. In each fresh process, enable both stage modes and the default profile. The report verifies the pinned source and compiled cache module for the hash change, the full compiled inventory, DB hashes, responses, read counts and stage boundaries. Its comparison includes execution RSS after the old-generation indexed lookup, RSS at generation replacement entry, and both indexed request and hash-stage peaks.

```bash
scratch=$(mktemp -d)
before_tree="$scratch/before"
mkdir "$before_tree"
git archive 878e17f src package.json package-lock.json tsconfig.json tsconfig.build.json \
  | tar -xf - -C "$before_tree"
ln -s "$PWD/node_modules" "$before_tree/node_modules"
node node_modules/typescript/bin/tsc -p "$before_tree/tsconfig.build.json"
npm run build
for round in 1 2 3; do
  case "$round" in 2) arms='after before' ;; *) arms='before after' ;; esac
  for arm in $arms; do
    if [ "$arm" = before ]; then tree="$before_tree"; else tree="$PWD"; fi
    sandbox-exec -p '(version 1)(allow default)(deny network*)' \
      node --expose-gc scripts/measure-offline-index-native.mjs --warm-stages --replacement-stages \
      --old-cache /absolute/older-npm-cache --new-cache /absolute/newer-npm-cache \
      --tree "$tree" --output "$scratch/run-$round-$arm.json" || exit 1
  done
done
node scripts/summarize-offline-warm-rss.mjs --hash-buffer-before-tree "$before_tree" \
  --runs-dir "$scratch" --output "$scratch/summary.json"
```

All six processes completed on macOS arm64 with Node v26.12.1. Every loopback probe returned `EPERM` and fetch attempts were zero. The two ZIPs, all four response hashes, full-reader counts and reused index summaries matched the prior records. Of 138 compiled files, only `osv/offlineCache.js` differed, with both builds pinned in the comparison. The [measurement record](validation/offline-npm-hash-buffer-rss-2026-11-25.json) contains all six runs and paired statistics.

| RSS measure | Before, MiB | After, MiB | Median paired reduction, MiB |
| --- | ---: | ---: | ---: |
| Indexed lookup peak before replacement | 258.4–269.8 | 226.8–282.9 | 10.7 |
| Indexed lookup peak after replacement | 268.5–285.3 | 234.4–285.6 | −0.3 |
| Generation replacement entry | 258.4–269.8 | 213.8–282.5 | 32.5 |
| Generation replacement peak | 263.6–282.8 | 245.6–290.6 | −7.7 |

Across the six indexed lookups in each arm, the hash-window peak above its own entry fell from 7.81–38.91 MiB to 0.00–0.02 MiB. The ArrayBuffer increase during verification fell from 14.31–25.20 MiB to 0.0625 MiB in each run. Hash time was shorter in all six paired indexed lookups. Starting RSS varied across processes. Replacement entry improved by 32.5 and 51.8 MiB in two pairs and increased by 12.6 MiB in the remaining pair. Three of six candidate indexed requests and seven of twelve candidate requests overall still exceeded 256 MiB. The results show lower hash-window memory growth and variable whole-request RSS under sequential npm-only lookups.

The 168 related tests, type checking and build passed. The tests force short reads over a multi-buffer-sized ZIP, assert one 64 KiB backing buffer and handle closure, and reject a changed tail, truncation, appended bytes and an I/O failure on the copied ZIP. Review added checks for private ZIP cleanup and simulated reads at the 512 MiB size ceiling and one byte beyond it. The stricter test coverage applies to the build in the saved native comparison.

### Full-read and index-build RSS controls on the current reader (2026-11-25)

All profiles use the `4f8f8b1` product build, including the reusable ZIP hash buffer and early release of the previous index. The `baseline` profile measures the normal first build and replacement. `reader-only` suppresses the first draft in a fresh process. `replacement-reader-only` builds and reuses the old index and releases it at the same point as the baseline. It suppresses only the new draft and ends after the replacement request. Both controls fully verify the private ZIP and read and validate all records. The test loader applies the controls in memory.

The comparator checks the product build against the hash-buffer experiment, both official DB hashes, response hashes, all full-reader counters, and the index lifecycle. The replacement control must reuse the old index, release it, and have neither a cached index nor a draft during the replacement loop. All profiles run in separate processes, with their order rotated across three rounds. Peak RSS is measured both for the whole request and for the full-reader loop. For each window the report also gives the peak relative to request entry. The paired differences describe the observed effect of building the index under the tested conditions, including allocation, GC and starting RSS variation. They do not measure the exact size of the index objects.

All nine macOS arm64 processes used Node 26.12.1 and verified OS network denial with `EPERM`. Every process reported zero application fetch attempts. Each measured full read validated all 232,850 records in the older archive or all 232,857 in the newer archive. Across profiles the recorded responses and full-reader counters matched the prior measurement for the same database and request. The request peaks include the entry snapshot, and the reader-loop peaks use 10 ms samples and the loop-boundary snapshots. The processes ran without forced GC inside the requests. [Raw runs and paired summaries](validation/offline-npm-index-build-controls-2026-11-25.json)

| Phase and RSS window | With index build, median (range), MiB | Without index build, median (range), MiB | Paired build minus control, median (range), MiB |
| --- | ---: | ---: | ---: |
| First request, whole-request peak | 268.6 (234.3–269.0) | 206.2 (206.0–206.3) | +62.3 (+28.1 to +62.9) |
| First request, full-reader peak | 268.3 (234.3–268.8) | 206.2 (206.0–206.3) | +62.0 (+28.1 to +62.8) |
| Replacement, request entry | 260.3 (219.0–263.9) | 224.1 (214.5–275.2) | +4.5 (−11.3 to +36.2) |
| Replacement, whole-request peak | 267.2 (219.0–271.3) | 224.1 (214.6–275.2) | +4.5 (−3.9 to +43.1) |
| Replacement, full-reader peak | 267.2 (219.0–271.3) | 195.2 (194.9–253.7) | +23.8 (+17.5 to +72.2) |
| Replacement, full-reader peak relative to request entry | +6.9 (0.0 to +7.4) | −21.5 (−29.1 to −19.3) | +28.8 (+19.3 to +36.0) |

At first build, the usual build exceeded 256 MiB in two of three requests. Every full-read control stayed below 256 MiB. After each measured request and forced GC, the JS heap plus ArrayBuffers above the process baseline was about 29 MiB with a published index, and within 0.2 MiB of baseline without a draft. On replacement, two build requests and one control exceeded 256 MiB. All three were already above 256 MiB at request entry. The replacement control's full-read windows stayed below 256 MiB in all three rounds. These results show two separate costs for the 256 MiB target in this serial npm workload. Index construction increases the first-read peak, and RSS carried into replacement can exceed the target before replacement starts.

The harness regression verifies both controls through the real reader on a small ZIP, checks response and reader counter equality, and rejects a control trace that reports a draft in the full-read loop. Review added strict numeric checks for RSS snapshots and checks that the process high-water mark is monotonic and bounds the sampled peaks. Both controls reject string-valued boundary RSS and process high-water RSS. Rechecking the nine saved runs with these checks produced the same report byte for byte. All 168 related tests, type checking and the build passed.

```bash
npm run build
scratch=$(mktemp -d)
for round in 1 2 3; do
  case "$round" in
    1) profiles='baseline reader-only replacement-reader-only' ;;
    2) profiles='reader-only replacement-reader-only baseline' ;;
    3) profiles='replacement-reader-only baseline reader-only' ;;
  esac
  for profile in $profiles; do
    sandbox-exec -p '(version 1)(allow default)(deny network*)' \
      node --expose-gc scripts/measure-offline-index-native.mjs --profile "$profile" \
      --old-cache /absolute/older-npm-cache --new-cache /absolute/newer-npm-cache \
      --output "$scratch/run-$round-$profile.json" || exit 1
  done
done
node scripts/summarize-offline-index-build-rss.mjs --runs-dir "$scratch" --output "$scratch/summary.json"
```
