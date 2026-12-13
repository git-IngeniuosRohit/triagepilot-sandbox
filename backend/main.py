import asyncio
import hashlib
import inspect
import json
import logging
import os
import re
import threading
import time
from collections import deque
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, List, Optional
from urllib.parse import urlsplit

import httpx
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from google import genai
from google.genai import errors as genai_errors
from google.genai import types as genai_types
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    field_validator,
    model_validator,
)
from starlette.middleware.trustedhost import TrustedHostMiddleware

load_dotenv(Path(__file__).resolve().parent / ".env")


_GITHUB_TOKEN_RE = re.compile(
    r"(?:gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,})"
)
_GEMINI_API_KEY_RE = re.compile(r"AIza[0-9A-Za-z_-]{10,}")
_BEARER_RE = re.compile(r"(?i)\b(Bearer)\s+[A-Za-z0-9._~+/=-]+")
_SECRET_ENV_SUFFIXES = (
    "_TOKEN",
    "_API_KEY",
    "_SECRET",
    "_PASSWORD",
    "_PRIVATE_KEY",
)
_SECRET_ENV_NAMES = frozenset({"GITHUB_TOKEN", "GEMINI_API_KEY"})
_REPO_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}$")

MAX_ISSUE_NUMBER = 10_000_000
MAX_LABEL_COUNT = 10
MAX_LABEL_LENGTH = 50
MAX_REPLY_LENGTH = 5_000
MAX_TITLE_LENGTH = 300
MAX_BODY_LENGTH = 20_000
MAX_INSTRUCTION_LENGTH = 2_000
DEFAULT_MAX_REQUEST_BYTES = 64 * 1024

_DEFAULT_ALLOWED_HOSTS = ("localhost", "127.0.0.1", "testserver", "testclient")
_DEFAULT_ALLOWED_ORIGINS = (
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:8000",
    "http://127.0.0.1:8000",
)


def _env_bool(name: str, default: bool = False) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _env_int(name: str, default: int, minimum: int = 1, maximum: int = 100_000) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = int(raw.strip())
    except (TypeError, ValueError):
        return default
    return max(minimum, min(maximum, value))


def _env_float(
    name: str, default: float, minimum: float = 1.0, maximum: float = 600.0
) -> float:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = float(raw.strip())
    except (TypeError, ValueError):
        return default
    return max(minimum, min(maximum, value))


def _docs_enabled() -> bool:
    """API docs stay on for local development and are off in deployment mode."""
    if _env_bool("DISABLE_DOCS", False):
        return False
    environment = (
        os.getenv("APP_ENV") or os.getenv("ENVIRONMENT") or "development"
    ).strip().lower()
    return environment not in {"production", "prod"}


def _split_env_list(name: str) -> list[str]:
    raw = os.getenv(name, "")
    return [item.strip() for item in raw.split(",") if item.strip()]


def _configured_secret_values() -> list[str]:
    """Return exact secret values configured in the environment, longest first."""
    values: set[str] = set()
    for name, value in os.environ.items():
        if not value:
            continue
        cleaned = value.strip()
        if len(cleaned) < 8:
            continue
        upper = name.upper()
        if upper in _SECRET_ENV_NAMES or upper.endswith(_SECRET_ENV_SUFFIXES):
            values.add(cleaned)
    return sorted(values, key=len, reverse=True)


def _redact_secrets(text: str) -> str:
    """Redact known credential patterns and the exact configured secret values."""
    if not text:
        return text
    redacted = str(text)
    for secret in _configured_secret_values():
        redacted = redacted.replace(secret, "REDACTED")
    redacted = _GITHUB_TOKEN_RE.sub("REDACTED", redacted)
    redacted = _GEMINI_API_KEY_RE.sub("REDACTED", redacted)
    redacted = _BEARER_RE.sub(r"\1 REDACTED", redacted)
    return redacted


def _redact_auth_header(value: str) -> str:
    """Redact Authorization header values (including Bearer credentials)."""
    if not value or not isinstance(value, str):
        return value
    return _BEARER_RE.sub(r"\1 REDACTED", value)


_DOCS_ENABLED = _docs_enabled()

app = FastAPI(
    title="TriagePilot",
    description="AI-Powered GitHub Issue Triage Agent for Hackathon Demo - Powered by Gemini 3.8 Flash",
    version="1.0.0",
    docs_url="/docs" if _DOCS_ENABLED else None,
    redoc_url="/redoc" if _DOCS_ENABLED else None,
    openapi_url="/openapi.json" if _DOCS_ENABLED else None,
)

# === LOGGING SETUP ===
logger = logging.getLogger("uvicorn.error")
logging.basicConfig(
    level=logging.INFO,
    format='%(message)s [%(levelname)s]',
)

# Setup file handler for error logs - use temp location that works on macOS
try:
    import tempfile
    log_file = Path(tempfile.gettempdir()) / "triagepilot_errors.log"
    file_handler = logging.FileHandler(str(log_file))
    file_handler.setFormatter(logging.Formatter('%(asctime)s - %(levelname)s - %(message)s'))
    logger.addHandler(file_handler)
except Exception as e:
    logger.warning("Failed to set up file handler: %s", type(e).__name__)


class _SecretRedactionFilter(logging.Filter):
    """Redact configured secrets from every log record that passes through."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            record.msg = _redact_secrets(record.getMessage())
            record.args = ()
        except Exception:  # Never let logging expose an unreadable raw record.
            record.msg = "Log record redacted"
            record.args = ()
        return True


def _install_redaction_filter() -> None:
    # Attach to loggers as well as existing handlers. Uvicorn may add its own
    # handler after this module is imported, and logger-level filters still
    # apply when the record propagates.
    for target in (logging.getLogger(), logger):
        if not any(isinstance(item, _SecretRedactionFilter) for item in target.filters):
            target.addFilter(_SecretRedactionFilter())

    handlers = set(logging.getLogger().handlers) | set(logger.handlers)
    for handler in handlers:
        if not any(isinstance(item, _SecretRedactionFilter) for item in handler.filters):
            handler.addFilter(_SecretRedactionFilter())


_install_redaction_filter()

# === CONFIGURATION ===
GEMINI_TIMEOUT_SECONDS = _env_float(
    "GEMINI_TIMEOUT_SECONDS", 45.0, minimum=5.0, maximum=180.0
)
# Retries after the initial attempt when running without a backup failover
# target (3 retries == 4 total attempts). When an independent backup provider
# is configured, _call_gemini_with_failover caps Primary at 1 attempt so
# timeouts, 503s, and transport failures fail over immediately.
MAX_GEMINI_RETRIES = 3
GEMINI_RETRY_DELAYS_SECONDS = (2.0, 4.0, 8.0)


def _provider_timeout_seconds(slot: str) -> float:
    """Resolve the per-attempt timeout for primary or backup Gemini."""
    env_name = (
        "GEMINI_PRIMARY_TIMEOUT_SECONDS"
        if slot == "primary"
        else "GEMINI_BACKUP_TIMEOUT_SECONDS"
    )
    if os.getenv(env_name, "").strip():
        return _env_float(
            env_name, GEMINI_TIMEOUT_SECONDS, minimum=5.0, maximum=180.0
        )
    return GEMINI_TIMEOUT_SECONDS
MAX_REQUEST_BYTES = _env_int(
    "MAX_REQUEST_BYTES",
    DEFAULT_MAX_REQUEST_BYTES,
    minimum=4_096,
    maximum=1_048_576,
)

TRIAGE_SCHEMA = {
    "type": "object",
    "properties": {
        "summary": {"type": "string", "maxLength": 4000},
        "severity": {
            "type": "string",
            "enum": ["low", "medium", "high", "critical"],
        },
        "labels": {
            "type": "array",
            "maxItems": MAX_LABEL_COUNT,
            "items": {"type": "string", "maxLength": MAX_LABEL_LENGTH},
        },
        "duplicate_candidates": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "number": {"type": "integer"},
                    "title": {"type": "string"},
                    "reason": {"type": "string"},
                },
                "required": ["number", "title", "reason"],
            },
        },
        "reply_draft": {"type": "string", "maxLength": MAX_REPLY_LENGTH},
    },
    "required": [
        "summary",
        "severity",
        "labels",
        "duplicate_candidates",
        "reply_draft",
    ],
}


def _has_disallowed_controls(value: str, *, allow_newlines: bool = False) -> bool:
    allowed = {"\n", "\r", "\t"} if allow_newlines else set()
    return any(
        (ord(char) < 32 or ord(char) == 127) and char not in allowed
        for char in value
    )


class TriageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    issue_number: Optional[StrictInt] = Field(
        default=None, gt=0, le=MAX_ISSUE_NUMBER
    )
    title: Optional[str] = Field(default=None, min_length=1, max_length=MAX_TITLE_LENGTH)
    body: Optional[str] = Field(default=None, max_length=MAX_BODY_LENGTH)
    instruction: Optional[str] = Field(
        default=None, max_length=MAX_INSTRUCTION_LENGTH
    )

    @model_validator(mode="after")
    def validate_target(self) -> "TriageRequest":
        if self.issue_number is None and not (self.title and self.title.strip()):
            raise ValueError("Provide either issue_number or title")
        return self


class ApproveRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    issue_number: StrictInt = Field(gt=0, le=MAX_ISSUE_NUMBER)
    labels: List[str] = Field(default_factory=list, max_length=MAX_LABEL_COUNT)
    reply_draft: str = Field(default="", max_length=MAX_REPLY_LENGTH)
    confirmed: StrictBool = False

    @field_validator("labels")
    @classmethod
    def validate_labels(cls, labels: list[str]) -> list[str]:
        normalized: list[str] = []
        for label in labels:
            if not isinstance(label, str):
                raise ValueError("Each label must be a string")
            value = label.strip()
            if not value:
                raise ValueError("Labels cannot be empty")
            if len(value) > MAX_LABEL_LENGTH:
                raise ValueError(
                    f"Each label must be at most {MAX_LABEL_LENGTH} characters"
                )
            if _has_disallowed_controls(value):
                raise ValueError("Labels cannot contain control characters")
            if value not in normalized:
                normalized.append(value)
        return normalized

    @field_validator("reply_draft")
    @classmethod
    def validate_reply_draft(cls, value: str) -> str:
        if _has_disallowed_controls(value, allow_newlines=True):
            raise ValueError("Reply draft contains unsupported control characters")
        return value

    @model_validator(mode="after")
    def validate_actions(self) -> "ApproveRequest":
        if not self.labels and not self.reply_draft.strip():
            raise ValueError("Provide at least one label or a reply draft")
        return self


class GeminiError(RuntimeError):
    """Expected Gemini failure that can use the deterministic fallback."""


class GeminiConfigurationError(GeminiError):
    """Gemini is not configured (for example, the API key is missing)."""


class GeminiQuotaError(GeminiError):
    """Gemini rejected the request because its quota or rate limit is exhausted."""


class GeminiUnavailableError(GeminiError):
    """Gemini failed after retries or returned unusable output."""


class GeminiCredentialError(GeminiUnavailableError):
    """Gemini rejected the configured credential (401/403 or invalid API key)."""


class GeminiAllProvidersFailed(GeminiError):
    """Both the primary and backup Gemini configurations failed."""

    def __init__(
        self,
        message: str,
        *,
        primary_failure: str,
        backup_failure: str,
        primary_detail: Optional[str] = None,
        backup_detail: Optional[str] = None,
        provider_events: Optional[list[dict[str, Any]]] = None,
    ) -> None:
        super().__init__(message)
        self.primary_failure = primary_failure
        self.backup_failure = backup_failure
        self.primary_detail = primary_detail
        self.backup_detail = backup_detail
        self.provider_events = list(provider_events or [])


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _trace_event(
    *,
    step_id: str,
    tool_name: str,
    action: str,
    reason: str,
    status: str,
    started_at: str,
    completed_at: str,
    duration_ms: float,
    safe_result_summary: str,
    safe_error_category: Optional[str] = None,
) -> dict[str, Any]:
    return {
        "step_id": step_id,
        "tool_name": tool_name,
        "action": action,
        "reason": reason,
        "status": status,
        "started_at": started_at,
        "completed_at": completed_at,
        "duration_ms": max(0, int(round(duration_ms))),
        "safe_result_summary": safe_result_summary,
        "safe_error_category": safe_error_category,
    }


async def _timed_async(coro):
    started_at = _utc_now_iso()
    t0 = time.perf_counter()
    value = await coro
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    completed_at = _utc_now_iso()
    return value, started_at, completed_at, elapsed_ms


DEFAULT_GEMINI_MODEL = "gemini-3.8-flash"
_MODEL_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")


@dataclass(frozen=True)
class GeminiProviderConfig:
    """One independently configured Gemini provider slot."""

    slot: str
    label: str
    key_env: str
    model_env: str
    api_key: str
    model: str
    configured: bool
    duplicate_of_primary: bool = False


def _clean_model_name(value: Optional[str], default: str = DEFAULT_GEMINI_MODEL) -> str:
    cleaned = (value or "").strip()
    return cleaned if _MODEL_NAME_RE.fullmatch(cleaned) else default


def _gemini_provider_configs() -> tuple[GeminiProviderConfig, GeminiProviderConfig]:
    """Return the primary and backup provider slots from the environment."""
    primary_key = os.getenv("GEMINI_API_KEY", "").strip()
    primary_model = _clean_model_name(os.getenv("GEMINI_MODEL"), DEFAULT_GEMINI_MODEL)

    backup_key = os.getenv("GEMINI_BACKUP_API_KEY", "").strip()
    backup_model_value = os.getenv("GEMINI_BACKUP_MODEL", "").strip()
    backup_model = _clean_model_name(backup_model_value or primary_model, primary_model)
    duplicate = bool(primary_key and backup_key and primary_key == backup_key)

    return (
        GeminiProviderConfig(
            slot="primary",
            label="Primary Gemini",
            key_env="GEMINI_API_KEY",
            model_env="GEMINI_MODEL",
            api_key=primary_key,
            model=primary_model,
            configured=bool(primary_key),
        ),
        GeminiProviderConfig(
            slot="backup",
            label="Backup Gemini",
            key_env="GEMINI_BACKUP_API_KEY",
            model_env="GEMINI_BACKUP_MODEL",
            api_key=backup_key,
            model=backup_model,
            configured=bool(backup_key),
            duplicate_of_primary=duplicate,
        ),
    )


def _provider_failure_category(exc: BaseException) -> str:
    if isinstance(exc, GeminiQuotaError):
        return "quota_exhausted"
    if isinstance(exc, GeminiCredentialError):
        return "credential_rejected"
    if isinstance(exc, GeminiConfigurationError):
        return "configuration_error"
    return "unavailable"


def _provider_failure_detail(exc: BaseException) -> str:
    return _safe_error_message(exc) if exc is not None else ""


class _ProviderHealthRegistry:
    """Tracks only provider outcomes observed from real requests."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._outcomes: dict[str, dict[str, Any]] = {}
        self._active_source = "none"
        self._active_model: Optional[str] = None
        self._last_updated: Optional[str] = None

    @staticmethod
    def _now() -> str:
        return datetime.now(timezone.utc).isoformat()

    def reset(self) -> None:
        with self._lock:
            self._outcomes.clear()
            self._active_source = "none"
            self._active_model = None
            self._last_updated = None

    def record_failure(self, slot: str, reason: str, model: str) -> None:
        with self._lock:
            self._outcomes[slot] = {
                "outcome": "failure",
                "reason": reason,
                "model": model,
                "at": self._now(),
            }
            self._last_updated = self._now()

    def record_success(self, slot: str, model: str) -> None:
        with self._lock:
            self._outcomes[slot] = {
                "outcome": "success",
                "reason": "",
                "model": model,
                "at": self._now(),
            }
            self._active_source = slot
            self._active_model = model
            self._last_updated = self._now()

    def set_fallback_active(self) -> None:
        with self._lock:
            self._active_source = "fallback"
            self._active_model = None
            self._last_updated = self._now()

    def set_none(self) -> None:
        with self._lock:
            self._active_source = "none"
            self._active_model = None

    def snapshot(
        self,
        primary: GeminiProviderConfig,
        backup: GeminiProviderConfig,
    ) -> dict[str, Any]:
        with self._lock:
            outcomes = {
                slot: dict(value) for slot, value in self._outcomes.items()
            }
            active_source = self._active_source
            active_model = self._active_model
            last_updated = self._last_updated

        def slot_snapshot(
            config: GeminiProviderConfig, *, backup_slot: bool = False
        ) -> dict[str, Any]:
            outcome = outcomes.get(config.slot)
            if not config.configured:
                status = "not_configured"
                message = (
                    f"{config.label} is not configured. Set {config.key_env} in the "
                    "backend environment to enable it."
                )
            elif config.duplicate_of_primary:
                status = "configuration_error"
                message = (
                    "Backup Gemini uses the same key as Primary Gemini. Use a key "
                    "from an independent Google Cloud project for real quota isolation."
                )
            elif outcome and outcome.get("outcome") == "success":
                if backup_slot:
                    if active_source == "backup":
                        status = "active"
                        message = "Backup Gemini processed the most recent request."
                    else:
                        status = "configured"
                        message = "Backup Gemini is configured and ready."
                else:
                    status = "healthy"
                    message = "Primary Gemini processed the most recent AI request."
            elif outcome and outcome.get("outcome") == "failure":
                reason = outcome.get("reason")
                if reason == "quota_exhausted":
                    status = "quota_exhausted"
                    message = (
                        "Google reports the project's quota or rate limit is exhausted. "
                        "Quota resets follow Google's published policy for this project."
                    )
                elif reason == "configuration_error":
                    status = "configuration_error"
                    message = (
                        "Primary Gemini configuration needs attention. Update "
                        "GEMINI_API_KEY in your backend environment."
                        if not backup_slot
                        else "Backup Gemini configuration needs attention. Update "
                        "GEMINI_BACKUP_API_KEY in your backend environment."
                    )
                elif reason == "credential_rejected":
                    status = "credential_rejected"
                    message = (
                        "Google rejected the Primary Gemini credential. Check "
                        "GEMINI_API_KEY in your backend environment."
                        if not backup_slot
                        else "Google rejected the Backup Gemini credential. Check "
                        "GEMINI_BACKUP_API_KEY in your backend environment."
                    )
                else:
                    status = "unavailable"
                    message = (
                        f"{config.label} was unavailable for the most recent request."
                    )
            else:
                status = "configured"
                message = f"{config.label} is configured and ready."

            if backup_slot and active_source == "backup" and status == "configured":
                status = "active"

            return {
                "slot": config.slot,
                "label": config.label,
                "configured": config.configured,
                "status": status,
                "model": config.model,
                "last_checked": outcome.get("at") if outcome else None,
                "message": message,
            }

        primary_snapshot = slot_snapshot(primary)
        backup_snapshot = slot_snapshot(backup, backup_slot=True)
        active_label = {
            "primary": "Gemini Primary",
            "backup": "Gemini Backup",
            "fallback": "Deterministic fallback",
            "none": "Not run yet",
        }.get(active_source, "Not run yet")

        notification = _provider_notification(
            primary_snapshot, backup_snapshot, active_source
        )

        return {
            "primary": primary_snapshot,
            "backup": backup_snapshot,
            "active": {
                "provider": active_source,
                "label": active_label,
                "model": active_model,
            },
            "notification": notification,
            "quota_policy": (
                "Google controls when project quota resets. Replacing a key with "
                "another key from the same project does not create a new quota."
            ),
            "updated_at": last_updated,
        }


def _provider_notification(
    primary: dict[str, Any],
    backup: dict[str, Any],
    active_source: str,
) -> Optional[dict[str, str]]:
    """Build one secret-free owner notification for the UI and logs."""
    if active_source == "backup":
        if primary["status"] == "quota_exhausted":
            message = (
                "Primary Gemini quota exceeded. TriagePilot switched to the backup "
                "Gemini project."
            )
            return {
                "id": "backup-active-quota",
                "tone": "warning",
                "title": "Backup Gemini active",
                "message": message,
            }
        if primary["status"] in ("configuration_error", "credential_rejected"):
            return {
                "id": "backup-active-config",
                "tone": "warning",
                "title": "Backup Gemini active",
                "message": (
                    "Primary Gemini configuration needs attention. TriagePilot is "
                    "using the independently configured backup Gemini project."
                ),
            }
        return {
            "id": "backup-active-unavailable",
            "tone": "warning",
            "title": "Backup Gemini active",
            "message": (
                "Primary Gemini was unavailable. TriagePilot switched to the "
                "backup Gemini project."
            ),
        }

    if active_source == "fallback":
        if (
            backup["configured"]
            and backup["status"] not in ("not_configured", "configuration_error")
        ):
            return {
                "id": "both-failed",
                "tone": "danger",
                "title": "AI providers unavailable",
                "message": (
                    "Primary and backup Gemini both failed. TriagePilot produced this "
                    "result with the deterministic fallback; no AI-generated content "
                    "was returned."
                ),
            }
        if primary["status"] in ("not_configured", "configuration_error"):
            return {
                "id": "ai-not-configured",
                "tone": "danger",
                "title": "AI provider not configured",
                "message": (
                    "No usable Gemini provider is configured. This result came from "
                    "the deterministic fallback; no AI-generated content was returned."
                ),
            }
        return {
            "id": "primary-failed-no-backup",
            "tone": "warning",
            "title": "Primary Gemini failed",
            "message": (
                "Primary Gemini failed and no independent backup project completed "
                "the request. This result came from the deterministic fallback; no "
                "AI-generated content was returned."
            ),
        }

    if primary["status"] in ("configuration_error", "credential_rejected"):
        return {
            "id": "primary-config",
            "tone": "danger",
            "title": "Primary Gemini needs configuration",
            "message": (
                "Primary Gemini configuration needs attention. Update "
                "GEMINI_API_KEY in your backend environment."
            ),
        }

    if primary["status"] == "quota_exhausted" and not backup["configured"]:
        return {
            "id": "quota-no-backup",
            "tone": "warning",
            "title": "Primary Gemini quota exhausted",
            "message": (
                "Primary Gemini quota is exhausted and no backup project is "
                "configured. Quota resets follow Google's published quota policy; "
                "a replacement key from the same project shares the same quota."
            ),
        }

    return None


_provider_health = _ProviderHealthRegistry()


def _provider_health_snapshot() -> dict[str, Any]:
    primary, backup = _gemini_provider_configs()
    return _provider_health.snapshot(primary, backup)


def _allowed_issue_numbers() -> Optional[frozenset[int]]:
    """Parse ALLOWED_ISSUE_NUMBERS. None means unrestricted (local development)."""
    raw = os.getenv("ALLOWED_ISSUE_NUMBERS", "").strip()
    if not raw:
        return None

    numbers: set[int] = set()
    for part in re.split(r"[,\s]+", raw):
        if not part:
            continue
        if "-" in part:
            start_text, _, end_text = part.partition("-")
            if start_text.isdigit() and end_text.isdigit():
                start, end = int(start_text), int(end_text)
                if 1 <= start <= end <= MAX_ISSUE_NUMBER and end - start <= 1_000:
                    numbers.update(range(start, end + 1))
                    continue
        elif part.isdigit():
            number = int(part)
            if 1 <= number <= MAX_ISSUE_NUMBER:
                numbers.add(number)
                continue
        logger.warning("Ignoring invalid ALLOWED_ISSUE_NUMBERS entry")

    # A configured but malformed list fails closed.
    return frozenset(numbers)


def _ensure_issue_allowed(issue_number: int) -> None:
    allowed = _allowed_issue_numbers()
    if allowed is not None and issue_number not in allowed:
        raise HTTPException(
            status_code=403,
            detail="This demo is restricted to the configured sandbox issues.",
        )


def _github_config(require_token: bool = True) -> tuple[dict[str, str], str]:
    """Return GitHub headers and repo, raising a safe HTTP error if unconfigured."""
    repo = os.getenv("GITHUB_REPO", "").strip()
    token = os.getenv("GITHUB_TOKEN", "").strip()

    if not repo:
        raise HTTPException(status_code=500, detail="GITHUB_REPO is not configured")
    if not _REPO_RE.fullmatch(repo):
        raise HTTPException(
            status_code=500,
            detail="GITHUB_REPO must be configured as owner/repo",
        )
    if require_token and not token:
        raise HTTPException(status_code=500, detail="GITHUB_TOKEN is not configured")

    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers, repo


def _get_headers(require_token: bool = False) -> tuple[dict[str, str], str]:
    """Return one consistent (headers, repo) tuple on every successful path."""
    return _github_config(require_token=require_token)


def _validate_token_scope(token: str) -> dict[str, str]:
    """Validate GitHub token for basic existence. Note: Cannot verify full scope without API.

    This function validates that the token string exists and has reasonable length.
    Full permission verification requires calling GitHub's /user/permissions endpoint.
    """
    if not token or not token.strip():
        return {"message": "Token must be configured", "warning": "Please set GITHUB_TOKEN in .env"}

    # Basic validation: ensure it has reasonable length for PAT tokens
    if len(token) < 8:
        return {
            "message": "Token appears too short to be valid",
            "warning": "Ensure token is a proper fine-grained PAT"
        }

    logger.info("GitHub token validated (no token fragments logged)")
    return {"message": "Token scope validated"}


def _safe_github_error_text(response: Any) -> str:
    safe_text = _redact_secrets(getattr(response, "text", "") or "").strip()
    if len(safe_text) > 500:
        safe_text = safe_text[:500] + "…"
    return safe_text or "GitHub returned an error response"


async def _fetch_github_issue(
    repo: str, headers: dict[str, str], issue_number: int
) -> dict[str, Any]:
    url = f"https://api.github.com/repos/{repo}/issues/{issue_number}"
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.get(url, headers=headers)
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=502,
            detail="GitHub API is unreachable. Please retry shortly.",
        ) from exc
    if resp.status_code >= 400:
        raise HTTPException(
            status_code=resp.status_code,
            detail=f"GitHub API error: {_safe_github_error_text(resp)}",
        )
    try:
        data = resp.json()
    except (TypeError, ValueError) as exc:
        raise HTTPException(
            status_code=502,
            detail="GitHub returned an unexpected response.",
        ) from exc
    if not isinstance(data, dict):
        raise HTTPException(
            status_code=502,
            detail="GitHub returned an unexpected response.",
        )
    return data


async def _fetch_recent_issues(
    repo: str, headers: dict[str, str], exclude_number: Optional[int] = None
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    url = f"https://api.github.com/repos/{repo}/issues"
    unavailable_msg = "Duplicate checking could not be completed because GitHub was unavailable."
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                url,
                headers=headers,
                params={"state": "all", "per_page": 20},
            )
        if resp.status_code >= 400:
            return [], {
                "status": "unavailable",
                "message": unavailable_msg,
                "candidates_checked": 0,
                "error_category": f"github_http_{resp.status_code}",
            }
        items = resp.json()
        if not isinstance(items, list):
            return [], {
                "status": "unavailable",
                "message": unavailable_msg,
                "candidates_checked": 0,
                "error_category": "github_invalid_response",
            }
        candidates: list[dict[str, Any]] = []
        malformed_count = 0
        for item in items:
            if not isinstance(item, dict):
                malformed_count += 1
                continue
            if "pull_request" in item:
                continue
            number = item.get("number")
            title = item.get("title")
            if isinstance(number, bool) or not isinstance(number, int) or not isinstance(title, str):
                malformed_count += 1
                continue
            if number == exclude_number:
                continue
            raw_body = item.get("body")
            excerpt = (
                " ".join(raw_body.split())[:180]
                if isinstance(raw_body, str) and raw_body.strip()
                else ""
            )
            candidates.append(
                {
                    "number": number,
                    "title": title,
                    "excerpt": excerpt,
                }
            )
        if malformed_count > 0 and candidates:
            return candidates, {
                "status": "partial",
                "message": (
                    f"Duplicate checking partially completed ({len(candidates)} candidate(s) loaded; "
                    f"{malformed_count} record(s) could not be parsed)."
                ),
                "candidates_checked": len(candidates),
                "error_category": "github_partial_response",
            }
        if malformed_count > 0 and not candidates:
            return [], {
                "status": "unavailable",
                "message": unavailable_msg,
                "candidates_checked": 0,
                "error_category": "github_invalid_response",
            }
        return candidates, {
            "status": "completed",
            "message": f"Checked {len(candidates)} nearby issue(s) from GitHub.",
            "candidates_checked": len(candidates),
            "error_category": None,
        }
    except (httpx.HTTPError, TypeError, ValueError):
        return [], {
            "status": "unavailable",
            "message": unavailable_msg,
            "candidates_checked": 0,
            "error_category": "github_unavailable",
        }


async def _fetch_repo_labels(
    repo: str, headers: dict[str, str]
) -> tuple[list[str], bool]:
    """Fetch repository labels; gracefully degrade on failure."""
    url = f"https://api.github.com/repos/{repo}/labels"
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                url,
                headers=headers,
                params={"per_page": 100},
            )
        if resp.status_code >= 400:
            return [], False
        items = resp.json()
        if not isinstance(items, list):
            return [], False
        labels: list[str] = []
        for item in items:
            if not isinstance(item, dict):
                continue
            name = item.get("name")
            if isinstance(name, str) and name.strip():
                labels.append(name.strip())
        return labels, True
    except (httpx.HTTPError, TypeError, ValueError):
        return [], False


async def _fetch_issue_comments(
    repo: str, headers: dict[str, str], issue_number: int
) -> tuple[list[dict[str, str]], bool]:
    """Fetch recent comments on the target issue; gracefully degrade on failure."""
    url = f"https://api.github.com/repos/{repo}/issues/{issue_number}/comments"
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                url,
                headers=headers,
                params={"per_page": 10},
            )
        if resp.status_code >= 400:
            return [], False
        items = resp.json()
        if not isinstance(items, list):
            return [], False
        comments: list[dict[str, str]] = []
        for item in items:
            if not isinstance(item, dict):
                continue
            body_text = item.get("body")
            if not isinstance(body_text, str) or not body_text.strip():
                continue
            user = item.get("user")
            author = (
                user.get("login")
                if isinstance(user, dict) and isinstance(user.get("login"), str)
                else "unknown"
            )
            comments.append(
                {
                    "user": author,
                    "body": body_text.strip()[:300],
                }
            )
        return comments, True
    except (httpx.HTTPError, TypeError, ValueError):
        return [], False


def _self_check_triage_result(
    result: dict[str, Any],
    *,
    issue_number: Optional[int],
    existing_issue_labels: list[str],
    repo_labels: list[str],
    repo_labels_fetched: bool,
) -> dict[str, Any]:
    """Deterministically verify labels and duplicate candidates against GitHub context."""
    existing_lookup = {
        lbl.strip().lower()
        for lbl in existing_issue_labels
        if isinstance(lbl, str) and lbl.strip()
    }
    raw_labels = [
        lbl.strip()
        for lbl in (result.get("labels") or [])
        if isinstance(lbl, str) and lbl.strip()
    ]
    net_new_labels: list[str] = []
    removed_existing_labels: list[str] = []
    seen_new: set[str] = set()
    seen_removed: set[str] = set()

    for label in raw_labels:
        key = label.lower()
        if key in existing_lookup:
            if key not in seen_removed:
                seen_removed.add(key)
                removed_existing_labels.append(label)
        elif key not in seen_new:
            seen_new.add(key)
            net_new_labels.append(label)

    raw_duplicates = list(result.get("duplicate_candidates") or [])
    filtered_duplicates = [
        candidate
        for candidate in raw_duplicates
        if not (
            issue_number is not None
            and isinstance(candidate, dict)
            and candidate.get("number") == issue_number
        )
    ]
    removed_self_duplicate = len(filtered_duplicates) < len(raw_duplicates)

    new_repo_labels: list[str] = []
    if repo_labels_fetched:
        repo_lookup = {
            lbl.strip().lower()
            for lbl in repo_labels
            if isinstance(lbl, str) and lbl.strip()
        }
        new_repo_labels = [
            label for label in net_new_labels if label.lower() not in repo_lookup
        ]

    notes: list[str] = []
    if removed_existing_labels:
        notes.append(
            f"Filtered {len(removed_existing_labels)} label(s) already on issue #{issue_number}: "
            + ", ".join(removed_existing_labels)
            + "."
        )
    if removed_self_duplicate:
        notes.append(f"Removed self-referential duplicate candidate #{issue_number}.")
    if repo_labels_fetched and new_repo_labels:
        notes.append(
            "Proposed label(s) not yet in repository label catalog: "
            + ", ".join(new_repo_labels)
            + "."
        )
    if not repo_labels_fetched:
        notes.append("Repository label catalog was unavailable; existing-catalog check skipped.")
    if not notes:
        notes.append(
            "All proposed labels are net-new for this issue and match the repository label catalog."
        )

    passed = not removed_existing_labels and not removed_self_duplicate
    return {
        **result,
        "labels": net_new_labels,
        "duplicate_candidates": filtered_duplicates,
        "already_applied_labels": removed_existing_labels,
        "self_check": {
            "passed": passed,
            "removed_existing_labels": removed_existing_labels,
            "removed_self_duplicate": removed_self_duplicate,
            "new_repo_labels": new_repo_labels,
            "notes": notes,
        },
    }


def _tokenize(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-z0-9]{3,}", text.lower())}


def _rule_based_triage(
    title: str,
    body: str,
    recent_issues: list[dict[str, Any]],
    reason: str = "gemini_unavailable",
) -> dict[str, Any]:
    text = f"{title}\n{body}".lower()

    if any(k in text for k in ("crash", "data loss", "security", "vulnerability", "500", "outage")):
        severity = "critical"
    elif any(k in text for k in ("broken", "fail", "error", "exception", "regression", "urgent")):
        severity = "high"
    elif any(k in text for k in ("slow", "ui", "feature", "enhancement", "improve", "support")):
        severity = "medium"
    else:
        severity = "low"

    labels: list[str] = []
    if any(k in text for k in ("bug", "error", "fail", "crash", "exception", "broken", "fix")):
        labels.append("bug")
    if any(k in text for k in ("feature", "enhancement", "add ", "support", "request")):
        labels.append("enhancement")
    if any(k in text for k in ("doc", "readme", "typo", "guide")):
        labels.append("documentation")
    if any(k in text for k in ("how to", "question", "help", "?")):
        labels.append("question")
    if any(k in text for k in ("security", "auth", "token", "xss", "cve")):
        labels.append("security")
    if not labels:
        labels.append("triage")

    target_tokens = _tokenize(title)
    duplicate_candidates: list[dict[str, Any]] = []
    if target_tokens:
        for candidate in recent_issues:
            cand_tokens = _tokenize(candidate["title"])
            overlap = target_tokens & cand_tokens
            if len(overlap) >= 2:
                duplicate_candidates.append(
                    {
                        "number": candidate["number"],
                        "title": candidate["title"],
                        "reason": f"Shared keywords: {', '.join(sorted(overlap)[:4])}",
                    }
                )
            if len(duplicate_candidates) >= 3:
                break

    # Apply redaction to potential sensitive content
    summary = f"Rule-based triage for '{title.strip()}': classified as {severity} severity ({', '.join(labels)})."
    reply_draft = (
        "Thanks for opening this issue! We've triaged it as "
        f"`{severity}` severity with label(s) {', '.join(f'`{lbl}`' for lbl in labels)}. "
        "A maintainer will follow up shortly."
    )

    return {
        "summary": _redact_secrets(summary),
        "severity": severity,
        "labels": labels,
        "duplicate_candidates": duplicate_candidates,
        "reply_draft": reply_draft,
        "fallback_used": True,
        "fallback_reason": reason,
    }


def _with_issue_number(
    result: dict[str, Any], issue_number: Optional[int]
) -> dict[str, Any]:
    """Attach the selected GitHub issue number to a triage result."""
    return {**result, "issue_number": issue_number}


class _GeminiResponseError(GeminiError):
    """Gemini returned output that could not be used for triage."""


_TRIAGE_REQUIRED_KEYS = (
    "summary",
    "severity",
    "labels",
    "duplicate_candidates",
    "reply_draft",
)
_TRIAGE_SEVERITIES = frozenset({"low", "medium", "high", "critical"})
_JSON_FENCE_RE = re.compile(
    r"```(?:json)?\s*(.*?)\s*```", re.IGNORECASE | re.DOTALL
)


def _safe_error_message(exc: BaseException) -> str:
    """Return a bounded, redacted exception message suitable for logs."""
    message = _redact_secrets(str(exc)).strip()
    return message[:500] or type(exc).__name__


def _api_error_status(exc: BaseException) -> int:
    for attribute in ("code", "status_code", "status"):
        try:
            value = int(getattr(exc, attribute, 0))
        except (TypeError, ValueError):
            continue
        if value:
            return value
    return 0


_INTERACTIONS_CONNECTION_ERRORS = frozenset(
    {"APITimeoutError", "APIConnectionError", "APIWebSocketError"}
)


def _is_transient_api_error(exc: BaseException) -> bool:
    """Return True for rate limits, request timeouts, and server-side failures."""
    code = _api_error_status(exc)
    if code in (408, 429) or code >= 500:
        return True
    # The Interactions API reports client-side timeouts and dropped
    # connections without an HTTP status code.
    return (
        type(exc).__name__ in _INTERACTIONS_CONNECTION_ERRORS
        and type(exc).__module__.startswith("google.genai.")
    )


def _interaction_value(interaction: Any, key: str) -> Any:
    """Read a field from either an SDK model or a plain mapping."""
    if isinstance(interaction, dict):
        return interaction.get(key)
    return getattr(interaction, key, None)


def _text_from_steps(steps: Any) -> str:
    """Derive output text from Interaction steps when the SDK helper is absent."""
    if not isinstance(steps, list):
        return ""

    text_parts: list[str] = []
    collecting = False
    for step in reversed(steps):
        step_type = _interaction_value(step, "type")
        if step_type == "user_input":
            break
        if step_type == "thought":
            continue
        if step_type != "model_output":
            if collecting:
                break
            continue

        content = _interaction_value(step, "content")
        if not isinstance(content, list):
            continue

        should_stop = False
        for item in reversed(content):
            item_type = _interaction_value(item, "type")
            if item_type == "text":
                collecting = True
                text = _interaction_value(item, "text")
                text_parts.append(text if isinstance(text, str) else "")
            elif collecting:
                should_stop = True
                break
        if should_stop:
            break

    return "".join(reversed(text_parts))


def _extract_output_text(interaction: Any) -> str:
    """Return the model's trailing text output from an interactions response."""
    output_text = _interaction_value(interaction, "output_text")
    if isinstance(output_text, str) and output_text.strip():
        return output_text

    # The installed SDK normally derives output_text. Keep a steps-based
    # fallback for older/raw response objects that do not expose it.
    derived_text = _text_from_steps(_interaction_value(interaction, "steps"))
    if derived_text.strip():
        return derived_text

    if output_text is not None and not isinstance(output_text, str):
        raise _GeminiResponseError("Gemini response has an invalid output_text field")
    raise _GeminiResponseError("Gemini returned an empty response")


def _json_candidates(raw_text: str) -> list[str]:
    """Build bounded JSON candidates from model text, fences, and prose wrappers."""
    text = raw_text.strip().lstrip("\ufeff")
    candidates = [text]

    fence = _JSON_FENCE_RE.search(text)
    if fence:
        fenced = fence.group(1).strip()
        if fenced and fenced not in candidates:
            candidates.insert(0, fenced)

    start = text.find("{")
    end = text.rfind("}")
    if 0 <= start < end:
        embedded = text[start : end + 1]
        if embedded not in candidates:
            candidates.append(embedded)

    return candidates


def _load_json_output(raw_text: str) -> Any:
    """Parse JSON from model text, tolerating fences and harmless wrappers."""
    for candidate in _json_candidates(raw_text):
        try:
            parsed = json.loads(candidate)
        except (json.JSONDecodeError, TypeError):
            continue
        if isinstance(parsed, str):
            try:
                parsed = json.loads(parsed)
            except (json.JSONDecodeError, TypeError):
                pass
        return parsed
    raise _GeminiResponseError("Gemini returned invalid JSON")


def _validate_triage_payload(parsed: Any) -> dict[str, Any]:
    """Validate parsed JSON against the exact triage schema and normalize it."""
    if not isinstance(parsed, dict):
        raise _GeminiResponseError("Gemini response is not a JSON object")

    missing = [key for key in _TRIAGE_REQUIRED_KEYS if key not in parsed]
    if missing:
        raise _GeminiResponseError(
            "Gemini response is missing required keys: " + ", ".join(missing)
        )

    summary = parsed["summary"]
    if not isinstance(summary, str) or not summary.strip():
        raise _GeminiResponseError("Gemini response has an invalid summary")

    severity = parsed["severity"]
    if not isinstance(severity, str) or severity.strip().lower() not in _TRIAGE_SEVERITIES:
        raise _GeminiResponseError("Gemini response has an invalid severity")

    labels = parsed["labels"]
    if not isinstance(labels, list) or any(
        not isinstance(label, str) or not label.strip() for label in labels
    ):
        raise _GeminiResponseError("Gemini response has invalid labels")

    reply_draft = parsed["reply_draft"]
    if not isinstance(reply_draft, str) or not reply_draft.strip():
        raise _GeminiResponseError("Gemini response has an invalid reply_draft")

    raw_duplicates = parsed["duplicate_candidates"]
    if not isinstance(raw_duplicates, list):
        raise _GeminiResponseError("Gemini response has invalid duplicate_candidates")

    duplicate_candidates: list[dict[str, Any]] = []
    for index, candidate in enumerate(raw_duplicates):
        if not isinstance(candidate, dict):
            raise _GeminiResponseError(
                f"Gemini duplicate candidate {index} is not a JSON object"
            )

        missing_candidate_keys = [
            key for key in ("number", "title", "reason") if key not in candidate
        ]
        if missing_candidate_keys:
            raise _GeminiResponseError(
                f"Gemini duplicate candidate {index} is missing required keys: "
                + ", ".join(missing_candidate_keys)
            )

        number = candidate["number"]
        title = candidate["title"]
        reason = candidate["reason"]
        if isinstance(number, bool) or not isinstance(number, int) or number <= 0:
            raise _GeminiResponseError(
                f"Gemini duplicate candidate {index} has an invalid number"
            )
        if not isinstance(title, str) or not title.strip():
            raise _GeminiResponseError(
                f"Gemini duplicate candidate {index} has an invalid title"
            )
        if not isinstance(reason, str) or not reason.strip():
            raise _GeminiResponseError(
                f"Gemini duplicate candidate {index} has an invalid reason"
            )

        duplicate_candidates.append(
            {"number": number, "title": title.strip(), "reason": reason.strip()}
        )

    # Keep model output within the same limits that /api/approve enforces, so
    # a generated proposal can always be reviewed and submitted unchanged.
    normalized_labels = [
        label.strip()[:MAX_LABEL_LENGTH] for label in labels
    ][:MAX_LABEL_COUNT]

    return {
        "summary": summary.strip()[:4000],
        "severity": severity.strip().lower(),
        "labels": normalized_labels,
        "duplicate_candidates": duplicate_candidates,
        "reply_draft": reply_draft.strip()[:MAX_REPLY_LENGTH],
    }


def _parse_gemini_response(interaction: Any) -> dict[str, Any]:
    output_text = _extract_output_text(interaction)
    try:
        parsed = _load_json_output(output_text)
    except _GeminiResponseError:
        logger.warning("Gemini output was not valid JSON (chars=%s)", len(output_text))
        raise

    try:
        result = _validate_triage_payload(parsed)
    except _GeminiResponseError:
        top_level_keys = sorted(parsed) if isinstance(parsed, dict) else []
        keys_preview = ", ".join(top_level_keys[:20]) or "none"
        logger.warning(
            "Gemini JSON failed schema validation (top-level keys: %s)", keys_preview
        )
        raise

    result["fallback_used"] = False
    return result


def _call_gemini(
    title: str,
    body: str,
    recent_issues: list[dict[str, Any]],
    api_key: Optional[str] = None,
    instruction: Optional[str] = None,
    *,
    model: Optional[str] = None,
    comments: Optional[list[dict[str, str]]] = None,
    repo_labels: Optional[list[str]] = None,
    max_attempts: Optional[int] = None,
    timeout_seconds: Optional[float] = None,
) -> dict[str, Any]:
    """Call one Gemini provider with timeout and bounded retries.

    This function handles a single credential. Provider failover is handled by
    ``_call_gemini_with_failover``. When ``max_attempts`` is omitted,
    ``1 + MAX_GEMINI_RETRIES`` attempts are made with delays of 2s, 4s, and 8s
    for transient errors (never retrying 429 quota exhaustion).
    """
    if not api_key or not api_key.strip():
        raise GeminiConfigurationError("Gemini API key is not configured")

    selected_model = _clean_model_name(
        model or os.getenv("GEMINI_MODEL"), DEFAULT_GEMINI_MODEL
    )

    instruction_text = (instruction or "").strip()[:MAX_INSTRUCTION_LENGTH]

    # Build prompt with recent issues context. The authoritative schema is sent
    # through the SDK's response_format below, so it is not duplicated here.
    candidates_text = "\n".join(
        f"- #{item['number']}: {item['title']}"
        + (f" — {item['excerpt']}" if item.get("excerpt") else "")
        for item in recent_issues[:15]
    )
    comments_text = "\n".join(
        f"- @{item['user']}: {item['body']}" for item in (comments or [])[:10]
    )
    repo_labels_text = ", ".join((repo_labels or [])[:50])
    prompt = (
        "You are TriagePilot, a GitHub issue triage assistant.\n"
        "Analyze the issue and return one JSON object that matches the provided "
        "response schema. Do not wrap the JSON in Markdown fences and do not add "
        "commentary outside the JSON object.\n"
        f"\nTitle: {title}\n\nBody:\n{body or '(empty)'}\n\n"
        "Recent issues that may be duplicates:\n"
        f"{candidates_text or '(none provided)'}\n\n"
        "Only use issue numbers from the recent issues list for duplicate_candidates."
    )
    if comments_text:
        prompt += f"\n\nRecent issue comments (excerpts):\n{comments_text}"
    if repo_labels_text:
        prompt += (
            f"\n\nExisting repository labels: {repo_labels_text}\n"
            "Prefer matching existing repository labels where appropriate."
        )
    if instruction_text:
        prompt += (
            "\n\nOperator instruction for this triage request:\n"
            f"{instruction_text}\n"
            "Use the instruction as guidance for the analysis and reply tone. "
            "Still return only the required JSON object, and never mark or close "
            "duplicates automatically."
        )

    # Installed google-genai SDK: Client(api_key=...); interactions.create(
    # ..., timeout=<seconds>) applies a wall-clock timeout to the call.
    # The SDK's own retry loop honors long 429 Retry-After delays, which turns
    # an exhausted quota into a misleading client-side timeout. Let this
    # module's retry loop handle retries so the real 429 is visible.
    try:
        client = genai.Client(
            api_key=api_key.strip(),
            http_options=genai_types.HttpOptions(
                retry_options=genai_types.HttpRetryOptions(attempts=1),
            ),
        )
    except (TypeError, ValueError) as exc:
        raise GeminiConfigurationError(
            "Gemini client could not be initialized"
        ) from exc
    resolved_max_attempts = (
        max(1, max_attempts)
        if max_attempts is not None
        else (1 + MAX_GEMINI_RETRIES)
    )
    resolved_timeout = (
        float(timeout_seconds)
        if timeout_seconds is not None
        else float(GEMINI_TIMEOUT_SECONDS)
    )
    last_error: Optional[BaseException] = None

    for attempt in range(1, resolved_max_attempts + 1):
        logger.info(
            "Gemini API call attempt %s/%s (timeout=%.1fs)",
            attempt,
            resolved_max_attempts,
            resolved_timeout,
        )

        try:
            interaction = client.interactions.create(
                model=selected_model,
                input=prompt,
                response_format={
                    "type": "text",
                    "mime_type": "application/json",
                    "schema": TRIAGE_SCHEMA,
                },
                timeout=resolved_timeout,
            )
            return _parse_gemini_response(interaction)

        except _GeminiResponseError as exc:
            last_error = exc
            logger.warning(
                "Gemini response rejected on attempt %s/%s: %s",
                attempt,
                resolved_max_attempts,
                _safe_error_message(exc),
            )

        except genai_errors.APIError as exc:
            status = _api_error_status(exc)
            if status == 429:
                raise GeminiQuotaError(
                    f"Gemini quota or rate limit exceeded: {_safe_error_message(exc)}"
                ) from exc
            if status in (401, 403):
                raise GeminiCredentialError(
                    f"Gemini rejected the configured credential: {_safe_error_message(exc)}"
                ) from exc
            if not _is_transient_api_error(exc):
                raise GeminiUnavailableError(
                    f"Gemini API error: {_safe_error_message(exc)}"
                ) from exc
            last_error = exc
            logger.warning(
                "Gemini API transient error on attempt %s/%s: %s",
                attempt,
                resolved_max_attempts,
                _safe_error_message(exc),
            )

        except (
            genai_errors.ContinuationInterruptedError,
            httpx.TransportError,
            TimeoutError,
            OSError,
        ) as exc:
            last_error = exc
            logger.warning(
                "Gemini transport error on attempt %s/%s: %s",
                attempt,
                resolved_max_attempts,
                _safe_error_message(exc),
            )

        except Exception as exc:
            # The Interactions API uses its own SDK exception family. Treat
            # Google SDK failures as controlled Gemini errors, but never
            # swallow programming errors from this application.
            if not type(exc).__module__.startswith("google.genai."):
                raise
            status = _api_error_status(exc)
            if status == 429:
                raise GeminiQuotaError(
                    f"Gemini quota or rate limit exceeded: {_safe_error_message(exc)}"
                ) from exc
            if status in (401, 403):
                raise GeminiCredentialError(
                    f"Gemini rejected the configured credential: {_safe_error_message(exc)}"
                ) from exc
            if not _is_transient_api_error(exc):
                raise GeminiUnavailableError(
                    "Gemini API request failed "
                    f"({type(exc).__name__}, status={_api_error_status(exc) or 'unknown'})"
                ) from exc
            last_error = exc
            logger.warning(
                "Gemini SDK transient error on attempt %s/%s: %s",
                attempt,
                resolved_max_attempts,
                _safe_error_message(exc),
            )

        if attempt < resolved_max_attempts:
            delay = GEMINI_RETRY_DELAYS_SECONDS[attempt - 1]
            logger.info("Gemini call failed. Retrying in %ss...", delay)
            time.sleep(delay)

    noun = "attempt" if resolved_max_attempts == 1 else "attempts"
    raise GeminiUnavailableError(
        f"Gemini unavailable after {resolved_max_attempts} {noun}"
    ) from last_error


def _gemini_result_metadata(
    *,
    slot: str,
    model: str,
    primary_failure: Optional[dict[str, str]] = None,
) -> dict[str, Any]:
    """Provider metadata attached only after a genuine Gemini response."""
    return {
        "fallback_used": False,
        "ai_source": slot,
        "provider_label": "Gemini Primary" if slot == "primary" else "Gemini Backup",
        "model": model,
        "primary_failure": primary_failure,
    }


def _supported_call_gemini_kwargs(
    fn: Any, candidate_kwargs: dict[str, Any]
) -> dict[str, Any]:
    """Pass optional failover kwargs unless a test stub omits them."""
    try:
        params = inspect.signature(fn).parameters
    except (TypeError, ValueError):
        return {}
    if any(param.kind == inspect.Parameter.VAR_KEYWORD for param in params.values()):
        return dict(candidate_kwargs)
    return {key: value for key, value in candidate_kwargs.items() if key in params}


def _call_gemini_with_failover(
    title: str,
    body: str,
    recent_issues: list[dict[str, Any]],
    instruction: Optional[str] = None,
    *,
    comments: Optional[list[dict[str, str]]] = None,
    repo_labels: Optional[list[str]] = None,
) -> dict[str, Any]:
    """Try the primary Gemini project, then the independent backup once.

    Only recoverable Gemini failures trigger the backup. Programming errors are
    never swallowed. If both configurations fail, ``GeminiAllProvidersFailed``
    carries safe failure categories so the API can return the deterministic
    fallback without implying that an AI response was produced.
    """
    primary, backup = _gemini_provider_configs()
    backup_available = backup.configured and not backup.duplicate_of_primary

    primary_error: Optional[GeminiError] = None
    primary_category = ""
    provider_events: list[dict[str, Any]] = []

    if primary.configured:
        p_started = _utc_now_iso()
        p_t0 = time.perf_counter()
        try:
            optional_kwargs: dict[str, Any] = {
                "max_attempts": 1 if backup_available else 2,
                "timeout_seconds": _provider_timeout_seconds("primary"),
            }
            if comments is not None:
                optional_kwargs["comments"] = comments
            if repo_labels is not None:
                optional_kwargs["repo_labels"] = repo_labels
            call_kwargs = {
                "model": primary.model,
                **_supported_call_gemini_kwargs(_call_gemini, optional_kwargs),
            }
            result = _call_gemini(
                title,
                body,
                recent_issues,
                primary.api_key,
                instruction,
                **call_kwargs,
            )
        except GeminiError as exc:
            p_elapsed = (time.perf_counter() - p_t0) * 1000.0
            p_completed = _utc_now_iso()
            primary_error = exc
            primary_category = _provider_failure_category(exc)
            _provider_health.record_failure(
                primary.slot, primary_category, primary.model
            )
            provider_events.append(
                _trace_event(
                    step_id="ai_primary",
                    tool_name="Gemini Interactions API",
                    action="Run AI investigation on primary Gemini provider",
                    reason=(
                        "Assess severity, summarize findings, suggest labels, identify "
                        "potential duplicates, and draft a maintainer response."
                    ),
                    status="failed",
                    started_at=p_started,
                    completed_at=p_completed,
                    duration_ms=p_elapsed,
                    safe_result_summary=f"Primary Gemini failed ({primary_category}).",
                    safe_error_category=primary_category,
                )
            )
            logger.warning(
                "Primary Gemini failed (%s); attempting backup: %s",
                primary_category,
                _provider_failure_detail(exc),
            )
        else:
            p_elapsed = (time.perf_counter() - p_t0) * 1000.0
            p_completed = _utc_now_iso()
            _provider_health.record_success(primary.slot, primary.model)
            provider_events.append(
                _trace_event(
                    step_id="ai_primary",
                    tool_name="Gemini Interactions API",
                    action="Run AI investigation on primary Gemini provider",
                    reason=(
                        "Assess severity, summarize findings, suggest labels, identify "
                        "potential duplicates, and draft a maintainer response."
                    ),
                    status="completed",
                    started_at=p_started,
                    completed_at=p_completed,
                    duration_ms=p_elapsed,
                    safe_result_summary=(
                        f"Primary Gemini ({primary.model}) returned structured triage."
                    ),
                )
            )
            return {
                **result,
                **_gemini_result_metadata(slot="primary", model=primary.model),
                "_provider_events": provider_events,
            }
    else:
        primary_category = "not_configured"
        now_ts = _utc_now_iso()
        provider_events.append(
            _trace_event(
                step_id="ai_primary",
                tool_name="Gemini Interactions API",
                action="Check primary Gemini provider availability",
                reason="Run primary AI triage investigation.",
                status="failed",
                started_at=now_ts,
                completed_at=now_ts,
                duration_ms=0.0,
                safe_result_summary="Primary Gemini is not configured (GEMINI_API_KEY missing).",
                safe_error_category="not_configured",
            )
        )
        logger.warning(
            "Primary Gemini is not configured (GEMINI_API_KEY missing); "
            "attempting backup only"
        )

    if backup_available:
        b_started = _utc_now_iso()
        b_t0 = time.perf_counter()
        try:
            optional_kwargs = {
                "max_attempts": 1,
                "timeout_seconds": _provider_timeout_seconds("backup"),
            }
            if comments is not None:
                optional_kwargs["comments"] = comments
            if repo_labels is not None:
                optional_kwargs["repo_labels"] = repo_labels
            call_kwargs = {
                "model": backup.model,
                **_supported_call_gemini_kwargs(_call_gemini, optional_kwargs),
            }
            result = _call_gemini(
                title,
                body,
                recent_issues,
                backup.api_key,
                instruction,
                **call_kwargs,
            )
        except GeminiError as exc:
            b_elapsed = (time.perf_counter() - b_t0) * 1000.0
            b_completed = _utc_now_iso()
            backup_category = _provider_failure_category(exc)
            _provider_health.record_failure(
                backup.slot, backup_category, backup.model
            )
            provider_events.append(
                _trace_event(
                    step_id="ai_backup",
                    tool_name="Independent Backup Gemini Provider",
                    action="Retry AI investigation on backup Gemini provider",
                    reason="Recover from recoverable primary Gemini failure.",
                    status="failed",
                    started_at=b_started,
                    completed_at=b_completed,
                    duration_ms=b_elapsed,
                    safe_result_summary=f"Backup Gemini failed ({backup_category}).",
                    safe_error_category=backup_category,
                )
            )
            logger.warning(
                "Backup Gemini failed (%s): %s",
                backup_category,
                _provider_failure_detail(exc),
            )
            raise GeminiAllProvidersFailed(
                "Primary and backup Gemini both failed",
                primary_failure=primary_category or "not_configured",
                backup_failure=backup_category,
                primary_detail=(
                    _provider_failure_detail(primary_error) if primary_error else None
                ),
                backup_detail=_provider_failure_detail(exc),
                provider_events=provider_events,
            ) from exc
        else:
            b_elapsed = (time.perf_counter() - b_t0) * 1000.0
            b_completed = _utc_now_iso()
            _provider_health.record_success(backup.slot, backup.model)
            provider_events.append(
                _trace_event(
                    step_id="ai_backup",
                    tool_name="Independent Backup Gemini Provider",
                    action="Retry AI investigation on backup Gemini provider",
                    reason="Recover from recoverable primary Gemini failure.",
                    status="completed",
                    started_at=b_started,
                    completed_at=b_completed,
                    duration_ms=b_elapsed,
                    safe_result_summary=(
                        f"Backup Gemini ({backup.model}) returned structured triage."
                    ),
                )
            )
            logger.warning(
                "Primary Gemini failed (%s); backup Gemini project succeeded",
                primary_category,
            )
            return {
                **result,
                **_gemini_result_metadata(
                    slot="backup",
                    model=backup.model,
                    primary_failure={
                        "category": primary_category or "not_configured",
                        "message": (
                            _provider_failure_detail(primary_error)
                            if primary_error
                            else "Primary Gemini is not configured."
                        ),
                    },
                ),
                "_provider_events": provider_events,
            }

    backup_reason = (
        "duplicate_key"
        if backup.duplicate_of_primary
        else "not_configured"
    )
    raise GeminiAllProvidersFailed(
        "Primary Gemini failed and no independent backup is configured",
        primary_failure=primary_category or "not_configured",
        backup_failure=backup_reason,
        primary_detail=(
            _provider_failure_detail(primary_error) if primary_error else None
        ),
        provider_events=provider_events,
    )


def _github_error_detail(prefix: str, response: Any) -> str:
    return f"{prefix}: {_safe_github_error_text(response)}"


class _SlidingWindowRateLimiter:
    """Small in-memory limiter suitable for the single-user hackathon demo."""

    def __init__(self) -> None:
        self._events: dict[tuple[str, str], deque[float]] = {}
        self._lock = threading.Lock()

    def allow(
        self,
        scope: str,
        client: str,
        limit: int,
        window_seconds: float = 60.0,
    ) -> tuple[bool, int]:
        now = time.monotonic()
        key = (scope, client)
        with self._lock:
            events = self._events.setdefault(key, deque())
            cutoff = now - window_seconds
            while events and events[0] <= cutoff:
                events.popleft()
            if len(events) >= limit:
                retry_after = max(1, int(window_seconds - (now - events[0])) + 1)
                return False, retry_after
            events.append(now)
            return True, 0

    def reset(self) -> None:
        with self._lock:
            self._events.clear()


_rate_limiter = _SlidingWindowRateLimiter()


def _rate_limit_dependency(scope: str):
    defaults = {"triage": 20, "approve": 6}

    async def dependency(request: Request) -> None:
        limit = _env_int(
            f"RATE_LIMIT_{scope.upper()}_PER_MINUTE",
            defaults.get(scope, 10),
            minimum=1,
            maximum=1_000,
        )
        client = request.client.host if request.client else "unknown"
        allowed, retry_after = _rate_limiter.allow(scope, client, limit)
        if not allowed:
            raise HTTPException(
                status_code=429,
                detail="Too many requests. Please retry shortly.",
                headers={"Retry-After": str(retry_after)},
            )

    return dependency


class _ApprovalReplayGuard:
    """Prevent the exact same successful approval from being replayed."""

    def __init__(self, ttl_seconds: float = 900.0) -> None:
        self._ttl = ttl_seconds
        self._completed: dict[str, float] = {}
        self._in_flight: set[str] = set()
        self._lock = threading.Lock()

    def _purge(self, now: float) -> None:
        cutoff = now - self._ttl
        expired = [key for key, completed_at in self._completed.items() if completed_at <= cutoff]
        for key in expired:
            self._completed.pop(key, None)

    def start(self, key: str) -> Optional[str]:
        now = time.monotonic()
        with self._lock:
            self._purge(now)
            if key in self._in_flight:
                return "in_flight"
            if key in self._completed:
                return "replay"
            self._in_flight.add(key)
            return None

    def complete(self, key: str) -> None:
        with self._lock:
            self._in_flight.discard(key)
            self._completed[key] = time.monotonic()

    def release(self, key: str) -> None:
        with self._lock:
            self._in_flight.discard(key)

    def reset(self) -> None:
        with self._lock:
            self._completed.clear()
            self._in_flight.clear()


_approval_replay_guard = _ApprovalReplayGuard()


def _approval_fingerprint(payload: ApproveRequest) -> str:
    canonical = json.dumps(
        {
            "issue_number": payload.issue_number,
            "labels": sorted(payload.labels),
            "reply_draft": payload.reply_draft.strip(),
        },
        ensure_ascii=True,
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


@app.get("/api/health")
def health() -> dict[str, Any]:
    repo = os.getenv("GITHUB_REPO", "").strip()
    safe_repo = repo if _REPO_RE.fullmatch(repo) else ""
    providers = _provider_health_snapshot()
    return {
        "status": "ok",
        "service": "triagepilot",
        "repo": safe_repo,
        "gemini": providers,
    }


@app.get("/api/issues")
async def list_issues() -> dict[str, Any]:
    headers, repo = _get_headers(require_token=False)
    url = f"https://api.github.com/repos/{repo}/issues"
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.get(
                url,
                headers=headers,
                params={"state": "open", "per_page": 20},
            )
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=502,
            detail="GitHub API is unreachable. Please retry shortly.",
        ) from exc

    if resp.status_code >= 400:
        raise HTTPException(
            status_code=resp.status_code,
            detail=_github_error_detail("GitHub API error", resp),
        )

    try:
        items = resp.json()
        allowed = _allowed_issue_numbers()
        issues = [
            {
                "number": item["number"],
                "title": item["title"],
                "body": item.get("body") or "",
                "html_url": item["html_url"],
                "user": item["user"]["login"],
                "labels": [lbl["name"] for lbl in item.get("labels", [])],
                "created_at": item["created_at"],
            }
            for item in items
            if "pull_request" not in item
            and (allowed is None or item["number"] in allowed)
        ]
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(
            status_code=502,
            detail="GitHub returned an unexpected response.",
        ) from exc

    return {"repo": repo, "issues": issues}


@app.post(
    "/api/triage",
    dependencies=[Depends(_rate_limit_dependency("triage"))],
)
async def triage_issue(
    payload: TriageRequest,
    x_force_fallback: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    title = (payload.title or "").strip()
    body = payload.body or ""
    instruction = (payload.instruction or "").strip()
    recent_issues: list[dict[str, Any]] = []
    duplicate_search: dict[str, Any] = {
        "status": "unavailable",
        "message": "Duplicate checking could not be completed because GitHub was unavailable.",
        "candidates_checked": 0,
        "error_category": "github_not_configured",
    }
    existing_issue_labels: list[str] = []
    repo_labels: list[str] = []
    repo_labels_fetched = False
    issue_comments: list[dict[str, str]] = []
    tool_trace: list[dict[str, str]] = []
    execution_trace: list[dict[str, Any]] = []

    if payload.issue_number is not None:
        _ensure_issue_allowed(payload.issue_number)
        headers, repo = _get_headers(require_token=True)
        issue, issue_start, issue_end, issue_ms = await _timed_async(
            _fetch_github_issue(repo, headers, payload.issue_number)
        )
        title = issue.get("title") or title
        body = issue.get("body") or ""
        existing_issue_labels = [
            lbl["name"].strip()
            for lbl in issue.get("labels", [])
            if isinstance(lbl, dict) and isinstance(lbl.get("name"), str) and lbl["name"].strip()
        ]
        execution_trace.append(
            _trace_event(
                step_id="retrieve_issue",
                tool_name="GitHub REST API",
                action=f"Retrieve GitHub issue #{payload.issue_number}",
                reason="Retrieve the authoritative issue title, body, labels, and metadata.",
                status="completed",
                started_at=issue_start,
                completed_at=issue_end,
                duration_ms=issue_ms,
                safe_result_summary=(
                    f"Retrieved issue #{payload.issue_number} "
                    f"({len(existing_issue_labels)} existing label(s))."
                ),
            )
        )
        tool_trace.append(
            {
                "tool": "github.get_issue",
                "purpose": "Fetch target issue title, body, and existing labels",
                "status": "ok",
                "detail": (
                    f"Issue #{payload.issue_number} retrieved "
                    f"({len(existing_issue_labels)} existing label(s))."
                ),
            }
        )
        (
            ((recent_issues, duplicate_search), rel_start, rel_end, rel_ms),
            (repo_labels, repo_labels_fetched),
            (issue_comments, comments_fetched),
        ) = await asyncio.gather(
            _timed_async(
                _fetch_recent_issues(repo, headers, exclude_number=payload.issue_number)
            ),
            _fetch_repo_labels(repo, headers),
            _fetch_issue_comments(repo, headers, payload.issue_number),
        )
        dup_status = duplicate_search["status"]
        execution_trace.append(
            _trace_event(
                step_id="retrieve_related_issues",
                tool_name="GitHub REST API",
                action="Retrieve related issues for duplicate search",
                reason="Collect nearby issues for potential duplicate detection.",
                status="completed" if dup_status == "completed" else ("partial" if dup_status == "partial" else "failed"),
                started_at=rel_start,
                completed_at=rel_end,
                duration_ms=rel_ms,
                safe_result_summary=duplicate_search["message"],
                safe_error_category=duplicate_search.get("error_category"),
            )
        )
        tool_trace.extend(
            [
                {
                    "tool": "github.list_recent_issues",
                    "purpose": "Fetch nearby repository issues for duplicate detection",
                    "status": "ok" if dup_status == "completed" else "degraded",
                    "detail": duplicate_search["message"],
                },
                {
                    "tool": "github.list_repo_labels",
                    "purpose": "Fetch repository label catalog for grounding",
                    "status": "ok" if repo_labels_fetched else "degraded",
                    "detail": (
                        f"Loaded {len(repo_labels)} repository label(s)."
                        if repo_labels_fetched
                        else "Repository label catalog unavailable; continued gracefully."
                    ),
                },
                {
                    "tool": "github.list_issue_comments",
                    "purpose": "Fetch recent comments on the target issue",
                    "status": "ok" if comments_fetched else "degraded",
                    "detail": (
                        f"Loaded {len(issue_comments)} recent comment(s)."
                        if comments_fetched
                        else "Issue comments unavailable; continued gracefully."
                    ),
                },
            ]
        )
    elif os.getenv("GITHUB_REPO", "").strip():
        headers, repo = _get_headers(require_token=False)
        (
            ((recent_issues, duplicate_search), rel_start, rel_end, rel_ms),
            (repo_labels, repo_labels_fetched),
        ) = await asyncio.gather(
            _timed_async(_fetch_recent_issues(repo, headers)),
            _fetch_repo_labels(repo, headers),
        )
        dup_status = duplicate_search["status"]
        execution_trace.append(
            _trace_event(
                step_id="retrieve_related_issues",
                tool_name="GitHub REST API",
                action="Retrieve related issues for duplicate search",
                reason="Collect nearby issues for potential duplicate detection.",
                status="completed" if dup_status == "completed" else ("partial" if dup_status == "partial" else "failed"),
                started_at=rel_start,
                completed_at=rel_end,
                duration_ms=rel_ms,
                safe_result_summary=duplicate_search["message"],
                safe_error_category=duplicate_search.get("error_category"),
            )
        )
        tool_trace.extend(
            [
                {
                    "tool": "github.list_recent_issues",
                    "purpose": "Fetch nearby repository issues for duplicate detection",
                    "status": "ok" if dup_status == "completed" else "degraded",
                    "detail": duplicate_search["message"],
                },
                {
                    "tool": "github.list_repo_labels",
                    "purpose": "Fetch repository label catalog for grounding",
                    "status": "ok" if repo_labels_fetched else "degraded",
                    "detail": (
                        f"Loaded {len(repo_labels)} repository label(s)."
                        if repo_labels_fetched
                        else "Repository label catalog unavailable; continued gracefully."
                    ),
                },
            ]
        )

    clean_duplicate_search = {
        "status": duplicate_search["status"],
        "message": duplicate_search["message"],
        "candidates_checked": duplicate_search["candidates_checked"],
    }

    def _finalize_triage(raw_result: dict[str, Any]) -> dict[str, Any]:
        val_started = _utc_now_iso()
        val_t0 = time.perf_counter()
        checked = _self_check_triage_result(
            raw_result,
            issue_number=payload.issue_number,
            existing_issue_labels=existing_issue_labels,
            repo_labels=repo_labels,
            repo_labels_fetched=repo_labels_fetched,
        )
        if clean_duplicate_search["status"] == "unavailable":
            checked["duplicate_candidates"] = []
        val_elapsed = (time.perf_counter() - val_t0) * 1000.0
        val_completed = _utc_now_iso()

        execution_trace.append(
            _trace_event(
                step_id="validate_result",
                tool_name="Backend Structured-Response Validation",
                action="Validate structured schema, limits, and self-check rules",
                reason="Ensure the result follows the expected schema and limits.",
                status="completed",
                started_at=val_started,
                completed_at=val_completed,
                duration_ms=val_elapsed,
                safe_result_summary=" ".join(checked["self_check"]["notes"]),
            )
        )

        prop_started = _utc_now_iso()
        prop_t0 = time.perf_counter()
        trace = [
            *tool_trace,
            {
                "tool": "triage.self_check",
                "purpose": "Filter already-applied labels and self-referential duplicates",
                "status": "ok",
                "detail": " ".join(checked["self_check"]["notes"]),
            },
        ]
        proposal = _with_issue_number(
            {
                **checked,
                "duplicate_search": clean_duplicate_search,
                "tool_trace": trace,
            },
            payload.issue_number,
        )
        prop_elapsed = (time.perf_counter() - prop_t0) * 1000.0
        prop_completed = _utc_now_iso()
        execution_trace.append(
            _trace_event(
                step_id="prepare_proposal",
                tool_name="Proposal Builder",
                action="Prepare editable triage proposal",
                reason="Present the result for human review and editing.",
                status="completed",
                started_at=prop_started,
                completed_at=prop_completed,
                duration_ms=prop_elapsed,
                safe_result_summary=(
                    f"Prepared proposal with {len(proposal.get('labels', []))} label(s) "
                    "for human confirmation."
                ),
            )
        )
        proposal["execution_trace"] = list(execution_trace)
        return proposal

    # This header is a local debugging aid only; deployment must opt in.
    if x_force_fallback == "1" and _env_bool("ALLOW_FORCE_FALLBACK", False):
        fb_started = _utc_now_iso()
        fb_t0 = time.perf_counter()
        fallback_result = _rule_based_triage(
            title, body, recent_issues, reason="forced_for_testing"
        )
        fb_elapsed = (time.perf_counter() - fb_t0) * 1000.0
        fb_completed = _utc_now_iso()
        execution_trace.append(
            _trace_event(
                step_id="deterministic_fallback",
                tool_name="Deterministic Rule Fallback",
                action="Generate deterministic fallback triage (forced)",
                reason="X-Force-Fallback local debug flag enabled.",
                status="completed",
                started_at=fb_started,
                completed_at=fb_completed,
                duration_ms=fb_elapsed,
                safe_result_summary="Returned deterministic rule-based triage (forced_for_testing).",
            )
        )
        tool_trace.append(
            {
                "tool": "triage.rule_fallback",
                "purpose": "Run deterministic keyword triage (forced for testing)",
                "status": "ok",
                "detail": "Returned rule-based triage.",
            }
        )
        return _finalize_triage(fallback_result)

    # Call Gemini with provider failover: primary first, then backup once.
    try:
        failover_kwargs: dict[str, Any] = {}
        if issue_comments:
            failover_kwargs["comments"] = issue_comments
        if repo_labels:
            failover_kwargs["repo_labels"] = repo_labels
        result = await asyncio.to_thread(
            _call_gemini_with_failover,
            title,
            body,
            recent_issues,
            instruction,
            **failover_kwargs,
        )
        provider_events = result.pop("_provider_events", [])
        execution_trace.extend(provider_events)
        if result.get("ai_source") == "backup":
            primary_cat = (result.get("primary_failure") or {}).get(
                "category", "unavailable"
            )
            tool_trace.append(
                {
                    "tool": "gemini.interactions.create",
                    "purpose": "Run structured AI triage on Primary Gemini",
                    "status": "failed",
                    "detail": f"Primary Gemini failed ({primary_cat}).",
                }
            )
            tool_trace.append(
                {
                    "tool": "gemini.interactions.create",
                    "purpose": "Failover structured AI triage to Backup Gemini",
                    "status": "ok",
                    "detail": f"Model {result.get('model') or DEFAULT_GEMINI_MODEL} returned structured JSON.",
                }
            )
        else:
            tool_trace.append(
                {
                    "tool": "gemini.interactions.create",
                    "purpose": "Run structured AI triage on Primary Gemini",
                    "status": "ok",
                    "detail": f"Model {result.get('model') or DEFAULT_GEMINI_MODEL} returned structured JSON.",
                }
            )
        logger.info(
            "Triage request processed for issue #%s via %s",
            payload.issue_number,
            result.get("provider_label", "Gemini"),
        )
        return _finalize_triage(result)
    except GeminiAllProvidersFailed as exc:
        _provider_health.set_fallback_active()
        execution_trace.extend(getattr(exc, "provider_events", []))
        backup_config = _gemini_provider_configs()[1]
        backup_usable = bool(
            backup_config.configured and not backup_config.duplicate_of_primary
        )
        if backup_usable:
            fallback_reason = "gemini_all_providers_failed"
        else:
            fallback_reason = {
                "quota_exhausted": "gemini_quota_exhausted",
                "configuration_error": "gemini_not_configured",
                "not_configured": "gemini_not_configured",
            }.get(exc.primary_failure, "gemini_unavailable")
        logger.warning(
            "All Gemini providers failed (primary=%s, backup=%s); "
            "using rule-based fallback",
            exc.primary_failure,
            exc.backup_failure,
        )
        tool_trace.append(
            {
                "tool": "gemini.interactions.create",
                "purpose": "Run structured AI triage via Gemini",
                "status": "failed",
                "detail": (
                    f"Primary failed ({exc.primary_failure}); backup ({exc.backup_failure})."
                ),
            }
        )
        tool_trace.append(
            {
                "tool": "triage.rule_fallback",
                "purpose": "Generate deterministic rule-based fallback triage",
                "status": "ok",
                "detail": "Returned rule-based triage (no AI content).",
            }
        )
        fb_started = _utc_now_iso()
        fb_t0 = time.perf_counter()
        result = _rule_based_triage(
            title, body, recent_issues, reason=fallback_reason
        )
        fb_elapsed = (time.perf_counter() - fb_t0) * 1000.0
        fb_completed = _utc_now_iso()
        execution_trace.append(
            _trace_event(
                step_id="deterministic_fallback",
                tool_name="Deterministic Rule Fallback",
                action="Generate deterministic fallback triage",
                reason="Provide safe non-AI triage after Gemini providers failed.",
                status="completed",
                started_at=fb_started,
                completed_at=fb_completed,
                duration_ms=fb_elapsed,
                safe_result_summary=(
                    f"Deterministic fallback generated ({fallback_reason}); no AI content returned."
                ),
            )
        )
        result.update(
            {
                "ai_source": "fallback",
                "provider_label": "Deterministic fallback",
                "model": None,
                "primary_failure": {
                    "category": exc.primary_failure,
                    "message": (
                        exc.primary_detail
                        or "Primary Gemini did not return a usable response."
                    ),
                },
                "backup_failure": (
                    {
                        "category": exc.backup_failure,
                        "message": (
                            exc.backup_detail
                            or "Backup Gemini did not return a usable response."
                        ),
                    }
                    if backup_usable
                    else None
                ),
            }
        )
        return _finalize_triage(result)
    except GeminiQuotaError as exc:
        _provider_health.set_fallback_active()
        fallback_reason = "gemini_quota_exhausted"
        err_msg = _safe_error_message(exc)
        logger.warning(
            "Gemini quota or rate limit exhausted (%s); using rule-based fallback",
            err_msg,
        )
    except GeminiConfigurationError as exc:
        _provider_health.set_fallback_active()
        fallback_reason = "gemini_not_configured"
        err_msg = _safe_error_message(exc)
        logger.warning(
            "Gemini is not configured (%s); using rule-based fallback", err_msg
        )
    except GeminiError as exc:
        _provider_health.set_fallback_active()
        fallback_reason = "gemini_unavailable"
        err_msg = _safe_error_message(exc)
        logger.warning(
            "Gemini triage failed (%s: %s); using rule-based fallback",
            type(exc).__name__,
            err_msg,
        )

    now_ts = _utc_now_iso()
    execution_trace.append(
        _trace_event(
            step_id="ai_primary",
            tool_name="Gemini Interactions API",
            action="Run AI investigation on primary Gemini provider",
            reason="Assess severity, summarize findings, suggest labels, and draft reply.",
            status="failed",
            started_at=now_ts,
            completed_at=now_ts,
            duration_ms=0.0,
            safe_result_summary=f"Gemini failed ({fallback_reason}).",
            safe_error_category=fallback_reason,
        )
    )
    tool_trace.append(
        {
            "tool": "gemini.interactions.create",
            "purpose": "Run structured AI triage via Gemini",
            "status": "failed",
            "detail": f"Gemini fallback triggered ({fallback_reason}).",
        }
    )
    tool_trace.append(
        {
            "tool": "triage.rule_fallback",
            "purpose": "Generate deterministic rule-based fallback triage",
            "status": "ok",
            "detail": "Returned rule-based triage (no AI content).",
        }
    )
    fb_started = _utc_now_iso()
    fb_t0 = time.perf_counter()
    result = _rule_based_triage(title, body, recent_issues, reason=fallback_reason)
    fb_elapsed = (time.perf_counter() - fb_t0) * 1000.0
    fb_completed = _utc_now_iso()
    execution_trace.append(
        _trace_event(
            step_id="deterministic_fallback",
            tool_name="Deterministic Rule Fallback",
            action="Generate deterministic fallback triage",
            reason="Provide safe non-AI triage after Gemini fallback triggered.",
            status="completed",
            started_at=fb_started,
            completed_at=fb_completed,
            duration_ms=fb_elapsed,
            safe_result_summary=(
                f"Deterministic fallback generated ({fallback_reason}); no AI content returned."
            ),
        )
    )
    result.update(
        {
            "ai_source": "fallback",
            "provider_label": "Deterministic fallback",
            "model": None,
            "primary_failure": {
                "category": fallback_reason,
                "message": "Gemini did not return a usable AI response.",
            },
            "backup_failure": None,
        }
    )
    return _finalize_triage(result)


@app.post(
    "/api/approve",
    dependencies=[Depends(_rate_limit_dependency("approve"))],
)
async def approve_triage(payload: ApproveRequest) -> dict[str, Any]:
    """Apply approved triage to GitHub with validation and logging."""

    if payload.confirmed is not True:
        raise HTTPException(
            status_code=400,
            detail="Approval confirmation is required",
        )

    _ensure_issue_allowed(payload.issue_number)

    # Validate configuration (token secret redacted from logs for security)
    headers, repo = _get_headers(require_token=True)
    logger.info("GitHub configuration validated")

    replay_key = _approval_fingerprint(payload)
    replay_state = _approval_replay_guard.start(replay_key)
    if replay_state is not None:
        raise HTTPException(
            status_code=409,
            detail=(
                "This exact approval is already being applied or was already applied. "
                "Refresh the issue before retrying."
            ),
        )

    result: dict[str, Any] = {
        "issue_number": payload.issue_number,
        "labels_applied": [],
        "comment_posted": False,
        "comment_url": None,
    }

    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            if payload.labels:
                labels_url = (
                    f"https://api.github.com/repos/{repo}/issues/"
                    f"{payload.issue_number}/labels"
                )
                resp = await client.post(
                    labels_url,
                    headers=headers,
                    json={"labels": payload.labels},
                )
                if resp.status_code >= 400:
                    raise HTTPException(
                        status_code=resp.status_code,
                        detail=_github_error_detail("Failed to add labels", resp),
                    )
                result["labels_applied"] = payload.labels

            if payload.reply_draft.strip():
                comment_url = (
                    f"https://api.github.com/repos/{repo}/issues/"
                    f"{payload.issue_number}/comments"
                )
                resp = await client.post(
                    comment_url,
                    headers=headers,
                    json={"body": payload.reply_draft.strip()},
                )
                if resp.status_code >= 400:
                    prefix = "Failed to post comment"
                    if result["labels_applied"]:
                        prefix = (
                            "Labels were applied, but the comment could not be "
                            "posted"
                        )
                    raise HTTPException(
                        status_code=resp.status_code,
                        detail=_github_error_detail(prefix, resp),
                    )
                result["comment_posted"] = True
                try:
                    result["comment_url"] = resp.json().get("html_url")
                except (TypeError, ValueError):
                    result["comment_url"] = None
    except httpx.HTTPError as exc:
        _approval_replay_guard.release(replay_key)
        if result["labels_applied"]:
            detail = (
                "Labels were applied, but the comment could not be confirmed "
                "because GitHub was unreachable. Refresh the issue before retrying."
            )
        else:
            detail = (
                "GitHub was unreachable; no write was confirmed. "
                "Refresh the issue before retrying."
            )
        raise HTTPException(status_code=502, detail=detail) from exc
    except BaseException:
        _approval_replay_guard.release(replay_key)
        raise
    else:
        _approval_replay_guard.complete(replay_key)

    # Success logging
    success_msg = f"Triage approved for issue #{payload.issue_number}"
    if payload.labels:
        success_msg += f", labels: {', '.join(payload.labels)}"
    if payload.reply_draft.strip():
        success_msg += ", comment posted"
    logger.info(success_msg)
    return result


def _allowed_hosts() -> list[str]:
    configured = _split_env_list("ALLOWED_HOSTS")
    hosts = configured or list(_DEFAULT_ALLOWED_HOSTS)

    render_hostname = os.getenv("RENDER_EXTERNAL_HOSTNAME", "").strip()
    if render_hostname:
        hosts.append(render_hostname)

    cleaned: list[str] = []
    for host in hosts:
        if host == "*" or not re.fullmatch(r"[A-Za-z0-9.-]+", host):
            logger.warning("Ignoring invalid allowed host entry")
            continue
        if host not in cleaned:
            cleaned.append(host)
    return cleaned or list(_DEFAULT_ALLOWED_HOSTS)


def _allowed_origins() -> list[str]:
    configured = _split_env_list("ALLOWED_ORIGINS")
    origins = configured or list(_DEFAULT_ALLOWED_ORIGINS)
    cleaned: list[str] = []
    for origin in origins:
        if origin == "*":
            logger.warning("Wildcard origins are not allowed; ignoring entry")
            continue
        parsed = urlsplit(origin)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.netloc
            or "*" in parsed.netloc
        ):
            logger.warning("Ignoring invalid ALLOWED_ORIGINS entry")
            continue
        normalized = f"{parsed.scheme}://{parsed.netloc}"
        if normalized not in cleaned:
            cleaned.append(normalized)
    return cleaned or list(_DEFAULT_ALLOWED_ORIGINS)


def _origin_is_allowed(origin: str, request_host: str) -> bool:
    normalized = origin.strip().rstrip("/")
    if not normalized:
        return True
    if normalized in _allowed_origins():
        return True
    parsed = urlsplit(normalized)
    return (
        parsed.scheme in {"http", "https"}
        and bool(parsed.netloc)
        and parsed.netloc.lower() == request_host.strip().lower()
    )


class OriginValidationMiddleware:
    """Reject browser requests whose Origin is not explicitly trusted."""

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] == "http":
            headers = {
                key.lower(): value for key, value in scope.get("headers", [])
            }
            origin = headers.get(b"origin", b"").decode("latin-1")
            host = headers.get(b"host", b"").decode("latin-1")
            if origin and not _origin_is_allowed(origin, host):
                response = JSONResponse(
                    {"detail": "Origin is not allowed."}, status_code=403
                )
                await response(scope, receive, send)
                return
        await self.app(scope, receive, send)


class RequestSizeLimitMiddleware:
    """Reject oversized request bodies before they reach Pydantic or Gemini."""

    def __init__(self, app, max_bytes: int) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        if scope.get("method", "").upper() not in {"POST", "PUT", "PATCH"}:
            await self.app(scope, receive, send)
            return

        headers = {
            key.lower(): value for key, value in scope.get("headers", [])
        }
        declared = headers.get(b"content-length")
        if declared:
            try:
                if int(declared) > self.max_bytes:
                    await self._too_large(scope, receive, send)
                    return
            except ValueError:
                pass

        body_parts: list[bytes] = []
        total = 0
        while True:
            message = await receive()
            if message["type"] != "http.request":
                body = b""
                break
            chunk = message.get("body", b"")
            total += len(chunk)
            if total > self.max_bytes:
                await self._too_large(scope, receive, send)
                return
            body_parts.append(chunk)
            if not message.get("more_body", False):
                body = b"".join(body_parts)
                break

        replayed = False

        async def replay_receive():
            nonlocal replayed
            if not replayed:
                replayed = True
                return {"type": "http.request", "body": body, "more_body": False}
            return await receive()

        await self.app(scope, replay_receive, send)

    async def _too_large(self, scope, receive, send) -> None:
        response = JSONResponse(
            {"detail": "Request body is too large."}, status_code=413
        )
        await response(scope, receive, send)


# Middleware order: CORS outermost so allowed browsers can read 400/413
# responses, then request-size, host, and origin validation.
app.add_middleware(OriginValidationMiddleware)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=_allowed_hosts())
app.add_middleware(RequestSizeLimitMiddleware, max_bytes=MAX_REQUEST_BYTES)
app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins(),
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type"],
    expose_headers=["Retry-After"],
    max_age=600,
)


# === APP STARTUP LOG ===
def on_startup():
    logger.info("TriagePilot backend starting...")
    if not os.getenv("GITHUB_REPO", "").strip():
        logger.warning("GITHUB_REPO is not configured")
    if _allowed_issue_numbers() is None:
        logger.info("ALLOWED_ISSUE_NUMBERS is not set; issue access is unrestricted")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Run the startup log without relying on removed on_event helpers."""
    on_startup()
    yield


app.router.lifespan_context = lifespan
