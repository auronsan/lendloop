import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import { hmacHex } from "./lib";

const MAX_ATTEMPTS = 5;

/** Sends a signed webhook to n8n. Retries with exponential backoff, then records a visible failure. */
export const send = internalAction({
  args: { loanId: v.id("loans"), attempt: v.number() },
  handler: async (ctx, { loanId, attempt }) => {
    const payload = await ctx.runQuery(internal.loans.notificationPayload, { loanId });
    if (!payload) return;
    const url = process.env.N8N_WEBHOOK_URL;
    const secret = process.env.LENDLOOP_SHARED_SECRET;
    if (!url || !secret) {
      await ctx.runMutation(internal.loans.recordEvent, {
        key: `${payload.eventKey}:notify`, loanId, kind: "notify", status: "failed", detail: "n8n not configured",
      });
      return;
    }
    const body = JSON.stringify(payload);
    const ts = Date.now().toString();
    const signature = await hmacHex(secret, `${ts}.${body}`);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-lendloop-timestamp": ts, "x-lendloop-signature": signature },
        body,
      });
      if (!res.ok) throw new Error(`n8n responded ${res.status}`);
      await ctx.runMutation(internal.loans.recordEvent, {
        key: `${payload.eventKey}:notify`, loanId, kind: "notify", status: "sent",
      });
    } catch (e) {
      if (attempt + 1 < MAX_ATTEMPTS) {
        const delayMs = 2 ** attempt * 30_000; // 30s, 60s, 2m, 4m
        await ctx.scheduler.runAfter(delayMs, internal.notify.send, { loanId, attempt: attempt + 1 });
      } else {
        await ctx.runMutation(internal.loans.recordEvent, {
          key: `${payload.eventKey}:notify`, loanId, kind: "notify", status: "failed", detail: String(e).slice(0, 200),
        });
      }
    }
  },
});
