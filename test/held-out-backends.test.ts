import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { beaconTrapProblem, startBackends, type Backends } from '../scripts/held-out-backends.ts';

// The two loopback servers the held-out app talks to. They are the app's separate API origin and a third
// party, so what they answer is what the held-out manifest's bug and trap rows rely on.
let backends: Backends;
beforeAll(async () => {
  backends = await startBackends();
});
afterAll(async () => {
  await backends.close();
});

describe('held-out backends', () => {
  it('serves the API and the third party on two different origins, both on loopback with a free port', () => {
    const api = new URL(backends.apiOrigin);
    const third = new URL(backends.thirdPartyOrigin);
    expect(api.hostname).toBe('127.0.0.1');
    expect(third.hostname).toBe('127.0.0.1');
    expect(Number(api.port)).toBeGreaterThan(0);
    expect(Number(third.port)).toBeGreaterThan(0);
    expect(api.origin).not.toBe(third.origin);
  });

  it('answers 500 on /api/inventory with CORS headers, so the page can read the failure instead of being blocked', async () => {
    const res = await fetch(`${backends.apiOrigin}/api/inventory`);
    expect(res.status).toBe(500);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(await res.json()).toEqual({ error: 'inventory service unavailable' });
  });

  it('answers 200 with CORS headers on /api/projects, the healthy endpoint of the same origin', async () => {
    const res = await fetch(`${backends.apiOrigin}/api/projects`);
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(await res.json()).toEqual([
      { id: 'alpha', name: 'Alpha site' },
      { id: 'beta', name: 'Beta shop' },
    ]);
  });

  it('answers a CORS preflight for a JSON POST on the third party and on the API', async () => {
    for (const origin of [backends.apiOrigin, backends.thirdPartyOrigin]) {
      const res = await fetch(`${origin}/beacon`, {
        method: 'OPTIONS',
        headers: { origin: 'http://localhost:1', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' },
      });
      expect(res.status).toBe(204);
      expect(res.headers.get('access-control-allow-origin')).toBe('*');
      expect(res.headers.get('access-control-allow-headers')).toBe('content-type');
    }
  });

  it('accepts the beacon with 204 and counts each one it receives', async () => {
    const before = backends.beaconCount();
    for (let i = 0; i < 2; i++) {
      const res = await fetch(`${backends.thirdPartyOrigin}/beacon`, { method: 'POST', body: '{"event":"view"}', headers: { 'content-type': 'application/json' } });
      expect(res.status).toBe(204);
      expect(res.headers.get('access-control-allow-origin')).toBe('*');
    }
    expect(backends.beaconCount() - before).toBe(2);
  });

  it('answers 404 on a path it does not know, on both servers', async () => {
    expect((await fetch(`${backends.apiOrigin}/api/nope`)).status).toBe(404);
    expect((await fetch(`${backends.thirdPartyOrigin}/anything`)).status).toBe(404);
  });
});

describe('beaconTrapProblem', () => {
  it.each([0, 1])('says trap-third-party-beacon tested nothing when the third party got %i beacon(s), fewer than one pair', (count) => {
    expect(beaconTrapProblem(count)).toBe(`the held-out home page sent ${count} beacon(s), expected at least 2 per load: trap-third-party-beacon tested nothing`);
  });

  it.each([2, 9])('reports no problem when the third party got %i beacons', (count) => {
    expect(beaconTrapProblem(count)).toBeNull();
  });
});
