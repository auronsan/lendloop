"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { UserButton } from "@clerk/nextjs";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";

const CATEGORIES = ["power tools", "garden", "kitchen", "camping", "hand tools", "other"];
type Tab = "all" | "listings" | "requests" | "incoming" | "admin";

function useAction() {
  const [error, setError] = useState("");
  const run = async (fn: () => Promise<unknown>) => {
    setError("");
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message.replace(/^.*Uncaught Error: /s, "").split("\n")[0] : "Something went wrong"); }
  };
  return { error, run };
}

function ago(at: number) {
  const d = Math.floor((Date.now() - at) / 86_400_000);
  return d <= 0 ? "today" : `${d} day${d > 1 ? "s" : ""} ago`;
}

export default function Board() {
  const { isAuthenticated } = useConvexAuth();
  const store = useMutation(api.users.store);
  const me = useQuery(api.users.me);
  const [tab, setTab] = useState<Tab>("all");

  useEffect(() => { if (isAuthenticated) void store(); }, [isAuthenticated, store]);

  const tabs: [Tab, string][] = [["all", "All tools"], ["listings", "My listings"], ["requests", "My requests"], ["incoming", "Incoming requests"]];
  if (me?.role === "admin") tabs.push(["admin", "Admin"]);

  return (
    <main>
      <header className="top">
        <Link href="/"><strong>LendLoop</strong></Link>
        <span>{me?.name} {me?.role === "admin" && <span className="pill">admin</span>} <UserButton /></span>
      </header>
      <div className="tabs">
        {tabs.map(([k, label]) => <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{label}</button>)}
      </div>
      {!me ? <p className="muted">Setting up your account…</p> :
        tab === "all" ? <AllTools /> : tab === "listings" ? <MyListings /> :
        tab === "requests" ? <MyRequests /> : tab === "incoming" ? <Incoming /> : <Admin />}
    </main>
  );
}

function AllTools() {
  const [category, setCategory] = useState("");
  const tools = useQuery(api.tools.list, { category: category || undefined });
  const request = useMutation(api.loans.request);
  const [open, setOpen] = useState<Id<"tools"> | null>(null);
  const [start, setStart] = useState(""); const [end, setEnd] = useState("");
  const { error, run } = useAction();
  return (
    <>
      <select value={category} onChange={(e) => setCategory(e.target.value)} style={{ maxWidth: 220 }}>
        <option value="">All categories</option>
        {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
      </select>
      {error && <p className="err">{error}</p>}
      <div className="grid" style={{ marginTop: 12 }}>
        {tools?.map((t) => (
          <div className="card" key={t._id}>
            <h3>{t.name}</h3>
            <span className="pill">{t.category}</span>
            <span className={`pill ${t.available ? "" : "off"}`}>{t.available ? "available" : "on loan"}</span>
            {t.trustedLender && <span className="pill">trusted lender</span>}
            <p className="muted">{t.condition} · {t.ownerName}<br />{t.description}</p>
            {!t.mine && t.available && (open === t._id ? (
              <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await request({ toolId: t._id, startDate: start, endDate: end }); setOpen(null); }); }}>
                <input type="date" required value={start} onChange={(e) => setStart(e.target.value)} />
                <input type="date" required value={end} onChange={(e) => setEnd(e.target.value)} style={{ marginTop: 6 }} />
                <div className="actions"><button>Send request</button><button type="button" className="ghost" onClick={() => setOpen(null)}>Cancel</button></div>
              </form>
            ) : <div className="actions"><button onClick={() => setOpen(t._id)}>Request to borrow</button></div>)}
          </div>
        ))}
      </div>
      {tools?.length === 0 && <p className="muted">No tools match.</p>}
    </>
  );
}

function MyListings() {
  const tools = useQuery(api.tools.mine);
  const create = useMutation(api.tools.create);
  const remove = useMutation(api.tools.remove);
  const [f, setF] = useState({ name: "", category: CATEGORIES[0], condition: "good", description: "" });
  const { error, run } = useAction();
  return (
    <>
      <form className="row card" onSubmit={(e) => { e.preventDefault(); void run(async () => { await create(f); setF({ ...f, name: "", description: "" }); }); }}>
        <label>Name<input required maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label>Category<select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></label>
        <label>Condition<select value={f.condition} onChange={(e) => setF({ ...f, condition: e.target.value })}>{["new", "good", "fair", "worn"].map((c) => <option key={c}>{c}</option>)}</select></label>
        <label>Description<input required maxLength={500} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
        <button>List tool</button>
      </form>
      {error && <p className="err">{error}</p>}
      <h2>My listings</h2>
      <div className="grid">
        {tools?.map((t) => (
          <div className="card" key={t._id}><h3>{t.name}</h3><span className="pill">{t.category}</span><p className="muted">{t.condition} · {t.description}</p>
            <div className="actions"><button className="danger" onClick={() => run(() => remove({ toolId: t._id }))}>Delete</button></div></div>
        ))}
      </div>
    </>
  );
}

type LoanRow = { _id: Id<"loans">; toolName: string; lenderName: string; borrowerName: string; startDate: string; endDate: string; status: string; activity: { kind: string; status: string; at: number }[] };

function LoanCard({ l, children, who }: { l: LoanRow; children?: React.ReactNode; who: string }) {
  return (
    <div className="card">
      <h3>{l.toolName}</h3>
      <span className="pill">{l.status}</span>
      <p className="muted">{who} · {l.startDate} → {l.endDate}</p>
      {l.activity.map((a, i) => (
        <p className="muted" key={i}>{a.kind === "reminder" ? "Reminder" : "Notification"} {a.status === "sent" ? "sent" : "FAILED"} {ago(a.at)}</p>
      ))}
      {children}
    </div>
  );
}

function MyRequests() {
  const loans = useQuery(api.loans.myRequests);
  return <div className="grid">{loans?.map((l) => <LoanCard key={l._id} l={l} who={`from ${l.lenderName}`} />)}{loans?.length === 0 && <p className="muted">No requests yet.</p>}</div>;
}

function Incoming() {
  const loans = useQuery(api.loans.incoming);
  const respond = useMutation(api.loans.respond);
  const returned = useMutation(api.loans.markReturned);
  const { error, run } = useAction();
  return (
    <>
      {error && <p className="err">{error}</p>}
      <div className="grid">
        {loans?.map((l) => (
          <LoanCard key={l._id} l={l} who={`by ${l.borrowerName}`}>
            <div className="actions">
              {l.status === "pending" && <><button onClick={() => run(() => respond({ loanId: l._id, approve: true }))}>Approve</button>
                <button className="ghost" onClick={() => run(() => respond({ loanId: l._id, approve: false }))}>Decline</button></>}
              {l.status === "approved" && <button onClick={() => run(() => returned({ loanId: l._id }))}>Mark returned</button>}
            </div>
          </LoanCard>
        ))}
      </div>
      {loans?.length === 0 && <p className="muted">No incoming requests.</p>}
    </>
  );
}

function Admin() {
  const users = useQuery(api.users.listForAdmin);
  const loans = useQuery(api.loans.allForAdmin);
  const tools = useQuery(api.tools.list, {});
  const setTrusted = useMutation(api.users.setTrusted);
  const remove = useMutation(api.tools.remove);
  const { error, run } = useAction();
  return (
    <>
      {error && <p className="err">{error}</p>}
      <h2>Lenders</h2>
      <div className="grid">{users?.map((u) => (
        <div className="card" key={u._id}><h3>{u.name}</h3><span className="pill">{u.role}</span>
          <div className="actions"><button className="ghost" onClick={() => run(() => setTrusted({ userId: u._id, trusted: !u.trustedLender }))}>{u.trustedLender ? "Remove Trusted Lender" : "Mark Trusted Lender"}</button></div></div>
      ))}</div>
      <h2>All listings</h2>
      <div className="grid">{tools?.map((t) => (
        <div className="card" key={t._id}><h3>{t.name}</h3><p className="muted">{t.ownerName}</p>
          <div className="actions"><button className="danger" onClick={() => run(() => remove({ toolId: t._id }))}>Remove</button></div></div>
      ))}</div>
      <h2>All loans</h2>
      <div className="grid">{loans?.map((l) => <LoanCard key={l._id} l={l} who={`${l.lenderName} → ${l.borrowerName}`} />)}</div>
    </>
  );
}
