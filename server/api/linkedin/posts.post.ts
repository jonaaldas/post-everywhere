import {
  createError, defineEventHandler, getHeader, getRequestWebStream,
  setResponseHeader, setResponseStatus, type H3Event,
} from 'h3';

import { env } from '../../../src/env.js';
import { getSocialConnection } from '../../../src/db/social/social.js';
import { decrypt } from '../../../src/lib/crypto/crypto.js';
import { linkedinPublisher } from '../../../src/lib/publisher/linkedin.js';
import type { MediaItem } from '../../../src/lib/publisher/types.js';
import { requireLinkedInPostingUser } from '../../utils/linkedin-agent-auth.js';
import { jsonError } from '../../utils/http.js';

const MAX_IMAGES = 20;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_MULTIPART_BYTES = 10 * 1024 * 1024;
const MAX_JSON_BYTES = 4 * 1024 * 1024;

function reject(message: string, statusCode = 400): never {
  throw createError({ statusCode, message, data: { error: message } });
}

async function readLimited(stream: ReadableStream<Uint8Array> | null | undefined, limit: number): Promise<Buffer> {
  if (!stream) return Buffer.alloc(0);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        reject('Request or image exceeds the size limit', 413);
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  } finally {
    reader.releaseLock();
  }
}

async function readInput(event: H3Event): Promise<{ text: string; files: File[]; imageUrls: string[] }> {
  const contentType = getHeader(event, 'content-type') ?? '';
  const mime = contentType.split(';', 1)[0].trim().toLowerCase();
  if (mime !== 'application/json' && mime !== 'multipart/form-data') {
    reject('Use application/json or multipart/form-data', 415);
  }
  const limit = mime === 'application/json' ? MAX_JSON_BYTES : MAX_MULTIPART_BYTES;
  if (Number(getHeader(event, 'content-length')) > limit) reject('Request exceeds the size limit', 413);
  const bytes = await readLimited(getRequestWebStream(event), limit);
  let text: unknown;
  let imageUrls: unknown = [];
  let inlineImages: unknown = [];
  const files: File[] = [];

  if (mime === 'application/json') {
    let body: unknown;
    try { body = JSON.parse(bytes.toString('utf8')); }
    catch { reject('Invalid JSON body'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) reject('Expected a JSON object');
    const input = body as Record<string, unknown>;
    if (Object.keys(input).some((key) => !['text', 'imageUrls', 'images'].includes(key))) reject('Unknown request field');
    text = input.text;
    imageUrls = input.imageUrls ?? [];
    inlineImages = input.images ?? [];
  } else {
    let form: FormData;
    try {
      form = await new Response(new Uint8Array(bytes), { headers: { 'content-type': contentType } }).formData();
    } catch { reject('Invalid multipart body'); }
    if (form.getAll('text').length !== 1 || form.getAll('imageUrls').length > 1) reject('Invalid form fields');
    text = form.get('text');
    for (const [name, value] of form.entries()) {
      if (!['text', 'images', 'imageUrls'].includes(name)) reject('Unknown request field');
      if (name === 'images') {
        if (typeof value === 'string') reject('images must contain uploaded files');
        files.push(value);
      }
    }
    if (form.has('imageUrls')) {
      const raw = form.get('imageUrls');
      if (typeof raw !== 'string') reject('imageUrls must be a JSON array');
      try { imageUrls = JSON.parse(raw); }
      catch { reject('imageUrls must be a JSON array'); }
    }
  }

  // Browsers serialize multipart text with CRLF; count/display logical newlines.
  if (typeof text === 'string') text = text.replace(/\r\n/g, '\n');
  if (typeof text !== 'string' || !text.trim() || text.length > 3000) {
    reject('text must contain 1 to 3000 characters');
  }
  if (!Array.isArray(imageUrls) || imageUrls.some((url) => typeof url !== 'string')) {
    reject('imageUrls must be an array of strings');
  }
  if (!Array.isArray(inlineImages)) reject('images must be an array');
  if (files.length + imageUrls.length + inlineImages.length > MAX_IMAGES) reject('LinkedIn supports up to 20 images');
  for (const item of inlineImages) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) reject('Invalid base64 image');
    const image = item as Record<string, unknown>;
    if (Object.keys(image).some((key) => !['mimeType', 'base64', 'filename'].includes(key)) ||
        typeof image.mimeType !== 'string' || !['image/jpeg', 'image/png', 'image/gif'].includes(image.mimeType) ||
        typeof image.base64 !== 'string' || !image.base64.length ||
        (image.filename !== undefined && (typeof image.filename !== 'string' || image.filename.length > 255))) {
      reject('Each image needs a JPEG/PNG/GIF mimeType and standard base64 data');
    }
    if (image.base64.length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3)) reject('Each image must be at most 5 MiB', 413);
    if (image.base64.length % 4 !== 0 || !/^[A-Za-z\d+/]*={0,2}$/.test(image.base64)) reject('Invalid base64 image');
    const buffer = Buffer.from(image.base64, 'base64');
    if (buffer.toString('base64') !== image.base64) reject('Invalid base64 image');
    // Reuse the exact MIME/signature/size validation and upload path for files.
    imageItem(buffer, image.mimeType, '');
    files.push(new File([new Uint8Array(buffer)], image.filename ?? 'image', { type: image.mimeType }));
  }
  return { text, files, imageUrls };
}

function imageItem(buffer: Buffer, contentType: string, url: string, filename?: string): MediaItem {
  if (!buffer.length) reject('Images must not be empty');
  if (buffer.length > MAX_IMAGE_BYTES) reject('Each image must be at most 5 MiB', 413);
  const mimeType = contentType.split(';', 1)[0].trim().toLowerCase();
  const matches =
    (mimeType === 'image/png' && buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) ||
    (mimeType === 'image/jpeg' && buffer.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) ||
    (mimeType === 'image/gif' && ['GIF87a', 'GIF89a'].includes(buffer.subarray(0, 6).toString('ascii')));
  if (!matches) reject('Images must be JPEG, PNG, or GIF with a matching content type');
  return { type: 'image', url, buffer, mimeType, filename };
}

function r2ImageUrl(raw: string, userId: string): URL {
  if (!env.r2PublicUrl) reject('R2 URL publishing is not configured', 503);
  let url: URL;
  let base: URL;
  try { url = new URL(raw); base = new URL(env.r2PublicUrl); }
  catch { reject('Invalid image URL or R2 configuration'); }
  const prefix = `${base.pathname.replace(/\/$/, '')}/media/${encodeURIComponent(userId)}/`;
  if (url.protocol !== 'https:' || url.origin !== base.origin ||
      !url.pathname.startsWith(prefix) || url.pathname.length <= prefix.length ||
      url.username || url.password || url.search || url.hash ||
      !/^[A-Za-z0-9._-]+$/.test(url.pathname.slice(prefix.length))) {
    reject('Image URLs must be uploads belonging to this user under R2_PUBLIC_URL');
  }
  return url;
}

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store');
  const user = requireLinkedInPostingUser(event);
  const origin = getHeader(event, 'origin');
  if (user.method === 'cookie' && origin && origin !== new URL(env.appBaseUrl).origin) return jsonError(event, 403, 'forbidden origin');
  const input = await readInput(event);
  const connection = await getSocialConnection(user.userId, 'linkedin');
  if (!connection) return jsonError(event, 409, 'LinkedIn is not connected; connect it in Settings');
  if (connection.tokenExpiresAt) {
    const expiresAt = Date.parse(connection.tokenExpiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      return jsonError(event, 401, 'LinkedIn token expired; reconnect LinkedIn in Settings');
    }
  }
  const authorUrn = connection.platformUserId.startsWith('urn:li:person:')
    ? connection.platformUserId : `urn:li:person:${connection.platformUserId}`;
  if (!/^urn:li:person:[A-Za-z0-9_-]+$/.test(authorUrn)) {
    return jsonError(event, 409, 'Saved LinkedIn member is invalid; reconnect LinkedIn in Settings');
  }

  // Resolve and validate every requested image before creating any LinkedIn asset.
  // Restrict downloads to this user's existing uploads; never follow redirects.
  const urls = input.imageUrls.map((url) => r2ImageUrl(url, user.userId));
  const media: MediaItem[] = [];
  for (const file of input.files) {
    if (file.size > MAX_IMAGE_BYTES) reject('Each image must be at most 5 MiB', 413);
    media.push(imageItem(Buffer.from(await file.arrayBuffer()), file.type, '', file.name));
  }
  for (const url of urls) {
    try {
      const response = await fetch(url.href, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
      if (!response.ok) return jsonError(event, 422, 'An R2 image could not be downloaded; nothing was published');
      if (Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) {
        await response.body?.cancel();
        reject('Each image must be at most 5 MiB', 413);
      }
      const buffer = await readLimited(response.body, MAX_IMAGE_BYTES);
      media.push(imageItem(buffer, response.headers.get('content-type') ?? '', url.href));
    } catch (error) {
      if (error && typeof error === 'object' && 'statusCode' in error) throw error;
      return jsonError(event, 422, 'An R2 image could not be downloaded; nothing was published');
    }
  }

  let accessToken: string;
  try { accessToken = decrypt(connection.accessToken); }
  catch { return jsonError(event, 409, 'LinkedIn credentials unavailable; reconnect LinkedIn in Settings'); }
  const result = await linkedinPublisher.publish(input.text, accessToken, media, authorUrn);
  if (!result.success) {
    // Do not expose provider response bodies, tokens, or signed upload URLs.
    const status = result.statusCode === 401 ? 401 : result.statusCode === 429 ? 429 : 502;
    return jsonError(event, status, status === 401
      ? 'LinkedIn authorization failed; reconnect LinkedIn in Settings'
      : 'LinkedIn publishing failed; check LinkedIn before retrying', { retryable: false });
  }
  setResponseStatus(event, 201);
  return { success: true, platformPostId: result.platformPostId ?? null };
});
