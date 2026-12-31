import Link from "next/link";
import { CategoryIcon, MapPinIcon } from "@/components/Icons";
import {
  buildListingPath,
  formatInrFromPaise,
  kindBadgeClass,
  kindLabel,
  type ListingSummaryDto,
} from "@/lib/api";

export function ListingCard({ item }: { item: ListingSummaryDto }) {
  const href = item.canonicalPath ?? buildListingPath(item);
  const lendPaise = item.rentPerDayPaise ?? item.pricePaise;
  const priceLabel =
    item.kind === "lend"
      ? lendPaise === 0
        ? "Free borrow"
        : lendPaise != null
          ? `${formatInrFromPaise(lendPaise)} / day`
          : "Ask lender"
      : item.kind === "sell"
        ? formatInrFromPaise(item.pricePaise)
        : kindLabel(item.kind);

  return (
    <Link
      href={href}
      className="group flex flex-col gap-3 rounded-2xl border border-[#EAE0D2] bg-white p-3 transition duration-150 hover:border-[#D8C8B3] hover:shadow-sm"
    >
      {/* Consistent aspect-[4/3] + rounded-xl image across every page */}
      <div className="relative aspect-[4/3] w-full overflow-hidden rounded-xl bg-[#F5EFE6]">
        {item.thumbnailUrl ? (
          <img
            src={item.thumbnailUrl}
            alt={item.title}
            width={400}
            height={300}
            className="h-full w-full object-cover transition duration-200 group-hover:scale-[1.03]"
            loading="lazy"
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-[#7C6D60]">
            <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-white/85 text-[#A63D19]">
              <CategoryIcon slug={item.category.slug} className="h-5 w-5" />
            </span>
            <span className="max-w-[85%] truncate text-xs font-medium">{item.category.name}</span>
          </div>
        )}
        <span
          className={`absolute left-2.5 top-2.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${kindBadgeClass(item.kind)}`}
        >
          {kindLabel(item.kind)}
        </span>
      </div>

      <div className="flex flex-1 flex-col gap-1 px-0.5 pb-0.5">
        <p className="truncate text-xs font-medium text-[#A63D19]">{item.category.name}</p>
        <h3 className="line-clamp-2 text-[0.94rem] font-semibold leading-snug text-[#241A14] group-hover:underline">
          {item.title}
        </h3>
        <div className="mt-auto flex items-center justify-between gap-2 pt-2.5">
          <span className="tabular-nums text-sm font-bold text-[#241A14]">{priceLabel}</span>
          <span className="inline-flex min-w-0 items-center gap-1 truncate text-xs text-[#5C4E44]">
            <MapPinIcon className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{item.community.name}</span>
          </span>
        </div>
      </div>
    </Link>
  );
}
