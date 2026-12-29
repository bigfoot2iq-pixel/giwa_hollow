import ReactDOM from "react-dom";
import { ConnectionHints } from "@/components/marketplace/ConnectionHints";

export default function LaunchpadLayout({ children }: { children: React.ReactNode }) {
  // Every launchpad page starts from this list: fetch it alongside the scripts
  // instead of after them. The options have to match useDrops' own request.
  ReactDOM.preload("/api/launchpad/collections", { as: "fetch", crossOrigin: "anonymous" });
  return (
    <>
      <ConnectionHints />
      {children}
    </>
  );
}
