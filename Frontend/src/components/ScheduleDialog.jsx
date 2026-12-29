import { useEffect, useState } from 'react'
import { CalendarClock } from 'lucide-react'
import { fetchSchedule } from '../config/api'

// A Date as the "YYYY-MM-DDTHH:mm" local time a datetime-local input uses.
const toInputValue = (date) => new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)

// Asks when a Custom Scheduling batch goes out, and from which account.
const ScheduleDialog = ({ count, saving, error, onCancel, onConfirm }) => {
  const [when, setWhen] = useState(() => toInputValue(new Date(Date.now() + 60 * 60 * 1000)))
  const [asReply, setAsReply] = useState(false)
  const [timeError, setTimeError] = useState(null)
  const [senders, setSenders] = useState(null)
  const [sender, setSender] = useState('')
  const [loadError, setLoadError] = useState(null)
  const message = timeError ?? error ?? loadError

  useEffect(() => {
    let active = true
    fetchSchedule()
      .then((data) => {
        if (!active) return
        setSenders(data.senders)
        // Their own Gmail is the obvious choice; otherwise they pick one.
        setSender(data.senders.find(({ key }) => key === 'own')?.key ?? '')
      })
      .catch((err) => active && setLoadError(err.code === 'SIGN_IN_REQUIRED' ? 'You are signed out. Go to Home and sign in to Custom Scheduling first.' : err.message))
    return () => {
      active = false
    }
  }, [])

  const handleSubmit = (event) => {
    event.preventDefault()
    const sendAt = new Date(when)
    if (!(sendAt.getTime() > Date.now())) {
      setTimeError('Choose a time in the future.')
      return
    }
    setTimeError(null)
    onConfirm({ sender, sendAt, asReply })
  }

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 backdrop-blur-sm">
      <form
        onSubmit={handleSubmit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="schedule-dialog-title"
        className="mx-4 flex w-full max-w-md flex-col gap-4 rounded-2xl bg-white p-6 shadow-2xl"
      >
        <div>
          <h2 id="schedule-dialog-title" className="text-lg font-extrabold text-slate-800">Schedule emails</h2>
          <p className="mt-1 text-sm text-slate-500">
            {count} email{count === 1 ? '' : 's'}, sent 3 seconds apart.
          </p>
        </div>

        <label className="text-sm font-bold text-slate-700">
          Send from
          <select
            required
            value={sender}
            onChange={(event) => setSender(event.target.value)}
            className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal text-slate-700 outline-none focus:border-[#1070BA]"
          >
            <option value="" disabled>{senders || loadError ? 'Choose an account' : 'Loading accounts…'}</option>
            {senders?.map(({ key, name, address }) => (
              <option key={key} value={key}>{address} · {name}</option>
            ))}
          </select>
        </label>

        <label className="text-sm font-bold text-slate-700">
          Date and time
          <input
            type="datetime-local"
            required
            value={when}
            min={toInputValue(new Date())}
            onChange={(event) => { setWhen(event.target.value); setTimeError(null) }}
            className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm font-normal text-slate-700 outline-none focus:border-[#1070BA]"
          />
        </label>

        <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 px-4 py-3">
          <input type="checkbox" checked={asReply} onChange={(event) => setAsReply(event.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-[#1070BA]" />
          <span>
            <span className="block text-sm font-bold text-slate-700">Send as a follow-up</span>
            <span className="block text-xs text-slate-500">
              Replies in the thread of the last email this account sent to each person, keeping that thread's subject. Anyone it hasn't emailed before gets a new email.
            </span>
          </span>
        </label>

        {message && <p role="alert" className="text-sm font-semibold text-red-500">{message}</p>}

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onCancel} disabled={saving} className="rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-bold text-slate-600 transition hover:bg-slate-50 disabled:opacity-60">
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving || !sender}
            className="flex items-center gap-2 rounded-xl bg-[#1070BA] px-6 py-2.5 text-sm font-bold text-white transition hover:bg-[#0c609f] disabled:cursor-not-allowed disabled:bg-[#e9eff3] disabled:text-[#94a5b2]"
          >
            {saving ? 'Scheduling…' : 'Schedule'}
            <CalendarClock className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </form>
    </div>
  )
}

export default ScheduleDialog
