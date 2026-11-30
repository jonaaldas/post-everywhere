import { createHash } from 'node:crypto';
import { createApp, defineEventHandler, toWebHandler } from 'h3';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const config = vi.hoisted(() => ({ agentApiKeySha256: '', agentUserId: '', jwtSecret: 'unit-test-jwt-secret' }));
vi.mock('../../env.js', () => ({ env: config }));
import { requireLinkedInPostingUser } from '../../../server/utils/linkedin-agent-auth.js';
import { requireUser } from '../../../server/utils/auth.js';

const fixtureKey = `pe_agent_${'u'.repeat(64)}`;
const app = createApp({ debug: false });
app.use('/ordinary-cookie-route', defineEventHandler((event) => requireUser(event)));
app.use(defineEventHandler((event) => requireLinkedInPostingUser(event)));
const request = toWebHandler(app);

describe('machine credential scope', () => {
  beforeEach(() => {
    config.agentApiKeySha256 = createHash('sha256').update(fixtureKey).digest('hex');
    config.agentUserId = 'configured-owner';
  });

  it('binds a valid bearer to exactly the configured user on the posting endpoint', async () => {
    const res = await request(new Request('https://app.test/api/linkedin/posts', { method: 'POST', headers: { Authorization: `Bearer ${fixtureKey}` } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ userId: 'configured-owner', method: 'agent' });
  });

  it.each([
    ['GET', '/api/linkedin/posts'], ['POST', '/api/posts/other/publish'],
    ['POST', '/api/media/upload'], ['GET', '/api/social/connections'],
    ['POST', '/ordinary-cookie-route'],
  ])('cannot authorize %s %s', async (method, path) => {
    const res = await request(new Request(`https://app.test${path}`, { method, headers: { Authorization: `Bearer ${fixtureKey}` } }));
    expect(res.status).toBe(401);
  });
});
