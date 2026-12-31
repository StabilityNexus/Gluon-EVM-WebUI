import {
  BaseError,
  ContractFunctionRevertedError,
  InsufficientFundsError,
  UserRejectedRequestError,
  decodeErrorResult,
  formatUnits,
  parseUnits,
  type Hex,
  type ReplacementReason,
  type TransactionReceipt,
} from "viem"
import { StableCoinReactorABI } from "@/utils/abi/StableCoin"

export type TokenOption = "BASE" | "BUNDLE" | "NEUTRON" | "PROTON"

export type SwapRoute =
  "FISSION" | "FUSION" | "PROTON_TO_NEUTRON" | "NEUTRON_TO_PROTON"

export const allowedTargets: Record<TokenOption, TokenOption[]> = {
  BASE: ["BUNDLE"],
  BUNDLE: ["BASE"],
  NEUTRON: ["PROTON"],
  PROTON: ["NEUTRON"],
}

export const routeMap: Record<string, SwapRoute> = {
  "BASE->BUNDLE": "FISSION",
  "BUNDLE->BASE": "FUSION",
  "PROTON->NEUTRON": "PROTON_TO_NEUTRON",
  "NEUTRON->PROTON": "NEUTRON_TO_PROTON",
}

export const formatPercentFromWad = (value?: bigint) => {
  if (!value) return "0.0%"
  const percent = Number(value) / 1e16
  return `${percent.toFixed(1)}%`
}

export const trimFormattedAmount = (value: string, precision = 6) => {
  const [integer, fraction] = value.split(".")
  if (!fraction) return integer
  const sliced = fraction.slice(0, precision).replace(/0+$/, "")
  return sliced.length ? `${integer}.${sliced}` : integer
}

export const formatBalance = (
  balance?: bigint,
  decimals?: number,
  precision = 4,
) => {
  if (balance === undefined || decimals === undefined) return "0"
  const formatted = formatUnits(balance, decimals)
  return trimFormattedAmount(formatted, precision)
}

export const pow10 = (decimals: number) => BigInt(10) ** BigInt(decimals)

export const safeParseUnits = (value: string, decimals?: number) => {
  if (decimals === undefined) return null
  if (!value || Number(value) === 0) return BigInt(0)
  try {
    return parseUnits(value, decimals)
  } catch (error) {
    console.error("Failed to parse units:", error)
    return null
  }
}

export const shortenAddress = (value?: string, guard = 4) => {
  if (!value) return "—"
  if (value.length <= guard * 2 + 3) return value
  return `${value.slice(0, guard + 2)}…${value.slice(-guard)}`
}

export const WAD = 10n ** 18n

export const PEGGED_ASSET_WAD = 10n ** 18n

export const NATIVE_FLOW_CONTEXT_CHANGED = "NATIVE_FLOW_CONTEXT_CHANGED"

export const mulDiv = (a: bigint, b: bigint, denominator: bigint) => {
  if (denominator === 0n) return 0n
  return (a * b) / denominator
}

export const mulDivUp = (a: bigint, b: bigint, denominator: bigint) => {
  if (denominator === 0n) return 0n
  return (a * b + denominator - 1n) / denominator
}

export const scaleToWad = (value?: bigint, decimals?: number) => {
  if (value === undefined || decimals === undefined) return undefined
  if (decimals === 0) return value * WAD
  const scale = pow10(decimals)
  return scale === 0n ? undefined : mulDiv(value, WAD, scale)
}

export type InfoRow = {
  label: string
  value: string
  monospace?: boolean
  emphasize?: boolean
}

export type InfoSection = {
  title: string
  description?: string
  items: InfoRow[]
}

export const formatTokenValue = (
  amount: bigint | null | undefined,
  decimals?: number,
  symbol?: string,
  precision = 6,
) => {
  if (amount === null || amount === undefined || decimals === undefined)
    return "—"
  const formatted = formatBalance(amount, decimals, precision)
  return symbol ? `${formatted} ${symbol}` : formatted
}

export const formatWad = (value?: bigint, precision = 4) => {
  if (value === undefined) return "—"
  const formatted = formatUnits(value, 18)
  return trimFormattedAmount(formatted, precision)
}

const describeErrorName = (errorName?: string) => {
  if (errorName === "ExcessiveSlippage") {
    return "The price likely moved before the transaction was mined. Check the new quote and try again."
  }
  if (errorName && errorName !== "Error" && errorName !== "Panic") {
    return `The contract reverted with ${errorName}.`
  }
  return undefined
}

const revertReason = (error: BaseError) => {
  const reverted = error.walk((cause) => cause instanceof ContractFunctionRevertedError)
  if (reverted instanceof ContractFunctionRevertedError) {
    return reverted.reason || describeErrorName(reverted.data?.errorName)
  }

  // Receipt replay errors keep only the raw revert data.
  const withData = error.walk((cause) => {
    const data = (cause as { data?: unknown } | null)?.data
    return typeof data === "string" && data.startsWith("0x") && data.length >= 10
  }) as { data: Hex } | null
  if (!withData) return undefined
  try {
    // viem decodes Error(string) at runtime but does not type it.
    const { errorName, args } = decodeErrorResult({
      abi: StableCoinReactorABI,
      data: withData.data,
    }) as { errorName: string; args?: readonly unknown[] }
    if (errorName === "Error" && typeof args?.[0] === "string") return args[0]
    return describeErrorName(errorName)
  } catch {
    return undefined
  }
}

export const describeTransactionError = (error: unknown) => {
  if (!(error instanceof BaseError)) {
    const shortMessage = (error as { shortMessage?: unknown } | null)?.shortMessage
    return typeof shortMessage === "string" ? shortMessage : "The transaction did not succeed."
  }
  if (error.walk((cause) => cause instanceof UserRejectedRequestError)) {
    return "The request was rejected in your wallet."
  }
  // Wallets often report this as an internal error that viem reads as a revert.
  if (InsufficientFundsError.nodeMessage.test(error.message)) {
    return "Not enough funds to pay for gas."
  }
  return revertReason(error) ?? error.shortMessage
}

// Reason for a confirmed revert, ignoring errors from the replay.
export const describeRevertedTransaction = (error: unknown) =>
  (error instanceof BaseError && revertReason(error)) || "The transaction reverted."

export const TX_CANCELLED = "The transaction was cancelled in your wallet."
export const TX_REPLACED =
  "Your wallet replaced it with a different transaction. Check your wallet before retrying."

// A cancelled or differently replaced send did not do the requested action.
export const transactionOutcome = (
  status: TransactionReceipt["status"] | undefined,
  replacement?: ReplacementReason,
) => (replacement === "cancelled" || replacement === "replaced" ? replacement : status)
