export const THEME_KEY = 'somgov-theme'

/** Demo build is light only. Set to true to restore the saved or system dark-mode choice. */
export const DARK_MODE_ENABLED = false

/** Runs before the first paint so a dark-mode user never sees a white flash. */
export const THEME_SCRIPT = !DARK_MODE_ENABLED ? `try{document.documentElement.classList.remove('dark')}catch(e){}` : `try{var t=localStorage.getItem('${THEME_KEY}')||localStorage.getItem('somgov-console-theme')||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');if(t==='dark')document.documentElement.classList.add('dark')}catch(e){}`
