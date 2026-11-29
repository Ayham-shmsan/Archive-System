from __future__ import annotations

from typing import Any

import frappe
from frappe import _
from frappe.utils import cint, cstr

from archive.api.operation_timeline import (
    log_operation_event,
)
from archive.services.uploaded_files import (
    delete_unattached_file,
    get_unattached_uploaded_file,
)
from archive.services.operation_permissions import (
    can_manage_operation_attachments,
    require_operations_screen_access,
)
from archive.services.fiscal_year_permissions import (
    get_default_fiscal_year,
    require_fiscal_permission,
)
from archive.domain.shared_documents import (
    DOCUMENT_ROLE_INVOICE,
    DOCUMENT_ROLE_PREVIOUS_NOTICE,
    DOCUMENT_ROLE_SHARED_ATTACHMENT,
    MAX_SHARED_DOCUMENTS,
    create_shared_operation_documents,
    get_document_role_label,
    get_shared_document_limits,
    normalize_shared_document_role,
    sync_group_shared_document_names,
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


def _get_operation(
    operation_name: str,
):
    require_operations_screen_access()
    operation_name = cstr(
        operation_name
    ).strip()

    if not operation_name:
        frappe.throw(
            _("اسم العملية مطلوب.")
        )

    operation = frappe.get_doc(
        "Archive Operation",
        operation_name,
    )

    operation.check_permission(
        "read"
    )

    from archive.services.fiscal_year_permissions import require_fiscal_permission
    require_fiscal_permission(operation.fiscal_year, "view", check_open=False)

    if not operation.operation_group:
        frappe.throw(
            _(
                "هذه العملية غير مرتبطة "
                "بمجموعة عملية."
            )
        )

    return operation


def _require_manage_permission(
    operation,
):
    if not can_manage_operation_attachments(
        operation
    ):
        frappe.throw(
            _(
                "ليس لديك صلاحية إدارة "
                "مستندات هذه العملية."
            ),
            frappe.PermissionError,
        )
    from archive.services.fiscal_year_permissions import require_fiscal_permission
    require_fiscal_permission(operation.fiscal_year, "edit", check_open=True)


def _serialize_document(
    document,
) -> dict[str, Any]:
    is_new_invoice = bool(cint(getattr(document, "is_new_invoice", 0)))
    role = normalize_shared_document_role(
        getattr(document, "document_role", None),
        is_new_invoice=is_new_invoice,
    )

    return {
        "name":
            document.name,

        "operation_group":
            document.operation_group,

        "source_operation":
            document.source_operation,

        "document_role":
            role,

        "document_role_label":
            get_document_role_label(role),

        "is_new_invoice":
            is_new_invoice,

        "file":
            document.file,

        "file_name":
            document.file_name,

        "file_extension":
            document.file_extension,

        "file_size":
            document.file_size,

        "owner":
            document.owner,

        "creation":
            document.creation,
    }


def _get_group_documents(
    operation_group: str,
):

    names = frappe.get_all(
        "Archive Operation Document",
        filters={
            "operation_group":
                operation_group,
        },
        pluck="name",
        order_by=
            "creation asc",
    )

    return [
        frappe.get_doc(
            "Archive Operation Document",
            name,
        )
        for name in names
    ]


def _attach_file_to_document(
    file_doc,
    document,
):
    """
    Archive Operation Document هو المالك
    المنطقي والفعلي للـ File.

    لا نربط File بالجزء OP-xxxxx.
    """

    file_doc.db_set(
        {
            "attached_to_doctype":
                "Archive Operation Document",

            "attached_to_name":
                document.name,

            "attached_to_field":
                "file",
        },
        update_modified=False,
    )


# ============================================================
# Read state
# ============================================================

@frappe.whitelist(
    methods=["GET", "POST"]
)
def get_operation_documents(
    operation_name: str,
) -> dict[str, Any]:

    operation = _get_operation(
        operation_name
    )

    documents = (
        _get_group_documents(
            operation.operation_group
        )
    )

    limits = get_shared_document_limits()
    invoice = None
    invoice_documents = []
    previous_notice_documents = []
    serialized_documents = []

    for document in documents:

        serialized = (
            _serialize_document(
                document
            )
        )
        serialized_documents.append(serialized)

        if serialized["document_role"] == DOCUMENT_ROLE_INVOICE:
            if invoice is None:
                invoice = serialized
            invoice_documents.append(serialized)
        else:
            previous_notice_documents.append(serialized)

    can_manage = bool(
        can_manage_operation_attachments(
            operation
        )
    )

    return {
        "operation_name":
            operation.name,

        "operation_group":
            operation.operation_group,

        "documents":
            serialized_documents,

        "invoice":
            invoice,

        "has_invoice":
            bool(invoice_documents),

        "invoice_documents":
            invoice_documents,

        "invoice_documents_count":
            len(invoice_documents),

        "invoice_documents_limit":
            limits["invoice"],

        "previous_notice_documents":
            previous_notice_documents,

        "previous_notice_documents_count":
            len(previous_notice_documents),

        "previous_notice_documents_limit":
            limits["previous_notice"],

        "max_documents":
            limits["total"],

        "attachments":
            previous_notice_documents,

        "attachment_count":
            len(previous_notice_documents),

        "permissions": {
            "can_manage":
                can_manage,
        },
    }


# ============================================================
# Add shared attachments
# ============================================================


@frappe.whitelist(
    methods=["POST"]
)
def add_shared_attachments(
    operation_name: str,
    file_urls: list[str] | str | None = None,
    document_role: str | None = None,
) -> dict[str, Any]:

    operation = _get_operation(
        operation_name
    )


    _require_manage_permission(
        operation
    )


    file_urls = _parse(
        file_urls,
        [],
    )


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
                "بيانات المرفقات غير صحيحة."
            )
        )


    file_urls = [
        cstr(
            file_url
        ).strip()

        for file_url
        in file_urls

        if cstr(
            file_url
        ).strip()
    ]


    file_urls = list(
        dict.fromkeys(
            file_urls
        )
    )


    if not file_urls:
        frappe.throw(
            _(
                "يجب اختيار ملف واحد "
                "على الأقل."
            )
        )


    file_docs = [
        get_unattached_uploaded_file(
            file_url
        )

        for file_url
        in file_urls
    ]


    # ========================================================
    # Domain
    #
    # لا ننشئ Archive Operation Document هنا.
    # ========================================================

    target_role = normalize_shared_document_role(document_role)

    created_documents = (
        create_shared_operation_documents(
            operation=
                operation,

            file_docs=
                file_docs,

            default_role=
                target_role,
        )
    )


    created = [
        _serialize_document(
            document
        )

        for document
        in created_documents
    ]


    # ========================================================
    # Clean duplicate temporary uploads
    #
    # الملفات التي لم يستخدمها Domain لأنها
    # موجودة مسبقاً تبقى File مؤقتة،
    # فننظفها هنا.
    # ========================================================

    created_urls = {
        document.file

        for document
        in created_documents
    }


    for file_doc in file_docs:

        if (
            file_doc.file_url
            in created_urls
        ):
            continue


        delete_unattached_file(
            file_doc
        )


    # ========================================================
    # Timeline
    # ========================================================

    if created:

        log_operation_event(
            operation.name,

            "attachment_added",

            "تمت إضافة مستندات مشتركة للعملية",

            details={
                "operation_group":
                    operation.operation_group,

                "files": [
                    {
                        "document":
                            row["name"],

                        "file_name":
                            row["file_name"],

                        "file_url":
                            row["file"],
                    }

                    for row
                    in created
                ],
            },

            event_source=
                "User",
        )


    return {
        "created":
            created,

        "state":
            get_operation_documents(
                operation.name
            ),
    }

# ============================================================
# Attach invoice
# ============================================================

@frappe.whitelist(
    methods=["POST"]
)
def attach_invoice(
    operation_name: str,
    file_url: str,
) -> dict[str, Any]:

    operation = _get_operation(
        operation_name
    )

    _require_manage_permission(
        operation
    )

    file_url = cstr(
        file_url
    ).strip()

    if not file_url:
        frappe.throw(
            _("ملف الفاتورة مطلوب.")
        )

    file_doc = (
        get_unattached_uploaded_file(
            file_url
        )
    )

    created_documents = create_shared_operation_documents(
        operation=operation,
        file_docs=[
            {
                "file_doc": file_doc,
                "document_role": DOCUMENT_ROLE_INVOICE,
            }
        ],
    )

    if not created_documents:
        delete_unattached_file(file_doc)
        frappe.throw(
            _("هذا الملف مرفق مسبقاً لهذه العملية.")
        )

    document = created_documents[0]

    log_operation_event(
        operation.name,
        "attachment_added",
        "تم إرفاق فاتورة العملية",
        details={
            "operation_group":
                operation.operation_group,

            "document":
                document.name,

            "document_role":
                DOCUMENT_ROLE_INVOICE,

            "document_role_label":
                get_document_role_label(DOCUMENT_ROLE_INVOICE),

            "file_name":
                document.file_name,

            "file_url":
                document.file,

            "files": [
                {
                    "document": document.name,
                    "document_role": DOCUMENT_ROLE_INVOICE,
                    "document_role_label": get_document_role_label(DOCUMENT_ROLE_INVOICE),
                    "file_name": document.file_name,
                    "file_url": document.file,
                }
            ],
        },
        event_source="User",
    )

    return {
        "document":
            _serialize_document(
                document
            ),

        "state":
            get_operation_documents(
                operation.name
            ),
    }


# ============================================================
# Delete document
# ============================================================

@frappe.whitelist(
    methods=["POST"]
)
def delete_operation_document(
    operation_name: str,
    document_name: str,
) -> dict[str, Any]:

    operation = _get_operation(
        operation_name
    )

    _require_manage_permission(
        operation
    )

    document_name = cstr(
        document_name
    ).strip()

    if not document_name:
        frappe.throw(
            _("المستند مطلوب.")
        )

    document = frappe.get_doc(
        "Archive Operation Document",
        document_name,
    )

    # حماية أساسية:
    # لا يكفي أن يعرف المستخدم اسم AOD.
    if (
        document.operation_group
        != operation.operation_group
    ):
        frappe.throw(
            _(
                "هذا المستند لا يتبع "
                "هذه العملية."
            ),
            frappe.PermissionError,
        )

    document_data = (
        _serialize_document(
            document
        )
    )

    file_name = frappe.db.get_value(
        "File",
        {
            "file_url":
                document.file,

            "attached_to_doctype":
                "Archive Operation Document",

            "attached_to_name":
                document.name,
        },
        "name",
    )

    role = normalize_shared_document_role(
        document.document_role,
        is_new_invoice=bool(cint(getattr(document, "is_new_invoice", 0))),
    )

    # نحذف الكيان أولاً.
    document.delete(
        ignore_permissions=True
    )

    # ثم ملف Frappe نفسه.
    if file_name:
        file_doc = frappe.get_doc(
            "File",
            file_name,
        )

        file_doc.delete(
            ignore_permissions=True
        )

    sync_group_shared_document_names(operation.operation_group)

    event_title = (
        "تم حذف فاتورة العملية"
        if role == DOCUMENT_ROLE_INVOICE
        else "تم حذف إشعار سابق من العملية"
    )

    log_operation_event(
        operation.name,
        "attachment_deleted",
        event_title,
        details={
            "operation_group":
                operation.operation_group,

            "document":
                document_data["name"],

            "document_role":
                role,

            "document_role_label":
                get_document_role_label(role),

            "file_name":
                document_data["file_name"],

            "file_url":
                document_data["file"],
        },
        event_source="User",
    )

    return {
        "deleted":
            True,

        "state":
            get_operation_documents(
                operation.name
            ),
    }


# ============================================================
# Operation number context
# ============================================================

_DISALLOWED_LOOKUP_FISCAL_YEARS = frozenset(
    {"all", "*", "جميع السنوات"}
)


def _resolve_lookup_fiscal_year(
    fiscal_year: str | None = None,
) -> str:
    raw = cstr(fiscal_year or "").strip()
    if raw and raw.lower() in _DISALLOWED_LOOKUP_FISCAL_YEARS or raw in _DISALLOWED_LOOKUP_FISCAL_YEARS:
        frappe.throw(
            _(
                "يجب تحديد سنة مالية محددة للبحث عن أرقام العمليات ولا يُسمح بخيار «جميع السنوات»."
            )
        )

    target_fy = raw or get_default_fiscal_year()
    return require_fiscal_permission(
        target_fy,
        "view",
        check_open=False,
    )


@frappe.whitelist(
    methods=["GET", "POST"]
)
def get_operation_number_context(
    operation_no: str | None = None,
    fiscal_year: str | None = None,
) -> dict[str, Any]:
    require_operations_screen_access()
    target_fy = _resolve_lookup_fiscal_year(
        fiscal_year
    )

    from archive.archive.doctype.archive_operation.archive_operation import (
        normalize_operation_no,
    )

    limits = get_shared_document_limits()
    can_manage_attachments = bool(can_manage_operation_attachments())

    operation_no = cstr(
        operation_no
    ).strip()

    if not operation_no:
        return {
            "exists": False,
            "fiscal_year": target_fy,
            "operation_group": None,
            "operation_no": None,
            "parts_count": 0,
            "documents": [],
            "documents_count": 0,
            "invoice_documents_count": 0,
            "previous_notice_documents_count": 0,
            "invoice_documents_limit": limits["invoice"],
            "previous_notice_documents_limit": limits["previous_notice"],
            "max_documents": limits["total"],
            "can_manage_attachments": can_manage_attachments,
        }


    normalized = normalize_operation_no(
        operation_no
    )

    if not normalized:
        return {
            "exists": False,
            "fiscal_year": target_fy,
            "operation_group": None,
            "operation_no": operation_no,
            "parts_count": 0,
            "documents": [],
            "documents_count": 0,
            "invoice_documents_count": 0,
            "previous_notice_documents_count": 0,
            "invoice_documents_limit": limits["invoice"],
            "previous_notice_documents_limit": limits["previous_notice"],
            "max_documents": limits["total"],
            "can_manage_attachments": can_manage_attachments,
        }


    group = frappe.db.get_value(
        "Archive Operation Group",
        {
            "fiscal_year":
                target_fy,
            "operation_no_normalized":
                normalized,
        },
        [
            "name",
            "fiscal_year",
            "operation_no",
            "is_incomplete_invoice",
        ],
        as_dict=True,
    )


    if not group:
        return {
            "exists": False,
            "fiscal_year": target_fy,
            "operation_group": None,
            "operation_no": operation_no,
            "operation_no_normalized":
                normalized,
            "parts_count": 0,
            "documents": [],
            "documents_count": 0,
            "invoice_documents_count": 0,
            "previous_notice_documents_count": 0,
            "invoice_documents_limit": limits["invoice"],
            "previous_notice_documents_limit": limits["previous_notice"],
            "max_documents": limits["total"],
            "can_manage_attachments": can_manage_attachments,
        }


    parts_count = frappe.db.count(
        "Archive Operation",
        {
            "operation_group":
                group.name,
            "fiscal_year":
                target_fy,
        },
    )


    document_names = frappe.get_all(
        "Archive Operation Document",
        filters={
            "operation_group":
                group.name,
        },
        pluck="name",
        order_by="creation asc",
    )


    documents = []
    invoice_count = 0
    previous_notice_count = 0

    for document_name in document_names:

        document = frappe.get_doc(
            "Archive Operation Document",
            document_name,
        )

        serialized = _serialize_document(document)
        documents.append(serialized)
        if serialized["document_role"] == DOCUMENT_ROLE_INVOICE:
            invoice_count += 1
        else:
            previous_notice_count += 1


    return {
        "exists": True,

        "fiscal_year":
            target_fy,

        "operation_group":
            group.name,

        "operation_no":
            group.operation_no,

        "operation_no_normalized":
            normalized,

        "is_incomplete_invoice":
            bool(cint(group.get("is_incomplete_invoice"))),

        "parts_count":
            parts_count,

        "documents":
            documents,

        "documents_count":
            len(documents),

        "invoice_documents_count":
            invoice_count,

        "previous_notice_documents_count":
            previous_notice_count,

        "invoice_documents_limit":
            limits["invoice"],

        "previous_notice_documents_limit":
            limits["previous_notice"],

        "max_documents":
            limits["total"],

        "can_manage_attachments":
            can_manage_attachments,
    }


# ============================================================
# Operation number suggestions
# ============================================================

@frappe.whitelist(
    methods=["GET", "POST"]
)
def get_operation_number_suggestions(
    query: str | None = None,
    limit: int = 10,
    fiscal_year: str | None = None,
) -> list[dict[str, Any]]:
    require_operations_screen_access()
    target_fy = _resolve_lookup_fiscal_year(
        fiscal_year
    )

    query = cstr(
        query
    ).strip()

    try:
        limit = int(limit)
    except (
        TypeError,
        ValueError,
    ):
        limit = 10

    limit = max(
        1,
        min(
            limit,
            20,
        ),
    )


    filters: dict[str, Any] = {
        "fiscal_year":
            target_fy,
        "operation_no":
            ["is", "set"],
    }

    if query:
        filters[
            "operation_no"
        ] = [
            "like",
            f"%{query}%",
        ]


    groups = frappe.get_all(
        "Archive Operation Group",
        filters=filters,
        fields=[
            "name",
            "fiscal_year",
            "operation_no",
        ],
        order_by=
            "modified desc",
        limit_page_length=
            limit,
    )


    result = []

    for group in groups:

        parts_count = frappe.db.count(
            "Archive Operation",
            {
                "operation_group":
                    group.name,
                "fiscal_year":
                    target_fy,
            },
        )

        documents_count = frappe.db.count(
            "Archive Operation Document",
            {
                "operation_group":
                    group.name,
            },
        )

        result.append(
            {
                "value":
                    group.operation_no,

                "fiscal_year":
                    target_fy,

                "operation_group":
                    group.name,

                "parts_count":
                    parts_count,

                "documents_count":
                    documents_count,
            }
        )


    return result


@frappe.whitelist(
    methods=["GET", "POST"]
)
def lookup_operation_numbers(
    query: str | None = None,
    limit: int = 8,
    fiscal_year: str | None = None,
) -> dict[str, Any]:
    require_operations_screen_access()

    from archive.archive.doctype.archive_operation.archive_operation import (
        normalize_operation_no,
    )


    # المستخدم الذي يرى أرقام العمليات السابقة
    # يجب أن يملك صلاحية القراءة على العمليات وصلاحية عرض السنة المالية.
    frappe.has_permission(
        "Archive Operation",
        "read",
        throw=True,
    )
    target_fy = _resolve_lookup_fiscal_year(
        fiscal_year
    )


    query = cstr(
        query
    ).strip()


    try:
        limit = int(
            limit
        )

    except (
        TypeError,
        ValueError,
    ):
        limit = 8


    limit = max(
        1,
        min(
            limit,
            20,
        ),
    )


    normalized_query = (
        normalize_operation_no(
            query
        )
    )


    limits = get_shared_document_limits()
    can_manage_attachments = bool(can_manage_operation_attachments())

    if not normalized_query:

        return {
            "fiscal_year":
                target_fy,

            "query":
                query,

            "normalized_query":
                "",

            "exact":
                None,

            "suggestions":
                [],

            "invoice_documents_limit":
                limits["invoice"],

            "previous_notice_documents_limit":
                limits["previous_notice"],

            "max_documents":
                limits["total"],

            "can_manage_attachments":
                can_manage_attachments,
        }


    # ========================================================
    # Lookup
    #
    # نبحث في الرقم الموحد داخل السنة المالية المحددة فقط.
    #
    # Prefix search:
    #
    #   78
    #
    # يجد:
    #
    #   7800
    #   784512
    #   789999
    #
    # وهو أسرع وأكثر منطقية من:
    #
    #   %78%
    # ========================================================

    rows = frappe.db.sql(
        """
        SELECT

            g.name
                AS operation_group,

            g.fiscal_year
                AS fiscal_year,

            g.operation_no
                AS operation_no,

            g.operation_no_normalized
                AS operation_no_normalized,

            IFNULL(g.is_incomplete_invoice, 0)
                AS is_incomplete_invoice,

            COUNT(
                DISTINCT o.name
            )
                AS parts_count,

            COUNT(
                DISTINCT d.name
            )
                AS documents_count,

            g.modified
                AS modified

        FROM
            `tabArchive Operation Group` g

        LEFT JOIN
            `tabArchive Operation` o

            ON
                o.operation_group
                =
                g.name
                AND
                o.fiscal_year
                =
                g.fiscal_year

        LEFT JOIN
            `tabArchive Operation Document` d

            ON
                d.operation_group
                =
                g.name

        WHERE

            g.fiscal_year
                = %(fiscal_year)s

            AND
            g.operation_no_normalized
                IS NOT NULL

            AND
            g.operation_no_normalized
                != ''

            AND
            g.operation_no_normalized
                LIKE %(prefix)s

        GROUP BY

            g.name,
            g.fiscal_year,
            g.operation_no,
            g.operation_no_normalized,
            g.is_incomplete_invoice,
            g.modified

        ORDER BY

            CASE
                WHEN
                    g.operation_no_normalized
                    =
                    %(normalized)s
                THEN 0
                ELSE 1
            END,

            g.modified DESC

        LIMIT %(limit)s
        """,

        {
            "fiscal_year":
                target_fy,

            "prefix":
                f"{normalized_query}%",

            "normalized":
                normalized_query,

            "limit":
                limit,
        },

        as_dict=True,
    )


    suggestions = [
        {
            "value":
                row.operation_no,

            "fiscal_year":
                target_fy,

            "operation_group":
                row.operation_group,

            "operation_no_normalized":
                row.operation_no_normalized,

            "is_incomplete_invoice":
                bool(cint(row.is_incomplete_invoice)),

            "parts_count":
                int(
                    row.parts_count
                    or 0
                ),

            "documents_count":
                int(
                    row.documents_count
                    or 0
                ),
        }

        for row
        in rows
    ]


    # ========================================================
    # Exact match
    # ========================================================

    exact_row = next(
        (
            row
            for row
            in rows

            if cstr(
                row.operation_no_normalized
            ).strip()
            ==
            normalized_query
        ),
        None,
    )


    exact = None


    if exact_row:

        # ====================================================
        # Original / parent Part
        #
        # أول جزء في المجموعة هو مصدر تاريخ الطلب
        # لجميع الأجزاء اللاحقة في نفس السنة المالية.
        # ====================================================

        original_parts = frappe.get_all(
            "Archive Operation",

            filters={
                "operation_group":
                    exact_row.operation_group,
                "fiscal_year":
                    target_fy,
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


        original_part = (
            original_parts[0]
            if original_parts
            else None
        )
        documents = frappe.get_all(
            "Archive Operation Document",

            filters={
                "operation_group":
                    exact_row.operation_group,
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
        )

        invoice_count = 0
        previous_notice_count = 0
        for doc_row in documents:
            is_new_inv = bool(cint(doc_row.get("is_new_invoice")))
            norm_role = normalize_shared_document_role(
                doc_row.get("document_role"),
                is_new_invoice=is_new_inv,
            )
            doc_row["is_new_invoice"] = is_new_inv
            doc_row["document_role"] = norm_role
            doc_row["document_role_label"] = get_document_role_label(norm_role)
            if norm_role == DOCUMENT_ROLE_INVOICE:
                invoice_count += 1
            else:
                previous_notice_count += 1

        exact = {
            "exists":
                True,

            "fiscal_year":
                target_fy,

            "value":
                exact_row.operation_no,

            "operation_no":
                exact_row.operation_no,

            "operation_no_normalized":
                exact_row.operation_no_normalized,

            "operation_group":
                exact_row.operation_group,

            "is_incomplete_invoice":
                bool(cint(exact_row.is_incomplete_invoice)),

            "parts_count":
                int(
                    exact_row.parts_count
                    or 0
                ),

            "documents_count":
                len(
                    documents
                ),

            "invoice_documents_count":
                invoice_count,

            "previous_notice_documents_count":
                previous_notice_count,

            "request_date":
                (
                    original_part.request_date
                    if original_part
                    else None
                ),

            "documents":
                documents,
        }


    return {
        "fiscal_year":
            target_fy,

        "query":
            query,

        "normalized_query":
            normalized_query,

        "exact":
            exact,

        "suggestions":
            suggestions,

        "invoice_documents_limit":
            limits["invoice"],

        "previous_notice_documents_limit":
            limits["previous_notice"],

        "max_documents":
            limits["total"],

        "can_manage_attachments":
            can_manage_attachments,
    }