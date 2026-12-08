import { apiHandler, requireAdmin } from "@/lib/auth";
import { uninstallPlugin } from "@/lib/marketplace/install";
import { findInstall } from "@/lib/marketplace/service";
import { audit } from "@/lib/governance/audit";

// NOTE: no POST/PATCH here on purpose. Installs and upgrades go through the review
// flow (GET then POST /api/extensions/review with its reviewHash), so the pin can't
// be moved to an unreviewed commit.

export const DELETE = apiHandler(async (req: Request) => {
  const { userId } = await requireAdmin();
  const url = new URL(req.url);
  const marketplaceId = url.searchParams.get("marketplaceId");
  const pluginName = url.searchParams.get("pluginName");
  if (!marketplaceId || !pluginName) return Response.json({ error: "marketplaceId and pluginName required" }, { status: 400 });
  // The org-wide install, explicitly. This route is the admin catalog's "uninstall for
  // everyone"; a member's personal copy of the same plugin is theirs, and removing it from
  // under them here would be silent — nothing in this response says whose install it was.
  const installId = await findInstall(marketplaceId, pluginName, { scope: "system", userId: null });
  if (!installId) return Response.json({ error: "Not installed" }, { status: 404 });
  await uninstallPlugin(installId);
  await audit({ actorId: userId, action: "plugin.uninstall", targetType: "plugin", targetKey: pluginName });
  return Response.json({ ok: true });
});
