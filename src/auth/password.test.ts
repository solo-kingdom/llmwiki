import { describe, expect, it } from "vitest";
import { hashPassword, validatePassword, verifyPassword } from "./password.js";

describe("password hashing", () => {
  it("validates password length bounds", () => {
    expect(validatePassword("short")).toContain("at least 8");
    expect(validatePassword("a".repeat(129))).toContain("at most 128");
    expect(validatePassword("valid-pass-123")).toBeNull();
  });

  it("hashes and verifies matching password with unique random salt", async () => {
    const h1 = await hashPassword("correct-horse-battery-staple");
    const h2 = await hashPassword("correct-horse-battery-staple");
    expect(h1).not.toBe(h2);
    expect(h1.startsWith("scrypt$16384$8$1$")).toBe(true);
    expect(await verifyPassword("correct-horse-battery-staple", h1)).toBe(true);
    expect(await verifyPassword("wrong-password", h1)).toBe(false);
  });

  it("rejects malformed stored hashes", async () => {
    expect(await verifyPassword("anything", "")).toBe(false);
    expect(await verifyPassword("anything", "bcrypt$12$bad")).toBe(false);
    expect(await verifyPassword("anything", "scrypt$16384$8$1$bad$bad")).toBe(false);
  });
});
