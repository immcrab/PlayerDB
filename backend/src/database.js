// SQLite builds the file text, which keeps Worker CPU time low. D1 caps one value at 2 MB;
// a row is under 60 bytes in either format, so 20,000 rows stay well inside that.
const ROWS_PER_CHUNK = 20_000;

/** Reads every player in ID order and returns both file bodies. */
export async function readDatabase(env) {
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
