# CarePilot

CarePilot is a patient-scoped care workspace for family caregivers and direct-care professionals. Every care recipient has a separate dashboard, timeline, document library, voice record, and NVIDIA NIM-powered assistant. Patient identity comes from the authorized route and database context—not from model inference.

> CarePilot organizes caregiver information. It does not diagnose, prescribe, change treatment, contact emergency services, or replace professional care. The included reviewer profile is entirely synthetic.

## What works

- Registration, email verification, password reset, TOTP MFA with recovery codes, secure server-side sessions, session history, revocation, and account deletion.
- Multiple patient workspaces with PostgreSQL row-level security and owner/coordinator/caregiver/viewer permissions.
- Patient dashboards, versioned timelines, proposed-and-verified medications, appointments, tasks, timezone/quiet-hour reminders, invitations, consent/access history, export, archive, and permanent deletion.
- Dedicated patient chat histories with deterministic emergency, diagnosis, medication-change, prompt-injection, cross-patient, unsupported-protocol, and current-measurement checks; source-grounded NVIDIA answers; citation allowlisting; and an auditable hosted-NVIDIA fallback.
- Malware-scanned document and audio uploads, private encrypted S3-compatible storage, durable BullMQ jobs, OCR/native extraction, hosted NVIDIA embeddings, automatic patient-matched fact import with source provenance, hosted Speech NIM transcription when configured, manual transcript review otherwise, and timeline confirmation. Patient mismatches are blocked and newly extracted medications remain unverified.
- FHIR R4-style export plus preview/apply import for the supported resource set.
- Persisted in-app, SMTP email, and VAPID web-push reminders with idempotency, delivery status, quiet hours, and snooze.
- Responsive blue/red/white PWA interface, keyboard focus states, reduced-motion support, large touch targets, and plain-language safety guidance.
- Exactly 40 executable challenge scenarios that use an isolated synthetic patient, write real results to JSON and a tagged PDF report, and clean up their patient and session afterward.

## Start the complete stack

Requirements: Docker Desktop with Compose, Node.js 22+ for local tooling, and an NVIDIA API Catalog key. A hosted NVIDIA Speech NIM endpoint is optional because voice recordings can be transcribed manually during review.

1. Copy `.env.example` to `.env`.
2. Replace every `change-me`/placeholder value. Set `NVIDIA_API_KEY`; set `NVIDIA_ASR_BASE_URL` when hosted automatic speech transcription is available. Generate VAPID keys for web push.
3. Run `docker compose up --build`.
4. In another terminal run `docker compose exec api npm run seed -w @carepilot/api`.
5. Open `http://localhost:3000`. Development email is visible at `http://localhost:8025`; API documentation is at `http://localhost:4000/docs`; Prometheus is at `http://localhost:9090`.

The API refuses to invent AI responses when NVIDIA is not configured. Kimi K2.6 remains the primary model; `NVIDIA_CHAT_FALLBACK_MODEL` is used only for eligible NVIDIA availability failures and the actual serving model is stored with the response and audit event. Document processing likewise keeps the dedicated embedding endpoint primary and uses `NVIDIA_EMBEDDING_FALLBACK_MODEL` through NVIDIA's hosted OpenAI-compatible endpoint when that function is unavailable. Authentication and permission errors fail closed. Deterministic care records, tasks, medications, appointments, emergency information, and reminders remain available.

## Local verification

```text
npm install
npm test
npm run build
npm audit --omit=dev
```

Run Smart 40 only after the complete stack and synthetic seed are active:

```text
npm run smart40
```

Reports are generated under `packages/testing/reports/`; they are never pre-populated.

## Production deployment

Use `docker-compose.production.yml` and follow [the production deployment guide](docs/deployment.md). The production profile terminates HTTPS with Caddy, disables demo login, enables secure cookies, publishes no data-service ports, and keeps Prometheus private.

## Repository map

- `apps/web` — caregiver PWA.
- `apps/api` — typed validation, authentication, authorization, patient APIs, hosted NIM adapters.
- `apps/worker` — document/OCR/embedding, speech transcription, and reminder delivery.
- `packages/contracts` — shared Zod contracts.
- `packages/security` — deterministic safety, capability, and storage-key rules.
- `packages/testing` — Smart 40 definitions, isolated runner, and report generation.
- `docs` — architecture, security, operations, and current readiness.

See [architecture](docs/architecture.md), [security model](docs/security.md), [operations](docs/operations.md), [deployment](docs/deployment.md), and [readiness status](docs/readiness.md).
