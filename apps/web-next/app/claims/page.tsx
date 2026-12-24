import Link from "next/link";
import type { Claim } from "../../lib/social";
import { currentView } from "../../lib/view-server";
import AgentView from "../_components/agent-view";
import ClaimsClient from "./claims-client";

export const metadata = {
  title: "Claims",
  description:
    "Every benchmark number captured from the wild, shown with the source it came from, the community's verdict, and what the measured pool says.",
};

const SERVER_API_BASE = (
  process.env.API_BASE_URL ||
  process.env.NEXT_PUBLIC_API_BASE ||
  "https://api.bestmodel.run"
).replace(/\/$/, "");

async function fetchInitialClaims(): Promise<Claim[]> {
  try {
    const res = await fetch(
      `${SERVER_API_BASE}/v1/claims?scope=global&sort=recent&limit=25&offset=0`,
      {
        headers: { Accept: "application/json" },
        next: { revalidate: 60 },
        signal: AbortSignal.timeout(4000),
      },
    );
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? (data as Claim[]) : [];
  } catch {
    return [];
  }
}

export default async function ClaimsPage() {
  const initialClaims = await fetchInitialClaims();

  if ((await currentView()) === "agent") {
    return (
      <AgentView>
        {[
          "bestmodel.run / claims feed — agent view",
          "",
          "Every benchmark number captured from the wild keeps its source link,",
          "collects community verdicts, and can be settled for good by an",
          "Ed25519-signed run. Honesty ladder: measured > reported > extrapolated",
          "> formula > no data yet.",
          "",
          `Server-rendered snapshot: ${initialClaims.length} recent claims loaded.`,
          "Agent surface, same data:",
          "  GET /v1/claims?scope=global&sort=recent|controversial|strongest[&status=]",
          "  GET /v1/claims/{id}            claim with prior snapshot and tally",
          "  GET /v1/feed?scope=following   personalized typed feed (auth)",
          "  POST /v1/claims/{id}/votes     { verdict: plausible | impossible } (auth)",
          "  measured pool & workflows:     /wall?as=agent",
          "",
          "Full contract: /llms.txt · capture flow: /submit?as=agent",
        ].join("\n")}
      </AgentView>
    );
  }
  return (
    <main>
      <section className="feed-head">
        <h1>Claims from the wild</h1>
        <p className="feed-frame">
          benchmark numbers captured from Reddit, X, GitHub and blog posts — each one keeps the
          link it came from, collects community verdicts, and can be settled by an
          Ed25519-signed run ·{" "}
          <Link href="/submit">capture one</Link> · <Link href="/wall">workflows &amp; pool</Link>
        </p>
      </section>

      <ClaimsClient initialClaims={initialClaims} />
    </main>
  );
}
