import { createHash, timingSafeEqual } from 'node:crypto';
import { createError, getHeader, getRequestURL, type H3Event } from 'h3';

import { env } from '../../src/env.js';
import { requireUser } from './auth.js';

interface PostingIdentity {
  userId: string;
  method: 'cookie' | 'agent';
}

export function requireLinkedInPostingUser(event: H3Event): PostingIdentity {
  const authorization = getHeader(event, 'authorization');
  if (authorization === undefined) {
    return { userId: requireUser(event).sub, method: 'cookie' };
  }

  // An explicit Authorization header must succeed on its own: do not silently
  // substitute a browser session for a mistyped/disabled machine credential.
  const match = /^Bearer (pe_agent_[A-Za-z0-9_-]{64})$/i.exec(authorization);
  const configured = /^[a-f\d]{64}$/i.test(env.agentApiKeySha256 ?? '');
  const expected = configured ? Buffer.from(env.agentApiKeySha256, 'hex') : Buffer.alloc(32);
  const supplied = createHash('sha256').update(match?.[1] ?? '').digest();
  // Both operands are always 32 bytes, including missing/malformed config.
  const matches = timingSafeEqual(supplied, expected);
  const scoped = event.method === 'POST' && getRequestURL(event).pathname === '/api/linkedin/posts';

  if (!match || !configured || !env.agentUserId || !matches || !scoped) {
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized', data: { error: 'unauthorized' } });
  }
  return { userId: env.agentUserId, method: 'agent' };
}
