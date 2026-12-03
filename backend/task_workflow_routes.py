import uuid
from datetime import datetime, timezone
from typing import List, Optional, Any
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from security_vault import log_audit_entry, now_utc
from notification_routes import send_system_notification

from service_workflow_routes import find_workflow_for_service, resolve_user_stage_buttons, WORKFLOW_BUTTON_KEYS

WORKFLOW_STAGES = [
    {"index": 0, "name": "Data Entry Operator", "role_key": "data_entry_operator", "post": "Data Entry Operator"},
    {"index": 1, "name": "Accountant", "role_key": "accountant", "post": "Accountant"},
    {"index": 2, "name": "Manager", "role_key": "manager", "post": "Branch Manager"},
    {"index": 3, "name": "Admin", "role_key": "admin", "post": "Admin"},
]

class WorkflowActionInput(BaseModel):
    action: str  # send_next_level, back_previous_level, finish, reopen, update, approve, reject, forward, return, comment
    remarks: Optional[str] = None
    target_stage_index: Optional[int] = None
    assigned_user_id: Optional[str] = None
    service_item_index: Optional[int] = None  # For multi-service single voucher task execution
    new_status: Optional[str] = None

class WorkflowHistoryItem(BaseModel):
    id: str
    action: str
    from_stage: str
    to_stage: str
    action_by_id: str
    action_by_name: str
    action_by_role: str
    remarks: Optional[str] = None
    service_name: Optional[str] = None
    timestamp: datetime = Field(default_factory=now_utc)

class EnhancedTask(BaseModel):
    id: str
    task_id: Optional[str] = None
    task_no: Optional[str] = None
    title: str
    description: Optional[str] = None
    customer_id: Optional[str] = None
    customer_code: Optional[str] = None
    customer_name: Optional[str] = None
    project: Optional[str] = None
    branch: Optional[str] = None
    priority: str = "medium"  # urgent, high, medium, low
    start_date: Optional[str] = None
    due_date: Optional[str] = None
    assigned_user: Optional[str] = None
    assigned_name: Optional[str] = None
    assignee_id: Optional[str] = None
    assignee_name: Optional[str] = None
    assigned_user_ids: List[str] = Field(default_factory=list)
    status: str = "todo"
    
    task_category: Optional[str] = "task_followup"
    service_id: Optional[str] = None
    service_name: Optional[str] = None
    service_names: List[str] = Field(default_factory=list)
    service_items: List[dict] = Field(default_factory=list)
    assistant_branch_managers: List[dict] = Field(default_factory=list)
    task_leaders: List[dict] = Field(default_factory=list)
    workflow_stages: List[dict] = Field(default_factory=list)
    chat_participants: List[str] = Field(default_factory=list)
    
    total_amount: Optional[float] = 0
    paid_amount: Optional[float] = 0
    dues_amount: Optional[float] = 0
    voucher_no: Optional[str] = None
    voucher_date: Optional[str] = None
    deadline: Optional[str] = None
    
    current_stage_index: int = 0
    current_stage_name: str = "Data Entry Operator"
    workflow_history: List[WorkflowHistoryItem] = Field(default_factory=list)
    remarks: Optional[str] = None
    created_at: Any = Field(default_factory=now_utc)
    updated_at: Any = Field(default_factory=now_utc)

class CreateTaskInput(BaseModel):
    title: str
    description: Optional[str] = None
    customer_id: Optional[str] = None
    project: Optional[str] = None
    branch: Optional[str] = None
    priority: str = "medium"
    start_date: Optional[str] = None
    due_date: Optional[str] = None
    assigned_user: Optional[str] = None
    remarks: Optional[str] = None
    task_category: Optional[str] = "task_followup"
    service_id: Optional[str] = None
    service_name: Optional[str] = None
    chat_participants: Optional[List[str]] = None

def make_task_workflow_router(db, get_current_user, require_admin, require_admin_or_manager):
    router = APIRouter(prefix="/tasks-workflow", tags=["tasks-workflow"])

    async def get_next_task_id() -> str:
        counter = await db.counters.find_one_and_update(
            {"_id": "task_id"},
            {"$inc": {"seq": 1}},
            upsert=True,
            return_document=True
        )
        seq = counter.get("seq", 1)
        return f"TDSC-TSK-{seq:06d}"

    @router.get("", response_model=List[EnhancedTask])
    async def list_tasks(
        q: Optional[str] = Query(None),
        status: Optional[str] = Query(None),
        priority: Optional[str] = Query(None),
        branch: Optional[str] = Query(None),
        stage: Optional[str] = Query(None),
        assigned_user: Optional[str] = Query(None),
        category: Optional[str] = Query(None),
        current: any = Depends(get_current_user)
    ):
        query = {}
        if status: query["status"] = status
        if priority: query["priority"] = priority
        if branch: query["branch"] = branch
        if stage: query["current_stage_name"] = stage
        if assigned_user: query["assigned_user"] = assigned_user
        if category: query["task_category"] = category

        and_conds = []
        # Non-admin / non-manager users see their own assigned tasks (including multi-service Task Leader & ABM assignments)
        if current.role not in ("admin", "manager", "super_admin"):
            and_conds.append({
                "$or": [
                    {"assigned_user": current.user_id},
                    {"assignee_id": current.user_id},
                    {"assigned_user_ids": current.user_id},
                    {"created_by": current.user_id},
                    {"chat_participants": current.user_id},
                    {"service_items.task_leader_id": current.user_id},
                    {"service_items.abm_id": current.user_id},
                ]
            })

        if q:
            regex = {"$regex": q.strip(), "$options": "i"}
            and_conds.append({
                "$or": [
                    {"title": regex},
                    {"task_id": regex},
                    {"task_no": regex},
                    {"customer_name": regex},
                    {"customer_code": regex},
                    {"project": regex},
                    {"description": regex},
                    {"service_name": regex},
                ]
            })

        if and_conds:
            query["$and"] = and_conds

        docs = await db.tasks.find(query, {"_id": 0}).sort("created_at", -1).to_list(500)
        res = []
        for d in docs:
            # Ensure workflow fields exist
            if "task_id" not in d:
                d["task_id"] = d.get("task_no") or d.get("id")
            if "current_stage_index" not in d:
                d["current_stage_index"] = 0
                d["current_stage_name"] = "Data Entry Operator"
            if "workflow_history" not in d:
                d["workflow_history"] = []
            res.append(EnhancedTask(**d))
        return res

    @router.post("", response_model=EnhancedTask)
    async def create_task(payload: CreateTaskInput, current: any = Depends(get_current_user)):
        task_id = await get_next_task_id()
        now = now_utc()
        
        cname, ccode = None, None
        if payload.customer_id:
            cust = await db.customers.find_one({"$or": [{"id": payload.customer_id}, {"customer_code": payload.customer_id}]})
            if cust:
                cname = cust.get("name")
                ccode = cust.get("customer_code")

        as_name = None
        if payload.assigned_user:
            u = await db.users.find_one({"user_id": payload.assigned_user})
            if u: as_name = u.get("name")

        # Resolve workflow stages for service
        resolved_stages = []
        if payload.service_name or payload.project:
            svc_name = payload.service_name or payload.project
            swf = await db.service_workflows.find_one(
                {"$or": [{"service_name": svc_name}, {"service_id": payload.service_id}]},
                {"_id": 0}
            )
            if swf and swf.get("stages"):
                resolved_stages = swf["stages"]

        first_stage_name = resolved_stages[0]["name"] if resolved_stages else WORKFLOW_STAGES[0]["name"]

        doc = payload.dict()
        doc.update({
            "id": f"tsk_{uuid.uuid4().hex[:12]}",
            "task_id": task_id,
            "task_no": task_id,
            "customer_name": cname,
            "customer_code": ccode,
            "assigned_name": as_name,
            "status": "assigned" if payload.assigned_user else "pending",
            "current_stage_index": 0,
            "current_stage_name": first_stage_name,
            "workflow_stages": resolved_stages,
            "chat_participants": payload.chat_participants or ([payload.assigned_user] if payload.assigned_user else []),
            "workflow_history": [{
                "id": f"wh_{uuid.uuid4().hex[:8]}",
                "action": "create",
                "from_stage": "Start",
                "to_stage": first_stage_name,
                "action_by_id": current.user_id,
                "action_by_name": current.name,
                "action_by_role": current.role,
                "remarks": "Task registered",
                "timestamp": now
            }],
            "created_by": current.user_id,
            "created_at": now,
            "updated_at": now,
        })

        await db.tasks.insert_one(doc)
        await log_audit_entry(db, current, "tasks", "create", task_id, None, doc)

        # Send notification to assigned user
        if payload.assigned_user:
            await send_system_notification(
                db=db,
                title="New Task Assigned",
                message=f"You have been assigned task '{payload.title}' ({task_id})",
                notif_type="task",
                recipient_id=payload.assigned_user,
                link=f"/tasks/{doc['id']}"
            )

        return EnhancedTask(**doc)

    @router.get("/{tid}/permissions")
    async def get_workflow_button_permissions(
        tid: str,
        service_item_index: Optional[int] = Query(None),
        current: any = Depends(get_current_user)
    ):
        """Resolve which of the 7 workflow action buttons are enabled for the current user."""
        task = await db.tasks.find_one({"$or": [{"id": tid}, {"task_id": tid}, {"task_no": tid}]}, {"_id": 0})
        if not task:
            raise HTTPException(status_code=404, detail="Task not found")

        svc_items = task.get("service_items") or []
        if service_item_index is not None and 0 <= service_item_index < len(svc_items):
            item = svc_items[service_item_index]
            svc_name = item.get("service_name")
            svc_id = item.get("service_id")
            stages = item.get("workflow_stages") or []
            curr_idx = int(item.get("current_stage_index") or 0)
        else:
            svc_name = task.get("service_name") or task.get("task_type_name") or task.get("project")
            svc_id = task.get("service_id")
            stages = task.get("workflow_stages") or task.get("stages") or []
            curr_idx = int(task.get("current_stage_index") or 0)

        swf = await find_workflow_for_service(db, svc_name, svc_id)
        if not stages and swf:
            stages = swf.get("stages") or []
        if not stages:
            stages = WORKFLOW_STAGES

        if curr_idx >= len(stages):
            curr_idx = max(0, len(stages) - 1)
        stage_def = stages[curr_idx] if stages else {}

        allowed = resolve_user_stage_buttons(current, stage_def, swf)
        return {
            "task_id": task.get("id"),
            "service_name": svc_name,
            "current_stage_index": curr_idx,
            "current_stage_name": stage_def.get("name"),
            "allowed_buttons": allowed,
        }

    @router.post("/{tid}/action", response_model=EnhancedTask)
    async def perform_workflow_action(
        tid: str,
        payload: WorkflowActionInput,
        current: any = Depends(get_current_user)
    ):
        """Execute workflow action: send_next_level, back_previous_level, finish, reopen, update, approve, forward, return, reject."""
        task = await db.tasks.find_one({"$or": [{"id": tid}, {"task_id": tid}, {"task_no": tid}]})
        if not task:
            raise HTTPException(status_code=404, detail="Task not found")

        svc_items = list(task.get("service_items") or [])
        s_idx = payload.service_item_index
        using_sub_item = (s_idx is not None and 0 <= s_idx < len(svc_items))

        if using_sub_item:
            sub_item = dict(svc_items[s_idx])
            target_svc_name = sub_item.get("service_name")
            target_svc_id = sub_item.get("service_id")
            active_stages = sub_item.get("workflow_stages") or []
            curr_idx = int(sub_item.get("current_stage_index") or 0)
            curr_status = sub_item.get("status") or "todo"
        else:
            target_svc_name = task.get("service_name") or task.get("task_type_name") or task.get("project")
            target_svc_id = task.get("service_id")
            active_stages = task.get("workflow_stages") or task.get("stages") or []
            curr_idx = int(task.get("current_stage_index") or 0)
            curr_status = task.get("status") or "todo"

        swf = await find_workflow_for_service(db, target_svc_name, target_svc_id)
        if not active_stages and swf and swf.get("stages"):
            active_stages = swf["stages"]
        if not active_stages:
            active_stages = WORKFLOW_STAGES

        total_stages = len(active_stages)
        if curr_idx >= total_stages:
            curr_idx = max(0, total_stages - 1)

        current_stage_def = active_stages[curr_idx]
        from_stage = current_stage_def.get("name", f"Stage {curr_idx+1}")
        act = payload.action.lower().strip()

        # Permission enforcement against Admin workflow button controls
        perm_map = {
            "send_next_level": "send_next_level",
            "approve": "send_next_level",
            "forward": "send_next_level",
            "back_previous_level": "back_previous_level",
            "return": "back_previous_level",
            "back": "back_previous_level",
            "finish": "finish",
            "complete": "finish",
            "reopen": "reopen",
            "update": "update",
            "comment": "update",
        }
        required_perm = perm_map.get(act)
        if required_perm:
            allowed_btns = resolve_user_stage_buttons(current, current_stage_def, swf)
            if required_perm not in allowed_btns:
                raise HTTPException(
                    status_code=403,
                    detail=f"Permission denied: Admin has restricted '{required_perm.replace('_', ' ').title()}' button control for your account."
                )

        to_idx = curr_idx
        to_stage = from_stage
        status = curr_status
        now = now_utc()

        if act in ("send_next_level", "approve"):
            if curr_idx < total_stages - 1:
                to_idx = curr_idx + 1
                to_stage = active_stages[to_idx].get("name", f"Stage {to_idx+1}")
                status = "doing"
            else:
                to_stage = "Completed"
                status = "done"
        elif act == "forward":
            if payload.target_stage_index is not None and 0 <= payload.target_stage_index < total_stages:
                to_idx = payload.target_stage_index
            else:
                to_idx = min(total_stages - 1, curr_idx + 1)
            to_stage = active_stages[to_idx].get("name", f"Stage {to_idx+1}")
            status = "doing"
        elif act in ("back_previous_level", "return", "back"):
            act = "back_previous_level"
            if payload.target_stage_index is not None and 0 <= payload.target_stage_index < total_stages:
                to_idx = payload.target_stage_index
            else:
                to_idx = max(0, curr_idx - 1)
            to_stage = active_stages[to_idx].get("name", f"Stage {to_idx+1}")
            status = "doing" if to_idx > 0 else "todo"
        elif act in ("finish", "complete"):
            act = "finish"
            to_idx = max(0, total_stages - 1)
            to_stage = "Completed"
            status = "done"
        elif act == "reopen":
            to_idx = 0
            to_stage = active_stages[0].get("name", "Stage 1")
            status = "doing"
        elif act in ("update", "comment"):
            if payload.target_stage_index is not None and 0 <= payload.target_stage_index < total_stages:
                to_idx = payload.target_stage_index
                to_stage = active_stages[to_idx].get("name", f"Stage {to_idx+1}")
            if payload.new_status in ("todo", "doing", "done"):
                status = payload.new_status
        elif act == "reject":
            status = "rejected"
            to_stage = f"Rejected at {from_stage}"
        else:
            raise HTTPException(status_code=400, detail=f"Invalid action: {act}")

        history_entry = {
            "id": f"wh_{uuid.uuid4().hex[:8]}",
            "action": act,
            "from_stage": from_stage,
            "to_stage": to_stage,
            "action_by_id": current.user_id,
            "action_by_name": current.name,
            "action_by_role": current.role,
            "remarks": payload.remarks,
            "service_name": target_svc_name,
            "timestamp": now
        }

        updates: dict = {"updated_at": now}

        if using_sub_item:
            sub_item["current_stage_index"] = to_idx
            sub_item["current_stage_name"] = to_stage if status != "rejected" else from_stage
            sub_item["status"] = status
            sub_item["workflow_stages"] = active_stages
            sub_hist = list(sub_item.get("workflow_history") or [])
            sub_hist.append(history_entry)
            sub_item["workflow_history"] = sub_hist
            svc_items[s_idx] = sub_item
            updates["service_items"] = svc_items

            # Derive overall parent task status from all service items
            item_statuses = [it.get("status", "todo") for it in svc_items]
            if all(st in ("done", "completed") for st in item_statuses):
                overall_status = "done"
            elif any(st in ("doing", "in_progress", "done", "completed") for st in item_statuses):
                overall_status = "doing"
            elif all(st == "rejected" for st in item_statuses):
                overall_status = "rejected"
            else:
                overall_status = "todo"
            updates["status"] = overall_status
            if s_idx == 0 or len(svc_items) == 1:
                updates["current_stage_index"] = to_idx
                updates["current_stage_name"] = to_stage if status != "rejected" else from_stage
                updates["workflow_stages"] = active_stages
        else:
            updates["status"] = status
            updates["current_stage_index"] = to_idx
            updates["current_stage_name"] = to_stage if status != "rejected" else from_stage
            updates["workflow_stages"] = active_stages

        if payload.assigned_user_id:
            u = await db.users.find_one({"user_id": payload.assigned_user_id})
            if u:
                updates["assigned_user"] = u["user_id"]
                updates["assigned_name"] = u.get("name")
                updates["assignee_id"] = u["user_id"]
                updates["assignee_name"] = u.get("name")

        update_op: dict = {"$set": updates, "$push": {"workflow_history": history_entry}}
        if payload.assigned_user_id:
            update_op["$addToSet"] = {
                "assigned_user_ids": payload.assigned_user_id,
                "chat_participants": payload.assigned_user_id,
            }

        await db.tasks.update_one({"id": task["id"]}, update_op)

        # Automated Chat Bot notification message into task_chats
        label_map = {
            "send_next_level": ("✅", "SEND NEXT LEVEL"),
            "approve": ("✅", "APPROVED TO NEXT"),
            "forward": ("⏩", "FORWARDED"),
            "back_previous_level": ("↩️", "BACK PREVIOUS LEVEL"),
            "finish": ("🏁", "FINISHED"),
            "reopen": ("🔄", "REOPENED"),
            "update": ("📝", "UPDATED"),
            "comment": ("💬", "UPDATED"),
            "reject": ("❌", "REJECTED"),
        }
        emoji, action_title = label_map.get(act, ("📌", act.upper()))
        svc_prefix = f"[{target_svc_name}] " if target_svc_name else ""
        chat_msg_text = f"{emoji} {svc_prefix}[{action_title}] {from_stage} → {to_stage}\nBy: {current.name} ({current.role})"
        if payload.remarks:
            chat_msg_text += f"\nRemarks: {payload.remarks}"

        sys_chat_doc = {
            "id": f"msg_{uuid.uuid4().hex[:12]}",
            "task_id": task["id"],
            "sender_id": current.user_id,
            "sender_name": "Workflow Engine",
            "sender_role": "system",
            "message": chat_msg_text,
            "attachment": None,
            "is_system": True,
            "timestamp": now,
        }
        await db.task_chats.insert_one(sys_chat_doc)

        updated = await db.tasks.find_one({"id": task["id"]}, {"_id": 0})
        await log_audit_entry(db, current, "tasks", f"workflow_{act}", task.get("task_id") or task.get("task_no"), task, history_entry)
        
        return EnhancedTask(**updated)

    return router
