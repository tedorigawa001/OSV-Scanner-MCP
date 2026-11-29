/**
 * スキャン対象ファイルの安全な読み込み(検査と読み込みの不一致を起こさないための共通部品)。
 *
 * - `O_NOFOLLOW`で開き、末尾がシンボリックリンクに差し替えられたファイルを読まない
 * - `O_NONBLOCK`で開き、名前付きパイプ(FIFO)等で処理が止まらないようにする。開いた実体を
 *   `fstat`し、通常のファイル以外は読まない
 * - サイズの上限付きで読む
 * - 読み終えた後、パスを解決し直して境界の内側にあることと、開いた実体と同じファイル
 *   (デバイス番号・inodeが一致)であることを確認する。途中のディレクトリをシンボリックリンクに
 *   差し替えて範囲外を読ませ、確認前に戻す、といった差し替えを検出する
 *
 * 呼び出し側は読んだ内容(またはそのコピー)だけを使い、元のパスを他のプロセスに渡さない。
 * (ハードリンクはパスとしては境界の内側にあるため区別しない)
 */

import { constants, type Stats } from "node:fs";
import { open, realpath, rm, stat, type FileHandle } from "node:fs/promises";
import { isAccessDenied, isInsideDir } from "./projectWalk.js";
import { openedFilePath } from "./openedFilePath.js";

export type SafeReadFailure = "not_found" | "denied" | "not_regular" | "too_large" | "outside" | "changed";

export interface SafeReadError {
  ok: false;
  failure: SafeReadFailure;
  message: string;
}

export type SafeReadResult = { ok: true; bytes: Buffer } | SafeReadError;

export interface SafeReadOptions {
  maxBytes: number;
  /** 解決済みの絶対パス。指定時、読んだファイルがこの配下になければ失敗 */
  boundary?: string;
}

const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);

const MESSAGES: Record<SafeReadFailure, string> = {
  not_found: "the file cannot be opened",
  denied: "reading or opened-file verification is not allowed by the Node permission model (--allow-fs-read; macOS/Windows also need --allow-addons)",
  not_regular: "not a regular file (named pipe, device, and so on)",
  too_large: "the file exceeds the size limit",
  outside: "the file is outside the scan scope",
  changed: "the file was replaced while it was being checked",
};

/** 単独の理由として示すときに先頭を大文字にする(MESSAGESは文中に埋め込めるよう小文字で始まる) */
export function capitalizeReason(message: string): string {
  return message.charAt(0).toUpperCase() + message.slice(1);
}

function failure(kind: SafeReadFailure): SafeReadError {
  return { ok: false, failure: kind, message: MESSAGES[kind] };
}

/**
 * 読み終えた後の確認: パスを解決し直し、境界の内側で、開いた実体と同じファイルか。
 * 問題が無ければnull、あれば失敗の種類を返す。
 */
export async function verifyOpenedFile(
  filePath: string,
  opened: Pick<Stats, "dev" | "ino">,
  boundary: string | undefined,
  handle?: Pick<FileHandle, "fd">,
): Promise<SafeReadFailure | null> {
  let resolved: string;
  let current: Stats;
  try {
    if (boundary !== undefined) {
      // A realpath string and a later stat can describe different ancestor
      // states. Check the still-open object using its kernel-provided path.
      if (handle === undefined) return "changed";
      const actual = await openedFilePath(handle.fd);
      if (!isInsideDir(boundary, actual)) return "outside";
    }
    resolved = await realpath(filePath);
    current = await stat(resolved);
  } catch (error) {
    return isAccessDenied(error) || (error as NodeJS.ErrnoException).code === "ERR_DLOPEN_DISABLED" ? "denied" : "changed";
  }
  if (current.dev !== opened.dev || current.ino !== opened.ino) return "changed";
  if (boundary !== undefined && !isInsideDir(boundary, resolved)) return "outside";
  return null;
}

/**
 * 通常のファイルを上限付きで安全にdestへコピーする(大きなJAR/WAR向けに全体をメモリに載せない)。
 * destは新規作成(既存なら失敗)・所有者のみ読み書き可。失敗時はこの呼出しが作成したdestだけを削除する。
 * 成功時はコピーしたバイト数を返す。
 */
export async function copyRegularFile(
  filePath: string,
  dest: string,
  options: SafeReadOptions,
): Promise<{ ok: true; bytes: number } | SafeReadError> {
  let source;
  try {
    source = await open(filePath, OPEN_FLAGS);
  } catch (error) {
    return failure(isAccessDenied(error) ? "denied" : "not_found");
  }
  let total = 0;
  let created = false;
  let result: SafeReadFailure | null = null;
  try {
    const info = await source.stat();
    if (!info.isFile()) result = "not_regular";
    else if (info.size > options.maxBytes) result = "too_large";
    else {
      const target = await open(dest, "wx", 0o600);
      created = true;
      try {
        const chunk = Buffer.alloc(1024 * 1024);
        while (true) {
          const { bytesRead } = await source.read(chunk, 0, chunk.length, null);
          if (bytesRead === 0) break;
          total += bytesRead;
          if (total > options.maxBytes) {
            result = "too_large";
            break;
          }
          // writeは要求より少ないバイト数で戻りうるため、チャンクを書き切るまで繰り返す
          for (let written = 0; written < bytesRead; ) {
            const { bytesWritten } = await target.write(chunk, written, bytesRead - written);
            if (bytesWritten <= 0) throw new Error("short write");
            written += bytesWritten;
          }
        }
      } finally {
        await target.close();
      }
      if (result === null) result = await verifyOpenedFile(filePath, info, options.boundary, source);
    }
  } catch {
    result = "not_found";
  } finally {
    await source.close();
  }
  if (result !== null) {
    if (created) await rm(dest, { force: true });
    return failure(result);
  }
  return { ok: true, bytes: total };
}

/** 通常のファイルを上限付きで安全に読む */
export async function readRegularFile(filePath: string, options: SafeReadOptions): Promise<SafeReadResult> {
  let handle;
  try {
    handle = await open(filePath, OPEN_FLAGS);
  } catch (error) {
    return failure(isAccessDenied(error) ? "denied" : "not_found");
  }
  let info: Stats;
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    info = await handle.stat();
    if (!info.isFile()) return failure("not_regular");
    if (info.size > options.maxBytes) return failure("too_large");
    const chunk = Buffer.alloc(Math.min(1024 * 1024, options.maxBytes + 1));
    while (true) {
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, options.maxBytes - total + 1), null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > options.maxBytes) return failure("too_large");
      chunks.push(Buffer.from(chunk.subarray(0, bytesRead)));
    }
    const problem = await verifyOpenedFile(filePath, info, options.boundary, handle);
    if (problem !== null) return failure(problem);
  } catch {
    return failure("not_found");
  } finally {
    await handle.close();
  }
  return { ok: true, bytes: Buffer.concat(chunks, total) };
}
