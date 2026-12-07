import fs from "node:fs";
import path from "node:path";

for (const d of ["pgdata", "files"]) fs.rmSync(path.resolve(process.cwd(), "storage", d), { recursive: true, force: true });
console.log("Local database and uploaded files removed. Run `npm run db:seed` to recreate the demo data.");
