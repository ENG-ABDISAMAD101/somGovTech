export const THEME_KEY = 'somgov-theme'

/** Runs before the first paint so a dark-mode user never sees a white flash. */
export const THEME_SCRIPT = `try{var t=localStorage.getItem('${THEME_KEY}')||localStorage.getItem('somgov-console-theme')||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');if(t==='dark')document.documentElement.classList.add('dark')}catch(e){}`
