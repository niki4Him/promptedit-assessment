# PromptEdit assessment

[Open the live application](https://promptedit-assessment.onrender.com) · [Render deployment and configuration](DEPLOYMENT.md) · [Pixelforge API reference](https://pixelforge.promptedit.dev/docs)

PromptEdit uses Laravel 13, Vue, and Inertia to submit asynchronous Pixelforge image generations and show their status, estimated charge, and final charge. Pixelforge is simulated: its images are placeholders and no real money is charged.

## Reviewer access

Use the pre-verified demo account supplied privately with the assessment submission, then open **Generations**. Its history contains completed examples. Demo credentials and the Pixelforge account email are provided privately; neither belongs in this repository.

The deployed demo does not send email (`MAIL_MAILER=array`). Ordinary registrations remain unverified and cannot use Generations, and email password resets are not delivered. Email verification has not been disabled. A runtime-only, opt-in `demo:provision` command creates a pre-verified reviewer account without changing existing users or sending mail. See [the provisioning instructions](DEPLOYMENT.md#provision-one-verified-reviewer-account-no-email-service); no SMTP service or custom domain is needed for assessment access.

## Local setup

Use PHP 8.4.1 or newer with Composer 2, Node 24.11+ on the Node 24 line, npm, and PDO SQLite.

```sh
composer install
cp .env.example .env
php artisan key:generate
touch database/database.sqlite
php artisan migrate
npm ci
npm run build
php artisan serve
```

Create `.env` on a fresh checkout. Set `PIXELFORGE_API_KEY` to enable submissions and `PIXELFORGE_WEBHOOK_SECRET` to the matching key's webhook signing secret. Leave `PIXELFORGE_BASE_URL` unset or use `https://pixelforge.promptedit.dev`, **without `/v1`**; the client adds versioned endpoint paths itself. Local webhook delivery requires a public tunnel pointing to `/webhooks/pixelforge`.

For local demo access without email, supply `DEMO_ACCOUNT_EMAIL` and `DEMO_ACCOUNT_PASSWORD` securely in the process environment and run `php artisan demo:provision --no-interaction`. Use a new email and a unique 16–72 character ASCII password containing upper/lowercase letters, a number, and a symbol. Remove both variables after provisioning. No credentials are printed, and existing accounts are never verified or reset by this command.

## Architecture and pricing decisions

- Controllers validate requests and delegate to focused actions for submission, snapshot settlement, webhook handling, and recovery. The provider client owns HTTP authentication, timeouts, retries, and response decoding.
- Preview estimates use provider pricing cached for 60 seconds. Changing any pricing input immediately invalidates the displayed estimate; only a successful estimate for the current inputs permits submission. Stale responses cannot enable submission. The server independently validates the request and fetches pricing again; client-supplied monetary values are ignored.
- Estimates use Unicode prompt length, exact reference/output token rules, and the midpoint of the provider's reasoning-token range. Actual charges use completed-generation token usage and the rates frozen on that generation, not later pricing changes.
- Amounts are integer USD nanodollars. Provider cost is calculated exactly; the 25% markup is rounded half up once to the nearest nanodollar. Failed generations settle at zero; pending generations have no final amount.
- Each submission is saved before contacting Pixelforge, with a unique idempotency key and local ID in provider metadata. Recovery reuses the saved request and key after uncertain outcomes instead of creating a second generation.
- Webhooks verify HMAC-SHA256 over the raw body with a five-minute timestamp tolerance. Event receipts and generation settlement share a database transaction; unique event IDs, row locks, and terminal-state guards prevent duplicate settlement and stale status regressions.
- History is scoped to the signed-in user and paginated. While visible generations are pending, Inertia reloads history every five seconds. The **Check status** / **Retry submission** control supports manual recovery if delivery fails.

## Testing and quality checks

Tests use fakes and need no provider credentials. The frontend regression tests use Node's built-in runner and the existing Vue/TypeScript compilers to exercise the actual form setup with deterministic timers and controlled transport responses; they send no network requests.

```sh
php artisan test
vendor/bin/pint --test
vendor/bin/phpstan analyse --memory-limit=512M
npm run test:frontend
npm run check
npm run types:check
npm run build
composer validate --strict --no-check-publish
git diff --check
```

`composer ci:check` runs frontend formatting/linting, TypeScript, frontend regression tests, PHP formatting/static analysis, and PHP tests. The production frontend build runs during setup/deployment. PHP tests use SQLite; production uses PostgreSQL.

## Deployment and known limitations

The live application runs on **Render Free**, using the repository Dockerfile, FrankenPHP with three request threads, and managed PostgreSQL. Node and Composer are build-time tools. Startup applies migrations before serving traffic. Sessions and cache use PostgreSQL. Render terminates TLS. See [DEPLOYMENT.md](DEPLOYMENT.md) for all runtime variables, webhook configuration, health checks, and reviewer-account provisioning. Earlier Laravel Cloud deployment notes are superseded by these Render instructions.

- Free instances sleep after inactivity, so a cold request may be slow. Webhook retries and manual recovery handle missed deliveries; no separate queue worker is required for this integration.
- Free Render PostgreSQL expires 30 days after creation. Keep the assessment deployment/database available throughout the review window.
- Image URLs expire 24 hours after completion. History retains status and costs and clearly labels expired images. This is permitted by the assessment; durable image storage is intentionally omitted.
- Provider rate/concurrency limits and transient errors can leave a submission pending for recovery. Retrying recovery reuses its idempotency key; submitting the form again creates a new logical request.
- Admin reports, balances, and credit purchases are optional stretch goals and are not implemented.
