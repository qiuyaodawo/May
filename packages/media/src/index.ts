import { createHash } from "node:crypto";
import { mkdir, readFile, realpath } from "node:fs/promises";
import { isIPv4, isIPv6 } from "node:net";
import { isAbsolute, join, relative, resolve } from "node:path";
import writeFileAtomic from "write-file-atomic";
import type { ContentPart, MediaSource } from "@sortedyuan/may/core";
import { withFileAccess } from "@sortedyuan/may/storage";

/** @experimental */
export interface ImageAttachment {
  readonly id: string;
  readonly mediaType?: string;
  readonly url?: string;
  readonly fileId?: string;
}
/** @experimental */
export type DisplayPart =
  { readonly type: "text"; readonly text: string } | { readonly type: "image"; readonly image: ImageAttachment };
/** @experimental */
export interface ImageData {
  readonly data: Uint8Array;
  readonly mediaType: string;
  readonly width: number;
  readonly height: number;
}
/** @experimental */
export interface SavedImage extends ImageData {
  readonly id: string;
  readonly path: string;
}
/** @experimental */
export type MediaReader = (source: MediaSource, signal?: AbortSignal) => Promise<ImageData>;
/** @experimental */
export interface MediaCapabilities {
  readonly images: boolean;
  readonly maxImageBytes: number;
  readonly mediaTypes: readonly string[];
}
/** @experimental */
export const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

/** @experimental */
export function imageAttachment(source: MediaSource): ImageAttachment {
  const id = createHash("sha256").update(JSON.stringify(source)).digest("hex");
  if (source.type === "url") {
    const url = new URL(source.url);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
      throw new Error("Image URL must use HTTP(S) without credentials");
    if (isRestrictedHost(url.hostname))
      throw new Error("Image URL must not target private, loopback, or link-local addresses");
    return { id, url: `${url.origin}${url.pathname}` };
  }
  return source.type === "base64" ? { id, mediaType: source.mediaType } : { id, fileId: source.fileId };
}

/** @experimental */
export function displayParts(content: readonly ContentPart[]): DisplayPart[] {
  return content.flatMap<DisplayPart>((part) => {
    if (part.type === "reasoning") return [];
    if (part.type === "image") return [{ type: "image", image: imageAttachment(part.source) }];
    if (part.type === "text") return [{ type: "text", text: part.text }];
    return [{ type: "text", text: `[${part.type}]` }];
  });
}

/** @experimental */
export async function inspectImage(data: Uint8Array): Promise<ImageData> {
  if (!data.byteLength || data.byteLength > MAX_IMAGE_BYTES)
    throw new Error("Image size must be between 1 byte and 32 MiB");
  const { default: sharp } = await import("sharp");
  const decoder = sharp(data, { limitInputPixels: 40_000_000, failOn: "error" });
  const metadata = await decoder.metadata();
  const formats: Record<string, string> = {
    png: "image/png",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
    avif: "image/avif",
  };
  const mediaType =
    metadata.format === "heif" && metadata.compression === "av1" ? "image/avif" : formats[metadata.format ?? ""];
  if (!mediaType || !metadata.width || !metadata.height) throw new Error("Unsupported raster image format");
  await decoder.stats();
  return { data, mediaType, width: metadata.autoOrient.width, height: metadata.autoOrient.height };
}

/** @experimental */
export const readEmbeddedImage: MediaReader = async (source) => {
  if (source.type !== "base64") throw new Error(`Image source ${source.type} requires a host-provided MediaReader`);
  if (source.data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) throw new Error("Image exceeds 32 MiB");
  const data = Buffer.from(source.data, "base64");
  if (data.toString("base64") !== source.data) throw new Error("Invalid image base64");
  const image = await inspectImage(data);
  if (image.mediaType !== source.mediaType) throw new Error("Image MIME type does not match its contents");
  return image;
};

/** @experimental */
export class FileMediaStore {
  constructor(
    readonly directory: string,
    readonly read: MediaReader = readEmbeddedImage,
  ) {}
  async save(source: MediaSource, signal?: AbortSignal): Promise<SavedImage> {
    const id = imageAttachment(source).id;
    const supplied = await this.read(source, signal);
    const image = await inspectImage(supplied.data);
    if (image.mediaType !== supplied.mediaType) throw new Error("MediaReader returned a mismatched MIME type");
    const extension = image.mediaType === "image/jpeg" ? "jpg" : image.mediaType.slice(6);
    const fileName = `${id}.${extension}`;
    const path = join(this.directory, fileName);
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const realRoot = await realpath(resolve(this.directory));
    const canonicalPath = join(realRoot, fileName);
    const data = Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength);
    await withFileAccess(canonicalPath, "exclusive", () => writeFileAtomic(canonicalPath, data, { mode: 0o600 }));
    return { ...image, id, path };
  }
  async verify(saved: SavedImage): Promise<ImageData> {
    const root = resolve(this.directory);
    const candidate = resolve(saved.path);
    const rel = relative(root, candidate);
    if (!rel || rel.startsWith("..") || isAbsolute(rel) || rel.includes("/") || rel.includes("\\")) {
      throw new Error("Saved image path must stay inside the media store directory");
    }
    const realRoot = await realpath(root);
    const canonicalCandidate = join(realRoot, rel);
    const { data, realRel } = await withFileAccess(canonicalCandidate, "shared", async () => {
      const realPath = await realpath(canonicalCandidate);
      const verifiedRel = relative(realRoot, realPath);
      if (
        !verifiedRel ||
        verifiedRel.startsWith("..") ||
        isAbsolute(verifiedRel) ||
        verifiedRel.includes("/") ||
        verifiedRel.includes("\\")
      ) {
        throw new Error("Saved image path escapes the media store directory");
      }
      return { data: await readFile(realPath), realRel: verifiedRel };
    });
    const image = await inspectImage(data);
    if (image.mediaType !== saved.mediaType) {
      throw new Error("Saved image MIME type does not match its contents");
    }
    const expectedExtension = image.mediaType === "image/jpeg" ? "jpg" : image.mediaType.slice(6);
    if (realRel !== `${saved.id}.${expectedExtension}`) {
      throw new Error("Saved image path does not match its identity");
    }
    return image;
  }
}

/** @experimental */
export async function imagePng(image: ImageData): Promise<Buffer> {
  const { default: sharp } = await import("sharp");
  return sharp(image.data, { limitInputPixels: 40_000_000, failOn: "error" }).rotate().png().toBuffer();
}

function isRestrictedHost(hostname: string): boolean {
  const host = hostname
    .replace(/^\[|\]$/gu, "")
    .replace(/\.+$/u, "")
    .toLowerCase();
  if (
    host === "" ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }
  if (isIPv4(host)) return isRestrictedIPv4(host);
  if (isIPv6(host)) return isRestrictedIPv6(host);
  return false;
}

function isRestrictedIPv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b] = parts;
  if (a === undefined || b === undefined) return true;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a >= 224
  );
}

function isRestrictedIPv6(address: string): boolean {
  const clean = address.split("%")[0] ?? address;
  const mappedDotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/u.exec(clean);
  if (mappedDotted?.[1] !== undefined) return isRestrictedIPv4(mappedDotted[1]);
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u.exec(clean);
  if (mappedHex?.[1] !== undefined && mappedHex[2] !== undefined) {
    const hi = Number.parseInt(mappedHex[1], 16);
    const lo = Number.parseInt(mappedHex[2], 16);
    return isRestrictedIPv4(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`);
  }
  if (clean === "::" || clean === "::1") return true;
  const groups = expandIPv6(clean);
  if (groups === undefined) return true;
  if (groups.every((group) => group === 0)) return true;
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return true;
  const first = groups[0] ?? 0;
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00;
}

function expandIPv6(address: string): number[] | undefined {
  const halves = address.split("::");
  if (halves.length > 2) return undefined;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 && missing !== 0) return undefined;
  if (halves.length === 2 && missing < 1) return undefined;
  const full = [...left, ...Array.from({ length: Math.max(0, missing) }, () => "0"), ...right];
  if (full.length !== 8) return undefined;
  const values: number[] = [];
  for (const part of full) {
    if (!/^[0-9a-f]{1,4}$/u.test(part)) return undefined;
    values.push(Number.parseInt(part, 16));
  }
  return values;
}
