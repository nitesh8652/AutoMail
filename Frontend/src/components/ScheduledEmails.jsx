import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CalendarClock, LogOut, Mail, StopCircle } from 'lucide-react'
import { cancelScheduledBatch, connectScheduleGmail, fetchSchedule, signOutOfSchedule } from '../config/api'
import { clearScheduleSession } from '../config/scheduleSession'

const POLL_MS = 15000

const formatTime = (value) => new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })

const statusOf = ({ pending, sent, failed, cancelled }) => {
  if (pending > 0) return sent + failed > 0 ? { label: 'Sending', className: 'bg-amber-100 text-amber-700' } : { label: 'Scheduled', className: 'bg-sky-100 text-sky-700' }
  if (cancelled > 0) return { label: 'Cancelled', className: 'bg-slate-100 text-slate-600' }
  return failed > 0 ? { label: 'Finished with errors', className: 'bg-red-100 text-red-600' } : { label: 'Sent', className: 'bg-green-100 text-green-700' }
}

const buttonClass =
  'flex items-center gap-2 rounded-xl border bg-white px-4 py-2.5 text-[13px] font-bold transition disabled:opacity-60'

// The signed-in person's own batches; nobody else's are ever returned by the server.
const ScheduledEmails = ({ onSignedOut }) => {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  // The app password being typed to connect their own Gmail; null when that form is closed.
  const [gmailPassword, setGmailPassword] = useState(null)

  const handleError = useCallback((err) => {
    if (err.code === 'SIGN_IN_REQUIRED') onSignedOut()
    else setError(err.message)
  }, [onSignedOut])

  const load = useCallback(async () => {
    try {
      const next = await fetchSchedule()
      setData(next)
      setError(null)
    } catch (err) {
      handleError(err)
    }
  }, [handleError])

  useEffect(() => {
    load()
    const timer = setInterval(() => document.visibilityState === 'visible' && load(), POLL_MS)
    return () => clearInterval(timer)
  }, [load])

  const run = async (action, after) => {
    setBusy(true)
    try {
      await action()
      await after()
    } catch (err) {
      handleError(err)
    } finally {
      setBusy(false)
    }
  }
  const leave = () => {
    clearScheduleSession()
    onSignedOut()
  }

  const batches = data?.batches ?? []
  const gmailError = data?.user.gmailError

  return (
    <section className="relative z-10 mx-auto w-[calc(100%-2rem)] max-w-[1180px] pb-[70px] sm:w-[calc(100%-3rem)] sm:pb-[90px]">
      <div className="rounded-[18px] border border-[#e3edf4] bg-white/95 p-[22px] shadow-[0_24px_70px_rgba(22,65,96,0.12)] sm:rounded-[22px] sm:p-8">
        <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
          <div>
            <span className="mb-[5px] block text-[10px] font-extrabold tracking-[0.13em] text-[#1070BA]">CUSTOM SCHEDULING</span>
            <h2 className="font-heading text-[22px] font-bold tracking-[-0.02em] text-[#102a43]">Your scheduled emails</h2>
            {data && (
              <p className="mt-1 text-[13px] text-[#7c8e9e]">
                Signed in as <strong className="text-[#102a43]">{data.user.name} &lt;{data.user.email}&gt;</strong>. Schedules keep running after you sign out.
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => run(signOutOfSchedule, leave)} className={`${buttonClass} border-[#d3e4f0] text-[#1070BA] hover:bg-[#eff8fe]`}>
              <LogOut className="h-4 w-4" aria-hidden="true" /> Sign out
            </button>
            {data && (
              <button type="button" disabled={busy} onClick={() => setGmailPassword('')} className={`${buttonClass} border-[#d3e4f0] text-[#1070BA] hover:bg-[#eff8fe]`}>
                <Mail className="h-4 w-4" aria-hidden="true" /> {data.user.gmailConnected ? 'Update my Gmail' : 'Connect my Gmail'}
              </button>
            )}
          </div>
        </div>

        {gmailPassword !== null && (
          <form
            onSubmit={(event) => {
              event.preventDefault()
              run(() => connectScheduleGmail(gmailPassword), () => { setGmailPassword(null); return load() })
            }}
            className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-[#d3e4f0] bg-[#f7fbfe] px-3 py-3 text-[13px] text-[#476072]"
          >
            <label htmlFor="connect-gmail" className="w-full">
              Google app password for <strong>{data?.user.email}</strong>, to send from your own address (
              <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer" className="font-bold text-[#1070BA] underline">create one</a>)
            </label>
            <input id="connect-gmail" type="password" required autoComplete="off" value={gmailPassword} onChange={(event) => setGmailPassword(event.target.value)} className="h-9 min-w-0 flex-1 rounded-lg border border-[#d6e6f1] bg-white px-3 outline-none focus:border-[#1070BA]" />
            <button type="submit" disabled={busy} className="h-9 rounded-lg bg-[#1070BA] px-4 font-bold text-white disabled:opacity-60">{busy ? 'Checking…' : 'Connect'}</button>
            <button type="button" disabled={busy} onClick={() => setGmailPassword(null)} className="h-9 rounded-lg border border-[#d3e4f0] bg-white px-4 font-bold">Cancel</button>
          </form>
        )}

        {(error || gmailError) && (
          <div role="alert" className="mb-3 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-600">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1">{error || gmailError}</span>
          </div>
        )}

        {batches.length === 0 ? (
          <p className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-[#c8e0f1] bg-[#f7fbfe] py-8 text-[13px] text-[#7c8e9e]">
            <CalendarClock className="h-4 w-4" aria-hidden="true" />
            {data ? 'Nothing scheduled yet. Upload a file above, review the emails, then pick a time.' : error ? 'Could not load your schedule.' : 'Loading…'}
          </p>
        ) : (
          <div className="max-h-[420px] overflow-auto rounded-xl border border-[#e3edf4]">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead className="sticky top-0 bg-[#eaf5fc]">
                <tr>
                  {['Send time', 'Subject', 'Emails', 'Sent', 'Failed', 'Status', ''].map((heading) => (
                    <th key={heading} className="whitespace-nowrap px-3 py-2.5 font-extrabold text-[#1070BA]">{heading}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {batches.map((batch) => {
                  const status = statusOf(batch)
                  return (
                    <tr key={batch.id} className="border-t border-[#e3edf4] align-top text-[#476072]">
                      <td className="whitespace-nowrap px-3 py-2 font-semibold text-[#102a43]">{formatTime(batch.sendAt)}</td>
                      <td className="px-3 py-2">
                        {batch.subject}
                        <div className="text-[12px] text-[#7c8e9e]">from {batch.from}{batch.asReply && ' · as a follow-up'}</div>
                      </td>
                      <td className="px-3 py-2">{batch.total}</td>
                      <td className="px-3 py-2">{batch.sent}</td>
                      <td className="px-3 py-2">{batch.failed}</td>
                      <td className="px-3 py-2">
                        <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-[0.04em] ${status.className}`}>{status.label}</span>
                        {batch.error && <div className="mt-1 max-w-[260px] break-words text-[11px] text-red-500">{batch.error}</div>}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {batch.pending > 0 && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => run(() => cancelScheduledBatch(batch.id), load)}
                            className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-white px-2.5 py-1 text-[12px] font-bold text-red-600 transition hover:bg-red-50 disabled:opacity-60"
                          >
                            <StopCircle className="h-3.5 w-3.5" aria-hidden="true" /> Cancel
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  )
}

export default ScheduledEmails
