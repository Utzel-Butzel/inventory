import "server-only";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import {
  resources,
  stockSettings,
  inventoryTypeDefinitions,
  stockUnits,
} from "@/db/schema";
import { db, type DatabaseExecutor, type DatabaseTransaction } from "@/lib/db";
import type { RequestIdentity } from "@/lib/api-auth";
import { StockOperationError } from "@/lib/stock";

export type Actor = Pick<
  RequestIdentity,
  "organizationId" | "subject" | "permissions"
>;
export function check(
  value: unknown,
  reason = "conflict",
  status: 409 | 404 | 422 = 409,
): asserts value {
  if (!value) throw new StockOperationError(reason, status);
}
export async function lockItems(
  tx: DatabaseTransaction,
  org: string,
  ids: string[],
) {
  const unique = [...new Set(ids)];
  check(unique.length, "empty", 422);
  const items = await tx
    .select({
      id: resources.id,
      currency: resources.currency,
      mode: stockSettings.trackingMode,
    })
    .from(resources)
    .leftJoin(stockSettings, eq(stockSettings.resourceId, resources.id))
    .where(
      and(
        eq(resources.organizationId, org),
        inArray(resources.id, unique),
        ne(resources.status, "archived"),
      ),
    )
    .orderBy(resources.id)
    .for("update", { of: resources });
  check(items.length === unique.length, "missing", 404);
  return new Map(items.map((item) => [item.id, item]));
}
export async function catalog(org: string) {
  return db
    .select({
      id: resources.id,
      name: resources.name,
      sku: resources.sku,
      barcode: resources.barcode,
      serial: resources.serialNumber,
      aliases: sql<string>`coalesce((select string_agg(slug,' ') from resource_slugs where resource_id=resources.id and organization_id=resources.organization_id),'')`,
      currency: resources.currency,
      mode: stockSettings.trackingMode,
      container: sql<boolean>`coalesce(${inventoryTypeDefinitions.canContain} AND ${inventoryTypeDefinitions.archivedAt} is null,false)`,
    })
    .from(resources)
    .leftJoin(stockSettings, eq(stockSettings.resourceId, resources.id))
    .leftJoin(
      inventoryTypeDefinitions,
      and(
        eq(inventoryTypeDefinitions.organizationId, org),
        eq(inventoryTypeDefinitions.key, resources.type),
      ),
    )
    .where(
      and(eq(resources.organizationId, org), ne(resources.status, "archived")),
    )
    .orderBy(resources.name, resources.id);
}
export async function unitsForInspection(org: string) {
  return db
    .select({
      id: stockUnits.id,
      code: stockUnits.code,
      resourceId: stockUnits.resourceId,
    })
    .from(stockUnits)
    .where(eq(stockUnits.organizationId, org))
    .orderBy(stockUnits.code);
}
export type Position = {
  resourceId: string;
  label: string;
  code: string;
  locationResourceId: string | null;
  locationName: string | null;
  lotId: string | null;
  lotNumber: string | null;
  serialized: boolean;
  expected: number;
};
// A non-lot remainder, each physical lot and each bin are disjoint count lines.
// Serialized counts reconcile against available units, never manufacture serials.
export async function positions(
  tx: DatabaseExecutor,
  org: string,
  ids?: string[],
  cycle = false,
  location?: string | null,
) {
  const rows = await tx.execute<Position>(sql`
 WITH items AS (
 SELECT r.id,r.name,concat_ws(' ',r.sku,r.barcode,r.serial_number) code,r.quantity,coalesce(s.tracking_mode='serialized',false) serial
 FROM resources r LEFT JOIN stock_settings s ON s.resource_id=r.id
 WHERE r.organization_id=${org} AND r.status<>'archived'
 ${
   ids?.length
     ? sql`AND r.id IN (${sql.join(
         ids.map((id) => sql`${id}`),
         sql`,`,
       )})`
     : sql.empty()
 }
 ${
   cycle
     ? sql`AND EXISTS(SELECT FROM inventory_cycle_policies c WHERE c.resource_id=r.id AND c.enabled AND c.next_due_at<=now())`
     : sql.empty()
 }
 ), bins AS (
 SELECT b.resource_id item,b.location_resource_id loc,b.quantity qty FROM stock_location_balances b JOIN items i ON i.id=b.resource_id WHERE NOT i.serial
 UNION ALL SELECT i.id,NULL,i.quantity-coalesce((SELECT sum(b.quantity) FROM stock_location_balances b WHERE b.resource_id=i.id),0)::int FROM items i WHERE NOT i.serial
 ), tracked AS (
 SELECT l.resource_id item,p.location_resource_id loc,l.id lot,l.number,p.quantity qty FROM stock_lot_positions p
 JOIN stock_lots l ON l.id=p.lot_id JOIN items i ON i.id=l.resource_id WHERE l.organization_id=${org}
 ), parts AS (
 SELECT * FROM tracked
 UNION ALL
 SELECT b.item,b.loc,NULL,NULL,b.qty-coalesce(sum(t.qty),0)::int FROM bins b LEFT JOIN tracked t ON b.item=t.item AND b.loc IS NOT DISTINCT FROM t.loc
 GROUP BY b.item,b.loc,b.qty HAVING b.qty<>coalesce(sum(t.qty),0) OR (b.loc IS NULL AND (SELECT quantity FROM items WHERE id=b.item)=0)
 UNION ALL SELECT i.id,u.location_resource_id,NULL,NULL,count(u.id)::int FROM items i
 LEFT JOIN stock_units u ON u.resource_id=i.id AND u.status='available' WHERE i.serial GROUP BY i.id,u.location_resource_id
 )
 SELECT i.id "resourceId",i.name label,i.code,p.loc "locationResourceId",r.name "locationName",p.lot "lotId",p.number "lotNumber",i.serial serialized,p.qty expected
 FROM items i JOIN parts p ON i.id=p.item LEFT JOIN resources r ON p.loc=r.id
 ${location ? sql`WHERE p.loc=${location}` : sql.empty()}
 ORDER BY i.name,i.id,p.loc,p.lot`);
  return Array.from(rows);
}
export function positionKey(
  p: Pick<Position, "resourceId" | "locationResourceId" | "lotId">,
) {
  return [p.resourceId, p.locationResourceId, p.lotId].join("/");
}
