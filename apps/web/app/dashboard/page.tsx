"use client";
import Link from "next/link";
import { FormEvent, useEffect, useState } from "react";
import { ArrowRight, Plus, UserRound } from "lucide-react";
import { AppShell } from "../../components/app-shell";
import { ErrorMessage, Loading } from "../../components/status";
import { api } from "../../lib/api";

type Patient = { id: string; preferredName: string; role: string; language: string; archivedAt?: string | null };
export default function DashboardPage() {
  const [patients, setPatients] = useState<Patient[] | null>(null); const [error, setError] = useState(""); const [adding, setAdding] = useState(false);
  async function load() { try { setPatients(await api<Patient[]>("/v1/patients")); } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not load people."); } }
  useEffect(() => { void load(); }, []);
  async function addPatient(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(""); const data = new FormData(event.currentTarget);
    try { await api("/v1/patients", { method: "POST", body: JSON.stringify({ preferredName: data.get("preferredName"), dateOfBirth: data.get("dateOfBirth") || undefined, pronouns: data.get("pronouns") || undefined, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }) }); setAdding(false); await load(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : "Could not add this person."); }
  }
  return <AppShell><div className="page-heading"><div><p className="overline">Your care circle</p><h1>Who are you caring for today?</h1><p>Each person has a separate, private workspace and assistant.</p></div><button className="primary-button compact" onClick={() => setAdding(true)}><Plus size={18} />Add a person</button></div>
    {error && <ErrorMessage message={error} />}
    {patients === null && !error ? <Loading /> : <div className="patient-grid">
      {patients?.filter((patient) => !patient.archivedAt).map((patient) => <Link href={`/patients/${patient.id}`} className="patient-card" key={patient.id}>
        <div className="patient-avatar"><UserRound /></div><div><p className="role-pill">{patient.role.replace("_", " ")}</p><h2>{patient.preferredName}</h2><p>Open today&apos;s care plan, recent updates, and private assistant.</p></div><ArrowRight className="card-arrow" />
      </Link>)}
      {!patients?.length && <button className="empty-card" onClick={() => setAdding(true)}><Plus /><strong>Add the first person you care for</strong><span>CarePilot will create a completely separate workspace for them.</span></button>}
    </div>}
    {adding && <div className="dialog-backdrop" role="presentation" onMouseDown={() => setAdding(false)}><section className="dialog" role="dialog" aria-modal="true" aria-labelledby="add-title" onMouseDown={(event) => event.stopPropagation()}>
      <p className="overline">New care workspace</p><h2 id="add-title">Who will this workspace support?</h2><p className="muted">Use their preferred name. Legal details can be added only when needed.</p>
      <form className="stack" onSubmit={addPatient}><label>Preferred name<input name="preferredName" required autoFocus /></label><div className="form-row"><label>Date of birth<input type="date" name="dateOfBirth" /></label><label>Pronouns<input name="pronouns" placeholder="Optional" /></label></div><div className="dialog-actions"><button type="button" className="text-button" onClick={() => setAdding(false)}>Cancel</button><button className="primary-button compact">Create workspace</button></div></form>
    </section></div>}
  </AppShell>;
}
