// Fonts and KaTeX ship inside the app so reading works offline and the UI
// makes no third-party requests (CDNs would otherwise see every app launch).
import 'pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css'
import '@fontsource-variable/source-serif-4/opsz.css'
import '@fontsource-variable/source-serif-4/opsz-italic.css'
import '@fontsource-variable/noto-serif-kr/index.css'
import '@fontsource-variable/jetbrains-mono/index.css'
import 'katex/dist/katex.min.css'
import katex from 'katex'
import renderMathInElement from 'katex/contrib/auto-render'
import 'katex/contrib/copy-tex'

window.katex = katex
window.renderMathInElement = renderMathInElement
