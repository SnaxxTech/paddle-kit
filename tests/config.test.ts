import { describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import { billingFromEnv, readBillingEnv, type ReadBillingEnvOptions } from '../src/config';
import { memoryStore } from '../src/memory';
import { sign } from './helpers/sign';
import { subscriptionEvent } from './helpers/fixtures';
import { PriceError, type FetchLike } from '../src/price';
import { resolveOwnership } from '../src/core/owns';

const SECRET = 'pdl_ntfset_DISTINCTIVE_secret_9f3a';
const OPTS: ReadBillingEnvOptions = { requiredPrices: ['team', 'pack'] };
const nested = { team: { monthly: 'pri_PRICE_team_m_77', yearly: 'pri_PRICE_team_y_78' }, pack: 'pri_PRICE_pack_79' };
const valid = {
  PADDLE_ENV: 'sandbox',
  PADDLE_NOTIFICATION_WEBHOOK_SECRET: SECRET,
  PADDLE_PRICES: JSON.stringify(nested),
  NEXT_PUBLIC_PADDLE_CLIENT_TOKEN: 'test_TOKEN_distinct_55',
  BILLING_LAUNCH_AT: '2026-10-20T00:00:00Z',
};
const problemsOf = (env: Record<string, string | undefined>, opts = OPTS) => readBillingEnv(env, opts).problems.join(' | ');

describe('readBillingEnv', () => {
  it('nothing watched set is silent', () => {
    expect(readBillingEnv({}, OPTS)).toEqual({ config: null, problems: [] });
    expect(readBillingEnv({ PADDLE_HEALTH_TOKEN: 'h', PADDLE_API_KEY: 'pdl_sdbx_apikey_x', UNRELATED: '1' }, OPTS)).toEqual({ config: null, problems: [] });
    expect(readBillingEnv({ PADDLE_ENV: '', PADDLE_PRICES: '' }, OPTS)).toEqual({ config: null, problems: [] });
  });

  it('a full valid environment is configured (nested and flat price maps)', () => {
    const r = readBillingEnv({ ...valid, BILLING_ENFORCE: '1', PADDLE_HEALTH_TOKEN: 'ht' }, OPTS);
    expect(r.problems).toEqual([]);
    expect(r.config).toEqual({
      environment: 'sandbox',
      webhookSecret: SECRET,
      webhookSecrets: [SECRET],
      prices: nested,
      clientToken: 'test_TOKEN_distinct_55',
      launchAt: Date.UTC(2026, 9, 20),
      enforce: true,
      healthToken: 'ht',
      owns: { priceIds: ['pri_PRICE_team_m_77', 'pri_PRICE_team_y_78', 'pri_PRICE_pack_79'] },
    });
  });

  it('owns lists every price id in PADDLE_PRICES (flat and nested), once each, ready for createBilling', () => {
    const prices = { team: { monthly: 'pri_a', yearly: 'pri_b' }, pack: 'pri_c', legacy: 'pri_a' };
    expect(readBillingEnv({ ...valid, PADDLE_PRICES: JSON.stringify(prices) }, OPTS).config?.owns).toEqual({ priceIds: ['pri_a', 'pri_b', 'pri_c'] });
  });

  it('an empty price map gives no owns (an empty list would ignore every event)', () => {
    expect(readBillingEnv({ ...valid, PADDLE_PRICES: '{}' }, { requiredPrices: [] }).config).not.toHaveProperty('owns');
  });

  it('defaults to sandbox, launchAt null and enforce false when optional variables are unset', () => {
    const { PADDLE_ENV: _e, BILLING_LAUNCH_AT: _l, ...rest } = valid;
    const { config, problems } = readBillingEnv(rest, OPTS);
    expect(problems).toEqual([]);
    expect(config).toMatchObject({ environment: 'sandbox', launchAt: null, enforce: false });
    expect(config).not.toHaveProperty('healthToken');
    expect(config).not.toHaveProperty('apiKey');
  });

  it('BILLING_ENFORCE is on only for exactly "1"', () => {
    for (const v of ['true', 'yes', '0', ' 1', '']) expect(readBillingEnv({ ...valid, BILLING_ENFORCE: v }, OPTS).config?.enforce).toBe(false);
  });

  it('production environment needs live_ token', () => {
    const live = { ...valid, PADDLE_ENV: 'production', NEXT_PUBLIC_PADDLE_CLIENT_TOKEN: 'live_abc' };
    expect(readBillingEnv(live, OPTS).config?.environment).toBe('production');
    expect(problemsOf({ ...live, NEXT_PUBLIC_PADDLE_CLIENT_TOKEN: 'test_abc' })).toContain('NEXT_PUBLIC_PADDLE_CLIENT_TOKEN');
  });

  it('a live client token without PADDLE_ENV=production is named', () => {
    const { config, problems } = readBillingEnv({ ...valid, NEXT_PUBLIC_PADDLE_CLIENT_TOKEN: 'live_abc' }, OPTS);
    expect(config).toBeNull();
    expect(problems.join(';')).toContain('NEXT_PUBLIC_PADDLE_CLIENT_TOKEN');
  });

  it('an invalid PADDLE_ENV is named', () => {
    const { config, problems } = readBillingEnv({ ...valid, PADDLE_ENV: 'prod' }, OPTS);
    expect(config).toBeNull();
    expect(problems.join(';')).toContain('PADDLE_ENV');
  });

  it('each missing variable is named when others are set', () => {
    const only = { PADDLE_ENV: 'sandbox' };
    const p = problemsOf(only);
    for (const name of ['PADDLE_NOTIFICATION_WEBHOOK_SECRET', 'PADDLE_PRICES', 'NEXT_PUBLIC_PADDLE_CLIENT_TOKEN']) expect(p).toContain(name);
    expect(p).not.toContain('BILLING_LAUNCH_AT');
    expect(readBillingEnv(only, OPTS).config).toBeNull();
  });

  it('only the unset secret is named when the rest is valid', () => {
    const { PADDLE_NOTIFICATION_WEBHOOK_SECRET: _s, ...rest } = valid;
    const { problems } = readBillingEnv(rest, OPTS);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('PADDLE_NOTIFICATION_WEBHOOK_SECRET');
  });

  describe('PADDLE_PRICES', () => {
    it('invalid JSON, non-object, array and empty-but-required are named', () => {
      for (const bad of ['not json', '"str"', '[]', 'null', '{}']) {
        const { config, problems } = readBillingEnv({ ...valid, PADDLE_PRICES: bad }, OPTS);
        expect(config).toBeNull();
        expect(problems.join(';')).toContain('PADDLE_PRICES');
      }
    });
    it('a missing required price is named', () => {
      const p = problemsOf({ ...valid, PADDLE_PRICES: JSON.stringify({ team: nested.team }) });
      expect(p).toContain('PADDLE_PRICES');
      expect(p).toContain('pack');
      expect(p).not.toContain('team');
    });
    it('empty ids and empty cycle maps are named', () => {
      expect(problemsOf({ ...valid, PADDLE_PRICES: JSON.stringify({ team: nested.team, pack: '' }) })).toContain('pack');
      expect(problemsOf({ ...valid, PADDLE_PRICES: JSON.stringify({ team: { monthly: '' }, pack: 'pri_x' }) })).toContain('team');
      expect(problemsOf({ ...valid, PADDLE_PRICES: JSON.stringify({ team: {}, pack: 'pri_x' }) })).toContain('team');
      expect(problemsOf({ ...valid, PADDLE_PRICES: JSON.stringify({ team: { monthly: 5 }, pack: 'pri_x' }) })).toContain('team');
    });
    it('extra, non-required entries are accepted when well-formed and rejected when not', () => {
      const withExtra = { ...nested, bonus: 'pri_bonus' };
      expect(readBillingEnv({ ...valid, PADDLE_PRICES: JSON.stringify(withExtra) }, OPTS).config?.prices).toEqual(withExtra);
      expect(problemsOf({ ...valid, PADDLE_PRICES: JSON.stringify({ ...nested, bonus: 3 }) })).toContain('PADDLE_PRICES');
    });
    it('with no required prices an empty map is fine', () => {
      expect(readBillingEnv({ ...valid, PADDLE_PRICES: '{}' }, { requiredPrices: [] }).config?.prices).toEqual({});
    });
  });

  describe('BILLING_LAUNCH_AT', () => {
    it('is parsed to epoch ms when it is ISO with a timezone', () => {
      expect(readBillingEnv({ ...valid, BILLING_LAUNCH_AT: '2026-10-20T02:00:00+02:00' }, OPTS).config?.launchAt).toBe(Date.UTC(2026, 9, 20));
    });
    it('a non-date, a date without time or timezone is named', () => {
      for (const bad of ['nope', '2026-10-20', '2026-10-20T00:00:00', '2026-13-45T00:00:00Z']) {
        const { config, problems } = readBillingEnv({ ...valid, BILLING_LAUNCH_AT: bad }, OPTS);
        expect(config, bad).toBeNull();
        expect(problems.join(';'), bad).toContain('BILLING_LAUNCH_AT');
      }
    });
    it('requireLaunchAt makes an unset value a problem', () => {
      const { BILLING_LAUNCH_AT: _l, ...rest } = valid;
      expect(problemsOf(rest, { ...OPTS, requireLaunchAt: true })).toContain('BILLING_LAUNCH_AT');
      expect(readBillingEnv(rest, { ...OPTS, requireLaunchAt: true }).config).toBeNull();
      expect(readBillingEnv(rest, OPTS).config?.launchAt).toBeNull();
    });
  });

  describe('PADDLE_API_KEY', () => {
    it('is passed through when its prefix matches the environment', () => {
      expect(readBillingEnv({ ...valid, PADDLE_API_KEY: 'pdl_sdbx_apikey_abc' }, OPTS).config?.apiKey).toBe('pdl_sdbx_apikey_abc');
      const live = { ...valid, PADDLE_ENV: 'production', NEXT_PUBLIC_PADDLE_CLIENT_TOKEN: 'live_t', PADDLE_API_KEY: 'pdl_live_apikey_abc' };
      expect(readBillingEnv(live, OPTS).config?.apiKey).toBe('pdl_live_apikey_abc');
    });
    it('a mismatched prefix is named', () => {
      const { config, problems } = readBillingEnv({ ...valid, PADDLE_API_KEY: 'pdl_live_apikey_abc' }, OPTS);
      expect(config).toBeNull();
      expect(problems.join(';')).toContain('PADDLE_API_KEY');
      expect(problemsOf({ ...valid, PADDLE_ENV: 'production', NEXT_PUBLIC_PADDLE_CLIENT_TOKEN: 'live_t', PADDLE_API_KEY: 'pdl_sdbx_apikey_abc' })).toContain('PADDLE_API_KEY');
    });
    it('alone does not make the environment "configured"', () => {
      expect(readBillingEnv({ PADDLE_API_KEY: 'pdl_live_apikey_abc' }, OPTS)).toEqual({ config: null, problems: [] });
    });
  });

  it('problem strings never contain any planted secret, token, key or price value', () => {
    const planted = {
      PADDLE_ENV: 'production',
      PADDLE_NOTIFICATION_WEBHOOK_SECRET: SECRET,
      PADDLE_PRICES: JSON.stringify({ team: { monthly: 'pri_PLANTED_m', yearly: 7 }, pack: 'pri_PLANTED_p', bonus: ['pri_PLANTED_arr'] }),
      NEXT_PUBLIC_PADDLE_CLIENT_TOKEN: 'wrongprefix_TOKEN_PLANTED',
      BILLING_LAUNCH_AT: 'PLANTED_not_a_date',
      PADDLE_API_KEY: 'wrongprefix_APIKEY_PLANTED',
      PADDLE_HEALTH_TOKEN: 'HEALTH_PLANTED',
    };
    const { config, problems } = readBillingEnv(planted, { ...OPTS, requireLaunchAt: true });
    expect(config).toBeNull();
    expect(problems.length).toBeGreaterThanOrEqual(5);
    const all = problems.join('\n');
    for (const [name, value] of Object.entries(planted)) if (name !== 'PADDLE_ENV') expect(all).not.toContain(value); // PADDLE_ENV's valid value is legitimately named in messages
    for (const frag of ['PLANTED', 'DISTINCTIVE', 'pri_']) expect(all).not.toContain(frag);
    // an unknown PADDLE_ENV value is not echoed either
    const bogus = readBillingEnv({ ...valid, PADDLE_ENV: 'bogus_ENV_VALUE_1' }, OPTS);
    expect(bogus.problems.join('\n')).toContain('PADDLE_ENV');
    expect(bogus.problems.join('\n')).not.toContain('bogus_ENV_VALUE_1');
  });

  it('invalid PADDLE_PRICES JSON never echoes any fragment of the value (parser messages quote it)', () => {
    for (const raw of ['{"team": PLANTED_FRAG_1', '{"team": "x", PLANTED_FRAG_2: 1}', 'PLANTED_FRAG_3 {']) {
      const { config, problems } = readBillingEnv({ ...valid, PADDLE_PRICES: raw }, OPTS);
      expect(config).toBeNull();
      expect(problems.join('\n')).toContain('PADDLE_PRICES');
      expect(problems.join('\n')).not.toContain('PLANTED_FRAG');
    }
  });

  it('a distinctive extra PADDLE_PRICES key is never echoed, even when its value is malformed', () => {
    const extra = { ...nested, EXTRA_KEY_PLANTED_88: ['pri_EXTRA_VAL_PLANTED'], other_PLANTED_KEY_2: 3 };
    const { config, problems } = readBillingEnv({ ...valid, PADDLE_PRICES: JSON.stringify(extra) }, OPTS);
    expect(config).toBeNull();
    expect(problems.join('\n')).toContain('PADDLE_PRICES');
    expect(problems.join('\n')).not.toContain('PLANTED');
    // a malformed REQUIRED entry may be named (the caller supplied the key), but never its value
    const req = readBillingEnv({ ...valid, PADDLE_PRICES: JSON.stringify({ ...nested, team: { monthly: 'pri_VAL_PLANTED_9', yearly: 4 } }) }, OPTS);
    expect(req.problems.join('\n')).toContain('team');
    expect(req.problems.join('\n')).not.toContain('PLANTED');
  });

  describe('requiredCycles', () => {
    const cycles = { ...OPTS, requiredCycles: ['monthly', 'yearly'] };
    it('passes when every nested required entry has every cycle; flat entries are exempt', () => {
      expect(readBillingEnv(valid, cycles).problems).toEqual([]);
    });
    it('names the required key and the missing cycle, never the price id', () => {
      const prices = { team: { monthly: 'pri_ONLY_MONTHLY_PLANTED' }, pack: 'pri_p' };
      const { config, problems } = readBillingEnv({ ...valid, PADDLE_PRICES: JSON.stringify(prices) }, cycles);
      expect(config).toBeNull();
      const all = problems.join('\n');
      expect(all).toContain('team');
      expect(all).toContain('yearly');
      expect(all).not.toContain('monthly"'); // the present cycle is not reported
      expect(all).not.toContain('PLANTED');
    });
    it('only enforced for requiredPrices, not for extra entries; absent option enforces nothing', () => {
      const prices = { ...nested, bonus: { monthly: 'pri_b' } };
      expect(readBillingEnv({ ...valid, PADDLE_PRICES: JSON.stringify(prices) }, cycles).problems).toEqual([]);
      const thin = { team: { monthly: 'pri_t' }, pack: 'pri_p' };
      expect(readBillingEnv({ ...valid, PADDLE_PRICES: JSON.stringify(thin) }, OPTS).problems).toEqual([]);
    });
  });

  it('whitespace-only ids and secret are problems', () => {
    expect(problemsOf({ ...valid, PADDLE_NOTIFICATION_WEBHOOK_SECRET: '   ' })).toContain('PADDLE_NOTIFICATION_WEBHOOK_SECRET');
    expect(readBillingEnv({ ...valid, PADDLE_NOTIFICATION_WEBHOOK_SECRET: '\t\n ' }, OPTS).config).toBeNull();
    expect(problemsOf({ ...valid, PADDLE_PRICES: JSON.stringify({ ...nested, pack: '  ' }) })).toContain('pack');
    expect(problemsOf({ ...valid, PADDLE_PRICES: JSON.stringify({ ...nested, team: { monthly: ' ', yearly: 'pri_y' } }) })).toContain('team');
  });

  it('leading or trailing whitespace in the secret, a price id or the client token is a problem, never echoed', () => {
    const cases: Record<string, Record<string, string>> = {
      PADDLE_NOTIFICATION_WEBHOOK_SECRET: { PADDLE_NOTIFICATION_WEBHOOK_SECRET: SECRET + '\n' },
      NEXT_PUBLIC_PADDLE_CLIENT_TOKEN: { NEXT_PUBLIC_PADDLE_CLIENT_TOKEN: ' test_TOKEN_distinct_55' },
      'PADDLE_PRICES flat': { PADDLE_PRICES: JSON.stringify({ ...nested, pack: 'pri_PRICE_pack_79 ' }) },
      'PADDLE_PRICES nested': { PADDLE_PRICES: JSON.stringify({ ...nested, team: { monthly: ' pri_PRICE_team_m_77', yearly: 'pri_y' } }) },
    };
    for (const [name, over] of Object.entries(cases)) {
      const { config, problems } = readBillingEnv({ ...valid, ...over }, OPTS);
      expect(config, name).toBeNull();
      expect(problems.length, name).toBeGreaterThan(0);
      const all = problems.join('\n');
      expect(all, name).toContain(name.split(' ')[0]);
      for (const frag of ['DISTINCTIVE', 'TOKEN_distinct', 'PRICE_']) expect(all, name).not.toContain(frag);
    }
  });

  it('PADDLE_HEALTH_TOKEN with leading or trailing whitespace is a problem, never echoed', () => {
    const r = readBillingEnv({ ...valid, PADDLE_HEALTH_TOKEN: ' ht_DISTINCT_42\n' }, OPTS);
    expect(r.config).toBeNull();
    expect(r.problems).toEqual(['PADDLE_HEALTH_TOKEN has leading or trailing whitespace']);
    expect(r.problems.join(' ')).not.toContain('ht_DISTINCT_42');
  });

  it('an invalid PADDLE_ENV does not also produce a client-token or api-key mismatch', () => {
    const { problems } = readBillingEnv({ ...valid, PADDLE_ENV: 'prod', NEXT_PUBLIC_PADDLE_CLIENT_TOKEN: 'live_t', PADDLE_API_KEY: 'pdl_live_k' }, OPTS);
    expect(problems).toEqual(['PADDLE_ENV must be "sandbox" or "production"']);
  });

  describe('several webhook secrets (rotation)', () => {
    it('comma-separated: webhookSecrets lists each, webhookSecret is the first', () => {
      const r = readBillingEnv({ ...valid, PADDLE_NOTIFICATION_WEBHOOK_SECRET: `pdl_ntfset_old,${SECRET}` }, OPTS);
      expect(r.problems).toEqual([]);
      expect([r.config?.webhookSecret, r.config?.webhookSecrets]).toEqual(['pdl_ntfset_old', ['pdl_ntfset_old', SECRET]]);
    });
    it('an empty entry or a space around a comma is a problem, never echoed', () => {
      for (const v of [`${SECRET},`, `,${SECRET}`, `a,,${SECRET}`]) expect(problemsOf({ ...valid, PADDLE_NOTIFICATION_WEBHOOK_SECRET: v })).toBe('PADDLE_NOTIFICATION_WEBHOOK_SECRET has an empty entry between commas');
      const p = problemsOf({ ...valid, PADDLE_NOTIFICATION_WEBHOOK_SECRET: `pdl_ntfset_old, ${SECRET}` });
      expect(p).toBe('PADDLE_NOTIFICATION_WEBHOOK_SECRET has leading or trailing whitespace');
      expect(p).not.toContain(SECRET);
    });
  });

  describe('resolvePrices (since v0.7.0)', () => {
    const KEY = 'pdl_sdbx_apikey_SECRET_VALUE';
    const noPrices = { ...valid, PADDLE_PRICES: undefined, PADDLE_API_KEY: KEY };
    const product = (app: string) => ({ id: `pro_${app}`, status: 'active', custom_data: { paddle_kit: app } });
    const price = (id: string, label: string, app = 'demo') => ({
      id, status: 'active', name: label, billing_cycle: null, unit_price: { amount: '1500', currency_code: 'USD' }, custom_data: { paddle_kit_price: label }, product: product(app),
    });
    const listing = (data: unknown[]) => {
      const calls: string[] = [];
      const fetch: FetchLike = async (url) => (calls.push(url), { ok: true, status: 200, json: async () => ({ data, meta: { pagination: { has_more: false } } }) });
      return { fetch, calls };
    };
    const resolveOpts = (fetch: FetchLike) => ({ ...OPTS, resolvePrices: { app: 'demo', fetch } });

    it('without the option the types are unchanged: the README pattern config.owns!.priceIds still compiles (tsc runs on tests)', () => {
      const { config } = readBillingEnv(valid, OPTS);
      expect([...config!.owns!.priceIds, 'pri_legacy']).toHaveLength(4);
    });

    it('PADDLE_PRICES may be unset; PADDLE_API_KEY is then required', () => {
      const { fetch } = listing([]);
      expect(readBillingEnv(noPrices, resolveOpts(fetch)).problems).toEqual([]);
      expect(problemsOf({ ...noPrices, PADDLE_API_KEY: undefined }, resolveOpts(fetch))).toBe('PADDLE_API_KEY is missing (needed to find the prices in Paddle while PADDLE_PRICES is unset)');
      expect(problemsOf(noPrices)).toContain('PADDLE_PRICES is missing'); // without the option nothing changes
    });

    it('resolvePrices() finds the map by label (other apps and unlabelled prices ignored); owns resolves to its ids', async () => {
      const api = listing([
        price('pri_tm', 'team-monthly'), price('pri_ty', 'team-yearly'), price('pri_pk', 'pack-once'),
        price('pri_other', 'team-monthly', 'other-app'), { ...price('pri_nolabel', 'x'), custom_data: null },
      ]);
      const { config } = readBillingEnv(noPrices, resolveOpts(api.fetch));
      expect(config!.prices).toEqual({});
      expect(await config!.resolvePrices!()).toEqual({ pack: 'pri_pk', team: { monthly: 'pri_tm', yearly: 'pri_ty' } });
      expect(api.calls).toEqual(['https://sandbox-api.paddle.com/prices?status=active&include=product&per_page=200']);
      const owns = await resolveOwnership(config!.owns);
      expect(owns!({ kind: 'transaction', items: [{ priceId: 'pri_pk', productId: null, quantity: 1 }], customData: null })).toBe(true);
      expect(owns!({ kind: 'transaction', items: [{ priceId: 'pri_other', productId: null, quantity: 1 }], customData: null })).toBe(false);
    });

    it('a found map is kept (one lookup for many calls); a failure is not kept, so the next call asks again', async () => {
      let fail = true;
      const calls: string[] = [];
      const fetch: FetchLike = async (url) => {
        calls.push(url);
        if (fail) return { ok: false, status: 503, json: async () => ({ error: { code: 'unavailable', detail: 'down' } }) };
        return { ok: true, status: 200, json: async () => ({ data: [price('pri_tm', 'team-monthly'), price('pri_pk', 'pack-once')], meta: { pagination: { has_more: false } } }) };
      };
      const { config } = readBillingEnv(noPrices, resolveOpts(fetch));
      await expect(config!.resolvePrices!()).rejects.toMatchObject({ code: 'http', status: 503 });
      fail = false;
      await Promise.all([config!.resolvePrices!(), config!.resolvePrices!(), resolveOwnership(config!.owns)]);
      expect(calls).toHaveLength(2);
    });

    it('cacheSeconds bounds how long a found map is kept', async () => {
      vi.useFakeTimers();
      try {
        const api = listing([price('pri_tm', 'team-monthly'), price('pri_pk', 'pack-once')]);
        const { config } = readBillingEnv(noPrices, { ...OPTS, resolvePrices: { app: 'demo', fetch: api.fetch, cacheSeconds: 60 } });
        await config!.resolvePrices!();
        vi.advanceTimersByTime(59_000);
        await config!.resolvePrices!();
        vi.advanceTimersByTime(2_000);
        await config!.resolvePrices!();
        expect(api.calls).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a missing required price or cycle throws not_found; owns then fails (never "owns everything")', async () => {
      const api = listing([price('pri_tm', 'team-monthly')]);
      const { config } = readBillingEnv(noPrices, { ...resolveOpts(api.fetch), requiredCycles: ['monthly', 'yearly'] });
      const err = await config!.resolvePrices!().catch((e) => e);
      expect(err).toBeInstanceOf(PriceError);
      expect([err.code, err.message]).toEqual(['not_found', 'app "demo" has no active price labelled "team-yearly" in Paddle']);
      await expect(resolveOwnership(config!.owns)).rejects.toBeInstanceOf(PriceError);
      const none = readBillingEnv(noPrices, resolveOpts(listing([]).fetch)).config!;
      await expect(none.resolvePrices!()).rejects.toThrow('app "demo" has no active price labelled "team-…" in Paddle (run paddle-kit-catalog)');
    });

    it('a set PADDLE_PRICES is the override: no request, the static owns, resolvePrices() returns it', async () => {
      const api = listing([price('pri_tm', 'team-monthly')]);
      const { config } = readBillingEnv({ ...valid, PADDLE_API_KEY: KEY }, resolveOpts(api.fetch));
      expect(config!.prices).toEqual(nested);
      expect(config!.owns).toEqual({ priceIds: ['pri_PRICE_team_m_77', 'pri_PRICE_team_y_78', 'pri_PRICE_pack_79'] });
      expect(await config!.resolvePrices!()).toEqual(nested);
      expect(api.calls).toEqual([]);
    });
  });

  describe('billingFromEnv (one-call setup, since v0.7.0)', () => {
    it('billing off and misconfigured give billing: null, never a throw (safe at module scope in a build)', () => {
      expect(billingFromEnv({}, { ...OPTS, store: memoryStore() })).toEqual({ billing: null, config: null, problems: [], enforce: false });
      const bad = billingFromEnv({ PADDLE_ENV: 'sandbox' }, { ...OPTS, store: memoryStore() });
      expect(bad.billing).toBeNull();
      expect(bad.problems.length).toBeGreaterThan(0);
      expect(bad.enforce).toBe(false);
    });

    it('a broken env with BILLING_ENFORCE=1 still says enforce: true, so the app refuses paid operations (v0.8.0)', () => {
      const broken = billingFromEnv({ ...valid, BILLING_ENFORCE: '1', PADDLE_PRICES: 'not json' }, { ...OPTS, store: memoryStore() });
      expect([broken.billing, broken.config, broken.enforce]).toEqual([null, null, true]);
      expect(billingFromEnv({ ...valid, BILLING_ENFORCE: '1' }, { ...OPTS, store: memoryStore() }).enforce).toBe(true);
    });

    // The gate of every starter is `if (!billing) return !enforce`: a broken env with enforce false gives paid features away.
    const live = { ...valid, PADDLE_ENV: 'production', NEXT_PUBLIC_PADDLE_CLIENT_TOKEN: 'live_TOKEN_distinct_55' };
    it.each([
      ['a capital letter', { ...live, PADDLE_ENV: 'Production' }],
      ['a short form', { ...live, PADDLE_ENV: 'prod' }],
      ['another word', { ...live, PADDLE_ENV: 'live' }],
      ['a trailing space', { ...live, PADDLE_ENV: 'production ' }],
      ['a typo and nothing else set', { PADDLE_ENV: 'prodution' }],
      ['unset, with a live client token', { ...live, PADDLE_ENV: undefined }],
      ['unset, with a live API key', { ...valid, PADDLE_ENV: undefined, PADDLE_API_KEY: 'pdl_live_apikey_x' }],
      ['sandbox, with a live client token', { ...live, PADDLE_ENV: 'sandbox' }],
    ])('a PADDLE_ENV that breaks billing never makes paid features free: %s', (_, env) => {
      const r = billingFromEnv(env, { ...OPTS, store: memoryStore() });
      expect([r.billing, r.enforce]).toEqual([null, true]);
      expect(r.problems.join()).toMatch(/PADDLE_ENV/);
      expect(billingFromEnv({ ...env, BILLING_ENFORCE: '0' }, { ...OPTS, store: memoryStore() }).enforce).toBe(false); // the owner's explicit opt-out
    });

    it.each([
      ['nothing set (a build, a fresh clone)', {}],
      ['a live API key and nothing else (scripts)', { PADDLE_API_KEY: 'pdl_live_apikey_x' }],
      ['a broken sandbox', { ...valid, PADDLE_PRICES: 'not json' }],
      ['a broken sandbox without PADDLE_ENV', { ...valid, PADDLE_ENV: undefined, PADDLE_PRICES: 'not json' }],
    ])('enforcement stays off outside production: %s', (_, env) => {
      expect(billingFromEnv(env, { ...OPTS, store: memoryStore() }).enforce).toBe(false);
    });

    it('valid env: every secret, the health token, owns and entitlements built from the price ids', async () => {
      const store = memoryStore();
      const env = { ...valid, PADDLE_NOTIFICATION_WEBHOOK_SECRET: `pdl_ntfset_old,${SECRET}`, PADDLE_HEALTH_TOKEN: 'tok', PADDLE_PRICES: JSON.stringify({ team: { monthly: 'pri_01gsz8x8sawmvhz1pv30nge1ke', yearly: 'pri_y' }, pack: 'pri_p' }) };
      const now = new Date('2026-10-30T12:00:00Z');
      const { billing, config } = billingFromEnv(env, {
        ...OPTS, store, now: () => now, log: () => {},
        entitlements: (c) => ({ [(c.prices.team as Record<string, string>).monthly!]: ['team'] }),
      });
      expect(config?.webhookSecrets).toEqual(['pdl_ntfset_old', SECRET]);
      expect(billing!.config.owns).toEqual({ priceIds: ['pri_01gsz8x8sawmvhz1pv30nge1ke', 'pri_y', 'pri_p'] });
      const body = JSON.stringify(subscriptionEvent({ data: { status: 'active' } }));
      const at = Math.floor(now.getTime() / 1000);
      for (const secret of ['pdl_ntfset_old', SECRET]) {
        const res = await billing!.handleWebhook(new Request('https://x/', { method: 'POST', headers: { 'paddle-signature': sign(body, secret, at) }, body }));
        expect(res.status).toBe(200);
      }
      expect(await billing!.hasAccess('user_1', 'team')).toBe(true);
      expect((await billing!.handleHealth(new Request('https://x/', { headers: { authorization: 'Bearer tok' } }))).status).toBe(200);
    });

    it('a static entitlements map and an explicit owns are passed through; default entitlements is {}', () => {
      const own = ({ items }: { items: { priceId: string }[] }) => items.length > 0;
      const a = billingFromEnv(valid, { ...OPTS, store: memoryStore(), entitlements: { pri_x: ['x'] }, owns: own });
      expect([a.billing!.config.entitlements, a.billing!.config.owns]).toEqual([{ pri_x: ['x'] }, own]);
      expect(billingFromEnv(valid, { ...OPTS, store: memoryStore() }).billing!.config.entitlements).toEqual({});
    });
  });
});

