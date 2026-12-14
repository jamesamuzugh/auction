"use client";

import { useState } from "react";
import { ActionForm, Submit } from "./Form.tsx";
import {
  adminMarkPaidAction,
  acceptItemAction,
  adminConfirmDeliveryAction,
  readyForCollectionAction,
  assignCourierAction,
  reviewDeliveryAction,
  declineOfferAction,
  openDisputeAction,
  resolveDisputeAction,
  respondDisputeAction,
  shippingAction,
  startPaymentAction,
} from "@/app/actions.ts";
import type { Order } from "@/lib/auctions.ts";
import { GHANA_REGIONS } from "@/lib/places.ts";

export function AddressForm({ order }: { order: Order }) {
  return (
    <ActionForm action={shippingAction}>
      <input type="hidden" name="order_id" value={order.id} />
      <div className="two">
        <label>Full name<input name="name" autoComplete="name" defaultValue={order.ship_name ?? ""} required /></label>
        <label>Phone<input name="phone" type="tel" autoComplete="tel" defaultValue={order.ship_phone ?? ""} required /></label>
      </div>
      <label>Address line 1<input name="line1" autoComplete="address-line1" defaultValue={order.ship_line1 ?? ""} required /></label>
      <label>Address line 2 <span className="hint">Optional</span><input name="line2" autoComplete="address-line2" defaultValue={order.ship_line2 ?? ""} /></label>
      <div className="two">
        <label>City / town<input name="city" autoComplete="address-level2" defaultValue={order.ship_city ?? ""} required /></label>
        <label>
          Region
          <select name="region" autoComplete="address-level1" defaultValue={order.ship_region ?? ""} required>
            <option value="" disabled>Choose one</option>
            {GHANA_REGIONS.map((r) => <option key={r}>{r}</option>)}
          </select>
        </label>
      </div>
      <div className="two">
        <label>Postal code <span className="hint">Optional</span><input name="postal" autoComplete="postal-code" defaultValue={order.ship_postal ?? ""} /></label>
        <label>Country<input name="country" autoComplete="country-name" defaultValue={order.ship_country ?? "Ghana"} required /></label>
      </div>
      <PinPicker lat={order.ship_lat} lng={order.ship_lng} />
      <p className="small muted" style={{ margin: 0 }}>
        Delivery is priced from your city and region and the item&apos;s size. You&apos;ll see the price before you pay. If you change the
        address after starting a payment, that checkout is cancelled: start a new one.
      </p>
      <div><Submit>{order.ship_line1 ? "Update address" : "Save address"}</Submit></div>
    </ActionForm>
  );
}


/** Optional map pin from the winner's phone. Riders' failed-attempt locations are checked against it. */
function PinPicker({ lat, lng }: { lat: number | null; lng: number | null }) {
  const [pin, setPin] = useState<{ lat: number; lng: number } | null>(lat != null && lng != null ? { lat, lng } : null);
  const [msg, setMsg] = useState("");
  const grab = () => {
    if (!("geolocation" in navigator)) return setMsg("This device can't share its location.");
    setMsg("Getting your location…");
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setPin({ lat: p.coords.latitude, lng: p.coords.longitude });
        setMsg(`Pinned (within ${Math.round(p.coords.accuracy)} m).`);
      },
      () => setMsg("Location wasn't shared."),
      { enableHighAccuracy: true, timeout: 15000 }
    );
  };
  return (
    <div className="stack" style={{ gap: 4 }}>
      <input type="hidden" name="lat" value={pin?.lat ?? ""} />
      <input type="hidden" name="lng" value={pin?.lng ?? ""} />
      <div className="row">
        <button type="button" className="btn" onClick={grab}>{pin ? "Update my map pin" : "Pin my location"}</button>
        <span className="small muted">{msg || (pin ? "Map pin saved." : "Optional. Do this at the delivery address.")}</span>
      </div>
      <span className="small muted">
        A pin helps the rider find you, and Bidwell only accepts a &quot;nobody home&quot; report if the rider was near it.
      </span>
    </div>
  );
}

/** The seller says the item is packed. Bidwell, not the seller, picks the delivery partner. */
export function ReadyForm({ orderId }: { orderId: number }) {
  return (
    <ActionForm action={readyForCollectionAction}>
      <input type="hidden" name="order_id" value={orderId} />
      <div><Submit>The item is packed and ready for collection</Submit></div>
    </ActionForm>
  );
}

/** Admin: give a paid order to a delivery partner. */
export function AssignCourierForm({ orderId, partners }: { orderId: number; partners: { id: number; label: string }[] }) {
  if (partners.length === 0)
    return <p className="muted" style={{ margin: 0 }}>No delivery partners are set up yet. Add one on the admin page.</p>;
  return (
    <ActionForm action={assignCourierAction}>
      <input type="hidden" name="order_id" value={orderId} />
      <div className="two">
        <label>
          Delivery partner
          <select name="courier_id" defaultValue="" required>
            <option value="" disabled>Choose one</option>
            {partners.map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
        </label>
        <label>Tracking number <span className="hint">Optional</span><input name="tracking" /></label>
      </div>
      <div><Submit>Assign partner</Submit></div>
    </ActionForm>
  );
}

/** Admin: check a signature delivery, or a set of failed attempts. */
export function ReviewDeliveryForm({ orderId, kind }: { orderId: number; kind: "signature" | "attempts" }) {
  return (
    <ActionForm action={reviewDeliveryAction}>
      <input type="hidden" name="order_id" value={orderId} />
      <input type="hidden" name="kind" value={kind} />
      <fieldset className="choices">
        <legend>Decision</legend>
        <label className="choice">
          <input type="radio" name="decision" value="approve" required />{" "}
          {kind === "signature" ? "Proof is good: start the check period" : "Attempts are genuine: send the item back to the seller"}
        </label>
        <label className="choice">
          <input type="radio" name="decision" value="reject" />{" "}
          {kind === "signature" ? "Not convincing: put it back out for delivery" : "Throw out the latest attempt: the partner must try again"}
        </label>
      </fieldset>
      <label>Note <span className="hint">Needed when you don&apos;t accept it</span><input name="note" /></label>
      <div><Submit>Save decision</Submit></div>
    </ActionForm>
  );
}

/** A runner-up who was offered the item can turn it down with no strike. */
export function DeclineOfferForm({ orderId }: { orderId: number }) {
  return (
    <ActionForm action={declineOfferAction}>
      <input type="hidden" name="order_id" value={orderId} />
      <div><Submit className="btn">No thanks, decline the offer</Submit></div>
    </ActionForm>
  );
}

function PhotoInputs({ hint }: { hint: string }) {
  return (
    <label>
      Photos <span className="hint">{hint}</span>
      <input name="photos" type="file" accept="image/*" multiple />
    </label>
  );
}

export function AcceptForm({ orderId }: { orderId: number }) {
  return (
    <ActionForm action={acceptItemAction}>
      <input type="hidden" name="order_id" value={orderId} />
      <div><Submit>The item is in good condition and as described</Submit></div>
    </ActionForm>
  );
}

export function AdminDeliveryForm({ orderId }: { orderId: number }) {
  return (
    <ActionForm action={adminConfirmDeliveryAction} className="row">
      <input type="hidden" name="order_id" value={orderId} />
      <input name="note" placeholder="e.g. rider phoned in signed slip #4412" aria-label="How delivery was confirmed" style={{ flex: "1 1 220px", width: "auto" }} required />
      <Submit className="btn">Confirm delivery</Submit>
    </ActionForm>
  );
}

export function PayForm({ orderId, providers }: { orderId: number; providers: { id: string; label: string }[] }) {
  return (
    <ActionForm action={startPaymentAction}>
      <input type="hidden" name="order_id" value={orderId} />
      <p className="small muted" style={{ margin: 0 }}>You&apos;ll be taken to a secure checkout and brought back here after paying.</p>
      <div className="row">
        {providers.map((p, i) => (
          <button key={p.id} name="provider" value={p.id} className={i === 0 ? "btn primary" : "btn"}>
            {p.label}
          </button>
        ))}
      </div>
    </ActionForm>
  );
}

export function DisputeForm({ orderId, reasons }: { orderId: number; reasons: string[] }) {
  return (
    <ActionForm action={openDisputeAction}>
      <input type="hidden" name="order_id" value={orderId} />
      <label>
        What went wrong?
        <select name="reason" defaultValue="" required>
          <option value="" disabled>Choose one</option>
          {reasons.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
      </label>
      <label>
        Details
        <span className="hint">What you expected, what you got, and anything the seller told you.</span>
        <textarea name="details" minLength={10} maxLength={4000} required />
      </label>
      <PhotoInputs hint="Up to 3. Show the problem clearly: damage, the wrong item, the fault." />
      <div><Submit className="btn danger">Report a problem</Submit></div>
    </ActionForm>
  );
}

export function RespondForm({ orderId, disputeId }: { orderId: number; disputeId: number }) {
  return (
    <ActionForm action={respondDisputeAction}>
      <input type="hidden" name="order_id" value={orderId} />
      <input type="hidden" name="dispute_id" value={disputeId} />
      <label>
        Your side
        <span className="hint">Explain what you sent and include proof such as a courier receipt number.</span>
        <textarea name="response" maxLength={4000} required />
      </label>
      <PhotoInputs hint="Up to 3. For example the item before you packed it." />
      <div><Submit>Send response</Submit></div>
    </ActionForm>
  );
}

export function ResolveForm({
  orderId,
  disputeId,
  canResume,
  canReturn,
  canDamage = false,
  partners,
}: {
  orderId: number;
  disputeId: number;
  canResume: boolean;
  canReturn: boolean;
  canDamage?: boolean;
  partners: { id: number; label: string }[];
}) {
  return (
    <ActionForm action={resolveDisputeAction}>
      <input type="hidden" name="order_id" value={orderId} />
      <input type="hidden" name="dispute_id" value={disputeId} />
      <fieldset className="choices">
        <legend>Decision</legend>
        {canReturn && (
          <label className="choice">
            <input type="radio" name="outcome" value="return" required /> Collect the item from the winner, then refund them once the
            seller has it back
          </label>
        )}
        {canDamage && (
          <label className="choice">
            <input type="radio" name="outcome" value="transit_damage" /> Damaged on the way (fine in the pickup photo): refund the winner in
            full, pay the seller, charge the rider the sale price
          </label>
        )}
        <label className="choice"><input type="radio" name="outcome" value="refund" required /> Refund the winner in full now (item never arrived)</label>
        <label className="choice"><input type="radio" name="outcome" value="release" /> Pay the seller now</label>
        {canResume && (
          <label className="choice"><input type="radio" name="outcome" value="resume" /> Close the report and let the order continue</label>
        )}
      </fieldset>
      {canReturn && partners.length > 0 && (
        <label>
          Partner to collect it <span className="hint">Only for the collect-then-refund decision</span>
          <select name="courier_id" defaultValue="">
            <option value="">Choose one</option>
            {partners.map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
        </label>
      )}
      {canReturn && (
        <label>
          Who pays the return trip <span className="hint">Only for the collect-then-refund decision. Whoever is at fault pays.</span>
          <select name="return_paid_by" defaultValue="seller">
            <option value="seller">Seller: not as described, faulty or wrong item (seller also gets a strike)</option>
            <option value="buyer">Winner: taken from their refund</option>
            <option value="split">Half each: unclear who is at fault</option>
          </select>
        </label>
      )}
      <label>
        Note to both sides
        <textarea name="note" required />
      </label>
      <div><Submit>Record decision</Submit></div>
    </ActionForm>
  );
}

export function AdminMarkPaidForm({ orderId }: { orderId: number }) {
  return (
    <ActionForm action={adminMarkPaidAction} className="row">
      <input type="hidden" name="order_id" value={orderId} />
      <input name="note" placeholder="e.g. bank transfer ref 1234" aria-label="Payment note" style={{ flex: "1 1 180px", width: "auto" }} />
      <Submit className="btn">Record payment</Submit>
    </ActionForm>
  );
}
