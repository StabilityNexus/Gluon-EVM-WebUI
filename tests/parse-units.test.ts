import { describe, expect, it } from "vitest"
import { safeParseUnits } from "@/app/[coinId]/interactionUtils"

describe("safeParseUnits", () => {
  it("rejects amounts with more decimals than the token has", () => {
    expect(safeParseUnits("0.6", 0)).toBeNull()
    expect(safeParseUnits("0.4", 0)).toBeNull()
    expect(safeParseUnits("1.2345678", 6)).toBeNull()
    expect(safeParseUnits("0.12345678", 6)).toBeNull()
    expect(safeParseUnits("1.0000000000000000001", 18)).toBeNull()
  })

  it("parses amounts that fit the token decimals exactly", () => {
    expect(safeParseUnits("1.234567", 6)).toBe(1_234_567n)
    expect(safeParseUnits("3", 0)).toBe(3n)
    expect(safeParseUnits(".5", 1)).toBe(5n)
    expect(safeParseUnits("12.", 2)).toBe(1_200n)
    expect(safeParseUnits("0.000000000000000001", 18)).toBe(1n)
  })

  it("ignores trailing zeros past the token decimals", () => {
    expect(safeParseUnits("1.0", 0)).toBe(1n)
    expect(safeParseUnits("1.23000000", 2)).toBe(123n)
  })

  it("keeps the existing empty, zero and invalid cases", () => {
    expect(safeParseUnits("1", undefined)).toBeNull()
    expect(safeParseUnits("", 6)).toBe(0n)
    expect(safeParseUnits("0.0000", 0)).toBe(0n)
    expect(safeParseUnits("abc", 6)).toBeNull()
  })
})
