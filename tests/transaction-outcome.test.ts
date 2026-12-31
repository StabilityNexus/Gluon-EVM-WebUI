import { describe, expect, it } from "vitest"
import { createPublicClient, custom, type Hex, type ReplacementReason } from "viem"
import { waitForTransactionReceipt } from "viem/actions"
import { sepolia } from "viem/chains"
import { transactionOutcome } from "@/app/[coinId]/interactionUtils"

const wallet = "0x2222222222222222222222222222222222222222"
const reactor = "0x1111111111111111111111111111111111111111"
const originalHash = `0x${"ab".repeat(32)}` as const
const replacementHash = `0x${"ef".repeat(32)}` as const
const fissionInput = "0x2f0c5b4e"

const transaction = (fields: Record<string, unknown>) => ({
  hash: originalHash, blockHash: null, blockNumber: null, transactionIndex: null,
  from: wallet, to: reactor, input: fissionInput, value: "0x0",
  gas: "0x5208", maxFeePerGas: "0x1", maxPriorityFeePerGas: "0x1", nonce: "0x7",
  type: "0x2", chainId: "0xaa36a7", v: "0x0", r: "0x1", s: "0x1", accessList: [],
  ...fields,
})

function clientWithReplacement(replacement: Record<string, unknown>) {
  const mined = transaction({
    ...replacement,
    hash: replacementHash, blockHash: `0x${"cd".repeat(32)}`, blockNumber: "0x10", transactionIndex: "0x0",
  })
  const request = async ({ method, params }: { method: string; params?: readonly unknown[] }) => {
    const hash = params?.[0] as Hex | undefined
    switch (method) {
      case "eth_chainId":
        return "0xaa36a7"
      case "eth_blockNumber":
        return "0x10"
      case "eth_getTransactionByHash":
        return hash === originalHash ? transaction({}) : mined
      case "eth_getTransactionReceipt":
        if (hash !== replacementHash) return null
        return {
          transactionHash: replacementHash, blockHash: mined.blockHash, blockNumber: "0x10",
          transactionIndex: "0x0", from: wallet, to: mined.to, cumulativeGasUsed: "0x5208",
          gasUsed: "0x5208", effectiveGasPrice: "0x1", contractAddress: null, logs: [],
          logsBloom: `0x${"00".repeat(256)}`, status: "0x1", type: "0x2",
        }
      case "eth_getBlockByNumber":
        return {
          number: "0x10", hash: mined.blockHash, timestamp: "0x1", gasLimit: "0x100000",
          gasUsed: "0x5208", size: "0x100", difficulty: "0x0", totalDifficulty: "0x0",
          uncles: [], transactions: [mined],
        }
      default:
        throw new Error(`Unexpected RPC method ${method}`)
    }
  }
  return createPublicClient({ chain: sepolia, transport: custom({ request }), pollingInterval: 10 })
}

describe("transactionOutcome with viem's replacement detection", () => {
  it.each([
    ["cancelled", "cancelled", { to: wallet, input: "0x" }],
    ["replaced", "replaced", { input: "0x12345678" }],
    ["repriced", "success", { maxFeePerGas: "0x2", maxPriorityFeePerGas: "0x2" }],
  ] as const)("treats a %s send as %s", async (expectedReason, outcome, replacement) => {
    let reason: ReplacementReason | undefined
    const receipt = await waitForTransactionReceipt(clientWithReplacement(replacement), {
      hash: originalHash,
      timeout: 5_000,
      onReplaced: (replaced) => { reason = replaced.reason },
    })

    expect(receipt.status).toBe("success")
    expect(reason).toBe(expectedReason)
    expect(transactionOutcome(receipt.status, reason)).toBe(outcome)
  })
})
