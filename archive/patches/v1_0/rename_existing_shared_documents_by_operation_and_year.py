from __future__ import annotations

import frappe
from frappe.utils import cstr


def execute() -> None:
	"""
	Idempotent production patch:
	Applies the standardized operation+year sequential display filename convention
	(`{fiscal_year}-{operation_no}-فاتورة[-N].ext`, `{fiscal_year}-{operation_no}-فاتورة_جديدة[-N].ext`,
	`{fiscal_year}-{operation_no}-إشعار_سابق[-N].ext`) to all existing
	`Archive Operation Document` records across every operation group without
	modifying physical files on disk (`file_url`) or `uniqueness_key`.
	"""
	if not frappe.db.table_exists("Archive Operation Document"):
		return

	from archive.domain.shared_documents import sync_group_shared_document_names

	group_rows = frappe.db.sql(
		"""
		SELECT DISTINCT operation_group
		FROM `tabArchive Operation Document`
		WHERE IFNULL(operation_group, '') != ''
		ORDER BY operation_group ASC
		""",
		as_list=True,
	)

	any_renamed = False
	for row in group_rows:
		group_name = cstr(row[0] if row else "").strip()
		if not group_name:
			continue
		rename_map = sync_group_shared_document_names(
			group_name,
			bump_cache=False,
		)
		if any(info.get("changed") for info in rename_map.values()):
			any_renamed = True

	if any_renamed:
		try:
			from archive.api.swift_attachments_report import (
				bump_swift_attachments_report_cache,
			)

			bump_swift_attachments_report_cache()
		except Exception:
			pass
