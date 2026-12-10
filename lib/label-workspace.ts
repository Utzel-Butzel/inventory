import "server-only";
import { snapshotPng } from "@/lib/label-document-pdf";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { PrintFailure } from "@/lib/shared-label-printing";
import { validateSharedRasters } from "@/lib/shared-label-print-contract";
import { LABEL_WORKSPACE_LIMIT, type LabelWorkspace, type LabelWorkspaceMutation, type SavedLabel } from "@/lib/label-workspace-contract";

// A saved label includes a rendered raster. Removing its location property
// alone would still expose the location printed into that raster.
function hasSavedLocation(label: SavedLabel) {
  return [label.original, label.resource].some((item) => item.location || item.stockUnit?.location);
}

function visibleWorkspace(workspace: LabelWorkspace, canViewLocation: boolean) {
  return canViewLocation ? workspace : {
    ...workspace, labels: workspace.labels.filter((label) => !hasSavedLocation(label)),
  };
}

export async function readLabelWorkspace(organizationId: string, userId: string, canViewLocation = true): Promise<LabelWorkspace> {
  const [row] = await db.execute(sql`SELECT revision,labels,preferences FROM label_workspaces WHERE organization_id=${organizationId} AND user_id=${userId}`);
  return row ? visibleWorkspace(row as LabelWorkspace, canViewLocation) : { revision: 0, labels: [], preferences: {} };
}
export async function updateLabelWorkspace(organizationId: string, userId: string, mutation: LabelWorkspaceMutation, canViewLocation = true): Promise<LabelWorkspace> {
  if (mutation.action === "queue" && mutation.labels.length) {
    if (Buffer.byteLength(JSON.stringify(mutation.labels)) > LABEL_WORKSPACE_LIMIT) throw new PrintFailure("Die Druckliste ist zu groß.", 413);
    try {
      for (const label of mutation.labels) {
        if (label.data) validateSharedRasters([Buffer.from(label.data, "base64")], label.tape);
        if (label.snapshot) await snapshotPng(label.snapshot);
        else if (!label.data) throw new Error("Missing print data");
      }
    } catch { throw new PrintFailure("Ungültige oder beschädigte Druckdaten.", 422); }
  }
  return db.transaction(async tx => {
    await tx.execute(sql`INSERT INTO label_workspaces (organization_id,user_id) VALUES (${organizationId},${userId}) ON CONFLICT DO NOTHING`);
    const [current] = await tx.execute(sql`SELECT revision,labels,preferences FROM label_workspaces WHERE organization_id=${organizationId} AND user_id=${userId} FOR UPDATE`);
    if (mutation.action === "queue") {
      // A stale browser must never replace a newer saved list.
      if (current.revision !== mutation.revision) throw new PrintFailure("Die Druckliste wurde in einem anderen Fenster geändert. Bitte neu laden.", 409);
      const hidden = canViewLocation ? [] : (current.labels as SavedLabel[]).filter(hasSavedLocation);
      const hiddenIds = new Set(hidden.map((label) => label.id));
      if (!canViewLocation && mutation.labels.some((label) => hiddenIds.has(label.id) || hasSavedLocation(label))) {
        throw new PrintFailure("Keine Berechtigung für Etiketten mit Standort.", 403);
      }
      const labels = [...hidden, ...mutation.labels];
      if (labels.length > 100 || Buffer.byteLength(JSON.stringify(labels)) > LABEL_WORKSPACE_LIMIT) {
        throw new PrintFailure("Die Druckliste ist zu groß.", 413);
      }
      const [saved] = await tx.execute(sql`UPDATE label_workspaces SET labels=${JSON.stringify(labels)}::jsonb,revision=revision+1,updated_at=now() WHERE organization_id=${organizationId} AND user_id=${userId} RETURNING revision,labels,preferences`);
      return visibleWorkspace(saved as LabelWorkspace, canViewLocation);
    }
    const [saved] = await tx.execute(sql`UPDATE label_workspaces SET preferences=preferences || ${JSON.stringify(mutation.preferences)}::jsonb,updated_at=now() WHERE organization_id=${organizationId} AND user_id=${userId} RETURNING revision,labels,preferences`);
    return visibleWorkspace(saved as LabelWorkspace, canViewLocation);
  });
}
