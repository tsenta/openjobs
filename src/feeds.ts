import { collapseRoles, roleKey, type JobInput } from './jobs.ts'

type Entry = Record<string, unknown>
const object = (value: unknown): Entry =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Entry : {}
const text = (value: unknown) => typeof value === 'string' ? value : ''
const plain = (html: unknown) => text(html)
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/<[^>]{1,500}>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ').trim()

// Connectors use the publishers' public job feeds. No résumé or profile data is sent.
interface Feed {
  endpoint: (board: string, query: string, limit: number) => string
  listings: (response: unknown) => unknown
  map: (row: Entry, board: string) => JobInput
  boardRequired?: boolean
}

const feeds: Record<string, Feed> = {
  greenhouse: {
    boardRequired: true,
    endpoint: board => `https://boards-api.greenhouse.io/v1/boards/${board}/jobs?content=true`,
    listings: response => object(response).jobs,
    map: (row, board) => ({
      title: plain(row.title), company: board, url: text(row.absolute_url),
      location: text(object(row.location).name), description: plain(row.content),
    }),
  },
  lever: {
    boardRequired: true,
    endpoint: board => `https://api.lever.co/v0/postings/${board}?mode=json`,
    listings: response => response,
    map: (row, board) => ({
      title: text(row.text), company: board, url: text(row.hostedUrl),
      location: text(object(row.categories).location), description: text(row.descriptionPlain) || plain(row.description),
      remote: row.workplaceType ? row.workplaceType === 'remote' : undefined,
    }),
  },
  ashby: {
    boardRequired: true,
    endpoint: board => `https://api.ashbyhq.com/posting-api/job-board/${board}`,
    listings: response => object(response).jobs,
    map: (row, board) => ({
      title: text(row.title), company: board, url: text(row.jobUrl),
      location: text(row.location), description: text(row.descriptionPlain) || plain(row.descriptionHtml),
      remote: typeof row.isRemote === 'boolean' ? row.isRemote : undefined,
    }),
  },
}

export const sources = Object.keys(feeds)

// A company board slug as the publishers use it in their public URLs.
export const BOARD_SLUG = /^[a-z0-9][a-z0-9_-]{0,100}$/i

export interface PublicPage {
  status: number
  body: string
}

// One request to a public job source: a fixed timeout, a size cap and no cookies, profile or résumé data.
// Any HTTP status comes back so a caller can tell a missing posting from a failure; a network error,
// timeout or oversized body throws.
export async function readPublic(url: string, request: typeof fetch = fetch,
  {accept = 'application/json', redirect = 'error' as RequestRedirect, maxBytes = 16 * 1024 * 1024} = {}): Promise<PublicPage> {
  const response = await request(url, {
    headers: { Accept: accept }, signal: AbortSignal.timeout(15_000), redirect,
  })
  if (!response.body) return { status: response.status, body: '' }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const item = await reader.read()
      if (item.done) break
      total += item.value.byteLength
      if (total > maxBytes) throw new Error('The response is larger than ' + maxBytes + ' bytes.')
      chunks.push(item.value)
    }
  } finally {
    await reader.cancel()
  }
  return { status: response.status, body: Buffer.concat(chunks).toString('utf8') }
}

export async function searchFeed(source: string, board: string, query: string, limit: number, request = fetch) {
  if (!Object.hasOwn(feeds, source)) throw new Error('Choose a source from ' + sources.join(', '))
  const feed = feeds[source]
  if (feed.boardRequired && !BOARD_SLUG.test(board)) {
    throw new Error('Provide the company board slug with --board NAME.')
  }
  const url = feed.endpoint(board, query, limit)
  const failure = `Unable to read ${source}. Check your connection and board name, or import a CSV file.`
  let raw: unknown
  try {
    const page = await readPublic(url, request)
    if (page.status < 200 || page.status > 299) throw new Error(failure)
    raw = JSON.parse(page.body)
  } catch {
    throw new Error(failure)
  }
  const rows = feed.listings(raw)
  if (!Array.isArray(rows)) throw new Error(failure)
  const tokens = query.toLowerCase().trim().split(/\s+/)
  // Rank board matches: every token in the title, then some token in the title, then elsewhere only.
  // Array.prototype.sort is stable, so feed order holds within each tier.
  const matches: { job: JobInput, tier: number }[] = []
  for (const row of rows) {
    const item = feed.map(object(row), board)
    if (!item.title || !URL.canParse(item.url) || new URL(item.url).protocol !== 'https:') continue
    const content = [item.title, item.company, item.description, item.location].join(' ').toLowerCase()
    if (feed.boardRequired && !tokens.every(word => content.includes(word))) continue
    const title = item.title.toLowerCase()
    const tier = tokens.every(word => title.includes(word)) ? 0 : tokens.some(word => title.includes(word)) ? 1 : 2
    matches.push({ job: { ...item, source }, tier })
  }
  // A role posted once per city fills one slot, with every location.
  const ranked = matches.sort((a, b) => a.tier - b.tier).map(match => match.job)
  const jobs: JobInput[] & { merged?: number } = collapseRoles(ranked).slice(0, limit)
  const keys = new Set(jobs.map(roleKey).filter(Boolean))
  const merged = ranked.filter(job => keys.has(roleKey(job))).length - jobs.filter(job => roleKey(job)).length
  if (merged) jobs.merged = merged
  return jobs
}
