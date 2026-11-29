import re
from pathlib import Path
from hashlib import sha256
import frappe
from frappe import _
from frappe.utils import cint, cstr


DOCUMENT_ROLE_INVOICE = "invoice"
DOCUMENT_ROLE_PREVIOUS_NOTICE = "previous_notice"
DOCUMENT_ROLE_SHARED_ATTACHMENT = "shared_attachment"

CANONICAL_SHARED_DOCUMENT_ROLES = {
    DOCUMENT_ROLE_INVOICE,
    DOCUMENT_ROLE_PREVIOUS_NOTICE,
}

ALL_SHARED_DOCUMENT_ROLES = {
    DOCUMENT_ROLE_INVOICE,
    DOCUMENT_ROLE_PREVIOUS_NOTICE,
    DOCUMENT_ROLE_SHARED_ATTACHMENT,
}

DOCUMENT_ROLE_LABELS = {
    DOCUMENT_ROLE_INVOICE: "فاتورة العملية",
    DOCUMENT_ROLE_PREVIOUS_NOTICE: "إشعار سابق للعملية",
    DOCUMENT_ROLE_SHARED_ATTACHMENT: "إشعار سابق للعملية",
}

DEFAULT_MAX_INVOICE_DOCUMENTS = 10
DEFAULT_MAX_PREVIOUS_NOTICE_DOCUMENTS = 10
MAX_SHARED_DOCUMENTS = DEFAULT_MAX_INVOICE_DOCUMENTS + DEFAULT_MAX_PREVIOUS_NOTICE_DOCUMENTS


SHARED_DOCUMENT_ALLOWED_EXTENSIONS = {
    ".pdf",

    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".gif",
    ".bmp",
    ".tif",
    ".tiff",
    ".heic",
    ".heif",
    ".avif",

    ".doc",
    ".docx",

    ".xls",
    ".xlsx",
}


def get_shared_document_limits() -> dict[str, int]:
    """Read configurable per-role limits from Archive Settings (defaults: 10 invoice + 10 previous_notice)."""
    try:
        from archive.archive.doctype.archive_settings.archive_settings import (
            get_operation_document_limits,
        )

        return get_operation_document_limits()
    except Exception:
        return {
            "invoice": DEFAULT_MAX_INVOICE_DOCUMENTS,
            "previous_notice": DEFAULT_MAX_PREVIOUS_NOTICE_DOCUMENTS,
            "total": DEFAULT_MAX_INVOICE_DOCUMENTS + DEFAULT_MAX_PREVIOUS_NOTICE_DOCUMENTS,
        }


def normalize_shared_document_role(
    raw_role: str | None,
    *,
    is_new_invoice: bool = False,
    default: str = DOCUMENT_ROLE_PREVIOUS_NOTICE,
) -> str:
    role = cstr(raw_role or "").strip().lower()
    if not role:
        return DOCUMENT_ROLE_INVOICE if is_new_invoice else default
    if role == DOCUMENT_ROLE_INVOICE:
        return DOCUMENT_ROLE_INVOICE
    if role == DOCUMENT_ROLE_PREVIOUS_NOTICE:
        return DOCUMENT_ROLE_PREVIOUS_NOTICE
    if role == DOCUMENT_ROLE_SHARED_ATTACHMENT:
        return DOCUMENT_ROLE_INVOICE if is_new_invoice else DOCUMENT_ROLE_PREVIOUS_NOTICE
    frappe.throw(
        _("نوع مستند العملية غير صالح: {0}").format(raw_role),
        frappe.ValidationError,
    )


def get_document_role_label(role: str | None) -> str:
    clean = cstr(role or "").strip().lower()
    return DOCUMENT_ROLE_LABELS.get(clean, "إشعار سابق للعملية")


_ARABIC_TO_ASCII_DIGITS = str.maketrans(
    "٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹",
    "01234567890123456789",
)
_UNSAFE_FILENAME_CHARS_RE = re.compile(r'[\\/:*?"<>|\s]+')
_MULTI_DASH_RE = re.compile(r"-{2,}")


def _sanitize_filename_segment(value: str | None) -> str:
    text = cstr(value or "").strip().translate(_ARABIC_TO_ASCII_DIGITS)
    if not text:
        return ""
    text = _UNSAFE_FILENAME_CHARS_RE.sub("-", text)
    text = _MULTI_DASH_RE.sub("-", text)
    return text.strip("-._ ")


def _resolve_document_extension(doc: dict) -> str:
    raw_ext = cstr(doc.get("file_extension") or "").strip().lower()
    if raw_ext:
        ext = raw_ext if raw_ext.startswith(".") else f".{raw_ext}"
    else:
        ext = (
            Path(cstr(doc.get("file_name") or "").strip()).suffix.lower()
            or Path(cstr(doc.get("file") or "").strip()).suffix.lower()
        )
    if ext and not ext.startswith("."):
        ext = f".{ext}"
    clean_ext = re.sub(r"[^a-z0-9.]", "", ext)
    if not clean_ext or clean_ext == ".":
        return ""
    return clean_ext


def _resolve_group_filename_prefix(operation_group: str) -> str:
    group_info = frappe.db.get_value(
        "Archive Operation Group",
        operation_group,
        ["name", "fiscal_year", "operation_no"],
        as_dict=True,
    )
    earliest_ops = frappe.get_all(
        "Archive Operation",
        filters={"operation_group": operation_group},
        fields=[
            "name",
            "fiscal_year",
            "operation_no",
            "is_blocked_operation",
            "fiscal_sequence",
            "serial_no",
        ],
        order_by="creation asc, name asc",
        limit_page_length=1,
    )
    earliest_op = earliest_ops[0] if earliest_ops else None

    fy = _sanitize_filename_segment(
        (group_info.get("fiscal_year") if group_info else None)
        or (earliest_op.get("fiscal_year") if earliest_op else None)
    )
    op_no = _sanitize_filename_segment(
        (group_info.get("operation_no") if group_info else None)
        or (earliest_op.get("operation_no") if earliest_op else None)
    )

    if op_no:
        ident = op_no
    elif earliest_op:
        seq = cint(earliest_op.get("fiscal_sequence")) or cint(earliest_op.get("serial_no"))
        if seq > 0:
            ident = f"محضورة-{seq}"
        else:
            ident = _sanitize_filename_segment(earliest_op.get("name")) or _sanitize_filename_segment(operation_group)
    else:
        ident = _sanitize_filename_segment(operation_group)

    if fy and ident:
        return f"{fy}-{ident}"
    return ident or fy or "عملية"


def sync_group_shared_document_names(
    operation_group: str,
    *,
    bump_cache: bool = True,
) -> dict[str, dict[str, object]]:
    """
    إعادة تسمية وإعادة ترقيم جميع مستندات العملية المشتركة (فاتورة العملية / إشعار سابق للعملية)
    داخل المجموعة الواحدة بشكل حتمي وموحّد:

      - فاتورة منفردة:  {السنة}-{رقم_العملية}-فاتورة.{ext}
      - فاتورة متعددة:  {السنة}-{رقم_العملية}-فاتورة-{1..N}.{ext}
      - فاتورة جديدة (استكمال): {السنة}-{رقم_العملية}-فاتورة_جديدة.{ext} (أو -{idx} عند التعدد ضمن تسلسل الفواتير)
      - إشعار سابق منفرد: {السنة}-{رقم_العملية}-إشعار_سابق.{ext}
      - إشعار سابق متعدد: {السنة}-{رقم_العملية}-إشعار_سابق-{1..M}.{ext}

    تحديث الاسم المنطقي (`file_name`) فقط دون المساس بالملف الفيزيائي (`file_url`) أو `uniqueness_key`.
    """
    clean_group = cstr(operation_group or "").strip()
    if not clean_group:
        return {}

    docs = frappe.get_all(
        "Archive Operation Document",
        filters={"operation_group": clean_group},
        fields=[
            "name",
            "document_role",
            "is_new_invoice",
            "file",
            "file_name",
            "file_extension",
            "creation",
        ],
        order_by="creation asc, name asc",
        limit_page_length=0,
    )
    if not docs:
        return {}

    prefix = _resolve_group_filename_prefix(clean_group)

    invoice_docs = []
    previous_notice_docs = []
    for doc in docs:
        norm_role = normalize_shared_document_role(
            doc.get("document_role"),
            is_new_invoice=bool(cint(doc.get("is_new_invoice"))),
        )
        if norm_role == DOCUMENT_ROLE_INVOICE:
            invoice_docs.append(doc)
        else:
            previous_notice_docs.append(doc)

    rename_map: dict[str, dict[str, object]] = {}
    any_changed = False

    def _assign_bucket(bucket_docs: list[dict], *, is_invoice_bucket: bool) -> None:
        nonlocal any_changed
        total = len(bucket_docs)
        for idx, doc in enumerate(bucket_docs, start=1):
            ext = _resolve_document_extension(doc)
            if is_invoice_bucket:
                role_tag = "فاتورة_جديدة" if cint(doc.get("is_new_invoice")) else "فاتورة"
            else:
                role_tag = "إشعار_سابق"

            if total == 1:
                new_name = f"{prefix}-{role_tag}{ext}"
            else:
                new_name = f"{prefix}-{role_tag}-{idx}{ext}"

            old_name = cstr(doc.get("file_name") or "").strip()
            changed = old_name != new_name
            if changed:
                frappe.db.set_value(
                    "Archive Operation Document",
                    doc["name"],
                    "file_name",
                    new_name,
                    update_modified=True,
                )
                any_changed = True

            rename_map[doc["name"]] = {
                "old_file_name": old_name,
                "new_file_name": new_name,
                "changed": changed,
            }

    _assign_bucket(invoice_docs, is_invoice_bucket=True)
    _assign_bucket(previous_notice_docs, is_invoice_bucket=False)

    if any_changed and bump_cache:
        try:
            from archive.api.swift_attachments_report import (
                bump_swift_attachments_report_cache,
            )

            bump_swift_attachments_report_cache()
        except Exception:
            pass

    return rename_map


def _get_file_extension(
    file_doc,
) -> str:

    file_name = cstr(
        file_doc.file_name
        or file_doc.file_url
    ).strip()

    return (
        Path(file_name)
        .suffix
        .lower()
    )


def _get_file_content_hash(
    file_doc,
) -> str:

    content_hash = cstr(
        file_doc.content_hash
    ).strip()

    if content_hash:
        return content_hash

    return sha256(
        cstr(
            file_doc.file_url
        ).encode(
            "utf-8"
        )
    ).hexdigest()


def validate_shared_document_file(
    file_doc,
):
    extension = (
        _get_file_extension(
            file_doc
        )
    )

    if (
        extension
        not in
        SHARED_DOCUMENT_ALLOWED_EXTENSIONS
    ):
        frappe.throw(
            _(
                "صيغة الملف غير مسموحة "
                "ضمن مستندات العملية: {0}"
            ).format(
                file_doc.file_name
            )
        )


def _lock_operation_group(
    operation_group,
):
    """
    نقفل صف المجموعة أثناء حساب العدد والإضافة أو إعادة التصنيف.
    هذا يمنع مستخدمين متزامنين من تجاوز الحد المسموح لنفس المجموعة.
    """

    result = frappe.db.sql(
        """
        SELECT name
        FROM `tabArchive Operation Group`
        WHERE name = %s
        FOR UPDATE
        """,
        (
            operation_group,
        ),
    )

    if not result:
        frappe.throw(
            _("مجموعة العملية غير موجودة.")
        )


def get_group_role_counts(operation_group: str) -> dict[str, int]:
    rows = frappe.get_all(
        "Archive Operation Document",
        filters={"operation_group": operation_group},
        fields=["document_role", "is_new_invoice"],
        limit_page_length=0,
    )
    counts = {
        DOCUMENT_ROLE_INVOICE: 0,
        DOCUMENT_ROLE_PREVIOUS_NOTICE: 0,
    }
    for row in rows:
        role = normalize_shared_document_role(
            row.get("document_role"),
            is_new_invoice=bool(cint(row.get("is_new_invoice"))),
        )
        counts[role] = counts.get(role, 0) + 1
    counts["total"] = counts[DOCUMENT_ROLE_INVOICE] + counts[DOCUMENT_ROLE_PREVIOUS_NOTICE]
    return counts


def create_shared_operation_documents(
    *,
    operation,
    file_docs,
    is_new_invoice: bool = False,
    default_role: str | None = None,
):
    """
    إنشاء المستندات المشتركة الجديدة المرتبطة بمجموعة العملية
    بتصنيفها المحدد (invoice = فاتورة العملية | previous_notice = إشعار سابق للعملية).

    السلوك Idempotent:
    - يمنع تكرار نفس محتوى الملف (content_hash) على مستوى المجموعة كاملة عبر الخانتين.
    - يطبّق حد كل خانة بشكل مستقل بناءً على Archive Settings، ولا يحظر الإضافة في خانة
      بسبب وجود ملفات سابقة زائدة عن الحد في الخانة الأخرى.
    """

    if not file_docs:
        return []

    operation_group = cstr(
        operation.operation_group
    ).strip()

    if not operation_group:
        frappe.throw(
            _(
                "العملية غير مرتبطة "
                "بمجموعة عملية."
            )
        )

    fallback_role = (
        DOCUMENT_ROLE_INVOICE
        if is_new_invoice
        else normalize_shared_document_role(default_role, default=DOCUMENT_ROLE_PREVIOUS_NOTICE)
    )

    # ========================================================
    # Validate & normalize entries first
    # ========================================================

    prepared_files = []
    seen_hashes = set()

    for entry in file_docs:
        if isinstance(entry, dict):
            file_doc = entry.get("file_doc")
            entry_is_new_invoice = bool(entry.get("is_new_invoice", is_new_invoice))
            entry_role = normalize_shared_document_role(
                entry.get("document_role"),
                is_new_invoice=entry_is_new_invoice,
                default=fallback_role,
            )
        elif isinstance(entry, tuple) and len(entry) >= 2:
            file_doc = entry[0]
            entry_is_new_invoice = bool(is_new_invoice)
            entry_role = normalize_shared_document_role(
                entry[1],
                is_new_invoice=entry_is_new_invoice,
                default=fallback_role,
            )
        else:
            file_doc = entry
            entry_is_new_invoice = bool(is_new_invoice)
            entry_role = fallback_role

        if not file_doc:
            continue

        validate_shared_document_file(file_doc)
        content_hash = _get_file_content_hash(file_doc)

        if content_hash in seen_hashes:
            continue
        seen_hashes.add(content_hash)

        prepared_files.append((file_doc, content_hash, entry_role, entry_is_new_invoice))

    if not prepared_files:
        return []

    # ========================================================
    # Lock group
    # ========================================================

    _lock_operation_group(operation_group)

    # ========================================================
    # Existing shared content & per-role counts across group
    # ========================================================

    existing_rows = frappe.get_all(
        "Archive Operation Document",
        filters={
            "operation_group": operation_group,
        },
        fields=[
            "content_hash",
            "document_role",
            "is_new_invoice",
        ],
        limit_page_length=0,
    )

    existing_hashes = set()
    role_counts = {
        DOCUMENT_ROLE_INVOICE: 0,
        DOCUMENT_ROLE_PREVIOUS_NOTICE: 0,
    }
    for row in existing_rows:
        ch = cstr(row.get("content_hash")).strip()
        if ch:
            existing_hashes.add(ch)
        r_norm = normalize_shared_document_role(
            row.get("document_role"),
            is_new_invoice=bool(cint(row.get("is_new_invoice"))),
        )
        role_counts[r_norm] = role_counts.get(r_norm, 0) + 1

    new_files = [
        item
        for item in prepared_files
        if item[1] not in existing_hashes
    ]

    if not new_files:
        return []

    # ========================================================
    # Per-bucket limits (from Archive Settings)
    # ========================================================

    limits = get_shared_document_limits()
    incoming_by_role = {
        DOCUMENT_ROLE_INVOICE: 0,
        DOCUMENT_ROLE_PREVIOUS_NOTICE: 0,
    }
    for _fd, _ch, role, _new_inv in new_files:
        incoming_by_role[role] = incoming_by_role.get(role, 0) + 1

    for role in (DOCUMENT_ROLE_INVOICE, DOCUMENT_ROLE_PREVIOUS_NOTICE):
        add_cnt = incoming_by_role.get(role, 0)
        if add_cnt <= 0:
            continue
        cur_cnt = role_counts.get(role, 0)
        max_allowed = limits[role]
        if cur_cnt + add_cnt > max_allowed:
            remaining = max(max_allowed - cur_cnt, 0)
            frappe.throw(
                _(
                    "يمكن إرفاق {0} ملفات كحد أقصى في حقل «{1}». المتاح حالياً: {2}."
                ).format(
                    max_allowed,
                    get_document_role_label(role),
                    remaining,
                )
            )

    # ========================================================
    # Create
    # ========================================================

    created = []

    for file_doc, _content_hash, role, entry_is_new_invoice in new_files:
        document = frappe.new_doc("Archive Operation Document")
        document.operation_group = operation_group
        document.source_operation = operation.name
        document.document_role = role
        document.is_new_invoice = 1 if entry_is_new_invoice else 0
        document.file = file_doc.file_url

        try:
            document.insert(ignore_permissions=True)
        except frappe.DuplicateEntryError:
            continue

        file_doc.db_set(
            {
                "attached_to_doctype": "Archive Operation Document",
                "attached_to_name": document.name,
                "attached_to_field": "file",
            },
            update_modified=False,
        )

        created.append(document)

    if created:
        rename_map = sync_group_shared_document_names(operation_group)
        for document in created:
            info = rename_map.get(document.name)
            if info and info.get("new_file_name"):
                document.file_name = cstr(info["new_file_name"]).strip()

    return created


def reclassify_shared_operation_documents(
    *,
    operation,
    role_changes,
):
    """
    نقل تصنيف مستندات العملية المشتركة المحفوظة بين:
      - invoice (فاتورة العملية)
      - previous_notice (إشعار سابق للعملية)

    قواعد الحماية:
    - المستند يجب أن يتبع نفس operation_group.
    - لا يُعاد رفع الملف ولا يُمس سجل File أو uniqueness_key.
    - السحب من خانة ممتلئة (حتى لو كانت قديمة وفوق الحد) إلى خانة بها متّسع مسموح دائماً.
    - يُمنع فقط النقل إلى خانة مستقبِلة سيتجاوز عددها الصافي حدّها المسموح في Archive Settings.
    """

    if not role_changes:
        return []

    operation_group = cstr(operation.operation_group).strip()
    if not operation_group:
        frappe.throw(_("العملية غير مرتبطة بمجموعة عملية."))

    normalized_map: dict[str, str] = {}
    if isinstance(role_changes, dict):
        items = [{"name": k, "document_role": v} for k, v in role_changes.items()]
    elif isinstance(role_changes, list):
        items = role_changes
    else:
        frappe.throw(_("بيانات نقل تصنيف المستندات غير صحيحة."))

    for item in items:
        if not isinstance(item, dict):
            frappe.throw(_("بيانات أحد المستندات المطلوب نقل تصنيفها غير صحيحة."))
        doc_name = cstr(item.get("name") or item.get("document") or "").strip()
        raw_role = cstr(item.get("document_role") or item.get("target_role") or "").strip().lower()
        if not doc_name:
            continue
        if raw_role not in CANONICAL_SHARED_DOCUMENT_ROLES:
            frappe.throw(_("نوع المستند المستهدف غير صالح: {0}").format(raw_role))
        normalized_map[doc_name] = raw_role

    if not normalized_map:
        return []

    _lock_operation_group(operation_group)

    group_docs = frappe.get_all(
        "Archive Operation Document",
        filters={"operation_group": operation_group},
        fields=["name", "file", "file_name", "document_role", "is_new_invoice"],
        limit_page_length=0,
    )
    docs_by_name = {d.name: d for d in group_docs}

    missing = [n for n in normalized_map if n not in docs_by_name]
    if missing:
        frappe.throw(
            _("أحد مستندات العملية المطلوب نقل تصنيفها غير موجود أو لا يتبع مجموعة هذه العملية.")
        )

    current_counts = {
        DOCUMENT_ROLE_INVOICE: 0,
        DOCUMENT_ROLE_PREVIOUS_NOTICE: 0,
    }
    post_counts = {
        DOCUMENT_ROLE_INVOICE: 0,
        DOCUMENT_ROLE_PREVIOUS_NOTICE: 0,
    }
    effective_moves = []

    for doc_name, doc in docs_by_name.items():
        cur_role = normalize_shared_document_role(
            doc.get("document_role"),
            is_new_invoice=bool(cint(doc.get("is_new_invoice"))),
        )
        target_role = normalized_map.get(doc_name, cur_role)
        current_counts[cur_role] = current_counts.get(cur_role, 0) + 1
        post_counts[target_role] = post_counts.get(target_role, 0) + 1
        if target_role != cur_role:
            effective_moves.append((doc, cur_role, target_role))

    if not effective_moves:
        return []

    limits = get_shared_document_limits()
    for role in (DOCUMENT_ROLE_INVOICE, DOCUMENT_ROLE_PREVIOUS_NOTICE):
        if post_counts[role] > current_counts[role] and post_counts[role] > limits[role]:
            remaining = max(limits[role] - current_counts[role], 0)
            frappe.throw(
                _(
                    "لا يمكن نقل الملفات إلى حقل «{0}»؛ الحد الأقصى المسموح به هو {1} (المتاح حالياً: {2})."
                ).format(
                    get_document_role_label(role),
                    limits[role],
                    remaining,
                )
            )

    moved_results = []
    for doc, from_role, to_role in effective_moves:
        frappe.db.set_value(
            "Archive Operation Document",
            doc.name,
            "document_role",
            to_role,
            update_modified=True,
        )
        moved_results.append(
            {
                "document": doc.name,
                "old_file_name": cstr(doc.file_name).strip(),
                "file_name": cstr(doc.file_name).strip(),
                "file_url": doc.file,
                "from_role": from_role,
                "to_role": to_role,
                "from_label": get_document_role_label(from_role),
                "to_label": get_document_role_label(to_role),
                "is_new_invoice": bool(cint(doc.get("is_new_invoice"))),
                "operation_group": operation_group,
            }
        )

    if moved_results:
        rename_map = sync_group_shared_document_names(
            operation_group,
            bump_cache=False,
        )
        for item in moved_results:
            info = rename_map.get(item["document"])
            if info and info.get("new_file_name"):
                new_fn = cstr(info["new_file_name"]).strip()
                item["new_file_name"] = new_fn
                item["file_name"] = new_fn
            else:
                item["new_file_name"] = item["file_name"]
        try:
            from archive.api.swift_attachments_report import (
                bump_swift_attachments_report_cache,
            )

            bump_swift_attachments_report_cache()
        except Exception:
            pass

    return moved_results


def delete_shared_operation_documents(
    *,
    operation,
    document_names,
):
    """
    حذف مستندات العملية المشتركة المحفوظة على مستوى الـGroup (سواء كانت فاتورة أو إشعار سابق).
    """

    if not document_names:
        return []

    operation_group = cstr(
        operation.operation_group
    ).strip()

    if not operation_group:
        frappe.throw(
            _(
                "العملية غير مرتبطة بمجموعة عملية."
            )
        )

    normalized_names = []
    seen_names = set()

    for document_name in document_names:
        document_name = cstr(document_name).strip()
        if not document_name or document_name in seen_names:
            continue
        seen_names.add(document_name)
        normalized_names.append(document_name)

    if not normalized_names:
        return []

    _lock_operation_group(operation_group)

    documents = frappe.get_all(
        "Archive Operation Document",
        filters={
            "name": ["in", normalized_names],
            "operation_group": operation_group,
            "document_role": ["in", list(ALL_SHARED_DOCUMENT_ROLES)],
        },
        fields=[
            "name",
            "file",
            "file_name",
            "document_role",
            "is_new_invoice",
            "operation_group",
            "source_operation",
        ],
        limit_page_length=0,
    )

    documents_by_name = {document.name: document for document in documents}

    missing_names = [
        document_name
        for document_name in normalized_names
        if document_name not in documents_by_name
    ]

    if missing_names:
        frappe.throw(
            _(
                "أحد مستندات العملية المطلوب حذفها "
                "غير موجود أو لا يتبع مجموعة هذه العملية."
            )
        )

    deleted_documents = []

    for document_name in normalized_names:
        document = documents_by_name[document_name]
        norm_role = normalize_shared_document_role(
            document.get("document_role"),
            is_new_invoice=bool(cint(document.get("is_new_invoice"))),
        )

        file_rows = frappe.get_all(
            "File",
            filters={
                "attached_to_doctype": "Archive Operation Document",
                "attached_to_name": document.name,
                "attached_to_field": "file",
            },
            fields=[
                "name",
                "file_name",
                "file_url",
            ],
            limit_page_length=0,
        )

        if len(file_rows) > 1:
            frappe.throw(
                _(
                    "وجد أكثر من سجل File مرتبط "
                    "بالمستند {0}. تم إيقاف الحذف "
                    "لحماية البيانات."
                ).format(
                    document.name
                )
            )

        file_row = file_rows[0] if file_rows else None

        deleted_documents.append(
            {
                "document": document.name,
                "file_name": document.file_name or (file_row.file_name if file_row else None),
                "file_url": document.file,
                "document_role": norm_role,
                "document_role_label": get_document_role_label(norm_role),
                "operation_group": operation_group,
            }
        )

        frappe.delete_doc(
            "Archive Operation Document",
            document.name,
            ignore_permissions=True,
        )

        if file_row and frappe.db.exists("File", file_row.name):
            frappe.delete_doc(
                "File",
                file_row.name,
                ignore_permissions=True,
            )

    if deleted_documents:
        sync_group_shared_document_names(operation_group)

    return deleted_documents
