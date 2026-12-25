"use client";
import Link from "next/link";
import { SignInButton, SignedIn, SignedOut, UserButton } from "@clerk/nextjs";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";

export default function Home() {
  const tools = useQuery(api.tools.listPublic);
  return (
    <main>
      <header className="top">
        <strong>LendLoop</strong>
        <SignedIn><UserButton /></SignedIn>
      </header>
      <section className="hero">
        <h1>LendLoop</h1>
        <p className="tag">Borrow what you need. Lend what you don&apos;t.</p>
        <SignedOut>
          <SignInButton mode="modal"><button>Sign in to lend or borrow</button></SignInButton>
        </SignedOut>
        <SignedIn><Link className="btn" href="/app">Open my board</Link></SignedIn>
      </section>
      <h2>Available tools</h2>
      {tools === undefined ? <p className="muted">Loading…</p> : tools.length === 0 ? <p className="muted">Nothing listed yet.</p> : (
        <div className="grid">
          {tools.map((t) => (
            <div className="card" key={t._id}><h3>{t.name}</h3><span className="pill">{t.category}</span></div>
          ))}
        </div>
      )}
    </main>
  );
}
