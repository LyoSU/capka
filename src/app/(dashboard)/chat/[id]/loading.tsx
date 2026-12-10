import { Skeleton } from "@/components/ui/skeleton";

/**
 * Instant shell while the page reads the session, the chat row and the model: only
 * the chrome every conversation has — the header bar and the composer — with the
 * middle left empty, since a new chat has no history to imitate.
 */
export default function ChatLoading() {
  return (
    <div className="relative flex flex-1 flex-col overflow-hidden">
      <div className="mx-auto w-full max-w-3xl px-3 pt-3 md:px-6 lg:max-w-4xl">
        <Skeleton className="h-bar w-full rounded-full" />
      </div>
      <div className="flex-1" />
      <div className="mx-auto w-full max-w-3xl px-4 pb-4 md:px-6 lg:max-w-4xl">
        <Skeleton className="h-bar w-full rounded-full" />
      </div>
    </div>
  );
}
