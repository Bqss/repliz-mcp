import { openAsBlob } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { ReplizError, type ReplizClient } from "./client.js";

/** Only media can be uploaded, so other local files cannot end up on a public URL. */
export const MIME_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
};

/** The presigned upload link expires after 10 minutes. */
const UPLOAD_TIMEOUT_MS = 10 * 60_000;

async function resolveMedia(filePath: string, uploadDirs: string[]) {
  if (!path.isAbsolute(filePath)) throw new ReplizError(`Use an absolute path: ${filePath}`);
  const file = await realpath(filePath).catch(() => {
    throw new ReplizError(`File not found: ${filePath}`);
  });

  const mimetype = MIME_TYPES[path.extname(file).toLowerCase()];
  if (!mimetype) {
    throw new ReplizError(`Unsupported file type. Allowed: ${Object.keys(MIME_TYPES).join(", ")}`);
  }

  if (uploadDirs.length > 0) {
    const roots = await Promise.all(uploadDirs.map((dir) => realpath(dir).catch(() => undefined)));
    const allowed = roots.some((root) => {
      if (!root) return false;
      const relative = path.relative(root, file);
      return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
    });
    if (!allowed) throw new ReplizError("File is outside REPLIZ_UPLOAD_DIRS.");
  }

  const info = await stat(file);
  if (!info.isFile() || info.size === 0) throw new ReplizError(`Not a file, or empty: ${filePath}`);
  return { file, mimetype, size: info.size };
}

export async function uploadMedia(
  client: ReplizClient,
  uploadDirs: string[],
  input: { filePath: string; folderId?: string },
) {
  const { file, mimetype, size } = await resolveMedia(input.filePath, uploadDirs);
  const filename = path.basename(input.filePath);

  const session = await client.request<{ id: string; upload: string; url: string }>("POST", "/public/storage/file/init", {
    body: { filename, size, mimetype, folderId: input.folderId },
  });

  try {
    // Streams from disk. The link is already signed, so no Repliz credentials are sent to it.
    const response = await fetch(session.upload, {
      method: "PUT",
      headers: { "Content-Type": mimetype },
      body: await openAsBlob(file, { type: mimetype }),
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
    if (!response.ok) {
      const code = /<Code>([^<]+)<\/Code>/.exec(await response.text())?.[1];
      throw new ReplizError(`Storage rejected the upload with ${response.status}${code ? ` ${code}` : ""}.`);
    }
    await client.request("POST", `/public/storage/file/${session.id}/complete`);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ReplizError(`Upload of ${filename} did not finish (file ID ${session.id}): ${reason}`);
  }

  return { id: session.id, url: session.url, filename, mimetype, size };
}
