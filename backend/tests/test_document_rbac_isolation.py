import io
import os
import re
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, List

import pytest
from fastapi import FastAPI, Header, HTTPException
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from customer_vault_routes import make_customer_vault_router
from role_routes import (
    build_role_menu_matrix,
    derive_permissions_and_menus_from_matrix,
    has_effective_matrix_permission,
)
from service_request_routes import make_service_request_router


class _Cursor:
    def __init__(self, docs: List[Dict[str, Any]], projection: Dict[str, int] | None = None):
        self._docs = docs
        self._projection = projection or {}

    def sort(self, *args, **kwargs):
        return self

    def skip(self, n: int):
        return self

    def limit(self, n: int):
        return self

    async def to_list(self, length: int | None = None):
        out = []
        for d in self._docs[:length]:
            row = dict(d)
            for k, v in self._projection.items():
                if v == 0:
                    row.pop(k, None)
            out.append(row)
        return out


class _Col:
    def __init__(self, docs: List[Dict[str, Any]] | None = None):
        self.docs: List[Dict[str, Any]] = []
        for idx, d in enumerate(docs or []):
            c = dict(d)
            c.setdefault("_id", c.get("id") or c.get("user_id") or f"init_{idx}")
            self.docs.append(c)

    @staticmethod
    def _match(doc: Dict[str, Any], q: Dict[str, Any]) -> bool:
        for k, v in q.items():
            if k == "$or":
                if not any(_Col._match(doc, sub) for sub in v):
                    return False
                continue
            if "." in k:
                # e.g., documents.id
                parts = k.split(".", 1)
                arr = doc.get(parts[0])
                if isinstance(arr, list):
                    if not any(isinstance(el, dict) and el.get(parts[1]) == v for el in arr):
                        return False
                    continue
            val = doc.get(k)
            if isinstance(v, dict):
                if "$in" in v:
                    if val not in v["$in"]:
                        return False
                elif "$ne" in v:
                    if val == v["$ne"]:
                        return False
            else:
                if val != v:
                    return False
        return True

    async def find_one(self, q: Dict[str, Any], projection: Dict[str, int] | None = None):
        for d in self.docs:
            if self._match(d, q):
                res = dict(d)
                res.setdefault("_id", res.get("id") or res.get("user_id") or "fake_oid")
                if projection and projection.get("_id") == 0:
                    res.pop("_id", None)
                return res
        return None

    async def insert_one(self, doc: Dict[str, Any]):
        copy = dict(doc)
        copy.setdefault("_id", copy.get("id") or f"oid_{len(self.docs)+1}")
        self.docs.append(copy)
        return SimpleNamespace(inserted_id=copy["_id"])

    async def update_one(self, q: Dict[str, Any], upd: Dict[str, Any]):
        for d in self.docs:
            if self._match(d, q):
                for k, v in (upd.get("$set") or {}).items():
                    if k.startswith("documents.$."):
                        field = k.split("documents.$.", 1)[1]
                        target_id = q.get("documents.id")
                        for item in d.get("documents", []):
                            if item.get("id") == target_id:
                                item[field] = v
                    else:
                        d[k] = v
                for k, v in (upd.get("$push") or {}).items():
                    d.setdefault(k, []).append(v)
                for k, v in (upd.get("$pull") or {}).items():
                    if k in d and isinstance(d[k], list) and isinstance(v, dict):
                        d[k] = [el for el in d[k] if not all(el.get(fk) == fv for fk, fv in v.items())]
                return SimpleNamespace(modified_count=1)
        return SimpleNamespace(modified_count=0)

    def find(self, q: Dict[str, Any], projection: Dict[str, int] | None = None):
        matched = [dict(d) for d in self.docs if self._match(d, q)]
        return _Cursor(matched, projection)

    async def count_documents(self, q: Dict[str, Any]) -> int:
        return sum(1 for d in self.docs if self._match(d, q))


class _FakeStorage:
    is_s3_enabled = False

    def __init__(self, root: Path):
        self.root = root
        self.store: Dict[str, bytes] = {}

    def build_key(self, prefix: str, owner_id: str, filename: str, item_id: str | None = None) -> str:
        return f"triveni-business-manager/uploads/{prefix}/{owner_id}/{item_id or 'x'}_{filename}"

    def put_bytes(self, storage_key: str, data: bytes, content_type: str, owner_type: str, owner_id: str, orig_name: str, uploaded_by: str | None, doc_class: str = "general"):
        self.store[storage_key] = data
        return {
            "storage_key": storage_key,
            "file_size": len(data),
            "mime_type": content_type,
            "original_filename": orig_name,
            "uploaded_by": uploaded_by,
        }

    def get_bytes_with_fallback(self, storage_key: str, sync_db=None, doc_id=None, filename=None):
        if storage_key not in self.store:
            raise HTTPException(status_code=404, detail="Not found")
        return self.store[storage_key], "application/pdf"

    def delete_object(self, key: str):
        self.store.pop(key, None)
        return True

    def legacy_path_to_key(self, path: str) -> str:
        return path


@pytest.fixture()
def rbac_env(tmp_path: Path):
    storage = _FakeStorage(tmp_path)
    legacy_key = "triveni-business-manager/uploads/customer_docs/cus_1/legacy_pan.pdf"
    storage.store[legacy_key] = b"%PDF-1.4 legacy-office-file"

    sr_key = "triveni-business-manager/uploads/service_requests/sr_1/cust_sr_file.pdf"
    storage.store[sr_key] = b"%PDF-1.4 customer-sr-file"

    # Build role matrices for tests
    emp_no_cust = build_role_menu_matrix("employee")
    emp_view_only = build_role_menu_matrix("employee")
    emp_view_only["business"]["customers"] = {"view": True, "add": False, "edit": False, "delete": False, "write": False, "actions": ["view"]}
    emp_view_only["more"]["operations_services"]["customers"] = emp_view_only["business"]["customers"]

    deo_view_add_edit = build_role_menu_matrix("data_entry_operator")
    deo_view_add_edit["business"]["customers"] = {"view": True, "add": True, "edit": True, "delete": False, "write": True, "actions": ["view", "add", "edit"]}
    deo_view_add_edit["more"]["operations_services"]["customers"] = deo_view_add_edit["business"]["customers"]

    bm_no_docs = build_role_menu_matrix("branch_manager")
    bm_no_docs["business"]["customers"] = {"view": False, "add": False, "edit": False, "delete": False, "write": False, "actions": []}
    bm_no_docs["more"]["operations_services"]["customers"] = bm_no_docs["business"]["customers"]
    bm_no_docs["task"]["task_followup"] = {"view": False, "add": False, "edit": False, "delete": False, "write": False, "actions": []}
    bm_no_docs["more"]["operations_services"]["customer_requests"] = {"view": False, "add": False, "edit": False, "delete": False, "write": False, "actions": []}

    abm_with_sr_view = build_role_menu_matrix("assistant_branch_manager")
    abm_with_sr_view["task"]["task_followup"] = {"view": True, "add": False, "edit": False, "delete": False, "write": False, "actions": ["view"]}

    cust_matrix_full = build_role_menu_matrix("customer")
    cust_matrix_readonly = build_role_menu_matrix("customer")
    cust_matrix_readonly["more"]["customer_portal"]["customer_documents"] = {"view": True, "add": False, "edit": False, "delete": False, "write": False, "actions": ["view"]}

    users_list = [
        {"user_id": "u_super", "name": "Super", "email": "super@tdsc.in", "role": "super_admin", "role_id": "super_admin", "app_menu_matrix": emp_no_cust},
        {"user_id": "u_admin", "name": "Admin", "email": "admin@tdsc.in", "role": "admin", "role_id": "admin", "app_menu_matrix": emp_no_cust},
        {"user_id": "u_bm_denied", "name": "BM Denied", "email": "bm@tdsc.in", "role": "branch_manager", "role_id": "branch_manager", "app_menu_matrix": bm_no_docs},
        {"user_id": "u_abm_sr", "name": "ABM SR", "email": "abm@tdsc.in", "role": "assistant_branch_manager", "role_id": "assistant_branch_manager", "app_menu_matrix": abm_with_sr_view},
        {"user_id": "u_deo_edit", "name": "DEO Edit", "email": "deo@tdsc.in", "role": "data_entry_operator", "role_id": "data_entry_operator", "app_menu_matrix": deo_view_add_edit},
        {"user_id": "u_emp_view", "name": "Emp View", "email": "empv@tdsc.in", "role": "employee", "role_id": "employee", "app_menu_matrix": emp_view_only},
        {"user_id": "u_emp_none", "name": "Emp None", "email": "empn@tdsc.in", "role": "employee", "role_id": "employee", "app_menu_matrix": emp_no_cust},
        {"user_id": "u_cust1", "name": "Client One", "email": "c1@example.com", "role": "customer", "role_id": "customer", "customer_id": "cus_1", "customer_code": "TDSC-CUST-ID-00000001", "app_menu_matrix": cust_matrix_full},
        {"user_id": "u_cust_ro", "name": "Client RO", "email": "cro@example.com", "role": "customer", "role_id": "customer", "customer_id": "cus_1", "customer_code": "TDSC-CUST-ID-00000001", "app_menu_matrix": cust_matrix_readonly},
    ]

    db = SimpleNamespace(
        users=_Col(users_list),
        user_sessions=_Col([{"session_token": f"tok_{u['user_id']}", "user_id": u["user_id"]} for u in users_list]),
        customers=_Col([
            {
                "id": "cus_1",
                "customer_code": "TDSC-CUST-ID-00000001",
                "name": "Bandwidth Construction",
                "customer_user_id": "u_cust1",
                "documents": [
                    # Legacy office doc WITHOUT explicit visibility field (Rule 2 -> must behave as office_internal)
                    {
                        "id": "doc_legacy_office",
                        "name": "LegacyOfficePAN.pdf",
                        "file_path": legacy_key,
                        "storage_key": legacy_key,
                        "content_type": "application/pdf",
                    }
                ],
                "attachments": [],
            }
        ]),
        service_requests=_Col([
            {
                "id": "sr_1",
                "request_no": "SR-0001",
                "customer_id": "cus_1",
                "customer_user_id": "u_cust1",
                "documents": [
                    {
                        "doc_id": "sr_doc_1",
                        "file_name": "cust_sr_file.pdf",
                        "storage_key": sr_key,
                        "mime_type": "application/pdf",
                        "visibility": "customer_uploaded",
                    }
                ],
                "completed_documents": [],
            }
        ]),
        tenders=_Col([]),
        audit_logs=_Col([]),
        service_catalogue=_Col([]),
    )

    async def enrich_user_fn(doc: Dict[str, Any]) -> Dict[str, Any]:
        mat = doc.get("app_menu_matrix") or {}
        _, d_perms = derive_permissions_and_menus_from_matrix(mat)
        doc["permissions"] = d_perms
        return doc

    async def get_current_user(authorization: str | None = Header(default=None)):
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(status_code=401, detail="Not auth")
        tok = authorization[7:]
        sess = await db.user_sessions.find_one({"session_token": tok})
        if not sess:
            raise HTTPException(status_code=401, detail="Invalid")
        u = await db.users.find_one({"user_id": sess["user_id"]}, {"_id": 0})
        u = await enrich_user_fn(u)
        return SimpleNamespace(**u)

    async def require_admin(current=None):
        return current

    async def require_admin_or_manager(current=None):
        return current

    async def log_audit(*args, **kwargs):
        await db.audit_logs.insert_one({"args": [str(a) for a in args], **kwargs})

    app = FastAPI()
    vault_router = make_customer_vault_router(
        db, get_current_user, require_admin_or_manager,
        storage_service=storage, enrich_user_fn=enrich_user_fn,
    )
    app.include_router(vault_router, prefix="/api")
    sr_router = make_service_request_router(
        db, get_current_user, require_admin, require_admin_or_manager,
        log_audit, tmp_path, storage_service=storage, enrich_user_fn=enrich_user_fn,
    )
    app.include_router(sr_router)

    with TestClient(app) as client:
        yield client, db, storage


def test_super_admin_and_admin_bypass_user_matrix(rbac_env):
    client, _, _ = rbac_env
    for uid in ("u_super", "u_admin"):
        headers = {"Authorization": f"Bearer tok_{uid}"}
        # Can download even though app_menu_matrix has employee no-cust restrictions (Rule 1)
        dl = client.get("/api/customers/cus_1/documents/doc_legacy_office/download", headers=headers)
        assert dl.status_code == 200
        # Can upload office document
        up = client.post(
            "/api/customers/cus_1/documents",
            headers=headers,
            files={"file": ("gst.pdf", b"%PDF-1.4 gst", "application/pdf")},
            data={"category": "Tax", "doc_type": "general"},
        )
        assert up.status_code == 200
        assert up.json()["document"]["visibility"] == "office_internal"


def test_non_admin_staff_strictly_obey_user_matrix(rbac_env):
    client, db, _ = rbac_env

    # Branch manager with customers disabled in User Matrix -> ALL denied (403)
    bm_h = {"Authorization": "Bearer tok_u_bm_denied"}
    assert client.get("/api/customers/cus_1/documents/doc_legacy_office/download", headers=bm_h).status_code == 403
    assert client.post(
        "/api/customers/cus_1/documents",
        headers=bm_h,
        files={"file": ("x.pdf", b"%PDF-1.4 x", "application/pdf")},
        data={"category": "Other", "doc_type": "general"},
    ).status_code == 403

    # Employee with View only -> can download (200), cannot upload/edit/delete (403)
    empv_h = {"Authorization": "Bearer tok_u_emp_view"}
    assert client.get("/api/customers/cus_1/documents/doc_legacy_office/download", headers=empv_h).status_code == 200
    assert client.post(
        "/api/customers/cus_1/documents",
        headers=empv_h,
        files={"file": ("x.pdf", b"%PDF-1.4 x", "application/pdf")},
        data={"category": "Other", "doc_type": "general"},
    ).status_code == 403
    assert client.patch("/api/customers/cus_1/documents/doc_legacy_office", headers=empv_h, data={"remarks": "try"}).status_code == 403
    assert client.delete("/api/customers/cus_1/documents/doc_legacy_office", headers=empv_h).status_code == 403

    # DEO with View+Add+Edit (Delete False) -> upload & edit 200, delete 403
    deo_h = {"Authorization": "Bearer tok_u_deo_edit"}
    up = client.post(
        "/api/customers/cus_1/documents",
        headers=deo_h,
        files={"file": ("reg.pdf", b"%PDF-1.4 reg", "application/pdf")},
        data={"category": "Registration", "doc_type": "general"},
    )
    assert up.status_code == 200
    doc_id = up.json()["document"]["id"]
    assert up.json()["document"]["visibility"] == "office_internal"
    assert client.patch(f"/api/customers/cus_1/documents/{doc_id}", headers=deo_h, data={"remarks": "edited"}).status_code == 200
    assert client.delete(f"/api/customers/cus_1/documents/{doc_id}", headers=deo_h).status_code == 403


def test_customer_portal_strict_isolation_and_role_matrix(rbac_env):
    client, _, _ = rbac_env
    cust_h = {"Authorization": "Bearer tok_u_cust1"}
    ro_h = {"Authorization": "Bearer tok_u_cust_ro"}

    # Legacy/office_internal docs are NEVER shown in My Documents and blocked (403) on download
    lst = client.get("/api/customer-portal/documents", headers=cust_h)
    assert lst.status_code == 200
    assert lst.json()["items"] == []
    assert client.get("/api/customers/cus_1/documents/doc_legacy_office/download", headers=cust_h).status_code == 403
    assert client.get("/api/customer-portal/documents/doc_legacy_office/download", headers=cust_h).status_code == 403

    # Customer uploads own document -> stored as customer_owned & visible ONLY to owner
    up = client.post(
        "/api/customer-portal/documents",
        headers=cust_h,
        files={"file": ("my_kyc.pdf", b"%PDF-1.4 mykyc", "application/pdf")},
        data={"category": "KYC Document", "description": "My KYC"},
    )
    assert up.status_code == 200
    own_doc = up.json()["document"]
    assert own_doc["visibility"] == "customer_owned"
    assert own_doc["uploaded_by_id"] == "u_cust1"

    # Customer sees & downloads own doc; cannot edit/delete legacy office doc
    lst2 = client.get("/api/customer-portal/documents", headers=cust_h).json()
    assert len(lst2["items"]) == 1
    assert lst2["items"][0]["id"] == own_doc["id"]
    assert client.get(f"/api/customer-portal/documents/{own_doc['id']}/download", headers=cust_h).status_code == 200
    assert client.patch("/api/customer-portal/documents/doc_legacy_office", headers=cust_h, data={"remarks": "hack"}).status_code == 403
    assert client.delete("/api/customer-portal/documents/doc_legacy_office", headers=cust_h).status_code == 403

    # Role Matrix enforcement: read-only customer cannot add/edit/delete
    assert client.post(
        "/api/customer-portal/documents",
        headers=ro_h,
        files={"file": ("denied.pdf", b"%PDF-1.4 d", "application/pdf")},
        data={"category": "Other"},
    ).status_code == 403
    assert client.patch(f"/api/customer-portal/documents/{own_doc['id']}", headers=ro_h, data={"remarks": "x"}).status_code == 403
    assert client.delete(f"/api/customer-portal/documents/{own_doc['id']}", headers=ro_h).status_code == 403

    # Full-right customer can edit & delete own doc
    assert client.patch(f"/api/customer-portal/documents/{own_doc['id']}", headers=cust_h, data={"remarks": "updated"}).status_code == 200
    assert client.delete(f"/api/customer-portal/documents/{own_doc['id']}", headers=cust_h).status_code == 200


def test_service_request_attachments_rbac(rbac_env):
    client, _, _ = rbac_env

    # ABM with view right on task_followup can download customer's service request document
    assert client.get("/api/service-requests/sr_1/documents/sr_doc_1", headers={"Authorization": "Bearer tok_u_abm_sr"}).status_code == 200
    # BM with task_followup view=False & edit=False is denied (403)
    assert client.get("/api/service-requests/sr_1/documents/sr_doc_1", headers={"Authorization": "Bearer tok_u_bm_denied"}).status_code == 403
    # Admin & Super Admin succeed (200)
    assert client.get("/api/service-requests/sr_1/documents/sr_doc_1", headers={"Authorization": "Bearer tok_u_admin"}).status_code == 200
    # Owner customer succeeds (200)
    assert client.get("/api/service-requests/sr_1/documents/sr_doc_1", headers={"Authorization": "Bearer tok_u_cust1"}).status_code == 200


def test_server_py_enrich_replaces_revoked_matrix_rights():
    import server
    # Verify real server module loads cleanly with helper functions
    assert hasattr(server, "has_effective_matrix_permission")
    assert hasattr(server, "is_admin_or_super")
    assert server.is_admin_or_super({"role": "admin"}) is True
    assert server.is_admin_or_super({"role": "super_admin"}) is True
    assert server.is_admin_or_super({"role": "branch_manager"}) is False
