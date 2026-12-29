import { safeSetItem } from './storage'

// Who is signed in to Custom Scheduling on this browser: { token, email, name }. The password is never kept here.
const SESSION_KEY = 'scheduleSession'

export const loadScheduleSession = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(SESSION_KEY))
    return saved?.token ? saved : null
  } catch {
    return null
  }
}

export const saveScheduleSession = (session) => safeSetItem(SESSION_KEY, session)

export const clearScheduleSession = () => localStorage.removeItem(SESSION_KEY)
