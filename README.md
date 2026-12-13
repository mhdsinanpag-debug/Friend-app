# Friends

Friends is a mobile-number-based social app for India. It includes a native Kotlin/Jetpack Compose Android client, a React web client, and a shared Node.js API. Friends can exchange messages and make free in-app audio or video calls. Separate monthly subscriptions cover celebrity calls and event hosting. Event discovery and RSVP are free.

## Local development

Install Node.js 24 or newer, Docker Compose, JDK 17 or newer, and Android SDK Platform 35 for the native client.

```sh
npm ci
cp .env.example .env
chmod a+r server/schema.sql
docker compose up -d
npm run api
```

Run `npm run dev` in a second terminal and open `http://localhost:3000`. Use a valid-format Indian mobile number and verification code `123456` with the development configuration. Sign in as two different numbers in separate browser profiles, enable discovery under Settings, then send and accept a friend request. Dev OTP must stay disabled on any production or externally accessible deployment.

Open `android/` in Android Studio or use `cd android && ./gradlew assembleDebug` to check the build. The Android emulator points to the web/API proxy on `http://10.0.2.2:3000` by default. For a physical device, pass an address it can reach with `-PfriendsApiUrl=https://friends.example`. The API's `LIVEKIT_URL` must also be reachable by each client. For example, `localhost` works for a same-machine browser, while an emulator or physical phone needs a reachable LiveKit host. For the local Compose LiveKit server, set `LIVEKIT_NODE_IP` to an address the media clients can reach before starting it. Configure a managed WSS endpoint and TURN for remote media testing.

The Compose stack installs the schema on first startup. To apply its idempotent SQL to an existing local database, run:

```sh
docker compose exec -T db psql -U friends -d friends < server/schema.sql
```

## Features and limits

- Mobile number lookup requires explicit opt-in. Friend calls use internet media and support up to 12 simultaneous members.
- A celebrity subscription covers one 15-minute private call per billing cycle. A slot must be within the paid period and has a single booking. Cancellation before the slot returns that cycle's entitlement.
- An organizer subscription lets an individual or company representative create and publish events. Online events support a host and up to 50 viewers. Nearby search uses PostGIS, with 5, 25 and 50 km radii or an exact city fallback.
- Android incoming calls use FCM notifications. The web receives incoming calls while the client is connected.
- Admin API endpoints configure celebrity and organizer products and review reported users or messages. There is no public admin registration.

## Provider configuration

Set production environment variables in the hosting platform's secret manager. Set `NODE_ENV=production`, turn off `DEV_OTP`, and use a new random `OTP_SECRET`. Serve the web build (`npm run build`) over HTTPS, with same-origin routes for `/v1/*` and `/socket.io/*`, including WebSocket upgrades. Keep Redis and PostGIS private. Set up database backups, test restoration, and monitor OTP, API 5xx, media join and provider notification failures. Use a matching LiveKit API key, secret, public WSS URL and, when needed, an internal management URL.

Set up the following provider accounts before release:

- **SMS** — Register the Indian DLT sender and OTP template with MSG91. Set `MSG91_AUTH_KEY` and `MSG91_TEMPLATE_ID`, then verify delivery and expiry with a real Indian number.
- **Firebase** — Register the Android app, provide `android/app/google-services.json` locally, and grant the API's Google service account Firebase messaging access. The native app conditionally loads Firebase configuration when present.
- **Razorpay** — Create one INR recurring plan for the organizer subscription and one per enabled celebrity. Configure checkout and webhook secrets. Subscribe `/v1/webhooks/razorpay` to subscription status and full-refund events. Start with test-mode keys and plans.
- **Google Play** — Create matching monthly subscription products and base plans under the app's package. Configure Android Publisher API access for the server and authenticated Pub/Sub push to `/v1/webhooks/play`. Set the service-account email and exact audience in `PLAY_PUSH_EMAIL` and `PLAY_PUSH_AUDIENCE`. Android sandbox purchases require a Play test track or authorized license tester and matching products on the test account.

To provision a catalog, configure `ADMIN_PHONE` before that number first signs in. Obtain the administrator's session through the normal OTP flow and authorize requests with `Authorization: Bearer <token>`. Each celebrity signs in first and can retrieve their account ID from `GET /v1/me`.

| Operation | Request |
| --- | --- |
| Organizer plan | `PUT /v1/admin/products/organizer` with `amount` in paise, `razorpayPlan`, and `playProduct` |
| Celebrity approval | `PUT /v1/admin/products/<product-id>` with the same fields plus `celebrity` set to their account ID |
| Disable a plan | Send the same product configuration with `enabled: false` |
| Report review | `GET /v1/admin/reports` and `POST /v1/admin/reports/<report-id>/resolve` |

Keep the prices in the local catalog aligned with each provider. Run test purchases including renewal, cancellation, expiry and refund before enabling live checkout. The integration test exercises database entitlements, not a paid customer transaction.

## Deploy the web client to Vercel

The included Vercel configuration builds the React client to `dist`. Import this repository or deploy it from the root with the Vercel CLI. Vercel serves the client, while the Node.js API must run on a host that supports persistent WebSockets with PostGIS, Redis and LiveKit configured. Set `API_HOST=0.0.0.0` on that host if the hosting platform routes traffic directly to the application port.

Set the Vercel build variable `VITE_API_ORIGIN` to the API's HTTPS origin and redeploy. Set `WEB_ORIGINS` on the API to the exact trusted Vercel web origin, including any custom domains that serve the client. Keep the remaining API secrets on the backend host. Without the API origin set, the Vercel build displays the web sign-in screen with sign-in disabled.

## Verification

Run `npm run check` and `npm run build`. With the local Compose stack and development API running, use a disposable database for:

```sh
node --env-file=.env tests/integration.mjs
```

The test creates synthetic Indian-number accounts, messages, a celebrity, test entitlements and events. It checks friend discovery privacy, chat delivery, call and event room grants, blocking, booking races, nearby search and RSVP capacity. Device acceptance also requires one physical Android phone and one browser, testing camera and microphone denial, push delivery, media exchange, disconnection and reconnection.

### Deploy the API to Railway

Deploy this directory using the Dockerfile and Railway configuration. The container listens on Railway's injected `PORT`. Attach a PostgreSQL 16+ service with PostGIS available and a Redis service. Apply `server/schema.sql` using the database owner before the first API deployment. Connect the API service to the internal database and Redis endpoints using `DATABASE_URL` and `REDIS_URL`.

Set `OTP_SECRET`, the MSG91 key and approved template ID, and the managed LiveKit URL and API credentials in the API service's variables. Use the Vercel web origin as `WEB_ORIGINS`. Generate an HTTPS domain on the Railway API service, check `/v1/health`, then set that origin as `VITE_API_ORIGIN` in Vercel and redeploy the web client.

### Firebase Phone Auth

For project `friends-2d164`, enable Phone sign-in and allow SMS to India in Firebase Authentication. Register the web client, add the Vercel hostname to Firebase Auth authorized domains, and set `VITE_FIREBASE_API_KEY` and `VITE_FIREBASE_APP_ID` in the Vercel build. Redeploy after connecting the production API origin.

On the API, set `AUTH_PROVIDER=firebase` and `FIREBASE_PROJECT_ID=friends-2d164`. Give its Google service account access to verify Firebase users and configure Application Default Credentials. The API exchanges a recently verified Firebase phone ID token for its existing Friends session. Accounts are matched to their verified mobile numbers.

Register Android package `com.friends.app` and its release SHA-1/SHA-256 fingerprints with Firebase. Supply that app's `google-services.json` locally and build with `-PfriendsFirebasePhoneAuth=true`. Cloud Run deployments still need PostGIS, Redis, LiveKit and the applicable payment provider settings.

### Deploy the API to Render

Connect this repository to Render and create a Blueprint from `render.yaml`. It defines a Singapore web service, private Postgres and private Key Value. The API initializes the database schema on startup under a PostgreSQL advisory lock. Use an empty or existing Friends database with PostGIS available.

Add Firebase application credentials as a Render secret file named `google-application-credentials.json` and supply the managed LiveKit values. After the API passes `/v1/health`, connect its HTTPS origin to the Vercel client. Before live SMS use, confirm Firebase SMS billing and test phone sign-in.

Render Free Postgres expires 30 days after creation. Use the free stack for short-lived evaluation.
