# Architecture

## Trust boundary

The web client never establishes patient identity or authorization by itself. A request is authenticated from an opaque cookie, the route patient UUID is parsed, and the API opens a database transaction with `app.user_id` set locally. PostgreSQL row-level policies then require active membership for every patient-owned read and write.

Conversation records, messages, timeline events, medications, appointments, tasks, documents, chunks, voice records, consents, deliveries, and audit records all carry `patient_id`. Object keys begin with `patients/{patientId}`. Queue jobs carry patient and initiating actor identifiers. An assistant conversation has a database uniqueness boundary for one patient and cannot be reassigned.

## Runtime services

- Next.js provides the responsive caregiver interface and PWA metadata.
- Fastify provides authenticated REST APIs, Zod validation, rate limits, security headers, structured errors, redacted logs, and OpenAPI documentation.
- PostgreSQL/pgvector stores relational records, versions, audit history, and embeddings.
- Redis/BullMQ stores durable document and voice jobs with bounded retries and retained failures.
- MinIO stores private document/audio bytes; ClamAV scans bytes before storage.
- The worker extracts native text, performs OCR, calls hosted NVIDIA embeddings and Speech NIM, and delivers persisted reminders through in-app records, SMTP, and VAPID web push.
- Hosted NVIDIA NIM keeps `moonshotai/kimi-k2.6` primary and uses a configured hosted NVIDIA fallback only for eligible provider-availability failures. Requested/served models and fallback reasons are audited. Citations are rejected unless their IDs were supplied in the authorized patient context.
- Prometheus scrapes bounded-route HTTP counters, latency histograms, and Node.js process metrics from the API.

## Failure behavior

NVIDIA timeouts, malformed structured output, and unknown citations are retried and can use only the configured hosted NVIDIA fallback; when no validated provider response is available the API returns `503 AI_UNAVAILABLE`. Failed background jobs retain their error and status for review. Missing hosted ASR enters explicit manual review. Reminder delivery records use idempotency keys and preserve failure details for retries.
