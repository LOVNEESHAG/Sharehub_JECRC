import { permanentRedirect } from "next/navigation";

export default async function ListingsIndexPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    if (typeof v === "string" && v) qs.set(k, v);
  }
  const query = qs.toString();
  permanentRedirect(query ? `/marketplace?${query}` : "/marketplace");
}
