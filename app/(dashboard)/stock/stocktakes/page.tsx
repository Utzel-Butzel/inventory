import { Stocktakes } from "@/components/stock-operations/stocktakes";
import { getT } from "@/lib/ui-i18n/server";

export async function generateMetadata() {
  const { t } = await getT("stockOps");
  return { title: t("stocktakes.title") };
}
export default function Page() {
  return <Stocktakes />;
}
