# Publish LinkedIn text and images

## Create a post in the app

Sign in and choose **Create post** in the navigation or on the Posts page, or
open `/posts/new`. Enter text, optionally select JPG/PNG/GIF images, and inspect
the live preview. Image order follows selection order; remove a file to change
the selection. The browser composer supports up to 20 images and 4 MiB total,
leaving room for multipart headers below the hosting limit.

The composer is always discoverable after signing in. It checks the existing
LinkedIn connection and offers a Settings link if disconnected; only the review
and publish actions depend on connection state. No plan, feature flag, or new
environment variable is required. **Review post** opens a confirmation dialog;
only **Publish to LinkedIn** submits the request. Editing, selecting images,
previewing, and canceling the dialog do not upload or publish anything. Failed
requests retain the text and selected files and are never automatically retried.
The draft stays in memory while this page is open; it is not an autosaved draft.
As with the direct API below, published posts do not enter the GitHub draft list.

Browser regression checks: start the app locally, then run
`pnpm test:ui:composer`. The script uses installed Google Chrome and Playwright's
FFmpeg binary (`pnpm exec playwright install ffmpeg` if needed). It intercepts
every API request and simulates publishing locally; no real post is created.
Setting `COMPOSER_TEST_BASE_URL=https://post-everywhere-lake.vercel.app` verifies
shipped production UI assets with mocked account reads and all server API
requests intercepted. In production mode the test never clicks the final
publish action and aborts any attempted publish. Evidence is saved outside the
repository under `../artifacts/`.

## Direct API

`POST /api/linkedin/posts` publishes immediately using the authenticated user's saved
LinkedIn connection. It accepts the existing browser login or an optional scoped
agent credential. It does not create a GitHub draft or call an AI service.
Do not run publishing examples until Jonathan authorizes
an actual post. These examples were documented only; verification uses mocks.

## Agent authentication (no browser cookie)

Send `Authorization: Bearer $PE_AGENT_API_KEY`. This key authorizes **only
`POST /api/linkedin/posts`**, mapped to the application user configured on the
server. It cannot authenticate other API routes, list connections, access the
browser UI, upload to R2, or choose a different author/user. Multipart publishing
uploads files directly to LinkedIn, so the bot does not need `/api/media/upload`.
Saved LinkedIn OAuth credentials still provide the actual LinkedIn access.

### One-time setup

Generate a key locally with Node 22:

```sh
node scripts/create-linkedin-agent-key.mjs
```

This prints **only a file path**, normally
`~/.secrets/post-everywhere-agent.env`. The file is created mode **0600** outside
the repo and contains `PE_AGENT_API_KEY` for the bot and
`PE_AGENT_API_KEY_SHA256` for server configuration. The script refuses to
overwrite an existing file. For a later rotation, pass a new private destination
path as its first argument. Never commit, print, log, or paste these values into
chat. Keep shell tracing and curl verbose/trace output disabled.

In the existing Vercel **post-everywhere** project, Jonathan must add these
variables in **Settings → Environment Variables → Production** using the
Dashboard, then redeploy the current main commit with those settings:

| Server variable name | Exact value format |
| --- | --- |
| `PE_AGENT_API_KEY_SHA256` | The file's same-named value: 64 hexadecimal characters, the SHA-256 digest of the complete raw key as UTF-8, including its prefix. |
| `PE_AGENT_USER_ID` | Jonathan's exact internal application `users.id` string. Read the `user.id` field in the existing signed-in `GET /api/auth/me` response (DevTools Network), or read it from the users table. Do not use the email address, LinkedIn member ID, or `urn:li:person:...`. |

The raw key format is `pe_agent_` followed by **64 base64url characters** from
48 cryptographically random bytes (384 bits). Configure only its digest on the
server; **do not add raw `PE_AGENT_API_KEY` to Vercel** for this implementation.
The bot keeps that raw key as `PE_AGENT_API_KEY` in its own private environment.
No Vercel environment values are set by the generation script or examples.
If the digest is absent/malformed or the user ID is missing, bearer auth remains
disabled and returns 401; existing browser cookie auth continues working. A
configured user ID without a saved LinkedIn connection returns 409.

The server SHA-256-hashes each candidate and compares fixed 32-byte digests with
Node's `timingSafeEqual`. An explicitly supplied invalid Authorization header
returns 401 even if a valid browser cookie is also present. The author and R2
upload ownership always come from the configured application user's saved
LinkedIn connection. There is no request-body or query-string user/key override.
To revoke/rotate, change or remove the digest and redeploy; no schema change is
needed. Use the production environment only unless a preview bot is explicitly
intended to have posting access too.

### Exact agent curl examples

These commands **publish immediately**. They are future usage examples, not
verification commands, and must be run only after authorization for a real post.
Load the private file into a trusted local shell without printing its contents:

```sh
. "$HOME/.secrets/post-everywhere-agent.env"
PE_BASE_URL='https://post-everywhere-lake.vercel.app'
```

Text only (save the final content as `post.json`):

```json
{"text":"Final approved LinkedIn post text"}
```

```sh
printf 'Authorization: Bearer %s\n' "$PE_AGENT_API_KEY" | \
  curl --silent --show-error --fail-with-body \
  --header @- \
  --header 'Content-Type: application/json' \
  --data-binary @post.json \
  "$PE_BASE_URL/api/linkedin/posts"
```

Text plus **two PNG files** (put the final text in `post.txt`):

```sh
printf 'Authorization: Bearer %s\n' "$PE_AGENT_API_KEY" | \
  curl --silent --show-error --fail-with-body \
  --header @- \
  --form 'text=<post.txt' \
  --form 'images=@first.png;type=image/png' \
  --form 'images=@second.png;type=image/png' \
  "$PE_BASE_URL/api/linkedin/posts"
```

The pipe passes the credential to curl through stdin, avoiding the expanded key
in curl's command arguments. No cookie is required. Do not add curl retry flags.
The same bearer header also accepts JSON `{ "text": "...", "imageUrls": [...] }`
using existing R2 URLs under the configured app user's upload path, as described
below. The key cannot authenticate the separate R2 upload endpoint.

### Optional base64 JSON images

`images` can be a JSON array of `{ "mimeType": "image/png", "base64": "...",
"filename": "first.png" }`. `filename` is optional. Use standard canonical
base64, including padding where required, without whitespace or a `data:` URL
prefix. PNG, JPEG, and GIF only. Build a request file without logging image data:

```sh
python3 - <<'PY'
import base64, json
from pathlib import Path
images = [{'filename': name, 'mimeType': 'image/png',
           'base64': base64.b64encode(Path(name).read_bytes()).decode('ascii')}
          for name in ['first.png', 'second.png']]
Path('post-base64.json').write_text(json.dumps({'text': Path('post.txt').read_text(), 'images': images}))
PY
printf 'Authorization: Bearer %s\n' "$PE_AGENT_API_KEY" | \
  curl --silent --show-error --fail-with-body \
  --header @- \
  --header 'Content-Type: application/json' \
  --data-binary @post-base64.json \
  "$PE_BASE_URL/api/linkedin/posts"
```

JSON may combine inline images and `imageUrls`; inline images precede URLs.
The combined image count is capped at 20. Each decoded image must have the
declared image signature and be at most 5 MiB. All inputs are checked before
LinkedIn asset uploads begin. The JSON request itself is capped at **4 MiB**.
Base64 adds about one-third to the image size, leaving approximately **3 MiB of
raw images minus JSON/text overhead** in a single base64 request. Vercel's
default **4.5 MB limit applies to the entire inbound request**, including
multipart headers, JSON text, and base64 expansion. Two binary multipart PNGs
must fit below 4.5 MB together; existing R2 URLs avoid transferring their bytes
in the inbound request. No hosting upgrade or environment opt-in is required.

### Agent response and failure behavior

Success: **HTTP 201**, JSON
`{"success":true,"platformPostId":"urn:li:share:..."}`. The ID may be null if
omitted by LinkedIn. Text-only requests have no media; one image uses
`content.media`; 2–20 images use `content.multiImage` in the requested order.

Missing/wrong/disabled machine auth: **401**, with an `unauthorized` error (H3
may wrap it under `data.error`). Other responses contain `error`: 400 invalid
input; 413 payload too large; 415 unsupported request type; 409 missing/unusable
saved connection; 401 expired/rejected LinkedIn OAuth; 422 R2 download failure;
429 rate limit; 502 other publishing failure. Authentication 401 alone cannot
distinguish a bad machine credential from a rejected LinkedIn OAuth token;
inspect the safe error message. No credential, hash, or upstream error body is
returned. No automatic retries, scheduling, or idempotency store exist. Check
LinkedIn before retrying a lost/failed publishing response to avoid duplicates.

## Browser cookie authentication

Use the existing `pe_token` login cookie. The following optional login helper
prompts privately, saves a mode-0600 curl cookie jar outside the repository, and
prints only its path. Login does not publish or reconnect LinkedIn. Never print
the jar, credentials, response headers, or use curl verbose/trace output.

```sh
python3 - <<'PY'
import getpass, http.cookiejar, json, os, tempfile, urllib.request
base = 'https://post-everywhere-lake.vercel.app'
jar = http.cookiejar.MozillaCookieJar()
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
with open('/dev/tty', 'r+') as tty:
    tty.write('Email: ')
    tty.flush()
    email = tty.readline().strip()
body = json.dumps({'email': email, 'password': getpass.getpass('Password: ')}).encode()
req = urllib.request.Request(base + '/api/auth/login', data=body,
    headers={'Content-Type': 'application/json'}, method='POST')
try:
    with opener.open(req, timeout=30) as response:
        assert response.status == 200
    fd, path = tempfile.mkstemp(prefix='post-everywhere-cookies-', suffix='.txt')
    os.close(fd)
    jar.save(path, ignore_discard=True, ignore_expires=True)
    print('Cookie jar saved at:', path)
except Exception:
    raise SystemExit('Login failed; no credential details were printed.')
PY
```

Set `PE_COOKIE_JAR` to the printed **path**, not the cookie's contents. Shell
variables here are local convenience variables; no application environment
configuration change is needed. The endpoint is available only after the local
change has been reviewed, pushed, and deployed with approval.

## Text plus two PNG files

Put the final text in `post.txt`, then, **only when authorized to publish**:

```sh
PE_BASE_URL='https://post-everywhere-lake.vercel.app'
PE_COOKIE_JAR='/path/from/the/login/helper.txt'
curl --silent --show-error --fail-with-body \
  --cookie "$PE_COOKIE_JAR" \
  --form 'text=<post.txt' \
  --form 'images=@first.png;type=image/png' \
  --form 'images=@second.png;type=image/png' \
  "$PE_BASE_URL/api/linkedin/posts"
```

Omit both `images` parts for text only. One file uses `content.media`; two through
20 use `content.multiImage`, preserving order. Images must be nonempty JPEG, PNG,
or GIF files with matching MIME type/signature and at most 5 MiB each. Text must
contain 1–3000 characters. Local multipart requests are capped at 10 MiB total.

Vercel's default request-body cap is 4.5 MB, including multipart overhead; keep
the two PNGs below that combined limit. Existing R2 URLs avoid sending the image
bytes through the posting request. No paid memory/body-limit upgrade is needed
or configured. [Vercel request-body limits](https://vercel.com/docs/errors/function_payload_too_large).

## Existing R2 images

Use URLs previously returned by authenticated `POST /api/media/upload` for this
user. JSON avoids the combined multipart upload limit:

```json
{
  "text": "Final approved Reel Library post text",
  "imageUrls": [
    "https://YOUR_R2_PUBLIC_HOST/media/YOUR_USER_ID/first.png",
    "https://YOUR_R2_PUBLIC_HOST/media/YOUR_USER_ID/second.png"
  ]
}
```

Save as `post.json`, then, **only when authorized to publish**:

```sh
curl --silent --show-error --fail-with-body \
  --cookie "$PE_COOKIE_JAR" \
  --header 'Content-Type: application/json' \
  --data-binary @post.json \
  "$PE_BASE_URL/api/linkedin/posts"
```

URLs must be HTTPS under the configured `R2_PUBLIC_URL` (including any base
path) and `/media/{authenticated-user-id}/`. Arbitrary external URLs, other
users' files, URL credentials/query strings, and redirects are rejected. Every
image is fetched and validated before LinkedIn uploads begin. A missing image
fails the entire request. JSON bodies are capped at 4 MiB. Multipart may also
contain one `imageUrls` field holding a JSON array; files precede URLs in that
case. The combined image count is capped at 20.

## Responses and retries

Success is HTTP 201 with `{"success":true,"platformPostId":"urn:li:share:..."}`.
The author always comes from the connection saved for the authenticated user;
the caller cannot supply a member ID, access token, or target platform. No new
database schema is required. Browser cookie auth needs no new variables; the
optional machine auth uses the two variables documented above. Direct posts are not
inserted into the GitHub-derived posts table or shown in its draft/history UI.

HTTP 400/413/415 indicates invalid input, 401 indicates an invalid session or
expired/rejected LinkedIn authorization, 409 indicates no usable saved
connection, 422 indicates an R2 download failure, 429 indicates LinkedIn rate
limiting, and 502 indicates another LinkedIn publishing failure. Error responses
exclude provider bodies and signed upload URLs. There is no automatic retry,
token refresh, scheduling, or idempotency store. If a publishing response is
lost or fails, check LinkedIn before retrying to avoid duplicates. Failed image
uploads can leave unpublished LinkedIn assets.

## Connection check and reconnect

Sign in to the existing app and open **Settings** to inspect the LinkedIn
connection without opening the LinkedIn feed. `GET /api/social/connections` uses
the same login cookie and returns connection presence and username. It does
not currently expose expiry. Machine auth does not authorize that endpoint.
With authorized read-only Turso access, inspect
only metadata, never token columns:

```sql
SELECT user_id, platform_user_id, platform_username, token_expires_at, created_at
FROM social_connections WHERE platform = 'linkedin';
```

If missing, expired, revoked, or publishing returns an authorization failure:

1. Sign in at `https://post-everywhere-lake.vercel.app` and open **Settings →
   Social Accounts**.
2. If LinkedIn still says Connected but its token is expired/revoked, click
   **Disconnect** on that LinkedIn card, then **Connect LinkedIn**. If it is
   already disconnected, click **Connect LinkedIn**. The app calls authenticated
   `GET /api/social/linkedin/auth`; follow its returned `authUrl` if using the API.
3. On LinkedIn's consent page, sign in to the intended personal account and
   approve `profile`, `openid`, and `w_member_social`.
4. The LinkedIn app's authorized redirect URL must exactly match
   `{APP_BASE_URL}/api/social/linkedin/callback`. For the production base above,
   that is `https://post-everywhere-lake.vercel.app/api/social/linkedin/callback`.
5. Confirm the callback returns to `/settings?connected=linkedin` and Settings
   shows the intended member. Do not publish a verification post.

Required existing server configuration names: `TURSO_DATABASE_URL`,
`TURSO_AUTH_TOKEN`, `JWT_SECRET`, `ENCRYPTION_KEY`, `APP_BASE_URL`,
`GITHUB_WEBHOOK_SECRET`, and `OPENAI_API_KEY` (the last two are existing startup
requirements; this endpoint does not call GitHub or OpenAI).
`LINKEDIN_CLIENT_ID` / `LINKEDIN_CLIENT_SECRET` support OAuth reconnect.
`R2_PUBLIC_URL` is needed only for the URL input mode. Existing R2 uploads also
require `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and
`R2_BUCKET_NAME`. Direct multipart publishing needs no R2 credentials.

The existing LinkedIn API version `202601` is retained. Its documented sunset
is January 15, 2027; plan a separately reviewed upgrade before then.
[LinkedIn Images API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api?view=li-lms-2026-01),
[MultiImage API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/multiimage-post-api?view=li-lms-2026-01).

## Local verification

Use Node 22 and pnpm 10.29.3. `pnpm test` runs mocked network tests and in-memory
database tests; `pnpm typecheck` and `pnpm build` check the app locally. Do not run
the publishing curl commands as tests. No production credentials are needed for
the tests, typecheck, or build.
