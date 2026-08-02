"use client";
import Link from "next/link";
import { FormEvent, use, useEffect, useState } from "react";
import { CalendarDays, CheckCircle2, ChevronRight, Clock3, MessageCircle, Mic, Pill, Plus, Settings, Sparkles } from "lucide-react";
import { AppShell } from "../../../components/app-shell";
import { ErrorMessage, Loading } from "../../../components/status";
import { api } from "../../../lib/api";

type Dashboard = {
  patient: { id: string; preferredName: string; timezone: string };
  medications: Array<{ id: string; name: string; dosage: string; schedule: string; status: string }>;
  appointments: Array<{ id: string; startsAt: string; providerName?: string; reason?: string }>;
  tasks: Array<{ id: string; title: string; dueAt?: string; status: string }>;
  timeline: Array<{ id: string; occurredAt: string; category: string; summary: string; source: string }>;
};
export default function PatientTodayPage({ params }: { params: Promise<{ patientId: string }> }) {
  const { patientId } = use(params); const [data, setData] = useState<Dashboard | null>(null); const [error, setError] = useState(""); const [showTask, setShowTask] = useState(false);
  async function load() { try { setData(await api(`/v1/patients/${patientId}/dashboard`)); } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not open this workspace."); } }
  useEffect(() => { void load(); }, [patientId]);
  async function addTask(event: FormEvent<HTMLFormElement>) { event.preventDefault(); const form = new FormData(event.currentTarget); await api(`/v1/patients/${patientId}/tasks`, { method: "POST", body: JSON.stringify({ title: form.get("title"), dueAt: form.get("dueAt") ? new Date(String(form.get("dueAt"))).toISOString() : undefined, reminderAt: form.get("reminderAt") ? new Date(String(form.get("reminderAt"))).toISOString() : undefined }) }); setShowTask(false); await load(); }
  async function completeTask(id: string) { await api(`/v1/patients/${patientId}/tasks/${id}/complete`, { method: "POST" }); await load(); }
  if (!data) return <AppShell>{error ? <ErrorMessage message={error} /> : <Loading />}</AppShell>;
  const firstName = data.patient.preferredName;
  return <AppShell patient={data.patient}>
    <div className="page-heading patient-heading"><div><p className="overline">{new Intl.DateTimeFormat("en", { weekday: "long", month: "long", day: "numeric" }).format(new Date())}</p><h1>Good morning. Here&apos;s {firstName}&apos;s day.</h1><p>A clear view of what matters now, grounded in the care record.</p></div><div className="page-actions"><Link className="secondary-button" href={`/patients/${patientId}/settings`}><Settings size={18} />Settings</Link><button className="secondary-button" onClick={() => setShowTask(true)}><Plus size={18} />Add task</button></div></div>
    <section className="assistant-callout"><div className="assistant-orb"><Sparkles /></div><div><p className="overline light-copy">{firstName}&apos;s private CarePilot</p><h2>What would make care easier right now?</h2><p>Ask about recent changes, verified medications, appointments, or prepare a handoff.</p></div><div className="callout-actions"><Link href={`/patients/${patientId}/assistant`} className="white-button"><MessageCircle size={18} />Ask CarePilot</Link><Link href={`/patients/${patientId}/assistant?voice=1`} className="ghost-light"><Mic size={18} />Record an update</Link></div></section>
    <div className="dashboard-grid">
      <section className="panel tasks-panel"><div className="panel-title"><div><p className="overline">Today</p><h2>Care checklist</h2></div><span className="count-badge">{data.tasks.length} open</span></div>
        <div className="task-list">{data.tasks.length ? data.tasks.map((task) => <button className="task-row" onClick={() => completeTask(task.id)} key={task.id}><span className="check-circle" /><span><strong>{task.title}</strong><small>{task.dueAt ? `Due ${new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" }).format(new Date(task.dueAt))}` : "No due time"}</small></span><CheckCircle2 className="complete-icon" /></button>) : <div className="empty-inline"><CheckCircle2 /><span><strong>All clear for now</strong><small>Add a care task whenever something comes up.</small></span></div>}</div>
      </section>
      <section className="panel"><div className="panel-title"><div><p className="overline">Care record</p><h2>Medications</h2></div><Pill /></div>
        <div className="list">{data.medications.length ? data.medications.map((med) => <div className="list-row" key={med.id}><span className="time-dot" /><div><strong>{med.name} · {med.dosage}</strong><small>{med.schedule}{med.status === "proposed" ? " · Imported from document; not clinically verified" : ""}</small></div><span className={`status ${med.status}`}>{med.status === "proposed" ? "unverified" : med.status}</span></div>) : <p className="muted">No medications recorded yet.</p>}</div>
      </section>
      <section className="panel"><div className="panel-title"><div><p className="overline">Coming up</p><h2>Appointments</h2></div><CalendarDays /></div>
        <div className="list">{data.appointments.length ? data.appointments.map((appointment) => <div className="appointment-card" key={appointment.id}><div className="date-block"><strong>{new Date(appointment.startsAt).getDate()}</strong><small>{new Intl.DateTimeFormat("en", { month: "short" }).format(new Date(appointment.startsAt))}</small></div><div><strong>{appointment.providerName || "Appointment"}</strong><small><Clock3 size={13} />{new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" }).format(new Date(appointment.startsAt))}</small></div></div>) : <p className="muted">No upcoming appointments.</p>}</div>
      </section>
      <section className="panel recent-panel"><div className="panel-title"><div><p className="overline">What changed</p><h2>Recent care notes</h2></div><Link href={`/patients/${patientId}/timeline`} className="text-link">View timeline <ChevronRight size={16} /></Link></div>
        <div className="timeline-mini">{data.timeline.length ? data.timeline.slice(0, 5).map((event) => <div className="timeline-mini-row" key={event.id}><span className={`event-mark ${event.category}`} /><div><strong>{event.category.replace("_", " ")}</strong><p>{event.summary}</p><small>{new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(event.occurredAt))} · {event.source}</small></div></div>) : <p className="muted">No care notes yet.</p>}</div>
      </section>
    </div>
    {showTask && <div className="dialog-backdrop" onMouseDown={() => setShowTask(false)}><section className="dialog" role="dialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}><p className="overline">Care task</p><h2>Add something to {firstName}&apos;s day</h2><form className="stack" onSubmit={addTask}><label>Task<input name="title" required autoFocus placeholder="Offer a glass of water" /></label><div className="form-row"><label>Due at<input type="datetime-local" name="dueAt" /></label><label>Remind me at<input type="datetime-local" name="reminderAt" /></label></div><div className="dialog-actions"><button type="button" className="text-button" onClick={() => setShowTask(false)}>Cancel</button><button className="primary-button compact">Add task</button></div></form></section></div>}
  </AppShell>;
}
