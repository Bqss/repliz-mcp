import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { cleanupLocalMedia, DEFAULT_MIN_AGE_HOURS } from "./cleanup.js";
import { ReplizClient, ReplizError } from "./client.js";
import type { Config } from "./config.js";
import { accountSummary, clean, localTime, pageInfo, scheduleSummary } from "./format.js";
import { findProblems } from "./rules.js";
import {
  additionalInfo, contentFields, id, isoDate, limit, page, PLATFORMS, type PostPayload,
} from "./schemas.js";
import { uploadMedia } from "./upload.js";

const READ = { readOnlyHint: true, openWorldHint: true };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
const OVERWRITE = { ...WRITE, destructiveHint: true };

const PAST_TOLERANCE_MS = 60_000;

const confirm = z.boolean().default(false)
  .describe("Leave false to preview. Set true only after the user approved deleting exactly these items");

function reply(data: unknown, isError = false) {
  return { content: [{ type: "text" as const, text: JSON.stringify(clean(data), null, 1) }], isError };
}

/** Turns thrown errors into tool errors the model can read and act on. */
function guard<A>(handler: (args: A) => Promise<unknown>) {
  return async (args: A) => {
    try {
      const result = await handler(args);
      return result instanceof Failure ? reply(result.data, true) : reply(result);
    } catch (error) {
      return reply({ error: error instanceof Error ? error.message : String(error) }, true);
    }
  };
}

/** A tool error that carries structured details. */
class Failure {
  constructor(readonly data: unknown) {}
}

function assertNotPast(scheduleAt: string, timezone: string) {
  if (Date.parse(scheduleAt) < Date.now() - PAST_TOLERANCE_MS) {
    throw new ReplizError(
      `scheduleAt is in the past (${localTime(scheduleAt, timezone)}) and Repliz would publish it at once. Check the time zone offset.`,
    );
  }
}

/** Rebuilds a PUT body from a stored schedule, keeping only fields the API accepts. */
function storedPayload(schedule: any): PostPayload {
  const medias = (items: any[] = []) =>
    items.map(({ type, url, alt, thumbnail, customThumbnail }) => ({ type, url, alt, thumbnail, customThumbnail }));
  return {
    title: schedule.title ?? "",
    description: schedule.description ?? "",
    topic: schedule.topic ?? "",
    type: schedule.type,
    medias: medias(schedule.medias),
    meta: schedule.meta?.url ? schedule.meta : undefined,
    additionalInfo: schedule.additionalInfo ?? undefined,
    replies: (schedule.replies ?? []).map((item: any) => ({
      title: "",
      description: item.description ?? "",
      topic: item.topic ?? "",
      type: item.type,
      medias: medias(item.medias),
      textAttachment: item.textAttachment ?? undefined,
      delay: item.delay,
    })),
    scheduleAt: schedule.scheduleAt,
    templateId: schedule.templateId || undefined,
  };
}

export function createServer(config: Config, client = new ReplizClient(config)): McpServer {
  const { timezone } = config;
  const server = new McpServer(
    { name: "repliz", version: "0.1.0" },
    {
      instructions: [
        "Schedule social media posts through Repliz.",
        "To post: repliz_list_accounts for account IDs, repliz_upload_media for local files, then repliz_create_schedule with one target per account.",
        `The user's time zone is ${timezone}. Send dates with an explicit offset.`,
        "Posts are public once published: have the user approve the content, accounts and time before creating them.",
      ].join(" "),
    },
  );

  const getSchedule = (scheduleId: string) => client.request("GET", `/public/schedule/${scheduleId}`);
  const getAccount = (accountId: string) => client.request("GET", `/public/account/${accountId}`);

  // ─── Read tools ───────────────────────────────────────────────────

  server.registerTool("repliz_get_profile", {
    title: "Get Repliz profile",
    description: "Who is signed in, the Repliz plan and expiry, and addon quotas. Scheduling needs Premium or higher. Good first call to test the connection.",
    inputSchema: {},
    annotations: READ,
  }, guard(async () => {
    const [profile, addon] = await Promise.all([
      client.request("GET", "/public/me"),
      client.request("GET", "/public/me/addon").catch((error: Error) => ({ error: error.message })),
    ]);
    return { profile, addon };
  }));

  server.registerTool("repliz_list_accounts", {
    title: "List social accounts",
    description: "Connected social media accounts with the IDs needed for scheduling. Accounts with isConnected false must be reconnected in the Repliz dashboard before posting.",
    inputSchema: {
      platforms: z.array(z.enum(PLATFORMS)).optional(),
      search: z.string().optional().describe("Matches name or username"),
      status: z.enum(["connected", "disconnected"]).optional(),
      tags: z.array(z.string()).optional().describe("Accounts with at least one of these tags, e.g. a brand"),
      page,
      limit,
    },
    annotations: READ,
  }, guard(async ({ platforms, ...query }) => {
    const result = await client.request("GET", "/public/account", { query: { ...query, types: platforms } });
    return { accounts: result.docs.map(accountSummary), ...pageInfo(result) };
  }));

  server.registerTool("repliz_get_account_statistics", {
    title: "Get account statistics",
    description: "Followers, reach, engagement and daily metrics of one account for about the last 30 days. Facebook Pages, Instagram, Threads, TikTok, Pinterest, YouTube and LinkedIn organizations.",
    inputSchema: { accountId: id },
    annotations: READ,
  }, guard(({ accountId }) => client.request("GET", `/public/account/${accountId}/statistic`)));

  server.registerTool("repliz_list_schedules", {
    title: "List scheduled posts",
    description: "Scheduled, published and failed posts, earliest first. Use status error to find failures with their reason, and fromDate with toDate for a content calendar.",
    inputSchema: {
      accountIds: z.array(id).optional(),
      status: z.enum(["pending", "process", "success", "error"]).optional(),
      fromDate: isoDate.optional().describe("Only together with toDate"),
      toDate: isoDate.optional().describe("Only together with fromDate"),
      page,
      limit,
    },
    annotations: READ,
  }, guard(async (query) => {
    if (Boolean(query.fromDate) !== Boolean(query.toDate)) {
      throw new ReplizError("fromDate and toDate only work together.");
    }
    const result = await client.request("GET", "/public/schedule", { query });
    return { schedules: result.docs.map((doc: any) => scheduleSummary(doc, timezone)), ...pageInfo(result) };
  }));

  server.registerTool("repliz_get_schedule", {
    title: "Get scheduled post",
    description: "Full content and status of one scheduled post, with postUrl once published or errorMessage if it failed.",
    inputSchema: { scheduleId: id },
    annotations: READ,
  }, guard(async ({ scheduleId }) => {
    const { account, ...schedule } = await getSchedule(scheduleId);
    return {
      ...schedule,
      localTime: localTime(schedule.scheduleAt, timezone),
      account: account && accountSummary(account),
    };
  }));

  server.registerTool("repliz_list_destinations", {
    title: "List posting destinations",
    description: "Where inside an account a post can go, by the account's platform: Pinterest boards, WhatsApp or Telegram channels and groups (for additionalInfo.channel), YouTube playlists (additionalInfo.playlists), Shopee products (additionalInfo.products). Other platforms have none.",
    inputSchema: {
      accountId: id,
      nextToken: z.string().optional().describe("Shopee only: next page"),
    },
    annotations: READ,
  }, guard(async ({ accountId, nextToken }) => {
    const paths: Record<string, string> = {
      pinterest: "pinterest/board",
      whatsapp: "whatsapp/channel",
      telegram: "telegram/channel",
      youtube: "youtube/playlist",
      shopee: "shopee/product",
    };
    const { type: platform } = await getAccount(accountId);
    const path = paths[platform];
    if (!path) return { platform, destinations: [], note: `${platform} posts go straight to the account.` };
    const result = await client.request("GET", `/public/addon/${path}`, {
      query: { accountId, nextToken: platform === "shopee" ? nextToken : undefined },
    });
    return { platform, destinations: result.docs, nextToken: result.nextToken || undefined };
  }));

  server.registerTool("repliz_search_music", {
    title: "Find music",
    description: "Tracks for additionalInfo.music. tiktok returns the popular chart by genre and country. instagram searches audio, or returns trending audio without search, and needs an account with music and research turned on.",
    inputSchema: {
      platform: z.enum(["tiktok", "instagram"]),
      genre: z.string().default("ALL").describe("TikTok, e.g. ALL, POP, HIP_HOP/RAP, LO-FI"),
      countryCode: z.string().length(2).toUpperCase().default("ID").describe("TikTok chart country"),
      dateRange: z.enum(["1DAY", "7DAY", "30DAY", "90DAY"]).default("7DAY").describe("TikTok"),
      accountId: id.optional().describe("Instagram, required"),
      search: z.string().optional().describe("Instagram title or artist"),
      audioType: z.enum(["music", "original_sound"]).optional().describe("Instagram"),
      nextToken: z.string().optional().describe("Instagram: next page"),
    },
    annotations: READ,
  }, guard(async (args) => {
    if (args.platform === "tiktok") {
      const { genre, countryCode, dateRange } = args;
      return client.request("GET", "/public/addon/tiktok/music", { query: { genre, countryCode, dateRange } });
    }
    const { accountId, search, audioType, nextToken } = args;
    if (!accountId) throw new ReplizError("Instagram audio needs accountId.");
    return client.request("GET", "/public/addon/instagram/audio", {
      query: { accountId, search, type: audioType, nextToken },
    });
  }));

  server.registerTool("repliz_get_link_metadata", {
    title: "Get link preview",
    description: "Title, description and image of a web page, for the meta field of a Facebook link post.",
    inputSchema: { url: z.url({ protocol: /^https?$/ }) },
    annotations: READ,
  }, guard(({ url }) => client.request("GET", "/public/addon/link/metadata", { query: { url } })));

  server.registerTool("repliz_list_files", {
    title: "List stored files",
    description: "Media in Repliz Storage with public URLs usable in medias, plus storage usage and folders. Needs the Storage addon.",
    inputSchema: {
      search: z.string().optional().describe("Matches the file name"),
      folderId: id.optional().describe('A folder ID, or "none" for files outside folders'),
      page,
      limit,
    },
    annotations: READ,
  }, guard(async (query) => {
    const [files, folders, statistic] = await Promise.all([
      client.request("GET", "/public/storage/file", { query }),
      client.request("GET", "/public/storage/folder"),
      client.request("GET", "/public/storage/statistic"),
    ]);
    return {
      files: files.docs.map((file: any) => ({
        id: file._id, filename: file.filename, url: file.url, mimetype: file.mimetype,
        size: file.size, status: file.status, folderId: file.folderId, createdAt: file.createdAt,
      })),
      ...pageInfo(files),
      folders: folders.docs.map((folder: any) => ({ id: folder._id, name: folder.name, files: folder.file?.total })),
      usage: statistic.usage,
    };
  }));

  if (config.readOnly) return server;

  // ─── Write tools ──────────────────────────────────────────────────

  server.registerTool("repliz_upload_media", {
    title: "Upload media",
    description: "Upload a local image, video or PDF to Repliz Storage and get a public URL for medias. Anyone with the URL can open the file. Needs the Storage addon. Files already on a public URL do not need uploading.",
    inputSchema: {
      filePath: z.string().describe("Absolute path: jpg, png, webp, gif, mp4, mov, webm or pdf"),
      folderId: id.optional().describe("From repliz_list_files"),
    },
    annotations: WRITE,
  }, guard((args) => uploadMedia(client, config.uploadDirs, args)));

  const { type, medias, title, description, topic, meta, replies, templateId } = contentFields;

  server.registerTool("repliz_create_schedule", {
    title: "Schedule posts",
    description: "Schedule one piece of content to one or more accounts. The top-level fields are shared and each target can override them, for example a different caption for TikTok and Instagram. Everything is checked first and nothing is created if any target is invalid. Use dryRun to show the user what will be posted. If some targets fail, repeat only the failed ones.",
    inputSchema: {
      targets: z.array(z.strictObject({
        accountId: id.describe("From repliz_list_accounts"),
        type: type.optional(),
        title: title.optional(),
        description: description.optional(),
        medias: medias.optional(),
        scheduleAt: isoDate.optional(),
        additionalInfo: additionalInfo.optional().describe("Merged over the shared additionalInfo"),
      })).min(1).max(30),
      type,
      title: title.default(""),
      description: description.default(""),
      topic: topic.default(""),
      medias: medias.default([]),
      meta: meta.optional(),
      additionalInfo: contentFields.additionalInfo.optional(),
      replies: replies.default([]),
      templateId: templateId.optional(),
      scheduleAt: isoDate.optional().describe("ISO 8601 with offset, e.g. 2026-12-31T19:00:00+07:00"),
      publishNow: z.boolean().default(false).describe("Publish within about a minute instead of at scheduleAt"),
      dryRun: z.boolean().default(false).describe("Check and return the final posts without creating them"),
    },
    annotations: WRITE,
  }, guard(async ({ targets, publishNow, dryRun, ...shared }) => {
    if (publishNow && (shared.scheduleAt || targets.some((target) => target.scheduleAt))) {
      throw new ReplizError("Use either publishNow or scheduleAt, not both.");
    }

    const problems: string[] = [];
    const seen = new Set<string>();
    const posts = await Promise.all(targets.map(async ({ accountId, ...overrides }) => {
      const account = accountSummary(await getAccount(accountId));
      const info = { ...shared.additionalInfo, ...overrides.additionalInfo };
      const scheduleAt = publishNow ? new Date().toISOString() : overrides.scheduleAt ?? shared.scheduleAt;
      const payload: PostPayload = {
        type: overrides.type ?? shared.type,
        title: overrides.title ?? shared.title,
        description: overrides.description ?? shared.description,
        topic: shared.topic,
        medias: overrides.medias ?? shared.medias,
        meta: shared.meta,
        additionalInfo: Object.keys(info).length > 0 ? info : undefined,
        replies: shared.replies,
        scheduleAt: scheduleAt ?? "",
        templateId: shared.templateId,
      };
      return { accountId, account, payload };
    }));

    for (const { accountId, account, payload } of posts) {
      const label = `${account.platform} ${account.username ?? accountId}`;
      const key = `${accountId}|${payload.additionalInfo?.channel?.id ?? ""}|${payload.scheduleAt}|${payload.type}`;
      if (seen.has(key)) problems.push(`${label}: listed twice for the same time and destination`);
      seen.add(key);
      if (!account.isConnected) problems.push(`${label}: disconnected, reconnect it in the Repliz dashboard`);
      if (!payload.scheduleAt) problems.push(`${label}: set scheduleAt or publishNow`);
      else {
        try {
          assertNotPast(payload.scheduleAt, timezone);
        } catch (error) {
          problems.push(`${label}: ${(error as Error).message}`);
        }
      }
      problems.push(...findProblems(account.platform, payload).map((problem) => `${label}: ${problem}`));
    }
    if (problems.length > 0) return new Failure({ error: "Nothing was scheduled.", problems });

    if (dryRun) {
      return {
        dryRun: true,
        posts: posts.map(({ account, payload }) => ({
          account, ...payload, localTime: localTime(payload.scheduleAt, timezone),
        })),
      };
    }

    // One at a time, so a failure halfway leaves a clear record of what was created.
    const results = [];
    for (const { accountId, account, payload } of posts) {
      const target = {
        accountId, platform: account.platform, username: account.username,
        localTime: localTime(payload.scheduleAt, timezone),
      };
      try {
        const { scheduleId } = await client.request("POST", "/public/schedule", { body: { ...payload, accountId } });
        results.push({ ...target, ok: true, scheduleId });
      } catch (error) {
        results.push({ ...target, ok: false, error: (error as Error).message });
      }
    }
    const created = results.filter((result) => result.ok).length;
    const summary = { created, failed: results.length - created, results };
    return created === results.length ? summary : new Failure(summary);
  }));

  server.registerTool("repliz_update_schedule", {
    title: "Update scheduled post",
    description: "Change a pending or failed post. Only the fields you send change; medias and replies are replaced as a whole, additionalInfo is merged. The account cannot change. A published post cannot be edited.",
    inputSchema: {
      scheduleId: id,
      type: type.optional(),
      title: title.optional(),
      description: description.optional(),
      topic: topic.optional(),
      medias: medias.optional(),
      meta: meta.optional(),
      additionalInfo: contentFields.additionalInfo.optional(),
      replies: replies.optional(),
      templateId: templateId.optional(),
      scheduleAt: isoDate.optional().describe("ISO 8601 with offset"),
    },
    annotations: OVERWRITE,
  }, guard(async ({ scheduleId, ...changes }) => {
    const sent = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
    if (Object.keys(sent).length === 0) throw new ReplizError("Send at least one field to change.");

    const current = await getSchedule(scheduleId);
    if (current.status === "process" || current.status === "success") {
      throw new ReplizError(`This post cannot be changed, its status is ${current.status}.`);
    }
    const stored = storedPayload(current);
    const payload: PostPayload = { ...stored, ...sent };
    if (changes.additionalInfo) payload.additionalInfo = { ...stored.additionalInfo, ...changes.additionalInfo };

    assertNotPast(payload.scheduleAt, timezone);
    const platform = current.account?.type ?? (await getAccount(current.accountId)).type;
    const problems = findProblems(platform, payload);
    if (problems.length > 0) return new Failure({ error: "Nothing was changed.", problems });

    await client.request("PUT", `/public/schedule/${scheduleId}`, { body: payload });
    return { updated: scheduleId, changed: Object.keys(sent), localTime: localTime(payload.scheduleAt, timezone) };
  }));

  server.registerTool("repliz_retry_schedule", {
    title: "Retry failed post",
    description: "Publish a failed post again with the same content. Read its errorMessage first and fix the cause with repliz_update_schedule if needed.",
    inputSchema: { scheduleId: id },
    annotations: WRITE,
  }, guard(async ({ scheduleId }) => {
    const { status, errorMessage } = await getSchedule(scheduleId);
    if (status !== "error") throw new ReplizError(`Only failed posts can be retried, this one is ${status}.`);
    await client.request("PUT", `/public/schedule/${scheduleId}/retry`);
    return { retried: scheduleId, previousError: errorMessage };
  }));

  server.registerTool("repliz_delete_schedules", {
    title: "Delete scheduled posts",
    description: "Delete schedules so they are not published. Without confirm it only shows what would be deleted.",
    inputSchema: { scheduleIds: z.array(id).min(1).max(50), confirm },
    annotations: OVERWRITE,
  }, guard(async ({ scheduleIds, confirm }) => {
    if (!confirm) {
      const found = await Promise.all(scheduleIds.map(async (scheduleId) => {
        try {
          return scheduleSummary(await getSchedule(scheduleId), timezone);
        } catch (error) {
          return { id: scheduleId, error: (error as Error).message };
        }
      }));
      return { deleted: false, wouldDelete: found, next: "After the user approves, call again with confirm true." };
    }
    if (scheduleIds.length === 1) await client.request("DELETE", `/public/schedule/${scheduleIds[0]}`);
    else await client.request("DELETE", "/public/schedule/mass", { query: { scheduleIds } });
    return { deleted: true, scheduleIds };
  }));

  server.registerTool("repliz_delete_files", {
    title: "Delete stored files",
    description: "Permanently delete files from Repliz Storage. Pending posts that use them will fail. Without confirm it only shows what would be deleted.",
    inputSchema: { fileIds: z.array(id).min(1).max(50), confirm },
    annotations: OVERWRITE,
  }, guard(async ({ fileIds, confirm }) => {
    if (!confirm) {
      const found = await Promise.all(fileIds.map(async (fileId) => {
        try {
          const file = await client.request("GET", `/public/storage/file/${fileId}`);
          return { id: fileId, filename: file.filename, size: file.size, url: file.url };
        } catch (error) {
          return { id: fileId, error: (error as Error).message };
        }
      }));
      return { deleted: false, wouldDelete: found, next: "After the user approves, call again with confirm true." };
    }
    if (fileIds.length === 1) await client.request("DELETE", `/public/storage/file/${fileIds[0]}`);
    else await client.request("DELETE", "/public/storage/file/mass", { query: { fileIds } });
    return { deleted: true, fileIds };
  }));

  if (config.mediaDir && config.mediaBaseUrl) {
    server.registerTool("repliz_cleanup_local_media", {
      title: "Clean up self-hosted media",
      description: "Delete local media files from REPLIZ_MEDIA_DIR only when every Repliz schedule referencing their REPLIZ_MEDIA_BASE_URL URL has status success and is older than minAgeHours. Active, failed, too-recent and unreferenced files are never deleted. Without confirm it only previews what would be deleted.",
      inputSchema: {
        minAgeHours: z.number().min(0).max(8760).default(DEFAULT_MIN_AGE_HOURS)
          .describe("Wait at least this many hours after publishing and file modification before deleting"),
        confirm,
      },
      annotations: OVERWRITE,
    }, guard((args) => cleanupLocalMedia(client, config, args)));
  }

  return server;
}
