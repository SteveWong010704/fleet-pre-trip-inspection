// Builds the user manual as a Word document from the same articles the in-app User Manual shows.
// Used by GET /api/manual/download and by `npm run manual:build`.
import fs from 'fs';
import path from 'path';
import {
  AlignmentType, BorderStyle, Document, Footer, Header, HeadingLevel, ImageRun, LevelFormat, Packer,
  PageNumber, Paragraph, ShadingType, Table, TableCell, TableOfContents, TableRow, TextRun, WidthType,
} from 'docx';
import { MANUAL_GROUPS, MANUAL_REFERENCE, MANUAL_VERSION } from '../src/lib/manual/articles';
import { articleById, articlesFor, whoCanDo } from '../src/lib/manual/access';
import { tr, type ManualArticle, type ManualLang, type ManualRole, type Text } from '../src/lib/manual/types';

export interface ManualDocOptions {
  lang: ManualLang;
  edition: 'staff' | 'driver';
  roles: readonly ManualRole[];
  /** Address of the system; empty = "ask your administrator" */
  site: string;
  /** Folder with the screenshots (<key>.jpg) */
  imageDir: string;
  /** Shown on the title page, e.g. 8 December 2026 */
  date: string;
}

const FONT = 'Arial';
const BLUE = '1F4E79';
const CONTENT_W = 9026; // A4 width minus 1 inch margins, in DXA
const MAX_IMG_W = 600; // px at 96 dpi
const MAX_PHONE_W = 260;
const MAX_IMG_H = 640;

const line = { style: BorderStyle.SINGLE, size: 4, color: 'BFBFBF' };
const borders = { top: line, bottom: line, left: line, right: line };
const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };

/** Width and height of a JPEG, read from its SOF marker */
export function jpegSize(buf: Buffer): { width: number; height: number } | null {
  let i = 2;
  while (i < buf.length - 9) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

export async function buildManualDocx(opts: ManualDocOptions): Promise<Buffer> {
  const { lang } = opts;
  const t = (text: Text) => tr(text, lang).split('{SITE}').join(opts.site || (lang === 'ms' ? 'alamat sistem' : 'the system address'));
  const L = (en: string, ms: string) => (lang === 'ms' ? ms : en);

  /** Text with **bold** parts */
  const runs = (text: string, base: Record<string, unknown> = {}) => text.split(/(\*\*[^*]+\*\*)/).filter(Boolean).map((part) =>
    part.startsWith('**') && part.endsWith('**')
      ? new TextRun({ text: part.slice(2, -2), bold: true, font: FONT, ...base })
      : new TextRun({ text: part, font: FONT, ...base }));

  const numberingRefs: string[] = [];
  const out: (Paragraph | Table | TableOfContents)[] = [];
  const gap = (after = 80) => new Paragraph({ spacing: { after }, children: [] });

  const box = (label: string, text: string, fill: string) => new Table({
    width: { size: CONTENT_W, type: WidthType.DXA },
    columnWidths: [CONTENT_W],
    rows: [new TableRow({ children: [new TableCell({
      borders: { top: none, bottom: none, right: none, left: { style: BorderStyle.SINGLE, size: 24, color: fill === 'FDECEA' ? 'C0392B' : fill === 'EAF7EE' ? '2E8B57' : '2E74B5' } },
      width: { size: CONTENT_W, type: WidthType.DXA },
      shading: { fill, type: ShadingType.CLEAR, color: 'auto' },
      margins: { top: 80, bottom: 80, left: 160, right: 140 },
      children: [new Paragraph({ children: [new TextRun({ text: `${label}  `, bold: true, font: FONT, size: 20 }), ...runs(text, { size: 20 })] })],
    })] })],
  });

  const twoColTable = (head: [string, string], rows: [string, string][], widths = [3000, 6026]) => new Table({
    width: { size: CONTENT_W, type: WidthType.DXA },
    columnWidths: widths,
    rows: [
      new TableRow({ tableHeader: true, children: head.map((h, i) => new TableCell({
        borders, width: { size: widths[i], type: WidthType.DXA }, shading: { fill: 'DCE6F1', type: ShadingType.CLEAR, color: 'auto' },
        margins: { top: 60, bottom: 60, left: 100, right: 100 }, children: [new Paragraph({ children: runs(h, { bold: true, size: 19 }) })],
      })) }),
      ...rows.map((r) => new TableRow({ cantSplit: true, children: r.map((c, i) => new TableCell({
        borders, width: { size: widths[i], type: WidthType.DXA }, margins: { top: 60, bottom: 60, left: 100, right: 100 },
        children: [new Paragraph({ children: runs(c, { size: 19 }) })],
      })) })),
    ],
  });

  const image = (key: string) => {
    const file = path.join(opts.imageDir, `${key}.jpg`);
    if (!fs.existsSync(file)) return;
    const data = fs.readFileSync(file);
    const size = jpegSize(data);
    if (!size) return;
    const maxW = key.startsWith('m_') ? MAX_PHONE_W : MAX_IMG_W;
    let w = Math.min(maxW, size.width / 2); // screenshots are taken at 2x
    let h = (w * size.height) / size.width;
    if (h > MAX_IMG_H) { w = (w * MAX_IMG_H) / h; h = MAX_IMG_H; }
    out.push(new Paragraph({
      alignment: AlignmentType.CENTER, spacing: { before: 80, after: 160 }, indent: { left: 360 },
      children: [new ImageRun({ type: 'jpg', data, transformation: { width: Math.round(w), height: Math.round(h) }, altText: { name: key, title: key, description: key } })],
    }));
  };

  const article = (a: ManualArticle) => {
    out.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: runs(t(a.title)) }));
    out.push(new Paragraph({ spacing: { after: 140 }, children: runs(t(a.summary), { italics: true, color: '404040' }) }));

    const who = whoCanDo(a, opts.roles, lang);
    out.push(new Table({
      width: { size: CONTENT_W, type: WidthType.DXA },
      columnWidths: [2400, CONTENT_W - 2400],
      rows: [
        [L('Who can do this', 'Siapa boleh buat'), who.positions.join(', ')],
        [L('Needs', 'Perlu'), who.need + (a.masterPassword ? L(' + the master password', ' + kata laluan induk') : '')],
      ].map(([k, v]) => new TableRow({ children: [
        new TableCell({ borders, width: { size: 2400, type: WidthType.DXA }, shading: { fill: 'F2F2F2', type: ShadingType.CLEAR, color: 'auto' }, margins: { top: 50, bottom: 50, left: 100, right: 100 }, children: [new Paragraph({ children: runs(k, { bold: true, size: 19 }) })] }),
        new TableCell({ borders, width: { size: CONTENT_W - 2400, type: WidthType.DXA }, margins: { top: 50, bottom: 50, left: 100, right: 100 }, children: [new Paragraph({ children: runs(v, { size: 19 }) })] }),
      ] })),
    }));
    out.push(gap(120));

    if (a.before?.length) {
      out.push(new Paragraph({ heading: HeadingLevel.HEADING_3, children: runs(L('Before you start', 'Sebelum mula')) }));
      a.before.forEach((b) => out.push(new Paragraph({ numbering: { reference: 'bullets', level: 0 }, spacing: { after: 60 }, children: runs(t(b)) })));
    }

    out.push(new Paragraph({ heading: HeadingLevel.HEADING_3, children: runs(L('Steps', 'Langkah')) }));
    const ref = `steps-${a.id}`;
    numberingRefs.push(ref);
    a.steps.forEach((s) => {
      out.push(new Paragraph({ numbering: { reference: ref, level: 0 }, spacing: { after: 80 }, keepNext: Boolean(s.shot), children: runs(t(s.text)) }));
      if (s.shot) image(s.shot);
    });

    if (a.result) { out.push(gap(40)); out.push(box(L('Result:', 'Hasil:'), t(a.result), 'EAF7EE')); out.push(gap()); }
    a.notes?.forEach((n) => {
      const label = n.kind === 'warn' ? L('Warning:', 'Amaran:') : n.kind === 'tip' ? L('Tip:', 'Petua:') : L('Note:', 'Nota:');
      out.push(box(label, t(n.text), n.kind === 'warn' ? 'FDECEA' : n.kind === 'tip' ? 'FFF8E1' : 'EAF1FB'));
      out.push(gap());
    });
    if (a.problems?.length) {
      out.push(new Paragraph({ heading: HeadingLevel.HEADING_3, children: runs(L('If something goes wrong', 'Jika ada masalah')) }));
      out.push(twoColTable([L('Problem', 'Masalah'), L('What to do', 'Apa yang perlu dibuat')], a.problems.map((p) => [t(p.problem), t(p.fix)])));
      out.push(gap());
    }
    const related = (a.related || []).map(articleById).filter((r): r is ManualArticle => Boolean(r) && (r!.access === 'driver') === (opts.edition === 'driver'));
    if (related.length) {
      out.push(new Paragraph({ spacing: { before: 60, after: 200 }, children: [
        new TextRun({ text: L('See also: ', 'Lihat juga: '), bold: true, font: FONT, size: 19, color: '595959' }),
        new TextRun({ text: related.map((r) => t(r.title)).join('  ·  '), font: FONT, size: 19, color: '595959' }),
      ] }));
    }
  };

  // Title page
  const title = opts.edition === 'driver' ? L('Driver Manual', 'Manual Pemandu') : L('Administrator Manual', 'Manual Pentadbir');
  out.push(new Paragraph({ spacing: { before: 2400, after: 200 }, alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'Fleet Pre-Trip Inspection System', bold: true, size: 48, color: BLUE, font: FONT })] }));
  out.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 600 }, children: [new TextRun({ text: title, size: 32, color: '404040', font: FONT })] }));
  out.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 80 }, children: runs(L(`How-to guide · Version ${MANUAL_VERSION} · ${opts.date}`, `Panduan cara · Versi ${MANUAL_VERSION} · ${opts.date}`), { size: 22, color: '595959' }) }));
  if (opts.edition === 'staff') {
    out.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 80 }, children: runs(
      opts.site ? L(`System address: **${opts.site}**`, `Alamat sistem: **${opts.site}**`) : L('Ask your administrator for the system address.', 'Tanya pentadbir anda untuk alamat sistem.'),
      { size: 22, color: '595959' }) }));
  }
  out.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 1200 }, children: runs(L(
    'Each article shows who can do it, the steps and what to do if something goes wrong. Button names are in **bold**, exactly as on the screen. Screenshots come from a test copy with sample data.',
    'Setiap artikel menunjukkan siapa boleh membuatnya, langkah-langkah dan apa yang perlu dibuat jika ada masalah. Nama butang dalam **huruf tebal**, sama seperti di skrin. Tangkapan skrin diambil daripada salinan ujian dengan data contoh.'), { size: 20, color: '595959', italics: true }) }));
  out.push(new Paragraph({ pageBreakBefore: true, children: [] }));
  out.push(new TableOfContents(L('Contents', 'Kandungan'), { hyperlink: true, headingStyleRange: '1-2' }));

  const articles = articlesFor(opts.edition);
  MANUAL_GROUPS.filter((g) => g.audience === opts.edition).forEach((g) => {
    const list = articles.filter((a) => a.group === g.id);
    if (!list.length) return;
    out.push(new Paragraph({ heading: HeadingLevel.HEADING_1, pageBreakBefore: true, children: runs(t(g.title)) }));
    list.forEach(article);
  });

  if (opts.edition === 'staff') {
    out.push(new Paragraph({ heading: HeadingLevel.HEADING_1, pageBreakBefore: true, children: runs(L('Reference', 'Rujukan')) }));
    MANUAL_REFERENCE.forEach((tbl) => {
      out.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: runs(t(tbl.title)) }));
      if (tbl.intro) out.push(new Paragraph({ spacing: { after: 120 }, children: runs(t(tbl.intro)) }));
      out.push(twoColTable([t(tbl.head[0]), t(tbl.head[1])], tbl.rows.map(([a, b]) => [t(a), t(b)])));
      out.push(gap(160));
    });
  }

  const heading = (id: string, name: string, size: number, color: string, before: number, after: number, level: number) => ({
    id, name, basedOn: 'Normal', next: 'Normal', quickFormat: true,
    run: { font: FONT, size, bold: true, color }, paragraph: { spacing: { before, after }, keepNext: true, outlineLevel: level },
  });
  const docTitle = `Fleet Pre-Trip Inspection — ${title}`;
  const doc = new Document({
    creator: 'Fleet Pre-Trip Inspection System',
    title: docTitle,
    styles: {
      default: { document: { run: { font: FONT, size: 21 } } },
      paragraphStyles: [
        heading('Heading1', 'Heading 1', 34, BLUE, 0, 240, 0),
        heading('Heading2', 'Heading 2', 27, '2E74B5', 360, 80, 1),
        heading('Heading3', 'Heading 3', 21, '404040', 180, 80, 2),
      ],
    },
    numbering: {
      config: [
        { reference: 'bullets', levels: [{ level: 0, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 540, hanging: 270 } } } }] },
        ...numberingRefs.map((reference) => ({ reference, levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 540, hanging: 360 } } } }] })),
      ],
    },
    features: { updateFields: true },
    sections: [{
      properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } } },
      headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: docTitle, size: 16, color: '808080', font: FONT })] })] }) },
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: ['— ', PageNumber.CURRENT, ' —'], size: 16, color: '808080', font: FONT })] })] }) },
      children: out,
    }],
  });
  return Packer.toBuffer(doc);
}
