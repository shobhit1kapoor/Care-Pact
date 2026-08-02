"use client";
import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Check, FlaskConical, HeartHandshake, LockKeyhole, ShieldCheck, Sparkles } from "lucide-react";
import { api } from "../lib/api";

export function AuthEntry() {
  const router = useRouter(); const [mode, setMode] = useState<"login" | "register">("login");
  const [error, setError] = useState(""); const [notice, setNotice] = useState(""); const [busy, setBusy] = useState(false);
  const [demoEnabled, setDemoEnabled] = useState(false);
  const [mfaChallenge, setMfaChallenge] = useState<string | null>(null);
  useEffect(() => {
    api<{ enabled: boolean }>("/v1/auth/demo-status").then(({ enabled }) => setDemoEnabled(enabled)).catch(() => setDemoEnabled(false));
  }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(""); setNotice(""); setBusy(true);
    const data = new FormData(event.currentTarget);
    try {
      if (mode === "register") {
        await api("/v1/auth/register", { method: "POST", body: JSON.stringify({ displayName: data.get("name"), email: data.get("email"), password: data.get("password") }) });
        setNotice("Account created. Open the verification link sent to your email, then sign in."); setMode("login");
      } else {
        const result = await api<{ mfaRequired?: boolean; challengeToken?: string }>("/v1/auth/login", { method: "POST", body: JSON.stringify({ email: data.get("email"), password: data.get("password") }) });
        if (result.mfaRequired && result.challengeToken) { setMfaChallenge(result.challengeToken); setNotice("Password accepted. Enter your authenticator or recovery code."); return; }
        router.push("/dashboard");
      }
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not continue."); } finally { setBusy(false); }
  }
  async function confirmMfa(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!mfaChallenge) return; setBusy(true); setError("");
    const value = String(new FormData(event.currentTarget).get("mfaCode") ?? "").trim();
    try {
      await api("/v1/auth/mfa/login", { method: "POST", body: JSON.stringify({ challengeToken: mfaChallenge, ...( /^\d{6}$/.test(value) ? { code: value } : { recoveryCode: value } ) }) });
      router.push("/dashboard");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "MFA verification failed."); } finally { setBusy(false); }
  }
  async function enterDemo() {
    setError(""); setNotice(""); setBusy(true);
    try {
      await api("/v1/auth/demo-login", { method: "POST" });
      router.push("/dashboard");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not open the demo workspace."); } finally { setBusy(false); }
  }
  return <main className="welcome">
    <section className="welcome-story">
      <div className="brand light"><span className="brand-mark"><HeartHandshake size={24} /></span>CarePilot</div>
      <div className="hero-copy">
        <div className="eyebrow"><Sparkles size={16} /> Calm coordination for everyday care</div>
        <h1>Care is a lot to hold.<br /><em>Let&apos;s hold it together.</em></h1>
        <p>One trusted place for the details, questions, and handoffs that help your loved one have a better day.</p>
        <ul className="benefit-list">
          <li><Check /> Every person has a private, separate care workspace</li>
          <li><Check /> Ask questions grounded in verified records</li>
          <li><Check /> Turn voice notes and documents into organized follow-up</li>
        </ul>
      </div>
      <div className="trust-note"><ShieldCheck /><span><strong>Privacy-forward by design</strong><small>Patient-level access, source citations, and a complete activity history.</small></span></div>
    </section>
    <section className="auth-panel">
      <div className="auth-card">
        <div className="mobile-brand brand"><span className="brand-mark"><HeartHandshake size={22} /></span>CarePilot</div>
        <p className="overline">{mode === "login" ? "Welcome back" : "Create your account"}</p>
        <h2>{mode === "login" ? "Continue caring with confidence." : "Build a calmer care routine."}</h2>
        <p className="muted">{mode === "login" ? "Sign in to open your private care workspaces." : "Use a real email you can access for verification."}</p>
        {!mfaChallenge && <div className="segmented" role="group" aria-label="Account action"><button className={mode === "login" ? "selected" : ""} onClick={() => setMode("login")}>Sign in</button><button className={mode === "register" ? "selected" : ""} onClick={() => setMode("register")}>Create account</button></div>}
        {mfaChallenge ? <form onSubmit={confirmMfa} className="stack"><label>Authenticator or recovery code<input required name="mfaCode" autoComplete="one-time-code" inputMode="numeric" autoFocus /></label>{error && <div className="message error" role="alert">{error}</div>}{notice && <div className="message success" role="status">{notice}</div>}<button className="primary-button" disabled={busy}>{busy ? "Verifying…" : "Verify and open CarePilot"}<ArrowRight size={18} /></button><button type="button" className="text-button" onClick={() => { setMfaChallenge(null); setError(""); setNotice(""); }}>Use a different account</button></form> : <form onSubmit={submit} className="stack">
          {mode === "register" && <label>How should we address you?<input required name="name" autoComplete="name" /></label>}
          <label>Email address<input required name="email" type="email" autoComplete="email" /></label>
          <label>Password<input required name="password" type="password" minLength={12} autoComplete={mode === "login" ? "current-password" : "new-password"} /><small>At least 12 characters</small></label>
          {error && <div className="message error" role="alert">{error}</div>}
          {notice && <div className="message success" role="status">{notice}</div>}
          <button className="primary-button" disabled={busy}>{busy ? "Please wait…" : mode === "login" ? "Open CarePilot" : "Create secure account"}<ArrowRight size={18} /></button>
          {mode === "login" && demoEnabled && <>
            <div className="demo-divider"><span>or</span></div>
            <button type="button" className="secondary-button demo-button" disabled={busy} onClick={enterDemo}><FlaskConical size={18} />Enter demo workspace</button>
            <small className="demo-note">Local testing only · Uses synthetic patient data</small>
          </>}
        </form>}
        <p className="privacy-copy"><LockKeyhole size={15} /> Your information is encrypted in transit. CarePilot does not replace professional medical care.</p>
      </div>
    </section>
  </main>;
}
