"""TriagePilot backend test configuration.

Tests use deterministic fake credentials and never load the project's .env file.
"""
import os
import sys
from pathlib import Path

import pytest

BASE_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BASE_DIR))

# Prevent main.py from reading backend/.env during test collection.
import dotenv

dotenv.load_dotenv = lambda *args, **kwargs: False

# Override any developer credentials with safe test values.
os.environ["GITHUB_REPO"] = "test-owner/test-repo"
os.environ["GITHUB_TOKEN"] = "ghp_" + ("a" * 36)
os.environ["GEMINI_API_KEY"] = "test-gemini-key"
os.environ.pop("GEMINI_MODEL", None)
os.environ.pop("GEMINI_BACKUP_API_KEY", None)
os.environ.pop("GEMINI_BACKUP_MODEL", None)


@pytest.fixture(autouse=True)
def reset_security_state():
    """Keep rate limits, replay protection, and provider state isolated."""
    import main as app_main

    app_main._rate_limiter.reset()
    app_main._approval_replay_guard.reset()
    app_main._provider_health.reset()
    yield
    app_main._rate_limiter.reset()
    app_main._approval_replay_guard.reset()
    app_main._provider_health.reset()
