<?php
declare(strict_types=1);

function setlist_payload(array $b): array
{
    $name = str_input($b, 'name', 191);
    if ($name === '') {
        throw new HttpError(422, 'Setlist name is required.');
    }
    return [
        'name' => $name,
        'description' => str_input($b, 'description', 5000),
        'duration' => int_input($b, 'duration', 0, 0, 100000),
        'is_public' => bool_input($b, 'is_public') ? 1 : 0,
    ];
}

/** Replaces setlist entries. Each entry: {song_id, notes?}; order defines position. */
function save_setlist_songs(int $setlistId, $entries): void
{
    if (!is_array($entries)) {
        throw new HttpError(422, 'songs must be a list.');
    }
    $ids = array_values(array_unique(array_map(static fn ($e) => (int) (is_array($e) ? ($e['song_id'] ?? 0) : $e), $entries)));
    if ($ids) {
        // New songs must be visible to both the editor and the setlist owner, so band admins can't widen a song's audience.
        // Songs already in the setlist stay allowed so editors can keep entries they can't fully see (e.g. private songs).
        $ownerId = (int) q_one('SELECT user_id FROM setlists WHERE id = ?', [$setlistId])['user_id'];
        $allowed = q_all(
            'SELECT s.id FROM songs s WHERE s.id IN (' . in_placeholders($ids) . ') AND ((' . visible_sql('song', 's') . ' AND ' . visible_sql('song', 's', $ownerId) . ')
             OR EXISTS (SELECT 1 FROM setlist_songs sx WHERE sx.setlist_id = ? AND sx.song_id = s.id))',
            array_merge($ids, [$setlistId])
        );
        $blocked = array_diff($ids, array_map('intval', array_column($allowed, 'id')));
        if ($blocked) {
            $titles = array_column(q_all('SELECT s.title FROM songs s WHERE s.id IN (' . in_placeholders($blocked) . ') AND ' . visible_sql('song', 's'), array_values($blocked)), 'title');
            throw new HttpError(422, $titles
                ? 'The setlist owner can\'t see: ' . implode(', ', $titles) . '. Share those songs with the band first.'
                : 'One or more songs were not found.');
        }
    }
    q('DELETE FROM setlist_songs WHERE setlist_id = ?', [$setlistId]);
    foreach (array_values($entries) as $pos => $e) {
        $songId = (int) (is_array($e) ? ($e['song_id'] ?? 0) : $e);
        $notes = is_array($e) ? mb_substr(trim((string) ($e['notes'] ?? '')), 0, 2000) : '';
        q('INSERT INTO setlist_songs (setlist_id, song_id, position, notes) VALUES (?,?,?,?)', [$setlistId, $songId, $pos + 1, $notes]);
    }
    refresh_setlist_durations([$setlistId]);
}

function setlist_detail(int $id): array
{
    $setlist = q_one('SELECT st.* FROM setlists st WHERE st.id = ? AND ' . visible_sql('setlist', 'st'), [$id]);
    if (!$setlist) {
        throw new HttpError(404, 'Setlist not found.');
    }
    $setlist = out_row($setlist);
    $setlist['is_owner'] = (int) $setlist['user_id'] === uid();
    $setlist['can_edit'] = can_edit_item('setlists', 'setlist', $setlist);
    $setlist['owner_name'] = owner_display_name((int) $setlist['user_id']);
    $rows = array_map('mask_private_song', q_all(
        'SELECT ss.id AS entry_id, ss.position, ss.notes AS entry_notes, s.* FROM setlist_songs ss JOIN songs s ON s.id = ss.song_id
         WHERE ss.setlist_id = ? ORDER BY ss.position',
        [$id]
    ));
    $mashupIds = array_column(array_filter($rows, static fn ($r) => !empty($r['is_mashup']) && empty($r['is_private'])), 'id');
    $partsBySong = $mashupIds ? mashup_parts_for($mashupIds, false) : [];
    $setlist['songs'] = array_map(static function ($row) use ($id, $partsBySong) {
        $entry = ['id' => (int) $row['entry_id'], 'setlist_id' => $id, 'song_id' => (int) $row['id'], 'position' => (int) $row['position'], 'notes' => $row['entry_notes']];
        unset($row['entry_id'], $row['position'], $row['entry_notes']);
        $song = out_row($row);
        if (!empty($song['is_mashup']) && empty($song['is_private'])) {
            $song['mashup_parts'] = $partsBySong[(int) $song['id']] ?? [];
        }
        $entry['song'] = $song;
        return $entry;
    }, $rows);
    return $setlist;
}

/**
 * Copies a song into the caller's repertoire for a copied setlist: reuses the caller's own song or a same-titled one,
 * duplicates songs the caller can fully see, and stubs anything else (title + length) as a new private song.
 */
function song_for_copy(array $song, array &$index, bool $fullyVisible): int
{
    if ((int) $song['user_id'] === uid()) {
        return (int) $song['id'];
    }
    $k = normalize_text($song['title']) . '|' . normalize_text($fullyVisible ? $song['artist'] : '');
    if (isset($index[$k])) {
        return $index[$k];
    }
    $data = $fullyVisible
        ? array_intersect_key($song, array_flip(SONG_COPY_COLS))
        : ['title' => $song['title'], 'duration' => (int) $song['duration'], 'visibility' => 'private'];
    return $index[$k] = insert_song(uid(), $data);
}

return static function (Router $r): void {
    $r->get('/setlists', static function () {
        return array_map('mark_owner', out_rows(q_all(
            'SELECT st.*, (SELECT COUNT(*) FROM setlist_songs ss WHERE ss.setlist_id = st.id) AS song_count, p.display_name AS owner_name,
             ' . shared_bands_sql('setlist', 'st') . ' AS shared_bands
             FROM setlists st JOIN profiles p ON p.id = st.user_id
             WHERE st.user_id = ? OR ' . admin_editable_sql('setlist', 'st') . ' ORDER BY st.updated_at DESC',
            [uid()]
        )));
    });

    $r->post('/setlists', static function () {
        $data = setlist_payload(body());
        $pdo = db();
        $pdo->beginTransaction();
        q('INSERT INTO setlists (user_id, name, description, duration, is_public) VALUES (?,?,?,?,?)', [uid(), $data['name'], $data['description'], $data['duration'], $data['is_public']]);
        $id = (int) $pdo->lastInsertId();
        if (is_array(input('songs'))) {
            save_setlist_songs($id, input('songs'));
        }
        $pdo->commit();
        return setlist_detail($id);
    });

    $r->get('/setlists/{id}', static fn ($p) => setlist_detail(id_param($p)));

    $r->put('/setlists/{id}', static function ($p) {
        $id = id_param($p);
        editable_or_404('setlists', 'setlist', $id, 'Setlist');
        $data = setlist_payload(body());
        $pdo = db();
        $pdo->beginTransaction();
        q('UPDATE setlists SET name = ?, description = ?, duration = ?, is_public = ? WHERE id = ?', [$data['name'], $data['description'], $data['duration'], $data['is_public'], $id]);
        if (is_array(input('songs'))) {
            save_setlist_songs($id, input('songs'));
        }
        $pdo->commit();
        return setlist_detail($id);
    });

    $r->put('/setlists/{id}/songs', static function ($p) {
        $id = id_param($p);
        editable_or_404('setlists', 'setlist', $id, 'Setlist');
        $pdo = db();
        $pdo->beginTransaction();
        save_setlist_songs($id, input('songs', []));
        $pdo->commit();
        return setlist_detail($id);
    });

    $r->delete('/setlists/{id}', static function ($p) {
        $id = id_param($p);
        editable_or_404('setlists', 'setlist', $id, 'Setlist');
        q('DELETE FROM setlists WHERE id = ?', [$id]);
        return ['ok' => true];
    });

    $r->post('/setlists/{id}/copy', static function ($p) {
        $src = q_one('SELECT st.* FROM setlists st WHERE st.id = ? AND ' . visible_sql('setlist', 'st'), [id_param($p)]);
        if (!$src) {
            throw new HttpError(404, 'Setlist not found.');
        }
        $entries = q_all(
            'SELECT ss.notes AS entry_notes, s.*, (' . visible_sql('song', 's') . ') AS fully_visible
             FROM setlist_songs ss JOIN songs s ON s.id = ss.song_id WHERE ss.setlist_id = ? ORDER BY ss.position',
            [(int) $src['id']]
        );
        $pdo = db();
        $pdo->beginTransaction();
        q('INSERT INTO setlists (user_id, name, description, duration, is_public) VALUES (?,?,?,?,?)', [uid(), $src['name'], $src['description'], $src['duration'], $src['is_public']]);
        $id = (int) $pdo->lastInsertId();
        $index = user_song_index(uid());
        foreach ($entries as $pos => $e) {
            $songId = song_for_copy($e, $index, (bool) $e['fully_visible']);
            q('INSERT INTO setlist_songs (setlist_id, song_id, position, notes) VALUES (?,?,?,?)', [$id, $songId, $pos + 1, $e['entry_notes']]);
        }
        refresh_setlist_durations([$id]);
        $pdo->commit();
        return setlist_detail($id);
    });
};
