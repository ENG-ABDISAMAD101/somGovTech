/**
 * Loading placeholders that keep the shape of the page they stand in for, so nothing
 * jumps when the data arrives. Titles and column headings are known up front, so they
 * are shown as real text.
 */

export type SkeletonColumn = {
  label: string
  /** media = picture + two lines, stack = two lines, actions = icon buttons */
  kind?: 'media' | 'stack' | 'text' | 'pill' | 'status' | 'actions'
  actions?: number
}

/** Uneven widths so the rows do not look stamped out */
const WIDTHS = ['w-24', 'w-32', 'w-20', 'w-28', 'w-16', 'w-24']

function Cell({ column, seed }: { column: SkeletonColumn; seed: number }) {
  const width = WIDTHS[seed % WIDTHS.length]
  switch (column.kind) {
    case 'media':
      return (
        <div className="flex items-center gap-3">
          <div className="skeleton h-11 w-11 shrink-0 !rounded-xl" />
          <div className="space-y-2">
            <div className={`skeleton h-3.5 ${width}`} />
            <div className="skeleton h-2.5 w-16" />
          </div>
        </div>
      )
    case 'stack':
      return (
        <div className="space-y-2">
          <div className={`skeleton h-3.5 ${width}`} />
          <div className="skeleton h-2.5 w-24" />
        </div>
      )
    case 'pill':
      return <div className="skeleton h-6 w-20 !rounded-full" />
    case 'status':
      return (
        <div className="flex items-center gap-1.5">
          <div className="skeleton h-1.5 w-1.5 !rounded-full" />
          <div className="skeleton h-3 w-12" />
        </div>
      )
    case 'actions':
      return (
        <div className="flex justify-end gap-1">
          {Array.from({ length: column.actions ?? 3 }).map((_, i) => (
            <div key={i} className="skeleton h-8 w-8 !rounded-lg" />
          ))}
        </div>
      )
    default:
      return <div className={`skeleton h-3.5 ${width}`} />
  }
}

export function TableSkeletonRows({ columns, rows = 6 }: { columns: SkeletonColumn[]; rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }).map((_, row) => (
        <tr key={row} aria-hidden className="border-b border-[#f1f5f9] last:border-0" style={{ opacity: 1 - row * 0.11 }}>
          {columns.map((column, i) => (
            <td key={column.label} className="h-[72px] px-4 py-3.5">
              <Cell column={column} seed={row + i * 2} />
            </td>
          ))}
        </tr>
      ))}
    </>
  )
}

export function PageSkeleton({
  title,
  description,
  action,
  stats,
  extraStats = 0,
  filters,
  columns,
  compact = false,
}: {
  title: string
  description: string
  action?: boolean
  /** Number of stat cards in the first row */
  stats: 3 | 4
  /** Stat cards in a second, two-column row */
  extraStats?: number
  /** Number of drop-downs beside the search box */
  filters: number
  columns: SkeletonColumn[]
  /** The smaller heading and round controls used by the CCTV page */
  compact?: boolean
}) {
  const card = (key: number) => (
    <div key={key} className="rounded-2xl border border-[#e2e8f0] bg-white p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="skeleton h-3.5 w-24" />
          <div className="skeleton mt-4 h-8 w-14" />
        </div>
        <div className="skeleton h-10 w-10 !rounded-xl" />
      </div>
    </div>
  )
  const control = compact ? 'h-11 !rounded-full' : 'h-10 !rounded-xl'

  return (
    <div className={compact ? 'space-y-6' : 'space-y-8'} aria-busy="true" aria-label={`Loading ${title}`}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1
            className={
              compact
                ? 'text-[32px] font-semibold tracking-tight text-[#0f172a]'
                : 'font-serif text-[40px] font-semibold leading-none tracking-tight text-[#0f172a]'
            }
          >
            {title}
          </h1>
          <p className={compact ? 'mt-1 text-[14px] text-[#64748b]' : 'mt-3 max-w-xl text-[15px] text-[#64748b]'}>{description}</p>
        </div>
        {action ? <div className={`skeleton w-36 ${control}`} /> : null}
      </div>

      <div className={`grid gap-4 ${stats === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2 xl:grid-cols-4'}`}>
        {Array.from({ length: stats }).map((_, i) => card(i))}
      </div>
      {extraStats ? (
        <div className="grid gap-4 sm:grid-cols-2">{Array.from({ length: extraStats }).map((_, i) => card(i))}</div>
      ) : null}

      <div className="flex flex-col gap-3 rounded-2xl border border-[#e2e8f0] bg-white p-3 lg:flex-row lg:items-center">
        <div className={`skeleton min-w-0 lg:flex-1 ${control}`} />
        <div className="flex flex-wrap gap-2">
          {Array.from({ length: filters }).map((_, i) => (
            <div key={i} className={`skeleton w-[140px] ${control}`} />
          ))}
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-[#e2e8f0] bg-white">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="border-b border-[#e2e8f0] bg-[#F8FAFC] text-[12px] font-semibold uppercase tracking-[0.06em] text-[#64748b]">
              <tr>
                {columns.map((column) => (
                  <th key={column.label} className={`px-4 py-3 ${column.kind === 'actions' ? 'text-right' : ''}`}>
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <TableSkeletonRows columns={columns} />
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

/** One Camera Vision card: the video, its name and status, details and buttons */
export function SceneCardSkeleton({ label }: { label?: string }) {
  return (
    <article className="flex flex-col overflow-hidden rounded-2xl border border-[#e2e8f0] bg-white" aria-busy="true" aria-label="Loading video">
      <div className="skeleton relative flex aspect-video items-center justify-center !rounded-none">
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-white/70">
          <span className="ml-1 border-y-8 border-l-[13px] border-y-transparent border-l-[#c4c9d1]" />
        </div>
        {label ? <span className="absolute bottom-3 text-xs font-medium text-[#64748b]">{label}</span> : null}
      </div>
      <div className="space-y-3 p-4">
        <div className="flex items-center justify-between">
          <div className="skeleton h-4 w-32" />
          <div className="skeleton h-4 w-20 !rounded-full" />
        </div>
        <div className="skeleton h-3 w-52 max-w-full" />
        <div className="skeleton h-3 w-40" />
        <div className="flex gap-2 pt-2">
          <div className="skeleton h-8 w-28 !rounded-full" />
          <div className="skeleton h-8 w-16 !rounded-full" />
        </div>
      </div>
    </article>
  )
}

/** Rows with a picture and two lines, for side lists and feeds */
export function ListSkeleton({ rows = 4, picture = true }: { rows?: number; picture?: boolean }) {
  return (
    <div aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 px-4 py-3" style={{ opacity: 1 - i * 0.13 }}>
          {picture ? <div className="skeleton h-10 w-10 shrink-0 !rounded-full" /> : null}
          <div className="min-w-0 flex-1 space-y-2">
            <div className={`skeleton h-3.5 ${i % 2 ? 'w-1/2' : 'w-2/3'}`} />
            <div className="skeleton h-2.5 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  )
}

/** A video area that is still loading */
export function VideoBlockSkeleton({ className = '' }: { className?: string }) {
  return (
    <div className={`skeleton flex aspect-video w-full items-center justify-center !rounded-2xl ${className}`} aria-busy="true" aria-label="Loading video">
      <span className="h-14 w-14 rounded-full bg-white/40" />
    </div>
  )
}

/** A page made of a heading, a large area on the left and a list on the right */
export function SplitSkeleton({ video = true }: { video?: boolean }) {
  return (
    <div className="space-y-5" aria-busy="true" aria-label="Loading">
      <div className="space-y-3">
        <div className="skeleton h-9 w-56" />
        <div className="skeleton h-4 w-80 max-w-full" />
      </div>
      <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
        {video ? <VideoBlockSkeleton /> : <div className="skeleton h-80 !rounded-2xl" />}
        <div className="rounded-2xl border border-[#e2e8f0] bg-white py-2">
          <ListSkeleton rows={5} />
        </div>
      </div>
    </div>
  )
}
