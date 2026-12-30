import { Maintenance } from "@/components/stock-operations/maintenance";
import { getT } from "@/lib/ui-i18n/server";

export async function generateMetadata() {
  const { t } = await getT("stockOps");
  return { title: t("maintenance.title") };
}
export default function Page() {
  return <Maintenance />;
}
