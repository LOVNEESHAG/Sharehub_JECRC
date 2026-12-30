import type { MetadataRoute } from "next";
import { getSiteUrl } from "@/lib/api";

export default function robots(): MetadataRoute.Robots {
  const siteUrl = getSiteUrl();
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: [
          "/auth",
          "/auth/",
          "/account/",
          "/dashboard",
          "/dashboard/",
          "/listings/new",
          "/requests/",
          "/claims/",
          "/enquiries/",
          "/contacts/",
          "/admin",
          "/admin/",
        ],
      },
    ],
    sitemap: `${siteUrl}/sitemap.xml`,
  };
}
