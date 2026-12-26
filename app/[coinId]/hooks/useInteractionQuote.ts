import { useEffect, useMemo, useState } from "react"
import { formatUnits, isAddress } from "viem"
import { useSimulateContract } from "wagmi"
import { StableCoinReactorABI } from "@/utils/abi/StableCoin"
import {
  type TokenOption,
  trimFormattedAmount,
  formatBalance,
  pow10,
  safeParseUnits,
  WAD,
  mulDiv,
  mulDivUp,
  formatTokenValue,
  formatWad,
  SLIPPAGE_BPS_DENOMINATOR,
  MIN_SLIPPAGE_BPS,
  MAX_SLIPPAGE_BPS,
  formatSlippageBps,
  formatPercentFromWad,
} from "../interactionUtils"
import type { InteractionContext } from "./interactionTypes"
import type { InteractionForm } from "./useInteractionForm"
import type { ReactorContracts } from "./useReactorContracts"
import type { ReactorPricing } from "./useReactorPricing"

type InteractionQuoteInput = Pick<
  InteractionContext & InteractionForm & ReactorContracts & ReactorPricing,
  | "reactorAddress"
  | "address"
  | "chainId"
  | "recipient"
  | "fromToken"
  | "toToken"
  | "amount"
  | "setAmount"
  | "useNativeBase"
  | "slippageBps"
  | "route"
  | "baseToken"
  | "baseDecimalsNumber"
  | "nativeAsset"
  | "nativeBalance"
  | "neutronToken"
  | "protonToken"
  | "fissionFee"
  | "fusionFee"
  | "devFee"
  | "reserve"
  | "neutronTotalSupply"
  | "protonTotalSupply"
  | "baseBalance"
  | "neutronBalance"
  | "protonBalance"
  | "neutronDecimalsNumber"
  | "protonDecimalsNumber"
  | "baseAmountRaw"
  | "fusionGrossBaseRaw"
  | "reserveWad"
  | "neutronSupplyWad"
  | "protonSupplyWad"
  | "basePriceWad"
  | "baseSymbolText"
  | "activeBaseSymbol"
  | "peggedSymbolText"
  | "neutronSymbolText"
  | "protonSymbolText"
  | "basePricePegged"
>

export function useInteractionQuote({
  reactorAddress,
  address,
  chainId,
  recipient,
  fromToken,
  toToken,
  amount,
  setAmount,
  useNativeBase,
  slippageBps,
  route,
  baseToken,
  baseDecimalsNumber,
  nativeAsset,
  nativeBalance,
  neutronToken,
  protonToken,
  fissionFee,
  fusionFee,
  devFee,
  reserve,
  neutronTotalSupply,
  protonTotalSupply,
  baseBalance,
  neutronBalance,
  protonBalance,
  neutronDecimalsNumber,
  protonDecimalsNumber,
  baseAmountRaw,
  fusionGrossBaseRaw,
  reserveWad,
  neutronSupplyWad,
  protonSupplyWad,
  basePriceWad,
  baseSymbolText,
  activeBaseSymbol,
  peggedSymbolText,
  neutronSymbolText,
  protonSymbolText,
  basePricePegged,
}: InteractionQuoteInput) {
  const toLabel = useMemo(() => {
    switch (toToken) {
      case "BASE":
        return activeBaseSymbol
      case "NEUTRON":
        return neutronSymbolText
      case "PROTON":
        return protonSymbolText
      case "BUNDLE":
        return `${neutronSymbolText} + ${protonSymbolText}`
      default:
        return "Token"
    }
  }, [toToken, activeBaseSymbol, neutronSymbolText, protonSymbolText])

  const disabledTokens: Record<TokenOption, boolean> = {
    BASE: !baseToken,
    BUNDLE: !neutronToken || !protonToken,
    NEUTRON: !neutronToken,
    PROTON: !protonToken,
  }

  const fromBalanceDisplay = useMemo(() => {
    switch (fromToken) {
      case "BASE":
        if (useNativeBase && nativeBalance) {
          return formatBalance(nativeBalance.value, nativeBalance.decimals)
        }
        return formatBalance(baseBalance, baseDecimalsNumber)
      case "NEUTRON":
        return formatBalance(neutronBalance, neutronDecimalsNumber)
      case "PROTON":
        return formatBalance(protonBalance, protonDecimalsNumber)
      case "BUNDLE":
        return `${neutronSymbolText}: ${formatBalance(
          neutronBalance,
          neutronDecimalsNumber,
        )} · ${protonSymbolText}: ${formatBalance(
          protonBalance,
          protonDecimalsNumber,
        )}`
      default:
        return "0"
    }
  }, [
    fromToken,
    baseBalance,
    nativeBalance,
    useNativeBase,
    neutronBalance,
    protonBalance,
    baseDecimalsNumber,
    neutronDecimalsNumber,
    protonDecimalsNumber,
    neutronSymbolText,
    protonSymbolText,
  ])

  const swapDescription = useMemo(() => {
    switch (route) {
      case "FISSION":
        return `Convert ${activeBaseSymbol} into ${neutronSymbolText} + ${protonSymbolText}.`
      case "FUSION":
        return `Redeem ${neutronSymbolText} + ${protonSymbolText} back into ${activeBaseSymbol}.`
      case "PROTON_TO_NEUTRON":
        return `Transmute ${protonSymbolText} into ${neutronSymbolText} using the β⁺ pathway.`
      case "NEUTRON_TO_PROTON":
        return `Transmute ${neutronSymbolText} into ${protonSymbolText} using the β⁻ pathway.`
      default:
        return "Select a supported conversion pair to continue."
    }
  }, [route, activeBaseSymbol, neutronSymbolText, protonSymbolText])

  const actionLabel = useMemo(() => {
    switch (route) {
      case "FISSION":
        return useNativeBase && nativeAsset
          ? `Split ${nativeAsset.nativeSymbol}`
          : "Split Base"
      case "FUSION":
        return useNativeBase && nativeAsset
          ? `Redeem ${nativeAsset.nativeSymbol}`
          : "Merge Tokens"
      case "PROTON_TO_NEUTRON":
        return "Transmutation β⁺"
      case "NEUTRON_TO_PROTON":
        return "Transmutation β⁻"
      default:
        return "Select Pair"
    }
  }, [route, useNativeBase, nativeAsset])

  const handleMaxClick = () => {
    if (
      fromToken === "BASE" &&
      !useNativeBase &&
      baseBalance &&
      baseDecimalsNumber !== undefined
    ) {
      const formatted = formatUnits(baseBalance, baseDecimalsNumber)
      setAmount(trimFormattedAmount(formatted, 6))
    } else if (
      fromToken === "NEUTRON" &&
      neutronBalance &&
      neutronDecimalsNumber !== undefined
    ) {
      const formatted = formatUnits(neutronBalance, neutronDecimalsNumber)
      setAmount(trimFormattedAmount(formatted, 6))
    } else if (
      fromToken === "PROTON" &&
      protonBalance &&
      protonDecimalsNumber !== undefined
    ) {
      const formatted = formatUnits(protonBalance, protonDecimalsNumber)
      setAmount(trimFormattedAmount(formatted, 6))
    }
  }

  const renderMaxButton =
    (fromToken === "BASE" && !useNativeBase) ||
    fromToken === "NEUTRON" ||
    fromToken === "PROTON"

  const isTransmutationRoute =
    route === "PROTON_TO_NEUTRON" || route === "NEUTRON_TO_PROTON"
  const transmutationFunction =
    route === "PROTON_TO_NEUTRON"
      ? "transmuteProtonToNeutron"
      : "transmuteNeutronToProton"
  const inputDecimals =
    route === "PROTON_TO_NEUTRON"
      ? protonDecimalsNumber
      : neutronDecimalsNumber
  const transmutationAmount =
    isTransmutationRoute && inputDecimals !== undefined
      ? safeParseUnits(amount, inputDecimals)
      : null
  const canSimulateTransmutation = Boolean(
    isTransmutationRoute &&
    address &&
    isAddress(reactorAddress) &&
    isAddress(recipient) &&
    transmutationAmount !== null &&
    transmutationAmount > 0n,
  )
  // Execute the actual accounting in eth_call, including beta fees, decay,
  // rounding and operating-range checks. Never substitute a gross estimate.
  const transmutationSimulation = useSimulateContract({
    address: isAddress(reactorAddress) ? reactorAddress : undefined,
    abi: StableCoinReactorABI,
    functionName: transmutationFunction,
    args:
      transmutationAmount !== null && isAddress(recipient)
        ? [transmutationAmount, 0n, recipient]
        : undefined,
    account: address,
    chainId,
    query: {
      enabled: canSimulateTransmutation,
      refetchInterval: 15_000,
      retry: false,
    },
  })
  const transmutationOutput =
    canSimulateTransmutation &&
    !transmutationSimulation.isFetching &&
    !transmutationSimulation.isError
      ? transmutationSimulation.data?.result[0]
      : undefined
  // A retained quote belongs only to an uninterrupted set of inputs.
  const quoteContext = JSON.stringify([
    chainId,
    address?.toLowerCase(),
    reactorAddress.toLowerCase(),
    recipient.toLowerCase(),
    route,
    transmutationAmount?.toString(),
    neutronDecimalsNumber,
    protonDecimalsNumber,
  ])
  const simulationResult = transmutationSimulation.data?.result[0]
  const simulationFeeWad = transmutationSimulation.data?.result[1]
  const simulationUpdatedAt = transmutationSimulation.dataUpdatedAt
  const simulationIsFetching = transmutationSimulation.isFetching
  const simulationIsError = transmutationSimulation.isError

  const [quoteDisplay, setQuoteDisplay] = useState<{
    context: string
    baselineUpdatedAt: number
    updatedAt: number
    sawFetch: boolean
    value?: bigint
    feeWad?: bigint
  }>({
    context: quoteContext,
    baselineUpdatedAt: 0,
    updatedAt: 0,
    sawFetch: false,
  })

  // Reset immediately when the inputs change, even if the user returns
  // to a previously cached amount.
  if (quoteDisplay.context !== quoteContext) {
    setQuoteDisplay({
      context: quoteContext,
      baselineUpdatedAt: simulationUpdatedAt,
      updatedAt: 0,
      sawFetch: false,
    })
  }

  useEffect(() => {
    if (!canSimulateTransmutation || simulationIsError) {
      setQuoteDisplay((previous) =>
        previous.context === quoteContext &&
        (previous.value !== undefined || previous.sawFetch)
          ? {
              ...previous,
              baselineUpdatedAt: Math.max(
                previous.baselineUpdatedAt,
                simulationUpdatedAt,
              ),
              sawFetch: false,
              value: undefined,
              feeWad: undefined,
            }
          : previous,
      )
      return
    }

    if (simulationIsFetching) {
      setQuoteDisplay((previous) =>
        previous.context === quoteContext && !previous.sawFetch
          ? { ...previous, sawFetch: true }
          : previous,
      )
      return
    }

    if (simulationResult === undefined) return

    setQuoteDisplay((previous) => {
      if (previous.context !== quoteContext) return previous

      const newerTimestamp =
        simulationUpdatedAt > previous.baselineUpdatedAt &&
        simulationUpdatedAt > previous.updatedAt

      // Completion of a fetch is sufficient even when timestamps match.
      if (!previous.sawFetch && !newerTimestamp) return previous

      return {
        ...previous,
        updatedAt: simulationUpdatedAt,
        sawFetch: false,
        value: simulationResult,
        feeWad: simulationFeeWad,
      }
    })
  }, [
    quoteContext,
    canSimulateTransmutation,
    simulationIsError,
    simulationIsFetching,
    simulationResult,
    simulationFeeWad,
    simulationUpdatedAt,
  ])

  // The transaction quote remains independently protected by isFetching.
  const displayedTransmutationOutput =
    canSimulateTransmutation &&
    !simulationIsError &&
    quoteDisplay.context === quoteContext
      ? quoteDisplay.value
      : undefined
  const displayedTransmutationFeeWad =
    canSimulateTransmutation &&
    !simulationIsError &&
    quoteDisplay.context === quoteContext
      ? quoteDisplay.feeWad
      : undefined
  const toMinimumOutput = (output: bigint | undefined) => {
    if (output === undefined || output <= 0n) return undefined
    if (
      slippageBps === null ||
      slippageBps < MIN_SLIPPAGE_BPS ||
      slippageBps > MAX_SLIPPAGE_BPS
    ) {
      return undefined
    }
    const minOutput = mulDiv(
      output,
      SLIPPAGE_BPS_DENOMINATOR - slippageBps,
      SLIPPAGE_BPS_DENOMINATOR,
    )
    return minOutput > 0n ? minOutput : 1n
  }
  const minimumOutput = toMinimumOutput(transmutationOutput)
  const displayedMinimumOutput = toMinimumOutput(displayedTransmutationOutput)

  const isFissionRoute = route === "FISSION"
  const isFusionRoute = route === "FUSION"
  const fissionBreakdown = useMemo(() => {
    if (!isFissionRoute) return null
    if (!baseAmountRaw || baseAmountRaw <= 0n) return null
    if (fissionFee === undefined || devFee === undefined || reserve === undefined) {
      return null
    }

    const devFeeAmount = mulDiv(baseAmountRaw, devFee, WAD)
    const netBase = mulDiv(baseAmountRaw, WAD - fissionFee - devFee, WAD)
    const fee = baseAmountRaw - netBase - devFeeAmount
    if (netBase <= 0n) {
      return {
        baseIn: baseAmountRaw,
        fee,
        devFeeAmount,
        netBase,
        neutronOut: 0n,
        protonOut: 0n,
      }
    }

    if (
      baseDecimalsNumber === undefined ||
      neutronDecimalsNumber === undefined ||
      protonDecimalsNumber === undefined
    ) {
      return {
        baseIn: baseAmountRaw,
        fee,
        devFeeAmount,
        netBase,
        neutronOut: 0n,
        protonOut: 0n,
      }
    }

    const baseScale = pow10(baseDecimalsNumber)
    const netWad = mulDiv(netBase, WAD, baseScale)
    const bootstrap =
      reserve === 0n &&
      (neutronTotalSupply === undefined || neutronTotalSupply === 0n) &&
      (protonTotalSupply === undefined || protonTotalSupply === 0n)

    if (bootstrap) {
      if (basePricePegged === undefined) {
        return {
          baseIn: baseAmountRaw,
          fee,
          devFeeAmount,
          netBase,
          neutronOut: 0n,
          protonOut: 0n,
        }
      }

      const depositValueWad = mulDiv(netWad, basePricePegged, WAD)
      if (depositValueWad === 0n) {
        return {
          baseIn: baseAmountRaw,
          fee,
          devFeeAmount,
          netBase,
          neutronOut: 0n,
          protonOut: 0n,
        }
      }

      const neutronValueWad = depositValueWad / 3n
      if (neutronValueWad === 0n) {
        return {
          baseIn: baseAmountRaw,
          fee,
          devFeeAmount,
          netBase,
          neutronOut: 0n,
          protonOut: 0n,
        }
      }

      const baseForNeutronWad = mulDiv(neutronValueWad, WAD, basePricePegged)
      if (baseForNeutronWad === 0n || baseForNeutronWad >= netWad) {
        return {
          baseIn: baseAmountRaw,
          fee,
          devFeeAmount,
          netBase,
          neutronOut: 0n,
          protonOut: 0n,
        }
      }

      const protonBaseWad = netWad - baseForNeutronWad
      if (protonBaseWad === 0n) {
        return {
          baseIn: baseAmountRaw,
          fee,
          devFeeAmount,
          netBase,
          neutronOut: 0n,
          protonOut: 0n,
        }
      }

      const neutronOut = mulDiv(
        neutronValueWad,
        pow10(neutronDecimalsNumber),
        WAD,
      )
      const protonOut = mulDiv(protonBaseWad, pow10(protonDecimalsNumber), WAD)

      return {
        baseIn: baseAmountRaw,
        fee,
        devFeeAmount,
        netBase,
        neutronOut,
        protonOut,
        basePriceWad: basePricePegged,
      }
    }

    if (
      !reserveWad ||
      reserveWad === 0n ||
      !neutronSupplyWad ||
      !protonSupplyWad
    ) {
      return null
    }

    const neutronOutWad =
      neutronSupplyWad === 0n
        ? 0n
        : mulDiv(netWad, neutronSupplyWad, reserveWad)
    const protonOutWad =
      protonSupplyWad === 0n ? 0n : mulDiv(netWad, protonSupplyWad, reserveWad)

    const neutronOut = mulDiv(neutronOutWad, pow10(neutronDecimalsNumber), WAD)
    const protonOut = mulDiv(protonOutWad, pow10(protonDecimalsNumber), WAD)

    return {
      baseIn: baseAmountRaw,
      fee,
      devFeeAmount,
      netBase,
      neutronOut,
      protonOut,
    }
  }, [
    isFissionRoute,
    baseAmountRaw,
    fissionFee,
    devFee,
    reserve,
    baseDecimalsNumber,
    neutronDecimalsNumber,
    protonDecimalsNumber,
    neutronTotalSupply,
    protonTotalSupply,
    basePricePegged,
    reserveWad,
    neutronSupplyWad,
    protonSupplyWad,
  ])

  const displayFusionBreakdown = useMemo(() => {
    if (!isFusionRoute) return null
    if (!baseAmountRaw || baseAmountRaw <= 0n) return null
    if (fusionFee === undefined || devFee === undefined) return null

    const grossBase = fusionGrossBaseRaw

    if (!grossBase || grossBase <= 0n) return null

    const devFeeAmount = mulDiv(grossBase, devFee, WAD)
    const netBase = mulDiv(grossBase, WAD - fusionFee - devFee, WAD)
    const fee = grossBase - netBase - devFeeAmount

    // Burn amounts are displayed from the current Reactor state. The Reactor
    // remains authoritative and computes the exact burns at execution time.
    if (
      reserve === undefined ||
      reserve === 0n ||
      neutronTotalSupply === undefined ||
      protonTotalSupply === undefined ||
      baseDecimalsNumber === undefined ||
      neutronDecimalsNumber === undefined ||
      protonDecimalsNumber === undefined
    ) {
      return null
    }

    if (neutronTotalSupply === 0n || protonTotalSupply === 0n) return null

    // Reserve-unit scales cancel; round both proportional burns up.
    const neutronBurn = mulDivUp(grossBase, neutronTotalSupply, reserve)
    const protonBurn = mulDivUp(grossBase, protonTotalSupply, reserve)

    return {
      requestedBaseOut: baseAmountRaw,
      grossBase,
      fee,
      devFeeAmount,
      netBase,
      neutronBurn,
      protonBurn,
    }
  }, [
    isFusionRoute,
    baseAmountRaw,
    fusionGrossBaseRaw,
    fusionFee,
    devFee,
    reserve,
    neutronTotalSupply,
    protonTotalSupply,
    baseDecimalsNumber,
    neutronDecimalsNumber,
    protonDecimalsNumber,
  ])

  const fromBreakdownRows = useMemo(() => {
    if (isFusionRoute && displayFusionBreakdown) {
      return [
        {
          label: neutronSymbolText,
          value: formatTokenValue(
            displayFusionBreakdown.neutronBurn,
            neutronDecimalsNumber,
            neutronSymbolText,
          ),
        },
        {
          label: protonSymbolText,
          value: formatTokenValue(
            displayFusionBreakdown.protonBurn,
            protonDecimalsNumber,
            protonSymbolText,
          ),
        },
      ]
    }
    return []
  }, [
    isFusionRoute,
    displayFusionBreakdown,
    neutronDecimalsNumber,
    protonDecimalsNumber,
    neutronSymbolText,
    protonSymbolText,
  ])

  const fusionBundleSummary = useMemo(() => {
    if (!isFusionRoute) return ""
    if (!fromBreakdownRows.length) return ""
    return fromBreakdownRows.map((row) => row.value).join(" + ")
  }, [isFusionRoute, fromBreakdownRows])

  const breakdownPopover = useMemo(() => {
    if (isFissionRoute && fissionBreakdown) {
      return {
        title: "Fission breakdown",
        rows: [
          {
            label: "Base supplied",
            value: formatTokenValue(
              fissionBreakdown.baseIn,
              baseDecimalsNumber,
              baseSymbolText,
            ),
          },
          {
            label: "Fee retained",
            value: formatTokenValue(
              fissionBreakdown.fee,
              baseDecimalsNumber,
              baseSymbolText,
            ),
          },
          {
            label: "Dev fee",
            value: formatTokenValue(fissionBreakdown.devFeeAmount, baseDecimalsNumber, baseSymbolText),
          },
          {
            label: "Net reserve",
            value: formatTokenValue(
              fissionBreakdown.netBase,
              baseDecimalsNumber,
              baseSymbolText,
            ),
          },
          {
            label: `Mint ${neutronSymbolText}`,
            value: formatTokenValue(
              fissionBreakdown.neutronOut,
              neutronDecimalsNumber,
              neutronSymbolText,
            ),
          },
          {
            label: `Mint ${protonSymbolText}`,
            value: formatTokenValue(
              fissionBreakdown.protonOut,
              protonDecimalsNumber,
              protonSymbolText,
            ),
          },
          {
            label: "Oracle price",
            value: (() => {
              const oraclePriceWad =
                fissionBreakdown.basePriceWad ?? basePricePegged
              return oraclePriceWad
                ? `${formatWad(oraclePriceWad)} ${peggedSymbolText}/${baseSymbolText}`
                : "—"
            })(),
          },
        ],
      }
    }

    if (isFusionRoute && displayFusionBreakdown) {
      return {
        title: "Fusion breakdown",
        rows: [
          {
            label: "Base requested",
            value: formatTokenValue(
              displayFusionBreakdown.requestedBaseOut,
              baseDecimalsNumber,
              activeBaseSymbol,
            ),
          },
          {
            label: "Gross reserve",
            value: formatTokenValue(
              displayFusionBreakdown.grossBase,
              baseDecimalsNumber,
              activeBaseSymbol,
            ),
          },
          {
            label: "Fee retained",
            value: formatTokenValue(
              displayFusionBreakdown.fee,
              baseDecimalsNumber,
              activeBaseSymbol,
            ),
          },
          {
            label: "Dev fee",
            value: formatTokenValue(displayFusionBreakdown.devFeeAmount, baseDecimalsNumber, activeBaseSymbol),
          },
          {
            label: "Net received",
            value: formatTokenValue(displayFusionBreakdown.netBase, baseDecimalsNumber, activeBaseSymbol),
          },
          {
            label: `Burn ${neutronSymbolText}`,
            value: formatTokenValue(
              displayFusionBreakdown.neutronBurn,
              neutronDecimalsNumber,
              neutronSymbolText,
            ),
          },
          {
            label: `Burn ${protonSymbolText}`,
            value: formatTokenValue(
              displayFusionBreakdown.protonBurn,
              protonDecimalsNumber,
              protonSymbolText,
            ),
          },
        ],
      }
    }

    return null
  }, [
    isFissionRoute,
    fissionBreakdown,
    baseDecimalsNumber,
    baseSymbolText,
    activeBaseSymbol,
    neutronSymbolText,
    neutronDecimalsNumber,
    protonSymbolText,
    protonDecimalsNumber,
    basePricePegged,
    peggedSymbolText,
    isFusionRoute,
    displayFusionBreakdown,
  ])

  const fissionMintSummary = useMemo(() => {
    if (!isFissionRoute || !fissionBreakdown) return ""
    const neutronText = formatTokenValue(
      fissionBreakdown.neutronOut,
      neutronDecimalsNumber,
      neutronSymbolText,
      4,
    )
    const protonText = formatTokenValue(
      fissionBreakdown.protonOut,
      protonDecimalsNumber,
      protonSymbolText,
      4,
    )
    return `${neutronText} + ${protonText}`
  }, [
    isFissionRoute,
    fissionBreakdown,
    neutronDecimalsNumber,
    protonDecimalsNumber,
    neutronSymbolText,
    protonSymbolText,
  ])

  const transmutationSummary = useMemo(() => {
    if (displayedTransmutationOutput === undefined || displayedTransmutationOutput <= 0n) return ""
    const outputDecimals =
      route === "PROTON_TO_NEUTRON"
        ? neutronDecimalsNumber
        : protonDecimalsNumber
    if (outputDecimals === undefined) return ""
    const outputSymbol =
      route === "PROTON_TO_NEUTRON"
        ? neutronSymbolText
        : protonSymbolText
    return `${formatUnits(displayedTransmutationOutput, outputDecimals)} ${outputSymbol}`
  }, [
    displayedTransmutationOutput,
    route,
    neutronDecimalsNumber,
    protonDecimalsNumber,
    neutronSymbolText,
    protonSymbolText,
  ])

  const outputDecimals =
    route === "PROTON_TO_NEUTRON"
      ? neutronDecimalsNumber
      : protonDecimalsNumber
  const minimumOutputText =
    displayedMinimumOutput !== undefined &&
    slippageBps !== null &&
    outputDecimals !== undefined
      ? `Minimum received: ${formatUnits(displayedMinimumOutput, outputDecimals)} ${toLabel} (${formatSlippageBps(slippageBps)} slippage). The transaction reverts if output falls below this amount.`
      : ""
  const transmutationFeeText =
    displayedTransmutationOutput !== undefined &&
    displayedTransmutationOutput > 0n &&
    displayedTransmutationFeeWad !== undefined
      ? `Transmutation fee: ${formatPercentFromWad(displayedTransmutationFeeWad)}`
      : ""

  const fromInputReadOnly = isFusionRoute
  const fromInputType = isFusionRoute ? "text" : "number"
  const fromInputValue = isFusionRoute ? fusionBundleSummary : amount
  const fromInputPlaceholder = isFusionRoute
    ? fusionBundleSummary ||
      `${neutronSymbolText} + ${protonSymbolText} burn calculated automatically`
    : "0.0"

  const toInputReadOnly = !isFusionRoute
  const toInputType = isFusionRoute ? "number" : "text"
  const toInputValue = useMemo(() => {
    if (isFusionRoute) return amount
    if (isFissionRoute && fissionMintSummary) return fissionMintSummary
    if (isTransmutationRoute) return transmutationSummary
    return ""
  }, [
    isFusionRoute,
    amount,
    isFissionRoute,
    fissionMintSummary,
    isTransmutationRoute,
    transmutationSummary,
  ])

  const toInputPlaceholder = useMemo(() => {
    if (isFusionRoute) {
      return `Enter the amount of ${activeBaseSymbol} you want back`
    }
    if (isFissionRoute) {
      return fissionMintSummary || "Minted bundle appears here"
    }
    if (isTransmutationRoute) {
      if (transmutationSummary) return transmutationSummary
      if (!address) return "Connect wallet to estimate output"
      if (transmutationSimulation.isFetching) return "Calculating output…"
      if (transmutationAmount !== null && transmutationAmount > 0n) {
        return "Estimate unavailable"
      }
      return `Minted ${toLabel} appears here`
    }
    return "Calculated on-chain"
  }, [
    isFusionRoute,
    activeBaseSymbol,
    isFissionRoute,
    fissionMintSummary,
    isTransmutationRoute,
    transmutationSummary,
    address,
    transmutationSimulation.isFetching,
    transmutationAmount,
    toLabel,
  ])

  return {
    displayFusionBreakdown,
    transmutationOutput,
    minimumOutput,
    minimumOutputText,
    transmutationFeeText,
    isTransmutationRoute,
    toLabel,
    disabledTokens,
    fromBalanceDisplay,
    swapDescription,
    actionLabel,
    handleMaxClick,
    renderMaxButton,
    breakdownPopover,
    fromInputReadOnly,
    fromInputType,
    fromInputValue,
    fromInputPlaceholder,
    toInputReadOnly,
    toInputType,
    toInputValue,
    toInputPlaceholder,
  }
}

export type InteractionQuote = ReturnType<typeof useInteractionQuote>
