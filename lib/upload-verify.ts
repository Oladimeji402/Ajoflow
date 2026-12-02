import { createHash } from "node:crypto";

/**
 * Server-side verification of uploaded files. Never trust the browser's declared type.
 *
 * What this does:
 *  1. Identifies the real type from the file's first bytes (magic numbers). Only JPEG, PNG and PDF are accepted.
 *  2. Requires the real type to match the type the client declared.
 *  3. Images are fully decoded and RE-ENCODED with sharp. The stored file is the re-encoded copy, so anything
 *     appended to or hidden inside the original (scripts, executables, polyglot tricks, EXIF payloads) is dropped.
 *     Pixel count is capped so a tiny file cannot decompress into gigabytes ("decompression bomb").
 *  4. PDFs cannot be safely re-encoded, so they are rejected if they are structurally invalid or contain active
 *     content (JavaScript, auto-run actions, embedded files, launch actions, forms that submit data).
 *
 * What this does NOT do: it is not an antivirus. It cannot see inside compressed PDF object streams, and it cannot
 * detect malware that is a perfectly valid, inert-looking document. For stronger guarantees on PDFs, scan with an
 * antivirus service (for example ClamAV) before the file is made available to staff.
 */

export type UploadKind = "jpeg" | "png" | "pdf";

export const KIND_MIME: Record<UploadKind, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  pdf: "application/pdf",
};
export const KIND_EXT: Record<UploadKind, string> = { jpeg: "jpg", png: "png", pdf: "pdf" };

const MAX_PIXELS = 24_000_000; // ~ 6000 x 4000
const MAX_DIMENSION = 12_000;

/** Map a declared MIME type to a kind. "image/jpg" is a common non-standard alias for JPEG. */
export function kindFromMime(mime: string): UploadKind | null {
  const m = mime.toLowerCase().trim();
  if (m === "image/jpeg" || m === "image/jpg") return "jpeg";
  if (m === "image/png") return "png";
  if (m === "application/pdf") return "pdf";
  return null;
}

/** Identify the real file type from its leading bytes. */
export function sniffKind(buf: Buffer): UploadKind | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) return "png";
  // PDF header must be at the very start (browsers tolerate junk before it; we do not).
  if (buf.length >= 5 && buf.toString("latin1", 0, 5) === "%PDF-") return "pdf";
  return null;
}

// Names that make a PDF do something on its own. Matched after decoding #xx escapes in names.
const PDF_ACTIVE = [
  "/JavaScript", "/JS", "/Launch", "/OpenAction", "/AA", "/EmbeddedFile", "/EmbeddedFiles",
  "/RichMedia", "/XFA", "/SubmitForm", "/ImportData", "/GoToE", "/GoToR", "/Rendition", "/Movie", "/Sound",
];

function pdfActiveContent(buf: Buffer): string | null {
  // PDF names can hide letters as #xx, e.g. /J#61vaScript. Decode before matching.
  const text = buf.toString("latin1").replace(/#([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  for (const name of PDF_ACTIVE) {
    // Name must end at a delimiter so "/JS" does not match "/JSON" or "/Jso...".
    const re = new RegExp(`${name.replace("/", "\\/")}(?![A-Za-z0-9_.-])`);
    if (re.test(text)) return name;
  }
  return null;
}

function pdfLooksValid(buf: Buffer): boolean {
  // A real PDF ends with an %%EOF marker near the end. Allow trailing whitespace/junk up to 1 KB.
  const tail = buf.toString("latin1", Math.max(0, buf.length - 1024));
  return tail.includes("%%EOF");
}

export type VerifyResult =
  | { ok: true; kind: UploadKind; mime: string; ext: string; bytes: Buffer; sha256: string; sanitized: boolean }
  | { ok: false; reason: string };

export type VerifyOptions = {
  allowed: UploadKind[];
  maxBytes: number;
  /** MIME type the client claimed. If given, it must agree with the real type. */
  declaredMime?: string;
};

export async function verifyUpload(input: Buffer, opts: VerifyOptions): Promise<VerifyResult> {
  if (input.length === 0) return { ok: false, reason: "The file is empty." };
  if (input.length > opts.maxBytes) {
    return { ok: false, reason: `The file is larger than ${Math.round(opts.maxBytes / 1024 / 1024)} MB.` };
  }

  const real = sniffKind(input);
  if (!real) return { ok: false, reason: "This is not a valid JPEG, PNG or PDF file." };
  if (!opts.allowed.includes(real)) {
    return { ok: false, reason: `Files of this type are not accepted here.` };
  }
  if (opts.declaredMime !== undefined) {
    const declared = kindFromMime(opts.declaredMime);
    if (declared !== real) return { ok: false, reason: "The file does not match its declared type." };
  }

  if (real === "pdf") {
    if (!pdfLooksValid(input)) return { ok: false, reason: "This PDF is damaged or incomplete." };
    const bad = pdfActiveContent(input);
    if (bad) return { ok: false, reason: "This PDF contains active content and cannot be accepted." };
    return {
      ok: true, kind: "pdf", mime: KIND_MIME.pdf, ext: KIND_EXT.pdf, bytes: input,
      sha256: createHash("sha256").update(input).digest("hex"), sanitized: false,
    };
  }

  // Images: decode fully, then re-encode. Failure to decode means it is not a genuine image.
  let sharp: typeof import("sharp");
  try {
    sharp = (await import("sharp")).default as unknown as typeof import("sharp");
  } catch {
    // Fail closed: if we cannot sanitise an image, we do not accept it.
    return { ok: false, reason: "Image verification is temporarily unavailable. Please try again later." };
  }

  try {
    const pipeline = sharp(input, { limitInputPixels: MAX_PIXELS, failOn: "error", sequentialRead: true });
    const meta = await pipeline.metadata();
    if (meta.format !== (real === "jpeg" ? "jpeg" : "png")) {
      return { ok: false, reason: "The file does not match its declared type." };
    }
    if (!meta.width || !meta.height || meta.width > MAX_DIMENSION || meta.height > MAX_DIMENSION) {
      return { ok: false, reason: "The image dimensions are not acceptable." };
    }
    if ((meta.pages ?? 1) > 1) return { ok: false, reason: "Animated or multi-page images are not accepted." };

    // rotate() applies the EXIF orientation, then metadata is dropped (sharp strips it by default).
    const out = real === "png"
      ? await pipeline.rotate().png({ compressionLevel: 9 }).toBuffer()
      : await pipeline.rotate().jpeg({ quality: 88 }).toBuffer();

    return {
      ok: true, kind: real, mime: KIND_MIME[real], ext: KIND_EXT[real], bytes: out,
      sha256: createHash("sha256").update(out).digest("hex"), sanitized: true,
    };
  } catch {
    return { ok: false, reason: "This image could not be read. It may be corrupted or not a real image." };
  }
}
