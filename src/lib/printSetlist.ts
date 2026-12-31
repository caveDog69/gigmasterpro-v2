import { GENRES, KEY_OPTIONS, TUNINGS } from './constants';
import { formatDuration } from './format';
import type { SetlistEntry, Song } from './types';

export type PrintFieldKey =
  | 'number'
  | 'title'
  | 'artist'
  | 'guitar_tuning'
  | 'key'
  | 'tempo'
  | 'duration'
  | 'genre'
  | 'album'
  | 'is_original'
  | 'notes';

export type ColorByField = 'none' | 'guitar_tuning' | 'key' | 'genre' | 'artist' | 'is_original';
export type PrintFontSize = 'compact' | 'normal' | 'large';

export interface PrintFieldDef {
  key: PrintFieldKey;
  label: string;
  shortLabel: string;
  align?: 'left' | 'right';
}

export const PRINT_FIELDS: PrintFieldDef[] = [
  { key: 'number', label: 'Row Number (#)', shortLabel: '#', align: 'right' },
  { key: 'title', label: 'Song Title', shortLabel: 'Song' },
  { key: 'artist', label: 'Artist', shortLabel: 'Artist' },
  { key: 'guitar_tuning', label: 'Tuning', shortLabel: 'Tuning' },
  { key: 'key', label: 'Key', shortLabel: 'Key' },
  { key: 'tempo', label: 'Tempo (BPM)', shortLabel: 'BPM', align: 'right' },
  { key: 'duration', label: 'Duration', shortLabel: 'Time', align: 'right' },
  { key: 'genre', label: 'Genre', shortLabel: 'Genre' },
  { key: 'album', label: 'Album', shortLabel: 'Album' },
  { key: 'is_original', label: 'Original / Cover', shortLabel: 'Type' },
  { key: 'notes', label: 'Notes', shortLabel: 'Notes' },
];

export const COLOR_BY_OPTIONS: { value: ColorByField; label: string }[] = [
  { value: 'guitar_tuning', label: 'Tuning' },
  { value: 'key', label: 'Key' },
  { value: 'genre', label: 'Genre' },
  { value: 'artist', label: 'Artist' },
  { value: 'is_original', label: 'Original / Cover' },
  { value: 'none', label: 'None (no row colors)' },
];

export interface PrintColorPreset {
  name: string;
  hex: string;
}

/** Print-friendly row background colors that stay readable with dark text. */
export const PRINT_COLOR_PRESETS: PrintColorPreset[] = [
  { name: 'Blue', hex: '#bfdbfe' },
  { name: 'Red', hex: '#fecaca' },
  { name: 'Green', hex: '#bbf7d0' },
  { name: 'Yellow', hex: '#fef08a' },
  { name: 'Orange', hex: '#fed7aa' },
  { name: 'Purple', hex: '#e9d5ff' },
  { name: 'Pink', hex: '#fbcfe8' },
  { name: 'Teal', hex: '#99f6e4' },
  { name: 'Gray', hex: '#e5e7eb' },
];

export interface PrintPrefs {
  fields: PrintFieldKey[];
  colorBy: ColorByField;
  /** Map of colorBy field -> { normalizedValue -> { label, color } } */
  colorRules: Partial<Record<Exclude<ColorByField, 'none'>, Record<string, string>>>;
  fontSize: PrintFontSize;
  showHeader: boolean;
  showLegend: boolean;
  pageBreakBetweenSetlists: boolean;
  expandMashups: boolean;
}

export const DEFAULT_PRINT_PREFS: PrintPrefs = {
  fields: ['number', 'title', 'artist', 'guitar_tuning', 'key', 'duration'],
  colorBy: 'guitar_tuning',
  colorRules: {},
  fontSize: 'normal',
  showHeader: true,
  showLegend: true,
  pageBreakBetweenSetlists: true,
  expandMashups: false,
};

const STORAGE_KEY = 'gmp_print_prefs_v1';

export function loadPrintPrefs(): PrintPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PRINT_PREFS;
    const parsed = JSON.parse(raw) as Partial<PrintPrefs>;
    const validKeys = new Set(PRINT_FIELDS.map((f) => f.key));
    const fields = Array.isArray(parsed.fields)
      ? parsed.fields.filter((f): f is PrintFieldKey => validKeys.has(f as PrintFieldKey))
      : DEFAULT_PRINT_PREFS.fields;
    const validColorBy = new Set(COLOR_BY_OPTIONS.map((o) => o.value));
    const colorBy = parsed.colorBy && validColorBy.has(parsed.colorBy) ? parsed.colorBy : DEFAULT_PRINT_PREFS.colorBy;
    const fontSize: PrintFontSize =
      parsed.fontSize === 'compact' || parsed.fontSize === 'normal' || parsed.fontSize === 'large'
        ? parsed.fontSize
        : DEFAULT_PRINT_PREFS.fontSize;
    const colorRules = parsed.colorRules && typeof parsed.colorRules === 'object' ? parsed.colorRules : {};
    return {
      fields: fields.length ? fields : DEFAULT_PRINT_PREFS.fields,
      colorBy,
      colorRules,
      fontSize,
      showHeader: typeof parsed.showHeader === 'boolean' ? parsed.showHeader : DEFAULT_PRINT_PREFS.showHeader,
      showLegend: typeof parsed.showLegend === 'boolean' ? parsed.showLegend : DEFAULT_PRINT_PREFS.showLegend,
      pageBreakBetweenSetlists:
        typeof parsed.pageBreakBetweenSetlists === 'boolean'
          ? parsed.pageBreakBetweenSetlists
          : DEFAULT_PRINT_PREFS.pageBreakBetweenSetlists,
      expandMashups:
        typeof parsed.expandMashups === 'boolean'
          ? parsed.expandMashups
          : DEFAULT_PRINT_PREFS.expandMashups,
    };
  } catch {
    return DEFAULT_PRINT_PREFS;
  }
}

export function savePrintPrefs(prefs: PrintPrefs): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota / private mode errors
  }
}

export interface PrintableEntry {
  id: number | string;
  song: Song;
  entryNotes?: string | null;
}

export interface PrintableSection {
  id: string;
  heading?: string;
  entries: PrintableEntry[];
}

export function entriesFromSetlist(entries: SetlistEntry[]): PrintableEntry[] {
  return entries.map((e) => ({ id: e.id, song: e.song, entryNotes: e.notes }));
}

export function getSongFieldValue(entry: PrintableEntry, field: PrintFieldKey, rowIndex: number): string {
  const s = entry.song;
  switch (field) {
    case 'number':
      return String(rowIndex + 1);
    case 'title':
      return s.title || '';
    case 'artist':
      return s.is_private ? 'Private' : s.artist || '';
    case 'guitar_tuning':
      return s.guitar_tuning || '';
    case 'key':
      return s.key || '';
    case 'tempo':
      return s.tempo > 0 ? `${s.tempo} BPM` : '';
    case 'duration':
      return s.duration > 0 ? formatDuration(s.duration) : '';
    case 'genre':
      return s.genre || '';
    case 'album':
      return s.album || '';
    case 'is_original':
      return s.is_private ? '' : s.is_original ? 'Original' : 'Cover';
    case 'notes':
      return entry.entryNotes || s.notes || '';
    default:
      return '';
  }
}

export function getColorFieldValue(entry: PrintableEntry, colorBy: ColorByField): string {
  if (colorBy === 'none') return '';
  const s = entry.song;
  if (s.is_private) return '';
  switch (colorBy) {
    case 'guitar_tuning':
      return (s.guitar_tuning || '').trim();
    case 'key':
      return (s.key || '').trim();
    case 'genre':
      return (s.genre || '').trim();
    case 'artist':
      return (s.artist || '').trim();
    case 'is_original':
      return s.is_original ? 'Original' : 'Cover';
    default:
      return '';
  }
}

export function normalizeRuleKey(value: string): string {
  return value.trim().toLowerCase();
}

export function getRowBackgroundColor(entry: PrintableEntry, prefs: PrintPrefs): string | null {
  if (prefs.colorBy === 'none') return null;
  const rules = prefs.colorRules[prefs.colorBy];
  if (!rules) return null;
  const val = getColorFieldValue(entry, prefs.colorBy);
  if (!val) return null;
  const norm = normalizeRuleKey(val);
  for (const [ruleVal, hex] of Object.entries(rules)) {
    if (hex && normalizeRuleKey(ruleVal) === norm) return hex;
  }
  return null;
}

export function presetValuesForColorBy(colorBy: ColorByField): string[] {
  switch (colorBy) {
    case 'guitar_tuning':
      return TUNINGS;
    case 'key':
      return KEY_OPTIONS;
    case 'genre':
      return GENRES;
    case 'is_original':
      return ['Original', 'Cover'];
    default:
      return [];
  }
}

export function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Returns dark or white text color for best contrast against a hex background. */
export function contrastTextColor(hex: string): '#111827' | '#ffffff' {
  const rgb = hexToRgb(hex);
  if (!rgb) return '#111827';
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.35 ? '#111827' : '#ffffff';
}
