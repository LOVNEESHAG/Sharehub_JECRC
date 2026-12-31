import type { MetadataRoute } from "next";
import { getApiBase, getSiteUrl } from "@/lib/api";

export const revalidate = 300;

interface SitemapChunk {
  urls: Array<{ path: string; lastModified: string }>;
  nextCursor: string | null;
}

async function fetchSitemapType(type: string): Promise<Array<{ path: string; lastModified: string }>> {
  try {
    const res = await fetch(`${getApiBase()}/api/v1/seo/sitemap-data?type=${type}`, {
      next: { revalidate: 300 },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as SitemapChunk;
    return data.urls ?? [];
  } catch {
    return [];
  }
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const siteUrl = getSiteUrl().replace(/\/$/, "");
  const [listings, communities, categories, combos] = await Promise.all([
    fetchSitemapType("listings"),
    fetchSitemapType("communities"),
    fetchSitemapType("categories"),
    fetchSitemapType("combos"),
  ]);

  const entries: MetadataRoute.Sitemap = [
    { url: `${siteUrl}/`, changeFrequency: "daily", priority: 1 },
    { url: `${siteUrl}/marketplace`, changeFrequency: "daily", priority: 0.9 },
    { url: `${siteUrl}/lost-found`, changeFrequency: "daily", priority: 0.9 },
    { url: `${siteUrl}/about`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${siteUrl}/how-it-works`, changeFrequency: "monthly", priority: 0.7 },
    { url: `${siteUrl}/contact`, changeFrequency: "monthly", priority: 0.5 },
    { url: `${siteUrl}/privacy`, changeFrequency: "yearly", priority: 0.3 },
    { url: `${siteUrl}/terms`, changeFrequency: "yearly", priority: 0.3 },
  ];

  for (const item of [...communities, ...categories, ...combos]) {
    entries.push({
      url: `${siteUrl}${item.path}`,
      lastModified: new Date(item.lastModified),
      changeFrequency: "daily",
      priority: 0.7,
    });
  }
  for (const item of listings) {
    entries.push({
      url: `${siteUrl}${item.path}`,
      lastModified: new Date(item.lastModified),
      changeFrequency: "weekly",
      priority: 0.8,
    });
  }

  return entries;
}
