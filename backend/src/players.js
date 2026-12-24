const PAGE_SIZE = 100;
const EXPORT_ROWS = 20_000;
const DAILY_CHANGES_PER_SENDER = 1000;
const DAILY_CHANGES_TOTAL = 20_000;

const COUNT_CHANGES = `
  SELECT COUNT(*) AS changes FROM json_each(?1) AS sent
  LEFT JOIN players ON players.user_id = sent.value ->> 'id'
  WHERE players.username IS NOT sent.value ->> 'name'
    AND sent.value ->> 'id' NOT IN (SELECT user_id FROM removed_players)`;

const RESERVE_CHANGES = `
  INSERT INTO daily_usage (client, day, records)
  SELECT value, ?2, ?3 FROM json_each(json_array(?1, 'all'))
  WHERE COALESCE((SELECT records FROM daily_usage WHERE client = ?1 AND day = ?2), 0) + ?3 <= ?4
    AND COALESCE((SELECT records FROM daily_usage WHERE client = 'all' AND day = ?2), 0) + ?3 <= ?5
  ON CONFLICT (client, day) DO UPDATE SET records = records + excluded.records
  RETURNING client`;

const NEW_PLAYERS = `
  SELECT value ->> 'id' AS user_id, value ->> 'name' AS username FROM json_each(?1)
  WHERE value ->> 'id' NOT IN (SELECT user_id FROM players)
    AND value ->> 'id' NOT IN (SELECT user_id FROM removed_players)`;

const SAVE_PLAYERS = `
  INSERT INTO players (user_id, username)
  SELECT value ->> 'id', value ->> 'name' FROM json_each(?1)
  WHERE value ->> 'id' NOT IN (SELECT user_id FROM removed_players)
  ON CONFLICT (user_id) DO UPDATE SET username = excluded.username
  WHERE username <> excluded.username
  RETURNING 1`;

const PAGE_BY_ID = `
  SELECT user_id, username FROM players
  WHERE user_id >= ?1 AND user_id < ?1 || '~' AND user_id > ?2
  ORDER BY user_id LIMIT ?3`;

const PAGE_BY_NAME = `
  SELECT user_id, username FROM players
  WHERE username >= ?1 AND username < ?1 || '~' AND (username, user_id) > (?4, ?2)
  ORDER BY username, user_id LIMIT ?3`;

const EXPORT_PLAYERS = `
  SELECT COUNT(*) AS count, MAX(user_id) AS last,
         group_concat(json_object('user_id', user_id, 'username', username), ',' || char(10)) AS json,
         group_concat(user_id || ',' || username, char(10)) AS csv
  FROM (SELECT user_id, username FROM players WHERE user_id > ?1 ORDER BY user_id LIMIT ?2)`;

const SITE_STATS = `
  SELECT total, published_at AS updated_at, (SELECT COUNT(*) FROM contributors) AS contributors
  FROM sync_state WHERE id = 1`;

export async function savePlayers(db, records, { contributor, sender, day }) {
  if (records.length === 0) return { changed: 0, added: [] };
  const sent = JSON.stringify(records);

  const { changes } = await db.prepare(COUNT_CHANGES).bind(sent).first();
  if (changes === 0) return { changed: 0, added: [] };

  const reserved = await db.prepare(RESERVE_CHANGES)
    .bind(sender, day, changes, DAILY_CHANGES_PER_SENDER, DAILY_CHANGES_TOTAL).all();
  if (reserved.results.length === 0) return null;

  const [added, saved] = await db.batch([
    db.prepare(NEW_PLAYERS).bind(sent),
    db.prepare(SAVE_PLAYERS).bind(sent),
    db.prepare("UPDATE sync_state SET revision = revision + 1 WHERE id = 1 AND changes() > 0"),
    db.prepare("INSERT INTO contributors VALUES (?1) ON CONFLICT DO NOTHING").bind(contributor),
  ]);
  return { changed: saved.results.length, added: added.results };
}

export async function listPlayers(db, by, prefix, after) {
  const [afterName = "", afterId = ""] = after.split(",");
  const page = by === "user_id"
    ? db.prepare(PAGE_BY_ID).bind(prefix, afterId, PAGE_SIZE + 1)
    : db.prepare(PAGE_BY_NAME).bind(prefix, afterId, PAGE_SIZE + 1, afterName);
  const { results } = await page.all();

  const players = results.slice(0, PAGE_SIZE);
  const last = players.at(-1);
  return { players, next: results.length > PAGE_SIZE ? `${last.username},${last.user_id}` : null };
}

export const findPlayer = (db, id) =>
  db.prepare("SELECT user_id, username FROM players WHERE user_id = ?1").bind(id).first();

export const siteStats = (db) => db.prepare(SITE_STATS).first();

export async function exportPlayers(db) {
  const json = [];
  const csv = ["user_id,username"];
  let total = 0;
  let last = "";
  let rows;
  do {
    rows = await db.prepare(EXPORT_PLAYERS).bind(last, EXPORT_ROWS).first();
    if (rows.count === 0) break;
    json.push(rows.json);
    csv.push(rows.csv);
    total += rows.count;
    last = rows.last;
  } while (rows.count === EXPORT_ROWS);

  return {
    total,
    json: total ? `[\n${json.join(",\n")}\n]\n` : "[]\n",
    csv: `${csv.join("\n")}\n`,
  };
}
