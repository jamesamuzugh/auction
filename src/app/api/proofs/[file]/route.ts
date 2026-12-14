import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db.ts";
import { currentUser } from "@/lib/server.ts";
import { proofContentType, proofDir } from "@/lib/proofs.ts";

export const dynamic = "force-dynamic";

/** Serves a delivery or problem-report photo to the buyer, seller, assigned partner or an admin only. */
export async function GET(_: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  if (!/^[0-9a-f-]{36}\.(jpg|png|webp|heic)$/.test(file)) return new NextResponse("not found", { status: 404 });
  const me = await currentUser();
  if (!me) return new NextResponse("sign in", { status: 401 });
  // Failed-attempt photos, pickup and handover photos, and photos sent with a reported problem.
  const row = getDb()
    .prepare(
      `SELECT o.buyer_id, o.seller_id, o.courier_id FROM orders o
       WHERE o.id IN (SELECT order_id FROM delivery_attempts WHERE photo_path = ?)
          OR o.delivery_photo = ?
          OR o.pickup_photo = ?
          OR o.id IN (SELECT d.order_id FROM dispute_photos p JOIN disputes d ON d.id = p.dispute_id WHERE p.path = ?)
       LIMIT 1`
    )
    .get(file, file, file, file) as { buyer_id: number; seller_id: number; courier_id: number } | undefined;
  if (!row || !(me.isAdmin || [row.buyer_id, row.seller_id, row.courier_id].includes(me.id))) {
    return new NextResponse("not found", { status: 404 });
  }
  const bytes = await fs.readFile(path.join(proofDir(), file));
  return new NextResponse(bytes, { headers: { "Content-Type": proofContentType(file), "Cache-Control": "private, max-age=3600" } });
}
