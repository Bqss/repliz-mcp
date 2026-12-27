import { readdir, realpath, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { ReplizError, type ReplizClient } from "./client.js";
import type { Config } from "./config.js";
import { MIME_TYPES } from "./upload.js";

export const DEFAULT_MIN_AGE_HOURS = 48;
const MAX_SCHEDULE_PAGES = 100;
const PAGE_LIMIT = 100;

interface ScheduleRef {
  id: string;
  status: string;
  timestampMs: number;
}

interface LocalMediaFile {
  relativePath: string;
  fullPath: string;
  size: number;
  mtimeMs: number;
}

export interface CleanupOptions {
  minAgeHours?: number;
  confirm?: boolean;
  nowMs?: number;
}

function isInsideRoot(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function extractUrls(schedule: any): string[] {
  const urls: string[] = [];
  const collectMedia = (items: any) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (typeof item?.url === "string") urls.push(item.url);
      if (typeof item?.thumbnail === "string") urls.push(item.thumbnail);
    }
  };
  collectMedia(schedule?.medias);
  if (Array.isArray(schedule?.replies)) {
    for (const reply of schedule.replies) collectMedia(reply?.medias);
  }
  return urls;
}

function urlToRelativePath(rawUrl: string, baseUrl: URL): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return undefined;
  }
  if (parsed.origin !== baseUrl.origin) return undefined;

  const basePath = baseUrl.pathname.replace(/\/+$/, "");
  const prefix = basePath ? `${basePath}/` : "/";
  if (!parsed.pathname.startsWith(prefix)) return undefined;

  const rest = parsed.pathname.slice(prefix.length);
  if (!rest) return undefined;

  const segments: string[] = [];
  for (const segment of rest.split("/")) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return undefined;
    }
    if (!decoded || decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\")) {
      return undefined;
    }
    segments.push(decoded);
  }
  return segments.join("/");
}

function parseLatestTimestamp(schedule: any): number {
  const candidates = [schedule?.publishedAt, schedule?.updatedAt, schedule?.scheduleAt];
  let latest = Number.NaN;
  for (const value of candidates) {
    if (typeof value !== "string") continue;
    const ms = Date.parse(value);
    if (!Number.isNaN(ms) && (Number.isNaN(latest) || ms > latest)) latest = ms;
  }
  return latest;
}

async function fetchAllSchedules(client: ReplizClient): Promise<any[]> {
  const all: any[] = [];
  for (let page = 1; ; page++) {
    const result = await client.request("GET", "/public/schedule", {
      query: { page, limit: PAGE_LIMIT },
    });
    if (!Array.isArray(result?.docs)) {
      throw new ReplizError("Unexpected response from Repliz while listing schedules; aborting cleanup.");
    }
    all.push(...result.docs);

    const totalPages = typeof result.totalPages === "number" ? result.totalPages : Number.NaN;
    if (!Number.isInteger(totalPages) || totalPages < 0) {
      throw new ReplizError("Missing pagination metadata from Repliz; aborting cleanup.");
    }
    if (totalPages > MAX_SCHEDULE_PAGES) {
      throw new ReplizError(
        `Too many schedule pages (${totalPages}, max ${MAX_SCHEDULE_PAGES}); aborting cleanup to avoid partial scans.`,
      );
    }
    if (totalPages === 0 || page >= totalPages) return all;
  }
}

async function listLocalMedia(rootReal: string, dir = rootReal): Promise<LocalMediaFile[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: LocalMediaFile[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listLocalMedia(rootReal, fullPath)));
      continue;
    }
    if (!entry.isFile()) continue;
    if (!MIME_TYPES[path.extname(entry.name).toLowerCase()]) continue;

    const real = await realpath(fullPath).catch(() => undefined);
    if (!real || !isInsideRoot(rootReal, real)) continue;
    const info = await stat(real);
    if (!info.isFile()) continue;

    const relativePath = path.relative(rootReal, real).split(path.sep).join("/");
    files.push({ relativePath, fullPath: real, size: info.size, mtimeMs: info.mtimeMs });
  }
  return files;
}

export async function cleanupLocalMedia(
  client: ReplizClient,
  config: Pick<Config, "mediaDir" | "mediaBaseUrl">,
  options: CleanupOptions = {},
) {
  if (!config.mediaDir || !config.mediaBaseUrl) {
    throw new ReplizError("Set both REPLIZ_MEDIA_DIR and REPLIZ_MEDIA_BASE_URL to enable local media cleanup.");
  }
  const minAgeHours = options.minAgeHours ?? DEFAULT_MIN_AGE_HOURS;
  if (!Number.isFinite(minAgeHours) || minAgeHours < 0) {
    throw new ReplizError("minAgeHours must be a non-negative number.");
  }
  const confirm = Boolean(options.confirm);
  const nowMs = options.nowMs ?? Date.now();
  const minAgeMs = minAgeHours * 3_600_000;
  const baseUrl = new URL(config.mediaBaseUrl);

  const rootReal = await realpath(config.mediaDir).catch(() => {
    throw new ReplizError(`REPLIZ_MEDIA_DIR not found: ${config.mediaDir}`);
  });
  const rootInfo = await stat(rootReal);
  if (!rootInfo.isDirectory()) {
    throw new ReplizError(`REPLIZ_MEDIA_DIR is not a directory: ${config.mediaDir}`);
  }

  const schedules = await fetchAllSchedules(client);
  const refsByFile = new Map<string, ScheduleRef[]>();
  for (const schedule of schedules) {
    const ref: ScheduleRef = {
      id: String(schedule?._id ?? schedule?.id ?? ""),
      status: String(schedule?.status ?? "unknown"),
      timestampMs: parseLatestTimestamp(schedule),
    };
    const seenForSchedule = new Set<string>();
    for (const url of extractUrls(schedule)) {
      const relativePath = urlToRelativePath(url, baseUrl);
      if (!relativePath || seenForSchedule.has(relativePath)) continue;
      seenForSchedule.add(relativePath);
      const list = refsByFile.get(relativePath) ?? [];
      list.push(ref);
      refsByFile.set(relativePath, list);
    }
  }

  const files = await listLocalMedia(rootReal);
  const eligible: LocalMediaFile[] = [];
  const skipped = {
    active: [] as { file: string; statuses: string[] }[],
    tooRecent: [] as { file: string; reason: string }[],
    unreferenced: [] as string[],
  };

  for (const file of files) {
    const refs = refsByFile.get(file.relativePath);
    if (!refs || refs.length === 0) {
      skipped.unreferenced.push(file.relativePath);
      continue;
    }
    const nonSuccess = refs.filter((ref) => ref.status !== "success");
    if (nonSuccess.length > 0) {
      skipped.active.push({
        file: file.relativePath,
        statuses: [...new Set(nonSuccess.map((ref) => ref.status))],
      });
      continue;
    }
    if (refs.some((ref) => Number.isNaN(ref.timestampMs))) {
      skipped.tooRecent.push({ file: file.relativePath, reason: "missing publish timestamp" });
      continue;
    }
    const latestRefMs = Math.max(...refs.map((ref) => ref.timestampMs));
    if (nowMs - latestRefMs < minAgeMs) {
      skipped.tooRecent.push({ file: file.relativePath, reason: `published less than ${minAgeHours}h ago` });
      continue;
    }
    if (nowMs - file.mtimeMs < minAgeMs) {
      skipped.tooRecent.push({ file: file.relativePath, reason: `file modified less than ${minAgeHours}h ago` });
      continue;
    }
    eligible.push(file);
  }

  const summaryOf = (file: LocalMediaFile) => ({ file: file.relativePath, size: file.size });
  const totalBytes = eligible.reduce((sum, file) => sum + file.size, 0);

  if (!confirm) {
    return {
      deleted: false,
      scannedSchedules: schedules.length,
      minAgeHours,
      wouldDelete: eligible.map(summaryOf),
      wouldFreeBytes: totalBytes,
      skipped,
      next: "After the user approves, call again with confirm true.",
    };
  }

  const deletedFiles: { file: string; size: number }[] = [];
  const failed: { file: string; error: string }[] = [];
  let freedBytes = 0;

  for (const file of eligible) {
    try {
      const real = await realpath(file.fullPath);
      if (!isInsideRoot(rootReal, real)) throw new ReplizError("Refusing to delete path outside REPLIZ_MEDIA_DIR.");
      await unlink(real);
      deletedFiles.push(summaryOf(file));
      freedBytes += file.size;
    } catch (error) {
      failed.push({ file: file.relativePath, error: error instanceof Error ? error.message : String(error) });
    }
  }

  return {
    deleted: true,
    scannedSchedules: schedules.length,
    minAgeHours,
    deletedFiles,
    freedBytes,
    failed,
    skipped,
  };
}
