import { exportPlayers, findPlayer, listPlayers, savePlayers, siteStats } from "./players.js";
import { publish } from "./github.js";
import { announce } from "./discord.js";

const SITE = "https://playerdb.cmods.lol";
const MAX_BODY_BYTES = 16 * 1024;
const MAX_BATCH = 50;

const USER_ID = /^[0-9A-F]{8,16}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const FILE_PATH = /^\/(raw|download)\/players\.(json|csv)$/;
const PLAYER_PATH = /^\/api\/players\/([^/]+)$/;

const today = () => new Date().toISOString().slice(0, 10);
const cleanName = (name) => name.replace(/[^0-9A-Za-z]/g, "").toUpperCase().slice(0, 12);
const cleanId = (id) => id.trim().toUpperCase();

function reply(body, status = 200, headers = {}) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers },
  });
}

const refuse = (status, error, retryAfter) =>
  reply({ error }, status, retryAfter ? { "Retry-After": String(retryAfter) } : {});

function sender(request) {
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  return ip.includes(":") ? ip.split("::")[0].split(":").slice(0, 4).join(":") : ip;
}

async function overLimit(limiter, request) {
  const { success } = await limiter.limit({ key: sender(request) });
  return !success;
}

function readableRecords(players) {
  const names = new Map();
  for (const player of players) {
    if (typeof player?.user_id !== "string" || typeof player?.username !== "string") continue;
    const id = cleanId(player.user_id);
    const name = cleanName(player.username);
    if (USER_ID.test(id) && name) names.set(id, name);
  }
  return [...names].map(([id, name]) => ({ id, name }));
}

async function receiveSubmission(request, env, context) {
  if (await overLimit(env.SUBMIT_LIMIT, request)) return refuse(429, "Too many submissions.", 60);

  const length = Number(request.headers.get("Content-Length"));
  if (!length) return refuse(411, "Content-Length is required.");
  if (length > MAX_BODY_BYTES) return refuse(413, "Submission is too large.");

  const body = await request.json().catch(() => null);
  if (typeof body?.contributor_id !== "string" || !UUID.test(body.contributor_id)) {
    return refuse(400, "contributor_id must be a lower-case UUID.");
  }
  const { players } = body;
  if (!Array.isArray(players) || players.length < 1 || players.length > MAX_BATCH) {
    return refuse(400, `players must hold 1 to ${MAX_BATCH} records.`);
  }

  const records = readableRecords(players);
  const saved = await savePlayers(env.DB, records, {
    contributor: body.contributor_id,
    sender: sender(request),
    day: today(),
  });
  if (saved === null) return refuse(429, "Daily limit reached.", 3600);
  if (saved.added.length > 0) context.waitUntil(announce(env, saved.added));
  return reply({ accepted: records.length, rejected: players.length - records.length, changed: saved.changed });
}

async function sendPage(env, params) {
  const by = params.get("by") === "user_id" ? "user_id" : "username";
  const typed = params.get("q") ?? "";
  const prefix = by === "user_id" ? cleanId(typed).slice(0, 16) : cleanName(typed);
  if (typed.trim() && !/^[0-9A-Z]+$/.test(prefix)) return reply({ players: [], next: null });
  return reply(await listPlayers(env.DB, by, prefix, params.get("after") ?? ""));
}

async function sendPlayer(env, typed) {
  const id = cleanId(typed);
  const player = USER_ID.test(id) && (await findPlayer(env.DB, id));
  return player ? reply(player) : refuse(404, "Player not found.");
}

async function sendFile(request, env, context, [path, mode, format]) {
  const cacheKey = SITE + path;
  const cached = await caches.default.match(cacheKey);
  if (cached) return cached;
  if (await overLimit(env.FILE_LIMIT, request)) return refuse(429, "Too many file requests.", 60);

  const files = await exportPlayers(env.DB);
  const headers = {
    "Content-Type": "text/plain; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "public, max-age=60",
    "Access-Control-Allow-Origin": "*",
  };
  if (mode === "download") headers["Content-Disposition"] = `attachment; filename="players.${format}"`;
  const response = new Response(files[format], { headers });
  context.waitUntil(caches.default.put(cacheKey, response.clone()));
  return response;
}

async function answer(request, env, context) {
  const url = new URL(request.url);
  const { pathname } = url;

  if (request.method === "POST" && pathname === "/api/submissions") {
    return receiveSubmission(request, env, context);
  }
  if (request.method !== "GET") return refuse(405, "Method not allowed.");
  if (url.hostname.endsWith(".workers.dev")) return Response.redirect(SITE + pathname + url.search, 301);

  const file = pathname.match(FILE_PATH);
  if (file) return sendFile(request, env, context, file);

  if (await overLimit(env.READ_LIMIT, request)) return refuse(429, "Too many requests.", 60);
  const response = await readApi(env, url);
  response.headers.set("Access-Control-Allow-Origin", "*");
  return response;
}

async function readApi(env, { pathname, searchParams }) {
  if (pathname === "/api/players") return sendPage(env, searchParams);
  if (pathname === "/api/stats") return reply(await siteStats(env.DB));
  const player = pathname.match(PLAYER_PATH);
  if (player) return sendPlayer(env, player[1]);
  return refuse(404, "Not found.");
}

export default {
  async fetch(request, env, context) {
    try {
      return await answer(request, env, context);
    } catch (error) {
      console.error(request.method, new URL(request.url).pathname, error);
      return refuse(500, "Server error. Try again later.");
    }
  },

  async scheduled(_event, env) {
    await env.DB.prepare("DELETE FROM daily_usage WHERE day < ?1").bind(today()).run();
    await publish(env);
  },
};
