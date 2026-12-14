import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { IMAGE_CONTENT_TYPES, uploadDir } from "@/lib/proofs.ts";

export const dynamic = "force-dynamic";

/** Serves listing photos from UPLOAD_DIR (outside the app folder, so they survive redeploys). */
export async function GET(_: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  if (!/^[0-9a-f-]{36}\.(jpg|png|webp|gif)$/.test(file)) return new NextResponse("not found", { status: 404 });
  try {
    const bytes = await fs.readFile(path.join(uploadDir(), file));
    return new NextResponse(bytes, {
      headers: {
        "Content-Type": IMAGE_CONTENT_TYPES[path.extname(file)],
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  } catch {
    return new NextResponse("not found", { status: 404 });
  }
}
