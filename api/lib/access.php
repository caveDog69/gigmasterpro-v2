<?php
declare(strict_types=1);

/** Loads a row from a user-owned table, 404 if it does not exist or belongs to someone else. */
function owned_or_404(string $table, int $id, string $label = 'Item'): array
{
    $row = q_one("SELECT * FROM {$table} WHERE id = ? AND user_id = ?", [$id, uid()]);
    if (!$row) {
        throw new HttpError(404, "{$label} not found.");
    }
    return $row;
}

/** SQL fragment: the row (alias.id) is owned by the viewer (default: current user) or shared with one of their bands. */
function visible_sql(string $type, string $alias, ?int $viewerId = null): string
{
    $map = [
        'song' => ['band_songs', 'song_id'],
        'setlist' => ['band_setlists', 'setlist_id'],
        'gig' => ['band_gigs', 'gig_id'],
    ];
    [$table, $col] = $map[$type];
    $viewer = (string) ($viewerId ?? uid());
    if ($type === 'song') {
        $sql = "({$alias}.user_id = :viewer OR ({$alias}.visibility <> 'private' AND EXISTS (SELECT 1 FROM band_songs bx JOIN band_members bmx ON bmx.band_id = bx.band_id
                 WHERE bx.song_id = {$alias}.id AND bmx.user_id = :viewer))
                 OR ({$alias}.visibility = 'connections' AND EXISTS (SELECT 1 FROM user_connections cx WHERE cx.status = 'accepted'
                 AND ((cx.requester_id = {$alias}.user_id AND cx.recipient_id = :viewer) OR (cx.recipient_id = {$alias}.user_id AND cx.requester_id = :viewer)))))";
        return str_replace(':viewer', $viewer, $sql);
    }
    $sql = "({$alias}.user_id = :viewer OR EXISTS (SELECT 1 FROM {$table} bx JOIN band_members bmx ON bmx.band_id = bx.band_id
             WHERE bx.{$col} = {$alias}.id AND bmx.user_id = :viewer)";
    if ($type === 'setlist') {
        $sql .= " OR EXISTS (SELECT 1 FROM gig_setlists gsx JOIN band_gigs bgx ON bgx.gig_id = gsx.gig_id
                  JOIN band_members bmg ON bmg.band_id = bgx.band_id WHERE gsx.setlist_id = {$alias}.id AND bmg.user_id = :viewer)
                  OR EXISTS (SELECT 1 FROM gig_setlists gso JOIN gigs gox ON gox.id = gso.gig_id WHERE gso.setlist_id = {$alias}.id AND gox.user_id = :viewer)";
    }
    return str_replace(':viewer', $viewer, $sql . ')');
}

/** SQL fragment: the row (alias.id) is shared with a band where the user is owner or admin. Others' private songs never match. */
function admin_editable_sql(string $type, string $alias): string
{
    $map = [
        'song' => ['band_songs', 'song_id'],
        'setlist' => ['band_setlists', 'setlist_id'],
        'gig' => ['band_gigs', 'gig_id'],
    ];
    [$table, $col] = $map[$type];
    $sql = "EXISTS (SELECT 1 FROM {$table} bax JOIN band_members bmx ON bmx.band_id = bax.band_id
             WHERE bax.{$col} = {$alias}.id AND bmx.user_id = :viewer AND bmx.role IN ('owner','admin'))";
    if ($type === 'song') {
        $sql = "{$alias}.visibility <> 'private' AND {$sql}";
    }
    return '(' . str_replace(':viewer', (string) uid(), $sql) . ')';
}

/**
 * SQL fragment: the bands (where the user is owner/admin) the row (alias.id) is shared with, as
 * "id<US>name" pairs joined by <RS>; decoded to [{id, name}] by out_row(). GROUP_CONCAT keeps MariaDB 10.3 support.
 */
function shared_bands_sql(string $type, string $alias): string
{
    $map = [
        'song' => ['band_songs', 'song_id'],
        'setlist' => ['band_setlists', 'setlist_id'],
        'gig' => ['band_gigs', 'gig_id'],
    ];
    [$table, $col] = $map[$type];
    $uid = (string) uid();
    return "(SELECT GROUP_CONCAT(CONCAT(b.id, CHAR(31), b.name) ORDER BY b.name SEPARATOR '" . SHARED_BANDS_SEP . "')
             FROM {$table} bsx JOIN bands b ON b.id = bsx.band_id
             JOIN band_members bms ON bms.band_id = bsx.band_id AND bms.user_id = {$uid} AND bms.role IN ('owner','admin')
             WHERE bsx.{$col} = {$alias}.id" . ($type === 'song' ? " AND {$alias}.visibility <> 'private'" : '') . ')';
}

/** Loads a row the user owns or can edit as a band owner/admin, 404 otherwise. */
function editable_or_404(string $table, string $type, int $id, string $label = 'Item'): array
{
    $row = q_one("SELECT t.* FROM {$table} t WHERE t.id = ? AND (t.user_id = ? OR " . admin_editable_sql($type, 't') . ')', [$id, uid()]);
    if (!$row) {
        throw new HttpError(404, "{$label} not found.");
    }
    return $row;
}

function can_edit_item(string $table, string $type, array $row): bool
{
    if ((int) $row['user_id'] === uid()) {
        return true;
    }
    return (bool) q_val("SELECT 1 FROM {$table} t WHERE t.id = ? AND " . admin_editable_sql($type, 't'), [(int) $row['id']]);
}

function owner_display_name(int $userId): string
{
    return (string) q_val('SELECT display_name FROM profiles WHERE id = ?', [$userId]);
}

function mark_owner(array $row): array
{
    $row['is_owner'] = (int) $row['user_id'] === uid();
    return $row;
}

/** Reduces someone else's private song to its title (and length, so set runtimes stay right). */
function mask_private_song(array $s): array
{
    if ((int) $s['user_id'] === uid() || $s['visibility'] !== 'private') {
        return $s;
    }
    foreach (['artist', 'album', 'key', 'genre', 'guitar_tuning'] as $k) {
        $s[$k] = '';
    }
    foreach (['release_date', 'lyrics', 'chords', 'notes'] as $k) {
        if (array_key_exists($k, $s)) {
            $s[$k] = null;
        }
    }
    $s['tempo'] = $s['is_original'] = $s['is_mashup'] = 0;
    $s['has_lyrics'] = $s['has_chords'] = 0;
    unset($s['created_at'], $s['updated_at']);
    $s['is_private'] = true;
    return $s;
}

/** True when either user has blocked the other. */
function is_blocked_between(int $a, int $b): bool
{
    return (bool) q_val(
        "SELECT 1 FROM user_connections WHERE status = 'blocked' AND ((requester_id = ? AND recipient_id = ?) OR (requester_id = ? AND recipient_id = ?))",
        [$a, $b, $b, $a]
    );
}

function band_membership(int $bandId, int $userId): ?array
{
    return q_one('SELECT * FROM band_members WHERE band_id = ? AND user_id = ?', [$bandId, $userId]);
}

function require_band_role(int $bandId, array $roles = ['owner', 'admin', 'member']): array
{
    $m = band_membership($bandId, uid());
    if (!$m) {
        throw new HttpError(404, 'Band not found.');
    }
    if (!in_array($m['role'], $roles, true)) {
        throw new HttpError(403, 'You do not have permission to do that in this band.');
    }
    return $m;
}

const PRIVATE_PROFILE_FIELDS = ['latitude', 'longitude', 'calendar_token'];

function profile_out(?array $row, bool $self = false, bool $connected = false): ?array
{
    if ($row === null) {
        return null;
    }
    $row = out_row($row);
    $row['avatar_url'] = public_url($row['avatar_url'] ?? null);
    if (!isset($row['instruments']) || !is_array($row['instruments'])) {
        $row['instruments'] = [];
    }
    if (!$self) {
        foreach (PRIVATE_PROFILE_FIELDS as $f) {
            unset($row[$f]);
        }
        if (!$connected) {
            unset($row['phone'], $row['zip']);
        }
    }
    return $row;
}

/** Compact profile columns for joins, prefixed: e.g. p.username AS requester_username. */
function profile_brief_cols(string $alias, string $prefix): string
{
    $cols = ['id', 'username', 'display_name', 'avatar_url', 'city', 'state', 'instrument', 'genre'];
    return implode(', ', array_map(static fn ($c) => "{$alias}.{$c} AS {$prefix}_{$c}", $cols));
}

function extract_brief(array &$row, string $prefix): ?array
{
    $out = [];
    foreach (['id', 'username', 'display_name', 'avatar_url', 'city', 'state', 'instrument', 'genre'] as $c) {
        $out[$c] = $row["{$prefix}_{$c}"] ?? null;
        unset($row["{$prefix}_{$c}"]);
    }
    if ($out['id'] === null) {
        return null;
    }
    $out['avatar_url'] = public_url($out['avatar_url']);
    return $out;
}
