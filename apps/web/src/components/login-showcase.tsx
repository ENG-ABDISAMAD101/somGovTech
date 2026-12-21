'use client'

import { Bus, CarFront, FileSearch, MessageCircle, ScanEye, Truck, Wallet } from 'lucide-react'

const SECTORS = [
  { icon: Wallet, title: 'Smart Tax & Vehicle Management', note: 'Registry, licences and tax status', tint: 'currentColor' },
  { icon: FileSearch, title: 'Government Document Intelligence', note: 'Answers from official records', tint: 'currentColor' },
  { icon: ScanEye, title: 'AI Smart Traffic Management', note: 'Vehicle detection on recorded cameras', tint: 'currentColor' },
  { icon: MessageCircle, title: 'AI Government WhatsApp Assistant', note: 'Citizen questions on WhatsApp', tint: 'currentColor' },
]

/** Vehicles that drive along the road: icon, colour, seconds per crossing, start delay. */
const TRAFFIC = [
  { icon: CarFront, tint: 'currentColor', duration: 12, delay: 0 },
  { icon: Bus, tint: 'currentColor', duration: 12, delay: -4 },
  { icon: Truck, tint: 'currentColor', duration: 12, delay: -8 },
]

export function LoginShowcase({ dark }: { dark: boolean }) {
  // Same background, text and line colours as the form beside it.
  const muted = dark ? 'text-[#a3a3a3]' : 'text-[#6b7280]'
  const line = dark ? 'border-white/10' : 'border-black/10'
  return (
    <section
      className={`hidden overflow-hidden border-r lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col ${line} ${
        dark ? 'bg-[#000000] text-white' : 'bg-white text-[#0a0a0a]'
      }`}
    >
      <style>{`
        @keyframes somgov-drive { from { left: -64px } to { left: 100% } }
        @keyframes somgov-lane { to { background-position-x: 64px } }
        @keyframes somgov-rise { from { opacity: 0; transform: translateY(14px) } to { opacity: 1; transform: none } }
        @media (prefers-reduced-motion: reduce) { .somgov-motion { animation: none !important } }
      `}</style>

      <div className="flex flex-1 flex-col justify-between gap-4 px-10 py-6 xl:px-16 [@media(min-height:760px)]:py-12">
        <div className="flex items-baseline gap-3">
          <span className="text-xl font-bold tracking-tight">SOMGOV</span>
        </div>

        <div>
          <h2 className="text-4xl font-bold leading-[1.1] tracking-tight [@media(min-height:760px)]:text-5xl">
            One government.
            <br />
            <span className={muted}>One intelligent platform.</span>
          </h2>

          <ul className={`mt-6 border-t [@media(min-height:760px)]:mt-12 ${line}`}>
            {SECTORS.map(({ icon: Icon, title, note, tint }, i) => (
              <li
                key={title}
                className={`somgov-motion group flex items-center gap-5 border-b py-3 [@media(min-height:760px)]:py-6 ${line}`}
                style={{ animation: `somgov-rise 0.5s ${0.1 * i}s both` }}
              >
                <Icon
                  className="h-9 w-9 shrink-0 transition-transform group-hover:scale-110 [@media(min-height:760px)]:h-12 [@media(min-height:760px)]:w-12"
                  style={{ color: tint, filter: dark ? undefined : 'brightness(0.75) saturate(1.2)' }}
                  strokeWidth={1.4}
                  aria-hidden
                />
                <span className="min-w-0">
                  <span className="block text-lg font-semibold leading-snug tracking-tight [@media(min-height:760px)]:text-xl">
                    {title}
                  </span>
                  <span className={`hidden text-[15px] [@media(min-height:640px)]:block ${muted}`}>{note}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {/* Decorative animation, not a camera feed. */}
      <div aria-hidden className={`relative h-20 shrink-0 border-t ${line} ${dark ? 'bg-[#0d0d0d]' : 'bg-[#f8fafc]'}`}>
        <div
          className="somgov-motion absolute inset-x-0 bottom-3 h-[3px] opacity-30"
          style={{
            backgroundImage: `linear-gradient(90deg, ${dark ? '#fff' : '#0a0a0a'} 50%, transparent 50%)`,
            backgroundSize: '64px 3px',
            animation: 'somgov-lane 1.1s linear infinite',
          }}
        />
        {TRAFFIC.map(({ icon: Icon, tint, duration, delay }) => (
          <span
            key={delay}
            className="somgov-motion absolute top-3"
            style={{ color: tint, animation: `somgov-drive ${duration}s ${delay}s linear infinite` }}
          >
            <Icon className="h-12 w-12" strokeWidth={1.4} />
          </span>
        ))}
      </div>
    </section>
  )
}
