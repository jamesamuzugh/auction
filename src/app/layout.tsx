import type { Metadata } from "next";
import Link from "next/link";
import { Bricolage_Grotesque, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";
import { currentUser } from "@/lib/server.ts";
import { logoutAction } from "./actions.ts";
import { testMode } from "@/lib/config.ts";

export const metadata: Metadata = {
  title: "Bidwell · Auctions for pre-loved goods",
  description: "Bid on used items and have them shipped to your door.",
};

const display = Bricolage_Grotesque({ subsets: ["latin"], variable: "--font-bricolage", display: "swap" });
const body = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--font-jakarta", display: "swap" });

export const viewport = { themeColor: "#6c3cf0" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser();
  return (
    <html lang="en" className={`${display.variable} ${body.variable}`}>
      <body>
        {testMode() && (
          <div className="msg note" style={{ borderRadius: 0, textAlign: "center", margin: 0 }}>
            Test mode: payments are pretend and text-message codes show on screen. No real money moves.
          </div>
        )}
        <header className="site">
          <div className="container">
            <Link href="/" className="brand" aria-label="Bidwell home">
              <span className="mark" aria-hidden="true">⚡</span>
              <b>
                Bid<span>well</span>
              </b>
            </Link>
            <nav className="main">
              <Link href="/">Browse</Link>
              <Link href="/sell">Sell an item</Link>
              <Link href="/how-it-works">How it works</Link>
              {user ? (
                <>
                  {user.role === "courier" && <Link href="/deliveries">Deliveries</Link>}
                  {user.isAdmin && <Link href="/admin">Admin</Link>}
                  <Link href="/account">My account</Link>
                  <form action={logoutAction}>
                    <button className="btn link">Sign out</button>
                  </form>
                </>
              ) : (
                <>
                  <Link href="/login">Sign in</Link>
                  <Link href="/register" className="btn primary">
                    Join
                  </Link>
                </>
              )}
            </nav>
          </div>
        </header>
        <main className="container">{children}</main>
        <footer className="site">
          <div className="container">
            <div className="trust">
              <span>🔒 Payments held safely until delivery</span>
              <span>🪪 Every member is ID-checked</span>
              <span>🛵 Delivered by Bidwell partners</span>
            </div>
            <span>
              <Link href="/how-it-works">How it works</Link> · © {new Date().getFullYear()} Bidwell
            </span>
          </div>
        </footer>
      </body>
    </html>
  );
}
