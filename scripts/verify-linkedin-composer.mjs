// Browser regression checks. Account reads and every API write are intercepted.
// No authenticated request reaches a server; this script cannot publish a post.
import { chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

const base = new URL(process.env.COMPOSER_TEST_BASE_URL ?? 'http://127.0.0.1:3174').origin;
const before = process.argv.includes('--before');
const production = base !== 'http://127.0.0.1:3174';
if (production && base !== 'https://post-everywhere-lake.vercel.app') throw new Error('Unexpected browser test origin');
const artifacts = resolve('../artifacts', before ? 'composer-before' : production ? 'composer-production' : 'composer-after');
await mkdir(artifacts, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let connected = true;
let connectionFailure = false;
let publishingCalls = [];
let publishingOutcome = 'success';
let unexpected = [];

async function newContext(viewport = { width: 1440, height: 1080 }, authenticated = true) {
  const context = await browser.newContext({ viewport, recordVideo: { dir: artifacts, size: viewport }, serviceWorkers: 'block' });
  context.on('page', (page) => page.on('pageerror', () => unexpected.push('Uncaught browser script error')));
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== base) {
      unexpected.push(`${request.method()} external request`);
      return route.abort();
    }
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/api/auth/me' && request.method() === 'GET') {
      return authenticated ? json({ user: { id: 'ui-fixture', email: 'ui@example.test' } }) : json({ error: 'unauthorized' }, 401);
    }
    if (url.pathname === '/api/social/connections' && request.method() === 'GET') {
      return connectionFailure ? json({ error: 'fixture error' }, 503) : json([{ platform: 'linkedin', connected, username: connected ? 'Preview account' : null }]);
    }
    if (url.pathname === '/api/posts' && request.method() === 'GET') return json([]);
    if (url.pathname === '/api/linkedin/posts' && request.method() === 'POST') {
      // On production, even the confirmation action is forbidden by this test.
      if (production) {
        unexpected.push('Production publish attempted');
        return route.abort();
      }
      const form = await new Response(request.postDataBuffer(), { headers: { 'Content-Type': request.headers()['content-type'] } }).formData();
      publishingCalls.push({ text: String(form.get('text')).replace(/\r\n/g, '\n'), images: form.getAll('images').map((file) => file.name) });
      return publishingOutcome === 'success'
        ? json({ success: true, platformPostId: 'urn:li:share:ui-fixture' }, 201)
        : json({ error: 'LinkedIn publishing failed; check LinkedIn before retrying' }, 502);
    }
    if (before && url.pathname === '/api/posts/new' && request.method() === 'GET') return json({ error: 'post not found' }, 404);
    unexpected.push(`${request.method()} unexpected API path`);
    return route.abort();
  });
  return context;
}

async function createImageFiles(page) {
  return Promise.all(['first.png', 'second.png'].map(async (name, index) => {
    const png = await page.evaluate((index) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 160;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = index === 0 ? '#0a66c2' : '#0f766e';
      ctx.fillRect(0, 0, 160, 160);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 24px sans-serif';
      ctx.fillText(`Image ${index + 1}`, 30, 88);
      return canvas.toDataURL('image/png').split(',')[1];
    }, index);
    return { name, mimeType: 'image/png', buffer: Buffer.from(png, 'base64') };
  }));
}
const text = 'Reel Library 🎬\nTwo images, ready to share.';
try {
  const context = await newContext();
  const page = await context.newPage();
  await page.goto(base);
  await expect(page.getByRole('heading', { name: 'Posts', exact: true })).toBeVisible();
  if (before) {
    await expect(page.getByRole('link', { name: 'Create post', exact: true })).toHaveCount(0);
    await page.screenshot({ path: resolve(artifacts, 'posts-without-create-button.png'), fullPage: true });
    await page.goto(`${base}/posts/new`);
    await expect(page.getByText('Loading...', { exact: true })).toBeVisible();
    await page.screenshot({ path: resolve(artifacts, 'missing-composer.png'), fullPage: true });
    console.log('PASS baseline: no Create post link; /posts/new falls into the existing-post editor and remains Loading after a missing-post response');
  } else {
    const imageFiles = await createImageFiles(page);
    await expect(page.getByRole('link', { name: 'Create post', exact: true })).toHaveCount(2);
    await page.getByRole('link', { name: 'Create post', exact: true }).last().click();
    await expect(page).toHaveURL(`${base}/posts/new`);
    await expect(page.getByRole('heading', { name: 'Create post', exact: true })).toBeVisible();
    await expect(page.getByText('Preview account', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Review post', exact: true })).toBeDisabled();
    await page.getByLabel('Post text').fill(text);
    await page.getByLabel('Choose images').setInputFiles(imageFiles);
    await expect(page.getByRole('list', { name: 'Selected images' }).getByRole('listitem')).toHaveCount(2);
    await expect(page.getByTestId('post-preview')).toHaveText(text);
    expect(publishingCalls).toHaveLength(0);
    await page.getByRole('button', { name: 'Review post', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('dialog')).toContainText('2 images');
    expect(publishingCalls).toHaveLength(0);
    await page.screenshot({ path: resolve(artifacts, 'publish-confirmation.png'), fullPage: true });
    await page.getByRole('button', { name: 'Keep editing' }).click();
    await expect(page.getByRole('dialog')).not.toBeVisible();
    await expect(page.getByLabel('Post text')).toHaveValue(text);
    await page.screenshot({ path: resolve(artifacts, 'composer-two-images.png'), fullPage: true });
    if (!production) {
      await page.getByRole('button', { name: 'Review post', exact: true }).click();
      await page.getByRole('button', { name: 'Publish to LinkedIn', exact: true }).click();
      await expect(page.getByText('Post published', { exact: true })).toBeVisible();
      expect(publishingCalls).toEqual([{ text, images: ['first.png', 'second.png'] }]);
      await page.getByRole('button', { name: 'Create another post' }).click();
      await page.getByLabel('Post text').fill('Text-only post');
      await page.getByRole('button', { name: 'Review post', exact: true }).click();
      await page.getByRole('button', { name: 'Publish to LinkedIn', exact: true }).click();
      await expect(page.getByText('Post published', { exact: true })).toBeVisible();
      expect(publishingCalls[1]).toEqual({ text: 'Text-only post', images: [] });
      await page.getByRole('button', { name: 'Create another post' }).click();
      publishingOutcome = 'failure';
      await page.getByLabel('Post text').fill(text);
      await page.getByLabel('Choose images').setInputFiles(imageFiles);
      await page.getByRole('button', { name: 'Review post', exact: true }).click();
      await page.getByRole('button', { name: 'Publish to LinkedIn', exact: true }).click();
      await expect(page.getByRole('alert')).toContainText('check LinkedIn before retrying');
      await expect(page.getByLabel('Post text')).toHaveValue(text);
      await expect(page.getByRole('list', { name: 'Selected images' }).getByRole('listitem')).toHaveCount(2);
      await page.waitForTimeout(500);
      expect(publishingCalls).toHaveLength(3);
      await page.getByRole('button', { name: 'Remove first.png' }).click();
      await expect(page.getByRole('list', { name: 'Selected images' }).getByRole('listitem')).toHaveCount(1);
      await page.getByLabel('Choose images').setInputFiles({ name: 'video.mp4', mimeType: 'video/mp4', buffer: Buffer.from('video') });
      await expect(page.getByText('Choose JPG, PNG, or GIF images.', { exact: true })).toBeVisible();
      expect(publishingCalls).toHaveLength(3);
    }
    console.log(`PASS ${production ? 'production assets' : 'local browser'}: navigation, connected composer, text, two PNGs, preview and cancel${production ? '; no publish action invoked' : ', mocked confirmation, text-only, failure preserves input, no retries, removal and invalid-file rejection'}`);
  }
  const desktopVideo = page.video();
  await context.close();
  await desktopVideo.saveAs(resolve(artifacts, 'desktop.webm'));

  if (!before) {
    connected = false;
    const mobile = await newContext({ width: 390, height: 844 });
    const mobilePage = await mobile.newPage();
    await mobilePage.goto(`${base}/posts/new`);
    await expect(mobilePage.getByRole('heading', { name: 'Create post', exact: true })).toBeVisible();
    await expect(mobilePage.getByRole('link', { name: 'Connect LinkedIn in Settings' })).toBeVisible();
    await mobilePage.getByLabel('Post text').fill('Can draft before connecting.');
    await expect(mobilePage.getByRole('button', { name: 'Review post', exact: true })).toBeDisabled();
    expect(await mobilePage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await mobilePage.screenshot({ path: resolve(artifacts, 'mobile-disconnected.png'), fullPage: true });
    const mobileVideo = mobilePage.video();
    await mobile.close();
    await mobileVideo.saveAs(resolve(artifacts, 'mobile.webm'));

    connectionFailure = true;
    const failed = await newContext();
    const failedPage = await failed.newPage();
    await failedPage.goto(`${base}/posts/new`);
    await expect(failedPage.getByRole('alert')).toContainText('Could not check your LinkedIn connection.');
    await expect(failedPage.getByRole('button', { name: 'Review post', exact: true })).toBeDisabled();
    connected = true;
    connectionFailure = false;
    await failedPage.getByRole('button', { name: 'Retry connection check' }).click();
    await expect(failedPage.getByText('Preview account', { exact: true })).toBeVisible();
    await failed.close();

    const signedOut = await newContext(undefined, false);
    const signedOutPage = await signedOut.newPage();
    await signedOutPage.goto(`${base}/posts/new`);
    await expect(signedOutPage).toHaveURL(`${base}/login`);
    await signedOut.close();
    console.log('PASS connection gating, retry, mobile layout, and signed-out route protection');
  }
  expect(unexpected).toEqual([]);
  console.log('PASS network guard: all API requests intercepted; no request reached LinkedIn or an authenticated server endpoint');
  console.log(`Browser evidence: ${artifacts}`);
} finally {
  await browser.close();
}
