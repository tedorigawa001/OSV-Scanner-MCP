/**
 * スキャン対象のスナップショット: osv-scannerには元のファイルを渡さず、安全に1回だけ読んだ内容を
 * 専用の一時ディレクトリ(所有者のみアクセス可、終了時に削除)へコピーしてスキャンする。
 *
 * - 検査(境界・親POMの検証)はコピーの内容に対して行うため、検査とosv-scannerの読み込みの間に
 *   元のファイルを差し替えても結果に影響しない
 * - 親POMは元の配置をスナップショット内に再現してコピーする。osv-scannerが相対パスで親をたどっても、
 *   見つかるのは検証してコピーしたファイルだけになる(解析が多少ずれても範囲外は読まれず、
 *   最悪でも親が見つからないだけ)
 * - `..`を重ねた参照でスナップショットの外(本物のファイルシステム)に出る親POMは除外する
 * - コピーの合計サイズに上限を設ける
 * - サーバーがシグナル等で終了しても残さないよう、作成直後に後始末の対象へ登録する(processCleanup.ts)
 */

import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ScanToolError } from "../errors.js";
import type { ManifestTarget } from "./manifestFormats.js";
import { decodePomBytes, parentRelativePath, removeRepositoryDeclarations } from "./pomParent.js";
import { SNAPSHOT_DIR_PREFIX, trackTempDir } from "./processCleanup.js";
import { isInsideDir } from "./projectWalk.js";
import { capitalizeReason, copyRegularFile, type SafeReadError } from "./safeRead.js";

const DEFAULT_MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_POM_BYTES = 10 * 1024 * 1024;
const MAX_PARENT_DEPTH = 10;

export interface SnapshotSkip {
  /** 元のファイルの絶対パス */
  path: string;
  reason: string;
  /**
   * outside_allowed_root: 親POMの連鎖が許可ルートの外・スナップショットの外を参照(許可ルート設定時) /
   * unreadable: 安全に読めない・解釈できない、または許可ルート未設定時にスナップショットの外を参照
   */
  kind: "outside_allowed_root" | "unreadable";
}

/** スキャンはするが、親や推移的依存が欠ける可能性があるpom.xml */
export interface SnapshotIncomplete {
  /** 元のpom.xmlの絶対パス */
  path: string;
  reason: string;
}

export class ScanSnapshot {
  private readonly copied = new Map<string, { path: string; bytes: number }>();
  private readonly copiedPaths = new Map<string, number>();
  private readonly parentCache = new Map<string, string | null | undefined>();
  /** コピーしたPOMから取り除いたリポジトリの宣言の数。undefinedは解釈できず、取り除けなかったPOM */
  private readonly removedRepositories = new Map<string, number | undefined>();
  /** 再現した配置のルートごとのディレクトリ → 元のルート("/"等) */
  private readonly mirroredRoots = new Map<string, string>();
  private used = 0;
  private generated = 0;

  private constructor(
    readonly dir: string,
    private readonly maxTotalBytes: number,
    private readonly untrack: () => void,
  ) {}

  static async create(maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES): Promise<ScanSnapshot> {
    const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), SNAPSHOT_DIR_PREFIX));
    // mkdtempの完了から登録までの間にシグナルの処理は割り込まない(同じ同期処理内で登録する)
    return new ScanSnapshot(dir, maxTotalBytes, trackTempDir(dir));
  }

  /** 再現した配置のルート(実際のファイルシステムの"/"に相当) */
  get treeRoot(): string {
    return path.join(this.dir, "tree");
  }

  /** 元の絶対パスに対応する、スナップショット内のパス */
  mirror(absolute: string): string {
    const { root } = path.parse(absolute);
    const mirroredRoot = path.join(this.treeRoot, root.replace(/[^A-Za-z0-9]/g, "_"));
    this.mirroredRoots.set(mirroredRoot, root);
    return path.join(mirroredRoot, path.relative(root, absolute));
  }

  /**
   * スキャナーのメッセージ(stderr等)に含まれるコピーのパスを元のパスに戻す。
   * 生成したコピー(requirements.txt)など元のファイルが無いものは一時ディレクトリと分かる表記にする
   */
  restorePaths(text: string): string {
    let restored = text;
    for (const [mirroredRoot, root] of this.mirroredRoots) restored = restored.split(mirroredRoot + path.sep).join(root);
    return restored.split(this.dir).join("<temporary copy>");
  }

  /** スキャナーのエラーに一時ディレクトリのパスを出さない(応答のパスは常に元のファイルを指す) */
  async guard<T>(scan: () => Promise<T>): Promise<T> {
    try {
      return await scan();
    } catch (error) {
      if (!(error instanceof ScanToolError)) throw error;
      throw new ScanToolError(
        error.kind,
        this.restorePaths(error.message),
        error.detail === undefined ? undefined : this.restorePaths(error.detail),
      );
    }
  }

  /** 元のファイルを安全にコピーする。同じファイルは1回だけコピーする */
  async copy(absolute: string, boundary: string | undefined, maxBytes = Infinity): Promise<{ ok: true; path: string } | SafeReadError> {
    const existing = this.copied.get(absolute);
    if (existing !== undefined) {
      if (existing.bytes > maxBytes) return { ok: false, failure: "too_large", message: "the file exceeds the size limit" };
      return { ok: true, path: existing.path };
    }
    const remaining = this.maxTotalBytes - this.used;
    const dest = this.mirror(absolute);
    await mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
    const result = await copyRegularFile(absolute, dest, { maxBytes: Math.min(maxBytes, remaining), boundary });
    if (!result.ok) {
      if (result.failure === "too_large" && remaining < maxBytes) {
        throw new ScanToolError(
          "scan_input_too_large",
          `The scan was stopped because the total size of the files to scan exceeds the limit (${this.maxTotalBytes} bytes). Narrow the target and try again`,
        );
      }
      return result;
    }
    this.used += result.bytes;
    this.copied.set(absolute, { path: dest, bytes: result.bytes });
    this.copiedPaths.set(dest, result.bytes);
    return { ok: true, path: dest };
  }

  /**
   * POMをコピーし、コピーからリポジトリの宣言を取り除く(removeRepositoryDeclarationsの注記)。
   * 解釈できないPOMはコピーに宣言が残りうるため、呼び出し側で除外する(repositories: undefined)
   */
  async copyPom(absolute: string, boundary: string | undefined): Promise<({ ok: true; path: string; repositories: number | undefined }) | SafeReadError> {
    const copied = await this.copy(absolute, boundary, MAX_POM_BYTES);
    if (!copied.ok) return copied;
    if (!this.removedRepositories.has(copied.path)) {
      const xml = decodePomBytes(await readFile(copied.path));
      const stripped = xml === null ? undefined : removeRepositoryDeclarations(xml);
      if (stripped !== undefined && stripped.removed > 0) await writeFile(copied.path, stripped.xml, { mode: 0o600 });
      this.removedRepositories.set(copied.path, stripped?.removed);
    }
    return { ...copied, repositories: this.removedRepositories.get(copied.path) };
  }

  /** Original bytes of a completed private copy, before any format-specific rewrite. */
  copiedBytes(copyPath: string): number | undefined {
    return this.copiedPaths.get(copyPath);
  }

  /** A generic manifest copy has no proof that repository declarations were stripped. */
  hasVerifiedPom(copyPath: string): boolean {
    return this.removedRepositories.get(copyPath) !== undefined;
  }

  /** 本サーバーが生成した内容(requirements.txtの正規化コピー等)を書く */
  async writeGenerated(content: string): Promise<string> {
    const dir = path.join(this.dir, "generated");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `${this.generated++}.txt`);
    await writeFile(file, content, { mode: 0o600, flag: "wx" });
    return file;
  }

  /** コピー済みのpom.xmlの親参照(同じファイルは1回だけ解析する) */
  async parentOf(copyPath: string): Promise<string | null | undefined> {
    if (this.parentCache.has(copyPath)) return this.parentCache.get(copyPath);
    const xml = decodePomBytes(await readFile(copyPath));
    const relativePath = xml === null ? undefined : parentRelativePath(xml);
    this.parentCache.set(copyPath, relativePath);
    return relativePath;
  }

  async cleanup(): Promise<void> {
    await rm(this.dir, { recursive: true, force: true });
    this.untrack();
  }
}

const UNPARSEABLE =
  "The parent POM reference cannot be interpreted with certainty (duplicate parent elements, CDATA, DOCTYPE, property references, an encoding other than UTF-8, and so on), " +
  "so its parent chain could not be confirmed to stay inside the snapshot and the file was excluded from the scan";

interface PomContext {
  projectDir: string;
  allowedRootReal: string | undefined;
}

/**
 * Mavenのリモート解決を無効にしたことの警告(dependency_resolution.warning)。
 * 解決しない設定(OSV_MCP_NO_REMOTE_RESOLUTION・オフライン)と同じく応答の先頭付近で伝え、
 * POMごとのcoverageの理由にはしない(設定によってcoverage.completeが食い違わないように)
 */
export const MAVEN_RESOLUTION_WARNING =
  "Maven remote resolution is disabled to restrict repository access. Dependencies that require remote parent POMs, imported BOMs, or transitive resolution may be missing from the results";

/**
 * pom.xmlと親POMの連鎖をスナップショットへコピーする。
 * 連鎖がスナップショットの外を参照するか解釈できない場合は除外する。許可ルート設定時は元の参照先も制限する。
 * 存在する親POMを再現できなかった場合(サイズ超過・通常のファイルでない等)はスキャンを続けるが、
 * 親から継承する依存が欠ける可能性があるためincompleteに理由を返す(黙って成功扱いにしない)。
 */
async function snapshotPom(
  snapshot: ScanSnapshot,
  pomPath: string,
  context: PomContext,
): Promise<{ ok: true; path: string; incomplete?: string } | { ok: false; reason: string; kind: SnapshotSkip["kind"] }> {
  const copied = await snapshot.copyPom(pomPath, context.projectDir);
  if (!copied.ok) return { ok: false, reason: capitalizeReason(copied.message), kind: "unreadable" };
  if (copied.repositories === undefined) return { ok: false, reason: UNPARSEABLE, kind: "unreadable" };
  const done = () => ({ ok: true as const, path: copied.path });
  const partial = (reason: string) => ({ ...done(), incomplete: reason });
  let current = pomPath;
  let currentCopy = copied.path;

  for (let depth = 0; depth < MAX_PARENT_DEPTH; depth++) {
    const relativePath = await snapshot.parentOf(currentCopy);
    if (relativePath === null || relativePath === "") return done();
    if (relativePath === undefined) {
      return { ok: false, reason: UNPARSEABLE, kind: "unreadable" };
    }

    // Goのfilepath.Joinと同じ規則で結合する(絶対パスも連結し、..はルートで止まる)
    const inCopy = path.join(path.dirname(currentCopy), relativePath);
    if (!isInsideDir(snapshot.treeRoot, inCopy)) {
      // ..を重ねるとスナップショットの外(本物のファイルシステム)に届くため、コピーではなく元のファイルが読まれる
      return { ok: false, reason: `The parent POM reference (relativePath: ${relativePath}) leads outside the scan scope, so the file was excluded from the scan`, kind: escapeKind(context) };
    }
    let candidate = path.join(path.dirname(current), relativePath);
    try {
      if ((await stat(candidate)).isDirectory()) candidate = path.join(candidate, "pom.xml");
    } catch (error) {
      // 参照先が無い: 元の配置でもosv-scannerは親を読まないため、欠落ではない
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return done();
      return partial(`The parent POM (relativePath: ${relativePath}) could not be checked, so the file was scanned without it. Dependencies inherited from the parent may be missing from the results`);
    }
    const parent = await snapshot.copyPom(candidate, context.allowedRootReal);
    if (!parent.ok) {
      if (parent.failure === "outside") {
        return {
          ok: false,
          reason:
            `The parent POM (relativePath: ${relativePath}) is outside the allowed root (OSV_MCP_ALLOWED_ROOT), so the file was excluded from the scan ` +
            "(osv-scanner does not read a parent whose GAV does not match, but files outside the boundary are excluded without checking)",
          kind: "outside_allowed_root",
        };
      }
      if (parent.failure === "changed") return { ok: false, reason: `Parent POM: ${parent.message}`, kind: "unreadable" };
      // 読めない・通常のファイルでない・サイズ超過等: コピーしないため、osv-scannerも読まない
      return partial(
        `The parent POM (relativePath: ${relativePath}) cannot be read (${parent.message}), so the file was scanned without it. ` +
          "Dependencies inherited from the parent may be missing from the results (a parent whose GAV does not match is not read anyway)",
      );
    }
    if (parent.repositories === undefined) return { ok: false, reason: `Parent POM: ${UNPARSEABLE}`, kind: "unreadable" };
    current = candidate;
    currentCopy = parent.path;
  }
  return { ok: false, reason: `The parent POM chain exceeds the limit (${MAX_PARENT_DEPTH} levels)`, kind: "unreadable" };
}

/**
 * スナップショットの外に出る参照の除外の種類。許可ルート未設定時は「許可ルートの外」ではないため、
 * 全件が除外されたときのエラーをpath_outside_allowed_rootではなくno_manifest_foundにする
 */
function escapeKind(context: PomContext): SnapshotSkip["kind"] {
  return context.allowedRootReal !== undefined ? "outside_allowed_root" : "unreadable";
}

async function resolveSnapshotPath(candidate: string): Promise<string | null> {
  try {
    return await realpath(candidate);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

/** Check the final scanner-visible graph, independently of the now-mutable source files. */
async function validateCopiedPom(snapshot: ScanSnapshot, copyPath: string, context: PomContext): Promise<Omit<SnapshotSkip, "path"> | null> {
  let current = copyPath;
  for (let depth = 0; depth < MAX_PARENT_DEPTH; depth++) {
    const relativePath = await snapshot.parentOf(current);
    if (relativePath === null || relativePath === "") return null;
    if (relativePath === undefined) return { reason: UNPARSEABLE, kind: "unreadable" };
    let parent = path.join(path.dirname(current), relativePath);
    if (!isInsideDir(snapshot.treeRoot, parent)) {
      return { reason: "The copied parent POM chain leads outside the scan scope, so the file was excluded from the scan", kind: escapeKind(context) };
    }
    if (snapshot.copiedBytes(parent) === undefined) {
      // Track filesystem aliases too, such as alternate casing on macOS or Windows.
      try {
        const actual = await resolveSnapshotPath(parent);
        if (actual === null) return null;
        const resolved = (await stat(actual)).isDirectory()
          ? await resolveSnapshotPath(path.join(actual, "pom.xml")) : actual;
        if (resolved === null) return null;
        parent = resolved;
      } catch {
        return { reason: "The copied parent POM path could not be verified, so the file was excluded from the scan", kind: "unreadable" };
      }
      if (!isInsideDir(snapshot.treeRoot, parent)) {
        return { reason: "The copied parent POM chain leads outside the scan scope, so the file was excluded from the scan", kind: escapeKind(context) };
      }
    }
    const bytes = snapshot.copiedBytes(parent);
    if (bytes !== undefined && bytes > MAX_POM_BYTES) {
      return { reason: "The copied parent POM exceeds the size limit (10 MiB), so the file was excluded from the scan", kind: "unreadable" };
    }
    if (!snapshot.hasVerifiedPom(parent)) {
      return { reason: "The copied parent POM did not pass repository declaration verification, so the file was excluded from the scan", kind: "unreadable" };
    }
    current = parent;
  }
  return { reason: `The parent POM chain exceeds the limit (${MAX_PARENT_DEPTH} levels)`, kind: "unreadable" };
}

/**
 * 検出済みのマニフェストをスナップショットへコピーし、osv-scannerに渡す対象(コピー)を返す。
 * コピーできない・除外すべきものはskippedに、親POMを再現できずスキャンしたものはincompleteに理由付きで返す。
 */
export async function snapshotManifests(
  snapshot: ScanSnapshot,
  targets: readonly ManifestTarget[],
  context: PomContext,
): Promise<{ targets: ManifestTarget[]; skipped: SnapshotSkip[]; incomplete: SnapshotIncomplete[] }> {
  const copies: ManifestTarget[] = [];
  const copiedPoms: { original: string; copy: string }[] = [];
  const skipped: SnapshotSkip[] = [];
  const incomplete: SnapshotIncomplete[] = [];
  for (const target of targets) {
    if (target.format === "pom.xml") {
      const result = await snapshotPom(snapshot, target.path, context);
      if (result.ok) {
        copies.push({ path: result.path, format: target.format });
        copiedPoms.push({ original: target.path, copy: result.path });
        if (result.incomplete !== undefined) incomplete.push({ path: target.path, reason: result.incomplete });
      } else {
        skipped.push({ path: target.path, reason: result.reason, kind: result.kind });
      }
      continue;
    }
    const result = await snapshot.copy(target.path, context.projectDir);
    if (result.ok) copies.push({ path: result.path, format: target.format });
    else skipped.push({ path: target.path, reason: capitalizeReason(result.message), kind: "unreadable" });
  }
  // A later target may populate a parent path that was absent during an earlier check.
  const rejectedCopies = new Set<string>();
  const rejectedOriginals = new Set<string>();
  for (const { original, copy } of copiedPoms) {
    const failure = await validateCopiedPom(snapshot, copy, context);
    if (failure === null) continue;
    skipped.push({ path: original, ...failure });
    rejectedCopies.add(copy);
    rejectedOriginals.add(original);
  }
  return {
    targets: copies.filter((target) => !rejectedCopies.has(target.path)),
    skipped,
    incomplete: incomplete.filter((item) => !rejectedOriginals.has(item.path)),
  };
}
