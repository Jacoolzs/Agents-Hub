import { defineWorkspace } from "vitest/config";

export default defineWorkspace(["packages/*", "apps/hub-server", "apps/web"]);
