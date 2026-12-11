import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		environment: "node",
		// Local-time conversions must be deterministic on every machine and in CI.
		env: { TZ: "UTC" },
		setupFiles: ["./test/setup.ts"],
	},
});
