"""TOTP enrollment, encryption, QR codes, and backup-code helpers.

The active and pending secrets are stored as Fernet ciphertext. Keeping the
pending secret in its own column lets a new enrollment replace an old pending
value without changing the active MFA state until the code is verified.
"""

import hashlib
import os
import secrets

import pyotp
import qrcode
from cryptography.fernet import Fernet, InvalidToken
from qrcode.image.svg import SvgPathImage


UNCONFIGURED_DETAIL = "Two-factor authentication is not configured on this server."


class MFAConfigError(Exception):
    """The server key is missing/invalid, or stored ciphertext cannot be opened."""


def get_fernet() -> Fernet:
    key = os.environ.get("MFA_ENCRYPTION_KEY", "")
    if not key:
        raise MFAConfigError("MFA_ENCRYPTION_KEY is not set")
    try:
        return Fernet(key.encode("ascii"))
    except (ValueError, TypeError, UnicodeEncodeError) as exc:
        raise MFAConfigError("MFA_ENCRYPTION_KEY is not a valid Fernet key") from exc


def mfa_available() -> bool:
    try:
        get_fernet()
        return True
    except MFAConfigError:
        return False


def encrypt_secret(secret: str) -> str:
    return get_fernet().encrypt(secret.encode("utf-8")).decode("ascii")


def decrypt_secret(encrypted: str) -> str:
    try:
        return get_fernet().decrypt(encrypted.encode("ascii")).decode("utf-8")
    except InvalidToken as exc:
        # A rotated key cannot open old ciphertext; never fall back to plaintext.
        raise MFAConfigError("Stored MFA secret cannot be decrypted") from exc


def new_totp_secret() -> str:
    return pyotp.random_base32()


def provisioning_uri(secret: str, username: str) -> str:
    return pyotp.TOTP(secret).provisioning_uri(name=username, issuer_name="Bible Companion")


def qr_svg(uri: str) -> str:
    image = qrcode.make(uri, image_factory=SvgPathImage)
    value = image.to_string()
    return value.decode("utf-8") if isinstance(value, bytes) else value


def verify_totp(secret: str, code: str) -> bool:
    return pyotp.TOTP(secret).verify(code, valid_window=1)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def hash_backup_code(code: str) -> str:
    return hashlib.sha256(code.strip().lower().encode("utf-8")).hexdigest()


def generate_backup_codes() -> tuple[list[str], list[str]]:
    codes = []
    for _ in range(10):
        value = secrets.token_hex(4)
        codes.append(f"{value[:4]}-{value[4:]}")
    return codes, [hash_backup_code(code) for code in codes]
