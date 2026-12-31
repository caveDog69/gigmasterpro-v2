import { Fragment, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Ban, FileDown, Palette, Plus, Printer, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { cx, formatDate, formatTime, formatTotal } from '../../lib/format';
import { exportCustomSetlistPdf } from '../../lib/pdf';
import {
  COLOR_BY_OPTIONS,
  DEFAULT_PRINT_PREFS,
  PRINT_COLOR_PRESETS,
  PRINT_FIELDS,
  contrastTextColor,
  entriesFromSetlist,
  getColorFieldValue,
  getRowBackgroundColor,
  getSongFieldValue,
  loadPrintPrefs,
  normalizeRuleKey,
  presetValuesForColorBy,
  savePrintPrefs,
  type ColorByField,
  type PrintFieldKey,
  type PrintFontSize,
  type PrintPrefs,
  type PrintableSection,
} from '../../lib/printSetlist';
import type { Gig, Setlist } from '../../lib/types';
import { useToast } from '../../contexts/ToastContext';
import { ErrorBanner, PageLoader, Toggle } from '../../components/ui';

export default function PrintSetlist({ kind }: { kind: 'setlist' | 'gig' }) {
  const { id } = useParams();
  const toast = useToast();
  const [setlist, setSetlist] = useState<Setlist | null>(null);
  const [gig, setGig] = useState<Gig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<PrintPrefs>(() => loadPrintPrefs());
  const [excludedSectionIds, setExcludedSectionIds] = useState<Set<string>>(() => new Set());
  const [newRuleValue, setNewRuleValue] = useState('');
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    setError(null);
    setSetlist(null);
    setGig(null);
    setExcludedSectionIds(new Set());
    if (kind === 'setlist') {
      api
        .get<Setlist>(`/setlists/${id}`)
        .then((s) => {
          setSetlist(s);
          document.title = `Print · ${s.name} · GigMasterPro`;
        })
        .catch((e) => setError(errorMessage(e)));
    } else {
      api
        .get<Gig>(`/gigs/${id}`)
        .then((g) => {
          setGig(g);
          document.title = `Print · ${g.name} · GigMasterPro`;
        })
        .catch((e) => setError(errorMessage(e)));
    }
  }, [id, kind]);

  useEffect(() => {
    savePrintPrefs(prefs);
  }, [prefs]);

  const allSections: PrintableSection[] = useMemo(() => {
    if (kind === 'setlist' && setlist) {
      return [{ id: `setlist-${setlist.id}`, entries: entriesFromSetlist(setlist.songs ?? []) }];
    }
    if (kind === 'gig' && gig) {
      return (gig.setlists ?? []).map((l) => ({
        id: `link-${l.id}`,
        heading: l.setlist.name,
        entries: entriesFromSetlist(l.setlist.songs ?? []),
      }));
    }
    return [];
  }, [kind, setlist, gig]);

  const sections = useMemo(
    () => allSections.filter((s) => !excludedSectionIds.has(s.id)),
    [allSections, excludedSectionIds],
  );

  const allEntries = useMemo(() => sections.flatMap((s) => s.entries), [sections]);
  const totalDuration = useMemo(() => allEntries.reduce((sum, e) => sum + (e.song.duration || 0), 0), [allEntries]);

  const activeFields = useMemo(
    () => PRINT_FIELDS.filter((f) => prefs.fields.includes(f.key)),
    [prefs.fields],
  );

  /** Distinct values present in current songs for the active colorBy field, plus any saved custom rules. */
  const colorRuleRows = useMemo(() => {
    if (prefs.colorBy === 'none') return [];
    const savedRules = prefs.colorRules[prefs.colorBy] ?? {};
    const counts = new Map<string, { label: string; count: number }>();

    for (const entry of allEntries) {
      const val = getColorFieldValue(entry, prefs.colorBy);
      if (!val) continue;
      const norm = normalizeRuleKey(val);
      const existing = counts.get(norm);
      if (existing) existing.count += 1;
      else counts.set(norm, { label: val, count: 1 });
    }

    const rows: { key: string; label: string; count: number; color: string; inSetlist: boolean }[] = [];
    const seen = new Set<string>();

    for (const [norm, info] of counts.entries()) {
      seen.add(norm);
      let color = '';
      for (const [rk, rv] of Object.entries(savedRules)) {
        if (normalizeRuleKey(rk) === norm) {
          color = rv;
          break;
        }
      }
      rows.push({ key: info.label, label: info.label, count: info.count, color, inSetlist: true });
    }

    for (const [rk, rv] of Object.entries(savedRules)) {
      const norm = normalizeRuleKey(rk);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      rows.push({ key: rk, label: rk, count: 0, color: rv, inSetlist: false });
    }

    return rows;
  }, [allEntries, prefs.colorBy, prefs.colorRules]);

  const activeLegend = useMemo(
    () => colorRuleRows.filter((r) => r.inSetlist && r.color).map((r) => ({ label: r.label, color: r.color })),
    [colorRuleRows],
  );

  const presetSuggestions = useMemo(() => {
    if (prefs.colorBy === 'none') return [];
    const existing = new Set(colorRuleRows.map((r) => normalizeRuleKey(r.label)));
    return presetValuesForColorBy(prefs.colorBy).filter((v) => !existing.has(normalizeRuleKey(v)));
  }, [prefs.colorBy, colorRuleRows]);

  const title = kind === 'setlist' ? setlist?.name ?? '' : gig?.name ?? '';
  const backTo = kind === 'setlist' ? `/setlists/${id}` : `/gigs/${id}`;
  const backLabel = kind === 'setlist' ? 'Back to Setlist' : 'Back to Gig';

  const subtitleLines = useMemo(() => {
    if (kind === 'setlist' && setlist) {
      return [setlist.description ?? '', `${allEntries.length} songs · ${formatTotal(totalDuration)}`].filter(Boolean);
    }
    if (kind === 'gig' && gig) {
      const where = [gig.venue, gig.location].filter(Boolean).join(', ');
      return [
        `${formatDate(gig.date_time, { weekday: 'long' })} · ${formatTime(gig.date_time)}`,
        where,
        gig.load_in_time ? `Load-in ${formatTime(gig.load_in_time)}` : '',
        `${allEntries.length} songs · ${formatTotal(totalDuration)}`,
      ].filter(Boolean);
    }
    return [];
  }, [kind, setlist, gig, allEntries.length, totalDuration]);

  const toggleField = (key: PrintFieldKey) => {
    setPrefs((prev) => {
      const has = prev.fields.includes(key);
      if (has && prev.fields.length === 1) return prev;
      const next = has ? prev.fields.filter((f) => f !== key) : [...prev.fields, key];
      return { ...prev, fields: next };
    });
  };

  const setColorForValue = (value: string, hex: string) => {
    if (prefs.colorBy === 'none') return;
    const field = prefs.colorBy;
    const norm = normalizeRuleKey(value);
    setPrefs((prev) => {
      const current = { ...(prev.colorRules[field] ?? {}) };
      for (const k of Object.keys(current)) {
        if (normalizeRuleKey(k) === norm) delete current[k];
      }
      if (hex) current[value] = hex;
      return { ...prev, colorRules: { ...prev.colorRules, [field]: current } };
    });
  };

  const removeCustomRule = (value: string) => {
    setColorForValue(value, '');
  };

  const addCustomRule = () => {
    const trimmed = newRuleValue.trim();
    if (!trimmed || prefs.colorBy === 'none') return;
    const norm = normalizeRuleKey(trimmed);
    const existing = colorRuleRows.find((r) => normalizeRuleKey(r.label) === norm);
    if (existing?.color) {
      setNewRuleValue('');
      return;
    }
    const nextColor = PRINT_COLOR_PRESETS[colorRuleRows.length % PRINT_COLOR_PRESETS.length].hex;
    setColorForValue(existing ? existing.label : trimmed, nextColor);
    setNewRuleValue('');
  };

  const clearFieldColors = () => {
    if (prefs.colorBy === 'none') return;
    const field = prefs.colorBy;
    setPrefs((prev) => ({ ...prev, colorRules: { ...prev.colorRules, [field]: {} } }));
  };

  const toggleSection = (sectionId: string) => {
    setExcludedSectionIds((prev) => {
      const next = new Set(prev);
      if (next.has(sectionId)) next.delete(sectionId);
      else next.add(sectionId);
      return next;
    });
  };

  const handleDownloadPdf = async () => {
    if (!allEntries.length) return;
    setExporting(true);
    try {
      await exportCustomSetlistPdf({
        title,
        subtitleLines,
        sections,
        prefs,
        legend: activeLegend,
        filename: `${title || 'setlist'}.pdf`,
      });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setExporting(false);
    }
  };

  if (error) {
    return (
      <div className="min-h-screen bg-gray-900 p-6">
        <Link to={backTo} className="mb-4 inline-flex items-center gap-1 text-sm text-gray-400 hover:text-white">
          <ArrowLeft className="h-4 w-4" /> {backLabel}
        </Link>
        <ErrorBanner message={error} />
      </div>
    );
  }

  if ((kind === 'setlist' && !setlist) || (kind === 'gig' && !gig)) {
    return (
      <div className="min-h-screen bg-gray-900">
        <PageLoader label="Loading print preview…" />
      </div>
    );
  }

  const fontClasses: Record<PrintFontSize, { table: string; cell: string }> = {
    compact: { table: 'text-xs', cell: 'px-2.5 py-1.5' },
    normal: { table: 'text-sm', cell: 'px-3 py-2' },
    large: { table: 'text-base', cell: 'px-3.5 py-2.5' },
  };

  const activeColorByLabel = COLOR_BY_OPTIONS.find((o) => o.value === prefs.colorBy)?.label ?? 'Field';
  const hasAnyColorsInField = colorRuleRows.some((r) => !!r.color);

  return (
    <div className="print-page min-h-screen bg-gray-900 text-gray-100">
      <header className="no-print sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-gray-800 bg-gray-950/90 px-4 py-3 backdrop-blur sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <Link to={backTo} className="btn-ghost btn-sm shrink-0">
            <ArrowLeft className="h-4 w-4" /> {backLabel}
          </Link>
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold text-white">Print Setup · {title}</h1>
            <p className="text-xs text-gray-400">Choose columns and color-code rows before printing or exporting PDF</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className="btn-secondary btn-sm" onClick={handleDownloadPdf} disabled={!allEntries.length || exporting}>
            <FileDown className="h-4 w-4" /> {exporting ? 'Exporting…' : 'Download PDF'}
          </button>
          <button type="button" className="btn-primary btn-sm" onClick={() => window.print()} disabled={!allEntries.length && !prefs.showHeader}>
            <Printer className="h-4 w-4" /> Print
          </button>
        </div>
      </header>

      <div className="print-layout mx-auto flex max-w-[1500px] flex-col gap-6 p-4 sm:p-6 lg:flex-row lg:items-start">
        <aside className="no-print w-full shrink-0 space-y-5 lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)] lg:w-[370px] lg:overflow-y-auto lg:pr-1 scrollbar-thin">
          {/* Display Fields */}
          <section className="card p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                <SlidersHorizontal className="h-4 w-4 text-purple-400" /> Data to Display
              </h2>
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  className="text-purple-400 hover:text-purple-300"
                  onClick={() => setPrefs((p) => ({ ...p, fields: PRINT_FIELDS.map((f) => f.key) }))}
                >
                  All
                </button>
                <span className="text-gray-700">·</span>
                <button
                  type="button"
                  className="text-gray-400 hover:text-gray-200"
                  onClick={() => setPrefs((p) => ({ ...p, fields: DEFAULT_PRINT_PREFS.fields }))}
                >
                  Default
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {PRINT_FIELDS.map((field) => {
                const checked = prefs.fields.includes(field.key);
                return (
                  <label
                    key={field.key}
                    className={cx(
                      'flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-xs transition',
                      checked
                        ? 'border-purple-500/50 bg-purple-500/10 text-white'
                        : 'border-gray-800 bg-gray-900/40 text-gray-400 hover:border-gray-700 hover:text-gray-200',
                    )}
                  >
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 accent-purple-600"
                      checked={checked}
                      onChange={() => toggleField(field.key)}
                    />
                    <span className="truncate">{field.label}</span>
                  </label>
                );
              })}
            </div>
          </section>

          {/* Row Color Coding */}
          <section className="card p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                <Palette className="h-4 w-4 text-purple-400" /> Row Color Coding
              </h2>
              {prefs.colorBy !== 'none' && hasAnyColorsInField && (
                <button type="button" className="text-xs text-gray-400 hover:text-red-300" onClick={clearFieldColors}>
                  Clear colors
                </button>
              )}
            </div>

            <div className="mb-3">
              <label htmlFor="print-color-by" className="mb-1 block text-xs font-medium text-gray-400">
                Color rows by
              </label>
              <select
                id="print-color-by"
                className="input"
                value={prefs.colorBy}
                onChange={(e) => {
                  setPrefs((p) => ({ ...p, colorBy: e.target.value as ColorByField }));
                  setNewRuleValue('');
                }}
              >
                {COLOR_BY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            {prefs.colorBy !== 'none' && (
              <>
                {colorRuleRows.length === 0 ? (
                  <p className="mb-3 rounded-lg border border-dashed border-gray-800 px-3 py-2.5 text-xs text-gray-400">
                    None of the songs in this setlist have a <span className="text-gray-200">{activeColorByLabel.toLowerCase()}</span> value yet. Add a rule below or edit your songs to set one.
                  </p>
                ) : (
                  <div className="mb-3 space-y-2.5">
                    {colorRuleRows.map((row) => (
                      <div key={row.key} className="rounded-lg border border-gray-800 bg-gray-900/50 p-2.5">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className="h-3.5 w-3.5 shrink-0 rounded border border-gray-600"
                              style={{ backgroundColor: row.color || '#ffffff' }}
                              aria-hidden="true"
                            />
                            <span className="truncate text-xs font-medium text-gray-100" title={row.label}>
                              {row.label}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {row.inSetlist ? (
                              <span className="rounded bg-gray-800 px-1.5 py-0.5 text-[11px] text-gray-400">
                                {row.count} {row.count === 1 ? 'song' : 'songs'}
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="text-gray-500 hover:text-red-400"
                                onClick={() => removeCustomRule(row.key)}
                                aria-label={`Remove color rule for ${row.label}`}
                                title="Remove rule"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setColorForValue(row.key, '')}
                            title="No background color"
                            aria-label={`No background color for ${row.label}`}
                            className={cx(
                              'flex h-6 w-6 items-center justify-center rounded-md border bg-white text-gray-500 transition',
                              !row.color ? 'border-purple-400 ring-2 ring-purple-400/60' : 'border-gray-600 hover:border-gray-400',
                            )}
                          >
                            <Ban className="h-3.5 w-3.5" />
                          </button>
                          {PRINT_COLOR_PRESETS.map((preset) => {
                            const selected = row.color.toLowerCase() === preset.hex.toLowerCase();
                            return (
                              <button
                                key={preset.hex}
                                type="button"
                                onClick={() => setColorForValue(row.key, preset.hex)}
                                title={preset.name}
                                aria-label={`${preset.name} background for ${row.label}`}
                                className={cx(
                                  'h-6 w-6 rounded-md border transition',
                                  selected ? 'scale-110 border-white ring-2 ring-purple-400' : 'border-black/20 hover:scale-105',
                                )}
                                style={{ backgroundColor: preset.hex }}
                              />
                            );
                          })}
                          <label
                            title="Custom color"
                            className="relative flex h-6 w-6 cursor-pointer items-center justify-center overflow-hidden rounded-md border border-gray-600 bg-gray-800 text-[10px] font-semibold text-gray-200 hover:border-gray-400"
                          >
                            <span>+</span>
                            <input
                              type="color"
                              aria-label={`Custom background color for ${row.label}`}
                              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                              value={row.color || '#bfdbfe'}
                              onChange={(e) => setColorForValue(row.key, e.target.value)}
                            />
                          </label>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex gap-1.5">
                  <input
                    type="text"
                    list="print-color-suggestions"
                    className="input flex-1 py-1.5 text-xs"
                    placeholder={`Add ${activeColorByLabel.toLowerCase()} value…`}
                    value={newRuleValue}
                    onChange={(e) => setNewRuleValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addCustomRule();
                      }
                    }}
                  />
                  <datalist id="print-color-suggestions">
                    {presetSuggestions.map((val) => (
                      <option key={val} value={val} />
                    ))}
                  </datalist>
                  <button
                    type="button"
                    className="btn-secondary btn-sm shrink-0"
                    onClick={addCustomRule}
                    disabled={!newRuleValue.trim()}
                  >
                    <Plus className="h-3.5 w-3.5" /> Add
                  </button>
                </div>

                <p className="mt-2.5 text-[11px] leading-relaxed text-gray-500">
                  Tip: Enable <strong className="text-gray-400">Background graphics</strong> in your browser&apos;s print dialog to print row colors, or click <strong className="text-gray-400">Download PDF</strong>.
                </p>
              </>
            )}
          </section>

          {/* Setlists selector for multi-setlist gigs */}
          {kind === 'gig' && allSections.length > 1 && (
            <section className="card p-4">
              <h2 className="mb-2.5 text-sm font-semibold text-white">Setlists to Include</h2>
              <div className="space-y-2">
                {allSections.map((sec) => {
                  const included = !excludedSectionIds.has(sec.id);
                  return (
                    <label key={sec.id} className="flex cursor-pointer items-center justify-between gap-2 text-xs text-gray-200">
                      <span className="flex items-center gap-2 truncate">
                        <input
                          type="checkbox"
                          className="h-3.5 w-3.5 accent-purple-600"
                          checked={included}
                          onChange={() => toggleSection(sec.id)}
                        />
                        <span className="truncate">{sec.heading}</span>
                      </span>
                      <span className="shrink-0 text-gray-500">{sec.entries.length} songs</span>
                    </label>
                  );
                })}
              </div>
            </section>
          )}

          {/* Layout & Appearance */}
          <section className="card space-y-3.5 p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Layout</h2>
              <button
                type="button"
                className="inline-flex items-center gap-1 text-xs text-gray-400 hover:text-white"
                onClick={() => setPrefs(DEFAULT_PRINT_PREFS)}
              >
                <RotateCcw className="h-3 w-3" /> Reset all
              </button>
            </div>

            <div>
              <span className="mb-1.5 block text-xs font-medium text-gray-400">Text size</span>
              <div className="grid grid-cols-3 gap-1.5">
                {(['compact', 'normal', 'large'] as PrintFontSize[]).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => setPrefs((p) => ({ ...p, fontSize: sz }))}
                    className={cx(
                      'rounded-lg border px-2 py-1.5 text-xs font-medium capitalize transition',
                      prefs.fontSize === sz
                        ? 'border-purple-500 bg-purple-500/20 text-white'
                        : 'border-gray-800 bg-gray-900/40 text-gray-400 hover:border-gray-700 hover:text-gray-200',
                    )}
                  >
                    {sz}
                  </button>
                ))}
              </div>
            </div>

            <Toggle
              checked={prefs.showHeader}
              onChange={(v) => setPrefs((p) => ({ ...p, showHeader: v }))}
              label="Show header"
              description="Title, date/venue, and song totals"
            />

            {prefs.colorBy !== 'none' && (
              <Toggle
                checked={prefs.showLegend}
                onChange={(v) => setPrefs((p) => ({ ...p, showLegend: v }))}
                label="Show color legend"
                description="Display color key above the setlist"
              />
            )}

            {kind === 'gig' && allSections.length > 1 && (
              <Toggle
                checked={prefs.pageBreakBetweenSetlists}
                onChange={(v) => setPrefs((p) => ({ ...p, pageBreakBetweenSetlists: v }))}
                label="Page break after each setlist"
                description="Start each setlist on a new page"
              />
            )}

            <Toggle
              checked={prefs.expandMashups}
              onChange={(v) => setPrefs((p) => ({ ...p, expandMashups: v }))}
              label="Expand mash ups"
              description="Show each mash up's sections and source songs underneath"
            />
          </section>
        </aside>

        {/* Live Print Preview / Printable Sheet */}
        <main className="min-w-0 flex-1">
          <div className="print-sheet mx-auto max-w-4xl rounded-xl bg-white p-6 text-gray-900 shadow-2xl sm:p-8">
            {prefs.showHeader && (
              <div className="mb-5 border-b border-gray-300 pb-4">
                <h2 className="text-2xl font-bold tracking-tight text-gray-900">{title}</h2>
                {subtitleLines.length > 0 && (
                  <div className="mt-1 space-y-0.5 text-sm text-gray-600">
                    {subtitleLines.map((line, i) => (
                      <p key={i}>{line}</p>
                    ))}
                  </div>
                )}
              </div>
            )}

            {prefs.showLegend && activeLegend.length > 0 && (
              <div className="mb-5 flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold uppercase tracking-wider text-gray-600">{activeColorByLabel}:</span>
                {activeLegend.map((item) => (
                  <span
                    key={item.label}
                    className="print-color-exact inline-flex items-center rounded-md border border-black/15 px-2.5 py-0.5 font-medium"
                    style={{ backgroundColor: item.color, color: contrastTextColor(item.color) }}
                  >
                    {item.label}
                  </span>
                ))}
              </div>
            )}

            {allEntries.length === 0 ? (
              <div className="no-print rounded-lg border border-dashed border-gray-300 px-6 py-12 text-center text-sm text-gray-500">
                No songs to print. {kind === 'gig' && allSections.length > 0 ? 'Select at least one setlist on the left.' : 'Add songs to this setlist first.'}
              </div>
            ) : (
              <div className="space-y-6">
                {sections.map((section, sectionIdx) => {
                  const sectionTotal = section.entries.reduce((sum, e) => sum + (e.song.duration || 0), 0);
                  const breakBefore = sectionIdx > 0 && prefs.pageBreakBetweenSetlists;
                  return (
                    <div key={section.id} className={cx('print-section', breakBefore && 'print-page-break-before')}>
                      {breakBefore && (
                        <div className="no-print mb-4 flex items-center gap-2 text-[11px] font-medium uppercase tracking-wider text-gray-400">
                          <span className="h-px flex-1 border-t border-dashed border-gray-300" />
                          <span>Page break</span>
                          <span className="h-px flex-1 border-t border-dashed border-gray-300" />
                        </div>
                      )}
                      {section.heading && (
                        <div className="mb-2 flex items-baseline justify-between border-b-2 border-gray-800 pb-1">
                          <h3 className="text-base font-bold text-gray-900">{section.heading}</h3>
                          <span className="text-xs text-gray-600">
                            {section.entries.length} {section.entries.length === 1 ? 'song' : 'songs'} · {formatTotal(sectionTotal)}
                          </span>
                        </div>
                      )}
                      {section.entries.length === 0 ? (
                        <p className="py-3 text-xs italic text-gray-500">Empty setlist</p>
                      ) : (
                        <div className="print-table-wrap overflow-x-auto">
                          <table className={cx('w-full border-collapse', fontClasses[prefs.fontSize].table)}>
                            <thead>
                              <tr className="print-color-exact border-b-2 border-gray-300 bg-gray-100 text-left text-[11px] font-semibold uppercase tracking-wider text-gray-600">
                                {activeFields.map((field) => (
                                  <th
                                    key={field.key}
                                    className={cx(
                                      fontClasses[prefs.fontSize].cell,
                                      field.align === 'right' && 'text-right',
                                      field.key === 'number' && 'w-10',
                                    )}
                                  >
                                    {field.shortLabel}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {section.entries.map((entry, idx) => {
                                const bg = getRowBackgroundColor(entry, prefs);
                                const fg = bg ? contrastTextColor(bg) : '#111827';
                                const mutedFg = bg ? (fg === '#ffffff' ? 'rgba(255,255,255,0.85)' : '#374151') : '#4b5563';
                                const mashupParts = prefs.expandMashups && entry.song.is_mashup ? (entry.song.mashup_parts ?? []) : [];
                                return (
                                  <Fragment key={entry.id}>
                                    <tr
                                      className={cx('print-color-exact print-row', mashupParts.length === 0 && 'border-b border-gray-200')}
                                      style={bg ? { backgroundColor: bg, color: fg } : undefined}
                                    >
                                      {activeFields.map((field) => {
                                        const val = getSongFieldValue(entry, field.key, idx);
                                        const isPrimary = field.key === 'title';
                                        const isNumeric = field.align === 'right';
                                        return (
                                          <td
                                            key={field.key}
                                            className={cx(
                                              fontClasses[prefs.fontSize].cell,
                                              isPrimary && 'font-semibold',
                                              isNumeric && 'text-right tabular-nums whitespace-nowrap',
                                              field.key === 'notes' && 'max-w-[260px] whitespace-pre-wrap',
                                            )}
                                            style={{ color: isPrimary ? fg : mutedFg }}
                                          >
                                            {val || (field.key === 'title' ? 'Untitled' : '')}
                                          </td>
                                        );
                                      })}
                                    </tr>
                                    {mashupParts.length > 0 && (
                                      <tr
                                        className="print-color-exact print-row border-b border-gray-200"
                                        style={bg ? { backgroundColor: bg, color: fg } : undefined}
                                      >
                                        <td
                                          colSpan={activeFields.length}
                                          className="pb-2.5 pl-8 pr-3 pt-0.5 text-xs"
                                          style={{ color: mutedFg }}
                                        >
                                          <ol className="space-y-0.5">
                                            {mashupParts.map((part, pIdx) => (
                                              <li key={`${entry.id}-${part.song_id}-${pIdx}`} className="flex flex-wrap items-baseline gap-1.5">
                                                <span className="tabular-nums opacity-70">{pIdx + 1}.</span>
                                                {part.section && (
                                                  <span className="rounded border border-current/25 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide">
                                                    {part.section}
                                                  </span>
                                                )}
                                                <span className="font-medium" style={{ color: fg }}>{part.title}</span>
                                                {part.artist && <span>— {part.artist}</span>}
                                              </li>
                                            ))}
                                          </ol>
                                        </td>
                                      </tr>
                                    )}
                                  </Fragment>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
