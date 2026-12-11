import os
import re
import time
import uuid
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field, field_validator
from pymongo import ReturnDocument

INQUIRY_STATUSES = ("new", "contacted", "in_progress", "converted", "closed")

PUBLIC_SERVICES = [
    "Digital Signature Certificates",
    "ISO Certification",
    "Pollution Certification",
    "E-tender Registration",
    "Online/Offline Registration",
    "GST Registration and Return",
    "EPFO Registration and Return",
    "ESIC Registration and Return",
    "New Company Creation",
    "GEM Portal Registration",
    "General Service Inquiry",
    "Start New Registration",
]

EMAIL_REGEX = re.compile(r"^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$")
HTML_TAG_REGEX = re.compile(r"<[^>]+>")
CTRL_CHAR_REGEX = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")

# In-memory sliding-window rate limiter per client IP
_rate_limit_buckets: Dict[str, List[float]] = defaultdict(list)


def reset_rate_limiter() -> None:
    """Clear in-memory rate-limit counters (primarily used in tests)."""
    _rate_limit_buckets.clear()


def _sanitize_text(val: Optional[str], max_len: int = 500) -> str:
    if val is None:
        return ""
    cleaned = HTML_TAG_REGEX.sub("", str(val))
    cleaned = CTRL_CHAR_REGEX.sub("", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned[:max_len]


def _sanitize_multiline(val: Optional[str], max_len: int = 2000) -> str:
    if val is None:
        return ""
    cleaned = HTML_TAG_REGEX.sub("", str(val))
    cleaned = CTRL_CHAR_REGEX.sub("", cleaned)
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in cleaned.splitlines()]
    return "\n".join(lines).strip()[:max_len]


def _normalize_phone(val: str) -> str:
    cleaned = _sanitize_text(val, max_len=30)
    digits = re.sub(r"\D", "", cleaned)
    if len(digits) < 7 or len(digits) > 15:
        raise ValueError("Please provide a valid phone / WhatsApp number (7 to 15 digits)")
    return cleaned


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _new_inquiry_id() -> str:
    return f"inq_{uuid.uuid4().hex[:12]}"


def _serialize_doc(doc: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(doc)
    out.pop("_id", None)
    for k in ("createdAt", "updatedAt", "lastChatAt"):
        v = out.get(k)
        if isinstance(v, datetime):
            if v.tzinfo is None:
                v = v.replace(tzinfo=timezone.utc)
            out[k] = v.isoformat()
    return out


def _get_client_ip(request: Request) -> str:
    xff = request.headers.get("x-forwarded-for") or request.headers.get("X-Forwarded-For")
    if xff:
        first_ip = xff.split(",")[0].strip()
        if first_ip:
            return first_ip
    xri = request.headers.get("x-real-ip") or request.headers.get("X-Real-IP")
    if xri:
        return xri.strip()
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


def _check_rate_limit(client_ip: str) -> None:
    max_requests = int(os.environ.get("PUBLIC_INQUIRY_RATE_LIMIT", "15"))
    window_sec = int(os.environ.get("PUBLIC_INQUIRY_RATE_WINDOW_SEC", "600"))
    if max_requests <= 0 or window_sec <= 0:
        return
    now = time.monotonic()
    cutoff = now - window_sec
    recent = [ts for ts in _rate_limit_buckets.get(client_ip, []) if ts > cutoff]
    if len(recent) >= max_requests:
        _rate_limit_buckets[client_ip] = recent
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many inquiries submitted from this address. Please wait a few minutes and try again.",
        )
    recent.append(now)
    _rate_limit_buckets[client_ip] = recent


def _require_staff(current: Any) -> Any:
    role = (getattr(current, "role", None) or "").lower()
    if not role or role == "customer":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Staff or Administrator authorization required",
        )
    return current


class PublicInquiryCreate(BaseModel):
    service: str = Field(..., min_length=2, max_length=200)
    name: str = Field(..., min_length=2, max_length=120)
    phone: str = Field(..., min_length=7, max_length=30)
    email: str = Field(..., min_length=5, max_length=180)
    firm: Optional[str] = Field(default=None, max_length=200)
    notes: Optional[str] = Field(default=None, max_length=2000)
    source: Optional[str] = Field(default="website", max_length=60)
    website: Optional[str] = Field(default=None, max_length=200)  # Optional honeypot field

    @field_validator("service", "name")
    @classmethod
    def validate_required_text(cls, v: str) -> str:
        cleaned = _sanitize_text(v, max_len=200)
        if len(cleaned) < 2:
            raise ValueError("Field must contain at least 2 valid characters")
        return cleaned

    @field_validator("phone")
    @classmethod
    def validate_phone(cls, v: str) -> str:
        return _normalize_phone(v)

    @field_validator("email")
    @classmethod
    def validate_email(cls, v: str) -> str:
        cleaned = _sanitize_text(v, max_len=180).lower()
        if not EMAIL_REGEX.match(cleaned):
            raise ValueError("Please provide a valid email address")
        return cleaned

    @field_validator("firm")
    @classmethod
    def sanitize_firm(cls, v: Optional[str]) -> Optional[str]:
        cleaned = _sanitize_text(v, max_len=200)
        return cleaned or None

    @field_validator("notes")
    @classmethod
    def sanitize_notes(cls, v: Optional[str]) -> Optional[str]:
        cleaned = _sanitize_multiline(v, max_len=2000)
        return cleaned or None

    @field_validator("source")
    @classmethod
    def sanitize_source(cls, v: Optional[str]) -> str:
        cleaned = _sanitize_text(v, max_len=60)
        return cleaned or "website"


class InquiryUpdatePayload(BaseModel):
    status: Optional[str] = None
    assignedTo: Optional[str] = None
    follow_up_notes: Optional[str] = None
    notes: Optional[str] = None

    @field_validator("status")
    @classmethod
    def validate_status(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        norm = _sanitize_text(v, max_len=30).lower()
        if norm not in INQUIRY_STATUSES:
            raise ValueError(f"Invalid status. Allowed values: {', '.join(INQUIRY_STATUSES)}")
        return norm


class InquiryChatMessageCreate(BaseModel):
    message: str = Field(..., min_length=1, max_length=2000)

    @field_validator("message")
    @classmethod
    def sanitize_msg(cls, v: str) -> str:
        cleaned = _sanitize_multiline(v, max_len=2000)
        if not cleaned:
            raise ValueError("Message cannot be empty")
        return cleaned


def make_public_inquiries_router(
    db: Any,
    get_current_user: Callable[..., Any],
    log_audit_entry: Callable[..., Any],
    customer_model_cls: Optional[Any] = None,
    duplicate_customer_finder: Optional[Callable[..., Any]] = None,
    customer_account_ensurer: Optional[Callable[..., Any]] = None,
) -> APIRouter:
    """Create router for Public Website Inquiries (public submit + staff OMS management)."""
    router = APIRouter(tags=["Public Inquiries"])

    @router.post("/public/inquiries", status_code=status.HTTP_201_CREATED)
    async def submit_public_inquiry(payload: PublicInquiryCreate, request: Request):
        # Basic honeypot check: bots often populate hidden 'website' fields
        if payload.website and payload.website.strip():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid form submission",
            )

        client_ip = _get_client_ip(request)
        _check_rate_limit(client_ip)

        now = _now_utc()
        inquiry_id = _new_inquiry_id()
        doc: Dict[str, Any] = {
            "id": inquiry_id,
            "service": payload.service,
            "name": payload.name,
            "phone": payload.phone,
            "email": payload.email,
            "firm": payload.firm or "",
            "notes": payload.notes or "",
            "follow_up_notes": "",
            "status": "new",
            "assignedTo": None,
            "assignedToName": None,
            "source": payload.source or "website",
            "converted_customer_id": None,
            "converted_customer_code": None,
            "chatCount": 0,
            "lastChatAt": None,
            "lastChatBy": None,
            "lastChatPreview": None,
            "client_ip": client_ip,
            "createdAt": now,
            "updatedAt": now,
        }
        await db.public_inquiries.insert_one(dict(doc))

        # Notify admins/managers about new website lead if notifications collection exists
        try:
            await db.notifications.insert_one({
                "id": f"notif_{uuid.uuid4().hex[:12]}",
                "recipient_id": "admin",
                "title": f"New Public Inquiry: {payload.service}",
                "message": f"{payload.name} ({payload.phone}) submitted a website enquiry.",
                "notif_type": "public_inquiry",
                "link": "/inquiries",
                "is_read": False,
                "created_at": now,
            })
        except Exception:
            pass

        return {
            "success": True,
            "inquiryId": inquiry_id,
            "message": "Thank you! Your inquiry has been received and our team will contact you shortly.",
        }

    async def _compute_summary(current_user_id: Optional[str] = None) -> Dict[str, int]:
        pipeline = [
            {"$group": {"_id": "$status", "count": {"$sum": 1}}},
        ]
        counts: Dict[str, int] = defaultdict(int)
        async for row in db.public_inquiries.aggregate(pipeline):
            st = (row.get("_id") or "new").lower()
            counts[st] += int(row.get("count") or 0)

        total = sum(counts.values())
        new_count = counts["new"]
        contacted_count = counts["contacted"]
        active_in_progress = counts["in_progress"]
        in_progress_combined = contacted_count + active_in_progress
        converted_count = counts["converted"]
        closed_count = counts["closed"]
        my_assigned_count = (
            await db.public_inquiries.count_documents({"assignedTo": current_user_id})
            if current_user_id
            else 0
        )
        unassigned_count = await db.public_inquiries.count_documents({"assignedTo": None})
        return {
            "total": total,
            "newCount": new_count,
            "contactedCount": contacted_count,
            "inProgressOnlyCount": active_in_progress,
            "inProgressCount": in_progress_combined,
            "convertedCount": converted_count,
            "closedCount": closed_count,
            "myAssignedCount": my_assigned_count,
            "unassignedCount": unassigned_count,
        }

    @router.get("/inquiries/summary")
    async def get_inquiries_summary(current: Any = Depends(get_current_user)):
        _require_staff(current)
        return await _compute_summary(getattr(current, "user_id", None))

    @router.get("/inquiries/staff")
    async def list_inquiry_assignable_staff(current: Any = Depends(get_current_user)):
        """Return active staff users available for Public Inquiry assignment & oversight."""
        _require_staff(current)
        users = await db.users.find(
            {"role": {"$ne": "customer"}},
            {
                "_id": 0,
                "user_id": 1,
                "name": 1,
                "email": 1,
                "role": 1,
                "designation": 1,
                "department": 1,
                "status": 1,
            },
        ).to_list(length=500)
        active = [
            u
            for u in users
            if (u.get("status") or "active").lower() == "active" and u.get("user_id")
        ]
        active.sort(key=lambda u: (u.get("name") or u.get("email") or "").lower())
        return active

    @router.get("/inquiries")
    async def list_inquiries(
        status_filter: Optional[str] = Query(default=None, alias="status"),
        service: Optional[str] = Query(default=None),
        assigned_to: Optional[str] = Query(default=None),
        search: Optional[str] = Query(default=None),
        page: int = Query(default=1, ge=1),
        limit: int = Query(default=25, ge=1, le=100),
        current: Any = Depends(get_current_user),
    ):
        _require_staff(current)
        current_uid = getattr(current, "user_id", None)

        query: Dict[str, Any] = {}
        if status_filter and status_filter.lower() != "all":
            norm_status = status_filter.strip().lower()
            if norm_status not in INQUIRY_STATUSES:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Invalid status filter: {status_filter}",
                )
            query["status"] = norm_status

        if service and service.lower() != "all":
            query["service"] = {"$regex": f"^{re.escape(service.strip())}$", "$options": "i"}

        if assigned_to and assigned_to.lower() != "all":
            if assigned_to.lower() == "me":
                query["assignedTo"] = current_uid
            elif assigned_to.lower() == "unassigned":
                query["assignedTo"] = None
            else:
                query["assignedTo"] = assigned_to.strip()

        if search and search.strip():
            rx = {"$regex": re.escape(search.strip()), "$options": "i"}
            query["$or"] = [
                {"name": rx},
                {"phone": rx},
                {"email": rx},
                {"firm": rx},
                {"service": rx},
                {"notes": rx},
                {"assignedToName": rx},
                {"id": rx},
            ]

        total_filtered = await db.public_inquiries.count_documents(query)
        skip = (page - 1) * limit
        cursor = (
            db.public_inquiries.find(query, {"_id": 0, "client_ip": 0})
            .sort([("createdAt", -1), ("_id", -1)])
            .skip(skip)
            .limit(limit)
        )
        raw_items = await cursor.to_list(length=limit)
        items = [_serialize_doc(d) for d in raw_items]
        summary = await _compute_summary(current_uid)

        # Gather distinct service names seen in DB merged with catalog services
        distinct_services = await db.public_inquiries.distinct("service")
        services_list = list(dict.fromkeys([s for s in PUBLIC_SERVICES] + [s for s in distinct_services if s]))

        return {
            "items": items,
            "total": total_filtered,
            "page": page,
            "limit": limit,
            "pages": max(1, (total_filtered + limit - 1) // limit),
            "summary": summary,
            "services": services_list,
        }

    @router.patch("/inquiries/{inquiry_id}")
    async def update_inquiry(
        inquiry_id: str,
        payload: InquiryUpdatePayload,
        current: Any = Depends(get_current_user),
    ):
        _require_staff(current)

        existing = await db.public_inquiries.find_one({"id": inquiry_id}, {"_id": 0})
        if not existing:
            raise HTTPException(status_code=404, detail="Inquiry not found")

        updates: Dict[str, Any] = {"updatedAt": _now_utc()}
        fields_set = payload.model_fields_set

        if "status" in fields_set and payload.status is not None:
            updates["status"] = payload.status

        if "assignedTo" in fields_set:
            if payload.assignedTo and payload.assignedTo.strip():
                staff_id = payload.assignedTo.strip()
                staff_doc = await db.users.find_one(
                    {"user_id": staff_id, "role": {"$ne": "customer"}},
                    {"_id": 0, "user_id": 1, "name": 1, "email": 1},
                )
                if not staff_doc:
                    raise HTTPException(status_code=404, detail="Assigned staff user not found")
                updates["assignedTo"] = staff_doc["user_id"]
                updates["assignedToName"] = staff_doc.get("name") or staff_doc.get("email")
            else:
                updates["assignedTo"] = None
                updates["assignedToName"] = None

        if "follow_up_notes" in fields_set:
            updates["follow_up_notes"] = _sanitize_multiline(payload.follow_up_notes, max_len=2000)

        if "notes" in fields_set:
            updates["notes"] = _sanitize_multiline(payload.notes, max_len=2000)

        await db.public_inquiries.update_one({"id": inquiry_id}, {"$set": updates})

        actor_id = getattr(current, "user_id", "") or ""
        actor_name = getattr(current, "name", None) or getattr(current, "email", "Staff")
        actor_role = getattr(current, "role", "staff")

        sys_events: List[str] = []
        if "assignedTo" in fields_set and updates.get("assignedTo") != existing.get("assignedTo"):
            if updates.get("assignedTo"):
                assignee_name = updates.get("assignedToName") or updates["assignedTo"]
                sys_events.append(f"{actor_name} assigned this enquiry to {assignee_name}")
                try:
                    await db.notifications.insert_one({
                        "id": f"notif_{uuid.uuid4().hex[:12]}",
                        "recipient_id": updates["assignedTo"],
                        "title": "Public Enquiry Assigned to You",
                        "message": f"{actor_name} assigned enquiry ({existing.get('service')} - {existing.get('name')}) to you.",
                        "notif_type": "public_inquiry",
                        "link": "/inquiries",
                        "is_read": False,
                        "created_at": _now_utc(),
                    })
                except Exception:
                    pass
            else:
                sys_events.append(f"{actor_name} cleared the staff assignment")

        if "status" in fields_set and updates.get("status") != existing.get("status"):
            sys_events.append(f"{actor_name} updated status to {str(updates['status']).replace('_', ' ').title()}")

        if sys_events:
            sys_now = _now_utc()
            sys_msg = " • ".join(sys_events)
            try:
                await db.inquiry_chats.insert_one({
                    "id": f"ichat_{uuid.uuid4().hex[:12]}",
                    "inquiry_id": inquiry_id,
                    "sender_id": actor_id,
                    "sender_name": actor_name,
                    "sender_role": actor_role,
                    "message": sys_msg,
                    "is_system": True,
                    "createdAt": sys_now,
                })
                await db.public_inquiries.update_one(
                    {"id": inquiry_id},
                    {
                        "$inc": {"chatCount": 1},
                        "$set": {
                            "lastChatAt": sys_now,
                            "lastChatBy": actor_name,
                            "lastChatPreview": sys_msg[:140],
                        },
                    },
                )
            except Exception:
                pass

        updated = await db.public_inquiries.find_one({"id": inquiry_id}, {"_id": 0, "client_ip": 0})

        try:
            await log_audit_entry(
                db=db,
                user=current,
                module="public_inquiries",
                action="update",
                record_id=inquiry_id,
                old_value={"status": existing.get("status"), "assignedTo": existing.get("assignedTo")},
                new_value={k: v for k, v in updates.items() if k != "updatedAt"},
            )
        except Exception:
            pass

        return {
            "success": True,
            "inquiry": _serialize_doc(updated),
        }

    @router.get("/inquiries/{inquiry_id}/chat")
    async def get_inquiry_chat(
        inquiry_id: str,
        current: Any = Depends(get_current_user),
    ):
        """Return full chat thread for an inquiry (accessible to staff & admin oversight)."""
        _require_staff(current)
        inq = await db.public_inquiries.find_one({"id": inquiry_id}, {"_id": 0, "id": 1})
        if not inq:
            raise HTTPException(status_code=404, detail="Inquiry not found")

        docs = (
            await db.inquiry_chats.find({"inquiry_id": inquiry_id}, {"_id": 0})
            .sort([("createdAt", 1), ("_id", 1)])
            .to_list(length=500)
        )
        return [_serialize_doc(d) for d in docs]

    @router.post("/inquiries/{inquiry_id}/chat", status_code=status.HTTP_201_CREATED)
    async def post_inquiry_chat(
        inquiry_id: str,
        payload: InquiryChatMessageCreate,
        current: Any = Depends(get_current_user),
    ):
        """Post a message into the inquiry chat thread."""
        _require_staff(current)
        inq = await db.public_inquiries.find_one({"id": inquiry_id}, {"_id": 0})
        if not inq:
            raise HTTPException(status_code=404, detail="Inquiry not found")

        now = _now_utc()
        sender_id = getattr(current, "user_id", "") or ""
        sender_name = getattr(current, "name", None) or getattr(current, "email", "Staff")
        sender_role = getattr(current, "role", "staff")

        msg_doc: Dict[str, Any] = {
            "id": f"ichat_{uuid.uuid4().hex[:12]}",
            "inquiry_id": inquiry_id,
            "sender_id": sender_id,
            "sender_name": sender_name,
            "sender_role": sender_role,
            "message": payload.message,
            "is_system": False,
            "createdAt": now,
        }
        await db.inquiry_chats.insert_one(dict(msg_doc))

        preview = payload.message.replace("\n", " ")[:140]
        await db.public_inquiries.update_one(
            {"id": inquiry_id},
            {
                "$inc": {"chatCount": 1},
                "$set": {
                    "lastChatAt": now,
                    "lastChatBy": sender_name,
                    "lastChatPreview": preview,
                    "updatedAt": now,
                },
            },
        )

        # Notify assigned staff (if someone else sent it) and admin for oversight
        try:
            recipients = {"admin"}
            if inq.get("assignedTo") and inq["assignedTo"] != sender_id:
                recipients.add(inq["assignedTo"])
            for rid in recipients:
                await db.notifications.insert_one({
                    "id": f"notif_{uuid.uuid4().hex[:12]}",
                    "recipient_id": rid,
                    "title": f"Enquiry Chat • {inq.get('name', 'Lead')}",
                    "message": f"{sender_name}: {preview}",
                    "notif_type": "public_inquiry_chat",
                    "link": "/inquiries",
                    "is_read": False,
                    "created_at": now,
                })
        except Exception:
            pass

        try:
            await log_audit_entry(
                db=db,
                user=current,
                module="public_inquiries",
                action="chat_message",
                record_id=inquiry_id,
                old_value=None,
                new_value={"message_id": msg_doc["id"], "preview": preview},
            )
        except Exception:
            pass

        return {
            "success": True,
            "message": _serialize_doc(msg_doc),
        }

    @router.post("/inquiries/{inquiry_id}/convert-to-client")
    async def convert_inquiry_to_client(
        inquiry_id: str,
        current: Any = Depends(get_current_user),
    ):
        _require_staff(current)

        inq = await db.public_inquiries.find_one({"id": inquiry_id}, {"_id": 0})
        if not inq:
            raise HTTPException(status_code=404, detail="Inquiry not found")

        # Return existing linked customer if already converted and still exists
        if inq.get("converted_customer_id"):
            existing_cust = await db.customers.find_one(
                {"id": inq["converted_customer_id"]}, {"_id": 0}
            )
            if existing_cust:
                return {
                    "success": True,
                    "alreadyConverted": True,
                    "customer": existing_cust,
                    "inquiry": _serialize_doc(inq),
                }

        mobile = (inq.get("phone") or "").strip()
        email = (inq.get("email") or "").strip()
        firm = (inq.get("firm") or "").strip()
        person_name = (inq.get("name") or "").strip()
        display_name = firm or person_name

        # Check duplicate customer in existing module
        dup = None
        if duplicate_customer_finder is not None:
            dup = await duplicate_customer_finder({"mobile": mobile, "whatsapp": mobile, "email": email})
        else:
            or_q = []
            if mobile:
                or_q.extend([{"mobile": mobile}, {"whatsapp": mobile}])
            if email:
                or_q.append({"email": email})
            if or_q:
                dup = await db.customers.find_one({"$or": or_q}, {"_id": 0})

        now = _now_utc()
        if dup:
            await db.public_inquiries.update_one(
                {"id": inquiry_id},
                {
                    "$set": {
                        "status": "converted",
                        "converted_customer_id": dup.get("id"),
                        "converted_customer_code": dup.get("customer_code"),
                        "updatedAt": now,
                    }
                },
            )
            updated_inq = await db.public_inquiries.find_one({"id": inquiry_id}, {"_id": 0, "client_ip": 0})
            return {
                "success": True,
                "alreadyExisting": True,
                "customer": dup,
                "inquiry": _serialize_doc(updated_inq),
            }

        counter = await db.counters.find_one_and_update(
            {"_id": "customer_code"},
            {"$inc": {"seq": 1}},
            upsert=True,
            return_document=ReturnDocument.AFTER,
        )
        seq = (counter or {}).get("seq") or 1
        code = f"TDSC-CUST-ID-{seq:08d}"

        if customer_model_cls is not None:
            cust_obj = customer_model_cls(
                name=display_name,
                mobile=mobile,
                whatsapp=mobile,
                email=email or None,
                pan="NA",
                aadhar="NA",
                customer_code=code,
                created_by=getattr(current, "user_id", None),
            )
            c_dict = cust_obj.dict()
        else:
            c_dict = {
                "id": f"cus_{uuid.uuid4().hex[:12]}",
                "customer_code": code,
                "name": display_name,
                "mobile": mobile,
                "whatsapp": mobile,
                "email": email or None,
                "pan": "NA",
                "aadhar": "NA",
                "created_by": getattr(current, "user_id", None),
                "created_at": now,
            }

        if firm and person_name and firm != person_name:
            c_dict["agency_name"] = firm
            c_dict["contact_person"] = person_name
        c_dict["lead_source"] = inq.get("source") or "website"
        c_dict["service_interest"] = inq.get("service")
        c_dict["inquiry_id"] = inquiry_id

        await db.customers.insert_one(dict(c_dict))
        c_dict.pop("_id", None)

        if customer_account_ensurer is not None:
            try:
                await customer_account_ensurer(db, c_dict, log_audit_entry, current)
            except Exception:
                pass

        await db.public_inquiries.update_one(
            {"id": inquiry_id},
            {
                "$set": {
                    "status": "converted",
                    "converted_customer_id": c_dict["id"],
                    "converted_customer_code": code,
                    "updatedAt": now,
                }
            },
        )
        updated_inq = await db.public_inquiries.find_one({"id": inquiry_id}, {"_id": 0, "client_ip": 0})

        try:
            await log_audit_entry(
                db=db,
                user=current,
                module="public_inquiries",
                action="convert_to_client",
                record_id=inquiry_id,
                old_value={"status": inq.get("status")},
                new_value={"status": "converted", "converted_customer_id": c_dict["id"], "customer_code": code},
            )
        except Exception:
            pass

        return {
            "success": True,
            "alreadyExisting": False,
            "customer": c_dict,
            "inquiry": _serialize_doc(updated_inq),
        }

    return router
