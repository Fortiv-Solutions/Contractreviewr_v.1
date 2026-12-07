import { seedDemo } from "../src/lib/demo/seed";
import { closeDb } from "../src/lib/db";

seedDemo((m) => console.log(m))
  .then(async () => { await closeDb(); process.exit(0); })
  .catch((e) => { console.error(e); process.exit(1); });
