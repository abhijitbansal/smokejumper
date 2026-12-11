export function Pricing() {
  return (
    <>
      <h1>Pricing</h1>
      <p>Pick the plan that fits your crew. Every plan includes offline notes.</p>
      <ul className="plans">
        <li>
          <h2>Starter</h2>
          <p>Free for one crew of up to three people.</p>
        </li>
        <li>
          <h2>Team</h2>
          <p>Unlimited sites and a weekly summary for the whole office.</p>
        </li>
      </ul>
      <section className="dark" aria-labelledby="enterprise-heading">
        <h2 id="enterprise-heading">Enterprise</h2>
        <p className="dim">Custom limits, single sign-on and a named contact for your account.</p>
        <p className="dim">Invoices, purchase orders and data residency in your own region.</p>
        <p>Talk to us when you outgrow Team.</p>
      </section>
    </>
  );
}
