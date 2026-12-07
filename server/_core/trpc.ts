import { TRPCError } from "@trpc/server";
import { comprobarAccesoAdmin } from "./adminAuth";
import { initTRPC } from "@trpc/server";
import superjson from "superjson";
import type { TrpcContext } from "./context";

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
});

export const router = t.router;
export const publicProcedure = t.procedure;

/** Lanza el error adecuado si la contraseña del panel no es válida para esta petición. */
export function exigirAdmin(password: unknown, ctx: TrpcContext) {
  const r = comprobarAccesoAdmin(password, ctx.req.ip);
  if (!r.ok) throw new TRPCError({ code: r.codigo, message: r.mensaje });
}
