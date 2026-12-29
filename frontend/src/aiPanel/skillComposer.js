/** Pure helpers for AI Panel skill discovery, slash-command parsing, and sandbox bridge scoping. */

export const DEFAULT_SKILLS = Object.freeze([
  Object.freeze({
    name: 'a2ui',
    description:
      'Render interactive visual widgets (architecture diagrams, formula explorers with sliders, algorithm steppers, charts, heatmaps, comparison tables, timelines, quizzes, checklists, custom sandboxes). Prefer this over Mermaid or ASCII art whenever a visual or interactive widget helps the reader.',
    surfaces: Object.freeze(['single', 'compare', 'graph']),
    user_invocable: true,
    setting_flag: 'enable_ui',
  }),
])

const TARGET_SURFACE_MAP = new Map([
  ['document', 'single'],
  ['compare', 'compare'],
  ['graph', 'graph'],
])

const SETTING_FLAG_PREF_KEYS = new Map([
  ['enable_ui', 'enableUi'],
  ['enable_sandbox_visual', 'enableSandboxVisual'],
])

/** Slash commands that run the a2ui skill in one format. The composer button leaves the format to the model. */
const VISUAL_FORMATS = ['a2ui', 'sandbox']

const SLASH_TRIGGER_RE = /^\s*\/([a-z][a-z0-9_-]{0,31})\s+([\s\S]*)$/i
const SLASH_PREFIX_RE = /^\s*\/([a-z][a-z0-9_-]{0,31})(?:\s+([\s\S]*))?$/i

/** Map an AI Panel target kind to its backend skill surface identifier. */
export function surfaceForTargetKind(kind) {
  return TARGET_SURFACE_MAP.get(kind) || null
}

function isSettingFlagEnabled(settingFlag, uiPrefs) {
  if (!settingFlag) return true
  const prefKey = SETTING_FLAG_PREF_KEYS.get(settingFlag) || settingFlag
  return Boolean(uiPrefs?.[prefKey])
}

function findAvailableSkill(rawName, availableSkills) {
  if (!rawName || !Array.isArray(availableSkills)) return null
  const needle = rawName.toLowerCase()
  return availableSkills.find((skill) => (
    typeof skill?.name === 'string'
    && skill.user_invocable !== false
    && skill.name.toLowerCase() === needle
  )) || null
}

function findSlashSkill(rawName, availableSkills) {
  const name = rawName.toLowerCase()
  const visualFormat = VISUAL_FORMATS.includes(name) ? name : null
  const skill = findAvailableSkill(visualFormat ? 'a2ui' : name, availableSkills)
  return skill && { skillName: skill.name, visualFormat }
}

function docIdsFromAdapter(adapter, target, contextOptions) {
  const docs = adapter.docs(target, contextOptions) || []
  return docs.map((doc) => doc?.id).filter((id) => typeof id === 'string' && id.trim())
}

/** Return user-invocable skills active for the given target kind and UI preferences. */
export function availableSkillsForTarget(skills, targetKind, uiPrefs = {}) {
  const surface = surfaceForTargetKind(targetKind)
  if (!surface || !Array.isArray(skills)) return []
  return skills.filter((skill) => (
    typeof skill?.name === 'string'
    && skill.name.trim().length > 0
    && skill.user_invocable !== false
    && Array.isArray(skill.surfaces)
    && skill.surfaces.includes(surface)
    && isSettingFlagEnabled(skill.setting_flag, uiPrefs)
  ))
}

/** The commands that fit what is typed so far: all of them for a bare `/`, none unless the input is just the start of a name. */
export function listSlashCommands(inputValue, availableSkills, { enableSandboxVisual = false } = {}) {
  const typed = /^\s*\/([a-z0-9_-]*)$/i.exec(inputValue)?.[1].toLowerCase()
  if (typed == null) return []
  return availableSkills
    .flatMap(({ name, description }) => (name === 'a2ui' ? VISUAL_FORMATS : [name]).map((command) => ({ name: command, description })))
    .filter(({ name }) => name.startsWith(typed) && (name !== 'sandbox' || enableSandboxVisual))
}

/** Parse a leading `/skill ` prefix once trailing whitespace is typed so the composer can activate a chip. */
export function extractInlineSlashSkillTrigger(inputValue, availableSkills) {
  if (typeof inputValue !== 'string' || !Array.isArray(availableSkills) || !availableSkills.length) {
    return null
  }
  const match = SLASH_TRIGGER_RE.exec(inputValue)
  if (!match) return null
  const matched = findSlashSkill(match[1], availableSkills)
  return matched && { ...matched, remainder: match[2] ?? '' }
}

/** Merge active composer chips with an optional leading `/skill` prefix into a normalized submission payload. */
export function resolveSubmissionSkills(text, activeSkills, availableSkills) {
  const rawText = typeof text === 'string' ? text : ''
  const ordered = []
  const seen = new Set()
  const addSkill = (name) => {
    const matched = findAvailableSkill(name, availableSkills)
    if (!matched || seen.has(matched.name)) return
    seen.add(matched.name)
    ordered.push(matched.name)
  }

  let cleanedText = rawText.trim()
  let activateOnly = false
  let visualFormat = null
  const match = SLASH_PREFIX_RE.exec(rawText)
  if (match) {
    const slashSkill = findSlashSkill(match[1], availableSkills)
    if (slashSkill) {
      addSkill(slashSkill.skillName)
      visualFormat = slashSkill.visualFormat
      cleanedText = (match[2] || '').trim()
      // A bare `/skill` command activates the chip instead of dispatching an empty question.
      activateOnly = cleanedText.length === 0
    }
  }

  for (const name of activeSkills || []) {
    if (typeof name === 'string') addSkill(name)
  }

  return {
    requestedSkills: ordered,
    visualFormat,
    text: cleanedText,
    activateOnly,
  }
}

/** Build the strict `SandboxVisual` bridge allowlist and page metadata for the active AI Panel target. */
export function buildSandboxBridgeContext({ target = null, adapter = null, contextOptions = {}, totalPages = 0 } = {}) {
  const empty = { allowedDocIds: new Set(), totalPagesByDoc: {}, defaultDocId: null }
  if (!target?.kind) return empty

  if (target.kind === 'document') {
    const docId = typeof target.id === 'string' && target.id.trim() ? target.id.trim() : null
    if (!docId) return empty
    return {
      allowedDocIds: new Set([docId]),
      totalPagesByDoc: { [docId]: Number(totalPages) || 0 },
      defaultDocId: docId,
    }
  }

  if (target.kind === 'compare') {
    const excluded = contextOptions?.excluded
    const docIds = typeof adapter?.docs === 'function'
      ? docIdsFromAdapter(adapter, target, contextOptions)
      : String(target.id || '')
          .split(',')
          .map((id) => id.trim())
          .filter((id) => id && !excluded?.has?.(id))
    return {
      allowedDocIds: new Set(docIds),
      totalPagesByDoc: {},
      defaultDocId: null,
    }
  }

  if (target.kind === 'graph') {
    if (contextOptions?.onScreen === false) return empty
    const docIds = typeof adapter?.docs === 'function'
      ? docIdsFromAdapter(adapter, target, contextOptions)
      : []
    const ctx = typeof adapter?.getContext === 'function'
      ? (adapter.getContext(target, contextOptions) || {})
      : {}
    const primary = typeof ctx.primaryDocId === 'string' && ctx.primaryDocId.trim()
      ? ctx.primaryDocId.trim()
      : null
    return {
      allowedDocIds: new Set(docIds),
      totalPagesByDoc: {},
      defaultDocId: primary,
    }
  }

  return empty
}
