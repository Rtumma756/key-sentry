// Terms / refund / privacy placeholder (/terms).
//
// DRAFT ONLY — honestly labelled Beta draft, not legal advice, not
// yet approved by the owner or a lawyer. Paid checkout is not live,
// so nothing here is being sold under these terms today. The owner
// must approve final text (and the CAD vs USD decision) before any
// live charge. Do not present this page as final legal terms.

export default function TermsPage() {
  return (
    <div className="app">
      <p style={{ margin: "0 0 1rem 0" }}>
        <a href="/pricing">← Back to plans &amp; pricing</a>
      </p>
      <header className="app-header">
        <h1 style={{ margin: "0 0 0.5rem 0" }}>
          Terms, refunds &amp; privacy — draft
        </h1>
        <p style={{ margin: 0, color: "var(--muted)" }}>
          <strong>Beta draft, not legal advice.</strong> This page is a
          placeholder prepared for the owner&apos;s review. It is not
          final, not lawyer-approved, and paid checkout is not live —
          no payment can be taken today, so nothing is sold under
          these draft terms yet.
        </p>
      </header>

      <section aria-label="Draft terms" style={{ marginTop: "1.5rem" }}>
        <h2>Draft terms (for owner approval)</h2>
        <ul>
          <li>
            KeySentry is Beta software that scans code for leaked AI
            API keys. A score of 80 or higher is treated as a
            confirmed/billable headline leak, 50–79 needs human
            review, and under 50 is excluded. A score is a screening
            signal, not a guarantee that every leak is found or that
            every finding is a real credential.
          </li>
          <li>
            The free plan needs no account and no card. Paid plans,
            once live, would be monthly subscriptions billed through
            Stripe, with applicable tax calculated at checkout.
          </li>
          <li>
            <strong>Currency is not decided yet.</strong> Plan data
            currently records USD while earlier pricing copy said
            Canadian dollars. The owner must decide CAD vs USD and
            align plan data, pricing copy and Stripe Prices before
            live checkout; the final currency will be shown plainly
            before anyone pays.
          </li>
          <li>
            You are responsible for rotating or revoking any leaked
            key KeySentry reports. KeySentry does not validate keys
            against provider APIs.
          </li>
        </ul>
      </section>

      <section aria-label="Draft refund and cancellation policy" style={{ marginTop: "1.5rem" }}>
        <h2>Draft cancellation &amp; refund policy (for owner approval)</h2>
        <ul>
          <li>
            Once live, subscribers would cancel themselves any time
            through the Stripe customer portal (scaffolded at{" "}
            <code>/api/billing/portal</code>, gated off today);
            cancellation would stop future renewals and downgrade
            the workspace to Free when Stripe confirms it.
          </li>
          <li>
            Refund window and conditions are <strong>not decided</strong>{" "}
            — the owner must set them here before live charging. No
            refund promise is made by this draft.
          </li>
          <li>
            If a renewal payment fails, the plan would be marked
            past due while Stripe retries, and downgraded to Free if
            the subscription is ultimately cancelled.
          </li>
        </ul>
      </section>

      <section aria-label="Draft privacy notes" style={{ marginTop: "1.5rem" }}>
        <h2>Draft privacy notes (for owner approval)</h2>
        <ul>
          <li>
            Scanning runs client-side in your browser; pasted code is
            not sent to KeySentry servers for a scan.
          </li>
          <li>
            Fingerprints are one-way hashes of keys, shown masked
            (first 4 characters only). A full key is stored only if
            you explicitly choose to store it in the vault, encrypted
            at rest.
          </li>
          <li>
            Billing identity today is a signed per-browser workspace
            session cookie, not a sign-in account. Real accounts and
            a final privacy policy are still required before public
            live charging.
          </li>
        </ul>
        <p style={{ color: "var(--muted)" }}>
          Questions about this draft: contact the account owner. This
          page will be replaced with approved final terms before paid
          checkout opens.
        </p>
      </section>
    </div>
  );
}
