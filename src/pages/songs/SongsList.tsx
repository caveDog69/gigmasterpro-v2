import { Fragment, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDownAZ, ChevronDown, ChevronRight, Copy, Download, FileText, Guitar, Layers, Lock, Music, Pencil, Plus, Search, Trash2, Upload, Users } from 'lucide-react';
import { api, downloadFile, errorMessage } from '../../lib/api';
import type { Song } from '../../lib/types';
import { formatDuration } from '../../lib/format';
import { useToast } from '../../contexts/ToastContext';
import { ConfirmDialog, EmptyState, ErrorBanner, PageHeader, PageLoader } from '../../components/ui';
import OwnershipFilter, { matchesOwnership, SharedViaChip, type OwnershipScope } from '../../components/OwnershipFilter';

type SortKey = 'title' | 'artist' | 'created_at' | 'key';

export default function SongsList() {
  const toast = useToast();
  const [songs, setSongs] = useState<Song[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [genre, setGenre] = useState('');
  const [sort, setSort] = useState<SortKey>('title');
  const [scope, setScope] = useState<OwnershipScope>('all');
  const [bandId, setBandId] = useState<number | null>(null);
  const [toDelete, setToDelete] = useState<Song | null>(null);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());

  const toggleExpand = (songId: number) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(songId)) next.delete(songId);
      else next.add(songId);
      return next;
    });
  };

  const load = () => {
    setError(null);
    api.get<Song[]>('/songs').then(setSongs).catch((e) => setError(errorMessage(e)));
  };
  useEffect(() => {
    document.title = 'Songs · GigMasterPro';
    load();
  }, []);

  const genres = useMemo(() => Array.from(new Set((songs ?? []).map((s) => s.genre).filter(Boolean))).sort(), [songs]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (songs ?? [])
      .filter((s) => matchesOwnership(s, scope, bandId) && (!genre || s.genre === genre) && (!q || [s.title, s.artist, s.album, s.genre].some((v) => v?.toLowerCase().includes(q))))
      .sort((a, b) => (sort === 'created_at' ? b.created_at.localeCompare(a.created_at) : String(a[sort] || '').localeCompare(String(b[sort] || ''), undefined, { sensitivity: 'base' })));
  }, [songs, search, genre, sort, scope, bandId]);

  const remove = async () => {
    if (!toDelete) return;
    setBusy(true);
    try {
      await api.del(`/songs/${toDelete.id}`);
      setSongs((list) => list?.filter((s) => s.id !== toDelete.id) ?? null);
      toast.success(`Deleted “${toDelete.title}”.`);
      setToDelete(null);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const copy = async (s: Song) => {
    try {
      await api.post(`/songs/${s.id}/copy`);
      toast.success(`Copied “${s.title}” to your songs.`);
      load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  if (error) return <ErrorBanner message={error} onRetry={load} />;
  if (!songs) return <PageLoader />;

  return (
    <div>
      <PageHeader
        title="Songs"
        icon={<Music className="h-5 w-5" />}
        subtitle={`${songs.length} song${songs.length === 1 ? '' : 's'} in your repertoire`}
        actions={
          <>
            <button className="btn-ghost" onClick={() => downloadFile('/export/songs.csv', 'songs.csv').catch((e) => toast.error(errorMessage(e)))} disabled={!songs.length}>
              <Download className="h-4 w-4" /> CSV
            </button>
            <Link to="/songs/import" className="btn-secondary"><Upload className="h-4 w-4" /> Import</Link>
            <Link to="/songs/mashup/new" className="btn-secondary"><Layers className="h-4 w-4" /> New mash up</Link>
            <Link to="/songs/new" className="btn-primary"><Plus className="h-4 w-4" /> Add song</Link>
          </>
        }
      />
      {songs.length === 0 ? (
        <EmptyState
          icon={<Music className="h-7 w-7" />}
          title="Build your repertoire"
          body="Add songs one at a time with catalog search, or import a whole list from a spreadsheet."
          action={<div className="flex gap-2"><Link to="/songs/new" className="btn-primary"><Plus className="h-4 w-4" /> Add song</Link><Link to="/songs/import" className="btn-secondary"><Upload className="h-4 w-4" /> Import list</Link></div>}
        />
      ) : (
        <>
          <div className="mb-4 flex flex-col gap-3 sm:flex-row">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" />
              <input className="input pl-9" placeholder="Search title, artist, album…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search songs" />
            </div>
            <select className="input sm:w-44" value={genre} onChange={(e) => setGenre(e.target.value)} aria-label="Filter by genre">
              <option value="">All genres</option>
              {genres.map((g) => <option key={g}>{g}</option>)}
            </select>
            <div className="relative sm:w-44">
              <ArrowDownAZ className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" />
              <select className="input pl-9" value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label="Sort songs">
                <option value="title">Title</option>
                <option value="artist">Artist</option>
                <option value="key">Key</option>
                <option value="created_at">Recently added</option>
              </select>
            </div>
          </div>
          <div className="mb-4">
            <OwnershipFilter value={scope} bandId={bandId} items={songs} onChange={setScope} onBandChange={setBandId} includeOriginals />
          </div>
          <div className="card overflow-hidden">
            <table className="w-full text-sm">
              <thead className="hidden border-b border-gray-800 bg-gray-900/50 text-left text-xs uppercase tracking-wider text-gray-500 md:table-header-group">
                <tr>
                  <th className="px-4 py-3 font-medium">Song</th>
                  <th className="px-4 py-3 font-medium">Key</th>
                  <th className="px-4 py-3 font-medium">BPM</th>
                  <th className="px-4 py-3 font-medium">Length</th>
                  <th className="px-4 py-3 font-medium">Genre</th>
                  <th className="px-4 py-3"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800">
                {filtered.map((s) => {
                  const editHref = s.is_mashup ? `/songs/mashup/edit/${s.id}` : `/songs/edit/${s.id}`;
                  const isExpanded = s.is_mashup && expanded.has(s.id);
                  return (
                    <Fragment key={s.id}>
                      <tr className="group transition hover:bg-gray-800/40">
                        <td className="px-4 py-3">
                          <div className="flex items-start gap-2">
                            {s.is_mashup && (
                              <button
                                type="button"
                                className="btn-icon mt-0.5 shrink-0 p-0.5"
                                onClick={() => toggleExpand(s.id)}
                                aria-expanded={isExpanded}
                                aria-label={`${isExpanded ? 'Collapse' : 'Expand'} parts of ${s.title}`}
                              >
                                {isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                              </button>
                            )}
                            <Link to={editHref} className="block min-w-0 flex-1">
                              <span className="flex flex-wrap items-center gap-2 font-medium text-gray-100">
                                {s.title}
                                {s.is_original && <span className="chip bg-amber-500/15 text-amber-300 ring-amber-500/30">Original</span>}
                                {s.is_mashup && <span className="chip bg-teal-500/15 text-teal-300 ring-teal-500/30">Mash Up</span>}
                                {s.visibility === 'private' && <span className="chip bg-gray-800 text-gray-300 ring-gray-700" title="Only you can see this song"><Lock className="h-3 w-3" /> Private</span>}
                                {s.is_owner === false && <span className="chip bg-purple-500/15 text-purple-300 ring-purple-500/30" title="Shared with a band you manage">from {s.owner_name}</span>}
                                <SharedViaChip item={s} />
                                {s.visibility === 'connections' && <span className="chip bg-sky-500/15 text-sky-300 ring-sky-500/30" title="Visible to band members and connections"><Users className="h-3 w-3" /> Connections</span>}
                              </span>
                              <span className="block text-xs text-gray-500">{s.artist}{s.album ? ` · ${s.album}` : ''}</span>
                              <span className="mt-1 flex gap-3 text-xs text-gray-400 md:hidden">
                                {s.key && <span>{s.key}</span>}<span>{s.tempo} BPM</span><span>{formatDuration(s.duration)}</span>
                              </span>
                            </Link>
                          </div>
                        </td>
                        <td className="hidden px-4 py-3 text-gray-300 md:table-cell">{s.key || '—'}</td>
                        <td className="hidden px-4 py-3 text-gray-300 md:table-cell">{s.tempo}</td>
                        <td className="hidden px-4 py-3 text-gray-300 md:table-cell">{s.duration ? formatDuration(s.duration) : '—'}</td>
                        <td className="hidden px-4 py-3 text-gray-400 md:table-cell">{s.genre || '—'}</td>
                        <td className="px-4 py-3">
                          <div className="flex items-center justify-end gap-1">
                            {s.has_lyrics && <span title="Has lyrics"><FileText className="h-4 w-4 text-gray-500" /></span>}
                            {s.has_chords && <span title="Has chords"><Guitar className="h-4 w-4 text-gray-500" /></span>}
                            {s.is_owner === false && <button className="btn-icon" onClick={() => copy(s)} aria-label={`Copy ${s.title} to my songs`} title="Copy to my songs"><Copy className="h-4 w-4" /></button>}
                            <Link to={editHref} className="btn-icon" aria-label={`Edit ${s.title}`}><Pencil className="h-4 w-4" /></Link>
                            <button className="btn-icon hover:text-red-400" onClick={() => setToDelete(s)} aria-label={`Delete ${s.title}`}><Trash2 className="h-4 w-4" /></button>
                          </div>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="bg-gray-900/60">
                          <td colSpan={6} className="px-4 py-2.5 pl-11">
                            {s.mashup_parts && s.mashup_parts.length > 0 ? (
                              <ol className="space-y-1 text-xs">
                                {s.mashup_parts.map((part, idx) => (
                                  <li key={`${part.song_id}-${part.position}-${idx}`} className="flex flex-wrap items-center gap-2 text-gray-300">
                                    <span className="w-4 text-right text-gray-500">{idx + 1}.</span>
                                    {part.section && (
                                      <span className="rounded bg-teal-500/15 px-1.5 py-0.5 text-[11px] font-medium text-teal-300 ring-1 ring-inset ring-teal-500/30">
                                        {part.section}
                                      </span>
                                    )}
                                    <span className="font-medium text-gray-100">{part.title}</span>
                                    {part.artist && <span className="text-gray-500">— {part.artist}</span>}
                                  </li>
                                ))}
                              </ol>
                            ) : (
                              <p className="text-xs text-gray-500">No parts in this mash up.</p>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
            {filtered.length === 0 && <p className="px-4 py-10 text-center text-sm text-gray-500">No songs match your filters.</p>}
          </div>
        </>
      )}
      <ConfirmDialog
        open={!!toDelete}
        title="Delete song?"
        body={toDelete?.is_owner === false
          ? <>“{toDelete?.title}” belongs to {toDelete?.owner_name}. Deleting it removes it from their repertoire, every band and any setlists that include it.</>
          : <>“{toDelete?.title}” will be removed from your repertoire and from any setlists that include it.</>}
        onCancel={() => setToDelete(null)}
        onConfirm={remove}
        busy={busy}
      />
    </div>
  );
}
