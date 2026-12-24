import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { currentView } from "../lib/view-server";
import ViewToggle from "./_components/view-toggle";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "bestmodel.run", template: "%s — bestmodel.run" },
  description: "An honest compatibility engine for local AI, built from community pool measurements.",
  robots: { index: true, follow: true },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#0B0C0E" };

// Chrome: a mono masthead with 5 unified pillars (Search, Workflows, Hardware,
// Submit, API / Agents) and a statement footer with secondary links.
export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const view = await currentView();
  return (
    <html lang="en" data-view={view}>
      <body>
        <header className="site-nav masthead">
          <div className="mast-top">
            <Link className="brand" href="/">$ bestmodel.run</Link>
            <p className="mast-tag">verifiable SOTA workflows &amp; hardware compatibility engine</p>
            <ViewToggle view={view} />
          </div>
          <nav className="mast-index" aria-label="Primary navigation">
            <Link href="/">search</Link>
            <Link href="/wall">workflows</Link>
            <Link href="/hardware">hardware</Link>
            <Link href="/submit">submit</Link>
            <Link href="/cli">api / agents</Link>
          </nav>
        </header>
        {children}
        <footer className="statement">
          <p className="statement-line">
            $ bestmodel.run — measured &gt; reported &gt; extrapolated &gt; formula &gt; no data yet.
          </p>
          <p className="statement-note">
            Every number on this site declares its basis, hardware, and freshness.{" "}
            <Link href="/claims">claims</Link> · <Link href="/console">console</Link> ·{" "}
            <Link href="/track-record">track record</Link> · <Link href="/planejar">rig planner</Link> ·{" "}
            <Link href="/blog">blog</Link> · <Link href="/transparencia">transparency</Link>
          </p>
        </footer>
      </body>
    </html>
  );
}
