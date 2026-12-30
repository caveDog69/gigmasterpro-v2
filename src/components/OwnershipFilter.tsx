import { useEffect, useMemo } from 'react';
import type { SharedBand } from '../lib/types';
import { cx } from '../lib/format';

export type OwnershipScope = 'all' | 'mine' | 'originals' | 'mashups' | 'shared';

interface OwnedItem {
  is_owner?: boolean;
  is_original?: boolean;
  is_mashup?: boolean;
  shared_bands?: SharedBand[];
}

const LABELS: Record<OwnershipScope, string> = { all: 'All', mine: 'Mine', originals: 'Originals', mashups: 'Mash Ups', shared: 'Shared' };

export function matchesOwnership(item: OwnedItem, scope: OwnershipScope, bandId: number | null): boolean {
  if (scope === 'mine' && item.is_owner === false) return false;
  if (scope === 'shared' && item.is_owner !== false) return false;
  if (scope === 'originals' && !item.is_original) return false;
  if (scope === 'mashups' && !item.is_mashup) return false;
  return bandId === null || !!item.shared_bands?.some((b) => b.id === bandId);
}

/** "via Band A, Band B" chip for items shared with the viewer through a band. */
export function SharedViaChip({ item, className }: { item: OwnedItem; className?: string }) {
  if (item.is_owner !== false || !item.shared_bands?.length) return null;
  const names = item.shared_bands.map((b) => b.name).join(', ');
  return <span className={cx('chip bg-gray-800 text-gray-300 ring-gray-700', className)} title={`Shared through ${names}`}>via {names}</span>;
}

interface Props {
  value: OwnershipScope;
  bandId: number | null;
  items: OwnedItem[];
  onChange: (scope: OwnershipScope) => void;
  onBandChange: (bandId: number | null) => void;
  includeOriginals?: boolean;
}

export default function OwnershipFilter({ value, bandId, items, onChange, onBandChange, includeOriginals = false }: Props) {
  const bands = useMemo(() => {
    const byId = new Map<number, string>();
    items.forEach((i) => i.shared_bands?.forEach((b) => byId.set(b.id, b.name)));
    return Array.from(byId, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }, [items]);
  useEffect(() => {
    if (bandId !== null && !bands.some((b) => b.id === bandId)) onBandChange(null);
  }, [bandId, bands, onBandChange]);
  const scopes: OwnershipScope[] = includeOriginals ? ['all', 'mine', 'originals', 'mashups', 'shared'] : ['all', 'mine', 'shared'];

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by ownership">
        {scopes.map((s) => (
          <button key={s} type="button" onClick={() => onChange(s)} aria-pressed={value === s} className={cx('rounded-full px-3 py-1 text-xs transition', value === s ? 'bg-purple-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700')}>{LABELS[s]}</button>
        ))}
      </div>
      {bands.length > 0 && (
        <select className="input w-auto py-1 text-xs" value={bandId ?? ''} onChange={(e) => onBandChange(e.target.value ? Number(e.target.value) : null)} aria-label="Filter by band">
          <option value="">All bands</option>
          {bands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      )}
    </div>
  );
}
