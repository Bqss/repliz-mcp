import path from "node:path";
import { fileURLToPath } from "node:url";

export interface Config {
  baseUrl: string;
  accessKey: string;
  secretKey: string;
  timezone: string;
  readOnly: boolean;
  uploadDirs: string[];
  mediaDir: string;
  mediaBaseUrl: string;
}

const ENV_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".env");

/** Reads the package's own .env, whatever directory the MCP client starts us in. Real env vars win. */
export function loadEnvFile(): void {
  try {
    process.loadEnvFile(ENV_FILE);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const timezone = env.REPLIZ_TIMEZONE?.trim() || "Asia/Jakarta";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    throw new Error(`REPLIZ_TIMEZONE is not a valid IANA time zone: ${timezone}`);
  }
  // Fail closed: a typo here must not silently enable write tools.
  const readOnly = (env.REPLIZ_READ_ONLY ?? "").trim().toLowerCase();
  if (!["", "0", "1", "true", "false"].includes(readOnly)) {
    throw new Error(`REPLIZ_READ_ONLY must be true or false, got: ${readOnly}`);
  }
  const mediaDir = env.REPLIZ_MEDIA_DIR?.trim() ?? "";
  const mediaBaseUrl = (env.REPLIZ_MEDIA_BASE_URL?.trim() ?? "").replace(/\/+$/, "");
  if (Boolean(mediaDir) !== Boolean(mediaBaseUrl)) {
    throw new Error("REPLIZ_MEDIA_DIR and REPLIZ_MEDIA_BASE_URL must be set together.");
  }
  if (mediaDir && !path.isAbsolute(mediaDir)) {
    throw new Error(`REPLIZ_MEDIA_DIR must be an absolute path: ${mediaDir}`);
  }
  if (mediaBaseUrl) {
    let parsed: URL;
    try {
      parsed = new URL(mediaBaseUrl);
    } catch {
      throw new Error(`REPLIZ_MEDIA_BASE_URL is not a valid URL: ${mediaBaseUrl}`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`REPLIZ_MEDIA_BASE_URL must use http or https: ${mediaBaseUrl}`);
    }
  }
  return {
    baseUrl: (env.REPLIZ_BASE_URL?.trim() || "https://api.repliz.com").replace(/\/+$/, ""),
    accessKey: env.REPLIZ_ACCESS_KEY?.trim() ?? "",
    secretKey: env.REPLIZ_SECRET_KEY?.trim() ?? "",
    timezone,
    readOnly: readOnly === "1" || readOnly === "true",
    uploadDirs: (env.REPLIZ_UPLOAD_DIRS ?? "")
      .split(",")
      .map((dir) => dir.trim())
      .filter(Boolean),
    mediaDir,
    mediaBaseUrl,
  };
}
