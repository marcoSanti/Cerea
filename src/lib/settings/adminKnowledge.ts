/** What `/api/v2/admin/knowledge` answers and takes (ADR 0062). */
export interface BaseSummary {
	id: string;
	name: string;
	description: string;
	owner_email: string | null;
	group_name: string | null;
	embedding_model: string | null;
	dimensions: number | null;
	document_count: number;
	chunk_count: number;
	failed_count: number;
	stale: boolean;
	prefix_stale?: boolean;
	memory_of?: { project_id: string; project_name: string } | null;
	share_count: number;
	created_at: string;
}

export interface ConfigEntry {
	id: string;
	embedding_model: string | null;
	extractor_model: string | null;
	chunk_chars: number | null;
	chunk_overlap: number | null;
	reason: string;
	changed_by: string | null;
	created_at: string;
}

interface ExtractorCandidate {
	id: string;
	/** This deployment's own infrastructure — Pystino's `?include=ocr`
	 * `local: true`, hidden from every other listing. */
	local: boolean;
}

export interface KnowledgeSetting {
	enabled: boolean;
	ready: boolean;
	embedding_model: string | null;
	passage_prefix?: string;
	query_prefix?: string;
	/** What an upload would actually be read with — already resolved:
	 * env, then the screen's own stored choice, then the local extractor,
	 * then the first reader, then null. Never "Automatic": there is no
	 * value left that means "let the deployment decide and show nothing". */
	extractor_model: string | null;
	/** `"env"` means `extractor_model` is fixed by the deployment's own
	 * configuration and the picker is read-only; every other value is
	 * choosable. */
	extractor_source: "env" | "stored" | "local-default" | "first-available" | "none";
	vector_store: string;
	chunk_chars: number;
	chunk_overlap: number;
	max_upload_bytes: number;
	source: string;
	propagation_seconds: number;
	detail: string | null;
	available_embedding_models: string[];
	available_extractor_models: ExtractorCandidate[];
	bases: BaseSummary[];
	stale_base_count: number;
	history: ConfigEntry[];
}

/** Only what changed is sent: the gateway reads what is left out as "this row does not decide". */
export interface KnowledgeChange {
	embedding_model: string;
	query_prefix: string;
	passage_prefix: string;
	extractor_model: string;
	chunk_chars: number;
	chunk_overlap: number;
}
