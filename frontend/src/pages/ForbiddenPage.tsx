import "./ForbiddenPage.css";

export function ForbiddenPage({ publicKey }: { publicKey?: string | null }) {
  return (
    <main className="forbidden" aria-labelledby="forbidden-title">
      <h1 id="forbidden-title">403 — Maintainer access required</h1>
      {publicKey ? (
        <>
          <p>
            Connected wallet <code>{publicKey.slice(0, 6)}…{publicKey.slice(-4)}</code>
            {" "}doesn’t have maintainer access.
          </p>
          <p>
            On the dashboard, disconnect your wallet, select an authorised
            account in Freighter, then choose Connect Wallet.
          </p>
        </>
      ) : (
        <>
          <p>Wallet not connected</p>
          <p>Choose Connect Wallet on the dashboard and approve the connection in Freighter with a maintainer account.</p>
        </>
      )}
      <a href="/#/" className="btn btn-primary">Go to dashboard</a>
    </main>
  );
}
