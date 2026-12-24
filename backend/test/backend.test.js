import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const WRANGLER = join(import.meta.dirname, "../node_modules/wrangler/bin/wrangler.js");
const CWD = join(import.meta.dirname, "..");
const state = mkdtempSync(join(tmpdir(), "playerdb-"));

const sha = (value) => createHash("sha1").update(JSON.stringify(value)).digest("hex");

const github = {
  objects: new Map(),
  head: null,
  commits: 0,
  requests: 0,
  failNext: null,
  store(value) {
    const id = sha(value);
    this.objects.set(id, value);
    return id;
  },
  file(path) {
    const tree = this.objects.get(this.objects.get(this.head).tree);
    return this.objects.get(tree[path]).content;
  },
};
github.head = github.store({ tree: github.store({}), parents: [] });

const alerts = [];
let slowDownNextAlert = false;

const githubServer = createServer(async (request, response) => {
  let text = "";
  for await (const part of request) text += part;
  const body = text && JSON.parse(text);
  const reply = (status, value, headers = {}) => {
    response.writeHead(status, { "Content-Type": "application/json", ...headers });
    response.end(typeof value === "string" ? value : JSON.stringify(value));
  };

  if (request.url === "/discord") {
    if (slowDownNextAlert) {
      slowDownNextAlert = false;
      return response.writeHead(429, { "Retry-After": "0.1" }).end();
    }
    alerts.push(body.embeds.map((embed) => embed.fields.map((field) => field.value).join(" ")));
    return response.writeHead(204).end();
  }
  github.requests++;
  if (request.headers.authorization !== "Bearer test-token") return reply(401, {});
  if (github.failNext) {
    const { status, headers } = github.failNext;
    github.failNext = null;
    return reply(status, {}, headers);
  }
  const path = request.url.replace("/repos/immcrab/PlayerDB/git/", "");
  if (path === "ref/heads/main") return reply(200, { object: { sha: github.head } });
  if (path.startsWith("commits/")) return reply(200, { tree: { sha: github.objects.get(path.slice(8)).tree } });
  if (path === "blobs") return reply(201, { sha: github.store({ content: body.content }) });
  if (path === "trees") {
    const tree = { ...github.objects.get(body.base_tree) };
    for (const entry of body.tree) tree[entry.path] = entry.sha;
    return reply(201, { sha: github.store(tree) });
  }
  if (path === "commits") return reply(201, { sha: github.store(body) });
  if (path === "refs/heads/main") {
    assert.equal(body.force, false);
    if (github.objects.get(body.sha).parents[0] !== github.head) return reply(422, {});
    github.head = body.sha;
    github.commits++;
    return reply(200, {});
  }
  reply(404, {});
});

let worker;
let nextClient = 0;

const submit = (players, { ip = `10.0.${nextClient >> 8}.${nextClient++ & 255}`, id = randomUUID() } = {}) =>
  fetch(`${BASE}/api/submissions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
    body: JSON.stringify({ contributor_id: id, players }),
  });
const player = (number, username = `NAME${number}`) => ({
  user_id: number.toString(16).toUpperCase().padStart(16, "A"),
  username,
});
const sync = () => fetch(`${BASE}/cdn-cgi/local/scheduled`);
const published = () => JSON.parse(github.file("database/players.json"));
const sql = (command) => JSON.parse(execFileSync(process.execPath,
  [WRANGLER, "d1", "execute", "playerdb", "--local", "--persist-to", state, "--json", "--command", command],
  { cwd: CWD, encoding: "utf8" }))[0].results;

before(async () => {
  await new Promise((resolve) => githubServer.listen(0, "127.0.0.1", resolve));
  const fake = `http://127.0.0.1:${githubServer.address().port}`;
  execFileSync(process.execPath,
    [WRANGLER, "d1", "migrations", "apply", "playerdb", "--local", "--persist-to", state], { cwd: CWD });
  worker = spawn(process.execPath, [
    WRANGLER, "dev", "--port", PORT, "--ip", "127.0.0.1", "--persist-to", state, "--test-scheduled",
    "--var", `GITHUB_API:${fake}`, "--var", "GITHUB_TOKEN:test-token",
    "--var", `DISCORD_WEBHOOK:${fake}/discord`,
  ], { cwd: CWD, stdio: process.env.DEBUG ? "inherit" : "ignore" });
  for (let attempt = 0; ; attempt++) {
    try {
      await fetch(`${BASE}/api/stats`);
      break;
    } catch (error) {
      if (attempt > 120) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
});

after(async () => {
  const exited = once(worker, "exit");
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", worker.pid, "/t", "/f"]);
  else worker.kill();
  await exited;
  githubServer.close();
  try {
    rmSync(state, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {
  }
});

test("overlapping contributors produce the union, sorted", async () => {
  await submit([player(3), player(1), player(2)]);
  await submit([player(2), player(3), player(4)]);
  assert.equal((await sync()).status, 200);
  assert.deepEqual(published(), [player(1), player(2), player(3), player(4)]);
  assert.equal(github.file("database/players.csv"),
    "user_id,username\n" + [1, 2, 3, 4].map((n) => `${player(n).user_id},NAME${n}\n`).join(""));
  assert.match(github.objects.get(github.head).author.email, /@users\.noreply\.github\.com$/);
});

test("no commit when nothing changed", async () => {
  const { commits, requests } = github;
  assert.equal((await (await submit([player(1)])).json()).changed, 0);
  await sync();
  assert.equal(github.commits, commits);
  assert.equal(github.requests, requests);
});

test("200 simultaneous submissions of the same IDs store each ID once", async () => {
  const batch = Array.from({ length: 10 }, (_, n) => player(100 + n));
  const responses = await Promise.all(Array.from({ length: 200 }, () => submit(batch)));
  assert.ok(responses.every((response) => response.status === 200));
  const changed = await Promise.all(responses.map(async (response) => (await response.json()).changed));
  assert.equal(changed.reduce((sum, value) => sum + value), 10);
  await sync();
  const ids = published().map((record) => record.user_id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.length, 14);
});

test("IDs and names are normalized; a rename updates the same record", async () => {
  const { user_id: userId } = player(1);
  const response = await submit([
    { user_id: ` ${userId.toLowerCase()} `, username: "old" },
    { user_id: userId, username: "new_name <b>toolong" },
  ]);
  assert.deepEqual(await response.json(), { accepted: 1, rejected: 1, changed: 1 });
  await sync();
  assert.deepEqual(published().filter((record) => record.user_id === userId),
    [{ user_id: userId, username: "NEWNAMEBTOOL" }]);
});

test("bad submissions are refused", async () => {
  const bad = [{ user_id: "XYZ", username: "A" }, { user_id: 5, username: "A" }, null, { ...player(9), username: "=!" }];
  assert.deepEqual(await (await submit(bad)).json(), { accepted: 0, rejected: 4, changed: 0 });
  assert.equal((await submit([player(9)], { id: "nope" })).status, 400);
  assert.equal((await submit([])).status, 400);
  assert.equal((await submit(Array(51).fill(player(9)))).status, 400);
  assert.equal((await submit([{ ...player(9), username: "A".repeat(20_000) }])).status, 413);
  assert.equal((await fetch(`${BASE}/api/players`, { method: "DELETE" })).status, 405);
});

test("rate limit and daily quota return 429", async () => {
  const statuses = [];
  for (let n = 0; n < 12; n++) statuses.push((await submit([player(1, "NEWNAMEBTOOL")], { ip: "10.9.9.9" })).status);
  assert.ok(statuses.includes(200) && statuses.at(-1) === 429, statuses.join());

  const day = new Date().toISOString().slice(0, 10);
  const all = sql("SELECT records FROM daily_usage WHERE client = 'all'")[0].records;
  sql(`INSERT INTO daily_usage VALUES ('10.8.8.8', '${day}', 999)`);
  assert.equal((await submit([player(400), player(401)], { ip: "10.8.8.8" })).status, 429);
  assert.equal((await submit([player(2)], { ip: "10.8.8.8" })).status, 200);
  sql("UPDATE daily_usage SET records = 20000 WHERE client = 'all'");
  assert.equal((await submit([player(400)])).status, 429);
  sql(`UPDATE daily_usage SET records = ${all} WHERE client = 'all'`);
  assert.equal(sql(`SELECT COUNT(*) AS n FROM players WHERE user_id = '${player(400).user_id}'`)[0].n, 0);
});

test("GitHub failure keeps the data and the next run publishes it", async () => {
  const { commits } = github;
  await submit([player(200)]);
  github.failNext = { status: 502 };
  await sync();
  assert.equal(github.commits, commits);
  await sync();
  assert.equal(github.commits, commits + 1);
  assert.ok(published().some((record) => record.user_id === player(200).user_id));
});

test("GitHub rate limit pauses syncing until the given time", async () => {
  await submit([player(201)]);
  github.failNext = { status: 403, headers: { "Retry-After": "2" } };
  await sync();
  const { requests, commits } = github;
  await sync();
  assert.equal(github.requests, requests);
  await new Promise((resolve) => setTimeout(resolve, 3000));
  await sync();
  assert.equal(github.commits, commits + 1);
});

test("removed players disappear and stay out", async () => {
  const { user_id: userId } = player(201);
  sql(`INSERT INTO removed_players VALUES ('${userId}')`);
  assert.equal((await (await submit([player(201)])).json()).changed, 0);
  await sync();
  assert.ok(!published().some((record) => record.user_id === userId));
});

test("a new player counts and is listed before any sync", async () => {
  const stats = async () => (await fetch(`${BASE}/api/stats`)).json();
  const { total } = await stats();
  await submit([player(300, "AAFIRST")]);
  assert.equal((await stats()).total, total + 1);
  const listed = (await (await fetch(`${BASE}/api/players`)).json()).players;
  assert.deepEqual(listed[0], player(300, "AAFIRST"));
  await submit([player(300, "AARENAMED")]);
  assert.equal((await stats()).total, total + 1);
  await sync();
});

test("Discord hears about new players once, not renamed, known or removed ones", async () => {
  const batch = Array.from({ length: 50 }, (_, n) => player(500 + n));
  const about = (number) => alerts.filter((alert) => alert.join().includes(player(number).user_id));
  const heard = async (number) => {
    for (let tries = 0; about(number).length === 0 && tries < 50; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  await submit(batch);
  await heard(549);
  const start = alerts.length;
  await submit(batch);
  await submit([player(500, "RENAMED"), player(201)]);
  slowDownNextAlert = true;
  await submit([player(600), player(601)]);
  await heard(601);

  assert.deepEqual(alerts.slice(start), [600, 601].map((n) => [`NAME${n} \`${player(n).user_id}\``]));
  assert.ok(batch.every((_, n) => about(500 + n).length === 1));
  assert.equal(about(500)[0].length, 5);
  assert.equal(about(201).length, 1);
  await sync();
});

test("search, stats, raw files and downloads", async () => {
  const find = async (params) => (await fetch(`${BASE}/api/players?${params}`)).json();
  assert.deepEqual((await find(`by=user_id&q=${player(2).user_id.toLowerCase()}`)).players, [player(2)]);
  assert.deepEqual((await find("q=name20")).players, [player(200)]);
  assert.deepEqual((await find("q=!!")).players, []);

  const stats = await (await fetch(`${BASE}/api/stats`)).json();
  assert.equal(stats.total, published().length);
  assert.equal(stats.contributors, sql("SELECT COUNT(*) AS n FROM contributors")[0].n);
  assert.ok(Date.parse(stats.updated_at));

  const one = await fetch(`${BASE}/api/players/${player(2).user_id.toLowerCase()}`);
  assert.equal(one.headers.get("Access-Control-Allow-Origin"), "*");
  assert.deepEqual(await one.json(), player(2));
  assert.equal((await fetch(`${BASE}/api/players/${player(999).user_id}`)).status, 404);

  const raw = await fetch(`${BASE}/raw/players.json`);
  assert.equal(raw.headers.get("Content-Disposition"), null);
  assert.deepEqual(await raw.json(), published());
  assert.match((await fetch(`${BASE}/raw/players.csv`)).headers.get("Content-Type"), /^text\/plain/);
  const download = await fetch(`${BASE}/download/players.csv`);
  assert.equal(download.headers.get("Content-Disposition"), 'attachment; filename="players.csv"');
  assert.equal(await download.text(), github.file("database/players.csv"));
  assert.equal((await fetch(`${BASE}/raw/other.json`)).status, 404);
  assert.match(await (await fetch(BASE)).text(), /PlayerDB/);
});

test("scrolling through pages shows every player once, in order", async () => {
  sql(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 350)
       INSERT INTO players SELECT printf('C%015X', i), 'SAMENAME' FROM n`);
  const total = sql("SELECT COUNT(*) AS n FROM players")[0].n;
  for (const by of ["username", "user_id"]) {
    const seen = [];
    let after = "";
    do {
      const page = await (await fetch(`${BASE}/api/players?${new URLSearchParams({ by, after })}`)).json();
      seen.push(...page.players);
      after = page.next;
    } while (after);
    assert.equal(new Set(seen.map((record) => record.user_id)).size, total);
    assert.equal(seen.length, total);
    assert.deepEqual(seen.map((record) => record[by]), seen.map((record) => record[by]).sort());
  }
});

test("more rows than one chunk publish completely and in order", async () => {
  sql(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 45000)
       INSERT INTO players SELECT printf('B%015X', i), 'BULK' || i FROM n`);
  sql("UPDATE sync_state SET revision = revision + 1");
  await sync();
  const ids = published().map((record) => record.user_id);
  assert.equal(ids.length, sql("SELECT COUNT(*) AS n FROM players")[0].n);
  assert.deepEqual(ids, [...new Set(ids)].sort());
  assert.equal(github.file("database/players.csv").trim().split("\n").length, ids.length + 1);
});
