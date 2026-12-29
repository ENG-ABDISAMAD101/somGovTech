/** What shows while the 3D map loads: tilted city blocks with two roads, shaped like the view to come. */
export function MapSkeleton({ failed = false }: { failed?: boolean }) {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden bg-neutral-50" role="status">
      <div aria-hidden className="absolute -inset-x-1/2 -top-1/3 bottom-0 grid origin-bottom grid-cols-10 grid-rows-10 gap-3 p-3 [transform:perspective(900px)_rotateX(52deg)_rotateZ(-14deg)]">
        {Array.from({ length: 100 }, (_, i) => (
          // The fourth column and seventh row are left empty, so they read as roads
          <div key={i} className={i % 10 === 3 || Math.floor(i / 10) === 6 ? '' : 'skeleton rounded-lg'} />
        ))}
      </div>
      <div className="absolute inset-0 flex items-center justify-center px-6">
        <p className="flex items-center gap-3 rounded-2xl border border-black/5 bg-white px-5 py-3 text-[13px] font-medium text-neutral-700 shadow-[0_10px_40px_rgba(0,0,0,0.14)]">
          {failed ? null : <span aria-hidden className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-neutral-200 border-t-neutral-900" />}
          {failed ? 'The map tiles are not loading. Check the internet connection and reload.' : 'Loading the 3D map…'}
        </p>
      </div>
    </div>
  )
}
