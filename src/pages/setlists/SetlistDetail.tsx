import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ChevronDown, ChevronRight, Clock, Copy, FileDown, ListMusic, Pencil, Printer, Trash2 } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import type { Setlist } from '../../lib/types';
import { formatDuration, formatTotal } from '../../lib/format';
import { exportSetlistPdf } from '../../lib/pdf';
import { useToast } from '../../contexts/ToastContext';
import { ConfirmDialog, EmptyState, ErrorBanner, PageHeader, PageLoader } from '../../components/ui';

export default function SetlistDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const [setlist, setSetlist] = useState<Setlist | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [expandedMashups, setExpandedMashups] = useState<Set<number>>(() => new Set());

  useEffect(() => {
    setExpandedMashups(new Set());
    api.get<Setlist>(`/setlists/${id}`).then((s) => { setSetlist(s); document.title = `${s.name} · GigMasterPro`; }).catch((e) => setError(errorMessage(e)));
  }, [id]);

  if (error) return <ErrorBanner message={error} />;
  if (!setlist) return <PageLoader />;
  const entries = setlist.songs ?? [];
  const canEdit = !!(setlist.is_owner || setlist.can_edit);
  const mashupEntryIds = entries
    .filter((e) => e.song.is_mashup && (e.song.mashup_parts?.length ?? 0) > 0)
    .map((e) => e.id);
  const allMashupsExpanded = mashupEntryIds.length > 0 && mashupEntryIds.every((eid) => expandedMashups.has(eid));
  const toggleMashup = (entryId: number) =>
    setExpandedMashups((prev) => {
      const next = new Set(prev);
      if (next.has(entryId)) next.delete(entryId);
      else next.add(entryId);
      return next;
    });
  const toggleAllMashups = () =>
    setExpandedMashups(allMashupsExpanded ? new Set() : new Set(mashupEntryIds));

  const pdf = () =>
    exportSetlistPdf(setlist.name, [setlist.description ?? '', `${entries.length} songs · ${formatTotal(setlist.duration)}`], [{ songs: entries.map((e) => ({ ...e.song, notes: e.notes || e.song.notes })) }], `${setlist.name}.pdf`).catch((e) => toast.error(errorMessage(e)));

  const remove = async () => {
    try {
      await api.del(`/setlists/${id}`);
      toast.success('Setlist deleted.');
      navigate('/setlists');
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const copy = async () => {
    try {
      const c = await api.post<Setlist>(`/setlists/${id}/copy`);
      toast.success('Copied to your setlists.');
      navigate(`/setlists/${c.id}`);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <div>
      <Link to="/setlists" className="no-print mb-4 inline-flex items-center gap-1 text-sm text-gray-400 hover:text-white"><ArrowLeft className="h-4 w-4" /> Setlists</Link>
      <PageHeader
        title={setlist.name}
        icon={<ListMusic className="h-5 w-5" />}
        subtitle={<span className="flex flex-wrap items-center gap-3">{!setlist.is_owner && setlist.owner_name && <span className="chip bg-purple-500/15 text-purple-300 ring-purple-500/30">from {setlist.owner_name}</span>}{setlist.description}<span className="flex items-center gap-1"><Clock className="h-3.5 w-3.5" />{entries.length} songs · {formatTotal(setlist.duration)}</span></span>}
        actions={
          <div className="no-print flex flex-wrap gap-2">
            <Link to={`/setlists/${setlist.id}/print`} className="btn-ghost"><Printer className="h-4 w-4" /> Print</Link>
            <button className="btn-secondary" onClick={pdf} disabled={!entries.length}><FileDown className="h-4 w-4" /> PDF</button>
            {!setlist.is_owner && <button className="btn-secondary" onClick={copy}><Copy className="h-4 w-4" /> Copy to my setlists</button>}
            {canEdit && <Link to={`/setlists/edit/${setlist.id}`} className="btn-primary"><Pencil className="h-4 w-4" /> Edit</Link>}
            {canEdit && <button className="btn-icon hover:text-red-400" onClick={() => setConfirm(true)} aria-label="Delete setlist"><Trash2 className="h-4 w-4" /></button>}
          </div>
        }
      />
      {entries.length === 0 ? (
        <EmptyState icon={<ListMusic className="h-7 w-7" />} title="This setlist is empty" action={canEdit ? <Link to={`/setlists/edit/${setlist.id}`} className="btn-primary">Add songs</Link> : undefined} />
      ) : (
        <>
          {mashupEntryIds.length > 0 && (
            <div className="no-print mb-2 flex justify-end">
              <button type="button" className="btn-secondary btn-sm text-xs" onClick={toggleAllMashups}>
                {allMashupsExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                {allMashupsExpanded ? 'Collapse mash ups' : 'Expand mash ups'}
              </button>
            </div>
          )}
          <ol className="card divide-y divide-gray-800">
            {entries.map((e, i) => {
              const hasParts = !!e.song.is_mashup && (e.song.mashup_parts?.length ?? 0) > 0;
              const isExpanded = hasParts && expandedMashups.has(e.id);
              return (
                <li key={e.id} className="px-5 py-3">
                  <div className="flex items-start gap-4">
                    <span className="w-6 pt-0.5 text-right text-sm text-gray-500">{i + 1}</span>
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium text-gray-100">
                        {hasParts && (
                          <button
                            type="button"
                            onClick={() => toggleMashup(e.id)}
                            className="-ml-1 inline-flex shrink-0 items-center justify-center rounded p-0.5 text-gray-400 hover:bg-gray-800 hover:text-white"
                            aria-label={isExpanded ? `Collapse ${e.song.title} parts` : `Expand ${e.song.title} parts`}
                            aria-expanded={isExpanded}
                          >
                            {isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                          </button>
                        )}
                        <span>{e.song.title}</span>
                        {e.song.artist && <span className="text-sm font-normal text-gray-500">{e.song.artist}</span>}
                        {e.song.is_mashup && <span className="chip bg-teal-500/15 text-teal-300 ring-teal-500/30">Mash Up</span>}
                        {e.song.is_private && <span className="chip bg-gray-800 text-gray-300 ring-gray-700" title="Only the owner can see this song's details">Private</span>}
                      </p>
                      {(e.notes || e.song.notes) && <p className="mt-0.5 text-xs text-purple-300">{e.notes || e.song.notes}</p>}
                    </div>
                    <div className="flex shrink-0 gap-3 text-xs text-gray-400">
                      {e.song.key && <span className="rounded bg-gray-800 px-1.5 py-0.5 text-gray-300">{e.song.key}</span>}
                      {e.song.tempo > 0 && <span>{e.song.tempo} BPM</span>}
                      <span className="w-10 text-right">{e.song.duration ? formatDuration(e.song.duration) : '—'}</span>
                    </div>
                  </div>
                  {isExpanded && (
                    <ol className="mt-2 space-y-1 border-t border-gray-800/80 pl-10 pt-2 text-xs text-gray-300">
                      {e.song.mashup_parts!.map((part, pIdx) => (
                        <li key={`${e.id}-${part.song_id}-${pIdx}`} className="flex flex-wrap items-baseline gap-1.5">
                          <span className="tabular-nums text-gray-500">{pIdx + 1}.</span>
                          {part.section && (
                            <span className="rounded bg-teal-500/15 px-1.5 py-0.5 text-[10px] font-medium text-teal-300">
                              {part.section}
                            </span>
                          )}
                          <span className="font-medium text-gray-100">{part.title}</span>
                          {part.artist && <span className="text-gray-400">— {part.artist}</span>}
                        </li>
                      ))}
                    </ol>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      )}
      <ConfirmDialog open={confirm} title="Delete setlist?" body={setlist.is_owner ? 'The setlist will be removed from any gigs that use it. Your songs are not affected.' : `This deletes ${setlist.owner_name}'s setlist for everyone and removes it from any gigs that use it. Songs are not affected.`} onCancel={() => setConfirm(false)} onConfirm={remove} />
    </div>
  );
}
