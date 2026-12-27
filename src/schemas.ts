import { z } from "zod";

export const PLATFORMS = [
  "facebook", "instagram", "threads", "tiktok", "youtube", "linkedin",
  "shopee", "twitter", "whatsapp", "telegram", "pinterest", "google_business",
] as const;

export const POST_TYPES = ["text", "image", "video", "reel", "album", "link", "story", "document"] as const;

export const id = z.string().regex(/^[A-Za-z0-9_-]+$/, "must be a Repliz ID");
export const isoDate = z.iso.datetime({ offset: true });
export const page = z.number().int().min(1).default(1);
export const limit = z.number().int().min(1).max(100).default(20);

export const media = z.strictObject({
  type: z.enum(["image", "video", "document"]).describe("document = PDF, LinkedIn only"),
  url: z.url().describe("Public URL that stays reachable until publishing, e.g. from repliz_upload_media"),
  alt: z.string().optional().describe("Alt text (Instagram, Pinterest)"),
  thumbnail: z.url().optional().describe("Video cover image URL"),
  customThumbnail: z.boolean().optional()
    .describe("true makes Facebook, Instagram, TikTok and YouTube use `thumbnail` as cover"),
});

export const linkMeta = z.strictObject({
  url: z.url(),
  title: z.string().optional(),
  description: z.string().optional(),
});

const textAttachment = z.strictObject({
  text: z.string().max(10_000).optional(),
  link: z.string().optional(),
});

const volume = z.number().min(0).max(100).optional();

export const additionalInfo = z.strictObject({
  isAiGenerated: z.boolean().optional()
    .describe("Label as AI-made: TikTok/YouTube video, Facebook reel, Pinterest, Threads, Instagram"),
  isDraft: z.boolean().optional()
    .describe("TikTok, Facebook: save as draft instead of publishing (TikTok: creator's inbox)"),
  firstComment: z.string().optional()
    .describe("Comment posted right after publishing. Max: TikTok 150, LinkedIn 1250, Instagram 2200 chars. Also Facebook, YouTube"),
  isAutoAddMusic: z.boolean().optional().describe("TikTok image/album: let TikTok add a recommended track"),
  isCommentDisabled: z.boolean().optional().describe("TikTok"),
  isDuetDisabled: z.boolean().optional().describe("TikTok video"),
  isStitchDisabled: z.boolean().optional().describe("TikTok video"),
  music: z.strictObject({
    id: z.string().describe("From repliz_search_music; empty for no track"),
    name: z.string().optional(),
    artist: z.string().optional(),
    thumbnail: z.string().optional(),
    volume: z.strictObject({ video: volume, music: volume }).optional().describe("Percent, video/reel only"),
  }).optional().describe("TikTok; Instagram video/reel when the account has music and research turned on"),
  isShareToFeed: z.boolean().optional().describe("Instagram video/reel: also show on the profile grid"),
  collaborators: z.array(z.string()).max(3).optional().describe("Instagram co-author usernames without @"),
  mentions: z.array(z.string()).max(3).optional().describe("Instagram story usernames without @"),
  trialParams: z.strictObject({ graduationStrategy: z.enum(["", "MANUAL", "SS_PERFORMANCE"]) }).optional()
    .describe("Instagram trial reel"),
  privacy: z.enum(["", "public", "unlisted", "private"]).optional().describe("YouTube; default public"),
  isMadeForKids: z.boolean().optional().describe("YouTube"),
  tags: z.array(z.string()).optional().describe("YouTube search tags, 500 chars in total"),
  playlists: z.array(z.strictObject({ id: z.string(), name: z.string().optional() })).max(5).optional()
    .describe("YouTube, from repliz_list_destinations"),
  channel: z.strictObject({
    id: z.string(),
    type: z.enum(["channel", "group", "board"]),
    name: z.string().optional(),
    picture: z.string().optional(),
    isStatus: z.boolean().optional().describe("WhatsApp group: post as Group Status"),
  }).optional().describe("From repliz_list_destinations. Required for Pinterest. Without it WhatsApp posts to Status and Telegram to Story"),
  link: z.string().optional().describe("Pinterest destination URL"),
  targetCountries: z.array(z.string().length(2)).optional().describe("Facebook: ISO country codes"),
  poll: z.strictObject({
    options: z.array(z.string()),
    isDurationExtended: z.boolean().optional().describe("Instagram: never closes"),
    isMultipleAnswer: z.boolean().optional().describe("WhatsApp, Telegram"),
    durationDays: z.union([z.literal(1), z.literal(3), z.literal(7)]).optional().describe("X, LinkedIn"),
  }).optional().describe("`description` is the question"),
  textAttachment: textAttachment.optional().describe("Threads text post: long attached text"),
  quotePost: z.strictObject({ id: z.string() }).optional().describe("Threads post ID to quote"),
  products: z.array(z.strictObject({
    id: z.string(),
    name: z.string(),
    thumbnail: z.string().optional(),
    currency: z.string().optional(),
    price: z.number().optional(),
  })).optional().describe("Shopee, from repliz_list_destinations"),
  postType: z.enum(["standard", "event", "offer"]).optional().describe("Google Business"),
  event: z.strictObject({
    startAt: z.string().describe("YYYY-MM-DDTHH:mm, business local time"),
    endAt: z.string(),
  }).optional().describe("Google Business event/offer"),
  offer: z.strictObject({
    couponCode: z.string().optional(),
    redeemUrl: z.string().optional(),
    terms: z.string().optional(),
  }).optional().describe("Google Business offer"),
  button: z.strictObject({
    type: z.enum(["book", "order", "shop", "learn_more", "sign_up", "call"]),
    url: z.string().optional(),
  }).optional().describe("Google Business standard/event"),
});

export const reply = z.strictObject({
  description: z.string(),
  type: z.enum(["text", "image", "video", "album"]),
  medias: z.array(media).default([]),
  topic: z.string().optional(),
  textAttachment: textAttachment.optional(),
  delay: z.number().min(0).max(1440).optional().describe("Minutes after the previous post"),
});

/** Post content fields, shared by create and update. */
export const contentFields = {
  type: z.enum(POST_TYPES),
  title: z.string()
    .describe("YouTube video title (required), TikTok photo title (max 90), Pinterest title (max 100), LinkedIn document title (required), Facebook video title"),
  description: z.string().describe("Caption, or the post text for type text. Threads allows 500 characters: give that target its own shorter text"),
  topic: z.string().describe("Threads topic tag"),
  medias: z.array(media)
    .describe("text: none. image, link: 1 image. video, reel: 1 video. album: 2+. story: 1. document: 1 PDF"),
  meta: linkMeta.describe("The shared page, required for type link"),
  additionalInfo: additionalInfo.describe("Platform-specific options"),
  replies: z.array(reply).describe("Threads and X only: follow-up posts of the thread, in order"),
  templateId: id.describe("Repliz automation template to attach"),
};

export type Media = z.infer<typeof media>;
export type AdditionalInfo = z.infer<typeof additionalInfo>;

export interface PostPayload {
  title: string;
  description: string;
  topic: string;
  type: (typeof POST_TYPES)[number];
  medias: Media[];
  meta?: z.infer<typeof linkMeta>;
  additionalInfo?: AdditionalInfo;
  replies: z.infer<typeof reply>[];
  scheduleAt: string;
  templateId?: string;
}
