import { defineConfig } from "vitest/config";
import path from "path";

// Deliverable 8 (Project 2): regression test suite configuration.
// Mirrors tsconfig.json's "@/*" path alias so test files can import route
// handlers and lib modules exactly the way application code does.
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    globals: true,
  },
  // tsconfig.json sets "jsx": "preserve" for Next.js. Vitest follows
  // that and leaves JSX untransformed, which then fails import
  // analysis on any .tsx under test (dashboard pages). Override the
  // transform for tests only: the automatic runtime matches what Next
  // compiles to, and no test file itself uses JSX. (Vite 8 transforms
  // with oxc by default, so this must be the oxc option — an esbuild
  // jsx option is silently ignored when oxc options are present.)
  oxc: {
    jsx: { runtime: "automatic" },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./"),
    },
  },
});
