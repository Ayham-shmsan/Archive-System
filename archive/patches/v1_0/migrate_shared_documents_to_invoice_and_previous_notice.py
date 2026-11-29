from __future__ import annotations

from hashlib import sha256

import frappe
from frappe.utils import cint, cstr


def execute() -> None:
	"""
	Idempotent production migration patch:
	1. Seed Archive Settings default limits (10 invoice + 10 previous_notice) if missing/unset.
	2. Classify all legacy `shared_attachment` rows in `Archive Operation Document`:
	   - `is_new_invoice = 1` -> `document_role = 'invoice'`
	   - `is_new_invoice = 0` -> `document_role = 'previous_notice'`
	3. Normalize any legacy `uniqueness_key` starting with `invoice:` to
	   `attachment:<operation_group>:<content_hash>` so multiple invoice files per group are supported
	   while preserving content-hash deduplication across both buckets.
	"""
	# 1. Seed default per-bucket limits in Archive Settings
	if frappe.db.exists("DocType", "Archive Settings"):
		existing_map = {
			row[0]: row[1]
			for row in frappe.db.sql(
				"SELECT field, value FROM `tabSingles` WHERE doctype = 'Archive Settings'"
			)
		}
		for fieldname, default_val in (
			("max_operation_invoice_documents", 10),
			("max_operation_previous_notice_documents", 10),
		):
			cur = existing_map.get(fieldname)
			if fieldname not in existing_map or cstr(cur).strip() in ("", "0"):
				frappe.db.set_single_value(
					"Archive Settings",
					fieldname,
					default_val,
					update_modified=False,
				)

	if not frappe.db.table_exists("Archive Operation Document"):
		return

	# 2. Migrate legacy shared_attachment documents
	# 2a. Confirmed new invoices (is_new_invoice = 1) -> invoice
	frappe.db.sql(
		"""
		UPDATE `tabArchive Operation Document`
		SET document_role = 'invoice'
		WHERE document_role = 'shared_attachment'
		  AND IFNULL(is_new_invoice, 0) = 1
		"""
	)

	# 2b. All other legacy shared attachments -> previous_notice
	frappe.db.sql(
		"""
		UPDATE `tabArchive Operation Document`
		SET document_role = 'previous_notice'
		WHERE (document_role = 'shared_attachment' OR IFNULL(document_role, '') = '')
		  AND IFNULL(is_new_invoice, 0) = 0
		"""
	)

	# 3. Normalize any legacy `invoice:<group>` uniqueness keys to `attachment:<group>:<hash>`
	legacy_key_rows = frappe.db.sql(
		"""
		SELECT name, operation_group, content_hash, file, uniqueness_key
		FROM `tabArchive Operation Document`
		WHERE uniqueness_key LIKE 'invoice:%'
		   OR IFNULL(uniqueness_key, '') = ''
		""",
		as_dict=True,
	)
	for row in legacy_key_rows:
		group_name = cstr(row.get("operation_group")).strip()
		content_hash = cstr(row.get("content_hash")).strip()
		if not content_hash:
			file_url = cstr(row.get("file")).strip()
			content_hash = sha256(file_url.encode("utf-8")).hexdigest()
		target_key = f"attachment:{group_name}:{content_hash}"
		# Guard against an unlikely pre-existing hash collision in the same group
		conflict = frappe.db.sql(
			"""
			SELECT name
			FROM `tabArchive Operation Document`
			WHERE uniqueness_key = %s
			  AND name != %s
			LIMIT 1
			""",
			(target_key, row.name),
		)
		if conflict:
			target_key = f"attachment:{group_name}:{content_hash}:{row.name}"
		frappe.db.set_value(
			"Archive Operation Document",
			row.name,
			{
				"content_hash": content_hash,
				"uniqueness_key": target_key,
			},
			update_modified=False,
		)
