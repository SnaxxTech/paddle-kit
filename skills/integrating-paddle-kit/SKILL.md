---
name: integrating-paddle-kit
description: Use when a SnaxxTech web app needs Paddle billing added, changed or checked (subscriptions, one-time purchases, credits, refunds, trials, paywalls, checkout, prices), or when a project mentions paddle-kit
---

# Integrating paddle-kit

**Copy a starter, then decide what only this app can answer.** The kit's `examples/` hold three complete setups: webhook route, hourly recovery, access gate, refunds, emails. Its test suite runs every file of them as written, on real Postgres. Keep that code. Your work is the decisions, the joins to this app, and the proof.

## 1. Get one version of the kit

```bash
REPO=https://github.com/SnaxxTech/paddle-kit
TAG=$(git ls-remote --tags --refs --sort=-v:refname $REPO | head -1 | sed 's|.*/||')
git clone -q --depth 1 --branch "$TAG" $REPO "${TMPDIR:-/tmp}/paddle-kit"  # starters and docs: the npm package has neither
npm i "github:SnaxxTech/paddle-kit#$TAG" @paddle/paddle-js  # paddle-js: the browser checkout
```

A **section** named below is a heading in that clone: `grep -rn '^#.*<name>' README.md docs/`.

The app already uses the kit: follow `UPGRADING.md` from its installed version, then compare its files with the starter.

## 2. Decide

Read the app first: auth and roles, database client, migrations, crons, any existing billing, and every place where the paid thing happens. Write the answers in the PR, or in your report when there is none. Ask the owner for the ones the code cannot answer.

| Decision | How to choose |
|---|---|
| Starter | A plan that renews: `subscription`. Bought once and kept: `unlock`. Used up: `credits`. |
| Who pays | The account that owns the thing: the team or workspace id when seats are shared, else the user id. That one id is the checkout's `userId` and the id that `canUse` checks. |
| What is gated | Each paid action, on the server, through `canUse` (for `credits`: through the spend, which fails on an empty balance); refuse with `402` and a message. Someone who has not paid can still sign in and out, recover a password, read their data and pay. |
| Free period | Who uses it free, and until when (a time with a timezone). Accounts that exist at launch count from the launch, not from sign-up. Someone who pays during it is charged at once: the catalog CLI makes prices with no trial of their own. |
| Failed renewal | The kit keeps access for 7 days (`pastDueGraceDays`). |
| Refunds | In the starters a full refund or a chargeback ends access at once (a subscription that was paid again since the refund is left alone: a first recovery replays old ones). A partial refund changes nothing by itself (`unlock` and `credits` record a review, and health is red until a person clears it with `resolveReview`). The owner confirms this or changes it. |

## 3. Join it to the app

Read `examples/README.md` and every file of the starter (the comments hold the reasons), then bring the files in. `vercel.json`, `lib/db.ts` and the migrations are merged with what the app has. On Vercel's Hobby plan make the hourly crons daily, or the deploy fails.

- **Database.** Wrap the app's own client with `paddle-kit/db` (section "Postgres clients"). Every entry of `MIGRATIONS` runs through the app's migration tool before the code that needs it deploys. On SQLite only `subscription` fits (section "SQLite"): `paddle-kit/fulfil` needs Postgres.
- **Products.** One key, three places: `products`, `PADDLE_PRICES` and `paddle.catalog.json`. `requiredCycles` names the cycles the app sells. The catalog's amounts equal the app's published prices, and a test compares them.
- **Credits the app already counts.** `grant`, `revoke` and `restore` write to that balance, so there is one balance.
- **Email** (`unlock`, `credits`). Paddle emails the buyer a receipt by itself, so `lib/email.ts` says what the app delivered. (In v0.9.3 it is still called `sendReceipt`.)
- **Two kinds of product.** One `billingFromEnv` holds both `lib/billing.ts` files, with one webhook route and one recovery route. `onAdjustment` runs the subscription starter's cancel and `fulfilment.onAdjustment`.
- **Checkout and portal.** The starters have neither. Section "Checkout created on the server": the account id comes from the session, the price from `products.checkoutPriceId`, and the browser opens the result with `openTransaction`. Section "Paddle.js events" shows `onEvent`. A subscription app also needs the portal link, to cancel or change a card, and refuses a checkout for an account whose subscription still runs, because Paddle would charge both. After `checkout.completed` the page polls the app's own state, because the webhook is what grants.
- **API key.** Every Paddle call you add has a permission: `transaction.write` (checkout), `customer_portal_session.write` (portal), `price.read` (displayed price). Put them on the key and in `readiness.permissions`, so that the doctor turns red when one is missing. The v0.9.3 starters list none of the three: there the doctor stays green while checkout fails.
- **Displayed price.** Section "Show the price from Paddle", cached the way the app caches (the example there needs Next.js Cache Components), with the app's amount as the fallback.
- **No billing variables** (CI, previews, local): `billing` is `null` and `problems` is empty. The build passes and the app serves its free experience.
- **Not Next.js.** Section "Other frameworks". The recovery route's `GET` also takes a Web `Request` and returns a `Response`.

### Free period

For `credits` the free part is the starting balance: skip this. Elsewhere the starter's gate knows only paid or not paid. Replace the last line of `canUse`:

```ts
if (await billing.hasAccess(accountId, feature)) return true;
const plan = planOf({ // from 'paddle-kit/plan'
  exempt: false, subscribed: false, trialDays: 14, now: Date.now(),
  startedAt: createdAt.getTime(), // when the account was made, read from the app's own table
  launchAt: config!.launchAt, // the later of the two starts the trial
});
return plan.kind === 'trial';
```

- Pass `requireLaunchAt: true` to `billingFromEnv`. Without `BILLING_LAUNCH_AT`, every account older than the trial is refused on day one.
- Free until launch with no trial: also allow while `Date.now() < launchAt`, because `trialDays: 0` is `expired` at once.
- `BILLING_ENFORCE` decides only what happens while `billing` is `null`; `0` does not open a working gate. Set it to `1` at launch, so that a host that loses all its variables refuses instead of giving everything away.

## 4. Prove it

**In the app's tests**, with signed events posted to the real routes. The clone's `tests/starters.test.ts`, `tests/helpers/sign.ts` and `tests/fixtures/` show how. All that fit the starter pass:

- paid is allowed; not paid, after the free period or with no credits left, is `402`;
- an account a year old is allowed on launch day;
- a full refund ends access or takes back the unused credits (for a subscription: one cancel call to Paddle, and none for a subscription this app never saw);
- the same event twice has one effect;
- with no billing variables the build passes and the webhook answers 404.

**In the sandbox**, section "Integration checklist", in order. The catalog CLI makes the prices, the webhook destination and the env file. An app that already has a Paddle catalog reads section "Moving an app that already has a catalog" first, or it gets a second destination that always fails. Call the recovery route once with `CRON_SECRET`: the doctor stays red until a recovery has completed. Done means that a test checkout changed the app's state, an immediate cancel changed it back, the wrong-secret drill gave 401, and `paddle-kit-doctor` ends `Result: OK`.

No Paddle access in this session: stop after the tests, and hand the sandbox steps over as not done. Live keys and the live catalog are the owner's step.

## 5. Hand off

Give the owner this list, each item done or not done:

- the default payment link, in the sandbox dashboard and in the live one. Checkout fails without it. There is one per Paddle account, so the other apps share it: look at its value before changing it. A live domain needs Paddle's website approval first;
- the variables on the host, not only in `.env.local`, then a redeploy; with a gate, `BILLING_ENFORCE=1`, and with a free period, `BILLING_LAUNCH_AT`;
- the app added to the scheduled `paddle-kit-doctor --apps` file, with a `staleHours` that fits its traffic;
- what nobody has verified: in this app, and in the kit itself (section "What we tested": no real renewal, partial refund or chargeback yet).

## When you change a hook

The starters follow these rules. A hook that you change or write follows them too.

- **All SnaxxTech apps share one Paddle account.** Every app receives every app's refunds, and the API key can change any app's customer. Before a call that changes a subscription, find it in this app's mirror.
- **`ctx.known === false`** is another app's refund, or a refund that arrived before its payment. For one-time sales, record it and change nothing (`paddle-kit/fulfil` does): returning early loses the second kind, and the payment is then granted. The `subscription` starter may skip it, because it only cancels what is in its mirror.
- **Hooks run at least once.** Write the order and the grant in one transaction, keyed on `transactionId`. Emails go through the outbox.
- **The browser can change an open checkout**, its items and custom data too (sandbox test, 2026-11-12; the v0.9.3 README still says it cannot). Grant by `tx.items`. Amounts differ by tax, discount and currency, so match price ids.
- **Renewals reach `onTransaction` too**, with a `subscriptionId`.
