import { redirect } from "next/navigation";

// The marketplace is the default entry point. The landing page lives at
// "/home" and the launchpad at "/launchpad".
export default function RootPage() {
  redirect("/marketplace");
}
