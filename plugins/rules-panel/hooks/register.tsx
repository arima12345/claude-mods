import { atom, read, update } from 'claude-code'
import type { EngineInterface, InstructionFile, Register } from 'claude-code'

import type { Edits, Live, RuleDoc, RuleItem, RuleSection, Rules, Status, SubAgent } from '../types'
import {
  baseName,
  branchLine,
  changesLine,
  clockTime,
  commitCount,
  configDirOf,
  daysSince,
  dirOf,
  displayPath,
  docsFromLoaded,
  gist,
  importsOf,
  joinPath,
  modeLabel,
  modelLabel,
  parseRules,
  parseStatus,
  resolveImport,
  tallyAgents,
} from './rules'

const PANE = 'rules-panel'
const TITLE = '決まりと動き'
const RECENT_AGENTS = 3
const KEPT_AGENTS = 50
const MOVED = '作業フォルダを移ったとき'
const DONE = 'できていること'
const STATUS_FILE = /(^|[\\/])STATUS\.md$/i
const STALE_DAYS = 7
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const NO_EDITS: Edits = { main: 0, sub: 0 }

const NO_RULES: Rules = { docs: [], loadedAt: 0, source: 'none' }

// Change a tag when that value's fields change: it declines what an earlier version stored.
const rules = atom({ plugin: 'rules-panel', key: 'rules' } as const, NO_RULES, { shape: 'rules-3' })
const live = atom({ plugin: 'rules-panel', key: 'live' } as const, { commits: 0 } as Live, { shape: 'live-2' })
const agents = atom({ plugin: 'rules-panel', key: 'agents' } as const, [] as SubAgent[], { shape: 'agents-1' })
const totals = atom({ plugin: 'rules-panel', key: 'totals' } as const, {} as Record<string, number>, {
  shape: 'totals-1',
})
const status = atom({ plugin: 'rules-panel', key: 'status' } as const, { state: 'none', sections: [] } as Status, {
  shape: 'status-1',
})
const edits = atom({ plugin: 'rules-panel', key: 'edits' } as const, NO_EDITS, { shape: 'edits-1' })
const open = atom({ plugin: 'rules-panel', key: 'open' } as const, {} as Record<string, boolean>, { shape: 'open-1' })
const isFull = atom({ plugin: 'rules-panel', key: 'isFull' } as const, false, { shape: 'full-1' })

type Places = { cwd?: string; configDir?: string; home?: string }

/** The session's folder, the configuration folder (where the main transcript lies) and home above it. */
async function placesOf($: EngineInterface): Promise<Places> {
  const [info, cwd] = await Promise.all([
    $.session.info().catch(() => undefined),
    $.session.cwd().catch(() => undefined),
  ])
  const configDir = info?.transcriptPath ? configDirOf(info.transcriptPath) : undefined

  return { cwd, configDir, home: configDir ? dirOf(configDir) || undefined : undefined }
}

/** How the pane writes a path: from the session's folder, else from home. */
function shower(places: Places): (path: string) => string {
  return path => displayPath(path, places.cwd, places.home)
}

/** Reads one rules file from disk and the files it imports; undefined when the file is not there. */
async function readDoc(
  $: EngineInterface,
  label: string,
  path: string,
  places: Places,
  loadedAt: number,
): Promise<RuleDoc | undefined> {
  let text: string
  try {
    text = await $.fs.read(path)
  } catch {
    return undefined
  }
  const sections = parseRules(text)
  const followed: string[] = []
  const files = [path]
  for (const target of importsOf(text)) {
    const resolved = resolveImport(path, target, places.configDir)
    if (!resolved) continue
    try {
      sections.push(...parseRules(await $.fs.read(resolved)))
      followed.push(target)
      files.push(resolved)
    } catch {
      // An import that cannot be read is left out; the file itself still shows.
    }
  }
  const shown = shower(places)(path)

  return {
    label,
    path: followed.length > 0 ? `${shown} → ${followed.join('・')}` : shown,
    sections,
    files,
    loadedAt,
  }
}

/** The global rules file and the project's, read from disk: what the pane shows until Claude Code has loaded them. */
async function loadFromFiles($: EngineInterface): Promise<void> {
  const [places, loadedAt] = await Promise.all([placesOf($), $.clock.now()])
  const docs: RuleDoc[] = []
  if (places.configDir) {
    const global = await readDoc($, '全体の決まり', joinPath(places.configDir, 'CLAUDE.md'), places, loadedAt)
    if (global) docs.push(global)
  }
  const project =
    (await readDoc($, 'このプロジェクトの決まり', 'CLAUDE.md', places, loadedAt)) ??
    (await readDoc($, 'このプロジェクトの決まり', 'AGENTS.md', places, loadedAt))
  if (project) docs.push(project)
  // What Claude Code loaded wins over what the disk says.
  await update($, rules, (r): Rules => (r.source === 'context' ? r : { docs, loadedAt, source: 'files' }))
}

/**
 * The instruction files Claude Code put into this conversation: what the pane
 * shows from then on. After a move to another folder the conversation keeps
 * what it holds and takes in only the files new to it.
 */
async function noteLoaded($: EngineInterface, files: readonly InstructionFile[], isMove: boolean): Promise<void> {
  const [places, loadedAt] = await Promise.all([placesOf($), $.clock.now()])
  const show = shower(places)
  await update($, rules, (r): Rules => {
    if (!isMove || r.source !== 'context') return { docs: docsFromLoaded(files, show, loadedAt), loadedAt, source: 'context' }
    const held = new Set(r.docs.flatMap(doc => doc.files))
    const added = docsFromLoaded(
      files.filter(file => !held.has(file.path)),
      show,
      loadedAt,
    ).map(doc => ({ ...doc, addedBy: MOVED }))

    return added.length === 0 ? r : { ...r, docs: [...r.docs, ...added] }
  })
}

/** A rules file Claude Code took in partway: a sub-folder's CLAUDE.md, or a rule whose paths matched a file read. */
async function noteAdded($: EngineInterface, path: string, kind: string, trigger: string | undefined): Promise<void> {
  const isSkipped = (r: Rules) => r.source !== 'context' || r.docs.some(doc => doc.files.includes(path))
  if (isSkipped(await read($, rules))) return
  const [content, places, loadedAt] = await Promise.all([$.fs.read(path), placesOf($), $.clock.now()])
  const [doc] = docsFromLoaded([{ path, kind: kind.toLowerCase(), content }], shower(places), loadedAt)
  if (!doc) return
  const added: RuleDoc = { ...doc, addedBy: trigger ? `${baseName(trigger)} を読んだとき` : '' }
  await update($, rules, r => (isSkipped(r) ? r : { ...r, docs: [...r.docs, added] }))
}

/** Marks the loaded rules whose files changed on disk since: Claude Code reads them again at a compaction or a new conversation. */
async function markChanged($: EngineInterface): Promise<void> {
  const seen = await read($, rules)
  if (seen.source !== 'context') return
  const times = new Map<string, number>()
  await Promise.all(
    [...new Set(seen.docs.flatMap(doc => doc.files))].map(async path => {
      const stat = await $.fs.stat(path).catch(() => undefined)
      // A file that is gone counts as changed.
      times.set(path, stat ? stat.mtimeMs : Infinity)
    }),
  )
  await update($, rules, r => {
    if (r.source !== 'context') return r
    const docs = r.docs.map(doc => ({
      ...doc,
      isChanged: doc.files.some(file => (times.get(file) ?? 0) > doc.loadedAt),
    }))

    return docs.every((doc, i) => doc.isChanged === Boolean(r.docs[i]?.isChanged)) ? r : { ...r, docs }
  })
}

/** The branch, and the STATUS.md at the root of the copy the session works in (a worktree's own), else in its folder. */
async function refreshRepo($: EngineInterface): Promise<void> {
  const copy = await $.vcs.detect({ path: '.' }).catch(() => null)
  await update($, live, l => ({
    ...l,
    branch: copy ? copy.branch : null,
    defaultBranch: copy ? copy.defaultBranch : null,
    repoName: copy ? baseName(copy.mainRoot ?? copy.root) : undefined,
  }))
  if (copy) {
    const held = await $.vcs.status({ path: copy.root, vcs: copy.vcs }).catch(() => undefined)
    const known = held && held.unknown === undefined ? held : undefined
    await update($, live, l => ({ ...l, changes: known?.changes.length, unpublished: known?.unpublished }))
  }
  const root = copy ? copy.root : await $.session.cwd().catch(() => undefined)
  if (!root) return
  const path = joinPath(root, 'STATUS.md')
  const text = await $.fs.read(path).catch(() => undefined)
  const next: Status =
    text === undefined ? { state: 'missing', path, sections: [] } : { state: 'found', path, ...parseStatus(text) }
  await update($, status, () => next)
}

type Meta = { model?: string | undefined; effort?: string | undefined; permissionMode?: string | undefined }

/** Notes what the main session runs on; what is not given stays as it was. */
async function noteMeta($: EngineInterface, meta: Meta): Promise<void> {
  const { model, effort, permissionMode } = meta
  if (!model && !effort && !permissionMode) return
  await update($, live, l => {
    const next = {
      ...l,
      model: model || l.model,
      effort: effort || l.effort,
      permissionMode: permissionMode || l.permissionMode,
    }

    return next.model === l.model && next.effort === l.effort && next.permissionMode === l.permissionMode ? l : next
  })
}

/** What a classic hook's input says of the main session; a subagent's says nothing of it. */
function metaOf(e: { agent_id?: string; model?: string; effort?: { level: string }; permission_mode?: string }): Meta {
  return e.agent_id ? {} : { model: e.model, effort: e.effort?.level, permissionMode: e.permission_mode }
}

/** Which sections were left open, as an earlier session kept them. */
async function loadOpen($: EngineInterface): Promise<void> {
  const saved: unknown = await $.store.get('open')
  if (!saved || typeof saved !== 'object') return
  const kept = Object.fromEntries(Object.entries(saved).filter(([, v]) => typeof v === 'boolean')) as Record<string, boolean>
  await update($, open, o => ({ ...kept, ...o }))
}

/** Opens or closes a section, and keeps the choice for later sessions. */
async function toggleOpen($: EngineInterface, key: string, isOpenAtFirst: boolean): Promise<void> {
  await update($, open, o => ({ ...o, [key]: !(o[key] ?? isOpenAtFirst) }))
  await $.store.set('open', await read($, open)).catch(() => {})
}

/** Reads afresh what the pane shows: the rules (or whether their files changed), the branch, the model. */
async function refresh($: EngineInterface): Promise<void> {
  const seen = await read($, rules).catch(() => NO_RULES)
  await Promise.all([
    (seen.source === 'context' ? markChanged($) : loadFromFiles($)).catch(() => {}),
    refreshRepo($).catch(() => {}),
    $.session
      .model()
      .then(model => noteMeta($, { model }))
      .catch(() => {}),
  ])
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    try {
      await $.command.register({ name: 'rules', description: '今の決まりと Claude の動きをパネルに出す' })
    } catch {
      // The pane is extra: a session starts whatever happens here.
    }
    // The pane fills in as the reads come back: the session does not wait for git or the files.
    void refresh($).catch(() => {})
    void loadOpen($).catch(() => {})
    void $.ui.open({ id: PANE, title: TITLE }).catch(() => {})

    return next(e)
  })

  on('command.run', { command: 'rules' }, async $ => {
    void refresh($).catch(() => {})
    await $.ui.open({ id: PANE, title: TITLE })

    return { text: '決まりと動きのパネルを開きました。' }
  })

  // The instruction files Claude Code puts into the conversation: at its start, again after a compaction or /clear,
  // and, with claudeMd the only block, when the session moves to another folder.
  on('prompt.context', async ($, e, next) => {
    const result = await next(e)
    try {
      const files = result.instructionFiles ?? e.instructionFiles
      const isMove = e.blocks.length > 0 && e.blocks.every(block => block.name === 'claudeMd')
      if (files) await noteLoaded($, files, isMove)
    } catch {
      // Watching only: the context goes on as it came.
    }

    return result
  })

  // A sub-folder's CLAUDE.md, or a rule whose paths match, taken in as the main session reads a file there.
  on('classic.InstructionsLoaded', async ($, e, next) => {
    if (!e.agent_id && (e.load_reason === 'nested_traversal' || e.load_reason === 'path_glob_match')) {
      // The file is read after the hook returns: loading goes on without waiting for the disk.
      void noteAdded($, e.file_path, e.memory_type, e.trigger_file_path).catch(() => {})
    }

    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId) {
      const id = e.agentId
      await update($, agents, list => list.map(a => (a.id === id ? { ...a, isRunning: true } : a))).catch(() => {})
    } else {
      // A new prompt: the branch, the model and the rules files may have moved. The turn does not wait.
      void refresh($).catch(() => {})
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId) {
      const id = e.agentId
      await update($, agents, list => list.map(a => (a.id === id ? { ...a, isRunning: false } : a))).catch(() => {})
    } else {
      // The turn's edits show in the uncommitted count: read after the turn, not waited for.
      void refreshRepo($).catch(() => {})
    }

    return next(e)
  })

  // The model, effort and permission mode: at the start, at each prompt, at each turn's end.
  on('classic.SessionStart', async ($, e, next) => {
    await noteMeta($, metaOf(e)).catch(() => {})

    return next(e)
  })
  on('classic.UserPromptSubmit', async ($, e, next) => {
    await noteMeta($, metaOf(e)).catch(() => {})

    return next(e)
  })
  on('classic.Stop', async ($, e, next) => {
    await noteMeta($, metaOf(e)).catch(() => {})

    return next(e)
  })

  // Each successful edit, by the main session or a subagent (`agent_id`): how much was handed over.
  on('classic.PostToolUse', async ($, e, next) => {
    if (EDIT_TOOLS.has(e.tool_name)) {
      const isSub = Boolean(e.agent_id)
      await update($, edits, c => (isSub ? { ...c, sub: c.sub + 1 } : { ...c, main: c.main + 1 })).catch(() => {})
    }

    return next(e)
  })

  // The pane only watches: a spawn goes ahead whatever happens here.
  on('agent.spawn', async ($, e, next) => {
    const spawned = await next(e)
    if (!spawned.deny && spawned.agentId) {
      const agent: SubAgent = {
        id: spawned.agentId,
        type: e.fork ? 'fork' : e.subagentType || 'general-purpose',
        description: e.description,
        isRunning: true,
      }
      await Promise.all([
        update($, agents, list => [...list.filter(a => a.id !== agent.id), agent].slice(-KEPT_AGENTS)),
        update($, totals, counts => ({ ...counts, [agent.type]: (counts[agent.type] ?? 0) + 1 })),
        // The mode is the parent's: the main session's only when main spawned it.
        e.parentAgentId ? undefined : noteMeta($, { permissionMode: e.permissionMode }),
      ]).catch(() => {})
    }

    return spawned
  })

  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    try {
      const tool: string = e.tool
      const input = e as { command?: unknown; file_path?: unknown; notebook_path?: unknown }
      const command = tool === 'Bash' || tool === 'PowerShell' ? input.command : undefined
      const file = input.file_path ?? input.notebook_path
      const isGit = typeof command === 'string' && /\bgit\b/.test(command)
      if (isGit) {
        const made = ran.deny || ran.isError ? 0 : commitCount(command)
        if (made > 0) await update($, live, l => ({ ...l, commits: l.commits + made }))
      }
      const touchesStatus =
        (typeof file === 'string' && STATUS_FILE.test(file)) || (typeof command === 'string' && /STATUS\.md/i.test(command))
      if (isGit || touchesStatus) {
        // A checkout or an edit of STATUS.md shows soon after: the result does not wait for git or the disk.
        void refreshRepo($).catch(() => {})
      }
    } catch {
      // Watching only: the call's result goes back as it came.
    }

    return ran
  })

  // A /clear or a resume starts another conversation: what this one did, and the rules it loaded, go with it.
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume') {
      await Promise.all([
        update($, live, l => ({ ...l, commits: 0 })),
        update($, agents, () => []),
        update($, totals, () => ({})),
        update($, edits, () => NO_EDITS),
        update($, rules, () => NO_RULES),
      ]).catch(() => {})
      void refresh($).catch(() => {})
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const [st, r, l, subs, counts, full, done, opened, now] = await Promise.all([
      read($, status),
      read($, rules),
      read($, live),
      read($, agents),
      read($, totals),
      read($, isFull),
      read($, edits),
      read($, open),
      $.clock.now(),
    ])
    const tally = tallyAgents(subs, counts)
    const branch = branchLine(l)
    const recent = subs.slice(-RECENT_AGENTS).reverse()
    const used =
      tally.length === 0
        ? 'まだ使っていない'
        : tally.map(t => `${t.type} ${t.count}${t.running > 0 ? `（実行中 ${t.running}）` : ''}`).join('・')
    const empty = r.source === 'none' ? 'まだ読み込んでいない' : '決まりのファイルが見つからない'
    const source = r.source === 'context' ? ' Claude が読み込んだ内容' : 'ファイルから読んだ内容'
    // The mark sits in its own column, so a long item wraps under its text, not under the mark.
    const bullet = (depth: number, text: string, color?: 'yellow', isDim?: boolean) => (
      <Box flexDirection="row">
        <Box flexShrink={0}>
          <Text color={color} dimColor={isDim}>
            {'　'.repeat(depth)}・
          </Text>
        </Box>
        <Box flexGrow={1} flexShrink={1}>
          <Text color={color} dimColor={isDim}>
            {text}
          </Text>
        </Box>
      </Box>
    )
    const line = (item: RuleItem) => bullet(item.depth + 1, full ? item.text : gist(item.text))
    const shown = (section: RuleSection) => (
      <Box flexDirection="column">
        {section.heading !== '' ? <Text bold>■ {section.heading}</Text> : null}
        {section.items.map(line)}
      </Box>
    )
    const opener = (key: string, isOpenAtFirst: boolean) => {
      const isOpen = opened[key] ?? isOpenAtFirst

      return {
        isOpen,
        button: (
          <Button
            key={`open:${key}`}
            label={isOpen ? '閉じる' : '開く'}
            onPress={() => toggleOpen($, key, isOpenAtFirst)}
          />
        ),
      }
    }
    const outline = (sections: readonly RuleSection[]) =>
      sections.length === 0
        ? '項目なし'
        : sections.map(section => `${section.heading || '見出しなし'} ${section.items.length}`).join('・')

    const alerts: string[] = []
    const changedDocs = r.docs.filter(doc => doc.isChanged).length
    if (changedDocs > 0) alerts.push(`決まりのファイルが読み込んだあとに変わった（${changedDocs} 件）。/compact か新しい会話で反映`)
    if (branch.isWarn) alerts.push(`既定でないブランチ（${l.branch ?? ''}）で作業している`)
    const age = st.state === 'found' ? daysSince(st.updated, now) : undefined
    const isStale = age !== undefined && age > STALE_DAYS
    if (isStale) alerts.push(`STATUS.md の更新が ${age} 日前（${st.updated ?? ''}）`)
    if (st.state === 'missing' && l.repoName !== undefined) alerts.push('STATUS.md がない')
    const uncommitted = changesLine(l)
    const edited = done.main + done.sub === 0 ? 'まだない' : `メイン ${done.main}・サブエージェント ${done.sub}`

    return (
      <Box flexDirection="column" gap="sm">
        {alerts.length > 0 ? (
          <Box flexDirection="column">
            <Text bold color="yellow">
              気になる点
            </Text>
            {alerts.map(alert => bullet(0, alert, 'yellow'))}
          </Box>
        ) : null}
        {st.state === 'none' ? null : (
          <Box flexDirection="column">
            <Text bold color={isStale ? 'yellow' : undefined}>
              このプロジェクト{st.updated ? `（${st.updated} 更新）` : ''}
            </Text>
            {st.state === 'missing' ? <Text dimColor>STATUS.md がない</Text> : null}
            {st.summary ? <Text>{full ? st.summary : gist(st.summary)}</Text> : null}
            {st.sections.map(section => {
              const fold = opener(`status:${section.heading}`, section.heading !== DONE)

              return (
                <Box flexDirection="column">
                  <Box gap="sm">
                    <Text bold>
                      ■ {section.heading || '見出しなし'}
                      {fold.isOpen ? '' : ` ${section.items.length}件`}
                    </Text>
                    {fold.button}
                  </Box>
                  {fold.isOpen ? section.items.map(line) : null}
                </Box>
              )
            })}
          </Box>
        )}
        <Box flexDirection="column">
          <Text bold>今の動き（このセッション）</Text>
          <Text>
            モデル: {modelLabel(l.model)}
            {l.effort ? `・effort ${l.effort}` : ''}
          </Text>
          {l.permissionMode ? <Text>権限モード: {modeLabel(l.permissionMode)}</Text> : null}
          <Text color={branch.isWarn ? 'yellow' : undefined}>ブランチ: {branch.text}</Text>
          <Text>コミット: {l.commits} 件</Text>
          {uncommitted ? <Text>{uncommitted}</Text> : null}
          <Text dimColor={done.main + done.sub === 0}>編集: {edited}</Text>
          <Text dimColor={tally.length === 0}>サブエージェント: {used}</Text>
          {recent.map(a =>
            bullet(1, `${a.type}${a.isRunning ? '（実行中）' : ''}: ${a.description}`, undefined, !a.isRunning),
          )}
        </Box>
        <Box flexDirection="column">
          <Box gap="sm">
            <Text bold>今の決まり</Text>
            <Button key="full" label={full ? '要点だけ' : '全文'} onPress={() => update($, isFull, v => !v)} />
            <Button key="reload" label="更新" onPress={() => refresh($)} />
          </Box>
          {r.docs.length === 0 ? <Text dimColor>{empty}</Text> : null}
          {r.docs.map(doc => {
            const fold = opener(`doc:${doc.path}`, false)

            return (
            <Box flexDirection="column">
              <Box gap="sm">
                <Text bold color="green">
                  {doc.label}
                </Text>
                {fold.button}
              </Box>
              <Text dimColor>{doc.path}</Text>
              {doc.addedBy !== undefined ? (
                <Text dimColor>
                  途中で読み込み（{clockTime(doc.loadedAt)}
                  {doc.addedBy ? `、${doc.addedBy}` : ''}）
                </Text>
              ) : null}
              {doc.isChanged ? <Text color="yellow">読み込んだあとに変更あり（/compact か新しい会話で反映）</Text> : null}
              {fold.isOpen ? doc.sections.map(shown) : <Text dimColor>{outline(doc.sections)}</Text>}
            </Box>
            )
          })}
          {r.loadedAt > 0 ? (
            <Text dimColor>
              {clockTime(r.loadedAt)} に{source}
            </Text>
          ) : null}
        </Box>
      </Box>
    )
  })
}
