import { createHash, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { staleParts } from './agent.ts'
import { addJobs, trackJob } from './jobs.ts'
import { readState, updateState } from './store.ts'
import { STATUSES, type Job, type State } from './types.ts'

// Only these files can be served. The job store and credentials never share the asset directory.
const assets = new Map<string, [string, string]>([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/app.css', ['app.css', 'text/css; charset=utf-8']],
  ['/dm-sans.woff2', ['dm-sans.woff2', 'font/woff2']],
  ['/newsreader.woff2', ['newsreader.woff2', 'font/woff2']],
  ['/mark.svg', ['mark.svg', 'image/svg+xml']],
])

class RequestError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new RequestError(415, 'Expected JSON.')
  }
  const parts: Buffer[] = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > 100_000) throw new RequestError(413, 'Job details are too long.')
    parts.push(chunk)
  }
  const value = JSON.parse(Buffer.concat(parts).toString('utf8'))
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SyntaxError()
  return value
}

function field(value: unknown, max: number, required = false) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) {
    throw new RequestError(400, 'Check the required fields and their length.')
  }
  return value.trim()
}

function version(job: Job) {
  return createHash('sha256').update(JSON.stringify(job)).digest('hex')
}

// Keep remote actions in the CLI. An in-flight application must finish syncing
// before its local tracking status can change.
function allowedStatuses(job: Job) {
  if (job.applicationId && job.status === 'applying') return [job.status]
  return STATUSES.filter(status => status !== 'applying' || status === job.status)
}

function snapshot(state: State) {
  return {
    statuses: STATUSES,
    jobs: state.jobs.map(job => {
      const { id, title, company, url, location, remote, salaryMin, salaryMax, score, reasons,
        status, source, notes, createdAt, updatedAt, description, postings } = job
      // The agent's record is read-only here. Only openjobs record changes it.
      const agent = job.agent && { by: job.agent.by, fit: job.agent.fit, updatedAt: job.agent.updatedAt,
        resume: job.agent.resume?.text, letter: job.agent.letter?.text, interview: job.agent.interview?.text,
        stale: staleParts(job.agent, state.profile) }
      return { id, title, company, url, location, remote, salaryMin, salaryMax, score, reasons,
        status, source, notes, createdAt, updatedAt, description, agent,
        postings: postings?.map(({ url, location }) => ({ url, location })), version: version(job),
        allowedStatuses: allowedStatuses(job) }
    }),
  }
}

function add(home: string, data: Record<string, unknown>) {
  const job = {
    title: field(data.title, 180, true),
    company: field(data.company, 160, true),
    location: field(data.location ?? '', 180),
    url: field(data.url, 4096, true),
    description: field(data.description ?? '', 12000),
    salaryMin: typeof data.salaryMin === 'number' ? data.salaryMin : 0,
    salaryMax: typeof data.salaryMax === 'number' ? data.salaryMax : 0,
    source: 'manual',
  }
  if (job.salaryMax && job.salaryMin > job.salaryMax) throw new RequestError(400, 'Minimum pay exceeds maximum pay.')
  const url = URL.parse(job.url)
  if (!url || url.protocol !== 'https:' || url.username || url.password) {
    throw new RequestError(400, 'Use a public HTTPS job link without credentials.')
  }
  return updateState(home, state => {
    let added = 0
    try {
      added = addJobs(state, [job]).added
    } catch {
      throw new RequestError(400, 'Check this job listing and its HTTPS link.')
    }
    if (!added) throw new RequestError(409, 'This job is already in your tracker.')
  })
}

function edit(home: string, data: Record<string, unknown>) {
  return updateState(home, state => {
    const job = state.jobs.find(item => item.id === data.id)
    if (!job) throw new RequestError(404, 'This job is no longer in your tracker.')
    if (version(job) !== data.version) {
      throw new RequestError(409, 'This job changed. Copy any new notes, close this panel and refresh jobs.')
    }
    const status = data.status ?? job.status
    if (typeof status !== 'string' || !allowedStatuses(job).some(item => item === status)) {
      throw new RequestError(400, 'Choose an available status.')
    }
    trackJob(job, status, data.notes === undefined ? undefined : field(data.notes, 10000))
  })
}

export async function startDashboard(home: string, port = 0) {
  readState(home)
  const token = randomBytes(32).toString('hex')
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    try {
      const address = server.address()
      const host = address && typeof address !== 'string' ? '127.0.0.1:' + address.port : ''
      if (!host || req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host)) {
        return json(res, 403, { error: 'Open the local link from your terminal.' })
      }
      const asset = assets.get(req.url ?? '')
      if (req.method === 'GET' && asset) {
        const [name, type] = asset
        const bytes = await readFile(new URL('../dashboard/' + name, import.meta.url))
        res.writeHead(200, { 'Content-Type': type })
        return res.end(bytes)
      }
      if (req.url !== '/api/jobs') return json(res, 404, { error: 'Page not found.' })
      if (req.headers.authorization !== 'Bearer ' + token) {
        return json(res, 401, { error: 'Reopen the private dashboard link from your terminal.' })
      }
      if (req.method === 'GET') return json(res, 200, snapshot(readState(home)))
      if (req.method === 'PATCH') return json(res, 200, snapshot(edit(home, await body(req))))
      if (req.method === 'POST') return json(res, 201, snapshot(add(home, await body(req))))
      return json(res, 405, { error: 'Unsupported method.' })
    } catch (error) {
      if (error instanceof RequestError) return json(res, error.status, { error: error.message })
      if (error instanceof SyntaxError) return json(res, 400, { error: 'Invalid JSON.' })
      return json(res, 500, { error: 'Could not access the local tracker. Check your terminal and retry.' })
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen({ host: '127.0.0.1', port }, () => {
      server.removeListener('error', reject)
      resolve()
    })
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Could not start the local dashboard.')
  // The fragment is never sent in URLs to the server. The client removes it from browser history.
  return { server, url: 'http://127.0.0.1:' + address.port + '/#' + token }
}

export async function dashboard(args: string[], home: string): Promise<unknown> {
  const usage = 'openjobs dashboard [--port 0-65535]'
  if (args.includes('--help') || args.includes('-h')) {
    return { usage, description: 'Open the private tracker on this device. Default port 0 picks a free port. Stop with Ctrl+C.' }
  }
  if (args.length && (args.length !== 2 || args[0] !== '--port' || !/^\d{1,5}$/.test(args[1]!) || Number(args[1]) > 65535)) {
    throw new Error(usage)
  }
  const { url } = await startDashboard(home, Number(args[1] ?? 0))
  return { url, message: 'Private link for this device. Do not share it. Press Ctrl+C to stop.' }
}
