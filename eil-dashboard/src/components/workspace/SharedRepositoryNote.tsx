// React in scope: the test runner compiles JSX the classic way.
import React from "react";
import { GlobeIcon } from "@/components/ui/Icons";

/**
 * Said wherever a reader meets someone else's repository shared with every
 * account (shared-repositories.ts): what they can do with it, and why the
 * buttons that change it are not there.
 */
export default function SharedRepositoryNote({ className = "" }: { className?: string }) {
  return (
    <p className={`flex items-start gap-2 text-[13px] leading-5 text-mute ${className}`} data-testid="shared-repository-note">
      <GlobeIcon className="mt-0.5 h-4 w-4 flex-none" aria-hidden />
      <span>Shared with everyone. Read, search and ask about its papers; only its owner adds or changes them.</span>
    </p>
  );
}
