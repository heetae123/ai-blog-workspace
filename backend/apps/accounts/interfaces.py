"""Public A10 contract for other modules (C10-AUTH, MODULE_CONTRACTS 12.4).

Other modules import only from here: never the models or services of apps.accounts.
"""

from __future__ import annotations

from apps.accounts.connections import (
    connection_status,
    get_access_token,
    report_connection_result,
)
from apps.accounts.dto import AccountPageView, AccountView, ConnectionView
from apps.accounts.providers import ProviderKey
from apps.accounts.users import list_users, update_user

__all__ = [
    "AccountPageView",
    "AccountView",
    "ConnectionView",
    "ProviderKey",
    "connection_status",
    "get_access_token",
    "list_users",
    "report_connection_result",
    "update_user",
]
