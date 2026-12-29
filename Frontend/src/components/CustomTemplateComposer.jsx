import { Fragment, useRef } from 'react'
import { Bold, Building2, RotateCcw, UserRound } from 'lucide-react'
import { CUSTOM_COMPANY_PLACEHOLDER, CUSTOM_NAME_PLACEHOLDER, DEFAULT_CUSTOM_SUBJECT, normalizeBold } from '../config/Xlsx'

const BOLD_MARK = '**'

// Wraps the selection in **...** (each line on its own, since bold can't span lines in the sent email),
// or removes the marks when the selection is already bold. With no selection, inserts **** with the cursor inside.
const toggleBold = (value, start, end) => {
  const before = value.slice(0, start)
  const selected = value.slice(start, end)
  const after = value.slice(end)

  if (!selected) {
    const next = `${before}${BOLD_MARK}${BOLD_MARK}${after}`
    return { value: next, start: start + 2, end: start + 2 }
  }
  // Already bold: marks just outside the selection, or included in it.
  if (before.endsWith(BOLD_MARK) && after.startsWith(BOLD_MARK)) {
    const next = `${before.slice(0, -2)}${selected}${after.slice(2)}`
    return { value: next, start: start - 2, end: end - 2 }
  }
  if (selected.length > 4 && selected.startsWith(BOLD_MARK) && selected.endsWith(BOLD_MARK)) {
    const inner = selected.slice(2, -2)
    return { value: `${before}${inner}${after}`, start, end: start + inner.length }
  }
  const wrapped = selected
    .split('\n')
    .map((line) => {
      const trimmed = line.trim()
      if (!trimmed) return line
      const lead = line.slice(0, line.indexOf(trimmed))
      const trail = line.slice(lead.length + trimmed.length)
      return `${lead}${BOLD_MARK}${trimmed}${BOLD_MARK}${trail}`
    })
    .join('\n')
  return { value: `${before}${wrapped}${after}`, start, end: start + wrapped.length }
}

const insertAt = (value, start, end, text) => ({
  value: `${value.slice(0, start)}${text}${value.slice(end)}`,
  start: start + text.length,
  end: start + text.length,
})

// Preview: **...** and *...* shown bold, [Company Name] and [Name] highlighted, line breaks kept.
const PLACEHOLDER_SPLIT = /(\[\s*(?:company\s*)?name\s*\])/i
const renderPreviewLine = (line) =>
  normalizeBold(line).split(/(\*\*[^*\n]+\*\*)/g).map((part, index) => {
    const isBold = /^\*\*[^*\n]+\*\*$/.test(part)
    const text = isBold ? part.slice(2, -2) : part
    const pieces = text.split(PLACEHOLDER_SPLIT).map((piece, i) =>
      PLACEHOLDER_SPLIT.test(piece) ? (
        <span key={i} className="rounded bg-[#eaf5fc] px-1 text-[#1070BA]">{piece}</span>
      ) : (
        <Fragment key={i}>{piece}</Fragment>
      )
    )
    return isBold ? <strong key={index}>{pieces}</strong> : <Fragment key={index}>{pieces}</Fragment>
  })

const ToolbarButton = ({ onClick, title, children }) => (
  <button
    type="button"
    title={title}
    // Keeps the textarea's selection while clicking.
    onMouseDown={(event) => event.preventDefault()}
    onClick={onClick}
    className="flex h-8 items-center gap-1.5 rounded-lg border border-[#d6e6f1] bg-white px-2.5 text-[12px] font-bold text-[#476072] transition hover:border-[#1070BA] hover:text-[#1070BA]"
  >
    {children}
  </button>
)

const fieldClass =
  'w-full rounded-xl border border-[#d6e6f1] bg-white px-4 text-[13px] text-[#102a43] outline-none transition placeholder:text-[#a3b3c0] focus:border-[#1070BA] focus:shadow-[0_0_0_3px_rgba(16,112,186,0.12)]'

// Subject + body editor for the Custom template. [Company Name] and [Name] are filled from each row of the sheet.
const CustomTemplateComposer = ({ subject, body, onSubjectChange, onBodyChange }) => {
  const bodyRef = useRef(null)
  const subjectRef = useRef(null)

  // Applies an edit to the body and puts the selection back where it belongs.
  const editBody = (edit) => {
    const textarea = bodyRef.current
    if (!textarea) return
    const result = edit(body, textarea.selectionStart, textarea.selectionEnd)
    onBodyChange(result.value)
    requestAnimationFrame(() => {
      textarea.focus()
      textarea.setSelectionRange(result.start, result.end)
    })
  }

  const insertIntoSubject = (placeholder) => {
    const input = subjectRef.current
    const start = input?.selectionStart ?? subject.length
    const end = input?.selectionEnd ?? subject.length
    const result = insertAt(subject, start, end, placeholder)
    onSubjectChange(result.value)
    requestAnimationFrame(() => {
      input?.focus()
      input?.setSelectionRange(result.start, result.end)
    })
  }

  const handleBodyKeyDown = (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'b') {
      event.preventDefault()
      editBody(toggleBold)
    }
  }

  return (
    <div className="mt-5 grid gap-4">
      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <label htmlFor="custom-subject" className="text-[11px] font-extrabold tracking-[0.08em] text-[#7c8e9e]">SUBJECT</label>
          <div className="flex gap-1.5">
            <ToolbarButton onClick={() => insertIntoSubject(CUSTOM_COMPANY_PLACEHOLDER)} title="Insert the company name from the sheet">
              <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
              Company Name
            </ToolbarButton>
            <ToolbarButton onClick={() => insertIntoSubject(CUSTOM_NAME_PLACEHOLDER)} title="Insert the person's first name from the sheet">
              <UserRound className="h-3.5 w-3.5" aria-hidden="true" />
              Name
            </ToolbarButton>
            {subject !== DEFAULT_CUSTOM_SUBJECT && (
              <ToolbarButton onClick={() => onSubjectChange(DEFAULT_CUSTOM_SUBJECT)} title={`Reset to "${DEFAULT_CUSTOM_SUBJECT}"`}>
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Default
              </ToolbarButton>
            )}
          </div>
        </div>
        <input
          id="custom-subject"
          ref={subjectRef}
          type="text"
          value={subject}
          onChange={(event) => onSubjectChange(event.target.value)}
          placeholder={DEFAULT_CUSTOM_SUBJECT}
          className={`${fieldClass} h-11`}
        />
        <p className="mt-1 text-[11px] text-[#7c8e9e]">
          <strong>{CUSTOM_COMPANY_PLACEHOLDER}</strong> is replaced with each row's company name and{' '}
          <strong>{CUSTOM_NAME_PLACEHOLDER}</strong> with the person's first name ("Sir/Madam" if the sheet has none). A <strong>Subject</strong> column in the sheet overrides this for that row.
        </p>
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <label htmlFor="custom-body" className="text-[11px] font-extrabold tracking-[0.08em] text-[#7c8e9e]">EMAIL BODY</label>
          <div className="flex gap-1.5">
            <ToolbarButton onClick={() => editBody(toggleBold)} title="Bold the selected text (Ctrl+B)">
              <Bold className="h-3.5 w-3.5" strokeWidth={2.6} aria-hidden="true" />
              Bold
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editBody((value, start, end) => insertAt(value, start, end, CUSTOM_COMPANY_PLACEHOLDER))}
              title="Insert the company name from the sheet"
            >
              <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
              Company Name
            </ToolbarButton>
            <ToolbarButton onClick={() => editBody((value, start, end) => insertAt(value, start, end, CUSTOM_NAME_PLACEHOLDER))} title="Insert the person's first name from the sheet">
              <UserRound className="h-3.5 w-3.5" aria-hidden="true" />
              Name
            </ToolbarButton>
          </div>
        </div>
        <textarea
          id="custom-body"
          ref={bodyRef}
          rows={12}
          value={body}
          onChange={(event) => onBodyChange(event.target.value)}
          onKeyDown={handleBodyKeyDown}
          placeholder={'Dear [Name],\n\nWrite your email here. Select text and press Bold (or Ctrl+B) to make it bold.\n\nBest regards,\n…'}
          className={`${fieldClass} resize-y py-3 leading-relaxed`}
        />
        <p className="mt-1 text-[11px] text-[#7c8e9e]">Text pasted from WhatsApp keeps its *bold*. Saved on this browser until you change it. The email is sent as written, with the names filled in.</p>
      </div>

      {body.trim() && (
        <div>
          <span className="mb-2 block text-[11px] font-extrabold tracking-[0.08em] text-[#7c8e9e]">PREVIEW</span>
          <div className="max-h-[260px] overflow-y-auto rounded-xl border border-[#e3edf4] bg-[#f7fbfe] px-4 py-3 text-[13px] leading-relaxed text-[#102a43]">
            {body.split('\n').map((line, index) => (
              <div key={index} className="min-h-[1.4em] whitespace-pre-wrap break-words">
                {renderPreviewLine(line)}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

export default CustomTemplateComposer
