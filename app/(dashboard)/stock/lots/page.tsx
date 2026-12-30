import { Lots } from "@/components/stock-operations/lots";
import { getT } from "@/lib/ui-i18n/server";

export async function generateMetadata() {
  const { t } = await getT("stockOps");
  return { title: t("lots.title") };
}
export default function Page() {
  return <Lots />;
}
