import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, toWebHandler } from 'h3';
import { createHash } from 'node:crypto';

const { getConnection, mockFetch, agentConfig } = vi.hoisted(() => ({
  getConnection: vi.fn(), mockFetch: vi.fn(),
  agentConfig: { agentApiKeySha256: '', agentUserId: '' },
}));
vi.mock('../../env.js', () => ({ env: {
  jwtSecret: 'unit-test-signing-secret', encryptionKey: '11'.repeat(32),
  appBaseUrl: 'https://app.test', r2PublicUrl: 'https://cdn.test/assets', nodeEnv: 'test',
  get agentApiKeySha256() { return agentConfig.agentApiKeySha256; },
  get agentUserId() { return agentConfig.agentUserId; },
} }));
vi.mock('../../db/social/social.js', () => ({ getSocialConnection: getConnection }));

import handler from '../../../server/api/linkedin/posts.post.js';
import { signJwt } from '../../../server/utils/auth.js';
import { encrypt } from '../crypto/crypto.js';

const app = createApp({ debug: false });
app.use('/api/linkedin/posts', handler);
const request = toWebHandler(app);
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yWZQAAAAASUVORK5CYII=', 'base64'
);
let cookie: string;
const agentKey = `pe_agent_${'u'.repeat(64)}`; // Synthetic unit fixture, never the generated credential.

function call(body: unknown, options: { cookie?: string | null; origin?: string; raw?: boolean; authorization?: string } = {}) {
  const headers = new Headers();
  if (options.cookie !== null) headers.set('cookie', options.cookie ?? cookie);
  if (options.origin) headers.set('origin', options.origin);
  if (options.authorization !== undefined) headers.set('authorization', options.authorization);
  let payload: BodyInit;
  if (body instanceof FormData) payload = body;
  else {
    headers.set('content-type', 'application/json');
    payload = options.raw ? String(body) : JSON.stringify(body);
  }
  return request(new Request('https://app.test/api/linkedin/posts', { method: 'POST', headers, body: payload }));
}

function form(count = 2) {
  const data = new FormData();
  data.set('text', 'Reel Library\nTwo images, in order.');
  for (let i = 0; i < count; i++) data.append('images', new Blob([png], { type: 'image/png' }), `${i + 1}.png`);
  return data;
}

function linkedInResponses(count: number) {
  for (let i = 1; i <= count; i++) {
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ value: {
      uploadUrl: `https://upload.linkedin.test/${i}`, image: `urn:li:image:${i}`,
    } }), { status: 200 }));
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 201 }));
  }
  mockFetch.mockResolvedValueOnce(new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:share:test' } }));
}

function lastPost() {
  const [url, init] = mockFetch.mock.calls.at(-1)!;
  expect(url).toBe('https://api.linkedin.com/rest/posts');
  return JSON.parse(init.body);
}

describe('POST /api/linkedin/posts (in-memory HTTP, mocked network)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('fetch', mockFetch);
    mockFetch.mockRejectedValue(new Error('Unexpected network request'));
    agentConfig.agentApiKeySha256 = '';
    agentConfig.agentUserId = '';
    cookie = `pe_token=${signJwt({ sub: 'owner', email: 'owner@example.test' })}`;
    getConnection.mockResolvedValue({
      userId: 'owner', platformUserId: 'saved-member', accessToken: encrypt('unit-test-linkedin-token'),
      tokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([null, 'pe_token=invalid'])('rejects a missing or invalid session before accessing the DB or network', async (auth) => {
    const res = await call({ text: 'Hello' }, { cookie: auth });
    expect(res.status).toBe(401);
    expect(getConnection).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('rejects a cross-origin browser request', async () => {
    expect((await call({ text: 'Hello' }, { origin: 'https://elsewhere.test' })).status).toBe(403);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  function enableAgent() {
    agentConfig.agentApiKeySha256 = createHash('sha256').update(agentKey).digest('hex');
    agentConfig.agentUserId = 'agent-owner';
  }

  it('accepts bearer auth without a cookie and uses only the configured app user and saved member', async () => {
    enableAgent();
    linkedInResponses(0);
    const result = await call({ text: 'Agent post' }, { cookie: null, authorization: `Bearer ${agentKey}` });
    expect(result.status).toBe(201);
    expect(getConnection).toHaveBeenCalledWith('agent-owner', 'linkedin');
    expect(lastPost().author).toBe('urn:li:person:saved-member');
  });

  it('supports machine-authenticated two-PNG multipart without browser origin requirements', async () => {
    enableAgent();
    linkedInResponses(2);
    expect((await call(form(), { cookie: null, authorization: `bearer ${agentKey}`, origin: 'https://bot.test' })).status).toBe(201);
    expect(getConnection).toHaveBeenCalledWith('agent-owner', 'linkedin');
    expect(lastPost().content.multiImage.images).toHaveLength(2);
  });

  it('keeps cookie authentication working when machine auth is configured', async () => {
    enableAgent();
    linkedInResponses(0);
    expect((await call({ text: 'Browser post' })).status).toBe(201);
    expect(getConnection).toHaveBeenCalledWith('owner', 'linkedin');
  });

  it.each(['disabled', 'missing-user', 'invalid-digest', 'wrong-key', 'malformed-header'])('rejects %s machine auth before any DB or network access', async (mode) => {
    enableAgent();
    if (mode === 'disabled') agentConfig.agentApiKeySha256 = '';
    if (mode === 'missing-user') agentConfig.agentUserId = '';
    if (mode === 'invalid-digest') agentConfig.agentApiKeySha256 = 'not-a-digest';
    const header = mode === 'wrong-key' ? `Bearer pe_agent_${'v'.repeat(64)}` : mode === 'malformed-header' ? 'Basic invalid' : `Bearer ${agentKey}`;
    const response = await call({ text: 'Agent post' }, { cookie: null, authorization: header });
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain(agentKey);
    expect(getConnection).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('does not fall back to a valid browser cookie when an explicit bearer credential is wrong', async () => {
    enableAgent();
    expect((await call({ text: 'Hi' }, { authorization: `Bearer pe_agent_${'v'.repeat(64)}` })).status).toBe(401);
    expect(getConnection).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('rejects caller-supplied user mapping even with a valid agent key', async () => {
    enableAgent();
    expect((await call({ text: 'Hi', userId: 'someone-else' }, { cookie: null, authorization: `Bearer ${agentKey}` })).status).toBe(400);
    expect(getConnection).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('restricts R2 image ownership to the configured agent user', async () => {
    enableAgent();
    expect((await call({ text: 'Hi', imageUrls: ['https://cdn.test/assets/media/owner/a.png'] }, { cookie: null, authorization: `Bearer ${agentKey}` })).status).toBe(400);
    expect(getConnection).toHaveBeenCalledWith('agent-owner', 'linkedin');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('allows agent-owned R2 images using JSON without a browser session', async () => {
    enableAgent();
    mockFetch.mockResolvedValueOnce(new Response(png, { headers: { 'content-type': 'image/png' } }));
    linkedInResponses(1);
    expect((await call({ text: 'Hi', imageUrls: ['https://cdn.test/assets/media/agent-owner/a.png'] }, { cookie: null, authorization: `Bearer ${agentKey}` })).status).toBe(201);
    expect(lastPost().content.media.id).toBe('urn:li:image:1');
  });

  it('accepts two inline base64 PNGs with bearer auth and preserves image byte order', async () => {
    enableAgent();
    linkedInResponses(2);
    const images = [1, 2].map((i) => ({ filename: `${i}.png`, mimeType: 'image/png', base64: png.toString('base64') }));
    expect((await call({ text: 'Inline gallery', images }, { cookie: null, authorization: `Bearer ${agentKey}` })).status).toBe(201);
    expect(lastPost().content.multiImage.images.map((image: { id: string }) => image.id)).toEqual(['urn:li:image:1', 'urn:li:image:2']);
    expect(mockFetch.mock.calls[1][1].body).toEqual(new Uint8Array(png));
    expect(mockFetch.mock.calls[3][1].body).toEqual(new Uint8Array(png));
  });

  it('supports inline base64 PNGs with the existing cookie session', async () => {
    linkedInResponses(1);
    expect((await call({ text: 'Inline', images: [{ mimeType: 'image/png', base64: png.toString('base64') }] })).status).toBe(201);
  });

  it.each([
    null, {}, { mimeType: 'image/png', base64: '' }, { mimeType: 'image/png', base64: 'a===' },
    { mimeType: 'image/png', base64: 'YQ=' }, { mimeType: 'image/png', base64: 'AB==' },
    { mimeType: 'image/png', base64: 'data:image/png;base64,AAAA' },
    { mimeType: 'image/png', base64: 'AAAA\n' }, { mimeType: 'image/png', base64: 'bm90LXBuZw==' },
    { mimeType: 'image/gif', base64: png.toString('base64') },
    { mimeType: 'video/mp4', base64: png.toString('base64') },
    { mimeType: 'image/png', base64: png.toString('base64'), filename: 123 },
  ])('rejects malformed/non-image base64 data before LinkedIn', async (image) => {
    expect((await call({ text: 'Inline', images: [image] })).status).toBe(400);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('caps the combined inline image and R2 URL count at 20', async () => {
    const images = Array(20).fill({ mimeType: 'image/png', base64: png.toString('base64') });
    expect((await call({ text: 'Too many', images, imageUrls: ['https://cdn.test/assets/media/owner/a.png'] })).status).toBe(400);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('enforces the 4 MiB JSON byte cap before decoding base64 or accessing the DB', async () => {
    const body = { text: 'Large', images: [{ mimeType: 'image/png', base64: 'A'.repeat(4 * 1024 * 1024) }] };
    expect((await call(body)).status).toBe(413);
    expect(getConnection).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('publishes text using only the authenticated user’s saved member and encrypted token', async () => {
    linkedInResponses(0);
    const res = await call({ text: 'Hello\nLinkedIn' });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ success: true, platformPostId: 'urn:li:share:test' });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(getConnection).toHaveBeenCalledWith('owner', 'linkedin');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(lastPost()).toMatchObject({ author: 'urn:li:person:saved-member', commentary: 'Hello\nLinkedIn' });
    expect(lastPost()).not.toHaveProperty('content');
    expect(mockFetch.mock.calls[0][1].headers).toMatchObject({
      Authorization: 'Bearer unit-test-linkedin-token', 'LinkedIn-Version': '202601',
    });
  });

  it('publishes one PNG using content.media', async () => {
    linkedInResponses(1);
    expect((await call(form(1))).status).toBe(201);
    expect(lastPost().content).toEqual({ media: { title: 'Image', id: 'urn:li:image:1' } });
  });

  it('accepts 3000 characters of multiline browser multipart text after normalizing CRLF', async () => {
    const data = form(0);
    const text = 'a\n'.repeat(1500);
    data.set('text', text);
    linkedInResponses(0);
    expect((await call(data)).status).toBe(201);
    expect(lastPost().commentary).toBe(text);
  });

  it('uploads two PNGs in order and sends multiImage exactly once without a profile lookup', async () => {
    linkedInResponses(2);
    expect((await call(form())).status).toBe(201);
    expect(mockFetch).toHaveBeenCalledTimes(5);
    for (const i of [0, 2]) {
      expect(mockFetch.mock.calls[i][0]).toBe('https://api.linkedin.com/rest/images?action=initializeUpload');
      expect(JSON.parse(mockFetch.mock.calls[i][1].body)).toEqual({ initializeUploadRequest: { owner: 'urn:li:person:saved-member' } });
      expect(mockFetch.mock.calls[i + 1][1]).toMatchObject({ method: 'PUT', body: new Uint8Array(png) });
    }
    expect(lastPost().content).toEqual({ multiImage: { images: [
      { id: 'urn:li:image:1', altText: '' }, { id: 'urn:li:image:2', altText: '' },
    ] } });
  });

  it('downloads both owned R2 images before initializing LinkedIn uploads', async () => {
    for (let i = 0; i < 2; i++) mockFetch.mockResolvedValueOnce(new Response(png, { headers: { 'content-type': 'image/png' } }));
    linkedInResponses(2);
    const urls = ['https://cdn.test/assets/media/owner/1.png', 'https://cdn.test/assets/media/owner/2.png'];
    expect((await call({ text: 'R2 gallery', imageUrls: urls })).status).toBe(201);
    expect(mockFetch.mock.calls.slice(0, 2).map(([url]) => url)).toEqual(urls);
    expect(mockFetch.mock.calls[0][1]).toMatchObject({ redirect: 'error' });
    expect(mockFetch.mock.calls[0][1]).not.toHaveProperty('headers');
    expect(lastPost().content.multiImage.images).toHaveLength(2);
  });

  it('accepts mixed multipart files and R2 URLs, preserving files-first order', async () => {
    const data = form(1);
    data.set('imageUrls', JSON.stringify(['https://cdn.test/assets/media/owner/second.png']));
    mockFetch.mockResolvedValueOnce(new Response(png, { headers: { 'content-type': 'image/png' } }));
    linkedInResponses(2);
    expect((await call(data)).status).toBe(201);
    expect(lastPost().content.multiImage.images.map((item: { id: string }) => item.id)).toEqual([
      'urn:li:image:1', 'urn:li:image:2',
    ]);
  });

  it('accepts an already normalized saved person URN', async () => {
    const conn = await getConnection();
    getConnection.mockResolvedValue({ ...conn, platformUserId: 'urn:li:person:existing' });
    linkedInResponses(0);
    expect((await call({ text: 'Hi' })).status).toBe(201);
    expect(lastPost().author).toBe('urn:li:person:existing');
  });

  it('cannot publish using another user’s connection', async () => {
    getConnection.mockImplementation(async (userId) => userId === 'owner' ? undefined : { platformUserId: 'other' });
    expect((await call({ text: 'Hello' })).status).toBe(409);
    expect(getConnection).toHaveBeenCalledWith('owner', 'linkedin');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it.each(['2020-01-01T00:00:00.000Z', 'invalid-date'])('rejects expired or invalid saved expiry: %s', async (tokenExpiresAt) => {
    getConnection.mockResolvedValue({ platformUserId: 'member', tokenExpiresAt });
    expect((await call({ text: 'Hello' })).status).toBe(401);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it.each([
    {}, { text: ' ' }, { text: 'x'.repeat(3001) }, { text: 123 },
    { text: 'Hi', author: 'urn:li:person:someone-else' },
    { text: 'Hi', imageUrls: 'not-an-array' }, { text: 'Hi', imageUrls: [123] },
    { text: 'Hi', imageUrls: Array(21).fill('https://cdn.test/assets/media/owner/a.png') },
  ])('rejects malformed or excessive inputs before the network', async (body) => {
    expect((await call(body)).status).toBe(400);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('rejects malformed JSON', async () => {
    expect((await call('{invalid', { raw: true })).status).toBe(400);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it.each([
    'http://127.0.0.1/secret', 'https://other.test/image.png',
    'https://cdn.test/assets/media/another-user/a.png',
    'https://cdn.test/assets/media/owner2/a.png',
    'https://cdn.test/assets/media/owner/%2e%2e/another-user/a.png',
    'https://cdn.test/assets/media/owner/%252e%252e%252fanother-user%252fa.png',
    'https://cdn.test/assets/media/owner/a%2fb.png',
    'https://cdn.test/assets/media/owner/a.png?secret=value',
    'https://user:password@cdn.test/assets/media/owner/a.png',
  ])('blocks untrusted or unowned image URL: %s', async (url) => {
    expect((await call({ text: 'Hi', imageUrls: [url] })).status).toBe(400);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('fails the whole request if any R2 image is missing', async () => {
    mockFetch.mockResolvedValueOnce(new Response(png, { headers: { 'content-type': 'image/png' } }));
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect((await call({ text: 'Hi', imageUrls: [
      'https://cdn.test/assets/media/owner/a.png', 'https://cdn.test/assets/media/owner/missing.png',
    ] })).status).toBe(422);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls.every(([url]) => String(url).startsWith('https://cdn.test/'))).toBe(true);
  });

  it('rejects a redirect/download error without publishing or exposing the signed URL', async () => {
    mockFetch.mockRejectedValueOnce(new Error('redirect to https://private.test/?secret=example'));
    const res = await call({ text: 'Hi', imageUrls: ['https://cdn.test/assets/media/owner/a.png'] });
    expect(res.status).toBe(422);
    expect(await res.text()).not.toContain('secret');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('checks actual downloaded byte size even without Content-Length', async () => {
    mockFetch.mockResolvedValueOnce(new Response(Buffer.alloc(5 * 1024 * 1024 + 1), { headers: { 'content-type': 'image/png' } }));
    expect((await call({ text: 'Hi', imageUrls: ['https://cdn.test/assets/media/owner/a.png'] })).status).toBe(413);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('rejects uploaded content with a spoofed image type', async () => {
    const data = form(0);
    data.append('images', new Blob(['not a PNG'], { type: 'image/png' }), 'bad.png');
    expect((await call(data)).status).toBe(400);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('rejects an oversized uploaded image', async () => {
    const data = form(0);
    data.append('images', new Blob([Buffer.alloc(5 * 1024 * 1024 + 1)], { type: 'image/png' }), 'large.png');
    expect((await call(data)).status).toBe(413);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('never creates the post or retries when an image PUT fails', async () => {
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ value: {
      uploadUrl: 'https://upload.linkedin.test/1', image: 'urn:li:image:1',
    } })));
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 500 }));
    expect((await call(form())).status).toBe(502);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it.each([401, 429, 500])('returns a safe error for LinkedIn HTTP %s without retries', async (status) => {
    mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ message: 'upstream secret=example' }), { status }));
    const res = await call({ text: 'Hi' });
    expect(res.status).toBe(status === 500 ? 502 : status);
    expect(await res.text()).not.toContain('secret');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});
