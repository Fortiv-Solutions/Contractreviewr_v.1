import Papa from "papaparse";

export type ParsedPage = { pageNumber: number; text: string; extraction: "native" | "ocr"; confidence?: number };
export type ParsedTable = { sheet: string; rows: string[][] };
export type ParseResult = { pages: ParsedPage[]; tables: ParsedTable[]; kind: FileKind; needsOcr: boolean; notes: string[] };
export type FileKind = "pdf" | "docx" | "xlsx" | "csv" | "txt" | "image" | "doc";

export const ALLOWED_EXT: Record<string, FileKind> = {
  pdf: "pdf", docx: "docx", doc: "doc", xlsx: "xlsx", xls: "xlsx", csv: "csv", txt: "txt",
  png: "image", jpg: "image", jpeg: "image", tif: "image", tiff: "image", webp: "image",
};
export const LOGICAL_PAGE_CHARS = 3500;

export class ValidationError extends Error {}

const startsWith = (b: Buffer, hex: string) => b.subarray(0, hex.length / 2).toString("hex").toLowerCase() === hex.toLowerCase();

/** Content-based validation: extension must be allowed AND magic bytes must match. */
export function validateFile(name: string, buf: Buffer, maxBytes: number): FileKind {
  if (!buf.length) throw new ValidationError("The file is empty");
  if (buf.length > maxBytes) throw new ValidationError(`File exceeds the ${Math.round(maxBytes / 1048576)} MB limit`);
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  const kind = ALLOWED_EXT[ext];
  if (!kind) throw new ValidationError(`Unsupported file type ".${ext}"`);
  const ok =
    (kind === "pdf" && startsWith(buf, "255044462d")) ||
    ((kind === "docx" || (kind === "xlsx" && ext === "xlsx")) && startsWith(buf, "504b0304")) ||
    ((kind === "doc" || (kind === "xlsx" && ext === "xls")) && startsWith(buf, "d0cf11e0")) ||
    (kind === "image" && (startsWith(buf, "89504e47") || startsWith(buf, "ffd8ff") || startsWith(buf, "49492a00") || startsWith(buf, "4d4d002a") || (buf.subarray(0, 4).toString() === "RIFF"))) ||
    kind === "csv" || kind === "txt";
  if (!ok) throw new ValidationError(`The file content does not match its ".${ext}" extension`);
  if ((kind === "csv" || kind === "txt") && buf.subarray(0, 4096).includes(0)) throw new ValidationError("The file appears to be binary, not text");
  return kind;
}

/** Security heuristics. This is NOT a replacement for a malware engine: set CLAMAV_HOST to add one. */
export function securityScan(buf: Buffer, kind: FileKind): { ok: boolean; findings: string[] } {
  const findings: string[] = [];
  const head = buf.toString("latin1");
  if (head.includes("X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR")) findings.push("EICAR antivirus test signature detected");
  if (kind === "pdf") {
    if (/\/(JavaScript|JS|Launch|EmbeddedFile)\b/.test(head)) findings.push("PDF contains active content (JavaScript/launch/embedded file)");
  }
  if ((kind === "docx" || kind === "xlsx") && /vbaProject\.bin/.test(head)) findings.push("Office document contains VBA macros");
  if (kind === "xlsx" && /^=\s*(cmd|powershell)/im.test(head)) findings.push("Spreadsheet contains suspicious formula");
  return { ok: findings.length === 0, findings };
}

export function chunkLogicalPages(text: string, size = LOGICAL_PAGE_CHARS): ParsedPage[] {
  const clean = text.replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  const pages: ParsedPage[] = [];
  let rest = clean;
  while (rest.length) {
    if (rest.length <= size) { pages.push({ pageNumber: pages.length + 1, text: rest, extraction: "native" }); break; }
    let cut = rest.lastIndexOf("\n\n", size);
    if (cut < size * 0.5) cut = rest.lastIndexOf("\n", size);
    if (cut < size * 0.5) cut = size;
    pages.push({ pageNumber: pages.length + 1, text: rest.slice(0, cut).trim(), extraction: "native" });
    rest = rest.slice(cut).trim();
  }
  return pages;
}

export async function parseDocument(name: string, buf: Buffer, kind: FileKind): Promise<ParseResult> {
  const notes: string[] = [];
  switch (kind) {
    case "pdf": {
      const { getDocumentProxy, extractText } = await import("unpdf");
      const pdf = await getDocumentProxy(new Uint8Array(buf));
      const { text } = await extractText(pdf, { mergePages: false });
      const arr = (Array.isArray(text) ? text : [text]) as string[];
      const pages = arr.map((t, i) => ({ pageNumber: i + 1, text: t.replace(/\u0000/g, "").trim(), extraction: "native" as const }));
      const textChars = pages.reduce((n, p) => n + p.text.length, 0);
      const needsOcr = textChars < 40 * Math.max(1, pages.length);
      if (needsOcr) notes.push("No usable text layer found: this looks like a scanned PDF.");
      return { pages, tables: [], kind, needsOcr, notes };
    }
    case "docx": {
      const mammoth = await import("mammoth");
      const { value } = await mammoth.extractRawText({ buffer: buf });
      notes.push("DOCX has no fixed pagination: pages are logical sections of about 3,500 characters.");
      return { pages: chunkLogicalPages(value), tables: [], kind, needsOcr: false, notes };
    }
    case "txt": {
      return { pages: chunkLogicalPages(buf.toString("utf8")), tables: [], kind, needsOcr: false, notes: ["Plain text: pages are logical sections."] };
    }
    case "csv": {
      const parsed = Papa.parse<string[]>(buf.toString("utf8"), { skipEmptyLines: true });
      const rows = parsed.data as string[][];
      return { pages: tableToPages("CSV", rows), tables: [{ sheet: "CSV", rows }], kind, needsOcr: false, notes: [] };
    }
    case "xlsx": {
      const ExcelJS = (await import("exceljs")).default;
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as unknown as ArrayBuffer);
      const tables: ParsedTable[] = [];
      const pages: ParsedPage[] = [];
      wb.eachSheet((ws) => {
        const rows: string[][] = [];
        ws.eachRow({ includeEmpty: false }, (row) => {
          const vals = (row.values as unknown[]).slice(1).map((v) => cellText(v));
          rows.push(vals);
        });
        tables.push({ sheet: ws.name, rows });
        for (const p of tableToPages(ws.name, rows)) pages.push({ ...p, pageNumber: pages.length + 1 });
      });
      return { pages, tables, kind, needsOcr: false, notes: [] };
    }
    case "image": {
      return { pages: [], tables: [], kind, needsOcr: true, notes: ["Image file: OCR required."] };
    }
    case "doc":
      throw new ValidationError("Legacy .doc files are not supported. Please save the file as .docx or PDF and upload again.");
  }
}

function cellText(v: unknown): string {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    const o = v as { result?: unknown; text?: unknown; richText?: { text: string }[] };
    if (o.richText) return o.richText.map((r) => r.text).join("");
    if (o.result != null) return cellText(o.result);
    if (o.text != null) return String(o.text);
    return "";
  }
  return String(v);
}

function tableToPages(label: string, rows: string[][], rowsPerPage = 60): ParsedPage[] {
  const pages: ParsedPage[] = [];
  for (let i = 0; i < rows.length; i += rowsPerPage) {
    const slice = rows.slice(i, i + rowsPerPage).map((r) => r.join(" | ")).join("\n");
    pages.push({ pageNumber: pages.length + 1, text: `[${label}]\n${slice}`, extraction: "native" });
  }
  return pages;
}

/** OCR for images using tesseract.js. Needs language data; set OCR_LANG_PATH for offline/air-gapped use. */
export async function ocrImage(buf: Buffer): Promise<ParsedPage[]> {
  let T: typeof import("tesseract.js");
  try { T = await import("tesseract.js"); } catch { throw new Error("OCR engine (tesseract.js) is not installed"); }
  const worker = await T.createWorker("eng", 1, process.env.OCR_LANG_PATH ? { langPath: process.env.OCR_LANG_PATH } : {});
  try {
    const { data } = await worker.recognize(buf);
    return [{ pageNumber: 1, text: data.text.trim(), extraction: "ocr", confidence: data.confidence / 100 }];
  } finally { await worker.terminate(); }
}
