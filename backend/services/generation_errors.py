"""Safe, structured generation failures shared by streams and background tasks."""
import re
from datetime import datetime, timedelta, timezone


class GenerationError(RuntimeError):
    def __init__(self, code: str, message: str, **params):
        super().__init__(message)
        self.document_task_error_code = code
        self.error_params = params


# Wording the CLIs (Claude Code, Codex, Antigravity) and provider APIs use. The first match wins, so a
# line that could fit two causes goes to the one the reader can act on.
_PROVIDER_ERROR_PATTERNS = tuple((code, re.compile(pattern, re.IGNORECASE)) for code, pattern in (
    ("cli_not_installed", r"is not recognized as an internal or external command"),
    ("client_outdated", r"requires a newer version|version of [^\n]{0,60}needs an update|"
                        r"please update antigravity|(?:cli|client|version)\b[^\n]{0,60}\bno longer supported"),
    ("rate_limited", r"not your usage limit"),
    ("insufficient_credits", r"credit balance|insufficient_quota|insufficient (?:credits|balance|funds)|"
                             r"out of (?:extra |usage )*credits|add (?:funds|credits)|billing_hard_limit|"
                             r"spend(?:ing)? (?:limit|cap)|workspace credit limit"),
    ("quota_exceeded", r"hit your [^\n]{0,40}limit|usage limit|quota reached|(?<!rate )limit reached|"
                       r"(?<!disk )quota exceeded|exceeded your current quota|out of (?:extra )?usage"),
    ("context_too_long", r"prompt is too long|context_length_exceeded|maximum context length|context window[^\n]{0,40}exceed|"
                         r"exceeds? [^\n]{0,40}context|ran out of room|input token count[^\n]{0,60}exceeds|request too large"),
    ("authentication_failed", r"not logged in|not signed in|login expired|please run /login|authentication (?:is )?(?:required|failed)|"
                              r"authentication_error|unauthori[sz]ed|(?:invalid|incorrect|expired)[^\n]{0,20}api.?key|api.?key[^\n]{0,20}(?:invalid|not valid|expired)|"
                              r"oauth token[^\n]{0,40}(?:expired|revoked)|(?:sign|log) in again|could not be refreshed"),
    ("unsupported_model", r"issue with the selected model|invalid model|unsupported model|model_not_found|model is required|"
                          r"model\b[^\n]{0,120}(?:not found|not supported|does not exist|not recognized|not available)|"
                          r"models/\S+ is not found|not supported (?:for|by) (?:this )?model"),
    ("rate_limited", r"rate.?limit|too many requests|temporarily limiting requests|resource_exhausted"),
    ("provider_unavailable", r"overloaded|at capacity|high (?:traffic|demand)|service unavailable|temporarily unavailable|"
                             r"internal server error|bad gateway"),
    ("network_error", r"error sending request|connection (?:error|refused|reset)|unable to connect|could not connect|"
                      r"network (?:error|is unreachable)|econnrefused|enotfound|etimedout|stream disconnected"),
    ("timeout", r"timeout waiting for|timed out"),
))
_STATUS_CODES = {401: "authentication_failed", 402: "insufficient_credits", 403: "authentication_failed",
                 404: "unsupported_model", 413: "context_too_long", 429: "rate_limited"}
_DURATION_RE = re.compile(
    r"(?:resets?|try again|retry|available)(?: again)? (?:in|after) "
    r"((?:\d+(?:\.\d+)?\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)[\s,]*(?:and )?)+)", re.IGNORECASE)
_UNIT_SECONDS = {"d": 86400, "h": 3600, "m": 60, "s": 1}
_CLOCK_RE = re.compile(r"(?:resets?|try again) (?:at |on )?((?=[^\n]{0,20}\d)[^\n|·\"]{2,48}?)(?=\.(?:\s|$)|[\n|·\"]|$)", re.IGNORECASE)


def classify_provider_text(text: str) -> str | None:
    return next((code for code, pattern in _PROVIDER_ERROR_PATTERNS if pattern.search(text or "")), None)


def _reset_params(text: str, retry_after: str | None) -> dict:
    """When the limit lifts: `reset_at` (UTC) for a duration, else `reset_text` in the provider's words."""
    duration = _DURATION_RE.search(text)
    seconds = sum(float(amount) * _UNIT_SECONDS[unit.lower()]
                  for amount, unit in re.findall(r"(\d+(?:\.\d+)?)\s*([dhms])", duration.group(1), re.IGNORECASE)) if duration else 0
    if not seconds and (retry_after or "").isdigit():
        seconds = int(retry_after)
    if seconds:
        return {"reset_at": (datetime.now(timezone.utc) + timedelta(seconds=seconds)).isoformat(timespec="seconds")}
    clock = _CLOCK_RE.search(text)
    return {"reset_text": clock.group(1).strip()} if clock else {}


def provider_error(provider: str, message: str, *details: str, status: int | None = None, retry_after: str | None = None,
                   fallback: str = "generation_failed", **params) -> GenerationError:
    """The failure `provider` reported, with its cause read from `details` in order, then from the HTTP status."""
    code, source = next(((found, text) for text in details if (found := classify_provider_text(text))), (None, ""))
    if not code and status:
        code = _STATUS_CODES.get(status) or ("provider_unavailable" if status >= 500 else None)
        source = " ".join(details)
    if code in {"quota_exceeded", "insufficient_credits", "rate_limited"}:
        params.update(_reset_params(source, retry_after))
    return GenerationError(code or fallback, message, provider=provider, **params)


def generation_error_payload(exc: Exception) -> dict:
    from services.document_tasks import classify_error

    code, _ = classify_error(exc)
    return {
        "code": code,
        "params": getattr(exc, "error_params", {}),
        "fallback": "Translation failed. Check the error code and server logs.",
    }


def chat_error_payload(exc: Exception) -> dict:
    """The `error` event of a chat stream: why it failed, plus the raw text for the card's details."""
    from services.document_tasks import classify_error

    code = classify_error(exc)[0]
    if code == "generation_failed":
        code = classify_provider_text(str(exc)) or code
    return {"code": code, "params": getattr(exc, "error_params", {}), "message": str(exc)}
