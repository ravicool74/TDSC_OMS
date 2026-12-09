"""
Post-Migration Verification Script for TDSC OMS S3 Object Storage.

Verifies that every `app_storage` record exists in the configured S3-compatible
private bucket with matching byte length (and optional SHA-256 verification).
Read-only across both MongoDB `app_storage` and S3.

Usage:
  python verify_s3_migration.py                # Fast HeadObject size verification
  python verify_s3_migration.py --full-sha256  # Full download + SHA-256 verification
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path

from dotenv import load_dotenv
from pymongo import MongoClient

from storage_service import ObjectStorageService

ROOT_DIR = Path(__file__).resolve().parent


def main():
    parser = argparse.ArgumentParser(description="Verify migrated S3 objects against MongoDB app_storage")
    parser.add_argument("--full-sha256", action="store_true", help="Download objects from S3 and compare SHA-256 digests")
    args = parser.parse_args()

    load_dotenv(ROOT_DIR / ".env")
    client = MongoClient(os.environ["MONGO_URL"])
    db = client[os.environ.get("DB_NAME", "triveni_fms")]

    svc = ObjectStorageService(ROOT_DIR / "uploads", ROOT_DIR)
    if not svc.is_s3_enabled:
        raise SystemExit("ERROR: S3 credentials are not configured; cannot verify remote bucket.")

    total = db.app_storage.count_documents({})
    verified = 0
    missing = []
    size_mismatch = []
    hash_mismatch = []

    projection = {"path": 1, "size": 1, "data": 1} if args.full_sha256 else {"path": 1, "size": 1}
    for rec in db.app_storage.find({}, projection):
        legacy_path = rec.get("path") or ""
        expected_size = int(rec.get("size") or (len(rec["data"]) if rec.get("data") else 0))
        skey = svc.legacy_path_to_key(legacy_path)
        head = svc.head_s3_object(skey)
        if not head:
            missing.append({"path": legacy_path, "expected_key": skey})
            continue
        if expected_size and head["size"] != expected_size:
            size_mismatch.append({"path": legacy_path, "expected": expected_size, "actual": head["size"]})
            continue
        if args.full_sha256 and rec.get("data"):
            expected_sha = hashlib.sha256(bytes(rec["data"])).hexdigest()
            s3_bytes, _ = svc.get_bytes_with_fallback(skey)
            actual_sha = hashlib.sha256(s3_bytes).hexdigest()
            if actual_sha != expected_sha:
                hash_mismatch.append({"path": legacy_path, "expected_sha": expected_sha, "actual_sha": actual_sha})
                continue
        verified += 1

    summary = {
        "total_app_storage": total,
        "verified": verified,
        "missing_count": len(missing),
        "size_mismatch_count": len(size_mismatch),
        "hash_mismatch_count": len(hash_mismatch),
        "safe_to_archive_legacy": total == verified and not missing and not size_mismatch and not hash_mismatch,
        "missing_sample": missing[:10],
        "size_mismatch_sample": size_mismatch[:10],
        "hash_mismatch_sample": hash_mismatch[:10],
    }
    print(json.dumps(summary, indent=2))
    if not summary["safe_to_archive_legacy"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
