-- Live player count, kept by triggers so the website does not scan the whole table on each visit.
ALTER TABLE sync_state ADD COLUMN total INTEGER NOT NULL DEFAULT 0;
UPDATE sync_state SET total = (SELECT COUNT(*) FROM players);

CREATE TRIGGER count_added_player AFTER INSERT ON players
BEGIN
  UPDATE sync_state SET total = total + 1 WHERE id = 1;
END;

CREATE TRIGGER count_deleted_player AFTER DELETE ON players
BEGIN
  UPDATE sync_state SET total = total - 1 WHERE id = 1;
END;
