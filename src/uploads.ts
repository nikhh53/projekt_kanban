import { randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { HttpError } from "./http.js";

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_IMAGES_PER_UPLOAD = 6;

const EXTENSIONS: Record<string, string> = {
  "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif"
};

export interface UploadedFile {
  originalName: string;
  contentType: string;
  data: Buffer;
}

/** Erkennt den Bildtyp an den ersten Bytes, nicht am Namen oder am gemeldeten Typ. */
export function sniffImageType(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 6 && ["GIF87a", "GIF89a"].includes(bytes.subarray(0, 6).toString("ascii"))) return "image/gif";
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return null;
}

function cleanName(raw: string): string {
  const base = raw.replace(/\\/g, "/").split("/").pop() ?? "";
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f"<>]/g, "").trim().slice(0, 100);
  return cleaned || "bild";
}

/** Liest einen multipart/form-data-Body und liefert alle Dateien. Textfelder werden ignoriert. */
export function parseMultipart(body: Buffer, contentType: string): UploadedFile[] {
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const marker = boundary?.[1] ?? boundary?.[2];
  if (!marker) throw new HttpError(400, "Ungültiger Upload.");
  const delimiter = Buffer.from(`--${marker}`);
  const files: UploadedFile[] = [];
  let start = body.indexOf(delimiter);
  while (start !== -1) {
    const next = body.indexOf(delimiter, start + delimiter.length);
    if (next === -1) break;
    const part = body.subarray(start + delimiter.length + 2, next - 2);
    start = next;
    const headerEnd = part.indexOf("\r\n\r\n");
    if (headerEnd === -1) continue;
    const headers = part.subarray(0, headerEnd).toString("utf8");
    const filename = /filename="([^"]*)"/i.exec(headers)?.[1];
    if (filename === undefined || filename === "") continue;
    files.push({ originalName: cleanName(filename), contentType: "", data: part.subarray(headerEnd + 4) });
  }
  return files;
}

export interface StoredImage {
  storageName: string;
  originalName: string;
  contentType: string;
  size: number;
}

/** Prüft alle Dateien und schreibt sie erst danach, damit bei einem Fehler nichts liegen bleibt. */
export async function storeImages(files: UploadedFile[], mediaPath: string): Promise<StoredImage[]> {
  if (files.length === 0) throw new HttpError(400, "Bitte mindestens ein Bild auswählen.");
  if (files.length > MAX_IMAGES_PER_UPLOAD) throw new HttpError(400, `Pro Upload sind höchstens ${MAX_IMAGES_PER_UPLOAD} Bilder erlaubt.`);
  const checked = files.map((file) => {
    if (file.data.length === 0 || file.data.length > MAX_IMAGE_BYTES) throw new HttpError(400, "Jedes Bild darf höchstens 8 MiB groß sein.");
    const type = sniffImageType(file.data);
    if (!type) throw new HttpError(400, "Erlaubt sind nur PNG, JPG, WebP und GIF.");
    return { file, type };
  });
  await mkdir(mediaPath, { recursive: true });
  const stored: StoredImage[] = [];
  try {
    for (const { file, type } of checked) {
      const storageName = `${randomUUID()}${EXTENSIONS[type]}`;
      await writeFile(path.join(mediaPath, storageName), file.data, { flag: "wx" });
      stored.push({ storageName, originalName: file.originalName, contentType: type, size: file.data.length });
    }
  } catch (error) {
    await removeImages(stored.map((image) => image.storageName), mediaPath);
    throw error;
  }
  return stored;
}

export async function removeImages(storageNames: string[], mediaPath: string): Promise<void> {
  await Promise.all(storageNames.map((name) => unlink(path.join(mediaPath, path.basename(name))).catch(() => undefined)));
}
