const express = require('express')
const { findRepliesFrom, findLastSentTo } = require('./followupThreads')

// Every Warehouse and MPL email sent from the app gets automatic follow-ups: one every 10 days, 4 in total,
// as replies in the same Gmail thread. They stop early if the recipient replies.
const FOLLOW_UP_INTERVAL_DAYS = 10
const MAX_FOLLOW_UPS = 4

const DAY_MS = 24 * 60 * 60 * 1000
const CHECK_EVERY_MS = 15 * 60 * 1000
const FIRST_CHECK_AFTER_MS = 60 * 1000
const BATCH_SIZE = 50
// Same spacing the browser uses between bulk sends.
const SEND_GAP_MS = 3000
// A send that errors (network, Gmail hiccup) is tried again this much later.
const RETRY_AFTER_MS = DAY_MS

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const toReplySubject = (subject) => {
  const base = String(subject ?? '').replace(/^\s*((re|fwd?)\s*:\s*)+/i, '').trim()
  return base ? `Re: ${base}` : 'Re: Strategic Warehousing & Rail-Linked Logistics Opportunity – Hyderabad, Telangana'
}

// **...** is sent as real bold for MPL and removed for Warehouse (see `bold` below).
const buildFollowUpText = (greeting) =>
  `${greeting}\n\n` +
  `Greetings From Express Rupya Capital Advisors!\n\n` +
  `This is a gentle **follow-up regarding our integrated warehousing and logistics facility on the Hyderabad–Vijayawada Highway, Telangana, ` +
  `offering covered warehousing, an operational railway siding, industrial space and Built-to-Suit solutions.**\n\n` +
  `Kindly share your feedback and let us know if your organisation has any **current or upcoming warehousing, storage, logistics or industrial space requirements.**\n\n` +
  `We would be happy to discuss suitable options at your convenience.\n\n` +
  `Best regards,\n` +
  `**Sushant Dalvi**\n` +
  `Express Rupya Capital Advisors\n` +
  `+91 84540 38196 | www.expressrupya.com\n` +
  `**Your partner for growth !**`

const parseReferences = (value) => {
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.map(String) : []
  } catch {
    return []
  }
}

// Same subject, ignoring "Re:"/"Fwd:" and spacing.
const sameSubject = (a, b) =>
  toReplySubject(a).replace(/\s+/g, ' ').toLowerCase() === toReplySubject(b).replace(/\s+/g, ' ').toLowerCase()

// One schedule per section ('warehouse' or 'mpl'), each with its own table.
// deps: type, label, table, pool, mailboxFor, runInMailboxQueue, countTodayByMailbox, mailboxCaps, logSend, greetingFor,
// withBold (turns **...** into an HTML email), bold (send that HTML; otherwise plain text only),
// and selectableAccounts when the user picks the sending account: its address is then stored with each row, so the
// follow-ups go out from the account that sent the first email.
const createWarehouseFollowUps = (deps) => {
  const { type, label, table, pool, mailboxFor, selectableAccounts, runInMailboxQueue, countTodayByMailbox, mailboxCaps, logSend, greetingFor, withBold, bold = false } = deps
  const storesSender = Boolean(selectableAccounts)

  // The account a row's follow-ups go out from; undefined when it is no longer configured on this server.
  const accountFor = (row) => {
    if (!storesSender) return mailboxFor(type)
    return selectableAccounts().find(({ user }) => user.trim().toLowerCase() === row.from_email)
  }

  const ready = pool
    .query(
      `CREATE TABLE IF NOT EXISTS ${table} (
         id INT AUTO_INCREMENT PRIMARY KEY,
         to_email VARCHAR(255) NOT NULL,
         company_name VARCHAR(255) NULL,
         director_name VARCHAR(255) NULL,
         subject VARCHAR(500) NULL,
         last_message_id VARCHAR(500) NULL,
         references_json TEXT NULL,
         first_sent_at DATETIME NOT NULL,
         last_sent_at DATETIME NOT NULL,
         followups_sent INT NOT NULL DEFAULT 0,
         next_due_at DATETIME NULL,
         status VARCHAR(20) NOT NULL DEFAULT 'active',
         last_error VARCHAR(500) NULL,
         ${storesSender ? 'from_email VARCHAR(255) NOT NULL,' : ''}
         UNIQUE KEY uq_${table}_email (to_email),
         KEY idx_${table}_due (status, next_due_at)
       ) CHARACTER SET utf8mb4`
    )
    .catch((error) => console.error(`Failed to create ${table}:`, error.sqlMessage || error.message))

  // Called after a first email goes out. Emailing the same address again restarts its schedule.
  const schedule = async ({ to, subject, messageId, companyName, directorName, fromEmail }) => {
    await ready
    const now = new Date()
    await pool.query(
      `INSERT INTO ${table}
         (to_email, company_name, director_name, subject, last_message_id, references_json,
          first_sent_at, last_sent_at, followups_sent, next_due_at, status, last_error${storesSender ? ', from_email' : ''})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'active', NULL${storesSender ? ', ?' : ''})
       ON DUPLICATE KEY UPDATE
         company_name = VALUES(company_name), director_name = VALUES(director_name), subject = VALUES(subject),
         last_message_id = VALUES(last_message_id), references_json = VALUES(references_json),
         first_sent_at = VALUES(first_sent_at), last_sent_at = VALUES(last_sent_at), followups_sent = 0,
         next_due_at = VALUES(next_due_at), status = 'active', last_error = NULL
         ${storesSender ? ', from_email = VALUES(from_email)' : ''}`,
      [
        String(to).trim().toLowerCase().slice(0, 255),
        companyName ? String(companyName).slice(0, 255) : null,
        directorName ? String(directorName).slice(0, 255) : null,
        String(subject ?? '').slice(0, 500),
        messageId || null,
        JSON.stringify([]),
        now,
        now,
        new Date(now.getTime() + FOLLOW_UP_INTERVAL_DAYS * DAY_MS),
        ...(storesSender ? [String(fromEmail).trim().toLowerCase()] : []),
      ]
    )
  }

  const setError = (id, message, retryAt) =>
    pool.query(`UPDATE ${table} SET last_error = ?, next_due_at = ? WHERE id = ?`, [
      String(message).slice(0, 500),
      retryAt,
      id,
    ])

  // Sends the next follow-up for one row. Resolves to 'sent', 'failed' or 'cap' (daily limit reached).
  // `thread` is the latest email found in the sender's Sent folder for this address (same lookup the NBFC
  // follow-ups use), so the reply lands in the Gmail conversation as it really is. The stored ids are used when nothing was found or
  // the latest email is about something else (one Gmail account can serve several sections).
  const sendOne = (row, thread, mailbox) => {
    return runInMailboxQueue(mailbox.key, async () => {
      const cap = mailboxCaps[type]
      if (cap && (await countTodayByMailbox())[type].sent >= cap) return 'cap'

      const found = thread?.found && sameSubject(thread.subject, row.subject) ? thread : null
      const subject = toReplySubject(found?.subject || row.subject)
      const content = withBold(buildFollowUpText(greetingFor(row.director_name)))
      const replyTo = found?.messageId || row.last_message_id
      const references = found
        ? [...new Set([...(found.references || []), found.messageId])]
        : [...parseReferences(row.references_json), ...(row.last_message_id ? [row.last_message_id] : [])]
      const meta = { type: `${type}FollowUp`, companyName: row.company_name, directorName: row.director_name, fromEmail: mailbox.user }
      try {
        const info = await mailbox.transporter.sendMail({
          from: { name: mailbox.name, address: mailbox.user },
          to: row.to_email,
          subject,
          ...(bold ? content : { text: content.text }),
          ...(replyTo && { inReplyTo: replyTo, references }),
        })
        await logSend(row.to_email, subject, 'sent', null, meta)
        const sentCount = row.followups_sent + 1
        const done = sentCount >= MAX_FOLLOW_UPS
        const now = new Date()
        await pool.query(
          `UPDATE ${table}
             SET followups_sent = ?, last_message_id = ?, references_json = ?, last_sent_at = ?,
                 next_due_at = ?, status = ?, last_error = NULL
           WHERE id = ?`,
          [
            sentCount,
            info.messageId || replyTo,
            JSON.stringify(references.slice(-20)),
            now,
            done ? null : new Date(now.getTime() + FOLLOW_UP_INTERVAL_DAYS * DAY_MS),
            done ? 'completed' : 'active',
            row.id,
          ]
        )
        return 'sent'
      } catch (error) {
        console.error(`${label} follow-up to ${row.to_email} failed:`, error.message)
        await logSend(row.to_email, subject, 'failed', error.message, meta)
        await setError(row.id, error.message, new Date(Date.now() + RETRY_AFTER_MS))
        return 'failed'
      }
    })
  }

  // Sends the due follow-ups of one Gmail login. `items` are { row, mailbox }.
  const runForLogin = async (auth, items) => {
    const rows = items.map(({ row }) => row)

    // Anyone who has written back since the first email gets no more follow-ups.
    let replied
    try {
      replied = await findRepliesFrom(auth, Object.fromEntries(rows.map((row) => [row.to_email, row.first_sent_at])))
    } catch (error) {
      console.error(`${label} follow-ups: reply check failed, nothing sent this round:`, error.message)
      await Promise.all(rows.map((row) => setError(row.id, `Reply check failed — ${error.message}`, row.next_due_at)))
      return
    }

    // A failed lookup isn't fatal: the stored message ids still thread the reply.
    let threads = {}
    try {
      threads = await findLastSentTo(rows.map((row) => row.to_email), auth)
    } catch (error) {
      console.warn(`${label} follow-ups: Sent folder lookup failed, using stored thread ids:`, error.message)
    }

    for (const { row, mailbox } of items) {
      if (replied[row.to_email]) {
        await pool.query(
          `UPDATE ${table} SET status = 'replied', next_due_at = NULL, last_error = NULL WHERE id = ?`,
          [row.id]
        )
        continue
      }
      const result = await sendOne(row, threads[row.to_email], mailbox)
      // Daily limit hit: the rest stay due and go out in a later round.
      if (result === 'cap') break
      await wait(SEND_GAP_MS)
    }
  }

  let running = false
  const runDue = async () => {
    if (running) return
    running = true
    try {
      await ready
      // Rows whose sending account isn't configured here are left alone, so they can't fill up the batch.
      const senders = storesSender ? selectableAccounts().map(({ user }) => user.trim().toLowerCase()) : null
      if (senders?.length === 0) return
      const [rows] = await pool.query(
        `SELECT * FROM ${table} WHERE status = 'active' AND next_due_at <= ? ${senders ? 'AND from_email IN (?)' : ''}
         ORDER BY next_due_at LIMIT ?`,
        [new Date(), ...(senders ? [senders] : []), BATCH_SIZE]
      )

      // Aliases share a login, so rows are grouped by Gmail account.
      const logins = new Map()
      for (const row of rows) {
        const mailbox = accountFor(row)
        if (!mailbox || mailbox.missing) {
          console.warn(`${label} follow-ups are due but the sending mailbox is not configured (${mailbox?.missing ?? row.from_email}).`)
          return
        }
        const login = logins.get(mailbox.auth.user) ?? { auth: mailbox.auth, items: [] }
        login.items.push({ row, mailbox })
        logins.set(mailbox.auth.user, login)
      }
      for (const { auth, items } of logins.values()) await runForLogin(auth, items)
    } catch (error) {
      console.error(`${label} follow-ups failed:`, error.sqlMessage || error.message)
    } finally {
      running = false
    }
  }

  const start = () => {
    setTimeout(runDue, FIRST_CHECK_AFTER_MS)
    setInterval(runDue, CHECK_EVERY_MS)
  }

  const router = express.Router()

  router.get('/', async (req, res) => {
    try {
      await ready
      const [rows] = await pool.query(
        `SELECT id, to_email, company_name, director_name, first_sent_at, last_sent_at,
                followups_sent, next_due_at, status, last_error ${storesSender ? ', from_email' : ''}
         FROM ${table} ORDER BY (status = 'active') DESC, next_due_at, id DESC`
      )
      res.json({
        maxFollowUps: MAX_FOLLOW_UPS,
        intervalDays: FOLLOW_UP_INTERVAL_DAYS,
        followUps: rows.map((row) => ({
          id: row.id,
          email: row.to_email,
          companyName: row.company_name,
          directorName: row.director_name,
          firstSentAt: row.first_sent_at,
          lastSentAt: row.last_sent_at,
          sent: row.followups_sent,
          nextDueAt: row.next_due_at,
          status: row.status,
          fromEmail: row.from_email ?? null,
          error: accountFor(row) ? row.last_error : `${row.from_email} is not configured on the server.`,
        })),
      })
    } catch (error) {
      console.error(error)
      res.status(500).json({ error: `Failed to load ${label} follow-ups — ${error.sqlMessage || error.message}` })
    }
  })

  // Stops the remaining follow-ups for one address (e.g. they replied by phone).
  router.post('/:id/stop', async (req, res) => {
    try {
      const [result] = await pool.query(
        `UPDATE ${table} SET status = 'stopped', next_due_at = NULL WHERE id = ? AND status = 'active'`,
        [Number(req.params.id)]
      )
      res.json({ stopped: result.affectedRows > 0 })
    } catch (error) {
      console.error(error)
      res.status(500).json({ error: `Failed to stop the follow-ups — ${error.sqlMessage || error.message}` })
    }
  })

  return { schedule, start, router }
}

module.exports = { createWarehouseFollowUps }
