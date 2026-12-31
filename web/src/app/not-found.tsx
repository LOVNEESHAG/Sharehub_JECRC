import Link from "next/link";
import { CompassIcon, SearchIcon } from "@/components/Icons";

export default function NotFound() {
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center space-y-5 py-20 text-center">
      <span className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-[#FBECE6] text-[#A63D19]">
        <CompassIcon className="h-7 w-7" />
      </span>
      <div className="space-y-2">
        <h1 className="text-3xl font-extrabold tracking-tight text-[#241A14]">Page not found</h1>
        <p className="text-sm text-[#5C4E44]">
          This listing may have been removed or the link may be out of date.
        </p>
      </div>
      <form action="/marketplace" method="GET" className="flex w-full max-w-sm gap-2">
        <div className="relative flex-1">
          <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#847568]" />
          <input
            type="search"
            name="q"
            aria-label="Search CollegeBazar"
            placeholder="Search listings…"
            className="input !rounded-full !pl-10"
          />
        </div>
        <button type="submit" className="btn-primary">Search</button>
      </form>
      <div className="flex flex-wrap justify-center gap-3 pt-1">
        <Link href="/" className="btn-secondary">Go Home</Link>
        <Link href="/marketplace" className="btn-ghost">Explore Marketplace</Link>
      </div>
    </div>
  );
}
