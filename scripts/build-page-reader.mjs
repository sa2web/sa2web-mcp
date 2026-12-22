import { build } from "esbuild";

await build({
  entryPoints: ["src/browser/page-runtime.ts"],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2020",
  outfile: "dist/browser/page-runtime.bundle.js",
  sourcemap: false,
  minify: false
});
