import Link from "next/link";
import type { Auction } from "@/lib/auctions.ts";
import { formatMoney } from "@/lib/money.ts";
import { categoryEmoji } from "@/lib/format.ts";
import Countdown from "./Countdown.tsx";

export default function AuctionCard({ a }: { a: Auction }) {
  const price = a.current_bid_cents ?? a.starting_bid_cents;
  const endingSoon = a.status === "active" && a.ends_at - Date.now() < 3_600_000;
  return (
    <Link href={`/auctions/${a.id}`} className="card item">
      <div className="media">
        {a.image_path ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={a.image_path} alt="" className="thumb" />
        ) : (
          <div className="thumb empty">
            <span className="emoji" aria-hidden="true">{categoryEmoji(a.category)}</span>
            No photo yet
          </div>
        )}
        {a.status === "active" ? (
          <span className={`tag${endingSoon ? " soon" : ""}`}>
            ⏱ <Countdown endsAt={a.ends_at} />
          </span>
        ) : (
          <span className="tag done">{a.status === "ended" ? (a.winner_id ? "Sold" : "No bids") : "Cancelled"}</span>
        )}
        {a.status === "active" && a.bid_count >= 3 && <span className="hot">🔥 Hot</span>}
      </div>
      <div className="body">
        <div className="title">{a.title}</div>
        <div className="row small muted">
          <span className="pill">{a.condition}</span>
          <span className="meta-cat">{a.category}</span>
        </div>
        <div className="spread">
          <span className="price">{formatMoney(price)}</span>
          <span className="small muted">
            {a.bid_count === 0 ? "Starting bid" : `${a.bid_count} bid${a.bid_count === 1 ? "" : "s"}`}
          </span>
        </div>
      </div>
    </Link>
  );
}
