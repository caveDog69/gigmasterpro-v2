import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowDown, ArrowLeft, ArrowUp, Copy, Layers, Plus, Save, Search, Trash2 } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import type { SearchResult, Song, SongVisibility } from '../../lib/types';
import { GENRES, KEY_OPTIONS, SONG_VISIBILITY } from '../../lib/constants';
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
  notes: '',
  visibility: 'bands',
};

interface ParsedSection {
  key: string;
  name: string;
  label: string;
  text: string;
}

interface DraftPart {
  uid: number;
  song_id: number;
  title: string;
  artist: string;
  section: string;
  lyrics_excerpt: string;
  mode: string; // section key, '__whole__', or '__custom__'
}

function parseLyricsSections(lyrics: string): ParsedSection[] {
  if (!lyrics.trim()) return [];
  const lines = lyrics.replace(/\r\n/g, '\n').split('\n');
  const raw: { name: string; lines: string[] }[] = [];
  let current: { name: string; lines: string[] } | null = null;
  for (const line of lines) {
    const m = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (m) {
      if (current) raw.push(current);
      current = { name: m[1].trim(), lines: [] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) raw.push(current);
  const counts = new Map<string, number>();
  return raw.map((sec, idx) => {
    const n = (counts.get(sec.name) ?? 0) + 1;
    counts.set(sec.name, n);
    return {
      key: `sec_${idx}`,
      name: sec.name,
      label: n > 1 ? `${sec.name} (${n})` : sec.name,
      text: sec.lines.join('\n').trim(),
    };
  });
}

function buildMashupLyrics(parts: DraftPart[]): string {
  return parts
    .map((p) => {
      const songLabel = p.artist ? `${p.title} — ${p.artist}` : p.title;
      const header = [p.section.trim(), songLabel].filter(Boolean).join(' · ');
      const body = p.lyrics_excerpt.trim();
      if (!header && !body) return '';
      return body ? `[${header}]\n${body}` : `[${header}]`;
    })
    .filter(Boolean)
    .join('\n\n');
}

function inferPartMode(section: string, excerpt: string, lyrics: string): string {
  const sections = parseLyricsSections(lyrics);
  if (sections.length > 0) {
    const exact = sections.find((s) => s.name === section && s.text === excerpt.trim());
    if (exact) return exact.key;
    const byName = sections.find((s) => s.name === section);
    if (byName && !excerpt.trim()) return byName.key;
  }
  if (lyrics.trim() && section === 'Whole song') return '__whole__';
  return '__custom__';
}

export default function MashupForm() {
  const { id } = useParams();
  const editing = !!id;
  const mashupId = id ? Number(id) : null;
  const navigate = useNavigate();
  const goBack = (e: React.MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if ((window.history.state?.idx ?? 0) > 0) {
      e.preventDefault();
      navigate(-1);
    }
  };
  const toast = useToast();
  const nextUid = useRef(1);

  const [form, setForm] = useState<FormState>(EMPTY);
  const [parts, setParts] = useState<DraftPart[]>([]);
  const [mySongs, setMySongs] = useState<Song[]>([]);
  const [lyricsBySongId, setLyricsBySongId] = useState<Record<number, string>>({});
  const [pickerTab, setPickerTab] = useState<'my' | 'catalog'>('my');
  const [songFilter, setSongFilter] = useState('');
  const [addingSongId, setAddingSongId] = useState<number | null>(null);
  const [addingCatalog, setAddingCatalog] = useState(false);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [access, setAccess] = useState<Pick<Song, 'is_owner' | 'can_edit' | 'owner_name'>>({ is_owner: true, can_edit: true });
  const isOwner = access.is_owner !== false;
  const canEdit = isOwner || !!access.can_edit;

  useEffect(() => {
    document.title = `${editing ? 'Edit' : 'New'} mash up · GigMasterPro`;
    let cancelled = false;

    const loadAll = async () => {
      try {
        const listReq = api.get<Song[]>('/songs');
        const songReq = editing ? api.get<Song>(`/songs/${id}`) : Promise.resolve(null);
        const [list, existing] = await Promise.all([listReq, songReq]);
        if (cancelled) return;
        setMySongs(list);

        if (existing) {
          setAccess({ is_owner: existing.is_owner, can_edit: existing.can_edit, owner_name: existing.owner_name });
          if (existing.is_owner === false && !existing.can_edit) {
            document.title = 'View mash up · GigMasterPro';
          }
          setForm({
            title: existing.title,
            artist: existing.artist,
            key: existing.key,
            tempo: String(existing.tempo),
            duration: existing.duration ? formatDuration(existing.duration) : '',
            genre: existing.genre,
            notes: existing.notes ?? '',
            visibility: existing.visibility ?? 'bands',
          });

          const existingParts = existing.mashup_parts ?? [];
          const uniqueIds = Array.from(new Set(existingParts.map((p) => p.song_id)));
          const fetchedLyrics: Record<number, string> = {};
          await Promise.all(
            uniqueIds.map(async (sid) => {
              try {
                const detail = await api.get<Song>(`/songs/${sid}`);
                fetchedLyrics[sid] = detail.lyrics ?? '';
              } catch {
                fetchedLyrics[sid] = '';
              }
            })
          );
          if (cancelled) return;
          setLyricsBySongId(fetchedLyrics);
          setParts(
            existingParts.map((p) => {
              const srcLyrics = fetchedLyrics[p.song_id] ?? '';
              const excerpt = p.lyrics_excerpt ?? '';
              return {
                uid: nextUid.current++,
                song_id: p.song_id,
                title: p.title,
                artist: p.artist,
                section: p.section,
                lyrics_excerpt: excerpt,
                mode: inferPartMode(p.section, excerpt, srcLyrics),
              };
            })
          );
        }
      } catch (e) {
        if (!cancelled) setLoadError(errorMessage(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    loadAll();
    return () => {
      cancelled = true;
    };
  }, [id, editing]);

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => ({ ...f, [k]: v }));

  const pickableSongs = useMemo(() => {
    const q = songFilter.trim().toLowerCase();
    return mySongs.filter((s) => {
      if (s.is_mashup) return false;
      if (mashupId !== null && s.id === mashupId) return false;
      if (!q) return true;
      return [s.title, s.artist, s.album].some((v) => v?.toLowerCase().includes(q));
    });
  }, [mySongs, songFilter, mashupId]);

  const appendPartWithLyrics = (song: Pick<Song, 'id' | 'title' | 'artist'>, lyrics: string) => {
    const sections = parseLyricsSections(lyrics);
    let section = '';
    let lyrics_excerpt = '';
    let mode = '__custom__';
    if (sections.length > 0) {
      section = sections[0].name;
      lyrics_excerpt = sections[0].text;
      mode = sections[0].key;
    } else if (lyrics.trim()) {
      section = 'Whole song';
      lyrics_excerpt = lyrics.trim();
      mode = '__whole__';
    }
    setParts((prev) => [
      ...prev,
      {
        uid: nextUid.current++,
        song_id: song.id,
        title: song.title,
        artist: song.artist,
        section,
        lyrics_excerpt,
        mode,
      },
    ]);
  };

  const addMySong = async (s: Song) => {
    setAddingSongId(s.id);
    try {
      let lyrics = lyricsBySongId[s.id];
      if (lyrics === undefined) {
        if (s.has_lyrics === false) {
          lyrics = '';
        } else {
          const detail = await api.get<Song>(`/songs/${s.id}`);
          lyrics = detail.lyrics ?? '';
        }
        setLyricsBySongId((prev) => ({ ...prev, [s.id]: lyrics }));
      }
      appendPartWithLyrics(s, lyrics);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setAddingSongId(null);
    }
  };

  const addCatalogResult = async (r: SearchResult) => {
    setAddingCatalog(true);
    try {
      const created = await api.post<Song>('/songs', {
        title: r.title,
        artist: r.artist,
        album: r.album,
        release_date: r.release_date || null,
        key: r.key || '',
        tempo: r.tempo && r.tempo >= 40 && r.tempo <= 300 ? r.tempo : 120,
        duration: r.duration || 0,
        genre: r.genre || '',
        guitar_tuning: 'Standard (E A D G B E)',
        lyrics: r.lyrics || '',
        chords: '',
        notes: '',
        is_original: false,
        visibility: 'bands',
        lrclib_id: r.lrclib_id,
      });
      const lyrics = created.lyrics ?? r.lyrics ?? '';
      setMySongs((prev) => [...prev, { ...created, has_lyrics: !!lyrics }].sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })));
      setLyricsBySongId((prev) => ({ ...prev, [created.id]: lyrics }));
      appendPartWithLyrics(created, lyrics);
      toast.success(`Added “${created.title}” to your songs and mash up.`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setAddingCatalog(false);
    }
  };

  const updatePart = (uid: number, patch: Partial<DraftPart>) => {
    setParts((prev) => prev.map((p) => (p.uid === uid ? { ...p, ...patch } : p)));
  };

  const handleSectionSelect = (part: DraftPart, mode: string) => {
    const srcLyrics = lyricsBySongId[part.song_id] ?? '';
    if (mode === '__whole__') {
      updatePart(part.uid, { mode, section: 'Whole song', lyrics_excerpt: srcLyrics.trim() });
      return;
    }
    if (mode === '__custom__') {
      updatePart(part.uid, { mode, section: part.section === 'Whole song' ? '' : part.section });
      return;
    }
    const found = parseLyricsSections(srcLyrics).find((s) => s.key === mode);
    if (found) {
      updatePart(part.uid, { mode, section: found.name, lyrics_excerpt: found.text });
    }
  };

  const movePart = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= parts.length) return;
    setParts((prev) => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const removePart = (uid: number) => {
    setParts((prev) => prev.filter((p) => p.uid !== uid));
  };

  const validate = (): Record<string, string> => {
    const e: Record<string, string> = {};
    if (!form.title.trim()) e.title = 'Title is required.';
    const tempo = Number(form.tempo);
    if (form.tempo && (!Number.isInteger(tempo) || tempo < 40 || tempo > 300)) {
      e.tempo = 'Tempo must be a whole number between 40 and 300.';
    }
    if (parseDuration(form.duration) === null) {
      e.duration = 'Use m:ss (e.g. 3:45) or seconds.';
    }
    if (parts.length === 0) {
      e.parts = 'Add at least one song part to your mash up.';
    }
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
      lyrics: buildMashupLyrics(parts),
      is_mashup: true,
      parts: parts.map((p, i) => ({
        song_id: p.song_id,
        section: p.section.trim(),
        lyrics_excerpt: p.lyrics_excerpt,
        position: i,
      })),
    };
    try {
      if (editing) await api.put(`/songs/${id}`, payload);
      else await api.post('/songs', payload);
      toast.success(editing ? 'Mash up updated.' : 'Mash up created.');
      navigate('/songs');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const copy = async () => {
    try {
      const c = await api.post<Song>(`/songs/${id}/copy`);
      toast.success('Copied to your songs.');
      navigate(c.is_mashup ? `/songs/mashup/edit/${c.id}` : `/songs/edit/${c.id}`);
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
        subtitle={!isOwner && access.owner_name ? `From ${access.owner_name}'s repertoire${canEdit ? ' — changes are saved to their mash up' : ''}` : 'Combine sections from multiple songs into a single performance arrangement.'}
        actions={!isOwner ? <button type="button" className="btn-secondary" onClick={copy}><Copy className="h-4 w-4" /> Copy to my songs</button> : undefined}
      />

      <div className="space-y-6">
        <fieldset disabled={!canEdit} className="contents">
          <section className="card grid gap-4 p-5 sm:grid-cols-2" aria-label="Mash up details">
            <Field label="Title *" htmlFor="mashup-title" error={errors.title}>
              <input id="mashup-title" className="input" placeholder="e.g. 90s Rock Medley" value={form.title} onChange={(e) => set('title', e.target.value)} maxLength={255} required />
            </Field>
            <Field label="Artist" htmlFor="mashup-artist">
              <input id="mashup-artist" className="input" placeholder="e.g. Various / Band name" value={form.artist} onChange={(e) => set('artist', e.target.value)} maxLength={255} />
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
            <Field
              label="Who can see this mash up"
              htmlFor="mashup-visibility"
              hint={isOwner ? SONG_VISIBILITY.find((v) => v.value === form.visibility)?.hint : `Only ${access.owner_name ?? 'the owner'} can change who sees this mash up.`}
            >
              <select id="mashup-visibility" className="input" value={form.visibility} onChange={(e) => set('visibility', e.target.value as SongVisibility)} disabled={!isOwner}>
                {SONG_VISIBILITY.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
              </select>
            </Field>
          </section>
        </fieldset>

        {canEdit && (
          <section
            className="card p-5"
            aria-label="Add song parts"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') e.preventDefault();
            }}
          >
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-gray-100">Add songs to mash up</h2>
              <div className="flex rounded-lg bg-gray-800/70 p-1 text-sm" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={pickerTab === 'my'}
                  onClick={() => setPickerTab('my')}
                  className={`rounded-md px-3.5 py-1.5 font-medium ${pickerTab === 'my' ? 'bg-purple-600 text-white' : 'text-gray-400 hover:text-white'}`}
                >
                  My songs
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={pickerTab === 'catalog'}
                  onClick={() => setPickerTab('catalog')}
                  className={`rounded-md px-3.5 py-1.5 font-medium ${pickerTab === 'catalog' ? 'bg-purple-600 text-white' : 'text-gray-400 hover:text-white'}`}
                >
                  Catalog search
                </button>
              </div>
            </div>

            {pickerTab === 'my' ? (
              <div>
                <div className="relative mb-3">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" />
                  <input
                    className="input pl-9"
                    placeholder="Filter your songs by title, artist, album…"
                    value={songFilter}
                    onChange={(e) => setSongFilter(e.target.value)}
                    aria-label="Filter my songs"
                  />
                </div>
                <div className="max-h-60 overflow-y-auto rounded-lg border border-gray-800 divide-y divide-gray-800/70 scrollbar-thin">
                  {pickableSongs.length === 0 ? (
                    <p className="px-4 py-6 text-center text-sm text-gray-500">
                      {mySongs.length === 0 ? 'No songs in your repertoire yet. Try Catalog search.' : 'No matching songs.'}
                    </p>
                  ) : (
                    pickableSongs.map((s) => (
                      <div key={s.id} className="flex items-center justify-between gap-3 px-3 py-2.5 hover:bg-gray-800/40">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-gray-100">{s.title}</p>
                          <p className="truncate text-xs text-gray-400">{s.artist || 'Unknown artist'}{s.key ? ` · ${s.key}` : ''}</p>
                        </div>
                        <button
                          type="button"
                          className="btn-secondary btn-sm shrink-0"
                          disabled={addingSongId === s.id}
                          onClick={() => addMySong(s)}
                        >
                          {addingSongId === s.id ? <Spinner className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />} Add
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            ) : (
              <div>
                <SongSearch onSelect={addCatalogResult} />
                {addingCatalog && (
                  <p className="mt-2 flex items-center gap-2 text-xs text-gray-400">
                    <Spinner className="h-3.5 w-3.5" /> Adding song to your repertoire and mash up…
                  </p>
                )}
              </div>
            )}
          </section>
        )}

        <section className="card p-5" aria-label="Mash up parts">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-gray-100">
              Mash up parts ({parts.length})
            </h2>
            {errors.parts && <p className="text-xs text-red-400">{errors.parts}</p>}
          </div>

          {parts.length === 0 ? (
            <p className="rounded-lg border border-dashed border-gray-800 px-4 py-8 text-center text-sm text-gray-500">
              No parts yet. Pick songs above to build your mash up.
            </p>
          ) : (
            <div className="space-y-4">
              {parts.map((part, idx) => {
                const srcLyrics = lyricsBySongId[part.song_id] ?? '';
                const parsedSections = parseLyricsSections(srcLyrics);
                const hasLyrics = srcLyrics.trim().length > 0;
                const showDropdown = parsedSections.length > 0 || hasLyrics;
                const showCustomInput = !showDropdown || part.mode === '__custom__';

                return (
                  <div key={part.uid} className="rounded-xl border border-gray-800 bg-gray-900/50 p-4">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-teal-500/15 text-xs font-semibold text-teal-300 ring-1 ring-teal-500/30">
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
                            disabled={idx === 0}
                            onClick={() => movePart(idx, -1)}
                            aria-label={`Move ${part.title} up`}
                            title="Move up"
                          >
                            <ArrowUp className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            className="btn-icon"
                            disabled={idx === parts.length - 1}
                            onClick={() => movePart(idx, 1)}
                            aria-label={`Move ${part.title} down`}
                            title="Move down"
                          >
                            <ArrowDown className="h-4 w-4" />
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

                    <div className="grid gap-3 sm:grid-cols-2">
                      {showDropdown && (
                        <Field label="Section" htmlFor={`part-select-${part.uid}`}>
                          <select
                            id={`part-select-${part.uid}`}
                            className="input"
                            disabled={!canEdit}
                            value={part.mode}
                            onChange={(e) => handleSectionSelect(part, e.target.value)}
                          >
                            {parsedSections.map((sec) => (
                              <option key={sec.key} value={sec.key}>{sec.label}</option>
                            ))}
                            <option value="__whole__">Whole song</option>
                            <option value="__custom__">Custom</option>
                          </select>
                        </Field>
                      )}
                      {showCustomInput && (
                        <Field label={showDropdown ? 'Custom section name' : 'Section'} htmlFor={`part-section-${part.uid}`}>
                          <input
                            id={`part-section-${part.uid}`}
                            className="input"
                            readOnly={!canEdit}
                            placeholder="e.g. Verse 1, Chorus, Bridge"
                            value={part.section}
                            onChange={(e) => updatePart(part.uid, { section: e.target.value })}
                            maxLength={100}
                          />
                        </Field>
                      )}
                    </div>

                    <div className="mt-3">
                      <Field label="Lyrics excerpt" htmlFor={`part-excerpt-${part.uid}`}>
                        <textarea
                          id={`part-excerpt-${part.uid}`}
                          className="input min-h-[110px] font-mono text-xs leading-relaxed"
                          readOnly={!canEdit}
                          placeholder="Lyrics for this section…"
                          value={part.lyrics_excerpt}
                          onChange={(e) => updatePart(part.uid, { lyrics_excerpt: e.target.value })}
                        />
                      </Field>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="card p-5">
          <Field label="Performance notes" htmlFor="mashup-notes" hint="Transitions, cues, key changes…">
            <textarea id="mashup-notes" className="input min-h-[90px]" value={form.notes} onChange={(e) => set('notes', e.target.value)} readOnly={!canEdit} />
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
              <button className="btn-primary" disabled={saving}>
                {saving ? <Spinner className="h-4 w-4 text-white" /> : <Save className="h-4 w-4" />} {editing ? 'Save changes' : 'Create mash up'}
              </button>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        title="Delete mash up?"
        body={isOwner ? 'This removes the mash up from your repertoire and all setlists. Source songs are not deleted.' : `This deletes ${access.owner_name}'s mash up for everyone and removes it from all setlists.`}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={remove}
      />
    </form>
  );
}
