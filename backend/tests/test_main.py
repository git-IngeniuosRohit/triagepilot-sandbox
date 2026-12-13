"""TriagePilot backend tests.

All GitHub and Gemini interactions are mocked. No test makes a real network call.
"""
import asyncio
import importlib.util
import json
import logging
import os
from pathlib import Path

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from google.genai import interactions as genai_interactions
from google.genai import _interactions_errors as genai_interaction_errors

import main

api_client = TestClient(main.app)


def triage_payload():
    return {
        "summary": "Database crash on startup",
        "severity": "critical",
        "labels": ["bug", "critical"],
        "duplicate_candidates": [],
        "reply_draft": "We are investigating this crash.",
    }


def fake_interaction_with_text(text):
    """Build the actual google-genai Interaction shape returned by the SDK."""
    return genai_interactions.Interaction.model_validate(
        {
            "id": "int_test_123",
            "status": "completed",
            "steps": [
                {
                    "type": "model_output",
                    "content": [{"type": "text", "text": text}],
                }
            ],
        }
    )


def fake_interaction(payload=None):
    return fake_interaction_with_text(json.dumps(payload or triage_payload()))


class FakeResponse:
    def __init__(self, payload=None, status_code=200, text=None):
        self.payload = {} if payload is None else payload
        self.status_code = status_code
        self.text = text if text is not None else json.dumps(self.payload)

    def json(self):
        return self.payload


class RecordingAsyncClient:
    instances = []

    def __init__(self, *args, **kwargs):
        self.get_calls = []
        self.post_calls = []
        self.instances.append(self)

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def get(self, url, headers=None, params=None):
        self.get_calls.append({"url": url, "headers": headers, "params": params})
        if url.endswith("/issues/1"):
            return FakeResponse({"title": "Crash on startup", "body": "The app crashes."})
        return FakeResponse([])

    async def post(self, url, headers=None, json=None):
        self.post_calls.append({"url": url, "headers": headers, "json": json})
        if url.endswith("/labels"):
            return FakeResponse({})
        return FakeResponse({"html_url": "https://example.test/comment/1"})


class FakeInteractions:
    def __init__(self, outcomes):
        self.outcomes = list(outcomes)
        self.calls = []

    def create(self, **kwargs):
        self.calls.append(kwargs)
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome


class FakeGenAIClient:
    def __init__(self, interactions):
        self.interactions = interactions


def install_fake_genai(monkeypatch, outcomes):
    interactions = FakeInteractions(outcomes)
    created = {"api_keys": []}

    def factory(*, api_key, http_options=None):
        created["api_key"] = api_key
        created["api_keys"].append(api_key)
        created["http_options"] = http_options
        client = FakeGenAIClient(interactions)
        created["client"] = client
        return client

    monkeypatch.setattr(main.genai, "Client", factory)
    return created, interactions


def test_module_imports_and_compiles():
    source = Path(main.__file__).read_text()
    compile(source, main.__file__, "exec")
    assert main.app.title == "TriagePilot"


def test_get_headers_uses_configured_token_and_repo(monkeypatch):
    token = "ghp_" + ("b" * 36)
    monkeypatch.setenv("GITHUB_REPO", "acme/widgets")
    monkeypatch.setenv("GITHUB_TOKEN", token)

    headers, repo = main._get_headers(require_token=True)

    assert repo == "acme/widgets"
    assert headers["Accept"] == "application/vnd.github+json"
    assert headers["Authorization"] == f"Bearer {token}"


def test_get_headers_rejects_missing_repo(monkeypatch):
    monkeypatch.delenv("GITHUB_REPO", raising=False)

    with pytest.raises(HTTPException) as exc_info:
        main._get_headers(require_token=True)

    assert exc_info.value.status_code == 500
    assert "GITHUB_REPO" in exc_info.value.detail
    assert "ghp_" not in exc_info.value.detail


def test_get_headers_rejects_missing_token(monkeypatch):
    monkeypatch.setenv("GITHUB_REPO", "acme/widgets")
    monkeypatch.delenv("GITHUB_TOKEN", raising=False)

    with pytest.raises(HTTPException) as exc_info:
        main._get_headers(require_token=True)

    assert exc_info.value.status_code == 500
    assert "GITHUB_TOKEN" in exc_info.value.detail


def test_redact_secrets_covers_github_bearer_and_gemini_keys():
    github_token = "ghp_" + ("c" * 36)
    fine_grained_token = "github_pat_" + ("d" * 30)
    gemini_key = "AIza" + ("e" * 35)
    raw = f"Authorization: Bearer {github_token} {fine_grained_token} {gemini_key}"

    redacted = main._redact_secrets(raw)

    assert github_token not in redacted
    assert fine_grained_token not in redacted
    assert gemini_key not in redacted
    assert "Bearer REDACTED" in redacted
    assert main._redact_auth_header(f"Bearer {github_token}") == "Bearer REDACTED"


def test_gemini_client_setup_and_success(monkeypatch):
    created, interactions = install_fake_genai(
        monkeypatch, [fake_interaction()]
    )

    result = main._call_gemini("Crash", "Details", [], "gemini-test-key")

    assert created["api_key"] == "gemini-test-key"
    assert created["http_options"].retry_options.attempts == 1
    assert len(interactions.calls) == 1
    assert interactions.calls[0]["timeout"] == main.GEMINI_TIMEOUT_SECONDS
    assert interactions.calls[0]["model"] == "gemini-3.8-flash"
    assert interactions.calls[0]["response_format"] == {
        "type": "text",
        "mime_type": "application/json",
        "schema": main.TRIAGE_SCHEMA,
    }
    assert result["fallback_used"] is False
    assert result["severity"] == "critical"


def test_parse_gemini_response_reads_sdk_output_text():
    interaction = fake_interaction()

    assert interaction.output_text == json.dumps(triage_payload())
    result = main._parse_gemini_response(interaction)

    assert result == {**triage_payload(), "fallback_used": False}


def test_parse_gemini_response_strips_json_markdown_fence():
    fenced = "```json\n" + json.dumps(triage_payload(), indent=2) + "\n```"

    result = main._parse_gemini_response(fake_interaction_with_text(fenced))

    assert result["fallback_used"] is False
    assert result["reply_draft"] == triage_payload()["reply_draft"]


def test_parse_gemini_response_extracts_json_from_harmless_prose():
    wrapped = (
        "Here is the triage result:\n"
        + json.dumps(triage_payload())
        + "\nLet me know if you need anything else."
    )

    result = main._parse_gemini_response(fake_interaction_with_text(wrapped))

    assert result["fallback_used"] is False
    assert result["labels"] == ["bug", "critical"]


def test_parse_gemini_response_rejects_non_json_output():
    with pytest.raises(main._GeminiResponseError, match="invalid JSON"):
        main._parse_gemini_response(
            fake_interaction_with_text("This is not a JSON triage result.")
        )


@pytest.mark.parametrize(
    "payload",
    [
        {"summary": "Only a summary"},
        {**triage_payload(), "severity": "urgent"},
        {**triage_payload(), "labels": "bug"},
        {
            **triage_payload(),
            "duplicate_candidates": [
                {"number": "2", "title": "Other issue", "reason": "Same bug"}
            ],
        },
    ],
)
def test_parse_gemini_response_rejects_schema_mismatches(payload):
    with pytest.raises(main._GeminiResponseError):
        main._parse_gemini_response(fake_interaction(payload))


def test_parse_gemini_response_rejects_unstructured_legacy_shape():
    # Shape observed from the old request that sent mime_type without a schema.
    observed = {
        "summary": "Login crashes with a 500 error.",
        "priority": "high",
        "labels": ["bug", "auth"],
        "type": "bug",
        "is_duplicate": False,
        "duplicate_issue_number": None,
        "recommended_action": "Investigate the login endpoint.",
    }

    with pytest.raises(
        main._GeminiResponseError, match="missing required keys"
    ) as exc_info:
        main._parse_gemini_response(fake_interaction(observed))

    message = str(exc_info.value)
    assert "severity" in message
    assert "duplicate_candidates" in message
    assert "reply_draft" in message


def test_triage_falls_back_when_gemini_json_is_malformed(monkeypatch):
    monkeypatch.setenv("GITHUB_REPO", "")
    monkeypatch.setattr(main.time, "sleep", lambda _seconds: None)
    install_fake_genai(
        monkeypatch,
        [fake_interaction_with_text("not json")] * (1 + main.MAX_GEMINI_RETRIES),
    )

    result = asyncio.run(
        main.triage_issue(
            main.TriageRequest(title="Database crash", body="It crashes."),
            None,
        )
    )

    assert result["fallback_used"] is True
    assert result["fallback_reason"] == "gemini_unavailable"
    assert result["severity"] == "critical"
    assert result["reply_draft"]


def test_triage_uses_env_gemini_key(monkeypatch):
    monkeypatch.setenv("GITHUB_REPO", "")
    monkeypatch.setenv("GEMINI_API_KEY", "env-gemini-key")
    created, _ = install_fake_genai(monkeypatch, [fake_interaction()])

    response = api_client.post(
        "/api/triage",
        json={"title": "Crash", "body": "Details"},
    )

    assert response.status_code == 200
    assert response.json()["fallback_used"] is False
    assert created["api_key"] == "env-gemini-key"


def test_gemini_retries_transient_failures_with_2_4_8_delays(monkeypatch):
    sleeps = []
    monkeypatch.setattr(main.time, "sleep", sleeps.append)
    created, interactions = install_fake_genai(
        monkeypatch,
        [
            httpx.ReadTimeout("timed out"),
            httpx.ConnectError("offline"),
            httpx.ReadTimeout("still timed out"),
            fake_interaction(),
        ],
    )

    result = main._call_gemini("Crash", "Details", [], "gemini-test-key")

    assert created["api_key"] == "gemini-test-key"
    assert len(interactions.calls) == 4
    assert sleeps == [2.0, 4.0, 8.0]
    assert result["fallback_used"] is False


def test_gemini_retries_transient_api_error(monkeypatch):
    sleeps = []
    monkeypatch.setattr(main.time, "sleep", sleeps.append)
    error = main.genai_errors.ServerError(503, {"error": {"message": "unavailable"}})
    _, interactions = install_fake_genai(
        monkeypatch, [error, fake_interaction()]
    )

    result = main._call_gemini("Crash", "Details", [], "gemini-test-key")

    assert len(interactions.calls) == 2
    assert sleeps == [2.0]
    assert result["fallback_used"] is False


def test_gemini_retries_interactions_timeout(monkeypatch):
    sleeps = []
    monkeypatch.setattr(main.time, "sleep", sleeps.append)
    request = httpx.Request("POST", "https://example.test/v1/interactions")
    timeout_error = genai_interaction_errors.APITimeoutError(request=request)
    _, interactions = install_fake_genai(
        monkeypatch, [timeout_error, fake_interaction()]
    )

    result = main._call_gemini("Crash", "Details", [], "gemini-test-key")

    assert len(interactions.calls) == 2
    assert sleeps == [2.0]
    assert result["fallback_used"] is False


def test_gemini_reports_quota_exhaustion_without_retrying(monkeypatch):
    sleeps = []
    monkeypatch.setattr(main.time, "sleep", sleeps.append)
    request = httpx.Request("POST", "https://example.test/v1/interactions")
    response = httpx.Response(
        429,
        request=request,
        json={
            "error": {
                "message": "Rate limit exceeded for model gemini-3.8-flash "
                "(limit: 20 requests per day on Free Tier)."
            }
        },
    )
    error = genai_interaction_errors.RateLimitError(
        "Error code: 429 - quota exceeded",
        response=response,
        body={"error": {"message": "quota exceeded"}},
    )
    _, interactions = install_fake_genai(monkeypatch, [error])

    with pytest.raises(main.GeminiQuotaError, match="quota"):
        main._call_gemini("Crash", "Details", [], "gemini-test-key")

    assert len(interactions.calls) == 1
    assert sleeps == []


def test_gemini_raises_after_all_retries(monkeypatch):
    sleeps = []
    monkeypatch.setattr(main.time, "sleep", sleeps.append)
    install_fake_genai(
        monkeypatch,
        [httpx.ReadTimeout("timed out")] * (1 + main.MAX_GEMINI_RETRIES),
    )

    with pytest.raises(main.GeminiUnavailableError):
        main._call_gemini("Crash", "Details", [], "gemini-test-key")

    assert sleeps == [2.0, 4.0, 8.0]


def test_gemini_does_not_retry_non_transient_api_errors(monkeypatch):
    sleeps = []
    monkeypatch.setattr(main.time, "sleep", sleeps.append)
    error = main.genai_errors.ClientError(400, {"error": {"message": "bad request"}})
    created, interactions = install_fake_genai(monkeypatch, [error])

    with pytest.raises(main.GeminiUnavailableError):
        main._call_gemini("Crash", "Details", [], "gemini-test-key")

    assert created["api_key"] == "gemini-test-key"
    assert len(interactions.calls) == 1
    assert sleeps == []


def test_gemini_does_not_swallow_programming_errors(monkeypatch):
    install_fake_genai(monkeypatch, [TypeError("programming bug")])

    with pytest.raises(TypeError, match="programming bug"):
        main._call_gemini("Crash", "Details", [], "gemini-test-key")


def test_gemini_missing_key_raises_configuration_error():
    with pytest.raises(main.GeminiConfigurationError):
        main._call_gemini("Crash", "Details", [], "")


def test_triage_falls_back_and_reports_when_gemini_is_unavailable(monkeypatch):
    monkeypatch.setenv("GITHUB_REPO", "")

    def fail(*args, **kwargs):
        raise main.GeminiUnavailableError("Gemini is down")

    monkeypatch.setattr(main, "_call_gemini", fail)

    result = asyncio.run(
        main.triage_issue(
            main.TriageRequest(title="Database crash", body="It crashes."),
            None,
        )
    )

    assert result["fallback_used"] is True
    assert result["severity"] == "critical"


def test_triage_falls_back_with_explicit_quota_reason(monkeypatch):
    monkeypatch.setenv("GITHUB_REPO", "")

    def fail(*args, **kwargs):
        raise main.GeminiQuotaError("Gemini quota exhausted")

    monkeypatch.setattr(main, "_call_gemini", fail)

    result = asyncio.run(
        main.triage_issue(
            main.TriageRequest(title="Database crash", body="It crashes."),
            None,
        )
    )

    assert result["fallback_used"] is True
    assert result["fallback_reason"] == "gemini_quota_exhausted"
    assert result["reply_draft"]


def test_triage_does_not_swallow_programming_errors(monkeypatch):
    monkeypatch.setenv("GITHUB_REPO", "")

    def fail(*args, **kwargs):
        raise NameError("programming bug")

    monkeypatch.setattr(main, "_call_gemini", fail)

    with pytest.raises(NameError, match="programming bug"):
        asyncio.run(
            main.triage_issue(
                main.TriageRequest(title="Database crash", body="It crashes."),
                None,
            )
        )


def test_triage_uses_no_github_writes(monkeypatch):
    RecordingAsyncClient.instances.clear()
    monkeypatch.setattr(main.httpx, "AsyncClient", RecordingAsyncClient)
    monkeypatch.setattr(
        main,
        "_call_gemini",
        lambda *args, **kwargs: {**triage_payload(), "fallback_used": False},
    )

    response = api_client.post("/api/triage", json={"issue_number": 1})

    assert response.status_code == 200
    data = response.json()
    assert data["fallback_used"] is False
    assert data["issue_number"] == 1
    assert data["reply_draft"] == triage_payload()["reply_draft"]
    assert RecordingAsyncClient.instances
    assert all(not client.post_calls for client in RecordingAsyncClient.instances)
    get_calls = [
        call
        for client in RecordingAsyncClient.instances
        for call in client.get_calls
    ]
    assert get_calls
    assert all(
        call["headers"]["Authorization"] == f"Bearer {os.environ['GITHUB_TOKEN']}"
        for call in get_calls
    )


def test_forced_fallback_preserves_issue_number_and_reply(monkeypatch):
    RecordingAsyncClient.instances.clear()
    monkeypatch.setattr(main.httpx, "AsyncClient", RecordingAsyncClient)
    monkeypatch.setenv("GITHUB_REPO", "test-owner/test-repo")
    monkeypatch.setenv("ALLOW_FORCE_FALLBACK", "true")

    response = api_client.post(
        "/api/triage",
        json={"issue_number": 1},
        headers={"X-Force-Fallback": "1"},
    )

    assert response.status_code == 200
    data = response.json()
    assert data["issue_number"] == 1
    assert data["fallback_used"] is True
    assert data["reply_draft"]
    assert all(not client.post_calls for client in RecordingAsyncClient.instances)


def test_github_error_response_is_redacted(monkeypatch):
    github_token = "ghp_" + ("f" * 36)

    class ErrorClient(RecordingAsyncClient):
        async def get(self, url, headers=None, params=None):
            self.get_calls.append({"url": url, "headers": headers, "params": params})
            return FakeResponse(status_code=500, text=f"upstream failed with {github_token}")

    monkeypatch.setattr(main.httpx, "AsyncClient", ErrorClient)

    response = api_client.get("/api/issues")

    assert response.status_code == 500
    assert github_token not in response.text
    assert "REDACTED" in response.text


def test_approve_without_confirmation_is_rejected(monkeypatch):
    RecordingAsyncClient.instances.clear()
    monkeypatch.setattr(main.httpx, "AsyncClient", RecordingAsyncClient)

    for body in (
        {"issue_number": 7, "labels": ["bug"]},
        {"issue_number": 7, "labels": ["bug"], "confirmed": False},
    ):
        response = api_client.post("/api/approve", json=body)
        assert response.status_code == 400
        assert "confirmation" in response.json()["detail"].lower()

    assert RecordingAsyncClient.instances == []


def test_confirmed_approval_writes_with_configured_token(monkeypatch):
    RecordingAsyncClient.instances.clear()
    monkeypatch.setattr(main.httpx, "AsyncClient", RecordingAsyncClient)
    monkeypatch.setenv("GITHUB_REPO", "test-owner/test-repo")
    token = os.environ["GITHUB_TOKEN"]

    response = api_client.post(
        "/api/approve",
        json={
            "issue_number": 7,
            "labels": ["bug", "critical"],
            "reply_draft": "Thanks for the report.",
            "confirmed": True,
        },
    )

    assert response.status_code == 200
    assert response.json()["labels_applied"] == ["bug", "critical"]
    assert response.json()["comment_posted"] is True

    client = RecordingAsyncClient.instances[-1]
    assert len(client.post_calls) == 2
    for call in client.post_calls:
        assert "test-owner/test-repo" in call["url"]
        assert call["headers"]["Authorization"] == f"Bearer {token}"


# === Security regression tests ===


def test_redact_secrets_removes_exact_configured_values(monkeypatch):
    gemini_secret = "exact-gemini-secret-9f3a"
    github_secret = "exact-github-secret-7c2b"
    monkeypatch.setenv("GEMINI_API_KEY", gemini_secret)
    monkeypatch.setenv("GITHUB_TOKEN", github_secret)

    redacted = main._redact_secrets(
        f"gemini={gemini_secret} github={github_secret}"
    )

    assert gemini_secret not in redacted
    assert github_secret not in redacted
    assert redacted.count("REDACTED") == 2


def test_safe_error_message_redacts_exact_configured_key(monkeypatch):
    secret = "custom-secret-value-123"
    monkeypatch.setenv("GEMINI_API_KEY", secret)

    message = main._safe_error_message(RuntimeError(f"request failed with {secret}"))

    assert secret not in message
    assert "REDACTED" in message


def test_log_filter_redacts_exact_configured_key(monkeypatch):
    secret = "log-secret-value-456"
    monkeypatch.setenv("GEMINI_API_KEY", secret)
    record = logging.LogRecord(
        "test",
        logging.WARNING,
        __file__,
        1,
        "SDK failed with %s",
        (secret,),
        None,
    )

    main._SecretRedactionFilter().filter(record)

    assert secret not in record.getMessage()
    assert "REDACTED" in record.getMessage()


def test_health_response_exposes_no_credentials(monkeypatch):
    token = "ghp_" + ("z" * 36)
    key = "AIza" + ("q" * 35)
    monkeypatch.setenv("GITHUB_TOKEN", token)
    monkeypatch.setenv("GEMINI_API_KEY", key)

    response = api_client.get("/api/health")

    assert response.status_code == 200
    assert response.json()["status"] == "ok"
    assert token not in response.text
    assert key not in response.text
    assert "GITHUB_TOKEN" not in response.text


@pytest.mark.parametrize("issue_number", [0, -1, 1.5, "2"])
def test_triage_rejects_invalid_issue_numbers(issue_number):
    response = api_client.post("/api/triage", json={"issue_number": issue_number})

    assert response.status_code == 422


def test_approve_rejects_invalid_issue_number():
    response = api_client.post(
        "/api/approve",
        json={
            "issue_number": 0,
            "labels": ["bug"],
            "reply_draft": "",
            "confirmed": True,
        },
    )

    assert response.status_code == 422


def test_oversized_request_body_is_rejected_before_github_or_gemini(monkeypatch):
    RecordingAsyncClient.instances.clear()
    monkeypatch.setattr(main.httpx, "AsyncClient", RecordingAsyncClient)

    response = api_client.post(
        "/api/triage",
        json={
            "issue_number": 1,
            "title": "Oversized",
            "body": "x" * (main.MAX_REQUEST_BYTES + 1_000),
        },
    )

    assert response.status_code == 413
    assert RecordingAsyncClient.instances == []


def test_approve_rejects_too_many_labels():
    response = api_client.post(
        "/api/approve",
        json={
            "issue_number": 1,
            "labels": [f"label-{index}" for index in range(main.MAX_LABEL_COUNT + 1)],
            "reply_draft": "",
            "confirmed": True,
        },
    )

    assert response.status_code == 422


def test_approve_rejects_overlong_label_and_reply():
    long_label = api_client.post(
        "/api/approve",
        json={
            "issue_number": 1,
            "labels": ["x" * (main.MAX_LABEL_LENGTH + 1)],
            "reply_draft": "",
            "confirmed": True,
        },
    )
    long_reply = api_client.post(
        "/api/approve",
        json={
            "issue_number": 1,
            "labels": ["bug"],
            "reply_draft": "x" * (main.MAX_REPLY_LENGTH + 1),
            "confirmed": True,
        },
    )

    assert long_label.status_code == 422
    assert long_reply.status_code == 422


def test_rejects_unknown_fields_so_repo_cannot_be_overridden():
    response = api_client.post(
        "/api/triage",
        json={"issue_number": 1, "repo": "attacker/override"},
    )

    assert response.status_code == 422


def test_disallowed_origin_is_rejected():
    response = api_client.post(
        "/api/triage",
        json={"title": "Crash"},
        headers={"Origin": "https://evil.example"},
    )

    assert response.status_code == 403


def test_same_origin_request_is_allowed(monkeypatch):
    monkeypatch.setenv("GITHUB_REPO", "")
    monkeypatch.setattr(
        main,
        "_call_gemini",
        lambda *args, **kwargs: {**triage_payload(), "fallback_used": False},
    )

    response = api_client.post(
        "/api/triage",
        json={"title": "Crash"},
        headers={"Origin": "http://testserver"},
    )

    assert response.status_code == 200


def test_disallowed_host_header_is_rejected():
    response = api_client.get("/api/health", headers={"Host": "evil.example"})

    assert response.status_code == 400


def test_issue_allowlist_blocks_disallowed_triage(monkeypatch):
    RecordingAsyncClient.instances.clear()
    monkeypatch.setattr(main.httpx, "AsyncClient", RecordingAsyncClient)
    monkeypatch.setenv("ALLOWED_ISSUE_NUMBERS", "1,2")

    response = api_client.post("/api/triage", json={"issue_number": 7})

    assert response.status_code == 403
    assert RecordingAsyncClient.instances == []


def test_issue_allowlist_blocks_disallowed_approval(monkeypatch):
    RecordingAsyncClient.instances.clear()
    monkeypatch.setattr(main.httpx, "AsyncClient", RecordingAsyncClient)
    monkeypatch.setenv("ALLOWED_ISSUE_NUMBERS", "1,2")

    response = api_client.post(
        "/api/approve",
        json={
            "issue_number": 7,
            "labels": ["bug"],
            "reply_draft": "Nope",
            "confirmed": True,
        },
    )

    assert response.status_code == 403
    assert RecordingAsyncClient.instances == []


def test_triage_rate_limit_is_enforced(monkeypatch):
    monkeypatch.setenv("GITHUB_REPO", "")
    monkeypatch.setenv("RATE_LIMIT_TRIAGE_PER_MINUTE", "1")
    monkeypatch.setattr(
        main,
        "_call_gemini",
        lambda *args, **kwargs: {**triage_payload(), "fallback_used": False},
    )

    first = api_client.post("/api/triage", json={"title": "Crash"})
    second = api_client.post("/api/triage", json={"title": "Crash"})

    assert first.status_code == 200
    assert second.status_code == 429
    assert second.headers["Retry-After"]


def test_approve_rate_limit_is_enforced(monkeypatch):
    monkeypatch.setenv("RATE_LIMIT_APPROVE_PER_MINUTE", "1")
    body = {
        "issue_number": 7,
        "labels": ["bug"],
        "reply_draft": "",
        "confirmed": False,
    }

    first = api_client.post("/api/approve", json=body)
    second = api_client.post("/api/approve", json=body)

    assert first.status_code == 400
    assert second.status_code == 429


def test_approval_replay_is_rejected(monkeypatch):
    RecordingAsyncClient.instances.clear()
    monkeypatch.setattr(main.httpx, "AsyncClient", RecordingAsyncClient)
    body = {
        "issue_number": 7,
        "labels": ["bug"],
        "reply_draft": "Thanks for the report.",
        "confirmed": True,
    }

    first = api_client.post("/api/approve", json=body)
    second = api_client.post("/api/approve", json=body)

    assert first.status_code == 200
    assert second.status_code == 409
    assert "already" in second.json()["detail"].lower()
    client = RecordingAsyncClient.instances[-1]
    assert len(client.post_calls) == 2


def test_comment_failure_is_not_reported_as_success(monkeypatch):
    class CommentFailureClient(RecordingAsyncClient):
        async def post(self, url, headers=None, json=None):
            self.post_calls.append({"url": url, "headers": headers, "json": json})
            if url.endswith("/labels"):
                return FakeResponse({})
            return FakeResponse(
                {"message": "comment write denied"}, status_code=403
            )

    RecordingAsyncClient.instances.clear()
    monkeypatch.setattr(main.httpx, "AsyncClient", CommentFailureClient)

    response = api_client.post(
        "/api/approve",
        json={
            "issue_number": 7,
            "labels": ["bug"],
            "reply_draft": "A reply that will fail.",
            "confirmed": True,
        },
    )

    assert response.status_code == 403
    assert "Labels were applied" in response.text
    assert "comment_posted" not in response.text


def test_label_failure_is_not_reported_as_success(monkeypatch):
    class LabelFailureClient(RecordingAsyncClient):
        async def post(self, url, headers=None, json=None):
            self.post_calls.append({"url": url, "headers": headers, "json": json})
            return FakeResponse({"message": "label write denied"}, status_code=403)

    RecordingAsyncClient.instances.clear()
    monkeypatch.setattr(main.httpx, "AsyncClient", LabelFailureClient)

    response = api_client.post(
        "/api/approve",
        json={
            "issue_number": 7,
            "labels": ["bug"],
            "reply_draft": "Should never be posted.",
            "confirmed": True,
        },
    )

    assert response.status_code == 403
    assert "Failed to add labels" in response.text
    client = RecordingAsyncClient.instances[-1]
    assert len(client.post_calls) == 1


def test_missing_gemini_configuration_uses_labelled_fallback(monkeypatch):
    monkeypatch.setenv("GITHUB_REPO", "")
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)

    result = asyncio.run(
        main.triage_issue(
            main.TriageRequest(title="Database crash", body="It crashes."),
            None,
        )
    )

    assert result["fallback_used"] is True
    assert result["fallback_reason"] == "gemini_not_configured"


def test_native_interactions_sdk_errors_use_fallback(monkeypatch):
    class FakeInteractionsSdkError(Exception):
        status_code = 400

    FakeInteractionsSdkError.__module__ = "google.genai._interactions_errors"
    sleeps = []
    monkeypatch.setattr(main.time, "sleep", sleeps.append)
    install_fake_genai(monkeypatch, [FakeInteractionsSdkError("invalid API key")])

    with pytest.raises(main.GeminiUnavailableError):
        main._call_gemini("Crash", "Details", [], "gemini-test-key")

    assert sleeps == []


def test_native_interactions_sdk_error_is_marked_as_fallback(monkeypatch):
    class FakeInteractionsSdkError(Exception):
        status_code = 401

    FakeInteractionsSdkError.__module__ = "google.genai._interactions_errors"
    monkeypatch.setenv("GITHUB_REPO", "")
    monkeypatch.setattr(main.time, "sleep", lambda _seconds: None)
    install_fake_genai(monkeypatch, [FakeInteractionsSdkError("invalid API key")])

    result = asyncio.run(
        main.triage_issue(
            main.TriageRequest(title="Database crash", body="It crashes."),
            None,
        )
    )

    assert result["fallback_used"] is True
    assert result["fallback_reason"] == "gemini_unavailable"


def test_force_fallback_header_requires_explicit_opt_in(monkeypatch):
    monkeypatch.setenv("GITHUB_REPO", "")
    monkeypatch.delenv("ALLOW_FORCE_FALLBACK", raising=False)
    monkeypatch.setattr(
        main,
        "_call_gemini",
        lambda *args, **kwargs: {**triage_payload(), "fallback_used": False},
    )

    response = api_client.post(
        "/api/triage",
        json={"title": "Crash"},
        headers={"X-Force-Fallback": "1"},
    )

    assert response.status_code == 200
    assert response.json()["fallback_used"] is False


def test_docs_are_disabled_in_production_mode(monkeypatch):
    monkeypatch.setenv("APP_ENV", "production")
    assert main._docs_enabled() is False

    monkeypatch.setenv("APP_ENV", "development")
    assert main._docs_enabled() is True

    monkeypatch.setenv("DISABLE_DOCS", "true")
    assert main._docs_enabled() is False


def test_wildcard_origins_are_ignored(monkeypatch):
    monkeypatch.setenv("ALLOWED_ORIGINS", "*")
    origins = main._allowed_origins()

    assert "*" not in origins
    assert origins


def test_triage_forwards_instruction_to_gemini(monkeypatch):
    captured = {}

    def fake_call(title, body, recent_issues, api_key, instruction=None, *, model=None):
        captured["instruction"] = instruction
        captured["model"] = model
        return {**triage_payload(), "fallback_used": False}

    monkeypatch.setenv("GITHUB_REPO", "")
    monkeypatch.setattr(main, "_call_gemini", fake_call)

    response = api_client.post(
        "/api/triage",
        json={
            "title": "Crash on startup",
            "instruction": "Keep the reply short and ask for logs.",
        },
    )

    assert response.status_code == 200
    assert captured["instruction"] == "Keep the reply short and ask for logs."


def test_gemini_prompt_includes_operator_instruction(monkeypatch):
    _, interactions = install_fake_genai(monkeypatch, [fake_interaction()])

    main._call_gemini(
        "Crash",
        "Details",
        [],
        "gemini-test-key",
        "Use a calm, concise tone.",
    )

    prompt = interactions.calls[0]["input"]
    assert "Operator instruction for this triage request" in prompt
    assert "Use a calm, concise tone." in prompt
    assert "never mark or close duplicates automatically" in prompt


def test_gemini_output_is_capped_to_approval_limits():
    payload = triage_payload()
    payload["labels"] = [f"label-{index}-" + ("x" * 80) for index in range(12)]
    payload["reply_draft"] = "r" * (main.MAX_REPLY_LENGTH + 500)

    result = main._parse_gemini_response(fake_interaction(payload))

    assert len(result["labels"]) == main.MAX_LABEL_COUNT
    assert all(
        len(label) <= main.MAX_LABEL_LENGTH for label in result["labels"]
    )
    assert len(result["reply_draft"]) == main.MAX_REPLY_LENGTH


def test_redaction_filter_is_attached_to_the_uvicorn_logger():
    assert any(
        isinstance(item, main._SecretRedactionFilter)
        for item in main.logger.filters
    )


def test_approval_network_failure_reports_partial_write_honestly(monkeypatch):
    class CommentNetworkFailureClient(RecordingAsyncClient):
        async def post(self, url, headers=None, json=None):
            self.post_calls.append({"url": url, "headers": headers, "json": json})
            if url.endswith("/labels"):
                return FakeResponse({})
            raise httpx.ConnectError("connection dropped")

    RecordingAsyncClient.instances.clear()
    monkeypatch.setattr(main.httpx, "AsyncClient", CommentNetworkFailureClient)

    response = api_client.post(
        "/api/approve",
        json={
            "issue_number": 7,
            "labels": ["bug"],
            "reply_draft": "A reply that cannot be confirmed.",
            "confirmed": True,
        },
    )

    assert response.status_code == 502
    assert "Labels were applied" in response.json()["detail"]
    assert "connection dropped" not in response.text
    assert "comment_posted" not in response.text


# === Dual-provider failover regression tests ===


def quota_error():
    """A native google-genai 429 shaped like the real interactions failure."""
    return main.genai_errors.ClientError(
        429,
        {"error": {"message": "Quota exceeded for this project."}},
    )


def enable_backup(monkeypatch, *, key="backup-gemini-key", model="gemini-3.9-flash"):
    monkeypatch.setenv("GEMINI_BACKUP_API_KEY", key)
    monkeypatch.setenv("GEMINI_BACKUP_MODEL", model)


def test_primary_success_does_not_call_backup(monkeypatch):
    monkeypatch.setenv("GEMINI_MODEL", "gemini-primary-model")
    enable_backup(monkeypatch)
    created, interactions = install_fake_genai(
        monkeypatch, [fake_interaction()]
    )

    result = main._call_gemini_with_failover("Crash", "Details", [], None)

    assert created["api_keys"] == [os.environ["GEMINI_API_KEY"]]
    assert len(interactions.calls) == 1
    assert interactions.calls[0]["model"] == "gemini-primary-model"
    assert result["ai_source"] == "primary"
    assert result["provider_label"] == "Gemini Primary"
    assert result["model"] == "gemini-primary-model"
    assert result["fallback_used"] is False
    assert result["primary_failure"] is None


def test_primary_quota_failure_switches_to_backup_exactly_once(monkeypatch):
    sleeps = []
    monkeypatch.setattr(main.time, "sleep", sleeps.append)
    enable_backup(monkeypatch)
    created, interactions = install_fake_genai(
        monkeypatch, [quota_error(), fake_interaction()]
    )

    result = main._call_gemini_with_failover("Crash", "Details", [], None)

    assert created["api_keys"] == [
        os.environ["GEMINI_API_KEY"],
        os.environ["GEMINI_BACKUP_API_KEY"],
    ]
    assert len(interactions.calls) == 2
    assert sleeps == []
    assert interactions.calls[1]["model"] == "gemini-3.9-flash"
    assert result["ai_source"] == "backup"
    assert result["provider_label"] == "Gemini Backup"
    assert result["model"] == "gemini-3.9-flash"
    assert result["fallback_used"] is False
    assert result["primary_failure"]["category"] == "quota_exhausted"
    assert "primary" in result["primary_failure"]["message"].lower() or (
        "429" in result["primary_failure"]["message"]
    )


@pytest.mark.parametrize("timeout_kind", ["httpx", "sdk"])
def test_primary_timeout_immediately_triggers_backup(monkeypatch, timeout_kind):
    sleeps = []
    monkeypatch.setattr(main.time, "sleep", sleeps.append)
    enable_backup(monkeypatch)
    if timeout_kind == "httpx":
        timeout_exc = httpx.ReadTimeout("timed out")
    else:
        request = httpx.Request("POST", "https://example.test/v1/interactions")
        timeout_exc = genai_interaction_errors.APITimeoutError(request=request)

    created, interactions = install_fake_genai(
        monkeypatch,
        [timeout_exc, fake_interaction()],
    )

    result = main._call_gemini_with_failover("Crash", "Details", [], None)

    assert created["api_keys"] == [
        os.environ["GEMINI_API_KEY"],
        os.environ["GEMINI_BACKUP_API_KEY"],
    ]
    assert len(interactions.calls) == 2
    assert sleeps == []
    assert result["ai_source"] == "backup"
    assert result["model"] == "gemini-3.9-flash"
    assert result["fallback_used"] is False
    assert result["primary_failure"]["category"] == "unavailable"


def test_primary_503_immediately_triggers_backup(monkeypatch):
    sleeps = []
    monkeypatch.setattr(main.time, "sleep", sleeps.append)
    enable_backup(monkeypatch)
    error_503 = main.genai_errors.ServerError(
        503,
        {"error": {"message": "gemini-3.8-flash is currently experiencing high demand"}},
    )
    backup_payload = {
        "summary": "Backup provider analyzed the 503 failover request.",
        "severity": "medium",
        "labels": ["bug"],
        "duplicate_candidates": [],
        "reply_draft": "Backup analysis ready for review.",
    }
    created, interactions = install_fake_genai(
        monkeypatch, [error_503, fake_interaction(backup_payload)]
    )

    result = main._call_gemini_with_failover("Crash", "Details", [], None)

    assert created["api_keys"] == [
        os.environ["GEMINI_API_KEY"],
        os.environ["GEMINI_BACKUP_API_KEY"],
    ]
    assert len(interactions.calls) == 2
    assert sleeps == []
    assert result["ai_source"] == "backup"
    assert result["provider_label"] == "Gemini Backup"
    assert result["model"] == "gemini-3.9-flash"
    assert result["summary"] == backup_payload["summary"]
    assert result["fallback_used"] is False
    assert result["primary_failure"]["category"] == "unavailable"


def test_backup_tried_at_most_once_on_transient_failure(monkeypatch):
    sleeps = []
    monkeypatch.setattr(main.time, "sleep", sleeps.append)
    monkeypatch.setenv("GITHUB_REPO", "")
    enable_backup(monkeypatch)
    error_503 = main.genai_errors.ServerError(
        503, {"error": {"message": "temporarily unavailable"}}
    )
    _, interactions = install_fake_genai(monkeypatch, [error_503, error_503])

    result = asyncio.run(
        main.triage_issue(
            main.TriageRequest(title="Database crash", body="It crashes."),
            None,
        )
    )

    assert len(interactions.calls) == 2
    assert sleeps == []
    assert result["fallback_used"] is True
    assert result["fallback_reason"] == "gemini_all_providers_failed"
    assert result["ai_source"] == "fallback"


def test_provider_timeouts_can_be_configured_via_env(monkeypatch):
    monkeypatch.setenv("GEMINI_PRIMARY_TIMEOUT_SECONDS", "18.5")
    monkeypatch.setenv("GEMINI_BACKUP_TIMEOUT_SECONDS", "22.0")
    enable_backup(monkeypatch)
    _, interactions = install_fake_genai(
        monkeypatch,
        [httpx.ReadTimeout("timed out"), fake_interaction()],
    )

    result = main._call_gemini_with_failover("Crash", "Details", [], None)

    assert result["ai_source"] == "backup"
    assert interactions.calls[0]["timeout"] == 18.5
    assert interactions.calls[1]["timeout"] == 22.0


def test_invalid_primary_credentials_switch_to_backup(monkeypatch):
    enable_backup(monkeypatch)
    created, interactions = install_fake_genai(
        monkeypatch,
        [
            main.genai_errors.ClientError(
                401, {"error": {"message": "API key not valid"}}
            ),
            fake_interaction(),
        ],
    )

    result = main._call_gemini_with_failover("Crash", "Details", [], None)

    assert created["api_keys"] == [
        os.environ["GEMINI_API_KEY"],
        os.environ["GEMINI_BACKUP_API_KEY"],
    ]
    assert len(interactions.calls) == 2
    assert result["ai_source"] == "backup"
    assert result["fallback_used"] is False
    assert result["primary_failure"]["category"] == "credential_rejected"


def test_backup_success_returns_genuine_gemini_payload(monkeypatch):
    enable_backup(monkeypatch)
    payload = {
        "summary": "Backup project found a real crash.",
        "severity": "high",
        "labels": ["bug"],
        "duplicate_candidates": [
            {"number": 9, "title": "Crash", "reason": "Same stack trace."}
        ],
        "reply_draft": "Thanks, we can reproduce this.",
    }
    install_fake_genai(monkeypatch, [quota_error(), fake_interaction(payload)])

    result = main._call_gemini_with_failover(
        "Crash", "Details", [], "Ask for logs."
    )

    assert result["summary"] == payload["summary"]
    assert result["severity"] == payload["severity"]
    assert result["labels"] == payload["labels"]
    assert result["duplicate_candidates"] == payload["duplicate_candidates"]
    assert result["reply_draft"] == payload["reply_draft"]
    assert result["ai_source"] == "backup"
    assert result["fallback_used"] is False
    assert "Deterministic" not in result["provider_label"]


def test_both_providers_failing_returns_deterministic_fallback(monkeypatch):
    monkeypatch.setenv("GITHUB_REPO", "")
    enable_backup(monkeypatch)
    install_fake_genai(monkeypatch, [quota_error(), quota_error()])

    result = asyncio.run(
        main.triage_issue(
            main.TriageRequest(title="Database crash", body="It crashes."),
            None,
        )
    )

    assert result["fallback_used"] is True
    assert result["fallback_reason"] == "gemini_all_providers_failed"
    assert result["ai_source"] == "fallback"
    assert result["provider_label"] == "Deterministic fallback"
    assert result["model"] is None
    assert result["primary_failure"]["category"] == "quota_exhausted"
    assert result["backup_failure"]["category"] == "quota_exhausted"

    health = main._provider_health_snapshot()
    assert health["active"]["provider"] == "fallback"
    assert health["notification"]["id"] == "both-failed"
    assert "no AI-generated content" in health["notification"]["message"]


def test_duplicate_backup_key_is_not_used_as_failover(monkeypatch):
    monkeypatch.setenv(
        "GEMINI_BACKUP_API_KEY", os.environ["GEMINI_API_KEY"]
    )
    install_fake_genai(monkeypatch, [quota_error()])

    with pytest.raises(main.GeminiAllProvidersFailed) as exc_info:
        main._call_gemini_with_failover("Crash", "Details", [], None)

    assert exc_info.value.primary_failure == "quota_exhausted"
    assert exc_info.value.backup_failure == "duplicate_key"


def test_provider_keys_never_appear_in_fallback_response_or_logs(
    monkeypatch, caplog
):
    primary_key = "AIza" + ("p" * 35)
    backup_key = "AIza" + ("b" * 35)
    monkeypatch.setenv("GEMINI_API_KEY", primary_key)
    monkeypatch.setenv("GEMINI_BACKUP_API_KEY", backup_key)
    monkeypatch.setenv("GEMINI_BACKUP_MODEL", "gemini-backup-model")
    monkeypatch.setenv("GITHUB_REPO", "")
    install_fake_genai(
        monkeypatch,
        [
            main.genai_errors.ClientError(
                429, {"error": {"message": f"quota for {primary_key}"}}
            ),
            main.genai_errors.ClientError(
                429, {"error": {"message": f"quota for {backup_key}"}}
            ),
        ],
    )

    with caplog.at_level(logging.INFO):
        response = api_client.post(
            "/api/triage", json={"title": "Crash", "body": "Details"}
        )
        health_response = api_client.get("/api/health")

    assert response.status_code == 200
    assert response.json()["fallback_used"] is True
    for secret in (primary_key, backup_key):
        assert secret not in response.text
        assert secret not in health_response.text
        assert secret not in caplog.text
    assert "REDACTED" in caplog.text


def test_health_reports_provider_configuration_and_active_source(monkeypatch):
    monkeypatch.setenv("GEMINI_MODEL", "gemini-primary-model")
    enable_backup(monkeypatch)

    before = api_client.get("/api/health").json()["gemini"]
    assert before["primary"]["status"] == "configured"
    assert before["backup"]["status"] == "configured"
    assert before["active"]["provider"] == "none"
    assert before["primary"]["model"] == "gemini-primary-model"
    assert before["backup"]["model"] == "gemini-3.9-flash"

    install_fake_genai(monkeypatch, [fake_interaction()])
    api_client.post("/api/triage", json={"title": "Crash", "body": "Details"})

    after = api_client.get("/api/health").json()["gemini"]
    assert after["primary"]["status"] == "healthy"
    assert after["active"]["provider"] == "primary"
    assert after["active"]["model"] == "gemini-primary-model"


def test_health_reflects_backup_active_after_quota_failover(monkeypatch):
    monkeypatch.setenv("GITHUB_REPO", "")
    enable_backup(monkeypatch)
    install_fake_genai(monkeypatch, [quota_error(), fake_interaction()])

    api_client.post("/api/triage", json={"title": "Crash", "body": "Details"})
    health = api_client.get("/api/health").json()["gemini"]

    assert health["primary"]["status"] == "quota_exhausted"
    assert health["backup"]["status"] == "active"
    assert health["active"]["provider"] == "backup"
    assert health["active"]["label"] == "Gemini Backup"
    assert health["notification"]["id"] == "backup-active-quota"


def test_health_resets_backup_to_ready_when_primary_recovers(monkeypatch):
    monkeypatch.setenv("GITHUB_REPO", "")
    enable_backup(monkeypatch)
    install_fake_genai(
        monkeypatch,
        [quota_error(), fake_interaction(), fake_interaction()],
    )

    api_client.post("/api/triage", json={"title": "Crash 1", "body": "First"})
    during_backup = api_client.get("/api/health").json()["gemini"]
    assert during_backup["backup"]["status"] == "active"

    api_client.post("/api/triage", json={"title": "Crash 2", "body": "Second"})
    recovered = api_client.get("/api/health").json()["gemini"]
    assert recovered["primary"]["status"] == "healthy"
    assert recovered["backup"]["status"] == "configured"
    assert recovered["active"]["provider"] == "primary"


def test_backup_receives_operator_instruction(monkeypatch):
    enable_backup(monkeypatch)
    _, interactions = install_fake_genai(
        monkeypatch, [quota_error(), fake_interaction()]
    )

    main._call_gemini_with_failover(
        "Crash", "Details", [], "Ask for reproduction steps."
    )

    assert "Operator instruction for this triage request" in interactions.calls[1]["input"]
    assert "Ask for reproduction steps." in interactions.calls[1]["input"]


def test_render_external_hostname_is_allowed_and_malicious_hosts_rejected(monkeypatch):
    render_host = "triagepilot-render.onrender.com"
    monkeypatch.delenv("ALLOWED_HOSTS", raising=False)
    monkeypatch.setenv("RENDER_EXTERNAL_HOSTNAME", render_host)

    hosts = main._allowed_hosts()
    assert render_host in hosts
    assert "localhost" in hosts
    assert "127.0.0.1" in hosts
    assert "testserver" in hosts
    assert "*" not in hosts

    # Explicit ALLOWED_HOSTS values remain supported alongside RENDER_EXTERNAL_HOSTNAME.
    monkeypatch.setenv("ALLOWED_HOSTS", "custom.example.com, *")
    explicit_hosts = main._allowed_hosts()
    assert "custom.example.com" in explicit_hosts
    assert render_host in explicit_hosts
    assert "*" not in explicit_hosts

    # Verify TrustedHostMiddleware on a fresh app instance started with RENDER_EXTERNAL_HOSTNAME.
    monkeypatch.delenv("ALLOWED_HOSTS", raising=False)
    spec = importlib.util.spec_from_file_location("main_render_host_test", main.__file__)
    render_module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(render_module)
    render_client = TestClient(render_module.app)

    ok_render = render_client.get("/api/health", headers={"Host": render_host})
    assert ok_render.status_code == 200
    assert ok_render.json()["status"] == "ok"

    assert render_client.get("/api/health", headers={"Host": "localhost"}).status_code == 200
    assert render_client.get("/api/health", headers={"Host": "127.0.0.1"}).status_code == 200
    assert render_client.get("/api/health", headers={"Host": "testserver"}).status_code == 200

    rejected = render_client.get("/api/health", headers={"Host": "evil.example"})
    assert rejected.status_code == 400


def test_self_check_filters_existing_labels_and_self_duplicates():
    checked = main._self_check_triage_result(
        {
            **triage_payload(),
            "labels": ["Bug", "crash", "duplicate", "needs-triage"],
            "duplicate_candidates": [
                {"number": 2, "title": "Same issue", "reason": "Self reference"},
                {"number": 1, "title": "Earlier issue", "reason": "Related crash"},
            ],
        },
        issue_number=2,
        existing_issue_labels=["bug", "crash"],
        repo_labels=["bug", "crash", "duplicate"],
        repo_labels_fetched=True,
    )

    assert checked["labels"] == ["duplicate", "needs-triage"]
    assert checked["already_applied_labels"] == ["Bug", "crash"]
    assert checked["duplicate_candidates"] == [
        {"number": 1, "title": "Earlier issue", "reason": "Related crash"}
    ]
    assert checked["self_check"]["passed"] is False
    assert checked["self_check"]["removed_existing_labels"] == ["Bug", "crash"]
    assert checked["self_check"]["removed_self_duplicate"] is True
    assert checked["self_check"]["new_repo_labels"] == ["needs-triage"]
    assert checked["self_check"]["notes"]


def test_triage_fetches_labels_and_comments_and_emits_tool_trace(monkeypatch):
    class ContextAsyncClient(RecordingAsyncClient):
        async def get(self, url, headers=None, params=None):
            self.get_calls.append({"url": url, "headers": headers, "params": params})
            if url.endswith("/issues/2"):
                return FakeResponse(
                    {
                        "title": "Crash while processing large PDF",
                        "body": "Fails above 40MB.",
                        "labels": [{"name": "bug"}, {"name": "crash"}],
                    }
                )
            if url.endswith("/labels"):
                return FakeResponse([{"name": "bug"}, {"name": "crash"}, {"name": "duplicate"}])
            if url.endswith("/issues/2/comments"):
                return FakeResponse(
                    [{"user": {"login": "octocat"}, "body": "Confirmed on macOS 15."}]
                )
            return FakeResponse([{"number": 1, "title": "Earlier PDF crash"}])

    RecordingAsyncClient.instances.clear()
    monkeypatch.setattr(main.httpx, "AsyncClient", ContextAsyncClient)
    monkeypatch.setenv("GITHUB_REPO", "test-owner/test-repo")
    _, interactions = install_fake_genai(
        monkeypatch,
        [
            fake_interaction(
                {
                    **triage_payload(),
                    "labels": ["bug", "crash", "duplicate"],
                    "duplicate_candidates": [
                        {"number": 2, "title": "Self", "reason": "Self match"},
                        {"number": 1, "title": "Earlier PDF crash", "reason": "Shared crash"},
                    ],
                }
            )
        ],
    )

    response = api_client.post("/api/triage", json={"issue_number": 2})

    assert response.status_code == 200
    data = response.json()
    assert data["labels"] == ["duplicate"]
    assert data["already_applied_labels"] == ["bug", "crash"]
    assert [d["number"] for d in data["duplicate_candidates"]] == [1]
    assert data["self_check"]["removed_self_duplicate"] is True
    assert "Confirmed on macOS 15." in interactions.calls[0]["input"]
    trace_tools = [entry["tool"] for entry in data["tool_trace"]]
    assert trace_tools == [
        "github.get_issue",
        "github.list_recent_issues",
        "github.list_repo_labels",
        "github.list_issue_comments",
        "gemini.interactions.create",
        "triage.self_check",
    ]
    assert all(entry["status"] == "ok" for entry in data["tool_trace"])


def test_triage_degrades_gracefully_when_labels_and_comments_fail(monkeypatch):
    class PartialFailureAsyncClient(RecordingAsyncClient):
        async def get(self, url, headers=None, params=None):
            self.get_calls.append({"url": url, "headers": headers, "params": params})
            if url.endswith("/issues/2"):
                return FakeResponse(
                    {"title": "PDF crash", "body": "Body", "labels": [{"name": "bug"}]}
                )
            if url.endswith("/labels") or url.endswith("/comments"):
                return FakeResponse(status_code=503, text="Upstream error")
            return FakeResponse([])

    RecordingAsyncClient.instances.clear()
    monkeypatch.setattr(main.httpx, "AsyncClient", PartialFailureAsyncClient)
    monkeypatch.setenv("GITHUB_REPO", "test-owner/test-repo")
    install_fake_genai(
        monkeypatch,
        [fake_interaction({**triage_payload(), "labels": ["bug", "enhancement"]})],
    )

    response = api_client.post("/api/triage", json={"issue_number": 2})

    assert response.status_code == 200
    data = response.json()
    assert data["labels"] == ["enhancement"]
    assert data["already_applied_labels"] == ["bug"]
    by_tool = {entry["tool"]: entry for entry in data["tool_trace"]}
    assert by_tool["github.list_repo_labels"]["status"] == "degraded"
    assert by_tool["github.list_issue_comments"]["status"] == "degraded"
    assert by_tool["triage.self_check"]["status"] == "ok"


def _assert_valid_trace_events(events):
    required = {
        "step_id",
        "tool_name",
        "action",
        "reason",
        "status",
        "started_at",
        "completed_at",
        "duration_ms",
        "safe_result_summary",
        "safe_error_category",
    }
    assert events
    for event in events:
        assert required.issubset(event.keys())
        assert isinstance(event["duration_ms"], int) and event["duration_ms"] >= 0
        assert event["started_at"].endswith("+00:00")
        assert event["completed_at"].endswith("+00:00")


def test_execution_trace_primary_success_has_ordered_events_and_candidate_excerpts(
    monkeypatch,
):
    class CandidateContextClient(RecordingAsyncClient):
        async def get(self, url, headers=None, params=None):
            self.get_calls.append({"url": url, "headers": headers, "params": params})
            if url.endswith("/issues/1"):
                return FakeResponse(
                    {"title": "PDF crash", "body": "Crashes on large upload.", "labels": []}
                )
            if url.endswith("/issues"):
                return FakeResponse(
                    [
                        {
                            "number": 2,
                            "title": "Renderer exits on huge PDF",
                            "body": "Occurs whenever file size exceeds 40 MB.",
                        }
                    ]
                )
            return FakeResponse([])

    RecordingAsyncClient.instances.clear()
    monkeypatch.setattr(main.httpx, "AsyncClient", CandidateContextClient)
    monkeypatch.setenv("GITHUB_REPO", "test-owner/test-repo")
    _, interactions = install_fake_genai(monkeypatch, [fake_interaction()])

    response = api_client.post("/api/triage", json={"issue_number": 1})

    assert response.status_code == 200
    data = response.json()
    assert data["duplicate_search"]["status"] == "completed"
    assert data["duplicate_search"]["candidates_checked"] == 1
    assert "Occurs whenever file size exceeds 40 MB." in interactions.calls[0]["input"]
    trace = data["execution_trace"]
    _assert_valid_trace_events(trace)
    assert [e["step_id"] for e in trace] == [
        "retrieve_issue",
        "retrieve_related_issues",
        "ai_primary",
        "validate_result",
        "prepare_proposal",
    ]
    assert all(e["status"] == "completed" for e in trace)


def test_execution_trace_primary_failure_then_backup_success(monkeypatch):
    RecordingAsyncClient.instances.clear()
    monkeypatch.setattr(main.httpx, "AsyncClient", RecordingAsyncClient)
    monkeypatch.setenv("GITHUB_REPO", "test-owner/test-repo")
    enable_backup(monkeypatch)
    install_fake_genai(monkeypatch, [quota_error(), fake_interaction()])

    response = api_client.post("/api/triage", json={"issue_number": 1})

    assert response.status_code == 200
    data = response.json()
    assert data["ai_source"] == "backup"
    assert data["fallback_used"] is False
    trace = data["execution_trace"]
    _assert_valid_trace_events(trace)
    assert [e["step_id"] for e in trace] == [
        "retrieve_issue",
        "retrieve_related_issues",
        "ai_primary",
        "ai_backup",
        "validate_result",
        "prepare_proposal",
    ]
    by_id = {e["step_id"]: e for e in trace}
    assert by_id["ai_primary"]["status"] == "failed"
    assert by_id["ai_primary"]["safe_error_category"] == "quota_exhausted"
    assert by_id["ai_backup"]["status"] == "completed"
    assert os.environ["GEMINI_API_KEY"] not in json.dumps(trace)
    assert os.environ["GEMINI_BACKUP_API_KEY"] not in json.dumps(trace)


def test_execution_trace_both_providers_fail_records_deterministic_fallback(monkeypatch):
    RecordingAsyncClient.instances.clear()
    monkeypatch.setattr(main.httpx, "AsyncClient", RecordingAsyncClient)
    monkeypatch.setenv("GITHUB_REPO", "test-owner/test-repo")
    enable_backup(monkeypatch)
    install_fake_genai(monkeypatch, [quota_error(), quota_error()])

    response = api_client.post("/api/triage", json={"issue_number": 1})

    assert response.status_code == 200
    data = response.json()
    assert data["fallback_used"] is True
    assert data["ai_source"] == "fallback"
    trace = data["execution_trace"]
    _assert_valid_trace_events(trace)
    assert [e["step_id"] for e in trace] == [
        "retrieve_issue",
        "retrieve_related_issues",
        "ai_primary",
        "ai_backup",
        "deterministic_fallback",
        "validate_result",
        "prepare_proposal",
    ]
    by_id = {e["step_id"]: e for e in trace}
    assert by_id["ai_primary"]["status"] == "failed"
    assert by_id["ai_backup"]["status"] == "failed"
    assert by_id["deterministic_fallback"]["status"] == "completed"


def test_related_issue_search_failure_distinct_from_zero_matches(monkeypatch):
    class DuplicateSearchFailClient(RecordingAsyncClient):
        async def get(self, url, headers=None, params=None):
            self.get_calls.append({"url": url, "headers": headers, "params": params})
            if url.endswith("/issues/1"):
                return FakeResponse({"title": "Crash", "body": "Body", "labels": []})
            if url.endswith("/issues"):
                return FakeResponse(status_code=503, text="GitHub unavailable")
            return FakeResponse([])

    RecordingAsyncClient.instances.clear()
    monkeypatch.setattr(main.httpx, "AsyncClient", DuplicateSearchFailClient)
    monkeypatch.setenv("GITHUB_REPO", "test-owner/test-repo")
    install_fake_genai(
        monkeypatch,
        [
            fake_interaction(
                {
                    **triage_payload(),
                    "duplicate_candidates": [
                        {"number": 2, "title": "Should not keep", "reason": "No search"}
                    ],
                }
            )
        ],
    )

    unavailable_resp = api_client.post("/api/triage", json={"issue_number": 1})
    assert unavailable_resp.status_code == 200
    unavailable_data = unavailable_resp.json()
    assert unavailable_data["duplicate_search"]["status"] == "unavailable"
    assert (
        unavailable_data["duplicate_search"]["message"]
        == "Duplicate checking could not be completed because GitHub was unavailable."
    )
    assert unavailable_data["duplicate_candidates"] == []
    by_id = {e["step_id"]: e for e in unavailable_data["execution_trace"]}
    assert by_id["retrieve_related_issues"]["status"] == "failed"

    # Now compare against a completed search with zero other issues.
    monkeypatch.setattr(main.httpx, "AsyncClient", RecordingAsyncClient)
    install_fake_genai(monkeypatch, [fake_interaction()])
    zero_resp = api_client.post("/api/triage", json={"issue_number": 1})
    assert zero_resp.status_code == 200
    zero_data = zero_resp.json()
    assert zero_data["duplicate_search"]["status"] == "completed"
    assert zero_data["duplicate_search"]["candidates_checked"] == 0
    assert zero_data["duplicate_candidates"] == []

    # And a partial search when some issue records are malformed.
    class PartialClient(RecordingAsyncClient):
        async def get(self, url, headers=None, params=None):
            if url.endswith("/issues/1"):
                return FakeResponse({"title": "Crash", "body": "Body", "labels": []})
            if url.endswith("/issues"):
                return FakeResponse(
                    [{"number": 2, "title": "Valid", "body": "Ok"}, {"bad": "entry"}]
                )
            return FakeResponse([])

    monkeypatch.setattr(main.httpx, "AsyncClient", PartialClient)
    install_fake_genai(monkeypatch, [fake_interaction()])
    partial_resp = api_client.post("/api/triage", json={"issue_number": 1})
    assert partial_resp.status_code == 200
    assert partial_resp.json()["duplicate_search"]["status"] == "partial"
