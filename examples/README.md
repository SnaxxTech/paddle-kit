# Starters

Copy one folder into a Next.js app (App Router) and set the environment variables (main README, "Environment
variables", plus `DATABASE_URL` and `CRON_SECRET`). Then run `migrate()` from `lib/migrate.ts` once before the first
deploy. `tests/starters.test.ts` runs every file here as written, on real Postgres.

| Folder | Sells | Files beyond the four pieces |
|---|---|---|
| `subscription/` | a plan (`pro`) | none |
| `unlock/` | a lifetime licence (`lifetime`) | `lib/fulfilment.ts`, `lib/email.ts`, outbox route |
| `credits/` | packs of 100 credits (`pack`) | `lib/fulfilment.ts`, `lib/email.ts`, `lib/credits.ts`, outbox route |

Defaults you may change:

- **postgres-js** in `lib/db.ts`: one pooled client on Node (Vercel); on Cloudflare Workers a client per query and per
  transaction (`fromPostgresJsPerCall`, chosen by itself), because a socket cannot cross requests there. Put Hyperdrive
  in front of Neon and set `DATABASE_URL` to its connection string. For pg or the Neon Pool use `fromPg`, for PGlite
  `fromPglite`.
- **The app's own email** goes out right after the payment commits (`lib/outbox.ts`); the outbox route is an **hourly**
  backstop. Paddle emails the receipt itself, so this one says what the app delivered.
- **Crons** (`vercel.json`): recovery and outbox, both hourly at minute 0, so they share one database wake-up. That
  needs Vercel Pro. **On the Hobby plan an hourly cron fails the deployment**: set both to once a day, for example
  `0 4 * * *`, which is still enough. Never more often than hourly on a free-tier database:
  on Neon's free plan a 5-minute cron uses about 182 CU-hours a month against 100 included, and the database is
  suspended until the next month (main README, "Free-tier databases").
- **`lib/email.ts`** only logs: put your email provider's call there, keyed on `item.id`.
- Imports are relative, so a folder works without a path alias.
