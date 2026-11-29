import frappe
from frappe import _
from pathlib import Path
from frappe.utils import getdate, now_datetime , cstr,cint
from typing import Any
from archive.api.operation_timeline import (
    log_operation_event,
    can_view_operation_timeline,
)
from archive.services.uploaded_files import (
    delete_temporary_uploaded_files,
    delete_unattached_file,
    get_unattached_uploaded_file,
)

from archive.services.operation_permissions import (
    can_attach_incomplete_invoice,
    can_edit_imported_operation_fields,
    can_manage_operation_attachments,
    can_preview_operation_attachments,
    can_re_extract_operation_data,
    require_operations_screen_access,
)
from archive.api.operation_search import (
    get_dynamic_operation_search_text,
    search_operation_names,
)

from archive.domain.shared_documents import (
    DOCUMENT_ROLE_INVOICE,
    DOCUMENT_ROLE_PREVIOUS_NOTICE,
    MAX_SHARED_DOCUMENTS,
    create_shared_operation_documents,
    delete_shared_operation_documents,
    get_document_role_label,
    get_group_role_counts,
    get_shared_document_limits,
    normalize_shared_document_role,
    reclassify_shared_operation_documents,
    sync_group_shared_document_names,
)
from archive.api.pdf_parser import (
    extract_operation_data
    as extract_pdf_operation_data,
)
from archive.archive.doctype.archive_operation.archive_operation import (
    make_operation_no_hash,
    normalize_final_swift_required,
    normalize_operation_no,
)
from archive.services.fiscal_year_permissions import (
    format_fiscal_display_no,
    get_screen_fiscal_context,
    has_fiscal_permission,
    require_fiscal_permission,
    resolve_fiscal_year_filter,
    resolve_target_fiscal_year_for_create,
)


MANUAL_FIELD_LABELS = {
    "customer":
        "اسم العميل",

    "customer_rate":
        "سعر العميل",

    "customer_rate_type":
        "نوع عمولة العميل",
    "customer_rate_amount":
        "مبلغ التسعير",
    "replacement_note":
        "ملاحظة البدل",
    "customer_rate_currency":
        "عملة سعر العميل",

    "from_account":
        "عن طريق",

    "request_date":
        "تاريخ الطلب",

    "execution_datetime":
        "تاريخ تنفيذ العملية",

    "swift_code":
        "رمز SWIFT",

    "country":
        "الجهة (الدولة)",

    "transferring_bank":
        "اسم البنك المحول",

    "user_notes":
        "ملاحظات العميل",

    "final_swift_required":
        "السويفت النهائي مطلوب",
}

PDF_EXTRACTED_FIELD_LABELS = {
    "sender_account":
        "رقم حساب المرسل",

    "beneficiary_account":
        "رقم حساب المستفيد",

    "amount":
        "المبلغ",

    "currency":
        "العملة",

    "bank_transfer_rate":
        "سعر البنك المحول",

    "beneficiary_name":
        "اسم المستفيد",

    "beneficiary_bank":
        "اسم بنك المستفيد",

    "execution_datetime":
        "تاريخ تنفيذ العملية",

    "reference_no":
        "رقم المرجع",

    "sender_name":
        "اسم المرسل",

    "notes":
        "ملاحظات التحويل",
}
# ============================================================
# Operation fields
# الحقول التي يسمح باستقبالها عند إنشاء عملية جديدة
# ============================================================

OPERATION_FIELDS = {
    "operation_no",
    "customer",
    "amount",
    "currency",
    "customer_rate",
    "customer_rate_type",
    "customer_rate_amount",
    "replacement_note",
    "customer_rate_currency",
    "beneficiary_name",
    "beneficiary_account",
    "beneficiary_bank",
    "swift_code",
    "country",
    "sender_name",
    "sender_account",
    "execution_datetime",
    "transferring_bank",
    "request_date",
    "from_account",
    "reference_no",
    "bank_transfer_rate",
    "notes",
    "allow_duplicate_operation_no",
    "is_blocked_operation",
    "final_swift_required",
    "user_notes",
}
MAX_FINAL_SWIFT_FILES = 10

FINAL_SWIFT_ALLOWED_EXTENSIONS = {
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
    ".xlsx",
    ".xls",
    ".docx",
    ".doc"
}

# ============================================================
# Operation statuses
# ============================================================

VALID_STATUSES = (
    "معلقة",
    "غير مؤكدة",
    "مؤكدة",
    "مرتجعة",
    "محضورة",
)


STATUS_ACTION_TRANSITIONS = {
    "معلقة": (),

    "غير مؤكدة": (
        "معلقة",
        "مؤكدة",
        "مرتجعة",
        "محضورة",
    ),

    "مؤكدة": (
        "معلقة",
        "غير مؤكدة",
        "مرتجعة",
        "محضورة",
    ),

    "مرتجعة": (
        "معلقة",
        "غير مؤكدة",
        "مؤكدة",
        "محضورة",
    ),

    "محضورة": (
        "معلقة",
        "غير مؤكدة",
        "مؤكدة",
        "مرتجعة",
    ),
}


# للتوافق مع أي كود قديم يعتمد عليها.
ACTION_STATUSES = VALID_STATUSES


def get_allowed_status_transitions(
    current_status: str,
) -> tuple[str, ...]:
    """
    الحالات التي يسمح الوصول إليها من زر الإجراءات.

    قاعدة الانتقال موجودة هنا فقط حتى لا تتكرر
    داخل الواجهة أو الـ API.
    """

    current_status = (
        current_status or ""
    ).strip()

    return STATUS_ACTION_TRANSITIONS.get(
        current_status,
        (),
    )

# def build_file_event_title(
#     *,
#     single_title: str,
#     multi_title: str,
#     files,
# ) -> str:
#     """
#     يبني عنوان Timeline يحتوي أسماء الملفات.

#     أمثلة:
#         تم حذف مستند مشترك: الاشعار السابق.pdf
#         تم إرفاق 3 مستندات مشتركة: a.pdf، b.pdf، و1 أخرى
#     """

#     rows = list(files or [])

#     count = len(rows)

#     base_title = (
#         single_title
#         if count == 1
#         else multi_title
#     )

#     if not rows:
#         return base_title

#     file_names = []

#     for row in rows:
#         file_name = ""

#         if isinstance(row, dict):
#             file_name = cstr(
#                 row.get("file_name")
#             ).strip()
#         else:
#             file_name = cstr(
#                 getattr(
#                     row,
#                     "file_name",
#                     "",
#                 )
#             ).strip()

#         if file_name:
#             file_names.append(
#                 file_name
#             )

#     if not file_names:
#         return base_title

#     if len(file_names) == 1:
#         return (
#             f"{base_title}: "
#             f"{file_names[0]}"
#         )

#     preview_names = file_names[:3]

#     suffix = ""

#     remaining = (
#         len(file_names)
#         - len(preview_names)
#     )

#     if remaining > 0:
#         suffix = (
#             f"، و{remaining} أخرى"
#         )

#     return (
#         f"{base_title}: "
#         f"{'، '.join(preview_names)}"
#         f"{suffix}"
#     )
# def build_file_event_title(
#     *,
#     single_title: str,
#     multi_title: str,
#     files,
# ) -> str:

#     rows = list(
#         files or []
#     )

#     count = len(
#         rows
#     )

#     base_title = (
#         single_title
#         if count == 1
#         else multi_title
#     )


#     if not rows:
#         title = base_title

#     else:

#         file_names = []

#         for row in rows:

#             if isinstance(
#                 row,
#                 dict,
#             ):
#                 file_name = cstr(
#                     row.get(
#                         "file_name"
#                     )
#                 ).strip()

#             else:
#                 file_name = cstr(
#                     getattr(
#                         row,
#                         "file_name",
#                         "",
#                     )
#                 ).strip()


#             if file_name:
#                 file_names.append(
#                     file_name
#                 )


#         if not file_names:

#             title = base_title

#         elif len(
#             file_names
#         ) == 1:

#             title = (
#                 f"{base_title}: "
#                 f"{file_names[0]}"
#             )

#         else:

#             preview_names = (
#                 file_names[:3]
#             )

#             remaining = (
#                 len(file_names)
#                 -
#                 len(preview_names)
#             )

#             suffix = (
#                 f"، و{remaining} أخرى"
#                 if remaining > 0
#                 else ""
#             )

#             title = (
#                 f"{base_title}: "
#                 f"{'، '.join(preview_names)}"
#                 f"{suffix}"
#             )


#     # ========================================================
#     # Archive Operation Log.title
#     # الحد الأقصى 140 حرفاً.
#     #
#     # أسماء الملفات الكاملة تبقى داخل details،
#     # لذلك الاختصار هنا لا يفقد أي معلومة.
#     # ========================================================

#     MAX_TITLE_LENGTH = 140


#     if len(
#         title
#     ) > MAX_TITLE_LENGTH:

#         title = (
#             title[
#                 : MAX_TITLE_LENGTH - 1
#             ].rstrip()
#             +
#             "…"
#         )


#     return title

def build_file_event_title(
    *,
    single_title: str,
    multi_title: str,
    files,
) -> str:

    rows = list(
        files or []
    )

    count = len(
        rows
    )


    return (
        single_title
        if count == 1
        else multi_title
    )
MANUAL_EDITABLE_FIELDS = {
    "customer",

    "customer_rate",
    "customer_rate_type",
    "customer_rate_amount",
    "replacement_note",
    "customer_rate_currency",

    "from_account",

    "request_date",
    "execution_datetime",

    "swift_code",
    "country",
    "transferring_bank",
    "final_swift_required",

    "user_notes",
}

IMPORTED_EDITABLE_FIELDS = {
    "amount",
    "currency",
    "beneficiary_name",
    "beneficiary_account",
    "beneficiary_bank",
    "sender_name",
    "sender_account",
    "reference_no",
    "bank_transfer_rate",
    "notes",
}

EDITABLE_FIELD_LABELS = {
    **MANUAL_FIELD_LABELS,
    **PDF_EXTRACTED_FIELD_LABELS,
}


def get_allowed_editable_fields_set(
    operation,
    *,
    can_edit_manual: bool | None = None,
    can_edit_imported: bool | None = None,
    can_edit_fiscal_year: bool = True,
) -> set[str]:
    if not can_edit_fiscal_year:
        return set()
    if can_edit_manual is None:
        can_edit_manual = bool(operation.has_permission("write"))
    if can_edit_imported is None:
        can_edit_imported = bool(can_edit_imported_operation_fields(operation))
    allowed = set()
    if can_edit_manual:
        allowed.update(MANUAL_EDITABLE_FIELDS)
    if can_edit_imported:
        allowed.update(IMPORTED_EDITABLE_FIELDS)
    return allowed



# ============================================================
# Custom permission types
# ============================================================

INITIAL_STATUS_PERMISSION = (
    "change_initial_status"
)

ADVANCED_STATUS_PERMISSION = (
    "change_advanced_status"
)

FINAL_SWIFT_PERMISSION = (
    "attach_final_swift"
)



# ============================================================
# Helpers
# ============================================================

def _parse(
    value: Any,
    default: Any,
) -> Any:

    if value is None:
        return default

    if isinstance(value, str):
        return frappe.parse_json(
            value
        )

    return value

def _normalize_customer_rate_values(
    values: dict[str, Any],
) -> None:
    """
    توحيد سعر العميل عند إنشاء العملية.

    دولار:
        له/عليه + مبلغ التسعير
        -> customer_rate تلقائي.

    بدون:
        -> بدون عمولة.

    سعودي:
        customer_rate يدوي.
        لا يوجد type ولا amount.
    """

    rate_currency = cstr(
        values.get(
            "customer_rate_currency"
        )
    ).strip()


    if not rate_currency:

        frappe.throw(
            _("عملة سعر العميل مطلوبة.")
        )


    # ========================================================
    # Saudi
    # ========================================================

    if rate_currency == "سعودي":

        values[
            "customer_rate_type"
        ] = None

        values[
            "customer_rate_amount"
        ] = None

        values[
            "replacement_note"
        ] = None


        if not cstr(
            values.get(
                "customer_rate"
            )
        ).strip():

            frappe.throw(
                _(
                    "سعر العميل مطلوب "
                    "عند اختيار العملة سعودي."
                )
            )

        from archive.archive.doctype.archive_settings.archive_settings import (
            validate_saudi_customer_rate_value,
        )

        validate_saudi_customer_rate_value(
            "سعودي",
            values.get("customer_rate"),
        )

        return


    # ========================================================
    # Dollar only
    # ========================================================

    if rate_currency != "دولار":

        frappe.throw(
            _("عملة سعر العميل غير صحيحة.")
        )


    rate_type = cstr(
        values.get(
            "customer_rate_type"
        )
    ).strip()


    if rate_type not in {
        "له",
        "عليه",
        "بدون",
        "بدل حوالة مرتجعة",
    }:

        frappe.throw(
            _(
                "نوع العمولة مطلوب للدولار: "
                "له أو عليه أو بدون أو بدل حوالة مرتجعة"
            )
        )


    # ========================================================
    # No commission
    # ========================================================

    if rate_type == "بدون":

        values[
            "customer_rate_amount"
        ] = None

        values[
            "replacement_note"
        ] = None

        values[
            "customer_rate"
        ] = "بدون عمولة"

        return
    
    if rate_type == "بدل حوالة مرتجعة":
    
            values[
                "customer_rate_amount"
            ] = None
    
            values[
                "replacement_note"
            ] = (
                cstr(
                    values.get(
                        "replacement_note"
                    )
                ).strip()
                or None
            )

            values[
                "customer_rate"
            ] = "بدل حوالة مرتجعة"
    
            return


    # ========================================================
    # Dollar amount
    # ========================================================

    raw_amount = values.get(
        "customer_rate_amount"
    )


    try:

        rate_amount = float(
            raw_amount
        )

    except (
        TypeError,
        ValueError,
    ):

        frappe.throw(
            _(
                "مبلغ التسعير يجب أن يكون رقماً."
            )
        )


    if rate_amount <= 0:

        frappe.throw(
            _(
                "مبلغ التسعير يجب أن يكون أكبر من صفر."
            )
        )


    rate_amount = round(
        rate_amount,
        6,
    )


    amount_text = (
        f"{rate_amount:.6f}"
        .rstrip("0")
        .rstrip(".")
    )


    values[
        "customer_rate_amount"
    ] = rate_amount

    values[
        "replacement_note"
    ] = None

    values[
        "customer_rate"
    ] = (
        f"{rate_type} "
        f"{amount_text} "
        "$ بالألف"
    )

def _prepare_shared_document_file_docs(
    shared_documents,
    *,
    forbidden_file_urls: set[str] | None = None,
):
    """
    تحويل Payload المستندات المشتركة إلى File documents
    مؤكدة الهوية وغير مرتبطة.

    File.name / file_id هو الهوية الأساسية.

    file_url يستخدم للتحقق فقط وللتوافق مع
    المسارات القديمة.

    forbidden_file_urls:
        ملفات لا يجوز استخدامها كمستند مشترك،
        وأهمها Extraction Source.
    """

    if not isinstance(
        shared_documents,
        list,
    ):
        frappe.throw(
            _(
                "بيانات مستندات العملية غير صحيحة."
            )
        )


    forbidden_file_urls = {
        cstr(
            file_url
        ).strip()

        for file_url
        in (
            forbidden_file_urls
            or set()
        )

        if cstr(
            file_url
        ).strip()
    }


    file_docs = []

    seen_files = set()


    for item in (
        shared_documents
        or []
    ):

        file_id = None
        file_url = None
        document_role = DOCUMENT_ROLE_PREVIOUS_NOTICE


        if isinstance(
            item,
            str,
        ):

            # توافق مع أي استدعاء قديم.
            file_url = cstr(
                item
            ).strip()


        elif isinstance(
            item,
            dict,
        ):

            file_id = cstr(
                item.get(
                    "file_id"
                )
            ).strip() or None


            file_url = cstr(
                item.get(
                    "file_url"
                )
                or item.get(
                    "file"
                )
            ).strip()

            document_role = normalize_shared_document_role(
                item.get("document_role"),
                is_new_invoice=bool(cint(item.get("is_new_invoice"))),
            )


        else:

            frappe.throw(
                _(
                    "بيانات أحد المستندات "
                    "المشتركة غير صحيحة."
                )
            )


        if not file_url:

            frappe.throw(
                _(
                    "يوجد مستند مشترك بدون رابط ملف."
                )
            )


        # ====================================================
        # Request identity
        # // ====================================================

        identity_key = (
            f"id:{file_id}"
            if file_id
            else f"url:{file_url}"
        )


        if (
            identity_key
            in seen_files
        ):
            continue


        seen_files.add(
            identity_key
        )


        # ====================================================
        # Extraction and Shared Documents stay separate
        # ====================================================

        if (
            file_url
            in forbidden_file_urls
        ):

            frappe.throw(
                _(
                    "ملف استخراج البيانات "
                    "لا يمكن استخدامه كمستند "
                    "مشترك في نفس العملية."
                )
            )


        file_doc = (
            get_unattached_uploaded_file(
                file_id=
                    file_id,

                file_url=
                    file_url,
            )
        )


        file_docs.append(
            {
                "file_doc": file_doc,
                "document_role": document_role,
            }
        )


    return file_docs


def _normalize_reclassify_shared_documents_payload(
    reclassify_shared_documents: Any,
    *,
    exclude_names: list[str] | set[str] | None = None,
) -> list[dict[str, str]]:
    if not reclassify_shared_documents:
        return []

    excluded = {
        cstr(name).strip()
        for name in (exclude_names or [])
        if cstr(name).strip()
    }

    if isinstance(reclassify_shared_documents, dict):
        raw_items = [
            {"name": key, "document_role": val}
            for key, val in reclassify_shared_documents.items()
        ]
    elif isinstance(reclassify_shared_documents, list):
        raw_items = reclassify_shared_documents
    else:
        frappe.throw(
            _("بيانات نقل تصنيف المستندات غير صحيحة.")
        )

    normalized: list[dict[str, str]] = []
    seen: dict[str, int] = {}

    for item in raw_items:
        if not isinstance(item, dict):
            frappe.throw(
                _("بيانات أحد المستندات المطلوب نقل تصنيفها غير صحيحة.")
            )
        doc_name = cstr(
            item.get("name") or item.get("document") or ""
        ).strip()
        target_role = cstr(
            item.get("document_role") or item.get("target_role") or ""
        ).strip().lower()
        if not doc_name or doc_name in excluded:
            continue
        if target_role not in (DOCUMENT_ROLE_INVOICE, DOCUMENT_ROLE_PREVIOUS_NOTICE):
            frappe.throw(
                _("نوع المستند المستهدف غير صالح: {0}").format(target_role)
            )
        entry = {"name": doc_name, "document_role": target_role}
        if doc_name in seen:
            normalized[seen[doc_name]] = entry
        else:
            seen[doc_name] = len(normalized)
            normalized.append(entry)

    return normalized


def _log_shared_documents_reclassified_event(
    operation,
    reclassified_documents: list[dict[str, Any]],
) -> None:
    if not reclassified_documents:
        return

    if len(reclassified_documents) == 1:
        item = reclassified_documents[0]
        title = "تم نقل «{0}» من {1} إلى {2}".format(
            cstr(item.get("file_name") or item.get("document")).strip(),
            cstr(item.get("from_label") or item.get("from_role")).strip(),
            cstr(item.get("to_label") or item.get("to_role")).strip(),
        )
    else:
        title = "تم تغيير تصنيف {0} مستندات للعملية".format(
            len(reclassified_documents)
        )

    log_operation_event(
        operation.name,
        "attachment_reclassified",
        title,
        details={
            "operation_group": operation.operation_group,
            "files": reclassified_documents,
        },
        event_source="User",
    )


def _validate_merged_shared_document_limits(
    source_group: str,
    target_group: str,
    target_label: str,
) -> None:
    limits = get_shared_document_limits()
    target_counts = get_group_role_counts(target_group)

    target_hashes = {
        cstr(h).strip()
        for h in frappe.get_all(
            "Archive Operation Document",
            filters={"operation_group": target_group},
            pluck="content_hash",
            limit_page_length=0,
        )
        if cstr(h).strip()
    }

    source_docs = frappe.get_all(
        "Archive Operation Document",
        filters={"operation_group": source_group},
        fields=["document_role", "content_hash"],
        limit_page_length=0,
    )

    net_source_counts: dict[str, int] = {
        DOCUMENT_ROLE_INVOICE: 0,
        DOCUMENT_ROLE_PREVIOUS_NOTICE: 0,
    }
    for doc in source_docs:
        chash = cstr(doc.get("content_hash")).strip()
        if chash and chash in target_hashes:
            continue
        role = normalize_shared_document_role(doc.get("document_role"))
        if role in net_source_counts:
            net_source_counts[role] += 1

    for role in (DOCUMENT_ROLE_INVOICE, DOCUMENT_ROLE_PREVIOUS_NOTICE):
        src_c = net_source_counts.get(role, 0)
        if src_c <= 0:
            continue
        projected = src_c + target_counts.get(role, 0)
        if projected > limits[role]:
            frappe.throw(
                _(
                    "لا يمكن دمج المستندات مع الرقم {0} لأن عدد ملفات «{1}» "
                    "بعد الدمج سيصبح {2} بينما الحد الأقصى هو {3}."
                ).format(
                    frappe.bold(target_label),
                    get_document_role_label(role),
                    projected,
                    limits[role],
                )
            )

def get_final_swift_count(
    operation,
) -> int:

    attachments = getattr(
        operation,
        "attachments",
        None,
    )

    if attachments is not None:
        return sum(
            1
            for row in attachments
            if row.is_final_swift
        )

    if not operation.name:
        return 0

    return frappe.db.count(
        "Archive Operation Attachment",
        {
            "parent":
                operation.name,

            "parenttype":
                "Archive Operation",

            "parentfield":
                "attachments",

            "is_final_swift":
                1,
        },
    )


def get_final_swift_banks() -> set[str]:

    settings = frappe.get_single(
        "Archive Settings"
    )

    return {
        row.bank
        for row in (
            settings.final_swift_banks or []
        )
        if row.bank
    }


def get_final_swift_state(
    operation,
    configured_banks: set[str] | None = None,
    final_swift_count: int | None = None,
) -> dict[str, Any]:

    if configured_banks is None:
        configured_banks = (
            get_final_swift_banks()
        )

    if final_swift_count is None:
        final_swift_count = (
            get_final_swift_count(
                operation
            )
        )

    raw_flag = (
        operation.get("final_swift_required")
        if isinstance(operation, dict)
        else getattr(operation, "final_swift_required", None)
    )
    final_swift_required_flag = normalize_final_swift_required(
        raw_flag,
        default=1,
    )

    bank_requires_final_swift = bool(
        operation.transferring_bank
        and operation.transferring_bank
        in configured_banks
    )

    final_swift_required = bool(
        final_swift_required_flag == 1
        and bank_requires_final_swift
    )

    has_final_swift = (
        final_swift_count > 0
    )

    final_swift_pending = bool(
        final_swift_required
        and not has_final_swift
    )

    if has_final_swift:
        final_swift_status = "تم الإرفاق"
    elif final_swift_pending:
        final_swift_status = "بانتظار السويفت"
    else:
        final_swift_status = "غير مطلوب"

    return {
        "final_swift_required":
            final_swift_required,

        "final_swift_required_flag":
            final_swift_required_flag,

        "has_final_swift":
            has_final_swift,

        "final_swift_pending":
            final_swift_pending,

        "final_swift_status":
            final_swift_status,

        "final_swift_count":
            final_swift_count,

        "final_swift_limit":
            MAX_FINAL_SWIFT_FILES,

        "final_swift_remaining":
            max(
                MAX_FINAL_SWIFT_FILES
                - final_swift_count,
                0,
            ),
    }

def can_attach_final_swift(
    operation=None,
) -> bool:
    """
    صلاحية إرفاق السويفت النهائي
    هي صلاحية على DocType Archive Operation.

    لا نمرر operation إلى has_permission
    لأن قائمة العمليات ترجع frappe._dict
    وليس Document كاملاً.
    """

    user = frappe.session.user

    if user == "Administrator":
        return True

    return bool(
        frappe.has_permission(
            "Archive Operation",
            ptype=
                FINAL_SWIFT_PERMISSION,
            user=
                user,
        )
    )

def can_change_operation_status(
    current_status: str,
) -> bool:
    """
    صلاحية تغيير حالة العملية مستقلة
    عن Read و Write.

    غير مؤكدة:
        تحتاج change_initial_status

    باقي الحالات:
        تحتاج change_advanced_status
    """

    user = frappe.session.user

    if user == "Administrator":
        return True


    if (
        current_status
        in {
            "معلقة",
            "غير مؤكدة",
        }
    ):
        return bool(
            frappe.has_permission(
                "Archive Operation",
                ptype=
                    INITIAL_STATUS_PERMISSION,
                user=
                    user,
            )
        )


    return bool(
        frappe.has_permission(
            "Archive Operation",
            ptype=
                ADVANCED_STATUS_PERMISSION,
            user=
                user,
        )
    )

def can_release_pending_operation() -> bool:
    """
    صلاحية نقل العملية:
        معلقة -> غير مؤكدة

    تستخدم نفس صلاحية المرحلة الأولية.
    """

    user = frappe.session.user

    if user == "Administrator":
        return True

    return bool(
        frappe.has_permission(
            "Archive Operation",
            ptype=
                INITIAL_STATUS_PERMISSION,
            user=
                user,
        )
    )

def serialize_part_attachment(
    row,
) -> dict[str, Any]:

    return {
        "name":
            row.name,

        "file":
            row.file,

        "file_name":
            row.file_name,

        "is_extraction_source":
            bool(
                row.is_extraction_source
            ),

        "is_final_swift":
            bool(
                row.is_final_swift
            ),

        "owner":
            row.owner,

        "creation":
            row.creation,
    }


def serialize_shared_document_for_view(
    row,
) -> dict[str, Any]:
    is_new_invoice = bool(cint(row.get("is_new_invoice")))
    role = normalize_shared_document_role(
        row.get("document_role"),
        is_new_invoice=is_new_invoice,
    )

    return {
        "name":
            row.name,

        "operation_group":
            row.operation_group,

        "source_operation":
            row.source_operation,

        "document_role":
            role,

        "document_role_label":
            get_document_role_label(role),

        "is_new_invoice":
            is_new_invoice,

        "file":
            row.file,

        "file_name":
            row.file_name,

        "file_extension":
            row.file_extension,

        "file_size":
            row.file_size,

        "owner":
            row.owner,

        "creation":
            row.creation,
    }


def _is_group_invoice_completed(
    operation_group: str,
) -> bool:
    operation_group = cstr(
        operation_group
    ).strip()
    if not operation_group:
        return False

    if frappe.db.exists(
        "Archive Operation Document",
        {
            "operation_group":
                operation_group,
            "is_new_invoice":
                1,
        },
    ):
        return True

    completed_log = frappe.db.sql(
        """
        SELECT l.name
        FROM `tabArchive Operation Log` l
        INNER JOIN `tabArchive Operation` o
            ON o.name = l.operation
        WHERE o.operation_group = %s
          AND l.event_type = 'incomplete_invoice_completed'
        LIMIT 1
        """,
        (operation_group,),
    )
    return bool(completed_log)


def _validate_and_prepare_incomplete_invoice_update(
    operation,
    values: dict[str, Any],
    received_fields: set[str],
    target_group: str | None = None,
) -> tuple[dict[str, Any], bool]:
    if "is_incomplete_invoice" not in received_fields:
        return values, False

    values = dict(values)
    raw_value = values.pop(
        "is_incomplete_invoice",
        None,
    )
    received_fields.discard(
        "is_incomplete_invoice"
    )

    requested_incomplete = bool(
        cint(raw_value)
    )
    group_name = cstr(
        target_group
        or operation.operation_group
    ).strip()
    if not group_name:
        return values, False

    locked_group = frappe.db.sql(
        """
        SELECT name, is_incomplete_invoice
        FROM `tabArchive Operation Group`
        WHERE name = %s
        FOR UPDATE
        """,
        (group_name,),
        as_dict=True,
    )
    if not locked_group:
        frappe.throw(
            _("مجموعة العملية غير موجودة.")
        )

    current_group_incomplete = bool(
        cint(
            locked_group[0].get(
                "is_incomplete_invoice"
            )
        )
    )
    is_completed = _is_group_invoice_completed(
        group_name
    )

    if current_group_incomplete:
        if not requested_incomplete:
            frappe.throw(
                _(
                    "لا يمكن إلغاء حالة الفاتورة غير المكتملة "
                    "من نافذة تعديل العملية. يتم استكمال الفاتورة "
                    "حصراً عبر إجراء إرفاق الفاتورة الجديدة."
                ),
                frappe.PermissionError,
            )
        return values, False

    if is_completed:
        if requested_incomplete:
            frappe.throw(
                _(
                    "لا يمكن إعادة تسجيل نقص الفاتورة بعد استكمالها."
                ),
                frappe.PermissionError,
            )
        return values, False

    if requested_incomplete:
        return values, True

    return values, False


def _apply_incomplete_invoice_registration(
    operation,
) -> None:
    operation_group = cstr(
        operation.operation_group
    ).strip()
    if not operation_group:
        return

    locked_group = frappe.db.sql(
        """
        SELECT name, is_incomplete_invoice
        FROM `tabArchive Operation Group`
        WHERE name = %s
        FOR UPDATE
        """,
        (operation_group,),
        as_dict=True,
    )
    if not locked_group:
        return

    if _is_group_invoice_completed(
        operation_group
    ):
        frappe.throw(
            _(
                "لا يمكن إعادة تسجيل نقص الفاتورة بعد استكمالها."
            ),
            frappe.PermissionError,
        )

    already_incomplete = bool(
        cint(
            locked_group[0].get(
                "is_incomplete_invoice"
            )
        )
    )

    frappe.db.set_value(
        "Archive Operation Group",
        operation_group,
        "is_incomplete_invoice",
        1,
        update_modified=False,
    )
    frappe.db.sql(
        """
        UPDATE `tabArchive Operation`
        SET is_incomplete_invoice = 1
        WHERE operation_group = %s
        """,
        (operation_group,),
    )
    operation.is_incomplete_invoice = 1

    if not already_incomplete:
        existing_reg_log = frappe.db.sql(
            """
            SELECT l.name
            FROM `tabArchive Operation Log` l
            INNER JOIN `tabArchive Operation` o
                ON o.name = l.operation
            WHERE o.operation_group = %s
              AND l.event_type = 'incomplete_invoice_registered'
            LIMIT 1
            """,
            (operation_group,),
        )
        if not existing_reg_log:
            log_operation_event(
                operation.name,
                "incomplete_invoice_registered",
                "تم تسجيل العملية بفاتورة غير مكتملة",
                details={
                    "operation_group":
                        operation_group,
                    "operation_no":
                        operation.operation_no,
                    "is_incomplete_invoice":
                        True,
                },
                event_source="User",
            )


def get_operation_group_view_context(
    operation,
) -> dict[str, Any]:

    operation_group = cstr(
        operation.operation_group
    ).strip()


    if not operation_group:

        frappe.throw(
            _(
                "هذه العملية غير مرتبطة "
                "بمجموعة عملية."
            )
        )


    group = frappe.db.get_value(
        "Archive Operation Group",

        operation_group,

        [
            "name",
            "operation_no",
            "operation_no_normalized",
            "is_incomplete_invoice",
        ],

        as_dict=True,
    )


    if not group:

        frappe.throw(
            _(
                "مجموعة العملية غير موجودة."
            )
        )


    parts_count = frappe.db.count(
        "Archive Operation",
        {
            "operation_group":
                operation_group,
        },
    )


    shared_documents = frappe.get_all(
        "Archive Operation Document",

        filters={
            "operation_group":
                operation_group,
        },

        fields=[
            "name",
            "operation_group",
            "source_operation",
            "document_role",
            "is_new_invoice",
            "file",
            "file_name",
            "file_extension",
            "file_size",
            "owner",
            "creation",
        ],

        order_by=
            "creation asc",

        limit_page_length=
            0,
    )


    serialized_shared_documents = [
        serialize_shared_document_for_view(row)
        for row in shared_documents
    ]
    limits = get_shared_document_limits()
    invoice_count = sum(
        1
        for row in serialized_shared_documents
        if row["document_role"] == DOCUMENT_ROLE_INVOICE
    )
    previous_notice_count = len(serialized_shared_documents) - invoice_count

    return {
        "name":
            group.name,

        "operation_no":
            group.operation_no,

        "operation_no_normalized":
            group.operation_no_normalized,

        "is_incomplete_invoice":
            bool(cint(group.get("is_incomplete_invoice"))),

        "is_invoice_completed":
            _is_group_invoice_completed(
                operation_group
            ),

        "parts_count":
            parts_count,

        "shared_documents":
            serialized_shared_documents,

        "shared_documents_count":
            len(
                serialized_shared_documents
            ),

        "shared_documents_limit":
            limits["total"],

        "invoice_documents_count":
            invoice_count,

        "previous_notice_documents_count":
            previous_notice_count,

        "invoice_documents_limit":
            limits["invoice"],

        "previous_notice_documents_limit":
            limits["previous_notice"],
    }


def serialize_operation_for_view(
    operation,
) -> dict[str, Any]:

    # ========================================================
    # Part-specific attachments
    #
    # Archive Operation.attachments تحتوي الملفات
    # الخاصة بهذا الجزء فقط:
    #
    # - Extraction Source
    # - Final Swift
    #
    # نحتفظ أيضاً بالقائمة الكاملة مؤقتاً
    # للتوافق مع واجهة View القديمة إلى أن يتم
    # استبدالها بالواجهة الجديدة.
    # ========================================================

    attachments = []

    extraction_source = None

    final_swift_files = []


    for row in (
        operation.attachments
        or []
    ):

        attachment = (
            serialize_part_attachment(
                row
            )
        )


        attachments.append(
            attachment
        )


        # ====================================================
        # Extraction Source
        #
        # ملف واحد خاص بهذا Archive Operation / Part.
        # ====================================================

        if row.is_extraction_source:

            extraction_source = (
                attachment
            )


        # ====================================================
        # Final Swift
        #
        # قد يكون ملفاً واحداً أو عدة ملفات.
        #
        # يبقى Part-specific ولا يدخل في عداد
        # Shared Documents الخاص بالـGroup.
        # ====================================================

        if row.is_final_swift:

            final_swift_files.append(
                attachment
            )


    # ========================================================
    # Status history
    # ========================================================

    status_history = []


    for row in (
        operation.status_history
        or []
    ):

        status_history.append(
            {
                "from_status":
                    row.from_status,

                "to_status":
                    row.to_status,

                "status_effective_datetime":
                    row.status_effective_datetime,

                "system_datetime":
                    row.system_datetime,

                "changed_by":
                    row.changed_by,

                "remarks":
                    row.remarks,
            }
        )


    # ========================================================
    # View model
    # ========================================================

    return {

        # ====================================================
        # Technical identity
        # ====================================================

        "name":
            operation.name,

        "serial_no":
            operation.serial_no,

        "fiscal_year":
            operation.fiscal_year,

        "fiscal_sequence":
            cint(operation.fiscal_sequence) or cint(operation.serial_no),

        "fiscal_display_no":
            format_fiscal_display_no(
                operation.fiscal_year,
                operation.fiscal_sequence,
                operation.serial_no,
            ),


        # ====================================================
        # Operation / Group identity
        # ====================================================

        "operation_no":
            operation.operation_no,

        "operation_group":
            operation.operation_group,

        "operation_no_normalized":
            operation.operation_no_normalized,

        "allow_duplicate_operation_no":
            bool(
                operation.allow_duplicate_operation_no
            ),

        "is_blocked_operation":
            bool(
                operation.is_blocked_operation
            ),

        "is_incomplete_invoice":
            bool(
                cint(
                    frappe.db.get_value(
                        "Archive Operation Group",
                        operation.operation_group,
                        "is_incomplete_invoice",
                    )
                )
                if operation.operation_group
                else cint(
                    getattr(
                        operation,
                        "is_incomplete_invoice",
                        0,
                    )
                )
            ),


        # ====================================================
        # Operation data
        # ====================================================

        "customer":
            operation.customer,

        "amount":
            operation.amount,

        "currency":
            operation.currency,

        "customer_rate":
            operation.customer_rate,

        "customer_rate_type":
            operation.customer_rate_type,
        "customer_rate_amount":
            operation.customer_rate_amount,
        "replacement_note":
            operation.replacement_note,

        "customer_rate_currency":
            operation.customer_rate_currency,

        "user_notes":
            operation.user_notes,


        # ====================================================
        # Beneficiary
        # ====================================================

        "beneficiary_name":
            operation.beneficiary_name,

        "beneficiary_account":
            operation.beneficiary_account,

        "beneficiary_bank":
            operation.beneficiary_bank,

        "swift_code":
            operation.swift_code,

        "country":
            operation.country,


        # ====================================================
        # Sender / transfer
        # ====================================================

        "sender_name":
            operation.sender_name,

        "sender_account":
            operation.sender_account,

        "execution_datetime":
            operation.execution_datetime,

        "transferring_bank":
            operation.transferring_bank,

        "request_date":
            operation.request_date,

        "from_account":
            operation.from_account,

        "reference_no":
            operation.reference_no,

        "bank_transfer_rate":
            operation.bank_transfer_rate,

        "notes":
            operation.notes,


        # ====================================================
        # Status
        # ====================================================

        "status":
            operation.status,

        "status_effective_datetime":
            operation.status_effective_datetime,

        "status_changed_at":
            operation.status_changed_at,

        "status_changed_by":
            operation.status_changed_by,

        "status_history":
            status_history,


        # ====================================================
        # Extraction
        #
        # extraction_source:
        #   الـRow الكامل الخاص بالملف.
        #
        # extraction_source_file:
        #   نبقيه مؤقتاً للتوافق مع الكود القديم.
        # ====================================================

        "extraction_source":
            extraction_source,

        "extraction_source_file":
            operation.extraction_source_file,


        # ====================================================
        # Part attachments
        #
        # attachments:
        #   Compatibility فقط حالياً.
        #
        # لاحقاً الواجهة الجديدة لن تعرضها كقسم
        # "مرفقات" عام.
        # ====================================================

        "attachments":
            attachments,


        # ====================================================
        # Final Swift
        #
        # القائمة الحقيقية هي final_swift_files.
        #
        # final_swift_file القديم مجرد Summary يشير
        # إلى آخر ملف، لذلك لا نعتمد عليه في العرض.
        # ====================================================

        "final_swift_files":
            final_swift_files,

        "final_swift_required":
            normalize_final_swift_required(
                getattr(
                    operation,
                    "final_swift_required",
                    1,
                ),
                default=1,
            ),

        "final_swift_status":
            get_final_swift_state(
                operation,
                final_swift_count=len(final_swift_files),
            )["final_swift_status"],

        "final_swift_count":
            len(
                final_swift_files
            ),

        "final_swift_limit":
            MAX_FINAL_SWIFT_FILES,

        "final_swift_file":
            operation.final_swift_file,

        "final_swift_uploaded_at":
            operation.final_swift_uploaded_at,

        "final_swift_uploaded_by":
            operation.final_swift_uploaded_by,
    }

#
@frappe.whitelist(
    methods=["POST"]
)
def create_operation(
    values: dict[str, Any] | str | None = None,

    shared_documents:
        list[dict[str, Any]]
        | list[str]
        | str
        | None = None,

    extraction_source_file:
        str | None = None,
    extraction_file_id:
        str | None = None,
    reclassify_shared_documents:
        list[dict[str, Any]]
        | dict[str, str]
        | str
        | None = None,
) -> dict[str, Any]:
    require_operations_screen_access()

    values = _parse(
        values,
        {},
    )

    shared_documents = _parse(
        shared_documents,
        [],
    )

    reclassify_shared_documents = _normalize_reclassify_shared_documents_payload(
        _parse(reclassify_shared_documents, [])
    )

    extraction_file_id = cstr(
        extraction_file_id
    ).strip() or None


    # ========================================================
    # Validate payload
    # ========================================================

    if not isinstance(
        values,
        dict,
    ):
        frappe.throw(
            _(
                "بيانات العملية غير صحيحة."
            )
        )


    if not isinstance(
        shared_documents,
        list,
    ):
        frappe.throw(
            _(
                "بيانات مستندات العملية غير صحيحة."
            )
        )

    # _normalize_customer_rate_values(
    #     values
    # )
    is_blocked_operation = bool(
        cint(
            values.get(
                "is_blocked_operation"
            )
        )
    )


    # ========================================================
    # Customer rate
    #
    # العملية المحضورة تسمح بأن تكون جميع بيانات
    # العملية اختيارية.
    #
    # لذلك قواعد سعر العميل الإلزامية تخص فقط
    # العملية العادية.
    # ========================================================

    if not is_blocked_operation:

        _normalize_customer_rate_values(
            values
        )

        if values.get("bank_transfer_rate") not in (None, ""):
            from archive.archive.doctype.archive_settings.archive_settings import (
                validate_bank_transfer_rate_value,
            )

            validate_bank_transfer_rate_value(
                values.get("bank_transfer_rate")
            )

        from archive.archive.doctype.archive_operation.archive_operation import (
            validate_sender_account_value,
        )

        validate_sender_account_value(
            values.get("sender_account")
        )
    else:
        if (
            cstr(values.get("customer_rate_currency")).strip() == "دولار"
            and cstr(values.get("customer_rate_type")).strip() == "بدل حوالة مرتجعة"
        ):
            values["replacement_note"] = (
                cstr(values.get("replacement_note")).strip() or None
            )
        else:
            values["replacement_note"] = None

    # ========================================================
    # Existing operation number
    #
    # إذا كانت العملية Part إضافياً لرقم موجود،
    # تاريخ الطلب يؤخذ من أول Part في نفس Group.
    #
    # لا نثق بقيمة request_date القادمة من المتصفح.
    # ========================================================

    source_pending_name = cstr(
        values.get("source_pending_operation")
        or values.get("pending_operation")
        or ""
    ).strip()
    if source_pending_name and frappe.db.exists("Archive Pending Operation", source_pending_name):
        pending_fy = cstr(
            frappe.db.get_value("Archive Pending Operation", source_pending_name, "fiscal_year")
        ).strip()
        require_fiscal_permission(pending_fy, "edit", check_open=True)
        target_fiscal_year = require_fiscal_permission(pending_fy, "add", check_open=True)
    else:
        target_fiscal_year = resolve_target_fiscal_year_for_create(
            values.get("fiscal_year")
        )
    values["fiscal_year"] = target_fiscal_year

    if not cint(
        values.get(
            "is_blocked_operation"
        )
    ):

        operation_no = cstr(
            values.get(
                "operation_no"
            )
        ).strip()


        if operation_no:

            from archive.archive.doctype.archive_operation.archive_operation import (
                normalize_operation_no,
            )


            normalized_operation_no = (
                normalize_operation_no(
                    operation_no
                )
            )


            existing_group = (
                frappe.db.get_value(
                    "Archive Operation Group",
                    {
                        "fiscal_year":
                            target_fiscal_year,
                        "operation_no_normalized":
                            normalized_operation_no,
                    },
                    "name",
                )
            )


            if existing_group:

                original_parts = frappe.get_all(
                    "Archive Operation",

                    filters={
                        "operation_group":
                            existing_group,
                        "fiscal_year":
                            target_fiscal_year,
                    },

                    fields=[
                        "name",
                        "request_date",
                    ],

                    order_by=
                        "creation asc, name asc",

                    limit_page_length=
                        1,
                )


                if not original_parts:

                    frappe.throw(
                        _(
                            "تعذر العثور على العملية الأصلية "
                            "لرقم العملية المحدد."
                        )
                    )


                original_request_date = (
                    original_parts[0]
                        .request_date
                )


                if not original_request_date:

                    frappe.throw(
                        _(
                            "العملية الأصلية لا تحتوي "
                            "على تاريخ طلب."
                        )
                    )


                values[
                    "request_date"
                ] = original_request_date


    extraction_source_file = cstr(
        extraction_source_file
    ).strip() or None


    # ========================================================
    # Extraction file
    #
    # خاص بالجزء الحالي.
    # ========================================================

    extraction_file_doc = None


    if extraction_source_file:

        extraction_file_doc = (
            get_unattached_uploaded_file(
                file_id=
                    extraction_file_id,

                file_url=
                    extraction_source_file,
            )
        )


    # ========================================================
    # Shared documents & reclassification
    #
    # خاصة بمجموعة العملية.
    # ========================================================

    if reclassify_shared_documents:
        if not can_manage_operation_attachments():
            frappe.throw(
                _("ليس لديك صلاحية تغيير تصنيف مستندات العملية."),
                frappe.PermissionError,
            )
        require_fiscal_permission(target_fiscal_year, "edit", check_open=True)

    shared_file_docs = _prepare_shared_document_file_docs(
        shared_documents,
        forbidden_file_urls=(
            {extraction_source_file}
            if extraction_source_file
            else None
        ),
    )


    # ========================================================
    # Create Archive Operation
    # ========================================================

    doc = frappe.new_doc(
        "Archive Operation"
    )
    doc.fiscal_year = target_fiscal_year


    for fieldname in (
        OPERATION_FIELDS
    ):

        if (
            fieldname
            not in values
        ):
            continue


        value = values.get(
            fieldname
        )

        if fieldname == "final_swift_required":
            value = normalize_final_swift_required(
                value,
                default=1,
            )
        elif value == "":
            value = None


        doc.set(
            fieldname,
            value,
        )
    doc.fiscal_year = target_fiscal_year


    # ========================================================
    # Creation mode
    # ========================================================

    doc.allow_duplicate_operation_no = cint(
        values.get(
            "allow_duplicate_operation_no"
        )
    )


    doc.is_blocked_operation = cint(
        values.get(
            "is_blocked_operation"
        )
    )


    if doc.is_blocked_operation:

        doc.operation_no = None

        doc.allow_duplicate_operation_no = (
            0
        )

        doc.status = (
            "محضورة"
        )

    else:

        doc.status = (
            "معلقة"
        )

    doc.is_incomplete_invoice = (
        0
        if doc.allow_duplicate_operation_no
        else (
            1
            if cint(
                values.get(
                    "is_incomplete_invoice"
                )
            )
            else 0
        )
    )


    # ========================================================
    # Extraction source
    # ========================================================

    if extraction_source_file:

        doc.extraction_source_file = (
            extraction_source_file
        )


    # ========================================================
    # Insert
    #
    # هنا Controller يقوم بـ:
    #
    # - validation
    # - duplicate number validation
    # - operation group assignment
    # - sync extraction source
    # ========================================================

    doc.insert()


    # ========================================================
    # Attach extraction File physically to this part
    # ========================================================

    if extraction_file_doc:

        extraction_file_doc.db_set(
            {
                "attached_to_doctype":
                    "Archive Operation",

                "attached_to_name":
                    doc.name,

                "attached_to_field":
                    "extraction_source_file",
            },
            update_modified=False,
        )


    # ========================================================
    # Reclassify existing & create new shared documents
    #
    # doc.operation_group أصبح معروفاً الآن.
    # نقل التصنيف أولاً لتحرير خانة إن كانت ممتلئة قبل الإضافة.
    # ========================================================

    reclassified_shared_documents = reclassify_shared_operation_documents(
        operation=doc,
        role_changes=reclassify_shared_documents,
    )

    created_shared_documents = (
        create_shared_operation_documents(
            operation=
                doc,

            file_docs=
                shared_file_docs,
        )
    )


    # ========================================================
    # Timeline: operation created
    # ========================================================

    created_event_title = (
        "تم إنشاء العملية كعملية محضورة"
        if doc.is_blocked_operation
        else
        "تم إنشاء العملية"
    )


    log_operation_event(
        doc.name,
        "created",
        created_event_title,

        details={
            "status":
                doc.status,

            "operation_no":
                doc.operation_no,

            "allow_duplicate_operation_no":
                bool(
                    doc.allow_duplicate_operation_no
                ),

            "is_blocked_operation":
                bool(
                    doc.is_blocked_operation
                ),

            "is_incomplete_invoice":
                bool(
                    cint(doc.is_incomplete_invoice)
                ),

            "customer":
                doc.customer,

            "amount":
                doc.amount,

            "currency":
                doc.currency,

            "transferring_bank":
                doc.transferring_bank,
        },

        event_source=
            "User",
    )

    if (
        not cint(doc.allow_duplicate_operation_no)
        and cint(doc.is_incomplete_invoice) == 1
    ):
        log_operation_event(
            doc.name,
            "incomplete_invoice_registered",
            "تم تسجيل العملية بفاتورة غير مكتملة",
            details={
                "operation_group":
                    doc.operation_group,
                "operation_no":
                    doc.operation_no,
                "is_incomplete_invoice":
                    True,
            },
            event_source="User",
        )


    # ========================================================
    # Timeline: PDF extraction
    # ========================================================

    if extraction_source_file:

        extracted_fields = []


        for (
            fieldname,
            label,
        ) in (
            PDF_EXTRACTED_FIELD_LABELS.items()
        ):

            value = doc.get(
                fieldname
            )


            if (
                value is None
                or value == ""
            ):
                continue


            extracted_fields.append(
                {
                    "fieldname":
                        fieldname,

                    "label":
                        label,

                    "value":
                        value,
                }
            )


        log_operation_event(
            doc.name,
            "data_extracted",
            "تم استخراج بيانات العملية من المستند",

            details={
                "file_url":
                    extraction_source_file,

                "file_name":
                    (
                        extraction_file_doc.file_name
                        if extraction_file_doc
                        else None
                    ),

                "fields":
                    extracted_fields,
            },

            event_source=
                "PDF Extraction",
        )


    # ========================================================
    # Timeline: shared documents
    # ========================================================

    if reclassified_shared_documents:
        _log_shared_documents_reclassified_event(
            doc,
            reclassified_shared_documents,
        )

    if created_shared_documents:

        log_operation_event(
            doc.name,
            "attachment_added",
            "تم إرفاق مستندات مشتركة مع إنشاء العملية",

            details={
                "operation_group":
                    doc.operation_group,

                "files": [
                    {
                        "document":
                            document.name,

                        "document_role":
                            normalize_shared_document_role(
                                document.document_role,
                                is_new_invoice=bool(cint(getattr(document, "is_new_invoice", 0))),
                            ),

                        "document_role_label":
                            get_document_role_label(
                                normalize_shared_document_role(
                                    document.document_role,
                                    is_new_invoice=bool(cint(getattr(document, "is_new_invoice", 0))),
                                )
                            ),

                        "file_name":
                            document.file_name,

                        "file_url":
                            document.file,
                    }

                    for document
                    in created_shared_documents
                ],
            },

            event_source=
                "User",
        )


    return {
        "name":
            doc.name,

        "serial_no":
            doc.serial_no,

        "fiscal_year":
            doc.fiscal_year,

        "fiscal_sequence":
            cint(doc.fiscal_sequence) or cint(doc.serial_no),

        "fiscal_display_no":
            format_fiscal_display_no(
                doc.fiscal_year,
                doc.fiscal_sequence,
                doc.serial_no,
            ),

        "status":
            doc.status,

        "operation_group":
            doc.operation_group,

        "is_incomplete_invoice":
            bool(
                cint(doc.is_incomplete_invoice)
            ),

        "shared_documents_count":
            len(
                created_shared_documents
            ),

        "shared_documents_reclassified":
            len(
                reclassified_shared_documents
            ),
    }

# ============================================================
# Delete temporary files
# ============================================================
@frappe.whitelist(
    methods=["POST"]
)
def delete_temporary_files(
    file_ids: list[str] | str | None = None,
) -> dict[str, Any]:
    require_operations_screen_access()

    file_ids = _parse(
        file_ids,
        [],
    )


    if isinstance(
        file_ids,
        str,
    ):
        file_ids = [
            file_ids
        ]


    if not isinstance(
        file_ids,
        list,
    ):
        return {
            "deleted": [],
        }


    deleted = (
        delete_temporary_uploaded_files(
            file_ids
        )
    )


    return {
        "deleted":
            deleted,
    }

# ============================================================
# Operations list
# ============================================================

@frappe.whitelist(
    methods=["GET", "POST"]
)
def get_operations(
    search: str | None = None,
    status: str | None = None,
    final_swift_pending: int = 0,
    incomplete_invoice: int = 0,
    start: int = 0,
    page_length: int =100000 ,
    fiscal_year: str | list[str] | None = None,
    fiscal_years: str | list[str] | None = None,
) -> dict[str, Any]:
    require_operations_screen_access()
    requested_fy = fiscal_year if fiscal_year is not None else fiscal_years

    if not frappe.has_permission(
        "Archive Operation",
        "read",
    ):
        if requested_fy and cstr(requested_fy).strip().lower() not in ("", "[]", "none", "__none__", "all", "جميع السنوات", "*"):
            frappe.throw(_("ليست لديك صلاحية استعراض العمليات."), frappe.PermissionError)
        return {
            "operations": [],
            "total": 0,
            "counts": {
                "all": 0,
                "معلقة": 0,
                "غير مؤكدة": 0,
                "مؤكدة": 0,
                "مرتجعة": 0,
                "محضورة": 0,
                "final_swift": 0,
                "incomplete_invoice": 0,
            },
        }

    allowed_fiscal_years = resolve_fiscal_year_filter(requested_fy, action="view")
    if not allowed_fiscal_years:
        return {
            "operations": [],
            "total": 0,
            "counts": {
                "all": 0,
                "معلقة": 0,
                "غير مؤكدة": 0,
                "مؤكدة": 0,
                "مرتجعة": 0,
                "محضورة": 0,
                "final_swift": 0,
                "incomplete_invoice": 0,
            },
        }

    search = (
        search or ""
    ).strip()

    status = (
        status or ""
    ).strip()
    final_swift_pending = bool(
        int(
            final_swift_pending or 0
        )
    )
    incomplete_invoice = bool(
        int(
            incomplete_invoice or 0
        )
    )

    configured_final_swift_banks = (
        get_final_swift_banks()
    )

    start = max(
        int(
            start or 0
        ),
        0,
    )

    page_length = min(
        max(
            int(
                page_length
                or 100000
            ),
            1,
        ),
        100000,
    )

    

    filters = {
        "fiscal_year": ["in", allowed_fiscal_years],
    }

    force_empty_results = False


    # ========================================================
    # Final Swift filter
    # ========================================================

    if final_swift_pending:

        if not configured_final_swift_banks:

            # لا توجد بنوك معرفة للسويفت النهائي،
            # إذن هذه البطاقة لا تحتوي نتائج.
            #
            # لا نعمل return هنا حتى تستمر
            # عدادات البحث في العمل.
            force_empty_results = True

        else:

            filters[
                "transferring_bank"
            ] = [
                "in",
                list(
                    configured_final_swift_banks
                ),
            ]

            filters[
                "final_swift_required"
            ] = 1

            filters[
                "final_swift_file"
            ] = [
                "is",
                "not set",
            ]


    # ========================================================
    # Status filter
    # ========================================================

    if status:

        if (
            status
            not in ACTION_STATUSES
        ):
            frappe.throw(
                _(
                    "لا يمكن الانتقال إلى هذه الحالة "
                    "من إجراءات تغيير الحالة."
                )
            )

        filters[
            "status"
        ] = status

    if incomplete_invoice:
        filters[
            "is_incomplete_invoice"
        ] = 1


    # ========================================================
    # Powerful operation search
    #
    # search_operation_names هو المصدر الوحيد
    # الآن لتحديد العمليات المطابقة.
    # ========================================================

    if force_empty_results:

        matching_names = []

    else:

        matching_names = (
            search_operation_names(
                search,
                base_filters=
                    filters,
            )
        )


    total_matching = len(
        matching_names
    )


    # ========================================================
    # Pagination
    # ========================================================

    page_names = (
        matching_names[
            start:
            start + page_length
        ]
    )


    # ========================================================
    # Load current page
    # ========================================================

    if page_names:

        operations = frappe.get_list(
            "Archive Operation",

            filters={
                "name": [
                    "in",
                    page_names,
                ],
            },

            fields=[
                "name",
                "serial_no",
                "fiscal_year",
                "fiscal_sequence",
                "operation_no",
                "customer",
                "amount",
                "currency",
                "customer_rate",

                "beneficiary_name",
                "beneficiary_account",
                "beneficiary_bank",
                "swift_code",
                "country",

                "bank_transfer_rate",

                "sender_name",
                "sender_account",
                "execution_datetime",

                "transferring_bank",
                "request_date",
                "from_account",

                "reference_no",
                "notes",

                "status",

                "final_swift_file",
                "final_swift_required",
                "operation_group",
                "is_incomplete_invoice",

                "creation",
                "modified",
            ],

            limit_page_length=
                0,
        )


        # ====================================================
        # Preserve search result order
        # ====================================================

        operation_order = {
            name:
                index

            for (
                index,
                name,
            ) in enumerate(
                page_names
            )
        }


        operations.sort(
            key=lambda row:
                operation_order.get(
                    row.name,
                    999999,
                )
        )

    else:

        operations = []

    


    # ========================================================
    # Customer names
    # ========================================================

    customer_names = {}

    customer_ids = {
        row.customer
        for row in operations
        if row.customer
    }

    if customer_ids:

        customers = frappe.get_all(
            "Archive Customer",

            filters={
                "name": [
                    "in",
                    list(
                        customer_ids
                    ),
                ],
            },

            fields=[
                "name",
                "customer_name",
            ],
        )

        customer_names = {
            row.name:
                row.customer_name
            for row in customers
        }


    # ========================================================
    # Account names
    # ========================================================

    account_names = {}

    account_ids = {
        row.from_account
        for row in operations
        if row.from_account
    }

    if account_ids:

        accounts = frappe.get_all(
            "Archive Account",

            filters={
                "name": [
                    "in",
                    list(
                        account_ids
                    ),
                ],
            },

            fields=[
                "name",
                "account_name",
            ],
        )

        account_names = {
            row.name:
                row.account_name
            for row in accounts
        }
        
    final_swift_counts = {}

    operation_names = [
        row.name
        for row in operations
    ]

    if operation_names:

        final_swift_rows = frappe.get_all(
            "Archive Operation Attachment",

            filters={
                "parent": [
                    "in",
                    operation_names,
                ],

                "parenttype":
                    "Archive Operation",

                "parentfield":
                    "attachments",

                "is_final_swift":
                    1,
            },

            fields=[
                "parent",
            ],
        )

        for row in final_swift_rows:

            final_swift_counts[
                row.parent
            ] = (
                final_swift_counts.get(
                    row.parent,
                    0,
                )
                + 1
            )
    # ========================================================
    # Enrich rows
    # ========================================================

    can_attach_incomplete = (
        can_attach_incomplete_invoice()
    )

    for operation in operations:

        operation[
            "customer_name"
        ] = (
            customer_names.get(
                operation.customer
            )
            if operation.customer
            else None
        )

        operation[
            "from_account_name"
        ] = (
            account_names.get(
                operation.from_account
            )
            if operation.from_account
            else None
        )
        

        # الواجهة تعتمد على هذه القيمة
        # لتفعيل أو تعطيل زر الإجراءات.
        operation[
            "can_change_status"
        ] = (
            can_change_operation_status(
                operation.status
            )
        )

        # هل المستخدم يستطيع مشاهدة مسار العملية؟
        operation[
            "can_view_timeline"
        ] = (
            can_view_operation_timeline(
                operation
            )
        )

        swift_state = (
            get_final_swift_state(
                operation,
                configured_final_swift_banks,
                final_swift_counts.get(
                    operation.name,
                    0,
                ),
            )
        )

        operation.update(
            swift_state
        )
        
        operation[
            "can_attach_final_swift"
        ] = bool(
            swift_state[
                "final_swift_required"
            ]
            and
            swift_state[
                "final_swift_count"
            ] < MAX_FINAL_SWIFT_FILES
            and
            can_attach_final_swift(
                operation
            )
        )

        is_incomplete = bool(
            cint(
                operation.get(
                    "is_incomplete_invoice"
                )
            )
        )
        operation[
            "is_incomplete_invoice"
        ] = is_incomplete
        operation[
            "can_attach_incomplete_invoice"
        ] = bool(
            is_incomplete
            and
            can_attach_incomplete
        )

    # ========================================================
    # Search-aware status counters
    # ========================================================

    fy_base_filter = {
        "fiscal_year": ["in", allowed_fiscal_years],
    }

    counts = {
        "all":
            len(
                search_operation_names(
                    search,
                    base_filters=dict(fy_base_filter),
                )
            ),

        "غير مؤكدة":
            len(
                search_operation_names(
                    search,
                    base_filters={
                        **fy_base_filter,
                        "status":
                            "غير مؤكدة",
                    },
                )
            ),

        "مؤكدة":
            len(
                search_operation_names(
                    search,
                    base_filters={
                        **fy_base_filter,
                        "status":
                            "مؤكدة",
                    },
                )
            ),

        "مرتجعة":
            len(
                search_operation_names(
                    search,
                    base_filters={
                        **fy_base_filter,
                        "status":
                            "مرتجعة",
                    },
                )
            ),

        "محضورة":
            len(
                search_operation_names(
                    search,
                    base_filters={
                        **fy_base_filter,
                        "status":
                            "محضورة",
                    },
                )
            ),

        "incomplete_invoice":
            len(
                search_operation_names(
                    search,
                    base_filters={
                        **fy_base_filter,
                        "is_incomplete_invoice":
                            1,
                    },
                )
            ),
    }


    if configured_final_swift_banks:

        counts[
            "final_swift"
        ] = len(
            search_operation_names(
                search,
                base_filters={
                    **fy_base_filter,
                    "transferring_bank": [
                        "in",
                        list(
                            configured_final_swift_banks
                        ),
                    ],

                    "final_swift_required": 1,

                    "final_swift_file": [
                        "is",
                        "not set",
                    ],
                },
            )
        )

    else:

        counts[
            "final_swift"
        ] = 0

    return {
        "operations":
            operations,

        "counts":
            counts,

        "total":
            total_matching,

        "start":
            start,

        "page_length":
            page_length,

        "has_more":
            (
                start
                + len(
                    operations
                )
                < total_matching
            ),
    }


@frappe.whitelist(
    methods=["POST"]
)
def release_pending_operation(
    operation_name: str,
    values: dict[str, Any] | str | None = None,
) -> dict[str, Any]:
    require_operations_screen_access()

    operation_name = (
        operation_name or ""
    ).strip()


    if not operation_name:
        frappe.throw(
            _("اسم العملية مطلوب.")
        )

    # إذا كان السجل المُمرر من نوع Archive Pending Operation،
    # يتم تحويله إلى عملية Archive Operation مع وراثة السنة المالية للمعلقة الأصلية.
    if (
        not frappe.db.exists("Archive Operation", operation_name)
        and frappe.db.exists("Archive Pending Operation", operation_name)
    ):
        from archive.services.pending_operation_permissions import (
            can_edit_pending_operation,
            require_pending_screen_access,
        )

        require_pending_screen_access()
        pending_doc = frappe.get_doc("Archive Pending Operation", operation_name)
        if not can_edit_pending_operation(pending_doc):
            frappe.throw(
                _("ليست لديك صلاحية تعديل أو تحويل هذه العملية المعلقة."),
                frappe.PermissionError,
            )
        if not frappe.has_permission("Archive Operation", "create"):
            frappe.throw(
                _("ليست لديك صلاحية إنشاء عملية في شاشة العمليات."),
                frappe.PermissionError,
            )

        orig_fy = cstr(pending_doc.fiscal_year).strip()
        require_fiscal_permission(orig_fy, "edit", check_open=True)
        require_fiscal_permission(orig_fy, "add", check_open=True)

        extra_vals = _parse(values, {})
        if not isinstance(extra_vals, dict):
            extra_vals = {}

        new_op = frappe.new_doc("Archive Operation")
        new_op.fiscal_year = orig_fy
        new_op.is_blocked_operation = cint(extra_vals.get("is_blocked_operation", 1 if not extra_vals.get("operation_no") else 0))
        new_op.operation_no = extra_vals.get("operation_no")
        new_op.customer = extra_vals.get("customer")
        new_op.amount = extra_vals.get("amount") or pending_doc.remaining_amount or pending_doc.total_suspended
        new_op.currency = extra_vals.get("currency") or pending_doc.currency or "SAR"
        new_op.transferring_bank = extra_vals.get("transferring_bank") or pending_doc.bank
        new_op.sender_account = extra_vals.get("sender_account") or pending_doc.account_number
        new_op.sender_name = extra_vals.get("sender_name") or pending_doc.card_name
        new_op.notes = extra_vals.get("notes") or pending_doc.notes
        new_op.insert(ignore_permissions=True)

        return {
            "name": new_op.name,
            "serial_no": new_op.serial_no,
            "fiscal_year": new_op.fiscal_year,
            "fiscal_sequence": new_op.fiscal_sequence,
            "fiscal_display_no": format_fiscal_display_no(
                new_op.fiscal_year,
                new_op.fiscal_sequence,
                new_op.serial_no,
            ),
            "source_pending_operation": pending_doc.name,
            "source_pending_fiscal_year": orig_fy,
            "status": new_op.status,
        }


    operation = frappe.get_doc(
        "Archive Operation",
        operation_name,
    )


    operation.check_permission(
        "read"
    )
    require_fiscal_permission(operation.fiscal_year, "edit", check_open=True)


    # ========================================================
    # Must be Pending
    # ========================================================

    if (
        operation.status
        != "معلقة"
    ):
        frappe.throw(
            _(
                "يمكن تنفيذ هذا الإجراء "
                "على العمليات المعلقة فقط."
            )
        )


    # ========================================================
    # Permission
    # ========================================================

    if not can_release_pending_operation():
        frappe.throw(
            _(
                "ليس لديك صلاحية نقل العملية "
                "من معلقة إلى غير مؤكدة."
            ),
            frappe.PermissionError,
        )


    system_datetime = (
        now_datetime()
    )


    changed_by = (
        frappe.session.user
    )


    old_status = (
        operation.status
    )


    # السماح للController بالانتقال الرسمي.
    operation.flags.allow_status_transition = (
        True
    )


    operation.status = (
        "غير مؤكدة"
    )


    operation.status_effective_datetime = (
        system_datetime
    )


    operation.status_changed_at = (
        system_datetime
    )


    operation.status_changed_by = (
        changed_by
    )


    operation.append(
        "status_history",
        {
            "from_status":
                old_status,

            "to_status":
                "غير مؤكدة",

            "status_effective_datetime":
                system_datetime,

            "system_datetime":
                system_datetime,

            "changed_by":
                changed_by,

            "remarks":
                "تم نقل العملية من معلقة إلى غير مؤكدة",
        },
    )


    operation.save(
        ignore_permissions=True
    )


    log_operation_event(
        operation.name,
        "status_change",
        "تم نقل العملية من معلقة إلى غير مؤكدة",

        details={
            "from_status":
                "معلقة",

            "to_status":
                "غير مؤكدة",

            "system_datetime":
                system_datetime,
        },

        remarks=
            "تم نقل العملية من معلقة إلى غير مؤكدة",

        effective_date=
            system_datetime.date(),

        event_source=
            "User",

        event_user=
            changed_by,

        event_datetime=
            system_datetime,
    )


    return {
        "name":
            operation.name,

        "from_status":
            old_status,

        "status":
            operation.status,

        "status_effective_datetime":
            operation.status_effective_datetime,

        "status_changed_at":
            operation.status_changed_at,

        "status_changed_by":
            operation.status_changed_by,
    }


_OPERATION_CONTEXT_DB_FIELDS = [
    "name",
    "serial_no",
    "fiscal_year",
    "fiscal_sequence",
    "operation_no",
    "customer",
    "amount",
    "currency",
    "customer_rate",
    "replacement_note",
    "beneficiary_name",
    "beneficiary_account",
    "beneficiary_bank",
    "swift_code",
    "country",
    "bank_transfer_rate",
    "sender_name",
    "sender_account",
    "execution_datetime",
    "transferring_bank",
    "request_date",
    "from_account",
    "reference_no",
    "notes",
    "status",
    "status_effective_datetime",
    "final_swift_file",
    "final_swift_required",
    "search_text",
    "operation_group",
    "operation_no_normalized",
    "allow_duplicate_operation_no",
    "is_blocked_operation",
    "is_incomplete_invoice",
    "owner",
    "creation",
    "modified",
]

_OPERATION_CONTEXT_COMPACT_SCHEMA = [
    *_OPERATION_CONTEXT_DB_FIELDS,
    "final_swift_count",
    "is_incomplete_resolved",
    "operation_no_duplicate_count",
    "operation_no_duplicate_index",
]


def _compute_duplicate_counts_for_tuples(
    rows: list[Any],
    idx_name: int,
    idx_fy: int,
    idx_norm: int,
    idx_creation: int,
) -> tuple[list[int], list[int]]:
    n = len(rows)
    dup_counts = [0] * n
    dup_indices = [0] * n
    groups: dict[tuple[str, str], list[int]] = {}

    for pos, row in enumerate(rows):
        norm = cstr(row[idx_norm]).strip()
        if not norm:
            continue
        fy = cstr(row[idx_fy]).strip()
        groups.setdefault((fy, norm), []).append(pos)

    for positions in groups.values():
        count = len(positions)
        if count == 1:
            pos = positions[0]
            dup_counts[pos] = 1
            dup_indices[pos] = 1
            continue
        positions.sort(
            key=lambda p: (
                rows[p][idx_creation] or "",
                rows[p][idx_name] or "",
            )
        )
        for rank, pos in enumerate(positions, start=1):
            dup_counts[pos] = count
            dup_indices[pos] = rank

    return dup_counts, dup_indices


def _enrich_operation_dict_rows(
    operations: list[frappe._dict],
    *,
    configured_final_swift_banks: set[str],
    creator_names: dict[str, str],
    final_swift_counts: dict[str, int],
    group_incomplete_map: dict[str, bool],
    can_view_timeline: bool,
    can_change_initial_status: bool,
    can_release_pending: bool,
    can_change_advanced_status: bool,
    can_attach_swift: bool,
    can_attach_incomplete: bool,
) -> None:
    operation_number_groups: dict[tuple[str, str], list[frappe._dict]] = {}

    for operation in operations:
        operation["fiscal_sequence"] = (
            cint(operation.get("fiscal_sequence"))
            or cint(operation.get("serial_no"))
        )
        operation["fiscal_display_no"] = format_fiscal_display_no(
            operation.get("fiscal_year"),
            operation.get("fiscal_sequence"),
            operation.get("serial_no"),
        )
        operation.setdefault("operation_no_duplicate_count", 0)
        operation.setdefault("operation_no_duplicate_index", 0)

        normalized = cstr(operation.get("operation_no_normalized")).strip()
        if not normalized:
            continue

        op_fy = cstr(operation.get("fiscal_year")).strip()
        operation_number_groups.setdefault((op_fy, normalized), []).append(operation)

    for group in operation_number_groups.values():
        count = len(group)
        if count == 1:
            group[0]["operation_no_duplicate_count"] = 1
            group[0]["operation_no_duplicate_index"] = 1
            continue
        group.sort(
            key=lambda item: (
                item.get("creation") or "",
                item.get("name") or "",
            )
        )
        for index, operation in enumerate(group, start=1):
            operation["operation_no_duplicate_count"] = count
            operation["operation_no_duplicate_index"] = index

    dynamic_search_cache: dict[tuple[str, str, str], str] = {}
    transitions_by_status = {
        st: list(get_allowed_status_transitions(st))
        for st in VALID_STATUSES
    }

    for operation in operations:
        owner_id = cstr(operation.get("owner")).strip()
        created_by_name = creator_names.get(owner_id, "")
        operation["created_by_name"] = created_by_name

        country_val = cstr(operation.get("country")).strip()
        status_val = cstr(operation.get("status")).strip()
        dyn_key = (country_val, status_val, owner_id)
        dynamic_text = dynamic_search_cache.get(dyn_key)
        if dynamic_text is None:
            dynamic_text = get_dynamic_operation_search_text(
                country=country_val,
                status=status_val,
                created_by_name=created_by_name,
                owner=owner_id,
            )
            dynamic_search_cache[dyn_key] = dynamic_text

        base_search = cstr(operation.get("search_text")).strip()
        if base_search and dynamic_text:
            operation["search_text"] = f"{base_search} {dynamic_text}"
        else:
            operation["search_text"] = base_search or dynamic_text

        operation["can_view_timeline"] = can_view_timeline

        final_swift_count = final_swift_counts.get(operation.name, 0)
        final_swift_required_flag = normalize_final_swift_required(
            operation.get("final_swift_required"),
            default=1,
        )
        final_swift_required = bool(
            final_swift_required_flag == 1
            and operation.transferring_bank
            and operation.transferring_bank in configured_final_swift_banks
        )

        operation["final_swift_required"] = final_swift_required
        operation["final_swift_required_flag"] = final_swift_required_flag
        operation["final_swift_count"] = final_swift_count
        operation["final_swift_limit"] = MAX_FINAL_SWIFT_FILES
        operation["has_final_swift"] = final_swift_count > 0
        operation["final_swift_pending"] = bool(
            final_swift_required and final_swift_count == 0
        )

        if final_swift_count > 0:
            operation["final_swift_status"] = "تم الإرفاق"
        elif operation["final_swift_pending"]:
            operation["final_swift_status"] = "بانتظار السويفت"
        else:
            operation["final_swift_status"] = "غير مطلوب"

        operation["can_attach_final_swift"] = bool(
            final_swift_required
            and final_swift_count < MAX_FINAL_SWIFT_FILES
            and can_attach_swift
        )

        op_group_name = cstr(operation.get("operation_group")).strip()
        is_incomplete = (
            group_incomplete_map[op_group_name]
            if op_group_name in group_incomplete_map
            else bool(cint(operation.get("is_incomplete_invoice")))
        )
        operation["is_incomplete_invoice"] = is_incomplete
        operation["can_attach_incomplete_invoice"] = bool(
            is_incomplete and can_attach_incomplete
        )

        if operation.status == "معلقة":
            operation["can_change_status"] = False
            operation["can_release_pending"] = bool(can_release_pending)
        else:
            operation["can_release_pending"] = False
            operation["can_change_status"] = (
                can_change_initial_status
                if operation.status == "غير مؤكدة"
                else can_change_advanced_status
            )

        operation["allowed_status_transitions"] = (
            transitions_by_status.get(operation.status, [])
            if operation["can_change_status"]
            else []
        )
        operation["customer_name"] = operation.customer
        operation["from_account_name"] = operation.from_account


@frappe.whitelist(methods=["GET"])
def get_operation_context_row(
    operation_name: str,
) -> dict[str, Any]:
    """
    تحديث سجل واحد (أو مجموعة التكرار التابعة له) دون إعادة تحميل جميع العمليات.
    """
    require_operations_screen_access()

    operation_name = cstr(operation_name).strip()
    if not operation_name:
        return {"rows": []}

    if not frappe.has_permission("Archive Operation", "read"):
        return {"rows": []}

    primary_rows = frappe.get_list(
        "Archive Operation",
        filters={"name": operation_name},
        fields=_OPERATION_CONTEXT_DB_FIELDS,
        limit_page_length=1,
    )
    if not primary_rows:
        return {"rows": []}

    primary = primary_rows[0]
    op_fy = cstr(primary.get("fiscal_year")).strip()
    op_norm = cstr(primary.get("operation_no_normalized")).strip()

    if op_norm and op_fy:
        operations = frappe.get_list(
            "Archive Operation",
            filters={
                "fiscal_year": op_fy,
                "operation_no_normalized": op_norm,
            },
            fields=_OPERATION_CONTEXT_DB_FIELDS,
            order_by="serial_no desc",
            limit_page_length=0,
        )
    else:
        operations = primary_rows

    if not operations:
        return {"rows": []}

    op_names = [row.name for row in operations]
    creator_ids = {
        cstr(op.get("owner")).strip()
        for op in operations
        if cstr(op.get("owner")).strip()
    }
    creator_names = (
        {
            row[0]: cstr(row[1]).strip()
            for row in frappe.db.sql(
                "SELECT name, full_name FROM `tabUser` WHERE name IN %s",
                (tuple(creator_ids),),
            )
        }
        if creator_ids
        else {}
    )
    final_swift_counts = {
        row[0]: cint(row[1])
        for row in frappe.db.sql(
            """
            SELECT parent, COUNT(*)
            FROM `tabArchive Operation Attachment`
            WHERE parent IN %s
              AND parenttype = 'Archive Operation'
              AND parentfield = 'attachments'
              AND is_final_swift = 1
            GROUP BY parent
            """,
            (tuple(op_names),),
        )
    }
    group_ids = {
        cstr(op.get("operation_group")).strip()
        for op in operations
        if cstr(op.get("operation_group")).strip()
    }
    group_incomplete_map = (
        {
            row[0]: bool(cint(row[1]))
            for row in frappe.db.sql(
                """
                SELECT name, is_incomplete_invoice
                FROM `tabArchive Operation Group`
                WHERE name IN %s
                """,
                (tuple(group_ids),),
            )
        }
        if group_ids
        else {}
    )

    _enrich_operation_dict_rows(
        operations,
        configured_final_swift_banks=get_final_swift_banks(),
        creator_names=creator_names,
        final_swift_counts=final_swift_counts,
        group_incomplete_map=group_incomplete_map,
        can_view_timeline=bool(can_view_operation_timeline()),
        can_change_initial_status=can_change_operation_status("غير مؤكدة"),
        can_release_pending=can_release_pending_operation(),
        can_change_advanced_status=can_change_operation_status("مؤكدة"),
        can_attach_swift=can_attach_final_swift(),
        can_attach_incomplete=can_attach_incomplete_invoice(),
    )

    return {"rows": operations}


@frappe.whitelist(
    methods=["GET", "POST"]
)
def get_operations_context(
    fiscal_year: str | list[str] | None = None,
    fiscal_years: str | list[str] | None = None,
    compact: int | str = 0,
) -> dict[str, Any]:
    """
    تحميل Snapshot كامل وخفيف لواجهة العمليات.

    يدعم compact=1 لإرسال صفوف مضغوطة (Schema + Rows) مع الحفاظ الكامل
    على الصلاحيات وجميع البيانات والتوافق العكسي مع المستدعين السابقين.
    """
    require_operations_screen_access()

    fiscal_ctx = get_screen_fiscal_context()
    requested_fy = fiscal_year if fiscal_year is not None else fiscal_years
    use_compact = bool(cint(compact))

    if not frappe.has_permission(
        "Archive Operation",
        "read",
    ):
        if requested_fy and cstr(requested_fy).strip().lower() not in ("", "[]", "none", "__none__", "all", "جميع السنوات", "*"):
            frappe.throw(_("ليست لديك صلاحية استعراض العمليات."), frappe.PermissionError)
        return {
            "version": 2,
            "compact": 1 if use_compact else 0,
            "schema": _OPERATION_CONTEXT_COMPACT_SCHEMA if use_compact else None,
            "rows": [] if use_compact else None,
            "records": [],
            "total": 0,
            "fiscal_context": fiscal_ctx,
        }

    allowed_fiscal_years = resolve_fiscal_year_filter(requested_fy, action="view")
    if not allowed_fiscal_years:
        return {
            "version": 2,
            "compact": 1 if use_compact else 0,
            "schema": _OPERATION_CONTEXT_COMPACT_SCHEMA if use_compact else None,
            "rows": [] if use_compact else None,
            "records": [],
            "total": 0,
            "fiscal_context": fiscal_ctx,
        }

    configured_final_swift_banks = get_final_swift_banks()
    fy_tuple = tuple(allowed_fiscal_years)

    can_view_timeline = bool(can_view_operation_timeline())
    can_change_initial_status = can_change_operation_status("غير مؤكدة")
    can_release_pending = can_release_pending_operation()
    can_change_advanced_status = can_change_operation_status("مؤكدة")
    can_attach_swift = can_attach_final_swift()
    can_attach_incomplete = can_attach_incomplete_invoice()

    final_swift_counts = {
        row[0]: cint(row[1])
        for row in frappe.db.sql(
            """
            SELECT a.parent, COUNT(*)
            FROM `tabArchive Operation Attachment` a
            INNER JOIN `tabArchive Operation` op ON op.name = a.parent
            WHERE a.parenttype = 'Archive Operation'
              AND a.parentfield = 'attachments'
              AND a.is_final_swift = 1
              AND op.fiscal_year IN %s
            GROUP BY a.parent
            """,
            (fy_tuple,),
        )
    }

    group_incomplete_map = {
        row[0]: bool(cint(row[1]))
        for row in frappe.db.sql(
            """
            SELECT DISTINCT g.name, g.is_incomplete_invoice
            FROM `tabArchive Operation Group` g
            INNER JOIN `tabArchive Operation` op ON op.operation_group = g.name
            WHERE op.fiscal_year IN %s
            """,
            (fy_tuple,),
        )
    }

    from archive.archive.doctype.archive_settings.archive_settings import (
        get_bank_transfer_rate_bounds_payload,
        get_saudi_customer_rate_bounds_payload,
        get_sender_account_validation_payload,
    )

    if use_compact:
        raw_rows = frappe.get_list(
            "Archive Operation",
            filters={"fiscal_year": ["in", allowed_fiscal_years]},
            fields=_OPERATION_CONTEXT_DB_FIELDS,
            order_by="serial_no desc",
            limit_page_length=0,
            as_list=True,
        )

        idx_name = _OPERATION_CONTEXT_DB_FIELDS.index("name")
        idx_fy = _OPERATION_CONTEXT_DB_FIELDS.index("fiscal_year")
        idx_norm = _OPERATION_CONTEXT_DB_FIELDS.index("operation_no_normalized")
        idx_group = _OPERATION_CONTEXT_DB_FIELDS.index("operation_group")
        idx_incomplete = _OPERATION_CONTEXT_DB_FIELDS.index("is_incomplete_invoice")
        idx_owner = _OPERATION_CONTEXT_DB_FIELDS.index("owner")
        idx_creation = _OPERATION_CONTEXT_DB_FIELDS.index("creation")
        idx_modified = _OPERATION_CONTEXT_DB_FIELDS.index("modified")

        dup_counts, dup_indices = _compute_duplicate_counts_for_tuples(
            raw_rows,
            idx_name,
            idx_fy,
            idx_norm,
            idx_creation,
        )

        creator_ids = set()
        max_modified = ""
        packed_rows: list[list[Any]] = []

        for pos, tup in enumerate(raw_rows):
            owner_id = cstr(tup[idx_owner]).strip()
            if owner_id:
                creator_ids.add(owner_id)

            mod_val = tup[idx_modified]
            if mod_val:
                mod_str = str(mod_val)
                if mod_str > max_modified:
                    max_modified = mod_str

            op_name = tup[idx_name]
            op_group = cstr(tup[idx_group]).strip()
            is_incomplete_res = (
                1
                if (
                    group_incomplete_map[op_group]
                    if op_group in group_incomplete_map
                    else bool(cint(tup[idx_incomplete]))
                )
                else 0
            )

            packed_rows.append(
                [
                    *tup,
                    final_swift_counts.get(op_name, 0),
                    is_incomplete_res,
                    dup_counts[pos],
                    dup_indices[pos],
                ]
            )

        creator_names = (
            {
                row[0]: cstr(row[1]).strip()
                for row in frappe.db.sql(
                    "SELECT name, full_name FROM `tabUser` WHERE name IN %s",
                    (tuple(creator_ids),),
                )
            }
            if creator_ids
            else {}
        )

        return {
            "compact": 1,
            "schema": _OPERATION_CONTEXT_COMPACT_SCHEMA,
            "rows": packed_rows,
            "total": len(packed_rows),
            "version": max_modified,
            "creators": creator_names,
            "final_swift_banks": list(configured_final_swift_banks),
            "fiscal_context": fiscal_ctx,
            "saudi_customer_rate_bounds": get_saudi_customer_rate_bounds_payload(),
            "bank_transfer_rate_bounds": get_bank_transfer_rate_bounds_payload(),
            "sender_account_validation": get_sender_account_validation_payload(),
            "shared_document_limits": get_shared_document_limits(),
            "capabilities": {
                "can_view_timeline": can_view_timeline,
                "can_change_initial_status": can_change_initial_status,
                "can_change_advanced_status": can_change_advanced_status,
                "can_attach_final_swift": can_attach_swift,
                "can_attach_incomplete_invoice": can_attach_incomplete,
                "can_release_pending": can_release_pending,
                "can_manage_attachments": bool(can_manage_operation_attachments()),
                "final_swift_limit": MAX_FINAL_SWIFT_FILES,
                "status_transitions": {
                    st: list(get_allowed_status_transitions(st))
                    for st in VALID_STATUSES
                },
            },
        }

    operations = frappe.get_list(
        "Archive Operation",
        filters={"fiscal_year": ["in", allowed_fiscal_years]},
        fields=_OPERATION_CONTEXT_DB_FIELDS,
        order_by="serial_no desc",
        limit_page_length=0,
    )

    creator_ids = {
        cstr(operation.get("owner")).strip()
        for operation in operations
        if cstr(operation.get("owner")).strip()
    }
    creator_names = (
        {
            row[0]: cstr(row[1]).strip()
            for row in frappe.db.sql(
                "SELECT name, full_name FROM `tabUser` WHERE name IN %s",
                (tuple(creator_ids),),
            )
        }
        if creator_ids
        else {}
    )

    _enrich_operation_dict_rows(
        operations,
        configured_final_swift_banks=configured_final_swift_banks,
        creator_names=creator_names,
        final_swift_counts=final_swift_counts,
        group_incomplete_map=group_incomplete_map,
        can_view_timeline=can_view_timeline,
        can_change_initial_status=can_change_initial_status,
        can_release_pending=can_release_pending,
        can_change_advanced_status=can_change_advanced_status,
        can_attach_swift=can_attach_swift,
        can_attach_incomplete=can_attach_incomplete,
    )

    context_version = ""
    if operations:
        context_version = str(
            max(
                (row.modified for row in operations if row.modified),
                default="",
            )
        )

    return {
        "records": operations,
        "total": len(operations),
        "version": context_version,
        "fiscal_context": fiscal_ctx,
        "saudi_customer_rate_bounds": get_saudi_customer_rate_bounds_payload(),
        "bank_transfer_rate_bounds": get_bank_transfer_rate_bounds_payload(),
        "sender_account_validation": get_sender_account_validation_payload(),
        "shared_document_limits": get_shared_document_limits(),
        "capabilities": {
            "can_change_initial_status": can_change_initial_status,
            "can_change_advanced_status": can_change_advanced_status,
            "can_attach_final_swift": can_attach_swift,
            "can_release_pending": can_release_pending,
            "can_manage_attachments": bool(can_manage_operation_attachments()),
        },
    }
# ============================================================
# Get operation for custom view dialog
# ============================================================

@frappe.whitelist(
    methods=["GET", "POST"]
)
def get_operation_for_view(
    operation_name: str,
) -> dict[str, Any]:
    require_operations_screen_access()

    # ========================================================
    # Validate operation identity
    # ========================================================

    operation_name = (
        operation_name or ""
    ).strip()


    if not operation_name:

        frappe.throw(
            _(
                "اسم العملية مطلوب."
            )
        )


    # ========================================================
    # Load current Part
    # ========================================================

    operation = frappe.get_doc(
        "Archive Operation",
        operation_name,
    )


    # المستخدم يجب أن يستطيع قراءة Archive Operation نفسها.
    operation.check_permission(
        "read"
    )
    require_fiscal_permission(operation.fiscal_year, "view", check_open=False)

    can_edit_fiscal_year = has_fiscal_permission(
        operation.fiscal_year,
        "edit",
        check_open=True,
    )


    # ========================================================
    # Basic edit permission
    #
    # هذه ما زالت صلاحية Write الحالية.
    # سنعيد تصميم editable fields في مرحلة Edit لاحقاً.
    # ========================================================

    can_edit_manual = bool(
        operation.has_permission(
            "write"
        )
        and can_edit_fiscal_year
    )

    can_edit_imported = bool(
        can_edit_imported_operation_fields(
            operation
        )
        and can_edit_fiscal_year
    )

    can_edit = bool(
        can_edit_manual
        or can_edit_imported
    )

    editable_fields = sorted(
        get_allowed_editable_fields_set(
            operation,
            can_edit_manual=can_edit_manual,
            can_edit_imported=can_edit_imported,
            can_edit_fiscal_year=can_edit_fiscal_year,
        )
    )


    # ========================================================
    # Part read model
    #
    # يحتوي:
    # - بيانات العملية
    # - Extraction
    # - Final Swift files
    # ========================================================

    operation_data = (
        serialize_operation_for_view(
            operation
        )
    )


    # ========================================================
    # Group read model
    #
    # يحتوي:
    # - Group identity
    # - parts count
    # - Shared Documents
    # - Shared Documents limit
    # ========================================================

    group_data = (
        get_operation_group_view_context(
            operation
        )
    )


    # ========================================================
    # Final Swift state
    #
    # نستخدم العدد الذي خرج من نفس operation serializer،
    # حتى يبقى Final Swift منفصلاً تماماً عن Shared Documents.
    # ========================================================

    final_swift_state = (
        get_final_swift_state(
            operation,

            final_swift_count=
                operation_data[
                    "final_swift_count"
                ],
        )
    )


    # ========================================================
    # Actionable Final Swift permission
    #
    # وجود الصلاحية وحده لا يكفي.
    #
    # يجب أيضاً:
    # - أن يكون البنك يحتاج Final Swift
    # - ألا يكون وصل للحد الأقصى
    # ========================================================

    can_add_final_swift = bool(
        final_swift_state[
            "final_swift_required"
        ]
        and
        final_swift_state[
            "final_swift_remaining"
        ] > 0
        and
        can_attach_final_swift(
            operation
        )
    )


    # ========================================================
    # Final View Read Model
    # ========================================================

    from archive.archive.doctype.archive_settings.archive_settings import (
        get_bank_transfer_rate_bounds_payload,
        get_saudi_customer_rate_bounds_payload,
        get_sender_account_validation_payload,
    )

    return {

        # ====================================================
        # Current Archive Operation / Part
        # ====================================================

        "operation":
            operation_data,

        "saudi_customer_rate_bounds":
            get_saudi_customer_rate_bounds_payload(),

        "bank_transfer_rate_bounds":
            get_bank_transfer_rate_bounds_payload(),

        "sender_account_validation":
            get_sender_account_validation_payload(),


        # ====================================================
        # Archive Operation Group
        # ====================================================

        "group":
            group_data,


        # ====================================================
        # Final Swift state
        # ====================================================

        "final_swift":
            final_swift_state,


        # ====================================================
        # Permissions / capabilities
        # ====================================================

        "permissions": {

            "can_edit":
                can_edit,

            "can_edit_manual_fields":
                can_edit_manual,

            "can_edit_imported_fields":
                can_edit_imported,

            "editable_fields":
                editable_fields,

            "can_change_status":
                bool(
                    can_change_operation_status(
                        operation.status
                    )
                    and can_edit_fiscal_year
                ),

            "can_manage_attachments":
                bool(
                    can_manage_operation_attachments(
                        operation
                    )
                    and can_edit_fiscal_year
                ),

            "can_preview_attachments":
                bool(
                    can_preview_operation_attachments(
                        operation
                    )
                ),

            "can_attach_final_swift":
                bool(
                    can_add_final_swift
                    and can_edit_fiscal_year
                ),

            "can_attach_incomplete_invoice":
                bool(
                    group_data.get("is_incomplete_invoice")
                    and can_attach_incomplete_invoice(operation)
                    and can_edit_fiscal_year
                ),

            "can_re_extract":
                bool(
                    can_re_extract_operation_data(
                        operation
                    )
                    and can_edit_fiscal_year
                ),
        },
    }





@frappe.whitelist(
    methods=["POST"]
)
def register_attachment_download(
    operation_name: str,

    attachment_name:
        str | None = None,

    shared_document_name:
        str | None = None,
) -> dict[str, Any]:
    """
    تسجيل تنزيل مستند من شاشة عرض العملية.

    يدعم:

    1. Part-level attachment
       - Extraction Source
       - Final Swift

    2. Group-level document
       - Shared Document

    لا نقبل file_url مباشرة من الواجهة.

    يجب دائماً إرسال هوية المستند نفسه:
        attachment_name
    أو:
        shared_document_name
    """
    require_operations_screen_access()

    operation_name = cstr(
        operation_name
    ).strip()


    attachment_name = cstr(
        attachment_name
    ).strip()


    shared_document_name = cstr(
        shared_document_name
    ).strip()


    # ========================================================
    # Validate request
    # ========================================================

    if not operation_name:

        frappe.throw(
            _("اسم العملية مطلوب.")
        )


    if (
        not attachment_name
        and
        not shared_document_name
    ):

        frappe.throw(
            _("المستند المطلوب تنزيله غير محدد.")
        )


    if (
        attachment_name
        and
        shared_document_name
    ):

        frappe.throw(
            _(
                "لا يمكن تحديد مرفق ومستند "
                "مشترك في طلب تنزيل واحد."
            )
        )


    # ========================================================
    # Current Archive Operation / Part
    # ========================================================

    operation = frappe.get_doc(
        "Archive Operation",
        operation_name,
    )


    operation.check_permission(
        "read"
    )
    require_fiscal_permission(operation.fiscal_year, "view", check_open=False)


    

    event_datetime = (
        now_datetime()
    )


    event_user = (
        frappe.session.user
    )


    # ========================================================
    # PATH A
    # Part-level attachment
    #
    # Extraction Source / Final Swift
    # ========================================================

    if attachment_name:
        # ====================================================
        # Part attachment download permission
        #
        # Extraction / Final Swift يحافظان على
        # صلاحية إدارة مرفقات العملية الحالية.
        # ====================================================

        if not can_manage_operation_attachments(
            operation
        ):

            frappe.throw(
                _(
                    "ليس لديك صلاحية تنزيل "
                    "مرفقات هذه العملية."
                ),
                frappe.PermissionError,
            )

        attachment = next(
            (
                row

                for row
                in (
                    operation.attachments
                    or []
                )

                if (
                    row.name
                    ==
                    attachment_name
                )
            ),
            None,
        )


        if not attachment:

            frappe.throw(
                _(
                    "المرفق غير موجود "
                    "في هذه العملية."
                )
            )


        if not attachment.file:

            frappe.throw(
                _(
                    "المرفق لا يحتوي على ملف."
                )
            )


        # ====================================================
        # Determine attachment role
        # ====================================================

        if attachment.is_final_swift:

            document_kind = (
                "final_swift"
            )

            document_label = (
                "السويفت النهائي"
            )


        elif attachment.is_extraction_source:

            document_kind = (
                "extraction_source"
            )

            document_label = (
                "مستند استخراج البيانات"
            )


        else:

            document_kind = (
                "operation_attachment"
            )

            document_label = (
                "مرفق العملية"
            )


        # ====================================================
        # Verify File record belongs to this operation
        #
        # لا نبحث عالمياً بواسطة URL فقط.
        # ====================================================

        file_filters = {
            "file_url":
                attachment.file,

            "attached_to_doctype":
                "Archive Operation",

            "attached_to_name":
                operation.name,
        }


        file_doc_name = frappe.db.get_value(
            "File",
            file_filters,
            "name",
        )


        if not file_doc_name:

            frappe.throw(
                _(
                    "ملف المرفق غير موجود."
                )
            )


        file_doc = frappe.get_doc(
            "File",
            file_doc_name,
        )


        file_name = (
            attachment.file_name
            or file_doc.file_name
            or "مرفق"
        )


        # ====================================================
        # Timeline
        # ====================================================

        log_operation_event(
            operation.name,
            "attachment_downloaded",

            "تم تنزيل {0}: {1}".format(
                document_label,
                file_name,
            ),

            details={
                "document_kind":
                    document_kind,

                "attachment_name":
                    attachment.name,

                "file_id":
                    file_doc.name,

                "file_name":
                    file_name,

                "file_url":
                    attachment.file,

                "is_extraction_source":
                    bool(
                        attachment
                            .is_extraction_source
                    ),

                "is_final_swift":
                    bool(
                        attachment
                            .is_final_swift
                    ),
            },

            event_source=
                "User",

            event_user=
                event_user,

            event_datetime=
                event_datetime,
        )


        return {
            "file_url":
                attachment.file,

            "download_url":
                _build_operation_attachment_stream_url(
                    operation.name,
                    attachment_name=attachment.name,
                    inline=False,
                ),

            "file_name":
                file_name,

            "document_kind":
                document_kind,
        }


    # ========================================================
    # PATH B
    # Group-level Shared Document
    # ========================================================

    shared_document = frappe.get_doc(
        "Archive Operation Document",
        shared_document_name,
    )


    # ========================================================
    # Security boundary
    #
    # المستند يجب أن يكون تابعاً لنفس Group
    # الخاصة بالـPart المفتوح.
    #
    # source_operation لا نستخدمها للتحقق،
    # لأن المستند Shared وقد يكون أضيف أصلاً
    # من Part آخر داخل نفس Group.
    # ========================================================

    if (
        cstr(
            shared_document
                .operation_group
        ).strip()
        !=
        cstr(
            operation
                .operation_group
        ).strip()
    ):

        frappe.throw(
            _(
                "المستند المشترك لا يتبع "
                "مجموعة هذه العملية."
            ),
            frappe.PermissionError,
        )


    if not shared_document.file:

        frappe.throw(
            _(
                "المستند المشترك لا يحتوي "
                "على ملف."
            )
        )


    # ========================================================
    # Verify exact File is attached to this AOD
    #
    # لا نستخدم file_url وحده كهوية.
    # ========================================================

    shared_file_doc_name = (
        frappe.db.get_value(
            "File",
            {
                "file_url":
                    shared_document.file,

                "attached_to_doctype":
                    "Archive Operation Document",

                "attached_to_name":
                    shared_document.name,
            },
            "name",
        )
    )


    if not shared_file_doc_name:

        frappe.throw(
            _(
                "ملف المستند المشترك "
                "غير موجود."
            )
        )


    shared_file_doc = frappe.get_doc(
        "File",
        shared_file_doc_name,
    )


    file_name = (
        shared_document.file_name
        or shared_file_doc.file_name
        or "مستند مشترك"
    )


    # ========================================================
    # Timeline
    #
    # مهم:
    #
    # الحدث يسجل على العملية التي قام المستخدم
    # بالتنزيل منها الآن.
    #
    # حتى لو كان source_operation للمستند
    # Part آخر داخل نفس Group.
    # ========================================================

    log_operation_event(
        operation.name,
        "attachment_downloaded",

        "تم تنزيل مستند مشترك: {0}".format(
            file_name
        ),

        details={
            "document_kind":
                "shared_document",

            "shared_document_name":
                shared_document.name,

            "operation_group":
                operation.operation_group,

            "source_operation":
                shared_document
                    .source_operation,

            "document_role":
                shared_document
                    .document_role,

            "file_id":
                shared_file_doc.name,

            "file_name":
                file_name,

            "file_url":
                shared_document.file,
        },

        event_source=
            "User",

        event_user=
            event_user,

        event_datetime=
            event_datetime,
    )


    return {
        "file_url":
            shared_document.file,

        "download_url":
            _build_operation_attachment_stream_url(
                operation.name,
                shared_document_name=shared_document.name,
                inline=False,
            ),

        "file_name":
            file_name,

        "document_kind":
            "shared_document",
    }


def _build_operation_attachment_stream_url(
    operation_name: str,
    *,
    attachment_name: str = "",
    shared_document_name: str = "",
    inline: bool = False,
) -> str:
    from urllib.parse import urlencode

    params: dict[str, Any] = {
        "operation_name": cstr(operation_name).strip(),
        "inline": 1 if inline else 0,
    }
    if attachment_name:
        params["attachment_name"] = cstr(attachment_name).strip()
    if shared_document_name:
        params["shared_document_name"] = cstr(shared_document_name).strip()
    return f"/api/method/archive.api.operations.stream_operation_attachment?{urlencode(params)}"


def _detect_operation_attachment_file_kind(file_name_or_url: str) -> str:
    clean = cstr(file_name_or_url).strip().lower().split("?")[0].split("#")[0]
    ext = clean.rsplit(".", 1)[-1] if "." in clean else ""
    if ext == "pdf":
        return "pdf"
    if ext in {"png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "avif"}:
        return "image"
    return "file"


def _resolve_operation_attachment_target(
    operation_name: str,
    attachment_name: str | None = None,
    shared_document_name: str | None = None,
    *,
    for_download: bool = False,
) -> dict[str, Any]:
    require_operations_screen_access()

    clean_op = cstr(operation_name).strip()
    clean_att = cstr(attachment_name).strip()
    clean_shared = cstr(shared_document_name).strip()

    if not clean_op:
        frappe.throw(_("اسم العملية مطلوب."), frappe.ValidationError)

    if not clean_att and not clean_shared:
        frappe.throw(_("المستند المطلوب غير محدد."), frappe.ValidationError)

    if clean_att and clean_shared:
        frappe.throw(
            _("لا يمكن تحديد مرفق ومستند مشترك في طلب واحد."),
            frappe.ValidationError,
        )

    operation = frappe.get_doc("Archive Operation", clean_op)
    operation.check_permission("read")
    require_fiscal_permission(operation.fiscal_year, "view", check_open=False)

    if not for_download and not can_preview_operation_attachments(operation):
        frappe.throw(
            _("ليس لديك صلاحية معاينة مرفقات هذه العملية."),
            frappe.PermissionError,
        )

    if clean_att:
        if for_download and not can_manage_operation_attachments(operation):
            frappe.throw(
                _("ليس لديك صلاحية تنزيل مرفقات هذه العملية."),
                frappe.PermissionError,
            )

        attachment = next(
            (
                row
                for row in (operation.attachments or [])
                if row.name == clean_att
            ),
            None,
        )
        if not attachment:
            frappe.throw(_("المرفق غير موجود في هذه العملية."), frappe.DoesNotExistError)
        if not attachment.file:
            frappe.throw(_("المرفق لا يحتوي على ملف."), frappe.ValidationError)

        if attachment.is_final_swift:
            document_kind = "final_swift"
            document_label = "السويفت النهائي"
        elif attachment.is_extraction_source:
            document_kind = "extraction_source"
            document_label = "مستند استخراج البيانات"
        else:
            document_kind = "operation_attachment"
            document_label = "مرفق العملية"

        file_doc_name = frappe.db.get_value(
            "File",
            {
                "file_url": attachment.file,
                "attached_to_doctype": "Archive Operation",
                "attached_to_name": operation.name,
            },
            "name",
        )
        if not file_doc_name:
            frappe.throw(_("ملف المرفق غير موجود."), frappe.DoesNotExistError)

        file_doc = frappe.get_doc("File", file_doc_name)
        content = file_doc.get_content()
        file_name = cstr(
            attachment.file_name or file_doc.file_name or "مرفق"
        ).strip()

        return {
            "operation": operation,
            "file_doc": file_doc,
            "content": content,
            "file_name": file_name,
            "file_url": attachment.file,
            "file_kind": _detect_operation_attachment_file_kind(
                file_name or attachment.file
            ),
            "document_kind": document_kind,
            "document_label": document_label,
            "attachment": attachment,
            "shared_document": None,
        }

    shared_document = frappe.get_doc(
        "Archive Operation Document",
        clean_shared,
    )
    if (
        cstr(shared_document.operation_group).strip()
        != cstr(operation.operation_group).strip()
    ):
        frappe.throw(
            _("المستند المشترك لا يتبع مجموعة هذه العملية."),
            frappe.PermissionError,
        )
    if not shared_document.file:
        frappe.throw(
            _("المستند المشترك لا يحتوي على ملف."),
            frappe.ValidationError,
        )

    shared_file_doc_name = frappe.db.get_value(
        "File",
        {
            "file_url": shared_document.file,
            "attached_to_doctype": "Archive Operation Document",
            "attached_to_name": shared_document.name,
        },
        "name",
    )
    if not shared_file_doc_name:
        frappe.throw(
            _("ملف المستند المشترك غير موجود."),
            frappe.DoesNotExistError,
        )

    shared_file_doc = frappe.get_doc("File", shared_file_doc_name)
    content = shared_file_doc.get_content()
    file_name = cstr(
        shared_document.file_name or shared_file_doc.file_name or "مستند مشترك"
    ).strip()

    shared_role = normalize_shared_document_role(
        shared_document.document_role,
        is_new_invoice=bool(cint(getattr(shared_document, "is_new_invoice", 0))),
    )

    return {
        "operation": operation,
        "file_doc": shared_file_doc,
        "content": content,
        "file_name": file_name,
        "file_url": shared_document.file,
        "file_kind": _detect_operation_attachment_file_kind(
            file_name or shared_document.file
        ),
        "document_kind": "shared_document",
        "document_label": get_document_role_label(shared_role),
        "attachment": None,
        "shared_document": shared_document,
    }


@frappe.whitelist(
    methods=["POST"]
)
def register_attachment_view(
    operation_name: str,
    attachment_name: str | None = None,
    shared_document_name: str | None = None,
) -> dict[str, Any]:
    resolved = _resolve_operation_attachment_target(
        operation_name=operation_name,
        attachment_name=attachment_name,
        shared_document_name=shared_document_name,
        for_download=False,
    )

    operation = resolved["operation"]
    file_doc = resolved["file_doc"]
    file_name = resolved["file_name"]
    file_url = resolved["file_url"]
    file_kind = resolved["file_kind"]
    document_kind = resolved["document_kind"]
    document_label = resolved["document_label"]
    attachment = resolved["attachment"]
    shared_document = resolved["shared_document"]

    event_datetime = now_datetime()
    event_user = frappe.session.user

    if attachment is not None:
        log_operation_event(
            operation.name,
            "attachment_viewed",
            "تم عرض {0}: {1}".format(document_label, file_name),
            details={
                "document_kind": document_kind,
                "attachment_name": attachment.name,
                "file_id": file_doc.name,
                "file_name": file_name,
                "file_url": file_url,
                "is_extraction_source": bool(attachment.is_extraction_source),
                "is_final_swift": bool(attachment.is_final_swift),
            },
            event_source="User",
            event_user=event_user,
            event_datetime=event_datetime,
        )
        open_url = _build_operation_attachment_stream_url(
            operation.name,
            attachment_name=attachment.name,
            inline=True,
        )
        download_url = _build_operation_attachment_stream_url(
            operation.name,
            attachment_name=attachment.name,
            inline=False,
        )
    else:
        log_operation_event(
            operation.name,
            "attachment_viewed",
            "تم عرض مستند مشترك: {0}".format(file_name),
            details={
                "document_kind": "shared_document",
                "shared_document_name": shared_document.name,
                "operation_group": operation.operation_group,
                "source_operation": shared_document.source_operation,
                "document_role": shared_document.document_role,
                "file_id": file_doc.name,
                "file_name": file_name,
                "file_url": file_url,
            },
            event_source="User",
            event_user=event_user,
            event_datetime=event_datetime,
        )
        open_url = _build_operation_attachment_stream_url(
            operation.name,
            shared_document_name=shared_document.name,
            inline=True,
        )
        download_url = _build_operation_attachment_stream_url(
            operation.name,
            shared_document_name=shared_document.name,
            inline=False,
        )

    return {
        "file_url": file_url,
        "open_url": open_url,
        "download_url": download_url,
        "file_name": file_name,
        "file_kind": file_kind,
        "document_kind": document_kind,
    }


@frappe.whitelist()
def stream_operation_attachment(
    operation_name: str,
    attachment_name: str | None = None,
    shared_document_name: str | None = None,
    inline: int | str = 0,
) -> None:
    import mimetypes

    is_inline = bool(cint(inline))
    resolved = _resolve_operation_attachment_target(
        operation_name=operation_name,
        attachment_name=attachment_name,
        shared_document_name=shared_document_name,
        for_download=not is_inline,
    )

    file_name = resolved["file_name"]
    content = resolved["content"]
    content_type, _ = mimetypes.guess_type(file_name)

    frappe.local.response.filename = file_name
    frappe.local.response.filecontent = content
    frappe.local.response.type = "download"
    frappe.local.response.display_content_as = "inline" if is_inline else "attachment"
    if content_type:
        frappe.local.response.content_type = content_type




@frappe.whitelist(
    methods=["POST"]
)
def attach_final_swift(
    operation_name: str,

    files:
        list[dict[str, Any]]
        | str
        | None = None,

    # ========================================================
    # Legacy compatibility
    #
    # نبقيه مؤقتاً فقط حتى نعدل
    # final_swift_dialog.js في الخطوة التالية.
    #
    # المسار الجديد يجب أن يستخدم files + file_id.
    # ========================================================
    file_urls:
        list[str]
        | str
        | None = None,
) -> dict[str, Any]:
    require_operations_screen_access()

    operation_name = cstr(
        operation_name
    ).strip()


    files = _parse(
        files,
        [],
    )


    file_urls = _parse(
        file_urls,
        [],
    )


    # ========================================================
    # Validate operation
    # ========================================================

    if not operation_name:

        frappe.throw(
            _("اسم العملية مطلوب.")
        )


    # ========================================================
    # Validate new payload
    # ========================================================

    if not isinstance(
        files,
        list,
    ):

        frappe.throw(
            _(
                "بيانات ملفات السويفت النهائي "
                "غير صحيحة."
            )
        )


    # ========================================================
    # Validate legacy payload
    # ========================================================

    if isinstance(
        file_urls,
        str,
    ):

        file_urls = [
            file_urls
        ]


    if not isinstance(
        file_urls,
        list,
    ):

        frappe.throw(
            _(
                "بيانات ملفات السويفت النهائي "
                "القديمة غير صحيحة."
            )
        )


    # ========================================================
    # Do not accept both payload styles
    # ========================================================

    if (
        files
        and
        file_urls
    ):

        frappe.throw(
            _(
                "لا يمكن إرسال files و file_urls "
                "معاً في نفس الطلب."
            )
        )


    # ========================================================
    # Current operation
    # ========================================================

    operation = frappe.get_doc(
        "Archive Operation",
        operation_name,
    )


    operation.check_permission(
        "read"
    )


    # ========================================================
    # Dedicated Final Swift permission
    # ========================================================

    if not can_attach_final_swift(
        operation
    ):

        frappe.throw(
            _(
                "ليس لديك صلاحية إرفاق "
                "السويفت النهائي."
            ),
            frappe.PermissionError,
        )
    require_fiscal_permission(operation.fiscal_year, "edit", check_open=True)


    # ========================================================
    # Final Swift business state
    # ========================================================

    configured_banks = (
        get_final_swift_banks()
    )


    swift_state = (
        get_final_swift_state(
            operation,
            configured_banks,
        )
    )


    if not swift_state[
        "final_swift_required"
    ]:

        frappe.throw(
            _(
                "البنك المحول لهذه العملية "
                "غير موجود ضمن بنوك "
                "السويفت النهائي في الإعدادات."
            )
        )


    current_count = (
        swift_state[
            "final_swift_count"
        ]
    )


    remaining = (
        MAX_FINAL_SWIFT_FILES
        -
        current_count
    )


    if remaining <= 0:

        frappe.throw(
            _(
                "تم الوصول إلى الحد الأقصى "
                "لملفات السويفت النهائي وهو "
                "{0} ملفات."
            ).format(
                MAX_FINAL_SWIFT_FILES
            )
        )


    # ========================================================
    # Resolve exact File documents
    #
    # New mode:
    #     file_id هو الهوية الأساسية.
    #
    # Legacy mode:
    #     file_url فقط حتى نعدل الواجهة في
    #     الخطوة التالية.
    # ========================================================

    file_docs = []

    seen_file_ids = set()

    seen_file_urls = set()


    # ========================================================
    # NEW exact identity payload
    # ========================================================

    if files:

        for item in files:

            if not isinstance(
                item,
                dict,
            ):

                frappe.throw(
                    _(
                        "صيغة أحد ملفات "
                        "السويفت النهائي غير صحيحة."
                    )
                )


            file_id = cstr(
                item.get(
                    "file_id"
                )
            ).strip()


            file_url = cstr(
                item.get(
                    "file_url"
                )
                or item.get(
                    "file"
                )
            ).strip()


            if not file_id:

                frappe.throw(
                    _(
                        "يوجد ملف سويفت نهائي "
                        "بدون معرف File."
                    )
                )


            if not file_url:

                frappe.throw(
                    _(
                        "يوجد ملف سويفت نهائي "
                        "بدون رابط ملف."
                    )
                )


            # ====================================================
            # Duplicate exact File inside same request
            # ====================================================

            if (
                file_id
                in seen_file_ids
            ):
                continue


            seen_file_ids.add(
                file_id
            )


            # ====================================================
            # Exact temporary File
            #
            # file_id هو الهوية.
            # file_url تحقق إضافي فقط.
            # ====================================================

            file_doc = (
                get_unattached_uploaded_file(
                    file_id=
                        file_id,

                    file_url=
                        file_url,
                )
            )


            file_docs.append(
                file_doc
            )


    # ========================================================
    # LEGACY URL-only payload
    #
    # مؤقت حتى تعديل final_swift_dialog.js.
    # ========================================================

    else:

        for raw_file_url in (
            file_urls
        ):

            file_url = cstr(
                raw_file_url
            ).strip()


            if not file_url:
                continue


            if (
                file_url
                in seen_file_urls
            ):
                continue


            seen_file_urls.add(
                file_url
            )


            file_doc = (
                get_unattached_uploaded_file(
                    file_url=
                        file_url,
                )
            )


            file_docs.append(
                file_doc
            )


    # ========================================================
    # At least one file
    # ========================================================

    if not file_docs:

        frappe.throw(
            _(
                "يجب إرفاق ملف سويفت نهائي "
                "واحد على الأقل."
            )
        )


    # ========================================================
    # Maximum count
    # ========================================================

    if (
        len(
            file_docs
        )
        >
        remaining
    ):

        frappe.throw(
            _(
                "يمكن إضافة {0} ملف فقط "
                "لهذه العملية. "
                "الحد الأقصى هو {1} ملفات."
            ).format(
                remaining,
                MAX_FINAL_SWIFT_FILES,
            )
        )


    # ========================================================
    # Validate every File before changing anything
    # ========================================================

    for file_doc in (
        file_docs
    ):

        file_name = cstr(
            file_doc.file_name
            or file_doc.file_url
        ).strip()


        extension = (
            Path(
                file_name
            )
            .suffix
            .lower()
        )


        if (
            extension
            not in
            FINAL_SWIFT_ALLOWED_EXTENSIONS
        ):

            frappe.throw(
                _(
                    "صيغة أحد ملفات السويفت "
                    "النهائي غير مدعومة."
                )
            )


    # ========================================================
    # Audit values
    # ========================================================

    uploaded_at = (
        now_datetime()
    )


    uploaded_by = (
        frappe.session.user
    )


    # ========================================================
    # Append Final Swift child rows
    #
    # هذه الملفات:
    # - Part-specific
    # - لا تدخل في Shared Documents
    # - لا تدخل في عداد Shared Documents = 10
    # ========================================================

    for file_doc in (
        file_docs
    ):

        operation.append(
            "attachments",
            {
                "file":
                    file_doc.file_url,

                "file_name":
                    file_doc.file_name,

                "is_extraction_source":
                    0,

                "is_final_swift":
                    1,
            },
        )


    # ========================================================
    # Summary fields
    #
    # تشير إلى آخر Final Swift فقط.
    #
    # القائمة الحقيقية تبقى في attachments.
    # ========================================================

    operation.final_swift_file = (
        file_docs[-1]
            .file_url
    )


    operation.final_swift_uploaded_at = (
        uploaded_at
    )


    operation.final_swift_uploaded_by = (
        uploaded_by
    )


    # ========================================================
    # Bind the exact uploaded File records BEFORE save
    #
    # Archive Operation Attachment.file هو Attach.
    #
    # لذلك نربط File المحدد نفسه بالحقل "file"
    # قبل operation.save().
    #
    # إذا فشل الحفظ:
    # transaction rollback يعيد File إلى حالته السابقة.
    # ========================================================

    for file_doc in (
        file_docs
    ):

        file_doc.db_set(
            {
                "attached_to_doctype":
                    "Archive Operation",

                "attached_to_name":
                    operation.name,

                "attached_to_field":
                    "file",
            },
            update_modified=False,
        )


    # ========================================================
    # ONE operation save
    #
    # Frappe يرى الآن File record مرتبطاً بالفعل
    # بالزوج:
    #
    #     file_url + attached_to_field="file"
    #
    # فلا يحتاج اختيار orphan آخر لنفس URL
    # من أجل Child Attach field.
    # ========================================================

    operation.save(
        ignore_permissions=True
    )


    # ========================================================
    # Reload authoritative state
    # ========================================================

    operation.reload()


    final_swift_count = (
        get_final_swift_count(
            operation
        )
    )


    # ========================================================
    # Timeline
    # ========================================================

    log_operation_event(
        operation.name,
        "final_swift_added",

        build_file_event_title(
            single_title=
                "تم إرفاق ملف سويفت نهائي",

            multi_title=
                "تم إرفاق {0} ملفات سويفت نهائي".format(
                    len(file_docs)
                ),

            files=
                file_docs,
        ),

        details={
            "files": [
                {
                    "file_id":
                        file_doc.name,

                    "file_name":
                        file_doc.file_name,

                    "file_url":
                        file_doc.file_url,
                }

                for file_doc
                in file_docs
            ],

            "added_count":
                len(
                    file_docs
                ),

            "final_swift_count":
                final_swift_count,

            "final_swift_limit":
                MAX_FINAL_SWIFT_FILES,
        },

        event_source=
            "User",

        event_user=
            uploaded_by,

        event_datetime=
            uploaded_at,
    )


    # ========================================================
    # Response
    # ========================================================

    return {
        "name":
            operation.name,

        "final_swift_file":
            operation.final_swift_file,

        "final_swift_uploaded_at":
            operation.final_swift_uploaded_at,

        "final_swift_uploaded_by":
            operation.final_swift_uploaded_by,

        "has_final_swift":
            final_swift_count > 0,

        "final_swift_pending":
            False,

        "final_swift_count":
            final_swift_count,

        "final_swift_limit":
            MAX_FINAL_SWIFT_FILES,

        "final_swift_remaining":
            max(
                MAX_FINAL_SWIFT_FILES
                -
                final_swift_count,
                0,
            ),

        "files": [
            {
                "file_id":
                    file_doc.name,

                "file_name":
                    file_doc.file_name,

                "file_url":
                    file_doc.file_url,
            }

            for file_doc
            in file_docs
        ],
    }


@frappe.whitelist(
    methods=["POST"]
)
def attach_incomplete_invoice(
    operation_name: str,
    files:
        list[dict[str, Any]]
        | str
        | None = None,
    file_urls:
        list[str]
        | str
        | None = None,
) -> dict[str, Any]:
    """
    استكمال الفاتورة غير المكتملة على مستوى مجموعة العملية المشتركة.
    """
    require_operations_screen_access()

    operation_name = cstr(
        operation_name
    ).strip()

    files = _parse(
        files,
        [],
    )
    file_urls = _parse(
        file_urls,
        [],
    )

    if not operation_name:
        frappe.throw(
            _("اسم العملية مطلوب.")
        )

    if not isinstance(files, list):
        frappe.throw(
            _("بيانات ملفات الفاتورة غير صحيحة.")
        )

    if isinstance(file_urls, str):
        file_urls = [file_urls]

    if not isinstance(file_urls, list):
        frappe.throw(
            _("بيانات ملفات الفاتورة غير صحيحة.")
        )

    if files and file_urls:
        frappe.throw(
            _("لا يمكن إرسال files و file_urls معاً في نفس الطلب.")
        )

    operation = frappe.get_doc(
        "Archive Operation",
        operation_name,
    )
    operation.check_permission("read")

    if not can_attach_incomplete_invoice(operation):
        frappe.throw(
            _("ليس لديك صلاحية إرفاق الفاتورة غير المكتملة."),
            frappe.PermissionError,
        )
    require_fiscal_permission(operation.fiscal_year, "edit", check_open=True)

    operation_group = cstr(
        operation.operation_group
    ).strip()
    if not operation_group:
        frappe.throw(
            _("هذه العملية غير مرتبطة بمجموعة عملية.")
        )

    # Lock the shared operation group row to prevent concurrent completions
    locked_group = frappe.db.sql(
        """
        SELECT name, is_incomplete_invoice
        FROM `tabArchive Operation Group`
        WHERE name = %s
        FOR UPDATE
        """,
        (operation_group,),
        as_dict=True,
    )
    if not locked_group:
        frappe.throw(
            _("مجموعة العملية غير موجودة.")
        )

    if not cint(locked_group[0].get("is_incomplete_invoice")):
        frappe.throw(
            _("تم استكمال الفاتورة الخاصة بهذه العملية مسبقاً.")
        )

    file_docs = []
    seen_file_ids = set()
    seen_file_urls = set()

    if files:
        for item in files:
            if isinstance(item, str):
                raw_url = cstr(item).strip()
                if not raw_url or raw_url in seen_file_urls:
                    continue
                seen_file_urls.add(raw_url)
                file_doc = get_unattached_uploaded_file(file_url=raw_url)
                file_docs.append(file_doc)
                continue

            if not isinstance(item, dict):
                frappe.throw(
                    _("صيغة أحد ملفات الفاتورة غير صحيحة.")
                )

            file_id = cstr(item.get("file_id")).strip() or None
            file_url = cstr(
                item.get("file_url")
                or item.get("file")
            ).strip()

            if not file_url:
                frappe.throw(
                    _("يوجد ملف فاتورة بدون رابط ملف.")
                )

            if file_id:
                if file_id in seen_file_ids:
                    continue
                seen_file_ids.add(file_id)
            else:
                if file_url in seen_file_urls:
                    continue
                seen_file_urls.add(file_url)

            file_doc = get_unattached_uploaded_file(
                file_id=file_id,
                file_url=file_url,
            )
            file_docs.append(file_doc)
    else:
        for raw_file_url in file_urls:
            file_url = cstr(raw_file_url).strip()
            if not file_url or file_url in seen_file_urls:
                continue
            seen_file_urls.add(file_url)
            file_doc = get_unattached_uploaded_file(
                file_url=file_url,
            )
            file_docs.append(file_doc)

    if not file_docs:
        frappe.throw(
            _("يجب إرفاق ملف فاتورة جديد واحد على الأقل لاستكمال الفاتورة.")
        )

    for file_doc in file_docs:
        if (
            operation.extraction_source_file
            and cstr(file_doc.file_url).strip() == cstr(operation.extraction_source_file).strip()
        ):
            frappe.throw(
                _("ملف استخراج البيانات لا يمكن استخدامه كملف فاتورة مشتركة.")
            )

    created_documents = create_shared_operation_documents(
        operation=operation,
        file_docs=file_docs,
        is_new_invoice=True,
    )

    created_urls = {
        doc.file
        for doc in created_documents
    }
    for file_doc in file_docs:
        if file_doc.file_url in created_urls:
            continue
        delete_unattached_file(file_doc)

    if not created_documents:
        frappe.throw(
            _("يجب إرفاق ملف فاتورة جديد واحد على الأقل لاستكمال الفاتورة.")
        )

    uploaded_at = now_datetime()
    uploaded_by = frappe.session.user

    # Complete the shared invoice state on the group and all linked parts
    frappe.db.set_value(
        "Archive Operation Group",
        operation_group,
        "is_incomplete_invoice",
        0,
        update_modified=False,
    )
    frappe.db.sql(
        """
        UPDATE `tabArchive Operation`
        SET is_incomplete_invoice = 0
        WHERE operation_group = %s
        """,
        (operation_group,),
    )

    operation.reload()

    log_operation_event(
        operation.name,
        "incomplete_invoice_completed",
        "تم استكمال الفاتورة غير المكتملة",
        details={
            "operation_group":
                operation_group,
            "operation_no":
                operation.operation_no,
            "added_count":
                len(created_documents),
            "files_count":
                len(created_documents),
            "files": [
                {
                    "document":
                        doc.name,
                    "file_name":
                        doc.file_name,
                    "file_url":
                        doc.file,
                    "is_new_invoice":
                        True,
                }
                for doc in created_documents
            ],
        },
        event_source="User",
        event_user=uploaded_by,
        event_datetime=uploaded_at,
    )

    group_context = get_operation_group_view_context(operation)

    return {
        "name":
            operation.name,
        "operation_group":
            operation_group,
        "is_incomplete_invoice":
            False,
        "can_attach_incomplete_invoice":
            False,
        "shared_documents_count":
            group_context["shared_documents_count"],
        "shared_documents_limit":
            group_context["shared_documents_limit"],
        "operation":
            serialize_operation_for_view(operation),
        "group":
            group_context,
        "files": [
            {
                "document":
                    doc.name,
                "file_name":
                    doc.file_name,
                "file_url":
                    doc.file,
                "is_new_invoice":
                    True,
            }
            for doc in created_documents
        ],
    }

# ============================================================
# Change operation status
# ============================================================

@frappe.whitelist(
    methods=["POST"]
)
def change_operation_status(
    operation_name: str,
    status: str,
    status_effective_datetime: str,
    remarks: str | None = None,
) -> dict[str, Any]:
    require_operations_screen_access()

    operation_name = (
        operation_name or ""
    ).strip()

    status = (
        status or ""
    ).strip()

    remarks = (
        remarks or ""
    ).strip()

    if not operation_name:
        frappe.throw(
            _(
                "اسم العملية مطلوب."
            )
        )

    if (
        status
        not in VALID_STATUSES
    ):
        frappe.throw(
            _(
                "حالة العملية غير صحيحة."
            )
        )

    if not status_effective_datetime:
        frappe.throw(
            _(
                "تاريخ الحالة مطلوب."
            )
        )

    operation = frappe.get_doc(
        "Archive Operation",
        operation_name,
    )

    # تغيير الحالة يحتاج Read على الأقل.
    operation.check_permission(
        "read"
    )

    if (
        operation.status
        == "معلقة"
    ):
        frappe.throw(
            _(
                "العملية المعلقة يجب نقلها أولاً "
                "إلى غير مؤكدة من الإجراء المخصص."
            )
        )

    # صلاحية تغيير الحالة مستقلة
    # عن صلاحية تعديل بيانات العملية.
    if not can_change_operation_status(
        operation.status
    ):
        frappe.throw(
            _(
                "ليس لديك صلاحية تغيير حالة هذه العملية."
            ),
            frappe.PermissionError,
        )
    require_fiscal_permission(operation.fiscal_year, "edit", check_open=True)

    old_status = (
        operation.status
    )

    if (
        old_status
        == status
    ):
        frappe.throw(
            _(
                "الحالة الجديدة مطابقة للحالة الحالية."
            )
        )

    allowed_statuses = (
        get_allowed_status_transitions(
            old_status
        )
    )


    if status not in allowed_statuses:
        frappe.throw(
            _(
                "لا يسمح بتغيير حالة العملية "
                "من {0} إلى {1}."
            ).format(
                frappe.bold(
                    old_status
                ),
                frappe.bold(
                    status
                ),
            )
        )

    try:
        # تاريخ الحالة فقط، بدون وقت.
        effective_date = getdate(
            status_effective_datetime
        )

    except Exception:
        frappe.throw(
            _(
                "تاريخ الحالة غير صحيح."
            )
        )


    # ============================================================
    # Execution date
    #
    # تاريخ الحالة يجب أن يكون >= تاريخ تنفيذ العملية.
    # ============================================================

    if not operation.execution_datetime:
        frappe.throw(
            _(
                "لا يوجد تاريخ تنفيذ للعملية، "
                "لذلك لا يمكن تغيير حالتها."
            )
        )


    try:
        execution_date = getdate(
            operation.execution_datetime
        )

    except Exception:
        frappe.throw(
            _(
                "تاريخ تنفيذ العملية غير صحيح."
            )
        )


    if (
        effective_date
        <
        execution_date
    ):
        frappe.throw(
            _(
                "تاريخ الحالة يجب أن يكون أكبر من "
                "أو يساوي تاريخ تنفيذ العملية ({0})."
            ).format(
                execution_date
            )
        )


    # وقت التنفيذ الحقيقي داخل النظام.
    system_datetime = (
        now_datetime()
    )

    # تاريخ الحالة الفعلي لا يمكن
    # أن يكون بعد تاريخ اليوم.
    if (
        effective_date
        > system_datetime.date()
    ):
        frappe.throw(
            _(
                "تاريخ الحالة لا يمكن أن يكون في المستقبل."
            )
        )

    changed_by = (
        frappe.session.user
    )

    # السماح للController بتغيير status
    # فقط عبر هذا المسار المصرح به.
    operation.flags.allow_status_transition = (
        True
    )

    operation.status = (
        status
    )

    # التاريخ الفعلي للحالة.
    operation.status_effective_datetime = (
        effective_date
    )

    # متى سجل الموظف الإجراء في النظام.
    operation.status_changed_at = (
        system_datetime
    )

    # الموظف الذي نفذ التغيير.
    operation.status_changed_by = (
        changed_by
    )

    # سجل تاريخي دائم.
    operation.append(
        "status_history",
        {
            "from_status":
                old_status,

            "to_status":
                status,

            "status_effective_datetime":
                effective_date,

            "system_datetime":
                system_datetime,

            "changed_by":
                changed_by,

            "remarks":
                remarks
                or None,
        },
    )

    # لا نشترط Write هنا؛
    # صلاحية الحالة تم التحقق منها أعلاه.
    operation.save(
        ignore_permissions=True
    )
    log_operation_event(
        operation.name,
        "status_change",
        "تم تغيير حالة العملية من {0} إلى {1}".format(
            old_status,
            status,
        ),
        details={
            "from_status":
                old_status,

            "to_status":
                status,

            "effective_date":
                effective_date,

            "system_datetime":
                system_datetime,
        },
        remarks=
            remarks or None,

        effective_date=
            effective_date,

        event_source=
            "User",

        event_user=
            changed_by,

        event_datetime=
            system_datetime,
    )

    return {
        "name":
            operation.name,

        "from_status":
            old_status,

        "status":
            operation.status,

        "status_effective_datetime":
            operation.status_effective_datetime,

        "status_changed_at":
            operation.status_changed_at,

        "status_changed_by":
            operation.status_changed_by,
    }


@frappe.whitelist(
    methods=["POST"]
)
def save_operation_re_extraction(
    operation_name: str,
    values: dict[str, Any] | str | None = None,

    shared_documents:
        list[dict[str, Any]]
        | list[str]
        | str
        | None = None,

    delete_shared_document_names:
        list[str]
        | str
        | None = None,

    file_id: str | None = None,
    file_url: str | None = None,
    reclassify_shared_documents:
        list[dict[str, Any]]
        | dict[str, str]
        | str
        | None = None,
) -> dict[str, Any]:
    """
    حفظ إعادة استخراج بيانات عملية موجودة.

    القواعد:

    - يتطلب صلاحية re_extract_operation_data.
    - ملف الاستخراج الجديد يجب أن يكون PDF مؤقتاً
      وغير مرتبط بأي مستند.
    - لا نثق بنتيجة الاستخراج القادمة من المتصفح.
      الـBackend يعيد تشغيل Parser على الملف نفسه.
    - الحقول المستخرجة تطبق أولاً.
    - التعديلات اليدوية المسموحة تطبق بعدها.
      لذلك execution_datetime المصحح يدوياً يفوز
      على قيمة الـParser.
    - operation_no لا يتغير من هذا المسار.
    - Final Swift لا يتأثر من هذا المسار.
    - Shared Documents يمكن إضافتها أو حذفها عند الحفظ.
    """
    require_operations_screen_access()

    # ========================================================
    # Request payload
    # ========================================================

    operation_name = cstr(
        operation_name
    ).strip()


    values = _parse(
        values,
        {},
    )
    shared_documents = _parse(
        shared_documents,
        [],
    )

    delete_shared_document_names = _parse(
        delete_shared_document_names,
        [],
    )

    reclassify_shared_documents = _normalize_reclassify_shared_documents_payload(
        _parse(reclassify_shared_documents, []),
        exclude_names=(
            delete_shared_document_names
            if isinstance(delete_shared_document_names, list)
            else None
        ),
    )


    file_id = cstr(
        file_id
    ).strip()


    file_url = cstr(
        file_url
    ).strip()


    if not operation_name:

        frappe.throw(
            _("اسم العملية مطلوب.")
        )


    if not isinstance(
        values,
        dict,
    ):

        frappe.throw(
            _("بيانات التعديل غير صحيحة.")
        )


    if not isinstance(
        shared_documents,
        list,
    ):

        frappe.throw(
            _(
                "بيانات المستندات المشتركة غير صحيحة."
            )
        )
    if not isinstance(
        delete_shared_document_names,
        list,
    ):

        frappe.throw(
            _(
                "بيانات المستندات المشتركة "
                "المحذوفة غير صحيحة."
            )
        )


    if not file_id:

        frappe.throw(
            _(
                "معرف ملف إعادة الاستخراج مطلوب."
            )
        )


    if not file_url:

        frappe.throw(
            _(
                "رابط ملف إعادة الاستخراج مطلوب."
            )
        )


    # ========================================================
    # Current operation
    # ========================================================

    operation = frappe.get_doc(
        "Archive Operation",
        operation_name,
    )


    operation.check_permission(
        "read"
    )


    # ========================================================
    # Dedicated re-extraction permission
    # ========================================================

    if not can_re_extract_operation_data(
        operation
    ):

        frappe.throw(
            _(
                "ليس لديك صلاحية إعادة استخراج "
                "بيانات هذه العملية."
            ),
            frappe.PermissionError,
        )
    require_fiscal_permission(operation.fiscal_year, "edit", check_open=True)


    # ========================================================
    # Normal Write permission
    #
    # إعادة الاستخراج نفسها لا تحتاج Write.
    #
    # لكن إذا أرسل المستخدم تعديلات يدوية أخرى،
    # يجب أن يملك Write.
    # ========================================================

    can_edit_manual = bool(
        operation.has_permission(
            "write"
        )
    )

    can_edit_imported = bool(
        can_edit_imported_operation_fields(
            operation
        )
    )

    can_edit = bool(
        can_edit_manual
        or can_edit_imported
    )

    can_manage_attachments = (
        can_manage_operation_attachments(
            operation
        )
    )


    if (
        (
            shared_documents
            or delete_shared_document_names
            or reclassify_shared_documents
        )
        and
        not can_manage_attachments
    ):

        frappe.throw(
            _(
                "ليس لديك صلاحية إضافة أو حذف أو تعديل تصنيف "
                "مستندات العملية المشتركة."
            ),
            frappe.PermissionError,
        )


    if (
        values
        and
        not can_edit
    ):

        frappe.throw(
            _(
                "ليس لديك صلاحية تعديل "
                "بيانات العملية يدوياً."
            ),
            frappe.PermissionError,
        )


    # ========================================================
    # Manual field protection
    # ========================================================

    # received_fields = set(
    #     values.keys()
    # )


    # if (
    #     "operation_no"
    #     in received_fields
    # ):

    #     frappe.throw(
    #         _(
    #             "لا يمكن تغيير رقم العملية "
    #             "من مسار إعادة الاستخراج."
    #         ),
    #         frappe.PermissionError,
    #     )


    # forbidden_fields = (
    #     received_fields
    #     - MANUAL_EDITABLE_FIELDS
    # )
    received_fields = set(
        values.keys()
    )

    if (
        values
        and not cint(operation.is_blocked_operation)
        and (
            "customer_rate" in received_fields
            or "customer_rate_currency" in received_fields
            or (
                can_edit_manual
                and cstr(operation.get("customer_rate_currency")).strip() == "سعودي"
            )
        )
    ):
        final_rate_currency = cstr(
            values.get("customer_rate_currency")
            if "customer_rate_currency" in received_fields
            else operation.get("customer_rate_currency")
        ).strip()
        final_customer_rate = (
            values.get("customer_rate")
            if "customer_rate" in received_fields
            else operation.get("customer_rate")
        )
        if final_rate_currency == "سعودي":
            from archive.archive.doctype.archive_settings.archive_settings import (
                validate_saudi_customer_rate_value,
            )

            validate_saudi_customer_rate_value(
                "سعودي",
                final_customer_rate,
            )
            operation.flags.validate_saudi_customer_rate = True


    # ========================================================
    # Operation number protection
    #
    # شاشة العرض قد ترسل operation_no ضمن كامل قيم النموذج
    # حتى لو لم يغيره المستخدم.
    #
    # في إعادة الاستخراج:
    #
    # - إذا كان الرقم المرسل هو نفس الرقم الحالي:
    #   نتجاهله فقط.
    #
    # - إذا كان مختلفاً فعلاً:
    #   نمنع التغيير من هذا المسار.
    #
    # تغيير رقم العملية له Workflow مستقل لأنه يؤثر
    # على Operation Group والمستندات المشتركة.
    # ========================================================

    if (
        "operation_no"
        in received_fields
    ):

        submitted_operation_no = cstr(
            values.get(
                "operation_no"
            )
        ).strip()

        current_operation_no = cstr(
            operation.operation_no
        ).strip()


        if (
            submitted_operation_no
            !=
            current_operation_no
        ):

            frappe.throw(
                _(
                    "لا يمكن تغيير رقم العملية "
                    "من مسار إعادة الاستخراج. "
                    "احفظ تغيير رقم العملية أولاً، "
                    "ثم نفّذ إعادة الاستخراج."
                ),
                frappe.PermissionError,
            )


        # نفس الرقم الحالي:
        # لا يعتبر تعديلاً، ولا ندخله في whitelist.
        values = dict(
            values
        )

        values.pop(
            "operation_no",
            None,
        )

        received_fields.discard(
            "operation_no"
        )


    (
        values,
        should_register_incomplete_invoice,
    ) = _validate_and_prepare_incomplete_invoice_update(
        operation,
        values,
        received_fields,
    )

    allowed_re_extraction_fields = get_allowed_editable_fields_set(
        operation,
        can_edit_manual=can_edit_manual,
        can_edit_imported=can_edit_imported,
        can_edit_fiscal_year=True,
    )

    forbidden_fields = (
        received_fields
        - allowed_re_extraction_fields
    )


    if forbidden_fields:

        frappe.throw(
            _(
                "لا يسمح بتعديل الحقول التالية: {0}"
            ).format(
                ", ".join(
                    sorted(
                        forbidden_fields
                    )
                )
            ),
            frappe.PermissionError,
        )


    # ========================================================
    # Exact temporary File
    #
    # File.name / file_id هو الهوية الأساسية.
    # file_url مجرد تحقق إضافي.
    # ========================================================

    new_file_doc = (
        get_unattached_uploaded_file(
            file_id=
                file_id,

            file_url=
                file_url,
        )
    )


    # ========================================================
    # PDF only
    # ========================================================

    new_file_name = cstr(
        new_file_doc.file_name
        or new_file_doc.file_url
    ).strip()


    extension = (
        Path(
            new_file_name
        )
        .suffix
        .lower()
    )


    if extension != ".pdf":

        frappe.throw(
            _(
                "ملف إعادة استخراج البيانات "
                "يجب أن يكون بصيغة PDF."
            )
        )

    # ========================================================
    # Pending Shared Documents
    #
    # يتم التحقق منها كلها قبل لمس Archive Operation.
    #
    # لا يجوز استخدام:
    # - Extraction القديم
    # - Extraction الجديد
    # كمستند Shared.
    # ========================================================

    shared_file_docs = (
        _prepare_shared_document_file_docs(
            shared_documents,

            forbidden_file_urls={
                operation.extraction_source_file,
                new_file_doc.file_url,
            },
        )
    )


    # ========================================================
    # Server-side PDF extraction
    #
    # لا نعتمد على pending_extracted_data القادمة
    # من JavaScript لأنها Client data ويمكن تزويرها.
    # ========================================================

    parser_result = (
        extract_pdf_operation_data(
            new_file_doc.file_url
        )
        or {}
    )


    if not isinstance(
        parser_result,
        dict,
    ):

        frappe.throw(
            _(
                "نتيجة استخراج بيانات PDF غير صحيحة."
            )
        )


    parser_data = (
        parser_result.get(
            "data"
        )
        or {}
    )


    if not isinstance(
        parser_data,
        dict,
    ):

        frappe.throw(
            _(
                "بيانات PDF المستخرجة غير صحيحة."
            )
        )


    # ========================================================
    # Extracted field whitelist
    #
    # operation_no ليس من حق الـPDF إطلاقاً.
    # request_date ليس حقلاً مستخرجاً.
    # ========================================================

    extracted_values = {}


    for fieldname in (
        PDF_EXTRACTED_FIELD_LABELS
    ):

        value = parser_data.get(
            fieldname
        )


        if (
            value is None
            or value == ""
        ):
            continue


        extracted_values[
            fieldname
        ] = value


    if not extracted_values:

        frappe.throw(
            _(
                "لم يتم العثور على بيانات قابلة "
                "للاستخراج من ملف PDF."
            )
        )


    # ========================================================
    # Manual changes audit snapshot
    #
    # execution_datetime لا نسجله كـmanual_edit أثناء
    # إعادة الاستخراج، لأن حدث data_extracted الواحد
    # يمثل القيمة النهائية حتى لو صححها المستخدم.
    # ========================================================

    manual_changes = []


    for fieldname in (
        MANUAL_EDITABLE_FIELDS
    ):

        if (
            fieldname
            not in values
        ):
            continue


        if (
            fieldname
            == "execution_datetime"
        ):
            continue


        old_value = operation.get(
            fieldname
        )


        new_value = values.get(
            fieldname
        )


        if fieldname == "final_swift_required":
            old_value = normalize_final_swift_required(
                old_value,
                default=1,
            )
            new_value = normalize_final_swift_required(
                new_value,
                default=1,
            )
        elif new_value == "":
            new_value = None


        if (
            str(
                old_value
                if old_value is not None
                else ""
            )
            ==
            str(
                new_value
                if new_value is not None
                else ""
            )
        ):
            continue


        manual_changes.append(
            {
                "fieldname":
                    fieldname,

                "label":
                    MANUAL_FIELD_LABELS.get(
                        fieldname,
                        fieldname,
                    ),

                "old_value":
                    old_value,

                "new_value":
                    new_value,
            }
        )


    # ========================================================
    # Existing extraction source rows
    # ========================================================

    old_extraction_rows = [
        row
        for row in (
            operation.attachments
            or []
        )
        if row.is_extraction_source
    ]


    old_extraction_urls = {
        cstr(
            row.file
        ).strip()

        for row
        in old_extraction_rows

        if cstr(
            row.file
        ).strip()
    }


    # ========================================================
    # Existing physical File records
    #
    # نحفظ أسماء File records القديمة حتى نفصلها
    # عن العملية بعد نجاح Document validation/save.
    #
    # لا نحذف الملف الفيزيائي هنا؛ الحذف قبل COMMIT
    # قد يكسر atomicity، خصوصاً إذا كان هناك File
    # آخر بنفس file_url/content.
    # ========================================================

    old_file_ids = []


    for old_file_url in (
        old_extraction_urls
    ):

        old_file_ids.extend(
            frappe.get_all(
                "File",

                filters={
                    "file_url":
                        old_file_url,

                    "attached_to_doctype":
                        "Archive Operation",

                    "attached_to_name":
                        operation.name,

                    "attached_to_field":
                        "extraction_source_file",
                },

                pluck=
                    "name",
            )
        )


    old_file_ids = list(
        dict.fromkeys(
            old_file_ids
        )
    )


    # ========================================================
    # Remove old extraction child rows
    #
    # Final Swift rows remain untouched.
    # ========================================================

    for row in list(
        operation.attachments
        or []
    ):

        if not row.is_extraction_source:
            continue


        operation.remove(
            row
        )


    # ========================================================
    # New extraction source
    # ========================================================

    operation.extraction_source_file = (
        new_file_doc.file_url
    )


    operation.append(
        "attachments",
        {
            "file":
                new_file_doc.file_url,

            "file_name":
                new_file_doc.file_name,

            "is_extraction_source":
                1,

            "is_final_swift":
                0,
        },
    )


    # ========================================================
    # Apply extracted PDF values first
    # ========================================================

    for (
        fieldname,
        value,
    ) in extracted_values.items():

        operation.set(
            fieldname,
            value,
        )


    # ========================================================
    # Apply manual values second
    #
    # execution_datetime الموجود في values
    # يفوز هنا على قيمة PDF إذا عدله المستخدم.
    # ========================================================

    for fieldname in (
        MANUAL_EDITABLE_FIELDS
    ):

        if (
            fieldname
            not in values
        ):
            continue


        value = values.get(
            fieldname
        )


        if fieldname == "final_swift_required":
            value = normalize_final_swift_required(
                value,
                default=1,
            )
        elif value == "":
            value = None


        operation.set(
            fieldname,
            value,
        )


    # ========================================================
    # ONE Archive Operation save
    #
    # Controller ينفذ هنا:
    # - customer rate validation
    # - strict date validation
    # - operation number rules
    # - group validation
    # - extraction sync
    # - attachment validation
    #
    # إذا فشل أي شيء:
    # request transaction ستعمل rollback،
    # والمصدر القديم يبقى كما كان في DB.
    # ========================================================

    operation.flags.validate_bank_transfer_rate = True
    operation.flags.validate_sender_account = True
    operation.save(
        ignore_permissions=True
    )


    # ========================================================
    # Link new File record to current Part
    # ========================================================

    new_file_doc.db_set(
        {
            "attached_to_doctype":
                "Archive Operation",

            "attached_to_name":
                operation.name,

            "attached_to_field":
                "extraction_source_file",
        },
        update_modified=False,
    )


    # ========================================================
    # Detach previous extraction File records
    #
    # لا نحذفها فيزيائياً داخل هذه المعاملة.
    #
    # هذا متعمد لحماية atomicity ولأن file_url قد
    # يكون مشتركاً بين File records متطابقة المحتوى.
    # ========================================================

    for old_file_id in (
        old_file_ids
    ):

        if (
            old_file_id
            == new_file_doc.name
        ):
            continue


        if not frappe.db.exists(
            "File",
            old_file_id,
        ):
            continue


        old_file_doc = frappe.get_doc(
            "File",
            old_file_id,
        )


        if (
            old_file_doc.attached_to_doctype
            != "Archive Operation"
            or
            old_file_doc.attached_to_name
            != operation.name
        ):
            continue


        old_file_doc.db_set(
            {
                "attached_to_doctype":
                    None,

                "attached_to_name":
                    None,

                "attached_to_field":
                    None,
            },
            update_modified=False,
        )


    # ========================================================
    # Reload final authoritative values
    # ========================================================

    operation.reload()

    if should_register_incomplete_invoice:
        _apply_incomplete_invoice_registration(
            operation
        )
        operation.reload()


    # ========================================================
    # Delete persisted Shared Documents
    #
    # يتم فقط أثناء Save الحقيقي.
    # الإغلاق بدون حفظ لا يصل إلى هنا.
    #
    # الحذف أولاً حتى يحرر مكاناً ضمن حد
    # Shared Documents إذا حذف المستخدم ملفاً
    # وأضاف ملفاً آخر في نفس الحفظ.
    # ========================================================

    deleted_shared_documents = (
        delete_shared_operation_documents(
            operation=
                operation,

            document_names=
                delete_shared_document_names,
        )
    )

    reclassified_shared_documents = (
        reclassify_shared_operation_documents(
            operation=
                operation,

            role_changes=
                reclassify_shared_documents,
        )
    )


    # ========================================================
    # Create Group Shared Documents
    #
    # نفس Domain Service المستخدمة في Create.
    #
    # Final Swift لا يدخل هنا إطلاقاً.
    # ========================================================

    created_shared_documents = (
        create_shared_operation_documents(
            operation=
                operation,

            file_docs=
                shared_file_docs,
        )
    )


    # ========================================================
    # Timeline: normal manual changes
    #
    # execution_datetime مستبعد أعلاه عمداً.
    # ========================================================

    if manual_changes:

        log_operation_event(
            operation.name,
            "manual_edit",
            "تم تعديل بيانات العملية",

            details={
                "changes":
                    manual_changes,
            },

            event_source=
                "User",
        )


    # ========================================================
    # Timeline: re-extraction
    #
    # نسجل القيم النهائية المحفوظة، وليس مجرد
    # Raw parser values.
    # ========================================================

    extracted_fields = []


    for (
        fieldname,
        label,
    ) in (
        PDF_EXTRACTED_FIELD_LABELS.items()
    ):

        if (
            fieldname
            not in extracted_values
        ):
            continue


        final_value = operation.get(
            fieldname
        )


        if (
            final_value is None
            or final_value == ""
        ):
            continue


        extracted_fields.append(
            {
                "fieldname":
                    fieldname,

                "label":
                    label,

                "value":
                    final_value,
            }
        )


    log_operation_event(
        operation.name,
        "data_extracted",
        "تمت إعادة استخراج بيانات العملية من المستند",

        details={
            "file_url":
                new_file_doc.file_url,

            "file_name":
                new_file_doc.file_name,

            "fields":
                extracted_fields,
        },

        event_source=
            "PDF Extraction",
    )
    if reclassified_shared_documents:
        _log_shared_documents_reclassified_event(
            operation,
            reclassified_shared_documents,
        )
    if created_shared_documents:

        log_operation_event(
            operation.name,
            "attachment_added",

            build_file_event_title(
                single_title=
                    "تم إرفاق مستند مشترك",

                multi_title=
                    "تم إرفاق {0} مستندات مشتركة".format(
                        len(
                            created_shared_documents
                        )
                    ),

                files=
                    created_shared_documents,
            ),

            details={
                "operation_group":
                    operation.operation_group,

                "files": [
                    {
                        "document":
                            document.name,

                        "document_role":
                            normalize_shared_document_role(
                                document.document_role,
                                is_new_invoice=bool(cint(getattr(document, "is_new_invoice", 0))),
                            ),

                        "document_role_label":
                            get_document_role_label(
                                normalize_shared_document_role(
                                    document.document_role,
                                    is_new_invoice=bool(cint(getattr(document, "is_new_invoice", 0))),
                                )
                            ),

                        "file_name":
                            document.file_name,

                        "file_url":
                            document.file,
                    }

                    for document
                    in created_shared_documents
                ],
            },

            event_source=
                "User",
        )


    # ========================================================
    # Response
    # ========================================================
    if deleted_shared_documents:

        log_operation_event(
            operation.name,
            "attachment_deleted",

            build_file_event_title(
                single_title=
                    "تم حذف مستند مشترك",

                multi_title=
                    "تم حذف {0} مستندات مشتركة".format(
                        len(
                            deleted_shared_documents
                        )
                    ),

                files=
                    deleted_shared_documents,
            ),
            details={
                "operation_group":
                    operation.operation_group,

                "files":
                    deleted_shared_documents,
            },
            event_source=
                "User",
        )
    return {
        "operation":
            serialize_operation_for_view(
                operation
            ),

        "final_swift":
            get_final_swift_state(
                operation
            ),

        "group":
            get_operation_group_view_context(
                operation
            ),

        "shared_documents_added":
            len(
                created_shared_documents
            ),
        "shared_documents_deleted":
            len(
                deleted_shared_documents
            ),
        "shared_documents_reclassified":
            len(
                reclassified_shared_documents
            ),

        "permissions": {
            "can_edit":
                can_edit,

            "can_edit_manual_fields":
                can_edit_manual,

            "can_edit_imported_fields":
                can_edit_imported,

            "editable_fields":
                sorted(
                    allowed_re_extraction_fields
                ),

            "can_re_extract":
                can_re_extract_operation_data(
                    operation
                ),

            "can_manage_attachments":
                can_manage_attachments,

            "can_attach_incomplete_invoice":
                bool(
                    cint(operation.is_incomplete_invoice)
                    and can_attach_incomplete_invoice(operation)
                ),

            "can_attach_final_swift":
                bool(
                    get_final_swift_state(
                        operation
                    )[
                        "final_swift_remaining"
                    ]
                    > 0
                    and
                    can_attach_final_swift(
                        operation
                    )
                ),
        },

        "re_extraction_saved":
            True,
    }


@frappe.whitelist(
    methods=["POST"]
)
def change_operation_number(
    operation_name: str,
    new_operation_no: str,
) -> dict[str, Any]:
    """
    تغيير رقم Archive Operation / Part بطريقة آمنة.

    القواعد:

    - لا يتم التغيير من save_operation_view_changes.
    - إذا كان الرقم الهدف موجوداً:
        تنضم الـPart إلى Group الهدف.
    - إذا كان الرقم الهدف جديداً:
        ينشئ منطق Archive Operation المجموعة المناسبة.
    - Final Swift وExtraction يبقيان مع الـPart.
    - Shared Documents تتحرك فقط إذا أصبحت
      المجموعة القديمة فارغة.
    """
    require_operations_screen_access()

    operation_name = cstr(
        operation_name
    ).strip()

    new_operation_no = cstr(
        new_operation_no
    ).strip()


    # ========================================================
    # Basic validation
    # ========================================================

    if not operation_name:
        frappe.throw(
            _("اسم العملية مطلوب.")
        )


    if not new_operation_no:
        frappe.throw(
            _("رقم العملية الجديد مطلوب.")
        )


    operation = frappe.get_doc(
        "Archive Operation",
        operation_name,
    )


    operation.check_permission(
        "read"
    )


    # تغيير رقم العملية يعتبر تعديل بيانات.
    operation.check_permission(
        "write"
    )
    require_fiscal_permission(operation.fiscal_year, "edit", check_open=True)


    # ========================================================
    # Blocked operations
    # ========================================================

    if cint(
        operation.is_blocked_operation
    ):

        frappe.throw(
            _(
                "لا يمكن تغيير رقم العملية "
                "للعملية المحضورة."
            )
        )


    # ========================================================
    # Current identity
    # ========================================================

    old_operation_no = cstr(
        operation.operation_no
    ).strip()

    old_normalized = cstr(
        operation.operation_no_normalized
    ).strip()

    old_group = cstr(
        operation.operation_group
    ).strip()


    if not old_group:

        frappe.throw(
            _(
                "العملية الحالية غير مرتبطة "
                "بمجموعة عملية."
            )
        )


    # ========================================================
    # New normalized number
    # ========================================================

    new_normalized = (
        normalize_operation_no(
            new_operation_no
        )
    )


    if not new_normalized:

        frappe.throw(
            _("رقم العملية الجديد غير صالح.")
        )


    if (
        old_normalized
        ==
        new_normalized
    ):

        frappe.throw(
            _(
                "رقم العملية الجديد مطابق "
                "لرقم العملية الحالي."
            )
        )


    # ========================================================
    # Lock current Group
    # ========================================================

    frappe.db.sql(
        """
        SELECT name
        FROM `tabArchive Operation Group`
        WHERE name = %s
        FOR UPDATE
        """,
        (
            old_group,
        ),
    )


    # ========================================================
    # Current source state
    # ========================================================

    source_parts_count = frappe.db.count(
        "Archive Operation",
        {
            "operation_group":
                old_group,
        },
    )


    if source_parts_count <= 0:

        frappe.throw(
            _(
                "مجموعة العملية الحالية "
                "لا تحتوي على أجزاء."
            )
        )


    source_shared_documents = frappe.get_all(
        "Archive Operation Document",

        filters={
            "operation_group":
                old_group,
        },

        fields=[
            "name",
            "file_name",
            "file",
        ],

        order_by=
            "creation asc",

        limit_page_length=
            0,
    )


    # ========================================================
    # Target Group (within the same fiscal year)
    # ========================================================

    operation_fy = cstr(
        getattr(operation, "fiscal_year", None)
    ).strip()

    target_group = frappe.db.get_value(
        "Archive Operation Group",

        {
            "fiscal_year":
                operation_fy,
            "operation_no_normalized":
                new_normalized,
        },

        [
            "name",
            "fiscal_year",
            "operation_no",
        ],

        as_dict=True,
    )


    target_group_name = (
        target_group.name
        if target_group
        else None
    )


    # ========================================================
    # If target already exists:
    # inherit request_date from its original Part.
    # ========================================================

    target_request_date = None


    if target_group_name:

        frappe.db.sql(
            """
            SELECT name
            FROM `tabArchive Operation Group`
            WHERE name = %s
            FOR UPDATE
            """,
            (
                target_group_name,
            ),
        )


        target_parts = frappe.get_all(
            "Archive Operation",

            filters={
                "operation_group":
                    target_group_name,
                "fiscal_year":
                    operation_fy,
            },

            fields=[
                "name",
                "request_date",
            ],

            order_by=
                "creation asc, name asc",

            limit_page_length=
                1,
        )


        if not target_parts:

            frappe.throw(
                _(
                    "مجموعة رقم العملية الهدف "
                    "لا تحتوي على عملية أصلية."
                )
            )


        target_request_date = (
            target_parts[0]
                .request_date
        )


        if not target_request_date:

            frappe.throw(
                _(
                    "العملية الأصلية للرقم الهدف "
                    "لا تحتوي على تاريخ طلب."
                )
            )


    # ========================================================
    # Shared Documents capacity
    #
    # المستندات تتحرك فقط إذا كانت هذه الـPart
    # هي الجزء الوحيد في Source Group.
    # ========================================================

    move_source_documents = bool(
        source_parts_count == 1
        and source_shared_documents
    )


    if (
        move_source_documents
        and
        target_group_name
    ):
        _validate_merged_shared_document_limits(
            old_group,
            target_group_name,
            new_operation_no,
        )


    # ========================================================
    # Change operation identity
    #
    # نترك Controller ينفذ:
    # - normalization
    # - uniqueness key
    # - group assignment
    # ========================================================

    operation.operation_no = (
        new_operation_no
    )


    # إذا كان الرقم موجوداً فهذا Part إضافي.
    operation.allow_duplicate_operation_no = (
        1
        if target_group_name
        else 0
    )


    # رقم موجود:
    # تاريخ الطلب موحد مع المجموعة الهدف.
    if target_request_date:

        operation.request_date = (
            target_request_date
        )


    operation.save(
        ignore_permissions=True
    )


    operation.reload()


    new_group = cstr(
        operation.operation_group
    ).strip()


    if not new_group:

        frappe.throw(
            _(
                "تعذر تحديد مجموعة العملية "
                "بعد تغيير الرقم."
            )
        )


    # ========================================================
    # Safety assertions
    # ========================================================

    if (
        target_group_name
        and
        new_group
        !=
        target_group_name
    ):

        frappe.throw(
            _(
                "تم إيقاف تغيير رقم العملية لأن "
                "المجموعة الناتجة لا تطابق "
                "المجموعة الهدف."
            )
        )


    if (
        source_parts_count > 1
        and
        new_group == old_group
    ):

        frappe.throw(
            _(
                "تم إيقاف تغيير رقم العملية لأن "
                "الجزء لم ينفصل عن مجموعته القديمة."
            )
        )


    # ========================================================
    # Source Group after move
    # ========================================================

    remaining_source_parts = (
        frappe.db.count(
            "Archive Operation",
            {
                "operation_group":
                    old_group,
            },
        )
        if old_group != new_group
        else source_parts_count
    )


    moved_shared_documents = []


    # ========================================================
    # Old Group became empty
    #
    # Shared Documents follow the Part.
    # ========================================================

    if (
        old_group != new_group
        and
        remaining_source_parts == 0
    ):

        for document in (
            source_shared_documents
        ):

            moved = _move_shared_document_to_group(
                document.name,
                new_group,
            )

            if moved:
                moved_shared_documents.append(
                    {
                        "document":
                            document.name,

                        "file_name":
                            document.file_name,

                        "file_url":
                            document.file,
                    }
                )


        # ====================================================
        # Delete empty old Group
        # ====================================================

        if (
            not frappe.db.exists(
                "Archive Operation",
                {
                    "operation_group":
                        old_group,
                },
            )
            and
            not frappe.db.exists(
                "Archive Operation Document",
                {
                    "operation_group":
                        old_group,
                },
            )
        ):

            frappe.delete_doc(
                "Archive Operation Group",
                old_group,
                ignore_permissions=True,
                force=True,
            )

    sync_group_shared_document_names(new_group)
    if old_group and old_group != new_group and frappe.db.exists("Archive Operation Group", old_group):
        sync_group_shared_document_names(old_group)


    # ========================================================
    # Timeline
    # ========================================================

    log_operation_event(
        operation.name,
        "manual_edit",

        "تم تغيير رقم العملية من {0} إلى {1}".format(
            old_operation_no,
            new_operation_no,
        ),

        details={
            "change_type":
                "operation_number",

            "old_operation_no":
                old_operation_no,

            "new_operation_no":
                operation.operation_no,

            "old_operation_group":
                old_group,

            "new_operation_group":
                new_group,

            "request_date":
                operation.request_date,

            "shared_documents_moved":
                moved_shared_documents,
        },

        event_source=
            "User",
    )


    # ========================================================
    # Response
    # ========================================================

    return {
        "operation":
            serialize_operation_for_view(
                operation
            ),

        "final_swift":
            get_final_swift_state(
                operation
            ),

        "group":
            get_operation_group_view_context(
                operation
            ),

        "old_operation_no":
            old_operation_no,

        "new_operation_no":
            operation.operation_no,

        "old_operation_group":
            old_group,

        "new_operation_group":
            new_group,

        "joined_existing_group":
            bool(
                target_group_name
            ),

        "shared_documents_moved":
            len(
                moved_shared_documents
            ),
    }


def _move_shared_document_to_group(
    document_name: str,
    target_group: str,
) -> bool:
    """
    Moves an Archive Operation Document to `target_group`.
    If `target_group` already holds a document with the exact same `content_hash`
    (matching `uniqueness_key`), safely deduplicates by deleting the redundant
    source record without touching the target record or the physical file on disk.
    Returns True if moved, False if deduplicated/skipped.
    """
    doc_info = frappe.db.get_value(
        "Archive Operation Document",
        document_name,
        ["document_role", "content_hash", "operation_group"],
        as_dict=True,
    )
    if not doc_info:
        return False

    if cstr(doc_info.get("operation_group")).strip() == cstr(target_group).strip():
        return False

    content_hash = cstr(doc_info.get("content_hash")).strip()
    new_uniqueness_key = f"attachment:{target_group}:{content_hash}"

    existing_target_doc = frappe.db.get_value(
        "Archive Operation Document",
        {"uniqueness_key": new_uniqueness_key},
        "name",
    )
    if existing_target_doc and existing_target_doc != document_name:
        frappe.delete_doc(
            "Archive Operation Document",
            document_name,
            ignore_permissions=True,
            force=True,
        )
        return False

    frappe.db.set_value(
        "Archive Operation Document",
        document_name,
        {
            "operation_group": target_group,
            "uniqueness_key": new_uniqueness_key,
        },
        update_modified=True,
    )
    return True


def _build_operation_number_change_plan(
    operation,
    new_operation_no,
) -> dict[str, Any]:
    """
    يبني خطة آمنة لتغيير رقم العملية بدون تعديل قاعدة البيانات.

    الحالات:

    1) Source فيها عدة Parts:
       - الـPart فقط تنتقل.
       - Extraction + Final Swift يبقيان معها.
       - Shared Documents تبقى مع Source Group.

    2) Source فيها Part واحدة:
       - إذا الرقم الجديد غير موجود:
         نعيد استخدام نفس Group.
       - إذا الرقم الجديد موجود:
         تنضم العملية إلى Target Group،
         وتنتقل Shared Documents معها.

    إذا Target Group موجودة:
    request_date يؤخذ من العملية الأصلية للهدف.
    """

    new_operation_no = cstr(
        new_operation_no
    ).strip()


    if not new_operation_no:

        frappe.throw(
            _("رقم العملية الجديد مطلوب.")
        )


    if cint(
        operation.is_blocked_operation
    ):

        frappe.throw(
            _(
                "لا يمكن تغيير رقم العملية "
                "للعملية المحضورة."
            )
        )


    # ========================================================
    # Current number
    # ========================================================

    old_operation_no = cstr(
        operation.operation_no
    ).strip()


    old_normalized = cstr(
        operation.operation_no_normalized
    ).strip()


    if not old_normalized:

        old_normalized = (
            normalize_operation_no(
                old_operation_no
            )
        )


    # ========================================================
    # New number
    # ========================================================

    new_normalized = (
        normalize_operation_no(
            new_operation_no
        )
    )


    if not new_normalized:

        frappe.throw(
            _("رقم العملية الجديد غير صالح.")
        )


    # ========================================================
    # Same effective number
    # ========================================================

    if (
        old_normalized
        ==
        new_normalized
    ):

        return {
            "changed":
                False,

            "old_operation_no":
                old_operation_no,

            "new_operation_no":
                old_operation_no,
        }


    # ========================================================
    # Source Group
    # ========================================================

    source_group = cstr(
        operation.operation_group
    ).strip()


    if not source_group:

        frappe.throw(
            _(
                "العملية الحالية غير مرتبطة "
                "بمجموعة عملية."
            )
        )


    source_parts_count = frappe.db.count(
        "Archive Operation",
        {
            "operation_group":
                source_group,
        },
    )


    if source_parts_count < 1:

        frappe.throw(
            _(
                "تعذر تحديد أجزاء "
                "مجموعة العملية الحالية."
            )
        )


    source_shared_documents_count = (
        frappe.db.count(
            "Archive Operation Document",
            {
                "operation_group":
                    source_group,
            },
        )
    )


    # ========================================================
    # Target Group (within the same fiscal year)
    # ========================================================

    operation_fy = cstr(
        getattr(operation, "fiscal_year", None)
    ).strip()

    target_group = frappe.db.get_value(
        "Archive Operation Group",

        {
            "fiscal_year":
                operation_fy,
            "operation_no_normalized":
                new_normalized,
        },

        [
            "name",
            "fiscal_year",
            "operation_no",
            "operation_no_normalized",
        ],

        as_dict=True,
    )


    target_exists = bool(
        target_group
    )


    target_request_date = None

    target_shared_documents_count = 0


    if target_group:

        # ====================================================
        # Original Part of Target Group
        # تاريخ الطلب يؤخذ منها.
        # ====================================================

        target_original_parts = (
            frappe.get_all(
                "Archive Operation",

                filters={
                    "operation_group":
                        target_group.name,
                    "fiscal_year":
                        operation_fy,
                },

                fields=[
                    "name",
                    "request_date",
                ],

                order_by=
                    "creation asc, name asc",

                limit_page_length=
                    1,
            )
        )


        if not target_original_parts:

            frappe.throw(
                _(
                    "رقم العملية الجديد موجود، "
                    "لكن تعذر العثور على "
                    "العملية الأصلية المرتبطة به."
                )
            )


        target_request_date = (
            target_original_parts[0]
                .request_date
        )


        if not target_request_date:

            frappe.throw(
                _(
                    "العملية الأصلية للرقم الجديد "
                    "لا تحتوي على تاريخ طلب."
                )
            )


        target_shared_documents_count = (
            frappe.db.count(
                "Archive Operation Document",
                {
                    "operation_group":
                        target_group.name,
                },
            )
        )


    # ========================================================
    # Shared Documents rule
    #
    # Source فيها أكثر من Part:
    # المستندات المشتركة تبقى مع الرقم القديم.
    #
    # Source فيها Part واحدة:
    # المستندات المشتركة تتبع العملية.
    # ========================================================

    move_shared_documents = bool(
        source_parts_count == 1
        and
        target_exists
        and
        source_shared_documents_count
    )


    # ========================================================
    # Shared Documents limit
    # عند الدمج مع رقم موجود فقط.
    # ========================================================

    if move_shared_documents:
        _validate_merged_shared_document_limits(
            source_group,
            target_group.name,
            target_group.operation_no or new_operation_no,
        )


    # ========================================================
    # Effective target number
    #
    # إذا Target موجودة نستخدم الرقم المحفوظ فيها
    # حتى تكون جميع Parts متطابقة.
    # ========================================================

    effective_new_operation_no = (
        cstr(
            target_group.operation_no
        ).strip()
        if target_group
        else
        new_operation_no
    )


    return {
        "changed":
            True,

        "old_operation_no":
            old_operation_no,

        "old_normalized":
            old_normalized,

        "new_operation_no":
            effective_new_operation_no,

        "new_normalized":
            new_normalized,

        "source_group":
            source_group,

        "source_parts_count":
            source_parts_count,

        "source_shared_documents_count":
            source_shared_documents_count,

        "target_exists":
            target_exists,

        "target_group":
            (
                target_group.name
                if target_group
                else None
            ),

        "target_request_date":
            target_request_date,

        "target_shared_documents_count":
            target_shared_documents_count,

        "move_shared_documents":
            move_shared_documents,

        # إذا كانت Source فيها Part واحدة
        # والرقم الجديد غير موجود، سنستخدم
        # نفس Group بدل إنشاء Group ثم حذف القديمة.
        "reuse_source_group":
            bool(
                source_parts_count == 1
                and
                not target_exists
            ),
    }




@frappe.whitelist(
    methods=["POST"]
)
def save_operation_view_changes(
    operation_name: str,
    values: dict[str, Any] | str | None = None,

    shared_documents:
        list[dict[str, Any]]
        | list[str]
        | str
        | None = None,

    new_attachments:
        list[dict[str, Any]]
        | str
        | None = None,

    delete_attachment_names:
        list[str]
        | str
        | None = None,

    delete_shared_document_names:
        list[str]
        | str
        | None = None,
    reclassify_shared_documents:
        list[dict[str, Any]]
        | dict[str, str]
        | str
        | None = None,
    extraction_file_id:
        str | None = None,

    extraction_file_url:
        str | None = None,
) -> dict[str, Any]:
    require_operations_screen_access()

    operation_name = (
        operation_name or ""
    ).strip()

    values = _parse(
        values,
        {},
    )

    shared_documents = _parse(
        shared_documents,
        [],
    )

    new_attachments = _parse(
        new_attachments,
        [],
    )

    delete_attachment_names = _parse(
        delete_attachment_names,
        [],
    )
    delete_shared_document_names = _parse(
        delete_shared_document_names,
        [],
    )

    reclassify_shared_documents = _normalize_reclassify_shared_documents_payload(
        _parse(reclassify_shared_documents, []),
        exclude_names=(
            delete_shared_document_names
            if isinstance(delete_shared_document_names, list)
            else None
        ),
    )
    extraction_file_id = cstr(
        extraction_file_id
    ).strip()

    extraction_file_url = cstr(
        extraction_file_url
    ).strip()


    has_new_extraction_source = bool(
        extraction_file_id
        or
        extraction_file_url
    )


    if has_new_extraction_source and (
        not extraction_file_id
        or
        not extraction_file_url
    ):
        frappe.throw(
            _(
                "بيانات ملف الاستخراج غير مكتملة."
            )
        )

    if not operation_name:
        frappe.throw(
            _("اسم العملية مطلوب.")
        )

    if not isinstance(values, dict):
        frappe.throw(
            _("بيانات التعديل غير صحيحة.")
        )

    if not isinstance(
        new_attachments,
        list,
    ):
        frappe.throw(
            _("بيانات المرفقات الجديدة غير صحيحة.")
        )

    if not isinstance(
        delete_attachment_names,
        list,
    ):
        frappe.throw(
            _("بيانات المرفقات المحذوفة غير صحيحة.")
        )

    if not isinstance(
        delete_shared_document_names,
        list,
    ):
        frappe.throw(
            _(
                "بيانات المستندات المشتركة "
                "المحذوفة غير صحيحة."
            )
        )

    if not isinstance(
        shared_documents,
        list,
    ):

        frappe.throw(
            _(
                "بيانات المستندات المشتركة غير صحيحة."
            )
        )


    operation = frappe.get_doc(
        "Archive Operation",
        operation_name,
    )

    operation.check_permission(
        "read"
    )
    require_fiscal_permission(operation.fiscal_year, "edit", check_open=True)
    old_fiscal_year_before_save = cstr(
        getattr(operation, "fiscal_year", None)
    ).strip()


    # ========================================================
    # Permissions
    # ========================================================

    can_edit_manual = bool(
        operation.has_permission(
            "write"
        )
    )

    can_edit_imported = bool(
        can_edit_imported_operation_fields(
            operation
        )
    )

    can_edit = bool(
        can_edit_manual
        or can_edit_imported
    )

    allowed_editable_fields = get_allowed_editable_fields_set(
        operation,
        can_edit_manual=can_edit_manual,
        can_edit_imported=can_edit_imported,
        can_edit_fiscal_year=True,
    )

    can_manage_attachments = (
        can_manage_operation_attachments(
            operation
        )
    )
    if (
        has_new_extraction_source
        and
        not can_manage_attachments
    ):
        frappe.throw(
            _(
                "ليس لديك صلاحية إرفاق "
                "ملف استخراج للعملية."
            ),
            frappe.PermissionError,
        )

    if (
        shared_documents
        and
        not can_manage_attachments
    ):

        frappe.throw(
            _(
                "ليس لديك صلاحية إضافة "
                "مستندات مشتركة للعملية."
            ),
            frappe.PermissionError,
        )


    if values and not can_edit:
        frappe.throw(
            _(
                "ليس لديك صلاحية تعديل بيانات العملية."
            ),
            frappe.PermissionError,
        )


    if (
        (
            new_attachments
            or delete_attachment_names
            or delete_shared_document_names
            or reclassify_shared_documents
        )
        and not can_manage_attachments
    ):
        frappe.throw(
            _(
                "ليس لديك صلاحية إدارة مرفقات العملية."
            ),
            frappe.PermissionError,
        )
    # = =======================================================
    # Missing Extraction Source
    #
    # هذا المسار فقط لملء ملف استخراج مفقود
    # في عملية قديمة / مستوردة.
    #
    # لا يسمح باستبدال Extraction موجود.
    # الاستبدال يبقى حصراً عبر Re-extraction.
    # ========================================================

    extraction_file_doc = None


    if has_new_extraction_source:

        # ----------------------------------------------------
        # Lock
        #
        # يمنع موظفين من إضافة ملفين مختلفين
        # للعملية نفسها في اللحظة نفسها.
        # ----------------------------------------------------

        frappe.db.sql(
            """
            SELECT name
            FROM `tabArchive Operation`
            WHERE name = %s
            FOR UPDATE
            """,
            (
                operation.name,
            ),
        )


        operation.reload()
        if extraction_file_doc:

            log_operation_event(
                operation.name,

                "attachment_added",

                "تم إرفاق ملف استخراج للعملية",

                details={
                    "document_role":
                        "extraction_source",

                    "without_data_extraction":
                        True,

                    "files": [
                        {
                            "file_name":
                                extraction_file_doc
                                    .file_name,

                            "file_url":
                                extraction_file_doc
                                    .file_url,
                        },
                    ],
                },

                event_source=
                    "User",
            )




        # ----------------------------------------------------
        # Attach-only مسموح فقط عندما المصدر مفقود.
        # ----------------------------------------------------

        if cstr(
            operation.extraction_source_file
        ).strip():

            frappe.throw(
                _(
                    "هذه العملية لديها ملف استخراج بالفعل. "
                    "لاستبداله استخدم إعادة استخراج البيانات."
                )
            )


        # ----------------------------------------------------
        # Exact temporary File
        #
        # File.name هو الهوية الأساسية.
        # ----------------------------------------------------

        extraction_file_doc = (
            get_unattached_uploaded_file(
                file_id=
                    extraction_file_id,

                file_url=
                    extraction_file_url,
            )
        )


        # ----------------------------------------------------
        # PDF only
        # ----------------------------------------------------

        extraction_file_name = cstr(
            extraction_file_doc.file_name
            or
            extraction_file_doc.file_url
        ).strip()


        if (
            Path(
                extraction_file_name
            ).suffix.lower()
            != ".pdf"
        ):

            frappe.throw(
                _(
                    "ملف استخراج البيانات "
                    "يجب أن يكون بصيغة PDF."
                )
            )
    # ========================================================
    # Validate new Shared Documents BEFORE changing anything
    #
    # Extraction Source لا يمكن تحويله إلى Shared Document.
    # ========================================================

    # shared_file_docs = (
    #     _prepare_shared_document_file_docs(
    #         shared_documents,

    #         forbidden_file_urls={
    #             operation.extraction_source_file,
    #         },
    #     )
    # )
    forbidden_shared_file_urls = {
        operation.extraction_source_file,
    }


    if extraction_file_doc:

        forbidden_shared_file_urls.add(
            extraction_file_doc.file_url
        )


    shared_file_docs = (
        _prepare_shared_document_file_docs(
            shared_documents,

            forbidden_file_urls=
                forbidden_shared_file_urls,
        )
    )




    # ========================================================
    # Validate editable fields
    # ========================================================

    # ========================================================
    # Validate editable fields
    # ========================================================

    received_fields = set(
        values.keys()
    )

    if (
        values
        and not cint(operation.is_blocked_operation)
        and (
            "customer_rate" in received_fields
            or "customer_rate_currency" in received_fields
            or (
                "customer_rate" in allowed_editable_fields
                and cstr(operation.get("customer_rate_currency")).strip() == "سعودي"
            )
        )
    ):
        final_rate_currency = cstr(
            values.get("customer_rate_currency")
            if "customer_rate_currency" in received_fields
            else operation.get("customer_rate_currency")
        ).strip()
        final_customer_rate = (
            values.get("customer_rate")
            if "customer_rate" in received_fields
            else operation.get("customer_rate")
        )
        if final_rate_currency == "سعودي":
            from archive.archive.doctype.archive_settings.archive_settings import (
                validate_saudi_customer_rate_value,
            )

            validate_saudi_customer_rate_value(
                "سعودي",
                final_customer_rate,
            )
            operation.flags.validate_saudi_customer_rate = True

    if (
        values
        and not cint(operation.is_blocked_operation)
        and (
            "bank_transfer_rate" in received_fields
            or "bank_transfer_rate" in allowed_editable_fields
        )
    ):
        final_bank_rate = (
            values.get("bank_transfer_rate")
            if "bank_transfer_rate" in received_fields
            else operation.get("bank_transfer_rate")
        )
        if final_bank_rate not in (None, ""):
            from archive.archive.doctype.archive_settings.archive_settings import (
                validate_bank_transfer_rate_value,
            )

            validate_bank_transfer_rate_value(final_bank_rate)
            operation.flags.validate_bank_transfer_rate = True

    if (
        values
        and not cint(operation.is_blocked_operation)
        and (
            "sender_account" in received_fields
            or "sender_account" in allowed_editable_fields
        )
    ):
        final_sender_account = (
            values.get("sender_account")
            if "sender_account" in received_fields
            else operation.get("sender_account")
        )
        from archive.archive.doctype.archive_operation.archive_operation import (
            validate_sender_account_value,
        )

        validate_sender_account_value(final_sender_account)
        operation.flags.validate_sender_account = True


    # ========================================================
    # Operation number protection
    #
    # تغيير رقم عملية موجودة ليس تعديلاً عادياً.
    #
    # يجب أن يمر لاحقاً من مسار مخصص يعرف:
    #
    # - عدد أجزاء Source Group.
    # - هل Source Group مفردة أم متعددة الأجزاء.
    # - Target Group.
    # - قواعد retain / discard للملفات.
    # - Shared Documents الخاصة بالمصدر والهدف.
    #
    # لذلك يمنع هذا Endpoint من تعديل operation_no
    # حتى لو أرسلته الواجهة أو تم استدعاء API يدوياً.
    # ========================================================

    # if "operation_no" in received_fields:

    #     frappe.throw(
    #         _(
    #             "لا يمكن تغيير رقم العملية "
    #             "من مسار التعديل العام."
    #         ),
    #         frappe.PermissionError,
    #     )


    # forbidden_fields = (
    #     received_fields
    #     - MANUAL_EDITABLE_FIELDS
    # )
        # ========================================================
    # Operation number change plan
    #
    # operation_no لا يدخل في التعديل اليدوي العادي.
    # نبني له خطة مستقلة وآمنة.
    # ========================================================

    operation_number_change_plan = None


    if (
        "operation_no"
        in received_fields
    ):
        submitted_operation_no = cstr(
            values.get(
                "operation_no"
            )
        ).strip()
        current_operation_no = cstr(
            operation.operation_no
        ).strip()

        if (
            submitted_operation_no
            != current_operation_no
            and not can_edit_manual
        ):
            frappe.throw(
                _(
                    "ليس لديك صلاحية تغيير رقم العملية."
                ),
                frappe.PermissionError,
            )

        operation_number_change_plan = (
            _build_operation_number_change_plan(
                operation,
                values.get(
                    "operation_no"
                ),
            )
        )


        # ====================================================
        # operation_no يتم تطبيقه لاحقاً بشكل مستقل.
        # لا ندخله في manual fields loop.
        # ====================================================

        values = dict(
            values
        )

        values.pop(
            "operation_no",
            None,
        )


        # ====================================================
        # إذا الرقم الجديد موجود:
        # تاريخ الطلب يجب أن يأتي من Target Group.
        #
        # لذلك نتجاهل أي request_date أرسلته الواجهة.
        # ====================================================

        if (
            operation_number_change_plan.get(
                "changed"
            )
            and
            operation_number_change_plan.get(
                "target_exists"
            )
        ):

            values.pop(
                "request_date",
                None,
            )


        # ====================================================
        # Shared Documents + تغيير رقم في نفس الحفظ
        #
        # نمنع الدمج بين العمليتين حتى لا يصبح غير واضح:
        # هل إضافة/حذف Shared Docs تخص Source أم Target.
        #
        # المستخدم يحفظ تغيير الرقم أولاً ثم يعدل
        # Shared Documents بعد ذلك.
        # ====================================================

        if (
            operation_number_change_plan.get(
                "changed"
            )
            and
            (
                shared_documents
                or
                delete_shared_document_names
            )
        ):

            frappe.throw(
                _(
                    "لا يمكن تعديل المستندات المشتركة "
                    "وتغيير رقم العملية في نفس الحفظ. "
                    "احفظ تغيير رقم العملية أولاً، "
                    "ثم عدّل المستندات المشتركة."
                )
            )


        # ====================================================
        # Lock Source / Target Groups
        # ====================================================

        if (
            operation_number_change_plan.get(
                "changed"
            )
        ):

            groups_to_lock = {
                operation_number_change_plan.get(
                    "source_group"
                ),
                operation_number_change_plan.get(
                    "target_group"
                ),
            }


            for group_name in sorted(
                group_name
                for group_name
                in groups_to_lock
                if group_name
            ):

                frappe.db.sql(
                    """
                    SELECT name
                    FROM `tabArchive Operation Group`
                    WHERE name = %s
                    FOR UPDATE
                    """,
                    (
                        group_name,
                    ),
                )


    target_group_for_incomplete = (
        operation_number_change_plan.get(
            "target_group"
        )
        if (
            operation_number_change_plan
            and operation_number_change_plan.get(
                "changed"
            )
            and operation_number_change_plan.get(
                "target_group"
            )
        )
        else operation.operation_group
    )

    (
        values,
        should_register_incomplete_invoice,
    ) = _validate_and_prepare_incomplete_invoice_update(
        operation,
        values,
        received_fields,
        target_group=target_group_for_incomplete,
    )

    forbidden_fields = (
        received_fields
        - allowed_editable_fields
        - {
            "operation_no",
        }
    )

    if forbidden_fields:
        if forbidden_fields <= IMPORTED_EDITABLE_FIELDS and not can_edit_imported:
            frappe.throw(
                _(
                    "ليس لديك صلاحية تعديل الحقول المستوردة للعملية: {0}"
                ).format(
                    ", ".join(
                        sorted(
                            forbidden_fields
                        )
                    )
                ),
                frappe.PermissionError,
            )
        frappe.throw(
            _(
                "لا يسمح بتعديل الحقول التالية: {0}"
            ).format(
                ", ".join(
                    sorted(
                        forbidden_fields
                    )
                )
            ),
            frappe.PermissionError,
        )


    # ========================================================
    # Validate deleted attachments BEFORE changing anything
    # ========================================================

    rows_by_name = {
        row.name: row
        for row in (
            operation.attachments or []
        )
    }

    rows_to_delete = []


    for attachment_name in (
        delete_attachment_names
    ):

        attachment_name = (
            attachment_name or ""
        ).strip()

        row = rows_by_name.get(
            attachment_name
        )

        if not row:
            frappe.throw(
                _(
                    "أحد المرفقات المطلوب حذفها "
                    "غير موجود في العملية."
                )
            )


        # مصدر الاستخراج محمي دائماً.
        if row.is_extraction_source:
            frappe.throw(
                _(
                    "لا يمكن حذف مستند استخراج البيانات "
                    "لأنه مصدر البيانات المؤرشفة للعملية."
                )
            )


        rows_to_delete.append(
            row
        )


    # ========================================================
    # Validate new uploaded files BEFORE changing operation
    # ========================================================

    existing_urls = {
        row.file
        for row in (
            operation.attachments or []
        )
        if row.file
    }

    new_file_docs = []


    for attachment in (
        new_attachments
    ):

        if isinstance(
            attachment,
            str,
        ):
            file_url = attachment

        elif isinstance(
            attachment,
            dict,
        ):
            file_url = (
                attachment.get(
                    "file_url"
                )
                or attachment.get(
                    "file"
                )
            )

        else:
            frappe.throw(
                _(
                    "صيغة أحد المرفقات الجديدة غير صحيحة."
                )
            )


        file_url = (
            file_url or ""
        ).strip()




        if not file_url:
            frappe.throw(
                _(
                    "يوجد مرفق جديد بدون رابط ملف."
                )
            )
        if (
            extraction_file_doc
            and
            file_url
            ==
            extraction_file_doc.file_url
        ):
            frappe.throw(
                _(
                    "لا يمكن استخدام ملف الاستخراج "
                    "كمرفق عادي في نفس الوقت."
                )
            )


        if file_url in existing_urls:
            continue


        file_doc = (
            get_unattached_uploaded_file(
                file_url
            )
        )


        new_file_docs.append(
            file_doc
        )

        existing_urls.add(
            file_url
        )

    manual_changes = []


    for fieldname in (
        allowed_editable_fields
    ):

        if fieldname not in values:
            continue


        old_value = (
            operation.get(
                fieldname
            )
        )

        new_value = (
            values.get(
                fieldname
            )
        )


        if fieldname == "final_swift_required":
            old_value = normalize_final_swift_required(
                old_value,
                default=1,
            )
            new_value = normalize_final_swift_required(
                new_value,
                default=1,
            )
        elif new_value == "":
            new_value = None


        if (
            str(
                old_value
                if old_value is not None
                else ""
            )
            ==
            str(
                new_value
                if new_value is not None
                else ""
            )
        ):
            continue


        manual_changes.append(
            {
                "fieldname":
                    fieldname,

                "label":
                    EDITABLE_FIELD_LABELS.get(
                        fieldname,
                        fieldname,
                    ),

                "old_value":
                    old_value,

                "new_value":
                    new_value,
            }
        )
    # ========================================================
    # Editable fields (manual + imported if permitted)
    # ========================================================

    for fieldname in (
        allowed_editable_fields
    ):

        if fieldname not in values:
            continue

        value = values.get(
            fieldname
        )

        if fieldname == "final_swift_required":
            value = normalize_final_swift_required(
                value,
                default=1,
            )
        elif value == "":
            value = None

        operation.set(
            fieldname,
            value,
        )


    # ========================================================
    # Delete attachment rows
    # ========================================================

    deleted_file_urls = []

    deleted_final_swift = False

    deleted_normal_files = []

    deleted_final_swift_files = []

    for row in rows_to_delete:

        deleted_file_urls.append(
            row.file
        )


        file_info = {
            "file_name":
                row.file_name,

            "file_url":
                row.file,
        }


        if row.is_final_swift:

            deleted_final_swift = True

            deleted_final_swift_files.append(
                file_info
            )

        else:

            deleted_normal_files.append(
                file_info
            )


        operation.remove(
            row
        )



    if deleted_final_swift:

        remaining_final_swift_rows = [
            row
            for row in (
                operation.attachments
                or []
            )
            if row.is_final_swift
        ]

        if remaining_final_swift_rows:

            latest_final_swift = max(
                remaining_final_swift_rows,
                key=lambda row:
                    row.creation
                    or "",
            )

            operation.final_swift_file = (
                latest_final_swift.file
            )

            operation.final_swift_uploaded_at = (
                latest_final_swift.creation
            )

            operation.final_swift_uploaded_by = (
                latest_final_swift.owner
            )

        else:

            operation.final_swift_file = None
            operation.final_swift_uploaded_at = None
            operation.final_swift_uploaded_by = None


    # ========================================================
    # Add normal attachments
    #
    # لا يمكن من هذه الواجهة تحويل ملف عادي
    # إلى سويفت نهائي.
    # ========================================================

    for file_doc in (
        new_file_docs
    ):

        operation.append(
            "attachments",
            {
                "file":
                    file_doc.file_url,

                "file_name":
                    file_doc.file_name,

                "is_extraction_source":
                    0,

                "is_final_swift":
                    0,
            },
        )



        # ========================================================
    # Apply Operation Number Change
    # ========================================================

    operation_number_changed = bool(
        operation_number_change_plan
        and
        operation_number_change_plan.get(
            "changed"
        )
    )


    if operation_number_changed:

        # ====================================================
        # Case:
        # Source Group فيها Part واحدة
        # والرقم الجديد غير موجود.
        #
        # لا ننشئ Group جديدة بلا داعٍ.
        # نعيد استخدام نفس Group ونغيّر هويتها فقط.
        # ====================================================

        if operation_number_change_plan.get(
            "reuse_source_group"
        ):

            frappe.db.set_value(
                "Archive Operation Group",

                operation_number_change_plan[
                    "source_group"
                ],

                {
                    "fiscal_year":
                        cstr(getattr(operation, "fiscal_year", None)).strip(),

                    "operation_no":
                        operation_number_change_plan[
                            "new_operation_no"
                        ],

                    "operation_no_normalized":
                        operation_number_change_plan[
                            "new_normalized"
                        ],
                },

                update_modified=False,
            )


        # ====================================================
        # Part identity
        # ====================================================

        operation.operation_no = (
            operation_number_change_plan[
                "new_operation_no"
            ]
        )


        # ====================================================
        # Target موجود:
        # هذا Part إضافي تحت الرقم الموجود.
        #
        # Target غير موجود:
        # هذه أول Part للرقم الجديد.
        # ====================================================

        operation.allow_duplicate_operation_no = (
            1
            if operation_number_change_plan.get(
                "target_exists"
            )
            else
            0
        )


        # ====================================================
        # Existing Target Group:
        # request_date يأتي من العملية الأصلية.
        # ====================================================

        if operation_number_change_plan.get(
            "target_exists"
        ):

            operation.request_date = (
                operation_number_change_plan[
                    "target_request_date"
                ]
            )

    # ========================================================
    # Missing Extraction Source
    #
    # لا نشغّل Parser هنا.
    # فقط نثبت الملف كمصدر استخراج للعملية.
    #
    # sync_extraction_source() في Controller
    # سينشئ/يحدّث Child Attachment تلقائياً.
    # ========================================================

    if extraction_file_doc:

        operation.extraction_source_file = (
            extraction_file_doc.file_url
        )
    # ========================================================
    # One document save
    # ========================================================

    operation.save(
        ignore_permissions=True
    )

    # ========================================================
    # Physically bind uploaded File
    # ========================================================

    if extraction_file_doc:

        extraction_file_doc.db_set(
            {
                "attached_to_doctype":
                    "Archive Operation",

                "attached_to_name":
                    operation.name,

                "attached_to_field":
                    "extraction_source_file",
            },

            update_modified=False,
        )



    # ========================================================
    # Finalize Operation Number Change
    # ========================================================

    if operation_number_changed:

        operation.reload()


        source_group = (
            operation_number_change_plan[
                "source_group"
            ]
        )


        current_group = cstr(
            operation.operation_group
        ).strip()


        target_group = (
            operation_number_change_plan.get(
                "target_group"
            )
        )


        # ====================================================
        # Safety: Existing Target
        # يجب أن تصبح العملية فعلاً ضمن Target Group.
        # ====================================================

        if (
            target_group
            and
            current_group
            !=
            target_group
        ):

            frappe.throw(
                _(
                    "تم إيقاف تغيير رقم العملية لأن "
                    "المجموعة الناتجة لا تطابق "
                    "مجموعة الرقم الجديد."
                )
            )


        # ====================================================
        # Safety: Reused Source Group
        # ====================================================

        if (
            operation_number_change_plan.get(
                "reuse_source_group"
            )
            and
            current_group
            !=
            source_group
        ):

            frappe.throw(
                _(
                    "تم إيقاف تغيير رقم العملية لأن "
                    "مجموعة العملية تغيرت بشكل غير متوقع."
                )
            )


        # ====================================================
        # إذا خرجت الـPart من Source Group
        # ====================================================

        if (
            current_group
            !=
            source_group
        ):

            # =================================================
            # Source كانت تحتوي Part واحدة:
            #
            # Shared Documents تتبع العملية إلى Target Group.
            # =================================================

            if operation_number_change_plan.get(
                "move_shared_documents"
            ):

                source_document_names = (
                    frappe.get_all(
                        "Archive Operation Document",

                        filters={
                            "operation_group":
                                source_group,
                        },

                        pluck=
                            "name",

                        order_by=
                            "creation asc",

                        limit_page_length=
                            0,
                    )
                )


                # =============================================
                # Recheck limit after locks.
                # =============================================

                _validate_merged_shared_document_limits(
                    source_group,
                    current_group,
                    operation.operation_no or current_group,
                )


                for document_name in (
                    source_document_names
                ):

                    _move_shared_document_to_group(
                        document_name,
                        current_group,
                    )


            # =================================================
            # Source Group ما زالت تحتوي Parts أخرى.
            #
            # إذا خرجت منها الـPrimary Part،
            # نرقّي أقدم Part متبقية لتصبح Primary.
            # =================================================

            remaining_source_parts_count = (
                frappe.db.count(
                    "Archive Operation",
                    {
                        "operation_group":
                            source_group,
                    },
                )
            )


            if remaining_source_parts_count:

                source_primary_exists = (
                    frappe.db.exists(
                        "Archive Operation",
                        {
                            "operation_group":
                                source_group,

                            "allow_duplicate_operation_no":
                                0,
                        },
                    )
                )


                if not source_primary_exists:

                    remaining_primary = (
                        frappe.get_all(
                            "Archive Operation",

                            filters={
                                "operation_group":
                                    source_group,
                            },

                            fields=[
                                "name",
                            ],

                            order_by=
                                "creation asc, name asc",

                            limit_page_length=
                                1,
                        )
                    )


                    if remaining_primary:

                        frappe.db.set_value(
                            "Archive Operation",

                            remaining_primary[0].name,

                            {
                                "allow_duplicate_operation_no":
                                    0,

                                "operation_no_uniqueness_key":
                                    "N:"
                                    +
                                    make_operation_no_hash(
                                        operation_number_change_plan[
                                            "old_normalized"
                                        ],
                                        cstr(getattr(operation, "fiscal_year", None)).strip(),
                                    ),
                            },

                            update_modified=False,
                        )


            # =================================================
            # Source Group أصبحت فارغة.
            # بعد نقل Shared Documents لا يجب أن يبقى
            # أي شيء مرتبطاً بها.
            # =================================================

            else:

                if frappe.db.exists(
                    "Archive Operation Document",
                    {
                        "operation_group":
                            source_group,
                    },
                ):

                    frappe.throw(
                        _(
                            "تم إيقاف تغيير رقم العملية لأن "
                            "هناك مستندات مشتركة ما زالت "
                            "مرتبطة بالمجموعة القديمة."
                        )
                    )


                if frappe.db.exists(
                    "Archive Operation Group",
                    source_group,
                ):

                    frappe.delete_doc(
                        "Archive Operation Group",
                        source_group,
                        ignore_permissions=True,
                    )

        sync_group_shared_document_names(current_group)
        if source_group and source_group != current_group and frappe.db.exists("Archive Operation Group", source_group):
            sync_group_shared_document_names(source_group)


        # ====================================================
        # Timeline
        # ====================================================

        log_operation_event(
            operation.name,

            "manual_edit",

            "تم تغيير رقم العملية من {0} إلى {1}".format(
                operation_number_change_plan[
                    "old_operation_no"
                ],
                operation.operation_no,
            ),

            details={
                "change_type":
                    "operation_number",

                "old_operation_no":
                    operation_number_change_plan[
                        "old_operation_no"
                    ],

                "new_operation_no":
                    operation.operation_no,

                "old_operation_group":
                    source_group,

                "new_operation_group":
                    operation.operation_group,

                "source_parts_count":
                    operation_number_change_plan[
                        "source_parts_count"
                    ],

                "joined_existing_group":
                    bool(
                        operation_number_change_plan.get(
                            "target_exists"
                        )
                    ),

                "shared_documents_moved":
                    bool(
                        operation_number_change_plan.get(
                            "move_shared_documents"
                        )
                    ),

                "request_date":
                    operation.request_date,
            },

            event_source=
                "User",
        )

    if (
        not operation_number_changed
        and cstr(getattr(operation, "fiscal_year", None)).strip()
        != old_fiscal_year_before_save
        and operation.operation_group
    ):
        sync_group_shared_document_names(operation.operation_group)

    if should_register_incomplete_invoice:
        _apply_incomplete_invoice_registration(
            operation
        )

    # ========================================================
    # Delete persisted Shared Documents
    #
    # لا يتم الوصول إلى هنا إلا بعد الضغط على
    # "حفظ التعديلات".
    #
    # الإغلاق بدون حفظ لا يصل إلى هذا المسار.
    # ========================================================

    deleted_shared_documents = (
        delete_shared_operation_documents(
            operation=
                operation,

            document_names=
                delete_shared_document_names,
        )
    )

    reclassified_shared_documents = (
        reclassify_shared_operation_documents(
            operation=
                operation,

            role_changes=
                reclassify_shared_documents,
        )
    )


    # ========================================================
    # Shared Documents
    #
    # Group-level.
    # يستخدم نفس Domain Service الخاصة بـCreate.
    #
    # الحذف ونقل التصنيف يتمان أولاً لتحرير الخانة قبل الإضافة
    # في نفس عملية الحفظ.
    # ========================================================

    created_shared_documents = (
        create_shared_operation_documents(
            operation=
                operation,

            file_docs=
                shared_file_docs,
        )
    )

    if manual_changes:

        log_operation_event(
            operation.name,
            "manual_edit",
            "تم تعديل بيانات العملية",
            details={
                "changes":
                    manual_changes,
            },
            event_source=
                "User",
        )
    
    # ========================================================
    # Attach new File records
    # ========================================================

    for file_doc in (
        new_file_docs
    ):

        file_doc.db_set(
            {
                "attached_to_doctype":
                    "Archive Operation",

                "attached_to_name":
                    operation.name,

                "attached_to_field":
                    "attachments",
            },
            update_modified=False,
        )


    # ========================================================
    # Delete removed File documents
    # ========================================================

    for file_url in (
        deleted_file_urls
    ):

        if not file_url:
            continue

        file_name = frappe.db.get_value(
            "File",
            {
                "file_url":
                    file_url,

                "attached_to_doctype":
                    "Archive Operation",

                "attached_to_name":
                    operation.name,
            },
            "name",
        )

        if file_name:
            frappe.delete_doc(
                "File",
                file_name,
                ignore_permissions=True,
            )


    operation.reload()


    if new_file_docs:

        log_operation_event(
            operation.name,
            "attachment_added",

            build_file_event_title(
                single_title=
                    "تم إضافة مرفق جديد",

                multi_title=
                    "تم إضافة {0} مرفقات جديدة".format(
                        len(new_file_docs)
                    ),

                files=
                    new_file_docs,
            ),
            details={
                "files": [
                    {
                        "file_name":
                            file_doc.file_name,

                        "file_url":
                            file_doc.file_url,
                    }
                    for file_doc
                    in new_file_docs
                ],
            },
            event_source=
                "User",
        )
    if reclassified_shared_documents:
        _log_shared_documents_reclassified_event(
            operation,
            reclassified_shared_documents,
        )
    if created_shared_documents:

        log_operation_event(
            operation.name,
            "attachment_added",

            build_file_event_title(
                single_title=
                    "تم إرفاق مستند مشترك",

                multi_title=
                    "تم إرفاق {0} مستندات مشتركة".format(
                        len(
                            created_shared_documents
                        )
                    ),

                files=
                    created_shared_documents,
            ),

            details={
                "operation_group":
                    operation.operation_group,

                "files": [
                    {
                        "document":
                            document.name,

                        "document_role":
                            normalize_shared_document_role(
                                document.document_role,
                                is_new_invoice=bool(cint(getattr(document, "is_new_invoice", 0))),
                            ),

                        "document_role_label":
                            get_document_role_label(
                                normalize_shared_document_role(
                                    document.document_role,
                                    is_new_invoice=bool(cint(getattr(document, "is_new_invoice", 0))),
                                )
                            ),

                        "file_name":
                            document.file_name,

                        "file_url":
                            document.file,
                    }

                    for document
                    in created_shared_documents
                ],
            },

            event_source=
                "User",
        )


    if deleted_shared_documents:

        log_operation_event(
            operation.name,
            "attachment_deleted",

            build_file_event_title(
                single_title=
                    "تم حذف مستند مشترك",

                multi_title=
                    "تم حذف {0} مستندات مشتركة".format(
                        len(
                            deleted_shared_documents
                        )
                    ),

                files=
                    deleted_shared_documents,
            ),
            details={
                "operation_group":
                    operation.operation_group,

                "files":
                    deleted_shared_documents,
            },
            event_source=
                "User",
        )
    if deleted_normal_files:

        log_operation_event(
            operation.name,
            "attachment_deleted",

            build_file_event_title(
                single_title=
                    "تم حذف مرفق",

                multi_title=
                    "تم حذف {0} مرفقات".format(
                        len(
                            deleted_normal_files
                        )
                    ),

                files=
                    deleted_normal_files,
            ),
            details={
                "files":
                    deleted_normal_files,
            },
            event_source=
                "User",
        )
    if deleted_final_swift_files:

        remaining_final_swift_count = (
            get_final_swift_count(
                operation
            )
        )

        log_operation_event(
            operation.name,
            "final_swift_deleted",

            build_file_event_title(
                single_title=
                    "تم حذف ملف سويفت نهائي",

                multi_title=
                    "تم حذف {0} ملفات سويفت نهائي".format(
                        len(
                            deleted_final_swift_files
                        )
                    ),

                files=
                    deleted_final_swift_files,
            ),
            details={
                "files":
                    deleted_final_swift_files,

                "remaining_count":
                    remaining_final_swift_count,

                "final_swift_limit":
                    MAX_FINAL_SWIFT_FILES,
            },
            event_source=
                "User",
        )


    return {
        "operation":
            serialize_operation_for_view(
                operation
            ),

        "final_swift":
            get_final_swift_state(
                operation
            ),

        "group":
            get_operation_group_view_context(
                operation
            ),

        "shared_documents_added":
            len(
                created_shared_documents
            ),
        "shared_documents_deleted":
            len(
                deleted_shared_documents
            ),
        "shared_documents_reclassified":
            len(
                reclassified_shared_documents
            ),

        "permissions": {
            "can_edit":
                can_edit,

            "can_edit_manual_fields":
                can_edit_manual,

            "can_edit_imported_fields":
                can_edit_imported,

            "can_manage_attachments":
                can_manage_attachments,

            "can_attach_incomplete_invoice":
                bool(
                    cint(operation.is_incomplete_invoice)
                    and can_attach_incomplete_invoice(operation)
                ),

            "editable_fields":
                sorted(
                    allowed_editable_fields
                ),
        },
    }