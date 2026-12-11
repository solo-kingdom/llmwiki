import type { Store } from "../store/interfaces.js";
import { DEFAULT_SPACE_ID } from "../store/types.js";

export const MIRROR_DISABLED_MESSAGE =
  "Blueprint (Mirror) is disabled for this space; enable mirror_enabled in Space Settings before writing.";

export async function isSpaceMirrorEnabled(db: Store): Promise<boolean> {
  if (typeof db.getSpace !== "function") return true;
  const spaceId = db.spaceId ?? DEFAULT_SPACE_ID;
  const space = await db.getSpace(spaceId).catch(() => null);
  if (!space) return true;
  return Boolean(space.mirror_enabled);
}
