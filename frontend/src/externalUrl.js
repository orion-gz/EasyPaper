// Tauri 데스크탑 webview는 보안상 window.open()/target="_blank"로 외부
// URL을 새 탭으로 열어주지 않는다(웹 브라우저와 달리 시스템 기본 브라우저를
// 열 권한이 없음) - Google Scholar 검색/참고문헌 링크가 데스크탑 앱에서만
// 아무 반응 없던 원인. @tauri-apps/plugin-opener의 openUrl()로 시스템 기본
// 브라우저를 명시적으로 열어준다. 웹 배포에서는 이 조건이 항상
// 거짓이라 기존 window.open 그대로 동작(동일 frontend/dist 재사용).
export async function openExternalUrl(url) {
  if ('__TAURI_INTERNALS__' in window) {
    try {
      const { openUrl } = await import('@tauri-apps/plugin-opener')
      await openUrl(url)
      return
    } catch (err) {
      console.warn('Failed to open external link via desktop opener, falling back to browser:', err)
    }
  }
  window.open(url, '_blank', 'noopener')
}
