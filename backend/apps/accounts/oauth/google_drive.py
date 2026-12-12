"""Google Drive adapter: scope drive.file, offline access, separate consent from sign-in."""

from __future__ import annotations

from apps.accounts.oauth.base import ExternalIdentity, OAuthAdapterError, TokenSet
from apps.accounts.oauth.google_common import GoogleOAuthBase
from apps.accounts.oauth.http import HttpTransportError

ABOUT_URL = "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,permissionId)"


class GoogleDriveAdapter(GoogleOAuthBase):
    extra_auth_params = {"access_type": "offline", "prompt": "consent"}

    def identity(self, tokens: TokenSet, nonce: str | None) -> ExternalIdentity:
        try:
            result = self._http.request(
                "GET", ABOUT_URL, headers={"Authorization": f"Bearer {tokens.access_token}"}
            )
        except HttpTransportError as exc:
            raise OAuthAdapterError(detail="drive about unreachable") from exc
        user = result.body.get("user")
        if result.status != 200 or not isinstance(user, dict):
            # drive.file alone may not expose the profile; the connection still works.
            return ExternalIdentity(subject="", label="Google Drive")
        email = user.get("emailAddress")
        return ExternalIdentity(
            subject=str(user.get("permissionId", "")),
            label=email if isinstance(email, str) and email else "Google Drive",
        )
