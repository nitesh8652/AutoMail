import { useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { AlertTriangle, ChevronRight, Database, LockKeyhole, Upload } from 'lucide-react'
import { DEFAULT_CUSTOM_SUBJECT, extractCustomFromFile, extractDcAdvisorsFromFile, extractHousingFromFile, extractMplFromFile, extractNbfcFromFile, extractRealEstateFromFile, extractWarehouseFromFile, listSheetNames, readIntelligenceFiles } from '../../config/Xlsx'
import { uploadIntelligenceData } from '../../config/api'
import { LAST_SCAN_STORAGE_KEY, safeSetItem } from '../../config/storage'
import { MODES, useMode } from '../../config/mode'
import NbfcFollowUp from '../NbfcFollowUp'
import WarehouseFollowUps from '../WarehouseFollowUps'
import SheetGuide from '../SheetGuide'
import CustomTemplateComposer from '../CustomTemplateComposer'
import ScheduleSignIn from '../ScheduleSignIn'
import ScheduledEmails from '../ScheduledEmails'
import { loadScheduleSession } from '../../config/scheduleSession'
import { MiLoaderOverlay } from '../MiLoader'

const INTELLIGENCE_FILES = [
  { key: 'contacts', label: 'Email file', hint: 'Company Name, Director Name, Director Email' },
  { key: 'values', label: 'Value file', hint: 'Name, Enquiry Amount, Facility Name' },
]

const FileSlot = ({ label, hint, file, onSelect }) => {
  const inputRef = useRef(null)
  const [dragging, setDragging] = useState(false)

  return (
    <>
      <button
        className={`flex min-h-[100px] w-full cursor-pointer flex-col items-center justify-center rounded-2xl border-[1.5px] border-dashed px-3.5 py-4 text-center transition duration-200 ${dragging ? '-translate-y-0.5 border-[#1070BA] bg-[#eff8fe]' : 'border-[#afd2e9] bg-[#f7fbfe] hover:-translate-y-0.5 hover:border-[#1070BA] hover:bg-[#eff8fe]'}`}
        type="button"
        onClick={() => inputRef.current?.click()}
        onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => { event.preventDefault(); setDragging(false); onSelect(event.dataTransfer.files[0]) }}
      >
        <span className="mb-1 flex items-center gap-2 text-[13px] font-extrabold text-[#102a43]">
          <Upload className="w-4 text-[#1070BA]" strokeWidth={1.8} aria-hidden="true" />
          {label}
        </span>
        {file ? (
          <strong className="max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-[13px] text-[#1070BA]">{file.name}</strong>
        ) : (
          <span className="text-[11px] text-[#7c8e9e]">{hint}</span>
        )}
      </button>
      <input ref={inputRef} className="sr-only" type="file" accept=".xlsx,.xls,.csv" onChange={(event) => { onSelect(event.target.files[0]); event.target.value = '' }} />
    </>
  )
}

// The Custom template's subject and body, kept on this browser until changed.
const CUSTOM_SUBJECT_KEY = 'customTemplateSubject'
const CUSTOM_BODY_KEY = 'customTemplateBody'
const readSavedText = (key, fallback = '') => {
  try {
    const saved = JSON.parse(localStorage.getItem(key))
    return typeof saved === 'string' ? saved : fallback
  } catch {
    return fallback
  }
}

// Custom and Custom Scheduling each keep their own subject and body; Custom Scheduling keeps one per signed-in user.
const SCHEDULE_KEYS = { subject: 'customScheduleSubject', body: 'customScheduleBody' }
const templateKeys = (mode, session) => {
  if (mode !== 'customSchedule') return { subject: CUSTOM_SUBJECT_KEY, body: CUSTOM_BODY_KEY }
  const user = session?.email?.trim().toLowerCase()
  return user ? { subject: `${SCHEDULE_KEYS.subject}:${user}`, body: `${SCHEDULE_KEYS.body}:${user}` } : SCHEDULE_KEYS
}
const readSavedTemplate = (mode, session) => {
  const keys = templateKeys(mode, session)
  if (keys.body.startsWith(`${SCHEDULE_KEYS.body}:`)) {
    // Text saved before each user had their own goes to the first user who signs in.
    for (const field of ['subject', 'body']) {
      const shared = readSavedText(SCHEDULE_KEYS[field], null)
      if (shared === null) continue
      if (readSavedText(keys[field], null) !== null || safeSetItem(keys[field], shared)) localStorage.removeItem(SCHEDULE_KEYS[field])
    }
  }
  return { subject: readSavedText(keys.subject, DEFAULT_CUSTOM_SUBJECT), body: readSavedText(keys.body) }
}

const Hero = () => {
  const inputRef = useRef(null)
  const navigate = useNavigate()
  const [file, setFile] = useState(null)
  const [dragging, setDragging] = useState(false)
  const [loading, setLoading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState(null)
  const [error, setError] = useState(null)
  const [validateEmail, setValidateEmail] = useState(true)
  // Tabs in the chosen workbook; '' in `sheetName` means every sheet.
  const [sheetNames, setSheetNames] = useState([])
  const [sheetName, setSheetName] = useState('')
  const selectedFileRef = useRef(null)
  const { mode } = useMode()
  const [intelFiles, setIntelFiles] = useState({ contacts: null, values: null })
  const isIntelligence = mode === 'intelligence'
  const { label: modeLabel, Icon: ModeIcon, sheets: modeSheets, mailbox: modeMailbox, senderNote } = MODES.find(({ key }) => key === mode)
  const isScheduled = mode === 'customSchedule'
  const isCustom = mode === 'custom' || isScheduled
  const [scheduleSession, setScheduleSession] = useState(loadScheduleSession)
  const [templates, setTemplates] = useState(() => ({
    custom: readSavedTemplate('custom'),
    customSchedule: readSavedTemplate('customSchedule', scheduleSession),
  }))
  const handleSignedIn = (session) => {
    setScheduleSession(session)
    setTemplates((prev) => ({ ...prev, customSchedule: readSavedTemplate('customSchedule', session) }))
  }
  const template = templates[mode]
  const customBodyMissing = isCustom && !template.body.trim()
  const needsSignIn = isScheduled && !scheduleSession
  const ready = isIntelligence ? Boolean(intelFiles.contacts && intelFiles.values) : Boolean(file) && !customBodyMissing
  const changeTemplate = (field, value) => {
    setTemplates((prev) => ({ ...prev, [mode]: { ...prev[mode], [field]: value } }))
    safeSetItem(templateKeys(mode, scheduleSession)[field], value)
  }

  const selectFile = (selectedFile) => {
    if (!selectedFile) return
    setFile(selectedFile)
    setError(null)
    setSheetNames([])
    setSheetName('')
    selectedFileRef.current = selectedFile
    listSheetNames(selectedFile)
      // Ignored if another file was picked while this one was being read.
      .then((names) => selectedFileRef.current === selectedFile && setSheetNames(names))
      .catch((err) => console.warn('Could not list sheets:', err.message))
  }
  const selectIntelFile = (key, selectedFile) => {
    if (!selectedFile) return
    setIntelFiles((prev) => ({ ...prev, [key]: selectedFile }))
    setError(null)
  }
  const handleDrop = (event) => {
    event.preventDefault()
    setDragging(false)
    selectFile(event.dataTransfer.files[0])
  }

  const handleContinue = async () => {
    if (!ready) return
    setLoading(true)
    setError(null)
    try {
      if (isIntelligence) {
        // Save both sheets, then show everything saved so far (old + new) from the database.
        const data = await readIntelligenceFiles(intelFiles.contacts, intelFiles.values, { validateEmail })
        const saved = await uploadIntelligenceData(data, (done, total) => setUploadProgress({ done, total }))
        safeSetItem(LAST_SCAN_STORAGE_KEY, { ...data.scan, saved, scannedAt: new Date().toISOString() })
        navigate('/intelligence')
        return
      }
      const extract = { realEstate: extractRealEstateFromFile, nbfc: extractNbfcFromFile, housing: extractHousingFromFile, dcAdvisors: extractDcAdvisorsFromFile, warehouse: extractWarehouseFromFile, mpl: extractMplFromFile, custom: extractCustomFromFile, customSchedule: extractCustomFromFile }[mode]
      const projects = await extract(file, { validateEmail, sheetName, ...(isCustom && { template, mode }) })
      if (projects.length === 0) {
        throw new Error(`No rows with a company name and a valid email were found in ${sheetName ? `sheet "${sheetName}"` : 'the file'}.`)
      }
      safeSetItem('fetchedProjects', projects)
      navigate('/fetched', { state: { projects } })
    } catch (err) {
      console.error(err)
      setError(err.message || 'Failed to read the file.')
    } finally {
      setLoading(false)
      setUploadProgress(null)
    }
  }

  return (
    <>
    {loading && (
      <MiLoaderOverlay
        message={
          isIntelligence
            ? `Saving files…${uploadProgress ? ` batch ${uploadProgress.done} of ${uploadProgress.total}` : ''}`
            : 'Reading file…'
        }
      />
    )}
    <section className="relative z-10 mx-auto grid min-h-[calc(100vh-74px)] w-[calc(100%-2rem)] max-w-[1180px] grid-cols-1 items-center gap-[42px] py-[45px] pb-[70px] sm:min-h-[calc(100vh-88px)] sm:w-[calc(100%-3rem)] sm:gap-[55px] sm:py-[55px] sm:pb-[90px] lg:grid-cols-[1fr_500px] lg:gap-[90px] lg:py-[72px] lg:pb-[110px]">
      {error && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 backdrop-blur-sm">
          <div className="mx-4 flex w-full max-w-sm flex-col items-center gap-3 rounded-2xl bg-white p-8 text-center shadow-2xl">
            <AlertTriangle className="h-12 w-12 text-red-500" strokeWidth={1.8} />
            <h2 className="text-lg font-extrabold text-slate-800">Upload failed</h2>
            <p className="text-sm text-slate-500">{error}</p>
            <button
              type="button"
              onClick={() => setError(null)}
              className="mt-2 rounded-xl bg-[#1070BA] px-8 py-2.5 text-sm font-bold text-white transition hover:-translate-y-px hover:bg-[#0c609f]"
            >
              OK
            </button>
          </div>
        </div>
      )}
      <div className="text-center lg:text-left">
        <div className="mx-auto mb-[25px] flex w-fit items-center gap-2 rounded-full bg-[#eaf5fc] px-[13px] py-2 text-xs font-bold uppercase tracking-[0.08em] text-[#1070BA] lg:mx-0">
          <span className="h-[7px] w-[7px] rounded-full bg-[#1070BA] shadow-[0_0_0_4px_rgba(16,112,186,0.12)]" />
          Simple. Secure. Fast.
        </div>
        <h1 className="mx-auto max-w-[620px] font-heading text-[42px] font-extrabold leading-[1.08] tracking-[-0.055em] text-[#102a43] sm:text-[clamp(44px,5.2vw,72px)] lg:mx-0">
          Turn your spreadsheet into <span className="text-[#1070BA]">action.</span>
        </h1>
        <p className="mx-auto my-[21px] mb-[30px] max-w-[560px] text-base leading-[1.65] text-[#617487] sm:my-[26px] sm:mb-[38px] sm:text-lg sm:leading-[1.75] lg:mx-0">
          Upload your Excel or CSV file and let Auto Mail handle the rest—cleanly, securely, and in just a few clicks.
        </p>

        <div className="mx-auto flex items-center justify-center lg:mx-0 lg:justify-start" aria-label="Product benefits">
          {[
            ['100%', 'Secure'],
            ['< 1 min', 'To get started'],
            ['24/7', 'Available'],
          ].map(([value, label], index) => (
            <div className={`flex min-w-0 flex-col gap-0.5 px-4 sm:min-w-[120px] sm:px-7 ${index !== 2 ? 'border-r border-[#d9e4ec]' : ''} ${index === 0 ? 'pl-0' : ''}`} key={label}>
              <strong className="font-heading text-base text-[#102a43] sm:text-[19px]">{value}</strong>
              <span className="text-xs text-[#8394a5]">{label}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="relative mx-auto w-full max-w-[540px] rounded-[18px] border border-[#e3edf4] bg-white/95 p-[22px] shadow-[0_24px_70px_rgba(22,65,96,0.12)] before:absolute before:-inset-[14px] before:-z-10 before:rounded-[30px] before:border before:border-[#1070BA]/10 sm:rounded-[22px] sm:p-8" id="upload">
        <div className="mb-6 flex items-start justify-between">
          <div>
            <span className="mb-[5px] flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-[0.13em] text-[#1070BA]">
              <ModeIcon className="w-3.5" strokeWidth={2} aria-hidden="true" />
              STEP 01 · {modeLabel}
            </span>
            <h2 className="font-heading text-[22px] font-bold tracking-[-0.02em] text-[#102a43]">{needsSignIn ? 'Sign in to schedule' : isIntelligence ? 'Upload your files' : 'Upload your file'}</h2>
          </div>
          <span className="rounded-md bg-[#edf7fd] px-[9px] py-1.5 text-[10px] font-extrabold tracking-[0.08em] text-[#1070BA]">.XLSX / .CSV</span>
        </div>

        {needsSignIn ? (
          <ScheduleSignIn onSignedIn={handleSignedIn} />
        ) : (
        <>
        {isIntelligence ? (
          <div className="grid gap-3">
            {INTELLIGENCE_FILES.map(({ key, label, hint }) => (
              <FileSlot key={key} label={label} hint={hint} file={intelFiles[key]} onSelect={(selected) => selectIntelFile(key, selected)} />
            ))}
          </div>
        ) : (
          <>
          <button
            className={`flex min-h-[210px] w-full cursor-pointer flex-col items-center justify-center rounded-2xl border-[1.5px] border-dashed px-3.5 py-[22px] transition duration-200 sm:min-h-[230px] sm:p-7 ${dragging ? '-translate-y-0.5 border-[#1070BA] bg-[#eff8fe]' : 'border-[#afd2e9] bg-[#f7fbfe] hover:-translate-y-0.5 hover:border-[#1070BA] hover:bg-[#eff8fe]'}`}
            type="button"
            onClick={() => inputRef.current?.click()}
            onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
          >
            <span className="mb-[17px] grid h-[52px] w-[52px] place-items-center rounded-[14px] bg-white text-[#1070BA] shadow-[0_7px_20px_rgba(16,112,186,0.12)]" aria-hidden="true">
              <Upload className="w-[25px]" strokeWidth={1.8} />
            </span>
            {file ? (
              <><strong className="mb-[7px] max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-[15px] text-[#1070BA]">{file.name}</strong><small className="mt-[18px] text-[10px] text-[#9aa9b6]">Click to choose a different file</small></>
            ) : (
              <><strong className="mb-[7px] text-[15px] text-[#102a43]">Drop your Excel or CSV file here</strong><span className="text-[13px] text-[#7c8e9e]">or <em className="font-bold not-italic text-[#1070BA]">browse files</em> from your device</span><small className="mt-[18px] text-[10px] text-[#9aa9b6]">Maximum file size: 10 MB</small></>
            )}
          </button>

          <input ref={inputRef} className="sr-only" type="file" accept=".xlsx,.xls,.csv" onChange={(event) => { selectFile(event.target.files[0]); event.target.value = '' }} />

          {sheetNames.length > 1 && (
            <label className="mt-3 flex items-center gap-2.5 rounded-xl border border-[#e3edf4] bg-[#f7fbfe] px-3.5 py-2.5 text-[13px] text-[#476072]">
              <span className="shrink-0 text-[11px] font-extrabold tracking-[0.08em] text-[#7c8e9e]">SHEET</span>
              <select
                value={sheetName}
                onChange={(event) => setSheetName(event.target.value)}
                className="h-9 min-w-0 flex-1 rounded-lg border border-[#d3e4f0] bg-white px-2 text-[13px] font-semibold text-[#102a43] outline-none focus:border-[#1070BA] focus:ring-2 focus:ring-[#1070BA]/15"
              >
                <option value="">All sheets ({sheetNames.length})</option>
                {sheetNames.map((name) => (
                  <option key={name} value={name}>{name}</option>
                ))}
              </select>
            </label>
          )}
          </>
        )}
        <SheetGuide sheets={modeSheets} mailbox={modeMailbox} senderNote={senderNote} />

        {isCustom && (
          <CustomTemplateComposer
            key={mode}
            subject={template.subject}
            body={template.body}
            onSubjectChange={(value) => changeTemplate('subject', value)}
            onBodyChange={(value) => changeTemplate('body', value)}
          />
        )}

        <label className="mt-[18px] flex cursor-pointer items-center gap-2.5 text-[13px] text-[#476072]">
          <input
            type="checkbox"
            className="h-4 w-4 rounded border-[#afd2e9] text-[#1070BA] accent-[#1070BA]"
            checked={validateEmail}
            onChange={(event) => setValidateEmail(event.target.checked)}
          />
          Skip rows with invalid email addresses
        </label>

        <button className="mt-[14px] flex h-[52px] w-full items-center justify-center gap-2.5 rounded-xl border-0 bg-[#1070BA] font-bold text-white shadow-[0_10px_22px_rgba(16,112,186,0.22)] transition hover:-translate-y-px hover:bg-[#0c609f] disabled:cursor-not-allowed disabled:bg-[#e9eff3] disabled:text-[#94a5b2] disabled:shadow-none disabled:hover:translate-y-0" type="button" disabled={!ready || loading} onClick={handleContinue}>
          {loading ? (isIntelligence ? `Saving files…${uploadProgress ? ` ${uploadProgress.done}/${uploadProgress.total}` : ''}` : 'Reading file…') : isIntelligence ? 'Continue with files' : file && customBodyMissing ? 'Write the email body first' : 'Continue with file'}
          <ChevronRight className="w-[18px]" aria-hidden="true" />
        </button>

        {isIntelligence && (
          <button
            className="mt-2.5 flex h-[48px] w-full items-center justify-center gap-2.5 rounded-xl border-[1.5px] border-[#1070BA] bg-white font-bold text-[#1070BA] transition hover:-translate-y-px hover:bg-[#eff8fe] disabled:cursor-not-allowed disabled:opacity-60"
            type="button"
            disabled={loading}
            onClick={() => navigate('/intelligence')}
          >
            <Database className="w-[17px]" aria-hidden="true" />
            Continue with already fetched
          </button>
        )}
        </>
        )}
      
        <p className="mt-[17px] flex items-center justify-center gap-[7px] text-[10px] text-[#8a9aa8]">
          <LockKeyhole className="w-[13px]" strokeWidth={1.7} aria-hidden="true" />
          Your data stays private and encrypted
        </p>
      </div>
    </section>
    {isScheduled && scheduleSession && <ScheduledEmails onSignedOut={() => setScheduleSession(null)} />}
    {mode === 'nbfc' && <NbfcFollowUp />}
    {isIntelligence && <NbfcFollowUp variant="intelligence" />}
    {mode === 'dcAdvisors' && <NbfcFollowUp variant="dcAdvisors" />}
    {mode === 'warehouse' && <WarehouseFollowUps key="warehouse" />}
    {mode === 'mpl' && <WarehouseFollowUps key="mpl" section="mpl" label="MPL" />}
    </>
  )
}

export default Hero
