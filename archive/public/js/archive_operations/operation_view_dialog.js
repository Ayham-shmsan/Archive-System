frappe.provide("archive.ui");

archive.ui.OperationViewDialog =
class OperationViewDialog {

	

	constructor(
		operation_name,
		options = {}
	) {
		// ========================================================
		// Operation identity
		// ========================================================

		this.operation_name =
			operation_name;


		this.options =
			options || {};
		this.pending_deleted_attachment_names =
			new Set();

		this.pending_deleted_shared_document_names =
			new Set();

		// ========================================================
		// Backend read model
		//
		// operation:
		//     بيانات الـPart الحالي.
		//
		// group:
		//     Group الحالية + Shared Documents.
		//
		// final_swift:
		//     حالة وعدد Final Swift لهذا الـPart.
		// ========================================================

		this.operation =
			null;

		this.saudi_customer_rate_bounds =
			null;

		this.bank_transfer_rate_bounds =
			null;

		this.sender_account_validation = {
			enabled: false,
		};

		this._saudi_rate_invalid = false;
		this._bank_rate_invalid = false;
		this._sender_account_invalid = false;

		this.group =
			null;

		this.final_swift = {
			final_swift_required:
				false,

			has_final_swift:
				false,

			final_swift_pending:
				false,

			final_swift_count:
				0,

			final_swift_limit:
				10,

			final_swift_remaining:
				10,
		};


		// ========================================================
		// File collections
		//
		// existing_attachments:
		//     Compatibility مع View القديمة فقط.
		//
		// shared_documents:
		//     Group-level.
		//
		// final_swift_files:
		//     Part-level.
		// ========================================================

		this.existing_attachments =
			[];

		this.shared_documents =
			[];

		this.final_swift_files =
			[];
		// ========================================================
		// Pending Shared Documents
		//
		// shared_documents:
		//     المستندات المحفوظة على الـGroup.
		//
		// pending_shared_files:
		//     Browser Files جديدة داخل الـView فقط.
		//     لا ترفع ولا تحفظ حتى الضغط على Save.
		//
		// shared_documents_limit:
		//     حد مستندات الـGroup فقط.
		//     Final Swift لا يدخل في هذا الحد.
		// ========================================================

		this.pending_shared_files =
			[];

		this.reclassified_shared_document_roles =
			new Map();

		this._dragging_shared_item =
			null;

		this.invoice_documents_limit =
			10;

		this.previous_notice_documents_limit =
			10;

		this.shared_documents_limit =
			20;


		// ========================================================
		// Permissions
		// ========================================================

		this.permissions = {
			can_edit:
				false,

			can_change_status:
				false,

			can_manage_attachments:
				false,

			can_attach_final_swift:
				false,

			can_re_extract:
        		false,

			editable_fields:
				[],
		};


		this.editable_fields =
			new Set();


		// ========================================================
		// Form controls
		// ========================================================

		this.controls = {};

		// ========================================================
		// Customer Rate UI state
		//
		// نفس الحالة المستخدمة في Create:
		// - حفظ آخر قيمة سعودية يدوية.
		// - معرفة آخر عملة.
		// - منع recursion أثناء تغيير الوضع.
		// ========================================================

		this.customer_rate_manual_value =
			"";

		this.customer_rate_last_currency =
			"";

		this.updating_customer_rate_mode =
			false;


		// ========================================================
		// Dialog
		// ========================================================

		this.dialog =
			null;

		this.$body =
			null;


		


		// ========================================================
		// Pending re-extraction state
		//
		// هذه الحالة محلية داخل الـDialog فقط.
		//
		// لا يتم تغيير Archive Operation في قاعدة البيانات
		// عند اختيار PDF أو عند تشغيل الـParser.
		//
		// pending_extraction_file:
		//     Browser File الذي اختاره المستخدم.
		//
		// pending_extraction_uploaded:
		//     هوية File المؤقت بعد رفعه إلى Frappe:
		//     {
		//         file_id,
		//         file_url,
		//         file_name
		//     }
		//
		// pending_extracted_data:
		//     البيانات التي رجعها PDF Parser.
		//     تبقى Pending حتى الحفظ الناجح.
		// ========================================================

		this.pending_extraction_file =
			null;

		this.pending_extraction_uploaded =
			null;

		this.pending_extracted_data =
			{};

		this.pending_extraction_original_values =
    		{};
		
		


		// ========================================================
		// Uploaded temporary files
		//
		// جميع File records المؤقتة المرفوعة أثناء عمر
		// الـDialog تحفظ هنا بواسطة upload_file_once().
		// ========================================================

		this.uploaded_files =
			new Map();
		
	}

	
	bind_download_events() {

		this.$body
			.off(
				"click.archive-preview-document",
				[
					".archive-preview-attachment",
					".archive-preview-shared-document",
				].join(", ")
			)
			.on(
				"click.archive-preview-document",
				[
					".archive-preview-attachment",
					".archive-preview-shared-document",
				].join(", "),
				async (event) => {

					event.preventDefault();
					event.stopPropagation();

					const $button =
						$(
							event.currentTarget
						);

					const attachment_name =
						$button.attr(
							"data-attachment-name"
						)
						|| null;

					const shared_document_name =
						$button.attr(
							"data-shared-document-name"
						)
						|| null;

					if (
						!attachment_name
						&&
						!shared_document_name
					) {

						frappe.msgprint({
							title:
								__("تعذر عرض المستند"),

							message:
								__(
									"تعذر تحديد المستند المطلوب."
								),

							indicator:
								"red",
						});

						return;
					}

					await this.preview_operation_document(
						{
							attachment_name:
								attachment_name,

							shared_document_name:
								shared_document_name,
						},

						$button
					);
				}
			);

		this.$body
			.off(
				"click.archive-download-document",
				[
					".archive-download-attachment",
					".archive-download-shared-document",
				].join(", ")
			)
			.on(
				"click.archive-download-document",
				[
					".archive-download-attachment",
					".archive-download-shared-document",
				].join(", "),
				async (event) => {

					event.preventDefault();
					event.stopPropagation();


					const $button =
						$(
							event.currentTarget
						);


					const attachment_name =
						$button.attr(
							"data-attachment-name"
						)
						|| null;


					const shared_document_name =
						$button.attr(
							"data-shared-document-name"
						)
						|| null;


					if (
						!attachment_name
						&&
						!shared_document_name
					) {

						frappe.msgprint({
							title:
								__("تعذر تنزيل المستند"),

							message:
								__(
									"تعذر تحديد المستند المطلوب."
								),

							indicator:
								"red",
						});


						return;
					}


					await this.download_operation_document(
						{
							attachment_name:
								attachment_name,

							shared_document_name:
								shared_document_name,
						},

						$button
					);
				}
			);
	}


	detect_viewer_file_kind(name_or_url) {
		const ext = this.file_extension(
			this.get_file_name(name_or_url)
		);
		if (ext === "PDF") {
			return "pdf";
		}
		if (
			[
				"PNG",
				"JPG",
				"JPEG",
				"WEBP",
				"GIF",
				"BMP",
				"SVG",
				"AVIF",
			].includes(ext)
		) {
			return "image";
		}
		return "other";
	}


	build_operation_stream_url({
		attachment_name = null,
		shared_document_name = null,
		inline = false,
	}) {
		const params = new URLSearchParams({
			operation_name: this.operation_name || "",
			inline: inline ? "1" : "0",
		});
		if (attachment_name) {
			params.set("attachment_name", attachment_name);
		}
		if (shared_document_name) {
			params.set("shared_document_name", shared_document_name);
		}
		return `/api/method/archive.api.operations.stream_operation_attachment?${params.toString()}`;
	}


	collect_previewable_documents() {
		const items = [];
		const seen = new Set();

		const push_attachment = (record) => {
			if (!record || !record.name || !record.file) {
				return;
			}
			if (this.deleted_attachment_names?.has(record.name)) {
				return;
			}
			const key = `att:${record.name}`;
			if (seen.has(key)) {
				return;
			}
			seen.add(key);
			const file_name =
				record.file_name || this.get_file_name(record.file);
			items.push({
				key,
				attachment_name: record.name,
				shared_document_name: null,
				file_name,
				file_url: record.file,
				open_url: this.build_operation_stream_url({
					attachment_name: record.name,
					inline: true,
				}),
				download_url: this.build_operation_stream_url({
					attachment_name: record.name,
					inline: false,
				}),
				file_kind: this.detect_viewer_file_kind(
					file_name || record.file
				),
			});
		};

		const extraction_attachment =
			this.get_persisted_extraction_attachment?.() || null;
		if (extraction_attachment) {
			push_attachment(extraction_attachment);
		}

		for (const doc of this.shared_documents || []) {
			if (!doc || !doc.name || !doc.file) {
				continue;
			}
			if (this.deleted_shared_document_names?.has(doc.name)) {
				continue;
			}
			const key = `shared:${doc.name}`;
			if (seen.has(key)) {
				continue;
			}
			seen.add(key);
			const file_name =
				doc.file_name || this.get_file_name(doc.file);
			items.push({
				key,
				attachment_name: null,
				shared_document_name: doc.name,
				file_name,
				file_url: doc.file,
				open_url: this.build_operation_stream_url({
					shared_document_name: doc.name,
					inline: true,
				}),
				download_url: this.build_operation_stream_url({
					shared_document_name: doc.name,
					inline: false,
				}),
				file_kind: this.detect_viewer_file_kind(
					file_name || doc.file
				),
			});
		}

		for (const file of this.final_swift_files || []) {
			push_attachment(file);
		}

		for (const att of this.existing_attachments || []) {
			push_attachment(att);
		}

		return items;
	}


	async ensure_file_viewer() {
		if (!window.ArchivePendingAttachmentFileViewer) {
			await new Promise((resolve) => {
				frappe.require(
					[
						"/assets/archive/js/archive_pending_operations/pending_attachment_manager.js",
						"/assets/archive/css/archive_pending_operations/pending_attachment_manager.css",
					],
					() => resolve()
				);
			});
		}
		if (!this.file_viewer && window.ArchivePendingAttachmentFileViewer) {
			this.file_viewer = new window.ArchivePendingAttachmentFileViewer();
		}
		return this.file_viewer;
	}


	async preview_operation_document(
		{
			attachment_name = null,
			shared_document_name = null,
		},
		$button
	) {
		if (
			!attachment_name
			&&
			!shared_document_name
		) {
			return;
		}

		const original_html =
			$button.html();

		$button
			.prop(
				"disabled",
				true
			)
			.html(`
				<i
					class="
						fa
						fa-spinner
						fa-spin
					"
				></i>

				جاري الفتح...
			`);

		try {
			const response =
				await frappe.call({
					method:
						"archive.api.operations.register_attachment_view",

					type:
						"POST",

					args: {
						operation_name:
							this.operation_name,

						attachment_name:
							attachment_name,

						shared_document_name:
							shared_document_name,
					},
				});

			const result =
				response.message
				|| {};

			if (!result.open_url && !result.file_url) {
				frappe.throw(
					"تعذر العثور على رابط الملف."
				);
			}

			const viewer = await this.ensure_file_viewer();
			if (!viewer) {
				frappe.throw(
					"تعذر تهيئة عارض المرفقات."
				);
			}

			const target_key = attachment_name
				? `att:${attachment_name}`
				: `shared:${shared_document_name}`;

			const items = this.collect_previewable_documents();
			let start_index = items.findIndex(
				(item) => item.key === target_key
			);

			const resolved_item = {
				key: target_key,
				attachment_name: result.attachment_name || attachment_name,
				shared_document_name:
					result.shared_document_name || shared_document_name,
				file_name:
					result.file_name
					|| this.get_file_name(result.file_url || ""),
				file_url: result.file_url,
				open_url: result.open_url || result.file_url,
				download_url: result.download_url || result.file_url,
				file_kind:
					result.file_kind
					|| this.detect_viewer_file_kind(
						result.file_name || result.file_url || ""
					),
			};

			if (start_index === -1) {
				items.push(resolved_item);
				start_index = items.length - 1;
			} else {
				items[start_index] = resolved_item;
			}

			viewer.open(items, start_index, {
				onNavigate: (navigated_item) => {
					if (!navigated_item) {
						return;
					}
					frappe.call({
						method:
							"archive.api.operations.register_attachment_view",
						type: "POST",
						args: {
							operation_name: this.operation_name,
							attachment_name:
								navigated_item.attachment_name || null,
							shared_document_name:
								navigated_item.shared_document_name || null,
						},
					});
				},
			});
		} finally {
			$button
				.prop(
					"disabled",
					false
				)
				.html(
					original_html
				);
		}
	}


	async download_operation_document(
		{
			attachment_name = null,
			shared_document_name = null,
		},
		$button
	) {

		if (
			!attachment_name
			&&
			!shared_document_name
		) {
			return;
		}


		const original_html =
			$button.html();


		$button
			.prop(
				"disabled",
				true
			)
			.html(`
				<i
					class="
						fa
						fa-spinner
						fa-spin
					"
				></i>

				جاري التنزيل...
			`);


		try {

			const response =
				await frappe.call({
					method:
						"archive.api.operations.register_attachment_download",

					type:
						"POST",

					args: {
						operation_name:
							this.operation_name,

						attachment_name:
							attachment_name,

						shared_document_name:
							shared_document_name,
					},
				});


			const result =
				response.message
				|| {};


			if (!result.download_url && !result.file_url) {

				frappe.throw(
					"تعذر العثور على رابط الملف."
				);
			}


			const link =
				document.createElement(
					"a"
				);


			link.href =
				result.download_url
				|| result.file_url;


			link.download =
				result.file_name
				|| "";


			link.style.display =
				"none";


			document.body.appendChild(
				link
			);


			link.click();


			link.remove();

		}

		finally {

			$button
				.prop(
					"disabled",
					false
				)
				.html(
					original_html
				);
		}
	}


	file_key(file) {
		const raw = file && file.file ? file.file : file;
		if (!raw) {
			return "";
		}
		return [
			raw.name,
			raw.size,
			raw.lastModified,
		].join("::");
	}


	add_new_attachments(files) {
		for (const file of files) {

			const key =
				this.file_key(file);

			const exists =
				this.new_attachments.some(
					(item) =>
						this.file_key(item)
						=== key
				);

			if (!exists) {
				this.new_attachments.push(
					file
				);
			}
		}

		this.render_attachments();
	}


	remove_new_attachment(index) {
		this.new_attachments.splice(
			index,
			1
		);

		this.render_attachments();
	}


	mark_existing_attachment_deleted(
		attachment
	) {
		if (
			attachment
				.is_extraction_source
		) {
			frappe.msgprint({
				title:
					__("لا يمكن حذف المرفق"),

				message:
					__(
						"مستند استخراج البيانات محمي ولا يمكن حذفه."
					),

				indicator:
					"orange",
			});

			return;
		}


		this.deleted_attachment_names.add(
			attachment.name
		);

		this.render_attachments();
	}


	restore_existing_attachment(
		attachment_name
	) {
		this.deleted_attachment_names.delete(
			attachment_name
		);

		this.render_attachments();
	}


	async show() {
		try {
			await this.load_operation();

			this.make_dialog();
			this.render();

			this.dialog.show();

		} catch (error) {
			console.error(
				"Operation view failed:",
				error
			);

			frappe.msgprint({
				title:
					__("تعذر عرض العملية"),

				message:
					error?.message ||
					__(
						"حدث خطأ أثناء تحميل بيانات العملية."
					),

				indicator:
					"red",
			});
		}
	}


	

	async load_operation() {

		// ========================================================
		// Load View Read Model
		// ========================================================

		const response =
			await frappe.call({
				method:
					"archive.api.operations.get_operation_for_view",

				type:
					"GET",

				args: {
					operation_name:
						this.operation_name,
				},
			});


		const result =
			response.message || {};


		// ========================================================
		// Validate response
		// ========================================================

		if (
			!result.operation
			||
			!result.operation.name
		) {

			throw new Error(
				"لم يتم العثور على العملية."
			);
		}


		if (
			!result.group
			||
			!result.group.name
		) {

			throw new Error(
				"تعذر تحميل مجموعة العملية."
			);
		}


		// ========================================================
		// Current Archive Operation / Part
		// ========================================================

		this.operation =
			result.operation;

		this.saudi_customer_rate_bounds =
			result.saudi_customer_rate_bounds || null;

		this.bank_transfer_rate_bounds =
			result.bank_transfer_rate_bounds || null;

		this.sender_account_validation =
			result.sender_account_validation || { enabled: false };


		// ========================================================
		// Current Group
		//
		// تحتوي:
		// - name
		// - operation_no
		// - operation_no_normalized
		// - parts_count
		// - shared_documents
		// - shared_documents_count
		// - shared_documents_limit
		// ========================================================

		this.group =
			result.group;

		this.operation.is_incomplete_invoice =
			Boolean(
				this.group?.is_incomplete_invoice
				|| this.operation?.is_incomplete_invoice
			)
				? 1
				: 0;


		// ========================================================
		// Group Shared Documents
		//
		// هذه القائمة لا تحتوي:
		// - Extraction
		// - Final Swift
		// ========================================================

		this.shared_documents =
			Array.from(
				this.group
					.shared_documents
				|| []
			);

		this.invoice_documents_limit =
			Number(
				this.group
					.invoice_documents_limit
				|| 10
			);

		this.previous_notice_documents_limit =
			Number(
				this.group
					.previous_notice_documents_limit
				|| 10
			);

		this.shared_documents_limit =
			Number(
				this.group
					.shared_documents_limit
				|| (
					this.invoice_documents_limit
					+ this.previous_notice_documents_limit
				)
			);

		this.pending_shared_files =
    		[];

		this.deleted_shared_document_names =
    		new Set();

		this.reclassified_shared_document_roles =
			new Map();

		this._dragging_shared_item =
			null;

		// ========================================================
		// Final Swift files
		//
		// خاصة بالـPart الحالي فقط.
		// لا تدخل في Shared Documents count.
		// ========================================================

		this.final_swift_files =
			Array.from(
				this.operation
					.final_swift_files
				|| []
			);


		// ========================================================
		// Final Swift business state
		// ========================================================

		this.final_swift =
			result.final_swift
			|| {
				final_swift_required:
					false,

				has_final_swift:
					false,

				final_swift_pending:
					false,

				final_swift_count:
					this.final_swift_files.length,

				final_swift_limit:
					10,

				final_swift_remaining:
					Math.max(
						10
						-
						this.final_swift_files.length,
						0
					),
			};


		// ========================================================
		// Legacy attachment collection
		//
		// نبقيها حالياً لأن render_extraction_file()
		// وقسم المرفقات القديم ما زالا يستخدمانها.
		//
		// سيتم التخلص من اعتماد الواجهة عليها
		// في الخطوة التالية.
		// ========================================================

		this.existing_attachments =
			Array.from(
				this.operation
					.attachments
				|| []
			);


		// ========================================================
		// Reset unsaved local state
		//
		// عند تحميل العملية نبدأ دائماً من Snapshot محفوظ.
		//
		// لا توجد إعادة استخراج Pending بعد.
		// ========================================================

		this.new_attachments =
			[];

		this.deleted_attachment_names =
			new Set();


		this.pending_extraction_file =
			null;

		this.pending_extraction_uploaded =
			null;

		this.pending_extracted_data =
			{};

		this.pending_extraction_original_values =
    		{};


		// ========================================================
		// Permissions
		// ========================================================

		this.permissions =
			result.permissions
			|| {
				can_edit:
					false,

				can_change_status:
					false,

				can_manage_attachments:
					false,

				can_preview_attachments:
					false,

				can_attach_final_swift:
					false,

				can_attach_incomplete_invoice:
					false,

				can_re_extract:
            		false,

				editable_fields:
					[],
			};


		// ========================================================
		// Editable fields
		// ========================================================

		this.editable_fields =
			new Set(
				this.permissions
					.editable_fields
				|| []
			);
	}


	async handle_dialog_hide() {

		try {

			// ====================================================
			// Restore unsaved re-extraction Preview
			// ====================================================

			if (
				this.pending_extraction_file
				||
				this.pending_extraction_uploaded
			) {

				await this
					.restore_pending_extraction_values();
			}


			// ====================================================
			// Cleanup every temporary upload still owned
			// by this Dialog.
			//
			// الملفات التي أصبحت مرتبطة فعلاً بمستند
			// لن يحذفها Backend cleanup.
			// ====================================================

			const uploaded =
				Array.from(
					this.uploaded_files.values()
				);


			if (
				uploaded.length
			) {

				await this.cleanup_uploaded_files(
					uploaded
				);
			}

		}

		catch (error) {

			console.error(
				"Operation dialog close cleanup failed:",
				error
			);

		}

		finally {

			if (this.file_viewer) {
				this.file_viewer.close();
			}

			this.uploaded_files.clear();


			// ====================================================
			// Shared Documents local state
			// ====================================================

			this.pending_shared_files =
				[];
			
			if (
				this.deleted_shared_document_names
			) {
				this.deleted_shared_document_names.clear();
			}

			if (
				this.reclassified_shared_document_roles
			) {
				this.reclassified_shared_document_roles.clear();
			}

			this._dragging_shared_item =
				null;


			// ====================================================
			// Re-extraction local state
			// ====================================================

			this.pending_extraction_file =
				null;

			this.pending_extraction_uploaded =
				null;

			this.pending_extracted_data =
				{};

			this.pending_extraction_original_values =
				{};
		}
	}

	

	make_dialog() {

		const can_save =
			Boolean(
				this.permissions.can_edit
				||
				this.permissions
					.can_manage_attachments
				||
				this.permissions
					.can_re_extract
			);


		const options = {
			title:
				`العملية ${this.operation.name}`,

			size:
				"extra-large",

			fields: [
				{
					fieldtype:
						"HTML",

					fieldname:
						"operation_body",
				},
			],


			// ====================================================
			// Close cleanup
			//
			// عند نجاح Save سنصفر Pending state
			// قبل hide، لذلك لن يحذف الملف الجديد المرتبط.
			//
			// عند الإغلاق بدون Save:
			// يتم تنظيف File المؤقت.
			// ====================================================

			onhide:
				() => {

					this.handle_dialog_hide();
				},


			secondary_action_label:
				__("إغلاق"),

			secondary_action:
				() =>
					this.dialog.hide(),
		};


		if (can_save) {

			options.primary_action_label =
				__("حفظ التعديلات");

			options.primary_action =
				() => this.save();
		}


		this.dialog =
			new frappe.ui.Dialog(
				options
			);


		this.dialog
			.$wrapper
			.addClass(
				"archive-operation-dialog"
			);
	}
	

	render() {
		this.$body =
			this.dialog
				.fields_dict
				.operation_body
				.$wrapper;

		const has_extraction_source =
			this.has_persisted_extraction_source();


		const can_select_extraction =
			this.can_select_extraction_file();


		const extraction_action_title =
			has_extraction_source
				? "إعادة استخراج البيانات"
				: "إرفاق ملف استخراج";


		const extraction_action_help =
			has_extraction_source
				? `
					اسحب ملف PDF جديد هنا
					أو اضغط لاختيار الملف
				`
				: `
					اسحب ملف PDF هنا
					أو اضغط لاختيار الملف.
					سيتم حفظه كمصدر استخراج
					دون استخراج البيانات.
				`;
		this.$body.html(`
			<div
				class="archive-operation-form"
				dir="rtl"
			>

				<!-- =============================================
					Extraction
					============================================== -->

				<section class="archive-form-section">

					<div class="archive-section-header">

						<div>
							<h3>
								استخراج البيانات من المستند
							</h3>

							<p>
								المستند المستخدم كمصدر لاستخراج بيانات العملية
							</p>
						</div>

						<span
							class="archive-operation-status ${this.get_status_class(this.operation?.status)}"
							data-role="operation-header-status-badge"
							${String(this.operation?.status || "").trim() ? "" : "hidden"}
						>
							<span class="archive-status-indicator-dot" aria-hidden="true"></span>
							<span class="archive-status-indicator-text">${this.escape_value(
								this.operation?.status
							)}</span>
						</span>

					</div>


					<div class="archive-extraction-layout">

						<!-- =====================================
							Current persisted extraction
							===================================== -->

						<div
							class="
								archive-extraction-file
								archive-view-extraction-file
							"
						>
						</div>


						<!-- =====================================
							Pending re-extraction
							===================================== -->

						${
							can_select_extraction
								? `
									<div
										class="
											archive-extraction-dropzone
											archive-re-extraction-dropzone
										"
									>

										<input
											type="file"
											class="archive-re-extraction-input"
											accept="
												application/pdf,
												.pdf
											"
											hidden
										>


										<div class="archive-upload-icon">
											↑
										</div>


										<div>

											<div class="archive-upload-title">
												${extraction_action_title}
											</div>

											<div class="archive-upload-help">
												${extraction_action_help}
											</div>

										</div>

									</div>


									<div
										class="
											archive-extraction-file
											archive-pending-extraction-file
										"
									>
									</div>
								`
								: ""
						}

					</div>

				</section>


				<!-- =============================================
					Operation identity + Group documents
					============================================= -->

				<section class="archive-form-section">

					<div class="archive-section-header">

						<div>
							<h3>
								تعريف العملية والمستندات المشتركة
							</h3>

							<p>
								رقم العملية والمستندات التابعة للعملية الأصلية
							</p>
						</div>

					</div>


					<div class="archive-operation-identity-layout">

						<!-- =====================================
							Operation number / Group
							===================================== -->

						<div
							class="
								archive-operation-identity-panel
							"
						>

							<div
								class="
									archive-operation-number-fields
								"
							>
							</div>


							<!--
								نبقي container الاقتراحات موجوداً
								لأن تغيير رقم العملية سيستخدمه
								لاحقاً في Workflow مستقل.
							-->
							<div
								class="
									archive-operation-number-suggestions
								"
								style="display:none;"
							>
							</div>


							<div
								class="
									archive-operation-context-info
								"
							>
								<div>
									المجموعة:
									<strong>
										${this.escape_value(
											this.group?.name
										)}
									</strong>
								</div>

								<div>
									عدد الأجزاء:
									<strong>
										${Number(
											this.group
												?.parts_count
											|| 0
										)}
									</strong>
								</div>
							</div>

						</div>


						<!-- =====================================
							Shared Documents + Final Swift
							===================================== -->

						<div
								class="
									archive-shared-documents-panel
								"
							>

								<div
									class="
										archive-shared-documents-header
									"
								>

									<div>

										<div
											class="
												archive-shared-documents-title
											"
										>
											مستندات العملية
										</div>

										<div
											class="
												archive-shared-documents-help
											"
										>
											${
												this.permissions.can_manage_attachments
													? "أرفق «فاتورة العملية» أو «إشعار سابق للعملية»، أو اسحب الملفات بين الخانتين لتعديل تصنيفها قبل الحفظ"
													: "فاتورة العملية، الإشعار السابق للعملية، والسويفت النهائي"
											}
										</div>

									</div>


									<div
										class="archive-shared-documents-header-actions"
										style="display:flex; align-items:center; gap:8px;"
									>
										${
											this.group?.is_incomplete_invoice
											&& this.permissions?.can_attach_incomplete_invoice
												? `
													<button
														type="button"
														class="btn btn-primary btn-sm archive-attach-incomplete-invoice-btn"
													>
														إرفاق الفاتورة الجديدة
													</button>
												`
												: ""
										}
										<div
											class="
												archive-shared-documents-counter
											"
											dir="ltr"
										>
											0 / 20
										</div>
									</div>

								</div>

								<div class="archive-doc-buckets-grid">
									${this.render_shared_bucket_shell_html(
										"invoice",
										"فاتورة العملية",
										"الفاتورة الأساسية والفواتير الجديدة"
									)}
									${this.render_shared_bucket_shell_html(
										"previous_notice",
										"إشعار سابق للعملية",
										"الإشعارات السابقة والمستندات الملحقة"
									)}
								</div>

								<div class="archive-final-swift-strip" hidden>
									<div class="archive-final-swift-strip-title">
										<span>السويفت النهائي</span>
										<span style="font-weight:500;color:#64748b;">· خاص بهذا الجزء</span>
									</div>
									<div class="archive-final-swift-strip-list"></div>
								</div>

							</div>

					</div>

				</section>


				<!-- =============================================
					Main Data
					============================================= -->

				<section class="archive-form-section">

					<div class="archive-section-header">

						<div>
							<h3>
								بيانات العملية
							</h3>

							<p>
								بيانات العملية الأساسية
							</p>
						</div>


						<span
							class="archive-status-badge"
						>
							${this.escape_value(
								this.operation.status
							)}
						</span>

					</div>


					<div
						class="
							archive-fields-grid
							archive-main-fields
						"
					>
					</div>

				</section>


				<!-- =============================================
					Beneficiary
					============================================= -->

				<section class="archive-form-section">

					<div class="archive-section-header">

						<div>
							<h3>
								بيانات المستفيد
							</h3>

							<p>
								بيانات المستفيد والحساب والبنك
							</p>
						</div>

					</div>


					<div
						class="
							archive-fields-grid
							archive-beneficiary-fields
						"
					>
					</div>

				</section>


				<!-- =============================================
					Sender / Transfer
					============================================= -->

				<section class="archive-form-section">

					<div class="archive-section-header">

						<div>
							<h3>
								بيانات التحويل والمرسل
							</h3>

							<p>
								بيانات الحساب والتواريخ والمرجع
							</p>
						</div>

					</div>


					<div
						class="
							archive-fields-grid
							archive-sender-fields
						"
					>
					</div>

				</section>


				<!-- =============================================
					Status Information
					============================================= -->

				<section class="archive-form-section archive-status-info-section">

					<div class="archive-section-header">

						<div>
							<h3>
								معلومات الحالة
							</h3>

							<p>
								الحالة الحالية للعملية وتاريخ سريانها وملاحظة تغيير الحالة
							</p>
						</div>

					</div>

					<div
						class="
							archive-fields-grid
							archive-status-info-grid
						"
					>
					</div>

				</section>

			</div>
		`);



		// ========================================================
		// Controls
		// ========================================================

		this.make_controls();
		this.render_status_info_section();

		archive?.operations?.bind_swift_country_autofill?.(
			this.controls?.swift_code,
			this.controls?.country
		);


		// ========================================================
		// Download events
		//
		// مسؤول فقط عن تنزيل:
		// - Extraction Source
		// - Final Swift
		//
		// لا يحتوي أي منطق لإضافة/حذف المرفقات.
		// ========================================================

		this.bind_download_events();


		// ========================================================
		// Render persisted files
		// ========================================================

		this.render_extraction_file();


		if (
			this.can_select_extraction_file()
		) {
			this.bind_re_extraction_events();

			this.render_pending_extraction_file();
		}


		// this.render_operation_documents();
		if (
			this.permissions
				.can_manage_attachments
		) {

			this.bind_shared_document_events();
		}


		this.render_operation_documents();
		this.bind_incomplete_invoice_events();
	}

	bind_incomplete_invoice_events() {
		this.$body
			.find(".archive-attach-incomplete-invoice-btn")
			.off("click.archiveIncompleteInvoice")
			.on("click.archiveIncompleteInvoice", () => {
				const dialog = new archive.ui.FinalSwiftDialog(
					this.operation.name,
					{
						mode: "incomplete_invoice",
						current_count: this.get_bucket_effective_count("invoice"),
						max_files: this.invoice_documents_limit,
						on_saved: async () => {
							await this.load_operation();
							this.render();
							if (typeof this.options.on_saved === "function") {
								await this.options.on_saved(this.operation);
							}
						},
					}
				);
				dialog.show();
			});
	}


	
	make_controls() {

		/*
		* ====================================================
		* تعريف العملية
		*
		* operation_no يظهر مثل Create،
		* لكنه غير قابل للتعديل حالياً.
		* ====================================================
		*/

		this.make_group_controls(
			".archive-operation-number-fields",
			[
				{
					fieldname:
						"fiscal_year",

					label:
						"السنة المالية",

					fieldtype:
						"Data",

					force_read_only:
						true,
				},

				{
					fieldname:
						"fiscal_display_no",

					label:
						"الترقيم السنوي",

					fieldtype:
						"Data",

					force_read_only:
						true,
				},

				{
					fieldname:
						"operation_no",

					label:
						"رقم العملية",

					fieldtype:
						"Data",

					reqd:
						1,
				},

				{
					fieldname:
						"is_incomplete_invoice",

					label:
						"فاتورة غير مكتملة",

					fieldtype:
						"Check",
				},

				{
					fieldname:
						"final_swift_required",

					label:
						"لا يحتاج سويفت نهائي",

					fieldtype:
						"Check",

					default:
						0,
				},
			]
		);


		/*
		* ====================================================
		* بيانات العملية
		* ====================================================
		*/

		this.make_group_controls(
			".archive-main-fields",
			[
				{
					fieldname:
						"customer",

					label:
						"اسم العميل",

					fieldtype:
						"Link",

					options:
						"Archive Customer",

					reqd:
						1,
				},

				{
					fieldname:
						"amount",

					label:
						"المبلغ",

					fieldtype:
						"Currency",

					reqd:
						1,
				},

				{
					fieldname:
						"currency",

					label:
						"العملة",

					fieldtype:
						"Link",

					options:
						"Currency",

					reqd:
						1,
				},

				{
					fieldname:
						"customer_rate_currency",

					label:
						"عملة سعر العميل",

					fieldtype:
						"Select",

					options:
						"\nدولار\nسعودي",

					reqd:
						1,
				},
				{
					fieldname:
						"customer_rate_type",

					label:
						"نوع العمولة",

					fieldtype:
						"Select",

					options:
						"\nله\nعليه\nبدون\nبدل حوالة مرتجعة\n",

					
				},
				{
					fieldname:
						"customer_rate_amount",

					label:
						"مبلغ التسعير",

					fieldtype:
						"Float",

					precision:
						6,
				},
				{
					fieldname: "customer_rate",
					label: "سعر العميل",
					fieldtype:
					    "Data",
					reqd:
						1,
				},

				{
					fieldname:
						"from_account",

					label:
						"عن طريق",

					fieldtype:
						"Link",

					options:
						"Archive Account",

					reqd:
						1,
				},

				{
					fieldname:
						"request_date",

					label:
						"تاريخ الطلب",

					fieldtype:
						"Date",

					reqd:
						1,
				},

				{
					fieldname:
						"user_notes",

					label:
						"ملاحظات العميل ",

					fieldtype:
						"Data",
				},

				/*
				* الحالة تعرض هنا للقراءة فقط.
				* تغيير الحالة يبقى من زر الإجراءات.
				*/
				{
					fieldname:
						"status",

					label:
						"الحالة",

					fieldtype:
						"Data",

					force_read_only:
						true,
				},

				
			]
		);


		/*
		* ====================================================
		* بيانات المستفيد
		* ====================================================
		*/

		this.make_group_controls(
			".archive-beneficiary-fields",
			[
				{
					fieldname:
						"beneficiary_name",

					label:
						"اسم المستفيد",

					fieldtype:
						"Data",

					reqd:
						1,
				},

				{
					fieldname:
						"beneficiary_account",

					label:
						"رقم حساب المستفيد",

					fieldtype:
						"Data",

					reqd:
						1,
				},

				{
					fieldname:
						"beneficiary_bank",

					label:
						"اسم بنك المستفيد",

					fieldtype:
						"Data",

					reqd:
						1,
				},

				{
					fieldname:
						"swift_code",

					label:
						__("رمز السويفت"),

					fieldtype:
						"Autocomplete",

					placeholder:
						__(
							"اكتب رمز السويفت أو اختر من الاقتراحات"
						),

					ignore_validation:
						true,

					max_items:
						10,

					get_query:
						() => ({
							query:
								"archive.api.lookups.search_swift_codes",

							params: {
								limit:
									10,
							},
						}),

					reqd:
						1,
				},

				{
					fieldname:
						"country",

					label:
						"الجهة (الدولة)",

					fieldtype:
						"Link",

					options:
						"Country",

					force_read_only:
						true,

					reqd:
						1,
				},
			]
		);


		/*
		* ====================================================
		* بيانات التحويل والمرسل
		* ====================================================
		*/

		this.make_group_controls(
			".archive-sender-fields",
			[
				{
					fieldname:
						"sender_name",

					label:
						"اسم المرسل",

					fieldtype:
						"Data",

					reqd:
						1,
				},

				{
					fieldname:
						"sender_account",

					label:
						"رقم حساب المرسل",

					fieldtype:
						"Data",

					reqd:
						1,
				},

				{
					fieldname:
						"execution_datetime",

					label:
						"تاريخ تنفيذ العملية",

					fieldtype:
						"Datetime",

					reqd:
						1,
				},

				{
					fieldname:
						"transferring_bank",

					label:
						"اسم البنك المحول",

					fieldtype:
						"Link",

					options:
						"Archive Bank",

					reqd:
						1,
				},

				{
					fieldname:
						"reference_no",

					label:
						"رقم المرجع",

					fieldtype:
						"Data",

					reqd:
						1,
				},

				{
					fieldname:
						"bank_transfer_rate",

					label:
						"سعر البنك المحول",

					fieldtype:
						"Float",

					precision:
						6,

					reqd:
						1,
				},

				{
					fieldname:
						"notes",

					label:
						"ملاحظات المرسل",

					fieldtype:
						"Data",
				},
			]
		);

		if (this.controls.customer_rate_amount) {
			this.make_control(
				this.controls.customer_rate_amount.$wrapper.parent(),
				{
					fieldname: "replacement_note",
					label: "ملاحظة البدل",
					fieldtype: "Data",
				}
			);
			this.controls.replacement_note?.$wrapper.hide();
		}


		/*
		* ====================================================
		* Customer Rate mode
		*
		* يجب تنفيذها بعد إنشاء controls الثلاثة:
		*
		* customer_rate
		* customer_rate_type
		* customer_rate_currency
		* ====================================================
		*/

		this.bind_customer_rate_mode();
	}


	format_status_effective_date_ddmmyyyy(value) {
		if (!value) {
			return "—";
		}
		const m = String(value).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
		if (m) {
			return `${m[3]}-${m[2]}-${m[1]}`;
		}
		const m2 = String(value).trim().match(/^(\d{2})-(\d{2})-(\d{4})/);
		if (m2) {
			return `${m2[1]}-${m2[2]}-${m2[3]}`;
		}
		return frappe.utils.escape_html(String(value).trim());
	}


	get_latest_status_change_remark() {
		const op = this.operation || {};
		const current_status = String(op.status || "").trim();
		const history = Array.isArray(op.status_history) ? op.status_history : [];
		if (!history.length) {
			return "—";
		}
		let matched = null;
		for (let i = history.length - 1; i >= 0; i--) {
			const row = history[i];
			if (row && String(row.to_status || "").trim() === current_status) {
				matched = row;
				break;
			}
		}
		if (!matched) {
			matched = history[history.length - 1];
		}
		const remark = String(matched?.remarks || "").trim();
		return remark || "—";
	}


	get_status_class(status) {
		const clean = String(status || "").trim();
		const classes = {
			"غير مؤكدة": "status-unconfirmed",
			"مؤكدة": "status-confirmed",
			"مرتجعة": "status-returned",
			"محضورة": "status-held",
			"معلقة": "status-pending",
		};
		return classes[clean] || "";
	}


	render_header_status_badge() {
		if (!this.$body) {
			return;
		}
		const $badge = this.$body.find('[data-role="operation-header-status-badge"]');
		if (!$badge.length) {
			return;
		}
		const clean_status = String(this.operation?.status || "").trim();
		const status_cls = this.get_status_class(clean_status);
		$badge
			.attr(
				"class",
				`archive-operation-status${status_cls ? ` ${status_cls}` : ""}`
			)
			.prop("hidden", !clean_status);
		const $text = $badge.find(".archive-status-indicator-text");
		if ($text.length) {
			$text.text(clean_status);
		} else {
			$badge.html(
				`<span class="archive-status-indicator-dot" aria-hidden="true"></span><span class="archive-status-indicator-text">${frappe.utils.escape_html(clean_status)}</span>`
			);
		}
	}


	render_status_info_section() {
		this.render_header_status_badge();
		if (!this.$body) {
			return;
		}
		const $grid = this.$body.find(".archive-status-info-grid");
		if (!$grid.length) {
			return;
		}
		const op = this.operation || {};
		const status_val = String(op.status || "").trim() || "—";
		const date_val = this.format_status_effective_date_ddmmyyyy(
			op.status_effective_datetime
		);
		const remark_val = this.get_latest_status_change_remark();

		$grid.html(`
			<div class="archive-field-slot">
				<div class="frappe-control" data-fieldname="status_display">
					<div class="form-group">
						<div class="clearfix">
							<label class="control-label">الحالة</label>
						</div>
						<div class="control-input-wrapper">
							<div class="control-value like-disabled-input">${frappe.utils.escape_html(status_val)}</div>
						</div>
					</div>
				</div>
			</div>

			<div class="archive-field-slot">
				<div class="frappe-control" data-fieldname="status_effective_datetime_display">
					<div class="form-group">
						<div class="clearfix">
							<label class="control-label">تاريخ الحالة</label>
						</div>
						<div class="control-input-wrapper">
							<div class="control-value like-disabled-input"><span dir="ltr">${date_val}</span></div>
						</div>
					</div>
				</div>
			</div>

			<div class="archive-field-slot archive-status-remark-slot">
				<div class="frappe-control" data-fieldname="status_change_remark_display">
					<div class="form-group">
						<div class="clearfix">
							<label class="control-label">ملاحظة تغيير الحالة</label>
						</div>
						<div class="control-input-wrapper">
							<div class="control-value like-disabled-input archive-status-remark-value" dir="rtl">${frappe.utils.escape_html(remark_val)}</div>
						</div>
					</div>
				</div>
			</div>
		`);
	}


	make_group_controls(
		selector,
		definitions
	) {
		const $parent =
			this.$body.find(
				selector
			);

		definitions.forEach(
			(df) => {

				const $slot =
					$(
						'<div class="archive-field-slot"></div>'
					);

				$parent.append(
					$slot
				);

				this.make_control(
					$slot,
					df
				);
			}
		);
	}


	can_mark_incomplete_invoice() {
		const is_currently_incomplete = Boolean(
			this.group?.is_incomplete_invoice
			|| this.operation?.is_incomplete_invoice
		);
		const is_completed = Boolean(
			this.group?.is_invoice_completed
			|| (this.shared_documents || []).some(
				(doc) => Boolean(doc?.is_new_invoice)
			)
		);
		return (
			Boolean(
				this.permissions?.can_edit_manual_fields
				?? this.permissions?.can_edit
			)
			&& !is_currently_incomplete
			&& !is_completed
		);
	}


	make_control(
		$parent,
		df
	) {
		
		const operation_number_editable =
			df.fieldname === "operation_no"
			&&
			Boolean(
				this.permissions?.can_edit_manual_fields
				?? this.permissions?.can_edit
			)
			&&
			!Boolean(
				this.operation
					?.is_blocked_operation
			);

		const incomplete_invoice_editable =
			df.fieldname === "is_incomplete_invoice"
			&& this.can_mark_incomplete_invoice();


		const editable =
			!df.force_read_only
			&&
			(
				this.editable_fields.has(
					df.fieldname
				)
				||
				operation_number_editable
				||
				incomplete_invoice_editable
			);

		const control_df = {
			...df,

			read_only:
				editable
					? 0
					: 1,
		};

		delete control_df
			.force_read_only;


		const control =
			frappe.ui.form.make_control({
				parent:
					$parent,

				df:
					control_df,

				render_input:
					true,
			});

		control.refresh();


		const raw_value =
			this.operation[
				df.fieldname
			];

		const value =
			df.fieldname === "final_swift_required"
				? (
					raw_value === undefined || raw_value === null || raw_value === ""
						? 0
						: (Number(raw_value) ? 0 : 1)
				)
				: raw_value;


		if (
			value !== undefined &&
			value !== null
		) {
			Promise.resolve(
				control.set_value(value)
			).then(() => {
				if (control_df.fieldtype === "Check") {
					const should_disable = Boolean(control_df.read_only);
					control.$input?.prop("disabled", should_disable);
					control.$wrapper
						?.find("input[type='checkbox']")
						.prop("disabled", should_disable);
				}
			});
		}

		if (
			control_df.fieldtype === "Check"
		) {
			const should_disable = Boolean(control_df.read_only);
			control.$input?.prop("disabled", should_disable);
			control.$wrapper
				?.find("input[type='checkbox']")
				.prop("disabled", should_disable);
		}


		this.controls[
			df.fieldname
		] = control;

		return control;
	}

	
		 format_customer_rate_amount(
			value
		) {

			const amount =
				Number(
					value
				);


			if (
				!Number.isFinite(
					amount
				)
				||
				amount <= 0
			) {
				return "";
			}


			return amount
				.toFixed(6)
				.replace(
					/0+$/,
					""
				)
				.replace(
					/\.$/,
					""
				);
		}


		get_dollar_customer_rate_value(
			rate_type,
			rate_amount = null
		) {

			if (
				rate_type
				===
				"بدون"
			) {
				return "بدون عمولة";
			}
			if (
				rate_type
				===
				"بدل حوالة مرتجعة"
			) {
				return "بدل حوالة مرتجعة";
			}


			if (
				![
					"له",
					"عليه",
				].includes(
					rate_type
				)
			) {
				return "";
			}


			const amount =
				this.format_customer_rate_amount(
					rate_amount
				);


			if (!amount) {
				return "";
			}


			return `${rate_type} ${amount} $ بالألف`;
		}


		is_automatic_dollar_customer_rate(
			value
		) {

			const normalized =
				String(
					value || ""
				).trim();


			if (
				[
					"بدون عمولة",
					"بدل حوالة مرتجعة",
				].includes(
					normalized
				)
			) {
				return true;
			}


			return /^(له|عليه)\s+\d+(?:\.\d+)?\s+\$\s+بالألف$/
				.test(
					normalized
				);
		}


		set_customer_rate_read_only(
			read_only
		) {

			const control =
				this.controls
					.customer_rate;


			if (!control) {
				return;
			}


			const can_edit =
				this.editable_fields.has(
					"customer_rate"
				);


			const effective_read_only =
				Boolean(
					read_only
					||
					!can_edit
				);


			control.df.read_only =
				effective_read_only
					? 1
					: 0;


			if (
				control.$input?.length
			) {

				control.$input.prop(
					"readonly",
					effective_read_only
				);
			}
		}


		async update_customer_rate_mode({
			rate_type_value = null,
			rate_currency_value = null,
			rate_amount_value = null,
		} = {}) {

			if (
				this.updating_customer_rate_mode
			) {
				return;
			}


			const rate =
				this.controls
					.customer_rate;


			const rate_type =
				this.controls
					.customer_rate_type;


			const rate_currency =
				this.controls
					.customer_rate_currency;


			const rate_amount =
				this.controls
					.customer_rate_amount;


			if (
				!rate
				||
				!rate_type
				||
				!rate_currency
				||
				!rate_amount
			) {
				return;
			}


			/*
			* مهم في View:
			*
			* لا نعتمد على $input لأن الحقل قد يكون
			* Read Only ولا يملك input أصلاً.
			*/
			const currency =
				String(
					rate_currency_value
					??
					rate_currency.get_value()
					??
					""
				).trim();


			const type =
				String(
					rate_type_value
					??
					rate_type.get_value()
					??
					""
				).trim();


			const amount =
				rate_amount_value
				??
				rate_amount.get_value();


			const previous_currency =
				this.customer_rate_last_currency;


			const can_edit_rate =
				this.editable_fields.has(
					"customer_rate"
				);


			const can_edit_type =
				this.editable_fields.has(
					"customer_rate_type"
				);


			const can_edit_amount =
				this.editable_fields.has(
					"customer_rate_amount"
				);


			const can_edit_replacement_note =
				this.editable_fields.has(
					"replacement_note"
				);


			const note =
				this.controls
					.replacement_note;


			this.updating_customer_rate_mode =
				true;


			try {

				// ====================================================
				// Dollar
				// ====================================================

				if (
					currency
					===
					"دولار"
				) {

					rate_type.df.hidden =
						0;

					rate_type.df.reqd =
						1;

					rate_type.$wrapper.show();


					this.set_customer_rate_read_only(
						true
					);


					// ================================================
					// No type
					// ================================================

					if (!type) {

						rate_amount.df.hidden =
							1;

						rate_amount.df.reqd =
							0;

						rate_amount.$wrapper.hide();

						if (note) {
							note.df.hidden = 1;
							note.df.reqd = 0;
							note.$wrapper.hide();
							if (
								can_edit_replacement_note
								&&
								note.get_value()
							) {
								await note.set_value(
									""
								);
							}
						}

						if (
							can_edit_rate
						) {

							await rate.set_value(
								""
							);
						}


						this.customer_rate_last_currency =
							currency;


						return;
					}


					// ================================================
					// بدون / بدل حوالة مرتجعة
					// ================================================

					if (
						[
							"بدون",
							"بدل حوالة مرتجعة",
						].includes(
							type
						)
					) {

						rate_amount.df.hidden =
							1;

						rate_amount.df.reqd =
							0;

						rate_amount.$wrapper.hide();


						if (
							can_edit_amount
							&&
							rate_amount.get_value()
						) {

							await rate_amount.set_value(
								null
							);
						}


						if (
							can_edit_rate
						) {

							await rate.set_value(
								type === "بدون"
									? "بدون عمولة"
									: "بدل حوالة مرتجعة"
							);
						}


						if (note) {
							if (
								type
								===
								"بدل حوالة مرتجعة"
							) {
								note.df.hidden = 0;
								note.df.reqd = 0;
								note.$wrapper.show();
							} else {
								note.df.hidden = 1;
								note.df.reqd = 0;
								note.$wrapper.hide();
								if (
									can_edit_replacement_note
									&&
									note.get_value()
								) {
									await note.set_value(
										""
									);
								}
							}
						}


						this.customer_rate_last_currency =
							currency;


						return;
					}


					// ================================================
					// له / عليه
					// ================================================

					rate_amount.df.hidden =
						0;

					rate_amount.df.reqd =
						1;

					rate_amount.$wrapper.show();

					if (note) {
						note.df.hidden = 1;
						note.df.reqd = 0;
						note.$wrapper.hide();
						if (
							can_edit_replacement_note
							&&
							note.get_value()
						) {
							await note.set_value(
								""
							);
						}
					}


					if (
						can_edit_rate
					) {

						await rate.set_value(
							this.get_dollar_customer_rate_value(
								type,
								amount
							)
						);
					}


					this.customer_rate_last_currency =
						currency;


					return;
				}


				// ====================================================
				// Saudi
				// ====================================================

				if (
					currency
					===
					"سعودي"
				) {

					rate_type.df.hidden =
						1;

					rate_type.df.reqd =
						0;

					rate_type.$wrapper.hide();


					rate_amount.df.hidden =
						1;

					rate_amount.df.reqd =
						0;

					rate_amount.$wrapper.hide();

					if (note) {
						note.df.hidden = 1;
						note.df.reqd = 0;
						note.$wrapper.hide();
						if (
							can_edit_replacement_note
							&&
							note.get_value()
						) {
							await note.set_value(
								""
							);
						}
					}


					if (
						can_edit_type
						&&
						rate_type.get_value()
					) {

						await rate_type.set_value(
							""
						);
					}


					if (
						can_edit_amount
						&&
						rate_amount.get_value()
					) {

						await rate_amount.set_value(
							null
						);
					}


					this.set_customer_rate_read_only(
						false
					);


					const current_value =
						String(
							rate.get_value()
							|| ""
						);


					if (
						can_edit_rate
						&&
						previous_currency
						===
						"دولار"
						&&
						(
							!current_value
							||
							this.is_automatic_dollar_customer_rate(
								current_value
							)
						)
					) {

						await rate.set_value(
							this.customer_rate_manual_value
							|| ""
						);
					}


					this.customer_rate_last_currency =
						currency;


					return;
				}


				// ====================================================
				// No currency
				// ====================================================

				rate_type.df.hidden =
					1;

				rate_type.df.reqd =
					0;

				rate_type.$wrapper.hide();


				rate_amount.df.hidden =
					1;

				rate_amount.df.reqd =
					0;

				rate_amount.$wrapper.hide();

				if (note) {
					note.df.hidden = 1;
					note.df.reqd = 0;
					note.$wrapper.hide();
					if (
						can_edit_replacement_note
						&&
						note.get_value()
					) {
						await note.set_value(
							""
						);
					}
				}


				this.set_customer_rate_read_only(
					false
				);


				this.customer_rate_last_currency =
					currency;

			}

			finally {

				this.updating_customer_rate_mode =
					false;

				this.sync_saudi_customer_rate_validation({
					allow_incomplete: true,
				});
			}
		}

		evaluate_saudi_customer_rate_bounds(
			rate_currency,
			raw_rate,
			{ allow_incomplete = false } = {}
		) {
			const currency = String(rate_currency || "").trim();
			if (currency !== "سعودي") {
				return { valid: true, message: "" };
			}

			if (Boolean(Number(this.operation?.is_blocked_operation || 0))) {
				return { valid: true, message: "" };
			}

			const can_edit_rate =
				this.editable_fields?.has("customer_rate")
				|| this.editable_fields?.has("customer_rate_currency");
			if (!can_edit_rate) {
				return { valid: true, message: "" };
			}

			const bounds = this.saudi_customer_rate_bounds;
			if (!bounds || !bounds.enabled) {
				return { valid: true, message: "" };
			}

			const normalized = String(raw_rate ?? "")
				.trim()
				.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
				.replace(/٫/g, ".");

			if (!normalized) {
				return { valid: true, incomplete: true, message: "" };
			}

			if (
				allow_incomplete
				&& (/^[+-]?$/.test(normalized) || /^[+-]?\d+\.$/.test(normalized))
			) {
				return { valid: true, incomplete: true, message: "" };
			}

			if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) {
				return {
					valid: false,
					message: `سعر العميل خارج النطاق المسموح. يجب أن يكون بين ${bounds.min_formatted} إلى${bounds.max_formatted}.`,
				};
			}

			const num = Number(normalized);
			if (
				!Number.isFinite(num)
				|| num < Number(bounds.min)
				|| num > Number(bounds.max)
			) {
				return {
					valid: false,
					message: `سعر العميل خارج النطاق المسموح. يجب أن يكون بين ${bounds.min_formatted} إلى${bounds.max_formatted}.`,
				};
			}

			return { valid: true, message: "" };
		}

		render_saudi_customer_rate_error(message) {
			const rate = this.controls?.customer_rate;
			if (!rate || !rate.$wrapper?.length) {
				return;
			}

			const clean_msg = String(message || "").trim();
			const has_error = Boolean(clean_msg);
			rate.$wrapper.toggleClass("is-rate-bounds-invalid", has_error);

			let $err = rate.$wrapper.find(".archive-rate-bounds-error");
			if (has_error) {
				if (!$err.length) {
					$err = $('<div class="archive-rate-bounds-error" role="alert"></div>');
					rate.$wrapper.append($err);
				}
				$err.text(clean_msg).show();
			} else if ($err.length) {
				$err.text("").hide();
			}

			this._saudi_rate_invalid = has_error;
			this.sync_primary_save_button_state();
		}

		sync_primary_save_button_state() {
			const primary_btn = this.dialog?.get_primary_btn?.();
			if (primary_btn?.length) {
				primary_btn.prop(
					"disabled",
					Boolean(
						this._saudi_rate_invalid
						|| this._bank_rate_invalid
						|| this._sender_account_invalid
					)
				);
			}
		}

		sync_saudi_customer_rate_validation(
			{ allow_incomplete = true } = {}
		) {
			const rate = this.controls?.customer_rate;
			const rate_currency = this.controls?.customer_rate_currency;
			if (!rate || !rate_currency) {
				return { valid: true, message: "" };
			}

			const currency = String(
				rate_currency.$input?.val()
				?? rate_currency.get_value?.()
				?? this.operation?.customer_rate_currency
				?? ""
			).trim();
			const raw_val =
				rate.$input?.length
					? rate.$input.val()
					: (rate.get_value?.() ?? this.operation?.customer_rate);

			const res = this.evaluate_saudi_customer_rate_bounds(
				currency,
				raw_val,
				{ allow_incomplete }
			);
			this.render_saudi_customer_rate_error(
				res.valid ? "" : res.message
			);
			return res;
		}

		evaluate_bank_transfer_rate_bounds(
			raw_rate,
			{ allow_incomplete = false, force_check = false } = {}
		) {
			if (Boolean(Number(this.operation?.is_blocked_operation || 0))) {
				return { valid: true, message: "" };
			}

			const can_check_rate =
				force_check
				|| this.editable_fields?.has("bank_transfer_rate")
				|| Boolean(this.pending_extraction_file);
			if (!can_check_rate) {
				return { valid: true, message: "" };
			}

			const bounds = this.bank_transfer_rate_bounds;
			if (!bounds || !bounds.enabled) {
				return { valid: true, message: "" };
			}

			const normalized = String(raw_rate ?? "")
				.trim()
				.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
				.replace(/٫/g, ".");

			if (!normalized) {
				return { valid: true, incomplete: true, message: "" };
			}

			if (
				allow_incomplete
				&& (/^[+-]?$/.test(normalized) || /^[+-]?\d+\.$/.test(normalized))
			) {
				return { valid: true, incomplete: true, message: "" };
			}

			const bounds_message = `سعر البنك المحول خارج النطاق المسموح به، يجب أن يكون بين ${bounds.min_formatted} إلى ${bounds.max_formatted}.`;

			if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) {
				return {
					valid: false,
					message: bounds_message,
				};
			}

			const num = Number(normalized);
			if (
				!Number.isFinite(num)
				|| num < Number(bounds.min)
				|| num > Number(bounds.max)
			) {
				return {
					valid: false,
					message: bounds_message,
				};
			}

			return { valid: true, message: "" };
		}

		render_bank_transfer_rate_error(message) {
			const bank_rate = this.controls?.bank_transfer_rate;
			const clean_msg = String(message || "").trim();
			const has_error = Boolean(clean_msg);

			if (bank_rate && bank_rate.$wrapper?.length) {
				bank_rate.$wrapper.toggleClass("is-rate-bounds-invalid", has_error);

				let $err = bank_rate.$wrapper.find(".archive-rate-bounds-error");
				if (has_error) {
					if (!$err.length) {
						$err = $('<div class="archive-rate-bounds-error" role="alert"></div>');
						bank_rate.$wrapper.append($err);
					}
					$err.text(clean_msg).show();
				} else if ($err.length) {
					$err.text("").hide();
				}
			}

			this._bank_rate_invalid = has_error;
			this.sync_primary_save_button_state();
		}

		sync_bank_transfer_rate_validation(
			{ allow_incomplete = true, force_check = false } = {}
		) {
			const bank_rate = this.controls?.bank_transfer_rate;
			if (!bank_rate) {
				return { valid: true, message: "" };
			}

			const raw_val =
				bank_rate.$input?.length
					? bank_rate.$input.val()
					: (bank_rate.get_value?.() ?? this.operation?.bank_transfer_rate);

			const res = this.evaluate_bank_transfer_rate_bounds(
				raw_val,
				{ allow_incomplete, force_check }
			);
			this.render_bank_transfer_rate_error(
				res.valid ? "" : res.message
			);
			return res;
		}

		bind_bank_transfer_rate_validation() {
			const bank_rate = this.controls?.bank_transfer_rate;
			if (!bank_rate) {
				return;
			}

			if (bank_rate.$wrapper?.length && this.editable_fields?.has("bank_transfer_rate")) {
				bank_rate.$wrapper
					.off(".archiveBankTransferRate")
					.on("input.archiveBankTransferRate", "input", () => {
						this.sync_bank_transfer_rate_validation({
							allow_incomplete: true,
						});
					})
					.on(
						"blur.archiveBankTransferRate change.archiveBankTransferRate",
						"input",
						() => {
							this.sync_bank_transfer_rate_validation({
								allow_incomplete: false,
							});
						}
					);
			}

			this.sync_bank_transfer_rate_validation({
				allow_incomplete: false,
			});
		}

		is_sender_account_validation_enabled() {
			return Boolean(this.sender_account_validation?.enabled);
		}

		evaluate_sender_account(
			raw_value,
			{ allow_empty = false, force_check = false } = {}
		) {
			if (!this.is_sender_account_validation_enabled()) {
				return { valid: true, message: "" };
			}

			if (Boolean(Number(this.operation?.is_blocked_operation || 0))) {
				return { valid: true, message: "" };
			}

			const can_check =
				force_check
				|| this.editable_fields?.has("sender_account")
				|| Boolean(this.pending_extraction_file);
			if (!can_check) {
				return { valid: true, message: "" };
			}

			const raw_text =
				raw_value === null || raw_value === undefined
					? ""
					: String(raw_value);
			const trimmed = raw_text.trim();
			const error_message =
				"رقم حساب المرسل خارج النطاق المسموح به، يجب أن يتكون من 14 رقماً بالضبط.";

			if (!trimmed) {
				if (allow_empty) {
					return { valid: true, incomplete: true, message: "" };
				}
				return {
					valid: false,
					message: error_message,
				};
			}

			const normalized = trimmed
				.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
				.replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)));

			if (!/^[0-9]{14}$/.test(normalized)) {
				return {
					valid: false,
					message: error_message,
				};
			}

			return { valid: true, message: "" };
		}

		render_sender_account_error(message) {
			const sender_account = this.controls?.sender_account;
			const clean_msg = String(message || "").trim();
			const has_error = Boolean(clean_msg);

			if (sender_account && sender_account.$wrapper?.length) {
				sender_account.$wrapper.toggleClass(
					"is-rate-bounds-invalid",
					has_error
				);

				let $err = sender_account.$wrapper.find(".archive-rate-bounds-error");
				if (has_error) {
					if (!$err.length) {
						$err = $('<div class="archive-rate-bounds-error" role="alert"></div>');
						sender_account.$wrapper.append($err);
					}
					$err.text(clean_msg).show();
				} else if ($err.length) {
					$err.text("").hide();
				}
			}

			this._sender_account_invalid = has_error;
			this.sync_primary_save_button_state();
		}

		sync_sender_account_validation(
			{ allow_empty = true, force_check = false } = {}
		) {
			const sender_account = this.controls?.sender_account;
			if (!sender_account) {
				return { valid: true, message: "" };
			}

			const raw_val =
				sender_account.$input?.length
					? sender_account.$input.val()
					: (sender_account.get_value?.() ?? this.operation?.sender_account);

			const res = this.evaluate_sender_account(
				raw_val,
				{ allow_empty, force_check }
			);
			this.render_sender_account_error(
				res.valid ? "" : res.message
			);
			return res;
		}

		bind_sender_account_validation() {
			const sender_account = this.controls?.sender_account;
			if (!sender_account) {
				return;
			}

			if (
				sender_account.$wrapper?.length
				&& this.editable_fields?.has("sender_account")
			) {
				sender_account.$wrapper
					.off(".archiveSenderAccount")
					.on("input.archiveSenderAccount", "input", () => {
						this.sync_sender_account_validation({
							allow_empty: true,
						});
					})
					.on(
						"blur.archiveSenderAccount change.archiveSenderAccount",
						"input",
						() => {
							this.sync_sender_account_validation({
								allow_empty: true,
							});
						}
					);
			}

			this.sync_sender_account_validation({
				allow_empty: true,
			});
		}


		bind_customer_rate_mode() {

			const rate =
				this.controls
					.customer_rate;


			const rate_type =
				this.controls
					.customer_rate_type;


			const rate_currency =
				this.controls
					.customer_rate_currency;


			const rate_amount =
				this.controls
					.customer_rate_amount;


			if (
				!rate
				||
				!rate_type
				||
				!rate_currency
				||
				!rate_amount
			) {
				return;
			}


			this.customer_rate_last_currency =
				String(
					rate_currency.get_value()
					|| ""
				).trim();


			/*
			* إذا كانت العملية الحالية سعودية،
			* القيمة المحفوظة هي القيمة اليدوية الحالية.
			*/
			if (
				this.customer_rate_last_currency
				===
				"سعودي"
			) {

				this.customer_rate_manual_value =
					String(
						rate.get_value()
						|| ""
					);
			}


			// ========================================================
			// Currency
			// ========================================================

			if (
				this.editable_fields.has(
					"customer_rate_currency"
				)
				&&
				rate_currency.$input?.length
			) {

				rate_currency.$input
					.off(
						".archiveCustomerRate"
					)
					.on(
						"change.archiveCustomerRate",
						(event) => {

							this.update_customer_rate_mode({
								rate_currency_value:
									event.currentTarget.value,

								rate_type_value:
									rate_type.get_value()
									|| "",

								rate_amount_value:
									rate_amount.get_value(),
							});
						}
					);
			}


			// ========================================================
			// Type
			// ========================================================

			if (
				this.editable_fields.has(
					"customer_rate_type"
				)
				&&
				rate_type.$input?.length
			) {

				rate_type.$input
					.off(
						".archiveCustomerRate"
					)
					.on(
						"change.archiveCustomerRate",
						(event) => {

							this.update_customer_rate_mode({
								rate_type_value:
									event.currentTarget.value,

								rate_currency_value:
									rate_currency.get_value()
									|| "",

								rate_amount_value:
									rate_amount.get_value(),
							});
						}
					);
			}


			// ========================================================
			// Amount
			// ========================================================

			if (
				this.editable_fields.has(
					"customer_rate_amount"
				)
				&&
				rate_amount.$input?.length
			) {

				rate_amount.$input
					.off(
						".archiveCustomerRate"
					)
					.on(
						"input.archiveCustomerRate change.archiveCustomerRate",
						(event) => {

							this.update_customer_rate_mode({
								rate_currency_value:
									rate_currency.get_value()
									|| "",

								rate_type_value:
									rate_type.get_value()
									|| "",

								rate_amount_value:
									event.currentTarget.value,
							});
						}
					);
			}


			// ========================================================
			// Saudi manual Customer Rate
			// ========================================================

			if (
				this.editable_fields.has(
					"customer_rate"
				)
				&&
				rate.$wrapper?.length
			) {

				rate.$wrapper
					.off(
						".archiveCustomerRate"
					)
					.on(
						"input.archiveCustomerRate",
						"input",
						() => {

							if (
								this.updating_customer_rate_mode
							) {
								return;
							}


							const currency =
								String(
									rate_currency.get_value()
									|| ""
								).trim();


							if (
								currency
								===
								"سعودي"
							) {

								this.customer_rate_manual_value =
									String(
										rate.$input?.length
											? rate.$input.val()
											: (rate.get_value() || "")
									);
							}

							this.sync_saudi_customer_rate_validation({
								allow_incomplete: true,
							});
						}
					)
					.on(
						"blur.archiveCustomerRate change.archiveCustomerRate",
						"input",
						() => {
							if (this.updating_customer_rate_mode) {
								return;
							}
							this.sync_saudi_customer_rate_validation({
								allow_incomplete: false,
							});
						}
					);
			}


			/*
			* مهم جداً:
			*
			* هذه تنفذ حتى لو كانت الشاشة Read Only.
			* وظيفتها عندها فقط إظهار/إخفاء الحقول
			* بالشكل الصحيح، بدون تعديل البيانات.
			*/
			this.update_customer_rate_mode({
				rate_currency_value:
					this.operation?.customer_rate_currency || "",

				rate_type_value:
					this.operation?.customer_rate_type || "",

				rate_amount_value:
					this.operation?.customer_rate_amount,
			});

			this.bind_bank_transfer_rate_validation();
			this.bind_sender_account_validation();
		}
	
	has_persisted_extraction_source() {

			return Boolean(
				String(
					this.operation
						?.extraction_source_file
					|| ""
				).trim()
			);
		}


	can_select_extraction_file() {

			if (
				this.has_persisted_extraction_source()
			) {

				return Boolean(
					this.permissions
						.can_re_extract
				);
			}


			return Boolean(
				this.permissions
					.can_manage_attachments
			);
		}
	is_pdf_file(
			file
		) {

			if (!file) {
				return false;
			}


			const file_name =
				String(
					file.name
					|| ""
				).toLowerCase();


			return (
				file.type
				=== "application/pdf"
				||
				file_name.endsWith(
					".pdf"
				)
			);
		}


		

		async set_pending_extraction_file(
			file
		) {

			if (
					!this.can_select_extraction_file()
				) {
					return;
				}


			if (
				!this.is_pdf_file(
					file
				)
			) {

				frappe.msgprint({
					title:
						__("ملف غير صحيح"),

					message:
						__(
							"ملف إعادة استخراج البيانات يجب أن يكون بصيغة PDF."
						),

					indicator:
						"orange",
				});


				return;
			}

			const selected_key =
				this.file_key(
					file
				);


			const already_shared =
				this.pending_shared_files
					.some(
						(shared_file) =>
							this.shared_file_key(
								shared_file
							)
							===
							selected_key
					);


			if (already_shared) {

				frappe.msgprint({
					title:
						__("الملف مستخدم كمستند مشترك"),

					message:
						__(
							"أزل الملف من المستندات المشتركة أولاً قبل استخدامه لإعادة استخراج البيانات."
						),

					indicator:
						"orange",
				});


				return;
			}
			// ========================================================
			// إذا كان هناك Preview سابق،
			// نعيد قيم العملية كما كانت قبل الاستخراج.
			// ========================================================

			await this.restore_pending_extraction_values();


			// ========================================================
			// إذا كان الملف السابق قد رُفع مؤقتاً،
			// ننظفه قبل الانتقال للملف الجديد.
			// ========================================================

			await this.cleanup_pending_extraction_upload();


			// ========================================================
			// New local pending file
			// ========================================================

			this.pending_extraction_file =
				file;

			this.pending_extraction_uploaded =
				null;

			this.pending_extracted_data =
				{};

			this.pending_extraction_original_values =
				{};


			this.render_pending_extraction_file();
		}



		async clear_pending_extraction_file() {

			await this.restore_pending_extraction_values();

			await this.cleanup_pending_extraction_upload();


			this.pending_extraction_file =
				null;

			this.pending_extraction_uploaded =
				null;

			this.pending_extracted_data =
				{};

			this.pending_extraction_original_values =
				{};


			this.render_pending_extraction_file();
		}



		async cleanup_pending_extraction_upload() {

			const uploaded =
				this.pending_extraction_uploaded;


			const local_file =
				this.pending_extraction_file;


			if (
				uploaded?.file_id
			) {

				await this.cleanup_uploaded_files(
					[
						uploaded,
					]
				);
			}


			/*
			* نحذف المرجع من upload_file_once cache أيضاً،
			* حتى لا يعيد لاحقاً File record تم تنظيفه.
			*/
			if (local_file) {

				this.uploaded_files.delete(
					this.file_key(
						local_file
					)
				);
			}


			this.pending_extraction_uploaded =
				null;
		}


		async restore_pending_extraction_values() {

			const original_values =
				this.pending_extraction_original_values
				|| {};


			for (
				const [fieldname, value]
				of Object.entries(
					original_values
				)
			) {

				const control =
					this.controls[
						fieldname
					];


				if (!control) {
					continue;
				}


				await control.set_value(
					value
				);
			}


			this.pending_extraction_original_values =
				{};

			this.pending_extracted_data =
				{};

			this.sync_bank_transfer_rate_validation({
				allow_incomplete: false,
			});

			this.sync_sender_account_validation({
				allow_empty: true,
			});
		}


		async extract_pending_operation_data() {

			if (
				!this.permissions
					.can_re_extract
				||
				!this.pending_extraction_file
			) {
				return;
			}


			const $button =
				this.$body.find(
					".archive-run-re-extraction"
				);


			const old_text =
				$button.text();


			$button
				.prop(
					"disabled",
					true
				)
				.text(
					"جاري الاستخراج..."
				);


			try {

				// ====================================================
				// Upload temporary File once
				// ====================================================

				const uploaded =
					await this.upload_file_once(
						this.pending_extraction_file
					);


				this.pending_extraction_uploaded =
					uploaded;


				// ====================================================
				// PDF Parser
				// ====================================================

				const response =
					await frappe.call({
						method:
							"archive.api.pdf_parser.extract_operation_data",

						type:
							"POST",

						args: {
							file_url:
								uploaded.file_url,
						},
					});


				const data =
					response.message?.data
					|| {};


				// ====================================================
				// Fields the PDF is allowed to replace in Preview
				//
				// operation_no ليس هنا عمداً.
				// request_date ليس مستخرجاً من PDF.
				// ====================================================

				const allowed_fields =
					new Set([
						"sender_account",
						"beneficiary_account",
						"amount",
						"currency",
						"bank_transfer_rate",
						"beneficiary_name",
						"beneficiary_bank",
						"execution_datetime",
						"reference_no",
						"sender_name",
						"notes",
					]);


				let extracted_count =
					0;


				for (
					const [fieldname, value]
					of Object.entries(
						data
					)
				) {

					if (
						!allowed_fields.has(
							fieldname
						)
					) {
						continue;
					}


					if (
						value === null
						||
						value === undefined
						||
						value === ""
					) {
						continue;
					}


					const control =
						this.controls[
							fieldname
						];


					if (!control) {
						continue;
					}


					// ================================================
					// Capture value only once:
					// القيمة الموجودة مباشرة قبل الـPreview.
					// ================================================

					if (
						!Object.prototype
							.hasOwnProperty.call(
								this.pending_extraction_original_values,
								fieldname
							)
					) {

						this.pending_extraction_original_values[
							fieldname
						] =
							control.get_value();
					}


					await control.set_value(
						value
					);


					this.pending_extracted_data[
						fieldname
					] =
						value;


					extracted_count++;
				}


				if (!extracted_count) {

					frappe.msgprint({
						title:
							__("لم يتم العثور على بيانات"),

						message:
							__(
								"تمت قراءة الملف ولكن لم يتم العثور على بيانات قابلة للاستخراج."
							),

						indicator:
							"orange",
					});


					this.render_pending_extraction_file();

					return;
				}


				this.render_pending_extraction_file();

				this.sync_bank_transfer_rate_validation({
					allow_incomplete: false,
					force_check: true,
				});

				this.sync_sender_account_validation({
					allow_empty: true,
					force_check: true,
				});


				frappe.show_alert({
					message:
						`تم استخراج ${extracted_count} حقول من المستند الجديد`,

					indicator:
						"green",
				});

			}

			catch (error) {

				console.error(
					"Operation re-extraction preview failed:",
					error
				);


				frappe.msgprint({
					title:
						__("تعذر إعادة استخراج البيانات"),

					message:
						error?.message
						||
						__(
							"حدث خطأ أثناء قراءة ملف PDF."
						),

					indicator:
						"red",
				});

			}

			finally {

				$button
					.prop(
						"disabled",
						false
					)
					.text(
						old_text
					);
			}
		}


		async bind_re_extraction_events() {

			if (
					!this.can_select_extraction_file()
				) {
					return;
				}


			const input =
				this.$body.find(
					".archive-re-extraction-input"
				)[0];


			const $dropzone =
				this.$body.find(
					".archive-re-extraction-dropzone"
				);


			if (
				!input
				||
				!$dropzone.length
			) {
				return;
			}


			// ========================================================
			// Click
			// ========================================================

			$dropzone
				.off(
					".archiveReExtraction"
				)
				.on(
					"click.archiveReExtraction",
					() => {

						input.click();
					}
				);


			// ========================================================
			// File picker
			// ========================================================

			$(input)
				.off(
					".archiveReExtraction"
				)
				.on(
					"change.archiveReExtraction",
					async () => {

						const file =
							input.files?.[0];


						if (file) {

							await this.set_pending_extraction_file(
								file
							);
						}


						/*
						* يسمح باختيار نفس الملف مرة أخرى.
						*/
						input.value =
							"";
					}
				);


			// ========================================================
			// Drag over
			// ========================================================

			$dropzone
				.on(
					"dragover.archiveReExtraction",
					(event) => {

						event.preventDefault();

						event.stopPropagation();


						$dropzone.addClass(
							"is-dragging"
						);
					}
				);


			// ========================================================
			// Drag leave
			// ========================================================

			$dropzone
				.on(
					"dragleave.archiveReExtraction",
					(event) => {

						event.preventDefault();

						event.stopPropagation();


						$dropzone.removeClass(
							"is-dragging"
						);
					}
				);


			// ========================================================
			// Drop
			// ========================================================

			$dropzone
				.on(
					"drop.archiveReExtraction",
					async (event) => {

						event.preventDefault();

						event.stopPropagation();


						$dropzone.removeClass(
							"is-dragging"
						);


						const files =
							Array.from(
								event
									.originalEvent
									.dataTransfer
									.files
								|| []
							);


						if (!files.length) {
							return;
						}


						/*
						* إعادة الاستخراج تستخدم ملفاً واحداً فقط.
						*/
						const file =
							files[0];


						await this.set_pending_extraction_file(
							file
						);
					}
				);
		}


		
		render_pending_extraction_file() {

			const $container =
				this.$body.find(
					".archive-pending-extraction-file"
				);


			if (!$container.length) {
				return;
			}


			const file =
				this.pending_extraction_file;
			const is_missing_source_attachment =
    			!this.has_persisted_extraction_source();

			if (!file) {

				$container.html(`
					<div class="archive-no-extraction">
						لم يتم اختيار مستند جديد لإعادة الاستخراج
					</div>
				`);


				return;
			}


			const extracted_count =
				Object.keys(
					this.pending_extracted_data
					|| {}
				).length;


			// const extraction_status =
			// 	extracted_count
			// 		? `
			// 			تم استخراج
			// 			${extracted_count}
			// 			حقول
			// 			·
			// 			بانتظار الحفظ
			// 		`
			// 		: `
			// 			ملف جديد
			// 			·
			// 			لم يتم استخراج البيانات بعد
			// 		`;
			const extraction_status =
				is_missing_source_attachment
					? `
						ملف استخراج جديد
						·
						سيُحفظ دون استخراج البيانات
					`
					: (
						extracted_count
							? `
								تم استخراج
								${extracted_count}
								حقول
								·
								بانتظار الحفظ
							`
							: `
								ملف جديد
								·
								لم يتم استخراج البيانات بعد
							`
					);


			$container.html(`
				<div class="archive-selected-extraction">

					<div class="archive-file-info">

						<div class="archive-file-icon">
							PDF
						</div>


						<div>

							<div class="archive-file-name">
								${this.escape_value(
									file.name
								)}
							</div>


							<div class="archive-file-size">
								${extraction_status}
							</div>

						</div>

					</div>


					<div class="archive-extraction-actions">

						${
							!is_missing_source_attachment
								? `
									<button
										type="button"
										class="
											btn
											btn-primary
											btn-sm
											archive-run-re-extraction
										"
									>
										${
											extracted_count
												? "إعادة الاستخراج"
												: "استخراج البيانات"
										}
									</button>
								`
								: ""
						}


						<button
							type="button"
							class="
								btn
								btn-default
								btn-sm
								archive-remove-pending-extraction
							"
						>
							إزالة
						</button>

					</div>

				</div>
			`);


			$container
				.find(
					".archive-run-re-extraction"
				)
				.off(
					".archiveReExtraction"
				)
				.on(
					"click.archiveReExtraction",
					() => {

						this.extract_pending_operation_data();
					}
				);


			$container
				.find(
					".archive-remove-pending-extraction"
				)
				.off(
					".archiveReExtraction"
				)
				.on(
					"click.archiveReExtraction",
					async () => {

						await this.clear_pending_extraction_file();
					}
				);
		}


	
	render_extraction_file() {
		const $container =
			this.$body.find(
				".archive-view-extraction-file"
			);

		const file_url =
			this.operation
				.extraction_source_file;

		if (!file_url) {
			$container.html(`
				<div class="archive-no-extraction">
					لم يتم استخدام مستند لاستخراج البيانات
				</div>
			`);

			return;
		}

		const file_name =
			this.get_file_name(
				file_url
			);
		const extraction_attachment =
			this.existing_attachments
				.find(
					(item) =>
						item.is_extraction_source
						&&
						item.file === file_url
				);

		$container.html(`
			<div class="archive-selected-extraction">

				<div class="archive-file-info">

					<div class="archive-file-icon">
						PDF
					</div>

					<div>

						<div class="archive-file-name">
							${this.escape_value(
								file_name
							)}
						</div>

						<div class="archive-file-size">
							مصدر استخراج البيانات
						</div>

					</div>

				</div>


				<div class="archive-extraction-actions">

					${
						this.permissions
							.can_preview_attachments
						&&
						extraction_attachment
							? `
								<button
									type="button"
									class="
										btn
										btn-default
										btn-sm
										archive-preview-attachment
									"
									data-attachment-name="${this.escape_attribute(
										extraction_attachment.name
									)}"
								>
									${frappe.utils.icon(
										"view",
										"sm"
									)}

									<span>
										عرض
									</span>
								</button>
							`
							: ""
					}

					${
						this.permissions
							.can_manage_attachments
						&&
						extraction_attachment
							? `
								<button
									type="button"
									class="
										btn
										btn-default
										btn-sm
										archive-download-attachment
									"
									data-attachment-name="${this.escape_attribute(
										extraction_attachment.name
									)}"
								>
									${frappe.utils.icon(
										"download",
										"sm"
									)}

									<span>
										تنزيل المستند
									</span>
								</button>
							`
							: ""
					}

				</div>

			</div>
		`);
	}




	shared_file_key(
			file
		) {
			const raw = file && file.file ? file.file : file;
			if (!raw) {
				return "";
			}

			return [
				raw.name,
				raw.size,
				raw.lastModified,
			].join(
				"::"
			);
		}

		normalize_shared_doc_role(role, is_new_invoice = false) {
			const clean = String(role || "").trim().toLowerCase();
			if (clean === "invoice") {
				return "invoice";
			}
			if (clean === "previous_notice") {
				return "previous_notice";
			}
			return is_new_invoice ? "invoice" : "previous_notice";
		}

		get_shared_doc_role_label(role) {
			return role === "invoice"
				? "فاتورة العملية"
				: "إشعار سابق للعملية";
		}

		get_bucket_limit(role) {
			return role === "invoice"
				? Number(this.invoice_documents_limit || 10)
				: Number(this.previous_notice_documents_limit || 10);
		}

		get_saved_doc_original_role(doc) {
			return this.normalize_shared_doc_role(
				doc?.document_role,
				Boolean(doc?.is_new_invoice)
			);
		}

		get_saved_doc_effective_role(doc) {
			const orig = this.get_saved_doc_original_role(doc);
			if (
				doc?.name
				&& this.reclassified_shared_document_roles?.has(doc.name)
			) {
				return this.reclassified_shared_document_roles.get(doc.name);
			}
			return orig;
		}

		get_bucket_effective_count(role) {
			let count = 0;
			for (const doc of this.shared_documents || []) {
				if (this.deleted_shared_document_names?.has(doc.name)) {
					continue;
				}
				if (this.get_saved_doc_effective_role(doc) === role) {
					count += 1;
				}
			}
			for (const entry of this.pending_shared_files || []) {
				if (this.normalize_shared_doc_role(entry?.document_role) === role) {
					count += 1;
				}
			}
			return count;
		}

		get_reclassify_shared_documents_payload() {
			const payload = [];
			if (!this.reclassified_shared_document_roles?.size) {
				return payload;
			}
			const docs_by_name = new Map(
				(this.shared_documents || []).map((d) => [d.name, d])
			);
			for (const [doc_name, target_role] of this.reclassified_shared_document_roles.entries()) {
				if (this.deleted_shared_document_names?.has(doc_name)) {
					continue;
				}
				const doc = docs_by_name.get(doc_name);
				if (!doc) {
					continue;
				}
				if (this.get_saved_doc_original_role(doc) === target_role) {
					continue;
				}
				payload.push({
					name: doc_name,
					document_role: target_role,
				});
			}
			return payload;
		}

		render_shared_bucket_shell_html(role, title, subtitle) {
			const limit = this.get_bucket_limit(role);
			const icon_svg =
				role === "invoice"
					? `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>`
					: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>`;
			return `
				<div
					class="archive-doc-bucket archive-doc-bucket--${role}"
					data-doc-role="${role}"
				>
					<div class="archive-doc-bucket-header">
						<div class="archive-doc-bucket-title-wrap">
							<span class="archive-doc-bucket-icon">${icon_svg}</span>
							<div>
								<div class="archive-doc-bucket-title">${this.escape_value(title)}</div>
								<div class="archive-doc-bucket-subtitle">${this.escape_value(subtitle)}</div>
							</div>
						</div>
						<div
							class="archive-doc-bucket-counter"
							data-role-counter="${role}"
							dir="ltr"
						>
							0 / ${limit}
						</div>
					</div>

					<div class="archive-doc-bucket-drop-hint">
						⇄ أفلت هنا لنقل الملف إلى «${this.escape_value(title)}»
					</div>

					${
						this.permissions.can_manage_attachments
							? `
								<div
									class="archive-shared-documents-dropzone"
									data-doc-role="${role}"
								>
									<input
										type="file"
										class="archive-shared-documents-input"
										data-doc-role="${role}"
										accept="application/pdf,image/*,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,.pdf,.doc,.docx,.xls,.xlsx"
										multiple
										hidden
									>
									<div class="archive-upload-icon">＋</div>
									<div>
										<div class="archive-upload-title">إضافة إلى ${this.escape_value(title)}</div>
										<div class="archive-upload-help">اسحب الملفات هنا أو اضغط للاختيار</div>
									</div>
								</div>
							`
							: ""
					}

					<div
						class="archive-doc-bucket-list"
						data-role-list="${role}"
					></div>
				</div>
			`;
		}

		move_shared_item_to_role(item, target_role) {
			if (!this.permissions.can_manage_attachments || !item) {
				return;
			}
			const clean_target = this.normalize_shared_doc_role(target_role);

			if (item.kind === "saved") {
				const doc = (this.shared_documents || []).find(
					(d) => d.name === item.id
				);
				if (!doc || this.deleted_shared_document_names?.has(doc.name)) {
					return;
				}
				const orig_role = this.get_saved_doc_original_role(doc);
				const cur_role = this.get_saved_doc_effective_role(doc);
				if (cur_role === clean_target) {
					return;
				}
				// Returning to original role (Undo) is always allowed even if legacy bucket is over limit
				if (clean_target === orig_role) {
					this.reclassified_shared_document_roles.delete(doc.name);
					this.render_operation_documents();
					return;
				}
				const target_limit = this.get_bucket_limit(clean_target);
				const target_count = this.get_bucket_effective_count(clean_target);
				if (target_count + 1 > target_limit) {
					frappe.show_alert({
						message: __(
							`لا يمكن نقل الملف إلى «${this.get_shared_doc_role_label(clean_target)}»؛ الحد الأقصى المسموح به هو ${target_limit}.`
						),
						indicator: "orange",
					});
					return;
				}
				this.reclassified_shared_document_roles.set(doc.name, clean_target);
				this.render_operation_documents();
				return;
			}

			if (item.kind === "pending") {
				const idx = Number(item.id);
				const entry = this.pending_shared_files?.[idx];
				if (!entry) {
					return;
				}
				const cur_role = this.normalize_shared_doc_role(entry.document_role);
				if (cur_role === clean_target) {
					return;
				}
				const target_limit = this.get_bucket_limit(clean_target);
				const target_count = this.get_bucket_effective_count(clean_target);
				if (target_count + 1 > target_limit) {
					frappe.show_alert({
						message: __(
							`لا يمكن نقل الملف إلى «${this.get_shared_doc_role_label(clean_target)}»؛ الحد الأقصى المسموح به هو ${target_limit}.`
						),
						indicator: "orange",
					});
					return;
				}
				entry.document_role = clean_target;
				this.render_operation_documents();
			}
		}

		undo_saved_doc_reclassify(doc_name) {
			if (!doc_name || !this.reclassified_shared_document_roles?.has(doc_name)) {
				return;
			}
			this.reclassified_shared_document_roles.delete(doc_name);
			this.render_operation_documents();
		}


		is_allowed_shared_file(
			file
		) {

			const name =
				String(
					file?.name
					|| ""
				).toLowerCase();


			const allowed_extensions = [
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
			];


			return allowed_extensions.some(
				(extension) =>
					name.endsWith(
						extension
					)
			);
		}


		format_size(
			bytes
		) {

			if (!bytes) {
				return "0 KB";
			}


			if (
				bytes
				<
				1024 * 1024
			) {

				return `${
					(
						bytes
						/ 1024
					).toFixed(
						1
					)
				} KB`;
			}


			return `${
				(
					bytes
					/
					(
						1024
						* 1024
					)
				).toFixed(
					2
				)
			} MB`;
		}


		add_shared_files(
			files,
			target_role = "previous_notice"
		) {
			const clean_role = this.normalize_shared_doc_role(target_role);
			const bucket_limit = this.get_bucket_limit(clean_role);
			const bucket_label = this.get_shared_doc_role_label(clean_role);

			const valid_files =
				Array.from(
					files
					|| []
				).filter(
					(file) =>
						this.is_allowed_shared_file(
							file
						)
				);


			if (
				valid_files.length
				!==
				Array.from(
					files
					|| []
				).length
			) {

				frappe.show_alert({
					message:
						__(
							"تم تجاهل بعض الملفات ذات الصيغ غير المدعومة."
						),

					indicator:
						"orange",
				});
			}


			for (
				const file
				of valid_files
			) {

				const key =
					this.shared_file_key(
						file
					);
				
				if (
					this.pending_extraction_file
					&&
					this.file_key(
						this.pending_extraction_file
					)
					===
					key
				) {

					frappe.msgprint({
						title:
							__("الملف مستخدم لإعادة الاستخراج"),

						message:
							__(
								"لا يمكن استخدام نفس الملف كمصدر إعادة استخراج وكمستند مشترك في نفس الوقت."
							),

						indicator:
							"orange",
					});


					continue;
				}


				const existing_entry =
					this.pending_shared_files
						.find(
							(item) =>
								this.shared_file_key(
									item
								)
								===
								key
						);


				if (existing_entry) {
					if (existing_entry.document_role !== clean_role) {
						frappe.show_alert({
							message: __(
								`الملف «${file.name}» مضاف مسبقاً في «${this.get_shared_doc_role_label(existing_entry.document_role)}»؛ يمكنك سحبه مباشرة لتغيير تصنيفه.`
							),
							indicator: "orange",
						});
					}
					continue;
				}


				const role_after_add =
					this.get_bucket_effective_count(clean_role) + 1;


				if (
					role_after_add
					>
					bucket_limit
				) {

					frappe.msgprint({
						title:
							__(
								"الحد الأقصى للمستندات"
							),

						message:
							__(
								`يمكن إرفاق ${bucket_limit} ملفات كحد أقصى في حقل «${bucket_label}».`
							),

						indicator:
							"orange",
					});


					break;
				}


				this.pending_shared_files.push({
					file,
					document_role: clean_role,
				});
			}


			this.render_operation_documents();
		}


		remove_pending_shared_file(
			index
		) {

			this.pending_shared_files.splice(
				index,
				1
			);


			this.render_operation_documents();
		}


		bind_shared_document_events() {

			if (
				!this.permissions
					.can_manage_attachments
			) {
				return;
			}

			const $panel =
				this.$body.find(".archive-shared-documents-panel");
			if (!$panel.length) {
				return;
			}

			$panel.find(".archive-doc-bucket[data-doc-role]").each((_, bucketEl) => {
				const $bucket = $(bucketEl);
				const role = this.normalize_shared_doc_role(
					$bucket.attr("data-doc-role")
				);
				const $dropzone = $bucket.find(".archive-shared-documents-dropzone");
				const input = $bucket.find(".archive-shared-documents-input")[0];

				if (input && $dropzone.length) {
					$dropzone
						.off(".archiveSharedDocumentsView")
						.on("click.archiveSharedDocumentsView", () => {
							input.click();
						});

					$(input)
						.off(".archiveSharedDocumentsView")
						.on("change.archiveSharedDocumentsView", () => {
							const files = Array.from(input.files || []);
							if (files.length) {
								this.add_shared_files(files, role);
							}
							input.value = "";
						});
				}

				$bucket
					.off(".archiveSharedBucketDnd")
					.on("dragover.archiveSharedBucketDnd", (event) => {
						const dt = event.originalEvent?.dataTransfer;
						if (this._dragging_shared_item) {
							if (this._dragging_shared_item.source_role !== role) {
								event.preventDefault();
								event.stopPropagation();
								if (dt) dt.dropEffect = "move";
								$bucket.addClass("is-drag-over-internal");
							}
							return;
						}
						const has_files =
							dt
							&& Array.from(dt.types || []).includes("Files");
						if (has_files) {
							event.preventDefault();
							event.stopPropagation();
							if (dt) dt.dropEffect = "copy";
							$bucket.addClass("is-drag-over-files");
							$dropzone.addClass("is-dragging");
						}
					})
					.on("dragleave.archiveSharedBucketDnd", (event) => {
						const related = event.originalEvent?.relatedTarget;
						if (related && bucketEl.contains(related)) {
							return;
						}
						$bucket.removeClass("is-drag-over-internal is-drag-over-files");
						$dropzone.removeClass("is-dragging");
					})
					.on("drop.archiveSharedBucketDnd", (event) => {
						event.preventDefault();
						event.stopPropagation();
						$bucket.removeClass("is-drag-over-internal is-drag-over-files");
						$dropzone.removeClass("is-dragging");

						if (this._dragging_shared_item) {
							const dragged = this._dragging_shared_item;
							this._dragging_shared_item = null;
							$panel.find(".archive-doc-card.is-dragging-card").removeClass("is-dragging-card");
							this.move_shared_item_to_role(dragged, role);
							return;
						}

						const files = Array.from(
							event.originalEvent?.dataTransfer?.files || []
						);
						if (files.length) {
							this.add_shared_files(files, role);
						}
					});
			});
		}

	
	render_operation_documents() {
		const $panel =
			this.$body.find(".archive-shared-documents-panel");
		if (!$panel.length) {
			return;
		}

		const shared_documents = Array.from(this.shared_documents || []);
		const pending_shared_files = Array.from(this.pending_shared_files || []);
		const final_swift_files = Array.from(this.final_swift_files || []);
		const can_manage = Boolean(this.permissions.can_manage_attachments);

		const invoice_count = this.get_bucket_effective_count("invoice");
		const prev_count = this.get_bucket_effective_count("previous_notice");
		const invoice_limit = this.get_bucket_limit("invoice");
		const prev_limit = this.get_bucket_limit("previous_notice");
		const total_count = invoice_count + prev_count;
		const total_limit = invoice_limit + prev_limit;

		$panel
			.find(".archive-shared-documents-counter")
			.text(`${total_count} / ${total_limit}`);

		const $inv_counter = $panel.find('[data-role-counter="invoice"]');
		$inv_counter
			.text(`${invoice_count} / ${invoice_limit}`)
			.toggleClass("is-over-limit", invoice_count > invoice_limit);

		const $prev_counter = $panel.find('[data-role-counter="previous_notice"]');
		$prev_counter
			.text(`${prev_count} / ${prev_limit}`)
			.toggleClass("is-over-limit", prev_count > prev_limit);

		const buckets = {
			invoice: [],
			previous_notice: [],
		};

		shared_documents.forEach((document) => {
			const file_url = document.file || "";
			const file_name =
				document.file_name || this.get_file_name(file_url);
			const extension = this.file_extension(file_name);
			const pending_delete =
				this.deleted_shared_document_names.has(document.name);
			const orig_role = this.get_saved_doc_original_role(document);
			const eff_role = pending_delete
				? orig_role
				: this.get_saved_doc_effective_role(document);
			const is_pending_move = !pending_delete && eff_role !== orig_role;
			const other_role =
				eff_role === "invoice" ? "previous_notice" : "invoice";
			const move_btn_label =
				other_role === "invoice" ? "⇄ فاتورة" : "⇄ إشعار سابق";
			const draggable_attr =
				can_manage && !pending_delete ? 'draggable="true"' : "";

			const card_classes = [
				"archive-attachment-item",
				"archive-existing-document",
				"archive-doc-card",
				can_manage && !pending_delete ? "is-draggable" : "",
				is_pending_move ? "is-pending-reclassify" : "",
				pending_delete ? "is-pending-delete" : "",
			]
				.filter(Boolean)
				.join(" ");

			buckets[eff_role].push(`
				<div
					class="${card_classes}"
					${draggable_attr}
					data-drag-kind="saved"
					data-drag-id="${this.escape_attribute(document.name)}"
					data-source-role="${eff_role}"
				>
					<div class="archive-file-info">
						${
							can_manage && !pending_delete
								? `<span class="archive-doc-drag-handle" title="${__("اسحب لنقل الملف إلى الخانة الأخرى")}">⋮⋮</span>`
								: ""
						}
						<div class="archive-file-icon">${this.escape_value(extension)}</div>
						<div>
							<div
								class="archive-file-name"
								title="${this.escape_attribute(file_name)}"
							>
								${this.escape_value(file_name)}
							</div>
							<div class="archive-file-size">
								${this.escape_value(this.get_shared_doc_role_label(eff_role))} · ${is_pending_move ? "سيُعاد تسميته تلقائياً عند الحفظ" : "محفوظ"}
							</div>
						</div>
					</div>

					<div class="archive-attachment-actions">
						${
							document.is_new_invoice
								? `<span class="archive-existing-badge archive-new-invoice-badge">فاتورة جديدة</span>`
								: ""
						}
						${
							pending_delete
								? `<span class="text-danger" style="font-weight:700;">سيتم الحذف عند الحفظ</span>`
								: is_pending_move
									? `<span class="archive-existing-badge archive-pending-move-badge" title="${this.escape_attribute(`سيُنقل من ${this.get_shared_doc_role_label(orig_role)} إلى ${this.get_shared_doc_role_label(eff_role)} ويُعاد تسميته تلقائياً عند الحفظ`)}">⇄ سيُنقل عند الحفظ</span>`
									: `<span class="archive-existing-badge">✓ محفوظ</span>`
						}
						${
							file_url && this.permissions.can_preview_attachments
								? `
									<button
										type="button"
										class="btn btn-default btn-sm archive-preview-shared-document"
										data-shared-document-name="${this.escape_attribute(document.name)}"
									>
										${frappe.utils.icon("view", "sm")}
										<span>عرض</span>
									</button>
								`
								: ""
						}
						${
							file_url
								? `
									<button
										type="button"
										class="btn btn-default btn-sm archive-download-shared-document"
										data-shared-document-name="${this.escape_attribute(document.name)}"
									>
										${frappe.utils.icon("download", "sm")}
										<span>تنزيل</span>
									</button>
								`
								: ""
						}
						${
							can_manage && !pending_delete
								? (
									is_pending_move
										? `
											<button
												type="button"
												class="btn btn-default btn-sm archive-doc-undo-move-btn archive-undo-shared-reclassify"
												data-shared-document-name="${this.escape_attribute(document.name)}"
												title="${__("التراجع عن نقل التصنيف")}"
											>
												تراجع عن النقل
											</button>
										`
										: `
											<button
												type="button"
												class="btn btn-default btn-sm archive-doc-quick-move-btn archive-quick-move-shared-doc"
												data-drag-kind="saved"
												data-drag-id="${this.escape_attribute(document.name)}"
												data-target-role="${other_role}"
												title="${this.escape_attribute(`نقل إلى ${this.get_shared_doc_role_label(other_role)}`)}"
											>
												${move_btn_label}
											</button>
										`
								)
								: ""
						}
						${
							can_manage
								? (
									pending_delete
										? `
											<button
												type="button"
												class="btn btn-default btn-sm archive-undo-shared-document-delete"
												data-shared-document-name="${this.escape_attribute(document.name)}"
											>
												تراجع
											</button>
										`
										: `
											<button
												type="button"
												class="btn btn-default btn-sm archive-mark-shared-document-delete"
												data-shared-document-name="${this.escape_attribute(document.name)}"
											>
												إزالة
											</button>
										`
								)
								: ""
						}
					</div>
				</div>
			`);
		});

		pending_shared_files.forEach((entry, index) => {
			const file = entry?.file || entry;
			if (!file) {
				return;
			}
			const eff_role = this.normalize_shared_doc_role(entry?.document_role);
			const other_role =
				eff_role === "invoice" ? "previous_notice" : "invoice";
			const move_btn_label =
				other_role === "invoice" ? "⇄ فاتورة" : "⇄ إشعار سابق";
			const draggable_attr = can_manage ? 'draggable="true"' : "";

			buckets[eff_role].push(`
				<div
					class="archive-attachment-item archive-pending-document archive-doc-card ${can_manage ? "is-draggable" : ""}"
					${draggable_attr}
					data-drag-kind="pending"
					data-drag-id="${index}"
					data-source-role="${eff_role}"
				>
					<div class="archive-file-info">
						${
							can_manage
								? `<span class="archive-doc-drag-handle" title="${__("اسحب لنقل الملف إلى الخانة الأخرى")}">⋮⋮</span>`
								: ""
						}
						<div class="archive-file-icon">${this.escape_value(this.file_extension(file.name))}</div>
						<div>
							<div
								class="archive-file-name"
								title="${this.escape_attribute(file.name)}"
							>
								${this.escape_value(file.name)}
							</div>
							<div class="archive-file-size">
								${this.escape_value(this.format_size(file.size))} · ${this.escape_value(this.get_shared_doc_role_label(eff_role))} · بانتظار الحفظ
							</div>
						</div>
					</div>

					<div class="archive-attachment-actions">
						<span class="archive-existing-badge archive-pending-new-badge">جديد</span>
						${
							can_manage
								? `
									<button
										type="button"
										class="btn btn-default btn-sm archive-doc-quick-move-btn archive-quick-move-shared-doc"
										data-drag-kind="pending"
										data-drag-id="${index}"
										data-target-role="${other_role}"
										title="${this.escape_attribute(`نقل إلى ${this.get_shared_doc_role_label(other_role)}`)}"
									>
										${move_btn_label}
									</button>
								`
								: ""
						}
						<button
							type="button"
							class="btn btn-default btn-sm archive-remove-pending-shared"
							data-index="${index}"
						>
							إزالة
						</button>
					</div>
				</div>
			`);
		});

		for (const role of ["invoice", "previous_notice"]) {
			const $bucket_list = $panel.find(`[data-role-list="${role}"]`);
			if (!buckets[role].length) {
				$bucket_list.html(`
					<div class="archive-doc-bucket-empty">
						${
							role === "invoice"
								? "لا توجد ملفات في فاتورة العملية"
								: "لا توجد ملفات في إشعار سابق للعملية"
						}
					</div>
				`);
			} else {
				$bucket_list.html(buckets[role].join(""));
			}
		}

		// Final Swift Strip (Part-specific, never mixed inside invoice/previous_notice buckets)
		const $swift_strip = $panel.find(".archive-final-swift-strip");
		const $swift_list = $panel.find(".archive-final-swift-strip-list");
		if (!final_swift_files.length) {
			$swift_strip.prop("hidden", true);
			$swift_list.empty();
		} else {
			$swift_strip.prop("hidden", false);
			const swift_rows = [];
			final_swift_files.forEach((file) => {
				const file_url = file.file || "";
				const file_name = file.file_name || this.get_file_name(file_url);
				const extension = this.file_extension(file_name);
				const pending_delete = this.deleted_attachment_names.has(file.name);

				swift_rows.push(`
					<div class="archive-attachment-item archive-existing-document archive-final-swift-document">
						<div class="archive-file-info">
							<div class="archive-file-icon">${this.escape_value(extension)}</div>
							<div>
								<div class="archive-file-name">${this.escape_value(file_name)}</div>
								<div class="archive-file-size">السويفت النهائي · خاص بهذا الجزء</div>
							</div>
						</div>
						<div class="archive-attachment-actions">
							<span class="archive-existing-badge">سويفت نهائي</span>
							${
								file_url && this.permissions.can_preview_attachments
									? `
										<button
											type="button"
											class="btn btn-default btn-sm archive-preview-attachment"
											data-attachment-name="${this.escape_attribute(file.name)}"
										>
											${frappe.utils.icon("view", "sm")}
											<span>عرض</span>
										</button>
									`
									: ""
							}
							${
								file_url && this.permissions.can_manage_attachments
									? `
										<button
											type="button"
											class="btn btn-default btn-sm archive-download-attachment"
											data-attachment-name="${this.escape_attribute(file.name)}"
										>
											${frappe.utils.icon("download", "sm")}
											<span>تنزيل</span>
										</button>
									`
									: ""
							}
							${
								this.permissions.can_manage_attachments
									? (
										pending_delete
											? `
												<span class="text-danger">سيتم الحذف عند الحفظ</span>
												<button
													type="button"
													class="btn btn-default btn-sm archive-undo-final-swift-delete"
													data-attachment-name="${this.escape_attribute(file.name)}"
												>
													تراجع
												</button>
											`
											: `
												<button
													type="button"
													class="btn btn-default btn-sm archive-mark-final-swift-delete"
													data-attachment-name="${this.escape_attribute(file.name)}"
												>
													إزالة
												</button>
											`
									)
									: ""
							}
						</div>
					</div>
				`);
			});
			$swift_list.html(swift_rows.join(""));
		}

		// Drag handlers on cards
		$panel
			.find('.archive-doc-card[draggable="true"]')
			.off(".archiveSharedCardDnd")
			.on("dragstart.archiveSharedCardDnd", (event) => {
				const $card = $(event.currentTarget);
				const kind = $card.attr("data-drag-kind");
				const id = $card.attr("data-drag-id");
				const source_role = $card.attr("data-source-role");
				this._dragging_shared_item = { kind, id, source_role };
				$card.addClass("is-dragging-card");
				const dt = event.originalEvent?.dataTransfer;
				if (dt) {
					dt.effectAllowed = "move";
					try {
						dt.setData("text/plain", JSON.stringify(this._dragging_shared_item));
					} catch (e) {
						// ignore
					}
				}
			})
			.on("dragend.archiveSharedCardDnd", (event) => {
				$(event.currentTarget).removeClass("is-dragging-card");
				this._dragging_shared_item = null;
				$panel
					.find(".archive-doc-bucket")
					.removeClass("is-drag-over-internal is-drag-over-files");
				$panel.find(".archive-shared-documents-dropzone").removeClass("is-dragging");
			});

		// Quick Move button
		$panel
			.find(".archive-quick-move-shared-doc")
			.off(".archiveSharedQuickMove")
			.on("click.archiveSharedQuickMove", (event) => {
				const $btn = $(event.currentTarget);
				this.move_shared_item_to_role(
					{
						kind: $btn.attr("data-drag-kind"),
						id: $btn.attr("data-drag-id"),
					},
					$btn.attr("data-target-role")
				);
			});

		// Undo Reclassify button
		$panel
			.find(".archive-undo-shared-reclassify")
			.off(".archiveSharedQuickMove")
			.on("click.archiveSharedQuickMove", (event) => {
				const doc_name = $(event.currentTarget).attr("data-shared-document-name");
				this.undo_saved_doc_reclassify(doc_name);
			});

		// Remove Pending Shared Document
		$panel
			.find(".archive-remove-pending-shared")
			.off(".archiveSharedDocumentsView")
			.on("click.archiveSharedDocumentsView", (event) => {
				const index = Number($(event.currentTarget).data("index"));
				this.remove_pending_shared_file(index);
			});

		// Mark persisted Shared Document for deletion
		$panel
			.find(".archive-mark-shared-document-delete")
			.off(".archiveSharedDocumentPendingDelete")
			.on("click.archiveSharedDocumentPendingDelete", (event) => {
				const document_name = $(event.currentTarget).attr(
					"data-shared-document-name"
				);
				if (!document_name) return;
				this.deleted_shared_document_names.add(document_name);
				this.reclassified_shared_document_roles.delete(document_name);
				this.render_operation_documents();
			});

		// Undo persisted Shared Document deletion
		$panel
			.find(".archive-undo-shared-document-delete")
			.off(".archiveSharedDocumentPendingDelete")
			.on("click.archiveSharedDocumentPendingDelete", (event) => {
				const document_name = $(event.currentTarget).attr(
					"data-shared-document-name"
				);
				if (!document_name) return;
				this.deleted_shared_document_names.delete(document_name);
				this.render_operation_documents();
			});

		// Mark Final Swift for deletion
		$panel
			.find(".archive-mark-final-swift-delete")
			.off(".archiveFinalSwiftPendingDelete")
			.on("click.archiveFinalSwiftPendingDelete", (event) => {
				const attachment_name = $(event.currentTarget).attr("data-attachment-name");
				if (!attachment_name) return;
				this.deleted_attachment_names.add(attachment_name);
				this.render_operation_documents();
			});

		// Undo Final Swift deletion
		$panel
			.find(".archive-undo-final-swift-delete")
			.off(".archiveFinalSwiftPendingDelete")
			.on("click.archiveFinalSwiftPendingDelete", (event) => {
				const attachment_name = $(event.currentTarget).attr("data-attachment-name");
				if (!attachment_name) return;
				this.deleted_attachment_names.delete(attachment_name);
				this.render_operation_documents();
			});

		// Legacy immediate remove handlers (kept for safety)
		$panel
			.find(".archive-remove-shared-document")
			.off(".archiveRemoveOperationDocument")
			.on("click.archiveRemoveOperationDocument", (event) => {
				const $button = $(event.currentTarget);
				this.confirm_remove_operation_document({
					shared_document_name: $button.attr("data-shared-document-name"),
					file_name: $button.attr("data-file-name"),
					is_final_swift: false,
					$button,
				});
			});

		$panel
			.find(".archive-remove-final-swift")
			.off(".archiveRemoveOperationDocument")
			.on("click.archiveRemoveOperationDocument", (event) => {
				const $button = $(event.currentTarget);
				this.confirm_remove_operation_document({
					attachment_name: $button.attr("data-attachment-name"),
					file_name: $button.attr("data-file-name"),
					is_final_swift: true,
					$button,
				});
			});
	}


	confirm_remove_operation_document(
		{
			attachment_name = null,
			shared_document_name = null,
			file_name = "",
			is_final_swift = false,
			$button = null,
		}
	) {

		const safe_file_name =
			this.escape_value(
				file_name
				|| "الملف"
			);


		const message =
			is_final_swift
				? `
					هل تريد إزالة السويفت النهائي
					<strong>${safe_file_name}</strong>؟
					<br><br>
					إذا كان هذا آخر سويفت نهائي للعملية،
					فستعود العملية إلى قائمة العمليات
					التي ليس لها سويفت نهائي.
				`
				: `
					هل تريد حذف المستند
					<strong>${safe_file_name}</strong>؟
					<br><br>
					هذا المستند مشترك على مستوى العملية الأصلية،
					وسيختفي من جميع أجزائها.
				`;


		frappe.confirm(
			message,
			() => {
				this.remove_operation_document(
					{
						attachment_name:
							attachment_name,

						shared_document_name:
							shared_document_name,

						is_final_swift:
							is_final_swift,

						$button:
							$button,
					}
				);
			}
		);
	}


	async remove_operation_document(
		{
			attachment_name = null,
			shared_document_name = null,
			is_final_swift = false,
			$button = null,
		}
	) {

		const original_html =
			$button?.length
				? $button.html()
				: "";


		if ($button?.length) {

			$button
				.prop(
					"disabled",
					true
				)
				.html(
					"جاري الإزالة..."
				);
		}


		try {

			const response =
				await frappe.call({
					method:
						"archive.api.operations.remove_operation_document",

					type:
						"POST",

					args: {
						operation_name:
							this.operation.name,

						attachment_name:
							attachment_name,

						shared_document_name:
							shared_document_name,
					},
				});


			const result =
				response.message
				|| {};


			// ====================================================
			// Current Part
			// ====================================================

			if (
				result.operation
			) {

				this.operation =
					result.operation;


				this.final_swift_files =
					Array.from(
						this.operation
							.final_swift_files
						|| []
					);
				this.render_status_info_section();
			}


			// ====================================================
			// Group
			// ====================================================

			if (
				result.group
			) {

				this.group =
					result.group;


				this.shared_documents =
					Array.from(
						result.group
							.shared_documents
						|| []
					);

				this.invoice_documents_limit =
					Number(
						result.group
							.invoice_documents_limit
						|| this.invoice_documents_limit
						|| 10
					);

				this.previous_notice_documents_limit =
					Number(
						result.group
							.previous_notice_documents_limit
						|| this.previous_notice_documents_limit
						|| 10
					);

				this.shared_documents_limit =
					Number(
						result.group
							.shared_documents_limit
						|| (
							this.invoice_documents_limit
							+ this.previous_notice_documents_limit
						)
					);
			}


			// ====================================================
			// Final Swift business state
			// ====================================================

			if (
				result.final_swift
			) {

				this.final_swift =
					result.final_swift;
			}


			// ====================================================
			// Refresh document box
			// ====================================================

			this.render_operation_documents();


			frappe.show_alert({
				message:
					is_final_swift
						? __(
							"تم إزالة السويفت النهائي."
						)
						: __(
							"تم حذف المستند."
						),

				indicator:
					"green",
			});


			// ====================================================
			// Refresh parent operation list + counters
			//
			// مهم جداً للـFinal Swift:
			// إذا أصبح العدد = 0، ستنتقل العملية
			// إلى قائمة العمليات بدون سويفت نهائي.
			// ====================================================

			if (
				typeof this.options
					.on_saved
				=== "function"
			) {

				await this.options
					.on_saved(
						this.operation
					);
			}

		}

		catch (error) {

			console.error(
				"Operation document removal failed:",
				error
			);


			frappe.msgprint({
				title:
					__(
						"تعذر إزالة المستند"
					),

				message:
					error?.message
					||
					__(
						"حدث خطأ أثناء إزالة المستند."
					),

				indicator:
					"red",
			});

		}

		finally {

			if (
				$button?.length
				&&
				$.contains(
					document,
					$button[0]
				)
			) {

				$button
					.prop(
						"disabled",
						false
					)
					.html(
						original_html
					);
			}
		}
	}



	

	async upload_file(
			file
		) {

			// ========================================================
			// Validate local File
			// ========================================================

			if (
				!file
				||
				!file.name
			) {

				throw new Error(
					"بيانات الملف غير صحيحة."
				);
			}


			if (
				!Number(
					file.size
				)
			) {

				throw new Error(
					`الملف فارغ ولا يمكن رفعه: ${file.name}`
				);
			}


			// ========================================================
			// Frappe upload payload
			// ========================================================

			const form_data =
				new FormData();


			form_data.append(
				"file",
				file,
				file.name
			);


			form_data.append(
				"is_private",
				"1"
			);


			/*
			* مهم للملفات مثل Word وExcel
			* وللتوافق مع مسار Create الحديث.
			*/
			form_data.append(
				"total_file_size",
				String(
					file.size
				)
			);


			// ========================================================
			// Upload
			// ========================================================

			const response =
				await fetch(
					"/api/method/upload_file",
					{
						method:
							"POST",

						headers: {
							"X-Frappe-CSRF-Token":
								frappe.csrf_token,
						},

						body:
							form_data,
					}
				);


			let result = {};


			try {

				result =
					await response.json();

			}

			catch {

				throw new Error(
					`فشل رفع الملف: ${file.name}`
				);
			}


			if (
				!response.ok
				||
				result.exc
				||
				!result.message
			) {

				console.error(
					"View file upload failed:",
					{
						file:
							file.name,

						size:
							file.size,

						type:
							file.type,

						response:
							result,
					}
				);


				throw new Error(
					result.message
					||
					`فشل رفع الملف: ${file.name}`
				);
			}


			return result.message;
		}


		async upload_file_once(
			file
		) {

			// ========================================================
			// Browser File identity
			//
			// يمنع رفع نفس Local File أكثر من مرة
			// أثناء عمر الـDialog.
			// ========================================================

			const key =
				this.file_key(
					file
				);


			if (
				this.uploaded_files.has(
					key
				)
			) {

				return this.uploaded_files.get(
					key
				);
			}


			// ========================================================
			// Upload once
			// ========================================================

			const result =
				await this.upload_file(
					file
				);


			/*
			* File.name هو الهوية الحقيقية
			* لسجل File في Frappe.
			*
			* file_url ليس Unique.
			*/
			const uploaded = {
				file_id:
					result.name,

				file_url:
					result.file_url,

				file_name:
					result.file_name
					|| file.name,
			};


			if (
				!uploaded.file_id
				||
				!uploaded.file_url
			) {

				throw new Error(
					`بيانات الملف المرفوع غير مكتملة: ${file.name}`
				);
			}


			this.uploaded_files.set(
				key,
				uploaded
			);


			return uploaded;
		}


		async upload_new_attachments() {

			const uploaded =
				[];


			for (
				const file
				of this.new_attachments
			) {

				const result =
					await this.upload_file_once(
						file
					);


				uploaded.push(
					result
				);
			}


			return uploaded;
		}

		async upload_pending_shared_documents() {

			const uploaded =
				[];


			for (
				const entry
				of this.pending_shared_files
			) {
				const file = entry && entry.file ? entry.file : entry;
				const document_role = this.normalize_shared_doc_role(
					entry?.document_role
				);

				const result =
					await this.upload_file_once(
						file
					);


				uploaded.push({
					...result,
					document_role,
				});
			}


			return uploaded;
		}


		get_uploaded_for_local_files(
			files
		) {

			const uploaded =
				[];


			for (
				const file
				of (
					files
					|| []
				)
			) {

				const item =
					this.uploaded_files.get(
						this.file_key(
							file
						)
					);


				if (item) {

					uploaded.push(
						item
					);
				}
			}


			return uploaded;
		}


		clear_uploaded_cache_for_local_files(
			files
		) {

			for (
				const file
				of (
					files
					|| []
				)
			) {

				this.uploaded_files.delete(
					this.file_key(
						file
					)
				);
			}
		}


		async cleanup_uploaded_files(
			uploaded
		) {

			if (
				!uploaded?.length
			) {
				return;
			}


			// ========================================================
			// Exact File identities only
			//
			// لا ننظف بواسطة file_url.
			// ========================================================

			const file_ids =
				uploaded
					.map(
						(item) =>
							item.file_id
					)
					.filter(
						Boolean
					);


			if (
				!file_ids.length
			) {
				return;
			}


			try {

				await frappe.call({
					method:
						"archive.api.operations.delete_temporary_files",

					type:
						"POST",

					args: {
						file_ids:
							file_ids,
					},
				});

			}

			catch (error) {

				console.error(
					"View temporary file cleanup failed:",
					error
				);
			}
		}
	render_attachments() {
		const $list =
			this.$body.find(
				".archive-attachments-list"
			);


		const visible_existing =
			this.existing_attachments
				.filter(
					(item) =>
						!this
							.deleted_attachment_names
							.has(
								item.name
							)
				);


		const count =
			visible_existing.length
			+
			this.new_attachments.length;


		this.$body
			.find(
				".archive-attachment-counter"
			)
			.text(
				count === 1
					? "1 مرفق"
					: `${count} مرفقات`
			);


		const rows = [];


		/*
		* ======================================================
		* Existing attachments
		* ======================================================
		*/

		this.existing_attachments
			.forEach(
				(item) => {

					const deleted =
						this
							.deleted_attachment_names
							.has(
								item.name
							);

					const file_url =
						item.file || "";

					const file_name =
						item.file_name
						||
						this.get_file_name(
							file_url
						);

					const extension =
						this.file_extension(
							file_name
						);


					rows.push(`
						<div
							class="
								archive-attachment-item
								${deleted
									? "is-pending-delete"
									: ""
								}
							"
						>

							<div class="archive-file-info">

								<div class="archive-file-icon">
									${this.escape_value(
										extension
									)}
								</div>


								<div>

									<div class="archive-file-name">
										${this.escape_value(
											file_name
										)}
									</div>


									${
										item.is_extraction_source
											? `
												<div class="archive-file-size">
													مصدر استخراج البيانات
												</div>
											`
											: ""
									}


									${
										item.is_final_swift
											? `
												<div class="archive-file-size">
													السويفت النهائي
												</div>
											`
											: ""
									}


									${
										deleted
											? `
												<div class="archive-file-size">
													سيتم الحذف عند حفظ التعديلات
												</div>
											`
											: ""
									}

								</div>

							</div>


							<div
								class="archive-attachment-actions"
								>

								${
								file_url
								&&
								!deleted
								&&
								this.permissions
									.can_preview_attachments
									? `
										<button
											type="button"
											class="
												btn
												btn-default
												btn-sm
												archive-preview-attachment
											"
											data-attachment-name="${this.escape_attribute(
												item.name
											)}"
										>
											${frappe.utils.icon(
												"view",
												"sm"
											)}
											<span>
												عرض
											</span>
										</button>
									`
									: ""
							}

								${
								file_url
								&&
								!deleted
								&&
								this.permissions
									.can_manage_attachments
									? `
										<button
											type="button"
											class="
												btn
												btn-default
												btn-sm
												archive-download-attachment
											"
											data-attachment-name="${this.escape_attribute(
												item.name
											)}"
										>
											${frappe.utils.icon(
												"download",
												"sm"
											)}
											<span>
												تنزيل
											</span>
										</button>
									`
									: ""
							}


								${
									this.permissions
										.can_manage_attachments
									&&
									!item
										.is_extraction_source
										? (
											deleted
												? `
													<button
														type="button"
														class="
															btn
															btn-default
															btn-sm
															archive-restore-existing-attachment
														"
														data-name="${this.escape_attribute(
															item.name
														)}"
													>
														تراجع
													</button>
												`
												: `
													<button
														type="button"
														class="
															btn
															btn-default
															btn-sm
															archive-delete-existing-attachment
														"
														data-name="${this.escape_attribute(
															item.name
														)}"
													>
														حذف
													</button>
												`
										)
										: ""
								}

							</div>

						</div>
					`);
				}
			);


		/*
		* ======================================================
		* New attachments
		* ======================================================
		*/

		this.new_attachments
			.forEach(
				(file, index) => {

					rows.push(`
						<div
							class="
								archive-attachment-item
								is-new
							"
						>

							<div class="archive-file-info">

								<div class="archive-file-icon">
									${this.escape_value(
										this.file_extension(
											file.name
										)
									)}
								</div>


								<div>

									<div class="archive-file-name">
										${this.escape_value(
											file.name
										)}
									</div>

									<div class="archive-file-size">
										مرفق جديد — سيتم حفظه عند حفظ التعديلات
									</div>

								</div>

							</div>


							<div
								class="archive-attachment-actions"
							>

								<button
									type="button"
									class="
										btn
										btn-default
										btn-sm
										archive-remove-new-attachment
									"
									data-index="${index}"
								>
									إزالة
								</button>

							</div>

						</div>
					`);
				}
			);


		if (!rows.length) {
			$list.html(`
				<div class="archive-no-attachments">
					لا توجد مرفقات
				</div>
			`);

			return;
		}


		$list.html(
			rows.join("")
		);


		/*
		* Existing delete
		*/
		$list
			.find(
				".archive-delete-existing-attachment"
			)
			.on(
				"click",
				(event) => {

					const name =
						$(event.currentTarget)
							.data("name");


					const attachment =
						this.existing_attachments
							.find(
								(item) =>
									item.name
									=== name
							);


					if (attachment) {
						this
							.mark_existing_attachment_deleted(
								attachment
							);
					}
				}
			);


		/*
		* Restore existing
		*/
		$list
			.find(
				".archive-restore-existing-attachment"
			)
			.on(
				"click",
				(event) => {

					const name =
						$(event.currentTarget)
							.data("name");

					this
						.restore_existing_attachment(
							name
						);
				}
			);


		/*
		* Remove unsaved new attachment
		*/
		$list
			.find(
				".archive-remove-new-attachment"
			)
			.on(
				"click",
				(event) => {

					const index =
						Number(
							$(event.currentTarget)
								.data("index")
						);

					this
						.remove_new_attachment(
							index
						);
				}
			);
	}


	// get_values() {
	// 	const values = {};

	// 	this.editable_fields
	// 		.forEach(
	// 			(fieldname) => {

	// 				const control =
	// 					this.controls[
	// 						fieldname
	// 					];

	// 				if (!control) {
	// 					return;
	// 				}

	// 				values[
	// 					fieldname
	// 				] =
	// 					control.get_value();
	// 			}
	// 		);

	// 	return values;
	// }\
	get_values() {

		const values = {};


		this.editable_fields
			.forEach(
				(fieldname) => {

					const control =
						this.controls[
							fieldname
						];


					if (!control) {
						return;
					}


					values[
						fieldname
					] =
						fieldname === "final_swift_required"
							? (Number(control.get_value() || 0) ? 0 : 1)
							: control.get_value();
				}
			);


		// ========================================================
		// Operation Number
		//
		// له مسار Backend خاص ولا يدخل في
		// MANUAL_EDITABLE_FIELDS العادية.
		// ========================================================

		if (
			Boolean(
				this.permissions?.can_edit_manual_fields
				?? this.permissions?.can_edit
			)
			&&
			!Boolean(
				this.operation
					?.is_blocked_operation
			)
			&&
			this.controls.operation_no
		) {

			values.operation_no =
				this.controls
					.operation_no
					.get_value();
		}

		if (
			this.can_mark_incomplete_invoice()
			&& this.controls.is_incomplete_invoice
		) {
			values.is_incomplete_invoice =
				Number(
					this.controls.is_incomplete_invoice.get_value()
					|| 0
				)
					? 1
					: 0;
		}


		return values;
	}

	clear_saved_re_extraction_state() {

		// ========================================================
		// الملف أصبح مرتبطاً بالعملية في Backend.
		//
		// لذلك:
		// - لا نستدعي cleanup_uploaded_files()
		// - فقط نحذف حالته المحلية والـcache.
		// ========================================================

		const local_file =
			this.pending_extraction_file;


		if (local_file) {

			this.uploaded_files.delete(
				this.file_key(
					local_file
				)
			);
		}


		this.pending_extraction_file =
			null;

		this.pending_extraction_uploaded =
			null;

		this.pending_extracted_data =
			{};

		this.pending_extraction_original_values =
			{};
	}

	async confirm_operation_number_change(
		values
	) {

		const old_operation_no =
			String(
				this.operation
					?.operation_no
				|| ""
			).trim();


		const new_operation_no =
			String(
				values
					?.operation_no
				|| ""
			).trim();


		// ========================================================
		// No value
		// ========================================================

		if (!new_operation_no) {

			frappe.msgprint({
				title:
					__("رقم العملية مطلوب"),

				message:
					__(
						"يجب إدخال رقم العملية قبل الحفظ."
					),

				indicator:
					"red",
			});


			return false;
		}


		// ========================================================
		// Raw value unchanged
		// ========================================================

		if (
			new_operation_no
			===
			old_operation_no
		) {
			return true;
		}


		// ========================================================
		// Lookup normalized number + Target Group
		// ========================================================

		const response =
			await frappe.call({
				method:
					"archive.api.operation_documents.lookup_operation_numbers",

				type:
					"GET",

				args: {
					query:
						new_operation_no,

					limit:
						8,

					fiscal_year:
						this.operation?.fiscal_year,
				},
			});


		const lookup =
			response.message
			|| {};


		const current_normalized =
			String(
				this.operation
					?.operation_no_normalized
				|| ""
			).trim();


		const new_normalized =
			String(
				lookup.normalized_query
				|| ""
			).trim();


		// ========================================================
		// Invalid number
		// ========================================================

		if (!new_normalized) {

			frappe.msgprint({
				title:
					__("رقم العملية غير صالح"),

				message:
					__(
						"رقم العملية الجديد غير صالح."
					),

				indicator:
					"red",
			});


			return false;
		}


		// ========================================================
		// Same normalized identity
		//
		// مثال:
		// ١٢٣ == 123
		// لا يوجد تغيير حقيقي.
		// ========================================================

		if (
			current_normalized
			&&
			current_normalized
			===
			new_normalized
		) {
			return true;
		}


		// ========================================================
		// Do not combine number change with Re-extraction.
		// ========================================================

		if (
			this.pending_extraction_file
		) {

			frappe.msgprint({
				title:
					__("احفظ كل تعديل بشكل مستقل"),

				message:
					__(
						"لا يمكن تغيير رقم العملية وإعادة استخراج البيانات في نفس الحفظ. احفظ أحد التعديلين أولاً ثم نفّذ الآخر."
					),

				indicator:
					"orange",
			});


			return false;
		}


		// ========================================================
		// Do not combine number change with Shared Documents edits.
		//
		// Backend يحمي نفس القاعدة أيضاً.
		// ========================================================

		const has_shared_changes =
			Boolean(
				this.pending_shared_files
					?.length
			)
			||
			Boolean(
				this.deleted_shared_document_names
					?.size
			)
			||
			Boolean(
				this.get_reclassify_shared_documents_payload().length
			);


		if (has_shared_changes) {

			frappe.msgprint({
				title:
					__("احفظ كل تعديل بشكل مستقل"),

				message:
					__(
						"لا يمكن تغيير رقم العملية وإضافة أو حذف مستندات مشتركة في نفس الحفظ. احفظ تغيير رقم العملية أولاً ثم عدّل المستندات المشتركة."
					),

				indicator:
					"orange",
			});


			return false;
		}


		const exact =
			lookup.exact
			|| null;


		const target_exists =
			Boolean(
				exact
			);


		const source_parts_count =
			Number(
				this.group
					?.parts_count
				|| 0
			);


		const source_documents_count =
			Number(
				this.group
					?.shared_documents_count
				??
				this.shared_documents
					?.length
				??
				0
			);


		const target_documents_count =
			Number(
				exact
					?.documents_count
				|| 0
			);


		const max_documents =
			Number(
				lookup.max_documents
				|| 10
			);


		// ========================================================
		// Source واحدة + Target موجود:
		// Shared Documents ستندمج.
		// تحقق مبكر من الحد 10.
		// ========================================================

		if (
			source_parts_count === 1
			&&
			target_exists
			&&
			(
				source_documents_count
				+
				target_documents_count
			)
			>
			max_documents
		) {

			frappe.msgprint({
				title:
					__("لا يمكن تغيير رقم العملية"),

				message:
					__(
						"لا يمكن ضم العملية إلى الرقم الجديد لأن عدد المستندات المشتركة بعد الدمج سيصبح {0}، بينما الحد الأقصى هو {1}."
					).format(
						source_documents_count
						+
						target_documents_count,

						max_documents
					),

				indicator:
					"red",
			});


			return false;
		}


		const escape =
			(value) =>
				frappe.utils.escape_html(
					String(
						value
						|| ""
					)
				);


		const old_number =
			escape(
				old_operation_no
			);


		const target_number =
			escape(
				exact
					?.operation_no
				||
				new_operation_no
			);


		let message = "";


		// ========================================================
		// CASE 1
		// Source فيها عدة Parts + Target موجود
		// ========================================================

		if (
			source_parts_count > 1
			&&
			target_exists
		) {

			message = `
				<p>
					سيتم تغيير رقم هذه العملية من
					<b>${old_number}</b>
					إلى
					<b>${target_number}</b>
					وضمها كجزء إضافي للرقم الموجود.
				</p>

				<p>
					سيتم اعتماد <b>تاريخ الطلب</b>
					من العملية الأصلية للرقم الجديد.
				</p>

				<p>
					ملف الاستخراج والسويفت النهائي
					سيبقيان مع هذه العملية.
				</p>

				<p>
					<b>المستندات المشتركة لن تنتقل</b>
					وستبقى مرتبطة بالرقم
					<b>${old_number}</b>.
				</p>

				<p>
					هل تريد المتابعة وحفظ التغييرات؟
				</p>
			`;
		}


		// ========================================================
		// CASE 2
		// Source فيها عدة Parts + Target جديد
		// ========================================================

		else if (
			source_parts_count > 1
			&&
			!target_exists
		) {

			message = `
				<p>
					سيتم تغيير رقم هذه العملية من
					<b>${old_number}</b>
					إلى رقم جديد
					<b>${target_number}</b>.
				</p>

				<p>
					سيتم فصل هذه العملية عن الأجزاء
					الأخرى المرتبطة بالرقم القديم.
				</p>

				<p>
					ملف الاستخراج والسويفت النهائي
					سيبقيان مع هذه العملية.
				</p>

				<p>
					<b>المستندات المشتركة لن تنتقل</b>
					وستبقى مع الأجزاء المرتبطة بالرقم
					<b>${old_number}</b>.
				</p>

				<p>
					هل تريد المتابعة وحفظ التغييرات؟
				</p>
			`;
		}


		// ========================================================
		// CASE 3
		// Source فيها Part واحدة + Target موجود
		// ========================================================

		else if (
			source_parts_count === 1
			&&
			target_exists
		) {

			message = `
				<p>
					رقم العملية
					<b>${target_number}</b>
					موجود مسبقاً.
				</p>

				<p>
					سيتم ضم هذه العملية إليه واعتماد
					<b>تاريخ الطلب من العملية الأصلية</b>
					للرقم الجديد.
				</p>

				<p>
					ملف الاستخراج والسويفت النهائي
					سيبقيان مع هذه العملية.
				</p>

				<p>
					سيتم أيضاً نقل
					<b>${source_documents_count}</b>
					من المستندات المشتركة من الرقم
					<b>${old_number}</b>
					إلى الرقم
					<b>${target_number}</b>.
				</p>

				<p>
					هل تريد المتابعة وحفظ التغييرات؟
				</p>
			`;
		}


		// ========================================================
		// CASE 4
		// Source فيها Part واحدة + Target جديد
		// ========================================================

		else {

			message = `
				<p>
					سيتم تغيير رقم العملية من
					<b>${old_number}</b>
					إلى
					<b>${target_number}</b>.
				</p>

				<p>
					هذه هي العملية الوحيدة المرتبطة
					بالرقم الحالي، لذلك ستبقى ملفات
					الاستخراج والسويفت النهائي
					والمستندات المشتركة مرتبطة بها.
				</p>

				<p>
					هل تريد المتابعة وحفظ التغييرات؟
				</p>
			`;
		}


		return await new Promise(
			(resolve) => {

				frappe.confirm(
					message,

					() => {
						resolve(
							true
						);
					},

					() => {
						resolve(
							false
						);
					}
				);
			}
		);
	}


	async save() {

		// ========================================================
		// Capabilities
		// ========================================================

		const can_edit =
			Boolean(
				this.permissions
					.can_edit
			);


		const can_manage_attachments =
			Boolean(
				this.permissions
					.can_manage_attachments
			);


		const can_re_extract =
			Boolean(
				this.permissions
					.can_re_extract
			);


		// ========================================================
		// Pending states
		// ========================================================

		// const has_pending_re_extraction =
		// 	Boolean(
		// 		this.pending_extraction_file
		// 	);
			

		const has_existing_extraction_source =
			this.has_persisted_extraction_source();


		const has_pending_extraction_file =
			Boolean(
				this.pending_extraction_file
			);


		const has_pending_missing_extraction_source =
			Boolean(
				has_pending_extraction_file
				&&
				!has_existing_extraction_source
			);


		const has_pending_re_extraction =
			Boolean(
				has_pending_extraction_file
				&&
				has_existing_extraction_source
			);


		const has_pending_shared_documents =
			Boolean(
				this.pending_shared_files.length
			);
		

		const has_pending_shared_deletions =
			Boolean(
				this.deleted_shared_document_names.size
			);

		const reclassify_shared_documents =
			this.get_reclassify_shared_documents_payload();

		const has_pending_shared_reclassifications =
			Boolean(
				reclassify_shared_documents.length
			);


		// ========================================================
		// Shared Documents permission
		// ========================================================

		if (
			(
				has_pending_shared_documents
				||
				has_pending_shared_deletions
				||
				has_pending_shared_reclassifications
			)
			&&
			!can_manage_attachments
		) {

			frappe.msgprint({
				title:
					__("غير مسموح"),

				message:
					__(
						"ليس لديك صلاحية إضافة أو حذف أو تعديل تصنيف مستندات العملية."
					),

				indicator:
					"red",
			});


			return;
		}

		if (
			has_pending_missing_extraction_source
			&&
			!can_manage_attachments
		) {

			frappe.msgprint({
				title:
					__("غير مسموح"),

				message:
					__(
						"ليس لديك صلاحية إرفاق ملف استخراج لهذه العملية."
					),

				indicator:
					"red",
			});


			return;
		}
		// ========================================================
		// Re-extraction validation
		// ========================================================

		if (
			has_pending_re_extraction
		) {

			if (
				!can_re_extract
			) {

				frappe.msgprint({
					title:
						__("غير مسموح"),

					message:
						__(
							"ليس لديك صلاحية إعادة استخراج بيانات هذه العملية."
						),

					indicator:
						"red",
				});


				return;
			}


			/*
			* المستخدم اختار PDF لكنه لم يشغل
			* Parser بعد.
			*/
			if (
				!this.pending_extraction_uploaded
					?.file_id
				||
				!this.pending_extraction_uploaded
					?.file_url
				||
				!Object.keys(
					this.pending_extracted_data
					|| {}
				).length
			) {

				frappe.msgprint({
					title:
						__("استخراج البيانات مطلوب"),

					message:
						__(
							"اضغط «استخراج البيانات» أولاً لمراجعة البيانات المستخرجة قبل الحفظ."
						),

					indicator:
						"orange",
				});


				return;
			}
		}


		// ========================================================
		// Nothing actionable
		// ========================================================

		if (
			!has_pending_re_extraction
			&&
			!has_pending_shared_documents
			&&
			!has_pending_shared_deletions
			&&
			!has_pending_shared_reclassifications
			&&
			!can_edit
			&&
			!can_manage_attachments
		) {
			return;
		}


		// ========================================================
		// Manual editable values
		// ========================================================

		const values =
			can_edit
				? this.get_values()
				: {};

		if (
			can_edit
			&& !Boolean(Number(this.operation?.is_blocked_operation || 0))
			&& (
				Object.prototype.hasOwnProperty.call(values, "customer_rate")
				|| Object.prototype.hasOwnProperty.call(values, "customer_rate_currency")
				|| (
					this.editable_fields?.has("customer_rate")
					&& String(this.operation?.customer_rate_currency || "").trim() === "سعودي"
				)
			)
		) {
			const final_currency = String(
				Object.prototype.hasOwnProperty.call(values, "customer_rate_currency")
					? values.customer_rate_currency
					: (this.operation?.customer_rate_currency || "")
			).trim();
			const final_rate = Object.prototype.hasOwnProperty.call(values, "customer_rate")
				? values.customer_rate
				: this.operation?.customer_rate;
			const bounds_check = this.evaluate_saudi_customer_rate_bounds(
				final_currency,
				final_rate,
				{ allow_incomplete: false }
			);
			if (!bounds_check.valid) {
				this.render_saudi_customer_rate_error(bounds_check.message);
				this.controls?.customer_rate?.$input?.trigger("focus");
				return;
			}
			this.render_saudi_customer_rate_error("");
		}

		if (
			!Boolean(Number(this.operation?.is_blocked_operation || 0))
			&& (
				has_pending_re_extraction
				|| (
					can_edit
					&& (
						Object.prototype.hasOwnProperty.call(values, "bank_transfer_rate")
						|| this.editable_fields?.has("bank_transfer_rate")
					)
				)
			)
		) {
			const final_bank_rate =
				Object.prototype.hasOwnProperty.call(values, "bank_transfer_rate")
					? values.bank_transfer_rate
					: (
						has_pending_re_extraction
						&& Object.prototype.hasOwnProperty.call(
							this.pending_extracted_data || {},
							"bank_transfer_rate"
						)
							? this.pending_extracted_data.bank_transfer_rate
							: this.operation?.bank_transfer_rate
					);
			const bank_bounds_check = this.evaluate_bank_transfer_rate_bounds(
				final_bank_rate,
				{
					allow_incomplete: false,
					force_check: Boolean(has_pending_re_extraction),
				}
			);
			if (!bank_bounds_check.valid) {
				this.render_bank_transfer_rate_error(bank_bounds_check.message);
				this.controls?.bank_transfer_rate?.$input?.trigger("focus");
				return;
			}
			this.render_bank_transfer_rate_error("");
		}

		if (
			!Boolean(Number(this.operation?.is_blocked_operation || 0))
			&& (
				has_pending_re_extraction
				|| (
					can_edit
					&& (
						Object.prototype.hasOwnProperty.call(values, "sender_account")
						|| this.editable_fields?.has("sender_account")
					)
				)
			)
		) {
			const final_sender_account =
				Object.prototype.hasOwnProperty.call(values, "sender_account")
					? values.sender_account
					: (
						has_pending_re_extraction
						&& Object.prototype.hasOwnProperty.call(
							this.pending_extracted_data || {},
							"sender_account"
						)
							? this.pending_extracted_data.sender_account
							: this.operation?.sender_account
					);
			const sender_account_check = this.evaluate_sender_account(
				final_sender_account,
				{
					allow_empty: false,
					force_check: Boolean(has_pending_re_extraction),
				}
			);
			if (!sender_account_check.valid) {
				this.render_sender_account_error(sender_account_check.message);
				this.controls?.sender_account?.$input?.trigger("focus");
				return;
			}
			this.render_sender_account_error("");
		}

		if (
			can_edit
			&& Object.prototype.hasOwnProperty.call(values, "swift_code")
		) {
			const submitted_swift = String(values.swift_code ?? "").replace(/\s+/g, "").toUpperCase();
			const original_swift = String(this.operation?.swift_code ?? "").replace(/\s+/g, "").toUpperCase();
			values.swift_code = submitted_swift;
			if (
				submitted_swift
				&& submitted_swift !== original_swift
				&& !/^[A-Za-z0-9]{8,11}$/.test(submitted_swift)
			) {
				frappe.msgprint({
					title: __("رمز السويفت غير صحيح"),
					message: __("يوجد خطأ في رمز السويفت؛ بعد إزالة المسافات يجب ألا يقل عن 8 خانات وألا يزيد عن 11 خانة من الأحرف أو الأرقام."),
					indicator: "orange",
				});
				this.controls.swift_code?.$input?.trigger("focus");
				return;
			}
			if (this.controls.swift_code && this.controls.swift_code.get_value() !== submitted_swift) {
				this.controls.swift_code.set_value(submitted_swift);
			}
			const current_country = String(this.controls.country?.get_value?.() ?? this.controls.country?.value ?? "").trim();
			if (submitted_swift && submitted_swift !== original_swift && !current_country) {
				frappe.msgprint({
					title: __("رمز السويفت غير صحيح"),
					message: __("رمز السويفت المدخل لا يحتوي على رمز دولة صحيح في الخانة الخامسة والسادسة."),
					indicator: "orange",
				});
				this.controls.swift_code?.$input?.trigger("focus");
				return;
			}
		}

		// ========================================================
		// Re-extraction values
		//
		// operation_no لا يدخل في مسار إعادة الاستخراج.
		// لكن إذا عدله المستخدم فعلاً في نفس الجلسة، لا نتجاهل
		// التغيير بصمت؛ نطلب منه حفظ تغيير الرقم أولاً.
		// ========================================================

		let re_extraction_values =
			{
				...values,
			};


		if (
			has_pending_re_extraction
			&&
			Object.prototype
				.hasOwnProperty.call(
					re_extraction_values,
					"operation_no"
				)
		) {

			const submitted_operation_no =
				String(
					re_extraction_values
						.operation_no
					|| ""
				).trim();

			const current_operation_no =
				String(
					this.operation
						?.operation_no
					|| ""
				).trim();


			if (
				submitted_operation_no
				!==
				current_operation_no
			) {

				frappe.msgprint({
					title:
						__(
							"تغيير رقم العملية"
						),

					message:
						__(
							"لا يمكن تغيير رقم العملية وإعادة استخراج البيانات في نفس الحفظ. احفظ تغيير رقم العملية أولاً، ثم افتح العملية ونفّذ إعادة الاستخراج."
						),

					indicator:
						"orange",
				});


				return;
			}


			delete re_extraction_values
				.operation_no;
		}
		// ========================================================
		// Operation Number confirmation
		//
		// لا نرفع أي ملفات ولا نغيّر أي شيء
		// قبل أن يؤكد المستخدم.
		// ========================================================

		// if (can_edit) {

		// 	const confirmed =
		// 		await this
		// 			.confirm_operation_number_change(
		// 				values
		// 			);


		// 	if (!confirmed) {
		// 		return;
		// 	}
		// }
		if (
			can_edit
			&&
			!has_pending_re_extraction
		) {

			const confirmed =
				await this
					.confirm_operation_number_change(
						values
					);

			if (!confirmed) {
				return;
			}
		}


		const button =
			this.dialog
				.get_primary_btn();


		if (
			button?.length
		) {

			button.prop(
				"disabled",
				true
			);
		}


		// ========================================================
		// Legacy normal attachments
		// ========================================================

		let uploaded =
			[];


		try {

			// ====================================================
			// Upload NEW Shared Documents
			//
			// الرفع يحدث الآن فقط عند Save.
			// ====================================================

			const shared_documents =
				has_pending_shared_documents
					? await this
						.upload_pending_shared_documents()
					: [];
			let missing_extraction_upload =
				null;


			if (
				has_pending_missing_extraction_source
			) {

				missing_extraction_upload =
					await this.upload_file_once(
						this.pending_extraction_file
					);


				this.pending_extraction_uploaded =
					missing_extraction_upload;
			}


			let response;


			// ====================================================
			// PATH A
			// Re-extraction + optional Shared Documents
			// ====================================================

			if (
				has_pending_re_extraction
			) {

				const pending_upload =
					this.pending_extraction_uploaded;


				response =
					await frappe.call({
						method:
							"archive.api.operations.save_operation_re_extraction",

						type:
							"POST",

						args: {
							operation_name:
								this.operation.name,

							values:
    							re_extraction_values,

							shared_documents:
								shared_documents,

							delete_shared_document_names:
								Array.from(
									this.deleted_shared_document_names
								),

							reclassify_shared_documents:
								reclassify_shared_documents,

							file_id:
								pending_upload.file_id,

							file_url:
								pending_upload.file_url,
						},
					});
			}


			// ====================================================
			// PATH B
			// Normal View save + optional Shared Documents
			// ====================================================

			else {

				/*
				* Legacy generic attachments.
				*
				* القسم غير ظاهر حالياً،
				* لكن نبقي سلوكه الحالي.
				*/
				if (
					can_manage_attachments
					&&
					this.new_attachments.length
				) {

					uploaded =
						await this
							.upload_new_attachments();
				}


				response =
					await frappe.call({
						method:
							"archive.api.operations.save_operation_view_changes",

						type:
							"POST",

						args: {
							operation_name:
								this.operation.name,

							values:
								values,

							shared_documents:
								shared_documents,

							delete_shared_document_names:
								Array.from(
									this.deleted_shared_document_names
								),

							reclassify_shared_documents:
								reclassify_shared_documents,

							new_attachments:
								uploaded,

							delete_attachment_names:
								Array.from(
									this.deleted_attachment_names
								),
							extraction_file_id:
								missing_extraction_upload
									?.file_id
								|| null,

							extraction_file_url:
								missing_extraction_upload
									?.file_url
								|| null,
						},
					});
			}


			// ========================================================
			// Response
			// ========================================================

			const result =
				response.message
				|| {};


			if (
				result.operation
			) {

				this.operation =
					result.operation;
				this.render_status_info_section();
			}

			if (
				result.final_swift
			) {

				this.final_swift =
					result.final_swift;
			}


			// ========================================================
			// Refresh Group Snapshot
			//
			// Backend يرجع Group بعد إنشاء AOD الجديدة.
			// ========================================================

			if (
				result.group
			) {

				this.group =
					result.group;


				this.shared_documents =
					Array.from(
						result.group
							.shared_documents
						|| []
					);

				this.invoice_documents_limit =
					Number(
						result.group
							.invoice_documents_limit
						|| this.invoice_documents_limit
						|| 10
					);

				this.previous_notice_documents_limit =
					Number(
						result.group
							.previous_notice_documents_limit
						|| this.previous_notice_documents_limit
						|| 10
					);

				this.shared_documents_limit =
					Number(
						result.group
							.shared_documents_limit
						|| (
							this.invoice_documents_limit
							+ this.previous_notice_documents_limit
						)
					);
			}


			// ========================================================
			// Refresh returned permissions
			// ========================================================

			if (
				result.permissions
				&&
				typeof result.permissions
					=== "object"
			) {

				this.permissions = {
					...this.permissions,
					...result.permissions,
				};


				this.editable_fields =
					new Set(
						this.permissions
							.editable_fields
						|| []
					);
			}


			// ========================================================
			// Shared uploads after successful Backend transaction
			//
			// الملفات التي أنشأت AOD أصبحت مرتبطة
			// ولن يحذفها cleanup.
			//
			// أي Upload زائد تم Dedup بواسطة domain
			// سيبقى unattached، وهنا ننظفه.
			// ========================================================

			const shared_uploaded =
				this.get_uploaded_for_local_files(
					this.pending_shared_files
				);


			if (
				shared_uploaded.length
			) {

				await this.cleanup_uploaded_files(
					shared_uploaded
				);
			}


			this.clear_uploaded_cache_for_local_files(
				this.pending_shared_files
			);


			this.pending_shared_files =
				[];

			this.deleted_shared_document_names.clear();
			this.reclassified_shared_document_roles.clear();
			this._dragging_shared_item = null;
			// ========================================================
			// Re-extraction successfully committed
			// ========================================================

			if (
				has_pending_extraction_file
			) {

				this.clear_saved_re_extraction_state();
			}


			// ========================================================
			// Success message
			// ========================================================

			let success_message =
				`تم حفظ تعديلات ${this.operation.name}`;


			if (
				has_pending_re_extraction
				&&
				has_pending_shared_documents
			) {

				success_message =
					`تم حفظ إعادة الاستخراج والمستندات المشتركة للعملية ${this.operation.name}`;
			}
			else if (
				has_pending_missing_extraction_source
			) {

				success_message =
					`تم إرفاق ملف الاستخراج وحفظ تعديلات ${this.operation.name}`;
			}

			else if (
				has_pending_re_extraction
			) {

				success_message =
					`تم حفظ إعادة استخراج بيانات ${this.operation.name}`;
			}

			else if (
				has_pending_shared_documents
				||
				has_pending_shared_reclassifications
			) {

				success_message =
					`تم حفظ مستندات العملية ${this.operation.name}`;
			}


			frappe.show_alert({
				message:
					success_message,

				indicator:
					"green",
			});


			// ========================================================
			// Close
			// ========================================================

			this.dialog.hide();


			// ========================================================
			// Parent refresh callback
			// ========================================================

			if (
				typeof this.options
					.on_saved
				=== "function"
			) {

				await this.options
					.on_saved(
						this.operation
					);
			}

		}

		catch (error) {

			// ========================================================
			// Shared Documents failure
			//
			// ننظف كل Upload نجح حتى لو فشل رفع ملف
			// لاحق في القائمة.
			//
			// Browser Files تبقى في pending_shared_files
			// ليتمكن المستخدم من Retry.
			// ========================================================

			const shared_uploaded =
				this.get_uploaded_for_local_files(
					this.pending_shared_files
				);


			/*
			* إذا كان هناك Re-extraction Pending،
			* لا نحذف file_id الخاص به هنا.
			*
			* هذا احتياط إضافي حتى يبقى Retry
			* لإعادة الاستخراج ممكناً.
			*/
			const extraction_file_id =
				this.pending_extraction_uploaded
					?.file_id
				|| null;


			const shared_only_uploaded =
				shared_uploaded.filter(
					(item) =>
						item.file_id
						!==
						extraction_file_id
				);


			if (
				shared_only_uploaded.length
			) {

				await this.cleanup_uploaded_files(
					shared_only_uploaded
				);
			}


			/*
			* نمسح Cache الخاص بالـShared Files فقط،
			* حتى يعاد رفعها فعلياً في Retry.
			*/
			for (
				const file
				of this.pending_shared_files
			) {

				const key =
					this.file_key(
						file
					);


				const item =
					this.uploaded_files.get(
						key
					);


				if (
					!item
					||
					item.file_id
					!==
					extraction_file_id
				) {

					this.uploaded_files.delete(
						key
					);
				}
			}


			// ========================================================
			// Legacy normal attachment failure
			// ========================================================

			if (
				!has_pending_re_extraction
				&&
				uploaded.length
			) {

				await this
					.cleanup_uploaded_files(
						uploaded
					);
			}


			console.error(
				has_pending_re_extraction
					? "Operation re-extraction save failed:"
					: "Operation view save failed:",
				error
			);


			frappe.msgprint({
				title:
					has_pending_re_extraction
						? __(
							"تعذر حفظ إعادة الاستخراج"
						)
						: __(
							"تعذر حفظ التعديلات"
						),

				message:
					error?.message
					||
					(
						has_pending_re_extraction
							? __(
								"حدث خطأ أثناء حفظ إعادة استخراج بيانات العملية."
							)
							: __(
								"حدث خطأ أثناء حفظ تعديلات العملية."
							)
					),

				indicator:
					"red",
			});

		}

		finally {

			if (
				button?.length
			) {

				button.prop(
					"disabled",
					false
				);
			}
		}
	}


	get_file_name(
		file_url
	) {
		if (!file_url) {
			return "ملف";
		}

		const clean_url =
			String(
				file_url
			).split("?")[0];

		const parts =
			clean_url.split("/");

		const name =
			parts[
				parts.length - 1
			] || "ملف";

		try {
			return decodeURIComponent(
				name
			);
		} catch (error) {
			return name;
		}
	}


	file_extension(
		file_name
	) {
		const parts =
			String(
				file_name || ""
			).split(".");

		if (
			parts.length < 2
		) {
			return "FILE";
		}

		return (
			parts
				.pop()
				.toUpperCase()
				.slice(0, 4)
		);
	}


	escape_value(
		value
	) {
		if (
			value === null ||
			value === undefined ||
			value === ""
		) {
			return "—";
		}

		return frappe.utils
			.escape_html(
				String(value)
					.trim()
			);
	}


	escape_attribute(
		value
	) {
		return frappe.utils
			.escape_html(
				String(
					value || ""
				)
			);
	}
};