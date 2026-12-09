"""
Non-Destructive Cloud Object Storage Migration Script for TDSC OMS.

Reads existing files from MongoDB `app_storage` (and local `uploads/`) and
idempotently copies them into the configured S3-compatible private bucket,
optionally updating referencing document metadata (`storage_key`, `storage_bucket`,
`storage_provider`, `checksum_sha256`).

SAFETY GUARANTEE:
- NEVER deletes or modifies any record in `db.app_storage`.
- Defaults to `--dry-run` mode unless `--execute` is explicitly supplied.

Usage:
  python migrate_app_storage_to_s3.py                 # Safe dry-run preview
  python migrate_app_storage_to_s3.py --execute       # Copy blobs to S3 + link metadata
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict

from dotenv import load_dotenv
from pymongo import MongoClient

from storage_service import ObjectStorageService, guess_content_type, sanitize_filename

ROOT_DIR = Path(__file__).resolve().parent


def infer_owner(path: str, rec: Dict[str, Any]) -> tuple[str, str]:
    norm = (path or "").replace("\\", "/").lstrip("/")
    if rec.get("cid"):
        return "customer", str(rec["cid"])
    if rec.get("uid"):
        return "user", str(rec["uid"])
    parts = norm.split("/")
    if "customer_docs" in parts:
        idx = parts.index("customer_docs")
        if idx + 1 < len(parts):
            return "customer", parts[idx + 1]
    if "documents" in parts:
        idx = parts.index("documents")
        if idx + 1 < len(parts):
            return "doc_folder", parts[idx + 1]
    return "legacy_app_storage", str(rec.get("doc_id") or "")


def main():
    parser = argparse.ArgumentParser(description="Safely migrate app_storage blobs to S3-compatible private bucket")
    parser.add_argument("--execute", action="store_true", help="Actually upload objects to S3 (default is dry-run)")
    parser.add_argument("--limit", type=int, default=0, help="Optional max records to process")
    args = parser.parse_args()

    load_dotenv(ROOT_DIR / ".env")
    mongo_url = os.environ["MONGO_URL"]
    db_name = os.environ.get("DB_NAME", "triveni_fms")
    client = MongoClient(mongo_url)
    db = client[db_name]

    svc = ObjectStorageService(ROOT_DIR / "uploads", ROOT_DIR)
    status = svc.status_summary()
    print("Storage configuration:", json.dumps(status, indent=2))

    if args.execute and not svc.is_s3_enabled:
        raise SystemExit(
            "ERROR: --execute requires S3 env vars (OBJECT_STORAGE_BUCKET, OBJECT_STORAGE_ACCESS_KEY_ID, OBJECT_STORAGE_SECRET_ACCESS_KEY)."
        )

    total = db.app_storage.count_documents({})
    print(f"Found {total} records in {db_name}.app_storage (read-only source).")

    cursor = db.app_storage.find({})
    if args.limit > 0:
        cursor = cursor.limit(args.limit)

    report = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "mode": "EXECUTE" if args.execute else "DRY_RUN",
        "db_name": db_name,
        "bucket": status["bucket"],
        "total_scanned": 0,
        "already_in_s3": 0,
        "uploaded": 0,
        "metadata_linked": 0,
        "skipped_no_data": 0,
        "errors": [],
    }

    for rec in cursor:
        report["total_scanned"] += 1
        legacy_path = rec.get("path") or ""
        raw = rec.get("data")
        if not raw:
            report["skipped_no_data"] += 1
            continue

        raw_bytes = bytes(raw)
        fname = sanitize_filename(rec.get("filename") or legacy_path.rsplit("/", 1)[-1])
        ct = rec.get("content_type") or guess_content_type(fname)
        skey = svc.legacy_path_to_key(legacy_path)
        sha256_hex = hashlib.sha256(raw_bytes).hexdigest()
        owner_type, owner_id = infer_owner(legacy_path, rec)

        if not args.execute:
            if report["total_scanned"] <= 10:
                print(f"[DRY-RUN] {legacy_path} -> s3://{status['bucket']}/{skey} ({len(raw_bytes)} bytes, {ct})")
            continue

        try:
            existing_head = svc.head_s3_object(skey)
            if existing_head and existing_head.get("size") == len(raw_bytes):
                report["already_in_s3"] += 1
                meta = {
                    "storage_provider": svc.cfg.provider,
                    "storage_bucket": svc.cfg.bucket,
                    "storage_key": skey,
                    "original_filename": fname,
                    "mime_type": ct,
                    "file_size": len(raw_bytes),
                    "checksum_sha256": sha256_hex,
                    "owner_type": owner_type,
                    "owner_id": owner_id,
                }
            else:
                meta = svc.put_bytes(
                    storage_key=skey,
                    data=raw_bytes,
                    content_type=ct,
                    owner_type=owner_type,
                    owner_id=owner_id,
                    original_filename=fname,
                    uploaded_by="migration_script",
                )
                report["uploaded"] += 1

            # Update referencing metadata ONLY (never touch db.app_storage)
            doc_id = rec.get("doc_id")
            if owner_type == "customer" and owner_id and doc_id:
                res = db.customers.update_one(
                    {"id": owner_id, "documents.id": doc_id},
                    {"$set": {
                        "documents.$.storage_key": meta["storage_key"],
                        "documents.$.storage_bucket": meta["storage_bucket"],
                        "documents.$.storage_provider": meta["storage_provider"],
                        "documents.$.checksum_sha256": meta["checksum_sha256"],
                    }},
                )
                if res.modified_count:
                    report["metadata_linked"] += 1
            elif legacy_path.startswith("documents/"):
                res = db.doc_files.update_one(
                    {"file_path": legacy_path},
                    {"$set": {
                        "storage_key": meta["storage_key"],
                        "storage_bucket": meta["storage_bucket"],
                        "storage_provider": meta["storage_provider"],
                        "checksum_sha256": meta["checksum_sha256"],
                    }},
                )
                if res.modified_count:
                    report["metadata_linked"] += 1
        except Exception as exc:
            report["errors"].append({"path": legacy_path, "error": str(exc)})

    backups_dir = ROOT_DIR / "backups"
    backups_dir.mkdir(parents=True, exist_ok=True)
    out_file = backups_dir / f"s3_migration_{report['mode'].lower()}_{datetime.now(timezone.utc).strftime('%Y%m%d_%H%M%S')}.json"
    out_file.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"\nReport written to {out_file}")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
