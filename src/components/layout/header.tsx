import { SidebarTrigger } from "@/components/ui/sidebar";

export function Header({ title, children }: { title?: string; children?: React.ReactNode }) {
  return (
    <header className="flex flex-wrap items-center gap-3 px-4 pl-[max(1rem,env(safe-area-inset-left))] pt-6 md:pt-10">
      {/* On mobile the sidebar is an off-canvas sheet with no always-visible
          handle, so every page header carries the trigger to open it. Hidden
          on md+ where the sidebar is docked. */}
      <SidebarTrigger className="-ml-1 shrink-0 md:hidden" />
      {children}
      {title && <h1 className="text-3xl font-semibold tracking-tight md:text-4xl">{title}</h1>}
    </header>
  );
}
