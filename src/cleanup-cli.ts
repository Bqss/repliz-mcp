#!/usr/bin/env node
import { cleanupLocalMedia, DEFAULT_MIN_AGE_HOURS } from "./cleanup.js";
import { ReplizClient } from "./client.js";
import { loadEnvFile, readConfig } from "./config.js";

function parseArgs(argv: string[]) {
  let confirm = false;
  let minAgeHours = DEFAULT_MIN_AGE_HOURS;
  for (const arg of argv) {
    if (arg === "--apply") confirm = true;
    else if (arg === "--dry-run") confirm = false;
    else if (arg.startsWith("--min-age-hours=")) {
      minAgeHours = Number(arg.slice("--min-age-hours=".length));
      if (!Number.isFinite(minAgeHours) || minAgeHours < 0) {
        throw new Error(`Invalid --min-age-hours value: ${arg}`);
      }
    } else {
      throw new Error(`Unknown option: ${arg}. Use --apply, --dry-run, or --min-age-hours=N.`);
    }
  }
  return { confirm, minAgeHours };
}

try {
  loadEnvFile();
  const config = readConfig();
  const options = parseArgs(process.argv.slice(2));
  const result = await cleanupLocalMedia(new ReplizClient(config), config, options);
  console.log(JSON.stringify(result, null, 2));
  if ("failed" in result && result.failed && result.failed.length > 0) process.exit(1);
} catch (error) {
  console.error("[repliz-cleanup]", error instanceof Error ? error.message : error);
  process.exit(1);
}
