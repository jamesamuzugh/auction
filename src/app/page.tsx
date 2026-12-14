import Link from "next/link";
import { db } from "@/lib/server.ts";
import { CATEGORIES, listAuctions } from "@/lib/auctions.ts";
import AuctionCard from "@/components/AuctionCard.tsx";
import { categoryEmoji } from "@/lib/format.ts";

export const dynamic = "force-dynamic";

type SP = Promise<{ q?: string; category?: string; sort?: string; view?: string }>;

export default async function Home({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const view = sp.view === "ended" ? "ended" : "active";
  const sort = sp.sort === "newest" || sp.sort === "price" ? sp.sort : "ending";
  const category = CATEGORIES.includes(sp.category ?? "") ? sp.category : undefined;
  const items = listAuctions(db(), {
    status: view,
    q: sp.q?.trim() || undefined,
    category,
    sort,
  });
  const qs = (v: string) => {
    const p = new URLSearchParams();
    if (sp.q) p.set("q", sp.q);
    if (sp.category) p.set("category", sp.category);
    if (v !== "active") p.set("view", v);
    const s = p.toString();
    return s ? `/?${s}` : "/";
  };

  const catHref = (c: string) => {
    const p = new URLSearchParams();
    if (sp.q) p.set("q", sp.q);
    if (c) p.set("category", c);
    if (sp.sort) p.set("sort", sp.sort);
    if (view !== "active") p.set("view", view);
    const s = p.toString();
    return s ? `/?${s}` : "/";
  };

  return (
    <>
      <section className="hero">
        <h1>
          Great finds, <span className="hl">second time</span> around
        </h1>
        <p className="muted">
          Bid on pre-loved items. When the timer runs out, the highest bid wins and the item ships to you.
        </p>
        <div className="badges">
          <span className="badge">🔒 Money held till it arrives</span>
          <span className="badge">🪪 Verified buyers and sellers</span>
          <span className="badge">🛵 Doorstep delivery</span>
        </div>
      </section>

      <form className="filters" action="/">
        <input name="q" placeholder="Search items" defaultValue={sp.q} aria-label="Search" />
        {category && <input type="hidden" name="category" value={category} />}
        <select name="sort" defaultValue={sort} aria-label="Sort">
          <option value="ending">Ending soonest</option>
          <option value="newest">Newly listed</option>
          <option value="price">Lowest price</option>
        </select>
        {view === "ended" && <input type="hidden" name="view" value="ended" />}
        <button className="btn">Search</button>
      </form>

      <nav className="chips" aria-label="Categories">
        <Link href={catHref("")} className={`chip${!category ? " on" : ""}`}>
          ✨ All
        </Link>
        {CATEGORIES.map((c) => (
          <Link key={c} href={catHref(c)} className={`chip${category === c ? " on" : ""}`}>
            {categoryEmoji(c)} {c}
          </Link>
        ))}
      </nav>

      <div className="tabs">
        <Link href={qs("active")} className={view === "active" ? "on" : ""}>
          <span className="live">Live auctions</span>
        </Link>
        <Link href={qs("ended")} className={view === "ended" ? "on" : ""}>
          Recently closed
        </Link>
      </div>

      {items.length === 0 ? (
        <div className="card empty-state">
          {view === "active" ? (
            <>
              <p>No live auctions match right now.</p>
              <Link href="/sell" className="btn primary">
                List something to sell
              </Link>
            </>
          ) : (
            <p>No closed auctions yet.</p>
          )}
        </div>
      ) : (
        <div className="grid">
          {items.map((a) => (
            <AuctionCard key={a.id} a={a} />
          ))}
        </div>
      )}
    </>
  );
}
