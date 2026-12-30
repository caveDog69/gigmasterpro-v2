<?php
declare(strict_types=1);

const IMPORT_PROFILE_FIELDS = [
    'username', 'display_name', 'bio', 'location', 'city', 'state', 'zip', 'phone', 'instrument', 'instruments',
    'genre', 'website', 'experience_level', 'commitment_level', 'equipment', 'is_public',
];
const IMPORT_MAX_SONGS = 500;
const IMPORT_MAX_SETLISTS = 200;
const IMPORT_MAX_GIGS = 500;
const IMPORT_MAX_SETLIST_SONGS = 500;
const IMPORT_MAX_GIG_SETLISTS = 50;

/** Returns the list in $data[$key] (or [] when missing), rejecting non-lists and oversized lists. */
function import_section(array $data, string $key, int $max): array
{
    $v = $data[$key] ?? [];
    if ($v === null) {
        return [];
    }
    if (!is_array($v) || array_values($v) !== $v) {
        throw new HttpError(422, "{$key} must be a list.");
    }
    if (count($v) > $max) {
        throw new HttpError(422, "Import at most {$max} {$key} at a time.");
    }
    return $v;
}

function import_old_id(array $row, string $key = 'id'): ?int
{
    $v = $row[$key] ?? null;
    return is_numeric($v) ? (int) $v : null;
}

return static function (Router $r): void {
    $r->post('/import', static function () {
        $data = body();
        $sections = ['profile', 'play_mode_settings', 'songs', 'setlists', 'gigs'];
        if (!array_intersect($sections, array_keys($data))) {
            throw new HttpError(422, "This doesn't look like a GigMasterPro export file.");
        }
        $songs = import_section($data, 'songs', IMPORT_MAX_SONGS);
        $setlists = import_section($data, 'setlists', IMPORT_MAX_SETLISTS);
        $gigs = import_section($data, 'gigs', IMPORT_MAX_GIGS);
        $profile = $data['profile'] ?? null;
        if ($profile !== null && !is_array($profile)) {
            throw new HttpError(422, 'profile must be an object.');
        }
        $playMode = $data['play_mode_settings'] ?? null;
        if ($playMode !== null && !is_array($playMode)) {
            throw new HttpError(422, 'play_mode_settings must be an object.');
        }
        $importProfile = bool_input($data, 'import_profile');

        $u = uid();
        $summary = [
            'profile' => ['updated' => false, 'skipped_fields' => []],
            'play_mode_settings' => ['updated' => false],
            'songs' => ['inserted' => 0, 'skipped' => 0, 'invalid' => 0],
            'setlists' => ['inserted' => 0, 'invalid' => 0],
            'setlist_songs' => ['inserted' => 0, 'unresolved' => 0],
            'gigs' => ['inserted' => 0, 'invalid' => 0],
            'gig_setlists' => ['inserted' => 0, 'unresolved' => 0],
            'errors' => [],
            'unresolved' => [],
        ];
        $fail = static function (string $type, $label, HttpError $e) use (&$summary): void {
            $summary['errors'][] = ['type' => $type, 'name' => is_scalar($label) ? (string) $label : '', 'error' => $e->getMessage()];
        };

        $pdo = db();
        $pdo->beginTransaction();
        try {
            if ($importProfile && $profile) {
                $fields = array_intersect_key($profile, array_flip(IMPORT_PROFILE_FIELDS));
                if (isset($fields['username']) && is_string($fields['username'])
                    && q_val('SELECT 1 FROM profiles WHERE username = ? AND id <> ?', [strtolower(trim($fields['username'])), $u])) {
                    unset($fields['username']);
                    $summary['profile']['skipped_fields'][] = 'username';
                }
                try {
                    update_profile_fields($fields);
                    $summary['profile']['updated'] = true;
                } catch (HttpError $e) {
                    $fail('profile', '', $e);
                }
            }
            if ($importProfile && $playMode) {
                save_play_mode_settings($playMode);
                $summary['play_mode_settings']['updated'] = true;
            }

            $songMap = [];
            $index = user_song_index($u);
            $pendingMashupParts = [];
            foreach ($songs as $raw) {
                if (!is_array($raw)) {
                    $summary['songs']['invalid']++;
                    continue;
                }
                try {
                    $song = song_payload($raw);
                } catch (HttpError $e) {
                    $summary['songs']['invalid']++;
                    $fail('song', $raw['title'] ?? '', $e);
                    continue;
                }
                $oldId = import_old_id($raw);
                $k = normalize_text($song['title']) . '|' . normalize_text($song['artist']);
                if (isset($index[$k])) {
                    $summary['songs']['skipped']++;
                    $newId = $index[$k];
                } else {
                    $newId = insert_song($u, $song);
                    $index[$k] = $newId;
                    $lrclibId = !empty($raw['lrclib_id']) ? (int) $raw['lrclib_id'] : null;
                    catalog_upsert($song, $lrclibId ? 'lrclib' : 'import', $lrclibId);
                    $summary['songs']['inserted']++;
                    if (!empty($song['is_mashup']) && !empty($raw['mashup_parts']) && is_array($raw['mashup_parts'])) {
                        $pendingMashupParts[$newId] = $raw['mashup_parts'];
                    }
                }
                if ($oldId !== null) {
                    $songMap[$oldId] = $newId;
                }
            }
            foreach ($pendingMashupParts as $mashupNewId => $rawParts) {
                $remapped = [];
                foreach (array_values($rawParts) as $pos => $p) {
                    if (!is_array($p)) {
                        continue;
                    }
                    $oldPartSongId = isset($p['song_id']) && is_numeric($p['song_id']) ? (int) $p['song_id'] : null;
                    if ($oldPartSongId === null || !isset($songMap[$oldPartSongId])) {
                        continue;
                    }
                    $mappedSongId = $songMap[$oldPartSongId];
                    if ($mappedSongId === $mashupNewId) {
                        continue;
                    }
                    $remapped[] = [
                        'song_id' => $mappedSongId,
                        'section' => mb_substr(trim((string) ($p['section'] ?? '')), 0, 100),
                        'lyrics_excerpt' => mb_substr((string) ($p['lyrics_excerpt'] ?? ''), 0, 100000),
                        'position' => isset($p['position']) && is_numeric($p['position']) ? (int) $p['position'] : $pos,
                    ];
                }
                if ($remapped) {
                    save_mashup_parts($mashupNewId, $remapped);
                }
            }

            $setlistMap = [];
            foreach ($setlists as $raw) {
                if (!is_array($raw)) {
                    $summary['setlists']['invalid']++;
                    continue;
                }
                try {
                    $d = setlist_payload($raw);
                    $entries = $raw['songs'] ?? [];
                    if (!is_array($entries) || count($entries) > IMPORT_MAX_SETLIST_SONGS) {
                        throw new HttpError(422, 'Setlist songs must be a list of at most ' . IMPORT_MAX_SETLIST_SONGS . ' entries.');
                    }
                } catch (HttpError $e) {
                    $summary['setlists']['invalid']++;
                    $fail('setlist', $raw['name'] ?? '', $e);
                    continue;
                }
                q('INSERT INTO setlists (user_id, name, description, duration, is_public) VALUES (?,?,?,?,?)', [$u, $d['name'], $d['description'], $d['duration'], $d['is_public']]);
                $newId = (int) $pdo->lastInsertId();
                $summary['setlists']['inserted']++;
                if (($oldId = import_old_id($raw)) !== null) {
                    $setlistMap[$oldId] = $newId;
                }
                $linked = false;
                foreach (array_values($entries) as $i => $e) {
                    $oldSong = is_array($e) ? import_old_id($e, 'song_id') : null;
                    if ($oldSong === null || !isset($songMap[$oldSong])) {
                        $summary['setlist_songs']['unresolved']++;
                        $summary['unresolved'][] = ['type' => 'setlist_song', 'setlist' => $d['name'], 'song_id' => $oldSong];
                        continue;
                    }
                    $pos = isset($e['position']) && is_numeric($e['position']) ? max(0, (int) $e['position']) : $i + 1;
                    $notes = mb_substr(trim(is_scalar($e['notes'] ?? null) ? (string) $e['notes'] : ''), 0, 2000);
                    q('INSERT INTO setlist_songs (setlist_id, song_id, position, notes) VALUES (?,?,?,?)', [$newId, $songMap[$oldSong], $pos, $notes]);
                    $summary['setlist_songs']['inserted']++;
                    $linked = true;
                }
                if ($linked) {
                    refresh_setlist_durations([$newId]);
                }
            }

            foreach ($gigs as $raw) {
                if (!is_array($raw)) {
                    $summary['gigs']['invalid']++;
                    continue;
                }
                try {
                    $d = gig_payload($raw);
                    $links = $raw['setlists'] ?? [];
                    if (!is_array($links) || count($links) > IMPORT_MAX_GIG_SETLISTS) {
                        throw new HttpError(422, 'Gig setlists must be a list of at most ' . IMPORT_MAX_GIG_SETLISTS . ' entries.');
                    }
                } catch (HttpError $e) {
                    $summary['gigs']['invalid']++;
                    $fail('gig', $raw['name'] ?? '', $e);
                    continue;
                }
                q(
                    'INSERT INTO gigs (user_id, name, venue, location, date_time, load_in_time, duration, notes, payment, status) VALUES (?,?,?,?,?,?,?,?,?,?)',
                    [$u, $d['name'], $d['venue'], $d['location'], $d['date_time'], $d['load_in_time'], $d['duration'], $d['notes'], $d['payment'], $d['status']]
                );
                $gigId = (int) $pdo->lastInsertId();
                $summary['gigs']['inserted']++;
                $seen = [];
                foreach (array_values($links) as $i => $l) {
                    $oldSetlist = is_array($l) ? import_old_id($l, 'setlist_id') : null;
                    if ($oldSetlist === null || !isset($setlistMap[$oldSetlist])) {
                        $summary['gig_setlists']['unresolved']++;
                        $summary['unresolved'][] = ['type' => 'gig_setlist', 'gig' => $d['name'], 'setlist_id' => $oldSetlist];
                        continue;
                    }
                    $sid = $setlistMap[$oldSetlist];
                    if (isset($seen[$sid])) {
                        continue;
                    }
                    $seen[$sid] = true;
                    $pos = isset($l['position']) && is_numeric($l['position']) ? max(0, (int) $l['position']) : $i + 1;
                    q('INSERT INTO gig_setlists (gig_id, setlist_id, position) VALUES (?,?,?)', [$gigId, $sid, $pos]);
                    $summary['gig_setlists']['inserted']++;
                }
            }
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }
        return $summary;
    });
};
