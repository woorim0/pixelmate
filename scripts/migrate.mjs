import { readFile } from "node:fs/promises";
import { Client } from "pg";

const connectionString = process.env.DATABASE_URL_UNPOOLED;
if (!connectionString) throw new Error("DATABASE_URL_UNPOOLED is required");

const migration = await readFile(new URL("../migrations/0001_create_pixelmate_projects.sql", import.meta.url), "utf8");
const client = new Client({ connectionString });

await client.connect();
try {
  await client.query(migration);
  console.log("Pixelmate project database migration applied.");
} finally {
  await client.end();
}
