'use strict'

// Keep the private link out of navigation history, request paths and job data.
const token = location.hash.slice(1)
history.replaceState(null, '', '/')
let access = token
try {
  if (token) sessionStorage.setItem('openjobs', token)
  else access = sessionStorage.getItem('openjobs')
} catch {
  // A private window may disallow storage. This page can still work until refresh.
}

const $ = id => document.getElementById(id)
const paths = {
  lock: 'M6 10h12a2 2 0 0 1 2 2v8H4v-8a2 2 0 0 1 2-2ZM7 10V7a5 5 0 0 1 10 0v3m-5 4v2',
  refresh: 'M20 10a8 8 0 1 0-1 6M20 4v6h-6',
  keyboard: 'M2 5h20v14H2ZM6 9h.2m3.8 0h.2m3.8 0h.2m3.8 0h.2M6 12h.2m3.8 0h.2m3.8 0h.2m3.8 0h.2M9 15h6',
  board: 'M3 4h18v16H3ZM9 4v16m6-16v16',
  list: 'M3 6h.1M3 12h.1M3 18h.1M8 6h13M8 12h13M8 18h13',
  search: 'M18 10.5a7.5 7.5 0 1 0-15 0 7.5 7.5 0 0 0 15 0Zm-2 5.5 5 5',
  filter: 'M3 7h2m6 0h10M3 17h10m6 0h2M11 7a3 3 0 1 0-6 0 3 3 0 1 0 6 0Zm8 10a3 3 0 1 0-6 0 3 3 0 1 0 6 0Z',
  sort: 'M7 20V4m-4 4 4-4 4 4m6-4v16m-4-4 4 4 4-4',
  down: 'm6 9 6 6 6-6',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M6 18 18 6',
  saved: 'M6 5q0-2 2-2h8q2 0 2 2v16l-6-4-6 4Z',
  shortlisted: 'M12 2.5l3 6.2 6.8 1-4.9 4.8L18 21l-6-3.1L6 21l1.1-6.5-4.9-4.8 6.8-1Z',
  prepared: 'M9 5H5v16h14V5h-4M9 3h6v4H9Zm0 11 2 2 5-5',
  applying: 'M12 3v3m0 12v3m-9-9h3m12 0h3M6 6l2 2m8 8 2 2M6 18l2-2m8-8 2-2',
  applied: 'M3 10 21 3l-7 18-3-8-8-3Zm8 3L21 3',
  interview: 'M21 12a9 8 0 0 1-9 8 10 10 0 0 1-4-1l-5 2 1.5-5A9 8 0 1 1 21 12ZM8 10h8m-8 4h5',
  offer: 'M8 3h8v5a4 4 0 0 1-8 0V3ZM8 5H4a4 5 0 0 0 4 5m8-5h4a4 5 0 0 1-4 5m-4 2v7m-4 1h8',
  archived: 'M3 4h18v4H3ZM5 8v12h14V8m-9 5h4',
  rejected: 'M21 12a9 9 0 1 0-18 0 9 9 0 1 0 18 0ZM6 6l12 12',
  external: 'M14 3h7v7M21 3 10 14m1-9H4v15h15v-7',
  pin: 'M12 22S4 15 4 10a8 8 0 0 1 16 0c0 5-8 12-8 12Zm3-12a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z',
  note: 'M4 3h16v12l-6 6H4Zm10 18v-6h6M8 8h8m-8 4h4',
}

function el(tag, className, text) {
  const item = document.createElement(tag)
  if (className) item.className = className
  if (text !== undefined) item.textContent = text
  return item
}

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('class', 'glyph')
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', paths[name] || paths.saved)
  svg.append(path)
  return svg
}
for (const item of document.querySelectorAll('[data-icon]')) item.replaceWith(icon(item.dataset.icon))

const statuses = ['saved', 'shortlisted', 'prepared', 'applied', 'interview']
let data = { jobs: [], statuses: [] }
let layout = 'board'
let editing = null
let pending = false
let toastTimer
const pageSizes = new Map()
const number = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const title = value => value.charAt(0).toUpperCase() + value.slice(1)
const plural = (n, one, many = one + 's') => n + ' ' + (n === 1 ? one : many)
function salary(job) {
  const { salaryMin: low, salaryMax: high } = job
  if (!low && !high) return ''
  const fmt = n => '$' + number.format(n).toLowerCase()
  if (high === low) return fmt(low)
  if (!low) return 'Up to ' + fmt(high)
  return fmt(low) + (high ? ' to ' + fmt(high) : '+')
}
function place(job) {
  if (job.remote && job.location && !/remote/i.test(job.location)) return 'Remote · ' + job.location
  return job.location || (job.remote ? 'Remote' : '')
}

function toast(text) {
  clearTimeout(toastTimer)
  $('toast').hidden = false
  $('toast').textContent = text
  toastTimer = setTimeout(() => { $('toast').hidden = true }, 2700)
}

// No remote favicons or logo lookups. Give each employer a stable local monogram.
function employer(job) {
  const name = job.company
  let seed = 0
  for (const char of name) seed = (seed * 31 + char.codePointAt(0)) >>> 0
  const monogram = name.split(/\s+/).slice(0, 2).map(word => [...word][0]).join('').toUpperCase()
  const box = el('span', 'employer')
  const avatar = el('span', 'avatar color-' + seed % 9, monogram)
  avatar.setAttribute('aria-hidden', 'true')
  box.append(avatar, el('span', 'company', name))
  return box
}

function fit(job) {
  const score = job.score
  const badge = el('span', 'fit ' + (score >= 80 ? 'high' : score >= 50 ? 'mid' : 'low'), score + '%')
  // The ring's arc length. CSSOM properties are allowed by the page's style policy.
  badge.style.setProperty('--score', String(Math.min(100, Math.max(0, score))))
  if (score >= 100) badge.classList.add('full')
  badge.title = score + '% keyword match'
  badge.setAttribute('aria-label', badge.title)
  return badge
}

function stageLabel(status) {
  const label = el('span', 'stage')
  label.dataset.stage = status
  label.append(icon(status), title(status))
  return label
}

function card(job) {
  const item = el('button', 'card')
  const head = el('span', 'head')
  head.append(employer(job), fit(job))
  const role = el('strong', 'role', job.title)
  const location = el('span', 'location')
  if (place(job)) location.append(icon('pin'), place(job))
  const foot = el('span', 'foot')
  const pay = salary(job)
  const source = 'Pay not listed'
  foot.append(el('span', pay ? 'pay' : 'unknown', pay || source))
  const verdict = job.agent?.fit
  if (verdict) {
    const stale = job.agent.stale.includes('fit')
    const chip = el('span', 'verdict ' + verdict.decision + (stale ? ' stale' : ''), 'Agent ' + verdict.score + ' · ' + verdict.decision)
    chip.title = 'Your agent\'s fit score and decision' + (stale ? '. The résumé changed since.' : '')
    foot.append(chip)
  }
  if (job.notes) {
    const note = icon('note')
    note.setAttribute('class', 'glyph noted')
    foot.append(note)
  }
  if (layout === 'list') item.append(employer(job), role, location, foot, fit(job), stageLabel(job.status))
  else item.append(head, role, location, foot)
  item.title = job.title + ' at ' + job.company
  item.addEventListener('click', () => showJob(job))
  if (layout === 'board' && job.allowedStatuses.length > 1) {
    item.draggable = true
    item.addEventListener('dragstart', event => {
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('application/x-openjobs', job.id)
      item.classList.add('dragging')
    })
    item.addEventListener('dragend', () => {
      item.classList.remove('dragging')
      document.querySelectorAll('.drop').forEach(c => c.classList.remove('drop'))
    })
  }
  return item
}

function addPage(parent, key, jobs, size) {
  const index = pageSizes.get(key) ?? size
  for (const job of jobs.slice(0, index)) parent.append(card(job))
  if (jobs.length > index) {
    const more = el('button', 'outline more', 'Show more (' + (jobs.length - index) + ')')
    more.addEventListener('click', () => { pageSizes.set(key, index + size); render() })
    parent.append(more)
  }
}

function lane(status, jobs) {
  const holder = el('section', 'lane')
  holder.setAttribute('aria-label', title(status))
  const heading = el('h2')
  heading.append(stageLabel(status), el('span', 'count', jobs.length))
  holder.append(heading)
  addPage(holder, status, jobs, 30)
  if (!jobs.length) holder.append(el('div', 'ghost', 'No jobs'))
  if (status === 'applying') return holder
  holder.addEventListener('dragover', event => {
    if (!event.dataTransfer.types.includes('application/x-openjobs')) return
    event.preventDefault()
    holder.classList.add('drop')
  })
  holder.addEventListener('dragleave', event => {
    if (!holder.contains(event.relatedTarget)) holder.classList.remove('drop')
  })
  holder.addEventListener('drop', event => {
    event.preventDefault()
    holder.classList.remove('drop')
    const id = event.dataTransfer.getData('application/x-openjobs')
    const job = jobsById(id)
    if (!job || job.status === status || !job.allowedStatuses.includes(status)) return
    save('PATCH', { id, status, version: job.version }, 'Moved to ' + title(status))
  })
  return holder
}

const jobsById = id => data.jobs.find(job => job.id === id)
const sorts = {
  score: (a, b) => b.score - a.score,
  agent: (a, b) => (b.agent?.fit?.score ?? -1) - (a.agent?.fit?.score ?? -1) || b.score - a.score,
  new: (a, b) => b.createdAt.localeCompare(a.createdAt),
  recent: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  pay: (a, b) => (b.salaryMax || b.salaryMin) - (a.salaryMax || a.salaryMin),
  company: (a, b) => a.company.localeCompare(b.company),
}

function render() {
  const jobs = data.jobs
  const status = $('stage').value
  const min = Number($('threshold').value)
  const remote = $('remote').checked
  const query = $('query').value.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const visible = jobs.filter(job => {
    if ((status && status !== job.status) || job.score < min || (remote && !job.remote)) return false
    if (!query.length) return true
    const text = [job.title, job.company, job.location, job.notes, job.description, job.source].join(' ').toLowerCase()
    return query.every(word => text.includes(word))
  }).sort(sorts[$('sort').value])
  const count = [status, min, remote].filter(Boolean).length
  $('filter-count').textContent = count
  $('filter-count').hidden = !count
  $('sort-text').textContent = $('sort').selectedOptions[0].textContent
  for (const view of ['board', 'list']) $(view).setAttribute('aria-pressed', String(view === layout))

  const summary = $('summary')
  const companies = new Set(visible.map(job => job.company.toLowerCase())).size
  summary.textContent = (count || query.length ? visible.length + ' of ' + plural(jobs.length, 'job') : plural(jobs.length, 'job'))
  summary.append(el('span', 'dot companies'), el('span', 'companies', plural(companies, 'company', 'companies')))
  const strong = visible.filter(j => j.score >= 80).length
  if (strong) summary.append(el('span', 'dot'), plural(strong, 'top keyword match', 'top keyword matches'))

  const results = $('results')
  const position = results.scrollLeft
  results.className = layout
  results.replaceChildren()
  if (!visible.length) {
    const empty = el('div', 'empty')
    empty.append(icon(jobs.length ? 'search' : 'saved'))
    empty.append(el('h2', '', jobs.length ? 'No jobs match these filters' : 'Start your tracker'))
    if (!jobs.length) empty.append(el('p', '', 'Add a job link here or import jobs from your terminal.'))
    const action = el('button', 'outline', jobs.length ? 'Clear filters' : 'Add a job')
    action.addEventListener('click', jobs.length ? clearFilters : showAdd)
    empty.append(action)
    results.append(empty)
  } else if (layout === 'board') {
    const groups = new Map(data.statuses.map(value => [value, []]))
    for (const job of visible) groups.get(job.status)?.push(job)
    for (const [value, group] of groups) {
      if (status && status !== value) continue
      if (group.length || statuses.includes(value)) results.append(lane(value, group))
    }
    if (results.childElementCount > 5) results.classList.add('extra-lanes')
    results.scrollLeft = position
  } else {
    const head = el('div', 'list-head')
    for (const text of ['Company', 'Role', 'Location', 'Pay', 'Keyword match', 'Status']) head.append(el('span', '', text))
    results.append(head)
    addPage(results, 'list', visible, 100)
  }
}

async function request(method, payload) {
  const response = await fetch('/api/jobs', {
    method,
    headers: { 'Authorization': 'Bearer ' + access, 'Content-Type': 'application/json' },
    body: payload ? JSON.stringify(payload) : undefined,
    redirect: 'error',
    credentials: 'omit',
  }).catch(() => { throw new Error('Could not connect to OpenJobs. Check that the dashboard is running in your terminal.') })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || 'Could not access the tracker.')
  data = result
  if ($('stage').options.length === 1) {
    for (const value of data.statuses) $('stage').add(new Option(title(value), value))
  }
  $('notice').hidden = true
}

async function save(method, payload, message, form) {
  if (pending) return
  pending = true
  const error = form?.querySelector('.error') || $('notice')
  error.textContent = ''
  error.hidden = true
  $('reload').disabled = true
  document.querySelectorAll('button[type="submit"]').forEach(button => { button.disabled = true })
  try {
    await request(method, payload)
    if (form) form.closest('dialog').close()
    if (method === 'POST') {
      $('sort').value = 'new'
      clearFilters()
      $('results').scrollLeft = 0
    } else render()
    if (message) toast(message)
  } catch (cause) {
    error.textContent = cause.message
    error.hidden = false
    if (!form && !data.jobs.length) $('summary').textContent = 'Tracker unavailable'
  } finally {
    $('reload').disabled = false
    document.querySelectorAll('button[type="submit"]').forEach(button => { button.disabled = false })
    pending = false
  }
}

// A role posted once per city: one link per posting, so nobody opens another city's by mistake.
function showPostings(postings = []) {
  const safe = value => { try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password } catch { return false } }
  const links = postings.filter(posting => safe(posting.url)).map(posting => {
    const item = el('li')
    const link = el('a', '', posting.location || 'No location given')
    link.href = posting.url
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    item.append(link)
    return item
  })
  $('postings').replaceChildren(...links)
  $('postings').hidden = !links.length
  if (links.length) $('link').hidden = true
}

function showJob(job) {
  editing = job
  $('employer').replaceChildren(employer(job))
  $('job-title').textContent = job.title
  // The posting links below name each city.
  const where = job.postings ? job.remote ? 'Remote' : '' : place(job)
  $('job-location').textContent = [where, salary(job)].filter(Boolean).join('  ·  ')
  $('job-location').hidden = !$('job-location').textContent
  let url
  try { url = new URL(job.url) } catch { /* Invalid local link. */ }
  $('demo-info').hidden = job.source !== 'demo'
  $('link-title').textContent = 'View job posting'
  $('link').hidden = job.source === 'demo' || !url || url.protocol !== 'https:' || !!url.username || !!url.password
  $('link').removeAttribute('href')
  if (!$('link').hidden) $('link').href = url.href
  showPostings(job.postings)
  $('status').replaceChildren(...job.allowedStatuses.map(value => new Option(title(value), value)))
  $('status').value = job.status
  $('status').disabled = job.allowedStatuses.length === 1
  $('status-hint').textContent = $('status').disabled
    ? 'Waiting for a cloud application update. You can edit your notes.'
    : 'Changes here only update your local tracker.'
  $('notes').value = job.notes
  $('score').textContent = job.score + '% keyword match'
  showAgent(job.agent)
  $('reasons').replaceChildren(...job.reasons.map(reason => el('li', '', reason)))
  $('description').textContent = job.description
  $('posting').hidden = !job.description
  $('metadata').textContent = [job.source, 'Saved ' + new Date(job.createdAt).toLocaleDateString(), job.id].join(' · ')
  $('detail').querySelector('.error').textContent = ''
  $('detail').showModal()
  $('detail').querySelector('.fields').scrollTop = 0
}

// What the person's own agent recorded with openjobs record. Read-only here, and always set as text.
function showAgent(agent) {
  const box = $('agent')
  box.replaceChildren()
  box.hidden = !agent
  if (!agent) return
  const fit = agent.fit
  box.append(el('h3', '', fit ? 'Agent fit ' + fit.score + ' · ' + title(fit.decision) : 'Your agent\'s drafts'))
  const labels = { fit: 'the evaluation', resume: 'the résumé draft', letter: 'the letter', interview: 'the interview prep' }
  if (agent.stale.length) box.append(el('p', 'hint warn', 'The résumé changed after ' + agent.stale.map(name => labels[name]).join(', ') + ' was recorded. Ask your agent to check again.'))
  const group = (heading, items) => {
    if (!items.length) return
    box.append(el('h4', '', heading))
    const list = el('ul')
    for (const item of items) list.append(el('li', '', item))
    box.append(list)
  }
  if (fit) {
    group('Reasons', fit.reasons)
    group('Why it fits', fit.strengths.map(item => item.requirement + ': “' + item.evidence + '”'))
    group('Gaps', fit.gaps.map(item => item.requirement + (item.note ? ': ' + item.note : '')))
  }
  for (const [key, label] of [['resume', 'Tailored résumé'], ['letter', 'Cover letter'], ['interview', 'Interview prep']]) {
    if (!agent[key]) continue
    const details = el('details')
    details.append(el('summary', '', label), el('p', 'draft', agent[key]))
    box.append(details)
  }
  box.append(el('p', 'hint', 'Recorded ' + new Date(agent.updatedAt).toLocaleDateString() + (agent.by ? ' by ' + agent.by : '') + ' with openjobs record. Check every claim before you send it.'))
}

function showAdd() {
  $('add-form').reset()
  $('create').querySelector('.error').textContent = ''
  $('create').showModal()
  $('create').querySelector('.fields').scrollTop = 0
}
function clearFilters() {
  $('query').value = ''
  $('filter-menu').reset()
  render()
}
function toggleMenu(open) {
  $('filter-menu').hidden = !open
  $('filters').setAttribute('aria-expanded', String(open))
}
$('filters').addEventListener('click', () => toggleMenu($('filter-menu').hidden))
$('filter-menu').addEventListener('submit', event => { event.preventDefault(); toggleMenu(false) })
$('filter-menu').addEventListener('reset', () => queueMicrotask(render))
document.addEventListener('click', event => {
  if (!$('panel').contains(event.target)) toggleMenu(false)
})
for (const id of ['query', 'stage', 'remote', 'threshold', 'sort']) {
  $(id).addEventListener('input', () => { pageSizes.clear(); render() })
}
for (const id of ['list', 'board']) $(id).addEventListener('click', () => {
  layout = id
  render()
})
$('reload').addEventListener('click', () => save('GET', undefined, 'Jobs refreshed'))
$('help').addEventListener('click', () => $('keys').showModal())
$('add').addEventListener('click', showAdd)
$('add-form').addEventListener('submit', event => {
  event.preventDefault()
  const fields = Object.fromEntries(new FormData(event.currentTarget))
  fields.salaryMin = Number(fields.salaryMin)
  fields.salaryMax = Number(fields.salaryMax)
  save('POST', fields, 'Saved to your tracker', event.currentTarget)
})
$('edit-form').addEventListener('submit', event => {
  event.preventDefault()
  save('PATCH', {
    id: editing.id, status: $('status').value, version: editing.version,
    notes: editing.notes === $('notes').value ? undefined : $('notes').value,
  }, 'Changes saved', event.currentTarget)
})
for (const close of document.querySelectorAll('.close')) {
  close.addEventListener('click', () => { if (!pending) close.closest('dialog').close() })
}
for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('cancel', e => {
  if (pending) e.preventDefault()
})
document.addEventListener('keydown', event => {
  if (event.ctrlKey || event.altKey || event.metaKey || document.querySelector('dialog[open]')) return
  if (event.key === 'Escape') return toggleMenu(false)
  if (event.target.closest('input, textarea, select')) return
  const actions = { '/': () => $('query').focus(), n: showAdd, b: () => $('board').click(), l: () => $('list').click(), '?': () => $('keys').showModal() }
  const action = actions[event.key.toLowerCase()]
  if (action) {
    event.preventDefault()
    toggleMenu(false)
    action()
  }
})
save('GET')
