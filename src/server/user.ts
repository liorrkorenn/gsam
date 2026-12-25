import { statSync } from "node:fs";
import { GsamError } from "../utils/errors.ts";

/**
 * With sudo, continues as the owner of the server folder. That user can place
 * links in the folder, and root would follow them to files of the system. It
 * also has to be able to use everything GSAM creates.
 */
export function leaveRoot(folder: string): boolean {
  if (process.getuid?.() !== 0) return false;
  const { uid, gid } = statSync(folder);
  if (uid === 0) return false;
  try {
    process.setgroups?.([gid]);
    process.setgid?.(gid);
    // Goes last, because only root may change the groups.
    process.setuid?.(uid);
  } catch {
    // Some containers don't allow it, even for root.
    throw new GsamError(
      "GSAM can't switch from root to the owner of this folder. Run it as that user.",
      "Nothing was changed.",
    );
  }
  return true;
}
