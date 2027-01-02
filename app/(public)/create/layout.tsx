import type { ReactNode } from "react";
import { CreateTabs } from "@/components/launchpad/CreateTabs";

export default function CreateLayout({ children }: { children: ReactNode }) {
  return (
    <div className="page-shell">
      <CreateTabs />
      {children}
    </div>
  );
}
