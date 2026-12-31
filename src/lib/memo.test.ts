import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Memo } from "./memo"

describe("Memo", () => {
  const before = process.env.ROUTE_CACHE_MS
  beforeEach(() => { process.env.ROUTE_CACHE_MS = "20" })
  afterEach(() => {
    if (before === undefined) delete process.env.ROUTE_CACHE_MS
    else process.env.ROUTE_CACHE_MS = before
  })
  const counter = () => {
    const state = { n: 0 }
    return { state, load: async () => { await Bun.sleep(2); return ++state.n } }
  }

  test("many requests at once cause one read", async () => {
    const memo = new Memo()
    const { state, load } = counter()
    expect(await Promise.all(Array.from({ length: 50 }, () => memo.get("a", load)))).toEqual(Array(50).fill(1))
    expect(state.n).toBe(1)
  })

  test("an old answer is used while the new one is fetched", async () => {
    const memo = new Memo()
    const { load } = counter()
    await memo.get("a", load)
    await Bun.sleep(30)
    expect(await memo.get("a", load)).toBe(1)
    await Bun.sleep(10)
    expect(await memo.get("a", load)).toBe(2)
  })

  test("an answer that is too old is never used", async () => {
    const memo = new Memo()
    const { load } = counter()
    await memo.get("a", load)
    await Bun.sleep(260)
    expect(await memo.get("a", load)).toBe(2)
  })

  test("a read that started before clear() is not kept", async () => {
    const memo = new Memo()
    const { load } = counter()
    const early = memo.get("a", load)
    memo.clear()
    expect(await early).toBe(1)
    expect(await memo.get("a", load)).toBe(2)
  })

  test("errors are not kept, and a failed refresh keeps the last answer", async () => {
    const memo = new Memo()
    const down = async (): Promise<number> => { throw new Error("down") }
    await expect(memo.get("a", down)).rejects.toThrow("down")
    expect(await memo.get("a", async () => 7)).toBe(7)
    await Bun.sleep(30)
    expect(await memo.get("a", down)).toBe(7)
  })

  test("0 switches the memory off", async () => {
    process.env.ROUTE_CACHE_MS = "0"
    const memo = new Memo()
    const { state, load } = counter()
    await memo.get("a", load)
    await memo.get("a", load)
    expect(state.n).toBe(2)
    expect([memo.due("x", 1000), memo.due("x", 1000)]).toEqual([true, true])
  })
})
