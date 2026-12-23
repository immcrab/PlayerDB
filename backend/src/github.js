// SQLite builds the file text, which keeps Worker CPU time low. D1 caps one value at 2 MB;
// a row is under 60 bytes in either format, so 20,000 rows stay well inside that.
const ROWS_PER_CHUNK = 20_000;

/** Error for a failed GitHub call. `retryAt` is in epoch seconds, 0 when GitHub gave no hint. */
class GitHubError extends Error {
  constructor(message, retryAt) {
    super(message);
    this.retryAt = retryAt;
  }
}

async function github(env, method, path, body) {
  const response = await fetch(`${env.GITHUB_API}/repos/${env.GITHUB_REPO}/git/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "PlayerDB",
    },
    body: body && JSON.stringify(body),
  });
  if (response.ok) return response.json();

  const { headers, status } = response;
  let retryAt = 0;
  if (headers.has("retry-after")) {
    retryAt = Math.floor(Date.now() / 1000) + Number(headers.get("retry-after"));
  } else if (headers.get("x-ratelimit-remaining") === "0") {
    retryAt = Number(headers.get("x-ratelimit-reset"));
  }
  throw new GitHubError(`GitHub ${method} ${path} failed with ${status}`, retryAt || 0);
}

/** Reads every player in ID order and returns both file bodies. */
async function readDatabase(env) {
  const jsonParts = [];
  const csvParts = [];
  let total = 0;
  let last = "";
  for (;;) {
    const chunk = await env.DB.prepare(
      `SELECT COUNT(*) AS count, MAX(user_id) AS last,
              group_concat(json_object('user_id', user_id, 'username', username), ',' || char(10)) AS json,
              group_concat(user_id || ',' || username, char(10)) AS csv
       FROM (SELECT user_id, username FROM players WHERE user_id > ?1 ORDER BY user_id LIMIT ?2)`,
    ).bind(last, ROWS_PER_CHUNK).first();
    if (chunk.count > 0) {
      jsonParts.push(chunk.json);
      csvParts.push(chunk.csv);
      total += chunk.count;
      last = chunk.last;
    }
    if (chunk.count < ROWS_PER_CHUNK) break;
  }
  return {
    total,
    json: total ? `[\n${jsonParts.join(",\n")}\n]\n` : "[]\n",
    csv: ["user_id,username", ...csvParts].join("\n") + "\n",
  };
}

/** Commits both files at once. The ref update is not forced, so a concurrent push is never lost. */
async function commit(env, database) {
  const ref = `heads/${env.GITHUB_BRANCH}`;
  const parent = (await github(env, "GET", `ref/${ref}`)).object.sha;
  const baseTree = (await github(env, "GET", `commits/${parent}`)).tree.sha;

  const files = { "database/players.json": database.json, "database/players.csv": database.csv };
  const tree = [];
  for (const [path, content] of Object.entries(files)) {
    const blob = await github(env, "POST", "blobs", { content, encoding: "utf-8" });
    tree.push({ path, mode: "100644", type: "blob", sha: blob.sha });
  }
  const newTree = await github(env, "POST", "trees", { base_tree: baseTree, tree });
  if (newTree.sha === baseTree) return;

  const created = await github(env, "POST", "commits", {
    message: `Update database: ${database.total} players`,
    tree: newTree.sha,
    parents: [parent],
  });
  await github(env, "PATCH", `refs/${ref}`, { sha: created.sha, force: false });
}

/**
 * Publishes the database when it changed since the last commit. A failure leaves
 * `published_revision` behind, so the next cron run tries again.
 */
export async function publish(env) {
  const now = Math.floor(Date.now() / 1000);
  const state = await env.DB.prepare("SELECT * FROM sync_state WHERE id = 1").first();
  if (state.revision === state.published_revision || now < state.retry_after) return;

  try {
    const database = await readDatabase(env);
    await commit(env, database);
    // The revision was read before the data, so a change made meanwhile is published next time.
    await env.DB.prepare(
      `UPDATE sync_state SET published_revision = ?1, published_total = ?2, published_at = ?3, retry_after = 0
       WHERE id = 1 AND published_revision < ?1`,
    ).bind(state.revision, database.total, new Date().toISOString()).run();
  } catch (error) {
    if (error instanceof GitHubError && error.retryAt) {
      await env.DB.prepare("UPDATE sync_state SET retry_after = ?1 WHERE id = 1").bind(error.retryAt).run();
    }
    throw error;
  }
}
