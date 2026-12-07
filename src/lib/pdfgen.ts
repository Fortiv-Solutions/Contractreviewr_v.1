import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";

export type PdfBlock = { type: "title" | "h" | "p" | "mono" | "gap" | "pagebreak" | "row"; text?: string; cols?: string[]; widths?: number[]; bold?: boolean };

const PAGE_W = 595, PAGE_H = 842, M = 56;

/** WinAnsi-safe text (standard fonts cannot encode all unicode). */
const safe = (s: string) => s.replace(/₹/g, "Rs. ").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/•/g, "-").replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, "?");

function wrap(text: string, font: PDFFont, size: number, maxW: number): string[] {
  const lines: string[] = [];
  for (const para of safe(text).split("\n")) {
    if (!para.trim()) { lines.push(""); continue; }
    let line = "";
    for (const w of para.split(/\s+/)) {
      const test = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(test, size) > maxW && line) { lines.push(line); line = w; } else line = test;
    }
    lines.push(line);
  }
  return lines;
}

export async function buildPdf(blocks: PdfBlock[], opts: { footer?: string; mono?: boolean } = {}): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.Courier);
  let page = doc.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - M;
  const newPage = () => { page = doc.addPage([PAGE_W, PAGE_H]); y = PAGE_H - M; };
  const ensure = (h: number) => { if (y - h < M + 14) newPage(); };
  const line = (t: string, f: PDFFont, size: number, x = M) => { page.drawText(t, { x, y: y - size, size, font: f, color: rgb(0.1, 0.1, 0.1) }); y -= size * 1.45; };

  for (const b of blocks) {
    if (b.type === "gap") { y -= 10; continue; }
    if (b.type === "pagebreak") { newPage(); continue; }
    if (b.type === "row") {
      const widths = b.widths ?? (b.cols ?? []).map(() => (PAGE_W - 2 * M) / (b.cols?.length ?? 1));
      ensure(14); let x = M;
      (b.cols ?? []).forEach((c, i) => { const t = safe(c); const f = b.bold ? bold : mono; let s = t; while (f.widthOfTextAtSize(s, 8) > widths[i] - 4 && s.length > 1) s = s.slice(0, -1); page.drawText(s, { x, y: y - 8, size: 8, font: f, color: rgb(0.1, 0.1, 0.1) }); x += widths[i]; });
      y -= 12; continue;
    }
    const size = b.type === "title" ? 16 : b.type === "h" ? 11.5 : opts.mono ? 8.2 : 10;
    const f = b.type === "title" || b.type === "h" ? bold : b.type === "mono" || opts.mono ? mono : font;
    const lines = wrap(b.text ?? "", f, size, PAGE_W - 2 * M);
    if (b.type === "h") { y -= 6; ensure(size * 3); }
    for (const l of lines) { ensure(size * 1.5); if (l) line(l, f, size); else y -= size * 0.8; }
    if (b.type === "title") y -= 8;
  }
  const pages = doc.getPages();
  pages.forEach((p, i) => p.drawText(safe(`${opts.footer ?? ""}   Page ${i + 1} of ${pages.length}`.trim()), { x: M, y: 28, size: 8, font, color: rgb(0.45, 0.45, 0.45) }));
  return Buffer.from(await doc.save());
}

/** Convert plain text with numbered headings into PDF blocks (used by synthetic documents). */
export function textToBlocks(text: string): PdfBlock[] {
  const out: PdfBlock[] = [];
  const lines = text.split("\n");
  lines.forEach((l, i) => {
    if (i === 0) out.push({ type: "title", text: l });
    else if (/^\s*(?:\d{1,2}[.)]\s+|ARTICLE\s)/i.test(l) && l.length < 90) out.push({ type: "h", text: l.trim() });
    else if (l.trim() === "---") out.push({ type: "pagebreak" });
    else if (!l.trim()) out.push({ type: "gap" });
    else out.push({ type: "p", text: l.trim() });
  });
  return out;
}
