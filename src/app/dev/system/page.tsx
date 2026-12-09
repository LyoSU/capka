import { notFound } from "next/navigation";
import { SystemHarness } from "./harness";

/** Every primitive in every state, light and dark — the design system's visual
 *  contract. Gated exactly like the other /dev harnesses (see chat-scroll/page.tsx). */
export const dynamic = "force-dynamic";

export default function DevSystemPage() {
  if (process.env.NODE_ENV === "production" || process.env.CAPKA_SCROLL_HARNESS !== "1") notFound();
  return <SystemHarness />;
}
