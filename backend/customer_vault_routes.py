import os
import uuid
from datetime import datetime, timezone, date
from typing import List, Optional, Dict, Any
from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile, File, Form, Header, Response
from fastapi.responses import RedirectResponse
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field
from security_vault import encrypt_credential, decrypt_credential, mask_credential, log_audit_entry, now_utc
from role_routes import has_effective_matrix_permission, is_admin_or_super
from storage_service import validate_upload_bytes, guess_content_type, sanitize_filename

MAX_FILE_SIZE = 10 * 1024 * 1024  # 10 MB
ALLOWED_EXTENSIONS = {".pdf", ".jpg", ".jpeg", ".png", ".webp", ".doc", ".docx", ".xls", ".xlsx", ".csv"}

PORTAL_PASSWORD_FIELDS = {
    "eproc2_password", "gst_password", "pmgsy_password", "railway_password",
    "ireps_password", "cpp_password", "epfo_password", "iso_password",
    "gem_password", "other_portal_password"
}

class RevealCredentialRequest(BaseModel):
    field: str

class RevealCredentialResponse(BaseModel):
    field: str
    value: Optional[str]
    customer_code: Optional[str]
    customer_name: Optional[str]

class ExpiryAlertItem(BaseModel):
    customer_id: str
    customer_code: Optional[str]
    customer_name: str
    item_type: str  # document, dsc, encryption
    title: str
    category: Optional[str] = None
    expiry_date: str
    days_left: int
    alert_level: str  # expired, 7_days, 15_days, 30_days

class ExpiryAlertsSummary(BaseModel):
    total_alerts: int
    expired_count: int
    seven_days_count: int
    fifteen_days_count: int
    thirty_days_count: int
    alerts: List[ExpiryAlertItem]

def parse_any_date(val: Optional[str]) -> Optional[date]:
    """Parse date from various formats including 'Monday, 10 April, 2028 12:21:10 AM', ISO, and DD-MM-YYYY."""
    if not val or not str(val).strip():
        return None
    s = str(val).strip()
    formats = [
        "%A, %d %B, %Y %I:%M:%S %p",
        "%A, %d %b, %Y %I:%M:%S %p",
        "%d %B, %Y %I:%M:%S %p",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%d %I:%M:%S %p",
        "%Y-%m-%d",
        "%d-%m-%Y %H:%M:%S",
        "%d-%m-%Y",
        "%d/%m/%Y %H:%M:%S",
        "%d/%m/%Y",
    ]
    for fmt in formats:
        try:
            return datetime.strptime(s, fmt).date()
        except Exception:
            pass
    import re
    m = re.search(r"(\d{4})-(\d{2})-(\d{2})", s)
    if m:
        try:
            return datetime(int(m.group(1)), int(m.group(2)), int(m.group(3))).date()
        except Exception:
            pass
    m = re.search(r"(\d{1,2})[-/](\d{1,2})[-/](\d{4})", s)
    if m:
        try:
            return datetime(int(m.group(3)), int(m.group(2)), int(m.group(1))).date()
        except Exception:
            pass
    return None

async def compute_document_expiry_alerts(db) -> ExpiryAlertsSummary:
    """Retrieve upcoming and expired documents, DSCs, and encryption certificates."""
    today = date.today()
    alerts: List[ExpiryAlertItem] = []

    cursor = db.customers.find(
        {"$or": [
            {"dsc_expired_date": {"$ne": None, "$ne": ""}},
            {"encryption_expired_date": {"$ne": None, "$ne": ""}},
            {"documents.expiry_date": {"$ne": None, "$ne": ""}},
        ]},
        {"id": 1, "customer_code": 1, "name": 1, "dsc_expired_date": 1, "encryption_expired_date": 1, "documents": 1}
    )

    async for doc in cursor:
        cid = doc.get("id")
        code = doc.get("customer_code")
        cname = doc.get("name", "Unknown")

        # Check DSC expiry
        dsc_exp = doc.get("dsc_expired_date")
        if dsc_exp:
            try:
                exp_dt = parse_any_date(dsc_exp)
                if exp_dt:
                    delta = (exp_dt - today).days
                    if delta <= 30:
                        level = "expired" if delta <= 0 else "7_days" if delta <= 7 else "15_days" if delta <= 15 else "30_days"
                        alerts.append(ExpiryAlertItem(
                            customer_id=cid, customer_code=code, customer_name=cname,
                            item_type="dsc", title="Digital Signature (DSC)", category="DSC",
                            expiry_date=dsc_exp, days_left=delta, alert_level=level
                        ))
            except Exception:
                pass

        # Check Encryption expiry
        enc_exp = doc.get("encryption_expired_date")
        if enc_exp:
            try:
                exp_dt = parse_any_date(enc_exp)
                if exp_dt:
                    delta = (exp_dt - today).days
                    if delta <= 30:
                        level = "expired" if delta <= 0 else "7_days" if delta <= 7 else "15_days" if delta <= 15 else "30_days"
                        alerts.append(ExpiryAlertItem(
                            customer_id=cid, customer_code=code, customer_name=cname,
                            item_type="encryption", title="Encryption Certificate", category="DSC",
                            expiry_date=enc_exp, days_left=delta, alert_level=level
                        ))
            except Exception:
                pass

        # Check Document attachments
        for d in doc.get("documents", []):
            doc_exp = d.get("expiry_date")
            if doc_exp:
                try:
                    exp_dt = parse_any_date(doc_exp)
                    if exp_dt:
                        delta = (exp_dt - today).days
                        if delta <= 30:
                            level = "expired" if delta <= 0 else "7_days" if delta <= 7 else "15_days" if delta <= 15 else "30_days"
                            alerts.append(ExpiryAlertItem(
                                customer_id=cid, customer_code=code, customer_name=cname,
                                item_type="document", title=d.get("name", "Document"),
                                category=d.get("category", "General"),
                                expiry_date=doc_exp, days_left=delta, alert_level=level
                            ))
                except Exception:
                    pass


    alerts.sort(key=lambda x: x.days_left)

    expired_count = sum(1 for a in alerts if a.alert_level == "expired")
    seven_days_count = sum(1 for a in alerts if a.alert_level == "7_days")
    fifteen_days_count = sum(1 for a in alerts if a.alert_level == "15_days")
    thirty_days_count = sum(1 for a in alerts if a.alert_level == "30_days")

    return ExpiryAlertsSummary(
        total_alerts=len(alerts),
        expired_count=expired_count,
        seven_days_count=seven_days_count,
        fifteen_days_count=fifteen_days_count,
        thirty_days_count=thirty_days_count,
        alerts=alerts
    )

def make_customer_vault_router(db, get_current_user, require_admin_or_manager, storage_service=None, sync_db_getter=None, enrich_user_fn=None):
    router = APIRouter(prefix="/customers", tags=["customer-vault"])

    @router.post("/{cid}/credentials/reveal", response_model=RevealCredentialResponse)
    async def reveal_credential(
        cid: str,
        payload: RevealCredentialRequest,
        current: any = Depends(require_admin_or_manager)
    ):
        """Reveal customer portal password and record an immutable audit trail entry."""
        field = payload.field.strip()
        if field not in PORTAL_PASSWORD_FIELDS:
            raise HTTPException(status_code=400, detail=f"Invalid credential field: {field}")

        cust = await db.customers.find_one({"$or": [{"id": cid}, {"customer_code": cid}]})
        if not cust:
            raise HTTPException(status_code=404, detail="Customer not found")

        encrypted_val = cust.get(field)
        decrypted_val = decrypt_credential(encrypted_val) if encrypted_val else None

        # Log audit entry
        await log_audit_entry(
            db=db,
            user=current,
            module="customer_vault",
            action="reveal_credential",
            record_id=cust.get("customer_code") or cust.get("id"),
            old_value=None,
            new_value={"field": field, "customer_name": cust.get("name")},
        )

        return RevealCredentialResponse(
            field=field,
            value=decrypted_val,
            customer_code=cust.get("customer_code"),
            customer_name=cust.get("name")
        )

    @router.get("/document-expiry-alerts", response_model=ExpiryAlertsSummary)
    @router.get("/alerts/document-expiry", response_model=ExpiryAlertsSummary)
    async def get_document_expiry_alerts(current: any = Depends(get_current_user)):
        return await compute_document_expiry_alerts(db)

    async def _require_customer_doc_perm(current: Any, action: str, cid: str):
        if not has_effective_matrix_permission(current, "customers", action):
            await log_audit_entry(
                db=db, user=current, module="customer_documents", action=f"{action}_denied",
                record_id=cid, old_value=None, new_value={"reason": "user_matrix_denied"}
            )
            raise HTTPException(
                status_code=403,
                detail=f"User Matrix permission '{action}' required on Contractors Directory documents",
            )

    @router.post("/{cid}/documents")
    async def upload_customer_document(
        cid: str,
        file: UploadFile = File(...),
        category: str = Form("Other"),
        doc_type: str = Form("validity"),
        document_no: Optional[str] = Form(None),
        document_date: Optional[str] = Form(None),
        issue_date: Optional[str] = Form(None),
        expiry_date: Optional[str] = Form(None),
        remarks: Optional[str] = Form(None),
        description: Optional[str] = Form(None),
        current: any = Depends(get_current_user)
    ):
        """Upload customer document (tagged office_internal) strictly requiring User Matrix add/edit right."""
        if not (has_effective_matrix_permission(current, "customers", "add") or has_effective_matrix_permission(current, "customers", "edit")):
            await _require_customer_doc_perm(current, "add", cid)
        cust = await db.customers.find_one({"$or": [{"id": cid}, {"customer_code": cid}]})
        if not cust:
            raise HTTPException(status_code=404, detail="Customer not found")

        content = await file.read()
        safe_name, _ = validate_upload_bytes(file.filename, content, MAX_FILE_SIZE, ALLOWED_EXTENSIONS)
        doc_id = f"cdoc_{uuid.uuid4().hex[:10]}"
        ct = guess_content_type(safe_name, file.content_type)

        if storage_service is not None:
            storage_key = storage_service.build_key("customer_docs", cust["id"], safe_name, item_id=doc_id)
            meta = await run_in_threadpool(
                storage_service.put_bytes,
                storage_key,
                content,
                ct,
                "customer",
                cust["id"],
                file.filename or safe_name,
                getattr(current, "user_id", None),
                "sensitive_kyc",
            )
            file_path = meta["storage_key"]
        else:
            storage_dir = os.path.join("uploads", "customer_docs", cust["id"])
            os.makedirs(storage_dir, exist_ok=True)
            file_path = os.path.join(storage_dir, f"{doc_id}_{safe_name}")
            with open(file_path, "wb") as f:
                f.write(content)
            meta = {}

        effective_issue = issue_date or document_date
        doc_entry = {
            "id": doc_id,
            "name": file.filename or safe_name,
            "category": category,
            "doc_type": doc_type,
            "document_no": document_no,
            "document_date": effective_issue,
            "issue_date": effective_issue,
            "expiry_date": expiry_date if doc_type == "validity" else None,
            "remarks": remarks,
            "description": description or (file.filename or safe_name),
            "size": len(content),
            "size_mb": round(len(content) / (1024 * 1024), 2),
            "content_type": ct,
            "file_path": file_path,
            "uploaded_by_id": getattr(current, "user_id", None),
            "uploaded_by_role": getattr(current, "role", None),
            "visibility": "office_internal",
            "uploaded_at": now_utc(),
            **meta,
        }

        await db.customers.update_one({"_id": cust["_id"]}, {"$push": {"documents": doc_entry}})
        await log_audit_entry(
            db=db, user=current, module="customer_documents", action="upload",
            record_id=cust.get("id") or cid, old_value=None,
            new_value={"doc_id": doc_id, "name": file.filename, "category": category, "doc_type": doc_type, "expiry_date": expiry_date}
        )
        return {"ok": True, "document": doc_entry}

    @router.patch("/{cid}/documents/{doc_id}")
    @router.put("/{cid}/documents/{doc_id}")
    async def update_customer_document(
        cid: str,
        doc_id: str,
        file: Optional[UploadFile] = File(None),
        category: Optional[str] = Form(None),
        doc_type: Optional[str] = Form(None),
        document_no: Optional[str] = Form(None),
        document_date: Optional[str] = Form(None),
        issue_date: Optional[str] = Form(None),
        expiry_date: Optional[str] = Form(None),
        remarks: Optional[str] = Form(None),
        description: Optional[str] = Form(None),
        current: any = Depends(get_current_user)
    ):
        """Update metadata or replace file for an existing customer document (requires edit right)."""
        await _require_customer_doc_perm(current, "edit", cid)
        cust = await db.customers.find_one({"$or": [{"id": cid}, {"customer_code": cid}]})
        if not cust:
            raise HTTPException(status_code=404, detail="Customer not found")

        docs = cust.get("documents", [])
        target = next((d for d in docs if d.get("id") == doc_id), None)
        if not target:
            raise HTTPException(status_code=404, detail="Document not found")

        updates: Dict[str, Any] = {"updated_at": now_utc()}
        if category is not None:
            updates["category"] = category
        if doc_type is not None:
            updates["doc_type"] = doc_type
        if document_no is not None:
            updates["document_no"] = document_no
        effective_issue = issue_date if issue_date is not None else document_date
        if effective_issue is not None:
            updates["document_date"] = effective_issue
            updates["issue_date"] = effective_issue
        if expiry_date is not None:
            updates["expiry_date"] = expiry_date
        if remarks is not None:
            updates["remarks"] = remarks
        if description is not None:
            updates["description"] = description

        if file and file.filename:
            content = await file.read()
            safe_name, _ = validate_upload_bytes(file.filename, content, MAX_FILE_SIZE, ALLOWED_EXTENSIONS)
            ct = guess_content_type(safe_name, file.content_type)
            old_key = target.get("storage_key") or target.get("file_path")

            if storage_service is not None:
                storage_key = storage_service.build_key("customer_docs", cust["id"], safe_name, item_id=doc_id)
                meta = await run_in_threadpool(
                    storage_service.put_bytes,
                    storage_key,
                    content,
                    ct,
                    "customer",
                    cust["id"],
                    file.filename or safe_name,
                    getattr(current, "user_id", None),
                    "sensitive_kyc",
                )
                file_path = meta["storage_key"]
                if old_key and old_key != file_path:
                    await run_in_threadpool(storage_service.delete_object, old_key)
                updates.update(meta)
            else:
                storage_dir = os.path.join("uploads", "customer_docs", cust["id"])
                os.makedirs(storage_dir, exist_ok=True)
                file_path = os.path.join(storage_dir, f"{doc_id}_{safe_name}")
                with open(file_path, "wb") as f:
                    f.write(content)

            updates["name"] = file.filename or safe_name
            updates["size"] = len(content)
            updates["size_mb"] = round(len(content) / (1024 * 1024), 2)
            updates["content_type"] = ct
            updates["file_path"] = file_path

        # Update document in array
        set_dict = {f"documents.$.{k}": v for k, v in updates.items()}
        await db.customers.update_one({"_id": cust["_id"], "documents.id": doc_id}, {"$set": set_dict})

        updated_cust = await db.customers.find_one({"_id": cust["_id"]})
        updated_doc = next((d for d in updated_cust.get("documents", []) if d.get("id") == doc_id), None)
        await log_audit_entry(
            db=db, user=current, module="customer_documents", action="update",
            record_id=cust.get("id") or cid, old_value=target, new_value=updated_doc
        )
        return {"ok": True, "document": updated_doc}

    @router.get("/{cid}/documents/{doc_id}/download")
    async def download_customer_document(
        cid: str,
        doc_id: str,
        token: Optional[str] = None,
        download: bool = Query(False),
        disposition: Optional[str] = Query(None),
        format: Optional[str] = Query(None),
        authorization: Optional[str] = Header(None)
    ):
        """Authenticated, role-authorized download/preview for customer KYC documents via signed URL or safe fallback."""
        if not authorization and token:
            authorization = f"Bearer {token}"
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(status_code=401, detail="Missing authorization")
        tok = authorization.split(" ", 1)[1].strip()
        session = await db.user_sessions.find_one({"session_token": tok}, {"_id": 0})
        if not session:
            raise HTTPException(status_code=401, detail="Invalid session")

        user_doc = await db.users.find_one({"user_id": session.get("user_id")}, {"_id": 0, "password_hash": 0})
        if not user_doc:
            raise HTTPException(status_code=401, detail="User not found")
        if enrich_user_fn is not None:
            user_doc = await enrich_user_fn(user_doc)

        cust = await db.customers.find_one({"$or": [{"id": cid}, {"customer_code": cid}]})
        if not cust:
            raise HTTPException(status_code=404, detail="Customer not found")

        docs = cust.get("documents", [])
        target = next((d for d in docs if d.get("id") == doc_id), None)
        if not target:
            raise HTTPException(status_code=404, detail="Document not found")

        # Strict RBAC: Super Admin & Admin bypass; non-admin staff obey User Matrix; Customer only sees customer_owned self-uploads
        role = user_doc.get("role", "employee")
        uid = user_doc.get("user_id")
        if not is_admin_or_super(user_doc):
            if role == "customer":
                owns_cust = (user_doc.get("customer_id") == cust.get("id") or uid == cust.get("customer_user_id"))
                is_cust_owned = (target.get("visibility") == "customer_owned" and target.get("uploaded_by_id") == uid)
                has_cp_right = has_effective_matrix_permission(user_doc, "customer_documents", "download")
                if not (owns_cust and is_cust_owned and has_cp_right):
                    await log_audit_entry(
                        db=db, user=user_doc, module="customer_documents", action="download_denied",
                        record_id=cust.get("id") or cid, old_value=None,
                        new_value={"doc_id": doc_id, "reason": "office_internal_or_no_role_right"}
                    )
                    raise HTTPException(status_code=403, detail="Office internal documents cannot be accessed by customers")
            else:
                if not has_effective_matrix_permission(user_doc, "customers", "download"):
                    await log_audit_entry(
                        db=db, user=user_doc, module="customer_documents", action="download_denied",
                        record_id=cust.get("id") or cid, old_value=None,
                        new_value={"doc_id": doc_id, "reason": "user_matrix_denied"}
                    )
                    raise HTTPException(status_code=403, detail="User Matrix view/download right required for contractor documents")

        storage_key = target.get("storage_key") or target.get("file_path", "")
        filename = sanitize_filename(target.get("original_filename") or target.get("name", "document"))
        ct = target.get("mime_type") or target.get("content_type") or guess_content_type(filename)
        disp = "attachment" if (download or disposition == "attachment") else "inline"

        await log_audit_entry(
            db=db,
            user=user_doc,
            module="customer_documents",
            action="download" if disp == "attachment" else "preview",
            record_id=cust.get("id") or cid,
            old_value=None,
            new_value={"doc_id": doc_id, "name": filename, "category": target.get("category")},
        )

        if storage_service is not None and storage_service.is_s3_enabled and storage_key:
            for cand_key in (storage_key, storage_service.legacy_path_to_key(storage_key)):
                signed = await run_in_threadpool(
                    storage_service.generate_presigned_get_url,
                    cand_key,
                    filename,
                    ct,
                    disp,
                    True,
                    None,
                    True,
                )
                if signed:
                    signed_url, ttl = signed
                    if format == "json":
                        return {
                            "url": signed_url,
                            "expires_in": ttl,
                            "filename": filename,
                            "content_type": ct,
                            "storage_key": cand_key,
                        }
                    return RedirectResponse(
                        url=signed_url,
                        status_code=307,
                        headers={"Cache-Control": "no-store, private"},
                    )

        if storage_service is not None:
            sync_db = sync_db_getter() if sync_db_getter else None
            try:
                data, ct = await run_in_threadpool(
                    storage_service.get_bytes_with_fallback,
                    storage_key,
                    sync_db,
                    doc_id,
                    target.get("name", filename),
                )
            except HTTPException:
                # Try async Motor fallback if sync_db was not passed
                rec = await db.app_storage.find_one({
                    "$or": [
                        {"path": storage_key},
                        {"doc_id": doc_id},
                        {"filename": target.get("name", filename)},
                    ]
                })
                if rec and rec.get("data"):
                    data = bytes(rec["data"])
                    ct = rec.get("content_type") or ct
                else:
                    raise
        else:
            raise HTTPException(status_code=404, detail="Storage service unavailable")

        if format == "json":
            return {
                "url": f"/api/customers/{cid}/documents/{doc_id}/download?token={tok}&disposition={disp}",
                "expires_in": 90,
                "filename": filename,
                "content_type": ct,
                "legacy_fallback": True,
            }

        return Response(
            content=data,
            media_type=ct,
            headers={
                "Content-Disposition": f'{disp}; filename="{filename}"',
                "Content-Length": str(len(data)),
                "Cache-Control": "no-store, private",
                "Access-Control-Allow-Origin": "*",
            }
        )

    @router.delete("/{cid}/documents/{doc_id}")
    async def delete_customer_document(
        cid: str,
        doc_id: str,
        current: any = Depends(get_current_user)
    ):
        """Delete customer document metadata and cloud S3 object cleanly (requires delete right)."""
        await _require_customer_doc_perm(current, "delete", cid)
        cust = await db.customers.find_one({"$or": [{"id": cid}, {"customer_code": cid}]})
        if not cust:
            raise HTTPException(status_code=404, detail="Customer not found")

        docs = cust.get("documents", [])
        target = next((d for d in docs if d.get("id") == doc_id), None)
        if not target:
            raise HTTPException(status_code=404, detail="Document not found")

        target_key = target.get("storage_key") or target.get("file_path")
        if storage_service is not None and target_key:
            await run_in_threadpool(storage_service.delete_object, target_key)
        else:
            try:
                if os.path.exists(target.get("file_path", "")):
                    os.remove(target["file_path"])
            except Exception:
                pass

        await db.customers.update_one({"_id": cust["_id"]}, {"$pull": {"documents": {"id": doc_id}}})
        await log_audit_entry(
            db=db, user=current, module="customer_documents", action="delete",
            record_id=cust.get("id") or cid, old_value=target, new_value=None
        )
        return {"ok": True, "deleted": True}

    return router
