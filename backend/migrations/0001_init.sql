-- The primary key is the hard guarantee that a player ID exists only once.
CREATE TABLE players (
  user_id TEXT PRIMARY KEY NOT NULL
    CHECK (length(user_id) BETWEEN 8 AND 16 AND user_id NOT GLOB '*[^0-9A-F]*'),
  username TEXT NOT NULL
    CHECK (length(username) BETWEEN 1 AND 12 AND username NOT GLOB '*[^0-9A-Z]*')
) WITHOUT ROWID;

CREATE INDEX players_username ON players (username);

-- Random installation IDs, kept only so contributors can be counted.
CREATE TABLE contributors (
  contributor_id TEXT PRIMARY KEY NOT NULL
) WITHOUT ROWID;

-- Per-address daily quota. Rows from earlier days are deleted by the cron job.
CREATE TABLE daily_usage (
  client TEXT NOT NULL,
  day TEXT NOT NULL,
  records INTEGER NOT NULL,
  PRIMARY KEY (client, day)
) WITHOUT ROWID;

-- Players who asked to be taken out. Inserting here also deletes the record.
CREATE TABLE removed_players (
  user_id TEXT PRIMARY KEY NOT NULL
) WITHOUT ROWID;

-- One row. `revision` moves on every data change, `published_revision` follows after each commit.
CREATE TABLE sync_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL DEFAULT 0,
  published_revision INTEGER NOT NULL DEFAULT 0,
  published_total INTEGER NOT NULL DEFAULT 0,
  published_at TEXT,
  retry_after INTEGER NOT NULL DEFAULT 0
);
INSERT INTO sync_state (id) VALUES (1);

CREATE TRIGGER remove_player AFTER INSERT ON removed_players
BEGIN
  DELETE FROM players WHERE user_id = NEW.user_id;
  UPDATE sync_state SET revision = revision + 1 WHERE id = 1;
END;
