"""Plain dataclasses returned by interfaces.py (other modules never see ORM rows)."""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import datetime


@dataclass(frozen=True)
class ConnectionView:
    provider: str  # GOOGLE_LOGIN | GOOGLE_DRIVE | GITHUB
    status: str  # CONNECTED | REAUTH_REQUIRED | ERROR | NOT_CONNECTED
    account_label: str | None = None
    scopes: tuple[str, ...] = ()
    connected_at: datetime | None = None
    last_checked_at: datetime | None = None
    error_code: str | None = None

    @property
    def connected(self) -> bool:
        return self.status == "CONNECTED"


@dataclass(frozen=True)
class AccountView:
    id: uuid.UUID
    email: str
    role: str
    active: bool
    created_at: datetime
    last_login_at: datetime | None
    has_password: bool
    google_login_linked: bool


@dataclass(frozen=True)
class AccountPageView:
    items: list[AccountView] = field(default_factory=list)
    next_cursor: str | None = None


@dataclass(frozen=True)
class ConnectionSummary:
    """Active users per connection status for one provider (A11 health, no external call)."""

    provider: str
    connected: int
    reauth_required: int
    error: int
    not_connected: int
