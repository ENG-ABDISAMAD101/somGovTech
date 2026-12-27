import Link from 'next/link'

/**
 * Public landing. The public traffic map, routing and citizen assistant that used to live here
 * are archived (archive/traffic-simulation, archive/government-ai). This page only points to sign-in.
 */
export default function PublicHome() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#F8FAFC] px-6">
      <div className="w-full max-w-md rounded-2xl border border-[#E5E7EB] bg-white p-8 text-center shadow-sm">
        <h1 className="text-xl font-semibold text-[#111827]">SOMGOV vehicle registry</h1>
        <p className="mt-3 text-sm text-[#4B5563]">
          Vehicle registration and tax verification proof of concept. Authorized staff only. Records are fictional test data.
        </p>
        <Link
          href="/login"
          className="mt-6 inline-flex items-center justify-center rounded-xl bg-[#111827] px-5 py-2.5 text-sm font-medium text-white"
        >
          Sign in
        </Link>
      </div>
    </main>
  )
}
