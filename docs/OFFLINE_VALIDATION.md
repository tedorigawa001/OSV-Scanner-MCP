# Offline scanning validation

Offline mode supports local-database scanning, upgrade suggestions, candidate-version rechecks and ID/alias vulnerability explanations. No experimental Gradle authority or memory-proof machinery is needed for these features. Earlier records below describe the stages before candidate rechecks and local explanations were available.

For installation from a packed artifact with pre-provisioned dependencies/scanner, minimum Node 22.13.0 and representative Node 24/26 validation, see [offline package installation](OFFLINE_PACKAGE_VALIDATION.md). That separate run blocks the original checkout/cache/runtime inputs as well as the network.

The complete npm DB has a separate [network-denied native validation](OFFLINE_NPM_VALIDATION.md), including actual candidate reselection, ID/alias details, capacity checks and source-bound evidence. The same document records a [before/after comparison of indexed explanations](OFFLINE_NPM_VALIDATION.md#indexed-explanation-comparison).

## Reproduction

Build the checkout and prepare a complete database on a connected machine:

```bash
npm ci
npm run build
node dist/index.js cache --ecosystems Go --directory /absolute/cache
```

The cache command downloads only the official public ecosystem ZIP. Transfer the full cache directory and provision OSV-Scanner 2.7.0 plus the server/dependencies separately. Database ZIPs are not bundled with the npm package or committed to this repository.

On macOS, the native harness requires an effective OS network-deny profile, inherited by the scanner:

```bash
sandbox-exec -p '(version 1)(allow default)(deny network*)' \
  node scripts/validate-offline.mjs \
  --cache /absolute/cache \
  --binary /absolute/osv-scanner \
  --test-report /absolute/product-regressions.json \
  --output /absolute/offline-validation.json
```

The harness first attempts a loopback connection and requires EPERM/EACCES; connection refusal or timeout is not accepted as evidence of a network restriction. It then makes Node fetch throw and counts attempts, uses the real scanner, and checks the positive and refusal cases below. It does not download databases. Before scanning, it exercises collection on a disposable cache by replaying the prepared official Go ZIP from a local stream through an injected updater transport. This is an explicit updater test, not automatic preparation during an offline scan; the original download timestamp is preserved. The input cache is not modified. A platform-specific equivalent network restriction is needed to run this harness elsewhere; Windows/Linux native execution is not established by this macOS record.

## Maven database validation (2026-11-18)

The separate [Maven harness](../scripts/validate-offline-maven.mjs) uses a complete official Maven DB and the real OSV-Scanner 2.7.0. It does not reuse synthetic Go records, download dependencies, run Maven/Gradle, or modify the prepared input cache. Prepare a Maven-only cache on a connected machine, then run the built server under OS network denial:

```bash
npm run build
node dist/index.js cache --ecosystems Maven --directory /absolute/maven-cache
npx vitest run src/test/osv src/test/tools src/test/server \
  src/test/utils/permissionCheck.test.ts --maxWorkers=1 \
  --reporter=json --outputFile=/absolute/maven-regressions.json
sandbox-exec -p '(version 1)(allow default)(deny network*)' \
  node scripts/validate-offline-maven.mjs \
  --cache /absolute/maven-cache --binary /absolute/osv-scanner \
  --test-report /absolute/maven-regressions.json \
  --output /absolute/offline-maven-validation.json
```

The preparation CLI downloaded `https://osv-vulnerabilities.storage.googleapis.com/Maven/all.zip` before network denial. This generation is **10,541,344 bytes**, SHA-256 `d4af0a671eccebbccc5d7f90e52000e50c9f396fa908278797d6cb69e7c0c3de`, acquired at `2026-11-18T06:39:10.449Z`. The [Maven record](validation/offline-maven-2026-11-18.json) binds this manifest, runtime/scanner/ZIP-reader images, 104 source/config/fixture files and 138 built JavaScript artifacts. Earlier Go records are unchanged.

The [owned POM fixture](../src/test/fixtures/offline-maven/pom.xml) declares `org.apache.logging.log4j:log4j-core:2.14.1` as its sole direct dependency. The harness copies it to a private temporary project and checks both scan tools identify exactly this package/version, retain Log4Shell (`GHSA-jfh8-c2jp-5v3q` / `CVE-2021-44228`), have equal package/advisory evidence and use identical selected DB metadata. Counts are observations of this generation, not a hardcoded expectation for future downloads.

| Case under OS network denial | Observed result |
|---|---|
| `scan_project` | 1 vulnerable package, 8 vulnerability groups |
| `scan_java_project` | Same package/version and same 8 groups from `pom.xml` |
| `suggest_fix` | 2.25.4 recommended, `verification: verified`, `candidate_check: clean`, `candidate_check_source: local_database`; all 8 initial targets are `not_affected` |
| Direct native candidate control, 2.14.1 | Same 8 advisory record IDs as the project scan |
| Direct native candidate control, recommended 2.25.4 | 0 records |
| `explain_vulnerability`, `GHSA-jfh8-c2jp-5v3q` | Exact ID match with details, affected ranges and references |
| `explain_vulnerability`, `CVE-2021-44228` | Alias match to the same GHSA; identical content and matching-ID list |
| Unlisted `CVE-2999-999999` | Snapshot-scoped `vulnerability_not_found`, with DB metadata |
| 8 invalid-DB cases × 4 tools plus candidate query | All 40 refuse as cache-specific `scan_failed` |
| OS network control / Node fetch calls | EPERM / 0 |

The explanation checks compare ID/aliases, summary and details to the actual canonical JSON read from the verified ZIP, including the normal display truncation limits, rather than accepting any nonempty explanation. The record stores details length/digest, affected ranges, references and matching metadata. The native candidate checks bind the exact Maven coordinate/version through the product's private CycloneDX SBOM path and the same DB generation; they are additional real scanner invocations, not API responses or formatter-only tests.

Both scans and suggestions return `transitive_resolution: disabled` with the POM warning. Only the declared direct dependency is covered: no remote transitive POM resolution is performed. `scan_project.coverage.complete: true` here refers to captured/scannable manifest inputs and does not override that explicit transitive-resolution limitation. Candidate `clean` and a 0-record control apply only to this snapshot, not newer advisories or application safety.

The capacity inventory is read from the verified private copy. Both explanation calls then exercise full ZIP entry/body parsing with the product's size/CRC/directory/content checks. No limit was increased or DB subset substituted.

| Capacity | Observed | Current limit |
|---|---:|---:|
| Complete ZIP bytes | 10,541,344 | 536,870,912 (512 MiB) |
| Prepared cache object bytes | 10,541,344 | 2,147,483,648 (2 GiB) |
| Cache objects | 1 | 128 |
| ZIP JSON entries | 7,258 | 500,000 |
| Total expanded bytes | 26,385,148 | 2,147,483,648 (2 GiB) |
| Largest record bytes | 48,673 | 4,194,304 (4 MiB) |

Refusal controls cover missing manifest, missing object, expired/future timestamps, truncation, same-size digest modification, invalid origin and an oversized manifest claim (`512 MiB + 1`). The last is metadata rejection before object access, not a measured oversized download. Each of `scan_project`, `scan_java_project`, `suggest_fix`, `explain_vulnerability` and the direct candidate query must report the expected cache reason; unrelated scanner failures cannot count as successful refusals.

The harness has 55 regression tests for wrong DB generation/network metadata, incorrect package/count/known advisory, omitted or duplicate fix targets, disabled/online candidate claims, affected recommended versions, wrong explanation content/matches, capacity violations/nonfinite values and unrelated errors mislabeled as cache refusals. The combined relevant regression run passes **757 tests in 36 files**, with type checking, build and harness syntax checks. The native record includes the passing report digest and all 55 harness case names. These regression fixtures check the harness's assertions; the separate native observations use the complete real DB and scanner.

This establishes same-user macOS arm64 behavior for the complete Maven DB, direct POM input, local candidate SBOM queries and ID/direct-alias explanations. It does not establish Linux/Windows execution, Maven/Gradle dependency resolution, Java archive scanning, multiple concurrent DB generations, all Maven versions/packages, cache authenticity beyond the operator-trusted manifest, or a physical-memory upper bound. Handler-call durations are diagnostic observations, not a performance comparison or throughput claim.

## Local vulnerability explanations (2026-11-18)

`explain_vulnerability` now searches canonical record IDs and direct aliases in every prepared ecosystem ZIP. It validates the requested ID before DB access, reserves the shared native-scan/local-lookup capacity before copying DBs, and reads only verified private snapshots. No entries are extracted, no scanner binary is required for explanation, and neither the API nor reference URLs are fetched. ZIP/ZIP64 reading uses pinned `yauzl` 3.4.0 with lazy entries and size validation; the application additionally checks CRC, flat JSON entry identities, duplicate names, local/central name/method/flag consistency, JSON/UTF-8, the canonical ID format and alias types. Aliases must be strings but are not required to have the OSV ID format (see the npm measurement below).

An exact ID is the primary explanation; otherwise matches are sorted by ID using code-point order. Offline-only fields are `requested_id`, `matched_by`, `matching_record_ids`, `related_records` for additional matching IDs, and `offline_database`. Identical copies of a matching ID across DBs are deduplicated by a digest of the full record with sorted object keys, before formatting truncation; different content is refused even if only one copy contains the requested alias. A call-local digest/conflict table covers every canonical ID, so an earlier nonmatching copy cannot be lost; conflicts of unrelated IDs do not themselves reject the lookup. The original details/aliases/affected/reference display limits remain in effect. ID spelling is preserved after trimming input whitespace; aliases are matched directly, not by an inferred transitive graph.

A completed search with no match returns `vulnerability_not_found`, snapshot metadata and a warning that absence applies only to the prepared snapshots. Every prepared DB must pass freshness/integrity checks; an expired or invalid unrelated DB cannot be hidden by an earlier match. Lookup reads all entries, so malformed trailing entries refuse the request even after an ID was found. Quota exhaustion (`output_too_large`) and timeout (`scan_timeout`) never produce partial explanations or a local miss. Freshness and the time budget are checked again after cleanup before returning a result.

Hard search limits are 4 MiB/record, 2 GiB expanded bytes, 500,000 entries, 20 distinct matching IDs, 16 MiB matching bytes and 120 seconds. Full-record digest comparison limits nesting to 64 levels and rejects non-finite numbers for every record; only digests/conflict flags are retained for nonmatches, bounded by the entry limit. ZIP DB capture retains the existing 512 MiB/ZIP and 2 GiB total private-copy limits. Offline lookups share `OSV_MCP_MAX_CONCURRENT_SCANS` (default 2) with native scans; a full slot rejects before DB copying. No persistent ID index is introduced. Searching large or multiple ecosystem DBs can take longer than an API request and can exceed these bounds.

The [new explanation record](validation/offline-explanations-2026-11-18.json) uses the same complete official Go ZIP as the candidate-validation stage: 12,939,080 bytes, SHA-256 `362a3ad67c80a9bd9333fc60d6e300c178e00741a605cd79788974fa29230784`. That ZIP contains 9,959 JSON entries with 28,528,757 expanded bytes. The record binds current source/tests, package and lockfile bytes, the Node/scanner images and the installed ZIP reader's version/entrypoint digest. Earlier native records remain unchanged. Run the reproduction with `--output docs/validation/offline-explanations-2026-11-18.json` for this stage.

| Case under OS network denial | Observed result |
|---|---|
| `GO-2020-0015` | Exact ID explanation; related GHSA record retained |
| `CVE-2020-14040` | Direct alias match; both GO and GHSA records retained |
| `GHSA-5rcv-m4m3-hfh7` | Exact ID explanation; related GO record retained |
| `GO-2999-0000` | `vulnerability_not_found` scoped to the local snapshots, with metadata |
| Missing manifest/object, expired/future DB, truncation, digest modification, invalid origin | 7 cases × 4 tools and candidate query = 35 cache refusals |
| Digest-valid bytes with no valid ZIP directory | Explanation refuses as `scan_failed` |
| Official Go ZIP with a reduced count, in classic ZIP and converted ZIP64, with/without a reduced directory size | All 4 refuse as `scan_failed`, with recalculated cache digests |
| Full-count ZIP64 conversion of the same official Go DB | Exact GO ID and related GHSA record retained |
| Synthetic same-ID copies across Go/PyPI, only one carrying the requested alias | Both copy orders refuse as `scan_failed` |
| Entry limit lowered to 1 on the complete Go DB | Explanation refuses as `output_too_large` |
| OS control / Node fetch calls | EPERM / 0 |

The successful explanation observations include ID/alias matches, summary, details length/digest, affected ranges, related IDs and DB metadata. Existing official-DB scans, candidate checks, collection and all four synthetic alias controls still pass. This establishes same-user Go DB lookup on macOS; other platforms/ecosystems and a signed/comprehensive upstream DB are not established by this record.

The explanation suite has **64 tests**: ID/alias/multiple-match ordering, local absence, forced offline routing without a binary, invalid IDs, integrity/age refusal, identical/conflicting copies (including differences hidden by formatting and reordered object keys), stored/deflated ZIP64, malformed ZIP/JSON/identity/alias/CRC/size/encryption/path data after an early hit, all quota classes, finite/depth bounds, deadline cancellation/stream/FD cleanup, freshness after cleanup and shared capacity/release. The first lookup test failed before implementation with `api_request_failed`; it passes through the real reader after implementation. The combined relevant runner/API/tool/server regressions pass **702 tests in 35 files**, with type checking, build and harness syntax checks. The machine record embeds the regression report digest and explanation case list.

### npm database measurement and alias correction (2026-11-18)

The complete official npm DB was prepared with the real `cache` CLI: **221,682,569 bytes**, SHA-256 `3c5b93576d37e8b6ffeda671cddb4861b088a41798dde5f692ad400efad421ac`, acquired at `2026-11-18T07:28:22.250Z`. It contains **232,645** JSON entries, **393,280,543** expanded bytes and a largest record of **1,148,610** bytes, all within the lookup limits above. Every entry name and canonical ID has the OSV ID format.

Four records carried aliases that are not OSV IDs: `SNYK-JS-YARN-537806,` and `SNYK-JS-DOJOX-548257,` (trailing commas, in `GHSA-5xf4-f2fq-f69j` and `GHSA-pg97-ww7h-5mjr`), and SNYK IDs longer than 64 characters (in `MAL-2025-3060` and `MAL-2025-3519`). The lookup applied the strict ID format to every alias of every record, so with the npm DB prepared, **every** offline explanation failed with `scan_failed` after about 0.5 seconds, including IDs of other ecosystems and local misses. Aliases now only need to be strings. The requested ID is still validated before DB access, so a malformed alias can never match it; it is ignored for matching and remains in the displayed record. Three new tests cover non-OSV aliases in both record orders and requests for their valid prefix and the overlong ID; all three failed before the correction.

With the correction, against the same npm DB on macOS arm64 (Node 26.12.1): `GHSA-35jh-r3h4-6jhm` matched by ID, `CVE-2021-23337` matched the same GHSA by alias, and `CVE-2999-999999` returned `vulnerability_not_found`. Each lookup took about **24 seconds**, with a peak resident set of about 325 MB for the measuring process. Every lookup reads every prepared DB, so this cost applies to any requested ID once npm is prepared. This was a direct measurement without OS network denial and is not a source-bound validation record; the earlier explanation and Maven records still bind the previous lookup source.

The later [formal npm run](OFFLINE_NPM_VALIDATION.md) re-downloads the same complete DB bytes, then verifies the corrected reader and native scanner under OS network denial. Its own record binds current sources/artifacts and does not turn this earlier diagnostic RSS/time measurement into a memory bound or benchmark.

### Explanation review corrections (2026-11-18)

The earlier conflict check only hashed copies that matched the query. Removing or replacing the queried alias in one copy therefore hid conflicting content, although a canonical-ID query refused it. Four new tests cover alias removal/replacement in both DB orders; one control preserves successful lookups/local misses when only an unrelated ID conflicts. Every record now contributes its full canonical digest before query filtering, and a conflict of any matched canonical ID refuses the result independently of copy order.

Yauzl emits `end` after the declared entry count, without requiring the central directory to be exhausted. A reduced count previously produced a partial explanation or a false local miss. The reader now reads bounded ZIP/ZIP64 end metadata (at most a 65,577-byte tail plus a 56-byte ZIP64 header), checks disk/count/size/offset consistency, and requires the directory to end immediately before the end record. It sums the complete central entry header/name/extra/comment lengths returned by the real reader and requires both the final count and byte size to match. Twelve new tests cover both formats, a reduced count alone or count plus size, and early-match/late-match/missing IDs, all with updated manifest digests. Before these fixes, 16 of the 17 new cases failed; the unrelated-conflict control passed. All 64 explanation tests pass after the fixes.

The network-denied harness also replays the official Go DB with reduced ZIP/ZIP64 counts and sizes (4 refusals), proves a full-count ZIP64 conversion remains readable (1 success), and checks both orders of synthetic conflicting Go/PyPI copies (2 refusals). The converted/mutated archives and cross-ecosystem fixtures are explicitly distinguished from the unchanged official DB in the record; these explanation controls use the Node reader, not OSV-Scanner. The original Go ID/CVE/GHSA lookups, snapshot-scoped miss, 35 cache refusals, malformed ZIP, entry-budget refusal and real-scanner scan/candidate/alias controls still pass. The expanded run has 43 refusal observations, EPERM and 0 Node fetch calls. This remains a same-user macOS/Go DB validation, not proof of other native ecosystem/platform support.

## Local candidate rechecks (2026-11-18)

This section records the candidate-recheck stage before local explanations were implemented; its older machine record and source hashes are retained as historical evidence. Current explanation behavior is described above.

`suggest_fix` now uses the same candidate-reselection algorithm for online queries and offline native scans. For each offline candidate, it creates a private, versioned single-component CycloneDX SBOM and scans it with `--offline --no-resolve --all-packages --no-ignore` and only that ecosystem's DB. The native result must identify exactly the requested package/version, refer to the private SBOM, and provide the vulnerability details for every reported group. An empty/unidentified result or incomplete details fail the request rather than producing `clean`.

The candidate DB is copied and verified independently for every query. Its digest and download timestamp must match the project scan; the original acquisition time must remain within the configured age limit before and after the native query. Invalid, expired or changed DBs fail the whole tool request, including changes between the project scan and candidate check. There is no online fallback. Each candidate query runs sequentially, uses the normal scanner timeout and temporary-space limits, and consumes the existing query budgets (default 4/package and 60/call). The local native scan/copy overhead is additional to the project scan. A budget limit yields `skipped`; an explicit opt-out yields `disabled`.

`candidate_check_source: "local_database"` identifies local results. `clean` retains the established meaning of no additional fix-target advisories, with a local snapshot warning; known unfixed/informational advisories can remain. Newly detected advisories can trigger reselection or `has_known_vulnerabilities`; conflicting evidence can withhold the candidate as `conflict`. None of these states establishes the absence of newer advisories.

The [candidate-check native record](validation/offline-candidates-2026-11-18.json) records the same prepared official Go ZIP as the preceding rerun (12,939,080 bytes, SHA-256 `362a3ad67c80a9bd9333fc60d6e300c178e00741a605cd79788974fa29230784`) under OS network denial. It preserves both earlier records as historical evidence. Run the reproduction above with `--output docs/validation/offline-candidates-2026-11-18.json` to produce the expanded record.

| Case | Observed result |
|---|---|
| OS network control / Node fetch calls | EPERM / 0 |
| `scan_project` / `scan_sbom`, `golang.org/x/text` 0.3.0 | 5 vulnerability groups each |
| `suggest_fix`, same project | 0.41.0 recommended; `candidate_check: clean`, `candidate_check_source: local_database` |
| Direct native candidate controls | 0.3.0 affected; 0.41.0 has no matching records |
| Missing manifest/object, expired/future DB, truncation, same-size digest modification, invalid origin | 7 cases rejected by each of 3 tools and the candidate query: 28 refusals |
| Object collection | Orphan/interrupted download removed; selected DB and active private copy preserved |
| `explain_vulnerability` | Still unavailable offline; no fallback |

The affected-version control returns both GO and GHSA records for some of the same advisories; its record ID list is not a count of unique vulnerabilities. Native matching is demonstrated for Go on macOS with the same user, not every ecosystem/platform. Regression fixtures cover PURL/identity handling for Maven, npm (including scopes), PyPI, Go, crates.io, Packagist and NuGet; those fixtures are not complete real databases.

`src/test/osv/offlineCandidateCheck.test.ts` initially added 37 regressions: local clean/reselection/unfixed/conflict results; strict native identification and complete details; DB changes after the project scan and expiry during a query; explicit/environment opt-out, query limits, forced offline routing, unrelated expired DB isolation, bounded identities, all seven PURL mappings and cleanup. The first local-clean test failed before implementation (`disabled` instead of `clean`). The alias review correction below adds another 6 local cases, bringing that file to 43. The existing 44 offline cases retain their cache/collection controls; the former automatic-disable assertion now verifies the explicit opt-out.

The combined runner/API/tool/server regression set passed **638 tests across 34 files**, including 43 local-candidate cases, 31 online-candidate cases and 44 existing offline cases. Type checking, build and harness syntax checks passed. The native record binds their JSON report digest and case lists alongside the source hashes.

### Alias review correction (2026-11-18)

The first implementation updated its known-ID set while walking each query response. If a new advisory appeared as both a GO and GHSA record, the second record incorrectly looked like a conflict with an already known target. It could also lose the second record's fixed-version/range evidence, making reselection depend on record order. The corrected common algorithm snapshots the known-ID set before processing each query's records. All new records contribute their complete fix/range evidence; their IDs become known for subsequent queries. Initial targets and targets learned in earlier queries still produce `conflict` when a supposedly fixed candidate is reported affected.

Six local regressions cover both orders of the unfixed alias pair, both orders with different fixed boundaries (1.6.0 and 1.7.0), an initially known alias and an advisory learned in an earlier query. Before the fix, 3 failed and 3 passed as controls; after the fix, all 6 passed. Four online regressions verify the same unfixed/range-preservation behavior in both orders through the shared algorithm. Alias records are not discarded: both IDs and all affected ranges are retained.

The native harness now also generates four small synthetic Go OSV ZIPs with [offline-alias-fixtures.mjs](../scripts/offline-alias-fixtures.mjs) and runs the real OSV-Scanner on `example.com/lib` 1.0.0 under the same OS network denial. These fixtures are independent of the complete official Go DB above and are explicitly marked `synthetic-Go-OSV-database-real-scanner` in the record. Each control records its generated ZIP SHA-256, actual first-candidate record IDs, expected/actual recommendation and status, and selected DB metadata. Fixture preparation uses injected local bytes, not a remote download.

| Synthetic native control | Observed result |
|---|---|
| Single new advisory without a fix | 1.5.0 retained, `has_known_vulnerabilities` |
| Same new advisory as GO/GHSA aliases | 1.5.0 retained, `has_known_vulnerabilities`; both record IDs preserved |
| GO/GHSA records with fixed boundaries 1.6.0 / 1.7.0 | 1.7.0 selected, `clean` |
| Alias already known from the initial scan, with conflicting range evidence | Recommendation withheld, `conflict` |

The complete official Go DB still detects the original vulnerable project and rechecks 0.41.0 as `clean`; all 28 invalid-DB refusals and collection controls still pass. The final expanded run records EPERM and 0 Node fetch calls. It establishes same-user native Go behavior on macOS with both official and synthetic databases; it does not establish native matching for every ecosystem or platform.

## Pre-candidate-check native observation (2026-11-18)

Rebuilt the current source based on `dc3d9bb`, including the object collector added in `67c405c`, and ran the expanded harness under macOS OS-level network denial. The official Go database was prepared separately with the real `cache` CLI before denying network access. It was **12,939,080 bytes**, SHA-256 `362a3ad67c80a9bd9333fc60d6e300c178e00741a605cd79788974fa29230784`, downloaded at `2026-11-18T04:00:02.348Z`.

| Case | Observed result |
|---|---|
| OS network control / Node fetch calls | EPERM / 0 |
| Object collection before local ZIP replay | Unreferenced object and interrupted `.download-*` removed; selected DB retained |
| Selected DB and pre-existing private snapshot after collection | Both SHA-256 digests unchanged |
| `scan_project`, `golang.org/x/text` 0.3.0 | 5 vulnerabilities |
| `suggest_fix`, same project | 0.41.0 recommended; candidate check disabled, with explicit offline note |
| `scan_sbom`, same Go package | 5 vulnerabilities |
| Missing manifest, missing object, expired, future-dated, truncated, same-length digest modification, invalid origin | All 7 rejected by each of the 3 tools: 21 refusals, all `scan_failed` cache errors |
| `explain_vulnerability` | Offline-unavailable error; no API fallback |

The [2026-11-18 native record](validation/offline-2026-11-18.json) binds the current source and harness hashes, Node/scanner images, database manifest, collection observations and regression summary. All three positive tool results include the same selected offline database metadata. The digest-modification case changes one byte of the full ZIP without changing its length, separately from the truncated-file case. Refusals must identify the cache failure rather than an unrelated tool error.

The collection control makes **one injected local replay request**, verifies that collection has already completed before serving that stream, and retains the original selected digest and acquisition timestamp. It confirms the collector's filesystem behavior using a real official ZIP, not a new remote generation or a concurrent cross-process refresh. Repeated generations, failed refreshes, unknown entries and update-lock contention remain covered by the unit regressions. Native execution is still limited to Go, macOS and the same user; this run does not establish Maven, other ecosystems or other platforms.

The relevant product regressions passed: **591 tests across 33 files**, including **44 offline cases** and all 3 collection regressions. Type checking, build and harness syntax checks passed. The older record below remains unchanged as historical evidence.

## Native observation (2026-11-16)

The official Go ZIP was 12,927,125 bytes, SHA-256 `ec23ddc864d60acd259bf9f0c6b7258206de5cfe6231e66256167b76a88eaaeb`. Its bytes were fetched on the connected preparation step, then read from verified private copies with network access denied. The application uses the native 2.7.0 `osv-scalibr/<ecosystem>/all.zip` layout inside those private snapshots; its managed persistent object layout is separate from the scanner's own cache.

| Case | Observed result |
|---|---|
| OS network control | EPERM |
| Node fetch calls during offline operations | 0 |
| `scan_project`, `golang.org/x/text` 0.3.0 | 5 vulnerabilities |
| `suggest_fix`, same project | 0.41.0 recommended; candidate check disabled with offline explanation |
| `scan_sbom`, same Go package | 5 vulnerabilities |
| `explain_vulnerability` | Offline-unavailable error; no API fallback |
| Missing, expired and corrupt DB caches | All rejected, never successful empty scans |

The machine-readable [native record](validation/offline-2026-11-16.json) binds the runtime, scanner image, downloaded DB, source hashes and observations. Public DB contents change over time: newly prepared DBs may yield different counts or recommendations, which should be evaluated against their recorded digests and download timestamps.

## Regression scope

`src/test/osv/offline.test.ts` covers strict mode/age settings; full offline flags in every scanner mode; API and automatic-download refusal; immutable object publication and private-copy verification; missing, changed, truncated, expired, future-dated, duplicate and invalid-origin evidence; symlink rejection; partial HTTP response refusal; updater serialization; manifest preservation on refresh failure; selected-ecosystem isolation; spoofed output metadata; VCS refusal; and explicit candidate-check suppression. These unit tests use small transport fixtures, not a full vulnerability database. Native ZIP parsing and matching are established separately with the complete official Go database.

Online runner/API/tool/server regressions were run alongside these cases: the initial run had **588 passed across 33 files**, including **41 offline cases**; the current 2026-11-18 run has **591 passed across 33 files**, including **44 offline cases** after adding collection regressions. Type checking and the build passed. Produce the JSON test report supplied to the harness with:

```bash
npx vitest run src/test/osv src/test/tools src/test/server \
  src/test/utils/permissionCheck.test.ts --maxWorkers=1 \
  --reporter=json --outputFile=/absolute/product-regressions.json
```

`scan_java_project` and Java archive scans use the shared offline runner and have argument/cache regressions; a complete Maven database was not downloaded for this native Go validation. Cached timestamps establish time since download, not a guarantee that upstream records are exhaustive. The manifest is operator-trusted configuration and its digest is an integrity check, not an independent signature.

## Object collection (2026-11-16)

Refreshes previously never removed DB objects, so the default 168-hour refresh cycle would eventually exhaust the 128-object/2 GiB cache limit and make every later refresh fail. A refresh now removes, under the update lock and before downloading, the objects that the selected manifest no longer references and interrupted `.download-*` files. The selected generation remains readable for running scans. Three regressions cover six consecutive refreshes (always the selected plus previous generation), collection of a failed partial run's object and an interrupted download, and preservation and rejection of unknown entries. The first two failed before the change and the third is a control. The product regression set above now has **591 passed across 33 files**, including **44 offline cases**.

The original native record predates collection and binds its own source hashes. The separate 2026-11-18 record above now covers the current collector and fresh complete Go database under network denial; the original record has not been overwritten or rebound to changed sources.

## Interrupted cache update recovery (2026-11-25)

The updater takes a nonblocking OS file lock on the permanent `.update.guard` in the cache root. It keeps the lock through publication and cleanup. The OS releases it on updater termination. While holding it, the updater reserves the `update.lock` name as a directory so earlier versions cannot take their exclusive-create lock. An empty directory can be reused after interruption. A regular file left by an earlier version or a nonempty directory blocks the update and is preserved. The operator should keep the cache on a local filesystem and keep the guard file in place.

The [CLI regression](../src/test/osv/offlineCacheRecovery.test.ts) starts the built `cache` command in a separate process and serves a small ZIP from a controlled local transport. It interrupts updates with a partial download on disk, immediately before renaming a complete staged manifest, and immediately after renaming the manifest but before the command returns. Before terminating each writer, a second CLI process is refused before calling the transport, and the older exclusive-create lock protocol is refused too. After `SIGKILL`, the selected manifest is byte-for-byte identical to the one visible immediately before termination. The original ZIP remains readable in both pre-publication cases, and the newly published ZIP remains readable in the post-publication case. The next invocation publishes the requested generation from that state, clears interrupted staging entries, and retains the ZIP selected at interruption together with the newly downloaded ZIP. The two pre-publication cases reproduced the stranded lock on the previous code. A regular legacy lock and a nonempty lock directory are checked separately.

The three CLI cases and 53 offline unit cases passed on Linux arm64 with Node 24.18.0 in a container with networking disabled. The macOS arm64 product run with Node 26.12.1 included these cases and passed 3,236 tests across 113 files, with 1,378 tests skipped by their existing conditions. Type checking and the build passed. The ZIPs are test fixtures. The test interrupts the updater process while the filesystem remains available. Windows uses a Win32 byte-range lock. At `695a7f8`, the native file boundary CI job passed on Windows Server 2025 x64 with Node 22.23.5 and 26.13.1 (GitHub Actions run 45537081083). On each, the three CLI cases and four lock tests passed, and the symbolic-link lock test was skipped because creating links there needs a privilege. Node terminates the process on Windows when asked for `SIGKILL`. The 53 offline unit cases were not run on Windows. [Win32 LockFile](https://learn.microsoft.com/windows/win32/api/fileapi/nf-fileapi-lockfile)

```bash
npm test -- src/test/osv/offlineCacheRecovery.test.ts src/test/osv/offline.test.ts --maxWorkers=1
```

## Scan snapshot cleanup after SIGKILL (2026-12-05)

The published v0.27.3 package ran on macOS arm64 with Node 26.12.1 and on Debian 12 arm64 with Node 24.18.0. Both runs used the same official Maven ZIP and denied IPv4 and IPv6 sockets at the OS level. The Linux scratch path was on a Docker volume, and the macOS scratch path was on the host temporary filesystem. [Machine record](validation/scan-sigkill-recovery-v0.27.3-2026-12-05.json)

The harness started a separate MCP process for `scan_project` and `scan_sbom` and sent `SIGKILL` after the scanner stand-in signaled it had started. Both requests had already verified and copied the official ZIP into their private snapshot. The stand-in let the harness stop the server at a reproducible point. It confirmed that the child could still execute after its parent died, then exited when the harness released it.

| Check | macOS arm64 and Linux arm64 |
|---|---:|
| Temporary directories left by the two interrupted scans | 4 |
| Logical file size left by the two scans | 21,173,433 B |
| Allocated file blocks left by the two scans | 21,184,512 B (20.20 MiB) |
| Directories removed at immediate restart | 0 |
| Directories removed at restart with mtime set 23 h 59 min in the past | 0 |
| Directories removed at restart with mtime set 24 h 1 min in the past | 4 |
| Snapshot file bytes left after removal | 0 |

The harness simulated age by changing only the directory mtime. Moving the mtime past 24 hours while the server was running left the files in place until the next startup. A matching symlink and its target, a matching regular file, and a directory with a wrong suffix survived cleanup. An old control directory served as a startup cleanup completion witness at every restart. The allocated file byte measurement is the sum of `stat.blocks × 512` for the four files.

The December 7 review repeated both platforms with the newer official Maven ZIP and recorded 21,192,704 allocated file bytes before recovery. The harness now checks the preserved controls' types, contents and symlink destination, waits for started servers to exit during teardown, and lets the scanner stand-in exit if its scratch directory disappears. A separate startup-failure control verified that an early server exit failed promptly and left the dedicated scratch directory empty. The review runs are stored under `review` in the machine record.

### Reproduce snapshot recovery

Install the published npm package on the target platform. Keep `application.tgz` next to `consumer/`, with the installed app under `consumer/node_modules`, and prepare an official Maven-only cache. The harness supplies a POM, a CycloneDX SBOM and its scanner stand-in. Use a new report path.

```bash
sandbox-exec -p '(version 1)(allow default)(deny network*)' \
  node scripts/validate-scan-sigkill-recovery.mjs \
  /absolute/kit/consumer /absolute/kit/database /absolute/reports/macos.json
```

For Linux, copy the script into the kit and prepare separate, writable scratch and report directories owned by UID 1000. Use a disk-backed volume for `/scratch` when measuring disk allocation. The prepared kit can stay read-only. Pull the pinned Debian image before disconnecting. [Package CI smoke test](OFFLINE_PACKAGE_VALIDATION.md#ci-smoke-test-with-a-synthetic-db)

```bash
docker run --rm --pull never --network none --read-only --user 1000:1000 \
  --cap-drop ALL --security-opt no-new-privileges \
  --security-opt seccomp=scripts/offline-package-linux-seccomp.json --env TMPDIR=/scratch \
  --mount type=bind,src=/absolute/kit,dst=/kit,readonly \
  --mount type=bind,src=/absolute/scratch,dst=/scratch \
  --mount type=bind,src=/absolute/reports,dst=/reports \
  --entrypoint /usr/local/bin/node \
  node:24.18.0-bookworm-slim@sha256:6f7b03f7c2c8e2e784dcf9295400527b9b1270fd37b7e9a7285cf83b6951452d \
  /kit/validate-scan-sigkill-recovery.mjs /kit/consumer /kit/database /reports/linux.json
```

The existing process-cleanup and shutdown tests passed all nine cases. This experiment exercised actual `SIGKILL` of the MCP server and used a scanner stand-in. The controls used simulated mtime and immediate restarts.

## Follow-up features

- Commit-level matching, if supported by an independently selected native implementation.
- Additional native ecosystem/platform fixtures beyond the recorded Go/Maven/npm cases, and cache storage administration.
