import { errorMessage, t } from './i18n.js'
import { memoryEnabled } from './memorySettings.js'
import { translationError } from './translationFeedback.js'

const API_BASE = '/api'

async function apiError(response, fallback = '') {
  const payload = await response.json().catch(() => ({}))
  const err = new Error(errorMessage(payload, fallback))
  err.status = response.status
  err.code = payload?.detail?.code || payload?.code
  err.params = payload?.detail?.params || payload?.params
  return err
}

// The server itself could not be reached (or went away mid-answer), unlike an error it reported.
function serverUnreachable(error) {
  if (error.name !== 'AbortError') error.code = 'network'
  throw error
}

export async function getLanguagesAPI() {
  const res = await fetch(`${API_BASE}/languages`, { cache: "no-store" })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function getLanguageSettingsAPI() {
  const res = await fetch(`${API_BASE}/settings/language`, { cache: "no-store" })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function saveLanguageSettingsAPI(payload) {
  const res = await fetch(`${API_BASE}/settings/language`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  })
  if (!res.ok) throw new Error(errorMessage(await res.json().catch(() => ({})),
    "Language settings save failed"))
  return res.json()
}

export async function getGlossaryAPI(targetLanguage) {
  const res = await fetch(`${API_BASE}/settings/glossary?target_language=${encodeURIComponent(targetLanguage)}`, { cache: "no-store" })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function saveGlossaryAPI(targetLanguage, terms, base) {
  const res = await fetch(`${API_BASE}/settings/glossary`, {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target_language: targetLanguage, terms, base }),
  })
  if (!res.ok) throw await apiError(res, t('settings:glossary.saveFailed'))
  return res.json()
}

export async function patchDocumentLanguagesAPI(docId, payload) {
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/languages`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  })
  if (!res.ok) throw new Error(errorMessage(await res.json().catch(() => ({})),
    "Document language save failed"))
  return res.json()
}
export async function fetchDocumentTypesAPI() {
  const res = await fetch(`${API_BASE}/document-types`)
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function getWorkspaceSettingsAPI() {
  const res = await fetch(`${API_BASE}/settings/workspace`, { cache: "no-store" })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function patchWorkspaceSettingsAPI(payload) {
  const res = await fetch(`${API_BASE}/settings/workspace`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}


export async function getDocumentClassificationAPI(docId) {
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/classification`, { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function confirmDocumentClassificationAPI(docId, payload) {
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/classification/confirm`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function patchDocumentClassificationAPI(docId, payload) {
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/classification`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function estimateInsightJobAPI(sessionId, kind, targetLang = 'ko', sourceLang = 'auto') {
  const res = await fetch(`${API_BASE}/insight-jobs/${encodeURIComponent(sessionId)}/${kind}/estimate?target_lang=${encodeURIComponent(targetLang)}&source_lang=${encodeURIComponent(sourceLang)}`)
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function startInsightJobAPI(sessionId, kind, targetLang = 'ko', sourceLang = 'auto', confirmed = false) {
  const res = await fetch(`${API_BASE}/insight-jobs/${encodeURIComponent(sessionId)}/${kind}/start`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target_lang: targetLang, source_lang: sourceLang, confirmed }),
  })
  if (!res.ok) throw new Error(errorMessage(await res.json().catch(() => ({}))))
  return res.json()
}

export async function getInsightJobStatusAPI(sessionId, kind) {
  const res = await fetch(`${API_BASE}/insight-jobs/${encodeURIComponent(sessionId)}/${kind}/status`, { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function cancelInsightJobAPI(sessionId, kind) {
  const res = await fetch(`${API_BASE}/insight-jobs/${encodeURIComponent(sessionId)}/${kind}/cancel`, { method: 'POST' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

const uploadRecoveryDelays = [400, 800, 1600, 3200, 5000]
const uploadPollInterval = 1000

async function waitForUpload(uploadId, onProgress, accepted = false) {
  onProgress?.(100, "processing")
  let consecutiveNetworkErrors = 0
  let delay = uploadPollInterval
  while (true) {
    try {
      const res = await fetch(`${API_BASE}/upload/${encodeURIComponent(uploadId)}/status`, { cache: "no-store" })
      if (!res.ok) {
        const error = await apiError(res)
        error.uploadTerminal = accepted && res.status < 500 && ![408, 429].includes(res.status)
        throw error
      }
      const task = await res.json()
      delay = uploadPollInterval
      accepted = true
      consecutiveNetworkErrors = 0
      if (task.status === "succeeded" && task.result) return task.result
      if (["failed", "partial_failed", "cancelled"].includes(task.status)) {
        const terminalError = new Error(errorMessage({ code: task.error_code || "unknown" }))
        terminalError.uploadTerminal = true
        throw terminalError
      }
    } catch (error) {
      if (error.uploadTerminal) throw error
      consecutiveNetworkErrors += 1
      if (!accepted && consecutiveNetworkErrors >= 5) throw error
      onProgress?.(100, "verifying")
      if (accepted) delay = Math.min(delay * 2, 30000)
    }
    await new Promise(resolve => setTimeout(resolve, delay))
  }
}


async function recoverCompletedUpload(uploadId, onProgress, verifyingPercent = 100, delays = uploadRecoveryDelays) {
  onProgress?.(verifyingPercent, 'verifying')
  for (const delay of delays) {
    await new Promise(resolve => setTimeout(resolve, delay))
    try {
      const session = await getSession(uploadId)
      return { ...session, file_size_mb: session.file_size_mb || 0 }
    } catch {
      // The server may still be finishing parsing after the connection closed.
    }
  }
  return null
}

export async function uploadPDF(file, options, onProgress) {
  const formData = new FormData()
  formData.append('file', file)

  const { targetLang, sourceLang = "auto", style, ignoreMath, ignoreTable, ignoreRefs, translationMode, keywordMode, summaryMode, figureExplanationMode, documentMode, documentType, classificationMethod = 'manual' } = options
  const query = `?target_lang=${encodeURIComponent(targetLang)}&source_lang=${encodeURIComponent(sourceLang)}&style=${style}&ignore_math=${ignoreMath}&ignore_table=${ignoreTable}&ignore_refs=${ignoreRefs}&translation_mode=${encodeURIComponent(translationMode || 'auto')}&keyword_mode=${encodeURIComponent(keywordMode || 'manual')}&summary_mode=${encodeURIComponent(summaryMode || 'manual')}&figure_explanation_mode=${encodeURIComponent(figureExplanationMode || 'manual')}`
  const classificationQuery = "&document_mode=" + encodeURIComponent(documentMode || "research") + "&document_type=" + encodeURIComponent(documentType || "research_paper") + "&classification_method=" + encodeURIComponent(classificationMethod)
  const uploadId = crypto.randomUUID()

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${API_BASE}/upload${query}${classificationQuery}&upload_id=${encodeURIComponent(uploadId)}`)

    xhr.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress?.(Math.round((event.loaded / event.total) * 100), 'uploading')
    })

    xhr.addEventListener("load", async () => {
      if ([502, 503, 504].includes(xhr.status)) {
        await recoverOrReject()
      } else if (xhr.status === 202) {
        try {
          const accepted = JSON.parse(xhr.responseText)
          resolve(await waitForUpload(accepted.session_id || uploadId, onProgress, true))
        } catch (error) {
          reject(error)
        }
      } else {
        try {
          const err = JSON.parse(xhr.responseText)
          reject(new Error(errorMessage(err)))
        } catch {
          reject(new Error(errorMessage({ code: "unknown" })))
        }
      }
    })

    const recoverOrReject = async () => {
      try {
        resolve(await waitForUpload(uploadId, onProgress))
      } catch (error) {
        if (error.uploadTerminal) { reject(error); return }
        const recovered = await recoverCompletedUpload(uploadId, onProgress)
        if (recovered) resolve(recovered)
        else reject(new Error(errorMessage({ code: "network" })))
      }
    }
    xhr.addEventListener('error', recoverOrReject)
    xhr.addEventListener('timeout', recoverOrReject)
    xhr.send(formData)
  })
}

export async function checkHealth() {
  const res = await fetch(`${API_BASE}/health`)
  return res.json()
}

export async function fetchCliAvailability() {
  const res = await fetch(`${API_BASE}/availability`)
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function getSession(sessionId) {
  const res = await fetch(`${API_BASE}/session/${sessionId}`)
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function getTranslationStatus(sessionId) {
  const res = await fetch(`${API_BASE}/translation-status/${sessionId}`)
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * SSE 스트리밍으로 페이지 번역을 수신합니다.
 * @param {string} sessionId
 * @param {number} pageNum
 * @param {object} options - {targetLang, style, ignoreMath, ignoreTable, ignoreRefs}
 * @param {function} onToken - 토큰이 수신될 때마다 호출 (text, cached, restart). restart면 앞서 받은 글을 모두 대신한다
 * @param {function} onDone - 완료 시 호출 (cached, sentences)
 * @param {function} onError - 오류 시 호출
 * @returns {function} abort - 번역 중단 함수
 */
export function streamTranslation(sessionId, pageNum, options, onToken, onDone, onError) {
  const controller = new AbortController()
  const { targetLang, sourceLang = "auto", style, ignoreMath, ignoreTable, ignoreRefs } = options
  const query = `?target_lang=${encodeURIComponent(targetLang)}&source_lang=${encodeURIComponent(sourceLang)}&style=${style}&ignore_math=${ignoreMath}&ignore_table=${ignoreTable}&ignore_refs=${ignoreRefs}`

  fetch(`${API_BASE}/translate/${sessionId}/${pageNum}${query}`, {
    signal: controller.signal,
  })
    .then(async (res) => {
      if (!res.ok) {
        const err = await res.json()
        onError(translationError(err))
        return
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      while (true) {
        const { value, done } = await reader.read()
        if (done) throw new Error(errorMessage({ code: 'network' }))

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() // 미완성 줄 보류

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue
          const jsonStr = line.slice(6).trim()
          if (!jsonStr) continue

          try {
            const data = JSON.parse(jsonStr)
            if (data.error) {
              onError(translationError(data.error, data.fallback))
              return
            }
            if (data.content) {
              onToken(data.content, data.cached || false, data.restart || false)
            }
            if (data.done) {
              onDone(data.cached || false, data.sentences || [], data.warnings || [])
              return
            }
          } catch (e) {
            console.warn('SSE 파싱 오류:', e)
          }
        }
      }
    })
    .catch((err) => {
      if (err.name !== 'AbortError') {
        onError(err)
      }
    })

  return () => controller.abort()
}

/**
 * SSE 스트리밍으로 페이지 키워드/단어 설명(kind='keywords') 또는 요약(kind='summary')을 수신합니다.
 * @param {string} sessionId
 * @param {number} pageNum
 * @param {string} kind - 'keywords' | 'summary'
 * @param {string} targetLang
 * @param {boolean} force - true면 캐시를 무시하고 새로 생성
 * @param {function} onToken
 * @param {function} onDone
 * @param {function} onError
 * @returns {function} abort
 */
export function streamPageInsightAPI(sessionId, pageNum, kind, targetLang, sourceLang, force, onToken, onDone, onError) {
  const controller = new AbortController()
  const query = `?kind=${encodeURIComponent(kind)}&target_lang=${encodeURIComponent(targetLang)}&source_lang=${encodeURIComponent(sourceLang)}&force=${force ? 'true' : 'false'}`

  fetch(`${API_BASE}/insight/${sessionId}/${pageNum}${query}`, {
    signal: controller.signal,
  })
    .then(async (res) => {
      if (!res.ok) {
        const err = await res.json()
        onError(new Error(errorMessage(err, 'Generation failed')))
        return
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      while (true) {
        const { value, done } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop()

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue
          const jsonStr = line.slice(6).trim()
          if (!jsonStr) continue

          try {
            const data = JSON.parse(jsonStr)
            if (data.error) {
              onError(new Error(errorMessage(data.error, data.fallback)))
              return
            }
            if (data.content) {
              onToken(data.content, data.cached || false)
            }
            if (data.done) {
              onDone(data.cached || false)
              return
            }
          } catch (e) {
            console.warn('SSE 파싱 오류:', e)
          }
        }
      }
    })
    .catch((err) => {
      if (err.name !== 'AbortError') {
        onError(err)
      }
    })

  return () => controller.abort()
}

/**
 * 백그라운드 번역 잡 상태를 조회합니다.
 */
export async function getJobStatus(sessionId, signal) {
  const res = await fetch(`${API_BASE}/jobs/${sessionId}/status`, { cache: 'no-store', signal })
  if (!res.ok) return null
  return res.json()
}

/**
 * 특정 페이지의 번역 결과를 조회합니다 (MD 기반).
 */
export async function getPageTranslation(sessionId, pageNum, options, signal) {
  const { targetLang, sourceLang = "auto", style, ignoreMath, ignoreTable, ignoreRefs } = options
  const query = `?target_lang=${encodeURIComponent(targetLang)}&source_lang=${encodeURIComponent(sourceLang)}&style=${style}&ignore_math=${ignoreMath}&ignore_table=${ignoreTable}&ignore_refs=${ignoreRefs}`
  const res = await fetch(`${API_BASE}/jobs/${sessionId}/page/${pageNum}${query}`, { cache: 'no-store', signal })
  if (!res.ok) return null
  return res.json()
}

/**
 * 로그인 요청을 보냅니다. remember가 true면 훨씬 긴 만료 기간의 세션
 * 쿠키를 발급받아, 다음에 앱을 열 때 자동으로 로그인된 상태로 시작한다.
 */
export async function loginAPI(username, password, remember = false) {
  const res = await fetch(`${API_BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, remember })
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * 로그아웃 요청을 보냅니다.
 */
export async function logoutAPI() {
  const res = await fetch(`${API_BASE}/auth/logout`, { method: 'POST' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * 로그인 상태를 검증합니다.
 */
export async function checkAuthAPI() {
  const res = await fetch(`${API_BASE}/auth/check`, { cache: 'no-store' })
  if (!res.ok) return null
  return res.json()
}

/**
 * 아이디 및 비밀번호를 변경합니다.
 */
export async function changeCredentialsAPI(currentPassword, newUsername, newPassword) {
  const res = await fetch(`${API_BASE}/auth/change-credentials`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      current_password: currentPassword,
      new_username: newUsername,
      new_password: newPassword
    })
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * 로그인 생략(로그인 화면 없이 바로 사용) 설정을 가져옵니다.
 */
export async function getSkipLoginAPI() {
  const res = await fetch(`${API_BASE}/settings/skip-login`)
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * 로그인 생략 설정을 저장합니다.
 */
export async function setSkipLoginAPI(enabled) {
  const res = await fetch(`${API_BASE}/settings/skip-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled })
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * 시스템 설정(Ollama 호스트 및 모델)을 가져옵니다.
 */
export async function getSystemSettingsAPI() {
  const res = await fetch(`${API_BASE}/settings/system`)
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * 시스템 설정(Ollama 호스트 및 모델)을 변경합니다.
 */
export async function saveSystemSettingsAPI(settings) {
  const res = await fetch(`${API_BASE}/settings/system`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings)
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * 번역 잡을 새 옵션으로 재시작합니다.
 */
export async function restartJobAPI(sessionId, options) {
  const res = await fetch(`${API_BASE}/jobs/${sessionId}/restart`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      target_lang: options.targetLang,
      source_lang: options.sourceLang || "auto",
      style: options.style,
      ignore_math: options.ignoreMath,
      ignore_table: options.ignoreTable,
      ignore_refs: options.ignoreRefs,
      page_numbers: options.pageNumbers,
      resume_scope: options.resumeScope || false,
    })
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * 번역 잡을 취소(중단)합니다.
 */
export async function cancelJobAPI(sessionId) {
  const res = await fetch(`${API_BASE}/jobs/${sessionId}/cancel`, {
    method: 'POST'
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * 이 서버에 Ollama CLI가 설치되어 있는지, 설정된 호스트가 로컬인지 확인합니다.
 */
export async function getOllamaStatusAPI() {
  const res = await fetch(`${API_BASE}/settings/ollama-status`)
  return res.json()
}

/**
 * CLI 엔진 설치 SSE 스트림을 구독하는 공통 헬퍼.
 */
function _streamInstallCliAPI(endpoint, defaultErrorMessage, onProgress, onDone, onError) {
  const controller = new AbortController()
  const handleMessage = (rawData) => {
    try {
      const data = JSON.parse(rawData)
      if (data.status === 'error') {
        onError(new Error(errorMessage(data, defaultErrorMessage)))
        controller.abort()
      } else if (data.status === 'success') {
        onDone()
        controller.abort()
      } else {
        onProgress(data)
      }
    } catch (err) {
      console.warn('Install stream message parse error:', err)
    }
  }

  ;(async () => {
    try {
      const response = await fetch(`${API_BASE}${endpoint}`, {
        method: 'POST',
        signal: controller.signal,
      })
      if (!response.ok || !response.body) throw new Error(defaultErrorMessage)

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      while (true) {
        const { value, done } = await reader.read()
        buffer += decoder.decode(value || new Uint8Array(), { stream: !done })
        const events = buffer.split(/\r?\n\r?\n/)
        buffer = events.pop() || ''
        for (const event of events) {
          const data = event.split(/\r?\n/)
            .filter(line => line.startsWith('data:'))
            .map(line => line.slice(5).trimStart())
            .join('\n')
          if (data) handleMessage(data)
        }
        if (done) break
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        onError(err instanceof Error ? err : new Error(errorMessage({ code: 'network' })))
      }
    }
  })()

  return () => controller.abort()
}

/**
 * 이 서버(localhost)에 Ollama를 설치하고 진행 상황을 스트리밍합니다.
 */
export function streamInstallOllamaAPI(onProgress, onDone, onError) {
  return _streamInstallCliAPI('/settings/install-ollama', 'Ollama 설치 실패', onProgress, onDone, onError)
}

/**
 * 이 서버에 Claude Code CLI를 npm으로 설치하고 진행 상황을 스트리밍합니다.
 */
export function streamInstallClaudeCodeAPI(onProgress, onDone, onError) {
  return _streamInstallCliAPI('/settings/install-claude-code', 'Claude Code CLI 설치 실패', onProgress, onDone, onError)
}

/**
 * 이 서버에 Codex CLI를 npm으로 설치하고 진행 상황을 스트리밍합니다.
 */
export function streamInstallCodexAPI(onProgress, onDone, onError) {
  return _streamInstallCliAPI('/settings/install-codex', 'Codex CLI 설치 실패', onProgress, onDone, onError)
}

/**
 * 이 서버에 Antigravity CLI(agy)를 공식 설치 스크립트로 설치하고 진행 상황을 스트리밍합니다.
 */
export function streamInstallAntigravityAPI(onProgress, onDone, onError) {
  return _streamInstallCliAPI('/settings/install-antigravity', 'Antigravity CLI 설치 실패', onProgress, onDone, onError)
}

/**
 * Ollama 서버에 새로운 모델 다운로드를 요청하고 상태를 스트리밍합니다.
 */
export function streamPullModelAPI(modelName, onStatus, onDone, onError) {
  const query = `?model_name=${encodeURIComponent(modelName)}`
  const eventSource = new EventSource(`${API_BASE}/settings/pull-model${query}`)
  
  eventSource.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data)
      if (data.status === 'error') {
        onError(new Error(errorMessage(data)))
        eventSource.close()
      } else if (data.status === 'success') {
        onDone()
        eventSource.close()
      } else {
        onStatus(data)
      }
    } catch (err) {
      console.warn('Pull model message parse error:', err)
    }
  }
  
  eventSource.onerror = (err) => {
    onError(new Error(errorMessage({ code: 'network' })))
    eventSource.close()
  }
  
  return () => eventSource.close()
}

/**
 * Ollama 서버에서 설치된 모델을 삭제합니다.
 */
export async function deleteModelAPI(modelName) {
  const resp = await fetch(`${API_BASE}/settings/delete-model`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model_name: modelName })
  })
  if (!resp.ok) throw await apiError(resp)
  return await resp.json()
}


/**
 * AI 전문가와 채팅을 주고받는 POST 스트리밍 API를 호출합니다.
 * @param {string} sessionId
 * @param {Array} messages - [{role: 'user', content: '...'}, ...]
 * @param {function} onToken - 토큰 수신 시 콜백
 * @param {function} onDone - 완료 시 콜백
 * @param {function} onError - 에러 발생 시 콜백
 * @param {string} [imageBase64] - 캡처 모드로 첨부한 이미지의 raw base64(PNG,
 *   data URL 접두사 없음). 있으면 이번 질문에 실제로 첨부되어 vision을 지원하는
 *   provider가 캡처 영역을 직접 보고 답한다.
 * @returns {function} abort - 중단 함수
 */
async function _consumeChatStreamResponse(res, { onToken, onDone, onError, onEvent, onRetryOriginal }) {
  let completed = false
  let failed = false
  const contentType = res.headers?.get?.('content-type') || ''
  const reader = res.body.getReader()
  const decoder = new TextDecoder()

  if (!contentType.includes('text/event-stream')) {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      const token = decoder.decode(value, { stream: true })
      if (token && typeof onToken === 'function') onToken(token)
    }
    if (!completed && !failed) {
      completed = true
      if (typeof onDone === 'function') onDone()
    }
    return { retryOriginal: false, failed }
  }

  let retryOriginal = false
  let buffer = ''
  const dispatchEvent = (eventName, payload) => {
    if (typeof onEvent === 'function') onEvent(eventName, payload)
    if (eventName === 'answer') {
      if (payload?.delta && typeof onToken === 'function') onToken(payload.delta)
    } else if (eventName === 'error') {
      failed = true
      if (typeof onError === 'function') {
        onError(Object.assign(new Error(payload?.message || 'Chat stream failed'),
          { code: payload?.code, params: payload?.params, detail: payload?.message }))
      }
    } else if (eventName === 'done' && payload?.retry_original) {
      retryOriginal = true
      if (typeof onRetryOriginal === 'function') onRetryOriginal()
    } else if (eventName === 'done' && !completed) {
      completed = true
      if (!failed && !payload?.failed && typeof onDone === 'function') onDone(payload)
    }
  }
  const consume = () => {
    let boundary
    while ((boundary = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, boundary).replace(/\r/g, '')
      buffer = buffer.slice(boundary + 2)
      if (!frame.trim()) continue
      let eventName = 'message'
      const dataLines = []
      frame.split('\n').forEach(line => {
        if (line.startsWith('event:')) eventName = line.slice(6).trim()
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
      })
      if (!dataLines.length) continue
      const rawData = dataLines.join('\n')
      if (rawData === '[DONE]') {
        if (!completed) {
          completed = true
          if (!failed && typeof onDone === 'function') onDone()
        }
        continue
      }
      try {
        dispatchEvent(eventName, JSON.parse(rawData))
      } catch {
        // Ignore malformed non-JSON SSE sentinel frames
      }
    }
  }

  while (true) {
    const { value, done } = await reader.read().catch(serverUnreachable)
    if (done) break
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
    consume()
  }
  buffer += decoder.decode().replace(/\r\n/g, '\n')
  consume()
  // Every answer ends with `done`; without it the connection was lost partway.
  if (!retryOriginal && !completed && !failed) serverUnreachable(new Error('The answer stream ended early.'))
  return { retryOriginal, failed }
}

export function streamChatAPI(sessionId, messages, onToken, onDone, onError, imageBase64, context = {}, onEvent = null, onJobId = null) {
  const requestedSkills = context?.requestedSkills ?? context?.requested_skills
  return streamChat('/chat/stream', {
    session_id: sessionId,
    messages,
    image_base64: imageBase64 || undefined,
    current_page: context.currentPage || undefined,
    selected_text: context.selectedText || undefined,
    screen_context: context.screenContext || undefined,
    verify_evidence: Boolean(context.verifyEvidence),
    enable_ui: context.enableUi !== undefined ? Boolean(context.enableUi) : true,
    enable_sandbox_visual: context.enableSandboxVisual !== undefined ? Boolean(context.enableSandboxVisual) : true,
    ui_action: context.uiAction || undefined,
    requested_skills: Array.isArray(requestedSkills) && requestedSkills.length ? requestedSkills : undefined,
    visual_format: context.visualFormat || undefined,
    conversation_id: context.conversationId || undefined,
    new_conversation: context.newConversation ? true : undefined,
    regenerate_message_id: context.regenerateId || undefined,
  }, { onToken, onDone, onError, onEvent, onJobId })
}

/**
 * 채팅 스트림 공용 클라이언트: SSE(answer/done/error 등) 또는 plain text 응답을 읽는다.
 * @returns {function} abort - pass { cancelServer: true } when user clicks Stop explicitly
 */
export function streamEvents(path, body, { onToken, onDone, onError, onEvent = null, onJobId = null }) {
  const controller = new AbortController()
  let failed = false
  let activeJobId = null
  const requestBody = JSON.stringify(body)

  const runRequest = async () => {
    try {
      const res = await fetch(API_BASE + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: requestBody,
        signal: controller.signal,
      }).catch(serverUnreachable)
      if (!res.ok) { failed = true; onError(await apiError(res)); return }
      const jobId = res.headers?.get?.('X-Background-Job-Id') || null
      if (jobId) {
        activeJobId = jobId
        onJobId?.(jobId)
      }
      const outcome = await _consumeChatStreamResponse(res, { onToken, onDone, onError, onEvent })
      if (outcome.retryOriginal && !outcome.failed && !controller.signal.aborted) {
        await runRequest()
      }
    } catch (error) {
      if (error.name !== 'AbortError' && !failed) { failed = true; onError(error) }
    }
  }

  runRequest()
  return ({ cancelServer = false } = {}) => {
    controller.abort()
    if (cancelServer && activeJobId) {
      void cancelBackgroundJobAPI(activeJobId).catch(() => {})
    }
  }
}

export async function getBackgroundJobsAPI() {
  const res = await fetch(`${API_BASE}/background-jobs`, { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function cancelBackgroundJobAPI(jobId) {
  if (!jobId) return null
  const res = await fetch(`${API_BASE}/background-jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: 'POST',
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export function replayBackgroundJobEventsAPI(jobId, { after = 0, onToken = () => {}, onDone = () => {}, onError = () => {}, onEvent = null } = {}) {
  const controller = new AbortController()
  let failed = false

  const run = async () => {
    try {
      const qs = after > 0 ? `?after=${encodeURIComponent(after)}` : ''
      const res = await fetch(`${API_BASE}/background-jobs/${encodeURIComponent(jobId)}/events${qs}`, {
        cache: 'no-store',
        signal: controller.signal,
      }).catch(serverUnreachable)
      if (!res.ok) { failed = true; onError(await apiError(res)); return }
      await _consumeChatStreamResponse(res, { onToken, onDone, onError, onEvent })
    } catch (error) {
      if (error.name !== 'AbortError' && !failed) { failed = true; onError(error) }
    }
  }

  run()
  return () => controller.abort()
}

export async function streamBackgroundJobEventsAPI({ onSnapshot, onJobUpdate, signal } = {}) {
  const res = await fetch(`${API_BASE}/background-jobs/events`, {
    cache: 'no-store',
    signal,
  })
  if (!res.ok) throw await apiError(res)
  if (!res.body) return
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  const consume = () => {
    let boundary
    while ((boundary = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, boundary).replace(/\r/g, '')
      buffer = buffer.slice(boundary + 2)
      if (!frame.trim()) continue
      let eventName = 'message'
      const dataLines = []
      for (const rawLine of frame.split('\n')) {
        if (rawLine.startsWith(':')) continue
        if (rawLine.startsWith('event:')) eventName = rawLine.slice(6).trim()
        else if (rawLine.startsWith('data:')) dataLines.push(rawLine.slice(5).trimStart())
      }
      if (!dataLines.length) continue
      let payload
      try {
        payload = JSON.parse(dataLines.join('\n'))
      } catch {
        continue
      }
      if (eventName === 'snapshot') onSnapshot?.(payload)
      else if (eventName === 'job_update') onJobUpdate?.(payload?.job || payload)
    }
  }

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
    consume()
  }
  buffer += decoder.decode().replace(/\r\n/g, '\n')
  consume()
}

/** An AI chat's stream. Its request says whether the model may look up other chats and results. */
export function streamChat(path, body, handlers) {
  return streamEvents(path, { ...body, use_memory: memoryEnabled() }, handlers)
}

/** { counts, notes, used, limit }: how much of each kind the AI chats can look up, and their notes about the reader. */
export async function getMemoryAPI() {
  const res = await fetch(`${API_BASE}/memory`, { cache: "no-store" })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

async function memoryNote(method, path, body) {
  const res = await fetch(`${API_BASE}/memory/notes${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}
export const addMemoryNoteAPI = (text, source = 'user') => memoryNote('POST', '', { text, source })
export const changeMemoryNoteAPI = (id, text) => memoryNote('PATCH', `/${id}`, { text })
export const deleteMemoryNoteAPI = id => memoryNote('DELETE', `/${id}`)

/** Take back what an answer did to the notes (its `noted` event). */
export function undoMemoryNote({ action, id, before, source }) {
  if (action === 'added') return deleteMemoryNoteAPI(id)
  return action === 'changed' ? changeMemoryNoteAPI(id, before) : addMemoryNoteAPI(before, source)
}

/**
 * 세션의 번역 캐시를 삭제합니다.
 */
export async function clearTranslationCacheAPI(sessionId) {
  const res = await fetch(`${API_BASE}/translate/${sessionId}/clear-cache`, {
    method: 'POST'
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * 모든 문서의 PDF 텍스트 추출 결과 디스크 캐시를 삭제합니다(서버/앱 재시작
 * 후 첫 열람 속도를 위한 캐시 - 지워도 다음 열람 시 자동으로 다시 채워짐).
 */
export async function clearPagesCacheAPI() {
  const res = await fetch(`${API_BASE}/settings/clear-pages-cache`, {
    method: 'POST'
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * 특정 문서의 PDF 텍스트/이미지 추출 결과 디스크 캐시를 삭제합니다.
 */
export async function clearSingleDocCacheAPI(docId) {
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/clear-cache`, {
    method: 'POST'
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * 특정 문서의 이전 채팅 히스토리를 반환합니다.
 */
export async function listConversationsAPI({ kind, target } = {}) {
  const params = new URLSearchParams()
  if (kind) params.set('kind', kind)
  if (target) params.set('target', target)
  const query = params.toString()
  const res = await fetch(`${API_BASE}/conversations${query ? '?' + query : ''}`, { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  return (await res.json()).conversations
}

export async function getConversationMessagesAPI(id) {
  const res = await fetch(`${API_BASE}/conversations/${encodeURIComponent(id)}/messages`, { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function deleteConversationAPI(id) {
  const res = await fetch(`${API_BASE}/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' })
  if (!res.ok) throw await apiError(res)
}

/** The AI Chats page list: { conversations, papers } where papers maps a doc id to its group. */
export async function listChatsAPI() {
  const res = await fetch(`${API_BASE}/conversations`, { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

async function sendChatList(path, method, body) {
  const res = await fetch(`${API_BASE}/conversations${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/** changes: { title?, pinned?, locked? } */
export const updateConversationAPI = (id, changes) => sendChatList(`/${encodeURIComponent(id)}`, 'PATCH', changes)
/** A paper's group on the AI Chats page; an empty title goes back to the paper's own. */
export const updatePaperChatsAPI = (docId, changes) => sendChatList(`/papers/${encodeURIComponent(docId)}`, 'PATCH', changes)
/** Deletes the group's conversations except locked ones: { deleted, kept }. */
export const deletePaperChatsAPI = docId => sendChatList(`/papers/${encodeURIComponent(docId)}`, 'DELETE')
export const setChatPinOrderAPI = ({ conversations = [], papers = [] }) => sendChatList('/pin-order', 'PUT', { conversations, papers })

async function sendArtifactRequest(path, method, body) {
  const res = await fetch(`${API_BASE}/artifacts${path}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/** Artifacts vault list: { artifacts, papers }. */
export async function listArtifactsAPI(params = {}) {
  const search = new URLSearchParams()
  if (params.document_mode) search.set('document_mode', params.document_mode)
  if (params.doc_id) search.set('doc_id', params.doc_id)
  if (params.source_kind) search.set('source_kind', params.source_kind)
  if (params.artifact_kind) search.set('artifact_kind', params.artifact_kind)
  if (params.pinned === true || params.pinned === 1 || params.pinned === '1') search.set('pinned', '1')
  const q = typeof params.q === 'string' ? params.q.trim() : ''
  if (q) search.set('q', q)
  if (params.include_payload === true || params.include_payload === 1 || params.include_payload === '1') {
    search.set('include_payload', '1')
  } else if (params.include_payload === false || params.include_payload === 0 || params.include_payload === '0') {
    search.set('include_payload', '0')
  }
  const query = search.toString()
  const res = await fetch(`${API_BASE}/artifacts${query ? `?${query}` : ''}`, { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function getArtifactAPI(id) {
  const res = await fetch(`${API_BASE}/artifacts/${encodeURIComponent(id)}`, { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export const createArtifactAPI = body => sendArtifactRequest('', 'POST', body)
/** changes: { title?, caption?, pinned? } */
export const updateArtifactAPI = (id, changes) => sendArtifactRequest(`/${encodeURIComponent(id)}`, 'PATCH', changes)
export const setArtifactPinOrderAPI = artifactIds => sendArtifactRequest('/pin-order', 'PUT', { artifact_ids: artifactIds })
export const deleteArtifactAPI = id => sendArtifactRequest(`/${encodeURIComponent(id)}`, 'DELETE')

/** 여러 논문 비교 대화 스트림. body: {doc_ids, messages, conversation_id?, new_conversation?} */
export function streamCompareChatAPI(body, handlers) {
  return streamChat('/chat/compare/stream', body, handlers)
}

/** Research Graph·화이트보드 대화 스트림. body: {kind, board_id?, node_*, related_doc_ids, graph_context, messages, ...} */
export function streamGraphChatAPI(body, handlers) {
  return streamChat('/chat/graph/stream', body, handlers)
}

export function streamPageChatAPI(body, handlers) {
  return streamChat('/chat/page/stream', body, handlers)
}

/** Fetch user-invocable skill metadata from GET /api/skills. */
export async function fetchSkillsAPI() {
  const res = await fetch(`${API_BASE}/skills`, { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  const data = await res.json()
  return Array.isArray(data?.skills) ? data.skills : []
}

/**
 * Antigravity CLI 사용량 통계 조회
 */
export async function getAgyUsageAPI() {
  const res = await fetch(`${API_BASE}/agy/usage`, { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * agy 지원 모델 목록 조회
 */
export async function getAgyModelsAPI() {
  const res = await fetch(`${API_BASE}/agy/models`, { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * 시스템 업데이트 API 요청을 보냅니다.
 */
export async function triggerSystemUpdateAPI() {
  const res = await fetch(`${API_BASE}/settings/update`, {
    method: 'POST'
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function getSystemUpdateStatusAPI() {
  const res = await fetch(`${API_BASE}/settings/update-status`, { cache: 'no-store' })
  if (!res.ok) return null
  return res.json()
}

/**
 * 자동 업데이트 확인 주기 설정을 조회/저장합니다.
 */
export async function getUpdateCheckConfigAPI() {
  const res = await fetch(`${API_BASE}/settings/update-check-config`, { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function setUpdateCheckConfigAPI(interval) {
  const res = await fetch(`${API_BASE}/settings/update-check-config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ interval })
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * 원격 저장소를 확인해 새 버전이 있는지 조회합니다 (변경 로그 및 개발자 코멘트 포함).
 */
export async function checkForUpdateAPI(locale = '') {
  const headers = locale ? { 'Accept-Language': locale } : undefined
  const res = await fetch(`${API_BASE}/settings/update-check`, { cache: 'no-store', headers })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * 방금 업데이트가 적용되어 재시작된 직후라면(1회 한정) 안내 정보를 조회합니다.
 */
export async function getPostUpdateNoticeAPI(locale = '') {
  const headers = locale ? { 'Accept-Language': locale } : undefined
  const res = await fetch(`${API_BASE}/settings/post-update-notice`, { cache: 'no-store', headers })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * 업데이트 다이얼로그 하단에 표시할 원격 버전별 개발자 코멘트를 조회합니다.
 */
export async function getUpdateDeveloperCommentAPI(locale = '', { fromVersion = '', toVersion = '' } = {}) {
  const headers = locale ? { 'Accept-Language': locale } : undefined
  const params = new URLSearchParams()
  if (fromVersion) params.set('from_version', String(fromVersion))
  if (toVersion) params.set('to_version', String(toVersion))
  const qs = params.toString()
  const url = qs
    ? `${API_BASE}/settings/update-developer-comment?${qs}`
    : `${API_BASE}/settings/update-developer-comment`
  const res = await fetch(url, { cache: 'no-store', headers })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * 현재 실행 버전과 Git 이력에서 자동 생성된 전체 변경 이력을 조회합니다.
 */
export async function getFullChangelogAPI() {
  const res = await fetch(`${API_BASE}/settings/changelog`, { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function fetchTrashAPI() {
  const res = await fetch(`${API_BASE}/library/trash`, { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function restoreLibraryDocAPI(docId) {
  const res = await fetch(`${API_BASE}/library/${docId}/restore`, { method: 'POST' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function emptyTrashAPI() {
  const res = await fetch(`${API_BASE}/library/trash/empty`, { method: 'DELETE' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * PDF 파서 엔진 목록 및 상태 정보를 조회합니다.
 */
export async function fetchPdfParsersInfoAPI() {
  const res = await fetch(`${API_BASE}/settings/pdf-parsers`, { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

/**
 * 특정 PDF 파서 패키지를 가상환경에 동적으로 설치하는 SSE 스트리밍 API를 호출합니다.
 */
export function installPdfParserAPI(parserId, onProgress, onSuccess, onError) {
  const es = new EventSource(`${API_BASE}/settings/install-pdf-parser?parser_id=${encodeURIComponent(parserId)}`)

  es.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data)
      if (data.status === 'progress') {
        if (onProgress) onProgress(data.line)
      } else if (data.status === 'success') {
        es.close()
        if (onSuccess) onSuccess(data.message)
      } else if (data.status === 'error') {
        es.close()
        if (onError) onError(new Error(errorMessage(data)))
      }
    } catch (err) {
      es.close()
      if (onError) onError(err)
    }
  }

  es.onerror = (err) => {
    es.close()
    if (onError) onError(new Error(errorMessage({ code: 'network' })))
  }

  return es
}

export async function getDocumentTasksAPI(docId) {
  const res = await fetch(`${API_BASE}/tasks${docId ? `?doc_id=${encodeURIComponent(docId)}` : ''}`)
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function getDocumentTaskAPI(taskId) {
  const res = await fetch(`${API_BASE}/tasks/${encodeURIComponent(taskId)}`)
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function retryDocumentTaskAPI(taskId) {
  const res = await fetch(`${API_BASE}/tasks/${encodeURIComponent(taskId)}/retry`, { method: 'POST' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function cancelDocumentTaskAPI(taskId) {
  const res = await fetch(`${API_BASE}/tasks/${encodeURIComponent(taskId)}/cancel`, { method: 'POST' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}



export async function getParsingDiagnosticsAPI(docId, revision = null) {
  const query = revision == null ? '' : '?revision=' + encodeURIComponent(revision)
  const res = await fetch(API_BASE + '/library/' + encodeURIComponent(docId) + '/parsing-diagnostics' + query)
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function createReparsePreviewAPI(docId, candidateEngine) {
  const res = await fetch(API_BASE + '/library/' + encodeURIComponent(docId) + '/reparse-preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ candidate_engine: candidateEngine })
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function getReparsePreviewAPI(docId, taskId) {
  const res = await fetch(API_BASE + '/library/' + encodeURIComponent(docId) + '/reparse-preview/' + encodeURIComponent(taskId), { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function applyReparsePreviewAPI(docId, taskId) {
  const res = await fetch(API_BASE + '/library/' + encodeURIComponent(docId) + '/reparse-preview/' + encodeURIComponent(taskId) + '/apply', { method: 'POST' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function getDocumentProcessingPolicyAPI(docId) {
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/processing-policy`)
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function patchDocumentProcessingPolicyAPI(docId, processingPolicy) {
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/processing-policy`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ processing_policy: processingPolicy })
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function uninstallPdfParserAPI(parserId) {
  const res = await fetch(`${API_BASE}/settings/uninstall-pdf-parser`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ parser_id: parserId })
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}




export async function importURL(url, options, onProgress) {
  const uploadId = crypto.randomUUID()
  onProgress?.(10, 'checking')
  const payload = {
    url,
    upload_id: uploadId,
    target_lang: options.targetLang,
    source_lang: options.sourceLang || 'auto',
    style: options.style,
    ignore_math: Boolean(options.ignoreMath),
    ignore_table: Boolean(options.ignoreTable),
    ignore_refs: Boolean(options.ignoreRefs),
    translation_mode: options.translationMode || 'auto',
    keyword_mode: options.keywordMode || 'manual',
    summary_mode: options.summaryMode || 'manual',
    figure_explanation_mode: options.figureExplanationMode || 'manual',
    document_mode: options.documentMode || 'research',
    document_type: options.documentType || 'research_paper',
    classification_method: options.classificationMethod || 'manual',
    full_document: Boolean(options.fullDocument),
  }
  onProgress?.(30, 'downloading')
  let progress = 30
  const progressTimer = setInterval(() => {
    progress = Math.min(85, progress + 5)
    onProgress?.(progress, 'processing')
  }, 800)
  try {
    let res
    try {
      res = await fetch(`${API_BASE}/import-url`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
    } catch (networkError) {
      clearInterval(progressTimer)
      const remoteRecoveryDelays = [1000, 2000, 3000, 5000, 5000, 5000, 5000, 5000, 5000, 5000, 5000, 5000]
      const recovered = await recoverCompletedUpload(uploadId, onProgress, 90, remoteRecoveryDelays)
      if (recovered) return recovered
      throw networkError
    }
    if (!res.ok) throw await apiError(res)
    const result = await res.json()
    onProgress?.(100, 'complete')
    return result
  } finally {
    clearInterval(progressTimer)
  }
}

export async function getArticleAPI(docId) {
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/article`, { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function getDocumentChaptersAPI(docId) {
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/chapters`, { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function getChapterSummaryAPI(docId, chapterId) {
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/chapters/${encodeURIComponent(chapterId)}/summary`, { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function getFullSummaryEstimateAPI(docId) {
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/full-summary/estimate`, { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function startFullSummaryAPI(docId) {
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/full-summary/start`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmed: true }),
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function getFullSummaryStatusAPI(docId) {
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/full-summary/status`, { cache: 'no-store' })
  if (!res.ok) throw await apiError(res)
  return res.json()
}

export async function getEasyEnglishAPI(sessionId, page, signal) {
  const response = await fetch(`/api/easy-english/${encodeURIComponent(sessionId)}/${page}`, { signal, cache: 'no-store' })
  if (response.status === 404) return null
  if (!response.ok) throw await apiError(response)
  return response.json()
}

export async function generateEasyEnglishAPI(sessionId, page, regenerate, signal) {
  const response = await fetch(`/api/easy-english/${encodeURIComponent(sessionId)}/${page}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ regenerate }), signal,
  })
  if (!response.ok) throw await apiError(response)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      const frames = buffer.split(/\r?\n\r?\n/)
      buffer = frames.pop()
      for (const frame of frames) {
        const line = frame.split('\n').find(value => value.startsWith('data: '))
        if (!line) continue
        const data = JSON.parse(line.slice(6))
        if (data.error) throw new Error(errorMessage(data.error))
        if (data.done) return data
      }
      if (done) throw new Error('The generation stream ended before completion.')
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export async function searchWorkspaceAPI(query, mode, signal) {
  const params = new URLSearchParams({ q: query, document_mode: mode })
  const response = await fetch(`${API_BASE}/library/command-search?${params}`, { signal })
  if (!response.ok) throw await apiError(response)
  return response.json()
}

export async function previewTranslationPrompt(settings) {
  const res = await fetch(`${API_BASE}/settings/prompt-preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings)
  })
  if (!res.ok) throw await apiError(res)
  return res.json()
}
