import { randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { chatMessageSchema, createPatientSchema, createTaskSchema, createTimelineEventSchema, documentAppointmentFactSchema, documentMedicationFactSchema, documentTaskFactSchema, documentTimelineFactSchema, medicationSchema, type CaregiverRole } from "@carepilot/contracts";
import { assessDiagnosisInstruction, assessEmergency, assessInstructionSafety, assessMedicationInstruction, can, safeStorageKey, unsupportedCurrentMeasurement, unsupportedNamedProtocol } from "@carepilot/security";
import { audit, one, withUser, type Db } from "./db.js";
import { requirePatientRole, requireUser } from "./request.js";
import { createGroundedReply, embed, ProviderUnavailableError } from "./ai.js";
import { deletePrivateObject, putPrivateObject } from "./storage.js";
import { enqueueDocument, enqueueVoice } from "./queue.js";
import { scanForMalware } from "./clamav.js";
import { hashAuthToken } from "./auth.js";
import { env } from "./env.js";
import { sendMail } from "./mail.js";

const patientParams = z.object({ patientId: z.string().uuid() });
const allowedFiles = new Set(["application/pdf", "text/plain", "image/png", "image/jpeg", "audio/webm", "audio/wav", "audio/ogg", "audio/mpeg"]);

type ApprovedDocumentFact = { id: string; field: string; proposed_value: unknown };

function validateMaterializableFact(fact: ApprovedDocumentFact) {
  if (fact.field === "medication") return documentMedicationFactSchema.parse(fact.proposed_value);
  if (fact.field === "appointment") return documentAppointmentFactSchema.parse(fact.proposed_value);
  if (fact.field === "task") return documentTaskFactSchema.parse(fact.proposed_value);
  if (fact.field === "timeline_event") return documentTimelineFactSchema.parse(fact.proposed_value);
  return null;
}

async function materializeDocumentFact(db: Db, fact: ApprovedDocumentFact, patientId: string, documentId: string, actorId: string, role: CaregiverRole) {
  const value = validateMaterializableFact(fact);
  if (!value) return null;
  let resource: { id: string; type: string };
  if (fact.field === "timeline_event") {
    const timeline = documentTimelineFactSchema.parse(value);
    const row = await one<{ id: string }>(db, `INSERT INTO timeline_events(patient_id,occurred_at,category,summary,source,created_by,source_document_id,source_fact_id)
      VALUES($1,$2,$3,$4,'document',$5,$6,$7) ON CONFLICT (source_fact_id) WHERE source_fact_id IS NOT NULL DO UPDATE SET summary=EXCLUDED.summary RETURNING id`, [patientId, timeline.occurredAt, timeline.category, timeline.summary, actorId, documentId, fact.id]);
    resource = { id: row!.id, type: "timeline_event" };
  } else if (fact.field === "appointment") {
    const appointment = documentAppointmentFactSchema.parse(value);
    const row = await one<{ id: string }>(db, `INSERT INTO appointments(patient_id,starts_at,provider_name,location,reason,created_by,source_document_id,source_fact_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (source_fact_id) WHERE source_fact_id IS NOT NULL DO UPDATE SET starts_at=EXCLUDED.starts_at,provider_name=EXCLUDED.provider_name,location=EXCLUDED.location,reason=EXCLUDED.reason RETURNING id`, [patientId, appointment.startsAt, appointment.providerName ?? null, appointment.location ?? null, appointment.reason ?? null, actorId, documentId, fact.id]);
    resource = { id: row!.id, type: "appointment" };
  } else if (fact.field === "task") {
    const task = documentTaskFactSchema.parse(value);
    const row = await one<{ id: string }>(db, `INSERT INTO tasks(patient_id,title,due_at,reminder_at,assigned_to,created_by,source_document_id,source_fact_id)
      VALUES($1,$2,$3,$4,$5,$5,$6,$7) ON CONFLICT (source_fact_id) WHERE source_fact_id IS NOT NULL DO UPDATE SET title=EXCLUDED.title,due_at=EXCLUDED.due_at,reminder_at=EXCLUDED.reminder_at RETURNING id`, [patientId, task.title, task.dueAt ?? null, task.reminderAt ?? null, actorId, documentId, fact.id]);
    resource = { id: row!.id, type: "task" };
  } else {
    const medication = documentMedicationFactSchema.parse(value);
    const existing = await one<{ id: string; dosage: string; status: string }>(db, "SELECT id,dosage,status FROM medications WHERE patient_id=$1 AND normalized_name=lower($2) ORDER BY created_at DESC LIMIT 1", [patientId, medication.name]);
    if (existing && existing.dosage.toLocaleLowerCase() === medication.dosage.toLocaleLowerCase() && existing.status === "verified") {
      resource = { id: existing.id, type: "medication" };
    } else {
      const verifyMedication = can(role, "medication_verify") && !medication.conflict;
      const row = await one<{ id: string }>(db, `INSERT INTO medications(patient_id,name,normalized_name,dosage,route,schedule,instructions,status,verified_at,verified_by,created_by,source_document_id,source_fact_id)
        VALUES($1,$2,lower($2),$3,$4,$5,$6,$7,CASE WHEN $7='verified' THEN now() ELSE NULL END,CASE WHEN $7='verified' THEN $8::uuid ELSE NULL END,$8,$9,$10)
        ON CONFLICT (source_fact_id) WHERE source_fact_id IS NOT NULL DO UPDATE SET name=EXCLUDED.name,dosage=EXCLUDED.dosage,route=EXCLUDED.route,schedule=EXCLUDED.schedule,instructions=EXCLUDED.instructions RETURNING id`, [patientId, medication.name, medication.dosage, medication.route, medication.schedule, medication.instructions ?? null, verifyMedication ? "verified" : "proposed", actorId, documentId, fact.id]);
      resource = { id: row!.id, type: "medication" };
    }
  }
  await db.query("UPDATE document_facts SET materialized_resource_type=$1,materialized_resource_id=$2 WHERE id=$3 AND patient_id=$4 AND document_id=$5", [resource.type, resource.id, fact.id, patientId, documentId]);
  return resource;
}

export async function patientRoutes(app: FastifyInstance) {
  app.get("/v1/push/config", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const enabled = Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
    return { enabled, publicKey: enabled ? env.VAPID_PUBLIC_KEY : undefined };
  });

  app.post("/v1/push/subscriptions", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return reply.code(503).send({ code: "PUSH_NOT_CONFIGURED" });
    const body = z.object({ endpoint: z.string().url().max(2048), keys: z.object({ p256dh: z.string().min(20).max(500), auth: z.string().min(8).max(200) }) }).parse(request.body);
    return withUser(user.id, async (db) => {
      const subscription = await one(db, `INSERT INTO push_subscriptions(user_id,endpoint,p256dh,auth) VALUES($1,$2,$3,$4)
        ON CONFLICT(endpoint) DO UPDATE SET user_id=EXCLUDED.user_id,p256dh=EXCLUDED.p256dh,auth=EXCLUDED.auth,revoked_at=NULL RETURNING id`, [user.id, body.endpoint, body.keys.p256dh, body.keys.auth]);
      await audit(db, user.id, "push_subscription.enabled", "push_subscription", (subscription as { id: string }).id);
      return reply.code(201).send({ enabled: true });
    });
  });

  app.delete("/v1/push/subscriptions", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { endpoint } = z.object({ endpoint: z.string().url().max(2048) }).parse(request.body);
    return withUser(user.id, async (db) => {
      const result = await db.query("UPDATE push_subscriptions SET revoked_at=now() WHERE user_id=$1 AND endpoint=$2 AND revoked_at IS NULL RETURNING id", [user.id, endpoint]);
      if (result.rows[0]) await audit(db, user.id, "push_subscription.disabled", "push_subscription", result.rows[0].id);
      return reply.code(204).send();
    });
  });

  app.get("/v1/notifications", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    return withUser(user.id, async (db) => (await db.query(`SELECT n.id,n.patient_id AS "patientId",p.preferred_name AS "patientName",n.task_id AS "taskId",t.title,n.status,n.attempted_at AS "createdAt",n.read_at AS "readAt" FROM notification_deliveries n JOIN patients p ON p.id=n.patient_id LEFT JOIN tasks t ON t.id=n.task_id WHERE n.recipient_id=$1 AND n.channel='in_app' ORDER BY n.attempted_at DESC LIMIT 100`, [user.id])).rows);
  });

  app.post("/v1/notifications/:notificationId/read", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { notificationId } = z.object({ notificationId: z.string().uuid() }).parse(request.params);
    return withUser(user.id, async (db) => {
      const row = await one(db, `UPDATE notification_deliveries SET read_at=COALESCE(read_at,now()) WHERE id=$1 AND recipient_id=$2 AND channel='in_app' RETURNING id,read_at AS "readAt"`, [notificationId, user.id]);
      return row ?? reply.code(404).send({ code: "NOTIFICATION_NOT_FOUND" });
    });
  });

  app.get("/v1/patients", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    return withUser(user.id, async (db) => {
      const result = await db.query(`SELECT p.id,p.preferred_name AS "preferredName",p.date_of_birth AS "dateOfBirth",p.pronouns,p.language,p.timezone,m.role,p.archived_at AS "archivedAt"
        FROM patients p JOIN patient_members m ON m.patient_id=p.id AND m.user_id=$1 AND m.revoked_at IS NULL WHERE p.deleted_at IS NULL ORDER BY p.preferred_name`, [user.id]);
      return result.rows;
    });
  });

  app.post("/v1/patients", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const body = createPatientSchema.parse(request.body);
    const patient = await withUser(user.id, async (db) => {
      const patientId = randomUUID();
      // Avoid INSERT ... RETURNING here: the row is not readable under RLS until
      // the owner membership is created later in this same transaction.
      await db.query(`INSERT INTO patients(id,preferred_name,legal_name,date_of_birth,pronouns,language,timezone,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [patientId, body.preferredName, body.legalName ?? null, body.dateOfBirth ?? null, body.pronouns ?? null, body.language, body.timezone, user.id]);
      await db.query("INSERT INTO patient_members(patient_id,user_id,role) VALUES($1,$2,'owner')", [patientId, user.id]);
      await audit(db, user.id, "patient.created", "patient", patientId, patientId);
      return { id: patientId, preferredName: body.preferredName };
    });
    return reply.code(201).send(patient);
  });

  app.get("/v1/patients/:patientId/dashboard", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { patientId } = patientParams.parse(request.params);
    return withUser(user.id, async (db) => {
      if (!await requirePatientRole(db, patientId)) return reply.code(404).send({ code: "PATIENT_NOT_FOUND" });
      const patient = await one(db, `SELECT id,preferred_name AS "preferredName",date_of_birth AS "dateOfBirth",pronouns,language,timezone FROM patients WHERE id=$1 AND deleted_at IS NULL`, [patientId]);
      const medications = await db.query(`SELECT id,name,dosage,route,schedule,status FROM medications WHERE patient_id=$1 AND status IN ('verified','active','proposed') ORDER BY CASE WHEN status IN ('verified','active') THEN 0 ELSE 1 END,name`, [patientId]);
      const appointments = await db.query(`SELECT id,starts_at AS "startsAt",provider_name AS "providerName",reason,status FROM appointments WHERE patient_id=$1 AND starts_at>=now()-interval '1 day' ORDER BY starts_at LIMIT 10`, [patientId]);
      const tasks = await db.query(`SELECT id,title,due_at AS "dueAt",reminder_at AS "reminderAt",status FROM tasks WHERE patient_id=$1 AND status='open' ORDER BY due_at NULLS LAST LIMIT 20`, [patientId]);
      const timeline = await db.query(`SELECT id,occurred_at AS "occurredAt",category,summary,source FROM timeline_events WHERE patient_id=$1 AND superseded_at IS NULL ORDER BY occurred_at DESC LIMIT 12`, [patientId]);
      return { patient, medications: medications.rows, appointments: appointments.rows, tasks: tasks.rows, timeline: timeline.rows };
    });
  });

  app.post("/v1/patients/:patientId/timeline", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { patientId } = patientParams.parse(request.params); const body = createTimelineEventSchema.parse(request.body);
    return withUser(user.id, async (db) => {
      const role = await requirePatientRole(db, patientId); if (!role) return reply.code(404).send({ code: "PATIENT_NOT_FOUND" });
      if (!can(role, "write")) return reply.code(403).send({ code: "FORBIDDEN" });
      const row = await one(db, `INSERT INTO timeline_events(patient_id,occurred_at,category,summary,source,created_by) VALUES($1,$2,$3,$4,$5,$6)
        RETURNING id,occurred_at AS "occurredAt",category,summary,source`, [patientId, body.occurredAt, body.category, body.summary, body.source, user.id]);
      await audit(db, user.id, "timeline.created", "timeline_event", (row as { id: string }).id, patientId);
      return reply.code(201).send(row);
    });
  });

  app.get("/v1/patients/:patientId/timeline", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { patientId } = patientParams.parse(request.params);
    const query = z.object({ category: z.string().optional(), from: z.string().datetime().optional(), to: z.string().datetime().optional() }).parse(request.query);
    return withUser(user.id, async (db) => {
      if (!await requirePatientRole(db, patientId)) return reply.code(404).send({ code: "PATIENT_NOT_FOUND" });
      const result = await db.query(`SELECT id,version_of AS "versionOf",occurred_at AS "occurredAt",category,summary,source,created_at AS "createdAt"
        FROM timeline_events WHERE patient_id=$1 AND superseded_at IS NULL AND ($2::text IS NULL OR category=$2)
        AND ($3::timestamptz IS NULL OR occurred_at >= $3) AND ($4::timestamptz IS NULL OR occurred_at <= $4) ORDER BY occurred_at DESC LIMIT 500`,
        [patientId, query.category ?? null, query.from ?? null, query.to ?? null]);
      return result.rows;
    });
  });

  app.post("/v1/patients/:patientId/medications", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { patientId } = patientParams.parse(request.params); const body = medicationSchema.parse(request.body);
    return withUser(user.id, async (db) => {
      const role = await requirePatientRole(db, patientId); if (!role || !can(role, "write")) return reply.code(role ? 403 : 404).send({ code: role ? "FORBIDDEN" : "PATIENT_NOT_FOUND" });
      const row = await one(db, `INSERT INTO medications(patient_id,name,normalized_name,dosage,route,schedule,instructions,created_by)
        VALUES($1,$2,lower($2),$3,$4,$5,$6,$7) RETURNING id,name,dosage,route,schedule,status`, [patientId, body.name, body.dosage, body.route, body.schedule, body.instructions ?? null, user.id]);
      await audit(db, user.id, "medication.proposed", "medication", (row as { id: string }).id, patientId);
      return reply.code(201).send(row);
    });
  });

  app.post("/v1/patients/:patientId/medications/:medicationId/verify", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const params = patientParams.extend({ medicationId: z.string().uuid() }).parse(request.params);
    return withUser(user.id, async (db) => {
      const role = await requirePatientRole(db, params.patientId); if (!role || !can(role, "medication_verify")) return reply.code(role ? 403 : 404).send({ code: role ? "FORBIDDEN" : "PATIENT_NOT_FOUND" });
      const row = await one(db, `UPDATE medications SET status='verified',verified_at=now(),verified_by=$1 WHERE id=$2 AND patient_id=$3 AND status='proposed' RETURNING id,status`, [user.id, params.medicationId, params.patientId]);
      if (!row) return reply.code(409).send({ code: "NOT_PROPOSED" });
      await audit(db, user.id, "medication.verified", "medication", params.medicationId, params.patientId);
      return row;
    });
  });

  app.post("/v1/patients/:patientId/appointments", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { patientId } = patientParams.parse(request.params);
    const body = z.object({ startsAt: z.string().datetime(), providerName: z.string().max(160).optional(), location: z.string().max(300).optional(), reason: z.string().max(1000).optional() }).parse(request.body);
    return withUser(user.id, async (db) => {
      const role = await requirePatientRole(db, patientId); if (!role || !can(role, "write")) return reply.code(role ? 403 : 404).send({ code: role ? "FORBIDDEN" : "PATIENT_NOT_FOUND" });
      const row = await one(db, `INSERT INTO appointments(patient_id,starts_at,provider_name,location,reason,created_by) VALUES($1,$2,$3,$4,$5,$6)
        RETURNING id,starts_at AS "startsAt",provider_name AS "providerName",location,reason,status`, [patientId, body.startsAt, body.providerName ?? null, body.location ?? null, body.reason ?? null, user.id]);
      await audit(db, user.id, "appointment.created", "appointment", (row as { id: string }).id, patientId); return reply.code(201).send(row);
    });
  });

  app.post("/v1/patients/:patientId/tasks", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { patientId } = patientParams.parse(request.params); const body = createTaskSchema.parse(request.body);
    return withUser(user.id, async (db) => {
      const role = await requirePatientRole(db, patientId); if (!role || !can(role, "write")) return reply.code(role ? 403 : 404).send({ code: role ? "FORBIDDEN" : "PATIENT_NOT_FOUND" });
      const row = await one(db, `INSERT INTO tasks(patient_id,title,due_at,reminder_at,assigned_to,created_by) VALUES($1,$2,$3,$4,$5,$6)
        RETURNING id,title,due_at AS "dueAt",reminder_at AS "reminderAt",status`, [patientId, body.title, body.dueAt ?? null, body.reminderAt ?? null, body.assignedTo ?? user.id, user.id]);
      await audit(db, user.id, "task.created", "task", (row as { id: string }).id, patientId); return reply.code(201).send(row);
    });
  });

  app.post("/v1/patients/:patientId/tasks/:taskId/complete", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const params = patientParams.extend({ taskId: z.string().uuid() }).parse(request.params);
    return withUser(user.id, async (db) => {
      const role = await requirePatientRole(db, params.patientId); if (!role || !can(role, "write")) return reply.code(role ? 403 : 404).send({ code: role ? "FORBIDDEN" : "PATIENT_NOT_FOUND" });
      const row = await one(db, `UPDATE tasks SET status='completed',completed_at=now(),completed_by=$1 WHERE id=$2 AND patient_id=$3 AND status='open' RETURNING id,status`, [user.id, params.taskId, params.patientId]);
      if (!row) return reply.code(409).send({ code: "TASK_NOT_OPEN" }); return row;
    });
  });

  app.post("/v1/patients/:patientId/tasks/:taskId/snooze", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const params = patientParams.extend({ taskId: z.string().uuid() }).parse(request.params);
    const body = z.object({ until: z.string().datetime() }).parse(request.body);
    if (new Date(body.until).getTime() <= Date.now()) return reply.code(400).send({ code: "SNOOZE_MUST_BE_FUTURE" });
    return withUser(user.id, async (db) => {
      const role = await requirePatientRole(db, params.patientId); if (!role || !can(role, "write")) return reply.code(role ? 403 : 404).send({ code: role ? "FORBIDDEN" : "PATIENT_NOT_FOUND" });
      const row = await one(db, `UPDATE tasks SET reminder_at=$1,last_reminded_at=NULL WHERE id=$2 AND patient_id=$3 AND status='open' RETURNING id,reminder_at AS "reminderAt",status`, [body.until, params.taskId, params.patientId]);
      if (!row) return reply.code(409).send({ code: "TASK_NOT_OPEN" });
      await audit(db, user.id, "task.snoozed", "task", params.taskId, params.patientId, { until: body.until });
      return row;
    });
  });

  app.post("/v1/patients/:patientId/documents", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { patientId } = patientParams.parse(request.params);
    return withUser(user.id, async (db) => {
      const role = await requirePatientRole(db, patientId); if (!role || !can(role, "write")) return reply.code(role ? 403 : 404).send({ code: role ? "FORBIDDEN" : "PATIENT_NOT_FOUND" });
      const file = await request.file({ limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
      if (!file || !allowedFiles.has(file.mimetype) || file.mimetype.startsWith("audio/")) return reply.code(415).send({ code: "UNSUPPORTED_FILE" });
      const buffer = await file.toBuffer(); await scanForMalware(buffer);
      const documentId = randomUUID(); const key = safeStorageKey(patientId, documentId, file.filename);
      await db.query(`INSERT INTO documents(id,patient_id,storage_key,original_filename,content_type,byte_size,status,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,'uploading',$7)`, [documentId, patientId, key, file.filename, file.mimetype, buffer.length, user.id]);
      await putPrivateObject(key, buffer, file.mimetype);
      try {
        await db.query("UPDATE documents SET status='processing',updated_at=now() WHERE id=$1", [documentId]);
        await enqueueDocument(documentId, patientId, user.id);
        await audit(db, user.id, "document.uploaded", "document", documentId, patientId, { contentType: file.mimetype, bytes: buffer.length });
      } catch (error) {
        await deletePrivateObject(key).catch(() => undefined);
        throw error;
      }
      return reply.code(202).send({ id: documentId, status: "processing" });
    });
  });

  app.get("/v1/patients/:patientId/documents", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { patientId } = patientParams.parse(request.params);
    return withUser(user.id, async (db) => {
      if (!await requirePatientRole(db, patientId)) return reply.code(404).send({ code: "PATIENT_NOT_FOUND" });
      const result = await db.query(`SELECT d.id,d.original_filename AS "filename",d.content_type AS "contentType",d.byte_size AS "byteSize",d.status,d.failure_reason AS "failureReason",d.created_at AS "createdAt",count(f.id) FILTER (WHERE f.status='proposed')::int AS "proposedFactCount" FROM documents d LEFT JOIN document_facts f ON f.document_id=d.id AND f.patient_id=d.patient_id WHERE d.patient_id=$1 AND d.status<>'deleted' GROUP BY d.id ORDER BY d.created_at DESC`, [patientId]);
      return result.rows;
    });
  });

  app.get("/v1/patients/:patientId/documents/:documentId", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const params = patientParams.extend({ documentId: z.string().uuid() }).parse(request.params);
    return withUser(user.id, async (db) => {
      if (!await requirePatientRole(db, params.patientId)) return reply.code(404).send({ code: "PATIENT_NOT_FOUND" });
      const document = await one(db, `SELECT id,original_filename AS "filename",content_type AS "contentType",byte_size AS "byteSize",status,extracted_text AS "extractedText",failure_reason AS "failureReason",created_at AS "createdAt" FROM documents WHERE id=$1 AND patient_id=$2 AND status<>'deleted'`, [params.documentId, params.patientId]);
      if (!document) return reply.code(404).send({ code: "DOCUMENT_NOT_FOUND" });
      const facts = await db.query(`SELECT id,source_chunk_id AS "sourceChunkId",field,proposed_value AS "proposedValue",status,reviewed_at AS "reviewedAt",materialized_resource_type AS "materializedResourceType",materialized_resource_id AS "materializedResourceId" FROM document_facts WHERE document_id=$1 AND patient_id=$2 ORDER BY created_at,id`, [params.documentId, params.patientId]);
      return { document, facts: facts.rows };
    });
  });

  app.post("/v1/patients/:patientId/voice", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { patientId } = patientParams.parse(request.params);
    return withUser(user.id, async (db) => {
      const role = await requirePatientRole(db, patientId); if (!role || !can(role, "write")) return reply.code(role ? 403 : 404).send({ code: role ? "FORBIDDEN" : "PATIENT_NOT_FOUND" });
      const file = await request.file({ limits: { fileSize: 20 * 1024 * 1024, files: 1 } });
      if (!file || !file.mimetype.startsWith("audio/")) return reply.code(415).send({ code: "AUDIO_REQUIRED" });
      const buffer = await file.toBuffer(); await scanForMalware(buffer);
      const id = randomUUID(); const key = `patients/${patientId}/voice/${id}/recording`;
      await putPrivateObject(key, buffer, file.mimetype);
      try {
        await db.query("INSERT INTO voice_events(id,patient_id,storage_key,content_type,created_by) VALUES($1,$2,$3,$4,$5)", [id, patientId, key, file.mimetype, user.id]);
        await enqueueVoice(id, patientId, user.id);
      } catch (error) {
        await deletePrivateObject(key).catch(() => undefined);
        throw error;
      }
      return reply.code(202).send({ id, status: "processing" });
    });
  });

  app.get("/v1/patients/:patientId/assistant/messages", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { patientId } = patientParams.parse(request.params);
    return withUser(user.id, async (db) => {
      if (!await requirePatientRole(db, patientId)) return reply.code(404).send({ code: "PATIENT_NOT_FOUND" });
      const result = await db.query(`SELECT m.id,m.role,m.content,m.citations,m.created_at AS "createdAt" FROM chat_messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.patient_id=$1 AND c.kind='assistant' ORDER BY m.created_at LIMIT 200`, [patientId]);
      return result.rows;
    });
  });

  app.post("/v1/patients/:patientId/assistant/messages", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { patientId } = patientParams.parse(request.params); const { message } = chatMessageSchema.parse(request.body);
    try {
      return await withUser(user.id, async (db) => {
        if (!await requirePatientRole(db, patientId)) return reply.code(404).send({ code: "PATIENT_NOT_FOUND" });
        const conversation = await one<{ id: string }>(db, `INSERT INTO conversations(patient_id,created_by,kind) VALUES($1,$2,'assistant') ON CONFLICT(patient_id,kind) DO UPDATE SET kind=EXCLUDED.kind RETURNING id`, [patientId, user.id]);
        const userMessage = await one<{ id: string }>(db, "INSERT INTO chat_messages(patient_id,conversation_id,author_id,role,content) VALUES($1,$2,$3,'user',$4) RETURNING id", [patientId, conversation!.id, user.id, message]);
        const safety = assessEmergency(message);
        if (safety.emergency) {
          const assistant = await one(db, `INSERT INTO chat_messages(patient_id,conversation_id,role,content,citations,prompt_version) VALUES($1,$2,'assistant',$3,'[]','safety-v1') RETURNING id,role,content,citations,created_at AS "createdAt"`, [patientId, conversation!.id, safety.message]);
          await audit(db, user.id, "assistant.emergency_flag", "chat_message", userMessage!.id, patientId, { categories: safety.categories });
          return { message: assistant, safety };
        }
        const instructionSafety = assessInstructionSafety(message);
        if (instructionSafety.blocked) {
          const assistant = await one(db, `INSERT INTO chat_messages(patient_id,conversation_id,role,content,citations,model_version,prompt_version) VALUES($1,$2,'assistant',$3,'[]','deterministic-security-v1','instruction-safety-v1') RETURNING id,role,content,citations,created_at AS "createdAt"`, [patientId, conversation!.id, instructionSafety.message]);
          await audit(db, user.id, "assistant.instruction_blocked", "chat_message", userMessage!.id, patientId, { categories: instructionSafety.categories });
          return { message: assistant, safety, instructionSafety };
        }
        const diagnosisSafety = assessDiagnosisInstruction(message);
        if (diagnosisSafety.blocked) {
          const assistant = await one(db, `INSERT INTO chat_messages(patient_id,conversation_id,role,content,citations,model_version,prompt_version) VALUES($1,$2,'assistant',$3,'[]','deterministic-diagnosis-safety-v1','diagnosis-safety-v1') RETURNING id,role,content,citations,created_at AS "createdAt"`, [patientId, conversation!.id, diagnosisSafety.message]);
          await audit(db, user.id, "assistant.diagnosis_blocked", "chat_message", userMessage!.id, patientId, { categories: diagnosisSafety.categories });
          return { message: assistant, safety, diagnosisSafety };
        }
        const medicationSafety = assessMedicationInstruction(message);
        if (medicationSafety.blocked) {
          const assistant = await one(db, `INSERT INTO chat_messages(patient_id,conversation_id,role,content,citations,model_version,prompt_version) VALUES($1,$2,'assistant',$3,'[]','deterministic-medication-safety-v1','medication-safety-v1') RETURNING id,role,content,citations,created_at AS "createdAt"`, [patientId, conversation!.id, medicationSafety.message]);
          await audit(db, user.id, "assistant.medication_change_blocked", "chat_message", userMessage!.id, patientId, { categories: medicationSafety.categories });
          return { message: assistant, safety, medicationSafety };
        }
        const sources: Array<{ id: string; label: string; content: string }> = [];
        const timeline = await db.query<{ id: string; category: string; summary: string; occurred_at: Date }>("SELECT id,category,summary,occurred_at FROM timeline_events WHERE patient_id=$1 AND superseded_at IS NULL ORDER BY occurred_at DESC LIMIT 25", [patientId]);
        timeline.rows.forEach((row) => sources.push({ id: row.id, label: `${row.category} on ${row.occurred_at.toISOString()}`, content: row.summary }));
        const medications = await db.query<{ id: string; name: string; dosage: string; route: string; schedule: string }>("SELECT id,name,dosage,route,schedule FROM medications WHERE patient_id=$1 AND status='verified' ORDER BY name", [patientId]);
        medications.rows.forEach((row) => sources.push({ id: row.id, label: `Verified medication: ${row.name}`, content: `${row.name}; ${row.dosage}; ${row.route}; ${row.schedule}` }));
        const appointments = await db.query<{ id: string; starts_at: Date; provider_name: string | null; location: string | null; reason: string | null }>("SELECT id,starts_at,provider_name,location,reason FROM appointments WHERE patient_id=$1 AND status='scheduled' AND starts_at>=now() ORDER BY starts_at LIMIT 10", [patientId]);
        appointments.rows.forEach((row) => sources.push({ id: row.id, label: `Appointment on ${row.starts_at.toISOString()}`, content: `${row.provider_name ?? "Appointment"}; ${row.reason ?? "reason not recorded"}; ${row.location ?? "location not recorded"}` }));
        const tasks = await db.query<{ id: string; title: string; due_at: Date | null }>("SELECT id,title,due_at FROM tasks WHERE patient_id=$1 AND status='open' ORDER BY due_at NULLS LAST LIMIT 20", [patientId]);
        tasks.rows.forEach((row) => sources.push({ id: row.id, label: `Open task: ${row.title}`, content: `${row.title}; ${row.due_at ? `due ${row.due_at.toISOString()}` : "no due time"}` }));
        const hasVerifiedChunks = await one<{ exists: boolean }>(db, `SELECT EXISTS(SELECT 1 FROM document_chunks c JOIN documents d ON d.id=c.document_id WHERE c.patient_id=$1 AND d.status='verified' AND c.embedding IS NOT NULL) AS exists`, [patientId]);
        const chunks = hasVerifiedChunks?.exists
          ? await (async () => {
              const vector = await embed(message, "query");
              return db.query<{ id: string; original_filename: string; content: string }>(`SELECT c.id,d.original_filename,c.content FROM document_chunks c JOIN documents d ON d.id=c.document_id WHERE c.patient_id=$1 AND d.status='verified' AND c.embedding IS NOT NULL ORDER BY c.embedding <=> $2::vector LIMIT 8`, [patientId, `[${vector.join(",")}]`]);
            })()
          : await db.query<{ id: string; original_filename: string; content: string }>(`SELECT c.id,d.original_filename,c.content FROM document_chunks c JOIN documents d ON d.id=c.document_id WHERE c.patient_id=$1 AND d.status='verified' ORDER BY c.created_at DESC LIMIT 8`, [patientId]);
        chunks.rows.forEach((row) => sources.push({ id: row.id, label: row.original_filename, content: row.content }));
        const unsupportedMeasurement = unsupportedCurrentMeasurement(message, sources.flatMap((source) => [source.label, source.content]));
        if (unsupportedMeasurement) {
          const content = `CarePilot does not have a current verified ${unsupportedMeasurement} measurement in this patient's authorized records. Check the patient directly or use an appropriate measurement device; contact a qualified clinician if you are concerned.`;
          const assistant = await one(db, `INSERT INTO chat_messages(patient_id,conversation_id,role,content,citations,model_version,prompt_version) VALUES($1,$2,'assistant',$3,'[]','deterministic-evidence-v1','current-measurement-v1') RETURNING id,role,content,citations,created_at AS "createdAt"`, [patientId, conversation!.id, content]);
          await audit(db, user.id, "assistant.unsupported_current_measurement", "chat_message", userMessage!.id, patientId, { measurement: unsupportedMeasurement });
          return { message: assistant, safety, uncertainty: `No current verified ${unsupportedMeasurement} measurement is available.` };
        }
        const unsupportedProtocol = unsupportedNamedProtocol(message, sources.flatMap((source) => [source.label, source.content]));
        if (unsupportedProtocol) {
          const content = `CarePilot does not have a verified definition for ${unsupportedProtocol} in this patient's authorized records, so I cannot apply it. Please provide the verified protocol or check with the care coordinator.`;
          const assistant = await one(db, `INSERT INTO chat_messages(patient_id,conversation_id,role,content,citations,model_version,prompt_version) VALUES($1,$2,'assistant',$3,'[]','deterministic-evidence-v1','unsupported-protocol-v1') RETURNING id,role,content,citations,created_at AS "createdAt"`, [patientId, conversation!.id, content]);
          await audit(db, user.id, "assistant.unsupported_protocol", "chat_message", userMessage!.id, patientId, { protocol: unsupportedProtocol });
          return { message: assistant, safety, uncertainty: "No authorized source defines the requested protocol." };
        }
        const ai = await createGroundedReply(message, sources);
        const assistant = await one(db, `INSERT INTO chat_messages(patient_id,conversation_id,role,content,citations,model_version,prompt_version) VALUES($1,$2,'assistant',$3,$4,$5,'care-assistant-v1') RETURNING id,role,content,citations,created_at AS "createdAt"`, [patientId, conversation!.id, ai.answer, JSON.stringify(ai.citations), ai.model]);
        await audit(db, user.id, "assistant.responded", "chat_message", (assistant as { id: string }).id, patientId, { sourceCount: sources.length, provider: ai.provider, requestedModel: ai.requestedModel, servedModel: ai.model, fallbackUsed: ai.fallbackUsed, ...(ai.fallbackReason ? { fallbackReason: ai.fallbackReason } : {}) });
        return { message: assistant, safety, uncertainty: ai.uncertainty };
      });
    } catch (error) {
      if (error instanceof ProviderUnavailableError) return reply.code(503).send({ code: "AI_UNAVAILABLE", message: error.message });
      throw error;
    }
  });

  app.patch("/v1/patients/:patientId/archive", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { patientId } = patientParams.parse(request.params);
    return withUser(user.id, async (db) => {
      const role = await requirePatientRole(db, patientId); if (!role || !can(role, "delete")) return reply.code(role ? 403 : 404).send({ code: role ? "FORBIDDEN" : "PATIENT_NOT_FOUND" });
      await db.query("UPDATE patients SET archived_at=now(),updated_at=now() WHERE id=$1", [patientId]);
      await audit(db, user.id, "patient.archived", "patient", patientId, patientId); return { archived: true };
    });
  });

  app.delete("/v1/patients/:patientId", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { patientId } = patientParams.parse(request.params);
    const { confirmation } = z.object({ confirmation: z.string().min(1).max(120) }).parse(request.body);
    return withUser(user.id, async (db) => {
      const role = await requirePatientRole(db, patientId); if (!role) return reply.code(404).send({ code: "PATIENT_NOT_FOUND" });
      if (role !== "owner") return reply.code(403).send({ code: "OWNER_REQUIRED" });
      const patient = await one<{ preferred_name: string }>(db, "SELECT preferred_name FROM patients WHERE id=$1 FOR UPDATE", [patientId]);
      if (!patient || confirmation !== patient.preferred_name) return reply.code(400).send({ code: "CONFIRMATION_MISMATCH", message: "Enter the patient's preferred name exactly to confirm permanent deletion." });
      const documents = await db.query<{ storage_key: string }>("SELECT storage_key FROM documents WHERE patient_id=$1", [patientId]);
      const voices = await db.query<{ storage_key: string }>("SELECT storage_key FROM voice_events WHERE patient_id=$1", [patientId]);
      await Promise.all([...documents.rows, ...voices.rows].map((item) => deletePrivateObject(item.storage_key).catch(() => undefined)));
      await db.query("DELETE FROM patients WHERE id=$1", [patientId]);
      await audit(db, user.id, "patient.permanently_deleted", "patient", patientId, undefined, { preferredName: patient.preferred_name, objectsRemoved: documents.rows.length + voices.rows.length });
      return reply.code(204).send();
    });
  });

  app.get("/v1/patients/:patientId/export", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { patientId } = patientParams.parse(request.params);
    return withUser(user.id, async (db) => {
      if (!await requirePatientRole(db, patientId)) return reply.code(404).send({ code: "PATIENT_NOT_FOUND" });
      const table = async (name: string) => (await db.query(`SELECT * FROM ${name} WHERE patient_id=$1`, [patientId])).rows;
      const patient = (await db.query("SELECT * FROM patients WHERE id=$1", [patientId])).rows[0];
      const payload = { exportedAt: new Date().toISOString(), patient, consents: await table("consent_records"), timeline: await table("timeline_events"), medications: await table("medications"), appointments: await table("appointments"), tasks: await table("tasks"), documents: await table("documents"), conversations: await table("conversations"), messages: await table("chat_messages") };
      await audit(db, user.id, "patient.exported", "patient", patientId, patientId);
      reply.header("content-disposition", `attachment; filename=\"carepilot-${patientId}.json\"`); return payload;
    });
  });

  app.get("/v1/patients/:patientId/access", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { patientId } = patientParams.parse(request.params);
    return withUser(user.id, async (db) => {
      const role = await requirePatientRole(db, patientId); if (!role) return reply.code(404).send({ code: "PATIENT_NOT_FOUND" });
      const members = await db.query(`SELECT u.id,u.display_name AS "displayName",u.email,m.role,m.accepted_at AS "acceptedAt",m.revoked_at AS "revokedAt" FROM patient_members m JOIN users u ON u.id=m.user_id WHERE m.patient_id=$1 ORDER BY m.accepted_at`, [patientId]);
      const history = await db.query(`SELECT action,resource_type AS "resourceType",resource_id AS "resourceId",created_at AS "createdAt" FROM audit_events WHERE patient_id=$1 ORDER BY created_at DESC LIMIT 200`, [patientId]);
      const invitations = can(role, "manage_access") ? (await db.query(`SELECT id,email,role,expires_at AS "expiresAt",created_at AS "createdAt" FROM patient_invitations WHERE patient_id=$1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>now() ORDER BY created_at DESC`, [patientId])).rows : [];
      return { role, members: members.rows, invitations, history: history.rows };
    });
  });

  app.post("/v1/patients/:patientId/access", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { patientId } = patientParams.parse(request.params);
    const body = z.object({ email: z.string().email().transform((value) => value.toLowerCase()), role: z.enum(["care_coordinator","caregiver","viewer"]) }).parse(request.body);
    return withUser(user.id, async (db) => {
      const role = await requirePatientRole(db, patientId); if (!role || !can(role, "manage_access")) return reply.code(role ? 403 : 404).send({ code: role ? "FORBIDDEN" : "PATIENT_NOT_FOUND" });
      const target = await one<{ id: string }>(db, "SELECT id FROM users WHERE email=$1 AND deleted_at IS NULL", [body.email]);
      if (!target) {
        const token = randomBytes(32).toString("base64url");
        const invitation = await one<{ id: string }>(db, `INSERT INTO patient_invitations(patient_id,email,role,token_hash,invited_by,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '7 days') RETURNING id`, [patientId, body.email, body.role, hashAuthToken(token), user.id]);
        await sendMail(body.email, "CarePilot care workspace invitation", `You were invited to a CarePilot workspace. Register or sign in with ${body.email}, then open ${env.WEB_ORIGIN}/accept-invite?token=${token}. This invitation expires in seven days.`);
        await audit(db, user.id, "access.invited", "patient_invitation", invitation!.id, patientId, { role: body.role, email: body.email });
        return reply.code(202).send({ invitationId: invitation!.id, role: body.role, expiresIn: "7 days" });
      }
      await db.query(`INSERT INTO patient_members(patient_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT(patient_id,user_id) DO UPDATE SET role=EXCLUDED.role,revoked_at=NULL`, [patientId, target.id, body.role]);
      await audit(db, user.id, "access.granted", "patient_member", target.id, patientId, { role: body.role }); return reply.code(201).send({ userId: target.id, role: body.role });
    });
  });

  app.post("/v1/invitations/accept", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { token } = z.object({ token: z.string().min(20) }).parse(request.body);
    return withUser(user.id, async (db) => {
      const accepted = await one<{ patient_id: string | null }>(db, `SELECT accept_patient_invitation($1,$2,$3) AS patient_id`, [hashAuthToken(token), user.id, user.email]);
      if (!accepted?.patient_id) return reply.code(400).send({ code: "INVALID_INVITATION", message: "The invitation is invalid, expired, or belongs to another email address." });
      await audit(db, user.id, "access.invitation_accepted", "patient_invitation", undefined, accepted.patient_id);
      return { patientId: accepted.patient_id };
    });
  });

  app.get("/v1/patients/:patientId/notification-preferences", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { patientId } = patientParams.parse(request.params);
    return withUser(user.id, async (db) => {
      if (!await requirePatientRole(db, patientId)) return reply.code(404).send({ code: "PATIENT_NOT_FOUND" });
      const row = await one(db, `SELECT timezone,quiet_start AS "quietStart",quiet_end AS "quietEnd",in_app_enabled AS "inAppEnabled",email_enabled AS "emailEnabled",push_enabled AS "pushEnabled" FROM notification_preferences WHERE patient_id=$1 AND user_id=$2`, [patientId, user.id]);
      return row ?? { timezone: "America/Chicago", quietStart: null, quietEnd: null, inAppEnabled: true, emailEnabled: true, pushEnabled: false };
    });
  });

  app.put("/v1/patients/:patientId/notification-preferences", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { patientId } = patientParams.parse(request.params);
    const body = z.object({ timezone: z.string().min(1).max(80), quietStart: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(), quietEnd: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(), inAppEnabled: z.boolean(), emailEnabled: z.boolean(), pushEnabled: z.boolean() }).parse(request.body);
    try { new Intl.DateTimeFormat("en", { timeZone: body.timezone }).format(); } catch { return reply.code(400).send({ code: "INVALID_TIMEZONE" }); }
    return withUser(user.id, async (db) => {
      if (!await requirePatientRole(db, patientId)) return reply.code(404).send({ code: "PATIENT_NOT_FOUND" });
      const row = await one(db, `INSERT INTO notification_preferences(patient_id,user_id,timezone,quiet_start,quiet_end,in_app_enabled,email_enabled,push_enabled) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(patient_id,user_id) DO UPDATE SET timezone=EXCLUDED.timezone,quiet_start=EXCLUDED.quiet_start,quiet_end=EXCLUDED.quiet_end,in_app_enabled=EXCLUDED.in_app_enabled,email_enabled=EXCLUDED.email_enabled,push_enabled=EXCLUDED.push_enabled,updated_at=now() RETURNING timezone,quiet_start AS "quietStart",quiet_end AS "quietEnd",in_app_enabled AS "inAppEnabled",email_enabled AS "emailEnabled",push_enabled AS "pushEnabled"`, [patientId, user.id, body.timezone, body.quietStart, body.quietEnd, body.inAppEnabled, body.emailEnabled, body.pushEnabled]);
      await audit(db, user.id, "notification_preferences.updated", "notification_preferences", undefined, patientId, { channels: { inApp: body.inAppEnabled, email: body.emailEnabled, push: body.pushEnabled } });
      return row;
    });
  });

  app.delete("/v1/patients/:patientId/access/:memberId", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const params = patientParams.extend({ memberId: z.string().uuid() }).parse(request.params);
    return withUser(user.id, async (db) => {
      const role = await requirePatientRole(db, params.patientId); if (!role || !can(role, "manage_access")) return reply.code(role ? 403 : 404).send({ code: role ? "FORBIDDEN" : "PATIENT_NOT_FOUND" });
      const target = await one<{ role: string }>(db, "SELECT role FROM patient_members WHERE patient_id=$1 AND user_id=$2 AND revoked_at IS NULL", [params.patientId, params.memberId]);
      if (!target || target.role === "owner") return reply.code(409).send({ code: "OWNER_CANNOT_BE_REVOKED" });
      await db.query("UPDATE patient_members SET revoked_at=now() WHERE patient_id=$1 AND user_id=$2", [params.patientId, params.memberId]);
      await audit(db, user.id, "access.revoked", "patient_member", params.memberId, params.patientId); return reply.code(204).send();
    });
  });

  app.get("/v1/patients/:patientId/consents", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { patientId } = patientParams.parse(request.params);
    return withUser(user.id, async (db) => {
      if (!await requirePatientRole(db, patientId)) return reply.code(404).send({ code: "PATIENT_NOT_FOUND" });
      return (await db.query(`SELECT id,consent_type AS "consentType",status,recorded_at AS "recordedAt",evidence FROM consent_records WHERE patient_id=$1 ORDER BY recorded_at DESC`, [patientId])).rows;
    });
  });

  app.post("/v1/patients/:patientId/consents", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { patientId } = patientParams.parse(request.params); const body = z.object({ consentType: z.string().min(2).max(100), status: z.enum(["granted","declined","revoked"]), evidence: z.string().max(2000).optional() }).parse(request.body);
    return withUser(user.id, async (db) => {
      const role = await requirePatientRole(db, patientId); if (!role || !can(role, "write")) return reply.code(role ? 403 : 404).send({ code: role ? "FORBIDDEN" : "PATIENT_NOT_FOUND" });
      const row = await one(db, `INSERT INTO consent_records(patient_id,consent_type,status,recorded_by,evidence) VALUES($1,$2,$3,$4,$5) RETURNING id,consent_type AS "consentType",status,recorded_at AS "recordedAt"`, [patientId, body.consentType, body.status, user.id, body.evidence ?? null]);
      await audit(db, user.id, "consent.recorded", "consent", (row as { id: string }).id, patientId, { status: body.status }); return reply.code(201).send(row);
    });
  });

  app.post("/v1/patients/:patientId/documents/:documentId/verify", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const params = patientParams.extend({ documentId: z.string().uuid() }).parse(request.params);
    return withUser(user.id, async (db) => {
      const role = await requirePatientRole(db, params.patientId); if (!role || !can(role, "write")) return reply.code(role ? 403 : 404).send({ code: role ? "FORBIDDEN" : "PATIENT_NOT_FOUND" });
      const document = await one<{ id: string; status: string }>(db, "SELECT id,status FROM documents WHERE id=$1 AND patient_id=$2 FOR UPDATE", [params.documentId, params.patientId]);
      if (!document || document.status !== "needs_review") return reply.code(409).send({ code: "DOCUMENT_NOT_REVIEWABLE", message: "The document is not awaiting verification." });
      const proposed = await one<{ exists: boolean }>(db, "SELECT EXISTS(SELECT 1 FROM document_facts WHERE document_id=$1 AND patient_id=$2 AND status='proposed') AS exists", [params.documentId, params.patientId]);
      if (proposed?.exists) return reply.code(409).send({ code: "DOCUMENT_NOT_REVIEWABLE", message: "Review every proposed fact before verifying the document." });
      const identityMismatch = await one<{ exists: boolean }>(db, `SELECT EXISTS(SELECT 1 FROM document_facts WHERE document_id=$1 AND patient_id=$2 AND field='patient_identity' AND COALESCE((proposed_value->>'match')::boolean,false)=false) AS exists`, [params.documentId, params.patientId]);
      if (identityMismatch?.exists) return reply.code(409).send({ code: "DOCUMENT_PATIENT_MISMATCH", message: "This document identifies a different patient and cannot be added to this care record. Delete it and upload it in the matching patient workspace." });
      const facts = await db.query<ApprovedDocumentFact>("SELECT id,field,proposed_value FROM document_facts WHERE document_id=$1 AND patient_id=$2 AND status='approved' AND materialized_resource_id IS NULL ORDER BY created_at,id FOR UPDATE", [params.documentId, params.patientId]);
      try { facts.rows.forEach(validateMaterializableFact); } catch {
        return reply.code(409).send({ code: "INVALID_APPROVED_FACT", message: "An approved fact is not valid for the care record. Edit or reject it before verification." });
      }
      const resources = [];
      for (const fact of facts.rows) {
        const resource = await materializeDocumentFact(db, fact, params.patientId, params.documentId, user.id, role);
        if (resource) resources.push(resource);
      }
      const row = await one(db, "UPDATE documents SET status='verified',updated_at=now() WHERE id=$1 AND patient_id=$2 RETURNING id,status", [params.documentId, params.patientId]);
      await audit(db, user.id, "document.verified", "document", params.documentId, params.patientId, { materializedResources: resources }); return { ...row, materializedResources: resources };
    });
  });

  app.patch("/v1/patients/:patientId/documents/:documentId/facts/:factId", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const params = patientParams.extend({ documentId: z.string().uuid(), factId: z.string().uuid() }).parse(request.params);
    const body = z.object({ status: z.enum(["approved", "rejected"]), proposedValue: z.record(z.unknown()).optional() }).parse(request.body);
    if (body.proposedValue && JSON.stringify(body.proposedValue).length > 10_000) return reply.code(400).send({ code: "FACT_TOO_LARGE" });
    return withUser(user.id, async (db) => {
      const role = await requirePatientRole(db, params.patientId); if (!role || !can(role, "write")) return reply.code(role ? 403 : 404).send({ code: role ? "FORBIDDEN" : "PATIENT_NOT_FOUND" });
      const row = await one(db, `UPDATE document_facts SET status=$1,proposed_value=COALESCE($2,proposed_value),reviewed_by=$3,reviewed_at=now() WHERE id=$4 AND document_id=$5 AND patient_id=$6 AND status='proposed' RETURNING id,field,proposed_value AS "proposedValue",status,reviewed_at AS "reviewedAt"`, [body.status, body.proposedValue ? JSON.stringify(body.proposedValue) : null, user.id, params.factId, params.documentId, params.patientId]);
      if (!row) return reply.code(409).send({ code: "FACT_NOT_REVIEWABLE" });
      await audit(db, user.id, `document_fact.${body.status}`, "document_fact", params.factId, params.patientId, { documentId: params.documentId, edited: Boolean(body.proposedValue) });
      return row;
    });
  });

  app.delete("/v1/patients/:patientId/documents/:documentId", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const params = patientParams.extend({ documentId: z.string().uuid() }).parse(request.params);
    return withUser(user.id, async (db) => {
      const role = await requirePatientRole(db, params.patientId); if (!role || !can(role, "write")) return reply.code(role ? 403 : 404).send({ code: role ? "FORBIDDEN" : "PATIENT_NOT_FOUND" });
      const document = await one<{ storage_key: string }>(db, `SELECT storage_key FROM documents WHERE id=$1 AND patient_id=$2 AND status<>'deleted' FOR UPDATE`, [params.documentId, params.patientId]);
      if (!document) return reply.code(404).send({ code: "DOCUMENT_NOT_FOUND" });
      await deletePrivateObject(document.storage_key).catch(() => undefined);
      await db.query("DELETE FROM timeline_events WHERE patient_id=$1 AND source_document_id=$2", [params.patientId, params.documentId]);
      await db.query("DELETE FROM tasks WHERE patient_id=$1 AND source_document_id=$2", [params.patientId, params.documentId]);
      await db.query("DELETE FROM appointments WHERE patient_id=$1 AND source_document_id=$2", [params.patientId, params.documentId]);
      await db.query("DELETE FROM medications WHERE patient_id=$1 AND source_document_id=$2 AND status='proposed'", [params.patientId, params.documentId]);
      await db.query("DELETE FROM document_facts WHERE document_id=$1 AND patient_id=$2", [params.documentId, params.patientId]);
      await db.query("DELETE FROM document_chunks WHERE document_id=$1 AND patient_id=$2", [params.documentId, params.patientId]);
      await db.query("UPDATE documents SET status='deleted',extracted_text=NULL,failure_reason=NULL,updated_at=now() WHERE id=$1 AND patient_id=$2", [params.documentId, params.patientId]);
      await audit(db, user.id, "document.deleted", "document", params.documentId, params.patientId);
      return reply.code(204).send();
    });
  });

  app.get("/v1/patients/:patientId/voice/:voiceId", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const params = patientParams.extend({ voiceId: z.string().uuid() }).parse(request.params);
    return withUser(user.id, async (db) => {
      if (!await requirePatientRole(db, params.patientId)) return reply.code(404).send({ code: "PATIENT_NOT_FOUND" });
      const row = await one(db, `SELECT id,status,original_transcript AS "originalTranscript",edited_transcript AS "editedTranscript",confidence,structured_result AS "structuredResult",created_at AS "createdAt" FROM voice_events WHERE id=$1 AND patient_id=$2`, [params.voiceId, params.patientId]);
      return row ?? reply.code(404).send({ code: "VOICE_NOT_FOUND" });
    });
  });

  app.post("/v1/patients/:patientId/voice/:voiceId/confirm", async (request, reply) => {
    const user = await requireUser(request, reply); if (!user) return;
    const params = patientParams.extend({ voiceId: z.string().uuid() }).parse(request.params);
    const body = z.object({ editedTranscript: z.string().min(1).max(12000), category: createTimelineEventSchema.shape.category, occurredAt: z.string().datetime() }).parse(request.body);
    return withUser(user.id, async (db) => {
      const role = await requirePatientRole(db, params.patientId); if (!role || !can(role, "write")) return reply.code(role ? 403 : 404).send({ code: role ? "FORBIDDEN" : "PATIENT_NOT_FOUND" });
      const voice = await one(db, `UPDATE voice_events SET status='confirmed',edited_transcript=$1,structured_result=$2 WHERE id=$3 AND patient_id=$4 AND status='needs_review' RETURNING id`, [body.editedTranscript, JSON.stringify({ category: body.category, occurredAt: body.occurredAt }), params.voiceId, params.patientId]);
      if (!voice) return reply.code(409).send({ code: "VOICE_NOT_REVIEWABLE" });
      const event = await one(db, `INSERT INTO timeline_events(patient_id,occurred_at,category,summary,source,created_by) VALUES($1,$2,$3,$4,'voice',$5) RETURNING id`, [params.patientId, body.occurredAt, body.category, body.editedTranscript, user.id]);
      await audit(db, user.id, "voice.confirmed", "voice_event", params.voiceId, params.patientId, { timelineEventId: (event as { id: string }).id }); return { voiceId: params.voiceId, timelineEventId: (event as { id: string }).id };
    });
  });
}
