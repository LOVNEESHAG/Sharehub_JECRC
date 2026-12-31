export default function Loading() {
  return (
    <div className="space-y-8 py-4" aria-busy="true" aria-label="Loading page">
      <div className="grid gap-8 lg:grid-cols-2">
        <div className="space-y-4">
          <div className="h-12 w-3/4 animate-pulse rounded-xl bg-[#F5EFE6]" />
          <div className="h-5 w-full animate-pulse rounded-lg bg-[#F5EFE6]" />
          <div className="h-12 w-full max-w-md animate-pulse rounded-full bg-[#F5EFE6]" />
        </div>
        <div className="aspect-[4/3] w-full animate-pulse rounded-2xl bg-[#F5EFE6]" />
      </div>
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="space-y-3 rounded-2xl border border-[#EAE0D2] bg-white p-3">
            <div className="aspect-[4/3] w-full animate-pulse rounded-xl bg-[#F5EFE6]" />
            <div className="h-4 w-1/2 animate-pulse rounded bg-[#F5EFE6]" />
            <div className="h-4 w-3/4 animate-pulse rounded bg-[#F5EFE6]" />
          </div>
        ))}
      </div>
    </div>
  );
}
