const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { promisify } = require('util')
const express = require('express')
const nodemailer = require('nodemailer')
const { findLastSentTo } = require('./followupThreads')

// Custom Scheduling: people sign in as users created with the admin password, and pick when a batch of Custom emails
// goes out. Each user only sees and controls their own batches. The server sends them at that time, with the browser
// closed, from one of the configured accounts or from the user's own Gmail when they connected it.
// Different mailboxes send side by side; within one mailbox emails go out one at a time, whoever scheduled them.
const EMAIL_TYPE = 'customSchedule'
// `sender` of an email going out from the user's own Gmail; otherwise it is an account key from server.js.
const OWN_GMAIL = 'own'
const MIN_PASSWORD_LENGTH = 8
// Wrong passwords allowed per device before it has to wait.
const MAX_FAILURES = 10
const FAILURE_WINDOW_MS = 15 * 60 * 1000

const CHECK_EVERY_MS = 15 * 1000
// Same spacing the browser uses between bulk sends.
const SEND_GAP_MS = 3000
const CHUNK_SIZE = 50
// Nothing was sent (Gmail unreachable, thread lookup failed): try the mailbox again this much later.
const RETRY_AFTER_MS = 5 * 60 * 1000
// Gmail's own daily sending limit was hit.
const LIMIT_RETRY_AFTER_MS = 60 * 60 * 1000
const SESSION_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000
const MAX_BATCH = 2000
const MAX_DAYS_AHEAD = 365
const INSERT_CHUNK = 200
const LISTED_BATCHES = 100

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const sha256 = (value) => crypto.createHash('sha256').update(value).digest()
const clip = (value, length) => String(value ?? '').trim().slice(0, length) || null

// Sign-in passwords are only ever checked, so just a salted hash is stored.
const scrypt = promisify(crypto.scrypt)
const hashPassword = async (password) => {
  const salt = crypto.randomBytes(16)
  return `${salt.toString('hex')}:${(await scrypt(password, salt, 64)).toString('hex')}`
}
const DUMMY_HASH = `${'00'.repeat(16)}:${'00'.repeat(64)}`
const passwordMatches = async (password, stored) => {
  const [salt, hash] = stored.split(':').map((part) => Buffer.from(part, 'hex'))
  return crypto.timingSafeEqual(await scrypt(password, salt, 64), hash)
}

// Gmail app passwords have to be kept to send later, so they are stored encrypted. The key never goes in the database:
// it is SCHEDULE_SECRET from .env, or a random one created once in Backend/.schedule-key.
const KEY_FILE = path.join(__dirname, '.schedule-key')
const loadSecret = () => {
  if (process.env.SCHEDULE_SECRET) return process.env.SCHEDULE_SECRET
  try {
    fs.writeFileSync(KEY_FILE, crypto.randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  return fs.readFileSync(KEY_FILE, 'utf8').trim()
}

const encrypt = (key, text) => {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
}
const decrypt = (key, stored) => {
  const raw = Buffer.from(stored, 'base64')
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12))
  decipher.setAuthTag(raw.subarray(12, 28))
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
}

const gmailTransport = (auth) =>
  nodemailer.createTransport({ service: 'gmail', auth, connectionTimeout: 20000, greetingTimeout: 20000 })

// A wrong or revoked password, as opposed to Gmail temporarily refusing logins (4xx).
const isBadLogin = (error) => error.code === 'EAUTH' && !(error.responseCode >= 400 && error.responseCode < 500)
const isSendingLimit = (error) => /5\.4\.5|4\.7\.28|sending limit/i.test(error.message)

const toReplySubject = (subject) => `Re: ${String(subject ?? '').replace(/^\s*((re|fwd?)\s*:\s*)+/i, '').trim()}`

// deps: pool, logSend, withBold, selectableAccounts, runInMailboxQueue (all from server.js); the rest are only replaced in tests.
const createCustomSchedule = ({
  pool,
  logSend,
  withBold,
  selectableAccounts,
  runInMailboxQueue,
  createTransport = gmailTransport,
  findThreads = findLastSentTo,
  sendGapMs = SEND_GAP_MS,
}) => {
  const key = sha256(loadSecret())
  // Development and production can share one database. Users work on both, but each server only sends
  // what was scheduled on it and only uses Gmail passwords saved with its own key.
  const keyId = sha256(Buffer.concat([key, Buffer.from('id')])).toString('hex').slice(0, 16)

  const createTables = async () => {
    await pool.query(
      `CREATE TABLE IF NOT EXISTS schedule_users (
         id INT AUTO_INCREMENT PRIMARY KEY,
         email VARCHAR(255) NOT NULL,
         name VARCHAR(255) NOT NULL,
         password_hash VARCHAR(255) NOT NULL,
         gmail_password_enc TEXT NULL,
         gmail_key_id CHAR(16) NULL,
         gmail_error VARCHAR(500) NULL,
         created_at DATETIME NOT NULL,
         UNIQUE KEY uq_schedule_user_email (email)
       ) CHARACTER SET utf8mb4`
    )
    await pool.query(
      `CREATE TABLE IF NOT EXISTS schedule_user_sessions (
         token_hash CHAR(64) PRIMARY KEY,
         user_id INT NOT NULL,
         expires_at DATETIME NOT NULL
       ) CHARACTER SET utf8mb4`
    )
    // status: pending -> sending -> sent | failed, or pending -> cancelled
    await pool.query(
      `CREATE TABLE IF NOT EXISTS schedule_user_emails (
         id INT AUTO_INCREMENT PRIMARY KEY,
         user_id INT NOT NULL,
         key_id CHAR(16) NOT NULL,
         sender VARCHAR(50) NOT NULL,
         batch_id CHAR(36) NOT NULL,
         to_email VARCHAR(255) NOT NULL,
         company_name VARCHAR(255) NULL,
         director_name VARCHAR(255) NULL,
         subject VARCHAR(500) NOT NULL,
         body MEDIUMTEXT NOT NULL,
         as_reply TINYINT NOT NULL DEFAULT 0,
         send_at DATETIME NOT NULL,
         sent_at DATETIME NULL,
         status VARCHAR(20) NOT NULL DEFAULT 'pending',
         error VARCHAR(500) NULL,
         KEY idx_schedule_user_due (status, send_at),
         KEY idx_schedule_user_batch (user_id, batch_id)
       ) CHARACTER SET utf8mb4`
    )
    // Stopped mid-send: it may or may not have gone out, so it is never sent again automatically.
    await pool.query(
      `UPDATE schedule_user_emails
       SET status = 'failed', error = 'The server stopped while sending this. Check the Sent folder.'
       WHERE status = 'sending' AND key_id = ?`,
      [keyId]
    )
  }
  const ready = createTables()
  ready.catch((error) => console.error('Failed to set up Custom Scheduling:', error.sqlMessage || error.message))

  // ---------- Sending ----------

  // Mailboxes by id: an account key, or "own:<user id>" for a user's own Gmail.
  const running = new Set()
  const pausedUntil = new Map()

  const hasOwnGmail = (user) => Boolean(user.gmail_password_enc) && user.gmail_key_id === keyId

  // { id, auth, address, name, transporter, user? }, or null when it isn't available on this server.
  const openMailbox = async (sender, userId) => {
    if (sender !== OWN_GMAIL) {
      const account = selectableAccounts().find((entry) => entry.key === sender)
      return account
        ? { id: sender, shared: true, auth: account.auth, address: account.user, name: account.name, transporter: account.transporter }
        : null
    }
    const [[user]] = await pool.query('SELECT * FROM schedule_users WHERE id = ?', [userId])
    if (!user || !hasOwnGmail(user) || user.gmail_error) return null
    const auth = { user: user.email, pass: decrypt(key, user.gmail_password_enc) }
    return { id: `${OWN_GMAIL}:${userId}`, auth, address: user.email, name: user.name, transporter: createTransport(auth), user }
  }

  const pause = async (mailbox, ids, ms, message) => {
    pausedUntil.set(mailbox.id, Date.now() + ms)
    await pool.query(`UPDATE schedule_user_emails SET error = ? WHERE id IN (?) AND status = 'pending'`, [clip(message, 500), ids])
  }

  // A user's own Gmail stops until they connect it again (skipped when they already have, while this was running).
  // A shared account is fixed on the server, so it is just tried again later.
  const handleBadLogin = (mailbox, ids) =>
    mailbox.shared
      ? pause(mailbox, ids, RETRY_AFTER_MS, `Gmail rejected the login for ${mailbox.address}. Check its app password on the server.`)
      : pool.query('UPDATE schedule_users SET gmail_error = ? WHERE id = ? AND gmail_password_enc = ?', [
          'Gmail rejected your saved app password. Connect your Gmail again to resume those emails.',
          mailbox.user.id,
          mailbox.user.gmail_password_enc,
        ])

  // Resolves to false when the mailbox should stop for now.
  const sendOne = async (mailbox, row, thread) => {
    // Claimed first, so a cancelled email or one taken by another process is never sent.
    const [claim] = await pool.query(
      `UPDATE schedule_user_emails SET status = 'sending', error = NULL WHERE id = ? AND status = 'pending'`,
      [row.id]
    )
    if (claim.affectedRows === 0) return true

    const subject = thread ? toReplySubject(thread.subject || row.subject) : row.subject
    const meta = { type: EMAIL_TYPE, companyName: row.company_name, directorName: row.director_name, fromEmail: mailbox.address }
    try {
      await mailbox.transporter.sendMail({
        from: { name: mailbox.name, address: mailbox.address },
        to: row.to_email,
        subject,
        ...withBold(row.body),
        ...(thread && { inReplyTo: thread.messageId, references: [...(thread.references || []), thread.messageId] }),
      })
    } catch (error) {
      console.error(`Scheduled email ${row.id} failed:`, error.message)
      if (error.code === 'EAUTH' || isSendingLimit(error)) {
        await pool.query(`UPDATE schedule_user_emails SET status = 'pending' WHERE id = ?`, [row.id])
        if (isBadLogin(error)) await handleBadLogin(mailbox, [row.id])
        else await pause(mailbox, [row.id], LIMIT_RETRY_AFTER_MS, `Gmail is limiting this mailbox. Trying again in an hour. ${error.message}`)
        return false
      }
      await pool.query(`UPDATE schedule_user_emails SET status = 'failed', error = ? WHERE id = ?`, [clip(error.message, 500), row.id])
      await logSend(row.to_email, subject, 'failed', error.message, meta)
      return true
    }
    await pool.query(`UPDATE schedule_user_emails SET status = 'sent', sent_at = ?, error = NULL WHERE id = ?`, [new Date(), row.id])
    await logSend(row.to_email, subject, 'sent', null, meta)
    return true
  }

  const runMailbox = async (sender, userId) => {
    const mailbox = await openMailbox(sender, userId)
    if (!mailbox) return
    const own = sender === OWN_GMAIL
    try {
      for (;;) {
        const [rows] = await pool.query(
          `SELECT * FROM schedule_user_emails
           WHERE key_id = ? AND sender = ? ${own ? 'AND user_id = ?' : ''} AND status = 'pending' AND send_at <= ?
           ORDER BY send_at, id LIMIT ?`,
          [keyId, sender, ...(own ? [userId] : []), new Date(), CHUNK_SIZE]
        )
        if (rows.length === 0) return
        const ids = rows.map((row) => row.id)

        // Checked before claiming anything, so a login or network problem leaves every email scheduled.
        try {
          await mailbox.transporter.verify()
        } catch (error) {
          if (isBadLogin(error)) await handleBadLogin(mailbox, ids)
          else await pause(mailbox, ids, RETRY_AFTER_MS, `Could not connect to Gmail, trying again soon. ${error.message}`)
          return
        }

        const replyTo = [...new Set(rows.filter((row) => row.as_reply).map((row) => row.to_email.toLowerCase()))]
        let threads = {}
        if (replyTo.length > 0) {
          try {
            threads = await findThreads(replyTo, mailbox.auth)
          } catch (error) {
            console.error('Scheduled emails: thread lookup failed:', error.message)
            await pause(mailbox, ids, RETRY_AFTER_MS, 'Could not look up the earlier emails, trying again soon. Check that IMAP is enabled in Gmail settings.')
            return
          }
        }

        for (const row of rows) {
          const thread = row.as_reply ? threads[row.to_email.toLowerCase()] : null
          const send = () => sendOne(mailbox, row, thread?.found ? thread : null)
          // Shared accounts also send for the rest of the app, so they take turns.
          if (!(await (mailbox.shared ? runInMailboxQueue(mailbox.id, send) : send()))) return
          await wait(sendGapMs)
        }
      }
    } finally {
      if (own) mailbox.transporter.close()
    }
  }

  // Starts every mailbox that has something due, without waiting for one another.
  const runDue = async () => {
    try {
      await ready
      const [due] = await pool.query(
        `SELECT DISTINCT sender, IF(sender = ?, user_id, NULL) AS user_id FROM schedule_user_emails
         WHERE key_id = ? AND status = 'pending' AND send_at <= ?`,
        [OWN_GMAIL, keyId, new Date()]
      )
      await Promise.all(
        due.map(async ({ sender, user_id: userId }) => {
          const id = userId ? `${sender}:${userId}` : sender
          if (running.has(id) || pausedUntil.get(id) > Date.now()) return
          running.add(id)
          try {
            await runMailbox(sender, userId)
          } catch (error) {
            console.error('Scheduled emails failed:', error.sqlMessage || error.message)
          } finally {
            running.delete(id)
          }
        })
      )
    } catch (error) {
      console.error('Scheduled emails failed:', error.sqlMessage || error.message)
    }
  }

  const start = () => {
    runDue()
    setInterval(runDue, CHECK_EVERY_MS)
  }

  // ---------- API ----------

  const router = express.Router()

  const handle = (task) => async (req, res) => {
    try {
      await ready
      await task(req, res)
    } catch (error) {
      console.error(error)
      if (!res.headersSent) res.status(500).json({ error: `Custom Scheduling failed: ${error.sqlMessage || error.message}` })
    }
  }

  const tokenHash = (req) => {
    const token = String(req.headers.authorization ?? '').match(/^Bearer (.+)$/)?.[1]
    return token ? sha256(token).toString('hex') : null
  }

  // Slows down password guessing, per device and form.
  const failures = new Map()
  const failureKey = (req, form) => `${form}:${req.socket.remoteAddress}`
  const tooManyFailures = (req, res, form) => {
    const entry = failures.get(failureKey(req, form))
    if (!entry || entry.until <= Date.now() || entry.count < MAX_FAILURES) return false
    res.status(429).json({ error: 'Too many wrong passwords. Try again in 15 minutes.' })
    return true
  }
  const addFailure = (req, form) => {
    const id = failureKey(req, form)
    const entry = failures.get(id)
    failures.set(id, entry?.until > Date.now() ? { ...entry, count: entry.count + 1 } : { count: 1, until: Date.now() + FAILURE_WINDOW_MS })
  }

  // Everything except creating a user and signing in needs a session, and only ever touches that user's own emails.
  const signedIn = (task) =>
    handle(async (req, res) => {
      const hash = tokenHash(req)
      const [[user]] = hash
        ? await pool.query(
            `SELECT u.* FROM schedule_user_sessions s JOIN schedule_users u ON u.id = s.user_id
             WHERE s.token_hash = ? AND s.expires_at > ?`,
            [hash, new Date()]
          )
        : [[]]
      if (!user) return res.status(401).json({ code: 'SIGN_IN_REQUIRED', error: 'Sign in to Custom Scheduling again.' })
      await task(req, res, user)
    })

  // Resolves to an error message, or null when Gmail accepts the login.
  const checkGmail = async (email, pass) => {
    const transporter = createTransport({ user: email, pass })
    try {
      await transporter.verify()
      return null
    } catch (error) {
      return isBadLogin(error)
        ? `Gmail did not accept the app password for ${email}. Use a Google app password, not the normal Gmail password.`
        : `Could not check the login with Gmail: ${error.message}`
    } finally {
      transporter.close()
    }
  }
  // Google shows app passwords in groups of four with spaces.
  const cleanAppPassword = (value) => String(value ?? '').replace(/\s+/g, '')

  // Creates a user; needs the admin password (SCHEDULE_ADMIN_PASSWORD in .env).
  router.post(
    '/users',
    handle(async (req, res) => {
      const adminPassword = process.env.SCHEDULE_ADMIN_PASSWORD
      if (!adminPassword) return res.status(500).json({ error: 'SCHEDULE_ADMIN_PASSWORD is not configured on the server.' })
      if (tooManyFailures(req, res, 'admin')) return
      if (!crypto.timingSafeEqual(sha256(String(req.body?.adminPassword ?? '')), sha256(adminPassword))) {
        addFailure(req, 'admin')
        return res.status(403).json({ error: 'The admin password is wrong.' })
      }

      const name = clip(req.body?.name, 255)
      const email = String(req.body?.email ?? '').trim().toLowerCase()
      const password = String(req.body?.password ?? '')
      const gmailPassword = cleanAppPassword(req.body?.gmailPassword)
      if (!name) return res.status(400).json({ error: 'Enter a name.' })
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 255) return res.status(400).json({ error: 'Enter a valid email address.' })
      if (password.length < MIN_PASSWORD_LENGTH || password.length > 200) {
        return res.status(400).json({ error: `Use a password of at least ${MIN_PASSWORD_LENGTH} characters.` })
      }
      const gmailError = gmailPassword ? await checkGmail(email, gmailPassword) : null
      if (gmailError) return res.status(400).json({ error: gmailError })

      try {
        await pool.query(
          `INSERT INTO schedule_users (email, name, password_hash, gmail_password_enc, gmail_key_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
          [email, name, await hashPassword(password), gmailPassword ? encrypt(key, gmailPassword) : null, gmailPassword ? keyId : null, new Date()]
        )
      } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'A user with this email already exists.' })
        throw error
      }
      res.json({ email, name })
    })
  )

  router.post(
    '/login',
    handle(async (req, res) => {
      if (tooManyFailures(req, res, 'login')) return
      const email = String(req.body?.email ?? '').trim().toLowerCase()
      const [[user]] = await pool.query('SELECT * FROM schedule_users WHERE email = ?', [email])
      const matches = await passwordMatches(String(req.body?.password ?? '').slice(0, 200), user?.password_hash ?? DUMMY_HASH)
      if (!user || !matches) {
        addFailure(req, 'login')
        return res.status(400).json({ error: 'Wrong email or password. New here? Use "Create user" at the top first.' })
      }

      const token = crypto.randomBytes(32).toString('hex')
      await pool.query('DELETE FROM schedule_user_sessions WHERE expires_at <= ?', [new Date()])
      await pool.query('INSERT INTO schedule_user_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', [
        sha256(token).toString('hex'),
        user.id,
        new Date(Date.now() + SESSION_DAYS * DAY_MS),
      ])
      res.json({ token, email: user.email, name: user.name })
    })
  )

  // Signing out keeps the schedule running.
  router.post(
    '/logout',
    signedIn(async (req, res) => {
      await pool.query('DELETE FROM schedule_user_sessions WHERE token_hash = ?', [tokenHash(req)])
      res.json({ success: true })
    })
  )

  // Connects the user's own Gmail (or replaces its app password), so they can send from their own address.
  router.post(
    '/gmail',
    signedIn(async (req, res, user) => {
      const gmailPassword = cleanAppPassword(req.body?.gmailPassword)
      if (!gmailPassword) return res.status(400).json({ error: 'Enter the Google app password.' })
      const gmailError = await checkGmail(user.email, gmailPassword)
      if (gmailError) return res.status(400).json({ error: gmailError })
      await pool.query('UPDATE schedule_users SET gmail_password_enc = ?, gmail_key_id = ?, gmail_error = NULL WHERE id = ?', [
        encrypt(key, gmailPassword),
        keyId,
        user.id,
      ])
      pausedUntil.delete(`${OWN_GMAIL}:${user.id}`)
      res.json({ success: true })
    })
  )

  // Where this user can send from: their own Gmail first when connected, then the configured accounts.
  const sendersFor = (user) => [
    ...(hasOwnGmail(user) && !user.gmail_error ? [{ key: OWN_GMAIL, name: `${user.name} (your Gmail)`, address: user.email }] : []),
    ...selectableAccounts().map((account) => ({ key: account.key, name: account.name, address: account.user })),
  ]

  router.get(
    '/',
    signedIn(async (req, res, user) => {
      const [rows] = await pool.query(
        `SELECT batch_id, MIN(sender) AS sender, MIN(send_at) AS send_at, MIN(subject) AS subject, MAX(as_reply) AS as_reply, COUNT(*) AS total,
                SUM(status = 'pending') AS pending, SUM(status = 'sending') AS sending, SUM(status = 'sent') AS sent,
                SUM(status = 'failed') AS failed, SUM(status = 'cancelled') AS cancelled, MAX(error) AS error
         FROM schedule_user_emails WHERE user_id = ? GROUP BY batch_id
         ORDER BY (SUM(status IN ('pending', 'sending')) > 0) DESC, send_at DESC LIMIT ?`,
        [user.id, LISTED_BATCHES]
      )
      res.json({
        user: { email: user.email, name: user.name, gmailConnected: hasOwnGmail(user), gmailError: user.gmail_error },
        senders: sendersFor(user),
        batches: rows.map((row) => ({
          id: row.batch_id,
          sendAt: row.send_at,
          from: row.sender === OWN_GMAIL ? user.email : selectableAccounts().find(({ key: accountKey }) => accountKey === row.sender)?.user ?? row.sender,
          subject: row.subject,
          asReply: Boolean(row.as_reply),
          total: Number(row.total),
          pending: Number(row.pending) + Number(row.sending),
          sent: Number(row.sent),
          failed: Number(row.failed),
          cancelled: Number(row.cancelled),
          error: row.error,
        })),
      })
    })
  )

  router.post(
    '/batches',
    signedIn(async (req, res, user) => {
      const sendAt = new Date(req.body?.sendAt)
      const emails = Array.isArray(req.body?.emails) ? req.body.emails : []
      const asReply = req.body?.asReply === true ? 1 : 0
      const sender = String(req.body?.sender ?? '')
      if (!sendersFor(user).some((entry) => entry.key === sender)) return res.status(400).json({ error: 'Choose an account to send from.' })
      if (Number.isNaN(sendAt.getTime())) return res.status(400).json({ error: 'Choose a date and time.' })
      if (sendAt.getTime() <= Date.now()) return res.status(400).json({ error: 'Choose a time in the future.' })
      if (sendAt.getTime() > Date.now() + MAX_DAYS_AHEAD * DAY_MS) {
        return res.status(400).json({ error: 'Choose a time within the next year.' })
      }
      if (emails.length === 0) return res.status(400).json({ error: 'There are no emails to schedule.' })
      if (emails.length > MAX_BATCH) return res.status(400).json({ error: `Schedule at most ${MAX_BATCH} emails at a time.` })

      const batchId = crypto.randomUUID()
      const rows = emails.map(({ to, subject, text, companyName, directorName } = {}) => [
        user.id,
        keyId,
        sender,
        batchId,
        clip(to, 255),
        clip(companyName, 255),
        clip(directorName, 255),
        clip(subject, 500) || 'Regarding your business',
        String(text ?? '').trim(),
        asReply,
        sendAt,
      ])
      if (rows.some((row) => !row[4] || !row[8])) {
        return res.status(400).json({ error: 'Every email needs an address and a body.' })
      }

      // All or nothing, so a failure can't leave half a batch scheduled.
      const connection = await pool.getConnection()
      try {
        await connection.beginTransaction()
        for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
          await connection.query(
            `INSERT INTO schedule_user_emails
               (user_id, key_id, sender, batch_id, to_email, company_name, director_name, subject, body, as_reply, send_at) VALUES ?`,
            [rows.slice(i, i + INSERT_CHUNK)]
          )
        }
        await connection.commit()
      } catch (error) {
        await connection.rollback()
        throw error
      } finally {
        connection.release()
      }
      res.json({ batchId, scheduled: rows.length, sendAt })
    })
  )

  router.post(
    '/batches/:id/cancel',
    signedIn(async (req, res, user) => {
      const [result] = await pool.query(
        `UPDATE schedule_user_emails SET status = 'cancelled', error = NULL WHERE user_id = ? AND batch_id = ? AND status = 'pending'`,
        [user.id, req.params.id]
      )
      res.json({ cancelled: result.affectedRows })
    })
  )

  return { router, start, runDue }
}

module.exports = { createCustomSchedule }
