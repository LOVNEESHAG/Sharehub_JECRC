import Link from "next/link";
import {
  buildListingPath,
  formatInrFromPaise,
  kindBadgeClass,
  kindLabel,
  type ListingSummaryDto,
} from "@/lib/api";

export function ListingCard({ item }: { item: ListingSummaryDto }) {
  const href = item.canonicalPath ?? buildListingPath(item);
  const priceLabel =
    item.kind === "lend"
      ? item.rentPerDayPaise === 0
        ? "Free borrow"
        : `${formatInrFromPaise(item.rentPerDayPaise)} / day`
      : item.kind === "sell"
        ? formatInrFromPaise(item.pricePaise)
        : kindLabel(item.kind);

  return (
    <Link
      href={href}
      className="card group flex flex-col overflow-hidden transition hover:border-teal-400 hover:shadow-sm"
    >
      <div className="relative aspect-[4/3] w-full bg-slate-100">
        {item.thumbnailUrl ? (
          <img
            src={item.thumbnailUrl}
            alt={item.title}
            className="h-full w-full object-cover transition group-hover:scale-[1.02]"
            loading="lazy"
          />
        ) : (
          <div className="flex h-full items-center justify-center text-xs font-medium text-slate-400">
            No photo
          </div>
        )}
        <span
          className={`absolute left-2 top-2 rounded-full px-2.5 py-0.5 text-xs font-semibold ${kindBadgeClass(item.kind)}`}
        >
          {kindLabel(item.kind)}
        </span>
      </div>

      <div className="flex flex-1 flex-col gap-1.5 p-3.5">
        <h3 className="line-clamp-2 text-sm font-semibold text-slate-900 group-hover:text-teal-800">
          {item.title}
        </h3>
        <div className="mt-auto flex items-baseline justify-between gap-2 pt-2">
          <span className="text-sm font-bold text-teal-800">{priceLabel}</span>
          <span className="truncate text-xs text-slate-500">{item.community.name}</span>
        </div>
      </div>
    </Link>
  );
}
