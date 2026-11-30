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

`POST /api/linkedin/posts` publishes immediately using the signed-in user's saved
LinkedIn connection. It does not create a GitHub draft, call an AI service, or
require a new API key. Do not run publishing examples until Jonathan authorizes
an actual post. These examples were documented only; verification uses mocks.

## Authenticate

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
fails the entire request. JSON bodies are capped at 64 KiB. Multipart may also
contain one `imageUrls` field holding a JSON array; files precede URLs in that
case. The combined image count is capped at 20.

## Responses and retries

Success is HTTP 201 with `{"success":true,"platformPostId":"urn:li:share:..."}`.
The author always comes from the connection saved for the authenticated user;
the caller cannot supply a member ID, access token, or target platform. No new
database schema or environment variables are required. Direct posts are not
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
not currently expose expiry. With authorized read-only Turso access, inspect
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
