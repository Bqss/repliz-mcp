import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { readConfig } from "../dist/config.js";
import { createServer } from "../dist/server.js";

const FUTURE = new Date(Date.now() + 86_400_000).toISOString();
const PAST = "2020-01-01T10:00:00+07:00";
const IMAGE = { type: "image", url: "https://cdn.example.com/a.jpg" };
const VIDEO = { type: "video", url: "https://cdn.example.com/a.mp4" };

const accounts = {
  ig: { _id: "ig", type: "instagram", username: "brand.ig", isConnected: true, token: { access: "SECRET" } },
  tt: { _id: "tt", type: "tiktok", username: "brand.tt", isConnected: true },
  off: { _id: "off", type: "tiktok", username: "brand.off", isConnected: false },
  pin: { _id: "pin", type: "pinterest", username: "brand.pin", isConnected: true },
  th: { _id: "th", type: "threads", username: "brand.th", isConnected: true },
  tg: { _id: "tg", type: "telegram", username: "brand.tg", isConnected: true },
};

let api, baseUrl, dir, calls, overrides, schedules;

const callsTo = (method, prefix) => calls.filter((c) => c.method === method && c.path.startsWith(prefix));

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "repliz-mcp-"));
  api = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    const url = new URL(req.url, baseUrl);
    const call = { method: req.method, path: url.pathname, query: url.searchParams, headers: req.headers, raw };
    if (req.headers["content-type"] === "application/json") call.body = JSON.parse(raw);
    calls.push(call);
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };

    const override = overrides.find((o) => o.match(call));
    if (override) return send(...override.reply());

    const last = url.pathname.split("/").pop();
    const route = `${req.method} ${url.pathname}`;
    if (route === "GET /public/account") {
      const docs = Object.values(accounts);
      return send(200, { docs, page: 1, totalPages: 1, totalDocs: docs.length });
    }
    if (route.startsWith("GET /public/account/")) {
      return accounts[last] ? send(200, accounts[last]) : send(404, { code: 404, message: "account not found" });
    }
    if (route === "POST /public/schedule") return send(200, { scheduleId: `s-${call.body.accountId}` });
    if (route.startsWith("GET /public/schedule/")) {
      return schedules[last] ? send(200, schedules[last]) : send(404, { code: 404, message: "schedule not found" });
    }
    if (route === "GET /public/addon/telegram/channel") {
      return send(200, { docs: [{ id: "-1", name: "News", type: "channel", picture: "data:image/jpeg;base64,AAAA" }] });
    }
    if (route === "POST /public/storage/file/init") {
      return send(200, { id: "f1", upload: `${baseUrl}/r2/f1?sig=x`, url: "https://storage.repliz.com/f1.png" });
    }
    if (route === "PUT /r2/f1") return send(200);
    if (["PUT", "DELETE", "POST"].includes(req.method)) return send(204);
    return send(404, { code: 404, message: "no route" });
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${api.address().port}`;
});

after(async () => {
  api.close();
  api.closeAllConnections();
  await rm(dir, { recursive: true, force: true });
});

beforeEach(() => {
  calls = [];
  overrides = [];
  schedules = {
    p1: {
      _id: "p1", status: "pending", accountId: "ig", account: accounts.ig, type: "image", title: "", topic: "",
      description: "old caption", medias: [{ ...IMAGE, _id: "m1" }], meta: { title: "", description: "", url: "" },
      additionalInfo: { firstComment: "hi", collaborators: ["a"] }, replies: [], scheduleAt: FUTURE,
    },
    done: { _id: "done", status: "success", accountId: "ig", account: accounts.ig, scheduleAt: PAST },
    bad: { _id: "bad", status: "error", errorMessage: "token expired", accountId: "ig", scheduleAt: PAST },
  };
});

async function connect(env = {}) {
  const config = readConfig({
    REPLIZ_BASE_URL: baseUrl, REPLIZ_ACCESS_KEY: "ak", REPLIZ_SECRET_KEY: "sk", ...env,
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([createServer(config).connect(a), client.connect(b)]);
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = result.content[0].text;
    let data = text;
    try { data = JSON.parse(text); } catch {}
    return { isError: Boolean(result.isError), data, text };
  };
  return { client, call };
}

test("lists accounts with basic auth, array filters, and no tokens", async () => {
  const { call } = await connect();
  const { data, text } = await call("repliz_list_accounts", { platforms: ["instagram", "tiktok"], status: "connected" });
  assert.equal(data.accounts[0].id, "ig");
  assert.ok(!text.includes("SECRET"));
  assert.equal(calls[0].headers.authorization, `Basic ${Buffer.from("ak:sk").toString("base64")}`);
  assert.deepEqual(calls[0].query.getAll("types[]"), ["instagram", "tiktok"]);
  assert.equal(calls[0].query.get("limit"), "20");
});

test("schedules one post per account with per-target overrides", async () => {
  const { call } = await connect();
  const { data, isError } = await call("repliz_create_schedule", {
    type: "video", medias: [VIDEO], description: "shared", scheduleAt: FUTURE,
    additionalInfo: { isAiGenerated: true },
    targets: [{ accountId: "ig" }, { accountId: "tt", description: "for tiktok", additionalInfo: { isDuetDisabled: true } }],
  });
  assert.equal(isError, false);
  assert.equal(data.created, 2);
  const [ig, tt] = callsTo("POST", "/public/schedule").map((c) => c.body);
  assert.equal(ig.description, "shared");
  assert.deepEqual(ig.additionalInfo, { isAiGenerated: true });
  assert.equal(tt.description, "for tiktok");
  assert.deepEqual(tt.additionalInfo, { isAiGenerated: true, isDuetDisabled: true });
  assert.equal(tt.accountId, "tt");
});

test("creates nothing when any target is invalid", async () => {
  const { call } = await connect();
  const { data, isError } = await call("repliz_create_schedule", {
    type: "image", medias: [IMAGE], scheduleAt: FUTURE,
    targets: [{ accountId: "ig" }, { accountId: "off" }, { accountId: "pin" }],
  });
  assert.equal(isError, true);
  assert.match(data.problems.join("\n"), /brand\.off: disconnected/);
  assert.match(data.problems.join("\n"), /brand\.pin: Pinterest needs/);
  assert.equal(callsTo("POST", "/public/schedule").length, 0);
});

test("rejects past, missing, offset-less and conflicting times", async () => {
  const { call } = await connect();
  const base = { type: "image", medias: [IMAGE], targets: [{ accountId: "ig" }] };
  for (const extra of [
    { scheduleAt: PAST }, {}, { scheduleAt: "2099-01-01T10:00:00" }, { scheduleAt: FUTURE, publishNow: true },
  ]) {
    assert.equal((await call("repliz_create_schedule", { ...base, ...extra })).isError, true, JSON.stringify(extra));
  }
  assert.equal(callsTo("POST", "/public/schedule").length, 0);
  assert.equal((await call("repliz_create_schedule", { ...base, publishNow: true })).data.created, 1);
});

test("catches captions too long for Threads, and a shorter override fixes it", async () => {
  const { call } = await connect();
  const post = { type: "image", medias: [IMAGE], description: "x".repeat(501), scheduleAt: FUTURE };
  const long = await call("repliz_create_schedule", { ...post, targets: [{ accountId: "ig" }, { accountId: "th" }] });
  assert.deepEqual(long.data.problems, ["threads brand.th: description has 501 characters, Threads allows 500"]);
  const fixed = await call("repliz_create_schedule", {
    ...post, targets: [{ accountId: "ig" }, { accountId: "th", description: "x".repeat(500) }],
  });
  assert.equal(fixed.data.created, 2);
});

test("dryRun creates nothing", async () => {
  const { call } = await connect();
  const { data } = await call("repliz_create_schedule", {
    type: "image", medias: [IMAGE], scheduleAt: FUTURE, dryRun: true, targets: [{ accountId: "ig" }],
  });
  assert.equal(data.posts[0].account.username, "brand.ig");
  assert.equal(callsTo("POST", "/public/schedule").length, 0);
});

test("reports partial failure and never retries a write", async () => {
  overrides.push({
    match: (c) => c.method === "POST" && c.path === "/public/schedule" && c.body.accountId === "tt",
    reply: () => [503, { message: "busy" }],
  });
  const { call } = await connect();
  const { data, isError } = await call("repliz_create_schedule", {
    type: "image", medias: [IMAGE], scheduleAt: FUTURE, targets: [{ accountId: "ig" }, { accountId: "tt" }],
  });
  assert.equal(isError, true);
  assert.deepEqual([data.created, data.failed], [1, 1]);
  assert.equal(data.results[0].scheduleId, "s-ig");
  assert.equal(callsTo("POST", "/public/schedule").length, 2);
});

test("retries reads on temporary errors", async () => {
  let failures = 1;
  overrides.push({ match: (c) => c.path === "/public/account" && failures-- > 0, reply: () => [503, {}] });
  const { call } = await connect();
  assert.equal((await call("repliz_list_accounts")).isError, false);
  assert.equal(calls.length, 2);
});

test("update keeps untouched fields and merges additionalInfo", async () => {
  const { call } = await connect();
  const { isError } = await call("repliz_update_schedule", {
    scheduleId: "p1", description: "new", additionalInfo: { firstComment: "changed" },
  });
  assert.equal(isError, false);
  const { body } = callsTo("PUT", "/public/schedule/p1")[0];
  assert.deepEqual(body, {
    title: "", description: "new", topic: "", type: "image", medias: [IMAGE],
    additionalInfo: { firstComment: "changed", collaborators: ["a"] }, replies: [], scheduleAt: FUTURE,
  });
});

test("does not update published posts or retry posts that did not fail", async () => {
  const { call } = await connect();
  assert.equal((await call("repliz_update_schedule", { scheduleId: "done", description: "x" })).isError, true);
  assert.equal((await call("repliz_retry_schedule", { scheduleId: "p1" })).isError, true);
  assert.equal(callsTo("PUT", "/").length, 0);
  assert.equal((await call("repliz_retry_schedule", { scheduleId: "bad" })).data.previousError, "token expired");
  assert.equal(callsTo("PUT", "/public/schedule/bad/retry").length, 1);
});

test("deletes only with confirm", async () => {
  const { call } = await connect();
  const preview = await call("repliz_delete_schedules", { scheduleIds: ["p1", "nope"] });
  assert.equal(preview.data.deleted, false);
  assert.equal(preview.data.wouldDelete[0].description, "old caption");
  assert.equal((await call("repliz_delete_files", { fileIds: ["f1"] })).data.deleted, false);
  assert.equal(callsTo("DELETE", "/").length, 0);

  await call("repliz_delete_schedules", { scheduleIds: ["p1"], confirm: true });
  await call("repliz_delete_schedules", { scheduleIds: ["p1", "bad"], confirm: true });
  const [one, many] = callsTo("DELETE", "/");
  assert.equal(one.path, "/public/schedule/p1");
  assert.equal(many.path, "/public/schedule/mass");
  assert.deepEqual(many.query.getAll("scheduleIds[]"), ["p1", "bad"]);
});

test("rejects IDs that would change the request path", async () => {
  const { call } = await connect();
  assert.equal((await call("repliz_delete_schedules", { scheduleIds: ["../account/ig"], confirm: true })).isError, true);
  assert.equal(calls.length, 0);
});

test("uploads in three steps without leaking credentials to storage", async () => {
  const file = path.join(dir, "photo.png");
  await writeFile(file, "image-bytes");
  const { call } = await connect();
  const { data } = await call("repliz_upload_media", { filePath: file });
  assert.equal(data.url, "https://storage.repliz.com/f1.png");
  const [init, put, complete] = calls;
  assert.deepEqual(init.body, { filename: "photo.png", size: 11, mimetype: "image/png" });
  assert.equal(put.raw, "image-bytes");
  assert.equal(put.headers["content-type"], "image/png");
  assert.equal(put.headers["content-length"], "11");
  assert.equal(put.headers.authorization, undefined);
  assert.equal(complete.path, "/public/storage/file/f1/complete");
});

test("does not complete an upload that storage rejected", async () => {
  const file = path.join(dir, "fail.png");
  await writeFile(file, "x");
  overrides.push({ match: (c) => c.path === "/r2/f1", reply: () => [403, {}] });
  const { call } = await connect();
  const { isError, text } = await call("repliz_upload_media", { filePath: file });
  assert.equal(isError, true);
  assert.match(text, /403/);
  assert.equal(callsTo("POST", "/public/storage/file/f1/complete").length, 0);
});

test("refuses to upload non-media, disguised links and files outside the allowed folders", async () => {
  const secret = path.join(dir, "secret.env");
  const link = path.join(dir, "link.png");
  const image = path.join(dir, "ok.png");
  await writeFile(secret, "KEY=1");
  await symlink(secret, link);
  await writeFile(image, "x");
  const { call } = await connect();
  assert.equal((await call("repliz_upload_media", { filePath: secret })).isError, true);
  assert.equal((await call("repliz_upload_media", { filePath: link })).isError, true);
  const limited = await connect({ REPLIZ_UPLOAD_DIRS: "/usr/share" });
  assert.equal((await limited.call("repliz_upload_media", { filePath: image })).isError, true);
  assert.equal(calls.length, 0);
  const allowed = await connect({ REPLIZ_UPLOAD_DIRS: dir });
  assert.equal((await allowed.call("repliz_upload_media", { filePath: image })).isError, false);
});

test("picks destinations by platform and drops inline images", async () => {
  const { call } = await connect();
  const { data, text } = await call("repliz_list_destinations", { accountId: "tg" });
  assert.equal(data.destinations[0].id, "-1");
  assert.ok(!text.includes("base64"));
  assert.deepEqual((await call("repliz_list_destinations", { accountId: "ig" })).data.destinations, []);
});

test("read-only mode has no write tools, and a typo in the flag is an error", async () => {
  const names = async (env) => (await (await connect(env)).client.listTools()).tools;
  const readOnly = await names({ REPLIZ_READ_ONLY: "true" });
  assert.ok(readOnly.length > 0 && readOnly.every((tool) => tool.annotations.readOnlyHint));
  assert.equal((await names({})).length, readOnly.length + 6);
  assert.throws(() => readConfig({ REPLIZ_READ_ONLY: "yes please" }));
});

test("explains missing and wrong credentials", async () => {
  const missing = await connect({ REPLIZ_ACCESS_KEY: "" });
  assert.match((await missing.call("repliz_list_accounts")).text, /credentials are missing/);
  assert.equal(calls.length, 0);
  overrides.push({ match: () => true, reply: () => [401, { code: 401, message: "unauthorize" }] });
  const wrong = await connect();
  assert.match((await wrong.call("repliz_list_accounts")).text, /401: unauthorize.*REPLIZ_ACCESS_KEY/);
});

test("runs over stdio from another directory", async () => {
  const entry = fileURLToPath(new URL("../dist/index.js", import.meta.url));
  const transport = new StdioClientTransport({
    command: process.execPath, args: [entry], cwd: os.tmpdir(), stderr: "ignore",
    env: { REPLIZ_BASE_URL: baseUrl, REPLIZ_ACCESS_KEY: "ak", REPLIZ_SECRET_KEY: "sk", REPLIZ_READ_ONLY: "false" },
  });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  const result = await client.callTool({ name: "repliz_list_accounts", arguments: {} });
  await client.close();
  assert.match(result.content[0].text, /brand\.ig/);
});

test("cleans up only old, fully-published self-hosted media files", async () => {
  const mediaRoot = await mkdtemp(path.join(dir, "media-"));
  const subDir = path.join(mediaRoot, "2026");
  const outsideFile = path.join(dir, "outside.png");
  await mkdir(subDir);
  await writeFile(outsideFile, "outside");

  const oldDate = new Date(Date.now() - 72 * 3_600_000);
  const recentDate = new Date(Date.now() - 2 * 3_600_000);
  const put = async (rel, content, mtime = oldDate) => {
    const full = path.join(mediaRoot, rel);
    await writeFile(full, content);
    await utimes(full, mtime, mtime);
    return full;
  };

  await put("old-done.mp4", "12345");
  await put("2026/reply thumb.jpg", "abc");
  await put("shared-pending.jpg", "keep-pending");
  await put("failed.jpg", "keep-failed");
  await put("recent-post.jpg", "keep-recent-post");
  await put("recent-file.jpg", "keep-recent-file", recentDate);
  await put("orphan.jpg", "keep-orphan");
  await put("notes.txt", "keep-non-media");
  await put(".hidden.jpg", "keep-dotfile");
  await symlink(outsideFile, path.join(mediaRoot, "escape.png"));

  const pages = [
    [
      {
        _id: "s1", status: "success", scheduleAt: oldDate.toISOString(), updatedAt: oldDate.toISOString(),
        medias: [
          { type: "video", url: "https://media.example.com/posts/old-done.mp4" },
          { type: "image", url: "https://media.example.com/posts/shared-pending.jpg" },
        ],
      },
      {
        _id: "s2", status: "pending", scheduleAt: FUTURE,
        medias: [{ type: "image", url: "https://media.example.com/posts/shared-pending.jpg" }],
      },
    ],
    [
      {
        _id: "s3", status: "success", scheduleAt: oldDate.toISOString(), updatedAt: oldDate.toISOString(),
        medias: [],
        replies: [{ medias: [{ type: "image", url: "https://other.example.com/x.jpg", thumbnail: "https://media.example.com/posts/2026/reply%20thumb.jpg" }] }],
      },
      {
        _id: "s4", status: "error", scheduleAt: oldDate.toISOString(), updatedAt: oldDate.toISOString(),
        medias: [{ type: "image", url: "https://media.example.com/posts/failed.jpg" }],
      },
      {
        _id: "s5", status: "success", scheduleAt: recentDate.toISOString(), updatedAt: recentDate.toISOString(),
        medias: [{ type: "image", url: "https://media.example.com/posts/recent-post.jpg" }],
      },
      {
        _id: "s6", status: "success", scheduleAt: oldDate.toISOString(), updatedAt: oldDate.toISOString(),
        medias: [{ type: "image", url: "https://media.example.com/posts/recent-file.jpg" }],
      },
    ],
  ];

  overrides.push({
    match: (c) => c.method === "GET" && c.path === "/public/schedule",
    reply: () => {
      const last = calls.at(-1);
      const p = Number(last.query.get("page"));
      return [200, { docs: pages[p - 1] ?? [], page: p, totalPages: pages.length, totalDocs: 6 }];
    },
  });

  // Not registered unless both env vars are configured.
  const withoutMedia = await (await connect()).client.listTools();
  assert.ok(!withoutMedia.tools.some((t) => t.name === "repliz_cleanup_local_media"));
  assert.throws(() => readConfig({ REPLIZ_MEDIA_DIR: mediaRoot }));
  assert.throws(() => readConfig({ REPLIZ_MEDIA_BASE_URL: "https://media.example.com/posts" }));
  assert.throws(() => readConfig({ REPLIZ_MEDIA_DIR: "relative/dir", REPLIZ_MEDIA_BASE_URL: "https://media.example.com" }));

  const { call, client } = await connect({
    REPLIZ_MEDIA_DIR: mediaRoot,
    REPLIZ_MEDIA_BASE_URL: "https://media.example.com/posts/",
  });
  assert.ok((await client.listTools()).tools.some((t) => t.name === "repliz_cleanup_local_media"));

  const preview = await call("repliz_cleanup_local_media", { minAgeHours: 48 });
  assert.equal(preview.isError, false);
  assert.equal(preview.data.deleted, false);
  assert.deepEqual(preview.data.wouldDelete.map((f) => f.file).sort(), ["2026/reply thumb.jpg", "old-done.mp4"]);
  assert.equal(preview.data.wouldFreeBytes, 8);
  assert.deepEqual(preview.data.skipped.active.map((f) => f.file).sort(), ["failed.jpg", "shared-pending.jpg"]);
  assert.deepEqual(preview.data.skipped.tooRecent.map((f) => f.file).sort(), ["recent-file.jpg", "recent-post.jpg"]);
  assert.deepEqual(preview.data.skipped.unreferenced, ["orphan.jpg"]);

  const applied = await call("repliz_cleanup_local_media", { minAgeHours: 48, confirm: true });
  assert.equal(applied.isError, false);
  assert.equal(applied.data.deleted, true);
  assert.deepEqual(applied.data.deletedFiles.map((f) => f.file).sort(), ["2026/reply thumb.jpg", "old-done.mp4"]);
  assert.equal(applied.data.freedBytes, 8);
  assert.equal(applied.data.failed.length, 0);

  // Outside target and kept files still exist.
  const { stat } = await import("node:fs/promises");
  await assert.rejects(() => stat(path.join(mediaRoot, "old-done.mp4")));
  await assert.rejects(() => stat(path.join(mediaRoot, "2026/reply thumb.jpg")));
  for (const kept of ["shared-pending.jpg", "failed.jpg", "recent-post.jpg", "recent-file.jpg", "orphan.jpg", "notes.txt", ".hidden.jpg"]) {
    assert.ok((await stat(path.join(mediaRoot, kept))).isFile(), kept);
  }
  assert.ok((await stat(outsideFile)).isFile());
});

test("aborts local cleanup on malformed schedule pagination", async () => {
  const mediaRoot = await mkdtemp(path.join(dir, "media-bad-"));
  await writeFile(path.join(mediaRoot, "a.jpg"), "x");
  overrides.push({
    match: (c) => c.method === "GET" && c.path === "/public/schedule",
    reply: () => [200, { docs: [], page: 1 }],
  });
  const { call } = await connect({
    REPLIZ_MEDIA_DIR: mediaRoot,
    REPLIZ_MEDIA_BASE_URL: "https://media.example.com",
  });
  const res = await call("repliz_cleanup_local_media", { confirm: true });
  assert.equal(res.isError, true);
  assert.match(res.text, /pagination metadata/);
});
