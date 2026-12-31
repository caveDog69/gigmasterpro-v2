import { formatDuration, formatTotal } from './format';
import {
  COLOR_BY_OPTIONS,
  PRINT_FIELDS,
  contrastTextColor,
  getRowBackgroundColor,
  getSongFieldValue,
  hexToRgb,
  type PrintFieldKey,
  type PrintPrefs,
  type PrintableSection,
} from './printSetlist';

export interface PdfSong { title: string; artist?: string; key?: string; tempo?: number; duration?: number; notes?: string | null }
export interface PdfSection { heading?: string; songs: PdfSong[] }

const COL_WEIGHT: Record<PrintFieldKey, number> = {
  number: 0.45,
  title: 2.5,
  artist: 1.7,
  guitar_tuning: 1.7,
  key: 0.75,
  tempo: 0.85,
  duration: 0.75,
  genre: 1.1,
  album: 1.4,
  is_original: 0.9,
  notes: 2.0,
};

export interface CustomPdfOptions {
  title: string;
  subtitleLines: string[];
  sections: PrintableSection[];
  prefs: PrintPrefs;
  legend: { label: string; color: string }[];
  filename: string;
}

/** Builds a customizable setlist PDF honoring selected columns, font size, and row background color rules. */
export async function exportCustomSetlistPdf({ title, subtitleLines, sections, prefs, legend, filename }: CustomPdfOptions) {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 40;
  const usableW = W - M * 2;
  let y = M;

  const fontSize = prefs.fontSize === 'compact' ? 9 : prefs.fontSize === 'large' ? 12 : 10.5;
  const lineH = fontSize * 1.3;
  const padY = prefs.fontSize === 'compact' ? 4 : prefs.fontSize === 'large' ? 7 : 5.5;
  const padX = 5;

  const activeFields = PRINT_FIELDS.filter((f) => prefs.fields.includes(f.key));
  const cols = activeFields.length ? activeFields : PRINT_FIELDS.slice(0, 2);
  const totalWeight = cols.reduce((sum, c) => sum + COL_WEIGHT[c.key], 0);
  const colWidths = cols.map((c) => (COL_WEIGHT[c.key] / totalWeight) * usableW);
  const colX: number[] = [];
  colWidths.reduce((acc, w, i) => {
    colX[i] = acc;
    return acc + w;
  }, M);

  const ensure = (h: number) => {
    if (y > M && y + h > H - M - 14) {
      doc.addPage();
      y = M;
      return true;
    }
    return false;
  };

  if (prefs.showHeader) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(20);
    doc.setTextColor(17, 24, 39);
    doc.text(title, M, y + 8);
    y += 26;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(90, 96, 110);
    subtitleLines.filter(Boolean).forEach((line) => {
      doc.text(line, M, y);
      y += 13;
    });
    y += 6;
  }

  if (prefs.showLegend && legend.length > 0) {
    const colorLabel = COLOR_BY_OPTIONS.find((o) => o.value === prefs.colorBy)?.label ?? 'Color';
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(75, 85, 99);
    let lx = M;
    const prefix = `${colorLabel}:`;
    doc.text(prefix, lx, y + 8);
    lx += doc.getTextWidth(prefix) + 8;
    doc.setFont('helvetica', 'normal');
    for (const item of legend) {
      const tw = doc.getTextWidth(item.label);
      const pillW = tw + 14;
      if (lx + pillW > W - M) {
        lx = M;
        y += 18;
      }
      const rgb = hexToRgb(item.color) ?? [229, 231, 235];
      const fg = contrastTextColor(item.color) === '#ffffff' ? [255, 255, 255] : [17, 24, 39];
      doc.setFillColor(rgb[0], rgb[1], rgb[2]);
      doc.setDrawColor(180, 185, 195);
      doc.roundedRect(lx, y - 2, pillW, 14, 3, 3, 'FD');
      doc.setTextColor(fg[0], fg[1], fg[2]);
      doc.text(item.label, lx + 7, y + 8);
      lx += pillW + 6;
    }
    y += 22;
  }

  const drawTableHeader = () => {
    const headerH = fontSize + padY * 2;
    doc.setFillColor(243, 244, 246);
    doc.rect(M, y, usableW, headerH, 'F');
    doc.setDrawColor(209, 213, 219);
    doc.line(M, y + headerH, M + usableW, y + headerH);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(Math.max(8, fontSize - 1));
    doc.setTextColor(55, 65, 81);
    cols.forEach((c, idx) => {
      const x = c.align === 'right' ? colX[idx] + colWidths[idx] - padX : colX[idx] + padX;
      doc.text(c.shortLabel.toUpperCase(), x, y + padY + fontSize - 2, { align: c.align === 'right' ? 'right' : 'left' });
    });
    y += headerH;
  };

  const headerH = fontSize + padY * 2;
  const footerTop = H - M - 14;
  const maxBodyH = Math.max(lineH + padY * 2, footerTop - M - headerH);
  const maxLinesPerPage = Math.max(1, Math.floor((maxBodyH - padY * 2) / lineH));

  const splitEntryLines = (entry: PrintableSection['entries'][number], rowIdx: number) => {
    doc.setFontSize(fontSize);
    return cols.map((c, idx) => {
      const raw = getSongFieldValue(entry, c.key, rowIdx) || (c.key === 'number' ? String(rowIdx + 1) : '');
      doc.setFont('helvetica', c.key === 'title' ? 'bold' : 'normal');
      const maxW = Math.max(12, colWidths[idx] - padX * 2);
      return raw ? (doc.splitTextToSize(raw, maxW) as string[]) : [''];
    });
  };

  sections.forEach((section, sectionIdx) => {
    if (sectionIdx > 0 && prefs.pageBreakBetweenSetlists && y > M) {
      doc.addPage();
      y = M;
    }
    const total = section.entries.reduce((s, e) => s + (e.song.duration || 0), 0);
    const headingH = section.heading ? 18 : 0;
    const firstRowH = section.entries.length > 0
      ? Math.min(maxBodyH, Math.max(1, ...splitEntryLines(section.entries[0], 0).map((l) => l.length)) * lineH + padY * 2)
      : 0;
    ensure(headingH + headerH + firstRowH);

    if (section.heading) {
      y += 6;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(12.5);
      doc.setTextColor(17, 24, 39);
      doc.text(section.heading, M, y + 4);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(107, 114, 128);
      doc.text(`${section.entries.length} songs · ${formatTotal(total)}`, W - M, y + 4, { align: 'right' });
      y += 12;
    }

    drawTableHeader();

    section.entries.forEach((entry, rowIdx) => {
      const cellLines = splitEntryLines(entry, rowIdx);
      const maxLines = Math.max(1, ...cellLines.map((l) => l.length));
      const bgHex = getRowBackgroundColor(entry, prefs);
      const bgRgb = bgHex ? hexToRgb(bgHex) : null;
      const fgHex = bgHex ? contrastTextColor(bgHex) : '#111827';
      const fgRgb = fgHex === '#ffffff' ? [255, 255, 255] : [17, 24, 39];
      const mutedRgb = fgHex === '#ffffff' ? [229, 231, 235] : [75, 85, 99];

      const mashupParts = prefs.expandMashups && entry.song.is_mashup ? (entry.song.mashup_parts ?? []) : [];
      const partFont = Math.max(7.5, fontSize - 1.2);
      const partLineH = partFont * 1.35;
      const indentX = M + 22;
      const partMaxW = Math.max(40, usableW - 28);
      const wrappedParts = mashupParts.length
        ? (() => {
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(partFont);
            return mashupParts.flatMap((part, pIdx) => {
              const text = `${pIdx + 1}. ${part.section ? `[${part.section}] ` : ''}${part.title}${part.artist ? ` — ${part.artist}` : ''}`;
              return doc.splitTextToSize(text, partMaxW) as string[];
            });
          })()
        : [];

      const showTitleCol = cols.some((c) => c.key === 'title');
      const showNumberCol = cols.some((c) => c.key === 'number');
      const contLabel = showTitleCol
        ? `${entry.song.title || 'Untitled'} (cont.)`
        : showNumberCol
          ? `#${rowIdx + 1} (cont.)`
          : 'Mash up parts (cont.)';

      let lineOffset = 0;
      while (lineOffset < maxLines) {
        const remaining = maxLines - lineOffset;
        let availableLines = Math.floor((footerTop - y - padY * 2) / lineH);
        const needsPartSpace =
          lineOffset === 0 &&
          wrappedParts.length > 0 &&
          y > M + 30 &&
          remaining <= maxLinesPerPage &&
          y + remaining * lineH + padY * 2 + partLineH + padY > footerTop;
        if (availableLines < 1 || (lineOffset === 0 && remaining <= maxLinesPerPage && remaining > availableLines) || needsPartSpace) {
          doc.addPage();
          y = M;
          drawTableHeader();
          availableLines = maxLinesPerPage;
        }
        const chunkLines = Math.min(remaining, Math.max(1, availableLines));
        const chunkH = chunkLines * lineH + padY * 2;
        const isLastChunk = lineOffset + chunkLines >= maxLines;

        if (bgRgb) {
          doc.setFillColor(bgRgb[0], bgRgb[1], bgRgb[2]);
          doc.rect(M, y, usableW, chunkH, 'F');
        }
        if (isLastChunk && wrappedParts.length === 0) {
          doc.setDrawColor(229, 231, 235);
          doc.line(M, y + chunkH, M + usableW, y + chunkH);
        }

        cols.forEach((c, idx) => {
          const isPrimary = c.key === 'title' || c.key === 'number';
          doc.setFont('helvetica', c.key === 'title' ? 'bold' : 'normal');
          doc.setFontSize(fontSize);
          const rgb = isPrimary ? fgRgb : mutedRgb;
          doc.setTextColor(rgb[0], rgb[1], rgb[2]);
          const x = c.align === 'right' ? colX[idx] + colWidths[idx] - padX : colX[idx] + padX;
          const slice = cellLines[idx].slice(lineOffset, lineOffset + chunkLines);
          slice.forEach((line, li) => {
            doc.text(line, x, y + padY + fontSize - 1 + li * lineH, { align: c.align === 'right' ? 'right' : 'left' });
          });
        });

        y += chunkH;
        lineOffset += chunkLines;
      }

      if (wrappedParts.length > 0) {
        let pOffset = 0;
        let continued = false;
        while (pOffset < wrappedParts.length) {
          const rem = wrappedParts.length - pOffset;
          const headerH = continued ? partLineH + 2 : 0;
          const avail = Math.floor((footerTop - y - padY - headerH) / partLineH);
          if (avail < 1) {
            doc.addPage();
            y = M;
            drawTableHeader();
            continued = true;
            continue;
          }
          const take = Math.min(rem, avail);
          const isEnd = pOffset + take >= wrappedParts.length;
          const blockH = headerH + take * partLineH + (isEnd ? padY : 2);
          if (bgRgb) {
            doc.setFillColor(bgRgb[0], bgRgb[1], bgRgb[2]);
            doc.rect(M, y, usableW, blockH, 'F');
          }
          if (continued) {
            doc.setFont('helvetica', 'bolditalic');
            doc.setFontSize(partFont);
            doc.setTextColor(fgRgb[0], fgRgb[1], fgRgb[2]);
            doc.text(contLabel, indentX, y + partFont);
          }
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(partFont);
          doc.setTextColor(mutedRgb[0], mutedRgb[1], mutedRgb[2]);
          wrappedParts.slice(pOffset, pOffset + take).forEach((line, li) => {
            doc.text(line, indentX, y + headerH + partFont + li * partLineH);
          });
          if (isEnd) {
            doc.setDrawColor(229, 231, 235);
            doc.line(M, y + blockH, M + usableW, y + blockH);
          }
          y += blockH;
          pOffset += take;
          continued = false;
        }
      }
    });

    y += 14;
  });

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(150, 150, 150);
    doc.text(`GigMasterPro · ${title}`, M, H - 20);
    doc.text(`${i} / ${pages}`, W - M, H - 20, { align: 'right' });
  }
  doc.save(filename.replace(/[^\w.-]+/g, '_'));
}

/** Builds a clean, printable setlist PDF (one or more sections) and downloads it. */
export async function exportSetlistPdf(title: string, subtitleLines: string[], sections: PdfSection[], filename: string) {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 48;
  let y = M;
  const ensure = (h: number) => {
    if (y + h > H - M) {
      doc.addPage();
      y = M;
    }
  };
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(22);
  doc.text(title, M, y + 8);
  y += 30;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(90);
  subtitleLines.filter(Boolean).forEach((line) => {
    doc.text(line, M, y);
    y += 14;
  });
  doc.setTextColor(0);
  y += 6;
  let n = 0;
  for (const section of sections) {
    const total = section.songs.reduce((s, x) => s + (x.duration || 0), 0);
    if (section.heading) {
      ensure(40);
      y += 8;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(13);
      doc.text(section.heading, M, y);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(110);
      doc.text(`${section.songs.length} songs · ${formatTotal(total)}`, W - M, y, { align: 'right' });
      doc.setTextColor(0);
      y += 6;
      doc.setDrawColor(200);
      doc.line(M, y, W - M, y);
      y += 16;
    }
    for (const s of section.songs) {
      n++;
      const notes = s.notes ? doc.splitTextToSize(s.notes, W - M * 2 - 30) : [];
      ensure(22 + notes.length * 11);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(12);
      doc.text(`${n}.`, M, y);
      doc.text(s.title, M + 26, y);
      const meta = [s.key, s.tempo ? `${s.tempo} BPM` : '', s.duration ? formatDuration(s.duration) : ''].filter(Boolean).join('   ');
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10);
      doc.text(meta, W - M, y, { align: 'right' });
      if (s.artist) {
        doc.setTextColor(110);
        doc.text(s.artist, M + 26, y + 12);
        doc.setTextColor(0);
        y += 12;
      }
      if (notes.length) {
        doc.setFontSize(9);
        doc.setTextColor(80);
        doc.text(notes, M + 26, y + 12);
        doc.setTextColor(0);
        y += notes.length * 11;
      }
      y += 20;
    }
  }
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFontSize(8);
    doc.setTextColor(150);
    doc.text(`GigMasterPro · ${title}`, M, H - 24);
    doc.text(`${i} / ${pages}`, W - M, H - 24, { align: 'right' });
  }
  doc.save(filename.replace(/[^\w.-]+/g, '_'));
}
