"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { getDb } from "@/lib/db.ts";
import { db, clientIp, currentUser, moveMoney, SESSION_COOKIE, type FormState } from "@/lib/server.ts";
import {
  authenticate,
  checkLock,
  clearFailures,
  createSession,
  deleteAllSessions,
  deleteSession,
  markAdminSession,
  recordFailure,
  registerUser,
  setPassword,
  userByEmail,
} from "@/lib/users.ts";
import { issueCode, useCode } from "@/lib/codes.ts";
import { recordDevice } from "@/lib/linked.ts";
import { EMAIL_LINK_HOURS, LOGIN_LOCK_MINUTES, MAX_LOGIN_FAILURES } from "@/lib/rules.ts";
import {
  AuctionError,
  CATEGORIES,
  CONDITIONS,
  CURRENCY,
  applyPaymentResult,
  cancelAuction,
  createPayment,
  getPayment,
  createAuction,
  addDeliveryPartner,
  adminConfirmDelivery,
  confirmDeliveryByPartner,
  confirmPickup,
  confirmReturnToSeller,
  recordFailedAttempt,
  MAX_DELIVERY_ATTEMPTS,
  removeDeliveryPartner,
  markPaidOffline,
  markReadyForCollection,
  assignCourier,
  reviewSignatureDelivery,
  reviewFailedAttempts,
  BigBidError,
  parseMoney,
  placeBid,
  setShippingAddress,
} from "@/lib/auctions.ts";
import { getProvider } from "@/lib/payments/index.ts";
import { saveKycPhoto, saveOptionalPhotos, saveProofPhoto, uploadDir } from "@/lib/proofs.ts";
import { setDeliveryRate } from "@/lib/delivery.ts";
import { BANDS, GHANA_REGIONS, SIZES, type DistanceBand, type ItemSize } from "@/lib/places.ts";
import { smsProvider } from "@/lib/sms.ts";
import { assertVerified, confirmEmailToken, confirmPhoneCode, reviewIdCheck, startEmailCheck, startPhoneCheck, submitIdCheck, validateIdDetails } from "@/lib/verify.ts";
import {
  DISPUTE_REASONS,
  MAX_DISPUTE_PHOTOS,
  clearStrikes,
  declineSecondChance,
  getPayoutAccount,
  acceptItem,
  settleReturnedOrder,
  markRefundDoneManually,
  openDispute,
  resolveDispute,
  respondToDispute,
  retryPayout,
  retryRefund,
  savePayoutAccount,
  type Resolution,
  type ReturnPaidBy,
} from "@/lib/escrow.ts";
import { markRiderPaid } from "@/lib/riders.ts";
import { formatMoney } from "@/lib/money.ts";
import { emailProvider } from "@/lib/email.ts";

const str = (f: FormData, k: string) => String(f.get(k) ?? "");

function safeNext(n: string) {
  return n.startsWith("/") && !n.startsWith("//") ? n : "/";
}

const DEVICE_COOKIE = "did";

/** A long-lived random id for this browser, used to spot one person running several accounts. */
async function deviceId(): Promise<string> {
  const jar = await cookies();
  let id = jar.get(DEVICE_COOKIE)?.value ?? "";
  if (!/^[\w-]{16,64}$/.test(id)) {
    id = crypto.randomBytes(18).toString("base64url");
    jar.set(DEVICE_COOKIE, id, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: 2 * 365 * 86_400,
      path: "/",
    });
  }
  return id;
}

async function startSession(userId: number) {
  const { token, expires } = createSession(getDb(), userId);
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    expires,
    path: "/",
  });
  recordDevice(getDb(), userId, await deviceId(), await clientIp());
}

const LOCK_MS = LOGIN_LOCK_MINUTES * 60_000;

/** Turns expected validation errors into form messages and lets anything else surface. */
function fail(e: unknown): FormState {
  if (e instanceof AuctionError) return { error: e.message };
  throw e;
}

export async function registerAction(_: FormState, f: FormData): Promise<FormState> {
  try {
    const d = getDb();
    const ipKey = `signup:${await clientIp()}`;
    const locked = checkLock(d, ipKey);
    if (locked) throw new AuctionError("Too many new accounts from this network. Try again later.");
    recordFailure(d, ipKey, 5, 3_600_000); // at most 5 sign-ups an hour from one network
    const u = registerUser(d, str(f, "email"), str(f, "name"), str(f, "password"));
    await startSession(u.id);
    // In demo mode the link can only be shown on the Verify page, so it's sent from there instead.
    if (emailProvider().name !== "demo") await sendEmailLink(u.id).catch((e) => console.error("confirm email failed", e));
  } catch (e) {
    return fail(e);
  }
  redirect(safeNext(str(f, "next")));
}

/** Emails a confirm-your-address link. Returns the link itself in demo mode so it can be shown. */
async function sendEmailLink(userId: number): Promise<{ demoLink?: string }> {
  const { email, token } = startEmailCheck(getDb(), userId);
  const link = `${await baseUrl()}/verify-email?t=${token}`;
  const mail = emailProvider();
  const r = await mail.send(
    email,
    "Confirm your email for Bidwell",
    `Hello,\n\nConfirm this email address for your Bidwell account by opening this link:\n\n${link}\n\nThe link works for ${EMAIL_LINK_HOURS} hours. If you didn't sign up for Bidwell, ignore this email.\n`,
    link
  );
  if (!r.ok) {
    console.error("email failed", mail.name, r.error);
    throw new AuctionError("We couldn't send the email. Try again in a few minutes.");
  }
  return { demoLink: r.demoLink };
}

export async function confirmEmailAction(_: FormState, f: FormData): Promise<FormState> {
  const r = confirmEmailToken(getDb(), str(f, "t"));
  if (!r.ok) return { error: r.error };
  revalidatePath("/account/verify");
  return { ok: "Thanks, your email address is confirmed." };
}

export async function sendEmailLinkAction(_: FormState): Promise<FormState> {
  const user = await currentUser();
  if (!user) redirect("/login?next=/account/verify");
  try {
    const r = await sendEmailLink(user.id);
    return r.demoLink
      ? { ok: `Demo mode, no email was sent. Open this link to confirm: ${r.demoLink}`, step: r.demoLink }
      : { ok: `We emailed a link to ${user.email}. Open it to confirm. Check your spam folder if it isn't there in a few minutes.` };
  } catch (e) {
    return fail(e);
  }
}

export async function loginAction(_: FormState, f: FormData): Promise<FormState> {
  try {
    const d = getDb();
    const emailKey = `login:${str(f, "email").trim().toLowerCase()}`;
    const ipKey = `loginip:${await clientIp()}`;
    const locked = checkLock(d, emailKey) ?? checkLock(d, ipKey);
    if (locked) throw new AuctionError(locked);
    let u;
    try {
      u = authenticate(d, str(f, "email"), str(f, "password"));
    } catch (e) {
      recordFailure(d, emailKey, MAX_LOGIN_FAILURES, LOCK_MS);
      recordFailure(d, ipKey, MAX_LOGIN_FAILURES * 4, LOCK_MS);
      throw e;
    }
    clearFailures(d, emailKey);
    await startSession(u.id);
  } catch (e) {
    return fail(e);
  }
  redirect(safeNext(str(f, "next")));
}

/** Step 1 of a password reset: text a code to the account's verified phone. Says the same thing whether or not the account exists. */
export async function requestResetAction(_: FormState, f: FormData): Promise<FormState> {
  const email = str(f, "email").trim().toLowerCase();
  const done: FormState = {
    ok: "If that account has a verified phone, we've texted it a code. Enter it below with your new password.",
    step: "code",
  };
  try {
    const d = getDb();
    const ipKey = `reset:${await clientIp()}`;
    if (checkLock(d, ipKey)) throw new AuctionError("Too many reset requests. Try again later.");
    recordFailure(d, ipKey, 10, 3_600_000);
    const u = userByEmail(d, email);
    if (!u?.phone || !u.phone_verified_at) return done;
    const code = issueCode(d, "reset", email, { userId: u.id });
    const r = await smsProvider().send(u.phone, `Your Bidwell password reset code is ${code}. It expires in 10 minutes. Never share it.`);
    if (r.ok && r.demoCode) return { ...done, ok: `Demo mode, no text was sent. The code is ${r.demoCode}.` };
    return done;
  } catch (e) {
    return fail(e);
  }
}

/** Step 2: the code and a new password. Signs out every other session. */
export async function resetPasswordAction(_: FormState, f: FormData): Promise<FormState> {
  const email = str(f, "email").trim().toLowerCase();
  try {
    const d = getDb();
    const data = useCode<{ userId: number }>(d, "reset", email, str(f, "code"));
    if (!data) throw new AuctionError("Ask for a new code.");
    setPassword(d, data.userId, str(f, "password"));
    deleteAllSessions(d, data.userId);
    clearFailures(d, `login:${email}`);
    await startSession(data.userId);
  } catch (e) {
    const r = fail(e);
    return r ? { ...r, step: "code" } : r;
  }
  redirect("/account");
}

/** Admins confirm a texted code once per session before they can use the admin pages. */
export async function sendAdminCodeAction(_: FormState): Promise<FormState> {
  const user = await currentUser();
  if (!user?.adminNeedsCode || !user.phone) return { error: "Nothing to confirm." };
  try {
    const token = (await cookies()).get(SESSION_COOKIE)?.value ?? "";
    const code = issueCode(getDb(), "admin", token);
    const r = await smsProvider().send(user.phone, `Your Bidwell admin sign-in code is ${code}. If you didn't just sign in, change your password now.`);
    if (!r.ok) throw new AuctionError("We couldn't send the text. Try again in a minute.");
    return { ok: r.demoCode ? `Demo mode, no text was sent. The code is ${r.demoCode}.` : `We texted a code to your phone ending ${user.phone.slice(-3)}.`, step: "code" };
  } catch (e) {
    return fail(e);
  }
}

export async function confirmAdminCodeAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await currentUser();
  if (!user?.adminNeedsCode) redirect("/admin");
  try {
    const token = (await cookies()).get(SESSION_COOKIE)?.value ?? "";
    useCode(getDb(), "admin", token, str(f, "code"));
    markAdminSession(getDb(), token);
  } catch (e) {
    const r = fail(e);
    return r ? { ...r, step: "code" } : r;
  }
  redirect("/admin");
}

export async function logoutAction() {
  const jar = await cookies();
  const t = jar.get(SESSION_COOKIE)?.value;
  if (t) deleteSession(getDb(), t);
  jar.delete(SESSION_COOKIE);
  redirect("/");
}

const MAX_IMAGE = 5 * 1024 * 1024;
const IMAGE_TYPES: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

export async function createAuctionAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await currentUser();
  if (!user) redirect("/login?next=/sell");
  let id: number;
  try {
    assertVerified(getDb(), user.id, "list an item");
    const size = str(f, "size");
    if (!SIZES.some((s) => s.value === size)) throw new AuctionError("Choose the item's size, so delivery can be priced.");
    const pickupCity = str(f, "pickup_city").trim();
    const pickupRegion = str(f, "pickup_region");
    if (!pickupCity) throw new AuctionError("Enter the city or town where the item will be collected.");
    if (!GHANA_REGIONS.includes(pickupRegion)) throw new AuctionError("Choose the region where the item will be collected.");
    const startingBidCents = parseMoney(str(f, "starting_bid"));
    const minIncrementCents = parseMoney(str(f, "min_increment"));
    if (Number.isNaN(startingBidCents)) throw new AuctionError("Enter a valid starting bid.");
    if (Number.isNaN(minIncrementCents)) throw new AuctionError("Enter a valid minimum increment.");

    // The browser sends the end time already converted to a UTC timestamp.
    const endsAt = Number(str(f, "ends_at_ms"));
    if (!Number.isFinite(endsAt) || endsAt <= 0) throw new AuctionError("Choose when the auction ends.");

    const category = CATEGORIES.includes(str(f, "category")) ? str(f, "category") : "Other";
    const condition = CONDITIONS.includes(str(f, "condition")) ? str(f, "condition") : "Used - Good";

    let imagePath: string | null = null;
    const file = f.get("image");
    if (file instanceof File && file.size > 0) {
      const ext = IMAGE_TYPES[file.type];
      if (!ext) throw new AuctionError("Photos must be JPG, PNG, WebP or GIF.");
      if (file.size > MAX_IMAGE) throw new AuctionError("Photos must be 5 MB or smaller.");
      const name = `${crypto.randomUUID()}${ext}`;
      const dir = uploadDir();
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, name), Buffer.from(await file.arrayBuffer()));
      imagePath = `/media/${name}`;
    }

    id = createAuction(getDb(), {
      sellerId: user.id,
      title: str(f, "title").slice(0, 120),
      description: str(f, "description").slice(0, 5000),
      category,
      condition,
      imagePath,
      size,
      pickupCity,
      pickupRegion,
      startingBidCents,
      minIncrementCents,
      endsAt,
    });
  } catch (e) {
    return fail(e);
  }
  revalidatePath("/");
  redirect(`/auctions/${id}`);
}

export async function bidAction(_: FormState, f: FormData): Promise<FormState> {
  const auctionId = Number(str(f, "auction_id"));
  const user = await currentUser();
  if (!user) redirect(`/login?next=/auctions/${auctionId}`);
  try {
    const amount = parseMoney(str(f, "amount"));
    assertVerified(db(), user.id, "bid");
    if (Number.isNaN(amount)) throw new AuctionError("Enter a valid bid amount.");
    recordDevice(getDb(), user.id, await deviceId(), await clientIp());
    placeBid(db(), auctionId, user.id, amount, Date.now(), { confirmBig: str(f, "confirm_big") === "1" });
  } catch (e) {
    if (e instanceof BigBidError) return { error: e.message, confirmBig: true };
    return fail(e);
  }
  revalidatePath(`/auctions/${auctionId}`);
  return { ok: "Your bid is in. You're the highest bidder." };
}

export async function cancelAuctionAction(f: FormData) {
  const user = await currentUser();
  const id = Number(str(f, "auction_id"));
  if (!user) redirect(`/login?next=/auctions/${id}`);
  try {
    cancelAuction(db(), id, user.id);
  } catch (e) {
    if (!(e instanceof AuctionError)) throw e;
  }
  revalidatePath("/");
  redirect(`/auctions/${id}`);
}

async function orderUser(f: FormData) {
  const user = await currentUser();
  const orderId = Number(str(f, "order_id"));
  if (!user) redirect(`/login?next=/orders/${orderId}`);
  return { user, orderId };
}

export async function shippingAction(_: FormState, f: FormData): Promise<FormState> {
  const { user, orderId } = await orderUser(f);
  try {
    setShippingAddress(db(), orderId, user.id, {
      name: str(f, "name"),
      phone: str(f, "phone"),
      line1: str(f, "line1"),
      line2: str(f, "line2"),
      city: str(f, "city"),
      region: str(f, "region"),
      postal: str(f, "postal"),
      country: str(f, "country"),
      lat: str(f, "lat") ? Number(str(f, "lat")) : null,
      lng: str(f, "lng") ? Number(str(f, "lng")) : null,
    });
  } catch (e) {
    return fail(e);
  }
  revalidatePath(`/orders/${orderId}`);
  return { ok: "Shipping address saved." };
}


export async function readyForCollectionAction(_: FormState, f: FormData): Promise<FormState> {
  const { user, orderId } = await orderUser(f);
  try {
    markReadyForCollection(db(), orderId, user.id);
  } catch (e) {
    return fail(e);
  }
  revalidatePath(`/orders/${orderId}`);
  return { ok: "Thanks. Bidwell will assign a delivery partner to collect it." };
}

export async function assignCourierAction(_: FormState, f: FormData): Promise<FormState> {
  const orderId = Number(str(f, "order_id"));
  try {
    await adminUser();
    assignCourier(db(), orderId, Number(str(f, "courier_id")), str(f, "tracking"));
  } catch (e) {
    return fail(e);
  }
  await moveMoney();
  revalidatePath(`/orders/${orderId}`);
  revalidatePath("/admin");
  return { ok: "Delivery partner assigned." };
}

export async function reviewDeliveryAction(_: FormState, f: FormData): Promise<FormState> {
  const orderId = Number(str(f, "order_id"));
  try {
    await adminUser();
    const approve = str(f, "decision") === "approve";
    if (str(f, "kind") === "attempts") reviewFailedAttempts(db(), orderId, approve, str(f, "note"));
    else reviewSignatureDelivery(db(), orderId, approve, str(f, "note"));
  } catch (e) {
    return fail(e);
  }
  await moveMoney();
  revalidatePath(`/orders/${orderId}`);
  revalidatePath("/admin");
  return { ok: "Decision saved." };
}

export async function declineOfferAction(_: FormState, f: FormData): Promise<FormState> {
  const { user, orderId } = await orderUser(f);
  try {
    declineSecondChance(db(), orderId, user.id);
  } catch (e) {
    return fail(e);
  }
  await moveMoney();
  revalidatePath(`/orders/${orderId}`);
  return { ok: "Offer declined. No strike." };
}

export async function acceptItemAction(_: FormState, f: FormData): Promise<FormState> {
  const { user, orderId } = await orderUser(f);
  try {
    acceptItem(db(), orderId, user.id);
  } catch (e) {
    return fail(e);
  }
  await moveMoney();
  revalidatePath(`/orders/${orderId}`);
  return { ok: "Thanks! The seller has been paid." };
}

/** The delivery partner confirms handover with the winner's code or signature. */
export async function partnerDeliverAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await currentUser();
  if (!user) redirect("/login?next=/deliveries");
  const orderId = Number(str(f, "order_id"));
  try {
    if (user.role !== "courier") throw new AuctionError("Only delivery partners can confirm deliveries.");
    const recipientName = str(f, "recipient");
    const photoPath = await saveProofPhoto(f.get("photo"), "Take a photo of the item being handed over.");
    if (str(f, "method") === "signature") {
      confirmDeliveryByPartner(db(), orderId, user.id, { method: "signature", signature: str(f, "signature"), recipientName, photoPath });
    } else {
      confirmDeliveryByPartner(db(), orderId, user.id, { method: "code", code: str(f, "code"), recipientName, photoPath });
    }
  } catch (e) {
    return fail(e);
  }
  await moveMoney();
  revalidatePath("/deliveries");
  return { ok: `Order #${orderId} marked as delivered.` };
}

/** The partner collects the item from the seller, with a photo. */
export async function pickupAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await currentUser();
  if (!user) redirect("/login?next=/deliveries");
  const orderId = Number(str(f, "order_id"));
  try {
    if (user.role !== "courier") throw new AuctionError("Only delivery partners can collect items.");
    const photoPath = await saveProofPhoto(f.get("photo"), "Take a photo of the item when you collect it.");
    confirmPickup(db(), orderId, user.id, photoPath);
  } catch (e) {
    return fail(e);
  }
  revalidatePath("/deliveries");
  return { ok: `Order #${orderId} collected. Deliver it to the winner next.` };
}

/** Bidwell has paid a rider what they're owed. */
export async function riderPaidAction(_: FormState, f: FormData): Promise<FormState> {
  let paid = 0;
  try {
    await adminUser();
    paid = markRiderPaid(getDb(), Number(str(f, "id")));
    if (!paid) throw new AuctionError("Nothing is owed to this rider.");
  } catch (e) {
    return fail(e);
  }
  await moveMoney();
  revalidatePath("/admin");
  return { ok: `Marked ${formatMoney(paid)} as paid.` };
}

/** The partner couldn't deliver: photo at the address, phone location and a note. */
export async function failedAttemptAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await currentUser();
  if (!user) redirect("/login?next=/deliveries");
  const orderId = Number(str(f, "order_id"));
  let n: number;
  try {
    if (user.role !== "courier") throw new AuctionError("Only delivery partners can record attempts.");
    const num = (k: string) => (str(f, k) === "" ? null : Number(str(f, k)));
    const photoPath = await saveProofPhoto(f.get("photo"));
    n = recordFailedAttempt(db(), orderId, user.id, {
      note: str(f, "note"),
      photoPath,
      lat: num("lat"),
      lng: num("lng"),
      accuracyM: num("accuracy"),
    });
  } catch (e) {
    return fail(e);
  }
  await moveMoney();
  revalidatePath("/deliveries");
  return {
    ok: n >= MAX_DELIVERY_ATTEMPTS
      ? `Attempt ${n} of ${MAX_DELIVERY_ATTEMPTS} recorded. Keep the item: Bidwell will check the attempts and tell you whether to return it.`
      : `Attempt ${n} of ${MAX_DELIVERY_ATTEMPTS} recorded.`,
  };
}

/** The partner hands an undeliverable item back to the seller. */
export async function returnToSellerAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await currentUser();
  if (!user) redirect("/login?next=/deliveries");
  const orderId = Number(str(f, "order_id"));
  try {
    if (user.role !== "courier") throw new AuctionError("Only delivery partners can confirm returns.");
    const recipientName = str(f, "recipient");
    const d = db();
    if (str(f, "method") === "signature") {
      confirmReturnToSeller(d, orderId, user.id, { method: "signature", signature: str(f, "signature"), recipientName });
    } else {
      confirmReturnToSeller(d, orderId, user.id, { method: "code", code: str(f, "code"), recipientName });
    }
    settleReturnedOrder(d, orderId);
  } catch (e) {
    return fail(e);
  }
  await moveMoney();
  revalidatePath("/deliveries");
  return { ok: `Order #${orderId} returned to the seller.` };
}

export async function adminConfirmDeliveryAction(_: FormState, f: FormData): Promise<FormState> {
  const orderId = Number(str(f, "order_id"));
  try {
    await adminUser();
    adminConfirmDelivery(db(), orderId, str(f, "note"));
  } catch (e) {
    return fail(e);
  }
  revalidatePath(`/orders/${orderId}`);
  return { ok: "Delivery confirmed." };
}

export async function partnerAdminAction(_: FormState, f: FormData): Promise<FormState> {
  try {
    await adminUser();
    if (str(f, "op") === "remove") removeDeliveryPartner(getDb(), Number(str(f, "id")));
    else addDeliveryPartner(getDb(), str(f, "email"), str(f, "company"), str(f, "insured") === "1");
  } catch (e) {
    return fail(e);
  }
  revalidatePath("/admin");
  return { ok: "Delivery partners updated." };
}

/* -------------------------------- Payments -------------------------------- */

async function baseUrl() {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, "");
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

export async function startPaymentAction(_: FormState, f: FormData): Promise<FormState> {
  const { user, orderId } = await orderUser(f);
  const provider = getProvider(str(f, "provider"));
  let url: string;
  try {
    if (!provider) throw new AuctionError("That payment method isn't available.");
    const p = createPayment(db(), orderId, user.id, provider.id, CURRENCY);
    const r = await provider.initialize({
      reference: p.reference,
      amountCents: p.amount_cents,
      currency: p.currency,
      email: p.buyer_email,
      callbackUrl: `${await baseUrl()}/api/payments/${provider.id}/callback`,
      metadata: { order_id: orderId },
    });
    url = r.redirectUrl;
  } catch (e) {
    if (e instanceof AuctionError) return { error: e.message };
    console.error(e);
    return { error: "We couldn't start the payment. Please try again in a moment." };
  }
  redirect(url);
}

export async function demoPayAction(f: FormData) {
  if (process.env.PAYMENTS_DEMO !== "1") throw new Error("Demo payments are off");
  const d = db();
  const p = getPayment(d, str(f, "reference"));
  if (!p) redirect("/");
  const { orderId, outcome } = applyPaymentResult(
    d,
    p.reference,
    { status: str(f, "result") === "fail" ? "failed" : "success", amountCents: p.amount_cents, currency: p.currency },
    "demo checkout"
  );
  redirect(`/orders/${orderId}?payment=${outcome}`);
}

/* --------------------------------- Disputes -------------------------------- */

export async function openDisputeAction(_: FormState, f: FormData): Promise<FormState> {
  const { user, orderId } = await orderUser(f);
  try {
    const reason = str(f, "reason");
    if (!DISPUTE_REASONS.includes(reason)) throw new AuctionError("Choose what went wrong.");
    const photos = await saveOptionalPhotos(f.getAll("photos"), MAX_DISPUTE_PHOTOS);
    openDispute(db(), orderId, user.id, reason, str(f, "details"), Date.now(), photos);
  } catch (e) {
    return fail(e);
  }
  await moveMoney();
  revalidatePath(`/orders/${orderId}`);
  return { ok: "Problem reported. The money stays with Bidwell until we've reviewed it." };
}

export async function respondDisputeAction(_: FormState, f: FormData): Promise<FormState> {
  const { user, orderId } = await orderUser(f);
  try {
    const photos = await saveOptionalPhotos(f.getAll("photos"), MAX_DISPUTE_PHOTOS);
    respondToDispute(db(), Number(str(f, "dispute_id")), user.id, str(f, "response"), Date.now(), photos);
  } catch (e) {
    return fail(e);
  }
  revalidatePath(`/orders/${orderId}`);
  return { ok: "Response sent to Bidwell." };
}

async function adminUser() {
  const user = await currentUser();
  if (!user?.isAdmin) throw new AuctionError("Only Bidwell admins can do that.");
  return user;
}

export async function resolveDisputeAction(_: FormState, f: FormData): Promise<FormState> {
  const orderId = Number(str(f, "order_id"));
  try {
    const admin = await adminUser();
    const outcome = str(f, "outcome") as Resolution;
    if (!["refund", "return", "release", "resume", "transit_damage"].includes(outcome)) throw new AuctionError("Choose a decision.");
    const courier = str(f, "courier_id") ? Number(str(f, "courier_id")) : undefined;
    if (outcome === "return" && !courier) throw new AuctionError("Choose the delivery partner who will collect the item.");
    const payer = (str(f, "return_paid_by") || "seller") as ReturnPaidBy;
    resolveDispute(db(), Number(str(f, "dispute_id")), admin.id, outcome, str(f, "note"), Date.now(), courier, payer);
  } catch (e) {
    return fail(e);
  }
  await moveMoney();
  revalidatePath(`/orders/${orderId}`);
  revalidatePath("/admin");
  return { ok: "Decision recorded." };
}

export async function adminMarkPaidAction(_: FormState, f: FormData): Promise<FormState> {
  const orderId = Number(str(f, "order_id"));
  try {
    await adminUser();
    markPaidOffline(db(), orderId, str(f, "note"));
  } catch (e) {
    return fail(e);
  }
  revalidatePath("/admin");
  revalidatePath(`/orders/${orderId}`);
  return { ok: "Payment recorded and held in escrow." };
}

export async function adminMoneyAction(_: FormState, f: FormData): Promise<FormState> {
  try {
    await adminUser();
    const id = Number(str(f, "id"));
    const op = str(f, "op");
    if (op === "retry_payout") retryPayout(getDb(), id);
    else if (op === "retry_refund") retryRefund(getDb(), id);
    else if (op === "refund_done") markRefundDoneManually(getDb(), id);
    else if (op === "clear_strikes") clearStrikes(getDb(), id);
    else if (op !== "run") throw new AuctionError("Unknown action.");
    db();
    await moveMoney();
  } catch (e) {
    return fail(e);
  }
  revalidatePath("/admin");
  return { ok: "Done." };
}

/* ---------------------------------- Payouts --------------------------------- */

/**
 * Saving payout details takes two steps: the details, then a code texted to the member's
 * verified phone. Someone who got into the account can't redirect payouts without the phone.
 */
export async function savePayoutAccountAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await currentUser();
  if (!user) redirect("/login?next=/account/payouts");
  const owner = String(user.id);
  try {
    const d = getDb();
    if (str(f, "code")) {
      const input = useCode<Parameters<typeof savePayoutAccount>[2]>(d, "payout", owner, str(f, "code"));
      if (!input) throw new AuctionError("Start again.");
      const had = !!getPayoutAccount(d, user.id);
      savePayoutAccount(d, user.id, input);
      await moveMoney();
      revalidatePath("/account/payouts");
      return { ok: had ? "Payout details changed. Payouts wait a day after a change, and we've texted you about it." : "Payout details saved. Released funds will be sent here." };
    }
    if (!user.phone || !user.phone_verified_at) throw new AuctionError("Confirm your phone number on the Verify page first. We text it a code to protect your payouts.");
    const [bankCode, bankName] = str(f, "bank").split("|");
    const method = str(f, "method") === "bank" ? "bank" : "mobile_money";
    const input = {
      method,
      bankCode: bankCode ?? "",
      bankName: bankName ?? "",
      accountNumber: str(f, "account_number"),
      accountName: str(f, "account_name"),
    } as const;
    // Check the details before texting a code.
    if (!/^\d{6,20}$/.test(input.accountNumber.replace(/[\s-]/g, ""))) throw new AuctionError("Enter a valid account or phone number (digits only).");
    if (!input.bankCode) throw new AuctionError(method === "bank" ? "Choose your bank." : "Choose your mobile money network.");
    if (!input.accountName.trim()) throw new AuctionError("Enter the name on the account.");
    const code = issueCode(d, "payout", owner, input);
    const r = await smsProvider().send(user.phone, `Your Bidwell code to change payout details is ${code}. If you didn't ask for this, someone may have your password: change it now.`);
    if (!r.ok) throw new AuctionError("We couldn't send the text. Try again in a minute.");
    return { ok: r.demoCode ? `Demo mode, no text was sent. The code is ${r.demoCode}.` : `We texted a code to your phone ending ${user.phone.slice(-3)}. Enter it to save.`, step: "code" };
  } catch (e) {
    const r = fail(e);
    return r && str(f, "code") ? { ...r, step: "code" } : r;
  }
}

// ---- Verification ----

export async function sendPhoneCodeAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await currentUser();
  if (!user) redirect("/login?next=/account/verify");
  try {
    const { phone, code } = startPhoneCheck(getDb(), user.id, str(f, "phone"));
    const sms = smsProvider();
    const r = await sms.send(phone, `Your Bidwell code is ${code}. It expires in 10 minutes. Never share it with anyone.`);
    if (!r.ok) {
      console.error("sms failed", sms.name, r.error);
      throw new AuctionError("We couldn't send the text. Check the number and try again in a minute.");
    }
    revalidatePath("/account/verify");
    return { ok: r.demoCode ? `Demo mode, no text was sent. Your code is ${r.demoCode}.` : `We texted a code to ${phone}.` };
  } catch (e) {
    return fail(e);
  }
}

export async function confirmPhoneAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await currentUser();
  if (!user) redirect("/login?next=/account/verify");
  try {
    const r = confirmPhoneCode(getDb(), user.id, str(f, "code"));
    if (!r.ok) return { error: r.error };
  } catch (e) {
    return fail(e);
  }
  revalidatePath("/account/verify");
  return { ok: "Phone number confirmed." };
}

export async function submitIdAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await currentUser();
  if (!user) redirect("/login?next=/account/verify");
  try {
    const details = { docType: str(f, "doc_type"), docNumber: str(f, "doc_number"), fullName: str(f, "full_name"), dateOfBirth: str(f, "dob") };
    const { needsBack } = validateIdDetails(getDb(), user.id, details);
    const frontPath = await saveKycPhoto(f.get("front"), "a photo of the front of your ID");
    const back = f.get("back");
    const backPath = needsBack || (back instanceof File && back.size > 0) ? await saveKycPhoto(back, "a photo of the back of your ID") : null;
    const selfiePath = await saveKycPhoto(f.get("selfie"), "a selfie holding your ID");
    submitIdCheck(getDb(), user.id, { ...details, frontPath, backPath, selfiePath });
  } catch (e) {
    return fail(e);
  }
  revalidatePath("/account/verify");
  revalidatePath("/admin");
  return { ok: "Thanks. Bidwell will check your ID, usually within one working day." };
}

export async function reviewIdAction(_: FormState, f: FormData): Promise<FormState> {
  try {
    const admin = await adminUser();
    const approve = str(f, "decision") === "approve";
    reviewIdCheck(getDb(), Number(str(f, "check_id")), admin.id, approve, str(f, "reason"));
  } catch (e) {
    return fail(e);
  }
  revalidatePath("/admin");
  return { ok: "Decision saved." };
}

export async function deliveryRatesAction(_: FormState, f: FormData): Promise<FormState> {
  try {
    await adminUser();
    const d = getDb();
    const updates: [ItemSize, DistanceBand, number][] = [];
    for (const s of SIZES)
      for (const b of BANDS) {
        const v = parseMoney(str(f, `rate_${s.value}_${b.value}`));
        if (Number.isNaN(v)) throw new AuctionError(`Enter a price for ${s.label.toLowerCase()} items, ${b.label.toLowerCase()}.`);
        updates.push([s.value, b.value, v]);
      }
    for (const [s, b, v] of updates) setDeliveryRate(d, s, b, v);
  } catch (e) {
    return fail(e);
  }
  revalidatePath("/admin");
  return { ok: "Delivery prices saved. New addresses use them; orders already priced keep their price." };
}
