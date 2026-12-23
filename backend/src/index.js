import { readDatabase } from "./database.js";
import { publish } from "./github.js";

const MAX_BODY_BYTES = 16 * 1024;
const MAX_BATCH = 50;
const DAILY_RECORDS_PER_CLIENT = 3000;
const PAGE_SIZE = 100;

const USER_ID = /^[0-9A-F]{8,16}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const FILE_PATH = /^\/(raw|download)\/players\.(json|csv)$/;

const json = (body, status = 200, headers = {}) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });

const today = () => new Date().toISOString().slice(0, 10);

/** Same rule the game uses for names: ASCII letters and digits, upper case, at most 12. */
const normalizeUsername = (value) => value.replace(/[^0-9A-Za-z]/g, "").toUpperCase().slice(0, 12);
const normalizeUserId = (value) => value.trim().toUpperCase();

/** Groups requests by address. IPv6 is cut to its /64, since one user controls a whole /64. */
function clientKey(request) {
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  return ip.includes(":") ? ip.split("::")[0].split(":").slice(0, 4).join(":") : ip;
}

/** Returns valid records keyed by ID, so a repeated ID inside one batch collapses to one record. */
function validRecords(players) {
  const records = new Map();
  for (const player of players) {
    if (typeof player?.user_id !== "string" || typeof player?.username !== "string") continue;
    const userId = normalizeUserId(player.user_id);
    const username = normalizeUsername(player.username);
    if (USER_ID.test(userId) && username) records.set(userId, username);
  }
  return records;
}

async function submit(request, env) {
  const client = clientKey(request);
  if (!(await env.SUBMIT_LIMIT.limit({ key: client })).success) {
    return json({ error: "Too many submissions. Try again in a minute." }, 429, { "Retry-After": "60" });
  }

  const length = Number(request.headers.get("Content-Length"));
  if (!length) return json({ error: "Content-Length is required." }, 411);
  if (length > MAX_BODY_BYTES) return json({ error: "Submission is too large." }, 413);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Body must be JSON." }, 400);
  }
  const { contributor_id: contributorId, players } = body ?? {};
  if (typeof contributorId !== "string" || !UUID.test(contributorId)) {
    return json({ error: "contributor_id must be a lower-case UUID." }, 400);
  }
  if (!Array.isArray(players) || players.length < 1 || players.length > MAX_BATCH) {
    return json({ error: `players must hold 1 to ${MAX_BATCH} records.` }, 400);
  }

  const records = validRecords(players);
  if (records.size === 0) return json({ accepted: 0, rejected: players.length, changed: 0 });

  const quota = await env.DB.prepare(
    `INSERT INTO daily_usage (client, day, records) VALUES (?1, ?2, ?3)
     ON CONFLICT (client, day) DO UPDATE SET records = records + excluded.records
     WHERE records + excluded.records <= ?4
     RETURNING records`,
  ).bind(client, today(), records.size, DAILY_RECORDS_PER_CLIENT).first();
  if (!quota) return json({ error: "Daily limit reached." }, 429, { "Retry-After": "3600" });

  const rows = JSON.stringify([...records].map(([id, name]) => ({ id, name })));
  // D1 runs a batch as one transaction, so the data and its revision always move together.
  const [upsert] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO players (user_id, username)
       SELECT value ->> 'id', value ->> 'name' FROM json_each(?1)
       WHERE value ->> 'id' NOT IN (SELECT user_id FROM removed_players)
       ON CONFLICT (user_id) DO UPDATE SET username = excluded.username
       WHERE username <> excluded.username
       RETURNING 1`,
    ).bind(rows),
    env.DB.prepare("UPDATE sync_state SET revision = revision + 1 WHERE id = 1 AND changes() > 0"),
    env.DB.prepare("INSERT INTO contributors VALUES (?1) ON CONFLICT DO NOTHING").bind(contributorId),
  ]);

  return json({
    accepted: records.size,
    rejected: players.length - records.size,
    changed: upsert.results.length,
  });
}

/**
 * Lists players in order of `by`, one page at a time. `q` keeps those that start with it.
 * `after` is the `next` value of the previous page.
 */
async function listPlayers(request, env, url) {
  if (!(await env.READ_LIMIT.limit({ key: clientKey(request) })).success) {
    return json({ error: "Too many requests. Try again in a minute." }, 429, { "Retry-After": "60" });
  }
  const raw = url.searchParams.get("q") ?? "";
  const byId = url.searchParams.get("by") === "user_id";
  const query = byId ? normalizeUserId(raw).slice(0, 16) : normalizeUsername(raw);
  if (raw.trim() && !/^[0-9A-Z]+$/.test(query)) return json({ players: [], next: null });

  const [afterName = "", afterId = ""] = (url.searchParams.get("after") ?? "").split(",");
  // Range form of a prefix match, so the index is used. "~" sorts after every allowed character.
  const statement = byId
    ? `SELECT user_id, username FROM players
       WHERE user_id >= ?1 AND user_id < ?1 || '~' AND user_id > ?2
       ORDER BY user_id LIMIT ?3`
    : `SELECT user_id, username FROM players
       WHERE username >= ?1 AND username < ?1 || '~' AND (username, user_id) > (?4, ?2)
       ORDER BY username, user_id LIMIT ?3`;
  const values = [query, afterId, PAGE_SIZE + 1];
  if (!byId) values.push(afterName);
  const { results } = await env.DB.prepare(statement).bind(...values).all();

  const players = results.slice(0, PAGE_SIZE);
  const last = players.at(-1);
  return json({ players, next: results.length > PAGE_SIZE ? `${last.username},${last.user_id}` : null });
}

async function stats(env) {
  const row = await env.DB.prepare(
    `SELECT total, published_at AS updated_at,
            (SELECT COUNT(*) FROM contributors) AS contributors
     FROM sync_state WHERE id = 1`,
  ).first();
  return json(row, 200, { "Cache-Control": "public, max-age=15" });
}

/** Serves the whole database, as text to read in the browser (`raw`) or as a file to save (`download`). */
async function file(request, env, context, [path, mode, format]) {
  // shortcut: a cache miss reads every row, move large databases to a stored copy.
  const cached = await caches.default.match(request);
  if (cached) return cached;
  if (!(await env.READ_LIMIT.limit({ key: clientKey(request) })).success) {
    return new Response("Too many requests. Try again in a minute.", { status: 429 });
  }
  const database = await readDatabase(env);
  const headers = {
    "Content-Type": "text/plain; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "public, max-age=60",
  };
  if (mode === "download") headers["Content-Disposition"] = `attachment; filename="${path.split("/").pop()}"`;
  const response = new Response(database[format], { headers });
  context.waitUntil(caches.default.put(request, response.clone()));
  return response;
}

export default {
  async fetch(request, env, context) {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;
    try {
      if (route === "POST /api/submissions") return await submit(request, env);
      if (route === "GET /api/players") return await listPlayers(request, env, url);
      if (route === "GET /api/stats") return await stats(env);
      const filePath = request.method === "GET" && url.pathname.match(FILE_PATH);
      if (filePath) return await file(request, env, context, filePath);
      return json({ error: "Not found." }, 404);
    } catch (error) {
      console.error(route, error);
      return json({ error: "Server error. Try again later." }, 500);
    }
  },

  async scheduled(_controller, env) {
    await env.DB.prepare("DELETE FROM daily_usage WHERE day < ?1").bind(today()).run();
    await publish(env);
  },
};
