import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { text } from "./property-model.js";

const maxPhotoBytes = 1_000_000;
export const coverPhotoRequestBytes = Math.ceil(maxPhotoBytes / 3) * 4 + 2_000;
export class CoverPhotoConflict extends Error {}

function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

function decodePhoto(value: unknown): Buffer {
  if (typeof value !== "string") throw Error("Choose a JPEG cover photo.");
  const bytes = Buffer.from(value, "base64");
  if (bytes.length < 5 || bytes.length > maxPhotoBytes || bytes.toString("base64") !== value ||
      bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) {
    throw Error("Choose a valid JPEG cover photo up to 1 MB.");
  }

  // The web app sends a resized JPEG. Also bound decoded dimensions for direct clients.
  for (let offset = 2; offset + 4 < bytes.length;) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1];
    const length = bytes.readUInt16BE(offset + 2);
    if (marker === 0xda || length < 2 || offset + 2 + length > bytes.length) break;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (length < 8) break;
      const height = bytes.readUInt16BE(offset + 5);
      const width = bytes.readUInt16BE(offset + 7);
      if (width > 0 && height > 0 && Math.max(width, height) <= 1280) return bytes;
      break;
    }
    offset += 2 + length;
  }
  throw Error("Cover photo dimensions are invalid.");
}

export class PropertyCoverPhotos {
  private readonly saving = new Set<string>();

  constructor(private readonly directory: string) {}

  private path(listingId: string) {
    const hash = createHash("sha256").update(listingId).digest("hex");
    return join(this.directory, hash + ".jpg");
  }

  private async version(path: string): Promise<string | null> {
    try {
      const file = await stat(path, { bigint: true });
      return file.mtimeNs.toString(16) + "-" + file.ino.toString(16);
    } catch (error) {
      if (isMissing(error)) return null;
      throw Error("Cover photos are unavailable.");
    }
  }

  async versions(listingIds: string[]) {
    const entries = await Promise.all(listingIds.map(async id => [id, await this.version(this.path(id))] as const));
    return Object.fromEntries(entries.filter(([, version]) => version !== null));
  }

  async read(listingId: unknown): Promise<Buffer | null> {
    if (!text(listingId, 160)) throw Error("Choose a property.");
    try {
      return await readFile(this.path(listingId));
    } catch (error) {
      if (isMissing(error)) return null;
      throw Error("Cover photo is unavailable.");
    }
  }

  async save(input: unknown, known: (listingId: string) => Promise<boolean>) {
    if (!input || typeof input !== "object") throw Error("Invalid cover photo request.");
    const { listingId, expectedVersion, photo } = input as Record<string, unknown>;
    if (!text(listingId, 160) || (expectedVersion !== null && !text(expectedVersion, 100))) {
      throw Error("Invalid cover photo request.");
    }
    const bytes = photo === null ? null : decodePhoto(photo);
    const path = this.path(listingId);
    if (this.saving.has(path)) throw new CoverPhotoConflict("Cover photo changed. Refresh before trying again.");
    this.saving.add(path);
    const temporary = path + "." + randomUUID() + ".tmp";
    try {
      if (!await known(listingId)) throw Error("Unknown property.");
      const current = await this.version(path);
      if (expectedVersion !== current) throw new CoverPhotoConflict("Cover photo changed. Refresh before trying again.");
      if (!bytes) {
        if (current !== null) await unlink(path);
        return { version: null };
      }
      await mkdir(this.directory, { recursive: true });
      const file = await open(temporary, "wx", 0o600);
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, path);
      return { version: await this.version(path) };
    } catch (error) {
      if (error instanceof CoverPhotoConflict || !(error as NodeJS.ErrnoException).code) throw error;
      throw Error("Cover photo could not be saved.");
    } finally {
      this.saving.delete(path);
      await unlink(temporary).catch(() => {});
    }
  }
}
