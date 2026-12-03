import re
import uuid
from datetime import datetime, timezone
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

def now_utc() -> datetime:
    return datetime.now(timezone.utc)

class ServiceStaffEntry(BaseModel):
    id: str = Field(default_factory=lambda: uuid.uuid4().hex[:8])
    user_id: Optional[str] = None
    employee_id: Optional[str] = None
    name: str
    post: Optional[str] = ""
    post_id: Optional[str] = None
    branch_id: Optional[str] = None
    branch_name: Optional[str] = None

class Service(BaseModel):
    id: str
    service_id: str
    name: str
    description: Optional[str] = None
    rate: float = 0.0
    gst_percent: float = 18.0
    sac_hsn: Optional[str] = "998313"
    branch_id: Optional[str] = None
    branch_name: Optional[str] = None
    status: str = "active"  # active, inactive
    assistant_branch_managers: List[ServiceStaffEntry] = Field(default_factory=list)
    task_leaders: List[ServiceStaffEntry] = Field(default_factory=list)
    created_at: datetime = Field(default_factory=now_utc)
    updated_at: datetime = Field(default_factory=now_utc)

class ServiceInput(BaseModel):
    name: str
    description: Optional[str] = None
    rate: float = 0.0
    gst_percent: float = 18.0
    sac_hsn: Optional[str] = "998313"
    branch_id: Optional[str] = None
    branch_name: Optional[str] = None
    status: str = "active"
    assistant_branch_managers: Optional[List[ServiceStaffEntry]] = Field(default_factory=list)
    task_leaders: Optional[List[ServiceStaffEntry]] = Field(default_factory=list)

class ServiceUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    rate: Optional[float] = None
    gst_percent: Optional[float] = None
    sac_hsn: Optional[str] = None
    branch_id: Optional[str] = None
    branch_name: Optional[str] = None
    status: Optional[str] = None
    assistant_branch_managers: Optional[List[ServiceStaffEntry]] = None
    task_leaders: Optional[List[ServiceStaffEntry]] = None

DEFAULT_SERVICES = [
    {"name": "Digital Signature (DSC Class 3)", "rate": 2000.0, "gst_percent": 18.0, "sac_hsn": "998313", "description": "Class 3 DSC Signing & Encryption Combo with 2 Years validity"},
    {"name": "E-Tender Service", "rate": 2500.0, "gst_percent": 18.0, "sac_hsn": "998313", "description": "Tender search, document preparation, and bidding on state/central portals"},
    {"name": "Eproc2 Registration", "rate": 1500.0, "gst_percent": 18.0, "sac_hsn": "998313", "description": "Bihar eProc2 contractor registration and profile verification"},
    {"name": "Contractor Registration", "rate": 5000.0, "gst_percent": 18.0, "sac_hsn": "998313", "description": "State PWD, RWD, BCD contractor registration and license renewal"},
    {"name": "GST Registration", "rate": 1500.0, "gst_percent": 18.0, "sac_hsn": "998311", "description": "New GSTIN registration for proprietor, partnership or company"},
    {"name": "EPFO Registration", "rate": 2000.0, "gst_percent": 18.0, "sac_hsn": "998311", "description": "Employees Provident Fund Organization employer establishment code"},
    {"name": "FSSAI Registration", "rate": 2000.0, "gst_percent": 18.0, "sac_hsn": "998311", "description": "Food Safety and Standards Authority of India basic or state license"},
    {"name": "GeM Registration", "rate": 2500.0, "gst_percent": 18.0, "sac_hsn": "998313", "description": "Government e-Marketplace primary seller registration & brand listing"},
    {"name": "Railway Tender Service (IREPS)", "rate": 3000.0, "gst_percent": 18.0, "sac_hsn": "998313", "description": "Indian Railways E-Procurement System registration & bid submission"},
    {"name": "Trade License", "rate": 1800.0, "gst_percent": 18.0, "sac_hsn": "998311", "description": "Municipal corporation trade license issuance and renewal"},
    {"name": "Factory License", "rate": 7500.0, "gst_percent": 18.0, "sac_hsn": "998311", "description": "Industrial factory license & compliance documentation"},
    {"name": "Company Creation (Pvt Ltd / LLP / OPC)", "rate": 8000.0, "gst_percent": 18.0, "sac_hsn": "998311", "description": "MCA company incorporation, MOA, AOA, PAN and TAN"},
    {"name": "MSME / Udyam Registration", "rate": 1000.0, "gst_percent": 18.0, "sac_hsn": "998311", "description": "Government Udyam registration certificate for small enterprises"},
    {"name": "SBD (Standard Bidding Document)", "rate": 3500.0, "gst_percent": 18.0, "sac_hsn": "998313", "description": "Comprehensive standard bidding preparation for infrastructure tenders"},
    {"name": "MBD (Medium Bidding Document)", "rate": 4500.0, "gst_percent": 18.0, "sac_hsn": "998313", "description": "Technical and financial bid dossier for medium-value tenders"},
    {"name": "CMBD (Complex Multi-work Bidding Document)", "rate": 6000.0, "gst_percent": 18.0, "sac_hsn": "998313", "description": "Multi-work joint venture and complex consortium tender document compilation"},
    {"name": "OPRMC (Output and Performance Based Road Maintenance)", "rate": 7500.0, "gst_percent": 18.0, "sac_hsn": "998313", "description": "OPRMC road network maintenance bid compliance and reporting package"},
]

def make_service_router(db, get_current_user, require_admin, log_audit):
    router = APIRouter(prefix="/services", tags=["services"])

    async def get_next_service_id() -> str:
        counter = await db.counters.find_one_and_update(
            {"_id": "service_id"},
            {"$inc": {"seq": 1}},
            upsert=True,
            return_document=True
        )
        seq = counter.get("seq", 1)
        return f"TDSC-SRV-{seq:04d}"

    async def ensure_default_services():
        count = await db.services.count_documents({})
        if count == 0:
            for item in DEFAULT_SERVICES:
                sid = await get_next_service_id()
                now = now_utc()
                doc = {
                    "id": f"srv_{sid.replace('-', '_').lower()}",
                    "service_id": sid,
                    "name": item["name"],
                    "description": item["description"],
                    "rate": float(item["rate"]),
                    "gst_percent": float(item["gst_percent"]),
                    "sac_hsn": item["sac_hsn"],
                    "status": "active",
                    "created_at": now,
                    "updated_at": now,
                }
                await db.services.insert_one(doc)

                # Also sync into items collection for Vyapar item autocomplete
                item_doc = {
                    "id": doc["id"],
                    "name": doc["name"],
                    "sale_price": doc["rate"],
                    "purchase_price": 0.0,
                    "tax_rate": doc["gst_percent"],
                    "unit": "PCS",
                    "is_service": True,
                    "hsn_code": doc["sac_hsn"],
                    "created_at": now,
                }
                await db.items.update_one({"name": {"$regex": f"^{doc['name']}$", "$options": "i"}}, {"$set": item_doc}, upsert=True)

    router.ensure_default_services = ensure_default_services

    @router.get("", response_model=List[Service])
    async def list_services(
        q: Optional[str] = Query(None),
        status: Optional[str] = Query(None),
        current: any = Depends(get_current_user)
    ):
        await ensure_default_services()
        query = {}
        if status:
            query["status"] = status
        if q:
            regex = {"$regex": re.escape(q.strip()), "$options": "i"}
            query["$or"] = [
                {"name": regex},
                {"service_id": regex},
                {"sac_hsn": regex},
                {"description": regex},
                {"branch_name": regex},
                {"assistant_branch_managers.name": regex},
                {"assistant_branch_managers.branch_name": regex},
                {"task_leaders.name": regex},
                {"task_leaders.branch_name": regex},
            ]
        docs = await db.services.find(query, {"_id": 0}).sort("created_at", 1).to_list(200)
        return [Service(**d) for d in docs]

    @router.get("/catalogue")
    async def get_service_catalogue(current: any = Depends(get_current_user)):
        cursor = db.service_catalogue.find({"status": "active"}, {"_id": 0}).sort("display_order", 1)
        items = await cursor.to_list(100)
        return items

    @router.get("/assignment-options")
    async def get_assignment_options(current: any = Depends(get_current_user)):
        """Return active staff users (merged with employees), active posts, and active branches."""
        posts = await db.posts.find({"status": {"$ne": "inactive"}}, {"_id": 0}).sort("title", 1).to_list(200)
        branches = await db.branches.find({"status": {"$ne": "inactive"}}, {"_id": 0}).sort("name", 1).to_list(200)
        post_map = {}
        for p in posts:
            if p.get("id"): post_map[p["id"]] = p.get("title")
            if p.get("post_id"): post_map[p["post_id"]] = p.get("title")
        branch_map = {}
        for b in branches:
            if b.get("id"): branch_map[b["id"]] = b.get("name")
            if b.get("branch_id"): branch_map[b["branch_id"]] = b.get("name")

        users = await db.users.find(
            {"status": {"$ne": "inactive"}, "role": {"$nin": ["customer", "contractor"]}},
            {"_id": 0, "user_id": 1, "id": 1, "name": 1, "email": 1, "role": 1, "post_id": 1, "post_title": 1, "employee_id": 1, "branch_id": 1, "branch_name": 1}
        ).sort("name", 1).to_list(500)

        emps = await db.employees.find({}, {"_id": 0, "id": 1, "name": 1, "designation": 1, "email": 1, "employee_code": 1, "posting_branch": 1}).sort("name", 1).to_list(500)
        emp_by_id = {e.get("id"): e for e in emps if e.get("id")}
        emp_by_email = {(e.get("email") or "").lower(): e for e in emps if e.get("email")}

        staff = []
        seen_uids = set()
        seen_eids = set()
        for u in users:
            uid = u.get("user_id") or u.get("id")
            if not uid or uid in seen_uids:
                continue
            seen_uids.add(uid)
            eid = u.get("employee_id")
            emp = emp_by_id.get(eid) or emp_by_email.get((u.get("email") or "").lower())
            if emp and emp.get("id"):
                seen_eids.add(emp["id"])
            post_title = u.get("post_title") or post_map.get(u.get("post_id") or "") or (emp.get("designation") if emp else "") or (u.get("role") or "").replace("_", " ").title()
            b_name = u.get("branch_name") or branch_map.get(u.get("branch_id") or "") or (emp.get("posting_branch") if emp else "") or ""
            staff.append({
                "user_id": uid,
                "employee_id": eid or (emp.get("id") if emp else None),
                "name": u.get("name") or (emp.get("name") if emp else "User"),
                "email": u.get("email") or "",
                "role": u.get("role") or "employee",
                "post": post_title,
                "post_id": u.get("post_id"),
                "branch_id": u.get("branch_id"),
                "branch_name": b_name,
            })

        for e in emps:
            eid = e.get("id")
            if eid in seen_eids:
                continue
            staff.append({
                "user_id": None,
                "employee_id": eid,
                "name": e.get("name") or "Employee",
                "email": e.get("email") or "",
                "role": "employee",
                "post": e.get("designation") or "Staff",
                "post_id": None,
                "branch_id": None,
                "branch_name": e.get("posting_branch") or "",
            })

        return {"staff": staff, "posts": posts, "branches": branches}

    @router.get("/{sid}", response_model=Service)
    async def get_service(sid: str, current: any = Depends(get_current_user)):
        d = await db.services.find_one({"$or": [{"id": sid}, {"service_id": sid}]}, {"_id": 0})
        if not d:
            raise HTTPException(status_code=404, detail="Service not found")
        return Service(**d)

    @router.post("", response_model=Service)
    async def create_service(payload: ServiceInput, current: any = Depends(require_admin)):
        sid = await get_next_service_id()
        now = now_utc()
        doc = payload.dict()
        doc.update({
            "id": f"srv_{sid.replace('-', '_').lower()}",
            "service_id": sid,
            "created_at": now,
            "updated_at": now,
        })
        await db.services.insert_one(doc)

        # Mirror into items for billing autocomplete
        item_doc = {
            "id": doc["id"],
            "name": doc["name"],
            "sale_price": doc["rate"],
            "purchase_price": 0.0,
            "tax_rate": doc["gst_percent"],
            "unit": "PCS",
            "is_service": True,
            "hsn_code": doc.get("sac_hsn"),
            "created_at": now,
        }
        await db.items.update_one({"name": {"$regex": f"^{re.escape(doc['name'])}$", "$options": "i"}}, {"$set": item_doc}, upsert=True)

        await log_audit(db, current, "services", "create", sid, None, doc)
        return Service(**doc)

    @router.put("/{sid}", response_model=Service)
    @router.patch("/{sid}", response_model=Service)
    async def update_service(sid: str, payload: ServiceUpdate, current: any = Depends(require_admin)):
        existing = await db.services.find_one({"$or": [{"id": sid}, {"service_id": sid}]}, {"_id": 0})
        if not existing:
            raise HTTPException(status_code=404, detail="Service not found")

        updates = {k: v for k, v in payload.dict().items() if v is not None}
        updates["updated_at"] = now_utc()

        await db.services.update_one({"id": existing["id"]}, {"$set": updates})

        # Sync with items
        item_updates = {}
        if "name" in updates: item_updates["name"] = updates["name"]
        if "rate" in updates: item_updates["sale_price"] = updates["rate"]
        if "gst_percent" in updates: item_updates["tax_rate"] = updates["gst_percent"]
        if "sac_hsn" in updates: item_updates["hsn_code"] = updates["sac_hsn"]
        if item_updates:
            await db.items.update_one({"id": existing["id"]}, {"$set": item_updates})

        updated = await db.services.find_one({"id": existing["id"]}, {"_id": 0})

        # Auto-assign currently unassigned tasks matching this service name when Task Leaders / ABMs are configured
        tls = updated.get("task_leaders") or []
        abms = updated.get("assistant_branch_managers") or []
        if tls or abms:
            primary = (tls[0] if tls else abms[0])
            primary_uid = primary.get("user_id") or primary.get("employee_id")
            primary_name = primary.get("name")
            if len(tls) > 1:
                primary_name = f"{tls[0].get('name')} (+{len(tls)-1})"
            all_uids = list({
                x.get("user_id") or x.get("employee_id")
                for x in (tls + abms)
                if (x.get("user_id") or x.get("employee_id"))
            })
            svc_name_rx = {"$regex": f"^{re.escape(updated.get('name', ''))}$", "$options": "i"}
            if primary_uid:
                await db.tasks.update_many(
                    {
                        "$and": [
                            {"$or": [{"service_id": existing["id"]}, {"service_name": svc_name_rx}]},
                            {"$or": [{"assignee_id": None}, {"assignee_id": ""}, {"assignee_id": {"$exists": False}}]},
                        ]
                    },
                    {
                        "$set": {
                            "assignee_id": primary_uid,
                            "assignee_name": primary_name,
                            "task_leaders": tls,
                            "assistant_branch_managers": abms,
                        },
                        "$addToSet": {
                            "assigned_user_ids": {"$each": all_uids},
                            "chat_participants": {"$each": all_uids},
                        },
                    }
                )

        await log_audit(db, current, "services", "update", existing.get("service_id"), existing, updated)
        return Service(**updated)

    @router.delete("/{sid}")
    async def delete_service(sid: str, current: any = Depends(require_admin)):
        existing = await db.services.find_one({"$or": [{"id": sid}, {"service_id": sid}]}, {"_id": 0})
        if not existing:
            raise HTTPException(status_code=404, detail="Service not found")

        res = await db.services.delete_one({"id": existing["id"]})
        await db.items.delete_one({"id": existing["id"]})
        await log_audit(db, current, "services", "delete", existing.get("service_id"), existing, None)
        return {"ok": True, "deleted": res.deleted_count}

    return router
