"""CLI app adapter for the unified Apps domain."""

from nanobot.apps.cli.service import (
    CliAppError,
    CliAppsRuntimeConfig,
)

from nanobot.apps.cli.research import ResearchCliAppManager as CliAppManager

__all__ = [
    "CliAppError",
    "CliAppManager",
    "CliAppsRuntimeConfig",
]
