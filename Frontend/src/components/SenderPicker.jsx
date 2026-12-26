import { Send } from 'lucide-react'

// Asks which one account a batch goes out from, shown when Send is clicked.
const SenderPicker = ({ count, loading, accounts, selectedKey, error, onSelect, onCancel, onConfirm }) => (
  <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 backdrop-blur-sm">
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="sender-picker-title"
      className="mx-4 flex max-h-[85vh] w-full max-w-md flex-col gap-4 rounded-2xl bg-white p-6 shadow-2xl"
    >
      <div>
        <h2 id="sender-picker-title" className="text-lg font-extrabold text-slate-800">Send from</h2>
        <p className="mt-1 text-sm text-slate-500">
          Choose the account for {count} email{count === 1 ? '' : 's'}.
        </p>
      </div>

      {loading && <p className="text-sm text-slate-400">Loading accounts…</p>}
      {error && <p className="text-sm font-semibold text-red-500">{error}</p>}
      {!loading && !error && accounts.length === 0 && (
        <p className="text-sm font-semibold text-red-500">No sending accounts are configured on the server.</p>
      )}

      {accounts.length > 0 && (
        <div className="grid gap-2 overflow-y-auto">
          {accounts.map(({ key, name, address }) => (
            <label
              key={key}
              className={`flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-3 transition ${
                selectedKey === key ? 'border-[#1070BA] bg-[#eff8fe]' : 'border-slate-200 hover:border-[#1070BA]'
              }`}
            >
              <input
                type="radio"
                name="sender-account"
                checked={selectedKey === key}
                onChange={() => onSelect(key)}
                className="h-4 w-4 shrink-0 accent-[#1070BA]"
              />
              <span className="min-w-0">
                <span className="block truncate text-sm font-bold text-slate-700">{address}</span>
                <span className="block truncate text-xs text-slate-400">{name}</span>
              </span>
            </label>
          ))}
        </div>
      )}

      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-bold text-slate-600 transition hover:bg-slate-50"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={!selectedKey}
          onClick={onConfirm}
          className="flex items-center gap-2 rounded-xl bg-[#1070BA] px-6 py-2.5 text-sm font-bold text-white transition hover:bg-[#0c609f] disabled:cursor-not-allowed disabled:bg-[#e9eff3] disabled:text-[#94a5b2]"
        >
          Send
          <Send className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  </div>
)

export default SenderPicker
