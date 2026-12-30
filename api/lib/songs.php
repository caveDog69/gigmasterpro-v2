<?php
declare(strict_types=1);

const SONG_VISIBILITIES = ['private', 'bands', 'connections'];

const SONG_KEYS = [
    'C', 'C#/Db', 'D', 'D#/Eb', 'E', 'F', 'F#/Gb', 'G', 'G#/Ab', 'A', 'A#/Bb', 'B',
    'Cm', 'C#m/Dbm', 'Dm', 'D#m/Ebm', 'Em', 'Fm', 'F#m/Gbm', 'Gm', 'G#m/Abm', 'Am', 'A#m/Bbm', 'Bm',
];

function parse_duration($v): int
{
    if ($v === null || $v === '') {
        return 0;
    }
    if (is_string($v) && preg_match('/^(\d{1,3}):([0-5]?\d)$/', trim($v), $m)) {
        return (int) $m[1] * 60 + (int) $m[2];
    }
    return is_numeric($v) ? max(0, min(36000, (int) round((float) $v))) : 0;
}

/** Validates song input into a column => value map. */
function tempo_input(array $b): int
{
    $tempo = int_input($b, 'tempo', 120, 0, 100000);
    if ($tempo < 40 || $tempo > 300) {
        throw new HttpError(422, 'Tempo must be between 40 and 300 BPM.');
    }
    return $tempo;
}

function song_payload(array $b): array
{
    $title = str_input($b, 'title', 255);
    if ($title === '') {
        throw new HttpError(422, 'Song title is required.');
    }
    $key = str_input($b, 'key', 10);
    if ($key !== '' && !in_array($key, SONG_KEYS, true)) {
        throw new HttpError(422, 'Invalid key.');
    }
    $song = [
        'title' => $title,
        'artist' => str_input($b, 'artist', 255),
        'album' => str_input($b, 'album', 255),
        'release_date' => date_input($b, 'release_date'),
        'key' => $key,
        'tempo' => tempo_input($b),
        'duration' => parse_duration($b['duration'] ?? 0),
        'genre' => str_input($b, 'genre', 50),
        'guitar_tuning' => str_input($b, 'guitar_tuning', 100),
        'lyrics' => str_input($b, 'lyrics', 200000),
        'chords' => str_input($b, 'chords', 200000),
        'notes' => str_input($b, 'notes', 5000),
        'is_original' => bool_input($b, 'is_original') ? 1 : 0,
    ];
    if (array_key_exists('is_mashup', $b)) {
        $song['is_mashup'] = bool_input($b, 'is_mashup') ? 1 : 0;
    }
    if (array_key_exists('visibility', $b)) {
        if (!in_array($b['visibility'], SONG_VISIBILITIES, true)) {
            throw new HttpError(422, 'Visibility must be private, bands or connections.');
        }
        $song['visibility'] = $b['visibility'];
    }
    return $song;
}

function insert_song(int $userId, array $song): int
{
    $cols = array_keys($song);
    $sql = 'INSERT INTO songs (user_id, ' . implode(', ', array_map(static fn ($c) => "`{$c}`", $cols)) . ') VALUES (?' . str_repeat(', ?', count($cols)) . ')';
    q($sql, array_merge([$userId], array_values($song)));
    return (int) db()->lastInsertId();
}

/** Adds the song to the shared catalog (originals stay private), filling blanks on existing rows. */
function catalog_upsert(array $song, string $source = 'user', ?int $lrclibId = null, bool $countImport = true): void
{
    if (!empty($song['is_original']) || !empty($song['is_mashup']) || ($song['visibility'] ?? '') === 'private') {
        return;
    }
    $nt = normalize_text($song['title'] ?? '');
    if ($nt === '') {
        return;
    }
    q(
        'INSERT INTO catalog_songs (title, artist, normalized_title, normalized_artist, album, release_date, duration, genre, `key`, tempo, lyrics, source, lrclib_id, times_imported)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1)
         ON DUPLICATE KEY UPDATE
           album = IF(album = \'\', VALUES(album), album),
           release_date = COALESCE(release_date, VALUES(release_date)),
           duration = IF(duration = 0, VALUES(duration), duration),
           genre = IF(genre = \'\', VALUES(genre), genre),
           `key` = IF(`key` = \'\', VALUES(`key`), `key`),
           tempo = COALESCE(tempo, VALUES(tempo)),
           lyrics = IF(lyrics IS NULL OR lyrics = \'\', VALUES(lyrics), lyrics),
           lrclib_id = COALESCE(lrclib_id, VALUES(lrclib_id)),
           times_imported = times_imported + ' . ($countImport ? 1 : 0),
        [
            mb_substr((string) $song['title'], 0, 255),
            mb_substr((string) ($song['artist'] ?? ''), 0, 255),
            $nt,
            normalize_text($song['artist'] ?? ''),
            mb_substr((string) ($song['album'] ?? ''), 0, 255),
            $song['release_date'] ?? null,
            (int) ($song['duration'] ?? 0),
            mb_substr((string) ($song['genre'] ?? ''), 0, 50),
            (string) ($song['key'] ?? ''),
            isset($song['tempo']) && $song['tempo'] !== '' ? (int) $song['tempo'] : null,
            ($song['lyrics'] ?? '') !== '' ? $song['lyrics'] : null,
            $source,
            $lrclibId,
        ]
    );
}

function catalog_search(string $title, string $artist = '', int $limit = 10, string $album = ''): array
{
    $nt = normalize_text($title);
    $na = normalize_text($artist);
    $album = trim($album);
    if ($nt === '' && $na === '' && $album === '') {
        return [];
    }
    $esc = static fn ($s) => '%' . str_replace(['%', '_'], ['\\%', '\\_'], $s) . '%';
    $where = [];
    $params = [];
    if ($nt !== '' && $na !== '') {
        $where[] = 'normalized_title LIKE ? AND normalized_artist LIKE ?';
        array_push($params, $esc($nt), $esc($na));
    } elseif ($nt !== '' || $na !== '') {
        $term = $nt !== '' ? $nt : $na;
        $where[] = '(normalized_title LIKE ? OR normalized_artist LIKE ?)';
        array_push($params, $esc($term), $esc($term));
    }
    if ($album !== '') {
        $where[] = 'album LIKE ?';
        $params[] = $esc($album);
    }
    $params[] = $nt;
    $rows = q_all(
        'SELECT id, title, artist, album, release_date, duration, genre, `key`, tempo, lyrics, lrclib_id, times_imported FROM catalog_songs
         WHERE ' . implode(' AND ', $where) . ' ORDER BY (normalized_title = ?) DESC, times_imported DESC LIMIT ' . (int) $limit,
        $params
    );
    return array_map(static fn ($r) => [
        'source' => 'catalog',
        'catalog_id' => (int) $r['id'],
        'lrclib_id' => $r['lrclib_id'] !== null ? (int) $r['lrclib_id'] : null,
        'title' => $r['title'],
        'artist' => $r['artist'],
        'album' => $r['album'],
        'release_date' => $r['release_date'],
        'duration' => (int) $r['duration'],
        'genre' => $r['genre'],
        'key' => $r['key'],
        'tempo' => $r['tempo'] !== null ? (int) $r['tempo'] : null,
        'lyrics' => $r['lyrics'] ?? '',
        'times_imported' => (int) $r['times_imported'],
    ], $rows);
}

/** lrclib needs a track name or free-text q, so artist/album-only searches fall back to q. */
function lrclib_url(string $title, string $artist, string $album = ''): string
{
    if ($title === '') {
        return 'https://lrclib.net/api/search?' . http_build_query(['q' => trim($artist . ' ' . $album)]);
    }
    $params = ['track_name' => $title];
    if ($artist !== '') {
        $params['artist_name'] = $artist;
    }
    if ($album !== '') {
        $params['album_name'] = $album;
    }
    return 'https://lrclib.net/api/search?' . http_build_query($params);
}

function lrclib_map(?array $data, int $limit = 15): array
{
    if (!is_array($data)) {
        return [];
    }
    $out = [];
    foreach (array_slice($data, 0, 40) as $item) {
        if (!is_array($item) || empty($item['trackName'])) {
            continue;
        }
        $out[] = [
            'source' => 'lrclib',
            'catalog_id' => null,
            'lrclib_id' => isset($item['id']) ? (int) $item['id'] : null,
            'title' => (string) $item['trackName'],
            'artist' => (string) ($item['artistName'] ?? ''),
            'album' => (string) ($item['albumName'] ?? ''),
            'release_date' => null,
            'duration' => (int) round((float) ($item['duration'] ?? 0)),
            'genre' => '',
            'key' => '',
            'tempo' => null,
            'lyrics' => (string) ($item['plainLyrics'] ?? ''),
        ];
    }
    return array_slice(dedupe_results($out), 0, $limit);
}

/** @return array{0: string, 1: string, 2: string} */
function lrclib_query_args(array $query): array
{
    return [(string) ($query[0] ?? ''), (string) ($query[1] ?? ''), (string) ($query[2] ?? '')];
}

/** Fetches several lrclib searches ([title, artist, album?] each) in parallel. Returns [index => results|null]. null means the request failed. */
function lrclib_multi(array $queries, int $timeout = 5): array
{
    $results = [];
    if (!function_exists('curl_multi_init')) {
        foreach ($queries as $i => $query) {
            $data = http_get_json(lrclib_url(...lrclib_query_args($query)), $timeout);
            $results[$i] = $data === null ? null : lrclib_map($data);
        }
        return $results;
    }
    $mh = curl_multi_init();
    $handles = [];
    foreach ($queries as $i => $query) {
        $ch = curl_init(lrclib_url(...lrclib_query_args($query)));
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => $timeout,
            CURLOPT_CONNECTTIMEOUT => $timeout,
            CURLOPT_USERAGENT => 'GigMasterPro/2.0 (+https://github.com/caveDog69/gigmasterpro-v2)',
        ]);
        curl_multi_add_handle($mh, $ch);
        $handles[$i] = $ch;
    }
    do {
        $status = curl_multi_exec($mh, $running);
        if ($running) {
            curl_multi_select($mh, 0.5);
        }
    } while ($running && $status === CURLM_OK);
    foreach ($handles as $i => $ch) {
        $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $body = curl_multi_getcontent($ch);
        $results[$i] = ($code >= 200 && $code < 300 && $body) ? lrclib_map(json_decode($body, true)) : null;
        curl_multi_remove_handle($mh, $ch);
        curl_close($ch);
    }
    curl_multi_close($mh);
    return $results;
}

function result_key(array $r): string
{
    return normalize_text($r['title']) . '|' . normalize_text($r['artist']);
}

/** Dedupes by normalised title+artist, keeping the first (catalog wins) and filling missing lyrics. */
function dedupe_results(array $results): array
{
    $seen = [];
    foreach ($results as $r) {
        $k = result_key($r);
        if (!isset($seen[$k])) {
            $seen[$k] = $r;
        } elseif (($seen[$k]['lyrics'] ?? '') === '' && ($r['lyrics'] ?? '') !== '') {
            $seen[$k]['lyrics'] = $r['lyrics'];
            $seen[$k]['lrclib_id'] = $seen[$k]['lrclib_id'] ?? $r['lrclib_id'];
        }
    }
    return array_values($seen);
}

function user_song_index(int $userId): array
{
    $index = [];
    foreach (q_all('SELECT id, title, artist FROM songs WHERE user_id = ?', [$userId]) as $s) {
        $index[normalize_text($s['title']) . '|' . normalize_text($s['artist'])] = (int) $s['id'];
    }
    return $index;
}

/** @return int[] ids of setlists that contain the song */
function setlists_with_song(int $songId): array
{
    return array_map('intval', array_column(q_all('SELECT DISTINCT setlist_id FROM setlist_songs WHERE song_id = ?', [$songId]), 'setlist_id'));
}

/** Recomputes setlists.duration from the durations of their songs. */
function refresh_setlist_durations(array $setlistIds): void
{
    foreach (array_unique($setlistIds) as $sid) {
        q('UPDATE setlists SET duration = (SELECT COALESCE(SUM(s.duration), 0) FROM setlist_songs ss JOIN songs s ON s.id = ss.song_id WHERE ss.setlist_id = ?) WHERE id = ?', [$sid, $sid]);
    }
}

/** @return int[] ids of mashup songs that include the song as a part */
function mashups_with_song(int $songId): array
{
    return array_map('intval', array_column(q_all('SELECT DISTINCT mashup_song_id FROM song_mashup_parts WHERE song_id = ?', [$songId]), 'mashup_song_id'));
}

/** Rebuilds songs.lyrics for mashups from their remaining song_mashup_parts. */
function refresh_mashup_lyrics(array $mashupIds): void
{
    foreach (array_unique(array_filter(array_map('intval', $mashupIds))) as $mid) {
        $rows = q_all(
            'SELECT s.title, p.section, p.lyrics_excerpt FROM song_mashup_parts p JOIN songs s ON s.id = p.song_id WHERE p.mashup_song_id = ? ORDER BY p.position, p.id',
            [$mid]
        );
        $blocks = [];
        foreach ($rows as $r) {
            $body = trim((string) ($r['lyrics_excerpt'] ?? ''));
            if ($body === '') {
                continue;
            }
            $sec = trim((string) ($r['section'] ?? ''));
            $header = $sec !== '' ? "[{$r['title']} — {$sec}]" : "[{$r['title']}]";
            $blocks[] = "{$header}\n{$body}";
        }
        q('UPDATE songs SET lyrics = ? WHERE id = ? AND is_mashup = 1', [implode("\n\n", $blocks), $mid]);
    }
}

/** Validates mashup part payloads and ensures every referenced song_id is visible to the current user. */
function validate_mashup_parts(array $rawParts, ?int $excludeSongId = null): array
{
    $parts = [];
    $songIds = [];
    foreach (array_values($rawParts) as $i => $raw) {
        if (!is_array($raw)) {
            throw new HttpError(422, 'Each mash up part must be an object.');
        }
        $songId = int_input($raw, 'song_id', 0, 0, PHP_INT_MAX);
        if ($songId <= 0) {
            throw new HttpError(422, 'Each mash up part requires a valid song_id.');
        }
        if ($excludeSongId !== null && $songId === $excludeSongId) {
            throw new HttpError(422, 'A mash up cannot include itself as a part.');
        }
        $songIds[$songId] = $songId;
        $parts[] = [
            'song_id' => $songId,
            'section' => str_input($raw, 'section', 100),
            'lyrics_excerpt' => str_input($raw, 'lyrics_excerpt', 100000),
            'position' => int_input($raw, 'position', $i, 0, 10000),
            '_idx' => $i,
        ];
    }
    if ($songIds) {
        $ids = array_values($songIds);
        $visible = q_all(
            'SELECT s.id FROM songs s WHERE s.id IN (' . in_placeholders($ids) . ') AND ' . visible_sql('song', 's'),
            $ids
        );
        $visibleIds = array_flip(array_map('intval', array_column($visible, 'id')));
        foreach ($ids as $sid) {
            if (!isset($visibleIds[$sid])) {
                throw new HttpError(422, 'One or more selected songs are not visible.');
            }
        }
    }
    usort($parts, static fn ($a, $b) => ($a['position'] <=> $b['position']) ?: ($a['_idx'] <=> $b['_idx']));
    return array_map(static function ($p, $idx) {
        return [
            'song_id' => $p['song_id'],
            'section' => $p['section'],
            'lyrics_excerpt' => $p['lyrics_excerpt'],
            'position' => $idx,
        ];
    }, $parts, array_keys($parts));
}

/** Replaces all parts for a mashup song. */
function save_mashup_parts(int $mashupId, array $parts): void
{
    q('DELETE FROM song_mashup_parts WHERE mashup_song_id = ?', [$mashupId]);
    foreach (array_values($parts) as $i => $p) {
        q(
            'INSERT INTO song_mashup_parts (mashup_song_id, song_id, position, section, lyrics_excerpt) VALUES (?, ?, ?, ?, ?)',
            [
                $mashupId,
                (int) $p['song_id'],
                isset($p['position']) ? (int) $p['position'] : $i,
                (string) ($p['section'] ?? ''),
                (string) ($p['lyrics_excerpt'] ?? ''),
            ]
        );
    }
}

/** Returns true if the mashup has any parts referencing songs not visible to the current user. */
function mashup_has_hidden_parts(int $mashupId): bool
{
    return (bool) q_val(
        'SELECT 1 FROM song_mashup_parts p JOIN songs s ON s.id = p.song_id WHERE p.mashup_song_id = ? AND NOT (' . visible_sql('song', 's') . ') LIMIT 1',
        [$mashupId]
    );
}

/** Returns mashup parts keyed by mashup_song_id, joined to songs for title/artist. */
function mashup_parts_for(array $songIds, bool $includeExcerpt = true): array
{
    $ids = array_values(array_unique(array_filter(array_map('intval', $songIds), static fn ($id) => $id > 0)));
    if (!$ids) {
        return [];
    }
    $cols = 'p.mashup_song_id, p.song_id, s.title, s.artist, p.section, p.position' . ($includeExcerpt ? ', p.lyrics_excerpt' : '');
    $rows = q_all(
        "SELECT {$cols} FROM song_mashup_parts p JOIN songs s ON s.id = p.song_id WHERE p.mashup_song_id IN (" . in_placeholders($ids) . ') AND ' . visible_sql('song', 's') . ' ORDER BY p.mashup_song_id, p.position, p.id',
        $ids
    );
    $out = [];
    foreach ($rows as $r) {
        $part = [
            'song_id' => (int) $r['song_id'],
            'title' => (string) $r['title'],
            'artist' => (string) $r['artist'],
            'section' => (string) $r['section'],
            'position' => (int) $r['position'],
        ];
        if ($includeExcerpt) {
            $part['lyrics_excerpt'] = (string) ($r['lyrics_excerpt'] ?? '');
        }
        $out[(int) $r['mashup_song_id']][] = $part;
    }
    return $out;
}
