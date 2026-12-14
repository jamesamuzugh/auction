"use client";

import { useEffect, useRef, useState } from "react";
import { ActionForm, Submit } from "./Form.tsx";
import { failedAttemptAction, partnerDeliverAction, pickupAction, returnToSellerAction } from "@/app/actions.ts";

/** The partner collects the item from the seller and photographs it before leaving. */
export function PickupForm({ orderId }: { orderId: number }) {
  return (
    <ActionForm action={pickupAction}>
      <input type="hidden" name="order_id" value={orderId} />
      <label>
        Photo of the item at collection
        <span className="hint">Show the whole item clearly, out of the bag if you can. If it arrives damaged, this photo shows it was fine when you took it, or not.</span>
        <input name="photo" type="file" accept="image/*" capture="environment" required />
      </label>
      <div><Submit>Confirm collected from seller</Submit></div>
    </ActionForm>
  );
}

/** What a delivery partner fills in at the door: the winner's code, or their signature. */
export default function DeliverForm({
  orderId,
  codeLocked,
  mode = "deliver",
}: {
  orderId: number;
  codeLocked: boolean;
  mode?: "deliver" | "return";
}) {
  const who = mode === "deliver" ? "Winner" : "Seller";
  const [method, setMethod] = useState<"code" | "signature">(codeLocked ? "signature" : "code");
  const [signature, setSignature] = useState("");
  return (
    <ActionForm action={mode === "deliver" ? partnerDeliverAction : returnToSellerAction}>
      <input type="hidden" name="order_id" value={orderId} />
      <input type="hidden" name="method" value={method} />
      <fieldset className="choices">
        <legend>Proof of delivery</legend>
        <label className="choice">
          <input type="radio" checked={method === "code"} disabled={codeLocked} onChange={() => setMethod("code")} /> {who}&apos;s 6-digit {mode === "deliver" ? "delivery" : "return"} code
        </label>
        <label className="choice">
          <input type="radio" checked={method === "signature"} onChange={() => setMethod("signature")} /> Recipient&apos;s signature
        </label>
      </fieldset>
      {codeLocked && <div className="msg err">Too many wrong codes were entered. Take a signature instead.</div>}
      <label>
        Received by
        <input name="recipient" placeholder="Name of the person who took the parcel" required />
      </label>
      {method === "code" ? (
        <label>
          {mode === "deliver" ? "Delivery code" : "Return code"}
          <input name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}" placeholder="••••••" required className="code-input" />
        </label>
      ) : (
        <>
          <SignaturePad onChange={setSignature} />
          <input type="hidden" name="signature" value={signature} />
        </>
      )}
      {mode === "deliver" && (
        <label>
          Photo of the handover
          <span className="hint">
            The item with the person receiving it, so its condition at handover is on record.
            {method === "signature" ? " Bidwell checks signature deliveries before the seller is paid." : ""}
          </span>
          <input name="photo" type="file" accept="image/*" capture="environment" required />
        </label>
      )}
      <div><Submit>{mode === "deliver" ? "Confirm delivery" : "Confirm returned to seller"}</Submit></div>
    </ActionForm>
  );
}

/** Proof that the partner went to the address and couldn't deliver: photo, location, note. */
export function FailedAttemptForm({ orderId, attempt, max, gapText }: { orderId: number; attempt: number; max: number; gapText: string }) {
  const [loc, setLoc] = useState<{ lat: number; lng: number; acc: number } | null>(null);
  const [locMsg, setLocMsg] = useState("Getting your location…");
  useEffect(() => {
    if (!("geolocation" in navigator)) return setLocMsg("This phone can't share its location.");
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setLoc({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy });
        setLocMsg(`Location captured (within ${Math.round(p.coords.accuracy)} m).`);
      },
      () => setLocMsg("Location wasn't shared. Allow location access so the visit can be verified."),
      { enableHighAccuracy: true, timeout: 15000 }
    );
  }, []);
  return (
    <ActionForm action={failedAttemptAction}>
      <input type="hidden" name="order_id" value={orderId} />
      <input type="hidden" name="lat" value={loc?.lat ?? ""} />
      <input type="hidden" name="lng" value={loc?.lng ?? ""} />
      <input type="hidden" name="accuracy" value={loc?.acc ?? ""} />
      <p className="small muted" style={{ margin: 0 }}>
        Attempt {attempt} of {max}. You must be at the address with location turned on. Take a photo showing the gate, door or house
        number. Attempts must be at least {gapText} apart, and the winner is texted after each one. After the last one, keep the item
        until Bidwell tells you to return it.
      </p>
      <label>
        Photo at the address
        <input name="photo" type="file" accept="image/*" capture="environment" required />
      </label>
      <label>
        What happened?
        <input name="note" placeholder="e.g. Nobody home, called twice, no answer" required minLength={5} />
      </label>
      <div className={`small ${loc ? "" : "muted"}`}>{locMsg}</div>
      <div><Submit className="btn danger">{loc ? "Record failed attempt" : "Waiting for your location…"}</Submit></div>
    </ActionForm>
  );
}

function SignaturePad({ onChange }: { onChange: (dataUrl: string) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [empty, setEmpty] = useState(true);

  useEffect(() => {
    const c = ref.current!;
    const ratio = window.devicePixelRatio || 1;
    c.width = c.offsetWidth * ratio;
    c.height = c.offsetHeight * ratio;
    const ctx = c.getContext("2d")!;
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 2.2;
    ctx.lineCap = "round";
    ctx.strokeStyle = "#111";
  }, []);

  const pos = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as const;
  };
  const down = (e: React.PointerEvent) => {
    drawing.current = true;
    ref.current!.setPointerCapture(e.pointerId);
    const ctx = ref.current!.getContext("2d")!;
    ctx.beginPath();
    ctx.moveTo(...pos(e));
  };
  const move = (e: React.PointerEvent) => {
    if (!drawing.current) return;
    const ctx = ref.current!.getContext("2d")!;
    ctx.lineTo(...pos(e));
    ctx.stroke();
    if (empty) setEmpty(false);
  };
  const up = () => {
    if (!drawing.current) return;
    drawing.current = false;
    onChange(ref.current!.toDataURL("image/png"));
  };
  const clear = () => {
    const c = ref.current!;
    c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
    setEmpty(true);
    onChange("");
  };

  return (
    <div className="sigwrap">
      <div className="spread small"><strong>Signature</strong><button type="button" className="btn link" onClick={clear}>Clear</button></div>
      <canvas ref={ref} className="sigpad" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={up} aria-label="Sign here" />
      {empty && <div className="small muted">Ask the recipient to sign in the box.</div>}
    </div>
  );
}
