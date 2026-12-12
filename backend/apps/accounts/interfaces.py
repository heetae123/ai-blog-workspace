"""Public A10 contract for other modules (C10-AUTH, MODULE_CONTRACTS 12.4).

Other modules import only from here: never the models or services of apps.accounts.
"""

from __future__ import annotations

from apps.accounts.connections import (
    connection_status,
    connection_summary,
    get_access_token,
    report_connection_result,
)
from apps.accounts.dto import AccountPageView, AccountView, ConnectionSummary, ConnectionView
from apps.accounts.providers import ProviderKey
from apps.accounts.users import get_user, is_admin, list_admin_ids, list_users, update_user

__all__ = [
    "AccountPageView",
    "AccountView",
    "ConnectionSummary",
    "ConnectionView",
    "ProviderKey",
    "connection_status",
    "connection_summary",
    "get_access_token",
    "get_user",
    "is_admin",
    "list_admin_ids",
    "list_users",
    "report_connection_result",
    "update_user",
]
