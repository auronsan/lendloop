import { mutation, query, internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import { Doc, Id } from "./_generated/dataModel";
import { QueryCtx } from "./_generated/server";
import { assertDate, getCurrentUser, requireAdmin, requireUser } from "./lib";

async function view(ctx: QueryCtx, l: Doc<"loans">) {
  const [tool, lender, borrower, events] = await Promise.all([
    ctx.db.get(l.toolId),
    ctx.db.get(l.lenderId),
    ctx.db.get(l.borrowerId),
    ctx.db.query("automationEvents").withIndex("by_loan", (q) => q.eq("loanId", l._id)).order("desc").take(3),
  ]);
  return {
    _id: l._id,
    toolName: tool?.name ?? "(removed)",
    lenderName: lender?.name ?? "Unknown",
    borrowerName: borrower?.name ?? "Unknown",
    startDate: l.startDate,
    endDate: l.endDate,
    status: l.status,
    activity: events.map((e) => ({ kind: e.kind, status: e.status, at: e.at })),
  };
}

export const request = mutation({
  args: { toolId: v.id("tools"), startDate: v.string(), endDate: v.string() },
  handler: async (ctx, { toolId, startDate, endDate }) => {
    const me = await requireUser(ctx);
    assertDate(startDate);
    assertDate(endDate);
    if (endDate < startDate) throw new Error("End date is before start date");
    const today = new Date().toISOString().slice(0, 10);
    if (startDate < today) throw new Error("Start date is in the past");
    const tool = await ctx.db.get(toolId);
    if (!tool) throw new Error("Tool not found");
    if (tool.ownerId === me._id) throw new Error("You cannot borrow your own tool");

    const loans = await ctx.db.query("loans").withIndex("by_tool", (q) => q.eq("toolId", toolId)).collect();
    for (const l of loans) {
      if (l.borrowerId === me._id && l.status === "pending") throw new Error("You already have a pending request");
      if (l.status === "approved" && l.startDate <= endDate && startDate <= l.endDate) {
        throw new Error("Tool is not available for those dates");
      }
    }
    const id = await ctx.db.insert("loans", {
      toolId,
      lenderId: tool.ownerId,
      borrowerId: me._id,
      startDate,
      endDate,
      status: "pending",
    });
    await ctx.scheduler.runAfter(0, internal.notify.send, { loanId: id, attempt: 0 });
    return id;
  },
});

export const respond = mutation({
  args: { loanId: v.id("loans"), approve: v.boolean() },
  handler: async (ctx, { loanId, approve }) => {
    const me = await requireUser(ctx);
    const loan = await ctx.db.get(loanId);
    if (!loan || loan.lenderId !== me._id) throw new Error("Forbidden");
    if (loan.status !== "pending") throw new Error("Request is not pending");
    if (approve) {
      const others = await ctx.db.query("loans").withIndex("by_tool", (q) => q.eq("toolId", loan.toolId)).collect();
      if (others.some((o) => o._id !== loan._id && o.status === "approved" && o.startDate <= loan.endDate && loan.startDate <= o.endDate)) {
        throw new Error("Dates overlap an approved loan");
      }
    }
    await ctx.db.patch(loanId, { status: approve ? "approved" : "declined" });
    await ctx.scheduler.runAfter(0, internal.notify.send, { loanId, attempt: 0 });
  },
});

export const markReturned = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const me = await requireUser(ctx);
    const loan = await ctx.db.get(loanId);
    if (!loan || loan.lenderId !== me._id) throw new Error("Forbidden");
    if (loan.status !== "approved") throw new Error("Loan is not active");
    await ctx.db.patch(loanId, { status: "returned" });
    await ctx.scheduler.runAfter(0, internal.notify.send, { loanId, attempt: 0 });
  },
});

export const myRequests = query({
  args: {},
  handler: async (ctx) => {
    const me = await getCurrentUser(ctx);
    if (!me) return [];
    const loans = await ctx.db.query("loans").withIndex("by_borrower", (q) => q.eq("borrowerId", me._id)).order("desc").take(100);
    return await Promise.all(loans.map((l) => view(ctx, l)));
  },
});

export const incoming = query({
  args: {},
  handler: async (ctx) => {
    const me = await getCurrentUser(ctx);
    if (!me) return [];
    const loans = await ctx.db.query("loans").withIndex("by_lender", (q) => q.eq("lenderId", me._id)).order("desc").take(100);
    return await Promise.all(loans.map((l) => view(ctx, l)));
  },
});

export const allForAdmin = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const loans = await ctx.db.query("loans").order("desc").take(200);
    return await Promise.all(loans.map((l) => view(ctx, l)));
  },
});

// ---- internal helpers used by notify.ts and http.ts ----

/** Data minimization: only the fields n8n needs to notify one person. */
export const notificationPayload = internalQuery({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const loan = await ctx.db.get(loanId);
    if (!loan) return null;
    const [tool, lender, borrower] = await Promise.all([ctx.db.get(loan.toolId), ctx.db.get(loan.lenderId), ctx.db.get(loan.borrowerId)]);
    // pending -> tell the lender; everything else -> tell the borrower
    const recipient = loan.status === "pending" ? lender : borrower;
    if (!recipient || !tool) return null;
    return {
      eventKey: `${loan._id}:${loan.status}`,
      loanId: loan._id,
      status: loan.status,
      toolName: tool.name,
      startDate: loan.startDate,
      endDate: loan.endDate,
      recipient: { name: recipient.name, email: recipient.email ?? null },
    };
  },
});

export const overdue = internalQuery({
  args: { today: v.string() },
  handler: async (ctx, { today }) => {
    const approved = await ctx.db.query("loans").withIndex("by_status", (q) => q.eq("status", "approved")).collect();
    const out = [];
    for (const l of approved) {
      if (l.endDate >= today) continue;
      const [tool, borrower] = await Promise.all([ctx.db.get(l.toolId), ctx.db.get(l.borrowerId)]);
      if (!tool || !borrower) continue;
      out.push({
        loanId: l._id,
        reminderKey: `${l._id}:reminder:${today}`,
        toolName: tool.name,
        endDate: l.endDate,
        borrower: { name: borrower.name, email: borrower.email ?? null },
      });
    }
    return out;
  },
});

/** Idempotent: a second call with the same key is a no-op. */
export const recordEvent = internalMutation({
  args: {
    key: v.string(),
    loanId: v.id("loans"),
    kind: v.union(v.literal("notify"), v.literal("reminder")),
    status: v.union(v.literal("sent"), v.literal("failed")),
    detail: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const existing = await ctx.db.query("automationEvents").withIndex("by_key", (q) => q.eq("key", a.key)).unique();
    if (existing) {
      // allow a later "sent" to replace an earlier "failed", never duplicate
      if (existing.status === "failed" && a.status === "sent") {
        await ctx.db.patch(existing._id, { status: "sent", at: Date.now(), detail: a.detail });
      }
      return { duplicate: true };
    }
    await ctx.db.insert("automationEvents", { ...a, at: Date.now() });
    return { duplicate: false };
  },
});

export type LoanId = Id<"loans">;
