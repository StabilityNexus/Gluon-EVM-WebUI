import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  usePublicClient,
  useSendTransaction,
  useWriteContract,
  useWaitForTransactionReceipt,
} from "wagmi"
import {
  parseUnits,
  isAddress,
  type Hex,
  type ReplacementReason,
  type TransactionReceipt,
} from "viem"
import {
  StableCoinReactorABI,
  WrappedNativeABI,
  ERC20ABI,
} from "@/utils/abi/StableCoin"
import { addressesEqual } from "@/utils/nativeAsset"
import { toast } from "sonner"
import {
  safeParseUnits,
  WAD,
  NATIVE_FLOW_CONTEXT_CHANGED,
  mulDiv,
  describeRevertedTransaction,
  describeTransactionError,
  transactionOutcome,
  TX_CANCELLED,
  TX_REPLACED,
} from "../interactionUtils"
import type { InteractionContext } from "./interactionTypes"
import type { InteractionForm } from "./useInteractionForm"
import type { ReactorContracts } from "./useReactorContracts"
import type { ReactorPricing } from "./useReactorPricing"
import type { InteractionQuote } from "./useInteractionQuote"

type ReactorTransactionsInput = Pick<
  InteractionContext & InteractionForm & ReactorContracts & ReactorPricing & InteractionQuote,
  | "transmutationOutput"
  | "displayFusionBreakdown"
  | "neutronBalance"
  | "protonBalance"
  | "address"
  | "chainId"
  | "amount"
  | "setAmount"
  | "useNativeBase"
  | "setUseNativeBase"
  | "recipient"
  | "route"
  | "baseToken"
  | "refetchBaseToken"
  | "baseDecimalsNumber"
  | "nativeAsset"
  | "refetchNativeBalance"
  | "refetchNeutronToken"
  | "refetchProtonToken"
  | "refetchFissionFee"
  | "fusionFee"
  | "devFee"
  | "refetchFusionFee"
  | "refetchReserve"
  | "refetchBasePrice"
  | "refetchReserveRatio"
  | "refetchNeutronPrice"
  | "refetchProtonPrice"
  | "refetchNeutronTotalSupply"
  | "refetchProtonTotalSupply"
  | "refetchBaseBalance"
  | "refetchNeutronBalance"
  | "refetchProtonBalance"
  | "baseAllowance"
  | "refetchBaseAllowance"
  | "neutronDecimalsNumber"
  | "protonDecimalsNumber"
  | "fusionGrossBaseRaw"
  | "baseSymbolText"
  | "reactorAddress"
>

function useReactorReceipt({
  hash,
  chainId,
}: { hash: Hex | undefined; chainId: number }) {
  // A ref, so the render that gets the receipt also sees the reason.
  const replacement = useRef<{
    hash: Hex | undefined
    chainId: number
    reason: ReplacementReason
    receipt: Pick<TransactionReceipt, "status" | "transactionHash">
  }>()
  const result = useWaitForTransactionReceipt({
    hash,
    chainId,
    onReplaced: ({ reason, transactionReceipt }) => {
      // Keep the mined receipt and reason in case the replacement replay throws.
      replacement.current = { hash, chainId, reason, receipt: transactionReceipt }
    },
  })
  const replaced =
    replacement.current?.hash === hash && replacement.current?.chainId === chainId
      ? replacement.current
      : undefined
  const receipt = result.data ?? replaced?.receipt
  const outcome = transactionOutcome(receipt?.status, replaced?.reason)
  const replacedBy = outcome === "cancelled" || outcome === "replaced" ? outcome : undefined

  return {
    ...result,
    // Retries keep loading after a replacement, but a failed try already has the outcome.
    isLoading: result.isLoading && !(replaced && result.failureReason),
    error: result.error ?? (replaced ? result.failureReason : null),
    receiptStatus: receipt?.status,
    replacedBy,
    // A later refetch error does not undo a confirmed receipt.
    isSuccess: !replacedBy && (result.isSuccess || receipt?.status === "success"),
  }
}

// writeContract never throws, so errors are read from hook state.
function useTransactionErrorFeedback({
  action,
  publicClient,
  hash,
  writeError,
  receiptError,
  receiptStatus,
  replacedBy,
  refetchReceipt,
  setAmount,
}: {
  action: string
  publicClient: ReturnType<typeof usePublicClient>
  hash: `0x${string}` | undefined
  writeError: Error | null
  receiptError: Error | null
  receiptStatus: TransactionReceipt["status"] | undefined
  replacedBy: "cancelled" | "replaced" | undefined
  refetchReceipt: () => unknown
  setAmount?: (amount: string) => void
}) {
  const handledReceipt = useRef<{
    hash?: `0x${string}`
    refetched?: boolean
    shown?: "reverted" | "unknown"
  }>({})
  const [settledReceiptError, setSettledReceiptError] = useState<Error | null>(null)

  useEffect(() => {
    if (writeError) {
      toast.error(`${action} failed. ${describeTransactionError(writeError)}`)
    }
  }, [action, writeError])

  useEffect(() => {
    if (!replacedBy || !hash) return
    if (replacedBy === "cancelled") {
      toast.error(`${action} did not complete. ${TX_CANCELLED}`)
      return
    }
    // The other transaction may have used the amount, so clear it.
    setAmount?.("")
    toast.error(`${action} did not complete. ${TX_REPLACED}`)
  }, [action, hash, replacedBy, setAmount])

  useEffect(() => {
    if (!receiptError || !hash || receiptStatus === "success" || replacedBy) return

    let cancelled = false
    // Only the receipt status proves a revert.
    const status = receiptStatus
      ? Promise.resolve(receiptStatus)
      : publicClient
        ? publicClient.getTransactionReceipt({ hash }).then(
            (receipt) => receipt.status,
            () => undefined,
          )
        : Promise.resolve(undefined)

    void status
      .then((receiptStatus) => {
        if (cancelled) return
        // Failed receipts refetch on focus, so handle each transaction once.
        if (handledReceipt.current.hash !== hash) handledReceipt.current = { hash }
        const handled = handledReceipt.current

        if (receiptStatus === "success" && !handled.refetched) {
          // The receipt succeeded, so refetch once to run the success handling.
          handled.refetched = true
          void refetchReceipt()
        } else if (receiptStatus === "reverted") {
          if (handled.shown === "reverted") return
          handled.shown = "reverted"
          toast.error(`${action} failed. ${describeRevertedTransaction(receiptError)}`)
        } else if (!handled.shown) {
          handled.shown = "unknown"
          // Clear the amount so it is not submitted twice.
          setAmount?.("")
          toast.error(
            `${action} was submitted but its final status could not be confirmed. Check your wallet or explorer before retrying.`,
          )
        }
      })
      .finally(() => {
        if (!cancelled) setSettledReceiptError(receiptError)
      })

    return () => {
      cancelled = true
    }
  }, [action, publicClient, hash, receiptError, receiptStatus, replacedBy, refetchReceipt, setAmount])

  return Boolean(receiptError && hash) &&
    receiptStatus !== "success" &&
    !replacedBy &&
    settledReceiptError !== receiptError
}

export function useReactorTransactions({
  transmutationOutput,
  displayFusionBreakdown,
  neutronBalance,
  protonBalance,
  address,
  chainId,
  amount,
  setAmount,
  useNativeBase,
  setUseNativeBase,
  recipient,
  route,
  baseToken,
  refetchBaseToken,
  baseDecimalsNumber,
  nativeAsset,
  refetchNativeBalance,
  refetchNeutronToken,
  refetchProtonToken,
  refetchFissionFee,
  fusionFee,
  devFee,
  refetchFusionFee,
  refetchReserve,
  refetchBasePrice,
  refetchReserveRatio,
  refetchNeutronPrice,
  refetchProtonPrice,
  refetchNeutronTotalSupply,
  refetchProtonTotalSupply,
  refetchBaseBalance,
  refetchNeutronBalance,
  refetchProtonBalance,
  baseAllowance,
  refetchBaseAllowance,
  neutronDecimalsNumber,
  protonDecimalsNumber,
  fusionGrossBaseRaw,
  baseSymbolText,
  reactorAddress,
}: ReactorTransactionsInput) {
  const latestAddressRef = useRef(address)
  const latestChainIdRef = useRef(chainId)

  useLayoutEffect(() => {
    latestAddressRef.current = address
    latestChainIdRef.current = chainId
    return () => {
      // An unverified reactor or network switch unmounts this hook. Any pending
      // native flow must not continue using its previous account and chain.
      latestAddressRef.current = undefined
    }
  }, [address, chainId])

  const {
    data: approveHash,
    writeContract: writeApprove,
    isPending: isApproving,
    error: approveWriteError,
  } = useWriteContract()
  const {
    data: fissionHash,
    writeContract: writeFission,
    isPending: isFissioning,
    error: fissionWriteError,
  } = useWriteContract()
  const {
    data: fusionHash,
    writeContract: writeFusion,
    isPending: isFusing,
    error: fusionWriteError,
  } = useWriteContract()
  const { writeContractAsync: writeNativeContract } = useWriteContract()
  const { sendTransactionAsync: sendNativeTransaction } = useSendTransaction()
  const publicClient = usePublicClient()
  const [isNativeFlowProcessing, setIsNativeFlowProcessing] = useState(false)
  const {
    data: protonToNeutronHash,
    writeContract: writeProtonToNeutron,
    isPending: isProtonToNeutronPending,
    error: protonToNeutronWriteError,
  } = useWriteContract()
  const {
    data: neutronToProtonHash,
    writeContract: writeNeutronToProton,
    isPending: isNeutronToProtonPending,
    error: neutronToProtonWriteError,
  } = useWriteContract()

  const {
    isLoading: isApprovingTx,
    isSuccess: isApproveSuccess,
    error: approveReceiptError,
    receiptStatus: approveReceiptStatus,
    replacedBy: approveReplacedBy,
    refetch: refetchApproveReceipt,
  } = useReactorReceipt({
    hash: approveHash,
    chainId,
  })
  const {
    isLoading: isFissionTx,
    isSuccess: isFissionSuccess,
    error: fissionReceiptError,
    receiptStatus: fissionReceiptStatus,
    replacedBy: fissionReplacedBy,
    refetch: refetchFissionReceipt,
  } = useReactorReceipt({
    hash: fissionHash,
    chainId,
  })
  const {
    isLoading: isFusionTx,
    isSuccess: isFusionSuccess,
    error: fusionReceiptError,
    receiptStatus: fusionReceiptStatus,
    replacedBy: fusionReplacedBy,
    refetch: refetchFusionReceipt,
  } = useReactorReceipt({
    hash: fusionHash,
    chainId,
  })
  const {
    isLoading: isProtonToNeutronTx,
    isSuccess: isProtonToNeutronSuccess,
    error: protonToNeutronReceiptError,
    receiptStatus: protonToNeutronReceiptStatus,
    replacedBy: protonToNeutronReplacedBy,
    refetch: refetchProtonToNeutronReceipt,
  } = useReactorReceipt({
    hash: protonToNeutronHash,
    chainId,
  })
  const {
    isLoading: isNeutronToProtonTx,
    isSuccess: isNeutronToProtonSuccess,
    error: neutronToProtonReceiptError,
    receiptStatus: neutronToProtonReceiptStatus,
    replacedBy: neutronToProtonReplacedBy,
    refetch: refetchNeutronToProtonReceipt,
  } = useReactorReceipt({
    hash: neutronToProtonHash,
    chainId,
  })

  useEffect(() => {
    if (
      isApproveSuccess ||
      isFissionSuccess ||
      isFusionSuccess ||
      isProtonToNeutronSuccess ||
      isNeutronToProtonSuccess
    ) {
      void refetchBaseBalance()
      void refetchNeutronBalance()
      void refetchProtonBalance()
      void refetchBaseAllowance()
      void refetchNativeBalance()
      void refetchReserve()
      void refetchBasePrice()
      void refetchReserveRatio()
      void refetchNeutronPrice()
      void refetchProtonPrice()
      void refetchNeutronTotalSupply()
      void refetchProtonTotalSupply()
      void refetchFissionFee()
      void refetchFusionFee()
      void refetchBaseToken()
      void refetchNeutronToken()
      void refetchProtonToken()

      if (
        isFissionSuccess ||
        isFusionSuccess ||
        isProtonToNeutronSuccess ||
        isNeutronToProtonSuccess
      ) {
        setAmount("")
      }
    }
  }, [
    isApproveSuccess,
    isFissionSuccess,
    isFusionSuccess,
    isProtonToNeutronSuccess,
    isNeutronToProtonSuccess,
    refetchBaseBalance,
    refetchNeutronBalance,
    refetchProtonBalance,
    refetchBaseAllowance,
    refetchNativeBalance,
    refetchReserve,
    refetchBasePrice,
    refetchReserveRatio,
    refetchNeutronPrice,
    refetchProtonPrice,
    refetchNeutronTotalSupply,
    refetchProtonTotalSupply,
    refetchFissionFee,
    refetchFusionFee,
    refetchBaseToken,
    refetchNeutronToken,
    refetchProtonToken,
    setAmount,
  ])

  useEffect(() => {
    if (isFissionSuccess) toast.success("Base converted into neutron + proton")
  }, [isFissionSuccess])

  useEffect(() => {
    if (isFusionSuccess) toast.success("Neutron + proton redeemed for base")
  }, [isFusionSuccess])

  useEffect(() => {
    if (isProtonToNeutronSuccess)
      toast.success("Proton successfully transmuted to neutron")
  }, [isProtonToNeutronSuccess])

  useEffect(() => {
    if (isNeutronToProtonSuccess)
      toast.success("Neutron successfully transmuted to proton")
  }, [isNeutronToProtonSuccess])

  const isCheckingApproveReceipt = useTransactionErrorFeedback({
    action: "Approval",
    publicClient,
    hash: approveHash,
    writeError: approveWriteError,
    receiptError: approveReceiptError,
    receiptStatus: approveReceiptStatus,
    replacedBy: approveReplacedBy,
    refetchReceipt: refetchApproveReceipt,
  })
  const isCheckingFissionReceipt = useTransactionErrorFeedback({
    action: "Fission",
    publicClient,
    hash: fissionHash,
    writeError: fissionWriteError,
    receiptError: fissionReceiptError,
    receiptStatus: fissionReceiptStatus,
    replacedBy: fissionReplacedBy,
    refetchReceipt: refetchFissionReceipt,
    setAmount,
  })
  const isCheckingFusionReceipt = useTransactionErrorFeedback({
    action: "Fusion",
    publicClient,
    hash: fusionHash,
    writeError: fusionWriteError,
    receiptError: fusionReceiptError,
    receiptStatus: fusionReceiptStatus,
    replacedBy: fusionReplacedBy,
    refetchReceipt: refetchFusionReceipt,
    setAmount,
  })
  const isCheckingProtonToNeutronReceipt = useTransactionErrorFeedback({
    action: "Proton to neutron transmutation",
    publicClient,
    hash: protonToNeutronHash,
    writeError: protonToNeutronWriteError,
    receiptError: protonToNeutronReceiptError,
    receiptStatus: protonToNeutronReceiptStatus,
    replacedBy: protonToNeutronReplacedBy,
    refetchReceipt: refetchProtonToNeutronReceipt,
    setAmount,
  })
  const isCheckingNeutronToProtonReceipt = useTransactionErrorFeedback({
    action: "Neutron to proton transmutation",
    publicClient,
    hash: neutronToProtonHash,
    writeError: neutronToProtonWriteError,
    receiptError: neutronToProtonReceiptError,
    receiptStatus: neutronToProtonReceiptStatus,
    replacedBy: neutronToProtonReplacedBy,
    refetchReceipt: refetchNeutronToProtonReceipt,
    setAmount,
  })

  const parsedAmountForApproval = useMemo(() => {
    if (baseDecimalsNumber === undefined) return null
    if (!amount) return null
    return safeParseUnits(amount, baseDecimalsNumber)
  }, [amount, baseDecimalsNumber])

  const needsApproval =
    route === "FISSION" &&
    !useNativeBase &&
    baseAllowance !== undefined &&
    parsedAmountForApproval !== null &&
    parsedAmountForApproval > (baseAllowance || 0n)

  const approvalSymbol = baseSymbolText

  const isProcessing =
    isApproving ||
    isApprovingTx ||
    isFissioning ||
    isFissionTx ||
    isFusing ||
    isFusionTx ||
    isNativeFlowProcessing ||
    isProtonToNeutronPending ||
    isProtonToNeutronTx ||
    isNeutronToProtonPending ||
    isNeutronToProtonTx ||
    isCheckingApproveReceipt ||
    isCheckingFissionReceipt ||
    isCheckingFusionReceipt ||
    isCheckingProtonToNeutronReceipt ||
    isCheckingNeutronToProtonReceipt

  const handleApprove = () => {
    if (!writeApprove) return

    if (!baseToken) return

    if (baseDecimalsNumber === undefined) {
      toast.error("Reserve token decimals not available")
      return
    }

    const parsedAmount = parsedAmountForApproval

    if (parsedAmount === null) {
      toast.error("Invalid amount for approval")
      return
    }

    try {
      writeApprove({
        address: baseToken as `0x${string}`,
        abi: ERC20ABI,
        functionName: "approve",
        args: [
          reactorAddress as `0x${string}`,
          parsedAmount === 0n
            ? parseUnits("1000000", baseDecimalsNumber)
            : parsedAmount,
        ],
      })
    } catch (error) {
      console.error("Approve error:", error)
      toast.error("Failed to approve tokens")
    }
  }

  const waitForNativeReceipt = async (hash: `0x${string}`) => {
    if (!publicClient) {
      throw new Error("Public client is not available")
    }

    const replaced: { reason?: ReplacementReason } = {}
    const receipt = await publicClient.waitForTransactionReceipt({
      hash,
      onReplaced: ({ reason }) => {
        replaced.reason = reason
      },
    })
    const outcome = transactionOutcome(receipt.status, replaced.reason)

    if (outcome === "cancelled" || outcome === "replaced") {
      const message = outcome === "cancelled" ? TX_CANCELLED : TX_REPLACED
      throw Object.assign(new Error(message), { shortMessage: message, replacedBy: outcome })
    }
    if (outcome !== "success") {
      throw new Error("Transaction reverted")
    }
  }

  const nativeReplacement = (error: unknown) =>
    error instanceof Error && "replacedBy" in error ? error.replacedBy : undefined

  const assertNativeFlowContext = (
    expectedAddress: `0x${string}`,
    expectedChainId: number,
  ) => {
    if (
      !addressesEqual(latestAddressRef.current, expectedAddress) ||
      latestChainIdRef.current !== expectedChainId
    ) {
      throw new Error(NATIVE_FLOW_CONTEXT_CHANGED)
    }
  }

  const isNativeFlowContextError = (error: unknown) =>
    error instanceof Error && error.message === NATIVE_FLOW_CONTEXT_CHANGED

  const refreshAfterNativeFlow = () => {
    void refetchBaseBalance()
    void refetchNeutronBalance()
    void refetchProtonBalance()
    void refetchBaseAllowance()
    void refetchNativeBalance()
    void refetchReserve()
    void refetchBasePrice()
    void refetchReserveRatio()
    void refetchNeutronPrice()
    void refetchProtonPrice()
    void refetchNeutronTotalSupply()
    void refetchProtonTotalSupply()
    void refetchFissionFee()
    void refetchFusionFee()
    void refetchBaseToken()
    void refetchNeutronToken()
    void refetchProtonToken()
  }

  const handleSwap = async () => {
    if (!route) {
      toast.error("Unsupported conversion path")
      return
    }

    if (!amount || Number(amount) <= 0) {
      toast.error("Enter a valid amount")
      return
    }

    if (!isAddress(recipient)) {
      toast.error("Enter a valid recipient address")
      return
    }

    const minimumOutput = transmutationOutput ?? 0n
    if (
      (route === "PROTON_TO_NEUTRON" || route === "NEUTRON_TO_PROTON") &&
      minimumOutput <= 0n
    ) {
      toast.error("Output quote unavailable. Check the amount, balance and reactor status, then try again.")
      return
    }

    try {
      switch (route) {
        case "FISSION": {
          if (useNativeBase) {
            if (!nativeAsset || !address || !publicClient) {
              toast.error(
                "Native asset support is not available for this reactor",
              )
              return
            }

            const flowAddress = address
            const flowChainId = chainId

            const parsedNative = safeParseUnits(
              amount,
              nativeAsset.nativeDecimals,
            )
            if (parsedNative === null || parsedNative <= 0n) {
              toast.error("Invalid native amount")
              return
            }

            setIsNativeFlowProcessing(true)
            let wrapSubmitted = false
            let wrapCompleted = false
            let fissionSubmitted = false

            try {
              assertNativeFlowContext(flowAddress, flowChainId)

              // 1. Wrap the native asset in the user's wallet.
              const wrapHash = await writeNativeContract({
                address: nativeAsset.wrappedNativeAddress,
                abi: WrappedNativeABI,
                functionName: "deposit",
                value: parsedNative,
              })
              wrapSubmitted = true
              await waitForNativeReceipt(wrapHash)
              wrapCompleted = true

              assertNativeFlowContext(flowAddress, flowChainId)

              // 2. Read the latest allowance and approve only when needed.
              const currentAllowance = await publicClient.readContract({
                address: nativeAsset.wrappedNativeAddress,
                abi: ERC20ABI,
                functionName: "allowance",
                args: [flowAddress, reactorAddress as `0x${string}`],
              })

              if (parsedNative > currentAllowance) {
                assertNativeFlowContext(flowAddress, flowChainId)

                const approveWrappedHash = await writeNativeContract({
                  address: nativeAsset.wrappedNativeAddress,
                  abi: ERC20ABI,
                  functionName: "approve",
                  args: [reactorAddress as `0x${string}`, parsedNative],
                })

                await waitForNativeReceipt(approveWrappedHash)
              }

              assertNativeFlowContext(flowAddress, flowChainId)

              // 3. Use the existing Reactor fission path.
              const nativeFissionHash = await writeNativeContract({
                address: reactorAddress as `0x${string}`,
                abi: StableCoinReactorABI,
                functionName: "fission",
                args: [parsedNative, recipient as `0x${string}`],
              })
              fissionSubmitted = true
              await waitForNativeReceipt(nativeFissionHash)

              refreshAfterNativeFlow()
              setAmount("")
              toast.success(
                `${nativeAsset.nativeSymbol} converted into neutron + proton`,
              )
            } catch (error) {
              console.error("Native fission error:", error)
              refreshAfterNativeFlow()

              // A cancelled or replaced step did nothing, so report the last finished step.
              if (nativeReplacement(error)) {
                if (fissionSubmitted) fissionSubmitted = false
                else if (!wrapCompleted) wrapSubmitted = false
              }

              if (isNativeFlowContextError(error)) {
                if (wrapSubmitted) {
                  setAmount("")
                }

                toast.error(
                  "Wallet account or network changed during native fission. Check the original wallet before retrying.",
                )
              } else if (fissionSubmitted) {
                // The transaction may have been mined even if receipt polling
                // failed. Do not leave the same amount ready for another
                // fission attempt.
                setAmount("")
                toast.error(
                  "Fission was submitted but its final status could not be confirmed. Check your wallet or explorer before retrying.",
                )
              } else if (wrapCompleted) {
                // Do not wrap the same native amount again on retry.
                // Continue through the ordinary wrapped-base flow instead.
                setUseNativeBase(false)
                toast.error(
                  `${nativeAsset.nativeSymbol} was wrapped successfully, but fission did not finish. Continue from the wrapped base-asset mode.`,
                )
              } else if (wrapSubmitted) {
                setUseNativeBase(false)
                toast.error(
                  "The wrap transaction was submitted but its final status could not be confirmed. Check your wallet before retrying.",
                )
              } else {
                // The other transaction may have used the amount, so clear it.
                if (nativeReplacement(error) === "replaced") setAmount("")
                toast.error(
                  `Native fission did not complete. ${describeTransactionError(error)}`,
                )
              }
            } finally {
              setIsNativeFlowProcessing(false)
            }

            return
          }

          if (baseDecimalsNumber === undefined) {
            toast.error("Reserve token decimals not available yet")
            return
          }

          const parsed = safeParseUnits(amount, baseDecimalsNumber)
          if (parsed === null) {
            toast.error("Invalid base amount")
            return
          }

          await writeFission({
            address: reactorAddress as `0x${string}`,
            abi: StableCoinReactorABI,
            functionName: "fission",
            args: [parsed, recipient as `0x${string}`],
          })
          break
        }
        case "FUSION": {
          if (baseDecimalsNumber === undefined) {
            toast.error("Reserve token decimals not available yet")
            return
          }

          const parsedFusionAmount = safeParseUnits(amount, baseDecimalsNumber)

          if (parsedFusionAmount === null || parsedFusionAmount <= 0n) {
            toast.error("Invalid fusion amount")
            return
          }

          if (
            !displayFusionBreakdown ||
            fusionGrossBaseRaw === null ||
            neutronBalance === undefined ||
            protonBalance === undefined
          ) {
            toast.error("Fusion quote or token balances unavailable. Please try again.")
            return
          }

          if (
            displayFusionBreakdown.neutronBurn > neutronBalance ||
            displayFusionBreakdown.protonBurn > protonBalance
          ) {
            toast.error("Not enough Neutron or Proton for this withdrawal. Try a smaller amount.")
            return
          }

          if (useNativeBase) {
            if (
              !nativeAsset ||
              !address ||
              !publicClient ||
              fusionGrossBaseRaw === null ||
              fusionFee === undefined ||
              devFee === undefined
            ) {
              toast.error("Native fusion is not available")
              return
            }

            const flowAddress = address
            const flowChainId = chainId

            const nativeOut = mulDiv(
              fusionGrossBaseRaw,
              WAD - fusionFee - devFee,
              WAD,
            )

            if (nativeOut < parsedFusionAmount) {
              toast.error("Unable to calculate native fusion output")
              return
            }

            setIsNativeFlowProcessing(true)
            let fusionSubmitted = false
            let fusionCompleted = false
            let unwrapSubmitted = false
            let unwrapCompleted = false
            let transferSubmitted = false

            try {
              assertNativeFlowContext(flowAddress, flowChainId)

              // 1. Redeem through the existing Reactor. The wrapped-native
              // output must first return to the connected wallet so that the
              // wallet can unwrap it without a helper contract.
              const nativeFusionHash = await writeNativeContract({
                address: reactorAddress as `0x${string}`,
                abi: StableCoinReactorABI,
                functionName: "fusion",
                args: [fusionGrossBaseRaw, flowAddress],
              })
              fusionSubmitted = true
              await waitForNativeReceipt(nativeFusionHash)
              fusionCompleted = true

              assertNativeFlowContext(flowAddress, flowChainId)

              // 2. Unwrap exactly the amount produced by fusion.
              const unwrapHash = await writeNativeContract({
                address: nativeAsset.wrappedNativeAddress,
                abi: WrappedNativeABI,
                functionName: "withdraw",
                args: [nativeOut],
              })
              unwrapSubmitted = true
              await waitForNativeReceipt(unwrapHash)
              unwrapCompleted = true

              assertNativeFlowContext(flowAddress, flowChainId)

              // 3. If a different recipient was requested, forward the native
              // asset from the user's wallet after the unwrap.
              if (!addressesEqual(recipient, flowAddress)) {
                const transferHash = await sendNativeTransaction({
                  to: recipient as `0x${string}`,
                  value: nativeOut,
                })
                transferSubmitted = true
                await waitForNativeReceipt(transferHash)
              }

              refreshAfterNativeFlow()
              setAmount("")
              toast.success(
                `Neutron + proton redeemed for ${nativeAsset.nativeSymbol}`,
              )
            } catch (error) {
              console.error("Native fusion error:", error)
              refreshAfterNativeFlow()

              // A cancelled or replaced step did nothing, so report the last finished step.
              if (nativeReplacement(error)) {
                if (transferSubmitted) transferSubmitted = false
                else if (unwrapSubmitted && !unwrapCompleted) unwrapSubmitted = false
                else if (!fusionCompleted) fusionSubmitted = false
              }

              if (isNativeFlowContextError(error)) {
                if (fusionSubmitted) {
                  setAmount("")
                }

                toast.error(
                  "Wallet account or network changed during native fusion. Check the original wallet before retrying.",
                )
              } else if (fusionSubmitted) {
                // Once fusion has been submitted, do not leave the same amount
                // ready for another burn while its status may be uncertain.
                setAmount("")

                if (!fusionCompleted) {
                  toast.error(
                    "Fusion was submitted but its final status could not be confirmed. Check your wallet or explorer before retrying.",
                  )
                } else if (!unwrapCompleted) {
                  toast.error(
                    unwrapSubmitted
                      ? "Fusion succeeded and unwrap was submitted, but its final status could not be confirmed. Check your wallet before taking another action."
                      : "Fusion succeeded, but unwrap did not. The wrapped native asset remains in your wallet.",
                  )
                } else if (
                  !addressesEqual(recipient, flowAddress) &&
                  transferSubmitted
                ) {
                  toast.error(
                    `The final ${nativeAsset.nativeSymbol} transfer was submitted but its status could not be confirmed. Check the recipient before retrying.`,
                  )
                } else {
                  toast.error(
                    `Fusion and unwrap succeeded, but the final ${nativeAsset.nativeSymbol} transfer did not. The native asset remains in your wallet.`,
                  )
                }
              } else {
                // The other transaction may have used the amount, so clear it.
                if (nativeReplacement(error) === "replaced") setAmount("")
                toast.error(
                  `Native fusion did not complete. ${describeTransactionError(error)}`,
                )
              }
            } finally {
              setIsNativeFlowProcessing(false)
            }

            return
          }

          await writeFusion({
            address: reactorAddress as `0x${string}`,
            abi: StableCoinReactorABI,
            functionName: "fusion",
            args: [fusionGrossBaseRaw, recipient as `0x${string}`],
          })

          break
        }
        case "PROTON_TO_NEUTRON": {
          if (protonDecimalsNumber === undefined) {
            toast.error("Proton token decimals not available")
            return
          }

          const parsed = safeParseUnits(amount, protonDecimalsNumber)
          if (parsed === null) {
            toast.error("Invalid proton amount")
            return
          }

          await writeProtonToNeutron({
            address: reactorAddress as `0x${string}`,
            abi: StableCoinReactorABI,
            functionName: "transmuteProtonToNeutron",
            account: address,
            chainId,
            args: [parsed, minimumOutput, recipient as `0x${string}`],
          })
          break
        }
        case "NEUTRON_TO_PROTON": {
          if (neutronDecimalsNumber === undefined) {
            toast.error("Neutron token decimals not available")
            return
          }

          const parsed = safeParseUnits(amount, neutronDecimalsNumber)
          if (parsed === null) {
            toast.error("Invalid neutron amount")
            return
          }

          await writeNeutronToProton({
            address: reactorAddress as `0x${string}`,
            abi: StableCoinReactorABI,
            functionName: "transmuteNeutronToProton",
            account: address,
            chainId,
            args: [parsed, minimumOutput, recipient as `0x${string}`],
          })
          break
        }
        default:
          toast.error("Unsupported conversion path")
      }
    } catch (error) {
      console.error("Swap execution error:", error)
      toast.error("Transaction failed to send")
    }
  }

  return {
    isApproving,
    isApprovingTx,
    needsApproval,
    approvalSymbol,
    isProcessing,
    handleApprove,
    handleSwap,
  }
}

export type ReactorTransactions = ReturnType<typeof useReactorTransactions>
