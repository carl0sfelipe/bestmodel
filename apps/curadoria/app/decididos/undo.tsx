"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { undoDecision } from "../actions.ts";

export function UndoButton({ cellId }: { cellId: string }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        className="link-button"
        disabled={isPending}
        onClick={() =>
          startTransition(async () => {
            const result = await undoDecision(cellId);
            if (result.ok) router.refresh();
            else setError(result.message);
          })
        }
      >
        {isPending ? "desfazendo…" : "Desfazer"}
      </button>
      {error ? <div className="error" style={{ fontSize: 12 }}>{error}</div> : null}
    </>
  );
}
