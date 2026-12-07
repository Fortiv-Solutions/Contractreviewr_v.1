import { dispatch } from "@/lib/router";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ path: string[] }> };
const h = async (req: Request, c: Ctx) => dispatch(req, (await c.params).path ?? []);
export { h as GET, h as POST, h as PUT, h as PATCH, h as DELETE };
