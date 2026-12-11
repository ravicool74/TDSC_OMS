import os
import re
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, List

import pytest
from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from public_inquiries_routes import make_public_inquiries_router, reset_rate_limiter


class _FakeCursor:
    def __init__(self, docs: List[Dict[str, Any]], projection: Dict[str, int] | None = None):
        self._docs = docs
        self._projection = projection or {}
        self._skip = 0
        self._limit = None

    def sort(self, key_or_spec, direction=None):
        if isinstance(key_or_spec, list):
            for key, dir_val in reversed(key_or_spec):
                if key == "_id":
                    continue
                self._docs.sort(key=lambda d: str(d.get(key) or ""), reverse=(dir_val == -1))
        else:
            rev = direction == -1
            self._docs.sort(key=lambda d: str(d.get(key_or_spec) or ""), reverse=rev)
        return self

    def skip(self, n: int):
        self._skip = n
        return self

    def limit(self, n: int):
        self._limit = n
        return self

    async def to_list(self, length: int | None = None):
        end = None if self._limit is None else self._skip + self._limit
        sliced = self._docs[self._skip:end]
        out = []
        for d in sliced:
            item = dict(d)
            for k, v in self._projection.items():
                if v == 0:
                    item.pop(k, None)
            out.append(item)
        return out


class _FakeAggCursor:
    def __init__(self, rows: List[Dict[str, Any]]):
        self._rows = rows
        self._idx = 0

    def __aiter__(self):
        return self

    async def __anext__(self):
        if self._idx >= len(self._rows):
            raise StopAsyncIteration
        row = self._rows[self._idx]
        self._idx += 1
        return row


class _FakeCollection:
    def __init__(self, docs: List[Dict[str, Any]] | None = None):
        self.docs: List[Dict[str, Any]] = docs or []

    @staticmethod
    def _match(doc: Dict[str, Any], query: Dict[str, Any]) -> bool:
        for k, v in query.items():
            if k == "$or":
                if not any(_FakeCollection._match(doc, sub) for sub in v):
                    return False
                continue
            val = doc.get(k)
            if isinstance(v, dict):
                if "$regex" in v:
                    flags = re.IGNORECASE if "i" in v.get("$options", "") else 0
                    if not re.search(v["$regex"], str(val or ""), flags):
                        return False
                elif "$ne" in v:
                    if val == v["$ne"]:
                        return False
            else:
                if val != v:
                    return False
        return True

    async def insert_one(self, doc: Dict[str, Any]):
        self.docs.append(dict(doc))
        return SimpleNamespace(inserted_id=doc.get("id"))

    async def find_one(self, query: Dict[str, Any], projection: Dict[str, int] | None = None):
        for d in self.docs:
            if self._match(d, query):
                res = dict(d)
                if projection:
                    for k, v in projection.items():
                        if v == 0:
                            res.pop(k, None)
                return res
        return None

    async def update_one(self, query: Dict[str, Any], update: Dict[str, Any]):
        for d in self.docs:
            if self._match(d, query):
                for k, v in (update.get("$set") or {}).items():
                    d[k] = v
                for k, inc in (update.get("$inc") or {}).items():
                    d[k] = (d.get(k) or 0) + inc
                return SimpleNamespace(modified_count=1)
        return SimpleNamespace(modified_count=0)

    async def count_documents(self, query: Dict[str, Any]) -> int:
        return sum(1 for d in self.docs if self._match(d, query))

    def find(self, query: Dict[str, Any], projection: Dict[str, int] | None = None):
        matched = [dict(d) for d in self.docs if self._match(d, query)]
        return _FakeCursor(matched, projection)

    async def distinct(self, field: str):
        seen = []
        for d in self.docs:
            val = d.get(field)
            if val and val not in seen:
                seen.append(val)
        return seen

    def aggregate(self, pipeline: List[Dict[str, Any]]):
        counts: Dict[str, int] = {}
        for d in self.docs:
            st = d.get("status")
            counts[st] = counts.get(st, 0) + 1
        rows = [{"_id": k, "count": v} for k, v in counts.items()]
        return _FakeAggCursor(rows)


class _FakeCounters:
    def __init__(self):
        self._seq: Dict[str, int] = {}

    async def find_one_and_update(self, query: Dict[str, Any], update: Dict[str, Any], **kwargs):
        key = query["_id"]
        inc = (update.get("$inc") or {}).get("seq", 1)
        self._seq[key] = self._seq.get(key, 0) + inc
        return {"_id": key, "seq": self._seq[key]}


class _FakeDB:
    def __init__(self):
        self.public_inquiries = _FakeCollection()
        self.inquiry_chats = _FakeCollection()
        self.notifications = _FakeCollection()
        self.customers = _FakeCollection()
        self.counters = _FakeCounters()
        self.users = _FakeCollection(
            [
                {"user_id": "usr_admin", "name": "Admin User", "email": "admin@tdsc.in", "role": "admin", "status": "active"},
                {"user_id": "usr_staff1", "name": "Priya Sharma", "email": "priya@tdsc.in", "role": "employee", "status": "active"},
                {"user_id": "usr_cust1", "name": "Demo Client", "email": "client@example.com", "role": "customer", "status": "active"},
            ]
        )


@pytest.fixture()
def isolated_client():
    reset_rate_limiter()
    db = _FakeDB()
    audit_events = []

    async def get_current_user(authorization: str | None = Header(default=None)):
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(status_code=401, detail="Not authenticated")
        token = authorization[7:]
        mapping = {
            "admin-token": SimpleNamespace(user_id="usr_admin", email="admin@tdsc.in", name="Admin User", role="admin"),
            "staff-token": SimpleNamespace(user_id="usr_staff1", email="priya@tdsc.in", name="Priya Sharma", role="employee"),
            "customer-token": SimpleNamespace(user_id="usr_cust1", email="client@example.com", name="Demo Client", role="customer"),
        }
        user = mapping.get(token)
        if not user:
            raise HTTPException(status_code=401, detail="Invalid token")
        return user

    async def log_audit_entry(**kwargs):
        audit_events.append(kwargs)

    app = FastAPI()
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    router = make_public_inquiries_router(db, get_current_user, log_audit_entry)
    app.include_router(router, prefix="/api")

    with TestClient(app) as client:
        yield client, db, audit_events


def test_public_submit_validation_sanitization_and_cors(isolated_client):
    client, db, _ = isolated_client

    # CORS preflight from public landing page origin succeeds
    preflight = client.options(
        "/api/public/inquiries",
        headers={
            "Origin": "https://www.tdsc-public-site.in",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Content-Type",
        },
    )
    assert preflight.status_code == 200
    assert "access-control-allow-origin" in {k.lower() for k in preflight.headers.keys()}

    # Unauthenticated POST succeeds with 201 and sanitizes HTML
    res = client.post(
        "/api/public/inquiries",
        json={
            "service": "Digital Signature Certificates",
            "name": "<b>Ravi Kumar</b>",
            "phone": "+91 98765 43210",
            "email": "RAVI.KUMAR@Example.COM ",
            "firm": "<script>x()</script>Triveni Builders",
            "notes": "Need Class 3 DSC urgent",
        },
    )
    assert res.status_code == 201
    body = res.json()
    assert body["success"] is True
    assert body["inquiryId"].startswith("inq_")
    assert "message" in body

    stored = db.public_inquiries.docs[0]
    assert stored["name"] == "Ravi Kumar"
    assert stored["firm"] == "x()Triveni Builders"
    assert stored["email"] == "ravi.kumar@example.com"
    assert stored["status"] == "new"
    assert stored["source"] == "website"

    # Invalid email rejected
    bad_email = client.post(
        "/api/public/inquiries",
        json={"service": "ISO Certification", "name": "Test User", "phone": "9876543210", "email": "not-an-email"},
    )
    assert bad_email.status_code == 422

    # Invalid phone rejected
    bad_phone = client.post(
        "/api/public/inquiries",
        json={"service": "ISO Certification", "name": "Test User", "phone": "123", "email": "test@example.com"},
    )
    assert bad_phone.status_code == 422

    # Honeypot rejection
    bot_res = client.post(
        "/api/public/inquiries",
        json={
            "service": "ISO Certification",
            "name": "Bot User",
            "phone": "9876543210",
            "email": "bot@example.com",
            "website": "http://spam.example",
        },
    )
    assert bot_res.status_code == 400


def test_auth_protection_and_customer_rbac_rejection(isolated_client):
    client, _, _ = isolated_client

    # No auth -> 401
    assert client.get("/api/inquiries").status_code == 401
    assert client.get("/api/inquiries/summary").status_code == 401
    assert client.patch("/api/inquiries/inq_123", json={"status": "contacted"}).status_code == 401

    # Customer portal role -> 403
    cust_headers = {"Authorization": "Bearer customer-token"}
    assert client.get("/api/inquiries", headers=cust_headers).status_code == 403
    assert client.patch("/api/inquiries/inq_123", headers=cust_headers, json={"status": "contacted"}).status_code == 403
    assert client.post("/api/inquiries/inq_123/convert-to-client", headers=cust_headers).status_code == 403


def test_staff_listing_filters_patch_and_convert_to_client(isolated_client):
    client, db, audit_events = isolated_client
    staff_headers = {"Authorization": "Bearer staff-token"}

    # Seed 2 inquiries publicly
    r1 = client.post(
        "/api/public/inquiries",
        json={
            "service": "GST Registration and Return",
            "name": "Ananya Verma",
            "phone": "9123456789",
            "email": "ananya@vermaconsult.in",
            "firm": "Verma Infra Pvt Ltd",
            "notes": "New GST registration in Patna",
        },
    ).json()
    r2 = client.post(
        "/api/public/inquiries",
        json={
            "service": "GEM Portal Registration",
            "name": "Suresh Mehta",
            "phone": "9988776655",
            "email": "suresh@mehtacorp.in",
            "firm": "Mehta Traders",
        },
    ).json()

    # List & summary
    lst = client.get("/api/inquiries", headers=staff_headers)
    assert lst.status_code == 200
    data = lst.json()
    assert data["total"] == 2
    assert data["summary"]["total"] == 2
    assert data["summary"]["newCount"] == 2
    assert data["summary"]["inProgressCount"] == 0
    assert data["summary"]["convertedCount"] == 0

    # Search filter by firm
    search_res = client.get("/api/inquiries?search=Verma", headers=staff_headers).json()
    assert search_res["total"] == 1
    assert search_res["items"][0]["id"] == r1["inquiryId"]

    # PATCH status + assignedTo + follow_up_notes
    patch_res = client.patch(
        f"/api/inquiries/{r1['inquiryId']}",
        headers=staff_headers,
        json={
            "status": "in_progress",
            "assignedTo": "usr_staff1",
            "follow_up_notes": "Spoke on call, docs requested",
        },
    )
    assert patch_res.status_code == 200
    patched_inq = patch_res.json()["inquiry"]
    assert patched_inq["status"] == "in_progress"
    assert patched_inq["assignedTo"] == "usr_staff1"
    assert patched_inq["assignedToName"] == "Priya Sharma"
    assert patched_inq["follow_up_notes"] == "Spoke on call, docs requested"
    assert len(audit_events) >= 1

    # Summary reflects 1 new + 1 in_progress
    sum_res = client.get("/api/inquiries/summary", headers=staff_headers).json()
    assert sum_res["newCount"] == 1
    assert sum_res["inProgressCount"] == 1

    # Convert second inquiry to client
    conv_res = client.post(f"/api/inquiries/{r2['inquiryId']}/convert-to-client", headers=staff_headers)
    assert conv_res.status_code == 200
    conv_body = conv_res.json()
    assert conv_body["success"] is True
    assert conv_body["customer"]["customer_code"] == "TDSC-CUST-ID-00000001"
    assert conv_body["inquiry"]["status"] == "converted"
    assert conv_body["inquiry"]["converted_customer_id"] == conv_body["customer"]["id"]
    assert len(db.customers.docs) == 1

    # Staff assignable directory accessible by regular employee (and rejected for customer)
    staff_list_res = client.get("/api/inquiries/staff", headers=staff_headers)
    assert staff_list_res.status_code == 200
    staff_ids = [u["user_id"] for u in staff_list_res.json()]
    assert "usr_admin" in staff_ids
    assert "usr_staff1" in staff_ids
    assert "usr_cust1" not in staff_ids

    # Filter assigned_to=me
    mine_res = client.get("/api/inquiries?assigned_to=me", headers=staff_headers).json()
    assert mine_res["total"] == 1
    assert mine_res["items"][0]["id"] == r1["inquiryId"]

    # Chat thread: employee posts message, admin posts reply, both + system logs visible
    admin_headers = {"Authorization": "Bearer admin-token"}
    msg1 = client.post(
        f"/api/inquiries/{r1['inquiryId']}/chat",
        headers=staff_headers,
        json={"message": "Called client, PAN card received."},
    )
    assert msg1.status_code == 201
    msg2 = client.post(
        f"/api/inquiries/{r1['inquiryId']}/chat",
        headers=admin_headers,
        json={"message": "Approved, proceed with GST filing."},
    )
    assert msg2.status_code == 201

    chat_thread = client.get(f"/api/inquiries/{r1['inquiryId']}/chat", headers=admin_headers).json()
    assert len(chat_thread) >= 3  # includes system assignment/status entry + 2 user chats
    assert any(m["sender_name"] == "Priya Sharma" and "PAN card received" in m["message"] for m in chat_thread)
    assert any(m["sender_name"] == "Admin User" and "Approved" in m["message"] for m in chat_thread)


def test_rate_limiter_enforced(isolated_client, monkeypatch):
    client, _, _ = isolated_client
    monkeypatch.setenv("PUBLIC_INQUIRY_RATE_LIMIT", "2")
    monkeypatch.setenv("PUBLIC_INQUIRY_RATE_WINDOW_SEC", "600")
    reset_rate_limiter()

    payload = {
        "service": "ISO Certification",
        "name": "Rate Test",
        "phone": "9876500001",
        "email": "rate@example.com",
    }
    assert client.post("/api/public/inquiries", json=payload).status_code == 201
    assert client.post("/api/public/inquiries", json=payload).status_code == 201
    third = client.post("/api/public/inquiries", json=payload)
    assert third.status_code == 429


def test_server_app_wires_public_inquiries_routes_and_auth():
    import server

    openapi_paths = set((server.app.openapi().get("paths") or {}).keys())
    assert "/api/public/inquiries" in openapi_paths
    assert "/api/inquiries" in openapi_paths
    assert "/api/inquiries/summary" in openapi_paths
    assert "/api/inquiries/staff" in openapi_paths
    assert "/api/inquiries/{inquiry_id}" in openapi_paths
    assert "/api/inquiries/{inquiry_id}/chat" in openapi_paths
    assert "/api/inquiries/{inquiry_id}/convert-to-client" in openapi_paths

    with TestClient(server.app) as client:
        assert client.get("/api/inquiries").status_code == 401
        assert client.patch("/api/inquiries/inq_fake", json={"status": "contacted"}).status_code == 401
        bad_post = client.post(
            "/api/public/inquiries",
            json={"service": "ISO Certification", "name": "Smoke Test", "phone": "123", "email": "bad"},
        )
        assert bad_post.status_code == 422
        preflight = client.options(
            "/api/public/inquiries",
            headers={"Origin": "https://tdsc.in", "Access-Control-Request-Method": "POST"},
        )
        assert preflight.status_code == 200
