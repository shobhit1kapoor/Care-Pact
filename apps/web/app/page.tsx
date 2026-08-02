import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight, HeartPulse, ShieldCheck } from "lucide-react";

export const metadata: Metadata = {
  title: "CarePilot — AI-first caregiving, clearly coordinated",
  description: "Bring care documents, voice notes, medications, appointments, tasks, and trusted AI guidance into one private patient workspace."
};

export default function LandingPage() {
  return <main className="landing-hero">
    <div className="landing-video-wrap" aria-hidden="true">
      <video
        className="landing-video"
        autoPlay
        muted
        loop
        playsInline
        preload="metadata"
        poster="/og-blue-red.png"
      >
        <source src="https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/hf_20260714_113715_c7e0daa0-8bdd-4486-a2da-040901f8f0ea.mp4" type="video/mp4" />
      </video>
      <div className="landing-video-wash" />
    </div>

    <header className="landing-header">
      <nav className="landing-nav" aria-label="CarePilot">
        <div className="landing-brand">
          <svg className="landing-logo" viewBox="0 0 256 256" aria-hidden="true">
            <path fill="currentColor" d="M 256 256 L 128 256 L 0 128 L 128 128 Z" />
            <path className="landing-logo-accent" d="M 256 128 L 128 128 L 0 0 L 128 0 Z" />
          </svg>
          <span>CarePilot</span>
        </div>
        <div className="landing-nav-values" aria-label="Platform qualities">
          <span>Private by design</span>
          <span>Source-grounded AI</span>
          <span>Human-controlled care</span>
        </div>
      </nav>
    </header>

    <section className="landing-content" aria-labelledby="landing-title">
      <div className="landing-badge"><span><HeartPulse size={14} strokeWidth={2.5} /></span>AI-first coordination for everyday care</div>
      <h1 id="landing-title">Care together.<br /><em>With clarity and confidence.</em></h1>
      <p>CarePilot brings documents, voice notes, medications, appointments, tasks, and trusted answers into one private patient workspace—so every caregiver knows what changed and what comes next.</p>
      <Link className="landing-cta" href="/login">Open CarePilot <ArrowUpRight size={18} /></Link>
    </section>

    <footer className="landing-assurance">
      <ShieldCheck size={18} />
      <span><strong>Built around the person, not the paperwork.</strong> Patient-scoped access, visible sources, immutable activity history, and human confirmation for medication and care-plan decisions.</span>
    </footer>
  </main>;
}
