// The portable renderer has no Next.js instance. Reuse the same renderer translations.
import de from "@/app/i18n/locales/de/labels.json";
import en from "@/app/i18n/locales/en/labels.json";

function t(key: string, values: Record<string, string | number> = {}) {
  let message: unknown = document.documentElement.lang.startsWith("de")
    ? de
    : en;
  for (const part of key.split("."))
    message = (message as Record<string, unknown>)?.[part];
  return typeof message === "string"
    ? message.replace(/{{(\w+)}}/g, (_, name: string) =>
        String(values[name] ?? "")
      )
    : key;
}
export const useT = () => ({ t });
