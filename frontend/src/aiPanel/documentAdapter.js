// The `document` target: one paper or document tab, backed by its iframe runtime.
export function createDocumentAdapter() {
  return {
    kind: 'document',
    targetOf(tab) {
      return tab?.kind === 'document' ? { kind: 'document', id: tab.target, label: tab.title } : null
    },
  }
}
