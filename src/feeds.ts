import { collapseRoles, roleKey, type JobInput } from './jobs.ts'

type Entry = Record<string, unknown>
const object = (value: unknown): Entry =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Entry : {}
const text = (value: unknown) => typeof value === 'string' ? value : ''
const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·', copy: '©', reg: '®', trade: '™',
}
// One layer of HTML character references. An unknown name or an invalid code point stays as written.
const decode = (value: string) => value.replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]{2,8});/gi, (whole, ref: string) => {
  if (ref[0] !== '#') return Object.hasOwn(NAMED, ref) ? NAMED[ref] : whole
  const code = /^#x/i.test(ref) ? parseInt(ref.slice(2), 16) : Number(ref.slice(1))
  return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : whole
})
// Greenhouse escapes its HTML, so text inside a tag arrives escaped twice (&amp;amp;). Decode the markup,
// drop the tags, then decode the text. Unescaped HTML from Lever and Ashby passes through the same steps.
const plain = (html: unknown) => decode(decode(text(html)).replace(/<[^>]{1,500}>/g, ' ')).replace(/\s+/g, ' ').trim()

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
  thejobsapi: {
    endpoint: (_, query, limit) => {
      const url = new URL('https://api.thejobsapi.com/v1/demo/jobs')
      url.searchParams.set('limit', String(limit))
      if (query.trim()) url.searchParams.set('title', query.trim())
      return url.href
    },
    listings: response => object(response).jobs,
    map: row => {
      const locations = Array.isArray(row.locations) ? row.locations : []
      const pay = object(row.salary)
      const annual = pay.currency === 'USD' && pay.period === 'YEAR'
      const amount = (n: unknown) => annual && typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : undefined
      const min = amount(pay.min)
      const max = amount(pay.max)
      const invalid = min && max && min > max
      return {
        title: text(row.title), company: text(row.organization), url: text(row.url),
        location: locations.map(place => text(object(place).label)).filter(Boolean).join('; '),
        description: text(row.description_text), remote: typeof row.remote === 'boolean' ? row.remote : undefined,
        salaryMin: invalid ? undefined : min, salaryMax: invalid ? undefined : max,
      }
    },
  },
}

export const sources = Object.keys(feeds)

export async function searchFeed(source: string, board: string, query: string, limit: number, request = fetch) {
  if (!Object.hasOwn(feeds, source)) throw new Error('Choose a source from ' + sources.join(', '))
  const feed = feeds[source]
  if (feed.boardRequired && !/^[a-z0-9][a-z0-9_-]{0,100}$/i.test(board)) {
    throw new Error('Provide the company board slug with --board NAME.')
  }
  if (!feed.boardRequired && board) throw new Error('Omit --board for ' + source + '.')
  const url = feed.endpoint(board, query, limit)
  const failure = `Unable to read ${source}. Check your connection${feed.boardRequired ? ' and board name' : ''}, or import a CSV file.`
  let raw: unknown
  try {
    const response = await request(url, {
      headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15_000), redirect: 'error',
    })
    if (!response.ok || !response.body) throw new Error(failure)
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      while (true) {
        const item = await reader.read()
        if (item.done) break
        total += item.value.byteLength
        if (total > 16 * 1024 * 1024) throw new Error(failure)
        chunks.push(item.value)
      }
    } finally {
      await reader.cancel()
    }
    raw = JSON.parse(Buffer.concat(chunks).toString('utf8'))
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
