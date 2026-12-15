// Titles for the document chips of targets that only know paper ids (compare, whiteboard).
import { t } from '../i18n.js'

/** Returns id => title. An unknown id reads '…' and is loaded once; the chips redraw when it arrives. */
export function createDocTitles(loadDocument) {
  const titles = new Map()
  return id => {
    if (!titles.has(id)) {
      titles.set(id, '…')
      loadDocument(id)
        .then(doc => doc.metadata?.title || doc.filename || id, () => t('chat:compare.deletedPaper'))
        .then(title => {
          titles.set(id, title)
          document.dispatchEvent(new CustomEvent('easypaper:ai-context-changed'))
        })
    }
    return titles.get(id)
  }
}
