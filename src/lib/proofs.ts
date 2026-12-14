import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { AuctionError } from "./auctions.ts";
import { dataDir } from "./db.ts";

/** Delivery-attempt photos are private evidence, so they live outside public/ and are served after a permission check. */
export function proofDir() {
  return process.env.PROOF_DIR ?? path.join(dataDir(), "proofs");
}

const TYPES: Record<string, string> = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/heic": ".heic" };

export async function saveProofPhoto(file: FormDataEntryValue | null, missing = "Take a photo at the address as proof of the visit."): Promise<string> {
  if (!(file instanceof File) || file.size === 0) throw new AuctionError(missing);
  const ext = TYPES[file.type];
  if (!ext) throw new AuctionError("The photo must be JPG, PNG, WebP or HEIC.");
  if (file.size > 8 * 1024 * 1024) throw new AuctionError("The photo must be 8 MB or smaller.");
  const name = `${crypto.randomUUID()}${ext}`;
  await fs.mkdir(proofDir(), { recursive: true });
  await fs.writeFile(path.join(proofDir(), name), Buffer.from(await file.arrayBuffer()));
  return name;
}

/** ID documents and selfies. Kept apart from delivery photos and shown only to the member and admins. */
export function kycDir() {
  return process.env.KYC_DIR ?? path.join(dataDir(), "kyc");
}

export async function saveKycPhoto(file: FormDataEntryValue | null, what: string): Promise<string> {
  if (!(file instanceof File) || file.size === 0) throw new AuctionError(`Add ${what}.`);
  const ext = TYPES[file.type];
  if (!ext) throw new AuctionError(`${what[0].toUpperCase()}${what.slice(1)} must be a JPG, PNG, WebP or HEIC photo.`);
  if (file.size > 8 * 1024 * 1024) throw new AuctionError("Each photo must be 8 MB or smaller.");
  const name = `${crypto.randomUUID()}${ext}`;
  await fs.mkdir(kycDir(), { recursive: true });
  await fs.writeFile(path.join(kycDir(), name), Buffer.from(await file.arrayBuffer()));
  return name;
}

export function proofContentType(name: string) {
  const ext = path.extname(name).toLowerCase();
  return Object.entries(TYPES).find(([, e]) => e === ext)?.[0] ?? "application/octet-stream";
}

/** Listing photos. Public, but kept with the rest of the data so a redeploy doesn't lose them. Served by /media/[file]. */
export function uploadDir() {
  return process.env.UPLOAD_DIR ?? path.join(dataDir(), "uploads");
}

export const IMAGE_CONTENT_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

/** Saves up to `max` optional photos from a form field. Empty file inputs are skipped. */
export async function saveOptionalPhotos(files: FormDataEntryValue[], max: number): Promise<string[]> {
  const real = files.filter((f): f is File => f instanceof File && f.size > 0);
  if (real.length > max) throw new AuctionError(`Add at most ${max} photos.`);
  const out: string[] = [];
  for (const f of real) out.push(await saveProofPhoto(f));
  return out;
}
