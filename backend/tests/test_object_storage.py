import hashlib
import io
from pathlib import Path
from unittest.mock import patch

import pytest
from bson.binary import Binary
from fastapi.testclient import TestClient

from storage_service import ObjectStorageService, StorageConfig, is_sensitive_key_or_path, validate_upload_bytes


class InMemoryS3Client:
    """Thread-safe in-memory S3-compatible mock for testing boto3 calls without network."""

    def __init__(self):
        self.objects = {}  # (Bucket, Key) -> dict

    def put_object(self, **kwargs):
        assert "ACL" not in kwargs, "Public ACLs must never be set on private bucket uploads"
        bucket = kwargs["Bucket"]
        key = kwargs["Key"]
        body = kwargs["Body"]
        if hasattr(body, "read"):
            body = body.read()
        self.objects[(bucket, key)] = {
            "Body": body,
            "ContentType": kwargs.get("ContentType", "application/octet-stream"),
            "Metadata": kwargs.get("Metadata", {}),
            "ETag": f'"{hashlib.md5(body).hexdigest()}"',
            "ContentLength": len(body),
        }
        return {"ETag": self.objects[(bucket, key)]["ETag"]}

    def head_object(self, Bucket: str, Key: str):
        from botocore.exceptions import ClientError

        item = self.objects.get((Bucket, Key))
        if not item:
            raise ClientError({"Error": {"Code": "NoSuchKey", "Message": "Not Found"}}, "HeadObject")
        return {
            "ContentLength": item["ContentLength"],
            "ContentType": item["ContentType"],
            "ETag": item["ETag"],
            "Metadata": item["Metadata"],
        }

    def get_object(self, Bucket: str, Key: str):
        from botocore.exceptions import ClientError

        item = self.objects.get((Bucket, Key))
        if not item:
            raise ClientError({"Error": {"Code": "NoSuchKey", "Message": "Not Found"}}, "GetObject")
        return {
            "Body": io.BytesIO(item["Body"]),
            "ContentType": item["ContentType"],
            "ContentLength": item["ContentLength"],
        }

    def delete_object(self, Bucket: str, Key: str):
        self.objects.pop((Bucket, Key), None)
        return {}

    def generate_presigned_url(self, ClientMethod: str, Params: dict, ExpiresIn: int):
        assert ClientMethod == "get_object"
        disp = Params.get("ResponseContentDisposition", "inline")
        return f"https://private-r2.example.invalid/{Params['Bucket']}/{Params['Key']}?X-Amz-Expires={ExpiresIn}&disp={disp[:10]}&X-Amz-Signature=demo"


class FakeCollection:
    def __init__(self, rows=None):
        self.rows = list(rows or [])

    def find_one(self, query, projection=None):
        for r in self.rows:
            if "$or" in query:
                for clause in query["$or"]:
                    if all(r.get(k) == v for k, v in clause.items() if not isinstance(v, dict)):
                        return dict(r)
            elif all(r.get(k) == v for k, v in query.items()):
                return dict(r)
        return None


class FakeSyncDb:
    def __init__(self, app_storage_rows):
        self.app_storage = FakeCollection(app_storage_rows)


def _s3_cfg(provider="r2") -> StorageConfig:
    return StorageConfig(
        backend_mode="s3",
        configured_mode="s3",
        provider=provider,
        endpoint_url="https://demo.r2.cloudflarestorage.com",
        region="auto",
        bucket="tdsc-private-test",
        access_key_id="test_access_key",
        secret_access_key="test_secret_key",
        key_prefix="prod",
        force_path_style=False,
        signed_url_ttl=300,
        sensitive_url_ttl=90,
        sse_mode="AES256",
    )


def test_env_provider_configuration(monkeypatch):
    monkeypatch.setenv("OBJECT_STORAGE_BACKEND", "auto")
    monkeypatch.setenv("OBJECT_STORAGE_PROVIDER", "b2")
    monkeypatch.setenv("OBJECT_STORAGE_BUCKET", "b2-private-bucket")
    monkeypatch.setenv("OBJECT_STORAGE_ACCESS_KEY_ID", "key123")
    monkeypatch.setenv("OBJECT_STORAGE_SECRET_ACCESS_KEY", "sec123")
    monkeypatch.setenv("OBJECT_STORAGE_REGION", "us-west-004")

    cfg = StorageConfig.from_env()
    assert cfg.backend_mode == "s3"
    assert cfg.provider == "b2"
    assert cfg.bucket == "b2-private-bucket"
    assert cfg.region == "us-west-004"


def test_supported_file_types_and_rejected_executables():
    for fname in ["aadhaar.pdf", "boq_sheet.xlsx", "legacy.xls", "agreement.docx", "selfie.jpg", "scan.png"]:
        safe, ext = validate_upload_bytes(fname, b"hello", 10 * 1024 * 1024)
        assert safe == fname
        assert ext.startswith(".")

    from fastapi import HTTPException
    with pytest.raises(HTTPException) as exc:
        validate_upload_bytes("malware.exe", b"MZ...", 10 * 1024 * 1024)
    assert exc.value.status_code == 400


def test_s3_upload_presigned_urls_fallback_and_delete(tmp_path):
    svc = ObjectStorageService(tmp_path / "uploads", tmp_path, cfg=_s3_cfg("r2"))
    mock_s3 = InMemoryS3Client()
    svc._s3_client = mock_s3
    svc._client_sig = ("test",)
    svc._get_s3_client = lambda: mock_s3

    # Upload PDF & Excel to S3
    pdf_bytes = b"%PDF-1.4 fake aadhaar content"
    key = svc.build_key("customer_docs", "cus_123", "ADHAR.pdf", item_id="cdoc_abc")
    meta = svc.put_bytes(
        key,
        pdf_bytes,
        "application/pdf",
        owner_type="customer",
        owner_id="cus_123",
        original_filename="ADHAR.pdf",
        uploaded_by="TDSC-USR-000001",
    )

    assert meta["storage_provider"] == "r2"
    assert meta["storage_bucket"] == "tdsc-private-test"
    assert meta["storage_key"] == key
    assert meta["file_size"] == len(pdf_bytes)
    assert meta["sensitivity"] == "sensitive_kyc"
    assert meta["checksum_sha256"] == hashlib.sha256(pdf_bytes).hexdigest()

    # Sensitive Aadhaar/PAN document gets shorter 90s TTL signed URL
    signed_url, ttl = svc.generate_presigned_get_url(key, "ADHAR.pdf", "application/pdf", disposition="inline", verify_exists=True)
    assert ttl == 90
    assert "X-Amz-Expires=90" in signed_url
    assert "X-Amz-Signature=" in signed_url

    # Standard document gets 300s TTL signed URL with attachment download
    xlsx_key = svc.build_key("documents", "fld_1", "SOR_2026.xlsx", item_id="dfl_999")
    svc.put_bytes(xlsx_key, b"PK\x03\x04excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", owner_type="doc_folder", owner_id="fld_1")
    doc_url, doc_ttl = svc.generate_presigned_get_url(xlsx_key, "SOR_2026.xlsx", disposition="attachment", verify_exists=True)
    assert doc_ttl == 300
    assert "disp=attachment" in doc_url

    # Legacy fallback reads untouched app_storage record when object is not yet in S3
    legacy_path = "uploads/customer_docs/cus_old/cdoc_001_PAN.pdf"
    legacy_bytes = b"%PDF-1.4 legacy pan binary"
    fake_db = FakeSyncDb([{"path": legacy_path, "doc_id": "cdoc_001", "filename": "PAN.pdf", "data": Binary(legacy_bytes), "content_type": "application/pdf"}])
    loaded, ct = svc.get_bytes_with_fallback(legacy_path, sync_db=fake_db, doc_id="cdoc_001", filename="PAN.pdf")
    assert loaded == legacy_bytes
    assert ct == "application/pdf"

    # Delete removes S3 object while leaving app_storage untouched
    assert svc.delete_object(key) is True
    assert svc.head_s3_object(key) is None
    assert len(fake_db.app_storage.rows) == 1


def test_sensitive_path_detection():
    assert is_sensitive_key_or_path("prod/customer_docs/cus_1/cdoc_1_ADHAR.pdf") is True
    assert is_sensitive_key_or_path("prod/user_docs/usr_1/udoc_1_PAN.pdf") is True
    assert is_sensitive_key_or_path("prod/documents/fld_cpwd/Form_7.pdf") is False


def test_api_files_rbac_and_storage_status_hides_secrets(monkeypatch):
    # Ensure server module routes reject unauthenticated / unauthorized Aadhaar/PAN reads and never expose secrets
    import server

    mock_s3 = InMemoryS3Client()
    test_cfg = _s3_cfg("r2")
    monkeypatch.setattr(server.storage_service, "_cfg_override", test_cfg)
    monkeypatch.setattr(server.storage_service, "_get_s3_client", lambda: mock_s3)

    # Upload sensitive PAN doc into mock S3
    pan_key = "prod/customer_docs/cus_999/cdoc_secret_PAN.pdf"
    server.storage_service.put_bytes(pan_key, b"%PDF-1.4 pan", "application/pdf", owner_type="customer", owner_id="cus_999")

    # Mock server.db directly (Motor creates fresh Collection wrappers per attribute lookup)
    sessions = {
        "tok_emp": {"session_token": "tok_emp", "user_id": "usr_emp"},
        "tok_adm": {"session_token": "tok_adm", "user_id": "usr_adm"},
    }
    users = {
        "usr_emp": {"user_id": "usr_emp", "name": "Emp", "email": "emp@test", "role": "employee", "customer_id": None},
        "usr_adm": {"user_id": "usr_adm", "name": "Admin", "email": "adm@test", "role": "admin", "customer_id": None},
    }

    class FakeAsyncColl:
        def __init__(self, data_map=None, key_field=None):
            self.data_map = data_map or {}
            self.key_field = key_field

        async def find_one(self, q, proj=None):
            if self.key_field and self.key_field in q:
                return self.data_map.get(q[self.key_field])
            return None

        async def insert_one(self, *args, **kwargs):
            return None

        async def count_documents(self, *args, **kwargs):
            return 594

    class FakeAsyncDb:
        def __init__(self):
            self.user_sessions = FakeAsyncColl(sessions, "session_token")
            self.users = FakeAsyncColl(users, "user_id")
            self.roles = FakeAsyncColl()
            self.role_permissions = FakeAsyncColl()
            self.audit_logs = FakeAsyncColl()
            self.app_storage = FakeAsyncColl()
            self.user_activity_logs = FakeAsyncColl()

    monkeypatch.setattr(server, "db", FakeAsyncDb())

    client = TestClient(server.app, raise_server_exceptions=False)

    # 1. Unauthenticated access rejected
    r_unauth = client.get(f"/api/files/{pan_key}")
    assert r_unauth.status_code == 401

    # 2. Non-owner employee blocked from Aadhaar/PAN/customer_docs with 403
    r_emp = client.get(f"/api/files/{pan_key}?token=tok_emp")
    assert r_emp.status_code == 403

    # 3. Admin gets time-limited 90s signed URL JSON cleanly
    r_adm_json = client.get(f"/api/files/{pan_key}?token=tok_adm&format=json")
    assert r_adm_json.status_code == 200
    body = r_adm_json.json()
    assert body["expires_in"] == 90
    assert "X-Amz-Signature=" in body["url"]

    # 4. Admin direct GET redirects (307) to private signed URL with Cache-Control: no-store, private
    r_adm_redir = client.get(f"/api/files/{pan_key}?token=tok_adm", follow_redirects=False)
    assert r_adm_redir.status_code == 307
    assert "private-r2.example.invalid" in r_adm_redir.headers["location"]
    assert "no-store" in r_adm_redir.headers["cache-control"]

    # 5. Admin storage telemetry never exposes access keys
    r_status = client.get("/api/system/storage-status", headers={"Authorization": "Bearer tok_adm"})
    assert r_status.status_code == 200
    st = r_status.json()
    assert st["backend_mode"] == "s3"
    assert st["provider"] == "r2"
    assert st["legacy_app_storage_count"] == 594
    assert "test_secret_key" not in str(st)
    assert "test_access_key" not in str(st)
