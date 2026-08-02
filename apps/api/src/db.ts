import { Pool, type PoolClient, type QueryResultRow } from "pg";
import { env } from "./env.js";

export const pool = new Pool({ connectionString: env.DATABASE_URL, max: 12, application_name: "carepilot-api" });
export type Db = Pick<PoolClient, "query">;

export async function withUser<T>(userId: string, callback: (db: Db) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}

export async function one<T extends QueryResultRow>(db: Db, text: string, values: unknown[] = []) {
  const result = await db.query<T>(text, values);
  return result.rows[0] ?? null;
}

export async function audit(db: Db, actorId: string, action: string, resourceType: string, resourceId?: string, patientId?: string, metadata: Record<string, unknown> = {}) {
  await db.query("INSERT INTO audit_events (actor_id, patient_id, action, resource_type, resource_id, metadata) VALUES ($1,$2,$3,$4,$5,$6)", [actorId, patientId ?? null, action, resourceType, resourceId ?? null, JSON.stringify(metadata)]);
}
