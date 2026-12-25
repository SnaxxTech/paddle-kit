// The three starters in examples/, run as written (since v0.9.0): every file of each, on a real Postgres database
// of its own through its own lib/db.ts (postgres-js), with signed webhooks into its routes. Only Paddle is faked
// (the readiness key check's GET /), so nothing leaves the machine.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadFixture } from './helpers/fixtures';
import { realPostgres } from './helpers/real-pg';
import { sign } from './helpers/sign';

const live = await realPostgres('starters suite (examples/)');
afterAll(async () => { await live?.stop(); });

const SECRET = 'pdl_ntfset_starter_secret';
const HEALTH = 'health_token_starter';
const CRON = 'cron_secret_starter';
const PERMISSIONS = ['notification.read', 'subscription.read', 'subscription.write', 'transaction.read', 'transaction.write', 'adjustment.read', 'price.read', 'product.read', 'customer_portal_session.write'];
let permissions = PERMISSIONS;

const paddleWrites: Array<{ method: string; path: string; body: unknown }> = [];
const canceledInPaddle = new Set<string>();
/** What Paddle's list endpoints return, for the recovery job. */
let inPaddle: Record<string, unknown[]> = {};
beforeEach(() => {
  inPaddle = {};
  permissions = PERMISSIONS;
  paddleWrites.length = 0;
  canceledInPaddle.clear();
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    const u = new URL(url);
    if (u.origin !== 'https://sandbox-api.paddle.com') throw new Error(`unexpected call ${url}`);
    if (u.pathname === '/') return Response.json({ data: { api: { environment: 'sandbox' }, caller: { permissions } } });
    const cancel = /^\/subscriptions\/(sub_[a-z0-9_]+)\/cancel$/.exec(u.pathname);
    if (cancel && init?.method === 'POST') {
      paddleWrites.push({ method: 'POST', path: u.pathname, body: JSON.parse(init.body ?? '{}') });
      // Like Paddle: a canceled subscription cannot be canceled again.
      if (canceledInPaddle.has(cancel[1]!)) return Response.json({ error: { code: 'subscription_locked', detail: 'canceled' } }, { status: 400 });
      canceledInPaddle.add(cancel[1]!);
      return Response.json({ data: { id: cancel[1], status: 'canceled' } });
    }
    const sub = /^\/subscriptions\/(sub_[a-z0-9_]+)$/.exec(u.pathname);
    if (sub && (init?.method ?? 'GET') === 'GET') return Response.json({ data: { id: sub[1], status: canceledInPaddle.has(sub[1]!) ? 'canceled' : 'active' } });
    const list = inPaddle[u.pathname];
    if (list && (init?.method ?? 'GET') === 'GET') return Response.json({ data: list, meta: { pagination: { has_more: false } } });
    throw new Error(`unexpected Paddle call ${init?.method ?? 'GET'} ${u.pathname}`);
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

async function boot(name: 'subscription' | 'unlock' | 'credits', prices: Record<string, string>) {
  const { default: postgres } = await import('postgres');
  const database = `st_${name}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = postgres(live!.url, { max: 1, onnotice: () => {} });
  await admin.unsafe(`CREATE DATABASE ${database}`);
  await admin.end();
  const env: Record<string, string> = {
    DATABASE_URL: live!.url.replace(/\/postgres$/, `/${database}`), PADDLE_ENV: 'sandbox', PADDLE_NOTIFICATION_WEBHOOK_SECRET: SECRET,
    PADDLE_API_KEY: 'pdl_sdbx_apikey_starter0000000000000000', PADDLE_PRICES: JSON.stringify(prices), PADDLE_HEALTH_TOKEN: HEALTH, CRON_SECRET: CRON, NEXT_PUBLIC_PADDLE_CLIENT_TOKEN: 'test_clienttoken000000000000',
  };
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  vi.resetModules();
  const load = (path: string) => import(`../examples/${name}/${path}`);
  await (await load('lib/migrate')).migrate();
  const webhook = await load('app/api/paddle/route');
  const send = async (event: unknown) => {
    const body = JSON.stringify(event);
    return webhook.POST(new Request('https://app.test/api/paddle', { method: 'POST', headers: { 'paddle-signature': sign(body, SECRET) }, body })) as Promise<Response>;
  };
  const health = async () => (await (await webhook.GET(new Request('https://app.test/api/paddle', { headers: { authorization: `Bearer ${HEALTH}` } }))).json()) as any;
  const cron = (route: string, auth = `Bearer ${CRON}`) => load(route).then((m) => m.GET(new Request('https://app.test/cron', { headers: { authorization: auth } })) as Promise<Response>);
  return { load, send, health, cron, problems: (await load('lib/billing')).problems as string[] };
}

const n = () => Math.random().toString(36).slice(2, 8);
function payment(o: { priceId: string; userId: string | null; quantity?: number }) {
  const base = loadFixture('transaction.completed');
  const id = `txn_${n()}`;
  return { ...base, event_id: `evt_${n()}`, occurred_at: new Date().toISOString(), data: { ...base.data, id, subscription_id: null,
    custom_data: o.userId ? { userId: o.userId } : null, items: [{ ...base.data.items[0], price: { ...base.data.items[0].price, id: o.priceId }, quantity: o.quantity ?? 1 }] } };
}
function refund(transactionId: string, status = 'approved') {
  const base = loadFixture('adjustment.created');
  return { ...base, event_id: `evt_${n()}`, event_type: 'adjustment.updated', occurred_at: new Date().toISOString(),
    data: { ...base.data, id: `adj_${transactionId}`, transaction_id: transactionId, action: 'refund', type: 'full', status, subscription_id: null, updated_at: new Date().toISOString() } };
}

describe.skipIf(!live)('starters, run as written', () => {
  // Checkout and the portal are calls to Paddle with this key: without the permission they fail for every buyer, so
  // health (and paddle-kit-doctor) must be red before one tries.
  it.each([
    ['subscription', { pro: 'pri_pro' }, ['transaction.write', 'customer_portal_session.write']],
    ['unlock', { lifetime: 'pri_life' }, ['transaction.write']],
    ['credits', { pack: 'pri_pack' }, ['transaction.write']],
  ] as const)('%s: health is red when the API key cannot open a checkout or the portal', async (name, prices, needed) => {
    permissions = PERMISSIONS.filter((p) => !(needed as readonly string[]).includes(p));
    const app = await boot(name, prices);
    expect(app.problems).toEqual([]);
    expect((await app.health()).checks.paddle_api_key).toEqual({ ok: false, detail: `missing permissions: ${needed.join(', ')}` });
  });

  it('subscription: a plan unlocks its feature; health is green; the cron routes refuse without the secret', async () => {
    const app = await boot('subscription', { pro: 'pri_pro' });
    expect(app.problems.join("; ")).toBe("");
    const base = loadFixture('subscription.created');
    const event = { ...base, event_id: `evt_${n()}`, occurred_at: new Date().toISOString(),
      data: { ...base.data, status: 'active', custom_data: { userId: 'u_sub' }, items: base.data.items.map((i: any) => ({ ...i, price: { ...i.price, id: 'pri_pro' } })) } };
    expect((await app.send(event)).status).toBe(200);
    const { canUse } = await app.load('lib/policy');
    expect(await canUse('u_sub', 'pro')).toBe(true);
    expect(await canUse('u_other', 'pro')).toBe(false);
    const h = await app.health();
    expect(h.checks.paddle_api_key.ok).toBe(true);
    expect(h.checks.migrations.ok).toBe(true);
    expect((await app.cron('app/api/cron/billing-recovery/route', 'Bearer wrong')).status).toBe(401);

    // A partial refund changes nothing; a full refund or a chargeback cancels the subscription at once (owner's rule).
    const adjust = (action: string, type: string | null) => {
      const b = loadFixture('adjustment.created');
      return { ...b, event_id: `evt_${n()}`, event_type: 'adjustment.updated', occurred_at: new Date().toISOString(),
        data: { ...b.data, id: `adj_${n()}`, subscription_id: event.data.id, transaction_id: `txn_${n()}`, action, type, status: 'approved', updated_at: new Date().toISOString() } };
    };
    expect((await app.send(adjust('refund', 'partial'))).status).toBe(200);
    expect(paddleWrites).toEqual([]);
    // Shared seller account: another app's customer is refunded in full. This app never mirrored that subscription
    // (ctx.known false), so it must never cancel it with the shared API key.
    const sibling = adjust('refund', 'full');
    sibling.data = { ...sibling.data, subscription_id: 'sub_01otherappcustomer' };
    expect((await app.send(sibling)).status).toBe(200);
    expect(paddleWrites).toEqual([]);
    expect((await app.send(adjust('chargeback', null))).status).toBe(200);
    expect(paddleWrites).toEqual([{ method: 'POST', path: `/subscriptions/${event.data.id}/cancel`, body: { effective_from: 'immediately' } }]);
    // Idempotent: a second revoking adjustment (or a replay) before the canceled webhook arrives must not fail.
    expect((await app.send(adjust('refund', 'full'))).status).toBe(200);
    expect(paddleWrites).toHaveLength(2);
    const canceled = { ...event, event_id: `evt_${n()}`, event_type: 'subscription.canceled', occurred_at: new Date(Date.now() + 1000).toISOString(),
      data: { ...event.data, status: 'canceled', updated_at: new Date(Date.now() + 1000).toISOString() } };
    expect((await app.send(canceled)).status).toBe(200);
    expect(await canUse('u_sub', 'pro')).toBe(false);
  });

  it('subscription: the first recovery on an empty database cancels a refunded subscription, unless it was paid again since', async () => {
    const app = await boot('subscription', { pro: 'pri_pro' });
    const day = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
    const base = loadFixture('subscription.created').data;
    const items = base.items.map((i: any) => ({ ...i, price: { ...i.price, id: 'pri_pro' } }));
    const sub = (id: string, status: string) => ({ ...base, id, status, items, custom_data: { userId: `u_${id}` }, updated_at: day(10),
      current_billing_period: { starts_at: day(10), ends_at: day(-20) } });
    const refunded = (id: string, daysAgo: number) => ({ ...loadFixture('adjustment.created').data, id: `adj_${id}`, transaction_id: `txn_${id}`, subscription_id: id,
      action: 'refund', type: 'full', status: 'approved', created_at: day(daysAgo), updated_at: day(daysAgo) });
    const paid = loadFixture('transaction.completed').data;
    const subs = [sub('sub_renewed', 'active'), sub('sub_refunded', 'active'), sub('sub_unpaid', 'past_due')];
    inPaddle = {
      '/subscriptions': subs,
      '/transactions': subs.map((x) => ({ ...paid, id: `txn_${x.id}`, subscription_id: x.id, items: [{ ...paid.items[0], price: { ...paid.items[0].price, id: 'pri_pro' } }], updated_at: day(300) })),
      // Refunded months ago and renewed since; refunded in the current period; refunded, then the renewal failed.
      '/adjustments': [refunded('sub_renewed', 200), refunded('sub_refunded', 3), refunded('sub_unpaid', 40)],
    };
    const res = await app.cron('app/api/cron/billing-recovery/route');
    expect(await res.json()).toMatchObject({ status: 'done', payments: { adjustments: { scanned: 3, applied: 3 } } });
    expect(paddleWrites.map((w) => w.path).sort()).toEqual(['/subscriptions/sub_refunded/cancel', '/subscriptions/sub_unpaid/cancel']);
    expect(await (await app.load('lib/policy')).canUse('u_sub_renewed', 'pro')).toBe(true);
  });

  it('unlock: payment unlocks once and sends its email during the webhook, a refund locks it, a second payment is a review', async () => {
    const app = await boot('unlock', { lifetime: 'pri_life' });
    expect(app.problems.join("; ")).toBe("");
    const { canUse } = await app.load('lib/policy');
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const paid = payment({ priceId: 'pri_life', userId: 'u1' });
    expect((await app.send(paid)).status).toBe(200);
    // Sent right after the payment committed, by the webhook itself: no cron needed, no extra database wake-up.
    expect(info).toHaveBeenCalledWith('paddle-kit delivery email', `${paid.data.id}:delivery`, 'u1');
    expect((await app.send({ ...paid, event_id: `evt_${n()}` })).status).toBe(200); // a replay: nothing more
    expect(info).toHaveBeenCalledTimes(1);
    expect(await canUse('u1')).toBe(true);
    // The outbox route stays the backstop (an item whose send failed): nothing is left for it here.
    expect((await app.cron('app/api/cron/outbox/route', 'Bearer wrong')).status).toBe(401);
    expect(await (await app.cron('app/api/cron/outbox/route')).json()).toEqual({ sent: 0, failed: 0, gaveUp: 0, lost: 0 });
    expect((await app.health()).checks).toMatchObject({ outbox: { ok: true }, reviews: { ok: true }, migrations: { ok: true } });

    const again = payment({ priceId: 'pri_life', userId: 'u1' }); // paid twice: declined, a person refunds it
    expect((await app.send(again)).status).toBe(200);
    expect((await app.health()).checks.reviews).toEqual({ ok: false, detail: '1 unresolved fulfilment review (declined:already_unlocked)' });

    expect((await app.send(refund(paid.data.id))).status).toBe(200);
    expect(await canUse('u1')).toBe(false);
    // Reported by review: buy A, refund A, buy B, reverse A's refund, refund B. A is valid again, so the unlock stays.
    const A = payment({ priceId: 'pri_life', userId: 'u4' });
    expect((await app.send(A)).status).toBe(200);
    expect((await app.send(refund(A.data.id))).status).toBe(200);
    expect(await canUse('u4')).toBe(false);
    const B = payment({ priceId: 'pri_life', userId: 'u4' });
    expect((await app.send(B)).status).toBe(200);
    expect(await canUse('u4')).toBe(true);
    expect((await app.send(refund(A.data.id, 'reversed'))).status).toBe(200);
    expect((await app.send(refund(B.data.id))).status).toBe(200);
    expect(await canUse('u4')).toBe(true);
  });

  it('credits: a 2-pack grants 200, spending is atomic, a refund takes back only what is left; an unmatched payment is a review', async () => {
    const app = await boot('credits', { pack: 'pri_pack' });
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    expect(app.problems.join("; ")).toBe("");
    const { creditsOf, spendCredits } = await app.load('lib/credits');
    const paid = payment({ priceId: 'pri_pack', userId: 'u2', quantity: 2 });
    expect((await app.send(paid)).status).toBe(200);
    expect(await creditsOf('u2')).toBe(200);
    expect(info).toHaveBeenCalledWith('paddle-kit delivery email', `${paid.data.id}:delivery`, 'u2');
    expect(await Promise.all([spendCredits('u2', 150), spendCredits('u2', 150)])).toEqual(expect.arrayContaining([true, false]));
    // A negative, fractional or huge amount is refused, never a top-up (review: -50 turned 100 into 150).
    for (const bad of [-50, 0, 1.5, Number.NaN, 2 ** 53]) expect(await spendCredits('u2', bad)).toBe(false);
    expect(await creditsOf('u2')).toBe(50);
    expect((await app.send(refund(paid.data.id))).status).toBe(200);
    expect(await creditsOf('u2')).toBe(0); // 50 were left: those are taken, the 150 spent stay spent
    expect(await (await app.cron('app/api/cron/outbox/route')).json()).toMatchObject({ sent: 0 }); // sent during the webhook
    // An email whose send fails during the webhook: the payment still applies, and the email waits for the backstop.
    // (drainOutbox records a failing handler itself; the starter's .catch is only for a database error during the send.)
    info.mockImplementationOnce(() => { throw new Error('email provider down'); });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const second = payment({ priceId: 'pri_pack', userId: 'u3' });
    expect((await app.send(second)).status).toBe(200);
    expect(await creditsOf('u3')).toBe(100);
    const { db } = await app.load('lib/db');
    expect((await db.query('SELECT attempts, sent_at FROM paddle_outbox WHERE id = $1', [`${second.data.id}:delivery`])).rows)
      .toEqual([{ attempts: 1, sent_at: null }]); // queued, retried by the hourly outbox route after its backoff
    expect((await app.send(payment({ priceId: 'pri_pack', userId: null }))).status).toBe(200);
    expect((await app.health()).checks.reviews).toEqual({ ok: false, detail: '1 unresolved fulfilment review (unfulfilled_payment)' });
  });
});

// Neon's free plan: 100 CU-hours per project per month, and a compute suspends 5 minutes after its last query. A cron
// every 5 minutes keeps it awake all month (about 182 CU-hours at 0.25 CU), so the database is suspended mid-month.
// Hourly costs about 15. Starters are copied as they are: none may schedule a cron more often than once an hour.
describe('starter crons fit a free-tier database', () => {
  it('every cron in examples/*/vercel.json runs at most once an hour', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const schedules = readdirSync('examples', { withFileTypes: true }).filter((d) => d.isDirectory())
      .flatMap((d) => (JSON.parse(readFileSync(`examples/${d.name}/vercel.json`, 'utf8')).crons as Array<{ path: string; schedule: string }>)
        .map((c) => ({ starter: d.name, ...c })));
    expect(schedules.length).toBeGreaterThan(0);
    const tooOften = schedules.filter((c) => !/^\d+$/.test(c.schedule.split(/\s+/)[0]!)); // minute must be one fixed number
    expect(tooOften).toEqual([]);
  });
});

describe('starters keep errors out of the platform log', () => {
  it('no starter prints a raw error object (it may carry a connection string or a provider key)', async () => {
    const { readFileSync, readdirSync } = await import('node:fs');
    const files = readdirSync('examples', { recursive: true }).map(String).filter((f) => f.endsWith('.ts'));
    const raw = files.filter((f) => /console\.(error|warn|log)\([^;]*\b(error|e|err)\)/.test(readFileSync(`examples/${f}`, 'utf8')));
    expect(raw).toEqual([]);
  });
});
