import { afterEach, expect, test } from "bun:test"
import { decryptSecret, encryptSecret } from "./crypto"

const previous = process.env.PROVIDER_KEY_SECRET
afterEach(() => {
  if (previous === undefined) delete process.env.PROVIDER_KEY_SECRET
  else process.env.PROVIDER_KEY_SECRET = previous
})

test("a key saved before PROVIDER_KEY_SECRET was set can still be read", () => {
  delete process.env.PROVIDER_KEY_SECRET
  const legacy = encryptSecret("provider-key-value")
  process.env.PROVIDER_KEY_SECRET = "p".repeat(32)
  expect(decryptSecret(legacy)).toBe("provider-key-value")
  // Saved again, it no longer depends on SESSION_SECRET.
  const current = encryptSecret("provider-key-value")
  expect(decryptSecret(current)).toBe("provider-key-value")
  delete process.env.PROVIDER_KEY_SECRET
  expect(() => decryptSecret(current)).toThrow()
})
