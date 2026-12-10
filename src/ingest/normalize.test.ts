import { describe, expect, it } from "vitest";
import { slugWithFallback } from "./normalize.js";

describe("normalize slugWithFallback", () => {
  const fixedNow = new Date(2026, 10, 30, 18, 53, 27); // 2026-11-30 18:53:27 local

  it("appends full timestamp when title has no trailing date", () => {
    expect(slugWithFallback("vanta alembic rehearsal", "text", fixedNow)).toBe(
      "vanta-alembic-rehearsal-20261130-185327",
    );
  });

  it("avoids repeating YYYYMMDD when title already ends with today's compact or ISO date", () => {
    expect(slugWithFallback("vanta-merge-migration-renumber-20261130", "text", fixedNow)).toBe(
      "vanta-merge-migration-renumber-20261130-185327",
    );
    expect(slugWithFallback("fleet diff 2026-11-30", "text", fixedNow)).toBe(
      "fleet-diff-2026-11-30-185327",
    );
  });
});
