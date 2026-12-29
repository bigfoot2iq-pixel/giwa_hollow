"use client";

/**
 * Marketplace parts that most visits never open (trading dialogs, the wallet's
 * own items, the feedback form), loaded when they are first needed.
 */

import { useEffect, type ComponentType } from "react";
import dynamic from "next/dynamic";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

/** Stands in for a part that could not be loaded, e.g. in a tab opened before a deploy. */
function Unavailable() {
  useEffect(() => {
    toast.error("This part of the page could not load.", {
      id: "marketplace-part-unavailable",
      action: { label: "Reload", onClick: () => window.location.reload() },
    });
  }, []);
  return null;
}

/** One more try for a dropped connection, then a message instead of a crashed page. */
function part<Props>(load: () => Promise<ComponentType<Props>>, loading?: () => React.ReactNode) {
  const safeLoad = () =>
    load()
      .catch(load)
      .catch((): ComponentType<Props> => Unavailable);
  return dynamic<Props>(safeLoad, { ssr: false, loading: loading ? () => <>{loading()}</> : undefined });
}

const dialogs = () => import("./dialogs");
/** Call when a trading button is approached, so its dialog opens without a wait. */
export const preloadDialogs = () => void dialogs().catch(() => undefined);

export const ListDialog = part(() => dialogs().then((m) => m.ListDialog));
export const OfferDialog = part(() => dialogs().then((m) => m.OfferDialog));
export const CheckoutDialog = part(() => dialogs().then((m) => m.CheckoutDialog));
export const AcceptOfferDialog = part(() => dialogs().then((m) => m.AcceptOfferDialog));
export const TransferDialog = part(() => dialogs().then((m) => m.TransferDialog));

export const CartDrawer = part(() => import("./CartDrawer").then((m) => m.CartDrawer));
export const FeedbackDialog = part(() => import("./FeedbackDialog").then((m) => m.FeedbackDialog));

const panelSpinner = () => (
  <div className="flex justify-center py-16">
    <Loader2 className="size-5 animate-spin text-ink-mute" />
  </div>
);
export const YourItemsPanel = part(() => import("./YourItems").then((m) => m.YourItemsPanel), panelSpinner);
export const MarketActivity = part(() => import("./ActivityTable").then((m) => m.MarketActivity), panelSpinner);
