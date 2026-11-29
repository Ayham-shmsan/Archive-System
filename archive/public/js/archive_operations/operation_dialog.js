frappe.provide("archive.ui");

archive.ui.OperationDialog = class OperationDialog {
	constructor(options = {}) {
		this.options = options || {};
		this.fiscal_context = this.options.fiscal_context || null;
		this.saudi_customer_rate_bounds =
			this.options.saudi_customer_rate_bounds || null;
		this.bank_transfer_rate_bounds =
			this.options.bank_transfer_rate_bounds || null;
		this.sender_account_validation =
			this.options.sender_account_validation || { enabled: false };
		this._saudi_rate_invalid = false;
		this._bank_rate_invalid = false;
		this._sender_account_invalid = false;
		this.extraction_file = null;
		this.existing_shared_documents = [];
		this.pending_shared_files = [];
		this.reclassified_shared_document_roles = new Map();
		this._dragging_shared_item = null;
		this.can_manage_attachments = Boolean(
			this.options.can_manage_attachments
		);
		this.operation_group_context = null;
		this.operation_number_context_key = null;
		
		this.operation_number_lookup_request_id = 0;
		this.operation_number_lookup_timer = null;

		this.operation_number_suggestions = [];
		this.operation_number_suggestion_index = -1;
		this.selected_operation_number_key = null;

		this.operation_number_lookup_cache =
			new Map();
		this.current_fiscal_year = "";
		this.request_date_locked_by_group = false;

		this.invoice_documents_limit = Number(
			this.options.shared_document_limits?.invoice || 10
		);
		this.previous_notice_documents_limit = Number(
			this.options.shared_document_limits?.previous_notice || 10
		);
		this.shared_documents_limit =
			this.invoice_documents_limit + this.previous_notice_documents_limit;
		this.controls = {};

		this.customer_rate_manual_value =
			"";

		this.customer_rate_last_currency =
			"";

		this.updating_customer_rate_mode =
			false;

		this.uploaded_files =
			new Map();


		this.make_dialog();
		this.render();
	}

	shared_file_key(file) {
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
		for (const doc of this.existing_shared_documents || []) {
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
			(this.existing_shared_documents || []).map((d) => [d.name, d])
		);
		for (const [doc_name, target_role] of this.reclassified_shared_document_roles.entries()) {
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
		const safe_title = frappe.utils.escape_html(title);
		const safe_subtitle = frappe.utils.escape_html(subtitle);
		return `
			<div
				class="archive-doc-bucket archive-doc-bucket--${role}"
				data-doc-role="${role}"
			>
				<div class="archive-doc-bucket-header">
					<div class="archive-doc-bucket-title-wrap">
						<span class="archive-doc-bucket-icon">${icon_svg}</span>
						<div>
							<div class="archive-doc-bucket-title">${safe_title}</div>
							<div class="archive-doc-bucket-subtitle">${safe_subtitle}</div>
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
					⇄ أفلت هنا لنقل الملف إلى «${safe_title}»
				</div>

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
						<div class="archive-upload-title">إضافة إلى ${safe_title}</div>
						<div class="archive-upload-help">اسحب الملفات هنا أو اضغط للاختيار</div>
					</div>
				</div>

				<div
					class="archive-doc-bucket-list"
					data-role-list="${role}"
				></div>
			</div>
		`;
	}

	move_shared_item_to_role(item, target_role) {
		if (!item) {
			return;
		}
		const clean_target = this.normalize_shared_doc_role(target_role);

		if (item.kind === "saved") {
			if (!this.can_manage_attachments) {
				frappe.show_alert({
					message: __("ليس لديك صلاحية تغيير تصنيف المستندات المحفوظة مسبقاً."),
					indicator: "red",
				});
				return;
			}
			const doc = (this.existing_shared_documents || []).find(
				(d) => d.name === item.id
			);
			if (!doc) {
				return;
			}
			const orig_role = this.get_saved_doc_original_role(doc);
			const cur_role = this.get_saved_doc_effective_role(doc);
			if (cur_role === clean_target) {
				return;
			}
			if (clean_target === orig_role) {
				this.reclassified_shared_document_roles.delete(doc.name);
				this.render_shared_documents();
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
			this.render_shared_documents();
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
			this.render_shared_documents();
		}
	}

	undo_saved_doc_reclassify(doc_name) {
		if (!doc_name || !this.reclassified_shared_document_roles?.has(doc_name)) {
			return;
		}
		this.reclassified_shared_document_roles.delete(doc_name);
		this.render_shared_documents();
	}

	get_operation_number_input_value() {

		const operation_no =
			this.controls.operation_no;


		if (!operation_no?.$input) {
			return "";
		}


		return String(
			operation_no.$input.val()
			|| ""
		).trim();
	}

	get_selected_fiscal_year() {
		const ctrl = this.controls?.fiscal_year;
		const val = String(ctrl?.get_value?.() || ctrl?.$input?.val?.() || "").trim();
		if (val) {
			return val;
		}
		const allowed = Array.isArray(this.fiscal_context?.allowed_add_years)
			? this.fiscal_context.allowed_add_years
			: [];
		return String(
			this.fiscal_context?.default_add_fiscal_year
			|| allowed[0]
			|| ""
		).trim();
	}

	normalize_operation_no_client(value) {
		let val = String(value || "").trim();
		if (!val) {
			return "";
		}
		const arabicDigits = "٠١٢٣٤٥٦٧٨٩";
		const easternDigits = "۰۱۲۳۴۵۶۷۸۹";
		val = val.replace(/[٠-٩]/g, (d) => String(arabicDigits.indexOf(d)));
		val = val.replace(/[۰-۹]/g, (d) => String(easternDigits.indexOf(d)));
		val = val.replace(/\s+/g, "");
		return val.toUpperCase();
	}

	build_operation_number_cache_key(fiscal_year, query) {
		const fy = String(fiscal_year || "").trim();
		const norm = this.normalize_operation_no_client(query);
		return `${fy}::${norm}`;
	}


	reset_operation_number_context({
		clear_pending = false,
		preserve_manual_request_date = false,
	} = {}) {

		this.operation_group_context =
			null;
			
		this.operation_number_context_key =
			null;
		this.selected_operation_number_key =
			null;

		this.existing_shared_documents =
			[];
		this.reclassified_shared_document_roles.clear();
		const request_date =
			this.controls.request_date;


		if (request_date) {
			const should_reset_date =
				!preserve_manual_request_date
				|| this.request_date_locked_by_group
				|| !String(request_date.get_value?.() || "").trim();

			request_date.df.read_only =
				0;
			this.request_date_locked_by_group =
				false;

			if (should_reset_date) {
				request_date.set_value(
					frappe.datetime.get_today()
				);
			}

			request_date.refresh();
		}


		if (clear_pending) {

			this.pending_shared_files =
				[];
		}


		this.render_operation_context();

		this.render_shared_documents();

		this.sync_incomplete_invoice_control_state();
	}

	apply_operation_number_lookup(
		result,
		{
			commit_exact = false,
		} = {}
	) {

		result =
			result || {};


		// ========================================================
		// Suggestions
		//
		// تظهر أثناء الكتابة دائماً.
		// ========================================================

		this.operation_number_suggestions =
			Array.isArray(
				result.suggestions
			)
				? result.suggestions
				: [];


		this.operation_number_suggestion_index =
			-1;


		if (result.invoice_documents_limit) {
			this.invoice_documents_limit = Number(result.invoice_documents_limit);
		}
		if (result.previous_notice_documents_limit) {
			this.previous_notice_documents_limit = Number(
				result.previous_notice_documents_limit
			);
		}
		if (typeof result.can_manage_attachments === "boolean") {
			this.can_manage_attachments = result.can_manage_attachments;
		}

		this.shared_documents_limit =
			Number(
				result.max_documents
				|| (
					this.invoice_documents_limit
					+ this.previous_notice_documents_limit
				)
			);


		// ========================================================
		// مجرد كتابة الرقم
		//
		// إذا كان خيار «السماح بتكرار رقم العملية» مفعّلاً مسبقاً،
		// نثبّت سياق المجموعة فوراً عند التطابق التام حتى تظهر
		// مستندات الجزء الأول في الخانتين مباشرة.
		// ========================================================

		const is_dup_checked = Boolean(
			Number(
				this.controls.allow_duplicate_operation_no?.get_value()
				|| 0
			)
		);

		if (!commit_exact && !(is_dup_checked && result.exact)) {
			this.render_operation_number_suggestions();

			return;
		}


		// ========================================================
		// Explicit selection
		// ========================================================

		const exact =
			result.exact;


		if (!exact) {

			this.operation_group_context =
				null;

			this.operation_number_context_key =
				null;

			this.selected_operation_number_key =
				null;

			this.existing_shared_documents =
				[];
			this.reclassified_shared_document_roles.clear();
			const request_date =
				this.controls.request_date;


			if (request_date) {
				const should_reset_date =
					this.request_date_locked_by_group
					|| !String(request_date.get_value?.() || "").trim();

				request_date.df.read_only =
					0;
				this.request_date_locked_by_group =
					false;

				if (should_reset_date) {
					request_date.set_value(
						frappe.datetime.get_today()
					);
				}

				request_date.refresh();
			}
			this.render_operation_context();

			this.render_shared_documents();

			this.render_operation_number_suggestions();

			this.sync_incomplete_invoice_control_state();

			return;
		}


		const prev_group = this.operation_group_context?.operation_group || null;
		this.operation_group_context =
			exact;


		this.operation_number_context_key =
			exact.operation_no_normalized
			|| result.normalized_query
			|| null;


		this.selected_operation_number_key =
			this.operation_number_context_key;


		this.existing_shared_documents =
			Array.isArray(
				exact.documents
			)
				? exact.documents
				: [];
		if (prev_group !== exact.operation_group) {
			this.reclassified_shared_document_roles.clear();
		}
		const request_date =
			this.controls.request_date;


		if (request_date) {

			request_date.set_value(
				exact.request_date
				|| ""
			);

			request_date.df.read_only =
				1;
			this.request_date_locked_by_group =
				true;

			request_date.refresh();
		}


		this.render_operation_context();

		this.render_shared_documents();

		this.render_operation_number_suggestions();

		this.sync_incomplete_invoice_control_state();
	}


	


	async fetch_operation_number_lookup(
		query,
		{
			commit_exact = false,
		} = {}
	){

		const value =
			String(
				query || ""
			).trim();
		const fiscal_year =
			this.get_selected_fiscal_year();


		/*
		* كل تغير في الحقل يبطل
		* أي Request أقدم،
		* حتى عندما تصبح القيمة فارغة.
		*/
		const request_id =
			++this.operation_number_lookup_request_id;


		if (!value || !fiscal_year) {

			this.operation_number_suggestions =
				[];

			this.operation_number_suggestion_index =
				-1;

			this.operation_group_context =
				null;

			this.operation_number_context_key =
				null;

			this.existing_shared_documents =
				[];
			this.reclassified_shared_document_roles.clear();

			this.render_operation_number_suggestions();

			this.render_operation_context();

			this.render_shared_documents();

			return;
		}


		const cache_key =
			this.build_operation_number_cache_key(
				fiscal_year,
				value
			);

		/*
		* Cache داخل عمر الـDialog فقط ومقيد بالسنة المالية والرقم الموحد.
		*/
		if (
			this.operation_number_lookup_cache.has(
				cache_key
			)
		) {

			const cached =
				this.operation_number_lookup_cache.get(
					cache_key
				);


			if (
				request_id
				===
				this.operation_number_lookup_request_id
				&& fiscal_year === this.get_selected_fiscal_year()
			) {

				this.apply_operation_number_lookup(
					cached,
					{
						commit_exact:
							commit_exact,
					}
				);
			}


			return;
		}


		try {

			const response =
				await frappe.call({

					method:
						"archive.api.operation_documents.lookup_operation_numbers",

					args: {
						query:
							value,

						limit:
							8,

						fiscal_year:
							fiscal_year,
					},
				});



			if (
				request_id
				!==
				this.operation_number_lookup_request_id
				|| fiscal_year !== this.get_selected_fiscal_year()
			) {
				return;
			}


			const result =
				response.message || {};

			if (
				result.fiscal_year
				&& String(result.fiscal_year).trim() !== fiscal_year
			) {
				return;
			}


			this.operation_number_lookup_cache.set(
				cache_key,
				result
			);


			this.apply_operation_number_lookup(
				result,
				{
					commit_exact:
						commit_exact,
				}
			);

		}

		catch (error) {

			if (
				request_id
				!==
				this.operation_number_lookup_request_id
			) {
				return;
			}


			console.error(
				"Operation number lookup failed:",
				error
			);


			this.operation_number_suggestions =
				[];

			this.render_operation_number_suggestions();
		}
	}

	bind_operation_number_lookup() {

		const operation_no =
			this.controls.operation_no;


		if (!operation_no?.$input) {
			return;
		}


		this.place_operation_number_suggestions();


		let previous_value =
			this.get_operation_number_input_value();


		operation_no.$input
			.off(
				".archiveOperationNumberLookup"
			)


			.on(
				"input.archiveOperationNumberLookup",
				() => {

					const value =
						this.get_operation_number_input_value();


					clearTimeout(
						this.operation_number_lookup_timer
					);


					/*
					* تغير الرقم يعني تغير سياق
					* المستندات المشتركة.
					*
					* ملف الاستخراج والبيانات
					* لا يتم لمسها.
					*/
					if (
						value
						!==
						previous_value
					) {
						const had_existing_group = Boolean(
							this.operation_group_context?.exists
						);

						this.reset_operation_number_context({
							clear_pending:
								had_existing_group,
						});


						previous_value =
							value;
					}


					/*
					* إبطال أي Lookup سابق فوراً،
					* وليس بعد انتهاء الـDebounce.
					*/
					this.operation_number_lookup_request_id++;


					if (!value) {

						this.operation_number_suggestions =
							[];

						this.render_operation_number_suggestions();

						return;
					}


					this.operation_number_lookup_timer =
						setTimeout(
							() => {
								const is_dup = Boolean(
									Number(
										this.controls.allow_duplicate_operation_no?.get_value()
										|| 0
									)
								);
								this.fetch_operation_number_lookup(
									value,
									{
										commit_exact: is_dup,
									}
								);

							},
							180
						);
				}
			)


			.on(
				"keydown.archiveOperationNumberLookup",
				(event) => {

					const suggestions =
						this.operation_number_suggestions;


					if (!suggestions.length) {
						return;
					}


					if (
						event.key
						===
						"ArrowDown"
					) {

						event.preventDefault();


						this.operation_number_suggestion_index =
							Math.min(
								this.operation_number_suggestion_index
									+ 1,

								suggestions.length
									- 1
							);


						this.render_operation_number_suggestions();

						return;
					}


					if (
						event.key
						===
						"ArrowUp"
					) {

						event.preventDefault();


						this.operation_number_suggestion_index =
							Math.max(
								this.operation_number_suggestion_index
									- 1,

								0
							);


						this.render_operation_number_suggestions();

						return;
					}


					if (
						event.key
						===
						"Enter"
					) {

						let index =
							this.operation_number_suggestion_index;


						/*
						* إذا لم يتحرك المستخدم بالأسهم،
						* نبحث عن اقتراح مطابق تماماً
						* لما كتبه.
						*/
						if (index < 0) {

							const typed_value =
								this.get_operation_number_input_value();


							index =
								suggestions.findIndex(
									(item) =>
										String(
											item.value || ""
										).trim()
										===
										typed_value
								);
						}


						/*
						* وإذا كانت نتيجة واحدة فقط،
						* Enter يختارها مباشرة.
						*/
						if (
							index < 0
							&&
							suggestions.length
							===
							1
						) {

							index = 0;
						}


						if (index >= 0) {

							event.preventDefault();

							this.select_operation_number_suggestion(
								index
							);
						}


						return;
					}


					if (
						event.key
						===
						"Escape"
					) {

						this.hide_operation_number_suggestions();
					}
				}
			)


			.on(
				"blur.archiveOperationNumberLookup",
				() => {

					setTimeout(
						() => {

							this.hide_operation_number_suggestions();

						},
						120
					);
				}
			);
	}


	is_allowed_shared_file(file) {

		const name =
			String(
				file?.name || ""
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
	render_shared_documents() {
		const $panel = this.$body.find(".archive-shared-documents-panel");
		if (!$panel.length) {
			return;
		}

		const can_manage_saved = Boolean(this.can_manage_attachments);
		const invoice_count = this.get_bucket_effective_count("invoice");
		const prev_count = this.get_bucket_effective_count("previous_notice");
		const invoice_limit = this.get_bucket_limit("invoice");
		const prev_limit = this.get_bucket_limit("previous_notice");
		const total = invoice_count + prev_count;
		const total_limit = invoice_limit + prev_limit;

		$panel
			.find(".archive-shared-documents-counter")
			.text(`${total} / ${total_limit}`);

		$panel
			.find('[data-role-counter="invoice"]')
			.text(`${invoice_count} / ${invoice_limit}`)
			.toggleClass("is-over-limit", invoice_count > invoice_limit);

		$panel
			.find('[data-role-counter="previous_notice"]')
			.text(`${prev_count} / ${prev_limit}`)
			.toggleClass("is-over-limit", prev_count > prev_limit);

		const buckets = {
			invoice: [],
			previous_notice: [],
		};

		(this.existing_shared_documents || []).forEach((document) => {
			const file_name = document.file_name || "ملف";
			const orig_role = this.get_saved_doc_original_role(document);
			const eff_role = this.get_saved_doc_effective_role(document);
			const is_pending_move = eff_role !== orig_role;
			const other_role =
				eff_role === "invoice" ? "previous_notice" : "invoice";
			const move_btn_label =
				other_role === "invoice" ? "⇄ فاتورة" : "⇄ إشعار سابق";
			const draggable_attr = can_manage_saved ? 'draggable="true"' : "";
			const card_classes = [
				"archive-attachment-item",
				"archive-existing-document",
				"archive-doc-card",
				can_manage_saved ? "is-draggable" : "",
				is_pending_move ? "is-pending-reclassify" : "",
			]
				.filter(Boolean)
				.join(" ");

			buckets[eff_role].push(`
				<div
					class="${card_classes}"
					${draggable_attr}
					data-drag-kind="saved"
					data-drag-id="${frappe.utils.escape_html(document.name || "")}"
					data-source-role="${eff_role}"
				>
					<div class="archive-file-info">
						${
							can_manage_saved
								? `<span class="archive-doc-drag-handle" title="${__("اسحب لنقل الملف إلى الخانة الأخرى")}">⋮⋮</span>`
								: ""
						}
						<div class="archive-file-icon">${this.get_document_extension(file_name)}</div>
						<div>
							<div
								class="archive-file-name"
								title="${frappe.utils.escape_html(file_name)}"
							>
								${frappe.utils.escape_html(file_name)}
							</div>
							<div class="archive-file-size">
								${frappe.utils.escape_html(this.get_shared_doc_role_label(eff_role))} · ${is_pending_move ? "سيُعاد تسميته تلقائياً عند الحفظ" : "مضاف مسبقاً"}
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
							is_pending_move
								? `<span class="archive-existing-badge archive-pending-move-badge" title="${frappe.utils.escape_html(`سيُنقل من ${this.get_shared_doc_role_label(orig_role)} إلى ${this.get_shared_doc_role_label(eff_role)} ويُعاد تسميته تلقائياً عند الحفظ`)}">⇄ سيُنقل عند الحفظ</span>`
								: `<span class="archive-existing-badge">✓ محفوظ</span>`
						}
						<a
							class="btn btn-default btn-sm"
							href="${frappe.utils.escape_html(document.file || "")}"
							download="${frappe.utils.escape_html(file_name)}"
						>
							تنزيل
						</a>
						${
							can_manage_saved
								? (
									is_pending_move
										? `
											<button
												type="button"
												class="btn btn-default btn-sm archive-doc-undo-move-btn archive-undo-shared-reclassify"
												data-shared-document-name="${frappe.utils.escape_html(document.name || "")}"
											>
												تراجع عن النقل
											</button>
										`
										: `
											<button
												type="button"
												class="btn btn-default btn-sm archive-doc-quick-move-btn archive-quick-move-shared-doc"
												data-drag-kind="saved"
												data-drag-id="${frappe.utils.escape_html(document.name || "")}"
												data-target-role="${other_role}"
												title="${frappe.utils.escape_html(`نقل إلى ${this.get_shared_doc_role_label(other_role)}`)}"
											>
												${move_btn_label}
											</button>
										`
								)
								: ""
						}
					</div>
				</div>
			`);
		});

		(this.pending_shared_files || []).forEach((entry, index) => {
			const file = entry && entry.file ? entry.file : entry;
			if (!file) {
				return;
			}
			const eff_role = this.normalize_shared_doc_role(entry?.document_role);
			const other_role =
				eff_role === "invoice" ? "previous_notice" : "invoice";
			const move_btn_label =
				other_role === "invoice" ? "⇄ فاتورة" : "⇄ إشعار سابق";

			buckets[eff_role].push(`
				<div
					class="archive-attachment-item archive-pending-document archive-doc-card is-draggable"
					draggable="true"
					data-drag-kind="pending"
					data-drag-id="${index}"
					data-source-role="${eff_role}"
				>
					<div class="archive-file-info">
						<span class="archive-doc-drag-handle" title="${__("اسحب لنقل الملف إلى الخانة الأخرى")}">⋮⋮</span>
						<div class="archive-file-icon">${this.file_extension(file)}</div>
						<div>
							<div
								class="archive-file-name"
								title="${frappe.utils.escape_html(file.name)}"
							>
								${frappe.utils.escape_html(file.name)}
							</div>
							<div class="archive-file-size">
								${this.format_size(file.size)} · ${frappe.utils.escape_html(this.get_shared_doc_role_label(eff_role))} · جديد
							</div>
						</div>
					</div>

					<div class="archive-attachment-actions">
						<span class="archive-existing-badge archive-pending-new-badge">جديد</span>
						<button
							type="button"
							class="btn btn-default btn-sm archive-doc-quick-move-btn archive-quick-move-shared-doc"
							data-drag-kind="pending"
							data-drag-id="${index}"
							data-target-role="${other_role}"
							title="${frappe.utils.escape_html(`نقل إلى ${this.get_shared_doc_role_label(other_role)}`)}"
						>
							${move_btn_label}
						</button>
						<button
							type="button"
							class="btn btn-default btn-sm archive-remove-shared-file"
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

		// Card drag events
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

		$panel
			.find(".archive-undo-shared-reclassify")
			.off(".archiveSharedQuickMove")
			.on("click.archiveSharedQuickMove", (event) => {
				const doc_name = $(event.currentTarget).attr("data-shared-document-name");
				this.undo_saved_doc_reclassify(doc_name);
			});

		$panel
			.find(".archive-remove-shared-file")
			.off(".archiveSharedRemove")
			.on("click.archiveSharedRemove", (event) => {
				const index = Number($(event.currentTarget).data("index"));
				this.remove_pending_shared_file(index);
			});
	}


	get_document_extension(
		file_name
	) {

		const name =
			String(
				file_name || ""
			);


		const parts =
			name.split(".");


		if (
			parts.length
			<
			2
		) {
			return "FILE";
		}


		return parts
			.pop()
			.toUpperCase()
			.slice(
				0,
				4
			);
	}


	add_shared_files(files, target_role = "previous_notice") {
		const clean_role = this.normalize_shared_doc_role(target_role);
		const bucket_limit = this.get_bucket_limit(clean_role);
		const bucket_label = this.get_shared_doc_role_label(clean_role);

		const valid_files =
			files.filter(
				(file) =>
					this.is_allowed_shared_file(
						file
					)
			);


		if (
			valid_files.length
			!== files.length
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
				this.extraction_file
				&& this.shared_file_key(this.extraction_file) === key
			) {
				frappe.show_alert({
					message: __("ملف استخراج البيانات لا يمكن استخدامه كمستند مشترك في نفس العملية."),
					indicator: "orange",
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
							=== key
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
						__("الحد الأقصى للمستندات"),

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


		this.render_shared_documents();
	}


	remove_pending_shared_file(
		index
	) {

		this.pending_shared_files.splice(
			index,
			1
		);


		this.render_shared_documents();
	}

	is_blocked_operation_mode() {

		const blocked =
			this.controls
				.is_blocked_operation;


		return Boolean(
			Number(
				blocked?.get_value()
				|| 0
			)
		);
	}


	apply_blocked_required_mode(
		is_blocked
	) {

		for (const [fieldname,control,]of Object.entries(this.controls)) {

			if (!control||!control.df) {
				continue;
			}

			/*
			* رقم العملية له منطق مستقل:
			* عند المحضورة يصبح فارغاً وRead Only.
			*/
			if (fieldname==="operation_no") {
				continue;
			}

			// control.df.reqd =is_blocked? 0: (control.archive_normal_reqd? 1: 0);
			// control.refresh();
			const required =is_blocked? 0: (control.archive_normal_reqd? 1: 0);


			/*
			* لا نعمل refresh للحقل إلا إذا تغيّرت حالة
			* الإلزام فعلياً.
			*
			* refresh في Frappe قد يعيد بناء عنصر input/select
			* داخل الـControl. وكان هذا يقطع event handlers
			* المرتبطة مباشرة بحقول سعر العميل بعد الاستخراج.
			*/
			if (Number(Boolean(control.df.reqd))!==required) {

				control.df.reqd =required;
				control.refresh();
			}
		}
	}

	
	update_operation_number_mode() {

		const operation_no =this.controls.operation_no;


		const allow_duplicate =this.controls.allow_duplicate_operation_no;


		const blocked =this.controls.is_blocked_operation;


		if (!operation_no||!allow_duplicate||!blocked) {
			return;
		}


		const is_blocked =
			Boolean(Number(blocked.get_value()|| 0));
		this.apply_blocked_required_mode(is_blocked);


		const $status_badge =this.$body.find(".archive-status-badge");


		// ========================================================
		// Blocked operation
		// ========================================================

		if (is_blocked) {

			// لا يوجد رقم عملية للعملية المحضورة.
			operation_no.set_value("");

			// السماح بالتكرار لا معنى له هنا.
			allow_duplicate.set_value(0);
			this.hide_operation_number_suggestions();
			clearTimeout(this.operation_number_lookup_timer);
			this.operation_number_lookup_request_id++;
			this.reset_operation_number_context({clear_pending:false,});
			operation_no.df.reqd =0;
			operation_no.df.read_only =1;
			allow_duplicate.df.read_only =1;
			$status_badge.text("محضورة");
		}


		// ========================================================
		// Normal operation
		// ========================================================

		else {

			operation_no.df.reqd =
				1;

			operation_no.df.read_only =
				0;


			allow_duplicate.df.read_only =
				0;


			$status_badge.text(
				"معلقة"
			);
		}


		operation_no.refresh();

		allow_duplicate.refresh();

		this.sync_incomplete_invoice_control_state();
		/*
		* نعيد تطبيق منطق سعر العميل بعد تغيير
		* وضع العملية.
		*
		* في المحضورة تبقى حقوله اختيارية.
		* في العملية العادية تعود قواعدها الطبيعية.
		*/
		// this.update_customer_rate_mode({
		// 	rate_currency_value:
		// 		this.controls
		// 			.customer_rate_currency
		// 			?.$input
		// 			?.val()
		// 		|| "",

		// 	rate_type_value:
		// 		this.controls
		// 			.customer_rate_type
		// 			?.$input
		// 			?.val()
		// 		|| "",

		// 	rate_amount_value:
		// 		this.controls
		// 			.customer_rate_amount
		// 			?.get_value(),
		// });
		/*
		* apply_blocked_required_mode قد يعمل refresh لبعض
		* Controls، وFrappe قد يستبدل input/select الداخلي.
		* لذلك نعيد الربط بعد انتهاء تحديث الوضع، ثم يقوم
		* bind_customer_rate_mode أيضاً بمزامنة الحالة الحالية.
		*/
		this.bind_customer_rate_mode();
	}



	sync_incomplete_invoice_control_state() {
		const incomplete_control =
			this.controls.is_incomplete_invoice;
		if (!incomplete_control) {
			return;
		}

		const allow_duplicate =
			this.controls.allow_duplicate_operation_no;
		const is_duplicate = Boolean(
			Number(allow_duplicate?.get_value() || 0)
		);
		const has_existing_group = Boolean(
			this.operation_group_context?.exists
		);
		const should_lock = is_duplicate || has_existing_group;

		if (should_lock) {
			const inherited_val = has_existing_group
				? (this.operation_group_context.is_incomplete_invoice ? 1 : 0)
				: 0;
			incomplete_control.df.read_only = 1;
			if (Number(incomplete_control.get_value() || 0) !== inherited_val) {
				incomplete_control.set_value(inherited_val);
			}
			incomplete_control.refresh();
			incomplete_control.$input?.prop("disabled", true);
		} else {
			incomplete_control.df.read_only = 0;
			incomplete_control.refresh();
			incomplete_control.$input?.prop("disabled", false);
		}
	}

	bind_operation_number_mode() {

		const blocked =
			this.controls
				.is_blocked_operation;

		const allow_duplicate =
			this.controls
				.allow_duplicate_operation_no;

		if (!blocked) {
			return;
		}


		blocked.$input
			.off(
				".archiveOperationMode"
			)
			.on(
				"change.archiveOperationMode",
				() => {

					this.update_operation_number_mode();
			this.sync_bank_transfer_rate_validation({
				allow_incomplete: false,
			});
			this.sync_sender_account_validation({
				allow_empty: true,
			});
				}
			);

		if (allow_duplicate?.$input) {
			allow_duplicate.$input
				.off(".archiveDuplicateInvoiceMode")
				.on("change.archiveDuplicateInvoiceMode", () => {
					const is_dup = Boolean(
						Number(allow_duplicate.get_value() || 0)
					);
					const typed_no = this.get_operation_number_input_value();
					if (is_dup && typed_no) {
						this.fetch_operation_number_lookup(typed_no, {
							commit_exact: true,
						});
					}
					this.sync_incomplete_invoice_control_state();
				});
		}


		this.update_operation_number_mode();
	}

	handle_fiscal_year_change() {
		const new_fy = this.get_selected_fiscal_year();
		if (new_fy === this.current_fiscal_year) {
			return;
		}
		this.current_fiscal_year = new_fy;

		clearTimeout(this.operation_number_lookup_timer);
		this.operation_number_lookup_request_id++;

		this.operation_number_suggestions = [];
		this.operation_number_suggestion_index = -1;
		this.hide_operation_number_suggestions();

		this.reset_operation_number_context({
			clear_pending: false,
			preserve_manual_request_date: true,
		});

		const blocked = Boolean(
			Number(this.controls.is_blocked_operation?.get_value?.() || 0)
		);
		const typed_no = this.get_operation_number_input_value();
		if (!blocked && typed_no && new_fy) {
			const is_dup = Boolean(
				Number(this.controls.allow_duplicate_operation_no?.get_value?.() || 0)
			);
			this.fetch_operation_number_lookup(typed_no, {
				commit_exact: is_dup,
			});
		}
	}

	bind_fiscal_year_change() {
		const fy_ctrl = this.controls.fiscal_year;
		if (!fy_ctrl) {
			return;
		}
		this.current_fiscal_year = this.get_selected_fiscal_year();
		if (fy_ctrl.$input) {
			fy_ctrl.$input
				.off(".archiveFiscalYearLookup")
				.on("change.archiveFiscalYearLookup", () => {
					this.handle_fiscal_year_change();
				});
		}
	}

	place_operation_number_suggestions() {

		const operation_no =
			this.controls.operation_no;


		if (
			!operation_no
			||
			!operation_no.$wrapper
		) {
			return;
		}


		const $suggestions =
			this.$body.find(
				".archive-operation-number-suggestions"
			);


		/*
		* ننقلها فعلياً لتصبح مباشرة
		* أسفل حقل رقم العملية،
		* وقبل خياري التكرار والمحضورة.
		*/
		operation_no.$wrapper.after(
			$suggestions
		);
	}


	render_operation_number_suggestions() {

		const $container =
			this.$body.find(
				".archive-operation-number-suggestions"
			);


		const suggestions =
			this.operation_number_suggestions;


		if (
			!Array.isArray(
				suggestions
			)
			||
			!suggestions.length
		) {

			$container
				.hide()
				.empty();

			return;
		}


		const html =
			suggestions
				.map(
					(
						item,
						index
					) => {

						const is_active =
							index
							===
							this.operation_number_suggestion_index;


						const operation_no =
							String(
								item.value
								|| ""
							);


						const parts_count =
							Number(
								item.parts_count
								|| 0
							);


						const documents_count =
							Number(
								item.documents_count
								|| 0
							);


						return `
							<button
								type="button"
								class="
									archive-operation-number-suggestion
									${is_active ? "is-active" : ""}
								"
								data-index="${index}"
							>

								<span
									class="archive-operation-number-suggestion-value"
								>
									${frappe.utils.escape_html(
										operation_no
									)}
								</span>


								<span
									class="archive-operation-number-suggestion-meta"
								>
									${parts_count} أجزاء
									·
									${documents_count} مستندات
								</span>

							</button>
						`;
					}
				)
				.join("");


		$container
			.html(
				html
			)
			.show();


		/*
		* mousedown بدلاً من click فقط،
		* حتى لا يفقد input الـfocus
		* قبل اختيار العنصر.
		*/
		$container
			.find(
				".archive-operation-number-suggestion"
			)
			.off(
				"mousedown.archiveOperationSuggestion"
			)
			.on(
				"mousedown.archiveOperationSuggestion",
				(event) => {

					event.preventDefault();


					const index =
						Number(
							$(
								event.currentTarget
							)
							.data(
								"index"
							)
						);


					this.select_operation_number_suggestion(
						index
					);
				}
			);
	}


	
	async select_operation_number_suggestion(
		index
	) {

		const item =
			this.operation_number_suggestions[
				index
			];


		if (!item) {
			return;
		}


		const value =
			String(
				item.value || ""
			).trim();


		if (!value) {
			return;
		}


		const current_value =
			this.get_operation_number_input_value();


		// ========================================================
		// الانتقال من رقم إلى رقم مختلف
		//
		// المستندات Pending للرقم السابق لا تنتقل.
		// Extraction لا يتأثر.
		// ========================================================

		if (
			current_value
			!==
			value
		) {

			this.reset_operation_number_context({
				clear_pending:
					true,
			});
		}


		await this.controls.operation_no.set_value(
			value
		);


		this.controls.operation_no.$input.val(
			value
		);


		clearTimeout(
			this.operation_number_lookup_timer
		);


		/*
		* هذه المرة ليست مجرد كتابة.
		*
		* المستخدم اختار الرقم صراحة،
		* لذلك نثبت Context العملية الموجودة.
		*/
		await this.fetch_operation_number_lookup(
			value,
			{
				commit_exact:
					true,
			}
		);


		this.hide_operation_number_suggestions();
	}

	hide_operation_number_suggestions() {

		this.operation_number_suggestion_index =
			-1;


		this.$body
			.find(
				".archive-operation-number-suggestions"
			)
			.hide();
	}

	


	make_dialog() {
		this.dialog = new frappe.ui.Dialog({
			title: __("إنشاء عملية جديدة"),
			fields: [
				{
					fieldtype: "HTML",
					fieldname: "operation_body",
				},
			],
			primary_action_label: __("حفظ العملية"),
			primary_action: () => this.save(),
			secondary_action_label: __("إلغاء"),
            secondary_action: () => this.cancel(),
		});

		this.dialog.$wrapper.addClass("archive-operation-dialog");
	}

	show() {
		this.dialog.show();
		this.ensure_fiscal_context();
		this.bind_fiscal_year_change();
		this.bind_operation_number_mode();
		this.bind_operation_number_lookup();
		this.bind_customer_rate_mode();
		archive?.operations?.bind_swift_country_autofill?.(
			this.controls?.swift_code,
			this.controls?.country
		);
		this.render_shared_documents();
	}

	async ensure_fiscal_context() {
		if (this.fiscal_context) {
			this.apply_fiscal_context_to_control();
		}
		try {
			const response = await frappe.call({
				method: "archive.services.fiscal_year_permissions.get_my_fiscal_context",
			});
			const fresh_ctx = response.message || {};
			if (!this.fiscal_context) {
				this.fiscal_context = fresh_ctx;
				this.apply_fiscal_context_to_control();
			}
			if (fresh_ctx.sender_account_validation) {
				this.sender_account_validation = fresh_ctx.sender_account_validation;
				this.sync_sender_account_validation({ allow_empty: true });
			}
		} catch (e) {
			if (!this.fiscal_context) {
				this.fiscal_context = {};
				this.apply_fiscal_context_to_control();
			}
		}
	}

	apply_fiscal_context_to_control() {
		const ctrl = this.controls.fiscal_year;
		if (!ctrl) return;
		const allowed = Array.isArray(this.fiscal_context?.allowed_add_years)
			? this.fiscal_context.allowed_add_years
			: [];
		const default_year =
			this.fiscal_context?.default_add_fiscal_year
			|| allowed[0]
			|| "";
		ctrl.df.options = allowed.join("\n");
		ctrl.refresh();
		if (default_year && (!ctrl.get_value() || !allowed.includes(ctrl.get_value()))) {
			ctrl.set_value(default_year);
		}
		this.bind_fiscal_year_change();
	}

	render() {
		this.$body =
			this.dialog.fields_dict.operation_body.$wrapper;

		this.$body.html(`
			<div class="archive-operation-form" dir="rtl">

				<!-- Extraction -->
				<section class="archive-form-section">
					<div class="archive-section-header">
						<div>
							<h3>استخراج البيانات من المستند</h3>
							<p>
								اختياري — يمكنك تجاهل هذه الخطوة وإدخال جميع البيانات يدوياً
							</p>
						</div>

						<span class="archive-optional-badge">
							اختياري
						</span>
					</div>

					<div class="archive-extraction-layout">

						<div class="archive-extraction-dropzone">
							<input
								type="file"
								class="archive-extraction-input"
								accept="application/pdf"
								hidden
							>

							<div class="archive-upload-icon">↑</div>

							<div>
								<div class="archive-upload-title">
									اسحب ملف PDF هنا
								</div>

								<div class="archive-upload-help">
									أو اضغط لاختيار الملف
								</div>
							</div>
						</div>

						<div class="archive-extraction-file">
							<div class="archive-no-extraction">
								لم يتم اختيار ملف
							</div>
						</div>

					</div>
				</section>

				<!-- Operation identity + shared documents -->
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

						<!-- Operation number -->
						<div class="archive-operation-identity-panel">

							<div class="archive-operation-number-fields">
							</div>


							<div
								class="archive-operation-number-suggestions"
								style="display:none;"
							></div>


							<div
								class="archive-operation-context-info"
								style="display:none;"
							></div>

						</div>


						<!-- Shared documents -->
						<div class="archive-shared-documents-panel">

							<div class="archive-shared-documents-header">

								<div>
									<div class="archive-shared-documents-title">
										مستندات العملية
									</div>

									<div class="archive-shared-documents-help">
										أرفق «فاتورة العملية» أو «إشعار سابق للعملية»، أو اسحب الملفات بين الخانتين لتعديل تصنيفها
									</div>
								</div>

								<div class="archive-shared-documents-counter" dir="ltr">
									0 / ${this.shared_documents_limit}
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

						</div>

					</div>

				</section>


				<!-- Main Data -->
				<section class="archive-form-section">

					<div class="archive-section-header">
						<div>
							<h3>بيانات العملية</h3>
							<p>بيانات العملية الأساسية</p>
						</div>

						<span class="archive-status-badge">
							معلقة
						</span>
					</div>

					<div class="archive-fields-grid archive-main-fields"></div>

				</section>


				<!-- Beneficiary -->
				<section class="archive-form-section">

					<div class="archive-section-header">
						<div>
							<h3>بيانات المستفيد</h3>
							<p>بيانات المستفيد والحساب والبنك</p>
						</div>
					</div>

					<div class="archive-fields-grid archive-beneficiary-fields"></div>

				</section>


				<!-- Sender -->
				<section class="archive-form-section">

					<div class="archive-section-header">
						<div>
							<h3>بيانات التحويل والمرسل</h3>
							<p>بيانات الحساب والتواريخ والمرجع</p>
						</div>
					</div>

					<div class="archive-fields-grid archive-sender-fields"></div>

				</section>


				<!-- Notes -->
				


				<!-- Attachments -->
				

			</div>
		`);

		this.make_controls();
		this.bind_upload_events();
		this.render_shared_documents();
	}


	make_controls() {
		const allowed_add_years = Array.isArray(this.fiscal_context?.allowed_add_years)
			? this.fiscal_context.allowed_add_years
			: [];
		const default_fiscal_year =
			this.fiscal_context?.default_add_fiscal_year
			|| allowed_add_years[0]
			|| "";

		this.make_group_controls(
			".archive-operation-number-fields",
			[
				{
					fieldname:
						"fiscal_year",

					label:
						"السنة المالية",

					fieldtype:
						"Select",

					options:
						allowed_add_years.join("\n"),

					default:
						default_fiscal_year,

					reqd:
						1,

					change: () => {
						this.handle_fiscal_year_change();
					},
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
						"allow_duplicate_operation_no",

					label:
						"السماح بتكرار رقم العملية",

					fieldtype:
						"Check",

					default:
						0,

					description:
						"فعّل هذا الخيار إذا كانت العملية جزءاً إضافياً من رقم موجود.",
				},

				{
					fieldname:
						"is_blocked_operation",

					label:
						"عملية محضورة",

					fieldtype:
						"Check",

					default:
						0,

					description:
						"عند التفعيل تُنشأ العملية مباشرة بالحالة محضورة بدون رقم عملية.",
				},

				{
					fieldname:
						"is_incomplete_invoice",

					label:
						"فاتورة غير مكتملة",

					fieldtype:
						"Check",

					default:
						0,

					description:
						"فعّل هذا الخيار إذا كانت الفاتورة المشتركة للعملية غير مكتملة وسيتم إرفاقها لاحقاً.",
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

					description:
						"فعّل هذا الخيار إذا كانت هذه العملية لا تتطلب إرفاق سويفت نهائي.",
				},
			]
		);
		this.make_group_controls(
			".archive-main-fields",
			[
				{
                    fieldname: "customer",
                    label: "اسم العميل",
                    fieldtype: "Link",
                    options: "Archive Customer",
					reqd:
						1,
                },
				{
					fieldname: "amount",
					label: "المبلغ",
					fieldtype: "Currency",
					reqd:
						1,
				},
				{
					fieldname: "currency",
					label: "العملة",
					fieldtype: "Link",
					options: "Currency",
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
                    fieldname: "from_account",
                    label: "عن طريق",
                    fieldtype: "Link",
                    options: "Archive Account",
					reqd:
						1,
                },
				{
					fieldname: "request_date",
					label: "تاريخ الطلب",
					fieldtype: "Date",
					default: frappe.datetime.get_today(),
				},
				{
					fieldname:
						"user_notes",

					label:
						"ملاحظات العميل ",

					fieldtype:
						"Data",
				},
				
			]
		);

		this.make_group_controls(
			".archive-beneficiary-fields",
			[
				{
					fieldname: "beneficiary_name",
					label: "اسم المستفيد",
					fieldtype: "Data",
					reqd:
						1,
				},
				{
					fieldname: "beneficiary_account",
					label: "رقم حساب المستفيد",
					fieldtype: "Data",
					reqd:
						1,
				},
				{
					fieldname: "beneficiary_bank",
					label: "اسم بنك المستفيد",
					fieldtype: "Data",
					reqd:
						1,
				},
				{
					fieldname:
						"swift_code",

					fieldtype:
						"Autocomplete",

					label:
						__("رمز السويفت"),

					placeholder:
						__("اكتب رمز السويفت أو اختر من الاقتراحات"),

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
					fieldname: "country",
					label: "الجهة (الدولة)",
					fieldtype: "Link",
					options: "Country",
					read_only: 1,
					reqd:
						1,
				},
			]
		);

		this.make_group_controls(
			".archive-sender-fields",
			[
				{
					fieldname: "sender_name",
					label: "اسم المرسل",
					fieldtype: "Data",
					reqd:
						1,
				},
				{
					fieldname: "sender_account",
					label: "رقم حساب المرسل",
					fieldtype: "Data",
					reqd:
						1,
				},
				{
					fieldname: "execution_datetime",
					label: "تاريخ تنفيذ العملية",
					fieldtype: "Datetime",
				},
				{
                    fieldname: "transferring_bank",
                    label: "اسم البنك المحول",
                    fieldtype: "Link",
                    options: "Archive Bank",
					reqd:
						1,
                },
				
                
				{
					fieldname: "reference_no",
					label: "رقم المرجع",
					fieldtype: "Data",
					reqd:
						1,
				},
                {
					fieldname: "bank_transfer_rate",
					label: "سعر البنك المحول",
					fieldtype: "Float",
					precision: 6,
					reqd:
						1,
				},
                {
                    fieldname: "notes",
                    label: "ملاحظات المرسل",
                    fieldtype: "Data",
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
				normalized
				===
				"بدون عمولة"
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


			if (!control?.$input) {
				return;
			}


			control.df.read_only =
				read_only
					? 1
					: 0;


			control.$input.prop(
				"readonly",
				Boolean(
					read_only
				)
			);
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

			const note =
				this.controls
					.replacement_note;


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


			const currency =
				String(
					rate_currency_value
					??
					rate_currency.$input?.val()
					??
					""
				).trim();


			const type =
				String(
					rate_type_value
					??
					rate_type.$input?.val()
					??
					""
				).trim();


			const amount =
				rate_amount_value
				??
				rate_amount.get_value();


			const previous_currency =
				this.customer_rate_last_currency;

						
			const is_blocked =
				this.is_blocked_operation_mode();


			if (
				previous_currency
				===
				"سعودي"
				&&
				currency
				!==
				"سعودي"
			) {

				this.customer_rate_manual_value =
					String(
						rate.$input?.val()
						??
						rate.get_value()
						??
						""
					);
			}


			this.customer_rate_last_currency =
				currency;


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
						is_blocked
							? 0
							: 1;

					rate_type.$wrapper.show();


					this.set_customer_rate_read_only(
						true
					);


					// ================================================
					// No type selected yet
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
							if (note.get_value()) {
								await note.set_value("");
							}
						}

						await rate.set_value(
							""
						);


						return;
					}


					// ================================================
					// Without commission
					// ================================================

					if (
						type
						===
						"بدون"
					) {

						rate_amount.df.hidden =
							1;

						rate_amount.df.reqd =
							0;

						rate_amount.$wrapper.hide();

						if (note) {
							note.df.hidden = 1;
							note.df.reqd = 0;
							note.$wrapper.hide();
							if (note.get_value()) {
								await note.set_value("");
							}
						}

						if (
							rate_amount.get_value()
						) {

							await rate_amount.set_value(
								null
							);
						}


						await rate.set_value(
							"بدون عمولة"
						);


						return;
					}
					// ================================================
					// Without commission
					// ================================================

					if (
						type
						===
						"بدل حوالة مرتجعة"
					) {

						rate_amount.df.hidden =
							1;

						rate_amount.df.reqd =
							0;

						rate_amount.$wrapper.hide();

						if (note) {
							note.df.hidden = 0;
							note.df.reqd = 0;
							note.$wrapper.show();
						}

						if (
							rate_amount.get_value()
						) {

							await rate_amount.set_value(
								null
							);
						}


						await rate.set_value(
							"بدل حوالة مرتجعة"
						);


						return;
					}


					// ================================================
					// له / عليه
					// ================================================

					rate_amount.df.hidden =
						0;

					rate_amount.df.reqd =
						is_blocked
							? 0
							: 1;

					rate_amount.$wrapper.show();

					if (note) {
						note.df.hidden = 1;
						note.df.reqd = 0;
						note.$wrapper.hide();
						if (note.get_value()) {
							await note.set_value("");
						}
					}


					await rate.set_value(
						this.get_dollar_customer_rate_value(
							type,
							amount
						)
					);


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
						if (note.get_value()) {
							await note.set_value("");
						}
					}


					if (
						rate_type.get_value()
					) {

						await rate_type.set_value(
							""
						);
					}


					if (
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
					if (note.get_value()) {
						await note.set_value("");
					}
				}


				this.set_customer_rate_read_only(
					false
				);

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

			const is_blocked = Boolean(
				Number(
					this.controls?.is_blocked_operation?.get_value?.()
					|| 0
				)
			);
			if (is_blocked) {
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

		evaluate_bank_transfer_rate_bounds(
			raw_rate,
			{ allow_incomplete = false } = {}
		) {
			const is_blocked = Boolean(
				Number(
					this.controls?.is_blocked_operation?.get_value?.()
					|| 0
				)
			);
			if (is_blocked) {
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

			if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) {
				return {
					valid: false,
					message: `سعر البنك المحول خارج النطاق المسموح به، يجب أن يكون بين ${bounds.min_formatted} إلى ${bounds.max_formatted}.`,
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
					message: `سعر البنك المحول خارج النطاق المسموح به، يجب أن يكون بين ${bounds.min_formatted} إلى ${bounds.max_formatted}.`,
				};
			}

			return { valid: true, message: "" };
		}

		render_bank_transfer_rate_error(message) {
			const bank_rate = this.controls?.bank_transfer_rate;
			if (!bank_rate || !bank_rate.$wrapper?.length) {
				return;
			}

			const clean_msg = String(message || "").trim();
			const has_error = Boolean(clean_msg);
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

			this._bank_rate_invalid = has_error;
			this.sync_primary_save_button_state();
		}

		sync_bank_transfer_rate_validation(
			{ allow_incomplete = true } = {}
		) {
			const bank_rate = this.controls?.bank_transfer_rate;
			if (!bank_rate) {
				return { valid: true, message: "" };
			}

			const raw_val =
				bank_rate.$input?.length
					? bank_rate.$input.val()
					: bank_rate.get_value?.();

			const res = this.evaluate_bank_transfer_rate_bounds(
				raw_val,
				{ allow_incomplete }
			);
			this.render_bank_transfer_rate_error(
				res.valid ? "" : res.message
			);
			return res;
		}

		bind_bank_transfer_rate_validation() {
			const bank_rate = this.controls?.bank_transfer_rate;
			if (!bank_rate || !bank_rate.$wrapper?.length) {
				return;
			}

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

			this.sync_bank_transfer_rate_validation({
				allow_incomplete: true,
			});
		}

		is_sender_account_validation_enabled() {
			return Boolean(this.sender_account_validation?.enabled);
		}

		evaluate_sender_account(
			raw_value,
			{ allow_empty = false } = {}
		) {
			if (!this.is_sender_account_validation_enabled()) {
				return { valid: true, message: "" };
			}

			const is_blocked = Boolean(
				Number(
					this.controls?.is_blocked_operation?.get_value?.()
					|| 0
				)
			);
			if (is_blocked) {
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
			{ allow_empty = true } = {}
		) {
			const sender_account = this.controls?.sender_account;
			if (!sender_account) {
				return { valid: true, message: "" };
			}

			const raw_val =
				sender_account.$input?.length
					? sender_account.$input.val()
					: sender_account.get_value?.();

			const res = this.evaluate_sender_account(
				raw_val,
				{ allow_empty }
			);
			this.render_sender_account_error(
				res.valid ? "" : res.message
			);
			return res;
		}

		bind_sender_account_validation() {
			const sender_account = this.controls?.sender_account;
			if (!sender_account || !sender_account.$wrapper?.length) {
				return;
			}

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

			this.sync_sender_account_validation({
				allow_empty: true,
			});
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
				?? ""
			).trim();
			const raw_val =
				rate.$input?.length
					? rate.$input.val()
					: rate.get_value?.();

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


		bind_customer_rate_mode() {

			const rate =this.controls.customer_rate;
			const rate_type =this.controls.customer_rate_type;
			const rate_currency =this.controls.customer_rate_currency;
			const rate_amount =this.controls.customer_rate_amount;

			if (!rate||!rate_type||!rate_currency||!rate_amount) {
				return;
			}

			this.customer_rate_last_currency =String(rate_currency.$input?.val()|| "").trim();

			// ========================================================
			// Type
			// ========================================================

			rate_type.$wrapper
				.off(
					".archiveCustomerRate"
				)
				.on(
					"change.archiveCustomerRate",
					"select",
					(event) => {

						this.update_customer_rate_mode({
							rate_type_value:
								event.currentTarget.value,

							rate_currency_value:
								rate_currency.$input?.val()
								|| "",

							rate_amount_value:
								rate_amount.get_value(),
						});
					}
				);


			// ========================================================
			// Currency
			// ========================================================

			rate_currency.$wrapper
				.off(
					".archiveCustomerRate"
				)
				.on(
					"change.archiveCustomerRate",
					"select",
					(event) => {

						this.update_customer_rate_mode({
							rate_currency_value:
								event.currentTarget.value,

							rate_type_value:
								rate_type.$input?.val()
								|| "",

							rate_amount_value:
								rate_amount.get_value(),
						});
					}
				);


			// ========================================================
			// Dollar amount
			// ========================================================

			rate_amount.$wrapper
				.off(
					".archiveCustomerRate"
				)
				.on(
					"input.archiveCustomerRate change.archiveCustomerRate",
					"input",
					(event) => {

						this.update_customer_rate_mode({
							rate_currency_value:
								rate_currency.$input?.val()
								|| "",

							rate_type_value:
								rate_type.$input?.val()
								|| "",

							rate_amount_value:
								event.currentTarget.value,
						});
					}
				);


			// ========================================================
			// Manual Saudi value
			// ========================================================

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
								rate_currency.$input?.val()
								|| ""
							).trim();


						if (
							currency
							===
							"سعودي"
						) {

							this.customer_rate_manual_value =
								String(
									rate.$input.val()
									|| ""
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

			this.controls?.is_blocked_operation?.$wrapper
				?.off(".archiveSaudiRateBounds")
				.on("change.archiveSaudiRateBounds", "input", () => {
					this.sync_saudi_customer_rate_validation({
						allow_incomplete: true,
					});
					this.sync_bank_transfer_rate_validation({
						allow_incomplete: true,
					});
					this.sync_sender_account_validation({
						allow_empty: true,
					});
				});

			this.bind_bank_transfer_rate_validation();
			this.bind_sender_account_validation();


			this.update_customer_rate_mode({
				rate_currency_value:
					rate_currency.$input?.val()
					|| "",

				rate_type_value:
					rate_type.$input?.val()
					|| "",

				rate_amount_value:
					rate_amount.get_value(),
			});
		}

	make_group_controls(selector, definitions) {
		const $parent = this.$body.find(selector);

		definitions.forEach((df) => {
			const $slot = $('<div class="archive-field-slot"></div>');
			$parent.append($slot);

			this.make_control($slot, df);
		});
	}


	// make_control($parent, df) {
	// 	const control = frappe.ui.form.make_control({
	// 		parent: $parent,
	// 		df: df,
	// 		render_input: true,
	// 	});

	// 	control.refresh();

	// 	if (df.default !== undefined) {
	// 		control.set_value(df.default);
	// 	}

	// 	this.controls[df.fieldname] = control;

	// 	return control;
	// }
	make_control($parent, df) {
		const control = frappe.ui.form.make_control({
			parent: $parent,
			df: df,
			render_input: true,
		});


		/*
		* نحفظ حالة الإلزام الأصلية.
		*
		* عند اختيار "عملية محضورة":
		* تصبح جميع الحقول اختيارية.
		*
		* وعند إلغاء الخيار:
		* نستعيد الحالة الأصلية كما كانت.
		*/
		control.archive_normal_reqd =
			Boolean(
				df.reqd
			);


		control.refresh();


		if (
			df.default
			!== undefined
		) {
			control.set_value(
				df.default
			);
		}


		this.controls[
			df.fieldname
		] = control;


		return control;
	}


		bind_upload_events() {

			const extraction_input =
				this.$body.find(
					".archive-extraction-input"
				)[0];


			// ========================================================
			// Extraction file
			// ========================================================

			this.$body
				.find(
					".archive-extraction-dropzone"
				)
				.off(
					"click.archiveExtraction"
				)
				.on(
					"click.archiveExtraction",
					() => {
						extraction_input?.click();
					}
				);


			if (extraction_input) {

				$(extraction_input)
					.off(
						"change.archiveExtraction"
					)
					.on(
						"change.archiveExtraction",
						() => {

							const file =
								extraction_input
									.files?.[0];


							if (file) {
								this.set_extraction_file(
									file
								);
							}


							extraction_input.value =
								"";
						}
					);
			}


			this.enable_dropzone(
				this.$body.find(
					".archive-extraction-dropzone"
				),

				(files) => {

					const pdf =
						files.find(
							(file) =>
								file.type
									=== "application/pdf"
								||
								file.name
									.toLowerCase()
									.endsWith(
										".pdf"
									)
						);


					if (!pdf) {

						frappe.msgprint(
							__(
								"ملف استخراج البيانات يجب أن يكون PDF."
							)
						);

						return;
					}


					this.set_extraction_file(
						pdf
					);
				}
			);


			// ========================================================
			// Shared operation documents (Two buckets + Bidirectional DnD)
			// ========================================================

			const $panel = this.$body.find(".archive-shared-documents-panel");
			$panel.find(".archive-doc-bucket[data-doc-role]").each((_, bucketEl) => {
				const $bucket = $(bucketEl);
				const role = this.normalize_shared_doc_role(
					$bucket.attr("data-doc-role")
				);
				const $dropzone = $bucket.find(".archive-shared-documents-dropzone");
				const input = $bucket.find(".archive-shared-documents-input")[0];

				if (input && $dropzone.length) {
					$dropzone
						.off(".archiveSharedDocuments")
						.on("click.archiveSharedDocuments", () => {
							input.click();
						});

					$(input)
						.off(".archiveSharedDocuments")
						.on("change.archiveSharedDocuments", () => {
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
							dt && Array.from(dt.types || []).includes("Files");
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


		

		render_operation_context() {

			const $container =
				this.$body.find(
					".archive-operation-context-info"
				);


			const context =
				this.operation_group_context;


			if (
				!context
				||
				!context.exists
			) {

				$container
					.hide()
					.empty();

				return;
			}


			$container
				.html(`
					<div class="archive-existing-operation-info">

						<span>
							✓ رقم عملية موجود مسبقاً
						</span>

						<span>
							${Number(
								context.parts_count
								|| 0
							)} أجزاء
						</span>

						<span>
							${Number(
								context.documents_count
								|| 0
							)} مستندات
						</span>

					</div>
				`)
				.show();
		}
	
	
		


	enable_dropzone($zone, callback) {
		$zone.on("dragover", (event) => {
			event.preventDefault();
			event.stopPropagation();

			$zone.addClass("is-dragging");
		});

		$zone.on("dragleave", (event) => {
			event.preventDefault();
			event.stopPropagation();

			$zone.removeClass("is-dragging");
		});

		$zone.on("drop", (event) => {
			event.preventDefault();
			event.stopPropagation();

			$zone.removeClass("is-dragging");

			const files =
				Array.from(
					event.originalEvent.dataTransfer.files || []
				);

			callback(files);
		});
		}


		file_key(file) {
		return [
			file.name,
			file.size,
			file.lastModified,
		].join("::");
		}


		set_extraction_file(file) {
		this.extraction_file = file;
		this.render_extraction_file();
		// this.add_attachments([file]);
		// this.render_attachments();
		}


		render_extraction_file() {
		const $container =
			this.$body.find(".archive-extraction-file");

		if (!this.extraction_file) {
			$container.html(`
				<div class="archive-no-extraction">
					لم يتم اختيار ملف
				</div>
			`);
			return;
		}

		$container.html(`
			<div class="archive-selected-extraction">

				<div class="archive-file-info">
					<div class="archive-file-icon">
						PDF
					</div>

					<div>
						<div class="archive-file-name">
							${frappe.utils.escape_html(
								this.extraction_file.name
							)}
						</div>

						<div class="archive-file-size">
							${this.format_size(
								this.extraction_file.size
							)}
						</div>
					</div>
				</div>

				<div class="archive-extraction-actions">

					<button
						type="button"
						class="btn btn-primary btn-sm archive-extract-data">
						استخراج البيانات
					</button>

					<button
						type="button"
						class="btn btn-default btn-sm archive-remove-extraction">
						إزالة
					</button>

				</div>

			</div>
		`);

		$container
			.find(
				".archive-remove-extraction"
			)
			.on(
				"click",
				() => {

					this.extraction_file =
						null;

					this.render_extraction_file();
				}
			);


		$container
			.find(".archive-extract-data")
			.on("click", () => {
				this.extract_data();
			});
	}



	file_extension(file) {
		const parts = file.name.split(".");

		if (parts.length < 2) {
			return "FILE";
		}

		return parts.pop().toUpperCase().slice(0, 4);
	}


	format_size(bytes) {
		if (!bytes) {
			return "0 KB";
		}

		if (bytes < 1024 * 1024) {
			return `${(bytes / 1024).toFixed(1)} KB`;
		}

		return `${(
			bytes /
			(1024 * 1024)
		).toFixed(2)} MB`;
	}

    
	async upload_file(file) {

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


		form_data.append(
			"total_file_size",
			String(
				file.size
			)
		);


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
				"File upload failed:",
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

    async upload_file_once(file) {
        const key = this.file_key(file);

        if (this.uploaded_files.has(key)) {
            return this.uploaded_files.get(key);
        }

        const result =
            await this.upload_file(file);

        const uploaded = {
			file_id:
				result.name,
            file_url: result.file_url,
            file_name:
                result.file_name || file.name,
        };

        this.uploaded_files.set(
            key,
            uploaded
        );

        return uploaded;
    }

    
	async cleanup_uploaded_files(
			uploaded
		) {

			if (!uploaded?.length) {
				return;
			}


			const file_ids =
				uploaded
					.map(
						(item) =>
							item.file_id
					)
					.filter(
						Boolean
					);


			if (!file_ids.length) {
				return;
			}


			try {

				await frappe.call({

					method:
						"archive.api.operations.delete_temporary_files",

					args: {
						file_ids:
							file_ids,
					},
				});

			}

			catch (error) {

				console.error(
					"Temporary file cleanup failed:",
					error
				);
			}
		}
	get_values() {
		const values = {};

		Object.entries(this.controls).forEach(
			([fieldname, control]) => {
				values[fieldname] =
					fieldname === "final_swift_required"
						? (Number(control.get_value() || 0) ? 0 : 1)
						: control.get_value();
			}
		);

		return values;
	}


    async extract_data() {
        if (!this.extraction_file) {
            return;
        }

        const $button =
            this.$body.find(
                ".archive-extract-data"
            );

        const old_text =
            $button.text();

        $button
            .prop("disabled", true)
            .text("جاري الاستخراج...");

        try {
            /*
            * رفع الملف مرة واحدة فقط.
            * إذا كان سبق رفعه نستخدم نفس File.
            */
            const uploaded =
                await this.upload_file_once(
                    this.extraction_file
                );

            const response =
                await frappe.call({
                    method:
                        "archive.api.pdf_parser.extract_operation_data",

                    type: "POST",

                    args: {
                        file_url:
                            uploaded.file_url,
                    },
                });

            const data =
                response.message?.data || {};

            let extracted_count = 0;

            for (
                const [fieldname, value]
                of Object.entries(data)
            ) {
                const control =
                    this.controls[fieldname];

                /*
                * إذا رجع الـParser حقلاً
                * غير موجود في الـDialog نتجاهله.
                */
                if (!control) {
                    continue;
                }

                /*
                * لا نمسح أي قيمة يدوية
                * إذا لم يستخرج PDF قيمة.
                */
                if (
                    value === null ||
                    value === undefined ||
                    value === ""
                ) {
                    continue;
                }

                await control.set_value(value);

                extracted_count++;
            }

			this.update_operation_number_mode();
			this.sync_bank_transfer_rate_validation({
				allow_incomplete: false,
			});
			this.sync_sender_account_validation({
				allow_empty: true,
			});
			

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

                return;
            }

            frappe.show_alert({
                message:
                    `تم استخراج ${extracted_count} حقول من المستند`,
                indicator: "green",
            });

        } catch (error) {
            console.error(
                "PDF extraction failed:",
                error
            );

            frappe.msgprint({
                title:
                    __("تعذر استخراج البيانات"),

                message:
                    error?.message
                    || __(
                        "حدث خطأ أثناء قراءة ملف PDF."
                    ),

                indicator:
                    "red",
            });

        } finally {
            $button
                .prop("disabled", false)
                .text(old_text);
        }
    }

	async upload_operation_files() {

		const uploaded = [];

		const shared_documents = [];

		let extraction_source_file =
			null;

		let extraction_file_id =
			null;


		// ========================================================
		// Extraction source
		// ========================================================

		if (this.extraction_file) {

			const item =
				await this.upload_file_once(
					this.extraction_file
				);


			extraction_source_file =
				item.file_url;
			extraction_file_id =
				item.file_id;


			uploaded.push(
				item
			);
		}


		// ========================================================
		// NEW shared documents only
		// ========================================================

		for (
			const entry
			of this.pending_shared_files
		) {
			const file = entry && entry.file ? entry.file : entry;
			const document_role = this.normalize_shared_doc_role(
				entry?.document_role
			);

			const item =
				await this.upload_file_once(
					file
				);


			shared_documents.push({
				...item,
				document_role,
			});


			const exists =
				uploaded.some(
					(row) =>
						row.file_id
						===
						item.file_id
				);


			if (!exists) {
				uploaded.push(
					item
				);
			}
		}


		return {
			uploaded,
			shared_documents,
			extraction_source_file,
			extraction_file_id,
		};
	}

    async cancel() {
        const uploaded =
            Array.from(
                this.uploaded_files.values()
            );

        if (uploaded.length) {
            await this.cleanup_uploaded_files(
                uploaded
            );

            this.uploaded_files.clear();
        }

        this.dialog.hide();
    }

	validate_operation_number_mode(
		values
	) {

		const is_blocked =
			Boolean(
				Number(
					values
						.is_blocked_operation
					|| 0
				)
			);


		const allow_duplicate =
			Boolean(
				Number(
					values
						.allow_duplicate_operation_no
					|| 0
				)
			);


		const operation_no =
			String(
				values.operation_no
				|| ""
			).trim();


		// ========================================================
		// Blocked
		// ========================================================

		if (is_blocked) {

			values.operation_no =
				null;

			values.allow_duplicate_operation_no =
				0;

			return true;
		}


		// ========================================================
		// Normal
		// ========================================================

		if (!operation_no) {

			frappe.msgprint({
				title:
					__("رقم العملية مطلوب"),

				message:
					__(
						"أدخل رقم العملية قبل حفظ العملية."
					),

				indicator:
					"orange",
			});


			return false;
		}


		values.operation_no =
			operation_no;


		values.allow_duplicate_operation_no =
			allow_duplicate
				? 1
				: 0;


		values.is_blocked_operation =
			0;


		return true;
	}
	


	

	validate_customer_rate_mode(
			values
		) {

			const rate_currency =
				String(
					values.customer_rate_currency
					|| ""
				).trim();


			const rate_type =
				String(
					values.customer_rate_type
					|| ""
				).trim();


			if (!rate_currency) {

				frappe.msgprint({
					title:
						__("عملة سعر العميل مطلوبة"),

					message:
						__(
							"اختر عملة سعر العميل: دولار أو سعودي."
						),

					indicator:
						"orange",
				});


				return false;
			}


			values.customer_rate_currency =
				rate_currency;


			// ========================================================
			// Saudi
			// ========================================================

			if (
				rate_currency
				===
				"سعودي"
			) {

				values.customer_rate_type =
					null;

				values.customer_rate_amount =
					null;

				values.replacement_note =
					null;

				const bounds_check =
					this.evaluate_saudi_customer_rate_bounds(
						"سعودي",
						values.customer_rate,
						{ allow_incomplete: false }
					);
				if (!bounds_check.valid) {
					this.render_saudi_customer_rate_error(
						bounds_check.message
					);
					this.controls?.customer_rate?.$input?.trigger("focus");
					return false;
				}
				this.render_saudi_customer_rate_error("");

				return true;
			}


			// ========================================================
			// Dollar
			// ========================================================

			if (!rate_type) {

				frappe.msgprint({
					title:
						__("نوع العمولة مطلوب"),

					message:
						__(
							"عند اختيار الدولار اختر نوع العمولة:  له أو عليه أو بدون أو بدل حوالة مرتجعة"
						),

					indicator:
						"orange",
				});


				return false;
			}


			values.customer_rate_type =
				rate_type;


			// ========================================================
			// Without commission
			// ========================================================

			if (
				rate_type
				===
				"بدون"
			) {

				values.customer_rate_amount =
					null;

				values.replacement_note =
					null;

				values.customer_rate =
					"بدون عمولة";


				return true;
			}
			if (
				rate_type
				===
				"بدل حوالة مرتجعة"
			) {

				values.customer_rate_amount =
					null;

				values.replacement_note =
					String(
						values.replacement_note
						|| ""
					).trim()
					|| null;

				values.customer_rate =
					"بدل حوالة مرتجعة";


				return true;
			}


			// ========================================================
			// له / عليه require amount
			// ========================================================

			const amount =
				Number(
					values.customer_rate_amount
				);


			if (
				!Number.isFinite(
					amount
				)
				||
				amount <= 0
			) {

				frappe.msgprint({
					title:
						__("مبلغ التسعير مطلوب"),

					message:
						__(
							"أدخل مبلغ تسعير أكبر من صفر عند اختيار له أو عليه."
						),

					indicator:
						"orange",
				});


				return false;
			}


			values.customer_rate_amount =
				amount;

			values.replacement_note =
				null;

			values.customer_rate =
				this.get_dollar_customer_rate_value(
					rate_type,
					amount
				);


			return true;
		}

	
	validate_required_fields() {

		const missing = [];


		for (
			const [fieldname, control]
			of Object.entries(
				this.controls
			)
		) {

			if (
				!control
				||
				!control.df
			) {
				continue;
			}


			/*
			* الحقل غير الإجباري لا يهمنا.
			*/
			if (
				!control.df.reqd
			) {
				continue;
			}


			/*
			* الحقول المخفية شرطياً لا نفحصها.
			*
			* مثال:
			* customer_rate_type عند السعودي.
			*/
			if (
				control.df.hidden
			) {
				continue;
			}


			const value =
				control.get_value();


			const is_empty =
				value === null
				||
				value === undefined
				||
				(
					typeof value === "string"
					&&
					!value.trim()
				);


			if (!is_empty) {
				continue;
			}


			missing.push({
				fieldname:
					fieldname,

				label:
					control.df.label
					|| fieldname,

				control:
					control,
			});
		}


		if (!missing.length) {
			return true;
		}


		const labels =
			missing
				.map(
					(item) =>
						`<li>${frappe.utils.escape_html(
							item.label
						)}</li>`
				)
				.join("");


		frappe.msgprint({
			title:
				__("حقول مطلوبة"),

			message:
				`
					<div>
						يرجى تعبئة الحقول التالية قبل حفظ العملية:
					</div>

					<ul style="margin-top: 10px;">
						${labels}
					</ul>
				`,

			indicator:
				"orange",
		});


		/*
		* نذهب لأول حقل ناقص.
		*/
		const first =
			missing[0];


		if (
			first.control?.$input
		) {

			first.control.$input.trigger(
				"focus"
			);
		}


		return false;
	}

	validate_swift_code(values) {
		const raw = String(values?.swift_code ?? "");
		const cleaned = raw.replace(/\s+/g, "").toUpperCase();
		if (!cleaned) {
			values.swift_code = "";
			return true;
		}
		if (!/^[A-Za-z0-9]{8,11}$/.test(cleaned)) {
			frappe.msgprint({
				title: __("رمز السويفت غير صحيح"),
				message: __("يوجد خطأ في رمز السويفت؛ بعد إزالة المسافات يجب ألا يقل عن 8 خانات وألا يزيد عن 11 خانة من الأحرف أو الأرقام."),
				indicator: "orange",
			});
			this.controls.swift_code?.$input?.trigger("focus");
			return false;
		}
		values.swift_code = cleaned;
		if (this.controls.swift_code && this.controls.swift_code.get_value() !== cleaned) {
			this.controls.swift_code.set_value(cleaned);
		}
		return true;
	}
	
	async save() {

		const values =
			this.get_values();


		if (
			!this.validate_operation_number_mode(
				values
			)
		) {
			return;
		}

		if (
			!this.validate_swift_code(
				values
			)
		) {
			return;
		}


		// if (
		// 	!this.validate_customer_rate_mode(
		// 		values
		// 	)
		// ) {
		// 	return;
		// }


		// if (
		// 	!this.validate_required_fields()
		// ) {
		// 	return;
		// }
		const is_blocked =
			Boolean(
				Number(
					values
						.is_blocked_operation
					|| 0
				)
			);


		/*
		* العملية المحضورة:
		* جميع حقول البيانات اختيارية.
		*
		* العملية العادية:
		* تبقى كل قواعد التحقق الحالية كما هي.
		*/
		if (
			!is_blocked
			&&
			!this.validate_customer_rate_mode(
				values
			)
		) {
			return;
		}

		if (!is_blocked) {
			const bank_rate_check =
				this.evaluate_bank_transfer_rate_bounds(
					values.bank_transfer_rate,
					{ allow_incomplete: false }
				);
			if (!bank_rate_check.valid) {
				this.render_bank_transfer_rate_error(
					bank_rate_check.message
				);
				this.controls?.bank_transfer_rate?.$input?.trigger("focus");
				return;
			}
			this.render_bank_transfer_rate_error("");

			const sender_account_check =
				this.evaluate_sender_account(
					values.sender_account,
					{ allow_empty: false }
				);
			if (!sender_account_check.valid) {
				this.render_sender_account_error(
					sender_account_check.message
				);
				this.controls?.sender_account?.$input?.trigger("focus");
				return;
			}
			this.render_sender_account_error("");
		}


		if (
			!is_blocked
			&&
			!this.validate_required_fields()
		) {
			return;
		}


		const primary_button =
			this.dialog.get_primary_btn();

		// 


		primary_button.prop(
			"disabled",
			true
		);


		try {

			const upload_result =
				await this.upload_operation_files();


			const response =
				await frappe.call({

					method:
						"archive.api.operations.create_operation",

					type:
						"POST",

					args: {

						values:
							values,

						shared_documents:
							upload_result
								.shared_documents,

						reclassify_shared_documents:
							this.get_reclassify_shared_documents_payload(),

						extraction_source_file:
							upload_result
								.extraction_source_file,
						extraction_file_id:
							upload_result.extraction_file_id,
					},
				});


			const operation =
				response.message;


			/*
			* ننظف أي Upload قديم لم يعد مستخدماً.
			*
			* الملفات التي أصبحت مرتبطة بمستند
			* لن يحذفها delete_temporary_files.
			*/
			const all_uploaded =
				Array.from(
					this.uploaded_files.values()
				);


			if (all_uploaded.length) {

				await this.cleanup_uploaded_files(
					all_uploaded
				);
			}


			this.uploaded_files.clear();


			this.dialog.hide();


			frappe.show_alert({
				message:
					`تم إنشاء العملية ${operation.name}`,

				indicator:
					"green",
			});


			setTimeout(
				() => {
					location.reload();
				},
				500
			);

		} catch (error) {

			/*
			* نحذف فقط Uploads المؤقتة من Frappe.
			*
			* لكن لا نمس File objects المحلية:
			*
			* this.extraction_file
			* this.pending_shared_files
			*
			* لذلك إذا كان الخطأ:
			* "رقم العملية موجود"
			*
			* يفعل المستخدم خيار التكرار
			* ويضغط حفظ مرة أخرى.
			*/
			const all_uploaded =
				Array.from(
					this.uploaded_files.values()
				);


			if (all_uploaded.length) {

				await this.cleanup_uploaded_files(
					all_uploaded
				);
			}


			this.uploaded_files.clear();


			console.error(
				"Archive operation save failed:",
				error
			);


			frappe.msgprint({
				title:
					__("تعذر حفظ العملية"),

				message:
					error?.message
					||
					__(
						"حدث خطأ أثناء حفظ العملية."
					),

				indicator:
					"red",
			});

		} finally {

			primary_button.prop(
				"disabled",
				false
			);
		}
	}
};
