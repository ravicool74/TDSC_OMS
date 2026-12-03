import re
import uuid
from datetime import datetime, timezone
from typing import List, Optional, Any, Dict
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from security_vault import log_audit_entry, now_utc

WORKFLOW_BUTTON_KEYS = [
    "send_next_level",
    "back_previous_level",
    "finish",
    "reopen",
    "edit",
    "delete",
    "update",
]

class WorkflowStageDef(BaseModel):
    order: int = 0
    name: str
    role: Optional[str] = None
    post: Optional[str] = None
    post_id: Optional[str] = None
    employee_id: Optional[str] = None
    employee_name: Optional[str] = None
    action_performed: Optional[str] = None
    description: Optional[str] = None
    color: Optional[str] = None
    allowed_buttons: List[str] = Field(default_factory=lambda: list(WORKFLOW_BUTTON_KEYS))
    button_permissions: Dict[str, List[str]] = Field(default_factory=dict)

class ServiceWorkflow(BaseModel):
    id: str
    service_id: Optional[str] = None
    service_name: str
    linked_services: List[Dict[str, Any]] = Field(default_factory=list)
    service_names: List[str] = Field(default_factory=list)
    stages: List[WorkflowStageDef] = Field(default_factory=list)
    user_button_permissions: Dict[str, List[str]] = Field(default_factory=dict)
    created_at: datetime = Field(default_factory=now_utc)
    updated_at: datetime = Field(default_factory=now_utc)

class SaveWorkflowInput(BaseModel):
    id: Optional[str] = None
    service_id: Optional[str] = None
    service_name: str
    linked_services: Optional[List[Dict[str, Any]]] = Field(default_factory=list)
    service_names: Optional[List[str]] = Field(default_factory=list)
    stages: List[WorkflowStageDef]
    user_button_permissions: Optional[Dict[str, List[str]]] = Field(default_factory=dict)

DEFAULT_SERVICE_WORKFLOWS = [
    {
        "service_name": "Digital Signature (DSC Class 3)",
        "stages": [
            {"order": 0, "name": "Document Collection", "role": "DEO", "description": "Aadhaar, PAN, Photo, OTP mobile validation", "color": "#3B82F6"},
            {"order": 1, "name": "KYC & Video Verification", "role": "Accountant", "description": "Video KYC, email verification and applicant approval", "color": "#8B5CF6"},
            {"order": 2, "name": "Token Download & Issuance", "role": "Manager", "description": "Token download, password PIN setup, certificate import", "color": "#F59E0B"},
            {"order": 3, "name": "Client Delivery & Settlement", "role": "Admin", "description": "Handover to client, acknowledgment and payment reconciliation", "color": "#10B981"}
        ]
    },
    {
        "service_name": "E-Tender Service",
        "stages": [
            {"order": 0, "name": "NIT & Eligibility Review", "role": "DEO", "description": "Check tender notice, experience criteria, EMD/Tender fee", "color": "#3B82F6"},
            {"order": 1, "name": "BOQ & Financial Rate Analysis", "role": "Accountant", "description": "Estimate preparation, rate analysis, item quoting", "color": "#8B5CF6"},
            {"order": 2, "name": "Technical Bid Compilation", "role": "Manager", "description": "Dossier compilation, DSC encryption, affidavit & affidavits", "color": "#F59E0B"},
            {"order": 3, "name": "Portal Submission & Acknowledgment", "role": "Admin", "description": "Final portal bid submission, receipt generation", "color": "#10B981"}
        ]
    },
    {
        "service_name": "GeM Registration",
        "stages": [
            {"order": 0, "name": "Basic Profile & Aadhaar Link", "role": "DEO", "description": "Primary user creation, Aadhaar OTP authentication", "color": "#3B82F6"},
            {"order": 1, "name": "Vendor Assessment & Bank Link", "role": "Accountant", "description": "Bank account validation, caution money deposit", "color": "#8B5CF6"},
            {"order": 2, "name": "Brand / OEM Approval", "role": "Manager", "description": "Brand upload, catalog listing, OEM authorization", "color": "#F59E0B"},
            {"order": 3, "name": "Account Activation & Handover", "role": "Admin", "description": "Profile 100% completion & handover to client", "color": "#10B981"}
        ]
    },
    {
        "service_name": "GST Registration",
        "stages": [
            {"order": 0, "name": "Document Verification", "role": "DEO", "description": "Electricity bill, rent agreement, proprietor KYC", "color": "#3B82F6"},
            {"order": 1, "name": "TRN Generation & Part-B Filing", "role": "Accountant", "description": "Filling business details, goods/services HSN/SAC", "color": "#8B5CF6"},
            {"order": 2, "name": "ARN Tracking & Aadhaar Auth", "role": "Manager", "description": "Biometric/Aadhaar OTP auth and officer query reply", "color": "#F59E0B"},
            {"order": 3, "name": "Certificate Issuance", "role": "Admin", "description": "GSTIN allotment certificate download & login delivery", "color": "#10B981"}
        ]
    },
    {
        "service_name": "Contractor Registration",
        "stages": [
            {"order": 0, "name": "File Preparation & Affidavit", "role": "DEO", "description": "Work experience certificates, character certificate, machinery list", "color": "#3B82F6"},
            {"order": 1, "name": "Solvency & Bank Guarantee", "role": "Accountant", "description": "Bank solvency certificate and registration fee challan", "color": "#8B5CF6"},
            {"order": 2, "name": "Department Submission", "role": "Manager", "description": "PWD / RWD / BCD department portal submission", "color": "#F59E0B"},
            {"order": 3, "name": "License Approval & Dispatch", "role": "Admin", "description": "Contractor license book receipt and client delivery", "color": "#10B981"}
        ]
    },
    {
        "service_name": "Payment Follow-up",
        "stages": [
            {"order": 0, "name": "Invoice Notice Sent", "role": "Accountant", "description": "Invoice copy and payment reminder shared on WhatsApp/Email", "color": "#3B82F6"},
            {"order": 1, "name": "Tele-calling & Commitment", "role": "DEO", "description": "Follow-up phone call with client, recording promise date", "color": "#8B5CF6"},
            {"order": 2, "name": "Escalation / Manager Review", "role": "Manager", "description": "Manager level escalation for overdue balance", "color": "#F59E0B"},
            {"order": 3, "name": "Payment Received & Reconciled", "role": "Admin", "description": "Bank receipt matched, balance cleared, voucher adjusted", "color": "#10B981"}
        ]
    }
]

async def find_workflow_for_service(db, service_name: Optional[str] = None, service_id: Optional[str] = None) -> Optional[dict]:
    """Match workflow by direct service_id, service_name, or multi-service linked_services."""
    or_clauses = []
    if service_id:
        or_clauses.append({"service_id": service_id})
        or_clauses.append({"linked_services.service_id": service_id})
    if service_name:
        clean_nm = service_name.strip()
        rx = {"$regex": f"^{re.escape(clean_nm)}$", "$options": "i"}
        or_clauses.append({"service_name": rx})
        or_clauses.append({"service_names": rx})
        or_clauses.append({"linked_services.service_name": rx})
    if not or_clauses:
        return None
    doc = await db.service_workflows.find_one({"$or": or_clauses}, {"_id": 0})
    return doc


def resolve_user_stage_buttons(user: any, stage: Optional[dict] = None, workflow: Optional[dict] = None) -> List[str]:
    """
    Determine which of the 7 workflow action buttons are permitted for `user` on `stage` / `workflow`.
    Admin & Super Admin always retain full control; for all other users, Admin's per-user
    command panel (`button_permissions` / `user_button_permissions`) overrides defaults.
    """
    role = (getattr(user, "role", None) or (user.get("role") if isinstance(user, dict) else "") or "").lower()
    uid = getattr(user, "user_id", None) or (user.get("user_id") if isinstance(user, dict) else "") or ""

    stage_allowed = list((stage or {}).get("allowed_buttons") or WORKFLOW_BUTTON_KEYS)

    if role in ("admin", "super_admin"):
        return list(WORKFLOW_BUTTON_KEYS)

    stage_user_perms = ((stage or {}).get("button_permissions") or {})
    if uid and uid in stage_user_perms:
        return [b for b in stage_user_perms[uid] if b in WORKFLOW_BUTTON_KEYS]

    wf_user_perms = ((workflow or {}).get("user_button_permissions") or {})
    if uid and uid in wf_user_perms:
        return [b for b in wf_user_perms[uid] if b in stage_allowed]

    return [b for b in stage_allowed if b in WORKFLOW_BUTTON_KEYS]


def make_service_workflow_router(db, get_current_user, require_admin):
    router = APIRouter(prefix="/service-workflows", tags=["service-workflows"])

    async def ensure_defaults():
        cnt = await db.service_workflows.count_documents({})
        if cnt == 0:
            for item in DEFAULT_SERVICE_WORKFLOWS:
                doc = {
                    "id": f"swf_{uuid.uuid4().hex[:10]}",
                    "service_id": None,
                    "service_name": item["service_name"],
                    "linked_services": [],
                    "service_names": [item["service_name"]],
                    "stages": item["stages"],
                    "user_button_permissions": {},
                    "created_at": now_utc(),
                    "updated_at": now_utc(),
                }
                await db.service_workflows.insert_one(doc)

    @router.get("", response_model=List[ServiceWorkflow])
    async def list_service_workflows(current: any = Depends(get_current_user)):
        await ensure_defaults()
        docs = await db.service_workflows.find({}, {"_id": 0}).sort("service_name", 1).to_list(200)
        return [ServiceWorkflow(**d) for d in docs]

    @router.get("/{name_or_id}")
    async def get_service_workflow(name_or_id: str, current: any = Depends(get_current_user)):
        await ensure_defaults()
        doc = await db.service_workflows.find_one(
            {"$or": [
                {"id": name_or_id},
                {"service_id": name_or_id},
                {"service_name": name_or_id},
                {"service_names": name_or_id},
                {"linked_services.service_name": name_or_id},
            ]},
            {"_id": 0}
        )
        if not doc:
            rx = {"$regex": f"^{re.escape(name_or_id)}$", "$options": "i"}
            doc = await db.service_workflows.find_one(
                {"$or": [{"service_name": rx}, {"service_names": rx}, {"linked_services.service_name": rx}]},
                {"_id": 0}
            )
        if not doc:
            # Return default generic 4-stage workflow
            return {
                "id": "swf_default",
                "service_name": name_or_id,
                "linked_services": [],
                "service_names": [name_or_id],
                "user_button_permissions": {},
                "stages": [
                    {"order": 0, "name": "Data Entry & Collection", "role": "DEO", "post": "Data Entry Operator", "action_performed": "Initial collection", "description": "Initial collection", "color": "#3B82F6", "allowed_buttons": list(WORKFLOW_BUTTON_KEYS), "button_permissions": {}},
                    {"order": 1, "name": "Accounts Verification", "role": "Accountant", "post": "Accountant", "action_performed": "Billing & check", "description": "Billing & check", "color": "#8B5CF6", "allowed_buttons": list(WORKFLOW_BUTTON_KEYS), "button_permissions": {}},
                    {"order": 2, "name": "Manager Review", "role": "Manager", "post": "Branch Manager", "action_performed": "Operational review", "description": "Operational review", "color": "#F59E0B", "allowed_buttons": list(WORKFLOW_BUTTON_KEYS), "button_permissions": {}},
                    {"order": 3, "name": "Final Admin Approval", "role": "Admin", "post": "Admin", "action_performed": "Completion & delivery", "description": "Completion & delivery", "color": "#10B981", "allowed_buttons": list(WORKFLOW_BUTTON_KEYS), "button_permissions": {}},
                ]
            }
        return doc

    @router.post("", response_model=ServiceWorkflow)
    async def save_service_workflow(
        payload: SaveWorkflowInput,
        current: any = Depends(require_admin)
    ):
        """Admin defines or updates the workflow chart for one or multiple linked services."""
        now = now_utc()
        search_conds = []
        if payload.id and payload.id != "swf_default":
            search_conds.append({"id": payload.id})
        if payload.service_name:
            search_conds.append({"service_name": payload.service_name.strip()})
        if payload.service_id:
            search_conds.append({"service_id": payload.service_id})

        existing = await db.service_workflows.find_one({"$or": search_conds}, {"_id": 0}) if search_conds else None

        stages_dict = [s.dict() for s in payload.stages]
        for idx, s in enumerate(stages_dict):
            s["order"] = idx
            if not s.get("role") and s.get("post"):
                s["role"] = s["post"]
            if not s.get("post") and s.get("role"):
                s["post"] = s["role"]
            if not s.get("description") and s.get("action_performed"):
                s["description"] = s["action_performed"]
            if not s.get("action_performed") and s.get("description"):
                s["action_performed"] = s["description"]
            if not s.get("allowed_buttons"):
                s["allowed_buttons"] = list(WORKFLOW_BUTTON_KEYS)

        linked = payload.linked_services or []
        names = list(dict.fromkeys(
            ([payload.service_name.strip()] if payload.service_name else []) +
            [str(n).strip() for n in (payload.service_names or []) if n] +
            [str(ls.get("service_name")).strip() for ls in linked if isinstance(ls, dict) and ls.get("service_name")]
        ))

        if existing:
            updates = {
                "stages": stages_dict,
                "service_name": payload.service_name.strip(),
                "service_id": payload.service_id or existing.get("service_id"),
                "linked_services": linked,
                "service_names": names,
                "user_button_permissions": payload.user_button_permissions or {},
                "updated_at": now,
            }
            await db.service_workflows.update_one({"id": existing["id"]}, {"$set": updates})
            doc = await db.service_workflows.find_one({"id": existing["id"]}, {"_id": 0})
            await log_audit_entry(db, current, "service_workflows", "update", existing["id"], existing, doc)
            return ServiceWorkflow(**doc)
        else:
            wid = f"swf_{uuid.uuid4().hex[:10]}"
            doc = {
                "id": wid,
                "service_id": payload.service_id,
                "service_name": payload.service_name.strip(),
                "linked_services": linked,
                "service_names": names,
                "stages": stages_dict,
                "user_button_permissions": payload.user_button_permissions or {},
                "created_at": now,
                "updated_at": now,
            }
            await db.service_workflows.insert_one(doc)
            await log_audit_entry(db, current, "service_workflows", "create", wid, None, doc)
            return ServiceWorkflow(**doc)

    @router.delete("/{wid}")
    async def delete_service_workflow(wid: str, current: any = Depends(require_admin)):
        existing = await db.service_workflows.find_one({"id": wid}, {"_id": 0})
        if not existing:
            raise HTTPException(status_code=404, detail="Workflow not found")
        res = await db.service_workflows.delete_one({"id": wid})
        await log_audit_entry(db, current, "service_workflows", "delete", wid, existing, None)
        return {"ok": True, "deleted": res.deleted_count}

    return router
