export const UI_SCALE_STORAGE_KEY = 'easypaper_ui_scale'
export const DEFAULT_UI_SCALE = 1
export const UI_SCALE_OPTIONS = Object.freeze([0.8, 0.9, 1, 1.1, 1.25])

export function normalizeUiScale(value) {
  const parsed = Number.parseFloat(value)
  return UI_SCALE_OPTIONS.includes(parsed) ? parsed : DEFAULT_UI_SCALE
}

export function loadUiScale(storage = localStorage) {
  return normalizeUiScale(storage.getItem(UI_SCALE_STORAGE_KEY))
}

export function saveUiScale(value, storage = localStorage) {
  const scale = normalizeUiScale(value)
  storage.setItem(UI_SCALE_STORAGE_KEY, String(scale))
  return scale
}

export function syncSelectValue(control, value) {
  if (!control) return ''

  const nextValue = String(value)
  for (const option of control.options) {
    const isSelected = option.value === nextValue
    option.selected = isSelected
    option.defaultSelected = isSelected
    option.toggleAttribute('selected', isSelected)
  }
  control.value = nextValue
  // Programmatic value changes do not emit change or trigger MutationObserver.
  control._customSelectPicker?.refresh()
  return control.value
}

export function syncUiScaleControl(control, storage = localStorage) {
  const scale = loadUiScale(storage)
  syncSelectValue(control, scale)
  return scale
}

export function applyUiScale(value, root = document.documentElement) {
  const scale = normalizeUiScale(value)
  root.style.zoom = String(scale)
  return scale
}

// Where a fixed menu lands at left/top 0 and how many viewport px one of its style px is (they differ per
// browser with a UI scale). The opening animation is off meanwhile, because it moves and shrinks the menu.
export function measureFixedMenu(menu) {
  menu.style.animation = 'none'
  menu.style.left = menu.style.top = '0px'
  const origin = menu.getBoundingClientRect()
  menu.style.left = '100px'
  const ratio = (menu.getBoundingClientRect().left - origin.left) / 100 || 1
  menu.style.animation = ''
  return { origin, ratio }
}
