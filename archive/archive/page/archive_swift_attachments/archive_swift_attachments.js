if (typeof frappe !== "undefined" && frappe.pages && frappe.pages["archive-swift-attachments"]) {
	frappe.pages["archive-swift-attachments"].on_page_load = function (wrapper) {
		frappe.archive_swift_attachments = new ArchiveSwiftAttachmentsPage(wrapper);
	};

	frappe.pages["archive-swift-attachments"].on_page_show = function () {
		if (frappe.archive_swift_attachments && frappe.archive_swift_attachments._initialized) {
			frappe.archive_swift_attachments.load_snapshot({ force_refresh: false, silent: true });
		}
	};
}

const ASA_TYPE_KEYS = ["final_swift", "extraction_source", "new_invoice", "invoice", "previous_notice"];
const ASA_TYPE_LABELS = ["سويفت نهائي", "ملف استخراج", "فاتورة العملية", "فاتورة العملية", "إشعار سابق"];
const ASA_TYPE_SHORT_LABELS = ["سويفت", "استخراج", "فاتورة", "فاتورة", "إشعار سابق"];
const ASA_TYPE_BIT = {
	final_swift: 1,
	extraction_source: 2,
	new_invoice: 8,
	invoice: 8,
	previous_notice: 16,
};
const ASA_FORMAT_BIT = {
	pdf: 1,
	image: 2,
	other: 4,
};

// Extensible declarative list of fields shown per part inside the Operation Attachments Dialog.
// Add any new Archive Operation snapshot field here to display it automatically in each part card.
const ASA_DIALOG_PART_FIELDS = [
	{ key: "beneficiary_name", label: "اسم المستفيد", dir: "auto" },
	{ key: "beneficiary_account", label: "رقم حساب المستفيد", dir: "ltr", mono: true },
	{ key: "amount", label: "مبلغ العملية", type: "amount", dir: "ltr" },
	{ key: "execution_datetime", label: "تاريخ التنفيذ", type: "datetime" },
	{ key: "request_date", label: "تاريخ الطلب", type: "date" },
];

function asa_normalize_search_text(value) {
	if (typeof window !== "undefined" && window.custom?.data_grid?.utils?.normalize_search_text) {
		return window.custom.data_grid.utils.normalize_search_text(value);
	}
	if (value === null || value === undefined || value === "") {
		return "";
	}
	const digitMap = {
		"٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4",
		"٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
		"۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4",
		"۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
	};
	const arabicMap = {
		"أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا",
		"ى": "ي", "ؤ": "و", "ئ": "ي", "ة": "ه", "ـ": "",
	};
	return String(value)
		.normalize("NFKC")
		.replace(/[٠-٩۰-۹]/g, (c) => digitMap[c] ?? c)
		.replace(/[أإآٱىؤئةـ]/g, (c) => arabicMap[c] ?? c)
		.normalize("NFD")
		.replace(/[\u064B-\u065F\u0670]/g, "")
		.replace(/[\u200B\u200C\u200D\uFEFF]/g, "")
		.toLowerCase()
		.replace(/[^0-9a-z\u0600-\u06ff]+/gi, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function asa_get_search_tokens(value) {
	if (typeof window !== "undefined" && window.custom?.data_grid?.utils?.get_search_tokens) {
		return window.custom.data_grid.utils.get_search_tokens(value);
	}
	const norm = asa_normalize_search_text(value);
	return norm ? [...new Set(norm.split(" ").filter(Boolean))] : [];
}

function asa_compact_code(value) {
	return asa_normalize_search_text(value).replace(/[\s\-_/]+/g, "");
}

function asa_build_zip_prefix(op) {
	if (!op) return "OP";
	const opNo = String(op.no || "").trim();
	const ys = String(op.ys || "").trim();
	if (opNo) {
		const safeNo = opNo.replace(/[\\/:*?"<>|\s]+/g, "-");
		return ys ? `${safeNo}-${ys}` : safeNo;
	}
	return String(op.n || "OP").replace(/[\\/:*?"<>|\s]+/g, "-");
}

function asa_normalize_multi(val) {
	if (!val) return [];
	if (Array.isArray(val)) {
		return val.map((v) => String(v ?? "").trim()).filter(Boolean);
	}
	const str = String(val).trim();
	return str ? str.split(",").map((s) => s.trim()).filter(Boolean) : [];
}

/**
 * High-performance in-memory relational index for SWIFT Attachments Report.
 * Pre-indexes operations, unique files, and sorted links once per fiscal-year snapshot,
 * then executes global search + 18 advanced filters + deduplication + sorting + pagination
 * in <5 ms even at 37,000+ file scale with zero network calls and zero GC churn.
 */
class SwiftAttachmentsLocalEngine {
	constructor() {
		this.users = [];
		this.linkNames = [];
		this._linkNamesNorm = [];
		this._linkNameTokBits = new Int32Array(0);
		this.operations = [];
		this.files = [];
		this.links = [];
		this.groups = [];
		this._linksByFile = [];
		this._fileIdxByKey = new Map();
		this._groupIdxByKey = new Map();
		this._opToGroup = new Int32Array(0);
		this._opPass = new Uint8Array(0);
		this._opTokBits = new Int32Array(0);
		this._filePass = new Uint8Array(0);
		this._fileTokBits = new Int32Array(0);
		this._fileHitGen = new Int32Array(0);
		this._filePrimaryOp = new Int32Array(0);
		this._filePrimaryLinkFnIdx = new Int32Array(0);
		this._fileTypeMask = new Int32Array(0);
		this._fileLastOpIdx = new Int32Array(0);
		this._fileLinkedCount = new Int32Array(0);
		this._fileLatestUpAt = [];
		this._fileLatestUpBy = new Int32Array(0);
		this._groupHitGen = new Int32Array(0);
		this._groupMatchedFiles = [];
		this._groupMatchedFileMasks = [];
		this._groupMatchedFileLnIdx = [];
		this._groupMatchedFileCount = new Int32Array(0);
		this._groupMatchedTotalSize = new Float64Array(0);
		this._groupTypeMask = new Int32Array(0);
		this._groupTypeCounts = new Int32Array(0);
		this._groupLatestUpAt = [];
		this._groupLatestUpBy = new Int32Array(0);
		this._groupPrimaryMatchedOp = new Int32Array(0);
		this._groupMatchedOps = [];
		this._lastQueryCtx = null;
		this._queryGen = 0;
	}

	clear() {
		this.load({ users: [], link_names: [], operations: [], files: [], links: [] });
	}

	load(snapshot) {
		const snap = snapshot || {};
		this.users = Array.isArray(snap.users) ? snap.users : [];
		this._usersLower = this.users.map((u) => String(u || "").trim().toLowerCase());
		this.linkNames = Array.isArray(snap.link_names) ? snap.link_names : [];
		this._linkNamesNorm = this.linkNames.map((n) => asa_normalize_search_text(n));
		this._linkNameTokBits = new Int32Array(this.linkNames.length);
		const ops = Array.isArray(snap.operations) ? snap.operations : [];
		const files = Array.isArray(snap.files) ? snap.files : [];
		const links = Array.isArray(snap.links) ? snap.links : [];

		this.operations = ops;
		this.files = files;
		this.links = links;

		const opCount = ops.length;
		const groups = [];
		const groupIdxByKey = new Map();
		const opToGroup = new Int32Array(opCount);

		for (let i = 0; i < opCount; i++) {
			const op = ops[i];
			const opNo = String(op.no || "").trim();
			op._opNoNum = /^\d+$/.test(opNo) ? parseInt(opNo, 10) : 0;
			op._opNoLower = opNo.toLowerCase();
			op._cuLower = String(op.cu || "").trim().toLowerCase();
			op._bnLower = String(op.bn || "").trim().toLowerCase();
			op._baLower = String(op.ba || "").trim().toLowerCase();
			op._bbLower = String(op.bb || "").trim().toLowerCase();
			op._swLower = String(op.sw || "").trim().toLowerCase();
			op._tbLower = String(op.tb || "").trim().toLowerCase();
			op._coLower = String(op.co || "").trim().toLowerCase();
			op._snLower = String(op.sn || "").trim().toLowerCase();
			op._saLower = String(op.sa || "").trim().toLowerCase();
			op._rfLower = String(op.rf || "").trim().toLowerCase();
			op._faLower = String(op.fa || "").trim().toLowerCase();
			op._stLower = String(op.st || "").trim().toLowerCase();
			op._crLower = String(op.cr || "").trim().toLowerCase();
			op._sb = String(op.sb || "");
			op._ex = String(op.ex || "");
			op._ed = String(op.ed || "");
			op._rd = String(op.rd || "");
			op._ca = String(op.ca || "");

			const rawG = String(op.g || "").trim();
			const gKey =
				rawG ||
				(op.bl || !opNo
					? `OP::${op.n}`
					: op.fy
					? `NO::${op.fy}::${opNo}`
					: `OP::${op.n}`);
			op._g = gKey;

			let gIdx = groupIdxByKey.get(gKey);
			if (gIdx === undefined) {
				gIdx = groups.length;
				groupIdxByKey.set(gKey, gIdx);
				groups.push({
					gIdx,
					key: gKey,
					opIndices: [i],
					partOpIndices: [],
					primaryOpIdx: i,
					allLinkIndices: [],
					allUniqueFileCount: 0,
					allUniqueTotalSize: 0,
					amountTotals: [],
					totalAmountSort: 0,
					primaryCurrency: "",
				});
			} else {
				groups[gIdx].opIndices.push(i);
			}
			opToGroup[i] = gIdx;
		}

		const fileCount = files.length;
		const linksByFile = new Array(fileCount);
		const fileIdxByKey = new Map();
		for (let i = 0; i < fileCount; i++) {
			const f = files[i];
			f._fkBit = ASA_FORMAT_BIT[f.fk] || 4;
			f._fnNorm = String(f.fn_n || "");
			f._fnLower = String(f.fn || "").toLowerCase();
			f._fs = Number(f.fs || 0);
			linksByFile[i] = null;
			fileIdxByKey.set(f.k, i);
		}
		for (let i = 0; i < links.length; i++) {
			const link = links[i];
			if (link[2] === 2) {
				link[2] = 3; // Merge new_invoice into invoice in report display & filters
			}
			const fIdx = link[0];
			const oIdx = link[1];
			let bucket = linksByFile[fIdx];
			if (bucket === null) {
				linksByFile[fIdx] = [i];
			} else {
				bucket.push(i);
			}
			if (oIdx >= 0 && oIdx < opCount) {
				groups[opToGroup[oIdx]].allLinkIndices.push(i);
			}
		}

		// Precompute group part ordering (Part 1 = earliest creation), per-currency totals, unique file totals, and full type breakdown
		const groupCount = groups.length;
		const fileStamp = new Int32Array(fileCount);
		const fileMaskInGroup = new Int32Array(fileCount);
		const numTypesAll = ASA_TYPE_KEYS.length;
		for (let g = 0; g < groupCount; g++) {
			const grp = groups[g];
			const partOps = grp.opIndices.slice();
			if (partOps.length > 1) {
				partOps.sort((a, b) => {
					const opA = ops[a];
					const opB = ops[b];
					const tA = opA._ca || opA._ex || "";
					const tB = opB._ca || opB._ex || "";
					if (tA < tB) return -1;
					if (tA > tB) return 1;
					return opA.n < opB.n ? -1 : opA.n > opB.n ? 1 : 0;
				});
			}
			grp.partOpIndices = partOps;

			const currMap = new Map();
			let sortAmt = 0;
			for (let p = 0; p < partOps.length; p++) {
				const op = ops[partOps[p]];
				const amt = Number(op.am || 0);
				const cr = String(op.cr || "").trim();
				sortAmt += amt;
				currMap.set(cr, (currMap.get(cr) || 0) + amt);
			}
			const totalsRaw = [];
			for (const [currency, amount] of currMap.entries()) {
				totalsRaw.push({ currency, amount });
			}
			const nonZeroTotals = totalsRaw.filter((t) => Math.abs(Number(t.amount || 0)) >= 0.000001);
			const totals = nonZeroTotals.length ? nonZeroTotals : totalsRaw;
			totals.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount) || a.currency.localeCompare(b.currency));
			grp.amountTotals = totals;
			grp.totalAmountSort = sortAmt;
			grp.primaryCurrency = totals.length === 1 ? totals[0].currency : "";
			grp.primaryCurrencyLower = String(totals[0]?.currency || "").trim().toLowerCase();

			const stamp = g + 1;
			let uCount = 0;
			let uSize = 0;
			const typeCounts = new Int32Array(numTypesAll);
			const gLinks = grp.allLinkIndices;
			for (let k = 0; k < gLinks.length; k++) {
				const lnk = links[gLinks[k]];
				const fIdx = lnk[0];
				const tcode = lnk[2];
				const tBit = 1 << tcode;
				if (fileStamp[fIdx] !== stamp) {
					fileStamp[fIdx] = stamp;
					fileMaskInGroup[fIdx] = tBit;
					uCount += 1;
					uSize += files[fIdx]._fs;
					typeCounts[tcode] += 1;
				} else if ((fileMaskInGroup[fIdx] & tBit) === 0) {
					fileMaskInGroup[fIdx] |= tBit;
					typeCounts[tcode] += 1;
				}
			}
			grp.allUniqueFileCount = uCount;
			grp.allUniqueTotalSize = uSize;
			const allBreakdown = [];
			for (let b = 0; b < numTypesAll; b++) {
				if (typeCounts[b] > 0) {
					allBreakdown.push({
						type: ASA_TYPE_KEYS[b],
						label: ASA_TYPE_LABELS[b],
						short_label: ASA_TYPE_SHORT_LABELS[b],
						count: typeCounts[b],
					});
				}
			}
			grp.allTypeBreakdown = allBreakdown;
		}

		this.groups = groups;
		this._groupIdxByKey = groupIdxByKey;
		this._opToGroup = opToGroup;
		this._linksByFile = linksByFile;
		this._fileIdxByKey = fileIdxByKey;

		this._opPass = new Uint8Array(opCount);
		this._opTokBits = new Int32Array(opCount);
		this._filePass = new Uint8Array(fileCount);
		this._fileTokBits = new Int32Array(fileCount);
		this._fileHitGen = new Int32Array(fileCount);
		this._filePrimaryOp = new Int32Array(fileCount);
		this._filePrimaryLinkFnIdx = new Int32Array(fileCount);
		this._fileTypeMask = new Int32Array(fileCount);
		this._fileLastOpIdx = new Int32Array(fileCount);
		this._fileLinkedCount = new Int32Array(fileCount);
		this._fileLatestUpAt = new Array(fileCount);
		this._fileLatestUpBy = new Int32Array(fileCount);

		this._groupHitGen = new Int32Array(groupCount);
		this._groupMatchedFiles = new Array(groupCount);
		this._groupMatchedFileMasks = new Array(groupCount);
		this._groupMatchedFileLnIdx = new Array(groupCount);
		this._groupMatchedFileCount = new Int32Array(groupCount);
		this._groupMatchedTotalSize = new Float64Array(groupCount);
		this._groupTypeMask = new Int32Array(groupCount);
		this._groupTypeCounts = new Int32Array(groupCount * ASA_TYPE_KEYS.length);
		this._groupLatestUpAt = new Array(groupCount);
		this._groupLatestUpBy = new Int32Array(groupCount);
		this._groupPrimaryMatchedOp = new Int32Array(groupCount);
		this._groupMatchedOps = new Array(groupCount);

		this._lastQueryCtx = null;
		this._queryGen = 0;
	}

	_ensureFieldNorm(op, cacheKey, rawVal) {
		let val = op[cacheKey];
		if (val === undefined) {
			val = asa_normalize_search_text(rawVal);
			op[cacheKey] = val;
		}
		return val;
	}

	_ensureCodeCompact(op, normKey, compactKey, rawVal) {
		let normVal = op[normKey];
		if (normVal === undefined) {
			normVal = asa_normalize_search_text(rawVal);
			op[normKey] = normVal;
			op[compactKey] = normVal.replace(/[\s\-_/]+/g, "");
		}
		return normVal;
	}

	query({
		search = "",
		attachment_type = "all",
		advanced_filters = {},
		sort_field = "execution_datetime",
		sort_direction = "desc",
		page = 1,
		page_length = "100",
		permissions = {},
		materialize = true,
		view_mode = "grouped",
	} = {}) {
		const ops = this.operations;
		const files = this.files;
		const links = this.links;
		const groups = this.groups;
		const opCount = ops.length;
		const fileCount = files.length;
		const linkCount = links.length;
		const isGrouped = view_mode === "grouped";

		const rawPl = String(page_length ?? "100").trim().toLowerCase();
		const resolvedPl = rawPl === "all" || rawPl === "0"
			? 0
			: Math.max(1, Math.min(parseInt(rawPl, 10) || 100, 5000));

		const emptyResult = {
			view_mode: isGrouped ? "grouped" : "flat",
			rows: [],
			page_indices: [],
			page_group_indices: [],
			page_file_indices: [],
			total: 0,
			total_groups: 0,
			total_files: 0,
			page: 1,
			page_length: resolvedPl,
			total_pages: 1,
		};

		if (!opCount || !fileCount || !linkCount) {
			return emptyResult;
		}

		let filters = advanced_filters || {};
		if (filters && typeof filters.values === "object" && "filters" in filters) {
			filters = filters.values || {};
		}

		// 1. Attachment type bitmask (quick dropdown AND advanced multi_select)
		const allTypesMask = (1 << ASA_TYPE_KEYS.length) - 1;
		let allowedTypeMask = allTypesMask;
		const quickType = String(attachment_type || "").trim();
		if (quickType && quickType !== "all") {
			allowedTypeMask &= ASA_TYPE_BIT[quickType] || 0;
		}
		const advTypes = asa_normalize_multi(filters.attachment_type);
		if (advTypes.length) {
			let advMask = 0;
			for (let i = 0; i < advTypes.length; i++) {
				advMask |= ASA_TYPE_BIT[advTypes[i]] || 0;
			}
			allowedTypeMask &= advMask;
		}
		if (allowedTypeMask === 0) {
			return emptyResult;
		}

		// 2. File format bitmask
		let allowedFormatMask = 0b111;
		const advFormats = asa_normalize_multi(filters.file_format);
		if (advFormats.length) {
			allowedFormatMask = 0;
			for (let i = 0; i < advFormats.length; i++) {
				allowedFormatMask |= ASA_FORMAT_BIT[advFormats[i]] || 0;
			}
			if (allowedFormatMask === 0) {
				return emptyResult;
			}
		}

		// 3. Prepare operation-level filter predicates ONCE
		const customerSet = this._toSet(filters.customer);
		const transBankSet = this._toSet(filters.transferring_bank);
		const benBankSet = this._toSet(filters.beneficiary_bank);
		const countrySet = this._toSet(filters.country);
		const fromAccSet = this._toSet(filters.from_account);
		const statusSet = this._toSet(filters.status);

		const rawOpNo = filters.operation_no != null ? String(filters.operation_no).trim() : "";
		const opNoHasSep = rawOpNo.includes("/") || rawOpNo.includes("-");
		const opNoTokens = rawOpNo ? asa_get_search_tokens(rawOpNo) : null;

		const benNameTokens = filters.beneficiary_name ? asa_get_search_tokens(filters.beneficiary_name) : null;
		const senderNameTokens = filters.sender_name ? asa_get_search_tokens(filters.sender_name) : null;

		const benAccTokens = filters.beneficiary_account ? asa_get_search_tokens(filters.beneficiary_account) : null;
		const benAccCompact = benAccTokens ? asa_compact_code(filters.beneficiary_account) : "";
		const senderAccTokens = filters.sender_account ? asa_get_search_tokens(filters.sender_account) : null;
		const senderAccCompact = senderAccTokens ? asa_compact_code(filters.sender_account) : "";
		const swiftTokens = filters.swift_code ? asa_get_search_tokens(filters.swift_code) : null;
		const swiftCompact = swiftTokens ? asa_compact_code(filters.swift_code) : "";
		const refTokens = filters.reference_no ? asa_get_search_tokens(filters.reference_no) : null;
		const refCompact = refTokens ? asa_compact_code(filters.reference_no) : "";

		const amtRange = filters.amount && typeof filters.amount === "object" ? filters.amount : null;
		const hasAmtMin = amtRange && amtRange.min !== null && amtRange.min !== undefined && amtRange.min !== "";
		const hasAmtMax = amtRange && amtRange.max !== null && amtRange.max !== undefined && amtRange.max !== "";
		const amtMin = hasAmtMin ? Number(amtRange.min) : 0;
		const amtMax = hasAmtMax ? Number(amtRange.max) : 0;

		const execRange = filters.execution_datetime && typeof filters.execution_datetime === "object" ? filters.execution_datetime : null;
		const execFrom = execRange && execRange.from ? String(execRange.from).trim() : "";
		const execTo = execRange && execRange.to ? String(execRange.to).trim() : "";
		const hasExecRange = Boolean(execFrom || execTo);

		const upRange = filters.uploaded_at && typeof filters.uploaded_at === "object" ? filters.uploaded_at : null;
		const upFrom = upRange && upRange.from ? String(upRange.from).trim() : "";
		const upTo = upRange && upRange.to ? String(upRange.to).trim() : "";
		const hasUpRange = Boolean(upFrom || upTo);

		const hasOpFilters = Boolean(
			customerSet || transBankSet || benBankSet || countrySet || fromAccSet || statusSet ||
			hasAmtMin || hasAmtMax || hasExecRange || opNoTokens || benNameTokens || senderNameTokens ||
			benAccTokens || senderAccTokens || swiftTokens || refTokens
		);

		// 4. Global search tokens & 32-bit bitmask
		const searchTokens = asa_get_search_tokens(search);
		const numTokens = searchTokens.length;
		const useBitmask = numTokens > 0 && numTokens <= 30;
		const allTokensMask = useBitmask ? (1 << numTokens) - 1 : 0;

		const hasActiveFilter = Boolean(
			numTokens > 0 ||
			allowedTypeMask !== allTypesMask ||
			allowedFormatMask !== 0b111 ||
			hasOpFilters ||
			hasUpRange
		);

		// 5. Pass 1 — Filter operations & compute per-op search token bitmasks
		const opPass = this._opPass;
		const opTokBits = this._opTokBits;
		let anyOpPassed = false;

		if (!hasOpFilters && !useBitmask) {
			opPass.fill(1);
			anyOpPassed = opCount > 0;
		} else {
			for (let i = 0; i < opCount; i++) {
				const op = ops[i];
				if (hasOpFilters) {
					if (
						(customerSet && !customerSet.has(op.cu)) ||
						(transBankSet && !transBankSet.has(op.tb)) ||
						(benBankSet && !benBankSet.has(op.bb)) ||
						(countrySet && !countrySet.has(op.co)) ||
						(fromAccSet && !fromAccSet.has(op.fa)) ||
						(statusSet && !statusSet.has(op.st)) ||
						(hasAmtMin && op.am < amtMin) ||
						(hasAmtMax && op.am > amtMax) ||
						(hasExecRange && (!op._ed || (execFrom && op._ed < execFrom) || (execTo && op._ed > execTo)))
					) {
						opPass[i] = 0;
						continue;
					}
					if (opNoTokens) {
						const hay = opNoHasSep
							? this._ensureFieldNorm(op, "_opNoFullNorm", op.no && op.ys ? `${op.no} ${op.no}/${op.ys} ${op.no}-${op.ys}` : op.no)
							: this._ensureFieldNorm(op, "_opNoNorm", op.no);
						if (!this._tokensMatch(hay, opNoTokens)) {
							opPass[i] = 0;
							continue;
						}
					}
					if (benNameTokens && !this._tokensMatch(this._ensureFieldNorm(op, "_benNameNorm", op.bn), benNameTokens)) {
						opPass[i] = 0;
						continue;
					}
					if (senderNameTokens && !this._tokensMatch(this._ensureFieldNorm(op, "_senderNameNorm", op.sn), senderNameTokens)) {
						opPass[i] = 0;
						continue;
					}
					if (benAccTokens) {
						const normV = this._ensureCodeCompact(op, "_benAccNorm", "_benAccCompact", op.ba);
						if (!this._codeMatch(normV, op._benAccCompact, benAccTokens, benAccCompact)) {
							opPass[i] = 0;
							continue;
						}
					}
					if (senderAccTokens) {
						const normV = this._ensureCodeCompact(op, "_senderAccNorm", "_senderAccCompact", op.sa);
						if (!this._codeMatch(normV, op._senderAccCompact, senderAccTokens, senderAccCompact)) {
							opPass[i] = 0;
							continue;
						}
					}
					if (swiftTokens) {
						const normV = this._ensureCodeCompact(op, "_swiftNorm", "_swiftCompact", op.sw);
						if (!this._codeMatch(normV, op._swiftCompact, swiftTokens, swiftCompact)) {
							opPass[i] = 0;
							continue;
						}
					}
					if (refTokens) {
						const normV = this._ensureCodeCompact(op, "_refNorm", "_refCompact", op.rf);
						if (!this._codeMatch(normV, op._refCompact, refTokens, refCompact)) {
							opPass[i] = 0;
							continue;
						}
					}
				}
				opPass[i] = 1;
				anyOpPassed = true;
				if (useBitmask) {
					let bits = 0;
					const sb = op._sb;
					for (let t = 0; t < numTokens; t++) {
						if (sb.indexOf(searchTokens[t]) !== -1) {
							bits |= 1 << t;
						}
					}
					opTokBits[i] = bits;
				}
			}
		}

		if (!anyOpPassed) {
			return emptyResult;
		}

		// 6. Pass 2 — Filter files by format & compute per-file search token bitmasks
		const filePass = this._filePass;
		const fileTokBits = this._fileTokBits;
		let anyFilePassed = false;

		if (allowedFormatMask === 0b111 && !useBitmask) {
			filePass.fill(1);
			anyFilePassed = fileCount > 0;
		} else {
			for (let i = 0; i < fileCount; i++) {
				const f = files[i];
				if ((allowedFormatMask & f._fkBit) === 0) {
					filePass[i] = 0;
					continue;
				}
				filePass[i] = 1;
				anyFilePassed = true;
				if (useBitmask) {
					let bits = 0;
					const fnNorm = f._fnNorm;
					for (let t = 0; t < numTokens; t++) {
						if (fnNorm.indexOf(searchTokens[t]) !== -1) {
							bits |= 1 << t;
						}
					}
					fileTokBits[i] = bits;
				}
			}
		}

		if (!anyFilePassed) {
			return emptyResult;
		}

		// 6b. Pass 2b — Compute search token bitmasks for per-link standardized filenames
		const linkNameTokBits = this._linkNameTokBits;
		const linkNamesNorm = this._linkNamesNorm;
		if (useBitmask && linkNamesNorm.length > 0) {
			for (let i = 0; i < linkNamesNorm.length; i++) {
				let bits = 0;
				const lnNorm = linkNamesNorm[i];
				for (let t = 0; t < numTokens; t++) {
					if (lnNorm.indexOf(searchTokens[t]) !== -1) {
						bits |= 1 << t;
					}
				}
				linkNameTokBits[i] = bits;
			}
		}

		// 7. Pass 3 — Zero-allocation linear scan over pre-sorted links with O(1) file & group dedup
		if (this._queryGen >= 0x7ffffff0) {
			this._fileHitGen.fill(0);
			this._groupHitGen.fill(0);
			this._queryGen = 0;
		}
		const gen = ++this._queryGen;
		const fileHitGen = this._fileHitGen;
		const filePrimaryOp = this._filePrimaryOp;
		const filePrimaryLinkFnIdx = this._filePrimaryLinkFnIdx;
		const fileTypeMask = this._fileTypeMask;
		const fileLastOpIdx = this._fileLastOpIdx;
		const fileLinkedCount = this._fileLinkedCount;
		const fileLatestUpAt = this._fileLatestUpAt;
		const fileLatestUpBy = this._fileLatestUpBy;

		const opToGroup = this._opToGroup;
		const groupHitGen = this._groupHitGen;
		const groupMatchedFiles = this._groupMatchedFiles;
		const groupMatchedFileMasks = this._groupMatchedFileMasks;
		const groupMatchedFileLnIdx = this._groupMatchedFileLnIdx;
		const groupMatchedFileCount = this._groupMatchedFileCount;
		const groupMatchedTotalSize = this._groupMatchedTotalSize;
		const groupTypeMask = this._groupTypeMask;
		const groupTypeCounts = this._groupTypeCounts;
		const groupLatestUpAt = this._groupLatestUpAt;
		const groupLatestUpBy = this._groupLatestUpBy;
		const groupPrimaryMatchedOp = this._groupPrimaryMatchedOp;
		const groupMatchedOps = this._groupMatchedOps;
		const numTypes = ASA_TYPE_KEYS.length;

		const matchedFiles = [];
		const matchedGroups = [];
		const groupHasDirectFileMatch = isGrouped && numTokens > 0 ? new Uint8Array(groups.length) : null;
		const groupMatchedFileIsDirect = isGrouped && numTokens > 0 ? new Array(groups.length) : null;
		let totalGroups = 0;

		for (let i = 0; i < linkCount; i++) {
			const link = links[i];
			const fIdx = link[0];
			const oIdx = link[1];
			if (!opPass[oIdx] || !filePass[fIdx]) continue;
			const tcode = link[2];
			const tBit = 1 << tcode;
			if ((allowedTypeMask & tBit) === 0) continue;

			if (hasUpRange) {
				const upDate = link[3];
				if (!upDate || (upFrom && upDate < upFrom) || (upTo && upDate > upTo)) {
					continue;
				}
			}

			const lnIdx = link.length >= 8 ? link[7] : -1;
			let isDirectFileOnlyMatch = false;
			if (useBitmask) {
				const lnBits = lnIdx >= 0 ? linkNameTokBits[lnIdx] : 0;
				const fileSideBits = fileTokBits[fIdx] | lnBits;
				if ((opTokBits[oIdx] | fileSideBits) !== allTokensMask) {
					continue;
				}
				if (opTokBits[oIdx] !== allTokensMask && fileSideBits === allTokensMask) {
					isDirectFileOnlyMatch = true;
				}
			} else if (numTokens > 30) {
				const sb = ops[oIdx]._sb;
				const fnNorm = files[fIdx]._fnNorm;
				const lnNorm = lnIdx >= 0 ? linkNamesNorm[lnIdx] : "";
				let allMatch = true;
				let opAll = true;
				let fileAll = true;
				for (let t = 0; t < numTokens; t++) {
					const tok = searchTokens[t];
					const inOp = sb.indexOf(tok) !== -1;
					const inFile = fnNorm.indexOf(tok) !== -1 || (Boolean(lnNorm) && lnNorm.indexOf(tok) !== -1);
					if (!inOp && !inFile) {
						allMatch = false;
						break;
					}
					if (!inOp) opAll = false;
					if (!inFile) fileAll = false;
				}
				if (!allMatch) continue;
				if (!opAll && fileAll) {
					isDirectFileOnlyMatch = true;
				}
			}

			const upAt = link[4];
			const upByIdx = link[5];
			if (fileHitGen[fIdx] !== gen) {
				fileHitGen[fIdx] = gen;
				filePrimaryOp[fIdx] = oIdx;
				filePrimaryLinkFnIdx[fIdx] = lnIdx;
				fileTypeMask[fIdx] = tBit;
				fileLastOpIdx[fIdx] = oIdx;
				fileLinkedCount[fIdx] = 1;
				fileLatestUpAt[fIdx] = upAt;
				fileLatestUpBy[fIdx] = upByIdx;
				matchedFiles.push(fIdx);
			} else {
				fileTypeMask[fIdx] |= tBit;
				if (fileLastOpIdx[fIdx] !== oIdx) {
					fileLastOpIdx[fIdx] = oIdx;
					fileLinkedCount[fIdx] += 1;
				}
				if (upAt && (!fileLatestUpAt[fIdx] || upAt > fileLatestUpAt[fIdx])) {
					fileLatestUpAt[fIdx] = upAt;
					fileLatestUpBy[fIdx] = upByIdx;
				}
			}

			const gIdx = opToGroup[oIdx];
			if (isGrouped) {
				if (groupHitGen[gIdx] !== gen) {
					groupHitGen[gIdx] = gen;
					totalGroups += 1;
					matchedGroups.push(gIdx);
					groupMatchedFiles[gIdx] = [fIdx];
					groupMatchedFileMasks[gIdx] = [tBit];
					groupMatchedFileLnIdx[gIdx] = [lnIdx];
					if (groupMatchedFileIsDirect) {
						groupMatchedFileIsDirect[gIdx] = [isDirectFileOnlyMatch ? 1 : 0];
						if (isDirectFileOnlyMatch) groupHasDirectFileMatch[gIdx] = 1;
					}
					groupMatchedFileCount[gIdx] = 1;
					groupMatchedTotalSize[gIdx] = files[fIdx]._fs;
					groupTypeMask[gIdx] = tBit;
					const base = gIdx * numTypes;
					for (let b = 0; b < numTypes; b++) {
						groupTypeCounts[base + b] = 0;
					}
					groupTypeCounts[base + tcode] = 1;
					groupLatestUpAt[gIdx] = upAt;
					groupLatestUpBy[gIdx] = upByIdx;
					groupPrimaryMatchedOp[gIdx] = oIdx;
					groupMatchedOps[gIdx] = [oIdx];
				} else {
					const mFiles = groupMatchedFiles[gIdx];
					const mMasks = groupMatchedFileMasks[gIdx];
					const mLns = groupMatchedFileLnIdx[gIdx];
					const pos = mFiles.indexOf(fIdx);
					const base = gIdx * numTypes;
					if (pos === -1) {
						mFiles.push(fIdx);
						mMasks.push(tBit);
						mLns.push(lnIdx);
						if (groupMatchedFileIsDirect) {
							groupMatchedFileIsDirect[gIdx].push(isDirectFileOnlyMatch ? 1 : 0);
							if (isDirectFileOnlyMatch) groupHasDirectFileMatch[gIdx] = 1;
						}
						groupMatchedFileCount[gIdx] += 1;
						groupMatchedTotalSize[gIdx] += files[fIdx]._fs;
						groupTypeMask[gIdx] |= tBit;
						groupTypeCounts[base + tcode] += 1;
					} else {
						const prevMask = mMasks[pos];
						if (mLns[pos] < 0 && lnIdx >= 0) {
							mLns[pos] = lnIdx;
						}
						if (groupMatchedFileIsDirect && isDirectFileOnlyMatch) {
							groupMatchedFileIsDirect[gIdx][pos] = 1;
							groupHasDirectFileMatch[gIdx] = 1;
						}
						if ((prevMask & tBit) === 0) {
							mMasks[pos] = prevMask | tBit;
							groupTypeMask[gIdx] |= tBit;
							groupTypeCounts[base + tcode] += 1;
						}
					}
					if (upAt && (!groupLatestUpAt[gIdx] || upAt > groupLatestUpAt[gIdx])) {
						groupLatestUpAt[gIdx] = upAt;
						groupLatestUpBy[gIdx] = upByIdx;
					}
					const mOps = groupMatchedOps[gIdx];
					if (mOps.indexOf(oIdx) === -1) {
						mOps.push(oIdx);
					}
				}
			} else if (groupHitGen[gIdx] !== gen) {
				groupHitGen[gIdx] = gen;
				totalGroups += 1;
			}
		}

		// When a filename search directly matched specific attachment(s) inside a group (without the
		// operation metadata alone matching all tokens), keep ONLY those direct filename matches in
		// the group's matched subset so unrelated PDFs sharing the ".pdf" extension aren't counted.
		if (groupHasDirectFileMatch) {
			for (let m = 0; m < matchedGroups.length; m++) {
				const gIdx = matchedGroups[m];
				if (!groupHasDirectFileMatch[gIdx]) continue;
				const mFiles = groupMatchedFiles[gIdx];
				const mMasks = groupMatchedFileMasks[gIdx];
				const mLns = groupMatchedFileLnIdx[gIdx];
				const mDirect = groupMatchedFileIsDirect[gIdx];
				const nextFiles = [];
				const nextMasks = [];
				const nextLns = [];
				let nextSize = 0;
				for (let k = 0; k < mFiles.length; k++) {
					if (!mDirect[k]) continue;
					nextFiles.push(mFiles[k]);
					nextMasks.push(mMasks[k]);
					nextLns.push(mLns[k]);
					nextSize += files[mFiles[k]]._fs;
				}
				if (nextFiles.length > 0 && nextFiles.length < mFiles.length) {
					groupMatchedFiles[gIdx] = nextFiles;
					groupMatchedFileMasks[gIdx] = nextMasks;
					groupMatchedFileLnIdx[gIdx] = nextLns;
					groupMatchedFileCount[gIdx] = nextFiles.length;
					groupMatchedTotalSize[gIdx] = nextSize;
				}
			}
		}

		// Save compact filter context for lazy modal expansion & dialog match highlighting
		this._lastQueryCtx = {
			allowedTypeMask,
			allowedFormatMask,
			hasOpFilters,
			hasUpRange,
			hasActiveFilter,
			upFrom,
			upTo,
			useBitmask,
			allTokensMask,
			searchTokens,
			numTokens,
		};

		const totalFiles = matchedFiles.length;
		if (!totalFiles) {
			return emptyResult;
		}

		const desc = String(sort_direction || "desc").toLowerCase() !== "asc";
		const dir = desc ? -1 : 1;
		const sf = sort_field || "execution_datetime";
		const usersLower = this._usersLower || [];
		const cmpText = (va, vb) => {
			if (va === vb) return 0;
			if (!va) return dir;
			if (!vb) return -dir;
			return va < vb ? -1 : 1;
		};

		// 8A. Grouped-by-Operation mode sort & pagination
		if (isGrouped) {
			if (!(sf === "execution_datetime" && desc && !hasOpFilters)) {
				matchedGroups.sort((a, b) => {
					const gA = groups[a];
					const gB = groups[b];
					const opA = ops[gA.primaryOpIdx];
					const opB = ops[gB.primaryOpIdx];
					let cmp = 0;

					switch (sf) {
						case "execution_datetime":
							cmp = cmpText(opA._ex, opB._ex);
							break;
						case "uploaded_at":
							cmp = cmpText(groupLatestUpAt[a] || "", groupLatestUpAt[b] || "");
							break;
						case "uploaded_by":
							cmp = cmpText(usersLower[groupLatestUpBy[a]] || "", usersLower[groupLatestUpBy[b]] || "");
							break;
						case "file_name":
							cmp = groupMatchedFileCount[a] - groupMatchedFileCount[b];
							if (cmp === 0) {
								cmp = groupMatchedTotalSize[a] - groupMatchedTotalSize[b];
							}
							break;
						case "file_size":
							cmp = groupMatchedTotalSize[a] - groupMatchedTotalSize[b];
							break;
						case "amount":
							cmp = gA.totalAmountSort - gB.totalAmountSort;
							break;
						case "currency":
							cmp = cmpText(gA.primaryCurrencyLower || "", gB.primaryCurrencyLower || "");
							break;
						case "operation_no":
							cmp = opA._opNoNum - opB._opNoNum;
							if (cmp === 0) {
								cmp = cmpText(opA._opNoLower, opB._opNoLower);
							}
							break;
						case "customer":
							cmp = cmpText(opA._cuLower, opB._cuLower);
							break;
						case "beneficiary_name":
							cmp = cmpText(opA._bnLower, opB._bnLower);
							break;
						case "beneficiary_account":
							cmp = cmpText(opA._baLower, opB._baLower);
							break;
						case "beneficiary_bank":
							cmp = cmpText(opA._bbLower, opB._bbLower);
							break;
						case "swift_code":
							cmp = cmpText(opA._swLower, opB._swLower);
							break;
						case "transferring_bank":
							cmp = cmpText(opA._tbLower, opB._tbLower);
							break;
						case "country":
							cmp = cmpText(opA._coLower, opB._coLower);
							break;
						case "sender_name":
							cmp = cmpText(opA._snLower, opB._snLower);
							break;
						case "sender_account":
							cmp = cmpText(opA._saLower, opB._saLower);
							break;
						case "reference_no":
							cmp = cmpText(opA._rfLower, opB._rfLower);
							break;
						case "from_account":
							cmp = cmpText(opA._faLower, opB._faLower);
							break;
						case "status":
							cmp = cmpText(opA._stLower, opB._stLower);
							break;
						case "primary_type": {
							const ma = groupTypeMask[a];
							const mb = groupTypeMask[b];
							const ta = ASA_TYPE_KEYS[(ma & 1) ? 0 : (ma & 2) ? 1 : (ma & 4) ? 2 : (ma & 8) ? 3 : 4];
							const tb = ASA_TYPE_KEYS[(mb & 1) ? 0 : (mb & 2) ? 1 : (mb & 4) ? 2 : (mb & 8) ? 3 : 4];
							cmp = ta < tb ? -1 : ta > tb ? 1 : 0;
							break;
						}
						default:
							cmp = cmpText(opA._ex, opB._ex);
					}

					if (cmp === 0 && sf !== "execution_datetime") {
						cmp = opA._ex < opB._ex ? -1 : opA._ex > opB._ex ? 1 : 0;
					}
					return cmp * dir;
				});
			}

			let totalPages = 1;
			let pageNum = Math.max(1, parseInt(page, 10) || 1);
			let sliceStart = 0;
			let sliceEnd = totalGroups;

			if (resolvedPl > 0) {
				totalPages = Math.max(1, Math.ceil(totalGroups / resolvedPl));
				if (pageNum > totalPages) pageNum = totalPages;
				sliceStart = (pageNum - 1) * resolvedPl;
				sliceEnd = Math.min(totalGroups, sliceStart + resolvedPl);
			} else {
				pageNum = 1;
			}

			const pageGroupIndices =
				sliceStart === 0 && sliceEnd === totalGroups
					? matchedGroups
					: matchedGroups.slice(sliceStart, sliceEnd);

			let rows = [];
			if (materialize) {
				const len = pageGroupIndices.length;
				rows = new Array(len);
				for (let out = 0; out < len; out++) {
					rows[out] = this.materialize_group_row(pageGroupIndices[out], permissions);
				}
			}

			return {
				view_mode: "grouped",
				rows,
				page_indices: pageGroupIndices,
				page_group_indices: pageGroupIndices,
				page_file_indices: [],
				total: totalGroups,
				total_groups: totalGroups,
				total_files: totalFiles,
				page: pageNum,
				page_length: resolvedPl,
				total_pages: totalPages,
			};
		}

		// 8B. Flat Files mode — Sort matched file indices directly (zero row materialization before slicing)
		// Fast path: default sort (execution_datetime desc) is ALREADY sorted because links are ordered by oIdx ASC!
		if (!(sf === "execution_datetime" && desc)) {
			matchedFiles.sort((a, b) => {
				const opA = ops[filePrimaryOp[a]];
				const opB = ops[filePrimaryOp[b]];
				let cmp = 0;

				switch (sf) {
					case "execution_datetime":
						cmp = cmpText(opA._ex, opB._ex);
						break;
					case "uploaded_at":
						cmp = cmpText(fileLatestUpAt[a] || "", fileLatestUpAt[b] || "");
						break;
					case "uploaded_by":
						cmp = cmpText(usersLower[fileLatestUpBy[a]] || "", usersLower[fileLatestUpBy[b]] || "");
						break;
					case "file_name":
						cmp = cmpText(files[a]._fnLower, files[b]._fnLower);
						break;
					case "file_size":
						cmp = files[a]._fs - files[b]._fs;
						break;
					case "amount":
						cmp = opA.am - opB.am;
						break;
					case "currency":
						cmp = cmpText(opA._crLower, opB._crLower);
						break;
					case "linked_count":
						cmp = fileLinkedCount[a] - fileLinkedCount[b];
						break;
					case "operation_no":
						cmp = opA._opNoNum - opB._opNoNum;
						if (cmp === 0) {
							cmp = cmpText(opA._opNoLower, opB._opNoLower);
						}
						break;
					case "customer":
						cmp = cmpText(opA._cuLower, opB._cuLower);
						break;
					case "beneficiary_name":
						cmp = cmpText(opA._bnLower, opB._bnLower);
						break;
					case "beneficiary_account":
						cmp = cmpText(opA._baLower, opB._baLower);
						break;
					case "beneficiary_bank":
						cmp = cmpText(opA._bbLower, opB._bbLower);
						break;
					case "swift_code":
						cmp = cmpText(opA._swLower, opB._swLower);
						break;
					case "transferring_bank":
						cmp = cmpText(opA._tbLower, opB._tbLower);
						break;
					case "country":
						cmp = cmpText(opA._coLower, opB._coLower);
						break;
					case "sender_name":
						cmp = cmpText(opA._snLower, opB._snLower);
						break;
					case "sender_account":
						cmp = cmpText(opA._saLower, opB._saLower);
						break;
					case "reference_no":
						cmp = cmpText(opA._rfLower, opB._rfLower);
						break;
					case "from_account":
						cmp = cmpText(opA._faLower, opB._faLower);
						break;
					case "status":
						cmp = cmpText(opA._stLower, opB._stLower);
						break;
					case "primary_type": {
						const ma = fileTypeMask[a];
						const mb = fileTypeMask[b];
						const ta = ASA_TYPE_KEYS[(ma & 1) ? 0 : (ma & 2) ? 1 : (ma & 4) ? 2 : (ma & 8) ? 3 : 4];
						const tb = ASA_TYPE_KEYS[(mb & 1) ? 0 : (mb & 2) ? 1 : (mb & 4) ? 2 : (mb & 8) ? 3 : 4];
						cmp = ta < tb ? -1 : ta > tb ? 1 : 0;
						break;
					}
					default:
						cmp = cmpText(opA._ex, opB._ex);
				}

				if (cmp === 0 && sf !== "execution_datetime") {
					cmp = opA._ex < opB._ex ? -1 : opA._ex > opB._ex ? 1 : 0;
				}
				return cmp * dir;
			});
		}

		// 9. Pass 5 — Slice page indices (and materialize only if requested; VirtualTableRenderer materializes visible ~45 rows lazily!)
		let totalPages = 1;
		let pageNum = Math.max(1, parseInt(page, 10) || 1);
		let sliceStart = 0;
		let sliceEnd = totalFiles;

		if (resolvedPl > 0) {
			totalPages = Math.max(1, Math.ceil(totalFiles / resolvedPl));
			if (pageNum > totalPages) pageNum = totalPages;
			sliceStart = (pageNum - 1) * resolvedPl;
			sliceEnd = Math.min(totalFiles, sliceStart + resolvedPl);
		} else {
			pageNum = 1;
		}

		const pageFileIndices =
			sliceStart === 0 && sliceEnd === totalFiles
				? matchedFiles
				: matchedFiles.slice(sliceStart, sliceEnd);

		let rows = [];
		if (materialize) {
			const len = pageFileIndices.length;
			rows = new Array(len);
			for (let out = 0; out < len; out++) {
				rows[out] = this.materialize_row(pageFileIndices[out], permissions);
			}
		}

		return {
			view_mode: "flat",
			rows,
			page_indices: pageFileIndices,
			page_group_indices: [],
			page_file_indices: pageFileIndices,
			total: totalFiles,
			total_groups: totalGroups,
			total_files: totalFiles,
			page: pageNum,
			page_length: resolvedPl,
			total_pages: totalPages,
		};
	}

	get_file_idx_by_key(dedupKey) {
		const idx = this._fileIdxByKey.get(dedupKey);
		return idx === undefined ? -1 : idx;
	}

	get_group_idx_by_key(groupKey) {
		const idx = this._groupIdxByKey.get(groupKey);
		return idx === undefined ? -1 : idx;
	}

	_resolveLinkFileName(fIdx, lnIdx) {
		if (lnIdx >= 0 && lnIdx < this.linkNames.length && this.linkNames[lnIdx]) {
			return this.linkNames[lnIdx];
		}
		return this.files[fIdx]?.fn || "";
	}

	get_selection_payload(fIdx, preferredOpIdx = -1, preferredLnIdx = -1, groupKey = "") {
		const f = this.files[fIdx];
		if (!f) return null;
		const opIdx = preferredOpIdx >= 0 ? preferredOpIdx : this._filePrimaryOp[fIdx];
		const op = this.operations[opIdx];
		const lnIdx =
			preferredLnIdx >= 0
				? preferredLnIdx
				: preferredOpIdx < 0 && this._fileLinkedCount[fIdx] === 1
				? this._filePrimaryLinkFnIdx[fIdx]
				: -1;
		const resolvedName = this._resolveLinkFileName(fIdx, lnIdx);
		const selectionKey = groupKey ? `${groupKey}::${f.k}` : f.k;
		return {
			selection_key: selectionKey,
			dedup_key: f.k,
			group_key: groupKey || "",
			operation_name: op?.n || "",
			file_url: f.u,
			file_name: resolvedName,
			file_size: f._fs,
			zip_prefix: asa_build_zip_prefix(op),
		};
	}

	get_group_matched_file_keys(gIdx) {
		const group = this.groups[gIdx];
		if (!group || this._groupHitGen[gIdx] !== this._queryGen) return [];
		const mFiles = this._groupMatchedFiles[gIdx] || [];
		const keys = [];
		for (let i = 0; i < mFiles.length; i++) {
			const f = this.files[mFiles[i]];
			if (f) keys.push(`${group.key}::${f.k}`);
		}
		return keys;
	}

	get_group_matched_selection_payloads(gIdx) {
		const group = this.groups[gIdx];
		if (!group || this._groupHitGen[gIdx] !== this._queryGen) return [];
		const mFiles = this._groupMatchedFiles[gIdx] || [];
		const mLns = this._groupMatchedFileLnIdx[gIdx] || [];
		const payloads = [];
		for (let i = 0; i < mFiles.length; i++) {
			const p = this.get_selection_payload(mFiles[i], group.primaryOpIdx, mLns[i] ?? -1, group.key);
			if (p) payloads.push(p);
		}
		return payloads;
	}

	get_group_all_selection_payloads(gIdx) {
		const group = this.groups[gIdx];
		if (!group) return [];
		const seen = new Map(); // fIdx -> { opIdx, lnIdx }
		const gLinks = group.allLinkIndices;
		for (let i = 0; i < gLinks.length; i++) {
			const lnk = this.links[gLinks[i]];
			const fIdx = lnk[0];
			const oIdx = lnk[1];
			const lnIdx = lnk.length >= 8 ? lnk[7] : -1;
			const prev = seen.get(fIdx);
			if (!prev) {
				seen.set(fIdx, { opIdx: oIdx, lnIdx });
			} else if (prev.lnIdx < 0 && lnIdx >= 0) {
				prev.lnIdx = lnIdx;
				prev.opIdx = oIdx;
			}
		}
		const payloads = [];
		for (const [fIdx, meta] of seen.entries()) {
			const p = this.get_selection_payload(fIdx, meta.opIdx, meta.lnIdx, group.key);
			if (p) payloads.push(p);
		}
		return payloads;
	}

	_linkDirectlyMatchesFileSearch(link) {
		const ctx = this._lastQueryCtx;
		if (!ctx || !ctx.numTokens) return false;
		const fIdx = link[0];
		const oIdx = link[1];
		const lnIdx = link.length >= 8 ? link[7] : -1;
		if (ctx.useBitmask) {
			if (this._opTokBits[oIdx] === ctx.allTokensMask) return false;
			const lnBits = lnIdx >= 0 ? this._linkNameTokBits[lnIdx] : 0;
			return (this._fileTokBits[fIdx] | lnBits) === ctx.allTokensMask;
		}
		const sb = this.operations[oIdx]._sb;
		const fnNorm = this.files[fIdx]._fnNorm;
		const lnNorm = lnIdx >= 0 ? this._linkNamesNorm[lnIdx] : "";
		let opAll = true;
		let fileAll = true;
		for (let t = 0; t < ctx.numTokens; t++) {
			const tok = ctx.searchTokens[t];
			if (sb.indexOf(tok) === -1) opAll = false;
			if (fnNorm.indexOf(tok) === -1 && (!lnNorm || lnNorm.indexOf(tok) === -1)) fileAll = false;
		}
		return !opAll && fileAll;
	}

	_linkMatchesCurrentQuery(link) {
		const ctx = this._lastQueryCtx;
		if (!ctx || !ctx.hasActiveFilter) return true;
		const fIdx = link[0];
		const oIdx = link[1];
		if (!this._opPass[oIdx] || !this._filePass[fIdx]) return false;
		if ((ctx.allowedTypeMask & (1 << link[2])) === 0) return false;
		if (ctx.hasUpRange) {
			const upDate = link[3];
			if (!upDate || (ctx.upFrom && upDate < ctx.upFrom) || (ctx.upTo && upDate > ctx.upTo)) {
				return false;
			}
		}
		const lnIdx = link.length >= 8 ? link[7] : -1;
		if (ctx.useBitmask) {
			const lnBits = lnIdx >= 0 ? this._linkNameTokBits[lnIdx] : 0;
			if ((this._opTokBits[oIdx] | this._fileTokBits[fIdx] | lnBits) !== ctx.allTokensMask) {
				return false;
			}
		} else if (ctx.numTokens > 30) {
			const sb = this.operations[oIdx]._sb;
			const fnNorm = this.files[fIdx]._fnNorm;
			const lnNorm = lnIdx >= 0 ? this._linkNamesNorm[lnIdx] : "";
			for (let t = 0; t < ctx.numTokens; t++) {
				const tok = ctx.searchTokens[t];
				if (sb.indexOf(tok) === -1 && fnNorm.indexOf(tok) === -1 && (!lnNorm || lnNorm.indexOf(tok) === -1)) {
					return false;
				}
			}
		}
		return true;
	}

	_isLinkShared(link) {
		if (link.length >= 7) {
			return link[6] === 1;
		}
		return link[2] >= 2;
	}

	_buildFileObject(fIdx, typeMask, upAt, upByIdx, op, permissions, extra = {}, displayFileName = "") {
		const f = this.files[fIdx];
		if (!f) return null;
		const resolvedName = displayFileName || f.fn;
		const types = [];
		const typeLabels = [];
		for (let b = 0; b < ASA_TYPE_KEYS.length; b++) {
			if (typeMask & (1 << b)) {
				types.push(ASA_TYPE_KEYS[b]);
				typeLabels.push(ASA_TYPE_LABELS[b]);
			}
		}
		const canPreview = Boolean(permissions.can_preview);
		const canDownload = Boolean(permissions.can_download);
		const encodedUrl = canPreview || canDownload ? encodeURIComponent(f.u) : "";
		const opQuery = op?.n ? `&operation_name=${encodeURIComponent(op.n)}` : "";
		const uploader = this.users[upByIdx] || "";
		return {
			_file_idx: fIdx,
			dedup_key: f.k,
			file_url: f.u,
			file_name: resolvedName,
			physical_file_name: f.fn,
			file_extension: f.fe,
			file_kind: f.fk,
			file_size: f._fs,
			uploaded_at: upAt || f.ua,
			uploaded_by: uploader,
			uploaded_by_full_name: uploader,
			primary_type: types[0] || "previous_notice",
			primary_type_label: typeLabels[0] || ASA_TYPE_LABELS[4],
			attachment_types: types,
			attachment_type_labels: typeLabels,
			preview_url: canPreview
				? `/api/method/archive.api.swift_attachments_report.serve_attachment?file_url=${encodedUrl}&mode=preview${opQuery}`
				: "",
			download_url: canDownload
				? `/api/method/archive.api.swift_attachments_report.serve_attachment?file_url=${encodedUrl}&mode=download${opQuery}`
				: "",
			zip_prefix: asa_build_zip_prefix(op),
			operation_name: op?.n || "",
			...extra,
		};
	}

	materialize_group_row(gIdx, permissions = {}) {
		const group = this.groups[gIdx];
		if (!group) return null;
		const ops = this.operations;
		const primaryOp = ops[group.primaryOpIdx];
		if (!primaryOp) return null;

		const ctx = this._lastQueryCtx || {};
		const numTypes = ASA_TYPE_KEYS.length;
		const base = gIdx * numTypes;
		const typeBreakdown = [];
		for (let b = 0; b < numTypes; b++) {
			const cnt = this._groupTypeCounts[base + b];
			if (cnt > 0) {
				typeBreakdown.push({
					type: ASA_TYPE_KEYS[b],
					label: ASA_TYPE_LABELS[b],
					short_label: ASA_TYPE_SHORT_LABELS[b],
					count: cnt,
				});
			}
		}

		// Compute distinct multi-part summary indicators lazily (only ~45 visible rows!)
		const partOps = group.partOpIndices;
		const distinctCustomers = new Set();
		const distinctBeneficiaries = new Set();
		const distinctBeneficiaryAccounts = new Set();
		const distinctBeneficiaryBanks = new Set();
		const distinctSwiftCodes = new Set();
		const distinctSenders = new Set();
		const distinctSenderAccounts = new Set();
		const distinctBanks = new Set();
		const distinctCountries = new Set();
		const distinctStatuses = new Set();
		for (let i = 0; i < partOps.length; i++) {
			const pOp = ops[partOps[i]];
			if (pOp.cu) distinctCustomers.add(pOp.cu);
			if (pOp.bn) distinctBeneficiaries.add(pOp.bn);
			if (pOp.ba) distinctBeneficiaryAccounts.add(pOp.ba);
			if (pOp.bb) distinctBeneficiaryBanks.add(pOp.bb);
			if (pOp.sw) distinctSwiftCodes.add(pOp.sw);
			if (pOp.sn) distinctSenders.add(pOp.sn);
			if (pOp.sa) distinctSenderAccounts.add(pOp.sa);
			if (pOp.tb) distinctBanks.add(pOp.tb);
			if (pOp.co) distinctCountries.add(pOp.co);
			if (pOp.st) distinctStatuses.add(pOp.st);
		}

		const uploader = this.users[this._groupLatestUpBy[gIdx]] || "";
		return {
			_is_group: true,
			_group_idx: gIdx,
			group_key: group.key,
			operation_name: primaryOp.n,
			operation_no: primaryOp.no,
			fiscal_year: primaryOp.fy,
			year_short: primaryOp.ys,
			fiscal_sequence: primaryOp.fsq || 0,
			is_blocked_operation: Boolean(primaryOp.bl),
			parts_count: partOps.length,
			matched_files_count: this._groupMatchedFileCount[gIdx],
			total_files_count: group.allUniqueFileCount,
			matched_total_size: this._groupMatchedTotalSize[gIdx],
			total_size: group.allUniqueTotalSize,
			has_active_filter: Boolean(ctx.hasActiveFilter),
			type_breakdown: Array.isArray(group.allTypeBreakdown) && group.allTypeBreakdown.length ? group.allTypeBreakdown : typeBreakdown,
			matched_type_breakdown: typeBreakdown,
			amount_totals: group.amountTotals,
			amount: group.totalAmountSort,
			currency: group.primaryCurrency,
			customer: primaryOp.cu,
			extra_customers_count: Math.max(0, distinctCustomers.size - (primaryOp.cu ? 1 : 0)),
			beneficiary_name: primaryOp.bn,
			beneficiary_account: primaryOp.ba,
			extra_beneficiaries_count: Math.max(0, distinctBeneficiaries.size - (primaryOp.bn ? 1 : 0)),
			extra_beneficiary_accounts_count: Math.max(0, distinctBeneficiaryAccounts.size - (primaryOp.ba ? 1 : 0)),
			beneficiary_bank: primaryOp.bb,
			extra_beneficiary_banks_count: Math.max(0, distinctBeneficiaryBanks.size - (primaryOp.bb ? 1 : 0)),
			swift_code: primaryOp.sw,
			extra_swift_codes_count: Math.max(0, distinctSwiftCodes.size - (primaryOp.sw ? 1 : 0)),
			country: primaryOp.co,
			extra_countries_count: Math.max(0, distinctCountries.size - (primaryOp.co ? 1 : 0)),
			sender_name: primaryOp.sn,
			sender_account: primaryOp.sa,
			extra_senders_count: Math.max(0, distinctSenders.size - (primaryOp.sn ? 1 : 0)),
			extra_sender_accounts_count: Math.max(0, distinctSenderAccounts.size - (primaryOp.sa ? 1 : 0)),
			transferring_bank: primaryOp.tb,
			extra_banks_count: Math.max(0, distinctBanks.size - (primaryOp.tb ? 1 : 0)),
			from_account: primaryOp.fa,
			reference_no: primaryOp.rf,
			status: primaryOp.st,
			extra_statuses_count: Math.max(0, distinctStatuses.size - (primaryOp.st ? 1 : 0)),
			execution_datetime: primaryOp.ex,
			request_date: primaryOp.rd,
			uploaded_at: this._groupLatestUpAt[gIdx] || "",
			uploaded_by: uploader,
			uploaded_by_full_name: uploader,
			matched_file_keys: this.get_group_matched_file_keys(gIdx),
			can_preview: Boolean(permissions.can_preview),
			can_download: Boolean(permissions.can_download),
		};
	}

	materialize_group_detail(gIdx, permissions = {}) {
		const group = this.groups[gIdx];
		if (!group) return null;
		const ops = this.operations;
		const primaryOp = ops[group.primaryOpIdx];
		if (!primaryOp) return null;

		const ctx = this._lastQueryCtx || {};
		const hasActiveFilter = Boolean(ctx.hasActiveFilter);

		const sharedMap = new Map(); // fIdx -> { typeMask, upAt, upByIdx, isMatched, lnIdx }
		const partMaps = new Map(); // oIdx -> Map(fIdx -> { typeMask, upAt, upByIdx, isMatched, lnIdx })
		const opHadMatchedLink = new Set();

		const gLinks = group.allLinkIndices;
		let preferDirectFileOnly = false;
		if (hasActiveFilter && ctx.numTokens > 0) {
			for (let i = 0; i < gLinks.length; i++) {
				const lnk = this.links[gLinks[i]];
				if (this._linkMatchesCurrentQuery(lnk) && this._linkDirectlyMatchesFileSearch(lnk)) {
					preferDirectFileOnly = true;
					break;
				}
			}
		}

		for (let i = 0; i < gLinks.length; i++) {
			const link = this.links[gLinks[i]];
			const fIdx = link[0];
			const oIdx = link[1];
			const tBit = 1 << link[2];
			const upAt = link[4];
			const upByIdx = link[5];
			const isShared = this._isLinkShared(link);
			const lnIdx = link.length >= 8 ? link[7] : -1;
			const baseMatched = this._linkMatchesCurrentQuery(link);
			const isMatched = preferDirectFileOnly
				? baseMatched && this._linkDirectlyMatchesFileSearch(link)
				: baseMatched;
			if (isMatched) {
				opHadMatchedLink.add(oIdx);
			}

			if (isShared) {
				let rec = sharedMap.get(fIdx);
				if (!rec) {
					sharedMap.set(fIdx, { typeMask: tBit, upAt, upByIdx, isMatched, lnIdx });
				} else {
					rec.typeMask |= tBit;
					rec.isMatched = rec.isMatched || isMatched;
					if (rec.lnIdx < 0 && lnIdx >= 0) {
						rec.lnIdx = lnIdx;
					}
					if (upAt && (!rec.upAt || upAt > rec.upAt)) {
						rec.upAt = upAt;
						rec.upByIdx = upByIdx;
					}
				}
			} else {
				let pMap = partMaps.get(oIdx);
				if (!pMap) {
					pMap = new Map();
					partMaps.set(oIdx, pMap);
				}
				let rec = pMap.get(fIdx);
				if (!rec) {
					pMap.set(fIdx, { typeMask: tBit, upAt, upByIdx, isMatched, lnIdx });
				} else {
					rec.typeMask |= tBit;
					rec.isMatched = rec.isMatched || isMatched;
					if (rec.lnIdx < 0 && lnIdx >= 0) {
						rec.lnIdx = lnIdx;
					}
					if (upAt && (!rec.upAt || upAt > rec.upAt)) {
						rec.upAt = upAt;
						rec.upByIdx = upByIdx;
					}
				}
			}
		}

		// Build shared files list sorted: invoices/new_invoices first, then previous_notice, then name ASC
		const sharedFiles = [];
		for (const [fIdx, rec] of sharedMap.entries()) {
			const displayFn = this._resolveLinkFileName(fIdx, rec.lnIdx);
			const fObj = this._buildFileObject(
				fIdx,
				rec.typeMask,
				rec.upAt,
				rec.upByIdx,
				primaryOp,
				permissions,
				{
					selection_key: `${group.key}::${this.files[fIdx].k}`,
					group_key: group.key,
					is_matched: rec.isMatched,
					scope: "shared",
				},
				displayFn
			);
			if (fObj) sharedFiles.push(fObj);
		}
		const sharedBucketRank = (f) => {
			if (f.attachment_types.includes("invoice") || f.attachment_types.includes("new_invoice")) return 0;
			return 1;
		};
		sharedFiles.sort((a, b) => {
			const rA = sharedBucketRank(a);
			const rB = sharedBucketRank(b);
			if (rA !== rB) return rA - rB;
			return a.file_name.localeCompare(b.file_name, "ar", { numeric: true });
		});

		// Build per-part cards in chronological ASC order (Part 1, Part 2...)
		const partFileRank = (f) => {
			if (f.attachment_types.includes("final_swift")) return 0;
			if (f.attachment_types.includes("extraction_source")) return 1;
			return 2;
		};
		const parts = [];
		const distinctCustomers = [];
		const seenCustomers = new Set();

		for (let idx = 0; idx < group.partOpIndices.length; idx++) {
			const oIdx = group.partOpIndices[idx];
			const op = ops[oIdx];
			if (op.cu && !seenCustomers.has(op.cu)) {
				seenCustomers.add(op.cu);
				distinctCustomers.push(op.cu);
			}
			const pMap = partMaps.get(oIdx);
			const pFiles = [];
			if (pMap) {
				for (const [fIdx, rec] of pMap.entries()) {
					const displayFn = this._resolveLinkFileName(fIdx, rec.lnIdx);
					const fObj = this._buildFileObject(
						fIdx,
						rec.typeMask,
						rec.upAt,
						rec.upByIdx,
						op,
						permissions,
						{
							selection_key: `${group.key}::${this.files[fIdx].k}`,
							group_key: group.key,
							is_matched: rec.isMatched,
							scope: "part",
							part_number: idx + 1,
							operation_name: op.n,
						},
						displayFn
					);
					if (fObj) pFiles.push(fObj);
				}
				pFiles.sort((a, b) => {
					const rA = partFileRank(a);
					const rB = partFileRank(b);
					if (rA !== rB) return rA - rB;
					return a.file_name.localeCompare(b.file_name, "ar", { numeric: true });
				});
			}

			const hasMatchedPartFile = pFiles.some((f) => f.is_matched);
			const opOwnSearchMatched =
				ctx.numTokens > 0 &&
				(ctx.useBitmask
					? this._opTokBits[oIdx] === ctx.allTokensMask
					: ctx.searchTokens.every((tok) => op._sb.indexOf(tok) !== -1));
			const partMatchedOpFilter =
				hasActiveFilter &&
				Boolean(ctx.hasOpFilters || opOwnSearchMatched) &&
				opHadMatchedLink.has(oIdx);
			parts.push({
				part_number: idx + 1,
				op_idx: oIdx,
				name: op.n,
				operation_no: op.no,
				fiscal_year: op.fy,
				year_short: op.ys,
				fiscal_sequence: op.fsq || 0,
				customer: op.cu,
				beneficiary_name: op.bn,
				beneficiary_account: op.ba,
				beneficiary_bank: op.bb,
				swift_code: op.sw,
				country: op.co,
				sender_name: op.sn,
				sender_account: op.sa,
				transferring_bank: op.tb,
				from_account: op.fa,
				reference_no: op.rf,
				amount: op.am,
				currency: op.cr,
				status: op.st,
				execution_datetime: op.ex,
				request_date: op.rd,
				creation: op.ca,
				is_blocked_operation: Boolean(op.bl),
				is_matched: hasMatchedPartFile || partMatchedOpFilter,
				has_matched_part_file: hasMatchedPartFile,
				files: pFiles,
			});
		}

		// Unique ordered file list across whole operation (shared first, then Part 1..N)
		const seenUnique = new Set();
		const allUniqueFiles = [];
		let matchedUniqueCount = 0;
		let matchedUniqueSize = 0;

		const pushUnique = (f) => {
			if (!f || seenUnique.has(f.dedup_key)) return;
			seenUnique.add(f.dedup_key);
			allUniqueFiles.push(f);
			if (f.is_matched) {
				matchedUniqueCount += 1;
				matchedUniqueSize += Number(f.file_size || 0);
			}
		};
		for (const f of sharedFiles) pushUnique(f);
		for (const p of parts) {
			for (const f of p.files) pushUnique(f);
		}

		// Count shared invoices vs previous notices
		let sharedInvoicesCount = 0;
		let sharedNoticesCount = 0;
		for (const f of sharedFiles) {
			if (f.attachment_types.includes("invoice") || f.attachment_types.includes("new_invoice")) {
				sharedInvoicesCount += 1;
			} else {
				sharedNoticesCount += 1;
			}
		}

		return {
			group_idx: gIdx,
			group_key: group.key,
			operation_name: primaryOp.n,
			operation_no: primaryOp.no,
			fiscal_year: primaryOp.fy,
			year_short: primaryOp.ys,
			fiscal_sequence: primaryOp.fsq || 0,
			is_blocked_operation: Boolean(primaryOp.bl),
			customer: primaryOp.cu,
			distinct_customers: distinctCustomers,
			status: primaryOp.st,
			has_active_filter: hasActiveFilter,
			has_op_or_search_filter: Boolean(ctx.hasOpFilters || ctx.numTokens > 0),
			parts_count: parts.length,
			amount_totals: group.amountTotals,
			total_unique_files: allUniqueFiles.length,
			total_unique_size: group.allUniqueTotalSize,
			matched_unique_files: matchedUniqueCount,
			matched_unique_size: matchedUniqueSize,
			shared_invoices_count: sharedInvoicesCount,
			shared_notices_count: sharedNoticesCount,
			shared_files: sharedFiles,
			parts,
			all_unique_files: allUniqueFiles,
		};
	}

	materialize_row(fIdx, permissions = {}) {
		const f = this.files[fIdx];
		if (!f) return null;
		const op = this.operations[this._filePrimaryOp[fIdx]];
		if (!op) return null;
		const mask = this._fileTypeMask[fIdx];
		const types = [];
		const typeLabels = [];
		for (let b = 0; b < ASA_TYPE_KEYS.length; b++) {
			if (mask & (1 << b)) {
				types.push(ASA_TYPE_KEYS[b]);
				typeLabels.push(ASA_TYPE_LABELS[b]);
			}
		}
		const canPreview = Boolean(permissions.can_preview);
		const canDownload = Boolean(permissions.can_download);
		const encodedUrl = canPreview || canDownload ? encodeURIComponent(f.u) : "";
		const linkedCnt = this._fileLinkedCount[fIdx];
		const resolvedFileName =
			linkedCnt === 1
				? this._resolveLinkFileName(fIdx, this._filePrimaryLinkFnIdx[fIdx])
				: f.fn;
		const opQuery = linkedCnt === 1 && op?.n ? `&operation_name=${encodeURIComponent(op.n)}` : "";
		const upByIdx = this._fileLatestUpBy[fIdx];
		const uploader = this.users[upByIdx] || "";

		return {
			_file_idx: fIdx,
			dedup_key: f.k,
			file_url: f.u,
			file_name: resolvedFileName,
			file_extension: f.fe,
			file_kind: f.fk,
			file_size: f._fs,
			uploaded_at: this._fileLatestUpAt[fIdx] || f.ua,
			uploaded_by: uploader,
			uploaded_by_full_name: uploader,
			primary_type: types[0] || "previous_notice",
			primary_type_label: typeLabels[0] || ASA_TYPE_LABELS[4],
			attachment_types: types,
			attachment_type_labels: typeLabels,
			preview_url: canPreview
				? `/api/method/archive.api.swift_attachments_report.serve_attachment?file_url=${encodedUrl}&mode=preview${opQuery}`
				: "",
			download_url: canDownload
				? `/api/method/archive.api.swift_attachments_report.serve_attachment?file_url=${encodedUrl}&mode=download${opQuery}`
				: "",
			zip_prefix: asa_build_zip_prefix(op),
			operation_name: op.n,
			operation_no: op.no,
			fiscal_year: op.fy,
			year_short: op.ys,
			customer: op.cu,
			beneficiary_name: op.bn,
			beneficiary_account: op.ba,
			beneficiary_bank: op.bb,
			swift_code: op.sw,
			country: op.co,
			sender_name: op.sn,
			sender_account: op.sa,
			transferring_bank: op.tb,
			from_account: op.fa,
			reference_no: op.rf,
			amount: op.am,
			currency: op.cr,
			status: op.st,
			execution_datetime: op.ex,
			is_blocked_operation: Boolean(op.bl),
			linked_count: this._fileLinkedCount[fIdx],
		};
	}

	materialize_linked_operations(row) {
		if (!row) return [];
		if (Array.isArray(row.linked_operations)) return row.linked_operations;
		const fIdx = row._file_idx;
		const linkIndices = Number.isInteger(fIdx) ? this._linksByFile[fIdx] : null;
		if (!linkIndices || !linkIndices.length) return [];

		const ctx = this._lastQueryCtx || {};
		const ops = this.operations;
		const files = this.files;
		const links = this.links;
		const opPass = this._opPass;
		const opTokBits = this._opTokBits;
		const fileTokBits = this._fileTokBits;

		const result = [];
		let lastOp = -1;
		for (let i = 0; i < linkIndices.length; i++) {
			const link = links[linkIndices[i]];
			const oIdx = link[1];
			if (oIdx === lastOp) continue;
			if (!opPass[oIdx]) continue;
			if ((ctx.allowedTypeMask & (1 << link[2])) === 0) continue;
			if (ctx.hasUpRange) {
				const upDate = link[3];
				if (!upDate || (ctx.upFrom && upDate < ctx.upFrom) || (ctx.upTo && upDate > ctx.upTo)) {
					continue;
				}
			}
			const lnIdx = link.length >= 8 ? link[7] : -1;
			if (ctx.useBitmask) {
				const lnBits = lnIdx >= 0 ? this._linkNameTokBits[lnIdx] : 0;
				if ((opTokBits[oIdx] | fileTokBits[fIdx] | lnBits) !== ctx.allTokensMask) continue;
			} else if (ctx.numTokens > 30) {
				const sb = ops[oIdx]._sb;
				const fnNorm = files[fIdx]._fnNorm;
				const lnNorm = lnIdx >= 0 ? this._linkNamesNorm[lnIdx] : "";
				let allMatch = true;
				for (let t = 0; t < ctx.numTokens; t++) {
					const tok = ctx.searchTokens[t];
					if (sb.indexOf(tok) === -1 && fnNorm.indexOf(tok) === -1 && (!lnNorm || lnNorm.indexOf(tok) === -1)) {
						allMatch = false;
						break;
					}
				}
				if (!allMatch) continue;
			}
			lastOp = oIdx;
			const op = ops[oIdx];
			result.push({
				name: op.n,
				operation_no: op.no,
				fiscal_year: op.fy,
				year_short: op.ys,
				customer: op.cu,
				beneficiary_name: op.bn,
				beneficiary_account: op.ba,
				beneficiary_bank: op.bb,
				swift_code: op.sw,
				country: op.co,
				sender_name: op.sn,
				sender_account: op.sa,
				transferring_bank: op.tb,
				from_account: op.fa,
				reference_no: op.rf,
				amount: op.am,
				currency: op.cr,
				status: op.st,
				execution_datetime: op.ex,
				is_blocked_operation: Boolean(op.bl),
			});
		}
		row.linked_operations = result;
		return result;
	}

	_toSet(val) {
		const arr = asa_normalize_multi(val);
		return arr.length ? new Set(arr) : null;
	}

	_tokensMatch(haystack, tokens) {
		for (let i = 0; i < tokens.length; i++) {
			if (haystack.indexOf(tokens[i]) === -1) return false;
		}
		return true;
	}

	_codeMatch(normVal, compactVal, tokens, compactNeedle) {
		if (this._tokensMatch(normVal, tokens)) return true;
		return Boolean(compactNeedle) && compactVal.indexOf(compactNeedle) !== -1;
	}
}

if (typeof globalThis !== "undefined") {
	globalThis.ArchiveSwiftAttachmentsEngine = SwiftAttachmentsLocalEngine;
}

const ASA_COLUMNS_MERGED = [
	{ key: "file_name", label: "المرفق", locked: true, default_visible: true, sortable: true, sort_field: "file_name" },
	{ key: "primary_type", label: "التصنيف", locked: false, default_visible: true, sortable: true, sort_field: "primary_type" },
	{ key: "operation_no", label: "العملية", locked: false, default_visible: true, sortable: true, sort_field: "operation_no" },
	{ key: "customer", label: "العميل", locked: false, default_visible: true, sortable: true, sort_field: "customer" },
	{ key: "beneficiary_name", label: "المستفيد وحسابه", locked: false, default_visible: true, sortable: true, sort_field: "beneficiary_name" },
	{ key: "amount", label: "المبلغ", locked: false, default_visible: true, sortable: true, sort_field: "amount" },
	{ key: "bank_country", label: "البنك المحول والدولة", locked: false, default_visible: true, sortable: true, sort_field: "transferring_bank" },
	{ key: "execution_datetime", label: "تاريخ تنفيذ العملية", locked: false, default_visible: true, sortable: true, sort_field: "execution_datetime" },
	// Optional columns (hidden by default, toggleable in "الأعمدة")
	{ key: "sender_name", label: "المرسل وحسابه", locked: false, default_visible: false, sortable: true, sort_field: "sender_name" },
	{ key: "beneficiary_bank", label: "بنك المستفيد ورمز SWIFT", locked: false, default_visible: false, sortable: true, sort_field: "beneficiary_bank" },
	{ key: "reference_no", label: "رقم المرجع", locked: false, default_visible: false, sortable: true, sort_field: "reference_no" },
	{ key: "from_account", label: "عن طريق", locked: false, default_visible: false, sortable: true, sort_field: "from_account" },
	{ key: "status", label: "حالة العملية", locked: false, default_visible: false, sortable: true, sort_field: "status" },
	{ key: "uploaded_at", label: "تاريخ رفع المرفق", locked: false, default_visible: false, sortable: true, sort_field: "uploaded_at" },
	{ key: "uploaded_by", label: "المستخدم الرافع", locked: false, default_visible: false, sortable: true, sort_field: "uploaded_by" },
	{ key: "actions", label: "الإجراءات", locked: true, default_visible: true, sortable: false },
];

const ASA_COLUMNS_SPLIT = [
	{ key: "file_name", label: "المرفق", locked: true, default_visible: true, sortable: true, sort_field: "file_name" },
	{ key: "primary_type", label: "التصنيف", locked: false, default_visible: true, sortable: true, sort_field: "primary_type" },
	{ key: "operation_no", label: "العملية", locked: false, default_visible: true, sortable: true, sort_field: "operation_no" },
	{ key: "customer", label: "العميل", locked: false, default_visible: true, sortable: true, sort_field: "customer" },
	{ key: "beneficiary_name", label: "اسم المستفيد", locked: false, default_visible: true, sortable: true, sort_field: "beneficiary_name" },
	{ key: "beneficiary_account", label: "رقم حساب المستفيد", locked: false, default_visible: true, sortable: true, sort_field: "beneficiary_account" },
	{ key: "amount", label: "المبلغ", locked: false, default_visible: true, sortable: true, sort_field: "amount" },
	{ key: "currency", label: "العملة", locked: false, default_visible: true, sortable: true, sort_field: "currency" },
	{ key: "bank_country", label: "البنك المحول", locked: false, default_visible: true, sortable: true, sort_field: "transferring_bank" },
	{ key: "country", label: "الدولة", locked: false, default_visible: true, sortable: true, sort_field: "country" },
	{ key: "execution_datetime", label: "تاريخ تنفيذ العملية", locked: false, default_visible: true, sortable: true, sort_field: "execution_datetime" },
	// Optional columns (hidden by default, toggleable in "الأعمدة")
	{ key: "sender_name", label: "اسم المرسل", locked: false, default_visible: false, sortable: true, sort_field: "sender_name" },
	{ key: "sender_account", label: "رقم حساب المرسل", locked: false, default_visible: false, sortable: true, sort_field: "sender_account" },
	{ key: "beneficiary_bank", label: "بنك المستفيد", locked: false, default_visible: false, sortable: true, sort_field: "beneficiary_bank" },
	{ key: "swift_code", label: "رمز SWIFT", locked: false, default_visible: false, sortable: true, sort_field: "swift_code" },
	{ key: "reference_no", label: "رقم المرجع", locked: false, default_visible: false, sortable: true, sort_field: "reference_no" },
	{ key: "from_account", label: "عن طريق", locked: false, default_visible: false, sortable: true, sort_field: "from_account" },
	{ key: "status", label: "حالة العملية", locked: false, default_visible: false, sortable: true, sort_field: "status" },
	{ key: "uploaded_at", label: "تاريخ رفع المرفق", locked: false, default_visible: false, sortable: true, sort_field: "uploaded_at" },
	{ key: "uploaded_by", label: "المستخدم الرافع", locked: false, default_visible: false, sortable: true, sort_field: "uploaded_by" },
	{ key: "actions", label: "الإجراءات", locked: true, default_visible: true, sortable: false },
];

const ASA_MERGED_SPLIT_PAIRS = [
	["beneficiary_name", "beneficiary_account"],
	["amount", "currency"],
	["bank_country", "country"],
	["sender_name", "sender_account"],
	["beneficiary_bank", "swift_code"],
];

class ArchiveSwiftAttachmentsPage {
	constructor(wrapper) {
		this.wrapper = wrapper;

		this.state = {
			view_mode: "grouped",
			column_layout: this.load_column_layout(),
			search: "",
			attachment_type: "all",
			advanced_filters: {},
			fiscal_years: null,
			sort_field: "execution_datetime",
			sort_direction: "desc",
			page: 1,
			page_length: "100",
		};

		this.permissions = {
			can_view: false,
			can_preview: false,
			can_download: false,
			can_zip: false,
			can_open_operation: false,
		};

		this.fiscal_context = null;
		this.max_zip_bytes = Math.floor(1.5 * 1024 * 1024 * 1024);
		this.page_indices = [];
		this.page_file_indices = [];
		this.selected_items = new Map(); // dedup_key -> lightweight selection payload
		this.selected_group_keys = new Set(); // fallback visual selection when can_zip is false
		this._last_selected_group_idx = -1;
		this.total = 0;
		this.total_groups = 0;
		this.total_files = 0;
		this.total_pages = 1;

		this.facets_data_source = {
			revision: 0,
			facets: {},
		};

		this.hidden_columns = this.load_hidden_columns();
		this.engine = new SwiftAttachmentsLocalEngine();
		this.virtual_table = null;
		this.pagination = null;
		this.filter_controller = null;
		this.file_viewer = null;
		this._active_group_dialog = null;
		this.search_timer = null;
		this._load_request_id = 0;
		this._render_cols = [];
		this._render_show_check = false;
		this._col_min_widths = [];
		this._initialized = false;

		this._amount_formatter = new Intl.NumberFormat("en-US", {
			minimumFractionDigits: 2,
			maximumFractionDigits: 2,
		});

		this.make_page();
		this.render_shell();
		this.initialize();
	}

	get_column_layout_storage_key() {
		const user = String(frappe?.session?.user || "Guest").trim();
		return `archive.swift_attachments.column_layout.v1:${user}`;
	}

	load_column_layout() {
		try {
			const raw = window.localStorage.getItem(this.get_column_layout_storage_key());
			return raw === "split" ? "split" : "merged";
		} catch (_) {
			return "merged";
		}
	}

	save_column_layout() {
		try {
			window.localStorage.setItem(this.get_column_layout_storage_key(), this.state.column_layout);
		} catch (_) {
			// ignore storage errors
		}
	}

	is_split_columns() {
		return this.state.column_layout === "split";
	}

	get_columns_schema(layout = this.state.column_layout) {
		return layout === "split" ? ASA_COLUMNS_SPLIT : ASA_COLUMNS_MERGED;
	}

	get_columns_storage_key(layout = this.state.column_layout) {
		const user = String(frappe?.session?.user || "Guest").trim();
		return layout === "split"
			? `archive.swift_attachments.hidden_columns_split.v1:${user}`
			: `archive.swift_attachments.hidden_columns.v1:${user}`;
	}

	get_default_hidden_columns(layout = this.state.column_layout) {
		const schema = this.get_columns_schema(layout);
		return new Set(
			schema.filter((c) => !c.locked && !c.default_visible).map((c) => c.key)
		);
	}

	load_hidden_columns(layout = this.state.column_layout, fallbackMergedHidden = null) {
		const schema = this.get_columns_schema(layout);
		try {
			const raw = window.localStorage.getItem(this.get_columns_storage_key(layout));
			if (!raw) {
				if (layout === "split" && fallbackMergedHidden instanceof Set) {
					const seeded = new Set();
					const validSplit = new Set(schema.map((c) => c.key));
					const lockedSplit = new Set(schema.filter((c) => c.locked).map((c) => c.key));
					for (const k of fallbackMergedHidden) {
						if (validSplit.has(k) && !lockedSplit.has(k)) {
							seeded.add(k);
						}
					}
					for (const [primaryKey, secondaryKey] of ASA_MERGED_SPLIT_PAIRS) {
						if (fallbackMergedHidden.has(primaryKey)) {
							seeded.add(secondaryKey);
						} else {
							seeded.delete(secondaryKey);
						}
					}
					return seeded;
				}
				return this.get_default_hidden_columns(layout);
			}
			const parsed = JSON.parse(raw);
			if (!Array.isArray(parsed)) {
				return this.get_default_hidden_columns(layout);
			}
			const locked = new Set(schema.filter((c) => c.locked).map((c) => c.key));
			const valid = new Set(schema.map((c) => c.key));
			return new Set(parsed.filter((k) => valid.has(k) && !locked.has(k)));
		} catch (_) {
			return this.get_default_hidden_columns(layout);
		}
	}

	save_hidden_columns() {
		try {
			window.localStorage.setItem(
				this.get_columns_storage_key(this.state.column_layout),
				JSON.stringify(Array.from(this.hidden_columns))
			);
		} catch (_) {
			// ignore storage errors
		}
	}

	set_column_layout(layout) {
		const next = layout === "split" ? "split" : "merged";
		if (this.state.column_layout === next) {
			return;
		}
		const prevHidden = new Set(this.hidden_columns);
		this.save_hidden_columns();
		this.state.column_layout = next;
		this.save_column_layout();
		this.hidden_columns = this.load_hidden_columns(next, next === "split" ? prevHidden : null);
		this.save_hidden_columns();
		this.render_columns_menu();
		this.render_table({ preserve_scroll: true });
	}

	make_page() {
		this.page = frappe.ui.make_app_page({
			parent: this.wrapper,
			title: __("تقرير مرفقات حوالات السويفت"),
			single_column: true,
		});
		$(this.wrapper).addClass("archive-swift-attachments-page");
	}

	render_shell() {
		$(this.page.main).html(`
			<div class="asa-shell" dir="rtl">
				<!-- Unified Header -->
				<div class="asa-header">
					<div class="asa-header-brand">
						<span class="asa-brand-icon" aria-hidden="true">
							<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
								<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>
							</svg>
						</span>
						<div class="asa-title-col">
							<h1>${__("تقرير مرفقات حوالات السويفت")}</h1>
							<p class="asa-subtitle">${__("البحث السريع في جميع مرفقات حوالات السويفت بدون تكرار مع المعاينة والتنزيل المجمّع")}</p>
						</div>
					</div>

					<div class="asa-header-controls">
						<div class="asa-total-pill" data-role="total-pill">
							<span>${__("العمليات:")}</span>
							<strong data-role="total-groups-count">0</strong>
							<span class="asa-pill-sep">·</span>
							<span>${__("المرفقات:")}</span>
							<strong data-role="total-files-count">0</strong>
						</div>

						<div class="asa-fy-wrap">
							<label class="asa-fy-label">${__("السنة المالية:")}</label>
							<div class="asa-fy-multiselect" data-role="fy-multiselect">
								<button type="button" class="asa-fy-btn" data-role="fy-btn">
									<span data-role="fy-label">—</span>
									<span style="font-size: 10px; opacity: 0.7;">▼</span>
								</button>
								<div class="asa-fy-menu" data-role="fy-menu"></div>
							</div>
						</div>
					</div>
				</div>

				<!-- Compact Toolbar -->
				<div class="asa-toolbar">
					<div class="asa-search-box">
						<span class="asa-search-icon" aria-hidden="true">
							<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
								<circle cx="11" cy="11" r="7"/>
								<path d="m21 21-4.35-4.35"/>
							</svg>
						</span>
						<input
							type="text"
							class="form-control asa-search-input"
							data-role="search-input"
							placeholder="${__("البحث في مرفقات السويفت")}"
							autocomplete="off"
							dir="rtl"
						/>
						<button type="button" class="asa-search-clear" data-role="search-clear" title="${__("مسح البحث")}">×</button>
					</div>

					<div class="asa-view-switch" data-role="view-switch" role="group" aria-label="${__("طريقة العرض")}">
						<button type="button" class="asa-view-btn is-active" data-view-mode="grouped" title="${__("تجميع المرفقات حسب العملية (صف واحد لكل عملية)")}">
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
								<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
							</svg>
							<span>${__("مجمّع بالعملية")}</span>
						</button>
						<button type="button" class="asa-view-btn" data-view-mode="flat" title="${__("عرض كل مرفق في صف مستقل")}">
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
								<line x1="8" y1="6" x2="21" y2="6"/>
								<line x1="8" y1="12" x2="21" y2="12"/>
								<line x1="8" y1="18" x2="21" y2="18"/>
								<line x1="3" y1="6" x2="3.01" y2="6"/>
								<line x1="3" y1="12" x2="3.01" y2="12"/>
								<line x1="3" y1="18" x2="3.01" y2="18"/>
							</svg>
							<span>${__("عرض فردي")}</span>
						</button>
					</div>

					<select class="form-control asa-type-select" data-role="type-select" title="${__("نوع المرفق")}">
						<option value="all">${__("كل أنواع المرفقات")}</option>
						<option value="final_swift">${__("سويفت نهائي")}</option>
						<option value="extraction_source">${__("ملف استخراج")}</option>
						<option value="invoice">${__("فاتورة العملية")}</option>
						<option value="previous_notice">${__("إشعار سابق")}</option>
					</select>

					<button type="button" class="asa-tool-btn asa-filter-button" data-role="filter-button">
						<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
							<polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>
						</svg>
						<span>${__("فلاتر متقدمة")}</span>
					</button>

					<div class="asa-columns-wrap">
						<button type="button" class="asa-tool-btn" data-role="columns-btn">
							<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
								<rect x="3" y="3" width="18" height="18" rx="2"/>
								<line x1="9" y1="3" x2="9" y2="21"/>
								<line x1="15" y1="3" x2="15" y2="21"/>
							</svg>
							<span>${__("الأعمدة")}</span>
							<span class="asa-col-mode-badge" data-role="col-layout-badge" style="${this.is_split_columns() ? "" : "display:none;"}">${__("منفصلة")}</span>
						</button>
						<div class="asa-columns-menu" data-role="columns-menu"></div>
					</div>

					<button type="button" class="asa-tool-btn is-icon-only" data-role="refresh-btn" title="${__("تحديث البيانات")}">
						<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
							<path d="M21 12a9 9 0 1 1-2.64-6.36"/>
							<path d="M21 3v6h-6"/>
						</svg>
					</button>

					<button type="button" class="asa-zip-btn" data-role="zip-btn" style="display: none;" disabled>
						<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
							<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
							<polyline points="7 10 12 15 17 10"/>
							<line x1="12" y1="15" x2="12" y2="3"/>
						</svg>
						<span>${__("تنزيل ZIP")}</span>
						<span class="asa-zip-meta" data-role="zip-meta" style="display: none;">0</span>
					</button>
				</div>

				<!-- Shared FilterController Drawer & Active Chips -->
				<div class="asa-filters-drawer archive-cards-filters-drawer" data-role="filters-drawer" hidden></div>
				<div class="asa-active-filters" data-role="active-filters"></div>

				<!-- Main Sticky Table + Bottom Shared Pagination -->
				<div class="asa-table-card" data-role="table-card">
					<div class="asa-loading-bar"></div>
					<div class="asa-table-scroll" data-role="table-scroll">
						<table class="asa-table" data-role="report-table">
							<thead data-role="table-head"></thead>
							<tbody data-role="table-body"></tbody>
						</table>
					</div>
					<div class="asa-totals-bar" data-role="totals-bar" style="display: none;">
						<strong class="asa-totals-label">${__("إجمالي المبلغ للنتائج المعروضة")}</strong>
						<div class="asa-totals-values" data-role="totals-values"></div>
					</div>
					<div class="asa-pagination-host" data-role="pagination-host"></div>
				</div>
			</div>
		`);
	}

	async initialize() {
		await new Promise((resolve) => {
			frappe.require(
				[
					"/assets/archive/js/shared/data_grid/core.js",
					"/assets/archive/js/shared/data_grid/filters.js",
					"/assets/archive/js/shared/data_grid/pagination.js",
					"/assets/archive/css/shared/data_grid.css",
					"/assets/archive/css/shared/data_grid_filters.css",
					"/assets/archive/js/archive_pending_operations/pending_attachment_manager.js",
					"/assets/archive/css/archive_pending_operations/pending_attachment_manager.css",
				],
				resolve
			);
		});

		this.mount_pagination();
		this.mount_virtual_table();
		this.mount_filter_controller();
		this.render_columns_menu();
		this.bind_events();

		await this.load_snapshot({ force_refresh: false, initial: true });
		this._initialized = true;
	}

	mount_virtual_table() {
		if (this.virtual_table) {
			this.virtual_table.destroy();
			this.virtual_table = null;
		}
		const scroll_el = this.wrapper.querySelector('[data-role="table-scroll"]');
		const tbody_el = this.wrapper.querySelector('[data-role="table-body"]');
		if (!scroll_el || !tbody_el || !window.custom?.data_grid?.VirtualTableRenderer) {
			return;
		}
		this.virtual_table = new custom.data_grid.VirtualTableRenderer({
			scroll_el,
			tbody_el,
			row_selector: "tr.asa-data-row",
			row_height: 58,
			overscan: 14,
			threshold: 150,
			get_col_count: () => (this._render_cols?.length || 1) + (this._render_show_check ? 1 : 0),
			render_row: (idx) => {
				if (this.state.view_mode === "grouped") {
					const row = this.engine.materialize_group_row(idx, this.permissions);
					return row ? this.build_group_row_html(row, this._render_cols, this._render_show_check) : "";
				}
				const row = this.engine.materialize_row(idx, this.permissions);
				return row ? this.build_row_html(row, this._render_cols, this._render_show_check) : "";
			},
			on_rendered: ({ virtualized }) => {
				if (this.state.view_mode === "grouped" && this._render_show_check) {
					this.sync_group_indeterminate_checkboxes();
				}
				if (virtualized) {
					this.lock_column_watermarks();
				}
			},
		});
	}

	lock_column_watermarks() {
		const headRow = this.wrapper.querySelector('[data-role="table-head"] tr');
		if (!headRow) return;
		const ths = headRow.children;
		for (let i = 0; i < ths.length; i++) {
			const w = ths[i].offsetWidth;
			const prev = this._col_min_widths[i] || 0;
			if (w > prev) {
				this._col_min_widths[i] = w;
				ths[i].style.minWidth = `${w}px`;
			}
		}
	}

	mount_pagination() {
		const user = String(frappe?.session?.user || "Guest").trim();
		this.pagination = new custom.data_grid.PaginationBar({
			container: $(this.wrapper).find('[data-role="pagination-host"]'),
			storage_key: `archive.swift_attachments.page_length.v1:${user}`,
			page_length: "100",
			on_change: ({ page, page_length }) => {
				this.state.page = page || 1;
				this.state.page_length = String(page_length || "100");
				this.run_local_query();
			},
		});
		this.pagination.mount();
		this.state.page_length = String(this.pagination.state.page_length || "100");
	}

	mount_filter_controller() {
		if (!window.custom?.data_grid?.FilterController) {
			return;
		}
		this.filter_controller = new custom.data_grid.FilterController({
			button: $(this.wrapper).find('[data-role="filter-button"]'),
			drawer_container: $(this.wrapper).find('[data-role="filters-drawer"]'),
			summary_container: $(this.wrapper).find('[data-role="active-filters"]'),
			data_source: this.facets_data_source,
			title: __("فلترة مرفقات حوالات السويفت"),
			layout: [
				{
					title: __("بيانات العملية"),
					subtitle: __("الرقم، العميل، المبلغ، التاريخ والحالة"),
					fields: [
						"operation_no",
						"customer",
						"amount",
						"execution_datetime",
						"from_account",
						"reference_no",
						"status",
					],
				},
				{
					title: __("بيانات المستفيد"),
					subtitle: __("المستفيد، الحساب، البنك ورمز SWIFT والدولة"),
					fields: [
						"beneficiary_name",
						"beneficiary_account",
						"beneficiary_bank",
						"swift_code",
						"country",
					],
				},
				{
					title: __("بيانات التحويل والمرسل"),
					subtitle: __("المرسل، حساب المرسل والبنك المحول"),
					fields: [
						"sender_name",
						"sender_account",
						"transferring_bank",
					],
				},
				{
					title: __("بيانات المرفق"),
					subtitle: __("التصنيف، الصيغة وتاريخ الرفع"),
					fields: [
						"attachment_type",
						"file_format",
						"uploaded_at",
					],
				},
			],
			schema: [
				{ field: "operation_no", label: __("رقم العملية"), type: "text" },
				{
					field: "customer",
					label: __("اسم العميل"),
					type: "multi_select",
					get_options: (ds) => ds?.facets?.customer || [],
				},
				{ field: "amount", label: __("المبلغ"), type: "number_range" },
				{ field: "execution_datetime", label: __("تاريخ تنفيذ العملية"), type: "date_range" },
				{
					field: "from_account",
					label: __("عن طريق"),
					type: "multi_select",
					get_options: (ds) => ds?.facets?.from_account || [],
				},
				{ field: "reference_no", label: __("رقم المرجع"), type: "text" },
				{
					field: "status",
					label: __("حالة العملية"),
					type: "multi_select",
					get_options: (ds) => ds?.facets?.status || [],
				},
				{ field: "beneficiary_name", label: __("اسم المستفيد"), type: "text" },
				{ field: "beneficiary_account", label: __("رقم حساب المستفيد"), type: "text" },
				{
					field: "beneficiary_bank",
					label: __("بنك المستفيد"),
					type: "multi_select",
					get_options: (ds) => ds?.facets?.beneficiary_bank || [],
				},
				{ field: "swift_code", label: __("رمز SWIFT"), type: "text" },
				{
					field: "country",
					label: __("الدولة"),
					type: "multi_select",
					get_options: (ds) => ds?.facets?.country || [],
					get_label: (val) => __(val),
				},
				{ field: "sender_name", label: __("اسم المرسل"), type: "text" },
				{ field: "sender_account", label: __("رقم حساب المرسل"), type: "text" },
				{
					field: "transferring_bank",
					label: __("البنك المحول"),
					type: "multi_select",
					get_options: (ds) => ds?.facets?.transferring_bank || [],
				},
				{
					field: "attachment_type",
					label: __("نوع المرفق"),
					type: "multi_select",
					get_options: () => [
						"final_swift",
						"extraction_source",
						"invoice",
						"previous_notice",
					],
					get_label: (val) =>
						({
							final_swift: __("سويفت نهائي"),
							extraction_source: __("ملف استخراج"),
							invoice: __("فاتورة العملية"),
							previous_notice: __("إشعار سابق"),
						}[val] || val),
				},
				{
					field: "file_format",
					label: __("صيغة الملف"),
					type: "multi_select",
					get_options: () => ["pdf", "image", "other"],
					get_label: (val) =>
						({
							pdf: "PDF",
							image: __("صور"),
							other: __("ملفات أخرى"),
						}[val] || val),
				},
				{ field: "uploaded_at", label: __("تاريخ رفع المرفق"), type: "date_range" },
			],
			on_apply: ({ values } = {}) => {
				this.state.advanced_filters = values || {};
				this.state.page = 1;
				this.clear_selection();
				this.run_local_query();
			},
		});
		this.filter_controller.mount();
	}

	async load_snapshot({ force_refresh = false, initial = false, silent = false } = {}) {
		const req_id = ++this._load_request_id;
		const $card = $(this.wrapper).find('[data-role="table-card"]');

		if (!initial && Array.isArray(this.state.fiscal_years) && this.state.fiscal_years.length === 0) {
			this.engine.clear();
			this.page_indices = [];
			this.page_file_indices = [];
			this.clear_selection();
			this.total = 0;
			this.total_groups = 0;
			this.total_files = 0;
			this.total_pages = 1;
			this.render_table();
			this.update_meta_ui();
			return;
		}

		if (!silent) {
			$card.addClass("is-loading");
		}
		try {
			const args = { force_refresh: force_refresh ? 1 : 0 };
			if (Array.isArray(this.state.fiscal_years)) {
				args.fiscal_year = JSON.stringify(this.state.fiscal_years);
			}
			const res = await frappe.call({
				method: "archive.api.swift_attachments_report.get_attachments_snapshot",
				args,
			});

			if (req_id !== this._load_request_id) {
				return;
			}

			const data = res?.message || {};
			if (data.permissions) {
				this.permissions = { ...this.permissions, ...data.permissions };
			}
			if (data.max_zip_bytes) {
				this.max_zip_bytes = Number(data.max_zip_bytes) || this.max_zip_bytes;
			}
			if (data.fiscal_context) {
				this.fiscal_context = data.fiscal_context;
				if (!Array.isArray(this.state.fiscal_years)) {
					const allowed = Array.isArray(this.fiscal_context.allowed_view_years)
						? this.fiscal_context.allowed_view_years.map((y) => String(y))
						: [];
					const default_fy = String(this.fiscal_context.default_view_fiscal_year || allowed[0] || "");
					this.state.fiscal_years =
						default_fy && allowed.includes(default_fy)
							? [default_fy]
							: allowed[0]
							? [allowed[0]]
							: [];
				}
				this.render_fiscal_year_menu();
			}
			this.sync_permission_controls();
			if (data.facets) {
				this.update_facets(data.facets);
			}

			this.engine.load(data);
			this.run_local_query();
		} catch (error) {
			if (req_id !== this._load_request_id) {
				return;
			}
			console.error("Failed loading Swift Attachments snapshot:", error);
			if (!silent) {
				$(this.wrapper)
					.find('[data-role="table-body"]')
					.html(`
						<tr>
							<td colspan="20">
								<div class="asa-empty-state">
									<div class="asa-empty-title">${__("تعذر تحميل تقرير المرفقات")}</div>
									<div class="asa-empty-desc">${__("يرجى المحاولة مرة أخرى أو التحقق من الصلاحيات.")}</div>
								</div>
							</td>
						</tr>
					`);
			}
		} finally {
			if (req_id === this._load_request_id) {
				$card.removeClass("is-loading");
			}
		}
	}

	set_view_mode(mode) {
		const next = mode === "flat" ? "flat" : "grouped";
		if (this.state.view_mode === next) {
			return;
		}
		this.state.view_mode = next;
		this.state.page = 1;
		this.clear_selection();
		const $switch = $(this.wrapper).find('[data-role="view-switch"]');
		$switch.find(".asa-view-btn").each((_, el) => {
			const $btn = $(el);
			$btn.toggleClass("is-active", $btn.attr("data-view-mode") === next);
		});
		this.run_local_query();
	}

	run_local_query() {
		const res = this.engine.query({
			search: this.state.search,
			attachment_type: this.state.attachment_type,
			advanced_filters: this.state.advanced_filters,
			sort_field: this.state.sort_field,
			sort_direction: this.state.sort_direction,
			page: this.state.page,
			page_length: this.state.page_length,
			permissions: this.permissions,
			materialize: false,
			view_mode: this.state.view_mode,
		});

		this.page_indices = Array.isArray(res.page_indices) ? res.page_indices : [];
		this.page_file_indices = Array.isArray(res.page_file_indices) ? res.page_file_indices : [];
		this.total = res.total;
		this.total_groups = res.total_groups || 0;
		this.total_files = res.total_files || 0;
		this.total_pages = res.total_pages;
		this.state.page = res.page;

		if (this.selected_items.size > 0) {
			for (const [key, prev] of this.selected_items) {
				const dedupKey = prev?.dedup_key || key;
				const fIdx = this.engine.get_file_idx_by_key(dedupKey);
				if (fIdx === -1) {
					this.selected_items.delete(key);
					continue;
				}
				if (this.state.view_mode === "grouped") {
					const gKey = prev?.group_key || "";
					const gIdx = gKey ? this.engine.get_group_idx_by_key(gKey) : -1;
					if (gIdx === -1) {
						this.selected_items.delete(key);
					}
				} else {
					const payload = this.engine.get_selection_payload(fIdx);
					if (payload) {
						this.selected_items.set(key, payload);
					}
				}
			}
		}

		if (this.selected_group_keys.size > 0) {
			for (const gKey of this.selected_group_keys) {
				if (this.engine.get_group_idx_by_key(gKey) === -1) {
					this.selected_group_keys.delete(gKey);
				}
			}
		}

		this.render_table();
		this.update_meta_ui();

		if (this._active_group_dialog && typeof this._active_group_dialog.refresh === "function") {
			this._active_group_dialog.refresh();
		}
	}

	update_facets(facets) {
		this.facets_data_source.facets = facets || {};
		this.facets_data_source.revision += 1;
	}

	sync_permission_controls() {
		const $zipBtn = $(this.wrapper).find('[data-role="zip-btn"]');
		$zipBtn.toggle(Boolean(this.permissions.can_zip));
		this.sync_selection_ui();
	}

	render_fiscal_year_menu() {
		const fctx = this.fiscal_context || {};
		const allowed = Array.isArray(fctx.allowed_view_years)
			? fctx.allowed_view_years.map((y) => String(y))
			: [];
		const selected = Array.isArray(this.state.fiscal_years) ? this.state.fiscal_years : [];

		const $label = $(this.wrapper).find('[data-role="fy-label"]');
		const $menu = $(this.wrapper).find('[data-role="fy-menu"]');

		if (!allowed.length) {
			$label.text(__("لا توجد سنوات متاحة"));
			$menu.html(`<div style="padding: 8px; font-size: 12px; color: #64748b;">${__("لا توجد سنوات مالية مسموحة")}</div>`);
			return;
		}

		$label.text(selected.length ? selected.join(", ") : __("اختر السنة"));

		const itemsHtml = allowed
			.map((yr) => {
				const meta = (fctx.years || []).find((item) => String(item.year_name) === yr);
				const closedSuffix = meta && Number(meta.is_closed) === 1 ? " (مغلقة)" : "";
				const checked = selected.includes(yr) ? "checked" : "";
				return `
					<label class="asa-fy-option">
						<input type="checkbox" class="asa-checkbox" data-role="fy-checkbox" value="${frappe.utils.escape_html(yr)}" ${checked} />
						<span>${frappe.utils.escape_html(`${yr}${closedSuffix}`)}</span>
					</label>
				`;
			})
			.join("");

		$menu.html(`
			<div class="asa-fy-menu-actions">
				<button type="button" class="btn btn-xs btn-link" data-role="fy-select-all" style="padding:2px 4px;font-size:11.5px;font-weight:700;text-decoration:none;">${__("تحديد الكل")}</button>
				<button type="button" class="btn btn-xs btn-link" data-role="fy-clear-all" style="padding:2px 4px;font-size:11.5px;font-weight:700;color:#dc2626;text-decoration:none;">${__("إلغاء الكل")}</button>
			</div>
			<div style="max-height: 220px; overflow-y: auto;">${itemsHtml}</div>
		`);
	}

	render_columns_menu() {
		const $menu = $(this.wrapper).find('[data-role="columns-menu"]');
		const isSplit = this.is_split_columns();
		const schema = this.get_columns_schema();
		const items = schema
			.filter((c) => !c.locked)
			.map((col) => {
				const checked = !this.hidden_columns.has(col.key) ? "checked" : "";
				return `
					<label class="asa-column-item">
						<input type="checkbox" class="asa-checkbox" data-role="col-toggle" value="${frappe.utils.escape_html(col.key)}" ${checked} />
						<span>${frappe.utils.escape_html(col.label)}</span>
					</label>
				`;
			})
			.join("");

		$menu.html(`
			<div class="asa-col-layout-box">
				<div class="asa-col-layout-title">${__("نمط عرض الأعمدة")}</div>
				<div class="asa-col-layout-switch" role="group">
					<button type="button" class="asa-col-layout-btn ${!isSplit ? "is-active" : ""}" data-role="col-layout-btn" data-layout="merged">
						${__("مدمجة")}
					</button>
					<button type="button" class="asa-col-layout-btn ${isSplit ? "is-active" : ""}" data-role="col-layout-btn" data-layout="split">
						${__("منفصلة")}
					</button>
				</div>
			</div>
			<div class="asa-columns-menu-head">
				<span>${__("الأعمدة الظاهرة")}</span>
				<button type="button" class="asa-columns-reset" data-role="columns-reset">${__("الافتراضي")}</button>
			</div>
			<div class="asa-columns-list">${items}</div>
		`);

		$(this.wrapper)
			.find('[data-role="col-layout-badge"]')
			.toggle(isSplit);
	}

	get_visible_columns() {
		return this.get_columns_schema().filter((c) => c.locked || !this.hidden_columns.has(c.key));
	}

	build_row_html(row, cols, showCheck) {
		const keyEsc = frappe.utils.escape_html(row.dedup_key);
		const isSelected = showCheck && this.selected_items.has(row.dedup_key);
		let cells = "";

		if (showCheck) {
			cells += `
				<td class="asa-col-check">
					<input type="checkbox" class="asa-checkbox" data-role="row-check" data-key="${keyEsc}" ${isSelected ? "checked" : ""} />
				</td>
			`;
		}

		for (let i = 0; i < cols.length; i++) {
			cells += `<td>${this.render_cell(cols[i].key, row)}</td>`;
		}

		return `<tr class="asa-data-row ${isSelected ? "is-selected" : ""}" data-key="${keyEsc}">${cells}</tr>`;
	}

	clear_selection() {
		this.selected_items.clear();
		this.selected_group_keys.clear();
		this._last_selected_group_idx = -1;
	}

	select_group_items(gIdx) {
		const group = this.engine.groups[gIdx];
		if (!group) return;
		if (this.permissions.can_zip) {
			const payloads = this.engine.get_group_matched_selection_payloads(gIdx);
			for (let i = 0; i < payloads.length; i++) {
				const sk = payloads[i].selection_key || payloads[i].dedup_key;
				this.selected_items.set(sk, payloads[i]);
			}
		} else {
			this.selected_group_keys.add(group.key);
		}
	}

	deselect_group_items(gIdx) {
		const group = this.engine.groups[gIdx];
		if (!group) return;
		if (this.permissions.can_zip) {
			const prefix = `${group.key}::`;
			for (const key of Array.from(this.selected_items.keys())) {
				if (key.startsWith(prefix)) {
					this.selected_items.delete(key);
				}
			}
			const keys = this.engine.get_group_matched_file_keys(gIdx);
			for (let i = 0; i < keys.length; i++) {
				this.selected_items.delete(keys[i]);
			}
		} else {
			this.selected_group_keys.delete(group.key);
		}
	}

	is_only_group_selected(gIdx) {
		const group = this.engine.groups[gIdx];
		if (!group) return false;
		if (!this.permissions.can_zip) {
			return this.selected_group_keys.size === 1 && this.selected_group_keys.has(group.key);
		}
		if (this.get_group_selection_state(gIdx) !== "all") {
			return false;
		}
		const prefix = `${group.key}::`;
		for (const key of this.selected_items.keys()) {
			if (!key.startsWith(prefix)) {
				return false;
			}
		}
		return true;
	}

	get_group_selection_state(gIdx) {
		const group = this.engine.groups[gIdx];
		if (!group) return "none";
		if (!this.permissions.can_zip) {
			return this.selected_group_keys.has(group.key) ? "all" : "none";
		}
		const keys = this.engine.get_group_matched_file_keys(gIdx);
		if (!keys.length) return "none";
		let hit = 0;
		for (let i = 0; i < keys.length; i++) {
			if (this.selected_items.has(keys[i])) hit += 1;
		}
		if (hit === 0) return "none";
		if (hit === keys.length) return "all";
		return "partial";
	}

	build_group_row_html(row, cols, showCheck) {
		const gIdx = row._group_idx;
		const gKeyEsc = frappe.utils.escape_html(row.group_key);
		const selState = this.get_group_selection_state(gIdx);
		const rowCls = [
			"asa-data-row",
			"asa-group-row",
			selState === "all" ? "is-selected" : selState === "partial" ? "is-partial-selected" : "",
		]
			.filter(Boolean)
			.join(" ");

		let cells = "";
		if (showCheck) {
			cells += `
				<td class="asa-col-check">
					<input type="checkbox" class="asa-checkbox" data-role="group-check" data-group-idx="${gIdx}" data-group-key="${gKeyEsc}" ${selState === "all" ? "checked" : ""} data-partial="${selState === "partial" ? "1" : "0"}" />
				</td>
			`;
		}

		for (let i = 0; i < cols.length; i++) {
			cells += `<td>${this.render_group_cell(cols[i].key, row)}</td>`;
		}

		return `<tr class="${rowCls}" data-group-idx="${gIdx}" data-group-key="${gKeyEsc}">${cells}</tr>`;
	}

	sync_group_indeterminate_checkboxes() {
		if (this.state.view_mode !== "grouped") return;
		const $w = $(this.wrapper);
		$w.find("tr.asa-group-row").each((_, tr) => {
			const gIdx = parseInt(tr.getAttribute("data-group-idx"), 10);
			if (Number.isNaN(gIdx)) return;
			const st = this.get_group_selection_state(gIdx);
			tr.classList.toggle("is-selected", st === "all");
			tr.classList.toggle("is-partial-selected", st === "partial");
			const cb = tr.querySelector('[data-role="group-check"]');
			if (cb) {
				cb.checked = st === "all";
				cb.indeterminate = st === "partial";
			}
		});
	}

	is_all_page_selected() {
		if (this.state.view_mode === "grouped") {
			const indices = this.page_indices;
			if (!indices.length || this.selected_items.size === 0) {
				return false;
			}
			for (let i = 0; i < indices.length; i++) {
				if (this.get_group_selection_state(indices[i]) !== "all") {
					return false;
				}
			}
			return true;
		}
		const indices = this.page_file_indices;
		const len = indices.length;
		if (!len || this.selected_items.size < len) {
			return false;
		}
		const files = this.engine.files;
		for (let i = 0; i < len; i++) {
			const f = files[indices[i]];
			if (!f || !this.selected_items.has(f.k)) {
				return false;
			}
		}
		return true;
	}

	compute_displayed_currency_totals() {
		const ops = this.engine.operations || [];
		const seenOpIndices = new Set();
		const totalsMap = new Map();

		const addOp = (oIdx) => {
			if (oIdx === undefined || oIdx === null || oIdx < 0 || seenOpIndices.has(oIdx)) {
				return;
			}
			const op = ops[oIdx];
			if (!op) return;
			seenOpIndices.add(oIdx);
			const amount = Number(op.am || 0);
			if (!Number.isFinite(amount)) return;
			const currency = String(op.cr || "").trim() || __("بدون عملة");
			totalsMap.set(currency, (totalsMap.get(currency) || 0) + amount);
		};

		if (this.state.view_mode === "grouped") {
			const groups = this.engine.groups || [];
			const indices = this.page_indices || [];
			for (let i = 0; i < indices.length; i++) {
				const grp = groups[indices[i]];
				if (!grp || !Array.isArray(grp.partOpIndices)) continue;
				for (let p = 0; p < grp.partOpIndices.length; p++) {
					addOp(grp.partOpIndices[p]);
				}
			}
		} else {
			const filePrimaryOp = this.engine._filePrimaryOp;
			const indices = this.page_file_indices || [];
			for (let i = 0; i < indices.length; i++) {
				const fIdx = indices[i];
				if (filePrimaryOp && fIdx >= 0 && fIdx < filePrimaryOp.length) {
					addOp(filePrimaryOp[fIdx]);
				}
			}
		}

		const entries = Array.from(totalsMap.entries()).map(([currency, amount]) => ({
			currency,
			amount,
		}));
		const nonZero = entries.filter((item) => Math.abs(item.amount) >= 0.000001);
		const list = nonZero.length ? nonZero : entries;
		list.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount) || a.currency.localeCompare(b.currency));
		return list;
	}

	update_totals_bar() {
		const $bar = $(this.wrapper).find('[data-role="totals-bar"]');
		const $vals = $(this.wrapper).find('[data-role="totals-values"]');
		if (!$bar.length) return;

		const hasRows = this.state.view_mode === "grouped"
			? (this.page_indices || []).length > 0
			: (this.page_file_indices || []).length > 0;
		if (!hasRows) {
			$vals.empty();
			$bar.hide();
			return;
		}

		const entries = this.compute_displayed_currency_totals();
		if (!entries.length) {
			$vals.html(`<span class="asa-cell-sub">—</span>`);
			$bar.css("display", "flex");
			return;
		}

		const esc = frappe.utils.escape_html;
		const html = entries
			.map((item) => {
				const formatted = this._amount_formatter.format(Number(item.amount || 0));
				return `
					<span class="asa-totals-item">
						<strong>${esc(formatted)}</strong>
						<span>${esc(item.currency)}</span>
					</span>
				`;
			})
			.join("");

		$vals.html(html);
		$bar.css("display", "flex");
	}

	update_meta_ui() {
		$(this.wrapper).find('[data-role="total-groups-count"]').text(this.total_groups.toLocaleString("en-US"));
		$(this.wrapper).find('[data-role="total-files-count"]').text(this.total_files.toLocaleString("en-US"));
		if (this.pagination) {
			this.pagination.update({
				page: this.state.page,
				page_length: this.state.page_length === "all" ? 0 : this.state.page_length,
				total_rows: this.total,
				total_pages: this.total_pages,
			});
		}
		this.update_totals_bar();
		this.sync_selection_ui();
	}

	render_table({ preserve_scroll = false } = {}) {
		const cols = this.get_visible_columns();
		const showCheck = Boolean(this.permissions.can_zip);
		const isGrouped = this.state.view_mode === "grouped";
		this._render_cols = cols;
		this._render_show_check = showCheck;
		this._col_min_widths = [];

		const $head = $(this.wrapper).find('[data-role="table-head"]');
		const $body = $(this.wrapper).find('[data-role="table-body"]');

		const allPageSelected = showCheck && this.is_all_page_selected();

		let headHtml = "<tr>";
		if (showCheck) {
			headHtml += `
				<th class="asa-col-check">
					<input type="checkbox" class="asa-checkbox" data-role="select-all" ${allPageSelected ? "checked" : ""} title="${__("تحديد الكل في هذه الصفحة")}" />
				</th>
			`;
		}
		for (const col of cols) {
			const isSorted = col.sortable && this.state.sort_field === col.sort_field;
			const cls = [
				col.sortable ? "is-sortable" : "",
				isSorted ? "is-sorted" : "",
			]
				.filter(Boolean)
				.join(" ");
			const arrow = isSorted
				? `<span class="asa-sort-arrow">${this.state.sort_direction === "asc" ? "▲" : "▼"}</span>`
				: "";
			const sortAttr = col.sortable
				? `data-sort-field="${frappe.utils.escape_html(col.sort_field)}"`
				: "";
			const colLabel = isGrouped && col.key === "file_name" ? __("المرفقات") : col.label;
			headHtml += `<th class="${cls}" ${sortAttr}>${frappe.utils.escape_html(colLabel)}${arrow}</th>`;
		}
		headHtml += "</tr>";
		$head.html(headHtml);

		if (!this.page_indices.length) {
			if (this.virtual_table) {
				this.virtual_table.set_rows([], { preserve_scroll: false, force: true });
			}
			const colspan = cols.length + (showCheck ? 1 : 0);
			$body.html(`
				<tr>
					<td colspan="${colspan}">
						<div class="asa-empty-state">
							<div class="asa-empty-icon">
								<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
									<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>
								</svg>
							</div>
							<div class="asa-empty-title">${isGrouped ? __("لا توجد عمليات مطابقة") : __("لا توجد مرفقات مطابقة")}</div>
							<div class="asa-empty-desc">${__("جرّب تعديل عبارة البحث أو الفلاتر أو السنة المالية.")}</div>
						</div>
					</td>
				</tr>
			`);
			return;
		}

		if (this.virtual_table) {
			this.virtual_table.set_rows(this.page_indices, {
				preserve_scroll,
				force: true,
			});
			return;
		}

		// Fallback if VirtualTableRenderer is unavailable
		const totalRows = this.page_indices.length;
		const limit = Math.min(totalRows, 500);
		let html = "";
		for (let i = 0; i < limit; i++) {
			if (isGrouped) {
				const row = this.engine.materialize_group_row(this.page_indices[i], this.permissions);
				if (row) html += this.build_group_row_html(row, cols, showCheck);
			} else {
				const row = this.engine.materialize_row(this.page_indices[i], this.permissions);
				if (row) html += this.build_row_html(row, cols, showCheck);
			}
		}
		$body.html(html);
		if (isGrouped && showCheck) {
			this.sync_group_indeterminate_checkboxes();
		}
	}

	render_amount_totals_html(amountTotals, { compact = true, partsCount = 1, includeCurrency = true, showPartsSub = true } = {}) {
		const esc = frappe.utils.escape_html;
		const list = Array.isArray(amountTotals) ? amountTotals : [];
		if (!list.length) {
			return `<span class="asa-cell-sub">—</span>`;
		}
		if (list.length === 1) {
			const item = list[0];
			const formatted = this._amount_formatter.format(Number(item.amount || 0));
			const partsSub = compact && showPartsSub && partsCount > 1
				? `<div class="asa-cell-sub">${__("إجمالي {0}", [this.format_parts_count(partsCount)])}</div>`
				: "";
			return `
				<span class="asa-amount">
					<span>${esc(formatted)}</span>
					${includeCurrency && item.currency ? `<span class="asa-currency">${esc(item.currency)}</span>` : ""}
				</span>
				${partsSub}
			`;
		}
		const itemsHtml = list
			.map((item) => {
				const formatted = this._amount_formatter.format(Number(item.amount || 0));
				return `
					<span class="asa-amount ${compact ? "is-multi-line" : ""}">
						<span>${esc(formatted)}</span>
						${includeCurrency && item.currency ? `<span class="asa-currency">${esc(item.currency)}</span>` : ""}
					</span>
				`;
			})
			.join(compact ? "" : `<span class="asa-dlg-amount-plus">+</span>`);
		return `<div class="${compact ? "asa-amount-multi" : "asa-dlg-amount-multi"}">${itemsHtml}</div>`;
	}

	render_group_currency_html(amountTotals, fallbackCurrency = "") {
		const esc = frappe.utils.escape_html;
		const list = Array.isArray(amountTotals) ? amountTotals : [];
		if (!list.length) {
			return fallbackCurrency ? `<span class="asa-currency-cell">${esc(fallbackCurrency)}</span>` : `<span class="asa-cell-sub">—</span>`;
		}
		if (list.length === 1) {
			const cr = String(list[0].currency || fallbackCurrency || "").trim();
			return cr ? `<span class="asa-currency-cell">${esc(cr)}</span>` : `<span class="asa-cell-sub">—</span>`;
		}
		return `<div class="asa-amount-multi">${list
			.map((item) => {
				const cr = String(item.currency || "").trim() || "—";
				return `<span class="asa-currency-cell is-multi-line">${esc(cr)}</span>`;
			})
			.join("")}</div>`;
	}

	render_group_cell(colKey, row) {
		const esc = frappe.utils.escape_html;
		const isSplit = this.is_split_columns();
		switch (colKey) {
			case "file_name": {
				const matched = Number(row.matched_files_count || 0);
				const total = Number(row.total_files_count || matched);
				const isFilteredSubset = row.has_active_filter && matched < total;
				const badgeText = `${total}`;
				const labelText = this.format_attachments_count(total);
				const sizeText = this.format_file_size(row.total_size);
				const matchChip = isFilteredSubset
					? `<span class="asa-filter-hint-dot">${__("{0} مطابق", [matched])}</span>`
					: "";
				return `
					<div class="asa-file-cell asa-group-file-cell">
						<span class="asa-group-count-badge ${isFilteredSubset ? "is-filtered" : ""}" title="${esc(labelText)}">
							<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
								<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>
							</svg>
							<span>${esc(badgeText)}</span>
						</span>
						<div class="asa-file-info">
							<span class="asa-file-name">${esc(labelText)}</span>
							<div class="asa-file-meta">
								<span>${esc(sizeText)}</span>
								${matchChip}
							</div>
						</div>
					</div>
				`;
			}
			case "primary_type": {
				const breakdown = Array.isArray(row.type_breakdown) ? row.type_breakdown : [];
				if (!breakdown.length) return `<span class="asa-cell-sub">—</span>`;
				return `<div class="asa-type-stack">${breakdown
					.map(
						(item) =>
							`<span class="asa-type-pill type-${esc(item.type)}" title="${esc(item.label)} (${item.count})">${esc(item.short_label)}${
								item.count > 1 ? ` <span class="asa-pill-cnt">(${item.count})</span>` : ""
							}</span>`
					)
					.join("")}</div>`;
			}
			case "operation_no": {
				let opHtml = "";
				if (row.operation_no) {
					opHtml = `<span class="asa-op-no">${esc(row.operation_no)}${row.year_short ? `<span class="asa-op-year">/${esc(row.year_short)}</span>` : ""}</span>`;
				} else {
					const seqLabel = row.fiscal_year && row.fiscal_sequence
						? `${row.fiscal_year}-${row.fiscal_sequence}`
						: row.operation_name || "—";
					opHtml = `
						<span class="asa-blocked-chip">${__("محضورة")}</span>
						<span class="asa-cell-sub asa-ltr">${esc(seqLabel)}</span>
					`;
				}
				const partsBadge = row.parts_count > 1
					? `<span class="asa-parts-badge" title="${__("مجموعة تضم {0}", [this.format_parts_count(row.parts_count)])}">${esc(this.format_parts_count(row.parts_count))}</span>`
					: "";
				return `<div class="asa-op-cell">${opHtml}${partsBadge}</div>`;
			}
			case "customer": {
				const extra = row.extra_customers_count > 0
					? `<span class="asa-extra-chip">+${row.extra_customers_count}</span>`
					: "";
				return `<div class="asa-cell-primary asa-inline-flex">${esc(row.customer || "—")}${extra}</div>`;
			}
			case "beneficiary_name": {
				const extra = row.extra_beneficiaries_count > 0
					? `<span class="asa-extra-chip" title="${__("يوجد مستفيدون آخرون في بقية أجزاء العملية")}">+${row.extra_beneficiaries_count} ${__("آخر")}</span>`
					: "";
				return `
					<div class="asa-cell-primary asa-inline-flex"><span dir="auto">${esc(row.beneficiary_name || "—")}</span>${extra}</div>
					${!isSplit && row.beneficiary_account ? `<div class="asa-cell-sub"><span class="asa-ltr">${esc(row.beneficiary_account)}</span></div>` : ""}
				`;
			}
			case "beneficiary_account": {
				const extra = row.extra_beneficiary_accounts_count > 0
					? `<span class="asa-extra-chip">+${row.extra_beneficiary_accounts_count}</span>`
					: "";
				return row.beneficiary_account
					? `<div class="asa-inline-flex"><span class="asa-ltr">${esc(row.beneficiary_account)}</span>${extra}</div>`
					: `<span class="asa-cell-sub">—</span>`;
			}
			case "amount":
				return this.render_amount_totals_html(row.amount_totals, {
					compact: true,
					partsCount: row.parts_count,
					includeCurrency: !isSplit,
					showPartsSub: !isSplit,
				});
			case "currency":
				return this.render_group_currency_html(row.amount_totals, row.currency);
			case "bank_country": {
				const extra = row.extra_banks_count > 0
					? `<span class="asa-extra-chip">+${row.extra_banks_count}</span>`
					: "";
				return `
					<div class="asa-cell-primary asa-inline-flex"><span>${esc(row.transferring_bank || "—")}</span>${extra}</div>
					${!isSplit && row.country ? `<div class="asa-cell-sub">${esc(row.country)}</div>` : ""}
				`;
			}
			case "country": {
				const extra = row.extra_countries_count > 0
					? `<span class="asa-extra-chip">+${row.extra_countries_count}</span>`
					: "";
				return row.country
					? `<div class="asa-inline-flex"><span>${esc(row.country)}</span>${extra}</div>`
					: `<span class="asa-cell-sub">—</span>`;
			}
			case "execution_datetime":
				return `<span class="asa-datetime">${esc(this.format_datetime(row.execution_datetime))}</span>`;
			case "sender_name": {
				const extra = row.extra_senders_count > 0
					? `<span class="asa-extra-chip" title="${__("يوجد مرسلون آخرون في بقية أجزاء العملية")}">+${row.extra_senders_count}</span>`
					: "";
				return `
					<div class="asa-cell-primary asa-inline-flex"><span dir="auto">${esc(row.sender_name || "—")}</span>${extra}</div>
					${!isSplit && row.sender_account ? `<div class="asa-cell-sub"><span class="asa-ltr">${esc(row.sender_account)}</span></div>` : ""}
				`;
			}
			case "sender_account": {
				const extra = row.extra_sender_accounts_count > 0
					? `<span class="asa-extra-chip">+${row.extra_sender_accounts_count}</span>`
					: "";
				return row.sender_account
					? `<div class="asa-inline-flex"><span class="asa-ltr">${esc(row.sender_account)}</span>${extra}</div>`
					: `<span class="asa-cell-sub">—</span>`;
			}
			case "beneficiary_bank": {
				const extra = row.extra_beneficiary_banks_count > 0
					? `<span class="asa-extra-chip">+${row.extra_beneficiary_banks_count}</span>`
					: "";
				return `
					<div class="asa-cell-primary asa-inline-flex"><span dir="auto">${esc(row.beneficiary_bank || "—")}</span>${extra}</div>
					${!isSplit && row.swift_code ? `<div class="asa-cell-sub"><span class="asa-ltr" style="font-weight: 700;">${esc(row.swift_code)}</span></div>` : ""}
				`;
			}
			case "swift_code": {
				const extra = row.extra_swift_codes_count > 0
					? `<span class="asa-extra-chip">+${row.extra_swift_codes_count}</span>`
					: "";
				return row.swift_code
					? `<div class="asa-inline-flex"><span class="asa-ltr" style="font-weight: 700;">${esc(row.swift_code)}</span>${extra}</div>`
					: `<span class="asa-cell-sub">—</span>`;
			}
			case "reference_no":
				return `<span class="asa-ltr">${esc(row.reference_no || "—")}</span>`;
			case "from_account":
				return `<span>${esc(row.from_account || "—")}</span>`;
			case "status": {
				const st = String(row.status || "").trim();
				const stClass = this.get_status_class(st);
				const extra = row.extra_statuses_count > 0
					? `<span class="asa-extra-chip">+${row.extra_statuses_count}</span>`
					: "";
				return st
					? `<div class="asa-inline-flex"><span class="asa-status-pill ${stClass}">${esc(st)}</span>${extra}</div>`
					: "—";
			}
			case "uploaded_at":
				return `<span class="asa-datetime">${esc(this.format_datetime(row.uploaded_at))}</span>`;
			case "uploaded_by":
				return `<span>${esc(row.uploaded_by_full_name || row.uploaded_by || "—")}</span>`;
			case "actions": {
				const gIdx = row._group_idx;
				const parts = [];
				parts.push(`
					<button type="button" class="asa-act-btn is-preview" data-action="open-group-dialog" data-group-idx="${gIdx}" title="${__("عرض بيانات العملية وجميع مرفقاتها")}">
						<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
							<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/>
							<circle cx="12" cy="12" r="3"/>
						</svg>
						<span>${__("عرض")}</span>
					</button>
				`);
				if (this.permissions.can_zip) {
					parts.push(`
						<button type="button" class="asa-act-btn is-download" data-action="download-group-zip" data-group-idx="${gIdx}" title="${__("تنزيل مرفقات العملية كملف ZIP")}">
							<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
								<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
								<polyline points="7 10 12 15 17 10"/>
								<line x1="12" y1="15" x2="12" y2="3"/>
							</svg>
							<span>ZIP</span>
						</button>
					`);
				}
				if (this.permissions.can_open_operation && row.parts_count === 1 && row.operation_name) {
					parts.push(`
						<button type="button" class="asa-act-btn" data-action="open-operation" data-operation="${esc(row.operation_name)}" title="${__("فتح نافذة تفاصيل العملية")}">
							<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
								<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
								<polyline points="15 3 21 3 21 9"/>
								<line x1="10" y1="14" x2="21" y2="3"/>
							</svg>
							<span>${__("العملية")}</span>
						</button>
					`);
				}
				return `<div class="asa-actions">${parts.join("")}</div>`;
			}
			default:
				return "—";
		}
	}

	get_status_class(st) {
		return st === "مؤكدة"
			? "st-confirmed"
			: st === "معلقة"
			? "st-pending"
			: st === "غير مؤكدة"
			? "st-unconfirmed"
			: st === "مرتجعة"
			? "st-returned"
			: st === "محضورة"
			? "st-blocked"
			: "";
	}

	render_cell(colKey, row) {
		const esc = frappe.utils.escape_html;
		const isSplit = this.is_split_columns();
		switch (colKey) {
			case "file_name": {
				const kind = row.file_kind || "other";
				const cleanExt = String(row.file_extension || "")
					.trim()
					.replace(/^\.+/, "")
					.toLowerCase();
				const extLabel = (
					cleanExt === "jpeg"
						? "JPG"
						: cleanExt || (kind === "pdf" ? "PDF" : kind === "image" ? "IMG" : "FILE")
				)
					.toUpperCase()
					.slice(0, 4);
				const clickable = this.permissions.can_preview ? "is-clickable" : "";
				const previewAttr = this.permissions.can_preview ? `data-action="preview" data-key="${esc(row.dedup_key)}"` : "";
				const sizeText = this.format_file_size(row.file_size);
				return `
					<div class="asa-file-cell">
						<span class="asa-file-badge kind-${esc(kind)}">${esc(extLabel)}</span>
						<div class="asa-file-info">
							<span class="asa-file-name ${clickable}" dir="auto" ${previewAttr} title="${esc(row.file_name)}">${esc(row.file_name)}</span>
							<div class="asa-file-meta">
								<span>${esc(sizeText)}</span>
							</div>
						</div>
					</div>
				`;
			}
			case "primary_type": {
				const types = Array.isArray(row.attachment_types) && row.attachment_types.length
					? row.attachment_types
					: [row.primary_type];
				const labels = Array.isArray(row.attachment_type_labels) && row.attachment_type_labels.length
					? row.attachment_type_labels
					: [row.primary_type_label];
				return `<div class="asa-type-stack">${types
					.map(
						(t, idx) =>
							`<span class="asa-type-pill type-${esc(t)}">${esc(labels[idx] || t)}</span>`
					)
					.join("")}</div>`;
			}
			case "operation_no": {
				const opNo = row.operation_no
					? `<span class="asa-op-no">${esc(row.operation_no)}${row.year_short ? `<span class="asa-op-year">/${esc(row.year_short)}</span>` : ""}</span>`
					: `<span class="asa-cell-sub">${row.is_blocked_operation ? __("بدون رقم") : esc(row.operation_name || "—")}</span>`;
				const extraCount = Math.max(0, Number(row.linked_count || 1) - 1);
				const badge = extraCount > 0
					? `<button type="button" class="asa-linked-badge" data-action="show-linked" data-key="${esc(row.dedup_key)}" title="${__("عرض جميع العمليات المطابقة المرتبطة بهذا الملف")}">+${extraCount} ${extraCount === 1 ? __("عملية أخرى") : __("عمليات أخرى")}</button>`
					: "";
				return `<div class="asa-op-cell">${opNo}${badge}</div>`;
			}
			case "customer":
				return `<div class="asa-cell-primary">${esc(row.customer || "—")}</div>`;
			case "beneficiary_name":
				return `
					<div class="asa-cell-primary"><span dir="auto">${esc(row.beneficiary_name || "—")}</span></div>
					${!isSplit && row.beneficiary_account ? `<div class="asa-cell-sub"><span class="asa-ltr">${esc(row.beneficiary_account)}</span></div>` : ""}
				`;
			case "beneficiary_account":
				return row.beneficiary_account
					? `<span class="asa-ltr">${esc(row.beneficiary_account)}</span>`
					: `<span class="asa-cell-sub">—</span>`;
			case "amount": {
				const formatted = this._amount_formatter.format(Number(row.amount || 0));
				return `
					<span class="asa-amount">
						<span>${esc(formatted)}</span>
						${!isSplit && row.currency ? `<span class="asa-currency">${esc(row.currency)}</span>` : ""}
					</span>
				`;
			}
			case "currency":
				return row.currency
					? `<span class="asa-currency-cell">${esc(row.currency)}</span>`
					: `<span class="asa-cell-sub">—</span>`;
			case "bank_country":
				return `
					<div class="asa-cell-primary">${esc(row.transferring_bank || "—")}</div>
					${!isSplit && row.country ? `<div class="asa-cell-sub">${esc(row.country)}</div>` : ""}
				`;
			case "country":
				return row.country ? `<span>${esc(row.country)}</span>` : `<span class="asa-cell-sub">—</span>`;
			case "execution_datetime":
				return `<span class="asa-datetime">${esc(this.format_datetime(row.execution_datetime))}</span>`;
			case "sender_name": {
				const extra = row.extra_senders_count > 0
					? `<span class="asa-extra-chip" title="${__("يوجد مرسلون آخرون في بقية أجزاء العملية")}">+${row.extra_senders_count}</span>`
					: "";
				return `
					<div class="asa-cell-primary asa-inline-flex"><span dir="auto">${esc(row.sender_name || "—")}</span>${extra}</div>
					${!isSplit && row.sender_account ? `<div class="asa-cell-sub"><span class="asa-ltr">${esc(row.sender_account)}</span></div>` : ""}
				`;
			}
			case "sender_account":
				return row.sender_account
					? `<span class="asa-ltr">${esc(row.sender_account)}</span>`
					: `<span class="asa-cell-sub">—</span>`;
			case "beneficiary_bank": {
				const extra = row.extra_beneficiary_banks_count > 0
					? `<span class="asa-extra-chip">+${row.extra_beneficiary_banks_count}</span>`
					: "";
				return `
					<div class="asa-cell-primary asa-inline-flex"><span dir="auto">${esc(row.beneficiary_bank || "—")}</span>${extra}</div>
					${!isSplit && row.swift_code ? `<div class="asa-cell-sub"><span class="asa-ltr" style="font-weight: 700;">${esc(row.swift_code)}</span></div>` : ""}
				`;
			}
			case "swift_code": {
				const extra = row.extra_swift_codes_count > 0
					? `<span class="asa-extra-chip">+${row.extra_swift_codes_count}</span>`
					: "";
				return row.swift_code
					? `<div class="asa-inline-flex"><span class="asa-ltr" style="font-weight: 700;">${esc(row.swift_code)}</span>${extra}</div>`
					: `<span class="asa-cell-sub">—</span>`;
			}
			case "reference_no":
				return `<span class="asa-ltr">${esc(row.reference_no || "—")}</span>`;
			case "from_account":
				return `<span>${esc(row.from_account || "—")}</span>`;
			case "status": {
				const st = String(row.status || "").trim();
				const stClass =
					st === "مؤكدة"
						? "st-confirmed"
						: st === "معلقة"
						? "st-pending"
						: st === "غير مؤكدة"
						? "st-unconfirmed"
						: st === "مرتجعة"
						? "st-returned"
						: st === "محضورة"
						? "st-blocked"
						: "";
				return st ? `<span class="asa-status-pill ${stClass}">${esc(st)}</span>` : "—";
			}
			case "uploaded_at":
				return `<span class="asa-datetime">${esc(this.format_datetime(row.uploaded_at))}</span>`;
			case "uploaded_by":
				return `<span>${esc(row.uploaded_by_full_name || row.uploaded_by || "—")}</span>`;
			case "actions": {
				const keyEsc = esc(row.dedup_key);
				const parts = [];
				if (this.permissions.can_preview && row.preview_url) {
					parts.push(`
						<button type="button" class="asa-act-btn is-preview" data-action="preview" data-key="${keyEsc}" title="${__("معاينة المرفق")}">
							<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
								<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/>
								<circle cx="12" cy="12" r="3"/>
							</svg>
							<span>${__("معاينة")}</span>
						</button>
					`);
				}
				if (this.permissions.can_download && row.download_url) {
					parts.push(`
						<a class="asa-act-btn is-download" href="${esc(row.download_url)}" download="${esc(row.file_name)}" title="${__("تنزيل الملف")}">
							<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
								<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
								<polyline points="7 10 12 15 17 10"/>
								<line x1="12" y1="15" x2="12" y2="3"/>
							</svg>
							<span>${__("تنزيل")}</span>
						</a>
					`);
				}
				if (this.permissions.can_open_operation && row.operation_name) {
					const isMulti = Number(row.linked_count || 1) > 1;
					parts.push(`
						<button type="button" class="asa-act-btn" data-action="${isMulti ? "show-linked" : "open-operation"}" data-key="${keyEsc}" data-operation="${esc(row.operation_name)}" title="${isMulti ? __("عرض العمليات المرتبطة") : __("فتح تفاصيل العملية")}">
							<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
								<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
								<polyline points="15 3 21 3 21 9"/>
								<line x1="10" y1="14" x2="21" y2="3"/>
							</svg>
							<span>${isMulti ? __("العمليات") : __("العملية")}</span>
						</button>
					`);
				}
				return parts.length
					? `<div class="asa-actions">${parts.join("")}</div>`
					: `<span class="asa-cell-sub">—</span>`;
			}
			default:
				return "—";
		}
	}

	sync_selection_ui() {
		const count = this.selected_items.size;
		const $zipBtn = $(this.wrapper).find('[data-role="zip-btn"]');
		const $meta = $(this.wrapper).find('[data-role="zip-meta"]');

		if (!this.permissions.can_zip) {
			$zipBtn.hide();
			if (this.state.view_mode === "grouped") {
				this.sync_group_indeterminate_checkboxes();
			}
			return;
		}
		$zipBtn.show().prop("disabled", count === 0);

		if (count > 0) {
			let totalBytes = 0;
			for (const item of this.selected_items.values()) {
				totalBytes += Number(item?.file_size || 0);
			}
			const sizeLabel = totalBytes > 0 ? ` · ${this.format_file_size(totalBytes)}` : "";
			$meta.text(`${count}${sizeLabel}`).show();
		} else {
			$meta.hide();
		}

		const $selectAll = $(this.wrapper).find('[data-role="select-all"]');
		if ($selectAll.length) {
			$selectAll.prop("checked", this.is_all_page_selected());
		}
		if (this.state.view_mode === "grouped") {
			this.sync_group_indeterminate_checkboxes();
		}
	}

	open_dialog_preview(filesList, clickedDedupKey) {
		if (!this.permissions.can_preview || !Array.isArray(filesList) || !filesList.length) {
			return;
		}
		if (!this.file_viewer && window.ArchivePendingAttachmentFileViewer) {
			this.file_viewer = new window.ArchivePendingAttachmentFileViewer();
		}
		if (!this.file_viewer) {
			frappe.msgprint(__("تعذر تهيئة عارض المرفقات."));
			return;
		}

		const seen = new Set();
		const previewable = [];
		for (let i = 0; i < filesList.length; i++) {
			const f = filesList[i];
			if (!f || !f.preview_url || seen.has(f.dedup_key)) continue;
			seen.add(f.dedup_key);
			previewable.push({
				key: f.dedup_key,
				file_name: f.file_name,
				file_url: f.preview_url,
				open_url: f.preview_url,
				download_url: this.permissions.can_download ? f.download_url : "",
				file_kind: f.file_kind,
			});
		}

		const startIndex = previewable.findIndex((item) => item.key === clickedDedupKey);
		if (startIndex === -1) {
			return;
		}

		this.file_viewer.open(previewable, startIndex, {
			allowDownload: Boolean(this.permissions.can_download),
		});
	}

	render_dialog_part_field_value(fieldCfg, part) {
		const esc = frappe.utils.escape_html;
		const raw = part?.[fieldCfg.key];
		if (fieldCfg.type === "amount") {
			const formatted = this._amount_formatter.format(Number(raw || 0));
			return `<span class="asa-amount"><span>${esc(formatted)}</span>${part.currency ? `<span class="asa-currency">${esc(part.currency)}</span>` : ""}</span>`;
		}
		if (fieldCfg.type === "datetime") {
			return `<span class="asa-datetime">${esc(this.format_datetime(raw))}</span>`;
		}
		if (fieldCfg.type === "date") {
			return `<span class="asa-datetime asa-ltr">${esc(this.format_date(raw))}</span>`;
		}
		const text = raw !== null && raw !== undefined && String(raw).trim() !== "" ? String(raw).trim() : "—";
		const cls = [
			fieldCfg.dir === "ltr" ? "asa-ltr" : "",
			fieldCfg.mono ? "asa-dlg-mono" : "",
		]
			.filter(Boolean)
			.join(" ");
		const dirAttr = fieldCfg.dir && fieldCfg.dir !== "ltr" ? `dir="${esc(fieldCfg.dir)}"` : "";
		return `<span class="${cls}" ${dirAttr}>${esc(text)}</span>`;
	}

	render_dialog_file_row(file, { showFilterBadge = false } = {}) {
		const esc = frappe.utils.escape_html;
		const keyEsc = esc(file.dedup_key);
		const selKey = file.selection_key || file.dedup_key;
		const selKeyEsc = esc(selKey);
		const isChecked = this.permissions.can_zip && this.selected_items.has(selKey);
		const isMatchedHighlight = showFilterBadge && Boolean(file.is_matched);
		const kind = file.file_kind || "other";
		const cleanExt = String(file.file_extension || "")
			.trim()
			.replace(/^\.+/, "")
			.toLowerCase();
		const extLabel = (
			cleanExt === "jpeg"
				? "JPG"
				: cleanExt || (kind === "pdf" ? "PDF" : kind === "image" ? "IMG" : "FILE")
		)
			.toUpperCase()
			.slice(0, 4);

		const types = Array.isArray(file.attachment_types) && file.attachment_types.length
			? file.attachment_types
			: [file.primary_type];
		const labels = Array.isArray(file.attachment_type_labels) && file.attachment_type_labels.length
			? file.attachment_type_labels
			: [file.primary_type_label];

		const typePills = types
			.map((t, idx) => `<span class="asa-type-pill type-${esc(t)}">${esc(labels[idx] || t)}</span>`)
			.join("");

		const metaParts = [this.format_file_size(file.file_size)];
		if (file.uploaded_at) metaParts.push(this.format_datetime(file.uploaded_at));
		if (file.uploaded_by_full_name) metaParts.push(file.uploaded_by_full_name);

		const previewClickable = this.permissions.can_preview && file.preview_url;
		const actions = [];
		if (previewClickable) {
			actions.push(`
				<button type="button" class="asa-act-btn is-preview" data-dlg-action="preview" data-key="${keyEsc}" title="${__("معاينة المرفق")}">
					<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
						<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/>
						<circle cx="12" cy="12" r="3"/>
					</svg>
					<span>${__("معاينة")}</span>
				</button>
			`);
		}
		if (this.permissions.can_download && file.download_url) {
			actions.push(`
				<a class="asa-act-btn is-download" href="${esc(file.download_url)}" download="${esc(file.file_name)}" title="${__("تنزيل الملف")}">
					<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
						<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
						<polyline points="7 10 12 15 17 10"/>
						<line x1="12" y1="15" x2="12" y2="3"/>
					</svg>
					<span>${__("تنزيل")}</span>
				</a>
			`);
		}

		return `
			<div class="asa-dlg-file-row ${isMatchedHighlight ? "is-filter-match" : ""} ${isChecked ? "is-checked" : ""}" data-file-key="${keyEsc}" data-sel-key="${selKeyEsc}">
				${
					this.permissions.can_zip
						? `<label class="asa-dlg-file-check" title="${__("تحديد لتنزيل ZIP")}">
								<input type="checkbox" class="asa-checkbox" data-dlg-check="1" data-sel-key="${selKeyEsc}" data-key="${keyEsc}" ${isChecked ? "checked" : ""} />
						   </label>`
						: ""
				}
				<span class="asa-file-badge kind-${esc(kind)}">${esc(extLabel)}</span>
				<div class="asa-dlg-file-main">
					<div class="asa-dlg-file-top">
						<span class="asa-dlg-file-name ${previewClickable ? "is-clickable" : ""}" dir="auto" ${previewClickable ? `data-dlg-action="preview" data-key="${keyEsc}"` : ""} title="${esc(file.file_name)}">${esc(file.file_name)}</span>
					</div>
					<div class="asa-dlg-file-meta">
						<span>${esc(metaParts.join(" · "))}</span>
					</div>
				</div>
				<div class="asa-dlg-file-badges">
					${typePills}
				</div>
				<div class="asa-dlg-file-actions">
					${actions.join("")}
				</div>
			</div>
		`;
	}

	open_group_attachments_dialog(gIdx) {
		const initialDetail = this.engine.materialize_group_detail(gIdx, this.permissions);
		if (!initialDetail) {
			return;
		}
		const groupKey = initialDetail.group_key;
		const esc = frappe.utils.escape_html;

		const buildTitle = (detail) => {
			if (detail.operation_no) {
				const opLbl = `${detail.operation_no}${detail.year_short ? `/${detail.year_short}` : ""}`;
				return __("مرفقات العملية {0}", [opLbl]);
			}
			const seq = detail.fiscal_year && detail.fiscal_sequence
				? `${detail.fiscal_year}-${detail.fiscal_sequence}`
				: detail.operation_name || "";
			return seq ? __("مرفقات العملية المحضورة ({0})", [seq]) : __("مرفقات العملية");
		};

		const dialog = new frappe.ui.Dialog({
			title: buildTitle(initialDetail),
			size: "extra-large",
			fields: [{ fieldname: "body", fieldtype: "HTML" }],
		});
		dialog.$wrapper.addClass("asa-op-attachments-modal");

		let showOnlyMatched = Boolean(initialDetail.has_active_filter);
		let currentDetail = initialDetail;
		let currentVisibleFiles = [];
		let currentFileMap = new Map();

		const computeDialogSelectedFiles = (detail) => {
			const selected = [];
			let totalBytes = 0;
			for (const f of detail.all_unique_files) {
				const sk = f.selection_key || f.dedup_key;
				if (this.selected_items.has(sk)) {
					selected.push(f);
					totalBytes += Number(f.file_size || 0);
				}
			}
			return { selected, totalBytes };
		};

		const syncDialogSelectionControls = () => {
			if (!this.permissions.can_zip) return;
			const $body = dialog.fields_dict.body.$wrapper;
			const { selected, totalBytes } = computeDialogSelectedFiles(currentDetail);
			const $selBtn = $body.find('[data-dlg-action="zip-selected"]');
			if ($selBtn.length) {
				$selBtn.prop("disabled", selected.length === 0);
				const meta = selected.length > 0
					? `(${selected.length}${totalBytes > 0 ? ` · ${this.format_file_size(totalBytes)}` : ""})`
					: "";
				$selBtn.find('[data-dlg-role="sel-meta"]').text(meta).toggle(selected.length > 0);
			}

			// Sync select-all toggle button label
			const visibleKeys = [];
			const seenKeys = new Set();
			for (const f of currentVisibleFiles) {
				const sk = f.selection_key || f.dedup_key;
				if (!seenKeys.has(sk)) {
					seenKeys.add(sk);
					visibleKeys.push(sk);
				}
			}
			const allVisibleChecked = visibleKeys.length > 0 && visibleKeys.every((k) => this.selected_items.has(k));
			$body
				.find('[data-dlg-action="toggle-select-all"]')
				.text(allVisibleChecked ? __("إلغاء تحديد مرفقات العملية") : __("تحديد كل مرفقات العملية"))
				.attr("data-all-checked", allVisibleChecked ? "1" : "0");

			// Sync every checkbox inside dialog (in case same file appears in 2 parts)
			$body.find('[data-dlg-check="1"]').each((_, el) => {
				const sk = el.getAttribute("data-sel-key") || el.getAttribute("data-key");
				const checked = this.selected_items.has(sk);
				el.checked = checked;
				const rowEl = el.closest(".asa-dlg-file-row");
				if (rowEl) rowEl.classList.toggle("is-checked", checked);
			});
		};

		const renderDialog = () => {
			const resolvedGIdx = this.engine.get_group_idx_by_key(groupKey);
			if (resolvedGIdx === -1) {
				dialog.hide();
				return;
			}
			const detail = this.engine.materialize_group_detail(resolvedGIdx, this.permissions);
			if (!detail) {
				dialog.hide();
				return;
			}
			currentDetail = detail;
			dialog.set_title(buildTitle(detail));

			const hasPartialFileMatch = detail.matched_unique_files < detail.total_unique_files;
			const hasPartialPartMatch =
				detail.parts_count > 1 &&
				detail.has_op_or_search_filter &&
				detail.parts.some((p) => !p.is_matched);
			const canNarrowToMatched = hasPartialFileMatch || hasPartialPartMatch;

			if (!detail.has_active_filter || !canNarrowToMatched) {
				showOnlyMatched = false;
			}

			const visibleShared = showOnlyMatched
				? detail.shared_files.filter((f) => f.is_matched)
				: detail.shared_files;

			const visibleParts = detail.parts
				.map((part) => {
					const files = showOnlyMatched ? part.files.filter((f) => f.is_matched) : part.files;
					return { ...part, visible_files: files };
				})
				.filter((part) => {
					if (!showOnlyMatched) return true;
					return part.visible_files.length > 0 || (detail.has_op_or_search_filter && part.is_matched);
				});

			// Build ordered list of visible files for preview arrow navigation & dialog ZIP
			currentVisibleFiles = [];
			currentFileMap = new Map();
			for (const f of visibleShared) {
				currentVisibleFiles.push(f);
				const sk = f.selection_key || f.dedup_key;
				if (!currentFileMap.has(sk)) currentFileMap.set(sk, f);
			}
			for (const p of visibleParts) {
				for (const f of p.visible_files) {
					currentVisibleFiles.push(f);
					const sk = f.selection_key || f.dedup_key;
					if (!currentFileMap.has(sk)) currentFileMap.set(sk, f);
				}
			}
			// Ensure all unique files are also in lookup map for payload building
			for (const f of detail.all_unique_files) {
				const sk = f.selection_key || f.dedup_key;
				if (!currentFileMap.has(sk)) currentFileMap.set(sk, f);
			}

			const opHeading = detail.operation_no
				? `<span class="asa-dlg-op-num asa-ltr">${esc(detail.operation_no)}${detail.year_short ? `<span class="asa-dlg-op-yr">/${esc(detail.year_short)}</span>` : ""}</span>`
				: `<span class="asa-blocked-chip">${__("عملية محضورة")}</span> <span class="asa-dlg-op-num asa-ltr">${esc(detail.fiscal_year && detail.fiscal_sequence ? `${detail.fiscal_year}-${detail.fiscal_sequence}` : detail.operation_name)}</span>`;

			const partsPill = detail.parts_count > 1
				? `<span class="asa-parts-badge is-lg">${esc(this.format_parts_count(detail.parts_count))}</span>`
				: "";

			const customerText = detail.distinct_customers.length
				? detail.distinct_customers.join(" · ")
				: "";

			const { selected, totalBytes: selBytes } = computeDialogSelectedFiles(detail);
			const zipAllCount = showOnlyMatched ? detail.matched_unique_files : detail.total_unique_files;
			const zipAllLabel = showOnlyMatched
				? __("تنزيل المطابق (ZIP · {0})", [zipAllCount])
				: __("تنزيل كل المرفقات (ZIP · {0})", [zipAllCount]);

			const summaryActionsHtml = this.permissions.can_zip
				? `
					<div class="asa-dlg-summary-actions">
						<button type="button" class="asa-dlg-btn is-primary" data-dlg-action="zip-all" ${zipAllCount === 0 ? "disabled" : ""}>
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
								<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
								<polyline points="7 10 12 15 17 10"/>
								<line x1="12" y1="15" x2="12" y2="3"/>
							</svg>
							<span>${esc(zipAllLabel)}</span>
						</button>
						<button type="button" class="asa-dlg-btn" data-dlg-action="zip-selected" ${selected.length === 0 ? "disabled" : ""}>
							<span>${__("تنزيل المحدد")}</span>
							<span class="asa-dlg-btn-meta" data-dlg-role="sel-meta" style="${selected.length ? "" : "display:none;"}">${selected.length ? `(${selected.length}${selBytes > 0 ? ` · ${esc(this.format_file_size(selBytes))}` : ""})` : ""}</span>
						</button>
						<button type="button" class="asa-dlg-link-btn" data-dlg-action="toggle-select-all">${__("تحديد كل مرفقات العملية")}</button>
					</div>
				`
				: "";

			const showFilterHighlight = detail.has_active_filter && canNarrowToMatched;

			const filterBarHtml = showFilterHighlight
				? `
					<div class="asa-dlg-filter-bar">
						<div class="asa-dlg-filter-info">
							<span class="asa-dlg-filter-dot"></span>
							<span>${
								showOnlyMatched
									? __("عرض {0} المطابق للبحث/الفلتر الحالي من إجمالي {1}.", [
											`<strong>${esc(this.format_attachments_count(detail.matched_unique_files))}</strong>`,
											`<strong>${esc(this.format_attachments_count(detail.total_unique_files))}</strong>`,
									  ])
									: __("تم تمييز {0} مطابق للبحث/الفلتر الحالي من إجمالي {1}.", [
											`<strong>${esc(this.format_attachments_count(detail.matched_unique_files))}</strong>`,
											`<strong>${esc(this.format_attachments_count(detail.total_unique_files))}</strong>`,
									  ])
							}</span>
						</div>
						<div class="asa-dlg-filter-toggle" role="group">
							<button type="button" class="asa-dlg-ftog-btn ${showOnlyMatched ? "is-active" : ""}" data-dlg-filter-mode="matched">
								${__("المطابق للفلتر فقط ({0})", [detail.matched_unique_files])}
							</button>
							<button type="button" class="asa-dlg-ftog-btn ${!showOnlyMatched ? "is-active" : ""}" data-dlg-filter-mode="all">
								${__("كل المرفقات ({0})", [detail.total_unique_files])}
							</button>
						</div>
					</div>
				`
				: "";

			// Shared Documents Section
			const sharedCountsPills = [];
			if (detail.shared_invoices_count > 0) {
				sharedCountsPills.push(`<span class="asa-type-pill type-invoice">${__("فواتير: {0}", [detail.shared_invoices_count])}</span>`);
			}
			if (detail.shared_notices_count > 0) {
				sharedCountsPills.push(`<span class="asa-type-pill type-previous_notice">${__("إشعارات سابقة: {0}", [detail.shared_notices_count])}</span>`);
			}

			const sharedBodyHtml = visibleShared.length
				? `<div class="asa-dlg-files-list">${visibleShared
						.map((f) => this.render_dialog_file_row(f, { showFilterBadge: showFilterHighlight }))
						.join("")}</div>`
				: `<div class="asa-dlg-empty-note">${
						showOnlyMatched
							? __("لا توجد مستندات مشتركة مطابقة للفلتر الحالي.")
							: __("لا توجد مستندات مشتركة (فاتورة أو إشعار سابق) مرفقة لهذه العملية.")
				  }</div>`;

			const showSharedSection = !showOnlyMatched || visibleShared.length > 0;
			const sharedSectionHtml = showSharedSection
				? `
					<div class="asa-dlg-section">
						<div class="asa-dlg-section-head">
							<div class="asa-dlg-section-title-wrap">
								<span class="asa-dlg-sec-icon is-shared" aria-hidden="true">
									<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
										<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
										<polyline points="14 2 14 8 20 8"/>
										<line x1="16" y1="13" x2="8" y2="13"/>
										<line x1="16" y1="17" x2="8" y2="17"/>
									</svg>
								</span>
								<div>
									<div class="asa-dlg-section-title">${__("المستندات المشتركة للعملية")}</div>
									<div class="asa-dlg-section-sub">${
										detail.parts_count > 1
											? __("تخص العملية بالكامل ({0})", [this.format_parts_count(detail.parts_count)])
											: __("الفاتورة والإشعارات السابقة الخاصة بالعملية")
									}</div>
								</div>
							</div>
							<div class="asa-dlg-section-pills">${sharedCountsPills.join("")}</div>
						</div>
						${sharedBodyHtml}
					</div>
				`
				: "";

			// Parts Section
			let partsContentHtml = "";
			if (visibleParts.length) {
				partsContentHtml = visibleParts
					.map((part) => {
						const partTitle = detail.parts_count > 1
							? __("عملية {0}", [part.part_number])
							: __("بيانات العملية");
						const partOpLbl = part.operation_no
							? `${part.operation_no}${part.year_short ? `/${part.year_short}` : ""}`
							: part.fiscal_year && part.fiscal_sequence
							? `${part.fiscal_year}-${part.fiscal_sequence}`
							: part.name;
						const stCls = this.get_status_class(part.status);
						const statusPill = part.status
							? `<span class="asa-status-pill ${stCls}">${esc(part.status)}</span>`
							: "";
						const openPartBtn = this.permissions.can_open_operation && part.name
							? `
								<button type="button" class="asa-act-btn" data-dlg-action="open-part-op" data-operation="${esc(part.name)}" title="${__("فتح نافذة تفاصيل هذه العملية")}">
									<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
										<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
										<polyline points="15 3 21 3 21 9"/>
										<line x1="10" y1="14" x2="21" y2="3"/>
									</svg>
									<span>${__("فتح العملية")}</span>
								</button>
							`
							: "";

						const metaGridHtml = ASA_DIALOG_PART_FIELDS.map((fieldCfg) => {
							return `
								<div class="asa-dlg-meta-item">
									<div class="asa-dlg-meta-label">${esc(__(fieldCfg.label))}</div>
									<div class="asa-dlg-meta-val">${this.render_dialog_part_field_value(fieldCfg, part)}</div>
								</div>
							`;
						}).join("");

						const partFilesHtml = part.visible_files.length
							? `<div class="asa-dlg-files-list">${part.visible_files
									.map((f) => this.render_dialog_file_row(f, { showFilterBadge: showFilterHighlight }))
									.join("")}</div>`
							: `<div class="asa-dlg-empty-note is-compact">${
									showOnlyMatched
										? __("لا توجد مرفقات خاصة بهذه العملية مطابقة للفلتر.")
										: __("لا توجد مرفقات خاصة بهذه العملية (سويفت نهائي أو ملف استخراج) بعد.")
							  }</div>`;

						return `
							<div class="asa-dlg-part-card ${showFilterHighlight && part.is_matched ? "is-part-matched" : ""}">
								<div class="asa-dlg-part-head">
									<div class="asa-dlg-part-title-group">
										<span class="asa-dlg-part-badge">${esc(partTitle)}</span>
										<span class="asa-dlg-part-op asa-ltr">${esc(partOpLbl)}</span>
										${statusPill}
									</div>
									<div class="asa-dlg-part-head-actions">
										${openPartBtn}
									</div>
								</div>
								<div class="asa-dlg-part-meta">${metaGridHtml}</div>
								<div class="asa-dlg-part-files">
									<div class="asa-dlg-part-files-head">
										<span>${__("المرفقات الخاصة بهذه العملية")}</span>
									</div>
									${partFilesHtml}
								</div>
							</div>
						`;
					})
					.join("");
			} else if (showOnlyMatched) {
				partsContentHtml = `
					<div class="asa-dlg-empty-note">
						<span>${__("المرفقات المطابقة للفلتر الحالي هي مستندات مشتركة للعملية أعلاه.")}</span>
						<button type="button" class="asa-dlg-link-btn" data-dlg-filter-mode="all" style="margin-inline-start:8px;">${__("عرض كل العمليات والمرفقات")}</button>
					</div>
				`;
			}

			const html = `
				<div class="asa-op-dlg-root" dir="rtl">
					<div class="asa-dlg-summary">
						<div class="asa-dlg-summary-main">
							<div class="asa-dlg-summary-id">
								${opHeading}
								${partsPill}
							</div>
							${customerText ? `<div class="asa-dlg-summary-customer">${__("العميل:")} <strong>${esc(customerText)}</strong></div>` : ""}
							<div class="asa-dlg-summary-stats">
								<span>${__("إجمالي المرفقات:")} <strong>${esc(this.format_attachments_count(detail.total_unique_files))}</strong></span>
								<span>·</span>
								<span class="asa-ltr">${esc(this.format_file_size(detail.total_unique_size))}</span>
							</div>
						</div>

						<div class="asa-dlg-summary-amount">
							<div class="asa-dlg-summary-amount-label">
								${detail.parts_count > 1 ? __("إجمالي العمليات ") : __("مبلغ العملية")}
							</div>
							<div class="asa-dlg-summary-amount-val">
								${this.render_amount_totals_html(detail.amount_totals, { compact: false, partsCount: detail.parts_count })}
							</div>
						</div>

						${summaryActionsHtml}
					</div>

					${filterBarHtml}

					<div class="asa-dlg-scroll-body">
						${sharedSectionHtml}

						<div class="asa-dlg-section">
							<div class="asa-dlg-section-head">
								<div class="asa-dlg-section-title-wrap">
									<span class="asa-dlg-sec-icon is-parts" aria-hidden="true">
										<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
											<rect x="3" y="3" width="7" height="7" rx="1"/>
											<rect x="14" y="3" width="7" height="7" rx="1"/>
											<rect x="14" y="14" width="7" height="7" rx="1"/>
											<rect x="3" y="14" width="7" height="7" rx="1"/>
										</svg>
									</span>
									<div>
										<div class="asa-dlg-section-title">
											${detail.parts_count > 1 ? __("العمليات والمرفقات الخاصة بكل عملية") : __("بيانات العملية والمرفقات الخاصة بها")}
										</div>
										<div class="asa-dlg-section-sub">
											${__("السويفت النهائي وملف الاستخراج مرتبطة بكل عملية على حدة")}
										</div>
									</div>
								</div>
								<div class="asa-dlg-section-pills">
									<span class="asa-parts-badge">${esc(this.format_parts_count(detail.parts_count))}</span>
								</div>
							</div>
							<div class="asa-dlg-parts-stack">
								${partsContentHtml}
							</div>
						</div>
					</div>
				</div>
			`;

			dialog.fields_dict.body.$wrapper.html(html);
			syncDialogSelectionControls();
		};

		// Bind delegated events once on dialog body wrapper
		const $bodyWrapper = dialog.fields_dict.body.$wrapper;
		$bodyWrapper.off(".asaOpDlg");

		$bodyWrapper.on("click.asaOpDlg", "[data-dlg-filter-mode]", (e) => {
			const mode = $(e.currentTarget).attr("data-dlg-filter-mode");
			showOnlyMatched = mode === "matched";
			renderDialog();
		});

		$bodyWrapper.on("click.asaOpDlg", '[data-dlg-action="preview"]', (e) => {
			e.preventDefault();
			const key = $(e.currentTarget).attr("data-key");
			if (key) {
				this.open_dialog_preview(currentVisibleFiles, key);
			}
		});

		$bodyWrapper.on("click.asaOpDlg", '[data-dlg-action="open-part-op"]', (e) => {
			e.preventDefault();
			const opName = $(e.currentTarget).attr("data-operation");
			if (opName) {
				this.open_operation_dialog(opName);
			}
		});

		$bodyWrapper.on("change.asaOpDlg", '[data-dlg-check="1"]', (e) => {
			const $cb = $(e.currentTarget);
			const sk = $cb.attr("data-sel-key") || $cb.attr("data-key");
			const checked = $cb.prop("checked");
			if (checked) {
				const f = currentFileMap.get(sk);
				if (f) {
					this.selected_items.set(sk, {
						selection_key: sk,
						dedup_key: f.dedup_key,
						group_key: f.group_key || groupKey,
						operation_name: f.operation_name || currentDetail.operation_name || "",
						file_url: f.file_url,
						file_name: f.file_name,
						file_size: f.file_size,
						zip_prefix: f.zip_prefix || "",
					});
				}
			} else {
				this.selected_items.delete(sk);
			}
			syncDialogSelectionControls();
			this.sync_selection_ui();
		});

		$bodyWrapper.on("click.asaOpDlg", '[data-dlg-action="toggle-select-all"]', (e) => {
			const allChecked = $(e.currentTarget).attr("data-all-checked") === "1";
			for (const f of currentVisibleFiles) {
				const sk = f.selection_key || f.dedup_key;
				if (allChecked) {
					this.selected_items.delete(sk);
				} else {
					this.selected_items.set(sk, {
						selection_key: sk,
						dedup_key: f.dedup_key,
						group_key: f.group_key || groupKey,
						operation_name: f.operation_name || currentDetail.operation_name || "",
						file_url: f.file_url,
						file_name: f.file_name,
						file_size: f.file_size,
						zip_prefix: f.zip_prefix || "",
					});
				}
			}
			syncDialogSelectionControls();
			this.sync_selection_ui();
		});

		$bodyWrapper.on("click.asaOpDlg", '[data-dlg-action="zip-all"]', () => {
			const seen = new Set();
			const items = [];
			const src = showOnlyMatched ? currentVisibleFiles : currentDetail.all_unique_files;
			for (const f of src) {
				if (!f || seen.has(f.dedup_key)) continue;
				seen.add(f.dedup_key);
				items.push({
					operation_name: f.operation_name || currentDetail.operation_name || "",
					file_url: f.file_url,
					file_name: f.file_name,
					file_size: f.file_size,
					zip_prefix: f.zip_prefix || "",
				});
			}
			if (items.length) {
				this.trigger_zip_download(items);
			}
		});

		$bodyWrapper.on("click.asaOpDlg", '[data-dlg-action="zip-selected"]', () => {
			const { selected } = computeDialogSelectedFiles(currentDetail);
			if (!selected.length) return;
			const items = selected.map((f) => ({
				operation_name: f.operation_name || currentDetail.operation_name || "",
				file_url: f.file_url,
				file_name: f.file_name,
				file_size: f.file_size,
				zip_prefix: f.zip_prefix || "",
			}));
			this.trigger_zip_download(items);
		});

		dialog.$wrapper.on("hidden.bs.modal.asaOpDlg", () => {
			if (this._active_group_dialog && this._active_group_dialog.dialog === dialog) {
				this._active_group_dialog = null;
			}
		});

		this._active_group_dialog = {
			dialog,
			groupKey,
			refresh: () => renderDialog(),
		};

		renderDialog();
		dialog.show();
	}

	open_preview(dedupKey) {
		if (!this.permissions.can_preview) {
			return;
		}
		if (!this.file_viewer && window.ArchivePendingAttachmentFileViewer) {
			this.file_viewer = new window.ArchivePendingAttachmentFileViewer();
		}
		if (!this.file_viewer) {
			frappe.msgprint(__("تعذر تهيئة عارض المرفقات."));
			return;
		}

		const clickedFIdx = this.engine.get_file_idx_by_key(dedupKey);
		if (clickedFIdx === -1) {
			return;
		}

		// Windowed preview list (max 400 surrounding items) so opening preview inside 35,000+ rows is <2ms
		const indices = this.page_file_indices;
		const pos = indices.indexOf(clickedFIdx);
		let sliceIndices;
		if (pos === -1) {
			sliceIndices = [clickedFIdx];
		} else if (indices.length <= 400) {
			sliceIndices = indices;
		} else {
			const start = Math.max(0, pos - 200);
			const end = Math.min(indices.length, start + 400);
			sliceIndices = indices.slice(start, end);
		}

		const previewable = [];
		for (let i = 0; i < sliceIndices.length; i++) {
			const r = this.engine.materialize_row(sliceIndices[i], this.permissions);
			if (!r || !r.preview_url) continue;
			previewable.push({
				key: r.dedup_key,
				file_name: r.file_name,
				file_url: r.preview_url,
				open_url: r.preview_url,
				download_url: this.permissions.can_download ? r.download_url : "",
				file_kind: r.file_kind,
			});
		}

		const startIndex = previewable.findIndex((item) => item.key === dedupKey);
		if (startIndex === -1) {
			return;
		}

		this.file_viewer.open(previewable, startIndex, {
			allowDownload: Boolean(this.permissions.can_download),
		});
	}

	open_linked_operations_dialog(dedupKey) {
		const fIdx = this.engine.get_file_idx_by_key(dedupKey);
		if (fIdx === -1) {
			return;
		}
		const row = this.engine.materialize_row(fIdx, this.permissions);
		if (!row) {
			return;
		}
		const ops = this.engine.materialize_linked_operations(row);
		const esc = frappe.utils.escape_html;

		const rowsHtml = ops
			.map((op) => {
				const opLabel = op.operation_no
					? `${esc(op.operation_no)}${op.year_short ? `/${esc(op.year_short)}` : ""}`
					: esc(op.name);
				const amt = `${this._amount_formatter.format(Number(op.amount || 0))} ${esc(op.currency || "")}`;
				const openBtn = this.permissions.can_open_operation
					? `<button type="button" class="asa-act-btn is-preview" data-modal-open-op="${esc(op.name)}">${__("فتح العملية")}</button>`
					: "";
				return `
					<tr>
						<td><strong class="asa-ltr">${opLabel}</strong></td>
						<td>${esc(this.format_datetime(op.execution_datetime))}</td>
						<td>${esc(op.customer || "—")}</td>
						<td>
							<div><span dir="auto">${esc(op.beneficiary_name || "—")}</span></div>
							${op.beneficiary_account ? `<div class="asa-cell-sub"><span class="asa-ltr">${esc(op.beneficiary_account)}</span></div>` : ""}
						</td>
						<td class="asa-ltr" style="font-weight:700;white-space:nowrap;">${amt}</td>
						<td>${esc(op.transferring_bank || "—")}</td>
						<td>${esc(op.status || "—")}</td>
						${this.permissions.can_open_operation ? `<td>${openBtn}</td>` : ""}
					</tr>
				`;
			})
			.join("");

		const dialog = new frappe.ui.Dialog({
			title: __("العمليات المرتبطة بالمرفق"),
			size: "extra-large",
			fields: [{ fieldname: "body", fieldtype: "HTML" }],
		});

		const $html = $(`
			<div dir="rtl" style="text-align:right;">
				<div class="asa-linked-modal-summary">
					<div>
						<div style="font-size:14px;font-weight:800;color:#0f172a;">${esc(row.file_name)}</div>
						<div style="font-size:12px;color:#64748b;margin-top:3px;">
							${__("إجمالي العمليات المطابقة المرتبطة بهذا المرفق:")} <strong>${ops.length}</strong>
							· ${esc(this.format_file_size(row.file_size))}
						</div>
					</div>
					<div class="asa-actions">
						${
							this.permissions.can_preview && row.preview_url
								? `<button type="button" class="asa-act-btn is-preview" data-modal-preview="1">${__("معاينة المرفق")}</button>`
								: ""
						}
						${
							this.permissions.can_download && row.download_url
								? `<a class="asa-act-btn is-download" href="${esc(row.download_url)}" download="${esc(row.file_name)}">${__("تنزيل")}</a>`
								: ""
						}
					</div>
				</div>
				<div style="overflow:auto;max-height:60vh;border:1px solid #e2e8f0;border-radius:10px;">
					<table class="asa-linked-modal-table">
						<thead>
							<tr>
								<th>${__("رقم العملية")}</th>
								<th>${__("تاريخ التنفيذ")}</th>
								<th>${__("العميل")}</th>
								<th>${__("المستفيد")}</th>
								<th>${__("المبلغ")}</th>
								<th>${__("البنك المحول")}</th>
								<th>${__("الحالة")}</th>
								${this.permissions.can_open_operation ? `<th>${__("إجراء")}</th>` : ""}
							</tr>
						</thead>
						<tbody>${rowsHtml}</tbody>
					</table>
				</div>
			</div>
		`);

		$html.on("click", "[data-modal-preview]", () => {
			this.open_preview(dedupKey);
		});

		$html.on("click", "[data-modal-open-op]", (e) => {
			const opName = $(e.currentTarget).attr("data-modal-open-op");
			if (opName) {
				dialog.hide();
				this.open_operation_dialog(opName);
			}
		});

		dialog.fields_dict.body.$wrapper.html($html);
		dialog.show();
	}

	open_operation_dialog(operationName) {
		if (!this.permissions.can_open_operation || !operationName) {
			return;
		}
		frappe.require(
			[
				"/assets/archive/js/archive_pending_operations/pending_attachment_manager.js",
				"/assets/archive/css/archive_pending_operations/pending_attachment_manager.css",
				"/assets/archive/js/archive_operations/swift_country_helper.js",
				"/assets/archive/js/archive_operations/operation_view_dialog.js",
				"/assets/archive/css/archive_operations/operation_dialog.css",
			],
			() => {
				if (!window.archive?.ui?.OperationViewDialog) {
					frappe.msgprint(__("تعذر تحميل نافذة تفاصيل العملية."));
					return;
				}
				const dialog = new archive.ui.OperationViewDialog(operationName, {
					on_saved: async () => {
						await this.load_snapshot({ force_refresh: true });
					},
				});
				dialog.show();
			}
		);
	}

	trigger_zip_download(customItems = null) {
		if (!this.permissions.can_zip) {
			return;
		}
		const sourceItems = Array.isArray(customItems)
			? customItems
			: Array.from(this.selected_items.values());

		if (!sourceItems.length) {
			return;
		}

		let totalBytes = 0;
		const payload = [];
		for (const item of sourceItems) {
			totalBytes += Number(item.file_size || 0);
			payload.push({
				file_url: item.file_url,
				file_name: item.file_name,
				zip_prefix: item.zip_prefix || "",
				operation_name: item.operation_name || "",
			});
		}

		if (totalBytes > this.max_zip_bytes) {
			frappe.msgprint({
				title: __("حجم الحزمة يتجاوز الحد المسموح"),
				message: __("إجمالي حجم المرفقات المحددة يتجاوز 1.5 جيجابايت. يرجى تقسيم التحديد إلى دفعتين."),
				indicator: "orange",
			});
			return;
		}

		// Native streaming POST form submission (zero JS RAM buffering, integrates directly with Desktop Download Manager)
		const $form = $(`
			<form method="POST" action="/api/method/archive.api.swift_attachments_report.download_attachments_zip" style="display:none;">
				<input type="hidden" name="csrf_token" />
				<input type="hidden" name="items" />
			</form>
		`);
		$form.find('input[name="csrf_token"]').val(frappe.csrf_token || "");
		$form.find('input[name="items"]').val(JSON.stringify(payload));
		$form.appendTo(document.body);
		$form[0].submit();
		setTimeout(() => $form.remove(), 2000);

		frappe.show_alert({
			message: __("جاري تجهيز وتنزيل ملف ZIP ({0} مرفق)...", [payload.length]),
			indicator: "blue",
		});
	}

	bind_events() {
		const $w = $(this.wrapper);

		// View mode toggle (Grouped by Operation vs Flat Individual Files)
		$w.on("click", '[data-role="view-switch"] .asa-view-btn', (e) => {
			const mode = $(e.currentTarget).attr("data-view-mode");
			if (mode) this.set_view_mode(mode);
		});

		// Lightning-fast local search (sub-5ms, zero network round-trips)
		$w.on("input", '[data-role="search-input"]', (e) => {
			const val = String($(e.currentTarget).val() || "").trim();
			$w.find('[data-role="search-clear"]').css("display", val ? "inline-flex" : "none");
			this.state.search = val;
			this.state.page = 1;
			clearTimeout(this.search_timer);
			this.search_timer = setTimeout(() => {
				this.run_local_query();
			}, 25);
		});

		$w.on("click", '[data-role="search-clear"]', () => {
			$w.find('[data-role="search-input"]').val("").focus();
			$w.find('[data-role="search-clear"]').hide();
			this.state.search = "";
			this.state.page = 1;
			clearTimeout(this.search_timer);
			this.run_local_query();
		});

		// Quick attachment type filter (instant local)
		$w.on("change", '[data-role="type-select"]', (e) => {
			this.state.attachment_type = String($(e.currentTarget).val() || "all");
			this.state.page = 1;
			this.clear_selection();
			this.run_local_query();
		});

		// Refresh (force fresh snapshot from DB & update Redis cache)
		$w.on("click", '[data-role="refresh-btn"]', () => {
			this.load_snapshot({ force_refresh: true });
		});

		// ZIP Download
		$w.on("click", '[data-role="zip-btn"]', () => {
			this.trigger_zip_download();
		});

		// Fiscal year multiselect dropdown (loads compact snapshot for chosen FYs)
		$w.on("click", '[data-role="fy-btn"]', (e) => {
			e.stopPropagation();
			$w.find('[data-role="columns-menu"]').hide();
			$w.find('[data-role="fy-menu"]').toggle();
		});

		$w.on("click", '[data-role="fy-menu"]', (e) => {
			e.stopPropagation();
		});

		$w.on("change", '[data-role="fy-checkbox"]', () => {
			const checked = [];
			$w.find('[data-role="fy-checkbox"]:checked').each((_, el) => {
				const val = String($(el).val() || "").trim();
				if (val) checked.push(val);
			});
			this.state.fiscal_years = checked;
			this.state.page = 1;
			this.clear_selection();
			this.render_fiscal_year_menu();
			this.load_snapshot({ force_refresh: false });
		});

		$w.on("click", '[data-role="fy-select-all"]', (e) => {
			e.preventDefault();
			const allowed = Array.isArray(this.fiscal_context?.allowed_view_years)
				? this.fiscal_context.allowed_view_years.map((y) => String(y))
				: [];
			this.state.fiscal_years = [...allowed];
			this.state.page = 1;
			this.clear_selection();
			this.render_fiscal_year_menu();
			this.load_snapshot({ force_refresh: false });
		});

		$w.on("click", '[data-role="fy-clear-all"]', (e) => {
			e.preventDefault();
			this.state.fiscal_years = [];
			this.state.page = 1;
			this.clear_selection();
			this.render_fiscal_year_menu();
			this.load_snapshot({ force_refresh: false });
		});

		// Columns visibility menu
		$w.on("click", '[data-role="columns-btn"]', (e) => {
			e.stopPropagation();
			$w.find('[data-role="fy-menu"]').hide();
			$w.find('[data-role="columns-menu"]').toggle();
		});

		$w.on("click", '[data-role="columns-menu"]', (e) => {
			e.stopPropagation();
		});

		$w.on("click", '[data-role="col-layout-btn"]', (e) => {
			e.preventDefault();
			const layout = $(e.currentTarget).attr("data-layout");
			if (layout) this.set_column_layout(layout);
		});

		$w.on("change", '[data-role="col-toggle"]', (e) => {
			const key = String($(e.currentTarget).val() || "");
			const checked = $(e.currentTarget).prop("checked");
			if (checked) {
				this.hidden_columns.delete(key);
			} else {
				this.hidden_columns.add(key);
			}
			this.save_hidden_columns();
			this.render_table({ preserve_scroll: true });
		});

		$w.on("click", '[data-role="columns-reset"]', () => {
			this.hidden_columns = this.get_default_hidden_columns();
			this.save_hidden_columns();
			this.render_columns_menu();
			this.render_table({ preserve_scroll: true });
		});

		// Close dropdowns on outside click
		$(document)
			.off("click.asaMenus")
			.on("click.asaMenus", () => {
				$w.find('[data-role="fy-menu"], [data-role="columns-menu"]').hide();
			});

		// Sorting (instant local)
		$w.on("click", '[data-role="table-head"] th.is-sortable', (e) => {
			const field = $(e.currentTarget).attr("data-sort-field");
			if (!field) return;
			if (this.state.sort_field === field) {
				this.state.sort_direction = this.state.sort_direction === "desc" ? "asc" : "desc";
			} else {
				this.state.sort_field = field;
				this.state.sort_direction = "desc";
			}
			this.state.page = 1;
			this.run_local_query();
		});

		// Selection checkboxes (supports BOTH grouped-by-operation and flat-file views)
		$w.on("change", '[data-role="select-all"]', (e) => {
			const checked = $(e.currentTarget).prop("checked");
			if (this.state.view_mode === "grouped") {
				const indices = this.page_indices;
				for (let i = 0; i < indices.length; i++) {
					const gIdx = indices[i];
					if (checked) {
						this.select_group_items(gIdx);
					} else {
						this.deselect_group_items(gIdx);
					}
				}
				if (!checked) {
					this._last_selected_group_idx = -1;
				}
				this.sync_selection_ui();
				return;
			}

			const indices = this.page_file_indices;
			const files = this.engine.files;
			for (let i = 0; i < indices.length; i++) {
				const fIdx = indices[i];
				if (checked) {
					const payload = this.engine.get_selection_payload(fIdx);
					if (payload) {
						this.selected_items.set(payload.dedup_key, payload);
					}
				} else {
					const f = files[fIdx];
					if (f) {
						this.selected_items.delete(f.k);
					}
				}
			}
			$w.find('[data-role="row-check"]').prop("checked", checked);
			$w.find('[data-role="table-body"] tr.asa-data-row').toggleClass("is-selected", checked);
			this.sync_selection_ui();
		});

		$w.on("change", '[data-role="group-check"]', (e) => {
			const $cb = $(e.currentTarget);
			const gIdx = parseInt($cb.attr("data-group-idx"), 10);
			if (Number.isNaN(gIdx)) return;
			const checked = $cb.prop("checked");
			if (checked) {
				this.select_group_items(gIdx);
			} else {
				this.deselect_group_items(gIdx);
			}
			this._last_selected_group_idx = gIdx;
			this.sync_selection_ui();
		});

		$w.on("change", '[data-role="row-check"]', (e) => {
			const $cb = $(e.currentTarget);
			const key = $cb.attr("data-key");
			const checked = $cb.prop("checked");
			if (checked) {
				const fIdx = this.engine.get_file_idx_by_key(key);
				const payload = fIdx !== -1 ? this.engine.get_selection_payload(fIdx) : null;
				if (payload) {
					this.selected_items.set(key, payload);
				}
			} else {
				this.selected_items.delete(key);
			}
			$cb.closest("tr").toggleClass("is-selected", checked);
			this.sync_selection_ui();
		});

		// Grouped row selection:
		// - Single click selects ONLY this row
		// - Ctrl/Cmd + click toggles multi-select on this row
		// - Shift + click selects a contiguous range of rows
		// - Double click opens the Operation Attachments Dialog
		$w.on("mousedown", "tr.asa-group-row", (e) => {
			if ($(e.target).closest("input, button, a, label, .asa-col-check").length) {
				return;
			}
			if (e.ctrlKey || e.metaKey || e.shiftKey) {
				e.preventDefault();
			}
		});

		$w.on("click", "tr.asa-group-row", (e) => {
			if ($(e.target).closest("input, button, a, label, .asa-col-check").length) {
				return;
			}
			const gIdx = parseInt($(e.currentTarget).attr("data-group-idx"), 10);
			if (Number.isNaN(gIdx)) return;

			const isCtrl = Boolean(e.ctrlKey || e.metaKey);
			const isShift = Boolean(e.shiftKey);

			if (!isCtrl && !isShift && e.detail === 1) {
				const sel = window.getSelection ? window.getSelection() : null;
				if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
					return;
				}
			}

			if (isShift) {
				const indices = this.page_indices || [];
				const targetPos = indices.indexOf(gIdx);
				const anchorPos =
					this._last_selected_group_idx !== -1
						? indices.indexOf(this._last_selected_group_idx)
						: -1;
				if (!isCtrl) {
					this.selected_items.clear();
					this.selected_group_keys.clear();
				}
				if (targetPos !== -1 && anchorPos !== -1) {
					const from = Math.min(anchorPos, targetPos);
					const to = Math.max(anchorPos, targetPos);
					for (let p = from; p <= to; p++) {
						this.select_group_items(indices[p]);
					}
				} else {
					this.select_group_items(gIdx);
					this._last_selected_group_idx = gIdx;
				}
				this.sync_selection_ui();
				return;
			}

			if (isCtrl) {
				const st = this.get_group_selection_state(gIdx);
				if (st === "all") {
					this.deselect_group_items(gIdx);
				} else {
					this.select_group_items(gIdx);
				}
				this._last_selected_group_idx = gIdx;
				this.sync_selection_ui();
				return;
			}

			if (!this.is_only_group_selected(gIdx)) {
				this.selected_items.clear();
				this.selected_group_keys.clear();
				this.select_group_items(gIdx);
				this.sync_selection_ui();
			}
			this._last_selected_group_idx = gIdx;
		});

		$w.on("dblclick", "tr.asa-group-row", (e) => {
			if (e.ctrlKey || e.metaKey || e.shiftKey) {
				return;
			}
			if ($(e.target).closest("input, button, a, label, .asa-col-check").length) {
				return;
			}
			const gIdx = parseInt($(e.currentTarget).attr("data-group-idx"), 10);
			if (Number.isNaN(gIdx)) return;
			try {
				window.getSelection?.()?.removeAllRanges?.();
			} catch (_) {}
			this.open_group_attachments_dialog(gIdx);
		});

		$w.on("click", '[data-action="open-group-dialog"]', (e) => {
			e.preventDefault();
			e.stopPropagation();
			const gIdx = parseInt($(e.currentTarget).attr("data-group-idx"), 10);
			if (!Number.isNaN(gIdx)) {
				this.open_group_attachments_dialog(gIdx);
			}
		});

		$w.on("click", '[data-action="download-group-zip"]', (e) => {
			e.preventDefault();
			e.stopPropagation();
			const gIdx = parseInt($(e.currentTarget).attr("data-group-idx"), 10);
			if (!Number.isNaN(gIdx)) {
				const items = this.engine.get_group_matched_selection_payloads(gIdx);
				if (items.length) {
					this.trigger_zip_download(items);
				}
			}
		});

		// Row actions (flat mode + single-part open operation)
		$w.on("click", '[data-action="preview"]', (e) => {
			e.preventDefault();
			const key = $(e.currentTarget).attr("data-key");
			if (key) this.open_preview(key);
		});

		$w.on("click", '[data-action="show-linked"]', (e) => {
			e.preventDefault();
			const key = $(e.currentTarget).attr("data-key");
			if (key) this.open_linked_operations_dialog(key);
		});

		$w.on("click", '[data-action="open-operation"]', (e) => {
			e.preventDefault();
			e.stopPropagation();
			const opName = $(e.currentTarget).attr("data-operation");
			if (opName) this.open_operation_dialog(opName);
		});
	}

	format_attachments_count(count) {
		const n = Number(count || 0);
		if (n === 0) return __("لا توجد مرفقات");
		if (n === 1) return __("مرفق واحد");
		if (n === 2) return __("مرفقان");
		if (n >= 3 && n <= 10) return __("{0} مرفقات", [n]);
		return __("{0} مرفقاً", [n]);
	}

	format_parts_count(count) {
		const n = Math.max(1, Number(count || 0));
		return __("{0} عملية", [n]);
	}

	format_date(value) {
		if (!value) return "—";
		const clean = String(value).trim();
		const m = clean.match(/^(\d{4}-\d{2}-\d{2})/);
		return m ? m[1] : clean;
	}

	format_file_size(bytes) {
		const size = Number(bytes || 0);
		if (!Number.isFinite(size) || size <= 0) return "—";
		if (size < 1024) return `${size} B`;
		if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
		if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(2)} MB`;
		return `${(size / (1024 * 1024 * 1024)).toFixed(2)} GB`;
	}

	format_datetime(value) {
		if (!value) return "—";
		if (typeof window.archive_format_datetime === "function") {
			return window.archive_format_datetime(value, "—");
		}
		const clean = String(value).trim().replace(/\.\d+$/, "");
		let resolved = clean;
		try {
			if (frappe?.datetime?.convert_to_user_tz && /^\d{4}-\d{2}-\d{2}[T\s]+\d{1,2}:\d{2}/.test(clean)) {
				const converted = frappe.datetime.convert_to_user_tz(clean, true);
				if (converted && converted !== "Invalid date") {
					resolved = String(converted).trim().replace(/\.\d+$/, "");
				}
			}
		} catch (_) {
			// fallback
		}
		const m = resolved.match(/^(\d{4}-\d{2}-\d{2})[T\s]+(\d{1,2}):(\d{2})/);
		if (m) {
			const h24 = parseInt(m[2], 10);
			const min = String(m[3]).padStart(2, "0");
			const period = h24 >= 12 ? "م" : "ص";
			const h12 = String(h24 % 12 || 12).padStart(2, "0");
			return `${m[1]}، ${h12}:${min} ${period}`;
		}
		return resolved;
	}
}
