import os
import re
from datetime import datetime, timezone, timedelta
from typing import List, Optional, Any, Dict
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Body
from pydantic import BaseModel, Field

IST = timezone(timedelta(hours=5, minutes=30))

class AuditLogItem(BaseModel):
    id: str
    user_id: Optional[str] = None
    user_name: Optional[str] = None
    user_email: Optional[str] = None
    user_role: Optional[str] = None
    module: str
    action: str
    record_id: Optional[str] = None
    old_value: Optional[Any] = None
    new_value: Optional[Any] = None
    ip_address: Optional[str] = None
    device_info: Optional[str] = None
    created_at: datetime

def _to_ist_dt(dt_val: Any) -> datetime:
    if isinstance(dt_val, datetime):
        if dt_val.tzinfo is None:
            dt_val = dt_val.replace(tzinfo=timezone.utc)
        return dt_val.astimezone(IST)
    try:
        parsed = datetime.fromisoformat(str(dt_val).replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(IST)
    except Exception:
        return datetime.now(IST)

def _format_activity_summary(doc: dict) -> str:
    if doc.get("summary"):
        return str(doc["summary"])
    mod = (doc.get("module") or "system").replace("_", " ").title()
    act = (doc.get("action") or "action").replace("_", " ").upper()
    rec = doc.get("record_id") or ""
    suffix = f" ({rec})" if rec else ""
    return f"{act} in {mod}{suffix}"

def _compute_ist_range(mode: str, date_str: Optional[str], from_date: Optional[str], to_date: Optional[str], month_str: Optional[str]):
    now_ist = datetime.now(IST)
    try:
        ref_date = datetime.strptime(date_str.strip(), "%Y-%m-%d").date() if date_str else now_ist.date()
    except Exception:
        ref_date = now_ist.date()

    if mode == "all":
        return None, None, None, None

    if mode == "week":
        # Monday to Sunday week containing ref_date
        start_d = ref_date - timedelta(days=ref_date.weekday())
        end_d = start_d + timedelta(days=6)
    elif mode == "month":
        if month_str:
            try:
                y, m = [int(x) for x in month_str.strip().split("-")[:2]]
                start_d = datetime(y, m, 1).date()
            except Exception:
                start_d = ref_date.replace(day=1)
        else:
            start_d = ref_date.replace(day=1)
        if start_d.month == 12:
            end_d = datetime(start_d.year + 1, 1, 1).date() - timedelta(days=1)
        else:
            end_d = datetime(start_d.year, start_d.month + 1, 1).date() - timedelta(days=1)
    elif mode == "custom":
        try:
            start_d = datetime.strptime(from_date.strip(), "%Y-%m-%d").date() if from_date else ref_date
        except Exception:
            start_d = ref_date
        try:
            end_d = datetime.strptime(to_date.strip(), "%Y-%m-%d").date() if to_date else start_d
        except Exception:
            end_d = start_d
        if end_d < start_d:
            start_d, end_d = end_d, start_d
    else:
        # default: single date
        start_d = ref_date
        end_d = ref_date

    start_ist = datetime(start_d.year, start_d.month, start_d.day, 0, 0, 0, tzinfo=IST)
    end_ist = datetime(end_d.year, end_d.month, end_d.day, 23, 59, 59, 999999, tzinfo=IST)
    return start_ist.astimezone(timezone.utc), end_ist.astimezone(timezone.utc), start_d.strftime("%Y-%m-%d"), end_d.strftime("%Y-%m-%d")

def make_audit_router(db, get_current_user, require_admin):
    router = APIRouter(prefix="/audit-logs", tags=["audit-logs"])

    @router.get("", response_model=List[AuditLogItem])
    async def list_audit_logs(
        module: Optional[str] = Query(None),
        action: Optional[str] = Query(None),
        user_id: Optional[str] = Query(None),
        limit: int = Query(100, le=500),
        current: any = Depends(require_admin)
    ):
        query = {}
        if module:
            query["module"] = module
        if action:
            query["action"] = action
        if user_id:
            query["user_id"] = user_id

        from security_vault import clean_json_value
        docs = await db.audit_logs.find(query, {"_id": 0}).sort("created_at", -1).to_list(limit)
        cleaned = []
        for d in docs:
            d["old_value"] = clean_json_value(d.get("old_value"))
            d["new_value"] = clean_json_value(d.get("new_value"))
            cleaned.append(AuditLogItem(**d))
        return cleaned

    return router

def make_user_activity_router(db, get_current_user):
    router = APIRouter(prefix="/user-activity", tags=["user-activity"])

    async def require_strict_admin(current: any = Depends(get_current_user)):
        role = (getattr(current, "role", "") or "").lower()
        if role not in ("admin", "super_admin"):
            raise HTTPException(status_code=403, detail="Only Admin can access User Activity audit logs")
        return current

    @router.get("/users")
    async def list_activity_users(current: any = Depends(require_strict_admin)):
        users = await db.users.find(
            {"role": {"$nin": ["customer", "contractor"]}},
            {"_id": 0, "user_id": 1, "name": 1, "email": 1, "role": 1, "post_title": 1, "branch_name": 1, "status": 1}
        ).sort("name", 1).to_list(500)
        return users

    @router.post("/track")
    async def track_user_activity(
        request: Request,
        payload: Dict[str, Any] = Body(...),
        current: any = Depends(get_current_user),
    ):
        now = datetime.now(timezone.utc)
        now_ist = now.astimezone(IST)
        ip = request.headers.get("x-forwarded-for", "").split(",")[0].strip() or (request.client.host if request.client else "")
        ua = request.headers.get("user-agent", "")[:120]
        doc = {
            "id": f"uact_{now.strftime('%Y%m%d%H%M%S')}_{os.urandom(4).hex()}",
            "user_id": getattr(current, "user_id", "unknown"),
            "user_name": getattr(current, "name", "User"),
            "user_email": getattr(current, "email", ""),
            "user_role": getattr(current, "role", "employee"),
            "module": str(payload.get("module") or "navigation"),
            "action": str(payload.get("action") or "view"),
            "summary": str(payload.get("summary") or f"Opened {payload.get('module') or 'screen'}"),
            "record_id": str(payload.get("record_id") or ""),
            "method": "CLIENT",
            "path": str(payload.get("path") or ""),
            "ip_address": ip,
            "device_info": ua,
            "date_ist": now_ist.strftime("%Y-%m-%d"),
            "time_ist": now_ist.strftime("%I:%M:%S %p"),
            "created_at": now,
        }
        await db.user_activity_logs.insert_one(doc)
        return {"ok": True}

    @router.get("")
    async def list_user_activities(
        mode: str = Query("date"),  # date, week, month, custom, all
        date: Optional[str] = Query(None),
        from_date: Optional[str] = Query(None),
        to_date: Optional[str] = Query(None),
        month: Optional[str] = Query(None),
        user_id: Optional[str] = Query(None),
        module: Optional[str] = Query(None),
        q: Optional[str] = Query(None),
        limit: int = Query(500, le=2000),
        current: any = Depends(require_strict_admin),
    ):
        start_utc, end_utc, from_ist, to_ist = _compute_ist_range(mode, date, from_date, to_date, month)

        base_and: List[dict] = []
        if start_utc and end_utc:
            base_and.append({"created_at": {"$gte": start_utc, "$lte": end_utc}})
        if user_id and user_id.strip():
            base_and.append({"user_id": user_id.strip()})
        if module and module.strip():
            base_and.append({"module": {"$regex": re.escape(module.strip()), "$options": "i"}})
        if q and q.strip():
            rx = {"$regex": re.escape(q.strip()), "$options": "i"}
            base_and.append({
                "$or": [
                    {"user_name": rx},
                    {"user_email": rx},
                    {"user_id": rx},
                    {"user_role": rx},
                    {"module": rx},
                    {"action": rx},
                    {"summary": rx},
                    {"record_id": rx},
                    {"path": rx},
                ]
            })

        query = {"$and": base_and} if base_and else {}

        act_docs = await db.user_activity_logs.find(query, {"_id": 0}).sort("created_at", -1).to_list(limit)
        audit_docs = await db.audit_logs.find(query, {"_id": 0}).sort("created_at", -1).to_list(limit)

        from security_vault import clean_json_value
        combined = []
        user_stats: Dict[str, dict] = {}

        def _ingest(raw: dict, source: str):
            dt_ist = _to_ist_dt(raw.get("created_at"))
            uid = raw.get("user_id") or "system"
            uname = raw.get("user_name") or "System"
            urole = raw.get("user_role") or "staff"
            uemail = raw.get("user_email") or ""
            mod = raw.get("module") or "system"
            act = raw.get("action") or "action"
            summary = _format_activity_summary(raw)

            item = {
                "id": raw.get("id") or f"{source}_{uid}_{dt_ist.timestamp()}",
                "source": source,
                "user_id": uid,
                "user_name": uname,
                "user_email": uemail,
                "user_role": urole,
                "module": mod,
                "action": act,
                "summary": summary,
                "method": raw.get("method") or ("AUDIT" if source == "audit" else "ACTION"),
                "path": raw.get("path") or "",
                "record_id": raw.get("record_id") or "",
                "ip_address": raw.get("ip_address") or "",
                "device_info": raw.get("device_info") or "",
                "date_ist": dt_ist.strftime("%d-%m-%Y"),
                "date_iso": dt_ist.strftime("%Y-%m-%d"),
                "time_ist": dt_ist.strftime("%I:%M:%S %p"),
                "created_at": dt_ist.isoformat(),
                "sort_ts": dt_ist.timestamp(),
                "old_value": clean_json_value(raw.get("old_value")) if source == "audit" else None,
                "new_value": clean_json_value(raw.get("new_value")) if source == "audit" else None,
            }
            combined.append(item)

            if uid not in user_stats:
                user_stats[uid] = {
                    "user_id": uid,
                    "user_name": uname,
                    "user_email": uemail,
                    "user_role": urole,
                    "count": 0,
                    "modules": set(),
                    "first_ts": dt_ist,
                    "last_ts": dt_ist,
                }
            st = user_stats[uid]
            st["count"] += 1
            st["modules"].add(mod)
            if dt_ist < st["first_ts"]:
                st["first_ts"] = dt_ist
            if dt_ist > st["last_ts"]:
                st["last_ts"] = dt_ist

        for d in act_docs:
            _ingest(d, "activity")
        for d in audit_docs:
            _ingest(d, "audit")

        combined.sort(key=lambda x: x["sort_ts"], reverse=True)
        combined = combined[:limit]

        users_breakdown = []
        for st in user_stats.values():
            users_breakdown.append({
                "user_id": st["user_id"],
                "user_name": st["user_name"],
                "user_email": st["user_email"],
                "user_role": st["user_role"],
                "count": st["count"],
                "modules": sorted(list(st["modules"])),
                "first_activity": st["first_ts"].strftime("%d-%m-%Y %I:%M %p"),
                "last_activity": st["last_ts"].strftime("%d-%m-%Y %I:%M %p"),
            })
        users_breakdown.sort(key=lambda x: x["count"], reverse=True)

        return {
            "items": combined,
            "total": len(combined),
            "users_summary": users_breakdown,
            "filter_range": {
                "mode": mode,
                "from_ist": from_ist,
                "to_ist": to_ist,
            },
        }

    return router
