import type { Metadata } from "next";
import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { AppShell } from "@/components/app-shell";
import type {
  ActiveOrganization,
  OrganizationMembershipSummary,
} from "@/components/organization-switcher";
import { UiI18nProvider } from "@/components/ui-i18n-provider";
import { getSessionIdentity } from "@/lib/api-auth";
import { getAppBranding } from "@/lib/app-branding";
import {
  organizationPath,
  organizationReferenceFromPathname,
  isOrganizationScopedPagePath,
  stripOrganizationPathname,
} from "@/lib/organization-path";
import { getResources, getT } from "@/lib/ui-i18n/server";
import { safeLoginCallback } from "@/lib/native-auth-contract";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getT("shell");
  const branding = getAppBranding();
  const title = branding.name ?? t("metadata.title");
  const description = t("metadata.description");
  return {
    title: {
      default: title,
      template: branding.name ? `%s · ${branding.name}` : t("metadata.template"),
    },
    description,
    applicationName: branding.name ?? t("brand"),
    robots: { index: false, follow: false },
    openGraph: { title, description, type: "website" },
    twitter: { card: "summary", title, description },
  };
}

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [identity, translation, requestHeaders] = await Promise.all([
    getSessionIdentity(),
    getT(),
    headers(),
  ]);
  if (!identity) {
    const callback = safeLoginCallback(requestHeaders.get("x-inventory-original-path") ?? undefined);
    redirect(`/login?callbackUrl=${encodeURIComponent(callback)}`);
  }
  const organizationIdentity = identity as typeof identity & {
    organization?: ActiveOrganization | null;
    organizations?: OrganizationMembershipSummary[];
  };
  if (!organizationIdentity.organization) redirect("/login");
  const originalPath =
    requestHeaders.get("x-inventory-original-path") ?? "/inventory";
  const [pathname, query] = originalPath.split("?", 2);
  const routeReference = organizationReferenceFromPathname(pathname);
  const routeSegment = pathname.split("/").filter(Boolean)[0];
  if (
    !isOrganizationScopedPagePath(pathname) ||
    routeReference !== organizationIdentity.organization.slug ||
    routeSegment !== organizationIdentity.organization.slug
  ) {
    redirect(
      `${organizationPath(organizationIdentity.organization.slug, stripOrganizationPathname(pathname))}${query ? `?${query}` : ""}`,
    );
  }
  const organizations = organizationIdentity.organizations?.length
    ? organizationIdentity.organizations
    : [
        {
          ...organizationIdentity.organization,
          role: identity.role ?? "viewer",
          roleName: identity.roleName ?? identity.role ?? "Viewer",
        },
      ];
  const resources = getResources(translation.i18n);
  const offlineOwnerKey = createHash("sha256")
    .update(identity.subject)
    .digest("hex")
    .slice(0, 24);
  const configuredWebsiteUrl = process.env.WEBSITE_URL?.trim();
  const websiteUrl =
    configuredWebsiteUrl && /^https?:\/\//i.test(configuredWebsiteUrl)
      ? configuredWebsiteUrl
      : "https://github.com/Utzel-Butzel/open-inventory-website";

  return (
    <UiI18nProvider language={translation.lng} resources={resources}>
      <AppShell
        branding={getAppBranding()}
        offlineOwnerKey={offlineOwnerKey}
        organization={organizationIdentity.organization}
        organizations={organizations}
        websiteUrl={websiteUrl}
        user={{
          name: identity.name,
          email: identity.subject,
          role: identity.role ?? "viewer",
          roleName: identity.roleName ?? identity.role ?? "Viewer",
          permissions: identity.permissions,
          scopes: identity.scopes,
        }}
      >
        {children}
      </AppShell>
    </UiI18nProvider>
  );
}
