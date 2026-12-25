import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import { hmacHex, safeEqual } from "./lib";

const http = httpRouter();
const MAX_SKEW_MS = 5 * 60 * 1000;

/** Verifies `x-lendloop-signature` = HMAC_SHA256(secret, `${timestamp}.${rawBody}`) and a fresh timestamp. */
async function verify(req: Request, body: string): Promise<boolean> {
  const secret = process.env.LENDLOOP_SHARED_SECRET;
  const ts = req.headers.get("x-lendloop-timestamp");
  const sig = req.headers.get("x-lendloop-signature");
  if (!secret || !ts || !sig) return false;
  if (Math.abs(Date.now() - Number(ts)) > MAX_SKEW_MS) return false;
  return safeEqual(await hmacHex(secret, `${ts}.${body}`), sig);
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

// n8n (daily schedule) fetches overdue loans. Signed with an empty body.
http.route({
  path: "/api/overdue",
  method: "GET",
  handler: httpAction(async (ctx, req) => {
    if (!(await verify(req, ""))) return json({ error: "unauthorized" }, 401);
    const today = new Date().toISOString().slice(0, 10);
    const loans = await ctx.runQuery(internal.loans.overdue, { today });
    return json({ today, loans });
  }),
});

// n8n writes back the reminder result. Idempotent on reminderKey.
http.route({
  path: "/api/reminders",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    const raw = await req.text();
    if (!(await verify(req, raw))) return json({ error: "unauthorized" }, 401);
    let b: { loanId?: string; reminderKey?: string; status?: string; detail?: string };
    try {
      b = JSON.parse(raw);
    } catch {
      return json({ error: "bad json" }, 400);
    }
    if (!b.loanId || !b.reminderKey || (b.status !== "sent" && b.status !== "failed")) {
      return json({ error: "bad request" }, 400);
    }
    try {
      const r = await ctx.runMutation(internal.loans.recordEvent, {
        key: b.reminderKey,
        loanId: b.loanId as Id<"loans">,
        kind: "reminder",
        status: b.status,
        detail: b.detail?.slice(0, 200),
      });
      return json({ ok: true, duplicate: r.duplicate });
    } catch {
      return json({ error: "invalid loan" }, 400);
    }
  }),
});

export default http;
