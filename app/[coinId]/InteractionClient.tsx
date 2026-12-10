"use client"

import { useEffect, type ReactNode } from "react"
import { useSearchParams } from "next/navigation"
import Link from "next/link"
import { isAddress } from "viem"
import { useAccount, useChainId, useReadContract, useSwitchChain } from "wagmi"
import { Button } from "@/components/ui/button"
import { FactoryABI } from "@/utils/abi/Factory"
import { StableCoinFactories } from "@/utils/addresses"
import { getGluonNetwork } from "@/utils/networks"
import { useReactorInteraction } from "./hooks/useReactorInteraction"
import { InteractionHeader } from "./components/InteractionHeader"
import { ReactorDashboard } from "./components/ReactorDashboard"
import { SwapForm } from "./components/SwapForm"
import { ReactorParameters } from "./components/ReactorParameters"
import { MissingReactorAddress } from "./components/MissingReactorAddress"

export default function InteractionClient({ coinId }: { coinId: string }) {
  const searchParams = useSearchParams()
  const reactorAddress = coinId === "c" ? searchParams.get("coin") : coinId
  // The optional chain parameter names the reactor's network. Unsupported values are ignored.
  const chainParam = searchParams.get("chain")
  const linkedChainId =
    chainParam && /^\d+$/.test(chainParam)
      ? getGluonNetwork(Number(chainParam))?.chain.id
      : undefined

  if (!reactorAddress) {
    return <MissingReactorAddress />
  }

  return (
    <VerifiedReactorAccess
      reactorAddress={reactorAddress}
      linkedChainId={linkedChainId}
    />
  )
}

function VerifiedReactorAccess({
  reactorAddress,
  linkedChainId,
}: {
  reactorAddress: string
  linkedChainId?: number
}) {
  const chainId = useChainId()
  const { status } = useAccount()
  const {
    switchChain,
    isPending: isSwitching,
    isError: switchFailed,
  } = useSwitchChain()
  const linkedNetwork = getGluonNetwork(linkedChainId)
  const isOnLinkedNetwork = !linkedNetwork || linkedNetwork.chain.id === chainId
  const isDisconnected = status === "disconnected"

  useEffect(() => {
    // Without a wallet, the app's network can follow the link directly.
    // A connected wallet only switches when the user asks.
    if (!isOnLinkedNetwork && isDisconnected && linkedChainId) {
      switchChain({ chainId: linkedChainId })
    }
  }, [isOnLinkedNetwork, isDisconnected, linkedChainId, switchChain])

  const isValidAddress = isAddress(reactorAddress)
  const network = getGluonNetwork(chainId)
  const currentFactoryAddress = StableCoinFactories[chainId]

  // Preserve historical-only fallback and check both trusted registries
  // when the current and historical Factories are different.
  const factoryAddress =
    currentFactoryAddress ?? network?.explorerFactoryAddress

  const historicalFactoryAddress =
    currentFactoryAddress &&
    network?.explorerFactoryAddress &&
    currentFactoryAddress.toLowerCase() !==
      network.explorerFactoryAddress.toLowerCase()
      ? network.explorerFactoryAddress
      : undefined

  // A registry on another network cannot verify a linked reactor, so wait for the switch.
  const readCurrent = isValidAddress && isOnLinkedNetwork && !!factoryAddress
  const readHistorical =
    isValidAddress && isOnLinkedNetwork && !!historicalFactoryAddress

  const {
    data: currentReactors,
    isPending: currentPending,
    isError: currentError,
    isSuccess: currentSuccess,
  } = useReadContract({
    address: factoryAddress,
    abi: FactoryABI,
    functionName: "getAllDeployedReactors",
    chainId,
    query: { enabled: readCurrent },
  })

  const {
    data: historicalReactors,
    isPending: historicalPending,
    isError: historicalError,
    isSuccess: historicalSuccess,
  } = useReadContract({
    address: historicalFactoryAddress,
    abi: FactoryABI,
    functionName: "getAllDeployedReactors",
    chainId,
    query: { enabled: readHistorical },
  })

  if (!isValidAddress) {
    return <ReactorAccessMessage title="Invalid reactor address" />
  }

  if (!isOnLinkedNetwork) {
    const networkName = linkedNetwork.displayName

    if (!switchFailed && status !== "connected") {
      return (
        <ReactorAccessMessage
          title={`Opening reactor on ${networkName}`}
          role="status"
        />
      )
    }

    return (
      <ReactorAccessMessage
        title={`This reactor is on ${networkName}`}
        description={`Switch to ${networkName} to verify and use it.`}
        role="status"
      >
        <Button
          type="button"
          disabled={isSwitching}
          onClick={() => switchChain({ chainId: linkedNetwork.chain.id })}
        >
          Switch to {networkName}
        </Button>
        {isSwitching && (
          <p className="mt-3 text-sm text-muted-foreground">
            Confirm the network change in your wallet.
          </p>
        )}
        {switchFailed && !isSwitching && (
          <p className="mt-3 text-sm text-destructive">
            Could not switch network. Try again in your wallet.
          </p>
        )}
      </ReactorAccessMessage>
    )
  }

  if (!factoryAddress) {
    return <ReactorAccessMessage title="No reactor factory configured for this network" />
  }

  const normalizedAddress = reactorAddress.toLowerCase()

  // Never trust failed or pending reads, even if cached data exists.
  const verifiedCurrent =
    readCurrent &&
    currentSuccess &&
    !currentError &&
    currentReactors?.some(
      (address) => address.toLowerCase() === normalizedAddress,
    )

  const verifiedHistorical =
    readHistorical &&
    historicalSuccess &&
    !historicalError &&
    historicalReactors?.some(
      (address) => address.toLowerCase() === normalizedAddress,
    )

  if (verifiedCurrent || verifiedHistorical) {
    return <ReactorInteractionClient reactorAddress={reactorAddress} />
  }

  if (
    (readCurrent && currentPending) ||
    (readHistorical && historicalPending)
  ) {
    return <ReactorAccessMessage title="Verifying reactor" role="status" />
  }

  // Fail closed: neither trusted registry verified this address.
  return (
    <ReactorAccessMessage
      title="Reactor not verified"
      description="This address could not be verified against this network's trusted Gluon factory registries. Approvals and transactions are disabled."
    />
  )
}

function ReactorAccessMessage({
  title,
  description,
  role = "alert",
  children,
}: {
  title: string
  description?: string
  role?: "alert" | "status"
  children?: ReactNode
}) {
  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <div className="max-w-lg text-center" role={role}>
        <h2 className="mb-2 text-2xl font-semibold">{title}</h2>
        {description && <p className="text-muted-foreground">{description}</p>}
        {children && <div className="mt-4">{children}</div>}
        <Link href="/explorer" className="mt-4 inline-block underline">
          Back to reactors
        </Link>
      </div>
    </div>
  )
}

function ReactorInteractionClient({
  reactorAddress,
}: {
  reactorAddress: string
}) {
  const interaction = useReactorInteraction(reactorAddress)

  return (
    <div className="bg-background text-foreground">
      <div className="mx-auto w-full max-w-[112rem] px-4 py-6 sm:px-6 lg:px-8">
        <InteractionHeader model={interaction} />
        <div className="grid items-stretch gap-6 xl:grid-cols-2">
          <ReactorDashboard key={`${interaction.chainId}:${reactorAddress}`} onAdjusted={interaction.refreshPricing} reactorAddress={reactorAddress} chainId={interaction.chainId} baseDecimals={interaction.baseDecimalsNumber} baseSymbol={interaction.baseSymbolText} />
          <div className="min-w-0 xl:h-full">
            <SwapForm model={interaction} />
          </div>
        </div>
        <ReactorParameters infoSections={interaction.infoSections} />
      </div>
    </div>
  )
}
