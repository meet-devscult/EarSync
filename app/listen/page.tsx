import { Suspense } from "react";
import ListenClient from "./ListenClient";

export const metadata = { title: "SyncEar · Listen" };

export default function ListenPage() {
  // useSearchParams() in a statically exported page must sit under Suspense.
  return (
    <Suspense fallback={<main><p className="muted">Loading…</p></main>}>
      <ListenClient />
    </Suspense>
  );
}
