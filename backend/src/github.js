import { exportPlayers } from "./players.js";

class GitHubError extends Error {
  constructor(message, retryAt) {
    super(message);
    this.retryAt = retryAt;
  }
}

const epochSeconds = () => Math.floor(Date.now() / 1000);

function retryTime(headers) {
  if (headers.has("retry-after")) return epochSeconds() + Number(headers.get("retry-after")) || 0;
  if (headers.get("x-ratelimit-remaining") === "0") return Number(headers.get("x-ratelimit-reset")) || 0;
  return 0;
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
  throw new GitHubError(`GitHub ${method} ${path} failed with ${response.status}`, retryTime(response.headers));
}

async function commitFiles(env, files) {
  const branch = `heads/${env.GITHUB_BRANCH}`;
  const parent = (await github(env, "GET", `ref/${branch}`)).object.sha;
  const oldTree = (await github(env, "GET", `commits/${parent}`)).tree.sha;

  const entries = [];
  for (const format of ["json", "csv"]) {
    const blob = await github(env, "POST", "blobs", { content: files[format], encoding: "utf-8" });
    entries.push({ path: `database/players.${format}`, mode: "100644", type: "blob", sha: blob.sha });
  }
  const newTree = (await github(env, "POST", "trees", { base_tree: oldTree, tree: entries })).sha;
  if (newTree === oldTree) return;

  const commit = await github(env, "POST", "commits", {
    message: `Update database: ${files.total} players`,
    tree: newTree,
    parents: [parent],
    // Without this, GitHub shows the token owner's own email. The committer defaults to the author.
    author: env.GITHUB_AUTHOR,
  });
  await github(env, "PATCH", `refs/${branch}`, { sha: commit.sha, force: false });
}

export async function publish(env) {
  const state = await env.DB.prepare("SELECT * FROM sync_state WHERE id = 1").first();
  if (state.revision === state.published_revision || epochSeconds() < state.retry_after) return;

  try {
    const files = await exportPlayers(env.DB);
    await commitFiles(env, files);
    await env.DB.prepare(
      `UPDATE sync_state SET published_revision = ?1, published_total = ?2, published_at = ?3, retry_after = 0
       WHERE id = 1 AND published_revision < ?1`,
    ).bind(state.revision, files.total, new Date().toISOString()).run();
  } catch (error) {
    if (error.retryAt) {
      await env.DB.prepare("UPDATE sync_state SET retry_after = ?1 WHERE id = 1").bind(error.retryAt).run();
    }
    throw error;
  }
}
