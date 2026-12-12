import uuid
from typing import Any

from django.contrib.auth.models import AbstractUser
from django.db import models
from django.db.models.functions import Lower

from apps.accounts.managers import UserManager, normalize_email


class User(AbstractUser):
    class Role(models.TextChoices):
        ADMIN = "ADMIN", "ADMIN"
        USER = "USER", "USER"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    username = None  # type: ignore[assignment]
    email = models.EmailField(unique=True)
    role = models.CharField(max_length=10, choices=Role.choices, default=Role.USER)

    USERNAME_FIELD = "email"  # stubs declare it as ClassVar
    REQUIRED_FIELDS: list[str] = []  # type: ignore[misc]

    objects = UserManager()  # type: ignore[misc]

    class Meta:
        constraints = [
            # The field-level unique stays: Django's auth checks require USERNAME_FIELD to be
            # unique and a Lower() expression constraint does not count. This one adds the
            # case-insensitive guarantee on top (storage is lowercased anyway).
            models.UniqueConstraint(Lower("email"), name="accounts_user_email_ci_unique"),
            models.CheckConstraint(
                condition=models.Q(role__in=["ADMIN", "USER"]),
                name="accounts_user_role_valid",
            ),
        ]

    def clean(self) -> None:
        super().clean()
        self.email = normalize_email(self.email)

    def save(self, *args: Any, **kwargs: Any) -> None:
        self.email = normalize_email(self.email)
        super().save(*args, **kwargs)

    def __str__(self) -> str:
        return self.email


class UserPreferences(models.Model):
    """Account-wide UI preferences (A01-C05). Created lazily with the defaults below."""

    class Theme(models.TextChoices):
        SYSTEM = "system", "system"
        LIGHT = "light", "light"
        DARK = "dark", "dark"

    class Language(models.TextChoices):
        KO = "ko", "ko"
        EN = "en", "en"

    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name="preferences")
    theme = models.CharField(max_length=10, choices=Theme.choices, default=Theme.SYSTEM)
    language = models.CharField(max_length=5, choices=Language.choices, default=Language.KO)
    font_scale = models.FloatField(default=1.0)
    notifications = models.BooleanField(default=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=models.Q(font_scale__gte=0.8, font_scale__lte=1.5),
                name="accounts_pref_font_scale_range",
            ),
        ]


class ExternalConnection(models.Model):
    """One external credential (Drive, GitHub) or linked Google login identity per user.

    A missing row means NOT_CONNECTED. Tokens are Fernet ciphertext only (MODULE_CONTRACTS 12.4).
    """

    class Provider(models.TextChoices):
        GOOGLE_LOGIN = "GOOGLE_LOGIN", "GOOGLE_LOGIN"
        GOOGLE_DRIVE = "GOOGLE_DRIVE", "GOOGLE_DRIVE"
        GITHUB = "GITHUB", "GITHUB"

    class Status(models.TextChoices):
        CONNECTED = "CONNECTED", "CONNECTED"
        REAUTH_REQUIRED = "REAUTH_REQUIRED", "REAUTH_REQUIRED"
        ERROR = "ERROR", "ERROR"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="connections")
    provider = models.CharField(max_length=20, choices=Provider.choices)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.CONNECTED)
    subject = models.CharField(max_length=255, blank=True, default="")
    account_label = models.CharField(max_length=254, blank=True, default="")
    scopes = models.JSONField(default=list)
    access_token_enc = models.TextField(blank=True, default="")
    refresh_token_enc = models.TextField(blank=True, default="")
    expires_at = models.DateTimeField(null=True, blank=True)
    connected_at = models.DateTimeField()
    last_checked_at = models.DateTimeField(null=True, blank=True)
    error_code = models.CharField(max_length=80, null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["user", "provider"], name="accounts_conn_user_provider"
            ),
            models.UniqueConstraint(
                fields=["provider", "subject"],
                condition=~models.Q(subject=""),
                name="accounts_conn_provider_subject",
            ),
            models.CheckConstraint(
                condition=models.Q(provider__in=["GOOGLE_LOGIN", "GOOGLE_DRIVE", "GITHUB"]),
                name="accounts_conn_provider_valid",
            ),
            models.CheckConstraint(
                condition=models.Q(status__in=["CONNECTED", "REAUTH_REQUIRED", "ERROR"]),
                name="accounts_conn_status_valid",
            ),
        ]


class OAuthState(models.Model):
    """Single-use OAuth state. Only the SHA-256 of the state is stored (12.2)."""

    class Flow(models.TextChoices):
        LOGIN = "LOGIN", "LOGIN"
        LINK = "LINK", "LINK"
        CONNECT = "CONNECT", "CONNECT"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    state_hash = models.CharField(max_length=64, unique=True)
    provider = models.CharField(max_length=20, choices=ExternalConnection.Provider.choices)
    flow = models.CharField(max_length=10, choices=Flow.choices)
    user = models.ForeignKey(User, null=True, on_delete=models.CASCADE, related_name="+")
    session_key = models.CharField(max_length=64)
    code_verifier_enc = models.TextField()
    nonce = models.CharField(max_length=128, blank=True, default="")
    return_to = models.CharField(max_length=512)
    expires_at = models.DateTimeField(db_index=True)
    used_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)


class LoginFailure(models.Model):
    """One failed password check, kept in the DB so limits hold across processes (12.1)."""

    email = models.CharField(max_length=254)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [
            models.Index(fields=["email", "created_at"], name="accounts_lf_email_created"),
            models.Index(fields=["created_at"], name="accounts_lf_created"),
        ]
