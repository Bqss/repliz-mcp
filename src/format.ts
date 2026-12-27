/** Never shown to the model: platform tokens. The rest is noise. */
const HIDDEN_KEYS = new Set(["token", "__v", "userId", "generatedId"]);
const DATA_URI = /^data:[\w.+-]+\/[\w.+-]+[;,]/;

/** Drops secrets, internal fields and inline images (Telegram sends pictures as data URIs). */
export function clean(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(clean);
  if (value === null || typeof value !== "object") return value;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (HIDDEN_KEYS.has(key)) continue;
    if (typeof item === "string" && DATA_URI.test(item)) continue;
    result[key] = clean(item);
  }
  return result;
}

export function localTime(iso: string | undefined, timezone: string): string | undefined {
  if (!iso || Number.isNaN(Date.parse(iso))) return undefined;
  const formatted = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
  return `${formatted} (${timezone})`;
}

export function accountSummary(account: any) {
  return {
    id: account._id ?? account.id,
    platform: account.type,
    name: account.name,
    username: account.username,
    isConnected: account.isConnected,
    tags: account.tags,
  };
}

export function scheduleSummary(schedule: any, timezone: string) {
  const text: string = schedule.description ?? "";
  return {
    id: schedule._id ?? schedule.id,
    status: schedule.status,
    scheduleAt: schedule.scheduleAt,
    localTime: localTime(schedule.scheduleAt, timezone),
    platform: schedule.account?.type,
    username: schedule.account?.username,
    accountId: schedule.accountId,
    type: schedule.type,
    title: schedule.title || undefined,
    description: text.length > 200 ? `${text.slice(0, 200)}…` : text,
    mediaCount: schedule.medias?.length ?? 0,
    postUrl: schedule.postUrl || undefined,
    errorMessage: schedule.errorMessage || undefined,
    pollErrorMessage: schedule.pollErrorMessage || undefined,
    playlistErrorMessage: schedule.playlistErrorMessage || undefined,
  };
}

export function pageInfo(result: any) {
  return { page: result.page, totalPages: result.totalPages, total: result.totalDocs };
}
