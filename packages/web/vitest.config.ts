import { fileURLToPath } from "node:url";
import { defineProject } from "vitest/config";

import { versionDefine } from "./vite.config.js";

export default defineProject({
  define: versionDefine,
  root: fileURLToPath(new URL(".", import.meta.url)),
  test: {
    name: "web",
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
