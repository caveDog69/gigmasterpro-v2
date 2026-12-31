-- Mash up songs and their ordered song/section parts.

ALTER TABLE songs
  ADD COLUMN is_mashup TINYINT(1) NOT NULL DEFAULT 0 AFTER is_original;

CREATE TABLE IF NOT EXISTS song_mashup_parts (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  mashup_song_id INT UNSIGNED NOT NULL,
  song_id INT UNSIGNED NOT NULL,
  position INT UNSIGNED NOT NULL DEFAULT 0,
  section VARCHAR(100) NOT NULL DEFAULT '',
  lyrics_excerpt TEXT NULL,
  PRIMARY KEY (id),
  KEY idx_song_mashup_parts_mashup (mashup_song_id, position),
  KEY idx_song_mashup_parts_song (song_id),
  CONSTRAINT fk_song_mashup_parts_mashup FOREIGN KEY (mashup_song_id) REFERENCES songs(id) ON DELETE CASCADE,
  CONSTRAINT fk_song_mashup_parts_song FOREIGN KEY (song_id) REFERENCES songs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
