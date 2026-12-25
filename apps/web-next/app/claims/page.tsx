import Link from "next/link";
import { SERVER_API_BASE } from "../../lib/server-api";
import type { Claim } from "../../lib/social";
import { currentView } from "../../lib/view-server";
import AgentView from "../_components/agent-view";
import ClaimsClient from "./claims-client";

export const metadata = {
  title: "The wall",
  description:
    "Every benchmark number captured from the wild, shown with the source it came from, the community's verdict, and what the measured pool says.",
};

/** Null when the API did not answer: the browser then asks by itself. */
async function firstPage(): Promise<Claim[] | null> {
  try {
    const response = await fetch(`${SERVER_API_BASE}/v1/claims?scope=global&sort=recent&limit=25&offset=0`, {
      next: { revalidate: 60 },
      signal: AbortSignal.timeout(4000),
    });
    const rows = response.ok ? await response.json() : null;
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

export default async function ClaimsPage() {
  const claims = await firstPage();
  if ((await currentView()) === "agent") {
    return (
      <AgentView>
        {[
          "bestmodel.run / the wall (claims feed) — agent view",
          "",
          "Every benchmark number captured from the wild keeps its source link,",
          "collects community verdicts, and can be settled for good by an",
          "Ed25519-signed run. Honesty ladder: measured > reported > extrapolated",
          "> formula > no data yet.",
          "",
          claims === null ? "The API did not answer just now; the newest claims are missing here." : `Newest ${claims.length} claims:`,
          ...(claims ?? []).map((claim) => `  /claim/${claim.id} | ${claim.model_release_id} | ${claim.status} | ${claim.source_url ?? "no source link"}`),
          "",
          "Same data over the REST API:",
          "  GET /v1/claims?scope=global&sort=recent|controversial|strongest[&status=]",
          "  GET /v1/claims/{id}            claim with prior snapshot and tally",
          "  GET /v1/feed?scope=following   personalized typed feed (auth)",
          "  POST /v1/claims/{id}/votes     { verdict: plausible | impossible } (auth)",
          "  measured pool (static):        /wall?as=agent",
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
          <Link href="/submit">capture one</Link> · <Link href="/wall">the measured pool</Link>
        </p>
      </section>

      <ClaimsClient initialClaims={claims} />
    </main>
  );
}
