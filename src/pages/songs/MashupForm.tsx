import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ChevronDown, ChevronUp, Copy, FileText, Layers, Plus, Save, Search, Trash2 } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import type { SearchResult, Song, SongVisibility } from '../../lib/types';
import { GENRES, KEY_OPTIONS, SONG_VISIBILITY, TUNINGS } from '../../lib/constants';
import { formatDuration, parseDuration } from '../../lib/format';
import { useToast } from '../../contexts/ToastContext';
import SongSearch from '../../components/SongSearch';
import { ConfirmDialog, ErrorBanner, Field, PageHeader, PageLoader, Spinner } from '../../components/ui';

interface FormState {
  title: string;
  artist: string;
  key: string;
  tempo: string;
  duration: string;
  genre: string;
  guitar_tuning: string;
  notes: string;
  visibility: SongVisibility;
}

const EMPTY: FormState = {
  title: '',
  artist: '',
  key: '',
  tempo: '120',
  duration: '',
  genre: '',
  guitar_tuning: 'Standard (E A D G B E)',
  notes: '',
  visibility: 'bands',
};

interface LyricsSection {
  key: string;
  label: string;
  text: string;
}

interface DraftPart {
  uid: string;
  song_id: number;
  title: string;
  artist: string;
  section: string;
  lyrics_excerpt: string;
  mode: 'section' | 'whole' | 'custom';
  sectionKey: string;
  loadingLyrics?: boolean;
}

const SECTION_HEADER_RE = /^\s*\[([^\]]+)\]\s*$/;

function parseLyricsSections(lyrics: string): LyricsSection[] {
  if (!lyrics.trim()) return [];
  const lines = lyrics.split(/\r?\n/);
  const raw: { name: string; lines: string[] }[] = [];
  let current: { name: string; lines: string[] } | null = null;

  for (const line of lines) {
    const match = SECTION_HEADER_RE.exec(line);
    if (match) {
      if (current) raw.push(current);
      current = { name: match[1].trim(), lines: [] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) raw.push(current);

  const counts = new Map<string, number>();
  return raw
    .map((sec, idx) => {
      const seen = (counts.get(sec.name) ?? 0) + 1;
      counts.set(sec.name, seen);
      const label = seen > 1 ? `${sec.name} (${seen})` : sec.name;
      return {
        key: `sec:${idx}`,
        label,
        text: sec.lines.join('\n').trim(),
      };
    })
    .filter((sec) => sec.label.length > 0);
}

function resolveModeForPart(section: string, lyrics: string): { mode: 'section' | 'whole' | 'custom'; sectionKey: string } {
  const sections = parseLyricsSections(lyrics);
  if (lyrics.trim()) {
    const matched = sections.find((s) => s.label === section);
    if (matched) return { mode: 'section', sectionKey: matched.key };
    if (section === 'Whole song') return { mode: 'whole', sectionKey: '__whole__' };
    return { mode: 'custom', sectionKey: '__custom__' };
  }
  return { mode: 'custom', sectionKey: '__custom__' };
}

function buildCombinedLyrics(parts: DraftPart[]): string {
  return parts
    .map((p) => {
      const body = p.lyrics_excerpt.trim();
      if (!body) return '';
      const sec = p.section.trim();
      const header = sec ? `[${p.title} — ${sec}]` : `[${p.title}]`;
      return `${header}\n${body}`;
    })
    .filter(Boolean)
    .join('\n\n');
}

export default function MashupForm() {
  const { id } = useParams();
  const editing = !!id;
  const navigate = useNavigate();
  const goBack = (e: React.MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if ((window.history.state?.idx ?? 0) > 0) { e.preventDefault(); navigate(-1); }
  };
  const toast = useToast();
  const uidCounter = useRef(0);
  const nextUid = () => `part-${++uidCounter.current}`;

  const [form, setForm] = useState<FormState>(EMPTY);
  const [parts, setParts] = useState<DraftPart[]>([]);
  const [mySongs, setMySongs] = useState<Song[]>([]);
  const [songsLoading, setSongsLoading] = useState(true);
  const [lyricsCache, setLyricsCache] = useState<Record<number, string>>({});
  const [pickerTab, setPickerTab] = useState<'mine' | 'catalog'>('mine');
  const [songQuery, setSongQuery] = useState('');
  const [addingCatalog, setAddingCatalog] = useState(false);

  const [loading, setLoading] = useState(editing);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [access, setAccess] = useState<Pick<Song, 'is_owner' | 'can_edit' | 'owner_name'>>({ is_owner: true, can_edit: true });
  const isOwner = access.is_owner !== false;
  const canEdit = isOwner || !!access.can_edit;

  useEffect(() => {
    api
      .get<Song[]>('/songs')
      .then((list) => setMySongs(list))
      .catch(() => {})
      .finally(() => setSongsLoading(false));
  }, []);

  useEffect(() => {
    document.title = `${editing ? 'Edit' : 'New'} mash up · GigMasterPro`;
    if (!editing) return;
    let active = true;
    api
      .get<Song>(`/songs/${id}`)
      .then((s) => {
        if (!active) return;
        setAccess({ is_owner: s.is_owner, can_edit: s.can_edit, owner_name: s.owner_name });
        if (s.is_owner === false && !s.can_edit) document.title = 'View mash up · GigMasterPro';
        setForm({
          title: s.title,
          artist: s.artist,
          key: s.key,
          tempo: String(s.tempo),
          duration: s.duration ? formatDuration(s.duration) : '',
          genre: s.genre,
          guitar_tuning: s.guitar_tuning,
          notes: s.notes ?? '',
          visibility: s.visibility ?? 'bands',
        });
        const initialParts: DraftPart[] = (s.mashup_parts ?? []).map((p) => ({
          uid: nextUid(),
          song_id: p.song_id,
          title: p.title,
          artist: p.artist,
          section: p.section ?? '',
          lyrics_excerpt: p.lyrics_excerpt ?? '',
          mode: 'custom',
          sectionKey: '__custom__',
        }));
        setParts(initialParts);

        const uniqueSongIds = Array.from(new Set(initialParts.map((p) => p.song_id)));
        uniqueSongIds.forEach((songId) => {
          api
            .get<Song>(`/songs/${songId}`)
            .then((src) => {
              if (!active) return;
              const lyr = src.lyrics ?? '';
              setLyricsCache((prev) => ({ ...prev, [songId]: lyr }));
              setParts((prev) =>
                prev.map((part) => {
                  if (part.song_id !== songId) return part;
                  const resolved = resolveModeForPart(part.section, lyr);
                  return { ...part, ...resolved };
                })
              );
            })
            .catch(() => {});
        });
      })
      .catch((e) => active && setLoadError(errorMessage(e)))
      .finally(() => active && setLoading(false));
    return () => { active = false; };
  }, [id, editing]);

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => ({ ...f, [k]: v }));

  const selectableSongs = useMemo(() => {
    const selfId = editing ? Number(id) : null;
    const q = songQuery.trim().toLowerCase();
    return mySongs.filter((s) => {
      if (s.is_mashup) return false;
      if (selfId !== null && s.id === selfId) return false;
      if (!q) return true;
      return [s.title, s.artist, s.album, s.genre].some((v) => v?.toLowerCase().includes(q));
    });
  }, [mySongs, songQuery, editing, id]);

  const buildInitialPart = (song: { id: number; title: string; artist: string }, lyrics: string | undefined): DraftPart => {
    const uid = nextUid();
    if (lyrics === undefined) {
      return {
        uid,
        song_id: song.id,
        title: song.title,
        artist: song.artist,
        section: '',
        lyrics_excerpt: '',
        mode: 'custom',
        sectionKey: '__custom__',
        loadingLyrics: true,
      };
    }
    const sections = parseLyricsSections(lyrics);
    if (sections.length > 0) {
      const first = sections[0];
      return {
        uid,
        song_id: song.id,
        title: song.title,
        artist: song.artist,
        section: first.label,
        lyrics_excerpt: first.text,
        mode: 'section',
        sectionKey: first.key,
      };
    }
    if (lyrics.trim()) {
      return {
        uid,
        song_id: song.id,
        title: song.title,
        artist: song.artist,
        section: 'Whole song',
        lyrics_excerpt: lyrics.trim(),
        mode: 'whole',
        sectionKey: '__whole__',
      };
    }
    return {
      uid,
      song_id: song.id,
      title: song.title,
      artist: song.artist,
      section: '',
      lyrics_excerpt: '',
      mode: 'custom',
      sectionKey: '__custom__',
    };
  };

  const addExistingSong = async (song: Song) => {
    setErrors((prev) => {
      if (!prev.parts) return prev;
      const next = { ...prev };
      delete next.parts;
      return next;
    });
    const hasCached = Object.prototype.hasOwnProperty.call(lyricsCache, song.id);
    if (hasCached) {
      setParts((prev) => [...prev, buildInitialPart(song, lyricsCache[song.id])]);
      return;
    }
    if (song.has_lyrics === false) {
      setLyricsCache((prev) => ({ ...prev, [song.id]: '' }));
      setParts((prev) => [...prev, buildInitialPart(song, '')]);
      return;
    }
    const placeholder = buildInitialPart(song, undefined);
    setParts((prev) => [...prev, placeholder]);
    try {
      const full = await api.get<Song>(`/songs/${song.id}`);
      const lyr = full.lyrics ?? '';
      setLyricsCache((prev) => ({ ...prev, [song.id]: lyr }));
      const populated = buildInitialPart(song, lyr);
      setParts((prev) =>
        prev.map((p) => {
          if (p.uid !== placeholder.uid) return p;
          if (p.section || p.lyrics_excerpt) {
            return { ...p, ...resolveModeForPart(p.section, lyr), loadingLyrics: false };
          }
          return { ...populated, uid: p.uid };
        })
      );
    } catch {
      setParts((prev) => prev.map((p) => (p.uid === placeholder.uid ? { ...p, loadingLyrics: false } : p)));
    }
  };

  const addFromCatalog = async (r: SearchResult) => {
    setAddingCatalog(true);
    try {
      const created = await api.post<Song>('/songs', {
        title: r.title,
        artist: r.artist,
        album: r.album,
        release_date: r.release_date || null,
        key: r.key,
        tempo: r.tempo || 120,
        duration: r.duration || 0,
        genre: r.genre,
        guitar_tuning: 'Standard (E A D G B E)',
        lyrics: r.lyrics || '',
        chords: '',
        notes: '',
        is_original: false,
        visibility: 'bands',
        lrclib_id: r.lrclib_id,
      });
      const lyr = created.lyrics ?? r.lyrics ?? '';
      setMySongs((prev) => [...prev, { ...created, has_lyrics: lyr.trim().length > 0, has_chords: false }]);
      setLyricsCache((prev) => ({ ...prev, [created.id]: lyr }));
      setParts((prev) => [...prev, buildInitialPart(created, lyr)]);
      setErrors((prev) => {
        if (!prev.parts) return prev;
        const next = { ...prev };
        delete next.parts;
        return next;
      });
      toast.success(`Added “${created.title}” to your songs and mash up.`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setAddingCatalog(false);
    }
  };

  const updatePart = (uid: string, patch: Partial<DraftPart>) => {
    setParts((prev) => prev.map((p) => (p.uid === uid ? { ...p, ...patch } : p)));
  };

  const handleSectionSelect = (part: DraftPart, value: string, sourceLyrics: string) => {
    if (value === '__whole__') {
      updatePart(part.uid, {
        mode: 'whole',
        sectionKey: '__whole__',
        section: 'Whole song',
        lyrics_excerpt: sourceLyrics.trim(),
      });
      return;
    }
    if (value === '__custom__') {
      updatePart(part.uid, {
        mode: 'custom',
        sectionKey: '__custom__',
        section: part.section === 'Whole song' ? '' : part.section,
      });
      return;
    }
    const sections = parseLyricsSections(sourceLyrics);
    const chosen = sections.find((s) => s.key === value);
    if (chosen) {
      updatePart(part.uid, {
        mode: 'section',
        sectionKey: chosen.key,
        section: chosen.label,
        lyrics_excerpt: chosen.text,
      });
    }
  };

  const movePart = (index: number, delta: -1 | 1) => {
    setParts((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const removePart = (uid: string) => {
    setParts((prev) => prev.filter((p) => p.uid !== uid));
  };

  const loadingAnyLyrics = parts.some((p) => p.loadingLyrics);

  const validate = (): Record<string, string> => {
    const e: Record<string, string> = {};
    if (!form.title.trim()) e.title = 'Title is required.';
    const tempo = Number(form.tempo);
    if (form.tempo && (!Number.isInteger(tempo) || tempo < 40 || tempo > 300)) {
      e.tempo = 'Tempo must be a whole number between 40 and 300.';
    }
    if (parseDuration(form.duration) === null) e.duration = 'Use m:ss (e.g. 3:45) or seconds.';
    if (parts.length === 0) e.parts = 'Add at least one song to this mash up.';
    else if (parts.some((p) => p.loadingLyrics)) e.parts = 'Wait for song lyrics to finish loading before saving.';
    return e;
  };

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length) return;
    setSaving(true);
    const { visibility, ...rest } = form;
    const payload = {
      ...rest,
      ...(isOwner ? { visibility } : {}),
      tempo: form.tempo ? Number(form.tempo) : 120,
      duration: parseDuration(form.duration) ?? 0,
      lyrics: buildCombinedLyrics(parts),
      is_original: false,
      is_mashup: true,
      parts: parts.map((p, idx) => ({
        song_id: p.song_id,
        section: p.section.trim(),
        lyrics_excerpt: p.lyrics_excerpt,
        position: idx,
      })),
    };
    try {
      if (editing) await api.put(`/songs/${id}`, payload);
      else await api.post('/songs', payload);
      toast.success(editing ? 'Mash up updated.' : 'Mash up added to your repertoire.');
      navigate('/songs');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const copyMashup = async () => {
    try {
      const c = await api.post<Song>(`/songs/${id}/copy`);
      toast.success('Copied to your songs.');
      navigate(`/songs/mashup/edit/${c.id}`);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const remove = async () => {
    try {
      await api.del(`/songs/${id}`);
      toast.success('Mash up deleted.');
      navigate('/songs');
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  if (loadError) return <ErrorBanner message={loadError} />;
  if (loading) return <PageLoader />;

  return (
    <form onSubmit={submit} noValidate className="mx-auto max-w-4xl">
      <Link to="/songs" onClick={goBack} className="mb-4 inline-flex items-center gap-1 text-sm text-gray-400 hover:text-white">
        <ArrowLeft className="h-4 w-4" /> Songs
      </Link>
      <PageHeader
        title={!editing ? 'New mash up' : canEdit ? 'Edit mash up' : 'View mash up'}
        icon={<Layers className="h-5 w-5" />}
        subtitle={!isOwner && access.owner_name ? `From ${access.owner_name}'s repertoire${canEdit ? ' — changes are saved to their mash up' : ''}` : 'Combine sections from multiple songs into a single performance entry.'}
        actions={!isOwner ? <button type="button" className="btn-secondary" onClick={copyMashup}><Copy className="h-4 w-4" /> Copy to my songs</button> : undefined}
      />

      <div className="space-y-6">
        <fieldset disabled={!canEdit} className="contents">
          <section className="card grid gap-4 p-5 sm:grid-cols-2" aria-label="Mash up details">
            <Field label="Title *" htmlFor="mashup-title" error={errors.title}>
              <input id="mashup-title" className="input" placeholder="e.g. 90s Rock Medley" value={form.title} onChange={(e) => set('title', e.target.value)} maxLength={255} required />
            </Field>
            <Field label="Artist" htmlFor="mashup-artist">
              <input id="mashup-artist" className="input" placeholder="e.g. Various Artists" value={form.artist} onChange={(e) => set('artist', e.target.value)} maxLength={255} />
            </Field>
            <div className="grid grid-cols-3 gap-3 sm:col-span-2">
              <Field label="Key" htmlFor="mashup-key">
                <select id="mashup-key" className="input" value={form.key} onChange={(e) => set('key', e.target.value)}>
                  <option value="">—</option>
                  {KEY_OPTIONS.map((k) => <option key={k}>{k}</option>)}
                </select>
              </Field>
              <Field label="Tempo (BPM)" htmlFor="mashup-tempo" error={errors.tempo}>
                <input id="mashup-tempo" type="number" min={40} max={300} className="input" value={form.tempo} onChange={(e) => set('tempo', e.target.value)} />
              </Field>
              <Field label="Duration" htmlFor="mashup-duration" error={errors.duration} hint="m:ss">
                <input id="mashup-duration" className="input" placeholder="5:30" value={form.duration} onChange={(e) => set('duration', e.target.value)} />
              </Field>
            </div>
            <Field label="Genre" htmlFor="mashup-genre">
              <select id="mashup-genre" className="input" value={form.genre} onChange={(e) => set('genre', e.target.value)}>
                <option value="">—</option>
                {[...new Set([...GENRES, ...(form.genre ? [form.genre] : [])])].map((g) => <option key={g}>{g}</option>)}
              </select>
            </Field>
            <Field label="Guitar tuning" htmlFor="mashup-tuning">
              <input id="mashup-tuning" className="input" list="mashup-tunings" value={form.guitar_tuning} onChange={(e) => set('guitar_tuning', e.target.value)} maxLength={100} />
              <datalist id="mashup-tunings">{TUNINGS.map((t) => <option key={t} value={t} />)}</datalist>
            </Field>
            <Field
              label="Who can see this mash up"
              htmlFor="mashup-visibility"
              hint={isOwner ? SONG_VISIBILITY.find((v) => v.value === form.visibility)?.hint : `Only ${access.owner_name ?? 'the owner'} can change who sees this mash up.`}
              className="sm:col-span-2"
            >
              <select id="mashup-visibility" className="input sm:w-1/2" value={form.visibility} onChange={(e) => set('visibility', e.target.value as SongVisibility)} disabled={!isOwner}>
                {SONG_VISIBILITY.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
              </select>
            </Field>
          </section>
        </fieldset>

        {canEdit && (
          <section className="card p-5" aria-label="Add songs to mash up">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-gray-100">Add songs</h2>
                <p className="text-xs text-gray-400">Pick songs from your repertoire or search the catalog to add them as parts.</p>
              </div>
              <div className="flex rounded-lg bg-gray-800/70 p-1 text-sm" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={pickerTab === 'mine'}
                  onClick={() => setPickerTab('mine')}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium ${pickerTab === 'mine' ? 'bg-purple-600 text-white' : 'text-gray-400 hover:text-white'}`}
                >
                  My songs
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={pickerTab === 'catalog'}
                  onClick={() => setPickerTab('catalog')}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium ${pickerTab === 'catalog' ? 'bg-purple-600 text-white' : 'text-gray-400 hover:text-white'}`}
                >
                  Catalog search
                </button>
              </div>
            </div>

            {pickerTab === 'mine' ? (
              <div>
                <div className="relative mb-3">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" />
                  <input
                    className="input pl-9"
                    placeholder="Filter your songs by title, artist, album…"
                    value={songQuery}
                    onChange={(e) => setSongQuery(e.target.value)}
                    aria-label="Filter your songs"
                  />
                </div>
                {songsLoading ? (
                  <div className="flex items-center justify-center py-6"><Spinner className="h-5 w-5" /></div>
                ) : selectableSongs.length === 0 ? (
                  <p className="rounded-lg border border-gray-800 px-4 py-6 text-center text-sm text-gray-500">
                    {mySongs.length === 0 ? 'No songs in your repertoire yet. Use Catalog search to add one.' : 'No matching songs found.'}
                  </p>
                ) : (
                  <ul className="max-h-60 divide-y divide-gray-800 overflow-y-auto rounded-lg border border-gray-800 scrollbar-thin">
                    {selectableSongs.map((s) => (
                      <li key={s.id} className="flex items-center justify-between gap-3 px-3 py-2.5 hover:bg-gray-800/50">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-gray-100">{s.title}</p>
                          <p className="truncate text-xs text-gray-400">
                            {[s.artist, s.key, s.tempo ? `${s.tempo} BPM` : ''].filter(Boolean).join(' · ')}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {s.has_lyrics && <span title="Has lyrics"><FileText className="h-3.5 w-3.5 text-gray-500" /></span>}
                          <button type="button" className="btn-secondary btn-sm" onClick={() => addExistingSong(s)}>
                            <Plus className="h-3.5 w-3.5" /> Add
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <div className="relative">
                <SongSearch onSelect={addFromCatalog} />
                {addingCatalog && (
                  <div className="mt-2 flex items-center gap-2 text-xs text-purple-300">
                    <Spinner className="h-3.5 w-3.5" /> Adding song to your repertoire and mash up…
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        <section className="card p-5" aria-label="Mash up parts">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-gray-100">Mash up parts ({parts.length})</h2>
              <p className="text-xs text-gray-400">Choose a section for each song and reorder parts. Excerpts are combined into the mash up lyrics on save.</p>
            </div>
          </div>
          {errors.parts && <p className="mb-3 text-xs text-red-400">{errors.parts}</p>}
          {parts.length === 0 ? (
            <p className="rounded-lg border border-dashed border-gray-800 px-4 py-8 text-center text-sm text-gray-500">
              No parts yet. Add songs above to build your mash up.
            </p>
          ) : (
            <div className="space-y-4">
              {parts.map((part, idx) => {
                const sourceLyrics = lyricsCache[part.song_id] ?? '';
                const hasSourceLyrics = sourceLyrics.trim().length > 0;
                const sections = hasSourceLyrics ? parseLyricsSections(sourceLyrics) : [];

                return (
                  <div key={part.uid} className="rounded-xl border border-gray-800 bg-gray-900/50 p-4">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-teal-500/15 text-xs font-semibold text-teal-300 ring-1 ring-inset ring-teal-500/30">
                          {idx + 1}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-gray-100">{part.title}</p>
                          {part.artist && <p className="truncate text-xs text-gray-400">{part.artist}</p>}
                        </div>
                      </div>
                      {canEdit && (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            className="btn-icon"
                            onClick={() => movePart(idx, -1)}
                            disabled={idx === 0}
                            aria-label={`Move ${part.title} up`}
                            title="Move up"
                          >
                            <ChevronUp className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            className="btn-icon"
                            onClick={() => movePart(idx, 1)}
                            disabled={idx === parts.length - 1}
                            aria-label={`Move ${part.title} down`}
                            title="Move down"
                          >
                            <ChevronDown className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            className="btn-icon hover:text-red-400"
                            onClick={() => removePart(part.uid)}
                            aria-label={`Remove ${part.title}`}
                            title="Remove part"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      )}
                    </div>

                    {part.loadingLyrics ? (
                      <div className="flex items-center gap-2 py-3 text-xs text-gray-400">
                        <Spinner className="h-3.5 w-3.5" /> Loading song lyrics…
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {hasSourceLyrics ? (
                          <div className="grid gap-3 sm:grid-cols-2">
                            <Field label="Section" htmlFor={`section-select-${part.uid}`}>
                              <select
                                id={`section-select-${part.uid}`}
                                className="input"
                                value={part.sectionKey}
                                disabled={!canEdit}
                                onChange={(e) => handleSectionSelect(part, e.target.value, sourceLyrics)}
                              >
                                {sections.map((sec) => (
                                  <option key={sec.key} value={sec.key}>{sec.label}</option>
                                ))}
                                <option value="__whole__">Whole song</option>
                                <option value="__custom__">Custom</option>
                              </select>
                            </Field>
                            {part.mode === 'custom' && (
                              <Field label="Custom section name" htmlFor={`section-name-${part.uid}`}>
                                <input
                                  id={`section-name-${part.uid}`}
                                  className="input"
                                  placeholder="e.g. Verse 1, Chorus, Outro"
                                  value={part.section}
                                  maxLength={100}
                                  disabled={!canEdit}
                                  onChange={(e) => updatePart(part.uid, { section: e.target.value })}
                                />
                              </Field>
                            )}
                          </div>
                        ) : (
                          <Field label="Section" htmlFor={`section-free-${part.uid}`}>
                            <input
                              id={`section-free-${part.uid}`}
                              className="input sm:w-1/2"
                              placeholder="e.g. Verse 1, Chorus, Bridge"
                              value={part.section}
                              maxLength={100}
                              disabled={!canEdit}
                              onChange={(e) => updatePart(part.uid, { section: e.target.value })}
                            />
                          </Field>
                        )}

                        <Field label="Lyrics excerpt" htmlFor={`excerpt-${part.uid}`}>
                          <textarea
                            id={`excerpt-${part.uid}`}
                            className="input min-h-[110px] font-mono text-xs leading-relaxed"
                            placeholder="Lyrics for this part…"
                            value={part.lyrics_excerpt}
                            readOnly={!canEdit}
                            onChange={(e) => updatePart(part.uid, { lyrics_excerpt: e.target.value })}
                          />
                        </Field>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="card p-5">
          <Field label="Performance notes" htmlFor="mashup-notes" hint="Transitions, cues, key changes…">
            <textarea
              id="mashup-notes"
              className="input min-h-[100px]"
              value={form.notes}
              onChange={(e) => set('notes', e.target.value)}
              readOnly={!canEdit}
            />
          </Field>
        </section>

        <div className="flex flex-wrap items-center justify-between gap-3">
          {editing && canEdit ? (
            <button type="button" className="btn-ghost text-red-400 hover:text-red-300" onClick={() => setConfirmDelete(true)}>
              <Trash2 className="h-4 w-4" /> Delete
            </button>
          ) : <span />}
          <div className="flex gap-2">
            <Link to="/songs" onClick={goBack} className="btn-secondary">Cancel</Link>
            {canEdit && (
              <button className="btn-primary" disabled={saving || loadingAnyLyrics}>
                {saving ? <Spinner className="h-4 w-4 text-white" /> : <Save className="h-4 w-4" />}
                {editing ? 'Save changes' : 'Create mash up'}
              </button>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        title="Delete mash up?"
        body={isOwner ? 'This removes the mash up from your repertoire and all setlists. Source songs are not affected.' : `This deletes ${access.owner_name}'s mash up for everyone and removes it from all setlists.`}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={remove}
      />
    </form>
  );
}
