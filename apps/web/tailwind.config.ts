import type { Config } from 'tailwindcss'

const config: Config = {
  content: ['./src/**/*.{ts,tsx}', '../../packages/ui/src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: '#071018',
        panel: '#0d1b22',
        lagoon: '#3ee0c2',
        gold: '#e2b15a',
        foam: '#e8f4f1',
        mist: '#8aa39c',
        paper: '#f4f1ea',
        pine: '#14241f',
        tide: '#0e7c6b',
      },
      fontFamily: {
        sans: ['var(--font-outfit)', 'ui-sans-serif', 'system-ui'],
        serif: ['var(--font-fraunces)', 'ui-serif', 'Georgia'],
      },
      boxShadow: { card: '0 20px 50px rgba(0,0,0,0.28)' },
    },
  },
  plugins: [],
}

export default config
