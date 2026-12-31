import type { ReactNode } from "react"
import { act, renderHook, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query"
import { createConfig, WagmiProvider } from "wagmi"
import { connect } from "wagmi/actions"
import { injected } from "wagmi/connectors"
import { sepolia } from "wagmi/chains"
import { ContractFunctionRevertedError, custom, encodeErrorResult, type Hex } from "viem"
import { toast } from "sonner"
import { StableCoinReactorABI } from "@/utils/abi/StableCoin"
import { useReactorTransactions } from "@/app/[coinId]/hooks/useReactorTransactions"
import { describeTransactionError } from "@/app/[coinId]/interactionUtils"

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}))

const WAD = 10n ** 18n
const reactor = "0x1111111111111111111111111111111111111111"
const wallet = "0x2222222222222222222222222222222222222222"
const baseToken = "0x4444444444444444444444444444444444444444"
const txHash = `0x${"ab".repeat(32)}` as const
const replacementHash = `0x${"ef".repeat(32)}` as const
type Input = Parameters<typeof useReactorTransactions>[0]
type Mode = "reject" | "noFunds" | "revert" | "revertNoReason" | "replayNoFunds" | "rpcDown" | "success" | "replacedRevert" | "replacedSuccess" | "cancelled" | "replacedByOther" | "replacedByOtherRevert"
type RpcRequest = { method: string; params?: readonly unknown[] }
type ReceiptStep = "success" | "reverted" | "missing" | "error" | Promise<unknown>
type AfterReplay = ReceiptStep | ReceiptStep[]
const clients: QueryClient[] = []

const reactorError = (errorName: "ExcessiveSlippage" | "ReserveRatioOutOfRange") =>
  errorName === "ExcessiveSlippage"
    ? encodeErrorResult({ abi: StableCoinReactorABI, errorName })
    : encodeErrorResult({ abi: StableCoinReactorABI, errorName, args: [WAD] })

const receipt = (status: "0x0" | "0x1") => ({
  transactionHash: txHash, blockHash: `0x${"cd".repeat(32)}`, blockNumber: "0x10",
  transactionIndex: "0x0", from: wallet, to: reactor, cumulativeGasUsed: "0x5208",
  gasUsed: "0x5208", effectiveGasPrice: "0x1", contractAddress: null, logs: [],
  logsBloom: `0x${"00".repeat(256)}`, status, type: "0x2",
})

const transaction = () => ({
  hash: txHash, blockHash: `0x${"cd".repeat(32)}`, blockNumber: "0x10",
  transactionIndex: "0x0", from: wallet, to: reactor, input: "0x", value: "0x0",
  gas: "0x5208", maxFeePerGas: "0x1", maxPriorityFeePerGas: "0x1", nonce: "0x0",
  type: "0x2", chainId: "0xaa36a7", v: "0x0", r: "0x1", s: "0x1", accessList: [],
})

function makeProvider(mode: Mode, revertData?: Hex, afterReplay?: AfterReplay) {
  const calls: string[] = []
  const steps = afterReplay === undefined ? [] : [afterReplay].flat()
  const replaced = ["replacedRevert", "replacedSuccess", "cancelled", "replacedByOther", "replacedByOtherRevert"].includes(mode)
  const replacement = {
    ...transaction(),
    hash: replacementHash,
    ...(mode === "cancelled" && { to: wallet }),
    ...(mode.startsWith("replacedByOther") && { input: "0x12345678" }),
  }
  const request = vi.fn(async ({ method, params }: RpcRequest) => {
    calls.push(method)
    if (method === "eth_getTransactionReceipt" && steps.length && calls.includes("eth_call")) {
      const step = steps.length > 1 ? steps.shift() : steps[0]
      if (step === "success") return receipt("0x1")
      if (step === "reverted") return receipt("0x0")
      if (step === "missing") return null
      if (step === "error") throw Object.assign(new Error("Too many requests"), { code: -32005 })
      return step
    }
    switch (method) {
      case "eth_chainId":
        return "0xaa36a7"
      case "eth_accounts":
      case "eth_requestAccounts":
        return [wallet]
      case "wallet_requestPermissions":
        return [{ parentCapability: "eth_accounts" }]
      case "eth_sendTransaction":
        if (mode === "reject") {
          throw Object.assign(new Error("User denied transaction signature."), { code: 4001 })
        }
        if (mode === "noFunds") {
          throw Object.assign(
            new Error("insufficient funds for gas * price + value: balance 0"),
            { code: -32603 },
          )
        }
        return txHash
      case "eth_blockNumber":
        return "0x10"
      case "eth_getTransactionReceipt":
        if (mode === "rpcDown") {
          throw Object.assign(new Error("Too many requests"), { code: -32005 })
        }
        if (replaced) {
          return params?.[0] === replacementHash
            ? { ...receipt(mode === "replacedRevert" || mode === "replacedByOtherRevert" ? "0x0" : "0x1"), transactionHash: replacementHash, to: replacement.to }
            : null
        }
        return receipt(mode === "success" ? "0x1" : "0x0")
      case "eth_getTransactionByHash":
        if (replaced) {
          return params?.[0] === txHash
            ? { ...transaction(), blockHash: null, blockNumber: null, transactionIndex: null }
            : replacement
        }
        return transaction()
      case "eth_getBlockByNumber":
        return {
          number: "0x10", hash: receipt("0x0").blockHash, timestamp: "0x1",
          gasLimit: "0x100000", gasUsed: "0x5208", size: "0x100",
          difficulty: "0x0", totalDifficulty: "0x0", uncles: [],
          transactions: [replacement],
        }
      case "eth_call":
        if (mode === "revertNoReason") return "0x"
        if (mode === "replayNoFunds") {
          throw Object.assign(new Error("insufficient funds for gas * price + value"), { code: -32000 })
        }
        throw Object.assign(new Error("execution reverted"), { code: 3, data: revertData })
      default:
        throw new Error(`Unexpected RPC method ${method}`)
    }
  })
  return { request, calls, on: vi.fn(), removeListener: vi.fn() }
}

function input(route: Input["route"]): Input {
  const refetch = () => vi.fn(async () => ({}) as never)
  return {
    transmutationOutput: route === "FISSION" || route === "FUSION" ? undefined : WAD,
    displayFusionBreakdown: route === "FUSION"
      ? { requestedBaseOut: WAD, grossBase: WAD, fee: 0n, devFeeAmount: 0n, netBase: WAD, neutronBurn: WAD, protonBurn: WAD }
      : null,
    neutronBalance: 10n * WAD, protonBalance: 10n * WAD,
    address: wallet, chainId: sepolia.id, amount: "1", setAmount: vi.fn(),
    useNativeBase: false, setUseNativeBase: vi.fn(), recipient: wallet, route,
    baseToken, refetchBaseToken: refetch(), baseDecimalsNumber: 18, nativeAsset: undefined,
    refetchNativeBalance: refetch(), refetchNeutronToken: refetch(), refetchProtonToken: refetch(),
    refetchFissionFee: refetch(), fusionFee: 0n, devFee: 0n, refetchFusionFee: refetch(),
    refetchReserve: refetch(), refetchBasePrice: refetch(), refetchReserveRatio: refetch(),
    refetchNeutronPrice: refetch(), refetchProtonPrice: refetch(),
    refetchNeutronTotalSupply: refetch(), refetchProtonTotalSupply: refetch(),
    refetchBaseBalance: refetch(), refetchNeutronBalance: refetch(), refetchProtonBalance: refetch(),
    baseAllowance: 0n, refetchBaseAllowance: refetch(),
    neutronDecimalsNumber: 18, protonDecimalsNumber: 18,
    fusionGrossBaseRaw: route === "FUSION" ? WAD : null,
    baseSymbolText: "USDC", reactorAddress: reactor,
  } as Input
}

async function setup(mode: Mode, route: Input["route"], revertData?: Hex, afterReplay?: AfterReplay, retry = false) {
  const provider = makeProvider(mode, revertData, afterReplay)
  const config = createConfig({
    chains: [sepolia],
    connectors: [injected({ target: () => ({ id: "stub", name: "Stub", provider: provider as never }) })],
    transports: { [sepolia.id]: custom(provider, { retryCount: 0 }) },
    pollingInterval: 50,
  })
  await connect(config, { connector: config.connectors[0] })
  const client = new QueryClient(retry ? {} : { defaultOptions: { queries: { retry: false } } })
  clients.push(client)
  const wrapper = ({ children }: { children: ReactNode }) => (
    <WagmiProvider config={config}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </WagmiProvider>
  )
  const props = input(route)
  const view = renderHook(() => useReactorTransactions(props), { wrapper })
  return { view, provider, props, client }
}

const lastError = () => String(vi.mocked(toast.error).mock.calls.at(-1)?.[0])

beforeEach(() => {
  vi.mocked(toast.error).mockClear()
  vi.mocked(toast.success).mockClear()
  vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => {
  notifyManager.setScheduler((callback) => setTimeout(callback, 0))
  clients.splice(0).forEach((client) => client.clear())
  vi.restoreAllMocks()
})

describe.each([
  ["FISSION", /^Fission failed/],
  ["FUSION", /^Fusion failed/],
  ["PROTON_TO_NEUTRON", /^Proton to neutron transmutation failed/],
  ["NEUTRON_TO_PROTON", /^Neutron to proton transmutation failed/],
] as const)("%s transaction feedback", (route, title) => {
  it("shows an error when the wallet rejects the transaction", async () => {
    const { view, provider, props } = await setup("reject", route)
    await act(async () => { await view.result.current.handleSwap() })

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(provider.calls).toContain("eth_sendTransaction")
    expect(lastError()).toMatch(title)
    expect(lastError()).toMatch(/rejected in your wallet/)
    expect(view.result.current.isProcessing).toBe(false)
    expect(props.setAmount).not.toHaveBeenCalled()
  })

  it("shows the decoded reason when the mined transaction reverts", async () => {
    const { view, provider, props } = await setup("revert", route, reactorError("ReserveRatioOutOfRange"))
    await act(async () => { await view.result.current.handleSwap() })

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(provider.calls).toContain("eth_getTransactionReceipt")
    expect(lastError()).toMatch(title)
    expect(lastError()).toMatch(/ReserveRatioOutOfRange/)
    expect(view.result.current.isProcessing).toBe(false)
    expect(toast.success).not.toHaveBeenCalled()
    expect(props.setAmount).not.toHaveBeenCalled()
  })
})

describe("approve transaction feedback", () => {
  it("shows an error when the wallet rejects the approval", async () => {
    const { view } = await setup("reject", "FISSION")
    expect(view.result.current.needsApproval).toBe(true)
    act(() => { view.result.current.handleApprove() })

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(lastError()).toMatch(/^Approval failed.*rejected in your wallet/)
    expect(view.result.current.isProcessing).toBe(false)
  })

  it("keeps the amount when the approval status is unknown", async () => {
    const { view, props } = await setup("rpcDown", "FISSION")
    act(() => { view.result.current.handleApprove() })

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(lastError()).toMatch(/^Approval was submitted but its final status could not be confirmed/)
    expect(props.setAmount).not.toHaveBeenCalled()
  })

  it("shows an error when the mined approval reverts", async () => {
    const { view, provider } = await setup("revert", "FISSION")
    act(() => { view.result.current.handleApprove() })

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(provider.calls).toContain("eth_getTransactionReceipt")
    expect(lastError()).toMatch(/^Approval failed/)
    expect(view.result.current.isProcessing).toBe(false)
  })
})

describe("readable failure reasons", () => {
  it("explains a slippage revert on a transmutation", async () => {
    const { view } = await setup("revert", "NEUTRON_TO_PROTON", reactorError("ExcessiveSlippage"))
    await act(async () => { await view.result.current.handleSwap() })

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(lastError()).toMatch(/price likely moved/i)
  })

  it("still reports a reverted receipt whose replay gives no reason", async () => {
    const { view } = await setup("revertNoReason", "PROTON_TO_NEUTRON")
    await act(async () => { await view.result.current.handleSwap() })

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(lastError()).toBe("Proton to neutron transmutation failed. The transaction reverted.")
  })

  it("explains a wallet without enough funds for gas", async () => {
    const { view } = await setup("noFunds", "FISSION")
    await act(async () => { await view.result.current.handleSwap() })

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(lastError()).toMatch(/not enough funds/i)
  })

  it("shows a require message from a reverted receipt", async () => {
    const requireData = encodeErrorResult({
      abi: [{ type: "error", name: "Error", inputs: [{ name: "message", type: "string" }] }],
      errorName: "Error",
      args: ["ERC20: insufficient allowance"],
    })
    const { view } = await setup("revert", "FISSION", requireData)
    await act(async () => { await view.result.current.handleSwap() })

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(lastError()).toBe("Fission failed. ERC20: insufficient allowance")
  })

  it("shows a plain revert message as written", () => {
    const error = new ContractFunctionRevertedError({
      abi: StableCoinReactorABI,
      functionName: "fission",
      data: encodeErrorResult({
        abi: [{ type: "error", name: "Error", inputs: [{ name: "message", type: "string" }] }],
        errorName: "Error",
        args: ["Reactor paused"],
      }),
    })
    expect(describeTransactionError(error)).toBe("Reactor paused")
  })
})

describe("repeated failures", () => {
  it("shows a second wallet rejection after a retry", async () => {
    const { view } = await setup("reject", "FISSION")
    await act(async () => { await view.result.current.handleSwap() })
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))

    await act(async () => { await view.result.current.handleSwap() })
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2))
  })

  it("does not repeat the error when a failed receipt is fetched again", async () => {
    const { view, provider, client } = await setup("revert", "FISSION", reactorError("ReserveRatioOutOfRange"))
    await act(async () => { await view.result.current.handleSwap() })
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    const receiptReads = () =>
      provider.calls.filter((method) => method === "eth_getTransactionReceipt").length
    const readsBefore = receiptReads()

    await act(async () => { await client.refetchQueries({ type: "active" }) })
    await waitFor(() => expect(receiptReads()).toBeGreaterThanOrEqual(readsBefore + 2))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    expect(toast.error).toHaveBeenCalledTimes(1)
  })
})

describe("receipt errors without a confirmed revert", () => {
  const unconfirmed =
    "Fission was submitted but its final status could not be confirmed. Check your wallet or explorer before retrying."
  const replayed = (calls: string[]) => calls.slice(calls.indexOf("eth_call") + 1)

  it.each(["missing", "error"] as const)(
    "says the status is unknown and clears the amount when the receipt lookup gives %s",
    async (afterReplay) => {
      const { view, provider, props } = await setup("revertNoReason", "FISSION", undefined, afterReplay)
      await act(async () => { await view.result.current.handleSwap() })

      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
      expect(lastError()).toBe(unconfirmed)
      expect(replayed(provider.calls)).toContain("eth_getTransactionReceipt")
      expect(props.setAmount).toHaveBeenCalledWith("")
      expect(view.result.current.isProcessing).toBe(false)
    },
  )

  it("refetches and shows success when the receipt lookup says it succeeded", async () => {
    const { view, provider, props } = await setup("revertNoReason", "FISSION", undefined, "success")
    await act(async () => { await view.result.current.handleSwap() })

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Base converted into neutron + proton"))
    expect(replayed(provider.calls)).toContain("eth_getTransactionReceipt")
    expect(props.setAmount).toHaveBeenCalledWith("")
    expect(toast.error).not.toHaveBeenCalled()
  })

  it("refetches only once and warns once when the wait keeps failing", async () => {
    const flaky = ["success", "error", "error"] as const
    const { view, provider, props, client } = await setup(
      "revertNoReason", "FISSION", undefined, [...flaky, ...flaky, "success"],
    )
    await act(async () => { await view.result.current.handleSwap() })

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(lastError()).toBe(unconfirmed)
    const reads = () => replayed(provider.calls).filter((method) => method === "eth_getTransactionReceipt").length
    const readsBefore = reads()

    await act(async () => { await client.refetchQueries({ type: "active" }) })
    await waitFor(() => expect(reads()).toBeGreaterThanOrEqual(readsBefore + 3))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(props.setAmount).toHaveBeenCalledTimes(1)
    expect(toast.success).not.toHaveBeenCalled()
    expect(view.result.current.isProcessing).toBe(false)
  })

  it("stays busy while the refetch after a successful lookup runs", async () => {
    let finish!: (value: unknown) => void
    const pending = new Promise((resolve) => { finish = resolve })
    const { view, provider } = await setup("revertNoReason", "FISSION", undefined, ["success", pending])
    await act(async () => { await view.result.current.handleSwap() })

    await waitFor(() =>
      expect(replayed(provider.calls).filter((method) => method === "eth_getTransactionReceipt")).toHaveLength(2),
    )
    expect(view.result.current.isProcessing).toBe(true)
    await act(async () => { finish(receipt("0x1")) })

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Base converted into neutron + proton"))
    expect(view.result.current.isProcessing).toBe(false)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it("keeps a confirmed revert when a later receipt lookup fails", async () => {
    const { view, provider, props, client } = await setup(
      "revert", "FISSION", reactorError("ReserveRatioOutOfRange"), ["reverted", "error"],
    )
    await act(async () => { await view.result.current.handleSwap() })
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(lastError()).toMatch(/^Fission failed.*ReserveRatioOutOfRange/)
    const reads = () => replayed(provider.calls).filter((method) => method === "eth_getTransactionReceipt").length
    const readsBefore = reads()

    await act(async () => { await client.refetchQueries({ type: "active" }) })
    await waitFor(() => expect(reads()).toBeGreaterThanOrEqual(readsBefore + 3))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(props.setAmount).not.toHaveBeenCalled()
  })

  it("says the reverted transaction failed even when its replay fails", async () => {
    const { view } = await setup("replayNoFunds", "FISSION")
    await act(async () => { await view.result.current.handleSwap() })

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(lastError()).toBe("Fission failed. The transaction reverted.")
  })

  it("keeps the action busy until the receipt lookup settles", async () => {
    let finish!: (value: unknown) => void
    const pending = new Promise((resolve) => { finish = resolve })
    const { view, provider } = await setup("revertNoReason", "FISSION", undefined, pending)
    await act(async () => { await view.result.current.handleSwap() })

    await waitFor(() => expect(replayed(provider.calls)).toContain("eth_getTransactionReceipt"))
    expect(view.result.current.isProcessing).toBe(true)
    expect(toast.error).not.toHaveBeenCalled()
    await act(async () => { finish(null) })

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(lastError()).toBe(unconfirmed)
    expect(view.result.current.isProcessing).toBe(false)
  })

  it("shows no toast after unmount while the receipt lookup is in flight", async () => {
    let finish!: (value: unknown) => void
    const pending = new Promise((resolve) => { finish = resolve })
    const { view, provider } = await setup("revertNoReason", "FISSION", undefined, pending)
    await act(async () => { await view.result.current.handleSwap() })

    await waitFor(() => expect(replayed(provider.calls)).toContain("eth_getTransactionReceipt"))
    expect(toast.error).not.toHaveBeenCalled()
    view.unmount()
    await act(async () => {
      finish(receipt("0x0"))
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(toast.error).not.toHaveBeenCalled()
  })

  it("says the status is unknown when the receipt cannot be read at all", async () => {
    const { view, props } = await setup("rpcDown", "FUSION")
    await act(async () => { await view.result.current.handleSwap() })

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(lastError()).toBe(
      "Fusion was submitted but its final status could not be confirmed. Check your wallet or explorer before retrying.",
    )
    expect(view.result.current.isProcessing).toBe(false)
    expect(props.setAmount).toHaveBeenCalledWith("")
  })
})

describe("successful transaction", () => {
  it("keeps the success toast and clears the amount after fission", async () => {
    const { view, props } = await setup("success", "FISSION")
    await act(async () => { await view.result.current.handleSwap() })

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Base converted into neutron + proton"))
    expect(props.setAmount).toHaveBeenCalledWith("")
    expect(toast.error).not.toHaveBeenCalled()
  })

  it("does not reuse a successful replacement receipt for the next transaction", async () => {
    const { view, provider, props } = await setup("replacedSuccess", "FISSION")
    await act(async () => { await view.result.current.handleSwap() })
    await waitFor(() => expect(toast.success).toHaveBeenCalledOnce())
    vi.mocked(props.setAmount).mockClear()
    props.amount = "2"
    view.rerender()

    const nextHash = `0x${"12".repeat(32)}` as const
    const request = provider.request.getMockImplementation()!
    provider.request.mockImplementation(async (args: RpcRequest) => {
      if (args.method === "eth_sendTransaction") return nextHash
      if (args.method === "eth_getTransactionByHash" && args.params?.[0] === nextHash) {
        return { ...transaction(), hash: nextHash }
      }
      if (args.method === "eth_getTransactionReceipt" && args.params?.[0] === nextHash) {
        throw Object.assign(new Error("Too many requests"), { code: -32005 })
      }
      return request(args)
    })
    await act(async () => { await view.result.current.handleSwap() })

    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce())
    expect(lastError()).toMatch(/^Fission was submitted but its final status could not be confirmed/)
    expect(props.setAmount).toHaveBeenCalledOnce()
    expect(props.setAmount).toHaveBeenCalledWith("")
    expect(toast.success).toHaveBeenCalledOnce()
    expect(view.result.current.isProcessing).toBe(false)
  })
})

describe.each([
  "FISSION", "FUSION", "PROTON_TO_NEUTRON", "NEUTRON_TO_PROTON", "APPROVAL",
] as const)("%s receipt outcomes", (action) => {
  const submit = async (view: Awaited<ReturnType<typeof setup>>["view"]) => {
    await act(async () => {
      if (action === "APPROVAL") view.result.current.handleApprove()
      else await view.result.current.handleSwap()
    })
  }
  const route = action === "APPROVAL" ? "FISSION" : action

  it("reports a reverted speed-up with its reason and keeps the amount", async () => {
    const { view, provider, props } = await setup(
      "replacedRevert", route, reactorError("ReserveRatioOutOfRange"),
    )
    await submit(view)

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(provider.calls).toContain("eth_getBlockByNumber")
    expect(lastError()).toMatch(/failed.*ReserveRatioOutOfRange/)
    expect(props.setAmount).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
    expect(view.result.current.isProcessing).toBe(false)
  })

  it("reports a reverted speed-up and stops waiting when receipt queries retry", async () => {
    const { view, props } = await setup(
      "replacedRevert", route, reactorError("ReserveRatioOutOfRange"), undefined, true,
    )
    await submit(view)

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(lastError()).toMatch(/failed.*ReserveRatioOutOfRange/)
    expect(props.setAmount).not.toHaveBeenCalled()
    expect(view.result.current.isProcessing).toBe(false)
  })

  it("keeps processing while a replaced send's revert reason is read", async () => {
    const { view, provider } = await setup("replacedRevert", route, reactorError("ReserveRatioOutOfRange"))
    const request = provider.request.getMockImplementation()!
    provider.request.mockImplementation(async (args: RpcRequest) => {
      if (args.method !== "eth_call") return request(args)
      provider.calls.push(args.method)
      return new Promise(() => {})
    })
    await submit(view)

    await waitFor(() => expect(provider.calls).toContain("eth_call"))
    view.rerender()
    expect(view.result.current.isProcessing).toBe(true)
    expect(toast.error).not.toHaveBeenCalled()
  })

  // Query results can render ahead of other pending updates, so the reason must be read in that render.
  it.each([false, true])("does not report a cancelled send as done (query first: %s)", async (queryFirst) => {
    if (queryFirst) notifyManager.setScheduler((callback) => callback())
    const { view, props } = await setup("cancelled", route)
    await submit(view)

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(lastError()).toMatch(/did not complete\. The transaction was cancelled in your wallet\.$/)
    expect(toast.success).not.toHaveBeenCalled()
    expect(props.setAmount).not.toHaveBeenCalled()
    expect(view.result.current.isProcessing).toBe(false)
  })

  it.each([
    ["replacedByOther", false],
    ["replacedByOther", true],
    ["replacedByOtherRevert", false],
  ] as const)(
    "does not report a send replaced by a different transaction as done (%s, query first: %s)",
    async (mode, queryFirst) => {
      if (queryFirst) notifyManager.setScheduler((callback) => callback())
      const { view, props } = await setup(mode, route, reactorError("ReserveRatioOutOfRange"))
      await submit(view)

      await waitFor(() => expect(toast.error).toHaveBeenCalled())
      await waitFor(() => expect(view.result.current.isProcessing).toBe(false))
      expect(toast.error).toHaveBeenCalledTimes(1)
      expect(lastError()).toMatch(/did not complete\. Your wallet replaced it with a different transaction\./)
      expect(toast.success).not.toHaveBeenCalled()
      if (action === "APPROVAL") expect(props.setAmount).not.toHaveBeenCalled()
      else expect(props.setAmount).toHaveBeenCalledWith("")
    },
  )

  it.each(["success", "replacedSuccess"] as const)(
    "preserves a confirmed %s and the next amount through an RPC outage",
    async (mode) => {
      const { view, provider, props, client } = await setup(mode, route)
      await submit(view)
      await waitFor(() => expect(props.refetchBaseBalance).toHaveBeenCalledOnce())
      const successCount = vi.mocked(toast.success).mock.calls.length
      vi.mocked(props.setAmount).mockClear()
      vi.mocked(props.refetchBaseBalance).mockClear()
      props.amount = "2"
      view.rerender()

      const request = provider.request.getMockImplementation()!
      provider.request.mockImplementation(async (args: RpcRequest) => {
        if (args.method === "eth_getTransactionReceipt") {
          provider.calls.push(args.method)
          throw Object.assign(new Error("Too many requests"), { code: -32005 })
        }
        return request(args)
      })
      await act(async () => { await client.refetchQueries({ type: "active" }) })
      await waitFor(() =>
        expect(client.getQueryCache().getAll().some((query) => query.state.status === "error")).toBe(true),
      )

      expect(toast.error).not.toHaveBeenCalled()
      expect(props.setAmount).not.toHaveBeenCalled()
      expect(view.result.current.isProcessing).toBe(false)

      provider.request.mockImplementation(request)
      await act(async () => { await client.refetchQueries({ type: "active" }) })
      expect(toast.success).toHaveBeenCalledTimes(successCount)
      expect(toast.error).not.toHaveBeenCalled()
      expect(props.setAmount).not.toHaveBeenCalled()
      expect(props.refetchBaseBalance).not.toHaveBeenCalled()
    },
  )
})
