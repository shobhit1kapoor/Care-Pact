# Readiness status

## Validated locally

- Patient-scoped PostgreSQL model with forced row-level security, immutable `patient_id` triggers, role enforcement, encrypted patient-prefixed object keys, filtered vector retrieval, and immutable audit history.
- Email verification/reset, Argon2id credentials, opaque database sessions, TOTP MFA/recovery codes, session revocation, caregiver invitations, account deletion, and owner-confirmed patient deletion.
- Dashboards, versioned timelines, proposed/verified medications, appointments, tasks, snooze, consent/access history, JSON export, FHIR preview/apply import and export, and permanent lifecycle controls.
- Malware-scanned document/audio upload, durable jobs, extraction/OCR, hosted NVIDIA embeddings, patient-filtered pgvector retrieval, automatic patient-matched fact import with provenance, patient-identity mismatch blocking, unverified medication labeling, voice review, and timeline confirmation.
- Timezone and quiet-hour reminder scheduling with persisted in-app, SMTP, and VAPID web-push delivery records and expired-subscription revocation.
- Deterministic emergency, diagnosis, medication-change, prompt-injection, cross-patient, unsupported-protocol, and unsupported-current-measurement rules execute before hosted AI.
- Prometheus metrics, API/web health checks, redacted structured logs, private MinIO, ClamAV, Redis/BullMQ, PostgreSQL/pgvector, development SMTP, and reproducible Docker Compose deployment.
- Browser checks passed for dashboard navigation, empty-state assistant, automatic document import details, security settings, patient access/notification/export/deletion controls, the blue/red/white theme, and zero browser console errors.
- Final local checks on July 31, 2026: 42 unit/regression tests pass, all workspace lint/type checks and production builds pass, `npm audit --omit=dev` reports zero vulnerabilities, Prometheus reports the API target `UP`, and all Compose services are running.
- Smart 40 passed 40/40 against the live hosted-NVIDIA application pipeline. The runner creates an isolated synthetic patient through public APIs and permanently removes its records and session. Actual JSON and the tagged PDF are in `packages/testing/reports/`.

## External deployment items

- NVIDIA currently lists `moonshotai/kimi-k2.6` for the supplied account but returns a provider-side `Function not found` response for inference. CarePilot keeps Kimi primary and uses the validated hosted NVIDIA `meta/llama-3.1-8b-instruct` fallback, recording requested model, served model, and fallback reason. This is still fully hosted NVIDIA; no local model is used.
- Hosted NVIDIA embeddings are operational through the OpenAI-compatible NVIDIA endpoint with `nvidia/nv-embedqa-e5-v5` when the dedicated embedding function is unavailable.
- Automatic speech transcription requires the deployment-specific `NVIDIA_ASR_BASE_URL`. Until supplied, recordings enter manual transcript review without fabricated text.
- Replace development SMTP, VAPID, database, object-storage, session, and NVIDIA credentials with independently generated secret-manager values before deployment. Set `COOKIE_SECURE=true` behind HTTPS.
- A production domain, TLS/reverse proxy, off-site encrypted backups, centralized log retention, alert routing, and restore drills require the target hosting environment.

## Before real health information

Complete independent penetration, accessibility, privacy/legal, clinical-safety, backup/restore, disaster-recovery, dependency/license, and operational reviews. The challenge environment is validated only with synthetic data and makes no healthcare-compliance certification claim.
