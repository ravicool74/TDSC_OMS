"""
Unified S3-Compatible Private Object Storage Service for TDSC OMS.

Supports Cloudflare R2, AWS S3, Backblaze B2, DigitalOcean Spaces, MinIO, and
a safe local-disk + read-only MongoDB app_storage legacy fallback when cloud
credentials are not yet configured.

Security invariants:
- Buckets remain strictly PRIVATE (no public ACLs).
- Cloud credentials remain strictly on the backend.
- Aadhaar, PAN, KYC and user documents receive short-lived signed URLs (default 90s)
  and require explicit authentication + role/owner authorization.
- Legacy MongoDB `app_storage` records are NEVER modified or deleted here.
"""

from __future__ import annotations

import hashlib
import logging
import mimetypes
import os
import re
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, Optional, Tuple

import boto3
from botocore.config import Config as BotoConfig
from botocore.exceptions import ClientError
from fastapi import HTTPException

logger = logging.getLogger(__name__)

# Allowed document, spreadsheet, image and audio categories
DEFAULT_ALLOWED_EXTENSIONS = {
    # PDFs
    ".pdf",
    # Excel / Spreadsheets
    ".xls",
    ".xlsx",
    ".csv",
    # Word Documents
    ".doc",
    ".docx",
    # Images
    ".jpg",
    ".jpeg",
    ".png",
    ".webp",
    # Audio call recordings
    ".mp3",
    ".wav",
    ".m4a",
    ".aac",
    ".ogg",
}

SENSITIVE_PATH_MARKERS = ("customer_docs/", "user_docs/", "aadhaar", "adhar", "pan_", "/pan.")


def _clean_env(name: str, default: str = "") -> str:
    val = os.environ.get(name, default)
    cleaned = re.sub(r"[\x00-\x1f\x7f]", "", str(val or "")).strip()
    if (len(cleaned) >= 2) and ((cleaned[0] == '"' and cleaned[-1] == '"') or (cleaned[0] == "'" and cleaned[-1] == "'")):
        cleaned = cleaned[1:-1].strip()
    if cleaned.startswith(":-"):
        cleaned = cleaned[2:].strip()
    return cleaned


def sanitize_filename(filename: Optional[str], fallback: str = "file.bin") -> str:
    raw = (filename or fallback).strip()
    base = raw.rsplit("/", 1)[-1].rsplit("\\", 1)[-1]
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", base).strip("._")
    if not cleaned:
        return fallback
    return cleaned[:160]


def guess_content_type(filename: Optional[str], provided: Optional[str] = None) -> str:
    if provided and provided != "application/octet-stream":
        return provided
    guessed, _ = mimetypes.guess_type(filename or "")
    return guessed or provided or "application/octet-stream"


def is_sensitive_key_or_path(path: str) -> bool:
    low = (path or "").replace("\\", "/").lower()
    return any(m in low for m in SENSITIVE_PATH_MARKERS)


def validate_upload_bytes(
    filename: Optional[str],
    data: bytes,
    max_bytes: int,
    allowed_extensions: Optional[Iterable[str]] = None,
) -> Tuple[str, str]:
    if not data:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")
    if len(data) > max_bytes:
        limit_mb = round(max_bytes / (1024 * 1024), 1)
        raise HTTPException(
            status_code=400,
            detail=f"File exceeds maximum allowed size of {limit_mb} MB",
        )
    safe_name = sanitize_filename(filename)
    ext = os.path.splitext(safe_name)[1].lower()
    allowed = set(allowed_extensions or DEFAULT_ALLOWED_EXTENSIONS)
    if ext not in allowed:
        raise HTTPException(
            status_code=400,
            detail=f"File extension '{ext or 'none'}' is not allowed. Supported: {', '.join(sorted(allowed))}",
        )
    return safe_name, ext


@dataclass
class StorageConfig:
    backend_mode: str         # s3 | local_dev
    configured_mode: str      # auto | s3 | local_dev
    provider: str             # r2 | aws_s3 | b2 | minio | spaces | local_dev
    endpoint_url: Optional[str]
    region: str
    bucket: str
    access_key_id: str
    secret_access_key: str
    key_prefix: str
    force_path_style: bool
    signed_url_ttl: int
    sensitive_url_ttl: int
    sse_mode: Optional[str]

    @classmethod
    def from_env(cls) -> "StorageConfig":
        configured_mode = _clean_env("OBJECT_STORAGE_BACKEND", "auto").lower()
        provider = _clean_env("OBJECT_STORAGE_PROVIDER", "r2").lower()
        endpoint_url = _clean_env("OBJECT_STORAGE_ENDPOINT_URL") or None
        if endpoint_url and ".r2.cloudflarestorage.com/" in endpoint_url:
            # Strip accidental /<bucket> suffix if user copied bucket-level R2 S3 API URL
            from urllib.parse import urlparse
            u = urlparse(endpoint_url)
            if u.scheme and u.netloc:
                endpoint_url = f"{u.scheme}://{u.netloc}"
        region = _clean_env("OBJECT_STORAGE_REGION", "auto" if provider == "r2" else "ap-south-1")
        bucket = _clean_env("OBJECT_STORAGE_BUCKET")
        access_key_id = _clean_env("OBJECT_STORAGE_ACCESS_KEY_ID")
        secret_access_key = _clean_env("OBJECT_STORAGE_SECRET_ACCESS_KEY")
        key_prefix = _clean_env("OBJECT_STORAGE_KEY_PREFIX", "prod").strip("/")
        force_path = _clean_env("OBJECT_STORAGE_FORCE_PATH_STYLE", "false").lower() in ("1", "true", "yes")
        signed_ttl = max(30, int(_clean_env("OBJECT_STORAGE_SIGNED_URL_TTL", "300") or "300"))
        sensitive_ttl = max(30, int(_clean_env("OBJECT_STORAGE_SENSITIVE_URL_TTL", "90") or "90"))
        sse_mode = _clean_env("OBJECT_STORAGE_SSE") or None

        has_s3_creds = bool(bucket and access_key_id and secret_access_key)
        if configured_mode == "s3":
            if not has_s3_creds:
                logger.error(
                    "OBJECT_STORAGE_BACKEND=s3 requested but OBJECT_STORAGE_BUCKET/ACCESS_KEY_ID/SECRET_ACCESS_KEY are missing"
                )
            backend_mode = "s3" if has_s3_creds else "local_dev"
        elif configured_mode == "local_dev":
            backend_mode = "local_dev"
        else:
            backend_mode = "s3" if has_s3_creds else "local_dev"

        return cls(
            backend_mode=backend_mode,
            configured_mode=configured_mode,
            provider=provider if backend_mode == "s3" else "local_dev",
            endpoint_url=endpoint_url,
            region=region,
            bucket=bucket,
            access_key_id=access_key_id,
            secret_access_key=secret_access_key,
            key_prefix=key_prefix,
            force_path_style=force_path or provider == "minio",
            signed_url_ttl=signed_ttl,
            sensitive_url_ttl=sensitive_ttl,
            sse_mode=sse_mode,
        )


class ObjectStorageService:
    def __init__(self, local_dir: Path, root_dir: Optional[Path] = None, cfg: Optional[StorageConfig] = None):
        self.local_dir = local_dir.resolve()
        self.local_dir.mkdir(parents=True, exist_ok=True)
        self.root_dir = (root_dir or local_dir.parent).resolve()
        self._cfg_override = cfg
        self._s3_client = None
        self._client_sig: Optional[Tuple[Any, ...]] = None

    @property
    def cfg(self) -> StorageConfig:
        if self._cfg_override is not None:
            return self._cfg_override
        return StorageConfig.from_env()

    @property
    def is_s3_enabled(self) -> bool:
        return self.cfg.backend_mode == "s3"

    def _get_s3_client(self):
        cfg = self.cfg
        if cfg.backend_mode != "s3":
            return None
        sig = (
            cfg.endpoint_url,
            cfg.region,
            cfg.access_key_id,
            cfg.secret_access_key,
            cfg.force_path_style,
        )
        if self._s3_client is None or self._client_sig != sig:
            addressing = "path" if cfg.force_path_style else "virtual"
            boto_cfg = BotoConfig(
                signature_version="s3v4",
                s3={"addressing_style": addressing},
                retries={"max_attempts": 3, "mode": "standard"},
            )
            kwargs: Dict[str, Any] = {
                "service_name": "s3",
                "region_name": cfg.region,
                "aws_access_key_id": cfg.access_key_id,
                "aws_secret_access_key": cfg.secret_access_key,
                "config": boto_cfg,
            }
            if cfg.endpoint_url:
                kwargs["endpoint_url"] = cfg.endpoint_url
            self._s3_client = boto3.client(**kwargs)
            self._client_sig = sig
        return self._s3_client

    def build_key(self, category: str, owner_id: str, filename: str, item_id: Optional[str] = None) -> str:
        safe_name = sanitize_filename(filename)
        cat = re.sub(r"[^a-zA-Z0-9_/-]", "_", category.strip("/"))
        oid = re.sub(r"[^a-zA-Z0-9_.-]", "_", (owner_id or "shared").strip("/"))
        prefix = f"{item_id}_" if item_id else f"{uuid.uuid4().hex[:10]}_"
        rel = f"{cat}/{oid}/{prefix}{safe_name}"
        kp = self.cfg.key_prefix
        return f"{kp}/{rel}" if kp else rel

    def legacy_path_to_key(self, legacy_path: str) -> str:
        norm = (legacy_path or "").replace("\\", "/").lstrip("/")
        if norm.startswith("triveni-business-manager/"):
            norm = norm[len("triveni-business-manager/") :]
        if norm.startswith("uploads/"):
            norm = norm[len("uploads/") :]
        kp = self.cfg.key_prefix
        if kp and not norm.startswith(f"{kp}/"):
            return f"{kp}/{norm}"
        return norm

    def put_bytes(
        self,
        storage_key: str,
        data: bytes,
        content_type: str,
        owner_type: str = "system",
        owner_id: str = "",
        original_filename: Optional[str] = None,
        uploaded_by: Optional[str] = None,
        sensitivity: Optional[str] = None,
    ) -> Dict[str, Any]:
        cfg = self.cfg
        norm_key = storage_key.replace("\\", "/").lstrip("/")
        sha256_hex = hashlib.sha256(data).hexdigest()
        fname = sanitize_filename(original_filename or norm_key.rsplit("/", 1)[-1])
        ct = guess_content_type(fname, content_type)
        sens = sensitivity or ("sensitive_kyc" if is_sensitive_key_or_path(norm_key) else "standard")

        if cfg.backend_mode == "s3":
            s3 = self._get_s3_client()
            put_kwargs: Dict[str, Any] = {
                "Bucket": cfg.bucket,
                "Key": norm_key,
                "Body": data,
                "ContentType": ct,
                "Metadata": {
                    "sha256": sha256_hex,
                    "owner-type": owner_type[:64],
                    "owner-id": str(owner_id)[:128],
                    "sensitivity": sens,
                },
            }
            if cfg.sse_mode:
                put_kwargs["ServerSideEncryption"] = cfg.sse_mode
            s3.put_object(**put_kwargs)
            bucket_name = cfg.bucket
            provider_name = cfg.provider
        else:
            # Local fallback stores ONLY on disk (never writes Binary/Base64 to MongoDB app_storage)
            target = (self.local_dir / norm_key).resolve()
            if not target.is_relative_to(self.local_dir):
                raise HTTPException(status_code=400, detail="Invalid storage path")
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            bucket_name = "local_disk_fallback"
            provider_name = "local_dev"

        return {
            "storage_provider": provider_name,
            "storage_bucket": bucket_name,
            "storage_key": norm_key,
            "original_filename": fname,
            "mime_type": ct,
            "file_size": len(data),
            "checksum_sha256": sha256_hex,
            "owner_type": owner_type,
            "owner_id": owner_id,
            "sensitivity": sens,
            "uploaded_by": uploaded_by,
            "uploaded_at": datetime.now(timezone.utc).isoformat(),
        }

    def head_s3_object(self, storage_key: str) -> Optional[Dict[str, Any]]:
        cfg = self.cfg
        if cfg.backend_mode != "s3":
            return None
        s3 = self._get_s3_client()
        try:
            resp = s3.head_object(Bucket=cfg.bucket, Key=storage_key.replace("\\", "/").lstrip("/"))
            return {
                "exists": True,
                "size": resp.get("ContentLength", 0),
                "content_type": resp.get("ContentType", "application/octet-stream"),
                "etag": (resp.get("ETag") or "").strip('"'),
                "metadata": resp.get("Metadata", {}),
            }
        except ClientError as exc:
            code = exc.response.get("Error", {}).get("Code", "")
            if code in ("404", "NoSuchKey", "NotFound"):
                return None
            raise

    def generate_presigned_get_url(
        self,
        storage_key: str,
        filename: Optional[str] = None,
        content_type: Optional[str] = None,
        disposition: str = "inline",
        sensitive: Optional[bool] = None,
        expires_in: Optional[int] = None,
        verify_exists: bool = False,
    ) -> Optional[Tuple[str, int]]:
        cfg = self.cfg
        if cfg.backend_mode != "s3":
            return None
        norm_key = storage_key.replace("\\", "/").lstrip("/")
        if verify_exists and not self.head_s3_object(norm_key):
            return None

        is_sens = is_sensitive_key_or_path(norm_key) if sensitive is None else sensitive
        ttl = expires_in or (cfg.sensitive_url_ttl if is_sens else cfg.signed_url_ttl)
        safe_fname = sanitize_filename(filename or norm_key.rsplit("/", 1)[-1])
        disp = "attachment" if disposition == "attachment" else "inline"

        params: Dict[str, Any] = {
            "Bucket": cfg.bucket,
            "Key": norm_key,
            "ResponseContentDisposition": f'{disp}; filename="{safe_fname}"',
        }
        if content_type:
            params["ResponseContentType"] = content_type

        s3 = self._get_s3_client()
        url = s3.generate_presigned_url(
            ClientMethod="get_object",
            Params=params,
            ExpiresIn=int(ttl),
        )
        return url, int(ttl)

    def _candidate_local_paths(self, path: str) -> Iterable[Path]:
        norm = (path or "").replace("\\", "/").lstrip("/")
        stripped = norm[len("uploads/") :] if norm.startswith("uploads/") else norm
        candidates = [
            (self.local_dir / norm).resolve(),
            (self.local_dir / stripped).resolve(),
            (self.root_dir / norm).resolve(),
        ]
        for cand in candidates:
            if cand.is_relative_to(self.local_dir) or cand.is_relative_to(self.root_dir):
                yield cand

    def get_bytes_with_fallback(
        self,
        path_or_key: str,
        sync_db: Any = None,
        doc_id: Optional[str] = None,
        filename: Optional[str] = None,
    ) -> Tuple[bytes, str]:
        norm = (path_or_key or "").replace("\\", "/").lstrip("/")

        # 1. Try S3 first (exact key, then normalized prefixed key)
        if self.cfg.backend_mode == "s3":
            s3 = self._get_s3_client()
            tried = []
            for cand_key in [norm, self.legacy_path_to_key(norm)]:
                if not cand_key or cand_key in tried:
                    continue
                tried.append(cand_key)
                try:
                    obj = s3.get_object(Bucket=self.cfg.bucket, Key=cand_key)
                    body = obj["Body"].read()
                    ct = obj.get("ContentType") or guess_content_type(cand_key)
                    return body, ct
                except ClientError as exc:
                    code = exc.response.get("Error", {}).get("Code", "")
                    if code not in ("404", "NoSuchKey", "NotFound"):
                        logger.warning("S3 get_object error for %s: %s", cand_key, exc)

        # 2. Try local storage disk
        for cand in self._candidate_local_paths(norm):
            if cand.exists() and cand.is_file():
                return cand.read_bytes(), guess_content_type(cand.name)

        # 3. Read-only fallback to legacy MongoDB app_storage (never mutates app_storage)
        if sync_db is not None:
            fname = (filename or norm.rsplit("/", 1)[-1]).strip()
            clean = norm[len("uploads/") :] if norm.startswith("uploads/") else norm
            or_clauses = [
                {"path": path_or_key},
                {"path": norm},
                {"path": clean},
                {"path": f"triveni-business-manager/{norm}"},
                {"path": f"triveni-business-manager/{clean}"},
            ]
            if doc_id:
                or_clauses.append({"doc_id": doc_id})
            if fname:
                or_clauses.append({"filename": fname})
                or_clauses.append({"path": {"$regex": re.escape(fname) + "$"}})

            rec = sync_db.app_storage.find_one({"$or": or_clauses})
            if rec and rec.get("data"):
                raw_bytes = bytes(rec["data"])
                ct = rec.get("content_type") or guess_content_type(fname)
                return raw_bytes, ct

        raise HTTPException(status_code=404, detail="File not found")

    def delete_object(self, storage_key_or_path: Optional[str]) -> bool:
        """Delete an object from S3 and local disk cache. NEVER deletes app_storage rows."""
        if not storage_key_or_path:
            return False
        norm = storage_key_or_path.replace("\\", "/").lstrip("/")
        deleted = False

        if self.cfg.backend_mode == "s3":
            s3 = self._get_s3_client()
            for cand_key in {norm, self.legacy_path_to_key(norm)}:
                if not cand_key:
                    continue
                try:
                    s3.delete_object(Bucket=self.cfg.bucket, Key=cand_key)
                    deleted = True
                except ClientError as exc:
                    logger.warning("S3 delete_object failed for %s: %s", cand_key, exc)

        for cand in self._candidate_local_paths(norm):
            try:
                if cand.exists() and cand.is_file():
                    cand.unlink()
                    deleted = True
            except Exception:
                pass

        return deleted

    def status_summary(self) -> Dict[str, Any]:
        """Return safe non-secret storage telemetry (never returns keys/secrets)."""
        from urllib.parse import urlparse
        cfg = self.cfg
        return {
            "backend_mode": cfg.backend_mode,
            "configured_mode": cfg.configured_mode,
            "provider": cfg.provider,
            "bucket": cfg.bucket or "(not configured)",
            "region": cfg.region,
            "endpoint_configured": bool(cfg.endpoint_url),
            "endpoint_host": urlparse(cfg.endpoint_url).netloc if cfg.endpoint_url else None,
            "key_prefix": cfg.key_prefix,
            "signed_url_ttl_seconds": cfg.signed_url_ttl,
            "sensitive_url_ttl_seconds": cfg.sensitive_url_ttl,
            "credentials_present": bool(cfg.access_key_id and cfg.secret_access_key),
            "access_key_len": len(cfg.access_key_id),
            "secret_key_len": len(cfg.secret_access_key),
        }
