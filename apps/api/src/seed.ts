import "dotenv/config";
import { Pool } from "pg";
import { hashPassword } from "./auth.js";

const connectionString = process.env.DATABASE_ADMIN_URL;
if (!connectionString) throw new Error("DATABASE_ADMIN_URL is required");
const email = process.env.SEED_REVIEWER_EMAIL ?? "reviewer@carepilot.local";
const password = process.env.SEED_REVIEWER_PASSWORD;
if (!password || password.length < 12) throw new Error("SEED_REVIEWER_PASSWORD with at least 12 characters is required");
const pool = new Pool({ connectionString });
const client = await pool.connect();
try {
  await client.query("BEGIN");
  const user = (await client.query<{ id: string }>(`INSERT INTO users(email,password_hash,display_name,email_verified_at) VALUES($1,$2,'Alex Morgan',now())
    ON CONFLICT(email) DO UPDATE SET password_hash=EXCLUDED.password_hash,email_verified_at=now() RETURNING id`, [email, await hashPassword(password)])).rows[0];
  const patient = (await client.query<{ id: string }>(`INSERT INTO patients(preferred_name,legal_name,date_of_birth,pronouns,language,timezone,created_by)
    SELECT 'Evelyn','Evelyn Carter','1942-08-18','she/her','en','America/Chicago',$1
    WHERE NOT EXISTS (SELECT 1 FROM patients WHERE preferred_name='Evelyn' AND created_by=$1) RETURNING id`, [user.id])).rows[0]
    ?? (await client.query<{ id: string }>("SELECT id FROM patients WHERE preferred_name='Evelyn' AND created_by=$1 LIMIT 1", [user.id])).rows[0];
  await client.query(`INSERT INTO patient_members(patient_id,user_id,role) VALUES($1,$2,'owner') ON CONFLICT(patient_id,user_id) DO UPDATE SET role='owner',revoked_at=NULL`, [patient.id, user.id]);
  const existing = Number((await client.query<{ count: string }>("SELECT count(*) FROM timeline_events WHERE patient_id=$1", [patient.id])).rows[0].count);
  if (!existing) {
    await client.query(`INSERT INTO timeline_events(patient_id,occurred_at,category,summary,source,created_by) VALUES
      ($1,now()-interval '3 days','sleep','Slept through the night and woke at the usual time.','caregiver',$2),
      ($1,now()-interval '2 days','hydration','Finished three glasses of water before dinner.','caregiver',$2),
      ($1,now()-interval '1 day','mood','Enjoyed a phone call with her sister and seemed cheerful.','caregiver',$2)`, [patient.id, user.id]);
    await client.query(`INSERT INTO medications(patient_id,name,normalized_name,dosage,route,schedule,instructions,status,verified_at,verified_by,created_by) VALUES
      ($1,'Lisinopril','lisinopril','10 mg','oral','Every morning with breakfast','Follow the verified pharmacy label.','verified',now(),$2,$2),
      ($1,'Vitamin D3','vitamin d3','1000 IU','oral','Every evening','Follow the verified bottle label.','verified',now(),$2,$2)`, [patient.id, user.id]);
    await client.query(`INSERT INTO tasks(patient_id,title,due_at,reminder_at,assigned_to,created_by) VALUES
      ($1,'Offer water with lunch',date_trunc('day',now())+interval '12 hours 30 minutes',date_trunc('day',now())+interval '12 hours',$2,$2),
      ($1,'Check evening medication record',date_trunc('day',now())+interval '19 hours',date_trunc('day',now())+interval '18 hours 45 minutes',$2,$2)`, [patient.id, user.id]);
    await client.query(`INSERT INTO appointments(patient_id,starts_at,provider_name,location,reason,created_by) VALUES($1,now()+interval '8 days','Dr. Maya Patel','Community Family Clinic','Routine follow-up',$2)`, [patient.id, user.id]);
    await client.query(`INSERT INTO consent_records(patient_id,consent_type,status,recorded_by,evidence) VALUES($1,'synthetic_challenge_data','granted',$2,'Synthetic reviewer profile; no real person or PHI.')`, [patient.id, user.id]);
  }
  await client.query("COMMIT");
  console.log(`Synthetic reviewer seeded: ${email}`);
} catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); await pool.end(); }
