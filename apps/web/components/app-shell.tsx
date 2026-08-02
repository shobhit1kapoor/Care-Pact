"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Bell, HeartHandshake, LogOut, Settings, UsersRound } from "lucide-react";
import { api } from "../lib/api";

export function AppShell({ children, patient }: { children: React.ReactNode; patient?: { id: string; preferredName: string } }) {
  const pathname = usePathname(); const router = useRouter();
  return <div className="app-frame">
    <header className="topbar">
      <Link href="/dashboard" className="brand"><span className="brand-mark"><HeartHandshake size={24} /></span><span>CarePilot</span></Link>
      {patient && <div className="active-patient" aria-label={`Current care recipient: ${patient.preferredName}`}><span className="avatar">{patient.preferredName.slice(0, 1).toUpperCase()}</span><span><small>Currently caring for</small><strong>{patient.preferredName}</strong></span></div>}
      <div className="top-actions"><Link className="icon-button" aria-label="Notifications" href="/notifications"><Bell size={20} /></Link><Link className="icon-button" aria-label="Security settings" href="/settings/security"><Settings size={20} /></Link><button className="icon-button" aria-label="Sign out" onClick={async () => { await api("/v1/auth/logout", { method: "POST" }); router.replace("/"); }}><LogOut size={20} /></button></div>
    </header>
    <div className="workspace">
      <aside className="sidebar" aria-label="Main navigation">
        <Link className={pathname === "/dashboard" ? "nav-link active" : "nav-link"} href="/dashboard"><UsersRound size={20} />People</Link>
        {patient && <>
          <div className="nav-label">{patient.preferredName}&apos;s care</div>
          <Link className={pathname.endsWith(patient.id) ? "nav-link active" : "nav-link"} href={`/patients/${patient.id}`}>Today</Link>
          <Link className={pathname.includes("/assistant") ? "nav-link active" : "nav-link"} href={`/patients/${patient.id}/assistant`}>Care assistant</Link>
          <Link className={pathname.includes("/timeline") ? "nav-link active" : "nav-link"} href={`/patients/${patient.id}/timeline`}>Timeline</Link>
          <Link className={pathname.includes("/documents") ? "nav-link active" : "nav-link"} href={`/patients/${patient.id}/documents`}>Documents</Link>
        </>}
      </aside>
      <main id="main-content" className="content">{children}</main>
    </div>
  </div>;
}
