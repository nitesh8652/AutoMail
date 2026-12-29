import { useState } from 'react'
import { CheckCircle2, UserPlus } from 'lucide-react'
import { createScheduleUser } from '../config/api'

const FIELDS = [
  { key: 'name', label: 'Name', type: 'text', required: true, autoComplete: 'off', maxLength: 255 },
  { key: 'email', label: 'Email ID', type: 'email', required: true, autoComplete: 'off' },
  { key: 'password', label: 'Password', type: 'password', required: true, autoComplete: 'new-password', minLength: 8, hint: 'At least 8 characters. Used to sign in to Custom Scheduling.' },
  { key: 'gmailPassword', label: 'Google app password (optional)', type: 'password', autoComplete: 'off', hint: "Only needed to send from this person's own Gmail. It can be added later." },
  { key: 'adminPassword', label: 'Admin password', type: 'password', required: true, autoComplete: 'off' },
]
const EMPTY = Object.fromEntries(FIELDS.map(({ key }) => [key, '']))

// Creates a Custom Scheduling user. The server checks the admin password.
const CreateUserModal = ({ onClose }) => {
  const [form, setForm] = useState(EMPTY)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const [created, setCreated] = useState(null)

  const handleSubmit = async (event) => {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      setCreated(await createScheduleUser(form))
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 backdrop-blur-sm">
      <div role="dialog" aria-modal="true" aria-labelledby="create-user-title" className="mx-4 max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl">
        {created ? (
          <div className="flex flex-col items-center gap-3 text-center">
            <CheckCircle2 className="h-12 w-12 text-green-500" strokeWidth={1.8} aria-hidden="true" />
            <h2 id="create-user-title" className="text-lg font-extrabold text-slate-800">User created</h2>
            <p className="text-sm text-slate-500">
              <strong>{created.email}</strong> can now sign in under Custom Scheduling.
            </p>
            <button type="button" onClick={onClose} className="mt-2 rounded-xl bg-[#1070BA] px-8 py-2.5 text-sm font-bold text-white transition hover:bg-[#0c609f]">OK</button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            <h2 id="create-user-title" className="text-lg font-extrabold text-slate-800">Create user</h2>
            {FIELDS.map(({ key, label, hint, ...input }) => (
              <div key={key}>
                <label htmlFor={`create-user-${key}`} className="text-sm font-bold text-slate-700">{label}</label>
                <input
                  id={`create-user-${key}`}
                  value={form[key]}
                  onChange={(event) => setForm((prev) => ({ ...prev, [key]: event.target.value }))}
                  className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-700 outline-none focus:border-[#1070BA]"
                  {...input}
                />
                {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
              </div>
            ))}
            {error && <p role="alert" className="text-sm font-semibold text-red-500">{error}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={onClose} disabled={saving} className="rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-bold text-slate-600 transition hover:bg-slate-50 disabled:opacity-60">Cancel</button>
              <button type="submit" disabled={saving} className="flex items-center gap-2 rounded-xl bg-[#1070BA] px-6 py-2.5 text-sm font-bold text-white transition hover:bg-[#0c609f] disabled:bg-[#e9eff3] disabled:text-[#94a5b2]">
                {saving ? 'Creating…' : 'Create user'}
                <UserPlus className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}

export default CreateUserModal
