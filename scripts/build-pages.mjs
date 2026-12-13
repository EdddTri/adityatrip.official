import { build } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { writeFile } from "node:fs/promises";

const origin = process.env.PLANNER_API_ORIGIN;
if (
  !origin ||
  !origin.startsWith("https://") ||
  new URL(origin).origin !== origin
)
  throw Error(
    "Set PLANNER_API_ORIGIN to the HTTPS origin of the planner server, without a trailing slash.",
  );

const outDir = resolve("dist/pages");
await build({
  configFile: false,
  envFile: false,
  root: resolve("static-client"),
  publicDir: resolve("public"),
  base: "./",
  plugins: [react()],
  define: { __PLANNER_API_ORIGIN__: JSON.stringify(origin) },
  build: { outDir, emptyOutDir: true },
});
await writeFile(resolve(outDir, ".nojekyll"), "");
