import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { withScanCapacity } from "../../osv/runner.js";
import { handleScanJavaArtifact } from "../../tools/scanJavaArtifact.js";
import { handleScanJavaProject } from "../../tools/scanJavaProject.js";
import { handleScanProject } from "../../tools/scanProject.js";
import { handleScanSbom } from "../../tools/scanSbom.js";
import { handleSuggestFix } from "../../tools/suggestFix.js";
import type { ToolResult } from "../../tools/toolResult.js";

const limit = { maxConcurrentScans: 1 };
const errorKind = (result: ToolResult) => JSON.parse(result.content[0]!.text).error?.kind;

it.each<[string, (input: string) => Promise<ToolResult>, string]>([
  ["scan_project", input => handleScanProject({ project_path: input }, limit), "project_not_found"],
  ["scan_java_project", input => handleScanJavaProject({ project_path: input }, limit), "project_not_found"],
  ["suggest_fix", input => handleSuggestFix({ project_path: input }, limit), "project_not_found"],
  ["scan_java_artifact", input => handleScanJavaArtifact({ artifact_path: input }, limit), "project_not_found"],
  ["scan_sbom", input => handleScanSbom({ sbom_path: input }, limit), "sbom_not_found"],
])("%s rejects a full scan slot before probing its input", async (_tool, scan, missingKind) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "osv-capacity-test-"));
  try {
    const missing = path.join(dir, "missing");
    await withScanCapacity(limit, async () => {
      expect(errorKind(await scan(missing))).toBe("too_many_concurrent_scans");
    });
    expect(errorKind(await scan(missing))).toBe(missingKind);
    // A failed preprocessing attempt also releases the slot.
    expect(errorKind(await scan(missing))).toBe(missingKind);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
