const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']

const EFFORT_LABELS = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'xHigh',
  max: 'Max',
  ultra: 'Ultra',
}

const CLAUDE_ADAPTIVE_PREFIXES = [
  'claude-fable-5',
  'claude-opus-5',
  'claude-sonnet-5',
  'claude-haiku-5',
  'claude-opus-4-8',
  'claude-opus-4-7',
]

const CLAUDE_EXTENDED_PREFIXES = [
  'claude-opus-4-',
  'claude-sonnet-4-6',
  'claude-haiku-4-5',
  'claude-sonnet-4-5',
  'claude-3-7',
]

const OLLAMA_REASONING_PREFIXES = [
  'deepseek-r1',
  'deepseek-reasoner',
  'qwen3',
  'phi4-reasoning',
  'qwq',
  'gemma4',
  'gpt-oss',
]

/**
 * Return supported reasoning effort tiers for direct API / Ollama models.
 * CLI providers (`antigravity`, `claude_code`, `codex`) encode variants in PROVIDER_CONFIG.
 */
export function getApiEffortTiers(provider, model) {
  const p = String(provider || '').trim().toLowerCase()
  const m = String(model || '').trim().toLowerCase()
  if (!p || !m) return []

  if (p === 'openai') {
    if (m.startsWith('gpt-6-') || m.startsWith('gpt-6.') || m === 'gpt-6') {
      return ['low', 'medium', 'high', 'xhigh']
    }
    if (m.startsWith('gpt-5') || m.startsWith('o1') || m.startsWith('o3') || m.startsWith('o4')) {
      return ['low', 'medium', 'high']
    }
    return []
  }

  if (p === 'claude') {
    if (CLAUDE_ADAPTIVE_PREFIXES.some(prefix => m.startsWith(prefix))) {
      return ['low', 'medium', 'high', 'xhigh', 'max']
    }
    if (CLAUDE_EXTENDED_PREFIXES.some(prefix => m.startsWith(prefix))) {
      return ['low', 'medium', 'high']
    }
    return []
  }

  if (p === 'gemini') {
    if (m.startsWith('gemini-4-') || m.startsWith('gemini-helium') || m.startsWith('gemini-3') || m.startsWith('gemini-2.5')) {
      return ['low', 'medium', 'high']
    }
    return []
  }

  if (p === 'ollama') {
    const base = m.split('/').pop()
    if (OLLAMA_REASONING_PREFIXES.some(prefix => base.startsWith(prefix)) || base.includes('reasoning')) {
      return ['low', 'medium', 'high']
    }
    return []
  }

  return []
}

export function normalizeApiEffort(effort, tiers) {
  if (!Array.isArray(tiers) || tiers.length === 0) return null
  const raw = typeof effort === 'string' ? effort.trim().toLowerCase() : ''
  if (raw && tiers.includes(raw)) return raw
  const rank = EFFORT_ORDER.indexOf(raw)
  if (rank >= 0) {
    // Clamp requested tier to the highest supported tier at or below it.
    let best = null
    for (const tier of tiers) {
      if (EFFORT_ORDER.indexOf(tier) <= rank) best = tier
    }
    if (best) return best
  }
  return tiers.includes('medium') ? 'medium' : tiers[0]
}

export function formatEffortTierLabel(tier) {
  return EFFORT_LABELS[String(tier || '').trim().toLowerCase()] || String(tier || '')
}

export function extractVariantEffort(variant) {
  if (!variant || !variant.group || !variant.label || !variant.label.includes(' · ')) {
    return null
  }
  return variant.label.split(' · ').pop().trim().toLowerCase() || null
}

export function findVariantForEffort(variants, targetEffort) {
  if (!Array.isArray(variants) || variants.length === 0) return null
  const tiers = variants.map(extractVariantEffort).filter(Boolean)
  const resolved = normalizeApiEffort(targetEffort, tiers)
  if (!resolved) return null
  return variants.find(variant => extractVariantEffort(variant) === resolved) || null
}
