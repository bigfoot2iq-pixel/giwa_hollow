import { CartLauncher } from "@/components/marketplace/Cart";
import { ConnectionHints } from "@/components/marketplace/ConnectionHints";
import { FeedbackLauncher } from "@/components/marketplace/FeedbackLauncher";
import { WakeRefresh } from "@/components/marketplace/WakeRefresh";

export default function MarketplaceLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <ConnectionHints />
      {children}
      <CartLauncher />
      <FeedbackLauncher />
      <WakeRefresh />
    </>
  );
}
