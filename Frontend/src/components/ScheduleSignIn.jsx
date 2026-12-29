import { useState } from 'react'
import { LogIn } from 'lucide-react'
import { signInToSchedule } from '../config/api'
import { saveScheduleSession } from '../config/scheduleSession'

const fieldClass =
  'h-11 w-full rounded-xl border border-[#d6e6f1] bg-white px-4 text-[13px] text-[#102a43] outline-none transition placeholder:text-[#a3b3c0] focus:border-[#1070BA] focus:shadow-[0_0_0_3px_rgba(16,112,186,0.12)]'
const labelClass = 'mb-2 block text-[11px] font-extrabold tracking-[0.08em] text-[#7c8e9e]'

// Users are made with "Create user" in the navbar. Everyone's schedule stays on their own user.
const ScheduleSignIn = ({ onSignedIn }) => {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)

  const handleSubmit = async (event) => {
    event.preventDefault()
    if (loading) return
    setLoading(true)
    setError(null)
    try {
      const session = await signInToSchedule({ email, password })
      saveScheduleSession(session)
      onSignedIn(session)
    } catch (err) {
      setError(err.message)
      setLoading(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} className="grid gap-4">
      <p className="text-[13px] leading-relaxed text-[#617487]">
        Sign in with your own user, so your schedule stays separate from everyone else's. No user yet? Click <strong>Create user</strong> at the top.
      </p>
      <div>
        <label htmlFor="schedule-email" className={labelClass}>EMAIL ID</label>
        <input id="schedule-email" type="email" required autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@company.com" className={fieldClass} />
      </div>
      <div>
        <label htmlFor="schedule-password" className={labelClass}>PASSWORD</label>
        <input id="schedule-password" type="password" required autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Your password" className={fieldClass} />
      </div>
      {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-600">{error}</p>}
      <button
        type="submit"
        disabled={loading}
        className="flex h-[52px] w-full items-center justify-center gap-2.5 rounded-xl bg-[#1070BA] font-bold text-white shadow-[0_10px_22px_rgba(16,112,186,0.22)] transition hover:-translate-y-px hover:bg-[#0c609f] disabled:cursor-not-allowed disabled:bg-[#e9eff3] disabled:text-[#94a5b2] disabled:shadow-none disabled:hover:translate-y-0"
      >
        {loading ? 'Signing in…' : 'Sign in'}
        <LogIn className="w-[18px]" aria-hidden="true" />
      </button>
    </form>
  )
}

export default ScheduleSignIn
