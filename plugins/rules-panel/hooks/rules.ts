import type { Live, RuleDoc, RuleItem, RuleSection, Status, SubAgent } from '../types'

/** Markdown marks taken out of a rule, so the pane reads as plain text. */
export function clean(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__/g, '')
    .replace(/`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** A line with its HTML comments taken out, and whether a comment is still open at its end. */
function stripComments(line: string, isOpen: boolean): { text: string; isOpen: boolean } {
  let rest = line
  let text = ''
  let inside = isOpen
  for (;;) {
    if (inside) {
      const end = rest.indexOf('-->')
      if (end < 0) return { text, isOpen: true }
      rest = rest.slice(end + 3)
      inside = false
    } else {
      const start = rest.indexOf('<!--')
      if (start < 0) return { text: text + rest, isOpen: false }
      text += rest.slice(0, start)
      rest = rest.slice(start + 4)
      inside = true
    }
  }
}

/**
 * The lines of a Markdown file as Claude reads its text: front matter and HTML
 * comments taken out, and `undefined` for each line of fenced code.
 */
function textLines(markdown: string): (string | undefined)[] {
  const lines = markdown.split(/\r?\n/)
  let start = 0
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((line, i) => i > 0 && line.trim() === '---')
    if (end > 0) start = end + 1
  }
  const out: (string | undefined)[] = []
  let fence: { mark: string; size: number } | undefined
  let isComment = false
  for (const raw of lines.slice(start)) {
    const run = isComment ? undefined : /^\s{0,3}(`{3,}|~{3,})/.exec(raw)?.[1]
    if (fence) {
      // Only a run of the same mark, as long or longer, with nothing after it, closes the fence.
      if (run !== undefined && run[0] === fence.mark && run.length >= fence.size && raw.trim() === run) fence = undefined
      out.push(undefined)
      continue
    }
    if (run !== undefined) {
      fence = { mark: run[0] ?? '`', size: run.length }
      out.push(undefined)
      continue
    }
    const stripped = stripComments(raw, isComment)
    isComment = stripped.isOpen
    out.push(stripped.text)
  }

  return out
}

const HEADING = /^#{1,6}\s+(.+?)(?:\s+#+)?\s*$/
const BULLET = /^(\s*)(?:[-*+]|\d+[.)])\s+(.+)$/
const IMPORT = /^\s*@\S+\s*$/
/** Lines that hold no rule: a thematic break, a setext underline, a table row. */
const SKIPPED = [
  /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/,
  /^\s*=+\s*$/,
  /^\s*\|/,
  /^\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/,
]

/** True when a rule's text ends a sentence, so the next line is a rule of its own. */
function endsSentence(text: string): boolean {
  return /[。．！？.!?:：]$/.test(text)
}

/** A wrapped line joined to the one before it: no space between two wide characters. */
function joinWrapped(before: string, after: string): string {
  const isWide = (c: string) => c !== '' && c.charCodeAt(0) > 0x2e7f

  return isWide(before.slice(-1)) && isWide(after.charAt(0)) ? `${before}${after}` : `${before} ${after}`
}

/**
 * A rules file's headed sections, each with its bullets and paragraphs in order.
 *
 * An indented line under a bullet goes on with it. A paragraph line goes on
 * with the line before when that one did not end a sentence; otherwise each
 * line is a rule of its own, as rules files are usually written.
 */
export function parseRules(markdown: string): RuleSection[] {
  const sections: RuleSection[] = []
  let current: RuleSection | undefined
  let last: { item: RuleItem; isBullet: boolean } | undefined
  for (const line of textLines(markdown)) {
    if (line === undefined || line.trim() === '' || IMPORT.test(line) || SKIPPED.some(re => re.test(line))) {
      last = undefined
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      current = { heading: clean(heading[1] ?? ''), items: [] }
      sections.push(current)
      last = undefined
      continue
    }
    const bullet = BULLET.exec(line)
    const text = clean(bullet ? (bullet[2] ?? '') : line)
    if (text === '') continue
    if (!bullet && last && (last.isBullet ? /^\s/.test(line) : !endsSentence(last.item.text))) {
      last.item.text = joinWrapped(last.item.text, text)
      continue
    }
    if (!current) {
      current = { heading: '', items: [] }
      sections.push(current)
    }
    const depth = bullet ? Math.min(2, Math.floor((bullet[1] ?? '').replace(/\t/g, '  ').length / 2)) : 0
    const item: RuleItem = { text, depth }
    current.items.push(item)
    last = { item, isBullet: bullet !== null }
  }

  return sections.filter(section => section.items.length > 0)
}

/** The lone `@path` lines of a rules file, outside code and comments: the files Claude Code reads with it. */
export function importsOf(markdown: string): string[] {
  return textLines(markdown).flatMap(line => (line !== undefined && IMPORT.test(line) ? [line.trim().slice(1)] : []))
}

/** A full-width aside longer than this is an explanation, not part of the item's name. */
const ASIDE_MAX = 12

/**
 * The item without its explanations: full-width （…） asides longer than a short label go,
 * so 「通知は届かない（届くようにするため…）」 reads 「通知は届かない」. Short ones such as
 * （v1.0） and the （途中） mark stay. An unclosed （ is left as it is.
 */
export function withoutAsides(text: string): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    if (text[i] !== '（') {
      out += text[i]
      i++
      continue
    }
    let depth = 0
    let j = i
    for (; j < text.length; j++) {
      if (text[j] === '（') depth++
      else if (text[j] === '）' && --depth === 0) break
    }
    if (j >= text.length) {
      out += text.slice(i)
      break
    }
    const group = text.slice(i, j + 1)
    if (group.length - 2 <= ASIDE_MAX) out += group
    i = j + 1
  }

  return out
}

/** The first sentence of a rule or item, its long asides left out, cut to `max` characters. */
export function gist(text: string, max = 80): string {
  const bare = withoutAsides(text)
  const end = /[。．！？]|[.!?](?=\s|$)/.exec(bare)
  const first = end ? bare.slice(0, end.index + 1) : bare

  return first.length > max ? `${first.slice(0, max - 1)}…` : first
}

/** A model id as people say it: `claude-opus-5-5` reads `Opus 5.5`. */
export function modelLabel(id: string | undefined): string {
  if (!id) return '—'
  const bare = id.replace(/\[[^\]]*\]$/, '')
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-|$)/.exec(bare)
  if (!m) return bare
  const name = m[1] ?? ''

  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${m[2] ?? ''}${m[3] ? `.${m[3]}` : ''}`
}

const MODE_LABELS: Record<string, string> = {
  default: '通常',
  acceptEdits: '編集は自動で許可',
  plan: '計画モード',
  auto: '自動で判定',
  dontAsk: '許可済みだけ実行',
  bypassPermissions: 'すべて許可',
}

/** A permission mode as people say it, the engine's word kept beside it: `自動で判定（auto）`. */
export function modeLabel(mode: string): string {
  const label = MODE_LABELS[mode]

  return label ? `${label}（${mode}）` : mode
}

/** The configuration folder a main transcript lies in: `<folder>/projects/<project>/<id>.jsonl`. */
export function configDirOf(transcriptPath: string): string | undefined {
  const m = /^(.*?)[\\/]projects[\\/][^\\/]+[\\/][^\\/]+$/.exec(transcriptPath)

  return m?.[1] || undefined
}

export function joinPath(dir: string, name: string): string {
  if (dir.endsWith('\\') || dir.endsWith('/')) return `${dir}${name}`

  return `${dir}${dir.includes('\\') && !dir.includes('/') ? '\\' : '/'}${name}`
}

export function dirOf(path: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))

  return cut >= 0 ? path.slice(0, cut) : ''
}

export function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))

  return cut >= 0 ? trimmed.slice(cut + 1) : trimmed
}

/** Where an `@path` import in `from` points: beside it, absolute, or in the home folder for `~/`. */
export function resolveImport(from: string, target: string, configDir: string | undefined): string | undefined {
  if (/^[A-Za-z]:[\\/]/.test(target) || target.startsWith('/') || target.startsWith('\\\\')) return target
  if (target.startsWith('~/') || target.startsWith('~\\')) {
    const home = configDir ? dirOf(configDir) : ''

    return home ? joinPath(home, target.slice(2)) : undefined
  }
  const dir = dirOf(from)

  return dir ? joinPath(dir, target) : target
}

/** The rest of `path` below the folder `base`, or undefined when it is not below it (Windows paths in any case). */
function below(path: string, base: string | undefined): string | undefined {
  if (!base) return undefined
  const dir = base.replace(/[\\/]+$/, '')
  const head = path.slice(0, dir.length)
  const isSame = /^[A-Za-z]:/.test(dir) ? head.toLowerCase() === dir.toLowerCase() : head === dir
  const sep = path.charAt(dir.length)

  return isSame && (sep === '/' || sep === '\\') ? path.slice(dir.length) : undefined
}

/** A path as the pane shows it: from the session's folder when below it, else from `~` when below home. */
export function displayPath(path: string, cwd?: string, home?: string): string {
  const inCwd = below(path, cwd)
  if (inCwd !== undefined) return inCwd.slice(1)
  const inHome = below(path, home)

  return inHome !== undefined ? `~${inHome}` : path
}

/** An instruction file as Claude Code loaded it: the fields of `InstructionFile` the pane uses. */
export type LoadedFile = { path: string; kind: string; content: string; parent?: string }

const KIND_LABELS: Record<string, string> = {
  managed: '組織の決まり',
  user: '全体の決まり',
  project: 'このプロジェクトの決まり',
  local: '自分だけの決まり',
}

/** The files Claude Code loaded, as the pane shows them: each with the files it imports, auto memory left out. */
export function docsFromLoaded(
  files: readonly LoadedFile[],
  show: (path: string) => string,
  loadedAt: number,
): RuleDoc[] {
  const shown = files.filter(file => file.kind !== 'memory')
  const byPath = new Map(shown.map(file => [file.path, file]))
  const rootOf = (file: LoadedFile): LoadedFile => {
    let at = file
    const seen = new Set([at.path])
    for (let up = at.parent === undefined ? undefined : byPath.get(at.parent); up && !seen.has(up.path); ) {
      seen.add(up.path)
      at = up
      up = at.parent === undefined ? undefined : byPath.get(at.parent)
    }

    return at
  }
  const groups = new Map<string, { root: LoadedFile; members: LoadedFile[] }>()
  for (const file of shown) {
    const root = rootOf(file)
    const group = groups.get(root.path) ?? { root, members: [] }
    group.members.push(file)
    groups.set(root.path, group)
  }

  return [...groups.values()].map(({ root, members }) => {
    const imported = members.filter(member => member !== root).map(member => baseName(member.path))

    return {
      label: KIND_LABELS[root.kind] ?? root.kind,
      path: imported.length > 0 ? `${show(root.path)} → ${imported.join('・')}` : show(root.path),
      sections: members.flatMap(member => parseRules(member.content)),
      files: members.map(member => member.path),
      loadedAt,
    }
  })
}

const GIT_COMMIT =
  /(?:^|[\s;&|(])git(?:\.exe)?(?:\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|--(?:git-dir|work-tree|namespace)(?:=|\s+)(?:"[^"]*"|'[^']*'|\S+)|--?[\w-]+(?:=\S+)?))*\s+commit(?![\w-])/g

/** How many `git commit` runs a shell command holds, global options such as `-C <folder>` allowed; a dry run is none. */
export function commitCount(command: string): number {
  let count = 0
  for (const m of command.matchAll(GIT_COMMIT)) {
    const args = command.slice((m.index ?? 0) + m[0].length).split(/[;&|\n]/, 1)[0] ?? ''
    if (!/(?:^|\s)--dry-run\b/.test(args)) count += 1
  }

  return count
}

export type AgentTally = { type: string; count: number; running: number }

/** Subagents counted by type, the most used first: `totals` counts every one, `list` the latest and the running. */
export function tallyAgents(list: readonly SubAgent[], totals: Readonly<Record<string, number>> = {}): AgentTally[] {
  const byType = new Map<string, AgentTally>()
  const rowOf = (type: string): AgentTally => {
    const row = byType.get(type) ?? { type, count: 0, running: 0 }
    byType.set(type, row)

    return row
  }
  for (const agent of list) {
    const row = rowOf(agent.type)
    row.count += 1
    if (agent.isRunning) row.running += 1
  }
  for (const [type, count] of Object.entries(totals)) {
    const row = rowOf(type)
    row.count = Math.max(row.count, count)
  }

  return [...byType.values()].sort((a, b) => b.count - a.count || a.type.localeCompare(b.type))
}

/** The branch line: a warning color when the copy is not on its default branch. */
export function branchLine(live: Live): { text: string; isWarn: boolean } {
  if (live.branch === undefined) return { text: '—', isWarn: false }
  if (live.branch === null) return { text: 'Git の管理外か、ブランチがない', isWarn: false }
  const where = live.repoName ? `${live.repoName} の ` : ''
  if (!live.defaultBranch) return { text: `${where}${live.branch}`, isWarn: false }
  if (live.branch === live.defaultBranch) return { text: `${where}${live.branch}（既定のブランチ）`, isWarn: false }

  return { text: `${where}${live.branch}（既定は ${live.defaultBranch}）`, isWarn: true }
}

export function clockTime(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')

  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const STATUS_LINE = /^(概要|仕様|更新)\s*[:：]\s*(.*)$/

/** A STATUS.md as the pane shows it: its 概要 and 更新 lines apart, the 仕様 line left out, its headed sections as rules are read. */
export function parseStatus(markdown: string): Pick<Status, 'summary' | 'updated' | 'sections'> {
  const out: Pick<Status, 'summary' | 'updated' | 'sections'> = { sections: [] }
  for (const section of parseRules(markdown)) {
    const items = section.items.filter(item => {
      const m = item.depth === 0 ? STATUS_LINE.exec(item.text) : null
      if (!m) return true
      if (m[1] === '概要') out.summary = m[2]
      if (m[1] === '更新') out.updated = m[2]

      return false
    })
    if (items.length > 0) out.sections.push({ ...section, items })
  }

  return out
}

/** Whole days from a `YYYY-MM-DD` date to `now`; undefined when the text holds no such date. */
export function daysSince(date: string | undefined, now: number): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date ?? '')
  if (!m) return undefined
  const then = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime()
  const today = new Date(now)
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()

  return Math.round((start - then) / 86_400_000)
}

/** The uncommitted line: what is not committed and what no remote holds. */
export function changesLine(live: Live): string | undefined {
  if (live.changes === undefined) return undefined
  const pushed = live.unpublished ? `・push していないコミット ${live.unpublished} 件` : ''
  if (live.changes === 0) return live.unpublished ? `未コミット: なし${pushed}` : '未コミット: なし'

  return `未コミット: ${live.changes} ファイル${pushed}`
}
