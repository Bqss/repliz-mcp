import type { PostPayload } from "./schemas.js";

/** Types a platform accepts. Platforms the Repliz docs are ambiguous about are left to the API. */
const PLATFORM_TYPES: Record<string, PostPayload["type"][]> = {
  instagram: ["image", "video", "reel", "album", "story"],
  tiktok: ["image", "video", "album"],
  youtube: ["video"],
  pinterest: ["image", "video", "album"],
};

const FIRST_COMMENT_MAX: Record<string, number> = { tiktok: 150, linkedin: 1250, instagram: 2200 };

const length = (text: string) => [...text].length;

/**
 * Catches mistakes the Repliz docs describe. Many of them would otherwise only
 * show up as a failed post at publishing time.
 */
export function findProblems(platform: string, post: PostPayload): string[] {
  const problems: string[] = [];
  const check = (ok: boolean, message: string) => {
    if (!ok) problems.push(message);
  };
  const info = post.additionalInfo ?? {};
  const kinds = post.medias.map((media) => media.type);
  const isSingle = (kind: string) => kinds.length === 1 && kinds[0] === kind;

  const allowed = PLATFORM_TYPES[platform];
  check(!allowed || allowed.includes(post.type), `type "${post.type}" is not supported, use ${allowed?.join(", ")}`);

  switch (post.type) {
    case "text":
      check(kinds.length === 0, "text takes no medias");
      check(post.description.trim() !== "", "text needs a description");
      break;
    case "image":
    case "link":
      check(isSingle("image"), `${post.type} needs exactly 1 image`);
      break;
    case "video":
    case "reel":
      check(isSingle("video"), `${post.type} needs exactly 1 video`);
      break;
    case "album":
      check(kinds.length >= 2, "album needs at least 2 medias");
      check(!kinds.includes("document"), "album cannot contain a document");
      break;
    case "story":
      check(isSingle("image") || isSingle("video"), "story needs exactly 1 image or video");
      break;
    case "document":
      check(platform === "linkedin", "document is LinkedIn only");
      check(isSingle("document"), "document needs exactly 1 PDF");
      check(post.title.trim() !== "", "document needs a title");
      break;
  }
  if (post.type === "link") check(Boolean(post.meta?.url), "link needs meta.url");

  if (post.replies.length > 0) {
    check(platform === "threads" || platform === "twitter", "replies only work on Threads and X");
  }
  const commentMax = FIRST_COMMENT_MAX[platform];
  if (commentMax && info.firstComment) {
    check(length(info.firstComment) <= commentMax, `firstComment is limited to ${commentMax} characters`);
  }

  switch (platform) {
    case "threads":
      // Not in the Repliz docs: Threads itself fails the post at publishing time.
      [post, ...post.replies].forEach((item, index) => {
        const size = length(item.description);
        check(size <= 500, `${index === 0 ? "description" : `reply ${index}`} has ${size} characters, Threads allows 500`);
      });
      break;
    case "youtube":
      check(post.title.trim() !== "", "YouTube needs a title");
      check(length((info.tags ?? []).join("")) <= 500, "YouTube tags are limited to 500 characters in total");
      break;
    case "tiktok":
      if (post.type !== "video") check(length(post.title) <= 90, "TikTok photo titles are limited to 90 characters");
      break;
    case "pinterest":
      check(
        Boolean(info.channel?.id) && info.channel?.type === "board",
        "Pinterest needs additionalInfo.channel with type board (see repliz_list_destinations)",
      );
      break;
    case "shopee":
      check(
        length(post.description) >= 1 && length(post.description) <= 150,
        "Shopee needs a description of 1 to 150 characters",
      );
      break;
    case "google_business":
      if (info.postType === "event" || info.postType === "offer") {
        check(post.title.trim() !== "" && Boolean(info.event), `${info.postType} needs a title and additionalInfo.event`);
      }
      break;
  }
  return problems;
}
