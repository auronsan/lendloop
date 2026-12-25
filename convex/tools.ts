import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { Doc, Id } from "./_generated/dataModel";
import { QueryCtx } from "./_generated/server";
import { clean, getCurrentUser, requireUser } from "./lib";

/** Public: only name and category. No owner details, no ids that expose users. */
export const listPublic = query({
  args: {},
  handler: async (ctx) => {
    const tools = await ctx.db.query("tools").order("desc").take(200);
    const out = [];
    for (const t of tools) {
      if (await isOnLoan(ctx, t._id)) continue;
      out.push({ _id: t._id, name: t.name, category: t.category });
    }
    return out;
  },
});

async function isOnLoan(ctx: QueryCtx, toolId: Id<"tools">): Promise<boolean> {
  const loans = await ctx.db.query("loans").withIndex("by_tool", (q) => q.eq("toolId", toolId)).collect();
  return loans.some((l) => l.status === "approved");
}

/** Authenticated: all tools with availability, optional category filter. */
export const list = query({
  args: { category: v.optional(v.string()) },
  handler: async (ctx, { category }) => {
    const me = await getCurrentUser(ctx);
    if (!me) return [];
    const q = category
      ? ctx.db.query("tools").withIndex("by_category", (x) => x.eq("category", category))
      : ctx.db.query("tools");
    const tools = await q.order("desc").take(200);
    const out = [];
    for (const t of tools) {
      const owner = await ctx.db.get(t.ownerId);
      out.push({
        _id: t._id,
        name: t.name,
        category: t.category,
        condition: t.condition,
        description: t.description,
        available: !(await isOnLoan(ctx, t._id)),
        mine: t.ownerId === me._id,
        ownerName: owner?.name ?? "Unknown",
        trustedLender: owner?.trustedLender ?? false,
      });
    }
    return out;
  },
});

export const mine = query({
  args: {},
  handler: async (ctx) => {
    const me = await getCurrentUser(ctx);
    if (!me) return [];
    return await ctx.db.query("tools").withIndex("by_owner", (q) => q.eq("ownerId", me._id)).collect();
  },
});

function validate(a: { name: string; category: string; condition: string; description: string }) {
  return {
    name: clean(a.name, 80),
    category: clean(a.category, 40).toLowerCase(),
    condition: clean(a.condition, 40),
    description: clean(a.description, 500),
  };
}

const fields = {
  name: v.string(),
  category: v.string(),
  condition: v.string(),
  description: v.string(),
};

export const create = mutation({
  args: fields,
  handler: async (ctx, args) => {
    const me = await requireUser(ctx);
    return await ctx.db.insert("tools", { ownerId: me._id, ...validate(args) });
  },
});

async function ownOrThrow(ctx: QueryCtx, toolId: Id<"tools">, me: Doc<"users">, allowAdmin: boolean) {
  const tool = await ctx.db.get(toolId);
  if (!tool) throw new Error("Not found");
  if (tool.ownerId !== me._id && !(allowAdmin && me.role === "admin")) throw new Error("Forbidden");
  return tool;
}

export const update = mutation({
  args: { toolId: v.id("tools"), ...fields },
  handler: async (ctx, { toolId, ...rest }) => {
    const me = await requireUser(ctx);
    await ownOrThrow(ctx, toolId, me, false); // admins moderate by removing, not by editing
    await ctx.db.patch(toolId, validate(rest));
  },
});

export const remove = mutation({
  args: { toolId: v.id("tools") },
  handler: async (ctx, { toolId }) => {
    const me = await requireUser(ctx);
    await ownOrThrow(ctx, toolId, me, true); // owner or admin
    const loans = await ctx.db.query("loans").withIndex("by_tool", (q) => q.eq("toolId", toolId)).collect();
    if (loans.some((l) => l.status === "approved") && me.role !== "admin") {
      throw new Error("Tool is currently on loan");
    }
    for (const l of loans) await ctx.db.delete(l._id);
    await ctx.db.delete(toolId);
  },
});
