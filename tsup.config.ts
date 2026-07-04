import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "node22",
  platform: "node",
  clean: true,
  sourcemap: true,
  // Keep node builtins and npm deps external; only bundle our own code.
  banner: { js: "#!/usr/bin/env node" },
});
